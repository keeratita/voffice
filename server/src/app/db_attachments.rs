//! Content-addressed local disk attachment store, with metadata and
//! quota accounting persisted in the selected SQL backend. Validated raster
//! uploads live under `<DATA_DIR>/attachments/<sha256>` (mode `0600`, dir
//! `0700`); pre-v9 BLOB fallback rows remain readable.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use sha2::{Digest, Sha256};

use super::db_sql::SqlVal;
use super::{
    AttachmentMeta, Db, StoredAttachment, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT,
    ATTACHMENT_MAX_EDGE, ATTACHMENT_MAX_PIXELS, ATTACHMENT_ORPHAN_MS,
};
use crate::messages::db as msg;
use crate::persistence::StoreError;

pub fn attachment_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("attachments")
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn blob_path(data_dir: &Path, sha256: &str) -> Option<PathBuf> {
    if !is_valid_sha256(sha256) {
        return None;
    }
    Some(attachment_dir(data_dir).join(sha256))
}

fn write_file_atomic(data_dir: &Path, bytes: &[u8]) -> Result<String, StoreError> {
    let sha = sha256_hex(bytes);
    let dir = attachment_dir(data_dir);
    fs::create_dir_all(&dir).map_err(|e| StoreError::Db(msg::attachments_dir_error(&e)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    let final_path = dir.join(&sha);
    if final_path.is_file() {
        return Ok(sha);
    }
    let tmp_path = dir.join(format!("{sha}.tmp.{}", crate::session::new_id()));
    let mut file = fs::File::create(&tmp_path)
        .map_err(|e| StoreError::Db(msg::attachment_create_error(&e)))?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = fs::remove_file(&tmp_path);
        return Err(StoreError::Db(msg::attachment_write_error(&e)));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    if let Err(e) = fs::rename(&tmp_path, &final_path) {
        let _ = fs::remove_file(&tmp_path);
        if !final_path.is_file() {
            return Err(StoreError::Db(msg::attachment_rename_error(&e)));
        }
    }
    Ok(sha)
}

fn read_file(data_dir: &Path, sha256: &str) -> Result<Option<Vec<u8>>, StoreError> {
    let Some(path) = blob_path(data_dir, sha256) else {
        return Ok(None);
    };
    match fs::read(&path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(StoreError::Db(msg::attachment_read_error(&e))),
    }
}

impl Db {
    /// Best-effort post-commit cleanup: a failure here must never turn an
    /// already-committed mutation into an error.
    pub(super) fn cleanup_unreferenced_shas(&self, candidates: &[String]) {
        if let Err(err) = self.unlink_unreferenced_shas(candidates) {
            tracing::warn!(err = %err, "post-commit attachment cleanup failed");
        }
    }

    /// Remove content-addressed files whose metadata refcount reached zero.
    /// Runs after the owning transaction commits so rolled-back writes never
    /// unlink live blobs. Refcount lookup + unlink are one serialized writer
    /// job; the blocking syscall is awaited on the blocking pool.
    pub(super) fn unlink_unreferenced_shas(&self, candidates: &[String]) -> Result<(), StoreError> {
        let mut seen = HashSet::new();
        let unique: Vec<String> = candidates
            .iter()
            .filter(|sha| is_valid_sha256(sha) && seen.insert((*sha).clone()))
            .cloned()
            .collect();
        if unique.is_empty() {
            return Ok(());
        }
        let data_dir = self.data_dir.clone();
        // Serialize refcount check *and* unlink inside one writer-lane job so a
        // concurrent identical-content upload cannot deduplicate onto a file
        // that is deleted between the refcount check and rename/commit. The
        // blocking syscall runs on the blocking pool while the writer awaits it.
        self.write_no_tx(move |session| async move {
            let placeholders = std::iter::repeat_n("?", unique.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT sha256, COUNT(*) FROM attachments WHERE sha256 IN ({placeholders}) GROUP BY sha256"
            );
            let params: Vec<SqlVal> = unique.iter().map(SqlVal::from).collect();
            let rows = session.fetch_all(&sql, &params).await?;
            let mut refcounts: HashMap<String, i64> = HashMap::new();
            for row in rows {
                refcounts.insert(row.text(0)?, row.i64(1)?);
            }
            let mut paths = Vec::new();
            for sha in unique {
                if refcounts.get(&sha).copied().unwrap_or(0) == 0 {
                    if let Some(path) = blob_path(&data_dir, &sha) {
                        paths.push(path);
                    }
                }
            }
            if paths.is_empty() {
                return Ok(());
            }
            let result = tokio::task::spawn_blocking(move || {
                for path in paths {
                    match fs::remove_file(&path) {
                        Ok(()) => {}
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(e) => {
                            tracing::warn!(path = %path.display(), err = %e, "attachment unlink failed")
                        }
                    }
                }
            })
            .await;
            if let Err(err) = result {
                tracing::warn!(err = %err, "attachment unlink blocking task failed");
            }
            Ok(())
        })
    }

    /// Persist a validated uploaded image as a content-addressed
    /// file under `DATA_DIR/attachments/`, keeping metadata and quota bounds in SQL.
    /// Returns `None` when static bounds fail or the attachment store is full.
    pub fn store_attachment(
        &self,
        owner: &str,
        mime: &str,
        width: u32,
        height: u32,
        bytes: &[u8],
        created_at: i64,
    ) -> Result<Option<AttachmentMeta>, StoreError> {
        let mime_ok = matches!(mime, "image/png" | "image/jpeg" | "image/webp");
        if !mime_ok
            || owner.is_empty()
            || owner.len() > 64
            || width == 0
            || height == 0
            || width > ATTACHMENT_MAX_EDGE
            || height > ATTACHMENT_MAX_EDGE
            || (width as u64) * (height as u64) > ATTACHMENT_MAX_PIXELS
            || bytes.is_empty()
            || bytes.len() > ATTACHMENT_MAX_BYTES
            || created_at <= 0
        {
            return Ok(None);
        }
        let max_total = self.max_attachment_total_bytes.load(Ordering::Relaxed);
        let data_dir = self.data_dir.clone();
        let bytes_owned = bytes.to_vec();
        let expected_sha = sha256_hex(bytes);
        let owner = owner.to_string();
        let mime = mime.to_string();
        let size_usize = bytes.len();
        let size = size_usize as i64;
        // File creation runs inside the serialized writer job so it cannot
        // interleave with an unlink refcount check.
        let result = self.write(move |session| async move {
            // Keep ordering on the writer lane, but run blocking create/fsync/
            // rename on the blocking pool so DB reads keep progressing.
            let sha_for_tx = tokio::task::spawn_blocking(move || {
                write_file_atomic(&data_dir, &bytes_owned)
            })
            .await
            .map_err(|e| StoreError::Db(msg::attachment_write_task_error(&e)))??;
            let space = crate::persistence::SPACE_ID;
            let cutoff = created_at.saturating_sub(ATTACHMENT_ORPHAN_MS);
            let stale_rows = session
                .fetch_all(
                    "SELECT sha256 FROM attachments WHERE space_id = ?
                     AND sha256 <> ''
                     AND (
                        (message_id = '' AND created_at < ?)
                        OR (message_id <> '' AND NOT EXISTS (
                            SELECT 1 FROM chat_history h
                            WHERE h.space_id = attachments.space_id AND h.attachment_id = attachments.id
                        ))
                     )",
                    &[space.into(), cutoff.into()],
                )
                .await?;
            let mut swept: Vec<String> = stale_rows
                .into_iter()
                .map(|row| row.text(0))
                .collect::<Result<_, _>>()?;
            // Sweep abandoned/unattached uploads before enforcing caps.
            session
                .execute(
                    "DELETE FROM attachments WHERE space_id = ? AND message_id = '' AND created_at < ?",
                    &[space.into(), cutoff.into()],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM attachments WHERE space_id = ? AND message_id <> ''
                     AND NOT EXISTS (
                        SELECT 1 FROM chat_history h
                        WHERE h.space_id = attachments.space_id AND h.attachment_id = attachments.id
                     )",
                    &[space.into()],
                )
                .await?;
            let size_rows = session
                .fetch_all(
                    "SELECT size FROM attachments WHERE space_id = ?",
                    &[space.into()],
                )
                .await?;
            let count = size_rows.len() as i64;
            let mut total: i64 = 0;
            for row in &size_rows {
                total = total.saturating_add(row.i64(0)?);
            }
            if count >= ATTACHMENT_MAX_COUNT || total.saturating_add(size) > max_total {
                swept.push(sha_for_tx);
                return Ok((None, swept));
            }
            let id = crate::session::new_id();
            let meta = AttachmentMeta {
                id: id.clone(),
                mime: mime.clone(),
                width,
                height,
                size: size_usize,
            };
            session
                .execute(
                    "INSERT INTO attachments
                       (id, space_id, owner_username, mime, width, height, size, bytes, created_at, message_id, sha256)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)",
                    &[
                        id.into(),
                        space.into(),
                        owner.into(),
                        mime.into(),
                        i64::from(width).into(),
                        i64::from(height).into(),
                        size.into(),
                        Vec::<u8>::new().into(),
                        created_at.into(),
                        sha_for_tx.clone().into(),
                    ],
                )
                .await?;
            Ok((Some(meta), swept))
        });
        match result {
            Ok((meta, swept)) => {
                self.cleanup_unreferenced_shas(&swept);
                Ok(meta)
            }
            Err(err) => {
                self.cleanup_unreferenced_shas(&[expected_sha]);
                Err(err)
            }
        }
    }

    /// Confirm an unbound upload belongs to `owner` and has not expired,
    /// returning its public metadata for binding into a chat message.
    pub fn validate_attachment(
        &self,
        id: &str,
        owner: &str,
        now_ms: i64,
    ) -> Result<Option<AttachmentMeta>, StoreError> {
        let id = id.to_string();
        let owner = owner.to_string();
        if id.is_empty() || id.len() > 64 || owner.is_empty() || owner.len() > 64 {
            return Ok(None);
        }
        self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT id, mime, width, height, size FROM attachments
                     WHERE space_id = ? AND id = ? AND owner_username = ?
                       AND message_id = '' AND created_at >= ?",
                    &[
                        crate::persistence::SPACE_ID.into(),
                        id.into(),
                        owner.into(),
                        now_ms.saturating_sub(ATTACHMENT_ORPHAN_MS).into(),
                    ],
                )
                .await?;
            row.map(|row| {
                Ok(AttachmentMeta {
                    id: row.text(0)?,
                    mime: row.text(1)?,
                    width: row.i64(2)?.max(0) as u32,
                    height: row.i64(3)?.max(0) as u32,
                    size: row.i64(4)?.max(0) as usize,
                })
            })
            .transpose()
        })
    }

    /// Fetch an uploaded image's bytes + metadata (content-
    /// addressed file under `DATA_DIR/attachments/`, with pre-v9 BLOB fallback).
    pub fn get_attachment(&self, id: &str) -> Result<Option<StoredAttachment>, StoreError> {
        if id.is_empty() || id.len() > 64 {
            return Ok(None);
        }
        let id = id.to_string();
        let data_dir = self.data_dir.clone();
        let row = self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT id, mime, width, height, size, sha256, bytes FROM attachments
                     WHERE space_id = ? AND id = ?",
                    &[crate::persistence::SPACE_ID.into(), id.into()],
                )
                .await?;
            row.map(|row| {
                Ok::<_, StoreError>((
                    AttachmentMeta {
                        id: row.text(0)?,
                        mime: row.text(1)?,
                        width: row.i64(2)?.max(0) as u32,
                        height: row.i64(3)?.max(0) as u32,
                        size: row.i64(4)?.max(0) as usize,
                    },
                    row.text(5)?,
                    row.bytes(6)?,
                ))
            })
            .transpose()
        })?;
        let Some((meta, sha, legacy_bytes)) = row else {
            return Ok(None);
        };
        let bytes = if !sha.is_empty() {
            match read_file(&data_dir, &sha)? {
                Some(disk) => disk,
                None => return Ok(None),
            }
        } else {
            legacy_bytes
        };
        Ok(Some(StoredAttachment { meta, bytes }))
    }
}
