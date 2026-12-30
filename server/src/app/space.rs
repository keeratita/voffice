//! The space actor (the per-Space authority; CONTEXT bans "room"
//! for the whole world). One actor per process: server-authoritative
//! membership (Regions instant, floor groups via the link graph), capacity by
//! arrival order, claims with atomic exclusivity, chat routing, poke relay,
//! media-gate scope diffs, moderation (kick/ban/unban against the account's
//! admin flag),
//! rate limits + the inbound pipeline (session → ban → rate-limit → authorize),
//! and an injectable logical clock so integration tests are deterministic.
//!
//! Deterministic seams (public but `#[doc(hidden)]`, exercised by
//! `server/tests/integration.rs`): `join_at` / `handle_at` / `step_at` /
//! `set_now` / `flush` — the realtime wrappers (`join` / `handle` / `tick`)
//! are thin shells over the same code with the wall clock injected.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, RwLock};

use crate::config::Config;
use crate::db::{ChatHistoryRow, Db};
use crate::domain::collision::{swept_blocked, COLLIDER, SWEEP_STEP};
use crate::domain::rate::allow_event as rate_allow;
use crate::domain::voice_policy::{
    assign_area, zone_for, VoiceArea, VoiceMember, VoiceRole, MAX_VOICE_SCOPE, STAGE_SPEAKERS,
};
use crate::map::{MapDoc, Region};
use crate::messages::*;
use crate::metrics::{Metrics, MetricsKey};
use crate::persistence::{self, BanRow, ClaimRow, SequenceGate};
use crate::protocol::limits;
use crate::protocol::{
    self, AttachmentWire, AvatarPayload, BanWire, BansPayload, ChatAckPayload,
    ChatDeleteOutPayload, ChatDeletePayload, ChatEditOutPayload, ChatEditPayload, ChatKind,
    ChatOutPayload, ChatPayload, ChatReactionWire, ChatSearchPayload, ChatSearchResultsPayload,
    ClaimPayload, ClaimWire, ClaimsPayload, ErrorPayload, Frame, FrameKind, HistoryPagePayload,
    HistoryRequestPayload, KnockOutPayload, KnockPayload, KnockResultPayload, MediaStatePayload,
    ModActionPayload, ModerationAction, ModerationPayload, MovePayload, PodGuestPayload,
    PodLockPayload, PokeOutPayload, PokePayload, PresencePayload, PresenceStatus,
    ReactionOutPayload, ReactionPayload, RelayPayload, RoleAction, RolePayload, RoleWire,
    RolesPayload, RoomTimeoutWire, ScopePayload, SfuGrantPayload, ShareEventKind,
    ShareEventPayload, ShareRequestAction, ShareRequestPayload, StageAction, StageActionPayload,
    StagePayload, StatusPayload, TeardownPayload, TypingOutPayload, TypingPayload, WelcomePayload,
    REACTION_EMOJIS,
};
use crate::session::{hue_of, mask_name, Session, Store};

mod chat;
mod interest;
#[path = "space_maps.rs"]
mod maps;
mod moderation;
mod movement;
mod outbox;
mod persist;
mod pods;
mod scopes;
mod sfu;
mod share;
mod stage;
mod whispers;

use outbox::{encode_frame, priority_for_kind, OutPriority, SpaceSnapshot};
pub use outbox::{OutEvent, OutFrame, SessionOutbox, MAX_DELIVERABLE_PARTICIPANTS};

/// Failure from a join-claim attempt. `Superseded` is an internal ownership
/// outcome; `Refused` carries the wire-facing refusal code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JoinClaimError {
    Superseded,
    Refused(String),
}

impl JoinClaimError {
    fn into_refusal(self) -> String {
        match self {
            JoinClaimError::Refused(code) => code,
            // Only the claimed join path can return Superseded; keep the
            // unclaimed wrapper panic-free if that invariant ever breaks.
            JoinClaimError::Superseded => ERR_UNAVAILABLE.to_string(),
        }
    }
}

/// Additive per-connection wire capabilities negotiated in `JoinPayload` that
/// the Space actor acts on (transport-only negotiation stays in `infra::ws`).
#[derive(Debug, Clone, Copy, Default)]
pub struct JoinCapabilities {
    pub pose_batch: bool,
    pub pose_bin: bool,
}

// --- world constants ----------------------
const CONNECT_R: f64 = 120.0;
const DROP_R: f64 = 190.0;
const RUN_U_PER_MS: f64 = 0.40; // 400 u/s
const SPEED_TOLERANCE: f64 = 1.2;
const TELEPORT_PX: f64 = 120.0;
/// Single-move ceiling for normal client frames. The local controller clamps
/// frame dt to 50 ms (20 px at run speed); the headroom absorbs a complete
/// frame delivered in a compressed network burst while still refusing an
/// isolated overspeed jump.
const MOVE_FRAME_STEP_MAX_PX: f64 = 24.0;
/// Rechargeable movement allowance (world px). Distance is paid from a bucket
/// that refills at the tolerated run speed and caps at the single-move
/// teleport ceiling: batched frames catch up smoothly without raising the
/// sustained speed limit.
const MOVE_BUDGET_MAX_PX: f64 = TELEPORT_PX;
const OUTBOX_CAP: usize = 256;
/// Per-connection byte budget: if an
/// outbox exceeds either bound the oldest frames are dropped and a full
/// resync snapshot is scheduled.
const OUTBOX_BYTE_CAP: usize = 256 * 1024;
/// 100-CCU target with headroom; admission caps at this count.
pub const MAX_PARTICIPANTS: usize = 128;
/// Spatial grid cell size (world px) for proximity links.
const LINK_GRID_CELL: f64 = 128.0;
const POKE_TARGETS_MAX: usize = 64;
const CHAT_LEN: usize = 512;
const CHAT_WINDOW_MS: u64 = 10_000;
const CHAT_RATE: usize = 5;
/// Bounded history page sizes + per-session request pacing.
const HISTORY_PAGE_DEFAULT: u32 = 20;
const HISTORY_PAGE_MAX: u32 = 60;
const HISTORY_WINDOW_MS: u64 = 10_000;
const HISTORY_RATE: usize = 20;
/// Client message ids double as retry/dedupe keys; cap their size and the
/// per-participant remembered window (bounded RAM, cleared on reconnect).
const MESSAGE_ID_MAX: usize = 64;
const RECENT_MESSAGE_IDS: usize = 256;
const MOVE_WINDOW_MS: u64 = 1_000;
const MOVE_RATE: usize = 30;
const POKE_WINDOW_MS: u64 = 10_000;
const POKE_RATE: usize = 3;
const CLAIM_WINDOW_MS: u64 = 2_000;
const RELAY_WINDOW_MS: u64 = 10_000;
/// A bounded ten-peer mesh (nine peers each) needs ~5 signaling frames per
/// peer (offer/answer + ICE candidates) at bundle-up and again when the first
/// screen-share track adds a video m-line — ~90 frames per participant.
/// 240 per 10s leaves headroom while remaining a fraction of the 240/s
/// transport burst and far below an outbox flood.
const RELAY_RATE: usize = 240;
const MEDIA_WINDOW_MS: u64 = 1_000;
const MEDIA_RATE: usize = 5; // media-state frames (presence rides)
const AVATAR_WINDOW_MS: u64 = 1_000;
const AVATAR_RATE: usize = 5; // avatar frames (presence rides)
const STATUS_WINDOW_MS: u64 = 10_000;
const STATUS_RATE: usize = 10; // presence-status frames
const STATUS_TEXT_MAX: usize = limits::STATUS_TEXT_MAX;
/// Private pod locks/knocks: lock/guest ops are owner-paced, knocks are
/// outsider-paced and only accepted within the shared knock radius.
const POD_OPS_WINDOW_MS: u64 = 2_000;
const POD_OPS_RATE: usize = 5;
const KNOCK_WINDOW_MS: u64 = 10_000;
const KNOCK_RATE: usize = 5;
const POD_GUESTS_MAX: usize = 16;
const POD_KNOCK_RADIUS: f64 = limits::POD_KNOCK_RADIUS as f64;
/// Chat polish: bounded live-note registry for author-verified edits/
/// deletes + reaction routing, plus per-session pace buckets.
const LIVE_CHAT_NOTES_MAX: usize = 512;
/// Ephemeral Region sessions keep at most this many messages per occupied room
/// (mirrors the client's 200-note cap; RAM only, wiped when empty/pod-locks).
const REGION_SESSION_NOTES_MAX: usize = 200;
const EDIT_RATE_WINDOW_MS: u64 = 10_000;
const EDIT_RATE: usize = 10;
const REACTION_WINDOW_MS: u64 = 10_000;
const REACTION_RATE: usize = 30;
const SEARCH_RATE_WINDOW_MS: u64 = 10_000;
const SEARCH_RATE: usize = 10;
/// Listen-only stage queue bounds/pacing.
const STAGE_QUEUE_MAX: usize = 32;
const STAGE_OPS_WINDOW_MS: u64 = 10_000;
const STAGE_OPS_RATE: usize = 10;
/// Screen-share permission request pacing + grant lifetime.
const SHARE_REQUEST_WINDOW_MS: u64 = 10_000;
const SHARE_REQUEST_RATE: usize = 10;
/// Moderation depth: role/moderation action pacing + timeout bounds.
const ROLE_OPS_WINDOW_MS: u64 = 10_000;
const ROLE_OPS_RATE: usize = 10;
const MOD_OPS_WINDOW_MS: u64 = 10_000;
const MOD_OPS_RATE: usize = 20;
const MOD_TIMEOUT_MIN_S: u64 = limits::MODERATION_TIMEOUT_MIN_S;
const MOD_TIMEOUT_MAX_S: u64 = limits::MODERATION_TIMEOUT_MAX_S;
const MODERATION_ROW_MAX: usize = limits::MODERATION_MAX_ROWS;
/// Max horizontal distance from a seat anchor for a client-reported
/// seat (covers auto-sit on the longest passable bench footprint + margin).
const SEAT_PROXIMITY_R: f64 = 240.0;
const SEAT_ID_MAX: usize = 64;
const SDP_MAX: usize = 64 * 1024; // offer/answer bodies (memory DoS bound)
const CANDIDATE_MAX: usize = 8 * 1024; // ice candidates

pub const TICK_MS: u64 = 50; // 20Hz
pub const PING_MS: u64 = if cfg!(test) { 100 } else { 20_000 };
pub const IDLE_MS: u64 = 60_000;

