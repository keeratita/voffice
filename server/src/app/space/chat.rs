//! Extracted SpaceInner methods (chat) — see space.rs (module-size ratchet ARCH-01).

use super::*;
use crate::db::{is_valid_dm_thread_key, AttachmentMeta, StoredAttachment};

const EPHEMERAL_ATT_MAX_COUNT: usize = 32;
const EPHEMERAL_ATT_MAX_TOTAL_BYTES: usize = 16 * 1024 * 1024;
const EPHEMERAL_ATT_TTL_MS: u64 = limits::EPHEMERAL_ATTACHMENT_TTL_MS;

#[derive(Debug, Clone)]
pub(super) struct EphemeralAttachment {
    meta: AttachmentMeta,
    bytes: Vec<u8>,
    owner: String,
    kind: Option<ChatKind>,
    room: String,
    recipients: HashSet<String>,
    created_at: u64,
}

#[derive(Debug, Default)]
pub(super) struct EphemeralAttachmentStore {
    items: HashMap<String, EphemeralAttachment>,
    total_bytes: usize,
}

impl EphemeralAttachmentStore {
    pub(super) fn prune(&mut self, now_ms: u64) {
        let mut removed_bytes = 0usize;
        self.items.retain(|_, att| {
            let keep = now_ms.saturating_sub(att.created_at) <= EPHEMERAL_ATT_TTL_MS;
            if !keep {
                removed_bytes += att.meta.size;
            }
            keep
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
    }

    pub(super) fn remove_room(&mut self, room: &str) {
        let mut removed_bytes = 0usize;
        self.items.retain(|_, att| {
            let keep = !(att.kind == Some(ChatKind::Region) && att.room == room);
            if !keep {
                removed_bytes += att.meta.size;
            }
            keep
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
    }

    pub(super) fn store(
        &mut self,
        owner: &str,
        mime: &str,
        width: u32,
        height: u32,
        bytes: Vec<u8>,
        now_ms: u64,
    ) -> Option<AttachmentMeta> {
        self.prune(now_ms);
        if bytes.is_empty() || bytes.len() > limits::ATTACHMENT_MAX_BYTES {
            return None;
        }
        if self.items.len() >= EPHEMERAL_ATT_MAX_COUNT
            || self.total_bytes.saturating_add(bytes.len()) > EPHEMERAL_ATT_MAX_TOTAL_BYTES
        {
            return None;
        }
        let id = format!("e_{}", crate::session::new_id());
        let meta = AttachmentMeta {
            id: id.clone(),
            mime: mime.to_string(),
            width,
            height,
            size: bytes.len(),
        };
        self.total_bytes = self.total_bytes.saturating_add(meta.size);
        self.items.insert(
            id,
            EphemeralAttachment {
                meta: meta.clone(),
                bytes,
                owner: owner.to_string(),
                kind: None,
                room: String::new(),
                recipients: HashSet::new(),
                created_at: now_ms,
            },
        );
        Some(meta)
    }
}

fn toggle_live_reaction(
    reactions: &mut HashMap<String, HashSet<String>>,
    emoji: &str,
    username: &str,
    add: bool,
) -> Result<u32, ErrorPayload> {
    let already = reactions
        .get(emoji)
        .map(|set| set.contains(username))
        .unwrap_or(false);
    if add && !already {
        let total: usize = reactions.values().map(|s| s.len()).sum();
        if total >= crate::db::CHAT_REACTION_MAX_PER_MESSAGE as usize {
            return Err(err(ERR_REACTION_LIMIT, MSG_REACTION_LIMIT));
        }
    }
    let next = {
        let set = reactions.entry(emoji.to_string()).or_default();
        if add {
            set.insert(username.to_string());
        } else {
            set.remove(username);
        }
        set.len() as u32
    };
    if next == 0 {
        reactions.remove(emoji);
    }
    Ok(next)
}

impl SpaceInner {
    /// Serialize a RAM-only Region session note for catch-up or
    /// edit/reaction hydration (viewer-personalized `mine` flags).
    fn region_session_item(note: &RegionSessionNote, viewer: &str) -> ChatOutPayload {
        let mut reactions = Vec::new();
        for emoji in REACTION_EMOJIS {
            if let Some(set) = note.live_reactions.get(*emoji) {
                if !set.is_empty() {
                    reactions.push(ChatReactionWire {
                        emoji: (*emoji).to_string(),
                        count: set.len() as u32,
                        mine: set.contains(viewer),
                    });
                }
            }
        }
        ChatOutPayload {
            kind: ChatKind::Region,
            text: note.text.clone(),
            name: note.name.clone(),
            hue: note.hue.clone(),
            id: note.id.clone(),
            ts: note.ts,
            username: note.author.clone(),
            edited_ts: note.edited_ts,
            reactions,
            attachment: note.attachment.clone(),
            reply_to: note.reply_to.clone(),
            thread_key: String::new(),
        }
    }

    fn region_history_payload(&self, room: &str, viewer: &str) -> HistoryPagePayload {
        let items = self
            .region_sessions
            .get(room)
            .map(|session| {
                session
                    .iter()
                    .map(|note| Self::region_session_item(note, viewer))
                    .collect()
            })
            .unwrap_or_default();
        HistoryPagePayload {
            channel: ChatKind::Region,
            room: room.to_string(),
            items,
            has_more: false,
            next_before_ts: 0,
            next_before_seq: 0,
        }
    }

    /// Push the current RAM session buffer (possibly empty) to one entrant.
    pub(super) fn push_region_history_page(&mut self, session_id: &str, room: &str) {
        let Some(viewer) = self
            .participants
            .get(session_id)
            .map(|p| p.username.clone())
        else {
            return;
        };
        let payload = self.region_history_payload(room, &viewer);
        if let Some(p) = self.participants.get_mut(session_id) {
            p.frame(FrameKind::HistoryPage, &payload);
        }
    }

    /// Wipe one Region's ephemeral session immediately (pod lock / empty).
    pub(super) fn clear_region_session(&mut self, room: &str) {
        self.region_sessions.remove(room);
        self.ephemeral_attachments.remove_room(room);
        let stale: Vec<String> = self
            .live_notes
            .iter()
            .filter(|(_, note)| note.kind == ChatKind::Region && note.room == room)
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            self.live_notes.remove(&id);
            self.live_note_order.retain(|(nid, _)| nid != &id);
        }
    }

    /// Wipe every Region session no longer occupied by any participant and
    /// drop empty arrival-order buckets so a future re-entry starts clean.
    pub(super) fn prune_empty_region_sessions(&mut self, live_regions: &HashSet<String>) {
        let stale_sessions: Vec<String> = self
            .region_sessions
            .keys()
            .filter(|room| !live_regions.contains(*room))
            .cloned()
            .collect();
        for room in stale_sessions {
            self.clear_region_session(&room);
        }
        let stale_notes: Vec<String> = self
            .live_notes
            .iter()
            .filter(|(_, note)| note.kind == ChatKind::Region && !live_regions.contains(&note.room))
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale_notes {
            self.live_notes.remove(&id);
            self.live_note_order.retain(|(nid, _)| nid != &id);
        }
        self.region_arrival.retain(|_, list| !list.is_empty());
    }
    pub(super) fn remember_live_note(&mut self, note: LiveChatNote) {
        let id = note.id.clone();
        let ts = note.ts;
        if self.live_notes.insert(id.clone(), note).is_some() {
            self.live_note_order.retain(|(nid, _)| nid != &id);
        }
        self.live_note_order.push_back((id, ts));
        while self.live_notes.len() > LIVE_CHAT_NOTES_MAX {
            let Some((old_id, old_ts)) = self.live_note_order.pop_front() else {
                break;
            };
            if self.live_notes.get(&old_id).map(|n| n.ts) == Some(old_ts) {
                self.live_notes.remove(&old_id);
            }
        }
    }

    /// Broadcast an edit/delete to the channel audience incl. the actor.
    pub(super) fn broadcast_channel_frame(
        &mut self,
        actor_id: &str,
        kind: ChatKind,
        room: &str,
        frame_kind: FrameKind,
        payload: &impl serde::Serialize,
    ) {
        let mut audience: Vec<String> = match kind {
            ChatKind::Everyone => self.participants.keys().cloned().collect(),
            ChatKind::Region => self
                .participants
                .iter()
                .filter(|(_, p)| p.scope_region.as_deref() == Some(room))
                .map(|(rid, _)| rid.clone())
                .collect(),
            ChatKind::Nearby => {
                let mut ids = HashSet::new();
                if let Some(me) = self.participants.get(actor_id) {
                    ids.extend(me.scope.iter().cloned());
                }
                ids.into_iter().collect()
            }
        };
        if !audience.iter().any(|rid| rid == actor_id) {
            audience.push(actor_id.to_string());
        }
        let text = encode_frame(frame_kind, payload);
        for rid in audience {
            if let Some(p) = self.participants.get_mut(&rid) {
                p.enqueue_event(OutEvent::Frame(text.clone()), OutPriority::Reliable);
            }
        }
    }

    pub(super) fn shares_scope_with(&self, a_id: &str, b_id: &str) -> bool {
        match (self.participants.get(a_id), self.participants.get(b_id)) {
            (Some(a), Some(b)) => a.scope.contains(&b.id) || b.scope.contains(&a.id),
            _ => false,
        }
    }

    pub(super) fn broadcast_dm_frame(
        &mut self,
        actor_id: &str,
        thread_key: &str,
        frame_kind: FrameKind,
        payload: &impl serde::Serialize,
    ) {
        let members = self.db.dm_thread_members(thread_key).unwrap_or_default();
        let mut audience: Vec<String> = members
            .into_iter()
            .filter_map(|u| self.by_username.get(&u).cloned())
            .collect();
        if !audience.iter().any(|rid| rid == actor_id) {
            audience.push(actor_id.to_string());
        }
        let text = encode_frame(frame_kind, payload);
        for rid in audience {
            if let Some(p) = self.participants.get_mut(&rid) {
                p.enqueue_event(OutEvent::Frame(text.clone()), OutPriority::Reliable);
            }
        }
    }

    /// Verify edit/delete authorship over a live Nearby note, a
    /// RAM Region session note, or an ACL-checked persisted DM row.
    pub(super) fn resolve_owned_accessible_note(
        &self,
        target: &str,
        username: &str,
        scope_region: Option<&str>,
    ) -> Result<OwnedNoteInfo, ErrorPayload> {
        if let Some(room) = scope_region {
            if let Some(session) = self.region_sessions.get(room) {
                if let Some(note) = session.iter().find(|note| note.id == target) {
                    if note.author != username {
                        return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_AUTHOR));
                    }
                    return Ok(OwnedNoteInfo {
                        kind: ChatKind::Region,
                        room: room.to_string(),
                        thread_key: String::new(),
                        persisted: false,
                        has_attachment: note.attachment.is_some(),
                    });
                }
            }
        }
        if let Some(note) = self.live_notes.get(target) {
            if note.author != username {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_AUTHOR));
            }
            if note.kind == ChatKind::Region && scope_region != Some(note.room.as_str()) {
                return Err(err(ERR_NOT_IN_REGION, MSG_NOT_IN_REGION_LEAVE_REGION));
            }
            return Ok(OwnedNoteInfo {
                kind: note.kind,
                room: note.room.clone(),
                thread_key: String::new(),
                persisted: false,
                has_attachment: !note.attachment_id.is_empty(),
            });
        }
        let rows = self.db.find_chat_history_messages(target).map_err(|e| {
            tracing::warn!(err = %e, "chat history lookup failed");
            err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT)
        })?;
        // Durable history is DM-only (`channel = 'dm'`) with strict member ACL.
        let mut accessible = Vec::new();
        for row in rows {
            if row.channel != "dm" {
                continue;
            }
            if self
                .db
                .is_dm_thread_member(&row.room, username)
                .unwrap_or(false)
            {
                accessible.push(row);
            }
        }
        if accessible.is_empty() {
            return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
        }
        let Some(row) = accessible.iter().find(|row| row.username == username) else {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_AUTHOR));
        };
        Ok(OwnedNoteInfo {
            kind: ChatKind::Everyone, // wire-unused sentinel for DM rows (thread_key populated)
            room: row.room.clone(),
            thread_key: row.room.clone(),
            persisted: true,
            has_attachment: row.attachment.is_some(),
        })
    }

    pub(super) fn handle_chat(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let c: ChatPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT))?;
        if c.id.len() > MESSAGE_ID_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_ID));
        }
        if c.attachment.len() > 64 {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_ATTACHMENT_ID));
        }
        if c.reply_to.len() > limits::REPLY_TO_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_REPLY_TO_ID));
        }
        // World chat (`Everyone`) is no longer used; keep the wire
        // enum slot additive and refuse cleanly.
        if c.kind == ChatKind::Everyone {
            return Err(err(ERR_WORLD_CHAT_DISABLED, MSG_WORLD_CHAT_DISABLED));
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        // Retrying the same client id re-acks with the original timestamp and
        // never re-delivers to recipients (bounded dedupe window).
        if let Some((ts, offline)) = {
            let p = self.participants.get(&id).unwrap();
            recent_message_ack(p, &c.id)
        } {
            if let Some(p) = self.participants.get_mut(&id) {
                p.frame(
                    FrameKind::ChatAck,
                    &ChatAckPayload {
                        id: c.id,
                        ts,
                        offline,
                    },
                );
            }
            return Ok(());
        }
        let (name, hue, username) = {
            let p = self.participants.get(&id).unwrap();
            (p.name.clone(), p.hue.clone(), p.username.clone())
        };
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, CHAT_WINDOW_MS, CHAT_RATE, &mut p.chats) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_CHAT));
            }
            if c.text.chars().count() > CHAT_LEN {
                return Err(err(ERR_TOO_LONG, MSG_TOO_LONG_CHAT));
            }
        }
        // the sender renders its own note locally — server copies go to
        // everyone else only (no double-render on the client ledger)
        let mut history_room: Option<String> = None;
        let recipients: Vec<String> = match c.kind {
            ChatKind::Everyone => {
                return Err(err(ERR_WORLD_CHAT_DISABLED, MSG_WORLD_CHAT_DISABLED));
            }
            ChatKind::Nearby => {
                let me = self.participants.get(&id).unwrap();
                Self::nearby_chat_guard(me)?;
                me.scope.iter().cloned().collect()
            }
            ChatKind::Region => {
                let Some(region) = self.participants.get(&id).unwrap().scope_region.clone() else {
                    return Err(err(ERR_NOT_IN_REGION, MSG_NOT_IN_REGION_OPEN_FLOOR));
                };
                history_room = Some(region.clone());
                self.participants
                    .iter()
                    .filter(|(rid, p)| {
                        rid.as_str() != id.as_str()
                            && p.scope_region.as_deref() == Some(region.as_str())
                    })
                    .map(|(rid, _)| rid.clone())
                    .collect()
            }
        };
        let ts = wall_ms();
        let attachment_meta = if c.attachment.is_empty() {
            None
        } else {
            self.ephemeral_attachments.prune(ts);
            let recipient_usernames: HashSet<String> = recipients
                .iter()
                .filter_map(|rid| self.participants.get(rid).map(|p| p.username.clone()))
                .collect();
            let Some(att) = self.ephemeral_attachments.items.get_mut(&c.attachment) else {
                return Err(err(ERR_ATTACHMENT_INVALID, MSG_ATTACHMENT_INVALID_MISSING));
            };
            if att.owner != username || att.kind.is_some() {
                return Err(err(ERR_ATTACHMENT_INVALID, MSG_ATTACHMENT_INVALID_MISSING));
            }
            att.kind = Some(c.kind);
            att.room = history_room.clone().unwrap_or_default();
            att.recipients = recipient_usernames;
            att.recipients.insert(username.clone());
            Some(att.meta.clone())
        };
        if c.text.trim().is_empty() && attachment_meta.is_none() {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_EMPTY_CHAT_MESSAGE));
        }
        let attachment_wire = attachment_meta.as_ref().map(|a| AttachmentWire {
            id: a.id.clone(),
            mime: a.mime.clone(),
            width: a.width,
            height: a.height,
        });
        let out = ChatOutPayload {
            kind: c.kind,
            text: c.text.clone(),
            name: name.clone(),
            hue: hue.clone(),
            id: c.id.clone(),
            ts,
            username: username.clone(),
            edited_ts: 0,
            reactions: Vec::new(),
            attachment: attachment_wire.clone(),
            reply_to: c.reply_to.clone(),
            thread_key: String::new(),
        };
        let chat_text = encode_frame(FrameKind::Chat, &out);
        for rid in recipients {
            if let Some(p) = self.participants.get_mut(&rid) {
                p.enqueue_event(OutEvent::Frame(chat_text.clone()), OutPriority::Reliable);
            }
        }
        if !c.id.is_empty() {
            if let Some(p) = self.participants.get_mut(&id) {
                push_recent_message(p, &c.id, ts, false);
                p.frame(
                    FrameKind::ChatAck,
                    &ChatAckPayload {
                        id: c.id.clone(),
                        ts,
                        offline: false,
                    },
                );
            }
            if c.kind == ChatKind::Region {
                let room = history_room.unwrap_or_default();
                let session = self.region_sessions.entry(room).or_default();
                session.push_back(RegionSessionNote {
                    id: c.id.clone(),
                    author: username,
                    name,
                    hue,
                    text: c.text,
                    ts,
                    edited_ts: 0,
                    reply_to: c.reply_to,
                    attachment: attachment_wire,
                    live_reactions: HashMap::new(),
                });
                while session.len() > REGION_SESSION_NOTES_MAX {
                    session.pop_front();
                }
            } else {
                self.remember_live_note(LiveChatNote {
                    id: c.id.clone(),
                    author: username,
                    kind: c.kind,
                    room: history_room.unwrap_or_default(),
                    text: c.text,
                    ts,
                    attachment_id: c.attachment,
                    live_reactions: HashMap::new(),
                });
            }
        }
        Ok(())
    }

    /// Edit an own live or retained note; broadcasts the edited copy to
    /// the channel audience (including the author so optimistic-less clients
    /// converge without a second echo path).
    pub(super) fn handle_chat_edit(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let p: ChatEditPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_EDIT))?;
        if p.id.is_empty() || p.id.len() > MESSAGE_ID_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_EDIT));
        }
        if p.text.chars().count() > CHAT_LEN
            || p.text.len() > crate::db::CHAT_HISTORY_MAX_TEXT_BYTES
        {
            return Err(err(ERR_TOO_LONG, MSG_TOO_LONG_CHAT));
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        let (username, scope_region) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (me.username.clone(), me.scope_region.clone())
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, EDIT_RATE_WINDOW_MS, EDIT_RATE, &mut me.edit_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_EDIT));
            }
        }
        let info = self.resolve_owned_accessible_note(&p.id, &username, scope_region.as_deref())?;
        if p.text.trim().is_empty() && !info.has_attachment {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_EMPTY_CHAT_EDIT));
        }
        let edited_ts = wall_ms().max(1);
        let target_id = p.id.clone();
        if info.persisted && !info.thread_key.is_empty() {
            match self.db.update_chat_history_text(
                "dm",
                &info.thread_key,
                &target_id,
                &username,
                &p.text,
                edited_ts as i64,
            ) {
                Ok(true) => {}
                Ok(false) => return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE)),
                Err(e) => {
                    tracing::warn!(err = %e, "chat edit write failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                }
            }
            let out = ChatEditOutPayload {
                kind: info.kind,
                room: info.thread_key.clone(),
                id: target_id,
                text: p.text,
                edited_ts,
                thread_key: info.thread_key.clone(),
            };
            self.broadcast_dm_frame(&id, &info.thread_key, FrameKind::ChatEdit, &out);
            return Ok(());
        }
        if info.kind == ChatKind::Region {
            let Some(session) = self.region_sessions.get_mut(&info.room) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            let Some(note) = session.iter_mut().find(|note| note.id == target_id) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            note.text = p.text.clone();
            note.edited_ts = edited_ts;
        } else if let Some(note) = self.live_notes.get_mut(&target_id) {
            note.text = p.text.clone();
        }
        let out = ChatEditOutPayload {
            kind: info.kind,
            room: if info.kind == ChatKind::Region {
                info.room.clone()
            } else {
                String::new()
            },
            id: target_id.clone(),
            text: p.text,
            edited_ts,
            thread_key: String::new(),
        };
        self.broadcast_channel_frame(&id, info.kind, &info.room, FrameKind::ChatEdit, &out);
        Ok(())
    }

    pub(super) fn handle_chat_delete(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let p: ChatDeletePayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_DELETE))?;
        if p.id.is_empty() || p.id.len() > MESSAGE_ID_MAX {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_DELETE));
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        let (username, scope_region) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (me.username.clone(), me.scope_region.clone())
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, EDIT_RATE_WINDOW_MS, EDIT_RATE, &mut me.edit_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_EDIT));
            }
        }
        let info = self.resolve_owned_accessible_note(&p.id, &username, scope_region.as_deref())?;
        let region_exists = self
            .region_sessions
            .get(&info.room)
            .map(|session| session.iter().any(|note| note.id == p.id))
            .unwrap_or(false);
        if info.persisted && !info.thread_key.is_empty() {
            match self
                .db
                .delete_chat_history_message("dm", &info.thread_key, &p.id, &username)
            {
                Ok(true) => {}
                Ok(false) => return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE)),
                Err(e) => {
                    tracing::warn!(err = %e, "chat delete write failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                }
            }
            let out = ChatDeleteOutPayload {
                kind: info.kind,
                room: info.thread_key.clone(),
                id: p.id,
                thread_key: info.thread_key.clone(),
            };
            self.broadcast_dm_frame(&id, &info.thread_key, FrameKind::ChatDelete, &out);
            return Ok(());
        }
        if info.kind == ChatKind::Region {
            let removed = self
                .region_sessions
                .get_mut(&info.room)
                .and_then(|session| {
                    session
                        .iter()
                        .position(|note| note.id == p.id)
                        .map(|idx| session.remove(idx).is_some())
                })
                .unwrap_or(false);
            if !removed && !region_exists {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            }
        } else if self.live_notes.remove(&p.id).is_some() {
            self.live_note_order.retain(|(nid, _)| nid != &p.id);
        }
        let out = ChatDeleteOutPayload {
            kind: info.kind,
            room: if info.kind == ChatKind::Region {
                info.room.clone()
            } else {
                String::new()
            },
            id: p.id.clone(),
            thread_key: String::new(),
        };
        self.broadcast_channel_frame(&id, info.kind, &info.room, FrameKind::ChatDelete, &out);
        Ok(())
    }

    pub(super) fn handle_reaction(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let p: ReactionPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_REACTION))?;
        if p.target.is_empty()
            || p.target.len() > MESSAGE_ID_MAX
            || !REACTION_EMOJIS.contains(&p.emoji.as_str())
        {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_REACTION));
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        let (username, name, hue, scope_region) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (
                me.username.clone(),
                me.name.clone(),
                me.hue.clone(),
                me.scope_region.clone(),
            )
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, REACTION_WINDOW_MS, REACTION_RATE, &mut me.reaction_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_REACTION));
            }
        }
        let route_kind: ChatKind;
        let route_room: String;
        let mut route_thread_key = String::new();
        let route_persisted: bool;
        let mut nearby_author_id: Option<String> = None;
        let region_room: Option<String> = scope_region.as_deref().and_then(|room| {
            self.region_sessions
                .get(room)
                .filter(|session| session.iter().any(|note| note.id == p.target))
                .map(|_| room.to_string())
        });
        if let Some(room) = region_room {
            route_kind = ChatKind::Region;
            route_room = room;
            route_persisted = false;
        } else if let Some(note) = self.live_notes.get(&p.target).cloned() {
            let accessible = match note.kind {
                ChatKind::Everyone => false,
                ChatKind::Region => false,
                ChatKind::Nearby => {
                    if note.author == username {
                        true
                    } else {
                        self.by_username
                            .get(&note.author)
                            .map(|aid| self.shares_scope_with(&id, aid))
                            .unwrap_or(false)
                    }
                }
            };
            if !accessible {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            }
            route_kind = note.kind;
            route_room = note.room.clone();
            route_persisted = false;
            if note.kind == ChatKind::Nearby {
                nearby_author_id = self.by_username.get(&note.author).cloned();
            }
        } else {
            let rows = self.db.find_chat_history_messages(&p.target).map_err(|e| {
                tracing::warn!(err = %e, "chat reaction lookup failed");
                err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT)
            })?;
            // Durable reactions require strict `dm_threads` membership.
            let Some(row) = rows.into_iter().find(|row| {
                row.channel == "dm"
                    && self
                        .db
                        .is_dm_thread_member(&row.room, &username)
                        .unwrap_or(false)
            }) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            route_kind = ChatKind::Everyone;
            route_room = row.room.clone();
            route_thread_key = row.room;
            route_persisted = true;
        }
        let kind = route_kind;
        let ts = wall_ms().min(i64::MAX as u64) as i64;
        let count: u32 = if route_persisted {
            if p.add {
                match self.db.add_chat_reaction(
                    "dm",
                    &route_thread_key,
                    &p.target,
                    &p.emoji,
                    &username,
                    &name,
                    &hue,
                    ts,
                ) {
                    Ok(Some(count)) => count,
                    Ok(None) => return Err(err(ERR_REACTION_LIMIT, MSG_REACTION_LIMIT)),
                    Err(e) => {
                        tracing::warn!(err = %e, "reaction add failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                }
            } else {
                match self.db.remove_chat_reaction(
                    "dm",
                    &route_thread_key,
                    &p.target,
                    &p.emoji,
                    &username,
                ) {
                    Ok(count) => count,
                    Err(e) => {
                        tracing::warn!(err = %e, "reaction remove failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_CHAT));
                    }
                }
            }
        } else if kind == ChatKind::Region {
            let Some(session) = self.region_sessions.get_mut(&route_room) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            let Some(note) = session.iter_mut().find(|note| note.id == p.target) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            toggle_live_reaction(&mut note.live_reactions, &p.emoji, &username, p.add)?
        } else {
            let Some(note) = self.live_notes.get_mut(&p.target) else {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_MESSAGE));
            };
            toggle_live_reaction(&mut note.live_reactions, &p.emoji, &username, p.add)?
        };
        let out = ReactionOutPayload {
            target: p.target.clone(),
            emoji: p.emoji.clone(),
            add: p.add,
            from: id.clone(),
            name,
            hue,
            count,
            thread_key: route_thread_key.clone(),
        };
        if !route_thread_key.is_empty() {
            self.broadcast_dm_frame(&id, &route_thread_key, FrameKind::Reaction, &out);
            return Ok(());
        }
        let mut audience: Vec<String> = match kind {
            ChatKind::Everyone => Vec::new(),
            ChatKind::Region => self
                .participants
                .iter()
                .filter(|(_, who)| who.scope_region.as_deref() == Some(route_room.as_str()))
                .map(|(rid, _)| rid.clone())
                .collect(),
            ChatKind::Nearby => {
                let mut ids = HashSet::new();
                if let Some(me) = self.participants.get(&id) {
                    ids.extend(me.scope.iter().cloned());
                }
                ids.into_iter().collect()
            }
        };
        if let Some(author_id) = nearby_author_id {
            if !audience.iter().any(|rid| rid == &author_id) {
                audience.push(author_id);
            }
        }
        if !audience.iter().any(|rid| rid == &id) {
            audience.push(id.clone());
        }
        let reaction_text = encode_frame(FrameKind::Reaction, &out);
        for rid in audience {
            if let Some(who) = self.participants.get_mut(&rid) {
                who.enqueue_event(
                    OutEvent::Frame(reaction_text.clone()),
                    OutPriority::Reliable,
                );
            }
        }
        Ok(())
    }

    /// Search retained Everywhen/Region history (bounded results, newest
    /// first). Nearby and whispers are never retained/searchable server-side.
    pub(super) fn handle_chat_search(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let s: ChatSearchPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_CHAT_SEARCH))?;
        let query = s.query.trim().to_string();
        if query.is_empty() || query.chars().count() > limits::SEARCH_QUERY_MAX || query.len() > 256
        {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_SEARCH_QUERY));
        }
        let username = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            if me.is_guest {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
            }
            me.username.clone()
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, SEARCH_RATE_WINDOW_MS, SEARCH_RATE, &mut me.search_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_SEARCH));
            }
        }
        let thread_key = s.thread_key.trim().to_string();
        if thread_key.is_empty() {
            return match s.channel {
                ChatKind::Nearby => Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NEARBY_CHAT_RETAINED)),
                ChatKind::Region => Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_REGION_CHAT_RETAINED)),
                ChatKind::Everyone => Err(err(ERR_WORLD_CHAT_DISABLED, MSG_WORLD_CHAT_DISABLED)),
            };
        }
        if !is_valid_dm_thread_key(&thread_key) {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_DM_THREAD_KEY));
        }
        if !self
            .db
            .is_dm_thread_member(&thread_key, &username)
            .unwrap_or(false)
        {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MEMBER));
        }
        let limit = if s.limit == 0 {
            limits::SEARCH_RESULTS_MAX
        } else {
            (s.limit as usize).min(limits::SEARCH_RESULTS_MAX)
        };
        let now_ms = wall_ms().min(i64::MAX as u64) as i64;
        let page = self
            .db
            .search_chat_history("dm", &thread_key, &query, limit, now_ms)
            .map_err(|e| {
                tracing::warn!(err = %e, "chat search failed");
                err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_SEARCH)
            })?;
        let ids: Vec<String> = page
            .items
            .iter()
            .map(|r| r.message_id.clone())
            .filter(|mid| !mid.is_empty())
            .collect();
        let reactions = if ids.is_empty() {
            HashMap::new()
        } else {
            self.db
                .load_chat_reactions("dm", &thread_key, &ids, &username)
                .unwrap_or_default()
        };
        let items: Vec<ChatOutPayload> = page
            .items
            .into_iter()
            .map(|row| {
                let rs = reactions.get(&row.message_id);
                Self::history_item(s.channel, row, rs)
            })
            .collect();
        let payload = ChatSearchResultsPayload {
            channel: s.channel,
            room: thread_key.clone(),
            query,
            items,
            truncated: page.truncated,
            thread_key,
        };
        if let Some(p) = self.participants.get_mut(&id) {
            p.frame(FrameKind::ChatSearchResults, &payload);
        }
        Ok(())
    }

    /// world-chat history is no longer used; Region stays RAM-only
    /// and DM threads use `dm-history` with strict member ACL checks.
    pub(super) fn handle_history(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: HistoryRequestPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_HISTORY))?;
        {
            let p = self
                .participants
                .get_mut(&id)
                .ok_or_else(|| err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST))?;
            if !Self::rate_ok(now, HISTORY_WINDOW_MS, HISTORY_RATE, &mut p.history_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_HISTORY));
            }
        }
        match r.channel {
            ChatKind::Everyone => Err(err(ERR_WORLD_CHAT_DISABLED, MSG_WORLD_CHAT_DISABLED)),
            ChatKind::Nearby => Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NEARBY_HISTORY_RETAINED)),
            ChatKind::Region => Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_REGION_HISTORY_RETAINED)),
        }
    }

    /// Ephemeral throttled typing indicator inside Here or a DM thread.
    pub(super) fn handle_typing(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let t: TypingPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_TYPING))?;
        if t.thread_key.len() > 64 {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_TYPING_THREAD));
        }
        if t.scope == "dm" && self.participants.get(&id).is_some_and(|p| p.is_guest) {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_DM));
        }
        let (username, name, hue, scope_region, scope_peers) = {
            let Some(me) = self.participants.get_mut(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            if !Self::rate_ok(now, 10_000, 12, &mut me.status_ops) {
                return Ok(());
            }
            (
                me.username.clone(),
                me.name.clone(),
                me.hue.clone(),
                me.scope_region.clone(),
                me.scope.clone(),
            )
        };
        let out = TypingOutPayload {
            from: id.clone(),
            username: username.clone(),
            name,
            hue,
            scope: t.scope.clone(),
            thread_key: t.thread_key.clone(),
            typing: t.typing,
        };
        let recipients: Vec<String> = match t.scope.as_str() {
            "region" => {
                let Some(room) = scope_region else {
                    return Ok(());
                };
                self.participants
                    .iter()
                    .filter(|(rid, p)| {
                        rid.as_str() != id.as_str()
                            && p.scope_region.as_deref() == Some(room.as_str())
                    })
                    .map(|(rid, _)| rid.clone())
                    .collect()
            }
            "nearby" => {
                if scope_region.is_some() {
                    return Ok(());
                }
                scope_peers.into_iter().collect()
            }
            "dm" => {
                if !is_valid_dm_thread_key(&t.thread_key)
                    || !self
                        .db
                        .is_dm_thread_member(&t.thread_key, &username)
                        .unwrap_or(false)
                {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MEMBER));
                }
                self.db
                    .dm_thread_members(&t.thread_key)
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|u| self.by_username.get(&u).cloned())
                    .filter(|rid| rid != &id)
                    .collect()
            }
            _ => return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_TYPING_SCOPE)),
        };
        let typing_text = encode_frame(FrameKind::Typing, &out);
        for rid in recipients {
            if let Some(p) = self.participants.get_mut(&rid) {
                p.enqueue_event(OutEvent::Frame(typing_text.clone()), OutPriority::Reliable);
            }
        }
        Ok(())
    }

    pub(super) fn history_item(
        kind: ChatKind,
        row: ChatHistoryRow,
        reactions: Option<&Vec<crate::db::ChatReactionCount>>,
    ) -> ChatOutPayload {
        let thread_key = if row.channel == "dm" {
            row.room.clone()
        } else {
            String::new()
        };
        ChatOutPayload {
            kind,
            text: row.text,
            name: row.name,
            hue: row.hue,
            id: row.message_id,
            ts: row.ts.max(0) as u64,
            username: row.username,
            edited_ts: row.edited_ts.max(0) as u64,
            reactions: reactions
                .map(|list| {
                    list.iter()
                        .map(|r| ChatReactionWire {
                            emoji: r.emoji.clone(),
                            count: r.count,
                            mine: r.mine,
                        })
                        .collect()
                })
                .unwrap_or_default(),
            attachment: row.attachment.map(|a| AttachmentWire {
                id: a.id,
                mime: a.mime,
                width: a.width,
                height: a.height,
            }),
            reply_to: row.reply_to,
            thread_key,
        }
    }
}

