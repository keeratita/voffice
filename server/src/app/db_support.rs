//! Shared SQL chat-history helpers: row projection, bounded retention/caps and
//! dependent cleanup. All dialect-neutral SQL lives on the runtime session.

use super::db_sql::{SqlSession, SqlVal};
use super::{
    AttachmentMeta, ChatHistoryRow, StoreError, ATTACHMENT_ORPHAN_MS, CHAT_HISTORY_MAX_PER_CHANNEL,
    CHAT_HISTORY_RETENTION_MS,
};

pub(super) fn chat_history_row(row: &super::db_sql::SqlRow) -> Result<ChatHistoryRow, StoreError> {
    let att_id = row.opt_text(10)?;
    let attachment = match att_id {
        Some(id) if !id.is_empty() => Some(AttachmentMeta {
            id,
            mime: row.opt_text(11)?.unwrap_or_default(),
            width: row.opt_i64(12)?.unwrap_or(0).max(0) as u32,
            height: row.opt_i64(13)?.unwrap_or(0).max(0) as u32,
            size: row.opt_i64(14)?.unwrap_or(0).max(0) as usize,
        }),
        _ => None,
    };
    Ok(ChatHistoryRow {
        seq: row.i64(0)?,
        channel: row.text(1)?,
        room: row.text(2)?,
        message_id: row.text(3)?,
        ts: row.i64(4)?,
        name: row.text(5)?,
        hue: row.text(6)?,
        text: row.text(7)?,
        username: row.text(8)?,
        edited_ts: row.i64(9)?,
        attachment,
        reply_to: row.opt_text(15)?.unwrap_or_default(),
    })
}

/// Drop reactions/attachments whose backing chat row disappeared, plus stale
/// unattached uploads. Returns removed content-addressed `sha256` keys so
/// callers can unlink unreferenced disk files after commit.
pub(super) async fn cleanup_chat_dependents(
    session: &SqlSession,
    now_ms: i64,
) -> Result<Vec<String>, StoreError> {
    let space = crate::persistence::SPACE_ID;
    session
        .execute(
            "DELETE FROM chat_reactions WHERE space_id = ?
             AND NOT EXISTS (
                SELECT 1 FROM chat_history h
                WHERE h.space_id = chat_reactions.space_id
                  AND h.channel = chat_reactions.channel
                  AND h.room_id = chat_reactions.room_id
                  AND h.message_id = chat_reactions.message_id
             )",
            &[space.into()],
        )
        .await?;
    let cutoff = now_ms.saturating_sub(ATTACHMENT_ORPHAN_MS);
    let rows = session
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
    let removed_sha: Vec<String> = rows
        .into_iter()
        .map(|row| row.text(0))
        .collect::<Result<_, _>>()?;
    session
        .execute(
            "DELETE FROM attachments WHERE space_id = ?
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
    Ok(removed_sha)
}

pub(super) async fn apply_chat_retention_and_caps(
    session: &SqlSession,
    channel: &str,
    room: &str,
    now_ms: i64,
    max_total: i64,
    force_dependent_cleanup: bool,
) -> Result<Vec<String>, StoreError> {
    let space = crate::persistence::SPACE_ID;
    // Retention: rows strictly older than (now - 30d) are purged.
    let expired = session
        .execute(
            "DELETE FROM chat_history WHERE space_id = ? AND ts < ?",
            &[
                space.into(),
                now_ms.saturating_sub(CHAT_HISTORY_RETENTION_MS).into(),
            ],
        )
        .await? as usize;
    // Per-thread row cap: keep the newest 300 in this channel/room.
    let room_trimmed = trim_oldest(
        session,
        "chat_history",
        "AND space_id = ? AND channel = ? AND room_id = ?",
        &[space.into(), channel.into(), room.into()],
        CHAT_HISTORY_MAX_PER_CHANNEL,
    )
    .await?;
    // Configurable global disk-ceiling quota across all threads.
    let global_trimmed = trim_oldest(
        session,
        "chat_history",
        "AND space_id = ?",
        &[space.into()],
        max_total,
    )
    .await?;
    if force_dependent_cleanup || expired + room_trimmed + global_trimmed > 0 {
        cleanup_chat_dependents(session, now_ms).await
    } else {
        Ok(Vec::new())
    }
}

pub(super) async fn delete_retained_chat_history(
    session: &SqlSession,
    now_ms: i64,
) -> Result<usize, StoreError> {
    let removed = session
        .execute(
            "DELETE FROM chat_history WHERE space_id = ? AND ts < ?",
            &[
                crate::persistence::SPACE_ID.into(),
                now_ms.saturating_sub(CHAT_HISTORY_RETENTION_MS).into(),
            ],
        )
        .await?;
    Ok(removed as usize)
}

pub(super) async fn trim_global_chat_history(
    session: &SqlSession,
    max_total: i64,
) -> Result<usize, StoreError> {
    trim_oldest(
        session,
        "chat_history",
        "AND space_id = ?",
        &[crate::persistence::SPACE_ID.into()],
        max_total,
    )
    .await
}

/// Trim a lexicographically ordered (`ts ASC, id ASC`) oldest overflow from a
/// table. Deletes oldest rows so the newest `keep` remain. Returns removed rows.
pub(super) async fn trim_oldest(
    session: &SqlSession,
    table: &str,
    filter: &str,
    filter_params: &[SqlVal],
    keep: i64,
) -> Result<usize, StoreError> {
    let count_sql = format!("SELECT COUNT(*) FROM {table} WHERE 1 = 1 {filter}");
    let count = session
        .fetch_optional(&count_sql, filter_params)
        .await?
        .map(|row| row.i64(0))
        .transpose()?
        .unwrap_or(0);
    if count <= keep {
        return Ok(0);
    }
    let excess = count - keep;
    let select_sql =
        format!("SELECT id FROM {table} WHERE 1 = 1 {filter} ORDER BY ts ASC, id ASC LIMIT ?");
    let mut params: Vec<SqlVal> = filter_params.to_vec();
    params.push(excess.into());
    let ids: Vec<i64> = session
        .fetch_all(&select_sql, &params)
        .await?
        .into_iter()
        .map(|row| row.i64(0))
        .collect::<Result<_, _>>()?;
    delete_int_ids(session, table, &ids).await
}

/// Delete rows by surrogate integer `id` in bounded chunks (portable across
/// SQLite, PostgreSQL and MySQL; avoids `DELETE... LIMIT` dialect gaps).
pub(super) async fn delete_int_ids(
    session: &SqlSession,
    table: &str,
    ids: &[i64],
) -> Result<usize, StoreError> {
    let mut removed = 0usize;
    for chunk in ids.chunks(400) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!("DELETE FROM {table} WHERE id IN ({placeholders})");
        let params: Vec<SqlVal> = chunk.iter().map(|id| SqlVal::Int(*id)).collect();
        removed += session.execute(&sql, &params).await? as usize;
    }
    Ok(removed)
}