#[derive(Debug, Clone)]
struct Participant {
    uid: u64,
    id: String,
    /// the account username — the durable identity (bans, claims, admin)
    username: String,
    /// the display name — mutable via the account settings
    name: String,
    hue: String,
    style: String,
    is_admin: bool,
    /// Durable co-moderator role (account-level, from the moderators table).
    is_moderator: bool,
    /// Guest-pass visitor (cannot claim pods / use DMs / /members).
    is_guest: bool,
    /// Client advertised the compact batched `pose-batch` capability at join
    /// (legacy clients keep receiving per-mover `presence` movement frames).
    supports_pose_batch: bool,
    /// Client advertised binary batched walking poses (`pose-bin`).
    supports_pose_bin: bool,
    /// Guest-pass Region geofence (none = whole office).
    allowed_regions: Option<HashSet<String>>,
    x: f64,
    y: f64,
    dir: String,
    run: bool,
    mic: bool,
    share: bool,
    /// Fixture seat id while seated (empty = standing).
    seat: String,
    /// Additive availability + short status text (session-scoped).
    status: PresenceStatus,
    status_text: String,
    last_seen: u64,
    last_move_at: u64,
    /// Remaining movement allowance (px) for tolerating compressed/batched
    /// frame delivery; refilled from elapsed time on accepted moves.
    move_budget: f64,
    dirty: bool,
    /// Outbox overflowed: tracked inside `SessionOutbox`.
    scope: HashSet<String>,
    scope_region: Option<String>,
    scope_version: u64,
    voice_role: VoiceRole,
    listen_only: bool,
    /// Outbox overflow/resync + spatial presence interest state.
    outbox: SessionOutbox,
    has_broadcast_once: bool,
    state_dirty: bool,
    last_state_hash: u64,
    distant_dirty: bool,
    last_distant_push: u64,
    moves: VecDeque<u64>,
    chats: VecDeque<u64>,
    pokes: HashMap<String, VecDeque<u64>>,
    claim_ops: VecDeque<u64>,
    relays: VecDeque<u64>,
    media_ops: VecDeque<u64>,
    avatar_ops: VecDeque<u64>,
    /// Recent successful chat/whisper ids → (server ts, offline-queued):
    /// retries with the same id re-ack instead of delivering a duplicate.
    recent_messages: VecDeque<(String, u64, bool)>,
    /// Bounded history-request pace bucket.
    history_ops: VecDeque<u64>,
    /// Presence-status frame pace bucket.
    status_ops: VecDeque<u64>,
    /// Pod lock/guest op pace bucket.
    pod_ops: VecDeque<u64>,
    /// Knock frame pace bucket.
    knock_ops: VecDeque<u64>,
    /// Edit/delete, reaction and retained-history search pace buckets.
    edit_ops: VecDeque<u64>,
    reaction_ops: VecDeque<u64>,
    search_ops: VecDeque<u64>,
    /// Listen-only stage queue action pace bucket.
    stage_ops: VecDeque<u64>,
    /// Permission-to-present action pace bucket.
    share_ops: VecDeque<u64>,
    /// Keeper role-management + moderation action pace buckets.
    role_ops: VecDeque<u64>,
    mod_ops: VecDeque<u64>,
}

/// Bounded in-RAM metadata for recent public chat messages (author
/// verification for edit/delete, channel/room routing for reaction/edit/delete
/// fan-out, and ephemeral reactions for Nearby/locked-pod Region notes).
#[derive(Debug, Clone)]
struct LiveChatNote {
    id: String,
    author: String,
    kind: ChatKind,
    room: String,
    text: String,
    ts: u64,
    /// Attached image id (empty = none).
    attachment_id: String,
    /// RAM-only reaction sets for Nearby notes: emoji → reacting usernames.
    live_reactions: HashMap<String, HashSet<String>>,
}

/// Authoritative RAM-only session note: Region chat
/// lives only while the Region has occupants and is wiped at 0 / pod lock /
/// restart. Immune to the global 512-entry Nearby live-note eviction.
#[derive(Debug, Clone)]
struct RegionSessionNote {
    id: String,
    author: String,
    name: String,
    hue: String,
    text: String,
    ts: u64,
    edited_ts: u64,
    reply_to: String,
    attachment: Option<AttachmentWire>,
    /// emoji → set of reacting usernames (RAM only; never persisted).
    live_reactions: HashMap<String, HashSet<String>>,
}

/// Resolved target for own-message edit/delete (live note, Region
/// session note, or ACL-checked persisted DM row).
#[derive(Debug, Clone)]
struct OwnedNoteInfo {
    kind: ChatKind,
    room: String,
    thread_key: String,
    persisted: bool,
    has_attachment: bool,
}

/// Pending viewer request to join a scope's presenter stage (RAM only).
#[derive(Debug, Clone)]
struct ShareRequestRow {
    scope_region: Option<String>,
    /// Presenters who received the prompt when the request arrived.
    prompted: Vec<String>,
    name: String,
    hue: String,
}

/// Short-lived grant minted by a presenter's approval; consumed by the
/// requester's next `share=true` media-state transition.
#[derive(Debug, Clone)]
struct ShareGrant {
    approver: String,
    scope_region: Option<String>,
    expires_at: u64,
}

/// RAM-only moderation restrictions bound to a durable account handle:
/// indefinite server mute of mic/share, timed communications suspension, and
/// per-claimed-pod room timeouts. Logical clock (`now` ms) drives expiry.
#[derive(Debug, Clone, Default)]
struct ModerationRow {
    muted: bool,
    /// 0 = no global timeout; otherwise logical-now expiry (ms).
    timeout_until: u64,
    /// Claimed pod Region id -> logical-now expiry (ms).
    room_timeouts: HashMap<String, u64>,
}

impl ModerationRow {
    fn is_empty(&self) -> bool {
        !self.muted && self.timeout_until == 0 && self.room_timeouts.is_empty()
    }
}

impl Participant {
    fn enqueue_event(&self, ev: OutEvent, priority: OutPriority) {
        self.outbox.enqueue(ev, priority);
    }
    #[cfg_attr(not(test), allow(dead_code))]
    fn enqueue_raw(&self, text: impl Into<String>, ephemeral: bool) {
        self.enqueue_event(
            OutEvent::frame(text),
            if ephemeral {
                OutPriority::Ephemeral
            } else {
                OutPriority::Reliable
            },
        );
    }
    fn frame(&self, kind: FrameKind, payload: &impl serde::Serialize) {
        self.frame_with_priority(kind, payload, priority_for_kind(kind));
    }
    fn frame_with_priority(
        &self,
        kind: FrameKind,
        payload: &impl serde::Serialize,
        priority: OutPriority,
    ) {
        let text = protocol::Frame::json(kind, payload);
        // Deflate compression runs lazily in `infra::ws` outside the actor lock.
        self.enqueue_event(OutEvent::frame(text), priority);
    }
}

struct SpaceInner {
    map: Arc<MapDoc>,
    pepper: String,
    participants: HashMap<String, Participant>,
    by_username: HashMap<String, String>, // username → session id (one Avatar per account)
    next_uid: u64,
    /// Session ids whose position/region changed since the last tick;
    /// incremental link recompute touches only pairs involving these.
    moved_ids: HashSet<String>,
    /// Huddle-zone hysteresis memory (session id -> spatial cell).
    voice_zones: HashMap<String, (i32, i32)>,
    /// Open-floor links as sorted dense u64 participant uids (allocation-free
    /// pair set; hysteresis checked per pair).
    links: HashSet<(u64, u64)>,
    /// Region → arrival order: (admission tick, participant id). Admission
    /// order = the tick a session entered the Region's voice group; same-tick
    /// enters tie-break by participant id.
    region_arrival: HashMap<String, Vec<(u64, String)>>,
    claims: HashMap<String, ClaimRow>, // region_id → row (claimed_at kept)
    /// Locked-pod admitted guest handles per region (RAM per lock
    /// episode; cleared on unlock/release/ban; bounded by POD_GUESTS_MAX).
    admitted: HashMap<String, HashSet<String>>,
    /// Recent public chat notes (bounded by LIVE_CHAT_NOTES_MAX).
    live_notes: HashMap<String, LiveChatNote>,
    live_note_order: VecDeque<(String, u64)>,
    /// Authoritative RAM-only Region session buffers keyed by
    /// Region id; wiped immediately when the room transitions to 0 occupants,
    /// on pod lock, and on restart.
    region_sessions: HashMap<String, VecDeque<RegionSessionNote>>,
    /// Bounded RAM-only images for occupied Region / Nearby sessions.
    ephemeral_attachments: chat::EphemeralAttachmentStore,
    /// Listen-only stage state per large-room Region: ordered speakers
    /// (≤STAGE_SPEAKERS), FIFO speaker queue (≤STAGE_QUEUE_MAX) and the set of
    /// speakers that voluntarily yielded this stage episode.
    stage_speakers: HashMap<String, Vec<String>>,
    stage_queue: HashMap<String, Vec<String>>,
    stage_yielded: HashMap<String, HashSet<String>>,
    /// Pending presenter-permission requests + approval grants (RAM).
    share_requests: HashMap<String, ShareRequestRow>,
    share_grants: HashMap<String, ShareGrant>,
    /// Durable co-moderator handles (loaded from the SQL store, persisted on change).
    moderators: HashSet<String>,
    /// Active account-keyed restrictions (muted / global timeout / room timeouts, RAM).
    restrictions: HashMap<String, ModerationRow>,
    /// Hybrid SFU sidecar config (fail-closed None = mesh-only).
    sfu: Option<crate::sfu::SfuConfig>,
    /// Per-participant active SFU grant bookkeeping (RAM).
    sfu_grants: HashMap<String, sfu::SfuGrantState>,
    /// Earliest wall-clock second when an active SFU grant enters its refresh window.
    next_sfu_refresh_at: i64,
    /// Set when non-scope state (e.g. expired timeout) requires SFU reconciliation.
    sfu_dirty: bool,
    /// Pending LiveKit Room Service revocations (drained outside lock).
    pending_sfu_revokes: Vec<(String, String)>,
    bans: HashMap<String, BanRow>, // username → row (display name at ban time)
    /// RAM-only last accepted map coordinate per durable username; survives
    /// sign-out/re-login while the server runs, clears on restart (so a fresh
    /// server spawns everyone at the map spawn again).
    last_positions: HashMap<String, (f64, f64)>,
    /// RAM-only offline direct messages addressed by durable username.
    offline_whispers: whispers::WhisperInbox,
    /// Account store handle for validating offline whisper recipients.
    db: Db,
    pending_offers: HashSet<(String, String)>, // (sender, target) at offer time
    walls: Vec<crate::map::Wall>,
    wall_grid: crate::map::SpatialGrid,
    map_id: String,
    map_rev: u32,
    metrics: Arc<Metrics>,
    now: u64,
    /// Participant/occupancy state changed since the last published snapshot
    /// (movement within one Region does not rebuild the snapshot per frame).
    snapshot_dirty: bool,
    /// Configurable participant admission cap.
    max_participants: usize,
    /// Shared outbox registry updated on join/drop so WS `flush` never locks SpaceInner.
    outboxes: Arc<RwLock<HashMap<String, SessionOutbox>>>,
    /// Fast-path flag avoiding an O(N) outbox notify scan on silent frames (e.g. accepted moves).
    any_pending_notify: Arc<std::sync::atomic::AtomicBool>,
    /// Reusable pose-batch binary buffers to avoid per-tick realloc churn.
    presence_bin_pool: Vec<u8>,
    presence_bin_scratch: Vec<u8>,
    dirty_claims: bool,
    dirty_bans: bool,
    scopes_dirty: bool,
    pending_audit: Vec<(String, String, String, String)>,
    /// Coalesced account look persistence (username → latest style), drained
    /// on the 20Hz tick so avatar bursts cannot spawn a DB write per frame.
    pending_styles: HashMap<String, String>,
    /// Usernames banned since the last handle boundary; the handle revokes
    /// every persisted session for them outside the actor lock.
    pending_session_revokes: Vec<String>,
}