impl SpaceHandle {
    /// Preload a non-guest joiner's DM inbox summary outside `Mutex<SpaceInner>`.
    pub(super) fn preload_join_dm_threads(
        &self,
        session: &Session,
    ) -> Option<protocol::DmThreadsPayload> {
        if session.is_guest() {
            return None;
        }
        let ts_ms = wall_ms().min(i64::MAX as u64) as i64;
        match self
            .persistence
            .db()
            .list_dm_threads(&session.username, ts_ms)
        {
            Ok(summaries) => Some(protocol::DmThreadsPayload {
                threads: summaries
                    .into_iter()
                    .map(|t| protocol::DmThreadWire {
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
            }),
            Err(e) => {
                tracing::warn!(err = %e, "join dm threads preload failed");
                None
            }
        }
    }

    /// Store a validated RAM-only image for an upcoming `Here` note.
    pub fn store_ephemeral_attachment(
        &self,
        owner: &str,
        mime: &str,
        width: u32,
        height: u32,
        bytes: Vec<u8>,
    ) -> Option<AttachmentMeta> {
        let mut g = self.inner.lock().unwrap();
        let now = wall_ms();
        g.ephemeral_attachments
            .store(owner, mime, width, height, bytes, now)
    }

    /// Serve a RAM-only `Here` image only to the uploader (pre-bind),
    /// current occupants of its `Region`, or captured `Nearby` recipients.
    pub fn get_ephemeral_attachment(
        &self,
        id: &str,
        username: &str,
    ) -> Result<Option<StoredAttachment>, &'static str> {
        let mut g = self.inner.lock().unwrap();
        let now = wall_ms();
        g.ephemeral_attachments.prune(now);
        let Some(att) = g.ephemeral_attachments.items.get(id) else {
            return Ok(None);
        };
        let allowed = if att.owner == username {
            true
        } else {
            match att.kind {
                None => false,
                Some(ChatKind::Region) => {
                    g.by_username
                        .get(username)
                        .and_then(|sid| g.participants.get(sid))
                        .and_then(|p| p.scope_region.as_deref())
                        == Some(att.room.as_str())
                }
                Some(ChatKind::Nearby) => att.recipients.contains(username),
                Some(ChatKind::Everyone) => false,
            }
        };
        if !allowed {
            return Err(ERR_FORBIDDEN);
        }
        Ok(Some(StoredAttachment {
            meta: att.meta.clone(),
            bytes: att.bytes.clone(),
        }))
    }
}
