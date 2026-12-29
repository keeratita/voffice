//! Lock-decoupled per-session bounded WS outbox, shared frame encoding/deflate
//! helpers, and immutable read snapshots.
//! WS `flush` drains a session's `SessionOutbox` without locking `Mutex<SpaceInner>`
//! and sleeps on `Notify` instead of polling at 20 Hz; HTTP/WS read-only checks
//! (`occupancy`, `map_snapshot`, `is_banned`, `online_usernames`) read
//! `SpaceSnapshot` via `Arc<RwLock<Arc<SpaceSnapshot>>>`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use tokio::sync::Notify;

use super::{OutEvent, OUTBOX_BYTE_CAP, OUTBOX_CAP};
use crate::map::MapDoc;
use crate::protocol::{BIN_OPCODE_DEFLATE_JSON, WS_DEFLATE_MIN_BYTES};

/// Compress a UTF-8 JSON wire frame into `[0x02][raw-deflate]` if it meets the
/// threshold and strictly shrinks; returns `None` otherwise so small or
/// incompressible frames stay plain text.
pub fn deflate_json_frame(raw: &[u8]) -> Option<Arc<[u8]>> {
    if raw.len() < WS_DEFLATE_MIN_BYTES {
        return None;
    }
    let mut out = Vec::with_capacity(raw.len() / 2 + 1);
    out.push(BIN_OPCODE_DEFLATE_JSON);
    let mut encoder = DeflateEncoder::new(out, Compression::fast());
    if encoder.write_all(raw).is_err() {
        return None;
    }
    let out = encoder.finish().ok()?;
    if out.len() < raw.len() {
        Some(Arc::from(out))
    } else {
        None
    }
}

/// Inflate a raw-deflate JSON payload with a strict output cap so malformed or
/// adversarial inputs cannot expand past `max_bytes`.
pub fn inflate_json_frame(compressed: &[u8], max_bytes: usize) -> Option<Vec<u8>> {
    let decoder = DeflateDecoder::new(compressed);
    let mut limited = decoder.take(max_bytes.saturating_add(1) as u64);
    let mut out = Vec::with_capacity(compressed.len().saturating_mul(2).min(max_bytes));
    if limited.read_to_end(&mut out).is_err() {
        return None;
    }
    if out.len() > max_bytes {
        return None;
    }
    Some(out)
}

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
    close_info: Option<(u16, &'static str)>,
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
    needs_notify: AtomicBool,
    notify: Notify,
}

/// Thread-safe handle shared between `Participant` inside the actor and
/// `SpaceHandle:outboxes` drained by the WS task.
#[derive(Debug, Clone)]
pub struct SessionOutbox {
    inner: Arc<OutboxInner>,
}

impl SessionOutbox {
    pub(super) fn new() -> Self {
        Self {
            inner: Arc::new(OutboxInner {
                state: Mutex::new(OutboxQueue::default()),
                needs_resync: AtomicBool::new(false),
                needs_notify: AtomicBool::new(false),
                notify: Notify::new(),
            }),
        }
    }

    pub(super) fn enqueue(&self, ev: OutEvent, ephemeral: bool) {
        let bytes = ev.bytes();
        let was_empty = {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let was_empty = q.queue.is_empty();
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
            was_empty
        };
        if was_empty {
            self.inner.needs_notify.store(true, Ordering::Release);
        }
    }

    pub(super) fn take_pending_notify(&self) -> bool {
        self.inner.needs_notify.swap(false, Ordering::AcqRel)
    }

    pub(super) fn notify_one(&self) {
        self.inner.notify.notify_one();
    }

    /// Wait until a frame is enqueued or the outbox is closed. Uses `Notify`
    /// permit storage so enqueues between `drain()` and `notified().await`
    /// never lose a wakeup.
    pub async fn notified(&self) {
        self.inner.notify.notified().await;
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
        {
            self.inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .closed = true;
        }
        self.inner.notify.notify_one();
    }

    pub(super) fn close_with(&self, code: u16, reason: &'static str) {
        {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            q.closed = true;
            q.close_info.get_or_insert((code, reason));
        }
        self.inner.notify.notify_one();
    }

    pub fn close_info(&self) -> Option<(u16, &'static str)> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .close_info
    }

    pub(super) fn same_as(&self, other: &SessionOutbox) -> bool {
        Arc::ptr_eq(&self.inner, &other.inner)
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
                OutEvent::Binary(b) => (q.ephemeral, format!("bin:{}", b.len())),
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