impl SpaceInner {
    fn new(
        map: Arc<MapDoc>,
        cfg: &Config,
        claims: Vec<ClaimRow>,
        bans: Vec<BanRow>,
        metrics: Arc<Metrics>,
        db: Db,
        outboxes: Arc<RwLock<HashMap<String, SessionOutbox>>>,
    ) -> Self {
        let pepper = cfg.session_secret.clone();
        let max_participants = cfg.limits.max_participants;
        let claim_rows: HashMap<String, ClaimRow> = claims
            .into_iter()
            .map(|row| (row.region_id.clone(), row))
            .collect();
        let mut ban_map = HashMap::new();
        for b in bans {
            ban_map.insert(b.username.clone(), b);
        }
        let curator_set: HashSet<String> = match db.load_moderators() {
            Ok(rows) => rows.into_iter().map(|r| r.username).collect(),
            Err(e) => {
                tracing::error!(err = %e, "load moderators failed");
                HashSet::new()
            }
        };
        let walls = map.derive_collision();
        let wall_grid = crate::map::SpatialGrid::from_walls(map.size.w, map.size.h, &walls);
        SpaceInner {
            walls,
            wall_grid,
            max_participants,
            outboxes,
            any_pending_notify: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            presence_bin_pool: Vec::new(),
            presence_bin_scratch: Vec::new(),
            map_id: "default".into(),
            map_rev: 1,
            snapshot_dirty: false,
            map,
            pepper,
            participants: HashMap::new(),
            by_username: HashMap::new(),
            next_uid: 1,
            moved_ids: HashSet::new(),
            voice_zones: HashMap::new(),
            links: HashSet::new(),
            region_arrival: HashMap::new(),
            claims: claim_rows,
            admitted: HashMap::new(),
            live_notes: HashMap::new(),
            live_note_order: VecDeque::new(),
            region_sessions: HashMap::new(),
            ephemeral_attachments: chat::EphemeralAttachmentStore::default(),
            stage_speakers: HashMap::new(),
            stage_queue: HashMap::new(),
            stage_yielded: HashMap::new(),
            share_requests: HashMap::new(),
            share_grants: HashMap::new(),
            moderators: curator_set,
            restrictions: HashMap::new(),
            sfu: crate::sfu::SfuConfig::from_env(),
            sfu_grants: HashMap::new(),
            next_sfu_refresh_at: i64::MAX,
            sfu_dirty: false,
            pending_sfu_revokes: Vec::new(),
            bans: ban_map,
            last_positions: HashMap::new(),
            offline_whispers: whispers::WhisperInbox::new(),
            db,
            pending_offers: HashSet::new(),
            metrics,
            now: 0,
            dirty_claims: false,
            dirty_bans: false,
            scopes_dirty: true,
            pending_audit: Vec::new(),
            pending_styles: HashMap::new(),
            pending_session_revokes: Vec::new(),
        }
    }

    /// Pick a walkable point inside the guest pass's allowed Region geofence.
    fn guest_join_point(
        &self,
        allowed: &HashSet<String>,
        requested: (f64, f64),
    ) -> Option<(f64, f64)> {
        if let Some(r) = self.map.region_of(requested.0, requested.1) {
            if allowed.contains(&r.id) && !self.blocked(requested.0, requested.1) {
                return Some(requested);
            }
        }
        let mut ids: Vec<&String> = allowed.iter().collect();
        ids.sort();
        for id in ids {
            let Some(region) = self.map.region(id) else {
                continue;
            };
            let inset = 20.0_f64.min(region.w / 2.0).min(region.h / 2.0);
            let mut y = region.y + inset;
            while y <= region.y + region.h - inset {
                let mut x = region.x + inset;
                while x <= region.x + region.w - inset {
                    if self.map.in_bounds(x, y)
                        && !self.blocked(x, y)
                        && self
                            .map
                            .region_of(x, y)
                            .map(|r| r.id == *id)
                            .unwrap_or(false)
                    {
                        return Some((x, y));
                    }
                    x += 24.0;
                }
                y += 24.0;
            }
        }
        None
    }

    fn blocked(&self, x: f64, y: f64) -> bool {
        self.wall_grid.blocked(&self.walls, x, y, COLLIDER)
    }

    /// Collect outboxes that received at least one frame since the last flush
    /// so WS pumps are woken once per actor boundary after releasing the mutex.
    fn take_pending_notifies(&self) -> Vec<SessionOutbox> {
        if !self
            .any_pending_notify
            .swap(false, std::sync::atomic::Ordering::AcqRel)
        {
            return Vec::new();
        }
        self.participants
            .values()
            .filter(|p| p.outbox.take_pending_notify())
            .map(|p| p.outbox.clone())
            .collect()
    }

    fn rate_ok(now: u64, window: u64, cap: usize, bucket: &mut VecDeque<u64>) -> bool {
        rate_allow(bucket, now, window, cap)
    }

    /// Nearby is strictly open-floor proximity chat. Reject inside
    /// any Region (walled or wall-less) and when the sender is alone.
    pub(super) fn nearby_chat_guard(p: &Participant) -> Result<(), ErrorPayload> {
        if p.scope_region.is_some() {
            return Err(err(ERR_NOT_ON_OPEN_FLOOR, MSG_NEARBY_OPEN_FLOOR));
        }
        if p.scope.is_empty() {
            return Err(err(ERR_NO_ONE_NEARBY, MSG_NO_ONE_NEARBY));
        }
        Ok(())
    }

