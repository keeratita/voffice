//! Lock-decoupled per-session bounded WS outbox and immutable read snapshots.
//! WS `flush` drains a session's `SessionOutbox` without locking `Mutex<SpaceInner>`;
//! HTTP/WS read-only checks (`occupancy`, `map_snapshot`, `is_banned`,
//! `online_usernames`) read `SpaceSnapshot` via `Arc<RwLock<Arc<SpaceSnapshot>>>`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::{OutEvent, OUTBOX_BYTE_CAP, OUTBOX_CAP};
use crate::map::MapDoc;

#[derive(Debug, Clone)]
pub(super) struct QueuedFrame {
    pub(super) frame: OutEvent,
    pub(super) bytes: usize,
    /// Presence is droppable first under outbox pressure; reliable control,
    /// chat, moderation, claims, relay and errors stay prioritized.
    pub(super) ephemeral: bool,
}

#[derive(Debug, Default)]
struct OutboxQueue {
    queue: VecDeque<QueuedFrame>,
    bytes: usize,
    closed: bool,
}

impl OutboxQueue {
    fn over_budget(&self, incoming: usize) -> bool {
        self.queue.len() >= OUTBOX_CAP || self.bytes.saturating_add(incoming) > OUTBOX_BYTE_CAP
    }
}

#[derive(Debug)]
struct OutboxInner {
    state: Mutex<OutboxQueue>,
    needs_resync: AtomicBool,
}

/// Thread-safe handle shared between `Participant` inside the actor and
/// `SpaceHandle:outboxes` drained by the WS task.
#[derive(Debug, Clone)]
pub(super) struct SessionOutbox {
    inner: Arc<OutboxInner>,
}

impl SessionOutbox {
    pub(super) fn new() -> Self {
        Self {
            inner: Arc::new(OutboxInner {
                state: Mutex::new(OutboxQueue::default()),
                needs_resync: AtomicBool::new(false),
            }),
        }
    }

    pub(super) fn enqueue(&self, ev: OutEvent, ephemeral: bool) {
        let bytes = ev.bytes();
        let mut q = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if q.over_budget(bytes) {
            self.inner.needs_resync.store(true, Ordering::Release);
            while q.over_budget(bytes) && !q.queue.is_empty() {
                let idx = q.queue.iter().position(|item| item.ephemeral).unwrap_or(0);
                if let Some(old) = q.queue.remove(idx) {
                    q.bytes = q.bytes.saturating_sub(old.bytes);
                }
            }
        }
        q.bytes = q.bytes.saturating_add(bytes);
        q.queue.push_back(QueuedFrame {
            frame: ev,
            bytes,
            ephemeral,
        });
    }

    /// Returns `None` once closed (discarding unread queued frames on drop,
    /// matching the original actor `participants.remove` contract).
    pub(super) fn drain(&self) -> Option<Vec<OutEvent>> {
        let mut q = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if q.closed {
            q.queue.clear();
            q.bytes = 0;
            return None;
        }
        if q.queue.is_empty() {
            return Some(Vec::new());
        }
        q.bytes = 0;
        let mut events = Vec::with_capacity(q.queue.len());
        while let Some(item) = q.queue.pop_front() {
            events.push(item.frame);
        }
        Some(events)
    }

    pub(super) fn close(&self) {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .closed = true;
    }

    pub(super) fn needs_resync(&self) -> bool {
        self.inner.needs_resync.load(Ordering::Acquire)
    }

    pub(super) fn set_needs_resync(&self, val: bool) {
        self.inner.needs_resync.store(val, Ordering::Release);
    }

    #[cfg(test)]
    pub(super) fn clear(&self) {
        let mut q = self
            .inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        q.queue.clear();
        q.bytes = 0;
        self.inner.needs_resync.store(false, Ordering::Release);
    }

    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .queue
            .len()
    }

    #[cfg(test)]
    pub(super) fn bytes(&self) -> usize {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .bytes
    }

    #[cfg(test)]
    pub(super) fn snapshot_items(&self) -> Vec<(bool, String)> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .queue
            .iter()
            .map(|q| match &q.frame {
                OutEvent::Frame(t) => (q.ephemeral, t.to_string()),
            })
            .collect()
    }
}

/// Immutable read-only snapshot swapped whenever participants, bans, or map change.
#[derive(Debug, Clone)]
pub(super) struct SpaceSnapshot {
    pub(super) map: Arc<MapDoc>,
    pub(super) occupancy: HashMap<String, usize>,
    pub(super) banned: HashSet<String>,
    pub(super) online_usernames: HashSet<String>,
}
