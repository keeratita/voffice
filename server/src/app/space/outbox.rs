//! Lock-decoupled per-session bounded WS outbox and immutable read snapshots.
//! WS `flush` drains a session's `SessionOutbox` without locking `Mutex<SpaceInner>`
//! and sleeps on `Notify` instead of polling at 20 Hz; HTTP/WS read-only checks
//! (`occupancy`, `map_snapshot`, `is_banned`, `online_usernames`) read
//! `SpaceSnapshot` via `Arc<RwLock<Arc<SpaceSnapshot>>>`.
//!
//! Priority policy: ephemeral presence/pose frames absorb all pressure first,
//! then disposable reliable user traffic. Authority/connection state is
//! protected; if it cannot fit, the outbox closes so reconnect rebuilds it
//! from a fresh welcome snapshot.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use tokio::sync::Notify;

use super::{OUTBOX_BYTE_CAP, OUTBOX_CAP};
use crate::map::MapDoc;
use crate::metrics::{Metrics, MetricsKey};
use crate::protocol::{self, FrameKind};

/// Maximum participant count supported via chunked `roster-snapshot` delivery.
/// Legacy clients without `roster-snapshot` continue receiving per-mover
/// `presence` frames bounded by `OUTBOX_CAP`.
pub const MAX_DELIVERABLE_PARTICIPANTS: usize = 2048;
/// Legacy per-frame resync ceiling (used only when a client did not negotiate
/// `roster-snapshot`).
#[allow(dead_code)]
pub const MAX_LEGACY_RESYNC_PARTICIPANTS: usize = OUTBOX_CAP - 16;

#[derive(Debug)]
struct OutFrameInner {
    text: String,
    deflated: OnceLock<Option<Arc<[u8]>>>,
}

/// Immutable UTF-8 JSON frame shared across fan-out recipients. Text and the
/// lazy compression slot share one allocation; the WS transport deflates a
/// broadcast once across all capable sockets instead of repeating it per
/// connection.
#[derive(Debug, Clone)]
pub struct OutFrame(Arc<OutFrameInner>);

impl OutFrame {
    pub fn new(text: impl Into<String>) -> Self {
        Self(Arc::new(OutFrameInner {
            text: text.into(),
            deflated: OnceLock::new(),
        }))
    }

    /// Run `compress` at most once for this frame and share its result.
    pub fn deflated_with(
        &self,
        compress: impl FnOnce(&[u8]) -> Option<Arc<[u8]>>,
    ) -> Option<Arc<[u8]>> {
        self.0
            .deflated
            .get_or_init(|| compress(self.0.text.as_bytes()))
            .clone()
    }
}

impl std::ops::Deref for OutFrame {
    type Target = str;

    fn deref(&self) -> &Self::Target {
        self.0.text.as_str()
    }
}

impl AsRef<[u8]> for OutFrame {
    fn as_ref(&self) -> &[u8] {
        self.0.text.as_bytes()
    }
}

impl std::fmt::Display for OutFrame {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0.text)
    }
}

#[derive(Debug, Clone)]
pub enum OutEvent {
    /// Shared immutable UTF-8 JSON frame (refcounted zero-copy clone).
    Frame(OutFrame),
    /// Shared immutable binary frame (`0x01` pose-bin or `0x02` deflate-json).
    Binary(Arc<[u8]>),
}

impl OutEvent {
    pub fn frame(text: impl Into<String>) -> Self {
        OutEvent::Frame(OutFrame::new(text))
    }

    fn bytes(&self) -> usize {
        match self {
            OutEvent::Frame(text) => text.len(),
            OutEvent::Binary(data) => data.len(),
        }
    }
}

/// Serialize a frame once for fan-out loops sharing the same `OutFrame`.
pub(super) fn encode_frame(kind: FrameKind, payload: &impl serde::Serialize) -> OutFrame {
    OutFrame::new(protocol::Frame::json(kind, payload))
}