    // --- joiner/leaver ---------------------------------------------------
    #[allow(clippy::too_many_arguments)]
    fn join(
        &mut self,
        session: &Session,
        now: u64,
        x: f64,
        y: f64,
        style: &str,
        guest_regions: Option<HashSet<String>>,
        caps: JoinCapabilities,
    ) -> Result<(), &'static str> {
        if self.bans.contains_key(&session.username) {
            return Err(ERR_BANNED);
        }
        // Validate every fallible join prerequisite before replacing this
        // account's previous avatar: a refused reconnect must leave the old
        // connection/avatar untouched.
        let old_id = self.by_username.get(&session.username).cloned();
        let replacing = old_id
            .as_ref()
            .is_some_and(|id| self.participants.contains_key(id));
        if self
            .participants
            .len()
            .saturating_sub(usize::from(replacing))
            >= self.max_participants
        {
            return Err(ERR_SPACE_FULL);
        }
        // Returning accounts resume from their RAM-cached last accepted
        // position; a fresh server (empty map) falls back to the client's
        // join request (normally the map spawn) via `join_position`.
        let requested = self
            .last_positions
            .get(&session.username)
            .copied()
            .unwrap_or((x, y));
        let (mut x, mut y) = self.map.join_position(requested.0, requested.1);
        if let Some(allowed) = guest_regions.as_ref().filter(|set| !set.is_empty()) {
            (x, y) = self
                .guest_join_point(allowed, (x, y))
                .ok_or("guest_region_full")?;
        }
        // Replace the account's previous avatar after validation succeeded so
        // a reconnect at the participant cap frees its own seat.
        if let Some(old_id) = old_id {
            self.drop_participant(old_id, now, "replaced"); // one Avatar per account
        }
        let (x, y) = self.admit_position(x, y, &session.username);
        if !session.is_guest() {
            self.last_positions.insert(session.username.clone(), (x, y));
        }
        let id = session.id.clone();
        let uid = self.next_uid;
        self.next_uid = self.next_uid.wrapping_add(1);
        let outbox = SessionOutbox::new(self.metrics.clone(), self.any_pending_notify.clone());
        self.outboxes
            .write()
            .unwrap()
            .insert(id.clone(), outbox.clone());
        self.participants.insert(
            id.clone(),
            Participant {
                uid,
                id: id.clone(),
                username: session.username.clone(),
                name: session.name.clone(),
                hue: session.hue.clone(),
                style: if style.is_empty() {
                    limits::DEFAULT_STYLE.to_string()
                } else {
                    style.to_string()
                },
                is_admin: session.is_admin,
                is_moderator: self.moderators.contains(&session.username) && !session.is_guest(),
                is_guest: session.is_guest(),
                supports_pose_batch: caps.pose_batch,
                // Binary compact poses need the JSON pose-batch capability
                // too: rare overflow/out-of-range fallbacks emit pose-batch,
                // so a pose-bin-only client keeps legacy presence instead of
                // receiving an unnegotiated frame shape.
                supports_pose_bin: caps.pose_bin && caps.pose_batch,
                allowed_regions: guest_regions,
                x,
                y,
                dir: "right".into(),
                run: false,
                mic: false,
                share: false,
                seat: String::new(),
                status: PresenceStatus::Online,
                status_text: String::new(),
                last_seen: now,
                last_move_at: now,
                move_budget: MOVE_BUDGET_MAX_PX,
                dirty: true,
                outbox,
                has_broadcast_once: false,
                state_dirty: false,
                last_state_hash: 0,
                distant_dirty: false,
                last_distant_push: 0,
                scope: HashSet::new(),
                scope_region: None,
                scope_version: 0,
                voice_role: VoiceRole::Active,
                listen_only: false,
                moves: VecDeque::new(),
                chats: VecDeque::new(),
                pokes: HashMap::new(),
                claim_ops: VecDeque::new(),
                relays: VecDeque::new(),
                media_ops: VecDeque::new(),
                avatar_ops: VecDeque::new(),
                recent_messages: VecDeque::new(),
                history_ops: VecDeque::new(),
                status_ops: VecDeque::new(),
                pod_ops: VecDeque::new(),
                knock_ops: VecDeque::new(),
                edit_ops: VecDeque::new(),
                reaction_ops: VecDeque::new(),
                search_ops: VecDeque::new(),
                stage_ops: VecDeque::new(),
                share_ops: VecDeque::new(),
                role_ops: VecDeque::new(),
                mod_ops: VecDeque::new(),
            },
        );
        self.by_username
            .insert(session.username.clone(), id.clone());
        // the arrival order of the join position: a joiner inside a Region is
        // part of its voice group from the first tick
        if let Some(r) = self.map.region_of(x, y) {
            self.region_arrival
                .entry(r.id.clone())
                .or_default()
                .push((now, id.clone()));
        }
        self.moved_ids.insert(id);
        self.scopes_dirty = true;
        Ok(())
    }

    /// Everyone in `id`'s scope loses them: presence removal + teardown.
    fn kick_from_scopes(&mut self, id: &str) {
        if !self.participants.contains_key(id) {
            return;
        }
        // scope-mates learn the leaver is gone the same way everyone else
        // does (presence with gone=true) plus the teardown for media
        broadcast_gone(self, id);
        for other in self.participants.values_mut() {
            if other.scope.contains(id) {
                other.frame(
                    FrameKind::ConvoTeardown,
                    &TeardownPayload {
                        drop: vec![id.to_string()],
                    },
                );
            }
        }
    }

    fn drop_participant(&mut self, id: String, _now: u64, reason: &'static str) {
        self.kick_from_scopes(&id);
        let Some(p) = self.participants.remove(&id) else {
            return;
        };
        self.snapshot_dirty = true;
        if reason == "replaced" {
            Metrics::bump(&self.metrics, &MetricsKey::WsReplaced);
            p.outbox.close_with(protocol::WS_CLOSE_REPLACED, "replaced");
        } else {
            p.outbox.close();
        }
        {
            let mut map = self.outboxes.write().unwrap();
            if map.get(&id).is_some_and(|cur| cur.same_as(&p.outbox)) {
                map.remove(&id);
            }
        }
        // Defensive position-restore guarantee: remember the participant's
        // last coordinates even if their freshest position was server-relocated
        // or they left without a final move frame settling.
        if self.map.in_bounds(p.x, p.y) {
            self.last_positions.insert(p.username.clone(), (p.x, p.y));
        }
        tracing::info!(
            sid = %mask_name(&self.pepper, &id),
            name = %mask_name(&self.pepper, &p.name),
            %reason,
            "participant left"
        );
        if self.by_username.get(&p.username).map(String::as_str) == Some(id.as_str()) {
            self.by_username.remove(&p.username);
        }
        self.moved_ids.remove(&id);
        self.voice_zones.remove(&id);
        for list in self.stage_speakers.values_mut() {
            list.retain(|sid| sid != &id);
        }
        for list in self.stage_queue.values_mut() {
            list.retain(|sid| sid != &id);
        }
        for set in self.stage_yielded.values_mut() {
            set.remove(&id);
        }
        // Immediately revoke this participant's SFU room membership.
        if let Some(grant) = self.sfu_grants.remove(&id) {
            self.pending_sfu_revokes.push((grant.room, grant.identity));
        }
        // Drop any pending share request/approval grant tied to this id
        // and tell prompted presenters to clear the prompt row.
        if let Some(req) = self.share_requests.remove(&id) {
            let closed = ShareEventPayload {
                kind: ShareEventKind::Closed,
                requester: id.clone(),
                name: req.name.clone(),
                hue: req.hue.clone(),
            };
            for pid in req.prompted {
                if let Some(p) = self.participants.get_mut(&pid) {
                    p.frame(FrameKind::ShareEvent, &closed);
                }
            }
        }
        self.share_grants.remove(&id);
        self.links.retain(|(a, b)| *a != p.uid && *b != p.uid);
        self.pending_offers.retain(|(a, b)| a != &id && b != &id);
        for list in self.region_arrival.values_mut() {
            list.retain(|(_, x)| x != &id);
        }
        self.scopes_dirty = true;
        // Scope diffs are batched by the caller (leave/kick/ban/step) so a
        // mass idle cleanup rebuilds assignments once, not once per departure.
    }

    // --- inbound pipeline: ban → rate-limit → authorize → execute --------
    fn handle(&mut self, session_id: &str, frame: Frame, now: u64) -> Result<(), ErrorPayload> {
        self.now = now;
        let banned = {
            let me = self
                .participants
                .get(session_id)
                .ok_or_else(|| err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST))?;
            self.bans.contains_key(&me.username)
        };
        if banned {
            return Err(err(ERR_BANNED, MSG_BANNED));
        }
        if let Some(p) = self.participants.get_mut(session_id) {
            p.last_seen = now;
        }
        match frame.kind {
            FrameKind::Move => self.handle_move(session_id, frame, now),
            FrameKind::Chat => self.handle_chat(session_id.to_string(), frame, now),
            FrameKind::ChatEdit => self.handle_chat_edit(session_id.to_string(), frame, now),
            FrameKind::ChatDelete => self.handle_chat_delete(session_id.to_string(), frame, now),
            FrameKind::Reaction => self.handle_reaction(session_id.to_string(), frame, now),
            FrameKind::ChatSearch => self.handle_chat_search(session_id.to_string(), frame, now),
            FrameKind::Stage => self.handle_stage(session_id.to_string(), frame, now),
            FrameKind::ShareRequest => {
                self.handle_share_request(session_id.to_string(), frame, now)
            }
            FrameKind::Whisper => self.handle_whisper(session_id.to_string(), frame, now),
            FrameKind::History => self.handle_history(session_id.to_string(), frame, now),
            FrameKind::DmThreads => self.handle_dm_threads(session_id.to_string()),
            FrameKind::DmHistory => self.handle_dm_history(session_id.to_string(), frame, now),
            FrameKind::Typing => self.handle_typing(session_id.to_string(), frame, now),
            FrameKind::Poke => self.handle_poke(session_id.to_string(), frame, now),
            FrameKind::Claim | FrameKind::Release => {
                self.handle_claim(session_id.to_string(), frame, now)
            }
            FrameKind::PodLock => self.handle_pod_lock(session_id.to_string(), frame, now),
            FrameKind::Knock => self.handle_knock(session_id.to_string(), frame, now),
            FrameKind::PodGuest => self.handle_pod_guest(session_id.to_string(), frame, now),
            FrameKind::Offer | FrameKind::Answer | FrameKind::Ice => {
                self.handle_relay(session_id.to_string(), frame, now)
            }
            FrameKind::MediaState => self.handle_media_state(session_id.to_string(), frame, now),
            FrameKind::Status => self.handle_status(session_id.to_string(), frame, now),
            FrameKind::Avatar => self.handle_avatar(session_id.to_string(), frame, now),
            FrameKind::Kick | FrameKind::Ban | FrameKind::Unban => {
                self.handle_mod(session_id.to_string(), frame)
            }
            FrameKind::Bans => self.handle_bans(session_id.to_string()),
            FrameKind::Role => self.handle_role(session_id.to_string(), frame, now),
            FrameKind::ModAction => self.handle_mod_action(session_id.to_string(), frame, now),
            _ => Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_SERVER_ONLY)),
        }
    }

    // -- request-to-present / bounded multi-presenter stage ----

    /// Presence availability + status text (additive fields on the
    /// next presence push). Text is trimmed and bounded to 64 glyphs with no
    /// control characters; updates are last-write-wins like media/avatar.
    fn handle_status(&mut self, id: String, frame: Frame, now: u64) -> Result<(), ErrorPayload> {
        let s: StatusPayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_STATUS))?;
        let text = s.text.trim().to_string();
        if text.chars().count() > STATUS_TEXT_MAX || text.chars().any(|c| c.is_control()) {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_STATUS_TEXT));
        }
        let Some(p) = self.participants.get_mut(&id) else {
            return Ok(());
        };
        if p.status != s.status || p.status_text != text {
            p.status = s.status;
            p.status_text = text;
            p.dirty = true; // rides the next presence push
            if !Self::rate_ok(now, STATUS_WINDOW_MS, STATUS_RATE, &mut p.status_ops) {
                Metrics::bump(&self.metrics, &MetricsKey::RateLimited);
            }
        }
        Ok(())
    }

    /// Avatar customization: the server stores
    /// the chosen style + hue on the participant row and broadcasts them on
    /// the next presence push — peers render the new look, and the hue is
    /// no longer name-deterministic once customized.
    fn handle_avatar(&mut self, id: String, frame: Frame, now: u64) -> Result<(), ErrorPayload> {
        let a: AvatarPayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_AVATAR))?;
        if !Self::valid_style(&a.style) {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_AVATAR_STYLE));
        }
        if !Self::valid_hue(&a.hue) {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_AVATAR_HUE));
        }
        let Some(p) = self.participants.get_mut(&id) else {
            return Ok(()); // row dropped (idle cleanup) — nothing to update
        };
        if p.style != a.style || p.hue != a.hue {
            // last-write-wins (see handle_media_state): the row always
            // holds the newest look, broadcasts it on the next presence push,
            // and coalesces persistence into one latest-wins map entry.
            p.style = a.style;
            p.hue = a.hue;
            self.pending_styles
                .insert(p.username.clone(), p.style.clone());
            p.dirty = true; // rides the next presence push
            if !Self::rate_ok(now, AVATAR_WINDOW_MS, AVATAR_RATE, &mut p.avatar_ops) {
                Metrics::bump(&self.metrics, &MetricsKey::RateLimited);
            }
        }
        Ok(())
    }

    /// The avatar model set is a CLIENT rendering capability (the `motion.ts`
    /// registry) — the server only echoes the value back, so it validates
    /// shape, not membership: a model added client-side must not require a
    /// coordinated server deploy (the client falls back on unknown keys).
    fn valid_style(style: &str) -> bool {
        !style.is_empty()
            && style.len() <= 32
            && style
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    }

    /// `hsl(h,55%,45%)` with h ∈ 0..=360 — the server's own hue format
    /// (session::hue_of), so a customized hue stays wire-compatible.
    fn valid_hue(hue: &str) -> bool {
        let Some(rest) = hue.strip_prefix("hsl(") else {
            return false;
        };
        let Some(h) = rest.strip_suffix(",55%,45%)") else {
            return false;
        };
        h.parse::<u32>().map(|v| v <= 360).unwrap_or(false)
    }

    fn handle_poke(&mut self, id: String, frame: Frame, now: u64) -> Result<(), ErrorPayload> {
        let p: PokePayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_POKE))?;
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        // Validate the target BEFORE allocating a rate-limit bucket: arbitrary
        // nonexistent ids must not grow an unbounded per-session map.
        if !self.participants.contains_key(&p.target) {
            return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_TARGET_OFFLINE));
        }
        {
            let me = self.participants.get_mut(&id).unwrap();
            // prune expired/empty buckets and hard-cap the map keys
            me.pokes.retain(|_, bucket| {
                while let Some(&t) = bucket.front() {
                    if now.saturating_sub(t) >= POKE_WINDOW_MS {
                        bucket.pop_front();
                    } else {
                        break;
                    }
                }
                !bucket.is_empty()
            });
            if !me.pokes.contains_key(&p.target) && me.pokes.len() >= POKE_TARGETS_MAX {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_POKE));
            }
            let bucket = me.pokes.entry(p.target.clone()).or_default();
            if !Self::rate_ok(now, POKE_WINDOW_MS, POKE_RATE, bucket) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_POKE));
            }
        }
        let (from, name, hue) = {
            let me = self.participants.get(&id).unwrap();
            (me.id.clone(), me.name.clone(), me.hue.clone())
        };
        let out = PokeOutPayload { from, name, hue };
        if let Some(p) = self.participants.get_mut(&p.target) {
            p.frame(FrameKind::Poke, &out);
        }
        Ok(())
    }

    fn handle_relay(&mut self, id: String, frame: Frame, now: u64) -> Result<(), ErrorPayload> {
        let kind = frame.kind;
        let r: RelayPayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_RELAY))?;
        // size caps: SDP bodies and candidates are arbitrary-length strings —
        // without caps a peer can flood the target's outbox with MBs per frame
        if r.sdp.len() > SDP_MAX || r.candidate.len() > CANDIDATE_MAX {
            return Err(err(ERR_TOO_LONG, MSG_TOO_LONG_RELAY));
        }
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, RELAY_WINDOW_MS, RELAY_RATE, &mut p.relays) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_RELAY));
            }
        }
        let target = r.target.clone();
        if !self.participants.contains_key(&target) {
            return Err(err(ERR_UNDELIVERABLE, MSG_UNDELIVERABLE_TARGET_OFFLINE));
        }
        let in_scope = self.participants.get(&id).unwrap().scope.contains(&target);
        match kind {
            FrameKind::Offer => {
                if !in_scope {
                    return Err(err(ERR_NOT_IN_SCOPE, MSG_NOT_IN_SCOPE_MEDIA_GATE));
                }
                self.pending_offers.insert((id.clone(), target.clone()));
            }
            FrameKind::Answer | FrameKind::Ice => {
                let offered_by_target = self.pending_offers.contains(&(target.clone(), id.clone()));
                let offered_by_me = self.pending_offers.contains(&(id.clone(), target.clone()));
                if !(offered_by_target || offered_by_me) {
                    return Err(err(ERR_NO_OFFER, MSG_NO_OFFER));
                }
            }
            _ => unreachable!(),
        }
        Metrics::bump(&self.metrics, &MetricsKey::RelayFrames);
        // stamp the sender — the receiver keys its peer by `from`; a relayed
        // payload must never carry a spoofed sender
        let relayed = RelayPayload {
            from: id,
            target: r.target,
            sdp: r.sdp,
            candidate: r.candidate,
        };
        if let Some(p) = self.participants.get_mut(&target) {
            p.frame(kind, &relayed);
        }
        Ok(())
    }

    // -- moderation depth: roles, mute/timeout, room-level moderation ----

    // --- the 20Hz step: heartbeat → links → scope diffs → presence -------
    fn step(&mut self, now: u64) {
        self.now = now;
        let stale: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| now.saturating_sub(p.last_seen) > IDLE_MS)
            .map(|(id, _)| id.clone())
            .collect();
        for id in stale {
            self.drop_participant(id, now, "idle"); // full cleanup: presence, scopes
        }
        // scope diffs for dropped rows are emitted once below.
        // links depend only on positions, which change only via moves (dirty)
        // skip the O(n²) pass when nobody moved this tick
        if !self.moved_ids.is_empty() {
            // recompute_links marks scopes_dirty only when the link graph or a
            // spatial huddle zone actually changed; pure in-room motion does
            // not rebuild every scope assignment each tick.
            self.recompute_links();
        }
        self.prune_moderations(now);
        self.push_resyncs();
        let had_scopes_dirty = self.scopes_dirty;
        if self.scopes_dirty {
            self.push_scope_diffs(now); // also reconciles SFU grants
        }
        if self.sfu.is_some()
            && !had_scopes_dirty
            && (self.sfu_dirty
                || (!self.sfu_grants.is_empty()
                    && crate::db::now_secs() >= self.next_sfu_refresh_at))
        {
            // Refresh short-TTL SFU grants (and expire/revoke stale state)
            // only when state changed or a grant reaches its refresh window.
            self.sync_sfu_grants(now);
        }
        self.push_presence_deltas();
    }
}

