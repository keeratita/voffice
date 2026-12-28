//! Rams-only offline whisper inbox: bounded, never persisted or logged.
//! Offline accounts retrieved from the authenticated directory receive pending
//! notes on their next join; expiry and eviction use the actor logical clock
//! so deterministic integration tests drive them without wall time.

use std::collections::{HashMap, HashSet};

use super::{
    push_recent_message, recent_message_ack, wall_ms, SpaceHandle, SpaceInner, CHAT_LEN, CHAT_RATE,
    CHAT_WINDOW_MS, HISTORY_PAGE_DEFAULT, HISTORY_PAGE_MAX, HISTORY_RATE, HISTORY_WINDOW_MS,
    MESSAGE_ID_MAX,
};
use crate::db::{
    canonical_dm_thread_key, canonical_group_thread_key, is_valid_dm_thread_key, ChatHistoryQuery,
    ChatHistoryRow,
};
use crate::domain::identity::normalize_username;
use crate::messages::*;
use crate::protocol::{
    limits, AttachmentWire, ChatAckPayload, ChatKind, DmHistoryPagePayload,
    DmHistoryRequestPayload, DmThreadWire, DmThreadsPayload, ErrorPayload, Frame, FrameKind,
    WhisperOutPayload, WhisperPayload,
};

