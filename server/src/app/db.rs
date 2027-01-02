//! Configurable SQL persistence (logical schema remains defined by
//! the versioned migrations): runtime-selectable SQLite/PostgreSQL/MySQL
//! through one SQLx `Any` query layer, dialect-aware schema migrations, one
//! serialized owner transaction stream, a bounded concurrent read pool,
//! fail-closed legacy JSON import and the 90-day masked audit trail.
//!
//! Tables: accounts (versioned look + hue), hashed sessions, hashed invites
//! with usage records, bans, claims, durable co-moderators, bounded Messages
//! history + reactions + attachments, maps, bookings, reset/guest records and
//! the audit trail. Positions, Nearby chat and whispers stay ephemeral in the
//! Space actor.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::accounts::AccountError;
use crate::messages::db as msg;
use crate::persistence::StoreError;

#[path = "db_sql.rs"]
mod db_sql;
use db_sql::SqlSession;
pub use db_sql::{redact_url, DatabaseBackend, DatabaseSettings};

#[path = "db_accounts.rs"]
mod db_accounts;
#[path = "db_attachments.rs"]
mod db_attachments;
pub use db_attachments::{attachment_dir, ReadyAttachment};
#[path = "db_chat.rs"]
mod db_chat;
#[path = "db_collab.rs"]
mod db_collab;
pub use db_collab::{
    BookingRow, CreateBookingOutcome, EmailVerificationTokenCreated, EmailVerifyOutcome,
    ResetTokenCreated,
};
#[path = "db_core.rs"]
mod db_core;
#[path = "db_import.rs"]
mod db_import;
#[path = "db_maps.rs"]
mod db_maps;
#[path = "db_pod_decor.rs"]
mod db_pod_decor;
pub use db_pod_decor::PodDecorRow;
#[path = "db_messages.rs"]
mod db_messages;
pub use db_messages::{
    canonical_dm_thread_key, canonical_group_thread_key, is_valid_dm_thread_key, AttachmentAccess,
    DmThreadSummary,
};
#[path = "db_migrations.rs"]
mod db_migrations;
#[path = "db_support.rs"]
mod db_support;

const DB_FILE: &str = "voffice.sqlite3";
/// Shared projection for history rows joined with their bound attachment.
const CHAT_HISTORY_SELECT: &str = "SELECT h.id, h.channel, h.room_id, h.message_id, h.ts, h.name, h.hue, h.text, h.username, h.edited_ts, a.id, a.mime, a.width, a.height, a.size, h.reply_to FROM chat_history h LEFT JOIN attachments a ON a.space_id = h.space_id AND a.id = h.attachment_id";
pub const AUDIT_RETENTION_SECS: i64 = 90 * 24 * 3600;
/// Bounded chat history: 30-day wall retention, 300 newest rows
/// per channel/room, configurable 20,000 newest rows globally by default, and a hard store-row
/// byte ceiling matching the 512-glyph wire limit (UTF-8 ≤ 4 bytes/glyph).
pub const CHAT_HISTORY_RETENTION_MS: i64 = 30 * 24 * 3600 * 1000;
pub const CHAT_HISTORY_MAX_PER_CHANNEL: i64 = 300;
/// Generous disk-ceiling quota across threads (per-thread 300 + 30d TTL
/// govern normal retention; overridable via `VOFFICE_CHAT_HISTORY_MAX_TOTAL`).
pub const CHAT_HISTORY_MAX_TOTAL: i64 = 20_000;
pub const CHAT_HISTORY_MAX_TEXT_BYTES: usize = 2048;
/// Bounded reactions: per-message distinct/organic rows and global ceiling.
pub const CHAT_REACTION_MAX_PER_MESSAGE: i64 = 50;
pub const CHAT_REACTION_MAX_TOTAL: i64 = 50_000;
/// Bounded image attachments (bytes live under DATA_DIR/attachments/).
pub const ATTACHMENT_MAX_BYTES: usize = crate::protocol::limits::ATTACHMENT_MAX_BYTES;
pub const ATTACHMENT_MAX_EDGE: u32 = crate::protocol::limits::ATTACHMENT_MAX_EDGE;
pub const ATTACHMENT_MAX_PIXELS: u64 = 24_000_000;
pub const ATTACHMENT_TOTAL_MAX_BYTES: i64 = 32 * 1024 * 1024;
pub const ATTACHMENT_MAX_COUNT: i64 = 128;
/// Unattached uploads are orphaned after one hour (cleanup runs on store).
pub const ATTACHMENT_ORPHAN_MS: i64 = 60 * 60 * 1000;