fn wall_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn recent_message_ack(p: &Participant, id: &str) -> Option<(u64, bool)> {
    if id.is_empty() {
        return None;
    }
    p.recent_messages
        .iter()
        .find(|(mid, _, _)| mid == id)
        .map(|(_, ts, offline)| (*ts, *offline))
}

fn push_recent_message(p: &mut Participant, id: &str, ts: u64, offline: bool) {
    if id.is_empty() {
        return;
    }
    if p.recent_messages.len() >= RECENT_MESSAGE_IDS {
        p.recent_messages.pop_front();
    }
    p.recent_messages.push_back((id.to_string(), ts, offline));
}

fn presence_payload(p: &Participant, id: &str, muted: bool, timed_out: bool) -> PresencePayload {
    PresencePayload {
        id: id.into(),
        name: p.name.clone(),
        x: p.x,
        y: p.y,
        dir: p.dir.clone(),
        run: p.run,
        mic: p.mic,
        share: p.share,
        hue: p.hue.clone(),
        style: p.style.clone(),
        username: p.username.clone(),
        status: p.status,
        status_text: p.status_text.clone(),
        gone: false,
        muted,
        timed_out,
        seat: p.seat.clone(),
        guest: p.is_guest,
        uid: p.uid,
    }
}

/// Compact wire coordinate (centipixels): removes long f64 tails from the
/// per-tick pose path while staying orders of magnitude below the collider
/// radius and pixel-art integer zoom.
pub(super) fn pack_pose_coord(value: f64) -> f64 {
    let packed = (value * 100.0).round() / 100.0;
    if packed == 0.0 {
        0.0
    } else {
        packed
    }
}

/// A participant left (drop/leave/kick/ban): every other client must drop the
/// avatar — the presence protocol is delta-only, so a removal needs its own
/// frame.
fn broadcast_gone(g: &mut SpaceInner, id: &str) {
    // Removal frames are reliable: losing one to outbox pressure would leave
    // the departed participant in client state indefinitely (a resync has no
    // explicit roster-replacement signal).
    let gone = PresencePayload {
        id: id.into(),
        name: String::new(),
        x: 0.0,
        y: 0.0,
        dir: String::new(),
        hue: String::new(),
        gone: true,
        ..Default::default()
    };
    Metrics::bump(&g.metrics, &MetricsKey::PresenceGone);
    let out = OutFrame::new(protocol::Frame::json(FrameKind::Presence, &gone));
    for p in g.participants.values_mut() {
        p.enqueue_event(OutEvent::Frame(out.clone()), OutPriority::Protected);
    }
}

// --------------------------------------------------------------------------
// The handle: Arc<Mutex> facade + persistence + the deterministic seam
// --------------------------------------------------------------------------

/// Per-session live WebSocket bookkeeping: limits how many sockets one session
/// cookie can hold (pre-join included) and carries a stop signal so replacing
/// a duplicate tab shuts the previous pump down instead of letting two pumps
/// fight over one participant outbox.
pub const MAX_WS_PER_SESSION: usize = 4;

struct WsSessionSlot {
    count: usize,
    /// Generation currently owning the participant/outbox row.
    active_generation: u64,
    active_stop: Option<tokio::sync::watch::Sender<bool>>,
    /// Latest claimed join generation awaiting actor join confirmation.
    /// A newer claim replaces this without signalling the active owner yet,
    /// so a refused replacement cannot terminate a healthy connection.
    candidate: Option<(u64, tokio::sync::watch::Sender<bool>)>,
}

/// RAII lease decrementing the per-session socket count on disconnect.
pub struct WsSocketLease {
    registry: Arc<Mutex<HashMap<String, WsSessionSlot>>>,
    session_id: String,
}

impl Drop for WsSocketLease {
    fn drop(&mut self) {
        let mut map = self.registry.lock().unwrap();
        let remove = match map.get_mut(&self.session_id) {
            Some(slot) => {
                slot.count = slot.count.saturating_sub(1);
                slot.count == 0
            }
            None => false,
        };
        if remove {
            map.remove(&self.session_id);
        }
    }
}

pub struct SpaceHandle {
    inner: Arc<Mutex<SpaceInner>>,
    outboxes: Arc<RwLock<HashMap<String, SessionOutbox>>>,
    snapshot: Arc<RwLock<Arc<SpaceSnapshot>>>,
    pub cfg: Arc<Config>,
    pub map: Arc<MapDoc>,
    pub sessions: Store,
    pub metrics: Arc<Metrics>,
    base: std::time::Instant,
    write_lock: Arc<persistence::WriteLock>,
    db: Db,
    pending_writes: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    claim_gate: SequenceGate,
    ban_gate: SequenceGate,
    claims_write: Arc<persist::WriteGate>,
    bans_write: Arc<persist::WriteGate>,
    audit_write: Arc<persist::WriteGate>,
    style_write: Arc<persist::WriteGate>,
    ws_sessions: Arc<Mutex<HashMap<String, WsSessionSlot>>>,
    ws_generation: Arc<std::sync::atomic::AtomicU64>,
    /// Injected Room Service revocation adapter (infra hook; None in bare tests).
    sfu_revoker: Arc<Mutex<Option<crate::sfu::SfuRevoker>>>,
}

