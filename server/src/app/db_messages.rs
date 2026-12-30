//! Durable DM / Group DM thread membership ACLs and inbox queries.
//! All reads/searches/edits/deletes/reactions/attachments on `channel = 'dm'`
//! verify `username` membership in `dm_threads` — zero staff override.

use super::db_support::chat_history_row;
use super::{ChatHistoryRow, Db, StoreError, CHAT_HISTORY_RETENTION_MS};
use crate::persistence::SPACE_ID;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DmThreadSummary {
    pub thread_key: String,
    pub is_group: bool,
    pub members: Vec<String>,
    pub last_text: String,
    pub last_who: String,
    pub last_username: String,
    pub last_hue: String,
    pub last_ts: u64,
    pub last_has_attachment: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentAccess {
    pub owner_username: String,
    pub message_id: String,
    pub channel: String,
    pub room_id: String,
}

/// Canonical 1:1 thread key for two normalized lowercase usernames.
pub fn canonical_dm_thread_key(a: &str, b: &str) -> String {
    if a <= b {
        format!("dm:{a}:{b}")
    } else {
        format!("dm:{b}:{a}")
    }
}

/// Canonical Group DM thread key for a validated non-empty `group_id`.
pub fn canonical_group_thread_key(group_id: &str) -> String {
    format!("group:{group_id}")
}

/// True when `key` is a syntactically valid `dm:<a>:<b>` or `group:<id>` key.
pub fn is_valid_dm_thread_key(key: &str) -> bool {
    if let Some(rest) = key.strip_prefix("dm:") {
        let mut parts = rest.split(':');
        let (Some(a), Some(b), None) = (parts.next(), parts.next(), parts.next()) else {
            return false;
        };
        return !a.is_empty() && !b.is_empty() && a <= b && key.len() <= 64;
    }
    if let Some(gid) = key.strip_prefix("group:") {
        return !gid.is_empty() && gid.len() <= 58 && !gid.contains(':');
    }
    false
}

fn summary_from_rows(
    thread_key: String,
    created_at: i64,
    members: Vec<String>,
    last: Option<ChatHistoryRow>,
) -> DmThreadSummary {
    let is_group = thread_key.starts_with("group:");
    let (last_text, last_who, last_username, last_hue, last_ts, last_has_attachment) = match last {
        Some(row) => (
            row.text,
            row.name,
            row.username,
            row.hue,
            row.ts.max(0) as u64,
            row.attachment.is_some(),
        ),
        None => (
            String::new(),
            String::new(),
            String::new(),
            String::new(),
            created_at.max(0) as u64,
            false,
        ),
    };
    DmThreadSummary {
        thread_key,
        is_group,
        members,
        last_text,
        last_who,
        last_username,
        last_hue,
        last_ts,
        last_has_attachment,
    }
}

impl Db {
    /// Ensure a DM thread exists with the given durable member set. If the
    /// thread already exists, returns `Ok(false)` when `creator` is not a
    /// member (prevents outsiders from hijacking an existing group thread id).
    pub fn ensure_dm_thread(
        &self,
        thread_key: &str,
        members: &[String],
        creator: &str,
        created_at: i64,
    ) -> Result<bool, StoreError> {
        if !is_valid_dm_thread_key(thread_key) || creator.is_empty() || members.len() < 2 {
            return Ok(false);
        }
        let thread_key = thread_key.to_string();
        let members: Vec<String> = members
            .iter()
            .filter(|m| !m.is_empty() && m.len() <= 64)
            .cloned()
            .collect();
        if members.len() < 2 || !members.iter().any(|m| m == creator) {
            return Ok(false);
        }
        let creator = creator.to_string();
        self.write(move |session| async move {
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM dm_threads WHERE space_id = ? AND thread_key = ?",
                    &[SPACE_ID.into(), thread_key.clone().into()],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists > 0 {
                let is_member = session
                    .fetch_optional(
                        "SELECT COUNT(*) FROM dm_threads WHERE space_id = ? AND thread_key = ? AND username = ?",
                        &[SPACE_ID.into(), thread_key.into(), creator.into()],
                    )
                    .await?
                    .map(|row| row.i64(0))
                    .transpose()?
                    .unwrap_or(0);
                return Ok(is_member > 0);
            }
            for username in members {
                session
                    .execute(
                        "INSERT INTO dm_threads (space_id, thread_key, username, created_at)
                         VALUES (?, ?, ?, ?)",
                        &[
                            SPACE_ID.into(),
                            thread_key.clone().into(),
                            username.into(),
                            created_at.into(),
                        ],
                    )
                    .await?;
            }
            Ok(true)
        })
    }

    pub fn is_dm_thread_member(
        &self,
        thread_key: &str,
        username: &str,
    ) -> Result<bool, StoreError> {
        if !is_valid_dm_thread_key(thread_key) || username.is_empty() {
            return Ok(false);
        }
        let thread_key = thread_key.to_string();
        let username = username.to_string();
        self.read(move |session| async move {
            let count = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM dm_threads WHERE space_id = ? AND thread_key = ? AND username = ?",
                    &[SPACE_ID.into(), thread_key.into(), username.into()],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            Ok(count > 0)
        })
    }

    pub fn dm_thread_members(&self, thread_key: &str) -> Result<Vec<String>, StoreError> {
        if !is_valid_dm_thread_key(thread_key) {
            return Ok(Vec::new());
        }
        let thread_key = thread_key.to_string();
        self.read(move |session| async move {
            let rows = session
                .fetch_all(
                    "SELECT username FROM dm_threads WHERE space_id = ? AND thread_key = ? ORDER BY username",
                    &[SPACE_ID.into(), thread_key.into()],
                )
                .await?;
            rows.into_iter().map(|row| row.text(0)).collect()
        })
    }

    /// List every retained DM / Group DM thread visible to `username`, ordered
    /// newest-activity first (bounded to 50 threads).
    pub fn list_dm_threads(
        &self,
        username: &str,
        now_ms: i64,
    ) -> Result<Vec<DmThreadSummary>, StoreError> {
        if username.is_empty() {
            return Ok(Vec::new());
        }
        let username = username.to_string();
        let cutoff = now_ms.saturating_sub(CHAT_HISTORY_RETENTION_MS);
        self.read(move |session| async move {
            let key_rows = session
                .fetch_all(
                    "SELECT t.thread_key, t.created_at,
                       COALESCE((SELECT MAX(h.ts) FROM chat_history h
                         WHERE h.space_id = t.space_id AND h.channel = 'dm'
                           AND h.room_id = t.thread_key AND h.ts >= ?), t.created_at) AS last_ts
                     FROM dm_threads t
                     WHERE t.space_id = ? AND t.username = ?
                     ORDER BY last_ts DESC, t.thread_key ASC LIMIT 50",
                    &[cutoff.into(), SPACE_ID.into(), username.into()],
                )
                .await?;
            let keys: Vec<(String, i64)> = key_rows
                .into_iter()
                .map(|row| Ok((row.text(0)?, row.i64(1)?)))
                .collect::<Result<_, StoreError>>()?;
            if keys.is_empty() {
                return Ok(Vec::new());
            }
            let placeholders = std::iter::repeat_n("?", keys.len())
                .collect::<Vec<_>>()
                .join(",");
            let members_sql = format!(
                "SELECT thread_key, username FROM dm_threads
                 WHERE space_id = ? AND thread_key IN ({placeholders})
                 ORDER BY thread_key ASC, username ASC"
            );
            let mut member_params: Vec<super::db_sql::SqlVal> =
                Vec::with_capacity(keys.len() + 1);
            member_params.push(SPACE_ID.into());
            for (thread_key, _) in &keys {
                member_params.push(thread_key.clone().into());
            }
            let member_rows = session.fetch_all(&members_sql, &member_params).await?;
            let mut members_by_thread: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::with_capacity(keys.len());
            for row in member_rows {
                members_by_thread
                    .entry(row.text(0)?)
                    .or_default()
                    .push(row.text(1)?);
            }
            // Fetch the latest retained message for all visible threads in one
            // query (portable window function across SQLite, PostgreSQL, MySQL).
            let last_sql = format!(
                "SELECT id, channel, room_id, message_id, ts, name, hue, text, username, edited_ts,
                        att_id, att_mime, att_width, att_height, att_size, reply_to
                 FROM (
                     SELECT h.id, h.channel, h.room_id, h.message_id, h.ts, h.name, h.hue, h.text,
                            h.username, h.edited_ts, a.id AS att_id, a.mime AS att_mime,
                            a.width AS att_width, a.height AS att_height, a.size AS att_size,
                            h.reply_to,
                            ROW_NUMBER() OVER (PARTITION BY h.room_id ORDER BY h.ts DESC, h.id DESC) AS rn
                     FROM chat_history h
                     LEFT JOIN attachments a ON a.space_id = h.space_id AND a.id = h.attachment_id
                     WHERE h.space_id = ? AND h.channel = 'dm' AND h.room_id IN ({placeholders}) AND h.ts >= ?
                 ) ranked
                 WHERE rn = 1"
            );
            let mut last_params: Vec<super::db_sql::SqlVal> = Vec::with_capacity(keys.len() + 2);
            last_params.push(SPACE_ID.into());
            for (thread_key, _) in &keys {
                last_params.push(thread_key.clone().into());
            }
            last_params.push(cutoff.into());
            let last_rows = session.fetch_all(&last_sql, &last_params).await?;
            let mut last_by_thread: std::collections::HashMap<String, ChatHistoryRow> =
                std::collections::HashMap::with_capacity(last_rows.len());
            for row in &last_rows {
                let msg = chat_history_row(row)?;
                last_by_thread.insert(msg.room.clone(), msg);
            }
            let mut out = Vec::with_capacity(keys.len());
            for (thread_key, created_at) in keys {
                let members = members_by_thread.remove(&thread_key).unwrap_or_default();
                let last = last_by_thread.remove(&thread_key);
                out.push(summary_from_rows(thread_key, created_at, members, last));
            }
            out.sort_by(|a, b| {
                b.last_ts
                    .cmp(&a.last_ts)
                    .then_with(|| a.thread_key.cmp(&b.thread_key))
            });
            Ok(out)
        })
    }

    /// Look up binding & channel ownership for a persisted attachment so
    /// `GET /attachments/{id}` enforces strict uploader/DM-member ACLs.
    pub fn attachment_access(&self, id: &str) -> Result<Option<AttachmentAccess>, StoreError> {
        if id.is_empty() || id.len() > 64 {
            return Ok(None);
        }
        let id = id.to_string();
        self.read(move |session| async move {
            let row = session
                .fetch_optional(
                    "SELECT a.owner_username, a.message_id, COALESCE(h.channel, ''), COALESCE(h.room_id, '')
                     FROM attachments a
                     LEFT JOIN chat_history h
                       ON h.space_id = a.space_id AND h.attachment_id = a.id
                     WHERE a.space_id = ? AND a.id = ?",
                    &[SPACE_ID.into(), id.into()],
                )
                .await?;
            row.map(|row| {
                Ok(AttachmentAccess {
                    owner_username: row.text(0)?,
                    message_id: row.text(1)?,
                    channel: row.text(2)?,
                    room_id: row.text(3)?,
                })
            })
            .transpose()
        })
    }
}
