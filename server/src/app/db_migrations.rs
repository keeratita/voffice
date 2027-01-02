//! Dialect-aware schema migrations: versions 1–14 map 1:1 across
//! SQLite, PostgreSQL and MySQL. The original SQLite DDL is preserved verbatim
//! so existing embedded databases upgrade identically; PostgreSQL/MySQL use
//! their native key/index types while keeping the same logical schema.

use std::collections::HashSet;

use sqlx::AnyPool;

use super::db_sql::{Dialect, SqlSession, SqlVal};
use super::now_secs;
use crate::messages::db as msg;
use crate::persistence::StoreError;

const SQLITE_MIGRATIONS: &[(i64, &str)] = &[
    (
        1,
        r#"
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS accounts (
            username TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            hue TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            is_admin INTEGER NOT NULL DEFAULT 0,
            look_version INTEGER NOT NULL DEFAULT 1,
            look_json TEXT NOT NULL DEFAULT '{}',
            created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            display_name TEXT NOT NULL,
            hue TEXT NOT NULL,
            is_admin INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE TABLE IF NOT EXISTS bans (
            space_id TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            banned_at INTEGER NOT NULL,
            PRIMARY KEY (space_id, username)
        );
        CREATE TABLE IF NOT EXISTS claims (
            space_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            claimed_at INTEGER NOT NULL,
            PRIMARY KEY (space_id, region_id)
        );
        CREATE TABLE IF NOT EXISTS invites (
            id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            expires_at INTEGER,
            max_uses INTEGER,
            uses INTEGER NOT NULL DEFAULT 0,
            revoked_at INTEGER,
            created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS invite_uses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_hash TEXT NOT NULL,
            username TEXT NOT NULL,
            used_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts INTEGER NOT NULL,
            actor TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            target TEXT NOT NULL DEFAULT '',
            detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
        "#,
    ),
    (
        2,
        r#"
        CREATE TABLE IF NOT EXISTS chat_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            space_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            room_id TEXT NOT NULL DEFAULT '',
            message_id TEXT NOT NULL DEFAULT '',
            ts INTEGER NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_history_scope
            ON chat_history(space_id, channel, room_id, ts DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_chat_history_order
            ON chat_history(space_id, ts DESC, id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_history_msgid
            ON chat_history(space_id, channel, room_id, message_id)
            WHERE message_id <> '';
        "#,
    ),
    (
        3,
        r#"
        ALTER TABLE claims ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
        "#,
    ),
    (
        4,
        r#"
        ALTER TABLE chat_history ADD COLUMN username TEXT NOT NULL DEFAULT '';
        ALTER TABLE chat_history ADD COLUMN edited_ts INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE chat_history ADD COLUMN attachment_id TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS chat_reactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            space_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            room_id TEXT NOT NULL DEFAULT '',
            message_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            hue TEXT NOT NULL DEFAULT '',
            ts INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_reactions_unique
            ON chat_reactions(space_id, channel, room_id, message_id, emoji, username);
        CREATE INDEX IF NOT EXISTS idx_chat_reactions_message
            ON chat_reactions(space_id, channel, room_id, message_id, emoji);
        CREATE INDEX IF NOT EXISTS idx_chat_reactions_order
            ON chat_reactions(space_id, ts ASC, id ASC);
        CREATE TABLE IF NOT EXISTS attachments (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            owner_username TEXT NOT NULL,
            mime TEXT NOT NULL,
            width INTEGER NOT NULL,
            height INTEGER NOT NULL,
            size INTEGER NOT NULL,
            bytes BLOB NOT NULL,
            created_at INTEGER NOT NULL,
            message_id TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_attachments_order
            ON attachments(space_id, created_at ASC, id ASC);
        CREATE INDEX IF NOT EXISTS idx_attachments_message
            ON attachments(space_id, message_id);
        "#,
    ),
    (
        5,
        r#"
        CREATE TABLE IF NOT EXISTS moderators (
            space_id TEXT NOT NULL,
            username TEXT NOT NULL,
            granted_at INTEGER NOT NULL,
            granted_by TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, username)
        );
        "#,
    ),
    (
        6,
        r#"
        -- Region chat is ephemeral RAM-only session chat.
        -- Purge any legacy persisted Region rows and their reactions/images.
        DELETE FROM chat_reactions WHERE channel = 'region';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'region' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'region')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'region'
         );
        DELETE FROM chat_history WHERE channel = 'region';
        "#,
    ),
    (
        7,
        r#"
        -- Map Editor: one active map per Space with room for future
        -- multi-map rows keyed by (space_id, map_id).
        CREATE TABLE IF NOT EXISTS maps (
            space_id TEXT NOT NULL,
            map_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            name TEXT NOT NULL,
            profile TEXT NOT NULL DEFAULT 'custom',
            spec_json TEXT NOT NULL,
            map_doc_json TEXT NOT NULL,
            fixtures_json TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            updated_at INTEGER NOT NULL,
            updated_by TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, map_id)
        );
        CREATE INDEX IF NOT EXISTS idx_maps_active ON maps(space_id, is_active);
        "#,
    ),
    (
        8,
        r#"
        -- Collaboration + Messages schema baseline:
        -- durable DM thread member ACLs, retire legacy Everyone rows, reset
        -- tokens, guest passes and scheduled desk bookings.
        CREATE TABLE IF NOT EXISTS dm_threads (
            space_id TEXT NOT NULL,
            thread_key TEXT NOT NULL,
            username TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (space_id, thread_key, username)
        );
        CREATE INDEX IF NOT EXISTS idx_dm_threads_user
            ON dm_threads(space_id, username);
        CREATE TABLE IF NOT EXISTS reset_tokens (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER,
            created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_reset_tokens_user
            ON reset_tokens(username);
        CREATE TABLE IF NOT EXISTS bookings (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            map_id TEXT NOT NULL DEFAULT 'default',
            target_kind TEXT NOT NULL,
            target_id TEXT NOT NULL,
            username TEXT NOT NULL,
            start_ts INTEGER NOT NULL,
            end_ts INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'confirmed',
            created_at INTEGER NOT NULL,
            created_by TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bookings_window
            ON bookings(space_id, target_id, start_ts, end_ts);
        CREATE INDEX IF NOT EXISTS idx_bookings_user
            ON bookings(space_id, username, start_ts);
        ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'invite';
        ALTER TABLE invites ADD COLUMN allowed_region_ids TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE chat_history ADD COLUMN reply_to TEXT NOT NULL DEFAULT '';
        ALTER TABLE sessions ADD COLUMN guest_pass_id TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_sessions_guest_pass
            ON sessions(guest_pass_id);
        -- Retire legacy world chat (Everyone) and its dependent reactions/images.
        DELETE FROM chat_reactions WHERE channel = 'everyone';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'everyone' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'everyone')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'everyone'
         );
        DELETE FROM chat_history WHERE channel = 'everyone';
        "#,
    ),
    (
        9,
        r#"
        -- Content-addressed local disk attachment store under
        -- DATA_DIR/attachments/<sha256>; bytes column stays for pre-v9 fallback.
        ALTER TABLE attachments ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_attachments_sha256 ON attachments(space_id, sha256);
        "#,
    ),
    (
        10,
        r#"
        -- Index audit: align composite indexes with query predicates/order
        -- and remove unused/redundant indexes.
        DROP INDEX IF EXISTS idx_chat_reactions_message;
        DROP INDEX IF EXISTS idx_attachments_order;
        DROP INDEX IF EXISTS idx_attachments_sha256;
        CREATE INDEX idx_attachments_sha256 ON attachments(sha256);
        DROP INDEX IF EXISTS idx_attachments_message;
        CREATE INDEX idx_attachments_message ON attachments(space_id, message_id, created_at);
        CREATE INDEX idx_sessions_created ON sessions(created_at, token_hash);
        CREATE INDEX idx_invite_uses_token ON invite_uses(token_hash, used_at, id);
        CREATE INDEX idx_invites_created ON invites(created_at, id);
        DROP INDEX IF EXISTS idx_dm_threads_user;
        CREATE INDEX idx_dm_threads_user ON dm_threads(space_id, username, created_at);
        DROP INDEX IF EXISTS idx_maps_active;
        CREATE INDEX idx_maps_active ON maps(space_id, is_active, map_id);
        CREATE INDEX idx_reset_tokens_expires ON reset_tokens(expires_at);
        CREATE INDEX idx_chat_history_msgid_lookup ON chat_history(space_id, message_id, ts, id);
        CREATE INDEX idx_chat_history_scope_msg ON chat_history(space_id, channel, room_id, message_id);
        DROP INDEX IF EXISTS idx_bookings_window;
        DROP INDEX IF EXISTS idx_bookings_user;
        CREATE INDEX idx_bookings_window ON bookings(space_id, map_id, target_kind, target_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_user ON bookings(space_id, username, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_window ON bookings(space_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_end ON bookings(space_id, status, end_ts);
        "#,
    ),
    (
        11,
        r#"
        -- Attachment ACL/cleanup queries join chat_history.attachment_id; index
        -- the owning-row correlation directly (full composite for MySQL parity).
        CREATE INDEX IF NOT EXISTS idx_chat_history_attachment ON chat_history(space_id, attachment_id);
        "#,
    ),
    (
        12,
        r#"
        -- Per-pod room-relative decoration overlay persisted independently of
        -- Home pod ownership claims so decor survives release/ban like Gather.town.
        CREATE TABLE IF NOT EXISTS pod_decor (
            space_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            updated_by TEXT NOT NULL DEFAULT '',
            revision INTEGER NOT NULL DEFAULT 1,
            decor_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (space_id, region_id)
        );
        "#,
    ),
    (
        13,
        r#"
        -- Atomic per-Space attachment quota counters and pluggable blob backend metadata.
        CREATE TABLE IF NOT EXISTS attachment_quotas (
            space_id TEXT PRIMARY KEY,
            total_count INTEGER NOT NULL DEFAULT 0,
            total_bytes INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        ALTER TABLE attachments ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'local';
        ALTER TABLE attachments ADD COLUMN storage_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE attachments ADD COLUMN upload_status TEXT NOT NULL DEFAULT 'ready';
        INSERT INTO attachment_quotas (space_id, total_count, total_bytes, updated_at)
            SELECT space_id, COUNT(*), COALESCE(SUM(size), 0), 0
            FROM attachments
            GROUP BY space_id;
        "#,
    ),
    (
        14,
        r#"
        -- Nullable verified account email (legacy accounts keep NULL so they
        -- stay able to sign in) plus single-use hashed email verification tokens.
        ALTER TABLE accounts ADD COLUMN email TEXT;
        ALTER TABLE accounts ADD COLUMN email_verified_at INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_email
            ON accounts(email) WHERE email IS NOT NULL;
        CREATE TABLE IF NOT EXISTS email_verification_tokens (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            email TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            used_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user
            ON email_verification_tokens(username);
        CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expires
            ON email_verification_tokens(expires_at);
        "#,
    ),
];

const POSTGRES_MIGRATIONS: &[(i64, &str)] = &[
    (
        1,
        r#"
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS accounts (
            username TEXT PRIMARY KEY,
            display_name TEXT NOT NULL,
            hue TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            is_admin BIGINT NOT NULL DEFAULT 0,
            look_version BIGINT NOT NULL DEFAULT 1,
            look_json TEXT NOT NULL DEFAULT '{}',
            created_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            display_name TEXT NOT NULL,
            hue TEXT NOT NULL,
            is_admin BIGINT NOT NULL DEFAULT 0,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_username ON sessions(username);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE TABLE IF NOT EXISTS bans (
            space_id TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            banned_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, username)
        );
        CREATE TABLE IF NOT EXISTS claims (
            space_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            claimed_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, region_id)
        );
        CREATE TABLE IF NOT EXISTS invites (
            id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            label TEXT NOT NULL DEFAULT '',
            created_at BIGINT NOT NULL,
            expires_at BIGINT,
            max_uses BIGINT,
            uses BIGINT NOT NULL DEFAULT 0,
            revoked_at BIGINT,
            created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS invite_uses (
            id BIGSERIAL PRIMARY KEY,
            token_hash TEXT NOT NULL,
            username TEXT NOT NULL,
            used_at BIGINT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audit (
            id BIGSERIAL PRIMARY KEY,
            ts BIGINT NOT NULL,
            actor TEXT NOT NULL DEFAULT '',
            action TEXT NOT NULL,
            target TEXT NOT NULL DEFAULT '',
            detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
        "#,
    ),
    (
        2,
        r#"
        CREATE TABLE IF NOT EXISTS chat_history (
            id BIGSERIAL PRIMARY KEY,
            space_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            room_id TEXT NOT NULL DEFAULT '',
            message_id TEXT NOT NULL DEFAULT '',
            ts BIGINT NOT NULL,
            name TEXT NOT NULL,
            hue TEXT NOT NULL,
            text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_history_scope
            ON chat_history(space_id, channel, room_id, ts DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_chat_history_order
            ON chat_history(space_id, ts DESC, id DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_history_msgid
            ON chat_history(space_id, channel, room_id, message_id)
            WHERE message_id <> '';
        "#,
    ),
    (
        3,
        r#"
        ALTER TABLE claims ADD COLUMN locked BIGINT NOT NULL DEFAULT 0;
        "#,
    ),
    (
        4,
        r#"
        ALTER TABLE chat_history ADD COLUMN username TEXT NOT NULL DEFAULT '';
        ALTER TABLE chat_history ADD COLUMN edited_ts BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE chat_history ADD COLUMN attachment_id TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS chat_reactions (
            id BIGSERIAL PRIMARY KEY,
            space_id TEXT NOT NULL,
            channel TEXT NOT NULL,
            room_id TEXT NOT NULL DEFAULT '',
            message_id TEXT NOT NULL,
            emoji TEXT NOT NULL,
            username TEXT NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            hue TEXT NOT NULL DEFAULT '',
            ts BIGINT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_reactions_unique
            ON chat_reactions(space_id, channel, room_id, message_id, emoji, username);
        CREATE INDEX IF NOT EXISTS idx_chat_reactions_message
            ON chat_reactions(space_id, channel, room_id, message_id, emoji);
        CREATE INDEX IF NOT EXISTS idx_chat_reactions_order
            ON chat_reactions(space_id, ts ASC, id ASC);
        CREATE TABLE IF NOT EXISTS attachments (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            owner_username TEXT NOT NULL,
            mime TEXT NOT NULL,
            width BIGINT NOT NULL,
            height BIGINT NOT NULL,
            size BIGINT NOT NULL,
            bytes BYTEA NOT NULL,
            created_at BIGINT NOT NULL,
            message_id TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_attachments_order
            ON attachments(space_id, created_at ASC, id ASC);
        CREATE INDEX IF NOT EXISTS idx_attachments_message
            ON attachments(space_id, message_id);
        "#,
    ),
    (
        5,
        r#"
        CREATE TABLE IF NOT EXISTS moderators (
            space_id TEXT NOT NULL,
            username TEXT NOT NULL,
            granted_at BIGINT NOT NULL,
            granted_by TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, username)
        );
        "#,
    ),
    (
        6,
        r#"
        DELETE FROM chat_reactions WHERE channel = 'region';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'region' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'region')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'region'
         );
        DELETE FROM chat_history WHERE channel = 'region';
        "#,
    ),
    (
        7,
        r#"
        CREATE TABLE IF NOT EXISTS maps (
            space_id TEXT NOT NULL,
            map_id TEXT NOT NULL,
            revision BIGINT NOT NULL,
            name TEXT NOT NULL,
            profile TEXT NOT NULL DEFAULT 'custom',
            spec_json TEXT NOT NULL,
            map_doc_json TEXT NOT NULL,
            fixtures_json TEXT NOT NULL,
            is_active BIGINT NOT NULL DEFAULT 1,
            updated_at BIGINT NOT NULL,
            updated_by TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, map_id)
        );
        CREATE INDEX IF NOT EXISTS idx_maps_active ON maps(space_id, is_active);
        "#,
    ),
    (
        8,
        r#"
        CREATE TABLE IF NOT EXISTS dm_threads (
            space_id TEXT NOT NULL,
            thread_key TEXT NOT NULL,
            username TEXT NOT NULL,
            created_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, thread_key, username)
        );
        CREATE INDEX IF NOT EXISTS idx_dm_threads_user
            ON dm_threads(space_id, username);
        CREATE TABLE IF NOT EXISTS reset_tokens (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            used_at BIGINT,
            created_by TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_reset_tokens_user
            ON reset_tokens(username);
        CREATE TABLE IF NOT EXISTS bookings (
            id TEXT PRIMARY KEY,
            space_id TEXT NOT NULL,
            map_id TEXT NOT NULL DEFAULT 'default',
            target_kind TEXT NOT NULL,
            target_id TEXT NOT NULL,
            username TEXT NOT NULL,
            start_ts BIGINT NOT NULL,
            end_ts BIGINT NOT NULL,
            status TEXT NOT NULL DEFAULT 'confirmed',
            created_at BIGINT NOT NULL,
            created_by TEXT NOT NULL DEFAULT '',
            updated_at BIGINT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bookings_window
            ON bookings(space_id, target_id, start_ts, end_ts);
        CREATE INDEX IF NOT EXISTS idx_bookings_user
            ON bookings(space_id, username, start_ts);
        ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'invite';
        ALTER TABLE invites ADD COLUMN allowed_region_ids TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE chat_history ADD COLUMN reply_to TEXT NOT NULL DEFAULT '';
        ALTER TABLE sessions ADD COLUMN guest_pass_id TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_sessions_guest_pass
            ON sessions(guest_pass_id);
        DELETE FROM chat_reactions WHERE channel = 'everyone';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'everyone' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'everyone')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'everyone'
         );
        DELETE FROM chat_history WHERE channel = 'everyone';
        "#,
    ),
    (
        9,
        r#"
        ALTER TABLE attachments ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_attachments_sha256 ON attachments(space_id, sha256);
        "#,
    ),
    (
        10,
        r#"
        -- Index audit: align composite indexes with query predicates/order
        -- and remove unused/redundant indexes.
        DROP INDEX IF EXISTS idx_chat_reactions_message;
        DROP INDEX IF EXISTS idx_attachments_order;
        DROP INDEX IF EXISTS idx_attachments_sha256;
        CREATE INDEX idx_attachments_sha256 ON attachments(sha256);
        DROP INDEX IF EXISTS idx_attachments_message;
        CREATE INDEX idx_attachments_message ON attachments(space_id, message_id, created_at);
        CREATE INDEX idx_sessions_created ON sessions(created_at, token_hash);
        CREATE INDEX idx_invite_uses_token ON invite_uses(token_hash, used_at, id);
        CREATE INDEX idx_invites_created ON invites(created_at, id);
        DROP INDEX IF EXISTS idx_dm_threads_user;
        CREATE INDEX idx_dm_threads_user ON dm_threads(space_id, username, created_at);
        DROP INDEX IF EXISTS idx_maps_active;
        CREATE INDEX idx_maps_active ON maps(space_id, is_active, map_id);
        CREATE INDEX idx_reset_tokens_expires ON reset_tokens(expires_at);
        CREATE INDEX idx_chat_history_msgid_lookup ON chat_history(space_id, message_id, ts, id);
        CREATE INDEX idx_chat_history_scope_msg ON chat_history(space_id, channel, room_id, message_id);
        DROP INDEX IF EXISTS idx_bookings_window;
        DROP INDEX IF EXISTS idx_bookings_user;
        CREATE INDEX idx_bookings_window ON bookings(space_id, map_id, target_kind, target_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_user ON bookings(space_id, username, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_window ON bookings(space_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_end ON bookings(space_id, status, end_ts);
        "#,
    ),
    (
        11,
        r#"
        -- Attachment ACL/cleanup queries join chat_history.attachment_id; index
        -- the owning-row correlation directly (full composite for MySQL parity).
        CREATE INDEX IF NOT EXISTS idx_chat_history_attachment ON chat_history(space_id, attachment_id);
        "#,
    ),
    (
        12,
        r#"
        -- Per-pod room-relative decoration overlay persisted independently of
        -- Home pod ownership claims so decor survives release/ban like Gather.town.
        CREATE TABLE IF NOT EXISTS pod_decor (
            space_id TEXT NOT NULL,
            region_id TEXT NOT NULL,
            updated_by TEXT NOT NULL DEFAULT '',
            revision BIGINT NOT NULL DEFAULT 1,
            decor_json TEXT NOT NULL,
            updated_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, region_id)
        );
        "#,
    ),
    (
        13,
        r#"
        -- Atomic per-Space attachment quota counters and pluggable blob backend metadata.
        CREATE TABLE IF NOT EXISTS attachment_quotas (
            space_id TEXT PRIMARY KEY,
            total_count BIGINT NOT NULL DEFAULT 0,
            total_bytes BIGINT NOT NULL DEFAULT 0,
            updated_at BIGINT NOT NULL DEFAULT 0
        );
        ALTER TABLE attachments ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'local';
        ALTER TABLE attachments ADD COLUMN storage_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE attachments ADD COLUMN upload_status TEXT NOT NULL DEFAULT 'ready';
        INSERT INTO attachment_quotas (space_id, total_count, total_bytes, updated_at)
            SELECT space_id, COUNT(*), COALESCE(SUM(size), 0), 0
            FROM attachments
            GROUP BY space_id
            ON CONFLICT (space_id) DO UPDATE SET
                total_count = EXCLUDED.total_count,
                total_bytes = EXCLUDED.total_bytes;
        "#,
    ),
    (
        14,
        r#"
        -- Nullable verified account email plus single-use hashed verification tokens.
        ALTER TABLE accounts ADD COLUMN email TEXT;
        ALTER TABLE accounts ADD COLUMN email_verified_at BIGINT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_email
            ON accounts(email) WHERE email IS NOT NULL;
        CREATE TABLE IF NOT EXISTS email_verification_tokens (
            token_hash TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            email TEXT NOT NULL,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            used_at BIGINT
        );
        CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user
            ON email_verification_tokens(username);
        CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expires
            ON email_verification_tokens(expires_at);
        "#,
    ),
];

const MYSQL_MIGRATIONS: &[(i64, &str)] = &[
    (
        1,
        r#"
        CREATE TABLE IF NOT EXISTS meta (
            `key` VARCHAR(255) PRIMARY KEY,
            `value` LONGTEXT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS accounts (
            username VARCHAR(64) PRIMARY KEY,
            display_name VARCHAR(191) NOT NULL,
            hue VARCHAR(64) NOT NULL,
            password_hash VARCHAR(255) NOT NULL,
            is_admin BIGINT NOT NULL DEFAULT 0,
            look_version BIGINT NOT NULL DEFAULT 1,
            look_json LONGTEXT NOT NULL,
            created_at BIGINT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash VARCHAR(128) PRIMARY KEY,
            username VARCHAR(64) NOT NULL,
            display_name VARCHAR(191) NOT NULL,
            hue VARCHAR(64) NOT NULL,
            is_admin BIGINT NOT NULL DEFAULT 0,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            KEY idx_sessions_username (username),
            KEY idx_sessions_expires (expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS bans (
            space_id VARCHAR(64) NOT NULL,
            username VARCHAR(64) NOT NULL,
            name VARCHAR(191) NOT NULL,
            hue VARCHAR(64) NOT NULL,
            banned_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS claims (
            space_id VARCHAR(64) NOT NULL,
            region_id VARCHAR(64) NOT NULL,
            username VARCHAR(64) NOT NULL,
            name VARCHAR(191) NOT NULL,
            hue VARCHAR(64) NOT NULL,
            claimed_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, region_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS invites (
            id VARCHAR(64) PRIMARY KEY,
            token_hash VARCHAR(128) NOT NULL UNIQUE,
            label VARCHAR(255) NOT NULL DEFAULT '',
            created_at BIGINT NOT NULL,
            expires_at BIGINT,
            max_uses BIGINT,
            uses BIGINT NOT NULL DEFAULT 0,
            revoked_at BIGINT,
            created_by VARCHAR(64) NOT NULL DEFAULT ''
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS invite_uses (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            token_hash VARCHAR(128) NOT NULL,
            username VARCHAR(64) NOT NULL,
            used_at BIGINT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS audit (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            ts BIGINT NOT NULL,
            actor VARCHAR(191) NOT NULL DEFAULT '',
            action VARCHAR(64) NOT NULL,
            target VARCHAR(191) NOT NULL DEFAULT '',
            detail LONGTEXT NOT NULL,
            KEY idx_audit_ts (ts)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        2,
        r#"
        CREATE TABLE IF NOT EXISTS chat_history (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            space_id VARCHAR(64) NOT NULL,
            channel VARCHAR(32) NOT NULL,
            room_id VARCHAR(128) NOT NULL DEFAULT '',
            message_id VARCHAR(64) NOT NULL DEFAULT '',
            ts BIGINT NOT NULL,
            name VARCHAR(191) NOT NULL,
            hue VARCHAR(64) NOT NULL,
            text TEXT NOT NULL,
            KEY idx_chat_history_scope (space_id, channel, room_id, ts, id),
            KEY idx_chat_history_order (space_id, ts, id),
            UNIQUE KEY idx_chat_history_msgid (space_id, channel, room_id, message_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        3,
        r#"
        ALTER TABLE claims ADD COLUMN locked BIGINT NOT NULL DEFAULT 0;
        "#,
    ),
    (
        4,
        r#"
        ALTER TABLE chat_history ADD COLUMN username VARCHAR(64) NOT NULL DEFAULT '';
        ALTER TABLE chat_history ADD COLUMN edited_ts BIGINT NOT NULL DEFAULT 0;
        ALTER TABLE chat_history ADD COLUMN attachment_id VARCHAR(64) NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS chat_reactions (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            space_id VARCHAR(64) NOT NULL,
            channel VARCHAR(32) NOT NULL,
            room_id VARCHAR(128) NOT NULL DEFAULT '',
            message_id VARCHAR(64) NOT NULL,
            emoji VARCHAR(64) NOT NULL,
            username VARCHAR(64) NOT NULL,
            name VARCHAR(191) NOT NULL DEFAULT '',
            hue VARCHAR(64) NOT NULL DEFAULT '',
            ts BIGINT NOT NULL,
            UNIQUE KEY idx_chat_reactions_unique (space_id, channel, room_id, message_id, emoji, username),
            KEY idx_chat_reactions_message (space_id, channel, room_id, message_id, emoji),
            KEY idx_chat_reactions_order (space_id, ts, id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS attachments (
            id VARCHAR(64) PRIMARY KEY,
            space_id VARCHAR(64) NOT NULL,
            owner_username VARCHAR(64) NOT NULL,
            mime VARCHAR(64) NOT NULL,
            width BIGINT NOT NULL,
            height BIGINT NOT NULL,
            size BIGINT NOT NULL,
            bytes LONGBLOB NOT NULL,
            created_at BIGINT NOT NULL,
            message_id VARCHAR(64) NOT NULL DEFAULT '',
            KEY idx_attachments_order (space_id, created_at, id),
            KEY idx_attachments_message (space_id, message_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        5,
        r#"
        CREATE TABLE IF NOT EXISTS moderators (
            space_id VARCHAR(64) NOT NULL,
            username VARCHAR(64) NOT NULL,
            granted_at BIGINT NOT NULL,
            granted_by VARCHAR(64) NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        6,
        r#"
        DELETE FROM chat_reactions WHERE channel = 'region';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'region' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'region')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'region'
         );
        DELETE FROM chat_history WHERE channel = 'region';
        "#,
    ),
    (
        7,
        r#"
        CREATE TABLE IF NOT EXISTS maps (
            space_id VARCHAR(64) NOT NULL,
            map_id VARCHAR(64) NOT NULL,
            revision BIGINT NOT NULL,
            name VARCHAR(191) NOT NULL,
            profile VARCHAR(64) NOT NULL DEFAULT 'custom',
            spec_json LONGTEXT NOT NULL,
            map_doc_json LONGTEXT NOT NULL,
            fixtures_json LONGTEXT NOT NULL,
            is_active BIGINT NOT NULL DEFAULT 1,
            updated_at BIGINT NOT NULL,
            updated_by VARCHAR(64) NOT NULL DEFAULT '',
            PRIMARY KEY (space_id, map_id),
            KEY idx_maps_active (space_id, is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        8,
        r#"
        CREATE TABLE IF NOT EXISTS dm_threads (
            space_id VARCHAR(64) NOT NULL,
            thread_key VARCHAR(128) NOT NULL,
            username VARCHAR(64) NOT NULL,
            created_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, thread_key, username),
            KEY idx_dm_threads_user (space_id, username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS reset_tokens (
            token_hash VARCHAR(128) PRIMARY KEY,
            username VARCHAR(64) NOT NULL,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            used_at BIGINT,
            created_by VARCHAR(64) NOT NULL DEFAULT '',
            KEY idx_reset_tokens_user (username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        CREATE TABLE IF NOT EXISTS bookings (
            id VARCHAR(64) PRIMARY KEY,
            space_id VARCHAR(64) NOT NULL,
            map_id VARCHAR(64) NOT NULL DEFAULT 'default',
            target_kind VARCHAR(32) NOT NULL,
            target_id VARCHAR(64) NOT NULL,
            username VARCHAR(64) NOT NULL,
            start_ts BIGINT NOT NULL,
            end_ts BIGINT NOT NULL,
            status VARCHAR(32) NOT NULL DEFAULT 'confirmed',
            created_at BIGINT NOT NULL,
            created_by VARCHAR(64) NOT NULL DEFAULT '',
            updated_at BIGINT NOT NULL,
            KEY idx_bookings_window (space_id, target_id, start_ts, end_ts),
            KEY idx_bookings_user (space_id, username, start_ts)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        ALTER TABLE invites ADD COLUMN kind VARCHAR(32) NOT NULL DEFAULT 'invite';
        ALTER TABLE invites ADD COLUMN allowed_region_ids VARCHAR(4096) NOT NULL DEFAULT '[]';
        ALTER TABLE chat_history ADD COLUMN reply_to VARCHAR(64) NOT NULL DEFAULT '';
        ALTER TABLE sessions ADD COLUMN guest_pass_id VARCHAR(64) NOT NULL DEFAULT '';
        CREATE INDEX idx_sessions_guest_pass ON sessions(guest_pass_id);
        DELETE FROM chat_reactions WHERE channel = 'everyone';
        DELETE FROM attachments
         WHERE (
           id IN (SELECT attachment_id FROM chat_history
                  WHERE channel = 'everyone' AND attachment_id <> '')
           OR (
             message_id <> ''
             AND message_id IN (SELECT message_id FROM chat_history WHERE channel = 'everyone')
           )
         )
         AND NOT EXISTS (
           SELECT 1 FROM chat_history h
           WHERE h.space_id = attachments.space_id
             AND h.attachment_id = attachments.id
             AND h.channel <> 'everyone'
         );
        DELETE FROM chat_history WHERE channel = 'everyone';
        "#,
    ),
    (
        9,
        r#"
        ALTER TABLE attachments ADD COLUMN sha256 VARCHAR(64) NOT NULL DEFAULT '';
        CREATE INDEX idx_attachments_sha256 ON attachments(space_id, sha256);
        "#,
    ),
    (
        10,
        r#"
        -- Index audit for MySQL: align indexes with composite predicates,
        -- replace explicit DROP INDEX syntax, and restore partial-unique parity for
        -- chat_history.message_id via a generated nullable key column.
        ALTER TABLE chat_reactions DROP INDEX idx_chat_reactions_message;
        ALTER TABLE attachments DROP INDEX idx_attachments_order;
        ALTER TABLE attachments DROP INDEX idx_attachments_sha256;
        CREATE INDEX idx_attachments_sha256 ON attachments(sha256);
        ALTER TABLE attachments DROP INDEX idx_attachments_message;
        CREATE INDEX idx_attachments_message ON attachments(space_id, message_id, created_at);
        CREATE INDEX idx_sessions_created ON sessions(created_at, token_hash);
        CREATE INDEX idx_invite_uses_token ON invite_uses(token_hash, used_at, id);
        CREATE INDEX idx_invites_created ON invites(created_at, id);
        ALTER TABLE dm_threads DROP INDEX idx_dm_threads_user;
        CREATE INDEX idx_dm_threads_user ON dm_threads(space_id, username, created_at);
        ALTER TABLE maps DROP INDEX idx_maps_active;
        CREATE INDEX idx_maps_active ON maps(space_id, is_active, map_id);
        CREATE INDEX idx_reset_tokens_expires ON reset_tokens(expires_at);
        CREATE INDEX idx_chat_history_msgid_lookup ON chat_history(space_id, message_id, ts, id);
        CREATE INDEX idx_chat_history_scope_msg ON chat_history(space_id, channel, room_id, message_id);
        ALTER TABLE chat_history DROP INDEX idx_chat_history_msgid;
        ALTER TABLE chat_history ADD COLUMN msgid_uk VARCHAR(64) GENERATED ALWAYS AS (IF(message_id = '', NULL, message_id)) STORED;
        CREATE UNIQUE INDEX idx_chat_history_msgid ON chat_history(space_id, channel, room_id, msgid_uk);
        ALTER TABLE bookings DROP INDEX idx_bookings_window;
        ALTER TABLE bookings DROP INDEX idx_bookings_user;
        CREATE INDEX idx_bookings_window ON bookings(space_id, map_id, target_kind, target_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_user ON bookings(space_id, username, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_window ON bookings(space_id, status, start_ts, end_ts);
        CREATE INDEX idx_bookings_status_end ON bookings(space_id, status, end_ts);
        "#,
    ),
    (
        11,
        r#"
        -- Attachment ACL/cleanup queries join chat_history.attachment_id; index
        -- the owning-row correlation directly (full composite for MySQL parity).
        CREATE INDEX idx_chat_history_attachment ON chat_history(space_id, attachment_id);
        "#,
    ),
    (
        12,
        r#"
        -- Per-pod room-relative decoration overlay persisted independently of
        -- Home pod ownership claims so decor survives release/ban like Gather.town.
        CREATE TABLE IF NOT EXISTS pod_decor (
            space_id VARCHAR(64) NOT NULL,
            region_id VARCHAR(64) NOT NULL,
            updated_by VARCHAR(64) NOT NULL DEFAULT '',
            revision BIGINT NOT NULL DEFAULT 1,
            decor_json LONGTEXT NOT NULL,
            updated_at BIGINT NOT NULL,
            PRIMARY KEY (space_id, region_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
    (
        13,
        r#"
        -- Atomic per-Space attachment quota counters and pluggable blob backend metadata.
        CREATE TABLE IF NOT EXISTS attachment_quotas (
            space_id VARCHAR(64) PRIMARY KEY,
            total_count BIGINT NOT NULL DEFAULT 0,
            total_bytes BIGINT NOT NULL DEFAULT 0,
            updated_at BIGINT NOT NULL DEFAULT 0
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        ALTER TABLE attachments ADD COLUMN storage_backend VARCHAR(32) NOT NULL DEFAULT 'local';
        ALTER TABLE attachments ADD COLUMN storage_key VARCHAR(255) NOT NULL DEFAULT '';
        ALTER TABLE attachments ADD COLUMN upload_status VARCHAR(16) NOT NULL DEFAULT 'ready';
        REPLACE INTO attachment_quotas (space_id, total_count, total_bytes, updated_at)
            SELECT space_id, COUNT(*), COALESCE(SUM(size), 0), 0
            FROM attachments
            GROUP BY space_id;
        "#,
    ),
    (
        14,
        r#"
        -- Nullable verified account email plus single-use hashed verification tokens.
        -- InnoDB UNIQUE indexes permit multiple NULL values natively.
        ALTER TABLE accounts ADD COLUMN email VARCHAR(254);
        ALTER TABLE accounts ADD COLUMN email_verified_at BIGINT;
        CREATE UNIQUE INDEX idx_accounts_email ON accounts(email);
        CREATE TABLE IF NOT EXISTS email_verification_tokens (
            token_hash VARCHAR(128) PRIMARY KEY,
            username VARCHAR(64) NOT NULL,
            email VARCHAR(254) NOT NULL,
            created_at BIGINT NOT NULL,
            expires_at BIGINT NOT NULL,
            used_at BIGINT,
            KEY idx_email_verification_tokens_user (username),
            KEY idx_email_verification_tokens_expires (expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        "#,
    ),
];

pub(super) fn scripts_for(dialect: Dialect) -> &'static [(i64, &'static str)] {
    match dialect {
        Dialect::Sqlite => SQLITE_MIGRATIONS,
        Dialect::Postgres => POSTGRES_MIGRATIONS,
        Dialect::MySql => MYSQL_MIGRATIONS,
    }
}

fn schema_migrations_ddl(dialect: Dialect) -> &'static str {
    match dialect {
        Dialect::MySql => {
            "CREATE TABLE IF NOT EXISTS schema_migrations (version BIGINT PRIMARY KEY, applied_at BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4"
        }
        Dialect::Sqlite => {
            "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)"
        }
        Dialect::Postgres => {
            "CREATE TABLE IF NOT EXISTS schema_migrations (version BIGINT PRIMARY KEY, applied_at BIGINT NOT NULL)"
        }
    }
}

/// Split a migration script into executable single statements, ignoring
/// semicolons inside quoted literals and comments.
pub(super) fn split_statements(sql: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut chars = sql.chars().peekable();
    let mut state = StatementState::Normal;
    while let Some(ch) = chars.next() {
        match state {
            StatementState::Normal => {
                if ch == '\'' {
                    state = StatementState::SingleQuote;
                    cur.push(ch);
                } else if ch == '"' || ch == '`' {
                    state = StatementState::Quoted(ch);
                    cur.push(ch);
                } else if ch == '-' && chars.peek() == Some(&'-') {
                    state = StatementState::LineComment;
                    cur.push(ch);
                } else if ch == '/' && chars.peek() == Some(&'*') {
                    state = StatementState::BlockComment;
                    cur.push(ch);
                } else if ch == ';' {
                    let trimmed = cur.trim().to_string();
                    if !trimmed.is_empty() && !only_comments(&trimmed) {
                        out.push(trimmed);
                    }
                    cur.clear();
                } else {
                    cur.push(ch);
                }
            }
            StatementState::SingleQuote => {
                cur.push(ch);
                if ch == '\'' {
                    if chars.peek() == Some(&'\'') {
                        if let Some(escaped) = chars.next() {
                            cur.push(escaped);
                        }
                    } else {
                        state = StatementState::Normal;
                    }
                }
            }
            StatementState::Quoted(q) => {
                cur.push(ch);
                if ch == q {
                    state = StatementState::Normal;
                }
            }
            StatementState::LineComment => {
                cur.push(ch);
                if ch == '\n' {
                    state = StatementState::Normal;
                }
            }
            StatementState::BlockComment => {
                cur.push(ch);
                if ch == '*' && chars.peek() == Some(&'/') {
                    if let Some(end) = chars.next() {
                        cur.push(end);
                    }
                    state = StatementState::Normal;
                }
            }
        }
    }
    let trimmed = cur.trim().to_string();
    if !trimmed.is_empty() && !only_comments(&trimmed) {
        out.push(trimmed);
    }
    out
}

fn only_comments(text: &str) -> bool {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .all(|line| line.starts_with("--") || line.starts_with("/*") || line.starts_with('*'))
}

enum StatementState {
    Normal,
    SingleQuote,
    Quoted(char),
    LineComment,
    BlockComment,
}

/// Apply all outstanding migrations up to `max_version` (normally the highest
/// script version). Emits one `schema_migrations` row per version.
///
/// SQLite and PostgreSQL run the whole migration batch in one transaction
/// (SQLite `BEGIN IMMEDIATE` + PostgreSQL advisory xact lock). MySQL DDL
/// auto-commits, so migrations run under `GET_LOCK` and replay-tolerant DDL
/// error classes (duplicate column/key, missing key on DROP) are skipped so
/// an interrupted migration can resume instead of bricking boot.
pub(super) async fn migrate(
    pool: &AnyPool,
    dialect: Dialect,
    max_version: i64,
) -> Result<(), StoreError> {
    let session = SqlSession::acquire(pool.clone(), dialect).await?;
    let highest = scripts_for(dialect)
        .iter()
        .map(|(version, _)| *version)
        .max()
        .unwrap_or(0);
    let limit = max_version.min(highest);

    match dialect {
        Dialect::Sqlite | Dialect::Postgres => {
            if dialect == Dialect::Sqlite {
                session.execute_raw("BEGIN IMMEDIATE").await?;
            } else {
                session.execute_raw("BEGIN").await?;
                // Bound waits on concurrent DDL/transactions before taking the advisory lock.
                if let Err(err) = session.execute_raw("SET LOCAL lock_timeout = '10s'").await {
                    let _ = session.rollback().await;
                    return Err(StoreError::Load(msg::migration_lock_timeout_setup(&err)));
                }
                if let Err(err) = session
                    .execute_raw("SELECT pg_advisory_xact_lock(51220042)")
                    .await
                {
                    let _ = session.rollback().await;
                    return Err(StoreError::Load(msg::migration_advisory_lock_failed(&err)));
                }
            }
            let result = apply_pending(&session, dialect, limit).await;
            match result {
                Ok(()) => session.commit().await,
                Err(err) => {
                    let _ = session.rollback().await;
                    Err(err)
                }
            }
        }
        Dialect::MySql => {
            let lock = session
                .fetch_optional("SELECT GET_LOCK('voffice-schema-migrate', 30)", &[])
                .await
                .map_err(|e| StoreError::Load(msg::migration_lock_error(&e)))?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if lock != 1 {
                return Err(StoreError::Load(msg::MIGRATION_LOCK_BUSY.into()));
            }
            let result = apply_pending(&session, dialect, limit).await;
            let released = match session
                .fetch_optional("SELECT RELEASE_LOCK('voffice-schema-migrate')", &[])
                .await
            {
                Ok(Some(row)) => row.i64(0).ok() == Some(1),
                _ => false,
            };
            if !released {
                // Never return a pooled connection that may still own the
                // named migration lock; closing it releases MySQL GET_LOCK.
                tracing::warn!("mysql migration lock release failed; discarding connection");
                session.discard().await;
            }
            result
        }
    }
}

async fn apply_pending(
    session: &SqlSession,
    dialect: Dialect,
    limit: i64,
) -> Result<(), StoreError> {
    session.execute_raw(schema_migrations_ddl(dialect)).await?;
    let applied: HashSet<i64> = session
        .fetch_all("SELECT version FROM schema_migrations", &[])
        .await?
        .iter()
        .map(|row| row.i64(0))
        .collect::<Result<_, _>>()?;
    for &(version, sql) in scripts_for(dialect) {
        if version > limit || applied.contains(&version) {
            continue;
        }
        for statement in &split_statements(sql) {
            if let Err(err) = session.execute_raw(statement).await {
                if dialect == Dialect::MySql && mysql_replayable_ddl(&err.to_string()) {
                    tracing::warn!(
                        version,
                        err = %err,
                        "skipping replay-tolerant MySQL DDL error; migration continues"
                    );
                    continue;
                }
                return Err(StoreError::Load(msg::migration_failed(version, &err)));
            }
        }
        let now = now_secs();
        session
            .execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
                &[version.into(), SqlVal::Int(now)],
            )
            .await
            .map_err(|e| StoreError::Load(msg::migration_record_failed(version, &e)))?;
    }
    Ok(())
}

/// MySQL DDL is not transactional; replaying an interrupted migration may hit
/// "already applied / already dropped" error numbers (1050 duplicate table,
/// 1060 duplicate column, 1061 duplicate key, 1091 missing key on DROP), which
/// are safe to ignore when the target object state matches the migration.
fn mysql_replayable_ddl(message: &str) -> bool {
    [1050u16, 1060, 1061, 1091].iter().any(|number| {
        let n = number.to_string();
        message.contains(&format!("{n} ("))
            || message.contains(&format!("{n}: "))
            || message.contains(&format!("(code: {n})"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_versions_align_across_all_dialects() {
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let versions: Vec<i64> = scripts_for(dialect).iter().map(|(v, _)| *v).collect();
            assert_eq!(versions, (1..=14).collect::<Vec<_>>());
        }
    }

    #[test]
    fn migration_fourteen_adds_email_columns_and_verification_tokens() {
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let sql = scripts_for(dialect)
                .iter()
                .find(|(v, _)| *v == 14)
                .map(|(_, s)| *s)
                .expect("migration 14 present");
            for needle in [
                "ADD COLUMN email",
                "ADD COLUMN email_verified_at",
                "idx_accounts_email",
                "email_verification_tokens",
                "token_hash",
                "expires_at",
                "used_at",
            ] {
                assert!(sql.contains(needle), "{dialect:?} missing {needle}");
            }
        }
    }

    #[test]
    fn migration_thirteen_adds_attachment_quotas_and_blob_columns() {
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let sql = scripts_for(dialect)
                .iter()
                .find(|(v, _)| *v == 13)
                .map(|(_, s)| *s)
                .expect("migration 13 present");
            for needle in [
                "attachment_quotas",
                "total_count",
                "total_bytes",
                "storage_backend",
                "storage_key",
                "upload_status",
            ] {
                assert!(sql.contains(needle), "{dialect:?} missing {needle}");
            }
        }
    }

    #[test]
    fn mysql_replayable_ddl_classification_is_bounded() {
        assert!(mysql_replayable_ddl(
            "error returned from database: 1060 (42S21): Duplicate column name 'locked'"
        ));
        assert!(mysql_replayable_ddl(
            "error returned from database: 1061 (42000): Duplicate key name 'idx_sessions_created'"
        ));
        assert!(mysql_replayable_ddl(
            "error returned from database: 1091 (42000): Can't DROP 'idx_x'; check that column/key exists"
        ));
        assert!(mysql_replayable_ddl("1050: table exists"));
        assert!(mysql_replayable_ddl("(code: 1061)"));
        // Duplicate row entries and syntax errors are real failures, not DDL
        // replay tolerance; prose alone is not trusted without the code.
        assert!(!mysql_replayable_ddl(
            "error returned from database: 1062 (23000): Duplicate entry 'abc' for key 'PRIMARY'"
        ));
        assert!(!mysql_replayable_ddl("Duplicate column name without code"));
        assert!(!mysql_replayable_ddl("syntax error near DROP"));
    }

    #[test]
    fn migration_twelve_creates_pod_decor_table_for_all_dialects() {
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let v12 = scripts_for(dialect)
                .iter()
                .find(|(version, _)| *version == 12)
                .map(|(_, sql)| *sql)
                .expect("migration 12 exists");
            for col in [
                "pod_decor",
                "space_id",
                "region_id",
                "updated_by",
                "revision",
                "decor_json",
                "updated_at",
            ] {
                assert!(
                    v12.contains(col),
                    "migration 12 for {dialect:?} misses {col}"
                );
            }
        }
    }

    #[test]
    fn migration_eleven_adds_attachment_id_index_for_all_dialects() {
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let v11 = scripts_for(dialect)
                .iter()
                .find(|(version, _)| *version == 11)
                .map(|(_, sql)| *sql)
                .expect("migration 11 exists");
            assert!(
                v11.contains("idx_chat_history_attachment") && v11.contains("attachment_id"),
                "migration 11 for {dialect:?} misses attachment_id index"
            );
        }
    }

    #[test]
    fn migration_ten_creates_required_indexes_per_dialect() {
        let required = [
            "idx_attachments_sha256",
            "idx_attachments_message",
            "idx_sessions_created",
            "idx_invite_uses_token",
            "idx_invites_created",
            "idx_dm_threads_user",
            "idx_maps_active",
            "idx_reset_tokens_expires",
            "idx_chat_history_msgid_lookup",
            "idx_chat_history_scope_msg",
            "idx_bookings_window",
            "idx_bookings_user",
            "idx_bookings_status_window",
            "idx_bookings_status_end",
        ];
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            let v10 = scripts_for(dialect)
                .iter()
                .find(|(version, _)| *version == 10)
                .map(|(_, sql)| *sql)
                .expect("migration 10 exists");
            for name in required {
                assert!(
                    v10.contains(&format!("CREATE INDEX {name}"))
                        || v10.contains(&format!("CREATE UNIQUE INDEX {name}")),
                    "migration 10 for {dialect:?} misses index {name}"
                );
            }
        }
    }

    #[test]
    fn split_statements_skips_semicolons_in_literals_and_comments() {
        let sql = "-- hi; not a statement\nCREATE TABLE t (a TEXT DEFAULT 'x;y'); DELETE FROM t;";
        let statements = split_statements(sql);
        assert_eq!(statements.len(), 2);
        assert!(statements[0].contains("'x;y'"));
        assert!(statements[1].starts_with("DELETE FROM t"));
        for dialect in [Dialect::Sqlite, Dialect::Postgres, Dialect::MySql] {
            for (_, script) in scripts_for(dialect) {
                let split = split_statements(script);
                assert!(!split.is_empty(), "empty script for {dialect:?}");
                assert!(
                    split.iter().all(|s| s.lines().any(|line| {
                        let t = line.trim();
                        !t.is_empty() && !t.starts_with("--") && !t.starts_with("/*")
                    })),
                    "comment-only statement leaked for {dialect:?}: {split:?}"
                );
            }
        }
    }
}