impl SpaceHandle {
    pub fn new(
        cfg: Arc<Config>,
        map: Arc<MapDoc>,
        sessions: Store,
        claims: Vec<ClaimRow>,
        bans: Vec<BanRow>,
    ) -> Self {
        let db = Db::open(&cfg.data_dir).expect("open sqlite persistence");
        Self::with_db(cfg, map, sessions, claims, bans, db)
    }

    pub fn with_db(
        cfg: Arc<Config>,
        map: Arc<MapDoc>,
        sessions: Store,
        claims: Vec<ClaimRow>,
        bans: Vec<BanRow>,
        db: Db,
    ) -> Self {
        let shared = Arc::new(Metrics::default());
        let outboxes = Arc::new(RwLock::new(HashMap::new()));
        let inner = SpaceInner::new(
            map.clone(),
            &cfg,
            claims,
            bans,
            shared.clone(),
            db.clone(),
            outboxes.clone(),
        );
        let initial_snapshot = Arc::new(build_snapshot(&inner));
        SpaceHandle {
            inner: Arc::new(Mutex::new(inner)),
            outboxes,
            snapshot: Arc::new(RwLock::new(initial_snapshot)),
            cfg,
            map,
            sessions,
            metrics: shared,
            base: std::time::Instant::now(),
            write_lock: Arc::new(persistence::WriteLock::default()),
            db,
            pending_writes: Arc::new(Mutex::new(Vec::new())),
            claim_gate: SequenceGate::default(),
            ban_gate: SequenceGate::default(),
            claims_write: Arc::new(persist::WriteGate::default()),
            bans_write: Arc::new(persist::WriteGate::default()),
            audit_write: Arc::new(persist::WriteGate::default()),
            style_write: Arc::new(persist::WriteGate::default()),
            ws_sessions: Arc::new(Mutex::new(HashMap::new())),
            ws_generation: Arc::new(std::sync::atomic::AtomicU64::new(0)),
            sfu_revoker: Arc::new(Mutex::new(None)),
        }
    }

    /// Reserve one per-session socket slot (enforced before the WS upgrade).
    pub fn reserve_ws_socket(&self, session_id: &str) -> Option<WsSocketLease> {
        let mut map = self.ws_sessions.lock().unwrap();
        let slot = map.entry(session_id.to_string()).or_insert(WsSessionSlot {
            count: 0,
            active_generation: 0,
            active_stop: None,
            candidate: None,
        });
        if slot.count >= MAX_WS_PER_SESSION {
            return None;
        }
        slot.count += 1;
        Some(WsSocketLease {
            registry: self.ws_sessions.clone(),
            session_id: session_id.to_string(),
        })
    }

    /// Claim candidate ownership of the participant row for this socket
    /// generation. The previous active pump is not signalled until a join with
    /// this generation succeeds (see `join_claimed_with_caps`). Returns
    /// `(generation, stop_receiver)`.
    pub fn begin_ws_join(&self, session_id: &str) -> (u64, tokio::sync::watch::Receiver<bool>) {
        let generation = self
            .ws_generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        let (tx, rx) = tokio::sync::watch::channel(false);
        let mut map = self.ws_sessions.lock().unwrap();
        let slot = map.entry(session_id.to_string()).or_insert(WsSessionSlot {
            count: 0,
            active_generation: 0,
            active_stop: None,
            candidate: None,
        });
        // Superseded pending candidates never joined; their receivers see a
        // closed channel and the actor join check rejects them as stale.
        slot.candidate = Some((generation, tx));
        (generation, rx)
    }

    /// Release join ownership for this generation without actor teardown.
    /// Intended for candidate cleanup/test seams; a live socket exit must use
    /// [`Self::finish_ws_join`] so ownership check + participant drop are atomic.
    pub fn end_ws_join(&self, session_id: &str, generation: u64) -> bool {
        let mut map = self.ws_sessions.lock().unwrap();
        let Some(slot) = map.get_mut(session_id) else {
            return false;
        };
        if slot.active_generation == generation {
            slot.active_generation = 0;
            slot.active_stop = None;
            return true;
        }
        if slot
            .candidate
            .as_ref()
            .is_some_and(|(gen, _)| *gen == generation)
        {
            slot.candidate = None;
        }
        false
    }

    /// Atomically verify socket ownership and drop the exact participant row
    /// that generation owns. A newer join that takes ownership first makes
    /// this a no-op, so a closing old socket cannot tear down its replacement.
    pub fn finish_ws_join(&self, session_id: &str, generation: u64) -> bool {
        self.finish_ws_join_at(now_ms(&self.base), session_id, generation)
    }

    /// Deterministic ownership-fenced leave seam (tests).
    #[doc(hidden)]
    pub fn finish_ws_join_at(&self, now: u64, session_id: &str, generation: u64) -> bool {
        let mut g = self.inner.lock().unwrap();
        let owned = {
            let mut map = self.ws_sessions.lock().unwrap();
            match map.get_mut(session_id) {
                Some(slot) if slot.active_generation == generation => {
                    slot.active_generation = 0;
                    slot.active_stop = None;
                    true
                }
                Some(slot) => {
                    if slot
                        .candidate
                        .as_ref()
                        .is_some_and(|(gen, _)| *gen == generation)
                    {
                        slot.candidate = None;
                    }
                    false
                }
                None => false,
            }
        };
        if !owned {
            return false;
        }
        g.now = now;
        g.drop_participant(session_id.to_string(), now, "leave");
        g.push_scope_diffs(now);
        let sfu_cfg = g.sfu.clone();
        let sfu_revokes = std::mem::take(&mut g.pending_sfu_revokes);
        self.publish_snapshot(&mut g);
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
        self.spawn_sfu_revokes(sfu_cfg, sfu_revokes);
        true
    }

    /// Snapshot both online and banned username sets in a single lock acquisition
    /// for directory queries (GET /members), avoiding per-row SpaceInner locks.
    pub fn directory_presence_flags(&self) -> (HashSet<String>, HashSet<String>) {
        let g = self.inner.lock().unwrap();
        let online = g
            .participants
            .values()
            .map(|p| p.username.clone())
            .collect();
        let banned = g.bans.keys().cloned().collect();
        (online, banned)
    }

    /// The lobby's ban gate — the actor is the single owner of ban state
    /// (the old shared set was a two-write trap). Bans bind to the account
    /// username, so a rename can't evade one.
    pub fn is_banned(&self, username: &str) -> bool {
        self.snapshot.read().unwrap().banned.contains(username)
    }

    fn publish_snapshot(&self, g: &mut SpaceInner) {
        *self.snapshot.write().unwrap() = Arc::new(build_snapshot(g));
        g.snapshot_dirty = false;
    }

    /// Test seam: seed a ban without a full admin session.
    #[doc(hidden)]
    pub fn seed_ban(&self, username: &str) {
        let mut g = self.inner.lock().unwrap();
        g.snapshot_dirty = true;
        let at = g.now / 1000;
        g.bans.insert(
            username.to_string(),
            BanRow {
                space_id: persistence::SPACE_ID.into(),
                username: username.to_string(),
                name: username.to_string(),
                hue: hue_of(username),
                banned_at: at,
            },
        );
        g.dirty_bans = true;
        self.publish_snapshot(&mut g);
    }

    /// Propagate a display-name change by durable account username (accounts
    /// and session rows are updated by the caller). Updates any live
    /// participant row for the account and always updates claim-plaque rows,
    /// even when the user is currently disconnected/reconnecting.
    pub fn rename(&self, username: &str, new_name: &str) {
        let mut g = self.inner.lock().unwrap();
        for p in g.participants.values_mut() {
            if p.username == username {
                p.name = new_name.to_string();
                p.dirty = true;
            }
        }
        let mut touched = false;
        for row in g.claims.values_mut() {
            if row.username == username {
                row.name = new_name.to_string();
                touched = true;
            }
        }
        let to_notify = if touched {
            g.dirty_claims = true;
            // propagate the renamed plaque immediately, not only on a later
            // persistence tick; the owner's presence name follows via dirty
            g.push_claims();
            g.take_pending_notifies()
        } else {
            Vec::new()
        };
        drop(g);
        notify_outboxes(to_notify);
    }

    /// Realtime join (ws pump): register the session's avatar; the welcome is
    /// queued in the participant's outbox.
    pub fn join(&self, session: &Session, x: f64, y: f64) -> Result<WelcomePayload, String> {
        self.join_with_caps(session, x, y, JoinCapabilities::default())
    }

    /// Realtime join with the full negotiated capability set.
    pub fn join_with_caps(
        &self,
        session: &Session,
        x: f64,
        y: f64,
        caps: JoinCapabilities,
    ) -> Result<WelcomePayload, String> {
        self.join_at_with_caps_inner(session, now_ms(&self.base), x, y, caps, None)
            .map_err(JoinClaimError::into_refusal)
    }

    /// Realtime join fenced by a WS join-claim generation. The generation is
    /// validated and committed atomically with the actor join; a stale
    /// candidate returns [`JoinClaimError::Superseded`] without touching the
    /// newer participant, and only a successful join signals the previous pump.
    pub fn join_claimed_with_caps(
        &self,
        session: &Session,
        x: f64,
        y: f64,
        caps: JoinCapabilities,
        generation: u64,
    ) -> Result<WelcomePayload, JoinClaimError> {
        self.join_at_with_caps_inner(session, now_ms(&self.base), x, y, caps, Some(generation))
    }

    /// Deterministic join (tests). Marks every participant dirty so the
    /// joiner is sent the full present world (welcome → scope → presence).
    #[doc(hidden)]
    pub fn join_at(
        &self,
        session: &Session,
        now: u64,
        x: f64,
        y: f64,
    ) -> Result<WelcomePayload, String> {
        self.join_at_with_caps(session, now, x, y, JoinCapabilities::default())
    }

