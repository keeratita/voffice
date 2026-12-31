//! Standalone bounded RAM store for ephemeral `Here` / `Nearby` chat images.
//!
//! Extracted out of `SpaceInner` so raw image buffers (up to 16 MiB) never
//! reside inside the 20 Hz simulation actor mutex or block movement/relay
//! frames during HTTP image upload/download.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::db::{AttachmentMeta, StoredAttachment};
use crate::protocol::{limits, ChatKind};

pub const EPHEMERAL_ATT_MAX_COUNT: usize = 32;
pub const EPHEMERAL_ATT_MAX_TOTAL_BYTES: usize = 16 * 1024 * 1024;
pub const EPHEMERAL_ATT_TTL_MS: u64 = limits::EPHEMERAL_ATTACHMENT_TTL_MS;

#[derive(Debug, Clone)]
struct EphemeralEntry {
    meta: AttachmentMeta,
    bytes: Arc<[u8]>,
    space_id: String,
    owner: String,
    kind: Option<ChatKind>,
    room: String,
    recipients: HashSet<String>,
    created_at: u64,
}

#[derive(Debug, Default)]
struct EphemeralState {
    items: HashMap<String, EphemeralEntry>,
    total_bytes: usize,
}

impl EphemeralState {
    fn prune(&mut self, now_ms: u64) {
        let mut removed = 0usize;
        self.items.retain(|_, att| {
            let keep = now_ms.saturating_sub(att.created_at) <= EPHEMERAL_ATT_TTL_MS;
            if !keep {
                removed += att.meta.size;
            }
            keep
        });
        self.total_bytes = self.total_bytes.saturating_sub(removed);
    }
}

fn wall_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EphemeralAccessError {
    Forbidden,
}

pub struct EphemeralBind<'a> {
    pub space_id: &'a str,
    pub id: &'a str,
    pub owner: &'a str,
    pub kind: ChatKind,
    pub room: &'a str,
    pub recipients: HashSet<String>,
}

struct NewEphemeralEntry<'a> {
    space_id: &'a str,
    owner: &'a str,
    mime: &'a str,
    width: u32,
    height: u32,
    bytes: Vec<u8>,
}

/// Thread-safe ephemeral attachment store shared by HTTP upload/download
/// handlers and the Space actor without nesting raw bytes in `SpaceInner`.
#[derive(Clone, Default)]
pub struct EphemeralAttachmentStore {
    inner: Arc<RwLock<EphemeralState>>,
}