/// Tunable SQL pool & local-storage bounds.
#[derive(Debug, Clone, Copy)]
pub struct DbConfig {
    pub read_pool_size: usize,
    pub attachment_max_total_bytes: i64,
    pub chat_history_max_total: i64,
}

impl Default for DbConfig {
    fn default() -> Self {
        Self {
            read_pool_size: 4,
            attachment_max_total_bytes: ATTACHMENT_TOTAL_MAX_BYTES,
            chat_history_max_total: CHAT_HISTORY_MAX_TOTAL,
        }
    }
}

pub(super) type InviteState = (Option<i64>, i64, Option<i64>, Option<i64>, String);
pub(super) type SessionTuple = (String, String, String, bool, i64, i64);

/// Fat-free handle to the configurable SQL engine.
#[derive(Clone)]
pub struct Db {
    engine: db_sql::EngineHandle,
    data_dir: PathBuf,
    fail_next_replaces: Arc<AtomicUsize>,
    max_attachment_total_bytes: Arc<AtomicI64>,
    max_chat_history_total: Arc<AtomicI64>,
    chat_appends: Arc<AtomicUsize>,
}

/// Durable co-moderator role grant (account-level, persisted).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModeratorRow {
    pub username: String,
    pub granted_at: i64,
    pub granted_by: String,
}

/// Map Editor active map revision row (single active map today,
/// keyed by (space_id, map_id) for future multi-map support).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MapRow {
    pub map_id: String,
    pub revision: i64,
    pub name: String,
    pub profile: String,
    pub spec_json: String,
    pub map_doc_json: String,
    pub fixtures_json: String,
    pub is_active: bool,
    pub updated_at: i64,
    pub updated_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InviteRow {
    pub id: String,
    pub label: String,
    pub created_at: i64,
    pub expires_at: Option<i64>,
    pub max_uses: Option<i64>,
    pub uses: i64,
    pub revoked_at: Option<i64>,
    pub created_by: String,
    pub kind: String,
    /// JSON array string of allowed logical Region ids (guest passes only).
    pub allowed_region_ids: String,
}

#[derive(Debug, Clone)]
pub struct InviteCreated {
    pub id: String,
    /// plaintext token: shown once at creation, only its hash is stored
    pub token: String,
    pub label: String,
    pub expires_at: i64,
    pub max_uses: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreateOutcome {
    Created,
    Taken,
    EmailTaken,
    InviteInvalid,
}

#[derive(Debug, Clone)]
pub enum CreateWithVerificationOutcome {
    Created(EmailVerificationTokenCreated),
    Taken,
    EmailTaken,
    InviteInvalid,
}

/// One persisted chat history row. `seq` is the internal
/// monotonic ordering key used as the pagination tie-breaker with `ts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatHistoryRow {
    pub seq: i64,
    pub channel: String,
    pub room: String,
    pub message_id: String,
    pub ts: i64,
    pub name: String,
    pub hue: String,
    pub text: String,
    /// Durable author handle (owner check for edit/delete).
    pub username: String,
    /// Epoch-ms of the last edit (0 = never edited).
    pub edited_ts: i64,
    /// Attached image metadata joined from `attachments`.
    pub attachment: Option<AttachmentMeta>,
    /// Optional parent message id for quote-replies.
    pub reply_to: String,
}

/// Public metadata for an uploaded image (content-addressed bytes live
/// under `DATA_DIR/attachments/<sha256>`; SQL holds metadata/sha256, with an
/// inline BLOB fallback only for pre-v9 rows).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentMeta {
    pub id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
    pub size: usize,
}

#[derive(Debug, Clone)]
pub struct StoredAttachment {
    pub meta: AttachmentMeta,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Default)]