const OFFLINE_WHISPER_PER_USER: usize = 25;
const OFFLINE_WHISPER_TOTAL: usize = 500;
const OFFLINE_WHISPER_TTL_MS: u64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone)]
struct OfflineWhisper {
    id: String,
    from_username: String,
    from_name: String,
    from_hue: String,
    text: String,
    sent_at: u64,
    ts: u64,
    /// Group metadata (empty for single-target whispers).
    group_id: String,
    members: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct WhisperInbox {
    queues: HashMap<String, Vec<OfflineWhisper>>,
}

impl WhisperInbox {
    pub(super) fn new() -> Self {
        Self::default()
    }
}

impl SpaceInner {
    pub(super) fn handle_whisper(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let w: WhisperPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_WHISPER))?;
        if w.id.len() > MESSAGE_ID_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_WHISPER_ID));
        }
        if w.reply_to.len() > limits::REPLY_TO_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_REPLY_TO_ID));
        }
        if w.attachment.len() > 64 {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_ATTACHMENT_ID));
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        // Lowest-rank guest passes are restricted from persistent
        // Messages / DMs (Here spatial chat and ephemeral images still work).
        if self.participants.get(&id).is_some_and(|p| p.is_guest) {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
        }
        if let Some((ts, offline)) = {
            let p = self.participants.get(&id).unwrap();
            recent_message_ack(p, &w.id)
        } {
            if let Some(p) = self.participants.get_mut(&id) {
                p.frame(
                    FrameKind::ChatAck,
                    &ChatAckPayload {
                        id: w.id,
                        ts,
                        offline,
                    },
                );
            }
            return Ok(());
        }
        let (sender_username, name, hue) = {
            let p = self.participants.get(&id).unwrap();
            (p.username.clone(), p.name.clone(), p.hue.clone())
        };
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, CHAT_WINDOW_MS, CHAT_RATE, &mut p.chats) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_CHAT));
            }
            if w.text.chars().count() > CHAT_LEN {
                return Err(err(ERR_TOO_LONG, MSG_TOO_LONG_CHAT));
            }
        }
        // Explicit-recipient group whisper (stateless fan-out).
        if !w.targets.is_empty() {
            if w.group_id.is_empty() || w.group_id.len() > MESSAGE_ID_MAX {
                return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_GROUP_ID));
            }
            if w.targets.len() > limits::DM_GROUP_MAX {
                return Err(err(ERR_GROUP_TOO_LARGE, MSG_GROUP_TOO_LARGE));
            }
            let mut members: Vec<String> = vec![sender_username.clone()];
            let mut seen: HashSet<String> = HashSet::new();
            seen.insert(sender_username.clone());
            let mut online_targets: Vec<(String, String)> = Vec::new();
            let mut offline_targets: Vec<String> = Vec::new();
            let mut skipped_self = false;
            for raw in &w.targets {
                let raw = raw.trim();
                if raw.is_empty() {
                    return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE));
                }
                let normalized = normalize_username(raw).ok();
                let (resolved_username, target_session) =
                    if let Some(p) = self.participants.get(raw) {
                        (p.username.clone(), Some(p.id.clone()))
                    } else if let Some(handle) = normalized {
                        if handle == sender_username {
                            skipped_self = true;
                            continue;
                        }
                        if let Some(pid) = self.by_username.get(&handle).cloned() {
                            (handle, Some(pid))
                        } else {
                            (handle, None)
                        }
                    } else {
                        return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE));
                    };
                if resolved_username == sender_username {
                    skipped_self = true;
                    continue;
                }
                if !seen.insert(resolved_username.clone()) {
                    continue;
                }
                if let Some(pid) = target_session {
                    if let Some(target) = self.participants.get(&pid) {
                        if target.is_guest {
                            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
                        }
                        online_targets.push((pid, resolved_username.clone()));
                        members.push(resolved_username);
                        continue;
                    }
                }
                if self.bans.contains_key(&resolved_username)
                    || self
                        .db
                        .get_account(&resolved_username)
                        .ok()
                        .flatten()
                        .is_none()
                {
                    return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE));
                }
                offline_targets.push(resolved_username.clone());
                members.push(resolved_username);
            }
            if members.len() == 1 {
                return Err(err(
                    ERR_UNDELIVERABLE,
                    if skipped_self {
                        MSG_UNDELIVERABLE_SELF
                    } else {
                        MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE
                    },
                ));
            }
            let ts = wall_ms();
            let offline_any = !offline_targets.is_empty();
            let thread_key = canonical_group_thread_key(&w.group_id);
            let row_id = if w.id.is_empty() {
                format!("dm_{}", crate::session::new_id())
            } else {
                w.id.clone()
            };
            // A durable duplicate retry may carry an attachment already bound
            // to that stored row; recover the ack before validating unbound
            // attachment state so image retries are idempotent too.
            if !w.id.is_empty() {
                match self.recover_duplicate_dm(
                    &id,
                    &w.id,
                    &thread_key,
                    &row_id,
                    &sender_username,
                    offline_any,
                ) {
                    Ok(true) => return Ok(()),
                    Ok(false) => {}
                    Err(e) => {
                        tracing::warn!(err = %e, "group dm duplicate lookup failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                }
            }
            let attachment_meta = if w.attachment.is_empty() {
                None
            } else {
                let check_now = ts.min(i64::MAX as u64) as i64;
                match self
                    .db
                    .validate_attachment(&w.attachment, &sender_username, check_now)
                {
                    Ok(Some(meta)) => Some(meta),
                    Ok(None) => {
                        if !w.id.is_empty()
                            && self
                                .recover_duplicate_dm(
                                    &id,
                                    &w.id,
                                    &thread_key,
                                    &row_id,
                                    &sender_username,
                                    offline_any,
                                )
                                .unwrap_or(false)
                        {
                            return Ok(());
                        }
                        return Err(err(ERR_ATTACHMENT_INVALID, MSG_ATTACHMENT_INVALID_MISSING));
                    }
                    Err(e) => {
                        tracing::warn!(err = %e, "attachment validation failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                }
            };
            if w.text.trim().is_empty() && attachment_meta.is_none() {
                return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_EMPTY_CHAT_MESSAGE));
            }
            let allowed = self
                .db
                .ensure_dm_thread(&thread_key, &members, &sender_username, ts as i64)
                .map_err(|e| {
                    tracing::warn!(err = %e, "ensure group dm thread failed");
                    err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT)
                })?;
            if !allowed {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MEMBER));
            }
            let attachment_wire = attachment_meta.as_ref().map(|a| AttachmentWire {
                id: a.id.clone(),
                mime: a.mime.clone(),
                width: a.width,
                height: a.height,
            });
            match self.db.append_chat_history(
                ChatHistoryRow {
                    seq: 0,
                    channel: "dm".into(),
                    room: thread_key.clone(),
                    message_id: row_id.clone(),
                    ts: ts as i64,
                    name: name.clone(),
                    hue: hue.clone(),
                    text: w.text.clone(),
                    username: sender_username.clone(),
                    edited_ts: 0,
                    attachment: attachment_meta,
                    reply_to: w.reply_to.clone(),
                },
                ts as i64,
            ) {
                Ok(true) => {}
                Ok(false) => {
                    match self.recover_duplicate_dm(
                        &id,
                        &w.id,
                        &thread_key,
                        &row_id,
                        &sender_username,
                        offline_any,
                    ) {
                        Ok(true) => return Ok(()),
                        Ok(false) => {
                            tracing::warn!("group dm persist rejected without matching duplicate");
                            return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                        }
                        Err(e) => {
                            tracing::warn!(err = %e, "group dm duplicate lookup failed");
                            return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!(err = %e, "group dm persist failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                }
            }
            for (target_id, _) in online_targets {
                let out = WhisperOutPayload {
                    from: id.clone(),
                    name: name.clone(),
                    hue: hue.clone(),
                    text: w.text.clone(),
                    id: row_id.clone(),
                    ts,
                    group_id: w.group_id.clone(),
                    members: members.clone(),
                    username: sender_username.clone(),
                    thread_key: thread_key.clone(),
                    reply_to: w.reply_to.clone(),
                    edited_ts: 0,
                    reactions: Vec::new(),
                    attachment: attachment_wire.clone(),
                };
                if let Some(p) = self.participants.get_mut(&target_id) {
                    p.frame(FrameKind::Whisper, &out);
                }
            }
            for username in offline_targets {
                self.queue_offline_whisper(
                    username,
                    OfflineWhisper {
                        id: row_id.clone(),
                        from_username: sender_username.clone(),
                        from_name: name.clone(),
                        from_hue: hue.clone(),
                        text: w.text.clone(),
                        sent_at: now,
                        ts,
                        group_id: w.group_id.clone(),
                        members: members.clone(),
                    },
                );
            }
            if let Some(p) = self.participants.get_mut(&id) {
                if !w.id.is_empty() {
                    push_recent_message(p, &w.id, ts, offline_any);
                    p.frame(
                        FrameKind::ChatAck,
                        &ChatAckPayload {
                            id: w.id,
                            ts,
                            offline: offline_any,
                        },
                    );
                }
            }
            return Ok(());
        }
        let normalized_target = normalize_username(&w.target).ok();
        if w.target == id
            || w.target.eq_ignore_ascii_case(&sender_username)
            || normalized_target.as_deref() == Some(sender_username.as_str())
        {
            return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_SELF));
        }
        let online_target = if self.participants.contains_key(&w.target) {
            Some(w.target.clone())
        } else {
            normalized_target
                .as_ref()
                .and_then(|u| self.by_username.get(u).cloned())
        };
        if online_target
            .as_deref()
            .and_then(|tid| self.participants.get(tid))
            .is_some_and(|p| p.is_guest)
        {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
        }
        if online_target.as_deref() == Some(id.as_str()) {
            return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_SELF));
        }
        let recipient_username = if let Some(ref target_id) = online_target {
            self.participants
                .get(target_id)
                .map(|p| p.username.clone())
                .unwrap_or_default()
        } else {
            let Some(username) = normalized_target else {
                return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE));
            };
            if self.bans.contains_key(&username)
                || self.db.get_account(&username).ok().flatten().is_none()
            {
                return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_ADDRESSEE_OFFLINE));
            }
            username
        };
        let ts = wall_ms();
        let offline = online_target.is_none();
        let thread_key = canonical_dm_thread_key(&sender_username, &recipient_username);
        let row_id = if w.id.is_empty() {
            format!("dm_{}", crate::session::new_id())
        } else {
            w.id.clone()
        };
        if !w.id.is_empty() {
            match self.recover_duplicate_dm(
                &id,
                &w.id,
                &thread_key,
                &row_id,
                &sender_username,
                offline,
            ) {
                Ok(true) => return Ok(()),
                Ok(false) => {}
                Err(e) => {
                    tracing::warn!(err = %e, "dm duplicate lookup failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                }
            }
        }
        let attachment_meta = if w.attachment.is_empty() {
            None
        } else {
            let check_now = ts.min(i64::MAX as u64) as i64;
            match self
                .db
                .validate_attachment(&w.attachment, &sender_username, check_now)
            {
                Ok(Some(meta)) => Some(meta),
                Ok(None) => {
                    if !w.id.is_empty()
                        && self
                            .recover_duplicate_dm(
                                &id,
                                &w.id,
                                &thread_key,
                                &row_id,
                                &sender_username,
                                offline,
                            )
                            .unwrap_or(false)
                    {
                        return Ok(());
                    }
                    return Err(err(ERR_ATTACHMENT_INVALID, MSG_ATTACHMENT_INVALID_MISSING));
                }
                Err(e) => {
                    tracing::warn!(err = %e, "attachment validation failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                }
            }
        };
        if w.text.trim().is_empty() && attachment_meta.is_none() {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_EMPTY_CHAT_MESSAGE));
        }
        let mut members = vec![sender_username.clone(), recipient_username.clone()];
        members.sort();
        let allowed = self
            .db
            .ensure_dm_thread(&thread_key, &members, &sender_username, ts as i64)
            .map_err(|e| {
                tracing::warn!(err = %e, "ensure dm thread failed");
                err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT)
            })?;
        if !allowed {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MEMBER));
        }
        let attachment_wire = attachment_meta.as_ref().map(|a| AttachmentWire {
            id: a.id.clone(),
            mime: a.mime.clone(),
            width: a.width,
            height: a.height,
        });
        match self.db.append_chat_history(
            ChatHistoryRow {
                seq: 0,
                channel: "dm".into(),
                room: thread_key.clone(),
                message_id: row_id.clone(),
                ts: ts as i64,
                name: name.clone(),
                hue: hue.clone(),
                text: w.text.clone(),
                username: sender_username.clone(),
                edited_ts: 0,
                attachment: attachment_meta,
                reply_to: w.reply_to.clone(),
            },
            ts as i64,
        ) {
            Ok(true) => {}
            Ok(false) => {
                match self.recover_duplicate_dm(
                    &id,
                    &w.id,
                    &thread_key,
                    &row_id,
                    &sender_username,
                    offline,
                ) {
                    Ok(true) => return Ok(()),
                    Ok(false) => {
                        tracing::warn!("dm persist rejected without matching duplicate");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                    Err(e) => {
                        tracing::warn!(err = %e, "dm duplicate lookup failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                }
            }
            Err(e) => {
                tracing::warn!(err = %e, "dm persist failed");
                return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
            }
        }
        if let Some(target_id) = online_target {
            let out = WhisperOutPayload {
                from: id.clone(),
                name,
                hue,
                text: w.text,
                id: row_id,
                ts,
                group_id: String::new(),
                members,
                username: sender_username,
                thread_key,
                reply_to: w.reply_to,
                edited_ts: 0,
                reactions: Vec::new(),
                attachment: attachment_wire,
            };
            if let Some(p) = self.participants.get_mut(&target_id) {
                p.frame(FrameKind::Whisper, &out);
            }
            if let Some(p) = self.participants.get_mut(&id) {
                if !w.id.is_empty() {
                    push_recent_message(p, &w.id, ts, false);
                    p.frame(
                        FrameKind::ChatAck,
                        &ChatAckPayload {
                            id: w.id,
                            ts,
                            offline: false,
                        },
                    );
                }
            }
            return Ok(());
        }
        // Offline copy still lands in RAM queue for legacy reconnect parity.
        self.queue_offline_whisper(
            recipient_username,
            OfflineWhisper {
                id: row_id,
                from_username: sender_username,
                from_name: name,
                from_hue: hue,
                text: w.text,
                sent_at: now,
                ts,
                group_id: String::new(),
                members: Vec::new(),
            },
        );
        if let Some(p) = self.participants.get_mut(&id) {
            if !w.id.is_empty() {
                push_recent_message(p, &w.id, ts, true);
                p.frame(
                    FrameKind::ChatAck,
                    &ChatAckPayload {
                        id: w.id,
                        ts,
                        offline: true,
                    },
                );
            }
        }
        Ok(())
    }

    /// Duplicate retry after a durable DM row already exists: re-ack the
    /// sender from the stored row without redelivering to recipients.
    fn recover_duplicate_dm(
        &mut self,
        participant_id: &str,
        client_message_id: &str,
        thread_key: &str,
        row_id: &str,
        sender_username: &str,
        offline: bool,
    ) -> Result<bool, crate::persistence::StoreError> {
        let Some(existing) = durable_dm_row(&self.db, thread_key, row_id, sender_username)? else {
            return Ok(false);
        };
        if let Some(p) = self.participants.get_mut(participant_id) {
            if !client_message_id.is_empty() {
                let original_ts = existing.ts.max(0) as u64;
                push_recent_message(p, client_message_id, original_ts, offline);
                p.frame(
                    FrameKind::ChatAck,
                    &ChatAckPayload {
                        id: client_message_id.to_string(),
                        ts: original_ts,
                        offline,
                    },
                );
            }
        }
        Ok(true)
    }

    /// Push the authenticated user's persisted `Messages` inbox rows.
    pub(super) fn handle_dm_threads(&mut self, id: String) -> Result<(), ErrorPayload> {
        let username = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            if me.is_guest {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
            }
            me.username.clone()
        };
        let now_ms = wall_ms().min(i64::MAX as u64) as i64;
        let summaries = self.db.list_dm_threads(&username, now_ms).map_err(|e| {
            tracing::warn!(err = %e, "list dm threads failed");
            err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT)
        })?;
        let payload = DmThreadsPayload {
            threads: summaries
                .into_iter()
                .map(|t| DmThreadWire {
                    thread_key: t.thread_key,
                    is_group: t.is_group,
                    members: t.members,
                    last_text: t.last_text,
                    last_who: t.last_who,
                    last_username: t.last_username,
                    last_hue: t.last_hue,
                    last_ts: t.last_ts,
                    last_has_attachment: t.last_has_attachment,
                })
                .collect(),
        };
        if let Some(p) = self.participants.get_mut(&id) {
            p.frame(FrameKind::DmThreads, &payload);
        }
        Ok(())
    }

    /// Load one bounded page for a `dm:` / `group:` thread (strict
    /// `dm_threads` membership ACL — zero staff override).
    pub(super) fn handle_dm_history(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: DmHistoryRequestPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_DM_HISTORY))?;
        if !is_valid_dm_thread_key(&r.thread_key) {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_DM_THREAD_KEY));
        }
        let username = {
            let p = self
                .participants
                .get_mut(&id)
                .ok_or_else(|| err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST))?;
            if p.is_guest {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
            }
            if !Self::rate_ok(now, HISTORY_WINDOW_MS, HISTORY_RATE, &mut p.history_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_HISTORY));
            }
            p.username.clone()
        };
        if !self
            .db
            .is_dm_thread_member(&r.thread_key, &username)
            .unwrap_or(false)
        {
            let me = username.to_ascii_lowercase();
            let uncreated_self_dm = self
                .db
                .dm_thread_members(&r.thread_key)
                .map(|m| m.is_empty())
                .unwrap_or(false)
                && r.thread_key
                    .strip_prefix("dm:")
                    .and_then(|rest| rest.split_once(':'))
                    .is_some_and(|(a, b)| a == me || b == me);
            if uncreated_self_dm {
                if let Some(p) = self.participants.get_mut(&id) {
                    p.frame(
                        FrameKind::DmHistoryPage,
                        &DmHistoryPagePayload {
                            thread_key: r.thread_key,
                            members: vec![],
                            items: vec![],
                            has_more: false,
                            next_before_ts: 0,
                            next_before_seq: 0,
                        },
                    );
                }
                return Ok(());
            }
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MEMBER));
        }
        let members = self.db.dm_thread_members(&r.thread_key).unwrap_or_default();
        let limit = if r.limit == 0 {
            HISTORY_PAGE_DEFAULT
        } else {
            r.limit.min(HISTORY_PAGE_MAX)
        } as usize;
        let now_ms = wall_ms().min(i64::MAX as u64) as i64;
        let page = self
            .db
            .load_chat_history(ChatHistoryQuery {
                channel: "dm".into(),
                room: r.thread_key.clone(),
                before_ts: r.before_ts.min(i64::MAX as u64) as i64,
                before_seq: r.before_seq.min(i64::MAX as u64) as i64,
                limit,
                now_ms,
            })
            .map_err(|e| {
                tracing::warn!(err = %e, "dm history load failed");
                err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_HISTORY)
            })?;
        let ids: Vec<String> = page
            .items
            .iter()
            .map(|row| row.message_id.clone())
            .filter(|mid| !mid.is_empty())
            .collect();
        let reactions = if ids.is_empty() {
            HashMap::new()
        } else {
            self.db
                .load_chat_reactions("dm", &r.thread_key, &ids, &username)
                .unwrap_or_default()
        };
        let payload = DmHistoryPagePayload {
            thread_key: r.thread_key,
            members,
            items: page
                .items
                .into_iter()
                .map(|row| {
                    let rs = reactions.get(&row.message_id);
                    Self::history_item(ChatKind::Everyone, row, rs)
                })
                .collect(),
            has_more: page.has_more,
            next_before_ts: page.next_before_ts,
            next_before_seq: page.next_before_seq,
        };
        if let Some(p) = self.participants.get_mut(&id) {
            p.frame(FrameKind::DmHistoryPage, &payload);
        }
        Ok(())
    }

    fn queue_offline_whisper(&mut self, recipient: String, msg: OfflineWhisper) {
        let now = self.now.max(msg.sent_at);
        let queues = &mut self.offline_whispers.queues;
        queues.retain(|_, list| {
            list.retain(|m| now.saturating_sub(m.sent_at) <= OFFLINE_WHISPER_TTL_MS);
            !list.is_empty()
        });
        let total: usize = queues.values().map(Vec::len).sum();
        if total >= OFFLINE_WHISPER_TOTAL {
            let oldest = queues
                .iter()
                .filter_map(|(key, list)| list.first().map(|m| (key.clone(), m.sent_at)))
                .min_by_key(|(_, at)| *at);
            if let Some((key, _)) = oldest {
                if let Some(list) = queues.get_mut(&key) {
                    if !list.is_empty() {
                        list.remove(0);
                    }
                    if list.is_empty() {
                        queues.remove(&key);
                    }
                }
            }
        }
        let list = queues.entry(recipient).or_default();
        if list.len() >= OFFLINE_WHISPER_PER_USER {
            list.remove(0);
        }
        list.push(msg);
    }

    /// Deliver any queued offline notes for `username` to their freshly
    /// joined participant `session_id`, attributing each sender by their live
    /// session id when available or durable username otherwise.
    pub(super) fn deliver_offline_whispers(&mut self, username: &str, session_id: &str, now: u64) {
        let pending = self
            .offline_whispers
            .queues
            .remove(username)
            .unwrap_or_default();
        if pending.is_empty() {
            return;
        }
        let outgoing: Vec<WhisperOutPayload> = pending
            .into_iter()
            .filter(|msg| now.saturating_sub(msg.sent_at) <= OFFLINE_WHISPER_TTL_MS)
            .map(|msg| {
                let thread_key = if !msg.group_id.is_empty() {
                    canonical_group_thread_key(&msg.group_id)
                } else {
                    canonical_dm_thread_key(&msg.from_username, username)
                };
                WhisperOutPayload {
                    from: self
                        .by_username
                        .get(&msg.from_username)
                        .cloned()
                        .unwrap_or_else(|| msg.from_username.clone()),
                    name: msg.from_name,
                    hue: msg.from_hue,
                    text: msg.text,
                    id: msg.id,
                    ts: msg.ts,
                    group_id: msg.group_id,
                    members: msg.members,
                    username: msg.from_username,
                    thread_key,
                    reply_to: String::new(),
                    edited_ts: 0,
                    reactions: Vec::new(),
                    attachment: None,
                }
            })
            .collect();
        if let Some(p) = self.participants.get_mut(session_id) {
            for out in outgoing {
                p.frame(FrameKind::Whisper, &out);
            }
        }
    }
}

impl SpaceHandle {
    /// Durably keyed usernames currently connected.
    pub fn online_usernames(&self) -> HashSet<String> {
        self.snapshot.read().unwrap().online_usernames.clone()
    }
}

fn durable_dm_row(
    db: &crate::db::Db,
    thread_key: &str,
    message_id: &str,
    username: &str,
) -> Result<Option<ChatHistoryRow>, crate::persistence::StoreError> {
    if message_id.is_empty() {
        return Ok(None);
    }
    Ok(db
        .find_chat_history_messages(message_id)?
        .into_iter()
        .find(|row| {
            row.channel == "dm"
                && row.room == thread_key
                && row.message_id == message_id
                && row.username == username
        }))
}