impl EphemeralAttachmentStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn store(
        &self,
        space_id: &str,
        owner: &str,
        mime: &str,
        width: u32,
        height: u32,
        bytes: Vec<u8>,
    ) -> Option<AttachmentMeta> {
        self.store_entry(
            NewEphemeralEntry {
                space_id,
                owner,
                mime,
                width,
                height,
                bytes,
            },
            wall_ms(),
        )
    }

    fn store_entry(&self, entry: NewEphemeralEntry<'_>, now_ms: u64) -> Option<AttachmentMeta> {
        let NewEphemeralEntry {
            space_id,
            owner,
            mime,
            width,
            height,
            bytes,
        } = entry;
        if bytes.is_empty() || bytes.len() > limits::ATTACHMENT_MAX_BYTES {
            return None;
        }
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.prune(now_ms);
        if state.items.len() >= EPHEMERAL_ATT_MAX_COUNT
            || state.total_bytes.saturating_add(bytes.len()) > EPHEMERAL_ATT_MAX_TOTAL_BYTES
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
        state.total_bytes = state.total_bytes.saturating_add(meta.size);
        state.items.insert(
            id,
            EphemeralEntry {
                meta: meta.clone(),
                bytes: Arc::from(bytes),
                space_id: space_id.to_string(),
                owner: owner.to_string(),
                kind: None,
                room: String::new(),
                recipients: HashSet::new(),
                created_at: now_ms,
            },
        );
        Some(meta)
    }

    /// Verify an unbound upload belongs to `owner` and bind it to its
    /// audience (`Region` room or `Nearby` recipient username set).
    pub fn bind(&self, req: EphemeralBind<'_>, now_ms: u64) -> Option<AttachmentMeta> {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.prune(now_ms);
        let entry = state.items.get_mut(req.id)?;
        if entry.space_id != req.space_id || entry.owner != req.owner || entry.kind.is_some() {
            return None;
        }
        entry.kind = Some(req.kind);
        entry.room = req.room.to_string();
        entry.recipients = req.recipients;
        Some(entry.meta.clone())
    }

    /// Delete one ephemeral upload (e.g. author deleted their message).
    pub fn remove(&self, space_id: &str, id: &str) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state
            .items
            .get(id)
            .is_some_and(|att| att.space_id == space_id)
        {
            if let Some(removed) = state.items.remove(id) {
                state.total_bytes = state.total_bytes.saturating_sub(removed.meta.size);
            }
        }
    }

    /// Drop every ephemeral image bound to a Region (empty room / pod lock).
    pub fn remove_room(&self, space_id: &str, room: &str) {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut removed = 0usize;
        state.items.retain(|_, att| {
            let keep = !(att.space_id == space_id
                && att.kind == Some(ChatKind::Region)
                && att.room == room);
            if !keep {
                removed += att.meta.size;
            }
            keep
        });
        state.total_bytes = state.total_bytes.saturating_sub(removed);
    }

    /// Fetch image bytes if authorized. `current_region_of` resolves the
    /// requester's live Region from the caller's lightweight snapshot/actor
    /// only when checking a `Region`-scoped image.
    pub fn get_for_user(
        &self,
        space_id: &str,
        id: &str,
        username: &str,
        current_region_of: impl FnOnce(&str) -> Option<String>,
    ) -> Result<Option<StoredAttachment>, EphemeralAccessError> {
        self.get_for_user_at(space_id, id, username, wall_ms(), current_region_of)
    }

    pub fn get_for_user_at(
        &self,
        space_id: &str,
        id: &str,
        username: &str,
        now_ms: u64,
        current_region_of: impl FnOnce(&str) -> Option<String>,
    ) -> Result<Option<StoredAttachment>, EphemeralAccessError> {
        let mut state = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.prune(now_ms);
        let Some(att) = state.items.get(id) else {
            return Ok(None);
        };
        if att.space_id != space_id {
            return Ok(None);
        }
        let allowed = if att.owner == username {
            true
        } else {
            match att.kind {
                None => false,
                Some(ChatKind::Region) => current_region_of(username).as_deref() == Some(&att.room),
                Some(ChatKind::Nearby) => att.recipients.contains(username),
                Some(ChatKind::Everyone) => false,
            }
        };
        if !allowed {
            return Err(EphemeralAccessError::Forbidden);
        }
        Ok(Some(StoredAttachment {
            meta: att.meta.clone(),
            bytes: att.bytes.to_vec(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_space_isolation_room_wipe_and_acl() {
        let store = EphemeralAttachmentStore::new();
        let meta = store
            .store_entry(
                NewEphemeralEntry {
                    space_id: "s1",
                    owner: "alice",
                    mime: "image/png",
                    width: 10,
                    height: 10,
                    bytes: vec![1, 2, 3, 4],
                },
                100,
            )
            .expect("stored");
        assert!(store
            .bind(
                EphemeralBind {
                    space_id: "s2",
                    id: &meta.id,
                    owner: "alice",
                    kind: ChatKind::Region,
                    room: "pod1",
                    recipients: HashSet::new(),
                },
                101,
            )
            .is_none());
        assert!(store
            .bind(
                EphemeralBind {
                    space_id: "s1",
                    id: &meta.id,
                    owner: "alice",
                    kind: ChatKind::Region,
                    room: "pod1",
                    recipients: HashSet::new(),
                },
                102,
            )
            .is_some());
        assert!(store
            .get_for_user_at("s1", &meta.id, "bob", 103, |_| Some("pod1".into()))
            .unwrap()
            .is_some());
        assert_eq!(
            store
                .get_for_user_at("s1", &meta.id, "bob", 104, |_| Some("pod2".into()))
                .unwrap_err(),
            EphemeralAccessError::Forbidden
        );
        store.remove_room("s1", "pod1");
        assert!(store
            .get_for_user_at("s1", &meta.id, "alice", 105, |_| Some("pod1".into()))
            .unwrap()
            .is_none());
    }
}