pub struct ChatSearchPage {
    /// Newest-first matches (caller orders for display as needed).
    pub items: Vec<ChatHistoryRow>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct ChatHistoryQuery {
    pub channel: String,
    pub room: String,
    /// Exclusive descending cursor (`next_before_ts`, `next_before_seq`);
    /// `before_ts == 0` starts from the newest retained row.
    pub before_ts: i64,
    pub before_seq: i64,
    pub limit: usize,
    /// Wall-clock epoch-ms used for the retention cutoff filter.
    pub now_ms: i64,
}

#[derive(Debug, Clone)]
pub struct ChatHistoryPage {
    /// Ascending oldest→newest page.
    pub items: Vec<ChatHistoryRow>,
    pub has_more: bool,
    pub next_before_ts: u64,
    pub next_before_seq: u64,
}

/// Aggregated reaction state for one message + emoji, personalized for the
/// requesting viewer (`mine` = viewer has toggled this emoji).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatReactionCount {
    pub emoji: String,
    pub count: u32,
    pub mine: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemberSummaryRow {
    pub username: String,
    pub display_name: String,
    pub hue: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditRow {
    pub ts: i64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub detail: String,
}

pub(super) fn escape_like(query: &str) -> String {
    let mut out = String::with_capacity(query.len() * 2);
    for ch in query.chars() {
        match ch {
            '!' | '%' | '_' => {
                out.push('!');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// SHA-256 hex of an opaque high-entropy bearer token (session cookie or
/// invitation code). Only this hash is persisted; raw tokens never are.
pub fn hash_token(raw: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"voffice-token-v1:");
    h.update(raw.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) fn random_token(bytes_len: usize) -> String {
    use rand::RngCore;
    let mut bytes = vec![0u8; bytes_len];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub(super) const ACCOUNT_SELECT_COLUMNS: &str = "username, display_name, hue, password_hash, is_admin, look_version, look_json, created_at, email, email_verified_at";

fn account_from_sql_row(row: &db_sql::SqlRow) -> Result<crate::accounts::AccountRow, StoreError> {
    Ok(crate::accounts::AccountRow {
        username: row.text(0)?,
        display_name: row.text(1)?,
        hue: row.text(2)?,
        password_hash: row.text(3)?,
        is_admin: row.bool(4)?,
        look_version: row.i64(5)?.max(0) as u32,
        look_json: row.text(6)?,
        created_at: row.i64(7)?.max(0) as u64,
        email: row.opt_text(8)?,
        email_verified_at: row.opt_i64(9)?,
    })
}

fn sqlite_file_from_url(url: &str) -> Option<PathBuf> {
    let rest = url
        .strip_prefix("sqlite://")
        .or_else(|| url.strip_prefix("sqlite:"))?;
    let raw = rest.split('?').next().unwrap_or("");
    if raw.is_empty() || raw == ":memory:" {
        return None;
    }
    let mut bytes = Vec::with_capacity(raw.len());
    let raw_bytes = raw.as_bytes();
    let mut i = 0;
    while i < raw_bytes.len() {
        if raw_bytes[i] == b'%' && i + 2 < raw_bytes.len() {
            let hex = std::str::from_utf8(&raw_bytes[i + 1..i + 3]).ok()?;
            let byte = u8::from_str_radix(hex, 16).ok()?;
            bytes.push(byte);
            i += 3;
        } else {
            bytes.push(raw_bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(bytes).ok().map(PathBuf::from)
}

impl Db {
    pub fn path(data_dir: &Path) -> PathBuf {
        data_dir.join(DB_FILE)
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Selected runtime backend (`sqlite`, `postgres`, or `mysql`).
    pub fn backend(&self) -> DatabaseBackend {
        self.engine.backend()
    }

    /// Open/migrate the default embedded SQLite database.
    pub fn open(data_dir: &Path) -> Result<Self, StoreError> {
        Self::open_with_config(data_dir, DbConfig::default())
    }

    /// Open/migrate SQLite with explicit read-pool and disk quota settings.
    pub fn open_with_config(data_dir: &Path, cfg: DbConfig) -> Result<Self, StoreError> {
        Self::open_inner(data_dir, cfg, DatabaseSettings::sqlite_default(), None)
    }

    /// Open/migrate the configured backend. Existing `Db:open`
    /// call sites/tests keep the embedded SQLite default.
    pub fn open_from_settings(
        data_dir: &Path,
        cfg: DbConfig,
        settings: &DatabaseSettings,
    ) -> Result<Self, StoreError> {
        Self::open_inner(data_dir, cfg, settings.clone(), None)
    }

    fn open_inner(
        data_dir: &Path,
        cfg: DbConfig,
        settings: DatabaseSettings,
        max_migration: Option<i64>,
    ) -> Result<Self, StoreError> {
        std::fs::create_dir_all(data_dir)
            .map_err(|e| StoreError::Load(msg::data_dir_error(&data_dir.display(), &e)))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(data_dir, std::fs::Permissions::from_mode(0o700));
        }
        let url = settings.resolve_url(data_dir)?;
        let backend = settings.backend;
        let dialect = backend.dialect();
        let sqlite_file = if backend == DatabaseBackend::Sqlite {
            match settings.url.as_deref() {
                Some(url) => sqlite_file_from_url(url),
                None => Some(Self::path(data_dir)),
            }
        } else {
            None
        };
        let import_dir = data_dir.to_path_buf();
        let migration_limit = max_migration.unwrap_or(i64::MAX);
        let setup: db_sql::SetupJob = Box::new(move |pool, dialect| {
            Box::pin(async move {
                if let Some(path) = sqlite_file.as_ref() {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ =
                            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
                    }
                    #[cfg(not(unix))]
                    let _ = path;
                }
                db_migrations::migrate(&pool, dialect, migration_limit).await?;
                if dialect == db_sql::Dialect::Sqlite {
                    db_import::import_json_if_needed(&pool, &import_dir).await?;
                }
                Ok(())
            })
        });
        let engine = db_sql::start_engine(url, backend, dialect, cfg.read_pool_size, setup)?;
        Ok(Db {
            engine,
            data_dir: data_dir.to_path_buf(),
            fail_next_replaces: Arc::new(AtomicUsize::new(0)),
            max_attachment_total_bytes: Arc::new(AtomicI64::new(cfg.attachment_max_total_bytes)),
            max_chat_history_total: Arc::new(AtomicI64::new(cfg.chat_history_max_total)),
            chat_appends: Arc::new(AtomicUsize::new(0)),
        })
    }

    #[cfg(test)]
    pub(super) fn open_at_migration_for_test(
        data_dir: &Path,
        version: i64,
    ) -> Result<Self, StoreError> {
        Self::open_inner(
            data_dir,
            DbConfig::default(),
            DatabaseSettings::sqlite_default(),
            Some(version),
        )
    }

    fn read<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.engine.submit_read(f)
    }

    fn write<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.engine.submit_write(f)
    }
    /// Serialized writer-lane maintenance operation **without** a SQL
    /// transaction; only for non-rollback-critical work (content-addressed
    /// blob refcount/unlink and SQLite `VACUUM INTO` backups). Ordinary writes
    /// must use `write` so failures roll back and poisoned connections discard.
    fn write_no_tx<T, F, Fut>(&self, f: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(SqlSession) -> Fut + Send + 'static,
        Fut: std::future::Future<Output = Result<T, StoreError>> + Send + 'static,
    {
        self.engine.submit_write_no_tx(f)
    }

    /// Test-only fault injection: the next `n` snapshot replacements fail
    /// with a write error (exercises retry/dirty-state retention).
    #[doc(hidden)]
    pub fn inject_replace_failures(&self, n: usize) {
        self.fail_next_replaces.store(n, Ordering::SeqCst);
    }

    pub(super) fn take_injected_failure(&self) -> Option<StoreError> {
        let mut cur = self.fail_next_replaces.load(Ordering::SeqCst);
        while cur > 0 {
            match self.fail_next_replaces.compare_exchange_weak(
                cur,
                cur - 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => return Some(StoreError::Write(msg::INJECTED_WRITE_FAILURE.into())),
                Err(next) => cur = next,
            }
        }
        None
    }

    /// Online SQLite backup into a destination file (ops backup script/test
    /// seam); file is created 0600 on unix. Only the embedded SQLite backend
    /// supports `.backup`; managed SQL backends use their native backup tools.
    pub fn backup_to(&self, dest: &Path) -> Result<(), StoreError> {
        if self.backend() != DatabaseBackend::Sqlite {
            return Err(StoreError::Write(msg::backup_unsupported(&self.backend())));
        }
        let dest = dest.to_path_buf();
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| StoreError::Write(msg::backup_dir_error(&e)))?;
        }
        let dest_for_job = dest.clone();
        self.engine.submit_write_no_tx(move |session| {
            Box::pin(async move {
                if dest_for_job.exists() {
                    let existing = dest_for_job.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = std::fs::remove_file(existing);
                    })
                    .await;
                }
                let dest_text = dest_for_job
                    .to_str()
                    .ok_or_else(|| StoreError::Write(msg::BACKUP_DEST_NOT_UTF8.into()))?
                    .to_string();
                session
                    .execute("VACUUM INTO ?", &[dest_text.into()])
                    .await?;
                Ok(())
            })
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600))
                .map_err(|e| StoreError::Write(msg::backup_chmod_error(&e)))?;
        }
        Ok(())
    }

    /// Internal test seam: run one raw SQL statement on any backend dialect.
    #[cfg(test)]
    pub fn test_execute_sql(&self, sql: &str) -> Result<(), StoreError> {
        let sql = sql.to_string();
        self.write(move |session| async move { session.execute_raw(&sql).await })
    }
}

/// Convenience mapped errors for account operations.
pub fn account_err(e: StoreError) -> AccountError {
    AccountError::Load(e.to_string())
}

#[cfg(test)]
#[path = "db_tests.rs"]
mod tests;