    /// Deterministic join seam with the full negotiated capability set.
    #[doc(hidden)]
    pub fn join_at_with_caps(
        &self,
        session: &Session,
        now: u64,
        x: f64,
        y: f64,
        caps: JoinCapabilities,
    ) -> Result<WelcomePayload, String> {
        self.join_at_with_caps_inner(session, now, x, y, caps, None)
            .map_err(JoinClaimError::into_refusal)
    }

    fn join_at_with_caps_inner(
        &self,
        session: &Session,
        now: u64,
        x: f64,
        y: f64,
        caps: JoinCapabilities,
        claimed_generation: Option<u64>,
    ) -> Result<WelcomePayload, JoinClaimError> {
        // Restore the persisted Character style for returning accounts (the
        // wire style token is opaque; unknown tokens fall back client-side).
        let saved_style = self
            .db
            .get_account(&session.username)
            .ok()
            .flatten()
            .and_then(|row| {
                serde_json::from_str::<serde_json::Value>(&row.look_json)
                    .ok()
                    .and_then(|v| v.get("style").and_then(|s| s.as_str()).map(str::to_string))
            })
            .filter(|style| !style.is_empty())
            .unwrap_or_else(|| limits::DEFAULT_STYLE.to_string());
        let guest_regions = if session.is_guest() {
            let Some(pass_id) = session.guest_pass_id() else {
                Metrics::bump(&self.metrics, &MetricsKey::JoinRefused);
                return Err(JoinClaimError::Refused(ERR_GUEST_PASS_INVALID.to_string()));
            };
            match self.db.guest_pass_scope(pass_id) {
                Ok(Some(allowed)) => {
                    if allowed.is_empty() {
                        None
                    } else {
                        Some(allowed.into_iter().collect::<HashSet<String>>())
                    }
                }
                Ok(None) => {
                    Metrics::bump(&self.metrics, &MetricsKey::JoinRefused);
                    return Err(JoinClaimError::Refused(ERR_GUEST_PASS_INVALID.to_string()));
                }
                Err(e) => {
                    // Count backend failures separately from credential
                    // refusals; keep the per-attempt log at debug so an outage
                    // plus guest reconnect retries cannot flood logs.
                    tracing::debug!(err = %e, "guest pass scope load failed; refusing join");
                    Metrics::bump(&self.metrics, &MetricsKey::JoinRefused);
                    Metrics::bump(&self.metrics, &MetricsKey::JoinBackendErrors);
                    return Err(JoinClaimError::Refused(ERR_UNAVAILABLE.to_string()));
                }
            }
        } else {
            None
        };
        // Preload offline moderator profiles and the joiner's DM inbox summary
        // outside `Mutex<SpaceInner>` so joins never stall the 20 Hz actor tick.
        let preloaded_mod_profiles: HashMap<String, (String, String)> = {
            let snap = self.snapshot.read().unwrap();
            let mut out = HashMap::new();
            for username in &snap.moderators {
                if snap.online_usernames.contains(username) {
                    continue;
                }
                if let Ok(Some(acct)) = self.db.get_account(username) {
                    out.insert(username.clone(), (acct.display_name, acct.hue));
                }
            }
            out
        };
        let preloaded_dm_threads: Option<protocol::DmThreadsPayload> = if session.is_guest() {
            None
        } else {
            let ts_ms = wall_ms().min(i64::MAX as u64) as i64;
            match self.db.list_dm_threads(&session.username, ts_ms) {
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
        };
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        let previous_stop = if let Some(generation) = claimed_generation {
            let mut ws_map = self.ws_sessions.lock().unwrap();
            let Some(slot) = ws_map.get_mut(&session.id) else {
                return Err(JoinClaimError::Superseded);
            };
            if slot
                .candidate
                .as_ref()
                .map(|(candidate_generation, _)| *candidate_generation)
                != Some(generation)
            {
                return Err(JoinClaimError::Superseded);
            }
            match g.join(session, now, x, y, &saved_style, guest_regions, caps) {
                Ok(()) => {
                    let Some((_, new_stop)) = slot.candidate.take() else {
                        return Err(JoinClaimError::Superseded);
                    };
                    let old_stop = slot.active_stop.replace(new_stop);
                    slot.active_generation = generation;
                    old_stop
                }
                Err(e) => {
                    drop(ws_map);
                    Metrics::bump(&self.metrics, &MetricsKey::JoinRefused);
                    return Err(JoinClaimError::Refused(e.to_string()));
                }
            }
        } else {
            g.join(session, now, x, y, &saved_style, guest_regions, caps)
                .map_err(|e| {
                    Metrics::bump(&self.metrics, &MetricsKey::JoinRefused);
                    JoinClaimError::Refused(e.to_string())
                })?;
            None
        };
        if let Some(old_stop) = previous_stop {
            let _ = old_stop.send(true);
        }
        Metrics::bump(&self.metrics, &MetricsKey::Joins);
        let mine = g
            .claims
            .values()
            .find(|row| row.username == session.username)
            .map(|row| row.region_id.clone());
        let welcome = WelcomePayload {
            id: session.id.clone(),
            name: session.name.clone(),
            hue: session.hue.clone(),
            is_admin: session.is_admin,
            is_moderator: g
                .participants
                .get(&session.id)
                .map(|p| p.is_moderator)
                .unwrap_or(false),
            is_guest: session.is_guest(),
            map_ref: format!("/maps/{}/{}/office.json", g.map_id, g.map_rev),
            map_id: Some(g.map_id.clone()),
            map_rev: Some(g.map_rev),
            fixtures_ref: Some(format!("/maps/{}/{}/fixtures.json", g.map_id, g.map_rev)),
            claims: g.wire_claims(),
            mine,
            style: g
                .participants
                .get(&session.id)
                .map(|p| p.style.clone())
                .unwrap_or_default(),
            capabilities: vec![protocol::WS_DEFLATE_CAPABILITY.to_string()],
        };
        // Send the joiner a snapshot of every already-present peer without
        // rebroadcasting all N peers to the entire room (O(N) instead of O(N²)).
        let others: Vec<PresencePayload> = g
            .participants
            .iter()
            .filter(|(oid, _)| *oid != &session.id)
            .map(|(oid, op)| g.presence_for(op, oid))
            .collect();
        let roles_snapshot = g.roles_payload_with(&preloaded_mod_profiles);
        let moderation_snapshot = g.moderation_payload(&session.username, now);
        let (self_muted, self_timed_out) = g.presence_flags(&session.username, now);
        if let Some(p) = g.participants.get_mut(&session.id) {
            p.frame(FrameKind::Welcome, &welcome);
            p.frame(FrameKind::Roles, &roles_snapshot);
            p.frame(FrameKind::Moderation, &moderation_snapshot);
            // Echo the authoritative join/restored coordinate so a returning
            // client snapped to its local spawn (page reload/sign-out login)
            // moves straight to the RAM-restored position (like resync).
            let self_snap = presence_payload(p, &session.id, self_muted, self_timed_out);
            p.frame_with_priority(FrameKind::Presence, &self_snap, OutPriority::Protected);
            for other in &others {
                p.frame(FrameKind::Presence, other);
            }
            p.dirty = true;
        }
        g.recompute_links();
        g.push_scope_diffs(now);
        g.push_presence_deltas();
        g.deliver_offline_whispers(&session.username, &session.id, now);
        if let (Some(dm_threads), Some(p)) = (preloaded_dm_threads, g.participants.get(&session.id))
        {
            p.frame(FrameKind::DmThreads, &dm_threads);
        }
        let sfu_cfg = g.sfu.clone();
        let sfu_revokes = std::mem::take(&mut g.pending_sfu_revokes);
        self.publish_snapshot(&mut g);
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
        self.spawn_sfu_revokes(sfu_cfg, sfu_revokes);
        Ok(welcome)
    }

    pub fn handle(&self, session_id: &str, frame: Frame) {
        self.handle_at(now_ms(&self.base), session_id, frame)
    }

    /// Zero-DOM fast path for validated inbound `move` frames from the WS pump.
    /// Applies the exact same ban/liveness/movement pipeline as [`Self::handle`].
    pub fn handle_move_direct(
        &self,
        session_id: &str,
        x: f64,
        y: f64,
        dir: &str,
        run: bool,
        seat: &str,
    ) {
        let now = now_ms(&self.base);
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        let banned = match g.participants.get(session_id) {
            Some(me) => g.bans.contains_key(&me.username),
            None => {
                Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
                return;
            }
        };
        if banned {
            Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
            if let Some(p) = g.participants.get(session_id) {
                p.frame(FrameKind::Error, &err(ERR_BANNED, MSG_BANNED));
            }
            let to_notify = g.take_pending_notifies();
            drop(g);
            notify_outboxes(to_notify);
            return;
        }
        if let Some(p) = g.participants.get_mut(session_id) {
            p.last_seen = now;
        }
        if let Err(payload) = g.handle_move_fields(session_id, x, y, dir, run, seat, now) {
            Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
            if let Some(p) = g.participants.get(session_id) {
                p.frame(FrameKind::Error, &payload);
            }
        }
        if g.snapshot_dirty {
            self.publish_snapshot(&mut g);
        }
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
    }

    /// Deterministic handle (tests) — the realtime wrapper's clock is the
    /// only difference.
    #[doc(hidden)]
    pub fn handle_at(&self, now: u64, session_id: &str, frame: Frame) {
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        // Correlate chat/whisper rejections with the optimistic pending note
        // so the client can flip that bubble to failed + retry (errors for
        // other frame kinds stay uncorrelated).
        let correlation = match frame.kind {
            FrameKind::Chat | FrameKind::Whisper | FrameKind::ChatEdit | FrameKind::ChatDelete => {
                frame
                    .extract_str_field("id")
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            }
            FrameKind::Reaction => frame
                .extract_str_field("target")
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            _ => None,
        };
        let reconcile_sfu = matches!(
            frame.kind,
            FrameKind::ModAction
                | FrameKind::Kick
                | FrameKind::Ban
                | FrameKind::Unban
                | FrameKind::PodLock
                | FrameKind::PodGuest
        );
        let rejected = g.handle(session_id, frame, now);
        // Moderation/lock gates can change any cohort's SFU publish rights in
        // the same actor boundary (immediate revoke + re-mint); routine
        // move/chat/relay frames rely on the 20Hz scope/expiry reconciliation
        // instead of rescanning every participant per frame.
        if reconcile_sfu {
            g.sync_sfu_grants(now);
        }
        if let Err(mut payload) = rejected {
            if payload.id.is_empty() {
                if let Some(id) = correlation {
                    payload.id = id;
                }
            }
            Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
            if payload.code.as_str() == ERR_RATE_LIMITED {
                Metrics::bump(&self.metrics, &MetricsKey::RateLimited);
            }
            if let Some(p) = g.participants.get_mut(session_id) {
                p.frame(FrameKind::Error, &payload);
            }
        }
        let revokes = std::mem::take(&mut g.pending_session_revokes);
        let sfu_cfg = g.sfu.clone();
        let sfu_revokes = std::mem::take(&mut g.pending_sfu_revokes);
        // Snapshot readers only observe participant/ban/occupancy changes;
        // rebuilding on every move/chat/relay frame is O(N) wasted work.
        if g.snapshot_dirty {
            self.publish_snapshot(&mut g);
        }
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
        for username in revokes {
            self.sessions.revoke_all(&username);
        }
        self.spawn_sfu_revokes(sfu_cfg, sfu_revokes);
    }

    /// The 20Hz step (realtime wrapper) with tick-duration histogram.
    pub fn tick(&self) {
        let start = std::time::Instant::now();
        self.step_at(now_ms(&self.base));
        self.metrics.record_tick(start.elapsed().as_micros() as u64);
    }

    /// Deterministic step (tests).
    #[doc(hidden)]
    pub fn step_at(&self, now: u64) {
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        let had_dirty = g.participants.values().any(|p| p.dirty);
        g.step(now);
        // a push counter, not a tick counter — only when deltas were sent
        if had_dirty {
            Metrics::bump(&self.metrics, &MetricsKey::PresencePushes);
        }
        let sfu_cfg = g.sfu.clone();
        let sfu_revokes = std::mem::take(&mut g.pending_sfu_revokes);
        // Snapshot fields (occupancy, bans, online handles) only change on
        // join/leave/ban/Region-cross; don't rebuild O(N) maps every tick.
        if g.snapshot_dirty {
            self.publish_snapshot(&mut g);
        }
        self.persist_if_dirty(&mut g, true);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
        self.spawn_sfu_revokes(sfu_cfg, sfu_revokes);
    }

    pub fn leave(&self, session_id: &str) {
        self.leave_at(now_ms(&self.base), session_id)
    }

    /// Live session ids currently connected as the given durable account
    /// username (used to drop every WS immediately on credential rotation).
    /// Logical Region ids on the active map (guest-pass geofence validation).
    pub fn region_ids(&self) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        g.map.regions.iter().map(|r| r.id.clone()).collect()
    }