/// Classify outbound frames for bounded-outbox pressure policy.
pub(super) fn priority_for_kind(kind: FrameKind) -> OutPriority {
    match kind {
        // Authority-bearing presence (welcome self snapshot, gone, rejected
        // move/seat sync) must bypass this arm via frame_with_priority(...,
        // OutPriority::Protected).
        FrameKind::Presence => OutPriority::Ephemeral,
        FrameKind::Welcome
        | FrameKind::MapUpdate
        | FrameKind::Scope
        | FrameKind::ConvoTeardown
        | FrameKind::Claims
        | FrameKind::PodLock
        | FrameKind::KnockOut
        | FrameKind::KnockResult
        | FrameKind::PodGuest
        | FrameKind::PodDecor
        | FrameKind::PodDecorSync
        | FrameKind::Stage
        | FrameKind::ShareEvent
        | FrameKind::Kick
        | FrameKind::Ban
        | FrameKind::Unban
        | FrameKind::Bans
        | FrameKind::Role
        | FrameKind::Roles
        | FrameKind::ModAction
        | FrameKind::Moderation
        | FrameKind::SfuGrant
        | FrameKind::RosterSnapshot
        | FrameKind::Draining
        | FrameKind::Hb
        | FrameKind::Error => OutPriority::Protected,
        FrameKind::Join
        | FrameKind::Move
        | FrameKind::PoseBatch
        | FrameKind::Chat
        | FrameKind::Whisper
        | FrameKind::ChatAck
        | FrameKind::ChatEdit
        | FrameKind::ChatDelete
        | FrameKind::Reaction
        | FrameKind::ChatSearch
        | FrameKind::ChatSearchResults
        | FrameKind::History
        | FrameKind::HistoryPage
        | FrameKind::DmThreads
        | FrameKind::DmHistory
        | FrameKind::DmHistoryPage
        | FrameKind::Typing
        | FrameKind::Poke
        | FrameKind::Claim
        | FrameKind::Release
        | FrameKind::Knock
        | FrameKind::PodDecorSet
        | FrameKind::PodDecorReset
        | FrameKind::Offer
        | FrameKind::Answer
        | FrameKind::Ice
        | FrameKind::MediaState
        | FrameKind::Status
        | FrameKind::ShareRequest
        | FrameKind::Avatar => OutPriority::Reliable,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum OutPriority {
    /// Presence/pose deltas that can be rebuilt from a full resync.
    Ephemeral,
    /// User traffic that may be evicted after ephemerals under pressure.
    Reliable,
    /// Authority/connection state (welcome, scope, roles, moderation,
    /// authority-bearing presence such as gone/self snapshots, claims, errors,
    /// SFU grants). Overflow closes the outbox so reconnect rebuilds state
    /// instead of silently evicting an authority frame.
    Protected,
}

#[derive(Debug, Clone)]
pub(super) struct QueuedFrame {
    pub(super) frame: OutEvent,
    pub(super) bytes: usize,
    pub(super) priority: OutPriority,
    /// Member of a full-world resync snapshot that a newer snapshot supersedes.
    pub(super) snapshot: bool,
}

#[derive(Debug, Default)]
struct OutboxQueue {
    queue: VecDeque<QueuedFrame>,
    /// Latest-wins movement pose lane: overwriting an entry for the same `uid`
    /// prevents stalled sockets from accumulating stale `pose-bin` backlogs.
    poses: HashMap<u64, crate::protocol::PoseDeltaPayload>,
    pose_bin_mode: bool,
    bytes: usize,
    closed: bool,
    close_info: Option<(u16, &'static str)>,
}

impl OutboxQueue {
    fn over_budget(&self, incoming: usize) -> bool {
        self.queue.len() >= OUTBOX_CAP || self.bytes.saturating_add(incoming) > OUTBOX_BYTE_CAP
    }

    fn evict_first(&mut self, priority: OutPriority) -> bool {
        let Some(idx) = self.queue.iter().position(|item| item.priority == priority) else {
            return false;
        };
        let Some(old) = self.queue.remove(idx) else {
            return false;
        };
        self.bytes = self.bytes.saturating_sub(old.bytes);
        true
    }

    /// Resync snapshot frames are rebuildable: evict the oldest to make room
    /// for fresh authority state before ever closing the connection.
    fn evict_snapshot_frame(&mut self) -> bool {
        let Some(idx) = self.queue.iter().position(|item| item.snapshot) else {
            return false;
        };
        let Some(old) = self.queue.remove(idx) else {
            return false;
        };
        self.bytes = self.bytes.saturating_sub(old.bytes);
        true
    }
}

#[derive(Debug)]
struct OutboxInner {
    state: Mutex<OutboxQueue>,
    metrics: Arc<Metrics>,
    needs_resync: AtomicBool,
    /// A resync snapshot could not fit alongside reliable backlog; wait until
    /// draining clears the queue instead of rebuilding snapshots every tick.
    resync_deferred: AtomicBool,
    needs_notify: AtomicBool,
    any_notify: Arc<AtomicBool>,
    notify: Notify,
}

/// Thread-safe handle shared between `Participant` inside the actor and
/// `SpaceHandle:outboxes` drained by the WS task.
#[derive(Debug, Clone)]
pub struct SessionOutbox {
    inner: Arc<OutboxInner>,
}

impl SessionOutbox {
    pub(super) fn new(metrics: Arc<Metrics>, any_notify: Arc<AtomicBool>) -> Self {
        Self {
            inner: Arc::new(OutboxInner {
                state: Mutex::new(OutboxQueue::default()),
                metrics,
                needs_resync: AtomicBool::new(false),
                resync_deferred: AtomicBool::new(false),
                needs_notify: AtomicBool::new(false),
                any_notify,
                notify: Notify::new(),
            }),
        }
    }

    pub(super) fn enqueue(&self, ev: OutEvent, priority: OutPriority) {
        let bytes = ev.bytes();
        let notify;
        {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if q.closed {
                return;
            }
            if q.over_budget(bytes) {
                self.inner.needs_resync.store(true, Ordering::Release);
                if bytes > OUTBOX_BYTE_CAP {
                    // An individually oversized frame cannot fit even on an
                    // empty queue: reject it without evicting queued state.
                    let mut dropped = 1;
                    if priority == OutPriority::Protected {
                        dropped += q.queue.len() as u64;
                        q.queue.clear();
                        q.bytes = 0;
                        q.closed = true;
                        self.inner.resync_deferred.store(false, Ordering::Release);
                        self.inner.needs_notify.store(true, Ordering::Release);
                        self.inner.any_notify.store(true, Ordering::Release);
                    }
                    Metrics::add(
                        &self.inner.metrics,
                        &MetricsKey::OutboxFramesDropped,
                        dropped,
                    );
                    return;
                }
                let mut dropped = 0;
                while q.over_budget(bytes) && q.evict_first(OutPriority::Ephemeral) {
                    dropped += 1;
                }
                if priority != OutPriority::Ephemeral {
                    while q.over_budget(bytes) && q.evict_first(OutPriority::Reliable) {
                        dropped += 1;
                    }
                }
                if priority == OutPriority::Protected {
                    while q.over_budget(bytes) && q.evict_snapshot_frame() {
                        dropped += 1;
                    }
                }
                if q.over_budget(bytes) {
                    if priority == OutPriority::Protected {
                        // Authority frames cannot be evicted safely; close so
                        // the reconnect boots a fresh welcome/state snapshot.
                        dropped += q.queue.len() as u64 + 1;
                        q.queue.clear();
                        q.bytes = 0;
                        q.closed = true;
                        self.inner.resync_deferred.store(false, Ordering::Release);
                    } else {
                        dropped += 1; // reject incoming droppable frame
                    }
                    if dropped > 0 {
                        Metrics::add(
                            &self.inner.metrics,
                            &MetricsKey::OutboxFramesDropped,
                            dropped,
                        );
                    }
                    if q.closed {
                        self.inner.needs_notify.store(true, Ordering::Release);
                        self.inner.any_notify.store(true, Ordering::Release);
                    }
                    return;
                }
                if dropped > 0 {
                    Metrics::add(
                        &self.inner.metrics,
                        &MetricsKey::OutboxFramesDropped,
                        dropped,
                    );
                }
            }
            notify = q.queue.is_empty();
            q.bytes = q.bytes.saturating_add(bytes);
            q.queue.push_back(QueuedFrame {
                frame: ev,
                bytes,
                priority,
                snapshot: false,
            });
        }
        if notify {
            self.inner.needs_notify.store(true, Ordering::Release);
            self.inner.any_notify.store(true, Ordering::Release);
        }
    }

    /// Atomically replace stale ephemeral frames with a full resync snapshot
    /// (all reliable backlog is preserved). Returns `false` and leaves the
    /// queue untouched (deferring) when the snapshot plus reliable backlog
    /// cannot fit the bounded outbox.
    pub(super) fn try_enqueue_resync(&self, frames: Vec<OutEvent>) -> bool {
        if frames.is_empty() {
            return true;
        }
        let incoming_bytes: usize = frames.iter().map(OutEvent::bytes).sum();
        let notify;
        {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if q.closed {
                return false;
            }
            let mut kept_count = 0usize;
            let mut kept_bytes = 0usize;
            for item in &q.queue {
                if item.priority != OutPriority::Ephemeral && !item.snapshot {
                    kept_count += 1;
                    kept_bytes = kept_bytes.saturating_add(item.bytes);
                }
            }
            if frames.len() > OUTBOX_CAP
                || incoming_bytes > OUTBOX_BYTE_CAP
                || kept_count + frames.len() > OUTBOX_CAP
                || kept_bytes.saturating_add(incoming_bytes) > OUTBOX_BYTE_CAP
            {
                self.inner.resync_deferred.store(true, Ordering::Release);
                return false;
            }
            if kept_count != q.queue.len() {
                q.queue
                    .retain(|item| item.priority != OutPriority::Ephemeral && !item.snapshot);
            }
            q.bytes = kept_bytes;
            notify = q.queue.is_empty();
            for frame in frames {
                let bytes = frame.bytes();
                q.bytes = q.bytes.saturating_add(bytes);
                q.queue.push_back(QueuedFrame {
                    frame,
                    bytes,
                    priority: OutPriority::Protected,
                    snapshot: true,
                });
            }
            self.inner.resync_deferred.store(false, Ordering::Release);
        }
        if notify {
            self.inner.needs_notify.store(true, Ordering::Release);
            self.inner.any_notify.store(true, Ordering::Release);
        }
        true
    }

    /// Coalesce a movement-only pose into the latest-wins lane; overwriting an
    /// un-flushed pose for the same `uid` drops the stale sample immediately
    /// without consuming FIFO queue slots or triggering resync storms.
    pub(super) fn enqueue_pose(&self, pose: crate::protocol::PoseDeltaPayload, binary: bool) {
        let notify;
        let coalesced;
        {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if q.closed {
                return;
            }
            q.pose_bin_mode = binary;
            notify = q.queue.is_empty() && q.poses.is_empty();
            coalesced = q.poses.insert(pose.u, pose).is_some();
        }
        if coalesced {
            Metrics::bump(&self.inner.metrics, &MetricsKey::OutboxPosesCoalesced);
        }
        if notify {
            self.inner.needs_notify.store(true, Ordering::Release);
            self.inner.any_notify.store(true, Ordering::Release);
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
            q.poses.clear();
            q.bytes = 0;
            self.inner.resync_deferred.store(false, Ordering::Release);
            return None;
        }
        if q.queue.is_empty() && q.poses.is_empty() {
            // Keep any deferral flag until a non-empty drain proves space
            // actually became available; otherwise an impossible snapshot
            // would be rebuilt on every wake.
            return Some(Vec::new());
        }
        q.bytes = 0;
        let mut events = Vec::with_capacity(q.queue.len() + usize::from(!q.poses.is_empty()));
        while let Some(item) = q.queue.pop_front() {
            events.push(item.frame);
        }
        let poses: Vec<crate::protocol::PoseDeltaPayload> = if q.poses.is_empty() {
            Vec::new()
        } else {
            q.poses.drain().map(|(_, p)| p).collect()
        };
        let binary = q.pose_bin_mode;
        self.inner.resync_deferred.store(false, Ordering::Release);
        // Release the outbox mutex before serializing pose batches so the
        // actor tick can enqueue concurrently without contending on encoding.
        drop(q);
        if !poses.is_empty() {
            for chunk in poses.chunks(protocol::MAX_POSE_BATCH_POSES) {
                if binary {
                    if let Some(bin) = protocol::encode_pose_batch_bin(chunk) {
                        events.push(OutEvent::Binary(Arc::from(bin)));
                        continue;
                    }
                }
                let raw = protocol::encode_pose_batch_json(chunk);
                let text = String::from_utf8(raw).expect("pose-batch JSON is valid UTF-8");
                events.push(OutEvent::frame(text));
            }
        }
        Some(events)
    }

    pub(super) fn close(&self) {
        {
            let mut q = self
                .inner
                .state
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            q.closed = true;
            q.queue.clear();
            q.poses.clear();
            q.bytes = 0;
        }
        self.inner.resync_deferred.store(false, Ordering::Release);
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
            q.queue.clear();
            q.poses.clear();
            q.bytes = 0;
            q.close_info.get_or_insert((code, reason));
        }
        self.inner.resync_deferred.store(false, Ordering::Release);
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

    pub(super) fn resync_deferred(&self) -> bool {
        self.inner.resync_deferred.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub(super) fn ephemeral_count(&self) -> usize {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .queue
            .iter()
            .filter(|item| item.priority == OutPriority::Ephemeral)
            .count()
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
        self.inner.resync_deferred.store(false, Ordering::Release);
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
                OutEvent::Frame(t) => (q.priority == OutPriority::Ephemeral, t.to_string()),
                OutEvent::Binary(b) => (
                    q.priority == OutPriority::Ephemeral,
                    format!("bin:{}", b.len()),
                ),
            })
            .collect()
    }
}

/// Immutable read-only snapshot swapped whenever participants, bans, or map change.
#[derive(Debug, Clone)]
pub(super) struct SpaceSnapshot {
    pub(super) map: Arc<MapDoc>,
    pub(super) known_desks: Option<Arc<HashSet<String>>>,
    pub(super) occupancy: HashMap<String, usize>,
    pub(super) user_regions: HashMap<String, String>,
    pub(super) banned: HashSet<String>,
    pub(super) online_usernames: HashSet<String>,
    pub(super) moderators: Vec<String>,
}
