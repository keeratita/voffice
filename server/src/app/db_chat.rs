//! Bounded persistent Messages (`dm` threads) lists, paginated history,
//! search, edits/deletes, reactions and purge helpers.

use std::collections::HashMap;

use super::db_support::{
    apply_chat_retention_and_caps, chat_history_row, cleanup_chat_dependents, delete_int_ids,
    delete_retained_chat_history, trim_global_chat_history,
};
use super::{
    is_valid_dm_thread_key, ChatHistoryPage, ChatHistoryQuery, ChatHistoryRow, ChatReactionCount,
    ChatSearchPage, Db, StoreError, CHAT_HISTORY_MAX_TEXT_BYTES, CHAT_HISTORY_RETENTION_MS,
    CHAT_HISTORY_SELECT, CHAT_REACTION_MAX_PER_MESSAGE, CHAT_REACTION_MAX_TOTAL,
};

impl Db {
    /// Drop retained history for a room (legacy Region rows). Returns
    /// the number of history rows removed; reactions and bound attachments go
    /// too, and content-addressed files are unlinked after commit.
    pub fn purge_chat_history_room(&self, room: &str) -> Result<usize, StoreError> {
        let room = room.to_string();
        let (removed, removed_sha) = self.write(move |session| async move {
            let space = crate::persistence::SPACE_ID;
            let rows = session
                .fetch_all(
                    "SELECT sha256 FROM attachments WHERE space_id = ? AND sha256 <> '' AND id IN (
                        SELECT attachment_id FROM chat_history
                        WHERE space_id = ? AND channel = 'region' AND room_id = ? AND attachment_id <> ''
                     )",
                    &[space.into(), space.into(), room.clone().into()],
                )
                .await?;
            let shas: Vec<String> = rows
                .into_iter()
                .map(|row| row.text(0))
                .collect::<Result<_, _>>()?;
            session
                .execute(
                    "DELETE FROM attachments WHERE space_id = ? AND id IN (
                        SELECT attachment_id FROM chat_history
                        WHERE space_id = ? AND channel = 'region' AND room_id = ? AND attachment_id <> ''
                     )",
                    &[space.into(), space.into(), room.clone().into()],
                )
                .await?;
            session
                .execute(
                    "DELETE FROM chat_reactions WHERE space_id = ? AND channel = 'region' AND room_id = ?",
                    &[space.into(), room.clone().into()],
                )
                .await?;
            let removed = session
                .execute(
                    "DELETE FROM chat_history WHERE space_id = ? AND channel = 'region' AND room_id = ?",
                    &[space.into(), room.into()],
                )
                .await?;
            Ok((removed as usize, shas))
        })?;
        self.cleanup_unreferenced_shas(&removed_sha);
        Ok(removed)
    }

    /// Edit an own persisted chat message's text and stamp `edited_ts`
    /// (author check enforced in SQL too, defense in depth).
    #[allow(clippy::too_many_arguments)]
    pub fn update_chat_history_text(
        &self,
        channel: &str,
        room: &str,
        message_id: &str,
        username: &str,
        text: &str,
        edited_ts: i64,
    ) -> Result<bool, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        let message_id = message_id.to_string();
        let username = username.to_string();
        let text = text.to_string();
        let scope_ok = channel == "dm" && is_valid_dm_thread_key(&room);
        if !scope_ok
            || message_id.is_empty()
            || message_id.len() > 64
            || username.is_empty()
            || username.len() > 64
            || text.len() > CHAT_HISTORY_MAX_TEXT_BYTES
            || edited_ts <= 0
        {
            return Ok(false);
        }
        self.write(move |session| async move {
            let existing = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_history
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND username = ?",
                    &[
                        crate::persistence::SPACE_ID.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                        username.clone().into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if existing == 0 {
                return Ok(false);
            }
            session
                .execute(
                    "UPDATE chat_history SET text = ?, edited_ts = ?
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND username = ?",
                    &[
                        text.into(),
                        edited_ts.into(),
                        crate::persistence::SPACE_ID.into(),
                        channel.into(),
                        room.into(),
                        message_id.into(),
                        username.into(),
                    ],
                )
                .await?;
            Ok(true)
        })
    }

    /// Delete an own persisted chat message plus its reactions and bound
    /// attachment. Author check enforced in SQL.
    pub fn delete_chat_history_message(
        &self,
        channel: &str,
        room: &str,
        message_id: &str,
        username: &str,
    ) -> Result<bool, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        let message_id = message_id.to_string();
        let username = username.to_string();
        if message_id.is_empty()
            || message_id.len() > 64
            || username.is_empty()
            || username.len() > 64
        {
            return Ok(false);
        }
        let (removed, shas) = self.write(move |session| async move {
            let space = crate::persistence::SPACE_ID;
            // Resolve the exact chat row first so deletion only touches the
            // attachment bound by chat_history.attachment_id (message ids are
            // only unique per room, not globally).
            let attachment_id = session
                .fetch_optional(
                    "SELECT attachment_id FROM chat_history
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND username = ?",
                    &[
                        space.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                        username.clone().into(),
                    ],
                )
                .await?
                .map(|row| row.text(0))
                .transpose()?;
            let Some(attachment_id) = attachment_id else {
                return Ok((false, Vec::new()));
            };
            let removed = session
                .execute(
                    "DELETE FROM chat_history
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND username = ?",
                    &[
                        space.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                        username.into(),
                    ],
                )
                .await?;
            if removed == 0 {
                return Ok((false, Vec::new()));
            }
            session
                .execute(
                    "DELETE FROM chat_reactions
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ?",
                    &[
                        space.into(),
                        channel.into(),
                        room.into(),
                        message_id.into(),
                    ],
                )
                .await?;
            let shas = if attachment_id.is_empty() {
                Vec::new()
            } else {
                let rows = session
                    .fetch_all(
                        "SELECT sha256 FROM attachments WHERE space_id = ? AND id = ? AND sha256 <> ''",
                        &[space.into(), attachment_id.clone().into()],
                    )
                    .await?;
                let shas: Vec<String> = rows
                    .into_iter()
                    .map(|row| row.text(0))
                    .collect::<Result<_, _>>()?;
                session
                    .execute(
                        "DELETE FROM attachments WHERE space_id = ? AND id = ?",
                        &[space.into(), attachment_id.into()],
                    )
                    .await?;
                shas
            };
            Ok((true, shas))
        })?;
        if removed {
            self.cleanup_unreferenced_shas(&shas);
        }
        Ok(removed)
    }

    /// Persisted history rows carrying a stable id (newest first, capped
    /// to a handful) so reactions/edit/delete can route to an accessible scope.
    pub fn find_chat_history_messages(
        &self,
        message_id: &str,
    ) -> Result<Vec<ChatHistoryRow>, StoreError> {
        let message_id = message_id.to_string();
        if message_id.is_empty() || message_id.len() > 64 {
            return Ok(Vec::new());
        }
        self.read(move |session| async move {
            let sql = format!(
                "{CHAT_HISTORY_SELECT}
                 WHERE h.space_id = ? AND h.message_id = ?
                 ORDER BY h.ts DESC, h.id DESC LIMIT 8"
            );
            let rows = session
                .fetch_all(
                    &sql,
                    &[crate::persistence::SPACE_ID.into(), message_id.into()],
                )
                .await?;
            rows.iter().map(chat_history_row).collect()
        })
    }

    /// Add a reaction on a persisted public-channel message (idempotent)
    /// and return the authoritative post-change count for that emoji, or
    /// `None` when the message is gone or the per-message cap is reached.
    #[allow(clippy::too_many_arguments)]
    pub fn add_chat_reaction(
        &self,
        channel: &str,
        room: &str,
        message_id: &str,
        emoji: &str,
        username: &str,
        name: &str,
        hue: &str,
        ts: i64,
    ) -> Result<Option<u32>, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        let message_id = message_id.to_string();
        let emoji = emoji.to_string();
        let username = username.to_string();
        let name = name.to_string();
        let hue = hue.to_string();
        let scope_ok = channel == "dm" && is_valid_dm_thread_key(&room);
        if !scope_ok
            || message_id.is_empty()
            || message_id.len() > 64
            || emoji.is_empty()
            || emoji.len() > 32
            || username.is_empty()
            || username.len() > 64
            || name.len() > 64
            || hue.len() > 64
            || ts <= 0
        {
            return Ok(None);
        }
        self.write(move |session| async move {
            let space = crate::persistence::SPACE_ID;
            let exists = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_history
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ?",
                    &[
                        space.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if exists == 0 {
                return Ok(None);
            }
            let already = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_reactions
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND emoji = ? AND username = ?",
                    &[
                        space.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                        emoji.clone().into(),
                        username.clone().into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            if already == 0 {
                let on_message = session
                    .fetch_optional(
                        "SELECT COUNT(*) FROM chat_reactions
                         WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ?",
                        &[
                            space.into(),
                            channel.clone().into(),
                            room.clone().into(),
                            message_id.clone().into(),
                        ],
                    )
                    .await?
                    .map(|row| row.i64(0))
                    .transpose()?
                    .unwrap_or(0);
                if on_message >= CHAT_REACTION_MAX_PER_MESSAGE {
                    return Ok(None);
                }
                session
                    .execute(
                        "INSERT INTO chat_reactions
                           (space_id, channel, room_id, message_id, emoji, username, name, hue, ts)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        &[
                            space.into(),
                            channel.clone().into(),
                            room.clone().into(),
                            message_id.clone().into(),
                            emoji.clone().into(),
                            username.into(),
                            name.into(),
                            hue.into(),
                            ts.into(),
                        ],
                    )
                    .await?;
                let total = session
                    .fetch_optional(
                        "SELECT COUNT(*) FROM chat_reactions WHERE space_id = ?",
                        &[space.into()],
                    )
                    .await?
                    .map(|row| row.i64(0))
                    .transpose()?
                    .unwrap_or(0);
                if total > CHAT_REACTION_MAX_TOTAL {
                    let excess = total - CHAT_REACTION_MAX_TOTAL;
                    let ids: Vec<i64> = session
                        .fetch_all(
                            "SELECT id FROM chat_reactions WHERE space_id = ? ORDER BY ts ASC, id ASC LIMIT ?",
                            &[space.into(), excess.into()],
                        )
                        .await?
                        .into_iter()
                        .map(|row| row.i64(0))
                        .collect::<Result<_, _>>()?;
                    delete_int_ids(&session, "chat_reactions", &ids).await?;
                }
            }
            let count = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_reactions
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND emoji = ?",
                    &[
                        space.into(),
                        channel.into(),
                        room.into(),
                        message_id.into(),
                        emoji.into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            Ok(Some(count.max(0) as u32))
        })
    }

    /// Remove a reaction and return the remaining count for that emoji.
    pub fn remove_chat_reaction(
        &self,
        channel: &str,
        room: &str,
        message_id: &str,
        emoji: &str,
        username: &str,
    ) -> Result<u32, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        let message_id = message_id.to_string();
        let emoji = emoji.to_string();
        let username = username.to_string();
        self.write(move |session| async move {
            let space = crate::persistence::SPACE_ID;
            session
                .execute(
                    "DELETE FROM chat_reactions
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND emoji = ? AND username = ?",
                    &[
                        space.into(),
                        channel.clone().into(),
                        room.clone().into(),
                        message_id.clone().into(),
                        emoji.clone().into(),
                        username.into(),
                    ],
                )
                .await?;
            let count = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_reactions
                     WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ? AND emoji = ?",
                    &[
                        space.into(),
                        channel.into(),
                        room.into(),
                        message_id.into(),
                        emoji.into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            Ok(count.max(0) as u32)
        })
    }

    /// Load aggregated reactions for a history page's message ids,
    /// personalized with `mine` for `viewer`.
    pub fn load_chat_reactions(
        &self,
        channel: &str,
        room: &str,
        message_ids: &[String],
        viewer: &str,
    ) -> Result<HashMap<String, Vec<ChatReactionCount>>, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        let ids: Vec<String> = message_ids.iter().take(100).cloned().collect();
        let viewer = viewer.to_string();
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        self.read(move |session| async move {
            let placeholders = std::iter::repeat_n("?", ids.len())
                .collect::<Vec<_>>()
                .join(",");
            let sql = format!(
                "SELECT message_id, emoji, COUNT(*), MAX(CASE WHEN username = ? THEN 1 ELSE 0 END)
                 FROM chat_reactions
                 WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id IN ({placeholders})
                 GROUP BY message_id, emoji ORDER BY message_id, emoji"
            );
            let mut params: Vec<super::db_sql::SqlVal> = vec![
                viewer.into(),
                crate::persistence::SPACE_ID.into(),
                channel.into(),
                room.into(),
            ];
            params.extend(ids.into_iter().map(Into::into));
            let rows = session.fetch_all(&sql, &params).await?;
            let mut out: HashMap<String, Vec<ChatReactionCount>> = HashMap::new();
            for row in rows {
                let message_id = row.text(0)?;
                out.entry(message_id).or_default().push(ChatReactionCount {
                    emoji: row.text(1)?,
                    count: row.i64(2)?.max(0) as u32,
                    mine: row.i64(3)? != 0,
                });
            }
            Ok(out)
        })
    }

    // --- bounded chat history ------------------------------

    /// Persist one DM thread message inside the bounds, then prune the table +
    /// dependents to caps in the same transaction. Returns true when a new row
    /// landed (false for duplicate ids, invalid rows, or an attachment that
    /// could not be bound to this owner/message).
    pub fn append_chat_history(
        &self,
        row: ChatHistoryRow,
        now_ms: i64,
    ) -> Result<bool, StoreError> {
        // World chat (`everyone`) and Region chat
        // are never persisted. Only `dm` threads enter SQL with strict member
        // ACLs in `dm_threads`.
        let channel_ok = row.channel == "dm" && is_valid_dm_thread_key(&row.room);
        if !channel_ok
            || row.message_id.len() > 64
            || row.name.len() > 64
            || row.hue.len() > 64
            || row.text.len() > CHAT_HISTORY_MAX_TEXT_BYTES
            || row.username.len() > 64
            || row.reply_to.len() > 64
            || row.ts <= 0
            || row.edited_ts < 0
        {
            return Ok(false);
        }
        let max_total = self
            .max_chat_history_total
            .load(std::sync::atomic::Ordering::Relaxed);
        let append_seq = self
            .chat_appends
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        // Sweep orphaned uploads/reactions periodically even when no chat row
        // expired or trimmed, avoiding full NOT EXISTS scans on every insert.
        let force_dependent_cleanup = append_seq.is_multiple_of(64);
        let cap_channel = row.channel.clone();
        let cap_room = row.room.clone();
        let (inserted, swept) = self.write(move |session| async move {
            let space = crate::persistence::SPACE_ID;
            if !row.message_id.is_empty() {
                let exists = session
                    .fetch_optional(
                        "SELECT COUNT(*) FROM chat_history
                         WHERE space_id = ? AND channel = ? AND room_id = ? AND message_id = ?",
                        &[
                            space.into(),
                            row.channel.clone().into(),
                            row.room.clone().into(),
                            row.message_id.clone().into(),
                        ],
                    )
                    .await?
                    .map(|r| r.i64(0))
                    .transpose()?
                    .unwrap_or(0);
                if exists > 0 {
                    return Ok((false, Vec::new()));
                }
            }
            if let Some(att) = &row.attachment {
                let bindable = session
                    .fetch_optional(
                        "SELECT COUNT(*) FROM attachments
                         WHERE space_id = ? AND id = ? AND owner_username = ?
                           AND message_id = ''",
                        &[
                            space.into(),
                            att.id.clone().into(),
                            row.username.clone().into(),
                        ],
                    )
                    .await?
                    .map(|r| r.i64(0))
                    .transpose()?
                    .unwrap_or(0);
                if bindable == 0 {
                    return Ok((false, Vec::new()));
                }
            }
            let att_id = row
                .attachment
                .as_ref()
                .map(|a| a.id.clone())
                .unwrap_or_default();
            session
                .execute(
                    "INSERT INTO chat_history
                       (space_id, channel, room_id, message_id, ts, name, hue, text,
                        username, edited_ts, attachment_id, reply_to)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    &[
                        space.into(),
                        row.channel.clone().into(),
                        row.room.clone().into(),
                        row.message_id.clone().into(),
                        row.ts.into(),
                        row.name.clone().into(),
                        row.hue.clone().into(),
                        row.text.clone().into(),
                        row.username.clone().into(),
                        row.edited_ts.into(),
                        att_id.into(),
                        row.reply_to.clone().into(),
                    ],
                )
                .await?;
            if let Some(att) = &row.attachment {
                session
                    .execute(
                        "UPDATE attachments SET message_id = ?
                         WHERE space_id = ? AND id = ? AND owner_username = ?
                           AND message_id = ''",
                        &[
                            row.message_id.clone().into(),
                            space.into(),
                            att.id.clone().into(),
                            row.username.clone().into(),
                        ],
                    )
                    .await?;
            }
            let swept = apply_chat_retention_and_caps(
                &session,
                &cap_channel,
                &cap_room,
                now_ms,
                max_total,
                force_dependent_cleanup,
            )
            .await?;
            Ok((true, swept))
        })?;
        if inserted {
            self.cleanup_unreferenced_shas(&swept);
        }
        Ok(inserted)
    }

    /// Load one bounded page (newest-first query, returned ascending with
    /// tie-breaking by internal `seq`; expired rows are filtered even before
    /// the next write prunes them physically).
    pub fn load_chat_history(&self, q: ChatHistoryQuery) -> Result<ChatHistoryPage, StoreError> {
        let limit = q.limit.clamp(1, 100) as i64;
        let cutoff = q.now_ms.saturating_sub(CHAT_HISTORY_RETENTION_MS);
        self.read(move |session| async move {
            let has_cursor = q.before_ts > 0;
            let mut rows: Vec<ChatHistoryRow> = if has_cursor {
                let sql = format!(
                    "{CHAT_HISTORY_SELECT}
                     WHERE h.space_id = ? AND h.channel = ? AND h.room_id = ? AND h.ts >= ?
                       AND (h.ts < ? OR (h.ts = ? AND h.id < ?))
                     ORDER BY h.ts DESC, h.id DESC LIMIT ?"
                );
                let rows = session
                    .fetch_all(
                        &sql,
                        &[
                            crate::persistence::SPACE_ID.into(),
                            q.channel.clone().into(),
                            q.room.clone().into(),
                            cutoff.into(),
                            q.before_ts.into(),
                            q.before_ts.into(),
                            q.before_seq.into(),
                            (limit + 1).into(),
                        ],
                    )
                    .await?;
                rows.iter()
                    .map(chat_history_row)
                    .collect::<Result<_, _>>()?
            } else {
                let sql = format!(
                    "{CHAT_HISTORY_SELECT}
                     WHERE h.space_id = ? AND h.channel = ? AND h.room_id = ? AND h.ts >= ?
                     ORDER BY h.ts DESC, h.id DESC LIMIT ?"
                );
                let rows = session
                    .fetch_all(
                        &sql,
                        &[
                            crate::persistence::SPACE_ID.into(),
                            q.channel.into(),
                            q.room.into(),
                            cutoff.into(),
                            (limit + 1).into(),
                        ],
                    )
                    .await?;
                rows.iter()
                    .map(chat_history_row)
                    .collect::<Result<_, _>>()?
            };
            let has_more = rows.len() as i64 > limit;
            if has_more {
                rows.truncate(limit as usize);
            }
            let (next_ts, next_seq) = if has_more {
                rows.last()
                    .map(|r| (r.ts.max(0) as u64, r.seq.max(0) as u64))
                    .unwrap_or((0, 0))
            } else {
                (0, 0)
            };
            rows.reverse();
            Ok(ChatHistoryPage {
                items: rows,
                has_more,
                next_before_ts: next_ts,
                next_before_seq: next_seq,
            })
        })
    }

    /// Newest-first bounded substring search over retained history for
    /// one channel/room (`text` or sender display name, case-insensitive ASCII).
    pub fn search_chat_history(
        &self,
        channel: &str,
        room: &str,
        query: &str,
        limit: usize,
        now_ms: i64,
    ) -> Result<ChatSearchPage, StoreError> {
        let channel_ok = channel == "dm" && is_valid_dm_thread_key(room);
        if !channel_ok || query.is_empty() || query.len() > 256 {
            return Ok(ChatSearchPage::default());
        }
        let channel = channel.to_string();
        let room = room.to_string();
        let pattern = format!("%{}%", super::escape_like(query));
        let limit = limit.clamp(1, 50) as i64;
        let cutoff = now_ms.saturating_sub(CHAT_HISTORY_RETENTION_MS);
        self.read(move |session| async move {
            let sql = format!(
                "{CHAT_HISTORY_SELECT}
                 WHERE h.space_id = ? AND h.channel = ? AND h.room_id = ? AND h.ts >= ?
                   AND (LOWER(h.text) LIKE LOWER(?) ESCAPE '!' OR LOWER(h.name) LIKE LOWER(?) ESCAPE '!')
                 ORDER BY h.ts DESC, h.id DESC LIMIT ?"
            );
            let rows = session
                .fetch_all(
                    &sql,
                    &[
                        crate::persistence::SPACE_ID.into(),
                        channel.into(),
                        room.into(),
                        cutoff.into(),
                        pattern.clone().into(),
                        pattern.into(),
                        (limit + 1).into(),
                    ],
                )
                .await?;
            let mut items: Vec<ChatHistoryRow> =
                rows.iter().map(chat_history_row).collect::<Result<_, _>>()?;
            let truncated = items.len() as i64 > limit;
            if truncated {
                items.truncate(limit as usize);
            }
            Ok(ChatSearchPage { items, truncated })
        })
    }

    /// Purge retention + overflow caps across every channel; returns the
    /// number of rows deleted. Also runs lazily on each append and at boot/test
    /// seams.
    pub fn prune_chat_history(&self, now_ms: i64) -> Result<usize, StoreError> {
        let max_total = self
            .max_chat_history_total
            .load(std::sync::atomic::Ordering::Relaxed);
        let (deleted, swept) = self.write(move |session| async move {
            let mut deleted = delete_retained_chat_history(&session, now_ms).await?;
            deleted += trim_global_chat_history(&session, max_total).await?;
            let swept = cleanup_chat_dependents(&session, now_ms).await?;
            Ok((deleted, swept))
        })?;
        self.cleanup_unreferenced_shas(&swept);
        Ok(deleted)
    }

    #[doc(hidden)]
    pub fn chat_history_count(&self, channel: &str, room: &str) -> Result<usize, StoreError> {
        let channel = channel.to_string();
        let room = room.to_string();
        self.read(move |session| async move {
            let count = session
                .fetch_optional(
                    "SELECT COUNT(*) FROM chat_history
                     WHERE space_id = ? AND channel = ? AND room_id = ?",
                    &[
                        crate::persistence::SPACE_ID.into(),
                        channel.into(),
                        room.into(),
                    ],
                )
                .await?
                .map(|row| row.i64(0))
                .transpose()?
                .unwrap_or(0);
            Ok(count.max(0) as usize)
        })
    }
}