    pub fn session_ids_for_username(&self, username: &str) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        g.participants
            .iter()
            .filter(|(_, p)| p.username == username)
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Evict every live connection for an account (credential rotation/ban).
    pub fn drop_user_participants(&self, username: &str) {
        for id in self.session_ids_for_username(username) {
            self.leave(&id);
        }
    }

    /// Deterministic leave (tests).
    #[doc(hidden)]
    pub fn leave_at(&self, now: u64, session_id: &str) {
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        g.drop_participant(session_id.to_string(), now, "leave");
        g.push_scope_diffs(now);
        let sfu_cfg = g.sfu.clone();
        let sfu_revokes = std::mem::take(&mut g.pending_sfu_revokes);
        self.publish_snapshot(&mut g);
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
        self.spawn_sfu_revokes(sfu_cfg, sfu_revokes);
    }

    /// Liveness heartbeat from the ws pump (any inbound frame or pong keeps
    /// the session alive; "drop after ~60s of missed pongs").
    pub fn touch(&self, session_id: &str) {
        let mut g = self.inner.lock().unwrap();
        let now = now_ms(&self.base);
        g.now = now;
        if let Some(p) = g.participants.get_mut(session_id) {
            p.last_seen = now;
        }
    }

    /// Look up the session's lock-decoupled outbox handle (used by the WS pump
    /// to sleep on `notified()` without locking `SpaceInner`).
    pub fn outbox(&self, session_id: &str) -> Option<SessionOutbox> {
        self.outboxes.read().unwrap().get(session_id).cloned()
    }

    /// Drain a known `SessionOutbox` without re-reading the outboxes map lock
    /// on the hot path; cleans up the registry entry once closed, without
    /// clobbering a replacement socket that already took over the same id.
    pub fn drain_outbox(&self, outbox: &SessionOutbox, session_id: &str) -> Option<Vec<OutEvent>> {
        let drained = outbox.drain();
        if drained.is_none() {
            let mut map = self.outboxes.write().unwrap();
            if map.get(session_id).is_some_and(|cur| cur.same_as(outbox)) {
                map.remove(session_id);
            }
        }
        drained
    }

    /// Drain a session's outbox without locking `Mutex<SpaceInner>`.
    /// `None` = the session is no longer a participant (closed + empty).
    pub fn drain(&self, session_id: &str) -> Option<Vec<OutEvent>> {
        let outbox = self.outbox(session_id)?;
        self.drain_outbox(&outbox, session_id)
    }

    /// Authoritative occupancy tally read from the lock-free snapshot.
    pub fn occupancy(&self, region_id: &str) -> usize {
        self.snapshot
            .read()
            .unwrap()
            .occupancy
            .get(region_id)
            .copied()
            .unwrap_or(0)
    }

    #[doc(hidden)]
    pub fn participant_count(&self) -> usize {
        self.inner.lock().unwrap().participants.len()
    }

    #[doc(hidden)]
    pub fn claims_table(&self) -> Vec<ClaimWire> {
        self.inner.lock().unwrap().wire_claims()
    }

    /// Deterministic clock seam (tests): fixes the actor's `now`.
    #[doc(hidden)]
    pub fn set_now(&self, ms: u64) {
        self.inner.lock().unwrap().now = ms;
    }

    /// Flush pending persistence writes, awaited (test seam + graceful dump).
    /// Snapshots the live tables unconditionally — the dirty-spawn may have
    /// raced ahead, so this is the deterministic "make disk match now" call.
    pub async fn flush(&self) {
        // deterministic barrier: wait for every previously spawned write
        // task before taking the final disk snapshot
        let pending: Vec<tokio::task::JoinHandle<()>> = {
            let mut q = self.pending_writes.lock().unwrap();
            q.drain(..).collect()
        };
        for handle in pending {
            let _ = handle.await;
        }
        // Snapshot and allocate publication sequences under the same actor
        // lock so a concurrent mutation cannot allocate a newer sequence for
        // an older snapshot (or vice versa).
        let (claims, bans, audits, styles, claim_seq, ban_seq) = {
            let mut g = self.inner.lock().unwrap();
            (
                snapshot_claims(&g),
                snapshot_bans(&g),
                std::mem::take(&mut g.pending_audit),
                std::mem::take(&mut g.pending_styles),
                self.claim_gate.allocate(),
                self.ban_gate.allocate(),
            )
        };
        let _w = self.write_lock.0.lock().await;
        if !self.claim_gate.accepts(claim_seq) {
            // A newer snapshot already landed while flush waited for the lock.
        } else if let Err(e) = self.db.replace_claims(claims) {
            tracing::error!(err = %e, "flush claims write failed");
            self.inner.lock().unwrap().dirty_claims = true;
        } else {
            self.claim_gate.mark_written(claim_seq);
        }
        if !self.ban_gate.accepts(ban_seq) {
            // A newer snapshot already landed while flush waited for the lock.
        } else if let Err(e) = self.db.replace_bans(bans) {
            tracing::error!(err = %e, "flush bans write failed");
            self.inner.lock().unwrap().dirty_bans = true;
        } else {
            self.ban_gate.mark_written(ban_seq);
        }
        for (actor, action, target, detail) in audits {
            if let Err(e) = self.db.audit(&actor, &action, &target, &detail) {
                tracing::error!(err = %e, "flush audit write failed");
            }
        }
        for (username, style) in styles {
            if let Err(e) = self.db.update_account_style(&username, &style) {
                tracing::error!(err = %e, "flush look write failed");
            }
        }
    }

    /// Test/diagnostic seam: how many persistence publications have been
    /// committed (newest winning snapshot sequence per table).
    #[doc(hidden)]
    pub fn persistence_seq(&self) -> (u64, u64) {
        (self.claim_gate.written(), self.ban_gate.written())
    }

    #[doc(hidden)]
    pub fn pending_dirty(&self) -> (bool, bool) {
        let g = self.inner.lock().unwrap();
        (g.dirty_claims, g.dirty_bans)
    }

    #[doc(hidden)]
    pub fn db(&self) -> &Db {
        &self.db
    }

    /// Test/diagnostic seam: sorted ids of participants currently sharing.
    /// Test/diagnostic seam: internal restriction fields count for a username.
    #[doc(hidden)]
    pub fn restrictions_len_for_test(&self, username: &str) -> usize {
        let g = self.inner.lock().unwrap();
        g.restrictions
            .get(username)
            .map(|r| {
                usize::from(r.muted) + usize::from(r.timeout_until != 0) + r.room_timeouts.len()
            })
            .unwrap_or(0)
    }

    #[doc(hidden)]
    pub fn sharing_ids(&self) -> Vec<String> {
        let g = self.inner.lock().unwrap();
        let mut ids: Vec<String> = g
            .participants
            .values()
            .filter(|p| p.share)
            .map(|p| p.id.clone())
            .collect();
        ids.sort();
        ids
    }
}

fn notify_outboxes(outboxes: Vec<SessionOutbox>) {
    for outbox in outboxes {
        outbox.notify_one();
    }
}

fn now_ms(base: &std::time::Instant) -> u64 {
    base.elapsed().as_millis() as u64
}

fn build_snapshot(g: &SpaceInner) -> SpaceSnapshot {
    let mut occupancy: HashMap<String, usize> = HashMap::new();
    for p in g.participants.values() {
        if let Some(rg) = g.map.region_of(p.x, p.y) {
            *occupancy.entry(rg.id.clone()).or_insert(0) += 1;
        }
    }
    SpaceSnapshot {
        map: g.map.clone(),
        occupancy,
        banned: g.bans.keys().cloned().collect(),
        online_usernames: g.by_username.keys().cloned().collect(),
        moderators: g.moderators.iter().cloned().collect(),
    }
}

fn snapshot_claims(g: &SpaceInner) -> Vec<ClaimRow> {
    g.claims.values().cloned().collect()
}

fn snapshot_bans(g: &SpaceInner) -> Vec<BanRow> {
    g.bans.values().cloned().collect()
}

#[cfg(test)]
#[path = "space_tests.rs"]
mod tests;
