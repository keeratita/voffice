//! First-boot legacy JSON store importer, executed only for the
//! embedded SQLite backend. Copies legacy `accounts.json`, `bans.json`,
//! `claims.json` into a safety backup first and marks the `meta` table so the
//! import runs once, under an immediate transaction to serialize concurrent
//! boots.

use std::path::Path;

use sqlx::AnyPool;

use super::db_sql::{Dialect, SqlSession, SqlVal};
use super::now_secs;
use crate::accounts::AccountRow;
use crate::messages::db as msg;
use crate::persistence::{BanRow, ClaimRow, StoreError, SPACE_ID};
use crate::session::hue_of;

pub(super) async fn import_json_if_needed(pool: &AnyPool, dir: &Path) -> Result<(), StoreError> {
    let session = SqlSession::acquire(pool.clone(), Dialect::Sqlite).await?;
    session.execute_raw("BEGIN IMMEDIATE").await?;
    // SQLite accepts the double-quoted `"key"` identifier; this importer runs
    // only for the embedded SQLite backend.
    const MARKER_QUERY: &str = "SELECT COUNT(*) FROM meta WHERE \"key\" = 'json_imported'";
    let result: Result<(), StoreError> = async {
        let imported = session
            .fetch_optional(MARKER_QUERY, &[])
            .await?
            .map(|row| row.i64(0))
            .transpose()?
            .unwrap_or(0);
        if imported > 0 {
            return Ok(());
        }
        let files = ["accounts.json", "bans.json", "claims.json"];
        let present: Vec<&str> = files
            .iter()
            .copied()
            .filter(|name| dir.join(name).exists())
            .collect();
        if !present.is_empty() {
            let backup_dir = dir.join("pre-sqlite-backup");
            std::fs::create_dir_all(&backup_dir)
                .map_err(|e| StoreError::Load(msg::backup_dir_error(&e)))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ =
                    std::fs::set_permissions(&backup_dir, std::fs::Permissions::from_mode(0o700));
            }
            for name in &present {
                let dst = backup_dir.join(name);
                if !dst.exists() {
                    std::fs::copy(dir.join(name), &dst)
                        .map_err(|e| StoreError::Load(msg::backup_file_error(name, &e)))?;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(
                            &dst,
                            std::fs::Permissions::from_mode(0o600),
                        );
                    }
                }
            }
        }
        let read_rows = |name: &str| -> Result<Vec<serde_json::Value>, StoreError> {
            match std::fs::read_to_string(dir.join(name)) {
                Ok(text) if text.trim().is_empty() => Ok(Vec::new()),
                Ok(text) => serde_json::from_str(&text)
                    .map_err(|e| StoreError::Load(msg::path_error(&dir.join(name).display(), &e))),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
                Err(e) => Err(StoreError::Load(msg::path_error(
                    &dir.join(name).display(),
                    &e,
                ))),
            }
        };
        let accounts_raw = read_rows("accounts.json")?;
        let bans_raw = read_rows("bans.json")?;
        let claims_raw = read_rows("claims.json")?;

        for raw in accounts_raw {
            let mut row: AccountRow = serde_json::from_value(raw)
                .map_err(|e| StoreError::Load(msg::import_row_error("accounts.json", &e)))?;
            if row.hue.is_empty() {
                row.hue = hue_of(&row.display_name);
            }
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM accounts WHERE username = ?",
                    &[row.username.clone().into()],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists > 0 {
                continue;
            }
            session
                .execute(
                    "INSERT INTO accounts (username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    &[
                        row.username.into(),
                        row.display_name.into(),
                        row.hue.into(),
                        row.password_hash.into(),
                        (row.is_admin as i64).into(),
                        i64::from(row.look_version).into(),
                        row.look_json.into(),
                        (row.created_at as i64).into(),
                    ],
                )
                .await?;
        }
        for raw in bans_raw {
            let mut row: BanRow = serde_json::from_value(raw)
                .map_err(|e| StoreError::Load(msg::import_row_error("bans.json", &e)))?;
            if row.space_id != SPACE_ID {
                continue;
            }
            if row.username.is_empty() {
                row.username = row.name.clone();
            }
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM bans WHERE space_id = ? AND username = ?",
                    &[
                        SqlVal::from(SPACE_ID),
                        SqlVal::from(&row.username),
                    ],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists > 0 {
                continue;
            }
            session
                .execute(
                    "INSERT INTO bans (space_id, username, name, hue, banned_at) VALUES (?, ?, ?, ?, ?)",
                    &[
                        row.space_id.into(),
                        row.username.into(),
                        row.name.into(),
                        row.hue.into(),
                        (row.banned_at as i64).into(),
                    ],
                )
                .await?;
        }
        for raw in claims_raw {
            let mut row: ClaimRow = serde_json::from_value(raw)
                .map_err(|e| StoreError::Load(msg::import_row_error("claims.json", &e)))?;
            if row.space_id != SPACE_ID {
                continue;
            }
            if row.username.is_empty() {
                row.username = row.name.clone();
            }
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM claims WHERE space_id = ? AND region_id = ?",
                    &[
                        SqlVal::from(SPACE_ID),
                        SqlVal::from(&row.region_id),
                    ],
                )
                .await?
                .map(|r| r.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists > 0 {
                continue;
            }
            session
                .execute(
                    "INSERT INTO claims (space_id, region_id, username, name, hue, claimed_at, locked)
                     VALUES (?, ?, ?, ?, ?, ?, ?)",
                    &[
                        row.space_id.into(),
                        row.region_id.into(),
                        row.username.into(),
                        row.name.into(),
                        row.hue.into(),
                        (row.claimed_at as i64).into(),
                        i64::from(row.locked).into(),
                    ],
                )
                .await?;
        }
        let marker = now_secs().to_string();
        session
            .execute("INSERT INTO meta VALUES ('json_imported', ?)", &[marker.into()])
            .await
            .map_err(|e| StoreError::Load(msg::import_marker_error(&e)))?;
        Ok(())
    }
    .await;
    match result {
        Ok(()) => {
            session
                .commit()
                .await
                .map_err(|e| StoreError::Load(msg::import_commit_error(&e)))?;
            Ok(())
        }
        Err(err) => {
            let _ = session.rollback().await;
            Err(err)
        }
    }
}
