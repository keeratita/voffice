//! vOffice wire & HTTP contract authority.
//!
//! This crate is the single source of truth for protocol constants, frame
//! kinds, payload shapes, validation limits and user-facing error codes.
//! `emit-contract` generates the client TypeScript bindings/validators and
//! golden fixtures from these definitions; `verify` fails on drift.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub mod catalog;
pub use catalog::{
    derive_seat_anchor, facing_yaw, pod_decor_catalog, prop_catalog, rotate_seat_offset,
    DecorObjectDef, DecorObjectSpec, DerivedSeat, PodDecorCatalogDef, PropCatalogEntry,
    PropSeatDef, SeatSurfaceDef, SizeDef, SEAT_SQUASH,
};

pub const VERSION: u8 = 1;
pub const MAP_REF: &str = "/maps/office.json";
/// Canonical declarative prop catalog shared by the TS Map Editor compiler
/// and the Rust authoritative map compiler. The JSON file is
/// the single source; `emit-contract` mirrors it to `client/src/contracts/`.
pub const PROP_CATALOG_JSON: &str = include_str!("../prop_catalog.json");
/// Canonical allowlist of user-decoratable Home-pod objects, variants, accents
/// and floor/rug themes. Shared between Rust Space validation and generated TS.
pub const POD_DECOR_CATALOG_JSON: &str = include_str!("../pod_decor_catalog.json");

/// Transport-level frame bound (bytes): the relay caps (space.rs) are
/// field-level; this bounds the JSON parse itself so an oversized frame is
/// rejected before it costs a full allocation (the WS default message cap is
/// 64MiB — far too generous for a 64KiB SDP + overhead).
pub const MAX_FRAME_BYTES: usize = 128 * 1024;
/// Default public STUN fallback served to clients before/alongside TURN.
pub const STUN_URLS: &[&str] = &[
    "stun:stun.l.google.com:19302",
    "stun:global.stun.twilio.com:3478",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FrameKind {
    Join,
    Welcome,
    /// S→C active map revision changed (Map Editor live publish); clients
    /// fetch the versioned immutable JSON pair and swap the world in place.
    #[serde(rename = "map-update")]
    MapUpdate,
    Move,
    Presence,
    /// S→C batched compact walk poses for capable clients (capability
    /// `pose-batch`); full `presence` remains for static state, joins,
    /// resyncs and clients without the capability.
    #[serde(rename = "pose-batch")]
    PoseBatch,
    Scope,
    #[serde(rename = "convo-teardown")]
    ConvoTeardown,
    Chat,
    Whisper,
    #[serde(rename = "chat-ack")]
    ChatAck,
    /// Edit an own live chat message (C→S) / edited copy (S→C).
    #[serde(rename = "chat-edit")]
    ChatEdit,
    /// Delete an own live chat message (C→S) / deletion notice (S→C).
    #[serde(rename = "chat-delete")]
    ChatDelete,
    /// Toggle an allowed emoji reaction on a live chat note.
    Reaction,
    /// C→S search retained Everyone/current-Region history.
    #[serde(rename = "chat-search")]
    ChatSearch,
    /// S→C search results for retained chat history.
    #[serde(rename = "chat-search-results")]
    ChatSearchResults,
    /// C→S bounded history page request (legacy/additive; Everyone is no longer used).
    History,
    /// S→C bounded history page response / join-time recent page.
    #[serde(rename = "history-page")]
    HistoryPage,
    /// C→S request DM inbox summary / S→C user's persisted threads.
    #[serde(rename = "dm-threads")]
    DmThreads,
    /// C→S bounded DM thread history page request.
    #[serde(rename = "dm-history")]
    DmHistory,
    /// S→C bounded DM thread history page response.
    #[serde(rename = "dm-history-page")]
    DmHistoryPage,
    /// Ephemeral throttled typing indicator inside Here or a DM thread.
    Typing,
    Poke,
    Claim,
    Release,
    Claims,
    /// C→S owner toggles a claimed pod's lock; the updated `claims`
    /// table broadcasts the lock + admitted handles.
    #[serde(rename = "pod-lock")]
    PodLock,
    /// C→S knock on a nearby locked pod from an outsider.
    Knock,
    /// S→C knock request delivered to the pod's owner.
    #[serde(rename = "knock-out")]
    KnockOut,
    /// S→C owner decision (admit/deny/revoke) delivered to the target.
    #[serde(rename = "knock-result")]
    KnockResult,
    /// C→S owner admits/denies/revokes a guest by durable username.
    #[serde(rename = "pod-guest")]
    PodGuest,
    /// C→S owner updates their Home pod's live decoration overlay.
    #[serde(rename = "pod-decor-set")]
    PodDecorSet,
    /// C→S owner resets their Home pod's decoration overlay to default.
    #[serde(rename = "pod-decor-reset")]
    PodDecorReset,
    /// S→C authoritative pod decoration update broadcast (null clears to default).
    #[serde(rename = "pod-decor")]
    PodDecor,
    /// S→C sparse snapshot of non-default pod decorations sent after Welcome.
    #[serde(rename = "pod-decor-sync")]
    PodDecorSync,
    Offer,
    Answer,
    Ice,
    #[serde(rename = "media-state")]
    MediaState,
    /// C→S presence availability + short status text; rides the next
    /// `presence` push.
    Status,
    /// Listen-only stage speaker queue action (C→S) and authoritative
    /// stage state snapshot (S→C).
    Stage,
    /// Viewer asks an active presenter for permission to share (C→S).
    #[serde(rename = "share-request")]
    ShareRequest,
    /// Request prompt / resolution event for the presenter or requester.
    #[serde(rename = "share-event")]
    ShareEvent,
    /// C→S avatar customization: the participant's chosen model style + hue
    /// (hue is not name-deterministic once customized — the server stores
    /// and broadcasts it).
    Avatar,
    Kick,
    Ban,
    Unban,
    Bans,
    /// Keeper grants/revokes a durable co-moderator role (C→S).
    Role,
    /// Authoritative moderator roster snapshot (S→C).
    Roles,
    /// Moderator mute/timeout or pod owner room timeout action (C→S).
    #[serde(rename = "mod-action")]
    ModAction,
    /// The recipient's active moderation restrictions (S→C).
    Moderation,
    /// Short-lived role-scoped SFU join grant (S→C; additive).
    #[serde(rename = "sfu-grant")]
    SfuGrant,
    /// S→C chunked roster snapshot for capable clients (capability
    /// `roster-snapshot`), removing the per-participant outbox frame ceiling.
    #[serde(rename = "roster-snapshot")]
    RosterSnapshot,
    /// S→C graceful drain notification emitted before restart close (`1012`).
    Draining,
    /// Bidirectional application-level heartbeat so browser clients can detect
    /// silent half-open disconnects invisible to WebSocket protocol pings.
    Hb,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Frame {
    #[serde(rename = "v", default = "default_v")]
    pub v: u8,
    #[serde(rename = "t")]
    pub kind: FrameKind,
    #[serde(flatten)]
    pub payload: serde_json::Value,
}

fn default_v() -> u8 {
    VERSION
}

#[derive(Serialize)]
struct WireFrameRef<'a, T: Serialize> {
    v: u8,
    t: FrameKind,
    #[serde(flatten)]
    payload: &'a T,
}

impl Frame {
    pub fn new(kind: FrameKind, payload: serde_json::Value) -> Self {
        Frame {
            v: VERSION,
            kind,
            payload,
        }
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, FrameError> {
        if bytes.len() > MAX_FRAME_BYTES {
            return Err(FrameError::TooLarge);
        }
        let frame: Frame = serde_json::from_slice(bytes).map_err(|_| FrameError::BadFrame)?;
        if frame.v != VERSION {
            return Err(FrameError::UnknownVersion(frame.v));
        }
        Ok(frame)
    }

    /// Zero-DOM inbound decoder that short-circuits validated `move` frames
    /// directly into [`MoveFast`] while falling back to [`Self::parse`] for
    /// every other kind. Lives beside [`MovePayload`] so field parity stays
    /// inside the contract crate.
    pub fn parse_inbound_fast(bytes: &[u8]) -> Result<FastInbound<'_>, FrameError> {
        if bytes.len() > MAX_FRAME_BYTES {
            return Err(FrameError::TooLarge);
        }
        if let Some(m) = try_decode_move_fast(bytes) {
            return Ok(FastInbound::Move(m));
        }
        Self::parse(bytes).map(FastInbound::Frame)
    }

    pub fn payload<T: for<'de> Deserialize<'de>>(&self) -> Result<T, FrameError> {
        serde_json::from_value(self.payload.clone()).map_err(|_| FrameError::BadFrame)
    }

    /// Static `Frame` serializer that streams directly into JSON without an
    /// intermediate `serde_json::Value` DOM allocation.
    pub fn json(kind: FrameKind, payload: &impl Serialize) -> String {
        serde_json::to_string(&WireFrameRef {
            v: VERSION,
            t: kind,
            payload,
        })
        .expect("frame serializes")
    }

    /// Deserialize the payload by consuming the frame (avoids cloning the
    /// `serde_json::Value` DOM on inbound hot paths).
    pub fn into_payload<T: for<'de> Deserialize<'de>>(self) -> Result<T, FrameError> {
        serde_json::from_value(self.payload).map_err(|_| FrameError::BadFrame)
    }

    /// Borrow a top-level string field without cloning or re-deserializing.
    pub fn extract_str_field(&self, key: &str) -> Option<&str> {
        self.payload.get(key).and_then(serde_json::Value::as_str)
    }
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum FrameError {
    #[error("bad_frame")]
    BadFrame,
    #[error("bad_frame: frame too large")]
    TooLarge,
    #[error("unknown_version {0}")]
    UnknownVersion(u8),
}

// --------------------------------------------------------------------------
// Typed payloads
// --------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct JoinPayload {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub dir: String,
    /// Additive protocol capabilities (e.g. [`POSE_BATCH_CAPABILITY`]).
    /// Older servers ignore unknown fields; older clients omit the list and
    /// keep receiving per-mover `presence` movement frames.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capabilities: Vec<String>,
    /// Optional reconnect resume hints allowing the server to skip unchanged
    /// static snapshots when the client already holds them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume: Option<JoinResumePayload>,
}

/// Optional reconnect resume metadata sent inside `JoinPayload`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct JoinResumePayload {
    #[serde(default, rename = "mapRev", skip_serializing_if = "Option::is_none")]
    pub map_rev: Option<u32>,
    #[serde(
        default,
        rename = "scopeVersion",
        skip_serializing_if = "Option::is_none"
    )]
    pub scope_version: Option<u64>,
}

/// Capability advertised in `JoinPayload.capabilities` for chunked
/// `roster-snapshot` initial/resync delivery.
pub const ROSTER_SNAPSHOT_CAPABILITY: &str = "roster-snapshot";
/// Maximum number of peers packed into one `roster-snapshot` frame.
pub const ROSTER_SNAPSHOT_CHUNK_SIZE: usize = 64;
/// Standard RFC 6455 Service Restart close code used during graceful drains.
pub const WS_CLOSE_RESTART: u16 = 1012;

/// S→C chunked peer roster snapshot emitted on join/resync for capable clients.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RosterSnapshotPayload {
    pub seq: u64,
    pub chunk: u32,
    #[serde(rename = "totalChunks")]
    pub total_chunks: u32,
    #[serde(default)]
    pub complete: bool,
    pub peers: Vec<PresencePayload>,
}

/// S→C graceful drain notice instructing clients to jitter reconnects.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct DrainingPayload {
    #[serde(rename = "reconnectMinMs")]
    pub reconnect_min_ms: u64,
    #[serde(rename = "reconnectMaxMs")]
    pub reconnect_max_ms: u64,
    #[serde(default)]
    pub reason: String,
}

/// Bidirectional application-level keepalive heartbeat payload.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct HbPayload {
    pub ts: u64,
    #[serde(default)]
    pub pong: bool,
}

/// Capability advertised in `JoinPayload.capabilities` for batched compact
/// walking poses (`pose-batch`).
pub const POSE_BATCH_CAPABILITY: &str = "pose-batch";
/// Capability advertised in `JoinPayload.capabilities` for binary batched
/// walking poses (WebSocket binary frame with opcode [`BIN_OPCODE_POSE_BATCH`]).
pub const POSE_BIN_CAPABILITY: &str = "pose-bin";
/// Capability advertised in `JoinPayload.capabilities` (S→C) and
/// `WelcomePayload.capabilities` (C→S) for raw-deflate JSON envelopes
/// (WebSocket binary frame with opcode [`BIN_OPCODE_DEFLATE_JSON`]).
pub const WS_DEFLATE_CAPABILITY: &str = "ws-deflate";
/// Binary WebSocket frame opcode for compact stateless `pose-batch` updates.
pub const BIN_OPCODE_POSE_BATCH: u8 = 0x01;
/// Binary WebSocket frame opcode for raw-deflate UTF-8 JSON frames.
pub const BIN_OPCODE_DEFLATE_JSON: u8 = 0x02;
/// Minimum serialized JSON frame size before `ws-deflate` is attempted.
pub const WS_DEFLATE_MIN_BYTES: usize = 256;
/// WebSocket close code sent when another tab or device replaces this session's
/// active avatar (RFC 6455 application range `4000..=4999`). Clients treat
/// this close as terminal and wait for explicit user takeover instead of
/// auto-reconnecting.
pub const WS_CLOSE_REPLACED: u16 = 4001;
/// Maximum pose entries allowed in a single binary `pose-batch` frame.
pub const MAX_POSE_BATCH_POSES: usize = 256;
/// 20-bit unsigned centipixel range (0.00..=10,485.75 px).
pub const POSE_BIN_MAX_COORD_CENTIPX: u32 = 0x000F_FFFF;

/// Write an unsigned LEB128 varint (at most 10 bytes for u64).
pub fn write_uleb128(out: &mut Vec<u8>, mut value: u64) {
    loop {
        let mut byte = (value & 0x7f) as u8;
        value >>= 7;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
}

/// Read an unsigned LEB128 varint; returns `None` on truncation, overflow, or
/// a non-minimal (overlong) encoding.
pub fn read_uleb128(buf: &[u8], pos: &mut usize) -> Option<u64> {
    let mut result = 0u64;
    let mut shift = 0u32;
    loop {
        let byte = *buf.get(*pos)?;
        *pos += 1;
        if shift == 63 && byte > 1 {
            return None;
        }
        result |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            if shift > 0 && byte == 0 {
                return None; // trailing zero makes the encoding non-minimal
            }
            return Some(result);
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
}

/// Pack one pose entry into `[uleb128 uid][6-byte packed centipx+flags]`.
/// Returns `false` if the alias is 0, direction is invalid, or coordinates
/// fall outside `[0, 10485.75]` px (caller falls back to JSON `pose-batch`).
pub fn encode_pose_entry_bin(out: &mut Vec<u8>, pose: &PoseDeltaPayload) -> bool {
    if pose.u == 0 || (pose.d != -1 && pose.d != 1) || !pose.x.is_finite() || !pose.y.is_finite() {
        return false;
    }
    if pose.x < 0.0 || pose.y < 0.0 {
        return false;
    }
    let rx = (pose.x * 100.0).round();
    let ry = (pose.y * 100.0).round();
    if rx > POSE_BIN_MAX_COORD_CENTIPX as f64 || ry > POSE_BIN_MAX_COORD_CENTIPX as f64 {
        return false;
    }
    let xi = rx as u32;
    let yi = ry as u32;
    write_uleb128(out, pose.u);
    let b0 = (xi & 0xff) as u8;
    let b1 = ((xi >> 8) & 0xff) as u8;
    let b2 = (((xi >> 16) & 0x0f) | ((yi & 0x0f) << 4)) as u8;
    let b3 = ((yi >> 4) & 0xff) as u8;
    let b4 = ((yi >> 12) & 0xff) as u8;
    let b5 = u8::from(pose.d == -1) | (u8::from(pose.r) << 1);
    out.extend_from_slice(&[b0, b1, b2, b3, b4, b5]);
    true
}

/// Write the `[opcode][uleb128 count]` pose-batch binary header.
pub fn write_pose_batch_bin_header(out: &mut Vec<u8>, count: usize) {
    out.push(BIN_OPCODE_POSE_BATCH);
    write_uleb128(out, count as u64);
}

/// Encode a `pose-batch` binary frame (`[0x01][uleb128 count][entries...]`).
/// Returns `None` if empty, over [`MAX_POSE_BATCH_POSES`], or any entry falls
/// outside the 20-bit centipixel range.
pub fn encode_pose_batch_bin(poses: &[PoseDeltaPayload]) -> Option<Vec<u8>> {
    if poses.is_empty() || poses.len() > MAX_POSE_BATCH_POSES {
        return None;
    }
    let mut out = Vec::with_capacity(2 + poses.len() * 7);
    write_pose_batch_bin_header(&mut out, poses.len());
    for pose in poses {
        if !encode_pose_entry_bin(&mut out, pose) {
            return None;
        }
    }
    Some(out)
}

/// Decode raw concatenated pose entries (the body after the binary header).
pub fn decode_pose_batch_entries(body: &[u8], count: usize) -> Option<Vec<PoseDeltaPayload>> {
    if count == 0 || count > MAX_POSE_BATCH_POSES {
        return None;
    }
    let mut pos = 0usize;
    let mut poses = Vec::with_capacity(count);
    for _ in 0..count {
        let u = read_uleb128(body, &mut pos)?;
        if u == 0 || pos + 6 > body.len() {
            return None;
        }
        let b0 = body[pos] as u32;
        let b1 = body[pos + 1] as u32;
        let b2 = body[pos + 2] as u32;
        let b3 = body[pos + 3] as u32;
        let b4 = body[pos + 4] as u32;
        let b5 = body[pos + 5];
        pos += 6;
        if b5 & 0xfc != 0 {
            return None;
        }
        let xi = b0 | (b1 << 8) | ((b2 & 0x0f) << 16);
        let yi = (b2 >> 4) | (b3 << 4) | (b4 << 12);
        let d = if b5 & 0x01 != 0 { -1 } else { 1 };
        let r = b5 & 0x02 != 0;
        poses.push(PoseDeltaPayload {
            u,
            x: xi as f64 / 100.0,
            y: yi as f64 / 100.0,
            d,
            r,
        });
    }
    if pos != body.len() {
        return None;
    }
    Some(poses)
}

/// Decode a `pose-batch` binary frame strictly (rejects wrong opcode,
/// non-zero reserved bits, invalid uid, trailing garbage, or over-cap count).
pub fn decode_pose_batch_bin(buf: &[u8]) -> Option<Vec<PoseDeltaPayload>> {
    if buf.first().copied() != Some(BIN_OPCODE_POSE_BATCH) {
        return None;
    }
    let mut pos = 1usize;
    let count = read_uleb128(buf, &mut pos)? as usize;
    decode_pose_batch_entries(&buf[pos..], count)
}

#[derive(Serialize)]
struct PoseBatchFrameRef<'a> {
    v: u8,
    t: FrameKind,
    poses: &'a [PoseDeltaPayload],
}

/// Stream a JSON `pose-batch` frame directly into bytes without `serde(flatten)`.
pub fn encode_pose_batch_json(poses: &[PoseDeltaPayload]) -> Vec<u8> {
    serde_json::to_vec(&PoseBatchFrameRef {
        v: VERSION,
        t: FrameKind::PoseBatch,
        poses,
    })
    .expect("pose batch serializes")
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct WelcomePayload {
    pub id: String,
    pub name: String,
    pub hue: String,
    #[serde(rename = "isAdmin")]
    pub is_admin: bool,
    /// Durable co-moderator role granted by a keeper (additive).
    #[serde(default, rename = "isModerator")]
    pub is_moderator: bool,
    /// Lowest-rank guest issued by a scoped guest pass (additive).
    #[serde(default, rename = "isGuest")]
    pub is_guest: bool,
    #[serde(rename = "mapRef")]
    pub map_ref: String,
    /// Layout v3 / Map Editor (additive, legacy peers may omit): active map
    /// id, revision and versioned fixtures URL for boot skew detection.
    #[serde(default, rename = "mapId")]
    pub map_id: Option<String>,
    #[serde(default, rename = "mapRev")]
    pub map_rev: Option<u32>,
    #[serde(default, rename = "fixturesRef")]
    pub fixtures_ref: Option<String>,
    pub claims: Vec<ClaimWire>,
    /// The participant's avatar model style (customizer); absent = default.
    #[serde(default)]
    pub style: String,
    /// This account's own claimed pod regionId, if any. Selected server-side
    /// by username so duplicate display names cannot claim each other's home.
    #[serde(default)]
    pub mine: Option<String>,
    /// Additive server-supported inbound protocol capabilities (e.g.
    /// [`WS_DEFLATE_CAPABILITY`]). Older clients ignore this field; older
    /// servers omit it so clients never send binary envelopes unannounced.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capabilities: Vec<String>,
}

/// S→C map revision update (Map Editor publish). All references are immutable
/// versioned URLs `/maps/{mapId}/{mapRev}/{office,fixtures}.json`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct MapUpdatePayload {
    #[serde(rename = "mapId")]
    pub map_id: String,
    #[serde(rename = "mapRev")]
    pub map_rev: u32,
    #[serde(rename = "mapRef")]
    pub map_ref: String,
    #[serde(rename = "fixturesRef")]
    pub fixtures_ref: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ClaimWire {
    #[serde(rename = "regionId")]
    pub region_id: String,
    pub owner: OwnerWire,
    /// Pod lock state persisted with the claim (additive, legacy=false).
    #[serde(default)]
    pub locked: bool,
    /// Durable handles currently admitted to a locked pod (RAM per
    /// lock episode; empty when unlocked/legacy).
    #[serde(default)]
    pub admitted: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct PodLockPayload {
    pub region: String,
    #[serde(default)]
    pub locked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct KnockPayload {
    pub region: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct KnockOutPayload {
    pub region: String,
    /// Requester's live participant id.
    pub from: String,
    /// Requester's durable account handle.
    pub username: String,
    pub name: String,
    pub hue: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct KnockResultPayload {
    pub region: String,
    pub accepted: bool,
    /// Owner display label (who admitted/declined).
    pub by: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct PodGuestPayload {
    pub region: String,
    /// Target participant's durable username.
    pub target: String,
    #[serde(default)]
    pub admitted: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodRugWire {
    pub pattern: String,
    pub theme: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodWallItemWire {
    pub id: String,
    pub object: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodTabletopItemWire {
    pub id: String,
    pub object: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    pub support: String,
    pub dx: f64,
    pub dy: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodGroundItemWire {
    pub id: String,
    pub object: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facing: Option<String>,
    pub x: f64,
    pub y: f64,
}

/// Room-relative center position override for a Home pod's default desk.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodPointWire {
    pub x: f64,
    pub y: f64,
}

fn default_pod_decor_v() -> u8 {
    1
}

/// Room-relative customization overlay for a single Home pod.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorDoc {
    #[serde(default = "default_pod_decor_v")]
    pub v: u8,
    #[serde(
        default,
        rename = "floorTheme",
        skip_serializing_if = "Option::is_none"
    )]
    pub floor_theme: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rug: Option<PodRugWire>,
    #[serde(
        default,
        rename = "baseChairAccent",
        skip_serializing_if = "Option::is_none"
    )]
    pub base_chair_accent: Option<String>,
    #[serde(
        default,
        rename = "basePlantVariant",
        skip_serializing_if = "Option::is_none"
    )]
    pub base_plant_variant: Option<String>,
    #[serde(default, rename = "hideBaseWallArt")]
    pub hide_base_wall_art: bool,
    #[serde(default, rename = "hideBasePlant")]
    pub hide_base_plant: bool,
    /// Additive Home pod chair mobility flag: mirrors the legacy base chair
    /// with a movable ground chair. Defaults to false and is omitted when
    /// false so older persisted docs stay byte-compatible for rollback.
    #[serde(default, rename = "hideBaseChair", skip_serializing_if = "is_false")]
    pub hide_base_chair: bool,
    /// Additive room-relative center position override for the pod's default
    /// desk. Omitted when unset so legacy persisted docs stay byte-compatible.
    #[serde(
        default,
        rename = "baseDeskPos",
        skip_serializing_if = "Option::is_none"
    )]
    pub base_desk_pos: Option<PodPointWire>,
    /// Additive cardinal facing override for the pod's default desk. Omitted
    /// when unset so legacy persisted docs stay byte-compatible.
    #[serde(
        default,
        rename = "baseDeskFacing",
        skip_serializing_if = "Option::is_none"
    )]
    pub base_desk_facing: Option<String>,
    /// Additive accent style override for the pod's default desk. Omitted
    /// when unset so legacy persisted docs stay byte-compatible.
    #[serde(
        default,
        rename = "baseDeskStyle",
        skip_serializing_if = "Option::is_none"
    )]
    pub base_desk_style: Option<String>,
    #[serde(
        default,
        rename = "hiddenBaseProps",
        skip_serializing_if = "Vec::is_empty"
    )]
    pub hidden_base_props: Vec<String>,
    #[serde(default)]
    pub wall: Vec<PodWallItemWire>,
    #[serde(default)]
    pub tabletop: Vec<PodTabletopItemWire>,
    #[serde(default)]
    pub ground: Vec<PodGroundItemWire>,
}

impl Default for PodDecorDoc {
    fn default() -> Self {
        Self {
            v: 1,
            floor_theme: None,
            rug: None,
            base_chair_accent: None,
            base_plant_variant: None,
            hide_base_wall_art: false,
            hide_base_plant: false,
            hide_base_chair: false,
            base_desk_pos: None,
            base_desk_facing: None,
            base_desk_style: None,
            hidden_base_props: Vec::new(),
            wall: Vec::new(),
            tabletop: Vec::new(),
            ground: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorSetPayload {
    pub region: String,
    #[serde(rename = "expectedRev")]
    pub expected_rev: u64,
    pub decor: PodDecorDoc,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorResetPayload {
    pub region: String,
    #[serde(
        default,
        rename = "expectedRev",
        skip_serializing_if = "Option::is_none"
    )]
    pub expected_rev: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorPayload {
    pub region: String,
    pub rev: u64,
    pub decor: Option<PodDecorDoc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorEntryWire {
    pub region: String,
    pub rev: u64,
    pub decor: PodDecorDoc,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct PodDecorSyncPayload {
    pub pods: Vec<PodDecorEntryWire>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct OwnerWire {
    pub name: String,
    pub hue: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct MovePayload {
    pub x: f64,
    pub y: f64,
    #[serde(default)]
    pub dir: String,
    /// The run cycle is a client-state flag that rides the move frames
    /// (run is carried on the wire, never inferred from
    /// network sampling) and is re-broadcast on presence.
    #[serde(default)]
    pub run: bool,
    /// Additive seat field: non-empty seat id = sitting on that seat
    /// (x/y remain the collision-free network/stand position); empty/omitted
    /// = standing (clears any seat). Server validates the seat id and nearby
    /// stand/seat anchor, then re-broadcasts it on presence.
    #[serde(default)]
    pub seat: String,
    /// Additive auto-travel fallback flag: explicit relocation to `x`/`y`
    /// when auto-walk cannot reach its target (blocked doorway or >10s route).
    /// Destination bounds/collision/locked-pod gates still apply server-side.
    #[serde(default, skip_serializing_if = "is_false")]
    pub warp: bool,
}

/// Borrowed zero-DOM representation of a validated `move` frame payload.
#[derive(Debug, Clone, PartialEq)]
pub struct MoveFast<'a> {
    pub x: f64,
    pub y: f64,
    pub dir: std::borrow::Cow<'a, str>,
    pub run: bool,
    pub seat: std::borrow::Cow<'a, str>,
    pub warp: bool,
}

/// Parsed inbound client frame with a zero-DOM fast path for `move`.
#[derive(Debug)]
pub enum FastInbound<'a> {
    Move(MoveFast<'a>),
    Frame(Frame),
}

fn default_wire_version() -> u8 {
    VERSION
}

#[derive(Deserialize)]
struct WireMoveFrame<'a> {
    #[serde(default = "default_wire_version")]
    v: u8,
    #[serde(borrow)]
    t: std::borrow::Cow<'a, str>,
    x: f64,
    y: f64,
    #[serde(default, borrow)]
    dir: std::borrow::Cow<'a, str>,
    #[serde(default)]
    run: bool,
    #[serde(default, borrow)]
    seat: std::borrow::Cow<'a, str>,
    #[serde(default)]
    warp: bool,
}

fn try_decode_move_fast(raw: &[u8]) -> Option<MoveFast<'_>> {
    if raw.len() > 256 || !raw.windows(6).any(|w| w == b"\"move\"") {
        return None;
    }
    let wm: WireMoveFrame<'_> = serde_json::from_slice(raw).ok()?;
    (wm.t == "move" && wm.v == VERSION).then_some(MoveFast {
        x: wm.x,
        y: wm.y,
        dir: wm.dir,
        run: wm.run,
        seat: wm.seat,
        warp: wm.warp,
    })
}

/// Additive availability state for presence. Legacy frames omit it
/// (default = online). DND suppresses recipient-side notification alerts
/// client-side while messages/unread still arrive.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum PresenceStatus {
    #[default]
    Online,
    Away,
    Busy,
    Dnd,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PresencePayload {
    pub id: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub dir: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub run: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub mic: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub share: bool,
    pub hue: String,
    /// The participant's avatar model style (customizer); absent = default.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub style: String,
    /// Durable account handle (matches GET /members); additive, empty on
    /// legacy frames and removal frames.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub username: String,
    /// Availability state; additive, absent on legacy frames (= online).
    #[serde(default, skip_serializing_if = "is_online_status")]
    pub status: PresenceStatus,
    /// Short free-form status line; trimmed/validated server-side (≤64 glyphs).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub status_text: String,
    /// True on the removal frame: the participant left / was kicked / banned —
    /// clients must drop the avatar and its participant record. Additive since
    /// v1 (present absent = normal broadcast).
    #[serde(default, skip_serializing_if = "is_false")]
    pub gone: bool,
    /// Server-muted mic/share sanction (additive, legacy=false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub muted: bool,
    /// Active timed communications timeout (additive, legacy=false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub timed_out: bool,
    /// Additive seat id while this Character is seated (empty = standing).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub seat: String,
    /// Guest-pass visitor badge (lowest rank; additive, legacy=false).
    #[serde(default, skip_serializing_if = "is_false")]
    pub guest: bool,
    /// Compact numeric participant alias used by `pose-batch` entries.
    /// Absent/0 on removal frames and legacy peers.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub uid: u64,
}

/// One walking pose in a batched `pose-batch` frame. Field names are short
/// because this is the per-tick crowd hot path: a numerical participant alias
/// replaces the 64-hex session id, and only movement state is repeated.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PoseDeltaPayload {
    /// Numeric participant alias from `PresencePayload.uid`.
    pub u: u64,
    pub x: f64,
    pub y: f64,
    /// Facing: -1 = left, 1 = right.
    pub d: i8,
    #[serde(default, skip_serializing_if = "is_false")]
    pub r: bool,
}

/// Batched movement frame: one array per recipient per server tick.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PoseBatchPayload {
    pub poses: Vec<PoseDeltaPayload>,
}

fn is_false(v: &bool) -> bool {
    !*v
}

fn is_online_status(status: &PresenceStatus) -> bool {
    *status == PresenceStatus::Online
}

impl Default for PresencePayload {
    fn default() -> Self {
        PresencePayload {
            id: String::new(),
            name: String::new(),
            x: 0.0,
            y: 0.0,
            dir: String::new(),
            run: false,
            mic: false,
            share: false,
            hue: String::new(),
            style: String::new(),
            username: String::new(),
            status: PresenceStatus::Online,
            status_text: String::new(),
            gone: false,
            muted: false,
            timed_out: false,
            seat: String::new(),
            guest: false,
            uid: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ScopePayload {
    #[serde(default)]
    pub region: Option<String>,
    pub joined: Vec<String>,
    pub left: Vec<String>,
    pub version: u64,
    /// Full snapshot: `joined` is the complete member list and
    /// the client REPLACES its scope instead of applying deltas. Absent on
    /// regular diff frames.
    #[serde(default)]
    pub full: bool,
    /// Listen-only stage mode: this participant subscribes only;
    /// no two-way microphone mesh membership.
    #[serde(default)]
    pub listen_only: bool,
    /// Voice role: "active" | "speaker" | "listener".
    #[serde(default)]
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct TeardownPayload {
    pub drop: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ChatKind {
    Everyone,
    Nearby,
    Region,
}

/// Image attachment metadata. Bytes are uploaded via POST /attachments
/// (authenticated, bounded); chat notes reference the opaque id and readers
/// fetch GET /attachments/{id}.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct AttachmentWire {
    pub id: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatPayload {
    pub kind: ChatKind,
    pub text: String,
    /// Client-generated stable message id (UUID-like, ≤64 bytes); echoed in
    /// `ChatOutPayload`/`ChatAckPayload` and reused on retries for dedupe.
    /// Absent on legacy frames (additive; server routes them without ack).
    #[serde(default)]
    pub id: String,
    /// Optional uploaded image id (POST /attachments); empty = text only.
    /// Supported on Messages (DM/Group DM) and ephemeral Here sessions.
    #[serde(default)]
    pub attachment: String,
    /// Optional parent message id for quote-replies.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reply_to: String,
}

/// S→C chat: server-stamped with the sender's display data, stable id and
/// wall-clock epoch-ms timestamp for ordering/metadata display.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatOutPayload {
    pub kind: ChatKind,
    pub text: String,
    pub name: String,
    pub hue: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ts: u64,
    /// Durable author handle (additive; enables accurate own-message
    /// actions on reloaded history when display names collide).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub username: String,
    /// Wall-clock epoch-ms of the last edit (0/absent = never edited).
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub edited_ts: u64,
    /// Aggregated reactions for the requester (count + whether they
    /// reacted with this emoji); absent/empty when none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<ChatReactionWire>,
    /// Attached image metadata when the note carries an image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<AttachmentWire>,
    /// Optional parent message id for quote-replies.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reply_to: String,
    /// Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatReactionWire {
    pub emoji: String,
    #[serde(default)]
    pub count: u32,
    #[serde(default)]
    pub mine: bool,
}

/// C→S edit of an own live chat message.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatEditPayload {
    pub id: String,
    pub text: String,
}

/// S→C broadcast edit notice for a live chat or DM message (sent to the
/// channel/thread audience, including the author's session so they converge).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatEditOutPayload {
    pub kind: ChatKind,
    #[serde(default)]
    pub room: String,
    pub id: String,
    pub text: String,
    pub edited_ts: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

/// C→S deletion of an own live chat message.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatDeletePayload {
    pub id: String,
}

/// S→C broadcast deletion notice for a live chat or DM message.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatDeleteOutPayload {
    pub kind: ChatKind,
    #[serde(default)]
    pub room: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

/// C→S toggle of an allowed emoji reaction on a chat or DM note.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ReactionPayload {
    pub target: String,
    pub emoji: String,
    #[serde(default)]
    pub add: bool,
}

/// S→C reaction toggle broadcast: `count` is the authoritative post-change
/// total for `(target, emoji)` and `from` identifies the reacting session so
/// each client can update its own `mine` flag.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ReactionOutPayload {
    pub target: String,
    pub emoji: String,
    pub add: bool,
    pub from: String,
    pub name: String,
    pub hue: String,
    pub count: u32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

/// Fixed quick-reaction palette validated identically by server/client.
pub const REACTION_EMOJIS: &[&str] = &["👍", "❤️", "😂", "🎉", "👀"];

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct WhisperPayload {
    /// Single-whisper addressee (participant id or durable username); ignored
    /// when `targets` is non-empty (group DM mode).
    pub target: String,
    pub text: String,
    /// Client-generated stable message id (see `ChatPayload:id`).
    #[serde(default)]
    pub id: String,
    /// Explicit multi-recipient targets (≤ `LIMITS.dmGroupMax`); empty
    /// keeps the legacy single-recipient path.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub targets: Vec<String>,
    /// Client-generated thread id for group whispers (non-empty ≤64B).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group_id: String,
    /// Optional parent message id for quote-replies.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reply_to: String,
    /// Optional uploaded image attachment id (POST /attachments).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub attachment: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct WhisperOutPayload {
    pub from: String,
    pub name: String,
    pub hue: String,
    pub text: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ts: u64,
    /// Thread id present only on group whispers.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group_id: String,
    /// Deduplicated durable handles of all group members (sender +
    /// recipients) so any member can render/reply without server state.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<String>,
    /// Durable sender handle (authoritative own-message match).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub username: String,
    /// Canonical thread key (`dm:<u1>:<u2>` or `group:<group_id>`).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
    /// Optional parent message id for quote-replies.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reply_to: String,
    /// Last-edit wall-clock epoch-ms (0/absent = never edited).
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub edited_ts: u64,
    /// Aggregated reactions (empty when none).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<ChatReactionWire>,
    /// Attached image metadata when present.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<AttachmentWire>,
}

/// Summary row for the user's `Messages` inbox (1:1 or Group DM).
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct DmThreadWire {
    pub thread_key: String,
    #[serde(default)]
    pub is_group: bool,
    #[serde(default)]
    pub members: Vec<String>,
    #[serde(default)]
    pub last_text: String,
    #[serde(default)]
    pub last_who: String,
    #[serde(default)]
    pub last_username: String,
    #[serde(default)]
    pub last_hue: String,
    #[serde(default)]
    pub last_ts: u64,
    #[serde(default)]
    pub last_has_attachment: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct DmThreadsRequestPayload {}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct DmThreadsPayload {
    pub threads: Vec<DmThreadWire>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct DmHistoryRequestPayload {
    pub thread_key: String,
    #[serde(default)]
    pub before_ts: u64,
    #[serde(default)]
    pub before_seq: u64,
    #[serde(default)]
    pub limit: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct DmHistoryPagePayload {
    pub thread_key: String,
    #[serde(default)]
    pub members: Vec<String>,
    pub items: Vec<ChatOutPayload>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_before_ts: u64,
    #[serde(default)]
    pub next_before_seq: u64,
}

/// Ephemeral C→S typing status inside Here (`region`/`nearby`) or DM.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct TypingPayload {
    pub scope: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
    #[serde(default)]
    pub typing: bool,
}

/// Ephemeral S→C typing status broadcast.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct TypingOutPayload {
    pub from: String,
    #[serde(default)]
    pub username: String,
    pub name: String,
    pub hue: String,
    pub scope: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
    #[serde(default)]
    pub typing: bool,
}

/// S→C acknowledgement for a chat or whisper frame: correlates the client's
/// stable id, carries the authoritative server timestamp and flags whispers
/// queued for offline delivery. Failures arrive as `ErrorPayload { id }`.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatAckPayload {
    pub id: String,
    pub ts: u64,
    /// True when a whisper was queued in the recipient's RAM inbox (delivered
    /// on their next join), false for immediate chat/online-whisper delivery.
    /// For group whispers: true when at least one recipient copy was
    /// queued offline (retries reuse the original ack).
    #[serde(default)]
    pub offline: bool,
}

/// C→S request for a bounded chat history page. Only Everyone and
/// Region (the sender's current Region) are retained; Nearby/Whispers never.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct HistoryRequestPayload {
    pub channel: ChatKind,
    /// Region id (ignored/empty for Everyone; must match the sender's region).
    #[serde(default)]
    pub room: String,
    /// Exclusive ordering cursor from a prior page (`next_before_*`); 0 = newest.
    #[serde(default)]
    pub before_ts: u64,
    #[serde(default)]
    pub before_seq: u64,
    /// Requested page size (0 = server default; clamped to the max).
    #[serde(default)]
    pub limit: u32,
}

/// S→C bounded history page, ascending oldest→newest. `next_before_*` is the
/// opaque cursor for the next older page; sent at join time (recent page)
/// and in response to a History request.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct HistoryPagePayload {
    pub channel: ChatKind,
    #[serde(default)]
    pub room: String,
    pub items: Vec<ChatOutPayload>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_before_ts: u64,
    #[serde(default)]
    pub next_before_seq: u64,
}

/// C→S search over retained history for an accessible DM thread.
/// `Everyone` is no longer used (`world_chat_disabled`).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatSearchPayload {
    pub channel: ChatKind,
    /// Region id for Region searches; empty = sender's current Region.
    #[serde(default)]
    pub room: String,
    pub query: String,
    /// Requested hit count (0 = server default; clamped to max).
    #[serde(default)]
    pub limit: u32,
    /// Canonical DM thread key when searching a `Messages` thread.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

/// S→C retained-history search results, newest first (each hit is a full
/// `ChatOutPayload` with edited/reaction/attachment metadata populated).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ChatSearchResultsPayload {
    pub channel: ChatKind,
    #[serde(default)]
    pub room: String,
    /// Echo of the trimmed query that produced these results.
    pub query: String,
    pub items: Vec<ChatOutPayload>,
    /// True when more retained matches exist beyond the returned limit.
    #[serde(default)]
    pub truncated: bool,
    /// Canonical DM thread key when results belong to `Messages`.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub thread_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PokePayload {
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct PokeOutPayload {
    pub from: String,
    pub name: String,
    pub hue: String,
}

/// C→S media toggle: the wire's presence carries mic/share, but nothing
/// told the server what they are. This frame updates the participant row
/// (rides the next presence push, your mic/share state must be
/// visible to peers).
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct MediaStatePayload {
    pub mic: bool,
    pub share: bool,
}

/// C→S presence status update: availability + short status text.
/// The server trims/validates the text (≤64 glyphs, no control characters),
/// stores both on the participant row and they ride the next `presence` push.
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct StatusPayload {
    #[serde(default)]
    pub status: PresenceStatus,
    #[serde(default)]
    pub text: String,
}

/// Listen-only stage action (C→S `stage` frame).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum StageAction {
    /// A listener asks to join the speaker queue.
    Raise,
    /// A listener withdraws their queued request.
    Cancel,
    /// A speaker leaves the stage (next queued listener is promoted).
    Yield,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct StageActionPayload {
    pub action: StageAction,
}

/// S→C authorititative listen-only stage snapshot for the recipient's Region.
/// Sent when a stage forms/ends, on any speaker/queue change, and to members
/// entering an active stage.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct StagePayload {
    pub region: String,
    /// True while the Region is in listen-only stage mode (>10 occupants in a
    /// large-room all-hands area).
    #[serde(default)]
    pub active: bool,
    /// Current stage speaker session ids, ordered.
    #[serde(default)]
    pub speakers: Vec<String>,
    /// Listener session ids waiting for a speaker slot, FIFO order.
    #[serde(default)]
    pub queue: Vec<String>,
    /// Maximum concurrent stage speakers (policy constant).
    #[serde(default)]
    pub max_speakers: u32,
}

/// Request-to-present actions (C→S `share-request` frame).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ShareRequestAction {
    /// Ask the active presenter(s) in my voice scope for permission to share.
    Request,
    /// Withdraw my pending request before a presenter answers.
    Cancel,
    /// A current presenter approves `target` (requester session id).
    Approve,
    /// A current presenter declines `target` (requester session id).
    Deny,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ShareRequestPayload {
    pub action: ShareRequestAction,
    /// Pending requester session id (required for approve/deny; ignored for
    /// request/cancel).
    #[serde(default)]
    pub target: String,
}

/// Server share-request events: `prompt`/`closed` go to active
/// presenters, `approved`/`denied` go to the requester, `ended` goes to a
/// presenter whose share was stopped by staff.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ShareEventKind {
    Prompt,
    Closed,
    Approved,
    Denied,
    /// Option B hand-over: the requester started sharing with their grant,
    /// so the previous presenter must stop its capture and release the stage.
    HandedOver,
    /// Staff ended the recipient's active share; `name`/`hue` carry the actor.
    Ended,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ShareEventPayload {
    pub kind: ShareEventKind,
    /// Requester's participant id.
    pub requester: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub hue: String,
}

/// S→C short-lived, role-scoped SFU grant (mirrors a LiveKit access
/// token claim set). `canPublishSources` is strictly microphone + screen
/// share/audio — webcam camera video is permanently excluded.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct SfuGrantPayload {
    /// Unique grant id (revocation/bookkeeping correlation; never a secret).
    #[serde(rename = "grantId")]
    pub grant_id: String,
    /// Logical voice scope id (`region:<regionId>`).
    #[serde(rename = "scopeId")]
    pub scope_id: String,
    /// `(space_id, scope_id)` LiveKit room name.
    pub room: String,
    /// Unique LiveKit participant identity bound to this grant.
    pub identity: String,
    /// WebSocket URL of the self-hosted LiveKit Server sidecar.
    pub url: String,
    /// Signed LiveKit JWT, short-lived; never logged.
    #[serde(rename = "accessToken")]
    pub access_token: String,
    /// Unix epoch seconds when the JWT expires.
    #[serde(rename = "expiresAt")]
    pub expires_at: i64,
    #[serde(rename = "canPublish")]
    pub can_publish: bool,
    #[serde(rename = "canSubscribe")]
    pub can_subscribe: bool,
    /// Explicit publish allow-list (`microphone`, `screen_share`,
    /// `screen_share_audio`; never `camera`).
    #[serde(rename = "canPublishSources")]
    pub can_publish_sources: Vec<String>,
}

/// C→S avatar customization: the participant's chosen model style + hue.
/// The server validates shape (style: non-empty, ≤32 chars, a-z0-9-_; hue
/// as `hsl(h,55%,45%)` with h ∈ 0..=360) and broadcasts them on presence.
/// The model set itself is a client rendering capability — unknown keys
/// fall back client-side, so the server never needs the registry.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct AvatarPayload {
    pub style: String,
    pub hue: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ClaimPayload {
    pub region: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ClaimsPayload {
    pub list: Vec<ClaimWire>,
    /// Recipient's own claimed pod regionId (personalized per frame), if any.
    #[serde(default)]
    pub mine: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RelayPayload {
    /// Pinned by the relay at forward: the sender's participant id. The C→S
    /// frame names only the target; the receiver keys its peer connection by
    /// the sender. NOTE: this is a COORDINATED-UPGRADE
    /// field, not additive — the new client's single-dial flow requires it
    /// (an old server relays without `from`, and the answer/ICE then have
    /// no sender to key by). Client and server ship in the same binary, so
    /// deploy them together.
    #[serde(default)]
    pub from: String,
    pub target: String,
    #[serde(default)]
    pub sdp: String,
    #[serde(default)]
    pub candidate: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ModPayload {
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct BanWire {
    /// Durable account identity for moderation actions (Unban target).
    pub username: String,
    /// Mutable display label snapshot at ban time.
    pub name: String,
    pub hue: String,
    #[serde(rename = "bannedAt")]
    pub banned_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct BansPayload {
    pub rows: Vec<BanWire>,
}

/// C→S request for the staff ban ledger (empty payload).
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct BansRequestPayload {}

/// Durable co-moderator role actions (C→S `role`, keeper only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum RoleAction {
    Grant,
    Revoke,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RolePayload {
    pub action: RoleAction,
    /// Target account's durable username (never a display label).
    pub target: String,
}

/// One co-moderator roster row (S→C `roles`).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RoleWire {
    pub username: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub hue: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RolesPayload {
    pub rows: Vec<RoleWire>,
}

/// Moderation sanction/lift actions (C→S `mod-action`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ModerationAction {
    /// Server-mute mic/share for an account (staff only).
    Mute,
    Unmute,
    /// Timed communications suspension (staff only).
    Timeout,
    Untimeout,
    /// Stop an online presenter's active screen share without muting them
    /// (staff only; audited moderation action).
    EndShare,
    /// Pod owner or staff removes/blocks a member from one claimed pod.
    RoomTimeout,
    /// Lift an active room timeout early.
    RoomClear,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct ModActionPayload {
    pub action: ModerationAction,
    /// Target account's durable username.
    pub target: String,
    /// Seconds for Timeout/RoomTimeout (validated 1..=MODERATION_TIMEOUT_MAX).
    #[serde(default)]
    pub duration_s: u64,
    /// Claimed pod Region id for RoomTimeout/RoomClear.
    #[serde(default)]
    pub region: String,
}

/// One active room timeout in the recipient's own moderation state.
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct RoomTimeoutWire {
    pub region: String,
    #[serde(rename = "timeoutMs")]
    pub timeout_ms: u64,
}

/// Authoritative restrictions for the recipient (S→C `moderation`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct ModerationPayload {
    #[serde(default)]
    pub muted: bool,
    /// Remaining global timeout in ms (0 = none).
    #[serde(default, rename = "timeoutMs")]
    pub timeout_ms: u64,
    /// Active room-scoped blocks (region + remaining ms).
    #[serde(default, rename = "roomTimeouts")]
    pub room_timeouts: Vec<RoomTimeoutWire>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, JsonSchema)]
pub struct ErrorPayload {
    pub code: String,
    pub message: String,
    /// Correlates chat/whisper rejections with the optimistic pending note's
    /// stable id; omitted on unrelated errors.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
pub struct WireFixture {
    pub samples: Vec<serde_json::Value>,
}

/// Additional cross-layer limits shared by server, client and tests.
pub use limits::DEFAULT_STYLE;

pub mod limits {
    pub const USERNAME_MIN: usize = 3;
    pub const USERNAME_MAX: usize = 15;
    pub const PASSWORD_MIN: usize = 8;
    pub const PASSWORD_MAX: usize = 128;
    pub const EMAIL_MAX: usize = 254;
    pub const NAME_MAX_GLYPHS: usize = 15;
    pub const CHAT_TEXT_MAX: usize = 512;
    pub const STATUS_TEXT_MAX: usize = 64;
    pub const POD_KNOCK_RADIUS: u64 = 64;
    /// Per-pod decoration bounds shared by Rust Space validation and client UI.
    pub const POD_DECOR_MAX_GROUND: usize = 12;
    pub const POD_DECOR_MAX_WALL: usize = 8;
    pub const POD_DECOR_MAX_TABLETOP: usize = 10;
    pub const POD_DECOR_MAX_DESK_ITEMS: usize = 6;
    pub const POD_DECOR_MAX_SIDE_ITEMS: usize = 2;
    pub const POD_DECOR_MAX_BYTES: usize = 8192;
    pub const POD_DECOR_ID_MAX: usize = 40;
    pub const POD_DECOR_WINDOW_MS: u64 = 10_000;
    pub const POD_DECOR_RATE: usize = 15;
    /// Maximum non-self recipients in one group whisper.
    pub const DM_GROUP_MAX: usize = 8;
    /// Boundary image size cap (bytes), accepted max decoded edge (px),
    /// rendered client max edge (px), and retained-history search bounds.
    pub const ATTACHMENT_MAX_BYTES: usize = 1024 * 1024;
    pub const ATTACHMENT_MAX_EDGE: u32 = 4096;
    pub const ATTACHMENT_CLIENT_MAX_EDGE: u32 = 1280;
    pub const SEARCH_QUERY_MAX: usize = 64;
    pub const SEARCH_RESULTS_MAX: usize = 30;
    /// Ephemeral RAM attachment TTL (1 h), typing throttle, reply id cap.
    pub const EPHEMERAL_ATTACHMENT_TTL_MS: u64 = 3_600_000;
    pub const TYPING_THROTTLE_MS: u64 = 3_000;
    pub const REPLY_TO_MAX: usize = 64;
    /// Bounded multi-presenter stage + pending permission requests.
    pub const PRESENTER_MAX: usize = 1;
    pub const SHARE_REQUEST_MAX: usize = 16;
    pub const SHARE_GRANT_TTL_MS: u64 = 120_000;
    /// Moderation: timeout duration bounds + active restriction row cap.
    pub const MODERATION_TIMEOUT_MIN_S: u64 = 1;
    pub const MODERATION_TIMEOUT_MAX_S: u64 = 86_400;
    pub const MODERATION_MAX_ROWS: usize = 1024;
    pub const DEFAULT_STYLE: &str = "megaman-x";
}

/// Machine-readable error codes shared between HTTP JSON and WS error frames.
///
/// Every runtime error code emitted by the server (WS `error` frames and HTTP
/// JSON responses) is listed here. The companion catalog in
/// `server/src/messages.rs` defines the `ERR_*`/`MSG_*` constants and static
/// validation/error copy used by handlers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WireErrorCode {
    InviteInvalid,
    BadUsername,
    BadPassword,
    BadName,
    BadEmail,
    UsernameTaken,
    EmailTaken,
    EmailNotVerified,
    EmailDeliveryDisabled,
    VerificationTokenInvalid,
    SignupFailed,
    BadCredentials,
    Banned,
    AuthRequired,
    NoAccount,
    TooManyAttempts,
    Unavailable,
    SpaceFull,
    InvalidMove,
    RateLimited,
    Forbidden,
    OutboxOverflow,
    UnknownVersion,
    WorldChatDisabled,
    AlreadyAllowed,
    AlreadyPresenting,
    AttachmentInvalid,
    AttachmentNotFound,
    AttachmentStorageFull,
    AttachmentTooLarge,
    AttachmentUnavailable,
    BadAllowedRegions,
    BadDuration,
    BadExpiry,
    BadFrame,
    BadJson,
    BadKind,
    BadLabel,
    BadMaxUses,
    BadSpec,
    BadTarget,
    BadTargetKind,
    BeyondHorizon,
    BookingConflict,
    BookingInPast,
    ClaimLimit,
    ClaimNotInside,
    ClaimOwned,
    ForgotPasswordDisabled,
    GroupTooLarge,
    GuestPassInvalid,
    InvalidSeat,
    MapNotFound,
    MapRevisionNotFound,
    Muted,
    NoOffer,
    NoOneNearby,
    NoPresenter,
    NotFound,
    NotInRegion,
    NotInScope,
    NotInStage,
    NotNearPod,
    NotOnOpenFloor,
    OwnerOffline,
    PodEvicted,
    PodGuestLimit,
    PodLocked,
    PodNotOwned,
    PodUnlocked,
    PodDecorInvalid,
    PodDecorConflict,
    PodDecorOccupied,
    PresenterLimit,
    PresenterTaken,
    ReactionLimit,
    ResetTokenInvalid,
    RevisionOverflow,
    RoomTimeout,
    ShareRequestFull,
    SpecTooLarge,
    StageQueueFull,
    TimedOut,
    TooLong,
    Undeliverable,
    UnknownSession,
    UnknownTarget,
    JoinRequired,
}

impl WireErrorCode {
    pub const ALL: &'static [Self] = &[
        Self::InviteInvalid,
        Self::BadUsername,
        Self::BadPassword,
        Self::BadName,
        Self::BadEmail,
        Self::UsernameTaken,
        Self::EmailTaken,
        Self::EmailNotVerified,
        Self::EmailDeliveryDisabled,
        Self::VerificationTokenInvalid,
        Self::SignupFailed,
        Self::BadCredentials,
        Self::Banned,
        Self::AuthRequired,
        Self::NoAccount,
        Self::TooManyAttempts,
        Self::Unavailable,
        Self::SpaceFull,
        Self::InvalidMove,
        Self::RateLimited,
        Self::Forbidden,
        Self::OutboxOverflow,
        Self::UnknownVersion,
        Self::WorldChatDisabled,
        Self::AlreadyAllowed,
        Self::AlreadyPresenting,
        Self::AttachmentInvalid,
        Self::AttachmentNotFound,
        Self::AttachmentStorageFull,
        Self::AttachmentTooLarge,
        Self::AttachmentUnavailable,
        Self::BadAllowedRegions,
        Self::BadDuration,
        Self::BadExpiry,
        Self::BadFrame,
        Self::BadJson,
        Self::BadKind,
        Self::BadLabel,
        Self::BadMaxUses,
        Self::BadSpec,
        Self::BadTarget,
        Self::BadTargetKind,
        Self::BeyondHorizon,
        Self::BookingConflict,
        Self::BookingInPast,
        Self::ClaimLimit,
        Self::ClaimNotInside,
        Self::ClaimOwned,
        Self::ForgotPasswordDisabled,
        Self::GroupTooLarge,
        Self::GuestPassInvalid,
        Self::InvalidSeat,
        Self::MapNotFound,
        Self::MapRevisionNotFound,
        Self::Muted,
        Self::NoOffer,
        Self::NoOneNearby,
        Self::NoPresenter,
        Self::NotFound,
        Self::NotInRegion,
        Self::NotInScope,
        Self::NotInStage,
        Self::NotNearPod,
        Self::NotOnOpenFloor,
        Self::OwnerOffline,
        Self::PodEvicted,
        Self::PodGuestLimit,
        Self::PodLocked,
        Self::PodNotOwned,
        Self::PodUnlocked,
        Self::PodDecorInvalid,
        Self::PodDecorConflict,
        Self::PodDecorOccupied,
        Self::PresenterLimit,
        Self::PresenterTaken,
        Self::ReactionLimit,
        Self::ResetTokenInvalid,
        Self::RevisionOverflow,
        Self::RoomTimeout,
        Self::ShareRequestFull,
        Self::SpecTooLarge,
        Self::StageQueueFull,
        Self::TimedOut,
        Self::TooLong,
        Self::Undeliverable,
        Self::UnknownSession,
        Self::UnknownTarget,
        Self::JoinRequired,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InviteInvalid => "invite_invalid",
            Self::BadUsername => "bad_username",
            Self::BadPassword => "bad_password",
            Self::BadName => "bad_name",
            Self::BadEmail => "bad_email",
            Self::UsernameTaken => "username_taken",
            Self::EmailTaken => "email_taken",
            Self::EmailNotVerified => "email_not_verified",
            Self::EmailDeliveryDisabled => "email_delivery_disabled",
            Self::VerificationTokenInvalid => "verification_token_invalid",
            Self::SignupFailed => "signup_failed",
            Self::BadCredentials => "bad_credentials",
            Self::Banned => "banned",
            Self::AuthRequired => "auth_required",
            Self::NoAccount => "no_account",
            Self::TooManyAttempts => "too_many_attempts",
            Self::Unavailable => "unavailable",
            Self::SpaceFull => "space_full",
            Self::InvalidMove => "invalid_move",
            Self::RateLimited => "rate_limited",
            Self::Forbidden => "forbidden",
            Self::OutboxOverflow => "outbox_overflow",
            Self::UnknownVersion => "unknown_version",
            Self::WorldChatDisabled => "world_chat_disabled",
            Self::AlreadyAllowed => "already_allowed",
            Self::AlreadyPresenting => "already_presenting",
            Self::AttachmentInvalid => "attachment_invalid",
            Self::AttachmentNotFound => "attachment_not_found",
            Self::AttachmentStorageFull => "attachment_storage_full",
            Self::AttachmentTooLarge => "attachment_too_large",
            Self::AttachmentUnavailable => "attachment_unavailable",
            Self::BadAllowedRegions => "bad_allowed_regions",
            Self::BadDuration => "bad_duration",
            Self::BadExpiry => "bad_expiry",
            Self::BadFrame => "bad_frame",
            Self::BadJson => "bad_json",
            Self::BadKind => "bad_kind",
            Self::BadLabel => "bad_label",
            Self::BadMaxUses => "bad_max_uses",
            Self::BadSpec => "bad_spec",
            Self::BadTarget => "bad_target",
            Self::BadTargetKind => "bad_target_kind",
            Self::BeyondHorizon => "beyond_horizon",
            Self::BookingConflict => "booking_conflict",
            Self::BookingInPast => "booking_in_past",
            Self::ClaimLimit => "claim_limit",
            Self::ClaimNotInside => "claim_not_inside",
            Self::ClaimOwned => "claim_owned",
            Self::ForgotPasswordDisabled => "forgot_password_disabled",
            Self::GroupTooLarge => "group_too_large",
            Self::GuestPassInvalid => "guest_pass_invalid",
            Self::InvalidSeat => "invalid_seat",
            Self::MapNotFound => "map_not_found",
            Self::MapRevisionNotFound => "map_revision_not_found",
            Self::Muted => "muted",
            Self::NoOffer => "no_offer",
            Self::NoOneNearby => "no_one_nearby",
            Self::NoPresenter => "no_presenter",
            Self::NotFound => "not_found",
            Self::NotInRegion => "not_in_region",
            Self::NotInScope => "not_in_scope",
            Self::NotInStage => "not_in_stage",
            Self::NotNearPod => "not_near_pod",
            Self::NotOnOpenFloor => "not_on_open_floor",
            Self::OwnerOffline => "owner_offline",
            Self::PodEvicted => "pod_evicted",
            Self::PodGuestLimit => "pod_guest_limit",
            Self::PodLocked => "pod_locked",
            Self::PodNotOwned => "pod_not_owned",
            Self::PodUnlocked => "pod_unlocked",
            Self::PodDecorInvalid => "pod_decor_invalid",
            Self::PodDecorConflict => "pod_decor_conflict",
            Self::PodDecorOccupied => "pod_decor_occupied",
            Self::PresenterLimit => "presenter_limit",
            Self::PresenterTaken => "presenter_taken",
            Self::ReactionLimit => "reaction_limit",
            Self::ResetTokenInvalid => "reset_token_invalid",
            Self::RevisionOverflow => "revision_overflow",
            Self::RoomTimeout => "room_timeout",
            Self::ShareRequestFull => "share_request_full",
            Self::SpecTooLarge => "spec_too_large",
            Self::StageQueueFull => "stage_queue_full",
            Self::TimedOut => "timed_out",
            Self::TooLong => "too_long",
            Self::Undeliverable => "undeliverable",
            Self::UnknownSession => "unknown_session",
            Self::UnknownTarget => "unknown_target",
            Self::JoinRequired => "join_required",
        }
    }
}

/// Shape of one frame kind in the generated contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    ClientToServer,
    ServerToClient,
    Bidirectional,
}

pub struct FrameSpec {
    pub kind: FrameKind,
    pub direction: Direction,
    /// TypeScript payload type used in the incoming `ServerFrame` / `Frame`
    /// union (for bidirectional frames, always the S→C payload type).
    pub ts_payload: &'static str,
    /// Every payload shape accepted by the bidirectional fixture validator
    /// (for bidirectional frames: `[S→C, C→S]` or `[shared]`).
    pub valid_shapes: &'static [&'static str],
}

impl FrameSpec {
    /// S→C payload type name if the server can send this frame kind.
    pub const fn server_payload(&self) -> Option<&'static str> {
        match self.direction {
            Direction::ServerToClient | Direction::Bidirectional => Some(self.ts_payload),
            Direction::ClientToServer => None,
        }
    }

    /// C→S payload type name if the client can send this frame kind.
    pub const fn client_payload(&self) -> Option<&'static str> {
        match self.direction {
            Direction::ClientToServer => Some(self.valid_shapes[0]),
            Direction::Bidirectional => Some(self.valid_shapes[self.valid_shapes.len() - 1]),
            Direction::ServerToClient => None,
        }
    }
}

pub const FRAME_SPECS: &[FrameSpec] = &[
    FrameSpec {
        kind: FrameKind::Join,
        direction: Direction::ClientToServer,
        ts_payload: "JoinPayload",
        valid_shapes: &["JoinPayload"],
    },
    FrameSpec {
        kind: FrameKind::Welcome,
        direction: Direction::ServerToClient,
        ts_payload: "WelcomePayload",
        valid_shapes: &["WelcomePayload"],
    },
    FrameSpec {
        kind: FrameKind::MapUpdate,
        direction: Direction::ServerToClient,
        ts_payload: "MapUpdatePayload",
        valid_shapes: &["MapUpdatePayload"],
    },
    FrameSpec {
        kind: FrameKind::Move,
        direction: Direction::ClientToServer,
        ts_payload: "MovePayload",
        valid_shapes: &["MovePayload"],
    },
    FrameSpec {
        kind: FrameKind::Presence,
        direction: Direction::ServerToClient,
        ts_payload: "PresencePayload",
        valid_shapes: &["PresencePayload"],
    },
    FrameSpec {
        kind: FrameKind::PoseBatch,
        direction: Direction::ServerToClient,
        ts_payload: "PoseBatchPayload",
        valid_shapes: &["PoseBatchPayload"],
    },
    FrameSpec {
        kind: FrameKind::Scope,
        direction: Direction::ServerToClient,
        ts_payload: "ScopePayload",
        valid_shapes: &["ScopePayload"],
    },
    FrameSpec {
        kind: FrameKind::ConvoTeardown,
        direction: Direction::ServerToClient,
        ts_payload: "TeardownPayload",
        valid_shapes: &["TeardownPayload"],
    },
    FrameSpec {
        kind: FrameKind::Chat,
        direction: Direction::Bidirectional,
        ts_payload: "ChatOutPayload",
        valid_shapes: &["ChatOutPayload", "ChatPayload"],
    },
    FrameSpec {
        kind: FrameKind::Whisper,
        direction: Direction::Bidirectional,
        ts_payload: "WhisperOutPayload",
        valid_shapes: &["WhisperOutPayload", "WhisperPayload"],
    },
    FrameSpec {
        kind: FrameKind::ChatAck,
        direction: Direction::ServerToClient,
        ts_payload: "ChatAckPayload",
        valid_shapes: &["ChatAckPayload"],
    },
    FrameSpec {
        kind: FrameKind::ChatEdit,
        direction: Direction::Bidirectional,
        ts_payload: "ChatEditOutPayload",
        valid_shapes: &["ChatEditOutPayload", "ChatEditPayload"],
    },
    FrameSpec {
        kind: FrameKind::ChatDelete,
        direction: Direction::Bidirectional,
        ts_payload: "ChatDeleteOutPayload",
        valid_shapes: &["ChatDeleteOutPayload", "ChatDeletePayload"],
    },
    FrameSpec {
        kind: FrameKind::Reaction,
        direction: Direction::Bidirectional,
        ts_payload: "ReactionOutPayload",
        valid_shapes: &["ReactionOutPayload", "ReactionPayload"],
    },
    FrameSpec {
        kind: FrameKind::ChatSearch,
        direction: Direction::ClientToServer,
        ts_payload: "ChatSearchPayload",
        valid_shapes: &["ChatSearchPayload"],
    },
    FrameSpec {
        kind: FrameKind::ChatSearchResults,
        direction: Direction::ServerToClient,
        ts_payload: "ChatSearchResultsPayload",
        valid_shapes: &["ChatSearchResultsPayload"],
    },
    FrameSpec {
        kind: FrameKind::History,
        direction: Direction::ClientToServer,
        ts_payload: "HistoryRequestPayload",
        valid_shapes: &["HistoryRequestPayload"],
    },
    FrameSpec {
        kind: FrameKind::HistoryPage,
        direction: Direction::ServerToClient,
        ts_payload: "HistoryPagePayload",
        valid_shapes: &["HistoryPagePayload"],
    },
    FrameSpec {
        kind: FrameKind::DmThreads,
        direction: Direction::Bidirectional,
        ts_payload: "DmThreadsPayload",
        valid_shapes: &["DmThreadsPayload", "DmThreadsRequestPayload"],
    },
    FrameSpec {
        kind: FrameKind::DmHistory,
        direction: Direction::ClientToServer,
        ts_payload: "DmHistoryRequestPayload",
        valid_shapes: &["DmHistoryRequestPayload"],
    },
    FrameSpec {
        kind: FrameKind::DmHistoryPage,
        direction: Direction::ServerToClient,
        ts_payload: "DmHistoryPagePayload",
        valid_shapes: &["DmHistoryPagePayload"],
    },
    FrameSpec {
        kind: FrameKind::Typing,
        direction: Direction::Bidirectional,
        ts_payload: "TypingOutPayload",
        valid_shapes: &["TypingOutPayload", "TypingPayload"],
    },
    FrameSpec {
        kind: FrameKind::Poke,
        direction: Direction::Bidirectional,
        ts_payload: "PokeOutPayload",
        valid_shapes: &["PokeOutPayload", "PokePayload"],
    },
    FrameSpec {
        kind: FrameKind::Claim,
        direction: Direction::ClientToServer,
        ts_payload: "ClaimPayload",
        valid_shapes: &["ClaimPayload"],
    },
    FrameSpec {
        kind: FrameKind::Release,
        direction: Direction::ClientToServer,
        ts_payload: "ClaimPayload",
        valid_shapes: &["ClaimPayload"],
    },
    FrameSpec {
        kind: FrameKind::Claims,
        direction: Direction::ServerToClient,
        ts_payload: "ClaimsPayload",
        valid_shapes: &["ClaimsPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodLock,
        direction: Direction::ClientToServer,
        ts_payload: "PodLockPayload",
        valid_shapes: &["PodLockPayload"],
    },
    FrameSpec {
        kind: FrameKind::Knock,
        direction: Direction::ClientToServer,
        ts_payload: "KnockPayload",
        valid_shapes: &["KnockPayload"],
    },
    FrameSpec {
        kind: FrameKind::KnockOut,
        direction: Direction::ServerToClient,
        ts_payload: "KnockOutPayload",
        valid_shapes: &["KnockOutPayload"],
    },
    FrameSpec {
        kind: FrameKind::KnockResult,
        direction: Direction::ServerToClient,
        ts_payload: "KnockResultPayload",
        valid_shapes: &["KnockResultPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodGuest,
        direction: Direction::ClientToServer,
        ts_payload: "PodGuestPayload",
        valid_shapes: &["PodGuestPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodDecorSet,
        direction: Direction::ClientToServer,
        ts_payload: "PodDecorSetPayload",
        valid_shapes: &["PodDecorSetPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodDecorReset,
        direction: Direction::ClientToServer,
        ts_payload: "PodDecorResetPayload",
        valid_shapes: &["PodDecorResetPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodDecor,
        direction: Direction::ServerToClient,
        ts_payload: "PodDecorPayload",
        valid_shapes: &["PodDecorPayload"],
    },
    FrameSpec {
        kind: FrameKind::PodDecorSync,
        direction: Direction::ServerToClient,
        ts_payload: "PodDecorSyncPayload",
        valid_shapes: &["PodDecorSyncPayload"],
    },
    FrameSpec {
        kind: FrameKind::Offer,
        direction: Direction::Bidirectional,
        ts_payload: "RelayPayload",
        valid_shapes: &["RelayPayload"],
    },
    FrameSpec {
        kind: FrameKind::Answer,
        direction: Direction::Bidirectional,
        ts_payload: "RelayPayload",
        valid_shapes: &["RelayPayload"],
    },
    FrameSpec {
        kind: FrameKind::Ice,
        direction: Direction::Bidirectional,
        ts_payload: "RelayPayload",
        valid_shapes: &["RelayPayload"],
    },
    FrameSpec {
        kind: FrameKind::MediaState,
        direction: Direction::ClientToServer,
        ts_payload: "MediaStatePayload",
        valid_shapes: &["MediaStatePayload"],
    },
    FrameSpec {
        kind: FrameKind::Status,
        direction: Direction::ClientToServer,
        ts_payload: "StatusPayload",
        valid_shapes: &["StatusPayload"],
    },
    FrameSpec {
        kind: FrameKind::Stage,
        direction: Direction::Bidirectional,
        ts_payload: "StagePayload",
        valid_shapes: &["StagePayload", "StageActionPayload"],
    },
    FrameSpec {
        kind: FrameKind::ShareRequest,
        direction: Direction::ClientToServer,
        ts_payload: "ShareRequestPayload",
        valid_shapes: &["ShareRequestPayload"],
    },
    FrameSpec {
        kind: FrameKind::ShareEvent,
        direction: Direction::ServerToClient,
        ts_payload: "ShareEventPayload",
        valid_shapes: &["ShareEventPayload"],
    },
    FrameSpec {
        kind: FrameKind::Avatar,
        direction: Direction::ClientToServer,
        ts_payload: "AvatarPayload",
        valid_shapes: &["AvatarPayload"],
    },
    FrameSpec {
        kind: FrameKind::Kick,
        direction: Direction::ClientToServer,
        ts_payload: "ModPayload",
        valid_shapes: &["ModPayload"],
    },
    FrameSpec {
        kind: FrameKind::Ban,
        direction: Direction::ClientToServer,
        ts_payload: "ModPayload",
        valid_shapes: &["ModPayload"],
    },
    FrameSpec {
        kind: FrameKind::Unban,
        direction: Direction::ClientToServer,
        ts_payload: "ModPayload",
        valid_shapes: &["ModPayload"],
    },
    FrameSpec {
        kind: FrameKind::Bans,
        direction: Direction::Bidirectional,
        ts_payload: "BansPayload",
        valid_shapes: &["BansPayload", "BansRequestPayload"],
    },
    FrameSpec {
        kind: FrameKind::Role,
        direction: Direction::ClientToServer,
        ts_payload: "RolePayload",
        valid_shapes: &["RolePayload"],
    },
    FrameSpec {
        kind: FrameKind::Roles,
        direction: Direction::ServerToClient,
        ts_payload: "RolesPayload",
        valid_shapes: &["RolesPayload"],
    },
    FrameSpec {
        kind: FrameKind::ModAction,
        direction: Direction::ClientToServer,
        ts_payload: "ModActionPayload",
        valid_shapes: &["ModActionPayload"],
    },
    FrameSpec {
        kind: FrameKind::Moderation,
        direction: Direction::ServerToClient,
        ts_payload: "ModerationPayload",
        valid_shapes: &["ModerationPayload"],
    },
    FrameSpec {
        kind: FrameKind::SfuGrant,
        direction: Direction::ServerToClient,
        ts_payload: "SfuGrantPayload",
        valid_shapes: &["SfuGrantPayload"],
    },
    FrameSpec {
        kind: FrameKind::RosterSnapshot,
        direction: Direction::ServerToClient,
        ts_payload: "RosterSnapshotPayload",
        valid_shapes: &["RosterSnapshotPayload"],
    },
    FrameSpec {
        kind: FrameKind::Draining,
        direction: Direction::ServerToClient,
        ts_payload: "DrainingPayload",
        valid_shapes: &["DrainingPayload"],
    },
    FrameSpec {
        kind: FrameKind::Hb,
        direction: Direction::Bidirectional,
        ts_payload: "HbPayload",
        valid_shapes: &["HbPayload"],
    },
    FrameSpec {
        kind: FrameKind::Error,
        direction: Direction::ServerToClient,
        ts_payload: "ErrorPayload",
        valid_shapes: &["ErrorPayload"],
    },
];

impl FrameKind {
    pub const ALL: &'static [Self] = &[
        Self::Join,
        Self::Welcome,
        Self::MapUpdate,
        Self::Move,
        Self::Presence,
        Self::PoseBatch,
        Self::Scope,
        Self::ConvoTeardown,
        Self::Chat,
        Self::Whisper,
        Self::ChatAck,
        Self::ChatEdit,
        Self::ChatDelete,
        Self::Reaction,
        Self::ChatSearch,
        Self::ChatSearchResults,
        Self::History,
        Self::HistoryPage,
        Self::DmThreads,
        Self::DmHistory,
        Self::DmHistoryPage,
        Self::Typing,
        Self::Poke,
        Self::Claim,
        Self::Release,
        Self::Claims,
        Self::PodLock,
        Self::Knock,
        Self::KnockOut,
        Self::KnockResult,
        Self::PodGuest,
        Self::PodDecorSet,
        Self::PodDecorReset,
        Self::PodDecor,
        Self::PodDecorSync,
        Self::Offer,
        Self::Answer,
        Self::Ice,
        Self::MediaState,
        Self::Status,
        Self::Stage,
        Self::ShareRequest,
        Self::ShareEvent,
        Self::Avatar,
        Self::Kick,
        Self::Ban,
        Self::Unban,
        Self::Bans,
        Self::Role,
        Self::Roles,
        Self::ModAction,
        Self::Moderation,
        Self::SfuGrant,
        Self::RosterSnapshot,
        Self::Draining,
        Self::Hb,
        Self::Error,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Join => "join",
            Self::Welcome => "welcome",
            Self::MapUpdate => "map-update",
            Self::Move => "move",
            Self::Presence => "presence",
            Self::PoseBatch => "pose-batch",
            Self::Scope => "scope",
            Self::ConvoTeardown => "convo-teardown",
            Self::Chat => "chat",
            Self::Whisper => "whisper",
            Self::ChatAck => "chat-ack",
            Self::ChatEdit => "chat-edit",
            Self::ChatDelete => "chat-delete",
            Self::Reaction => "reaction",
            Self::ChatSearch => "chat-search",
            Self::ChatSearchResults => "chat-search-results",
            Self::History => "history",
            Self::HistoryPage => "history-page",
            Self::DmThreads => "dm-threads",
            Self::DmHistory => "dm-history",
            Self::DmHistoryPage => "dm-history-page",
            Self::Typing => "typing",
            Self::Poke => "poke",
            Self::Claim => "claim",
            Self::Release => "release",
            Self::Claims => "claims",
            Self::PodLock => "pod-lock",
            Self::Knock => "knock",
            Self::KnockOut => "knock-out",
            Self::KnockResult => "knock-result",
            Self::PodGuest => "pod-guest",
            Self::PodDecorSet => "pod-decor-set",
            Self::PodDecorReset => "pod-decor-reset",
            Self::PodDecor => "pod-decor",
            Self::PodDecorSync => "pod-decor-sync",
            Self::Offer => "offer",
            Self::Answer => "answer",
            Self::Ice => "ice",
            Self::MediaState => "media-state",
            Self::Status => "status",
            Self::Stage => "stage",
            Self::ShareRequest => "share-request",
            Self::ShareEvent => "share-event",
            Self::Avatar => "avatar",
            Self::Kick => "kick",
            Self::Ban => "ban",
            Self::Unban => "unban",
            Self::Bans => "bans",
            Self::Role => "role",
            Self::Roles => "roles",
            Self::ModAction => "mod-action",
            Self::Moderation => "moderation",
            Self::SfuGrant => "sfu-grant",
            Self::RosterSnapshot => "roster-snapshot",
            Self::Draining => "draining",
            Self::Hb => "hb",
            Self::Error => "error",
        }
    }
}

/// Golden fixture frames generated from the typed contract. Emitter writes
/// this list to `server/tests/wire-fixtures.json`; both sides parse it.
pub fn golden_fixtures() -> WireFixture {
    fn sample<T: Serialize>(kind: FrameKind, payload: &T) -> serde_json::Value {
        serde_json::from_str(&Frame::json(kind, payload)).expect("sample serializes")
    }
    let samples = vec![
        sample(
            FrameKind::Join,
            &JoinPayload {
                x: 1200.0,
                y: 466.0,
                dir: "right".into(),
                capabilities: vec![POSE_BATCH_CAPABILITY.into()],
                resume: None,
            },
        ),
        sample(
            FrameKind::Welcome,
            &WelcomePayload {
                id: "p_1".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                is_admin: false,
                is_moderator: false,
                is_guest: false,
                map_ref: MAP_REF.into(),
                map_id: Some("default".into()),
                map_rev: Some(1),
                fixtures_ref: Some("/maps/default/1/fixtures.json".into()),
                claims: vec![],
                style: "megaman-x".into(),
                mine: None,
                capabilities: vec![],
            },
        ),
        sample(
            FrameKind::MapUpdate,
            &MapUpdatePayload {
                map_id: "default".into(),
                map_rev: 2,
                map_ref: "/maps/default/2/office.json".into(),
                fixtures_ref: "/maps/default/2/fixtures.json".into(),
            },
        ),
        sample(
            FrameKind::Move,
            &MovePayload {
                x: 1205.0,
                y: 468.0,
                dir: "right".into(),
                run: false,
                seat: String::new(),
                warp: false,
            },
        ),
        sample(
            FrameKind::Move,
            &MovePayload {
                x: 540.0,
                y: 218.0,
                dir: "right".into(),
                run: false,
                seat: "large1_chair_n1-seat".into(),
                warp: false,
            },
        ),
        sample(
            FrameKind::Presence,
            &PresencePayload {
                id: "p_1".into(),
                name: "Maya".into(),
                x: 705.0,
                y: 867.0,
                dir: "left".into(),
                run: false,
                mic: true,
                share: false,
                hue: "hsl(30,55%,45%)".into(),
                style: "megaman-x".into(),
                username: "maya".into(),
                status: PresenceStatus::Busy,
                status_text: "Deep work".into(),
                gone: false,
                muted: false,
                timed_out: false,
                seat: String::new(),
                guest: false,
                uid: 1,
            },
        ),
        sample(
            FrameKind::PoseBatch,
            &PoseBatchPayload {
                poses: vec![
                    PoseDeltaPayload {
                        u: 1,
                        x: 705.25,
                        y: 867.0,
                        d: -1,
                        r: false,
                    },
                    PoseDeltaPayload {
                        u: 2,
                        x: 540.5,
                        y: 218.75,
                        d: 1,
                        r: true,
                    },
                ],
            },
        ),
        sample(
            FrameKind::Presence,
            &PresencePayload {
                id: "p_2".into(),
                name: "Lee".into(),
                x: 540.0,
                y: 218.0,
                dir: "right".into(),
                run: false,
                mic: false,
                share: false,
                hue: "hsl(140,55%,45%)".into(),
                style: "megaman-x".into(),
                username: "lee".into(),
                status: PresenceStatus::Online,
                status_text: String::new(),
                gone: false,
                muted: false,
                timed_out: false,
                seat: "large1_chair_n1-seat".into(),
                guest: false,
                uid: 2,
            },
        ),
        sample(
            FrameKind::Presence,
            &PresencePayload {
                gone: true,
                ..PresencePayload::default()
            },
        ),
        sample(
            FrameKind::Scope,
            &ScopePayload {
                region: Some("pod3".into()),
                joined: vec!["p_2".into()],
                left: vec![],
                version: 4,
                full: false,
                listen_only: false,
                role: "active".into(),
            },
        ),
        sample(
            FrameKind::ConvoTeardown,
            &TeardownPayload {
                drop: vec!["p_2".into()],
            },
        ),
        sample(
            FrameKind::Chat,
            &ChatPayload {
                kind: ChatKind::Nearby,
                text: "hello".into(),
                id: "m_1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
        sample(
            FrameKind::Chat,
            &ChatPayload {
                kind: ChatKind::Region,
                text: "look at this".into(),
                id: "m_2".into(),
                attachment: "a_0123456789abcdef0123456789abcdef".into(),
                reply_to: "m_1".into(),
            },
        ),
        sample(
            FrameKind::Chat,
            &ChatOutPayload {
                kind: ChatKind::Everyone,
                text: "hello".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                id: "m_1".into(),
                ts: 1_700_000_000_000,
                username: "maya".into(),
                edited_ts: 0,
                reactions: vec![],
                attachment: Some(AttachmentWire {
                    id: "a_0123456789abcdef0123456789abcdef".into(),
                    mime: "image/png".into(),
                    width: 640,
                    height: 480,
                }),
                reply_to: String::new(),
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::Whisper,
            &WhisperPayload {
                target: "p_2".into(),
                text: "hi".into(),
                id: "w_1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
        sample(
            FrameKind::Whisper,
            &WhisperOutPayload {
                from: "p_2".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                text: "hi".into(),
                id: "w_1".into(),
                ts: 1_700_000_000_000,
                group_id: String::new(),
                members: vec![],
                username: "maya".into(),
                thread_key: "dm:bob:maya".into(),
                reply_to: String::new(),
                edited_ts: 0,
                reactions: vec![],
                attachment: None,
            },
        ),
        sample(
            FrameKind::Whisper,
            &WhisperPayload {
                target: String::new(),
                text: "hi team".into(),
                id: "gw_1".into(),
                targets: vec!["maya".into(), "bob".into()],
                group_id: "g_1".into(),
                reply_to: "w_1".into(),
                attachment: String::new(),
            },
        ),
        sample(
            FrameKind::Whisper,
            &WhisperOutPayload {
                from: "p_1".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                text: "hi team".into(),
                id: "gw_1".into(),
                ts: 1_700_000_000_001,
                group_id: "g_1".into(),
                members: vec!["alice".into(), "maya".into(), "bob".into()],
                username: "maya".into(),
                thread_key: "group:g_1".into(),
                reply_to: "w_1".into(),
                edited_ts: 0,
                reactions: vec![],
                attachment: None,
            },
        ),
        sample(
            FrameKind::ChatAck,
            &ChatAckPayload {
                id: "m_1".into(),
                ts: 1_700_000_000_000,
                offline: false,
            },
        ),
        sample(
            FrameKind::ChatAck,
            &ChatAckPayload {
                id: "w_2".into(),
                ts: 1_700_000_000_001,
                offline: true,
            },
        ),
        sample(
            FrameKind::ChatEdit,
            &ChatEditPayload {
                id: "m_1".into(),
                text: "hello edited".into(),
            },
        ),
        sample(
            FrameKind::ChatEdit,
            &ChatEditOutPayload {
                kind: ChatKind::Region,
                room: "pod3".into(),
                id: "m_1".into(),
                text: "hello edited".into(),
                edited_ts: 1_700_000_011_000,
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::ChatDelete,
            &ChatDeletePayload { id: "m_1".into() },
        ),
        sample(
            FrameKind::ChatDelete,
            &ChatDeleteOutPayload {
                kind: ChatKind::Region,
                room: "pod3".into(),
                id: "m_1".into(),
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::Reaction,
            &ReactionPayload {
                target: "m_1".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
        sample(
            FrameKind::Reaction,
            &ReactionOutPayload {
                target: "m_1".into(),
                emoji: "👍".into(),
                add: true,
                from: "p_2".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                count: 2,
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::History,
            &HistoryRequestPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                before_ts: 0,
                before_seq: 0,
                limit: 20,
            },
        ),
        sample(
            FrameKind::ChatSearch,
            &ChatSearchPayload {
                channel: ChatKind::Region,
                room: "pod3".into(),
                query: "hello".into(),
                limit: 20,
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::ChatSearchResults,
            &ChatSearchResultsPayload {
                channel: ChatKind::Region,
                room: "pod3".into(),
                query: "hello".into(),
                items: vec![ChatOutPayload {
                    kind: ChatKind::Region,
                    text: "hello".into(),
                    name: "Maya".into(),
                    hue: "hsl(30,55%,45%)".into(),
                    id: "m_1".into(),
                    ts: 62345,
                    username: "maya".into(),
                    edited_ts: 72345,
                    reactions: vec![],
                    attachment: None,
                    reply_to: String::new(),
                    thread_key: String::new(),
                }],
                truncated: false,
                thread_key: String::new(),
            },
        ),
        sample(
            FrameKind::HistoryPage,
            &HistoryPagePayload {
                channel: ChatKind::Region,
                room: "pod3".into(),
                items: vec![ChatOutPayload {
                    kind: ChatKind::Region,
                    text: "hello".into(),
                    name: "Maya".into(),
                    hue: "hsl(30,55%,45%)".into(),
                    id: "m_1".into(),
                    ts: 68432,
                    username: "maya".into(),
                    edited_ts: 74328,
                    reactions: vec![ChatReactionWire {
                        emoji: "👍".into(),
                        count: 673,
                        mine: true,
                    }],
                    attachment: Some(AttachmentWire {
                        id: "a_0123456789abcdef0123456789abcd".into(),
                        mime: "image/png".into(),
                        width: 624,
                        height: 928,
                    }),
                    reply_to: String::new(),
                    thread_key: String::new(),
                }],
                has_more: true,
                next_before_ts: 54168,
                next_before_seq: 549,
            },
        ),
        sample(FrameKind::DmThreads, &DmThreadsRequestPayload {}),
        sample(
            FrameKind::DmThreads,
            &DmThreadsPayload {
                threads: vec![DmThreadWire {
                    thread_key: "dm:bob:maya".into(),
                    is_group: false,
                    members: vec!["bob".into(), "maya".into()],
                    last_text: "hi".into(),
                    last_who: "Maya".into(),
                    last_username: "maya".into(),
                    last_hue: "hsl(30,55%,45%)".into(),
                    last_ts: 1_700_000_000_000,
                    last_has_attachment: false,
                }],
            },
        ),
        sample(
            FrameKind::DmHistory,
            &DmHistoryRequestPayload {
                thread_key: "dm:bob:maya".into(),
                before_ts: 0,
                before_seq: 0,
                limit: 20,
            },
        ),
        sample(
            FrameKind::DmHistoryPage,
            &DmHistoryPagePayload {
                thread_key: "dm:bob:maya".into(),
                members: vec!["bob".into(), "maya".into()],
                items: vec![],
                has_more: false,
                next_before_ts: 0,
                next_before_seq: 0,
            },
        ),
        sample(
            FrameKind::Typing,
            &TypingPayload {
                scope: "region".into(),
                thread_key: String::new(),
                typing: true,
            },
        ),
        sample(
            FrameKind::Typing,
            &TypingOutPayload {
                from: "p_1".into(),
                username: "maya".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
                scope: "dm".into(),
                thread_key: "dm:bob:maya".into(),
                typing: true,
            },
        ),
        sample(
            FrameKind::Poke,
            &PokePayload {
                target: "p_2".into(),
            },
        ),
        sample(
            FrameKind::Poke,
            &PokeOutPayload {
                from: "p_2".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
            },
        ),
        sample(
            FrameKind::Claim,
            &ClaimPayload {
                region: "pod3".into(),
            },
        ),
        sample(
            FrameKind::Release,
            &ClaimPayload {
                region: "pod3".into(),
            },
        ),
        sample(
            FrameKind::Claims,
            &ClaimsPayload {
                list: vec![ClaimWire {
                    region_id: "pod3".into(),
                    owner: OwnerWire {
                        name: "Maya".into(),
                        hue: "hsl(30,55%,45%)".into(),
                    },
                    locked: true,
                    admitted: vec!["bob".into()],
                }],
                mine: Some("pod3".into()),
            },
        ),
        sample(
            FrameKind::PodLock,
            &PodLockPayload {
                region: "pod3".into(),
                locked: true,
            },
        ),
        sample(
            FrameKind::Knock,
            &KnockPayload {
                region: "pod3".into(),
            },
        ),
        sample(
            FrameKind::KnockOut,
            &KnockOutPayload {
                region: "pod3".into(),
                from: "p_2".into(),
                username: "bob".into(),
                name: "Bob".into(),
                hue: "hsl(30,55%,45%)".into(),
            },
        ),
        sample(
            FrameKind::KnockResult,
            &KnockResultPayload {
                region: "pod3".into(),
                accepted: true,
                by: "Maya".into(),
            },
        ),
        sample(
            FrameKind::PodGuest,
            &PodGuestPayload {
                region: "pod3".into(),
                target: "bob".into(),
                admitted: true,
            },
        ),
        sample(
            FrameKind::Offer,
            &RelayPayload {
                from: "p_1".into(),
                target: "p_2".into(),
                sdp: "v=0 ...".into(),
                candidate: String::new(),
            },
        ),
        sample(
            FrameKind::Answer,
            &RelayPayload {
                from: "p_1".into(),
                target: "p_2".into(),
                sdp: "v=0 ...".into(),
                candidate: String::new(),
            },
        ),
        sample(
            FrameKind::Ice,
            &RelayPayload {
                from: "p_1".into(),
                target: "p_2".into(),
                sdp: String::new(),
                candidate: "candidate:1 ...".into(),
            },
        ),
        sample(
            FrameKind::MediaState,
            &MediaStatePayload {
                mic: true,
                share: false,
            },
        ),
        sample(
            FrameKind::Status,
            &StatusPayload {
                status: PresenceStatus::Dnd,
                text: "Heads down".into(),
            },
        ),
        sample(
            FrameKind::Stage,
            &StageActionPayload {
                action: StageAction::Raise,
            },
        ),
        sample(
            FrameKind::Stage,
            &StagePayload {
                region: "large1".into(),
                active: true,
                speakers: vec!["p_1".into(), "p_2".into(), "p_3".into()],
                queue: vec!["p_4".into(), "p_5".into()],
                max_speakers: 3,
            },
        ),
        sample(
            FrameKind::ShareRequest,
            &ShareRequestPayload {
                action: ShareRequestAction::Request,
                target: String::new(),
            },
        ),
        sample(
            FrameKind::ShareRequest,
            &ShareRequestPayload {
                action: ShareRequestAction::Approve,
                target: "p_2".into(),
            },
        ),
        sample(
            FrameKind::ShareEvent,
            &ShareEventPayload {
                kind: ShareEventKind::Prompt,
                requester: "p_2".into(),
                name: "Maya".into(),
                hue: "hsl(30,55%,45%)".into(),
            },
        ),
        sample(
            FrameKind::ShareEvent,
            &ShareEventPayload {
                kind: ShareEventKind::Approved,
                requester: "p_2".into(),
                name: String::new(),
                hue: String::new(),
            },
        ),
        sample(
            FrameKind::Avatar,
            &AvatarPayload {
                style: "zero".into(),
                hue: "hsl(30,55%,45%)".into(),
            },
        ),
        sample(
            FrameKind::Kick,
            &ModPayload {
                target: "p_2".into(),
            },
        ),
        sample(
            FrameKind::Ban,
            &ModPayload {
                target: "p_2".into(),
            },
        ),
        sample(
            FrameKind::Unban,
            &ModPayload {
                target: "Alice".into(),
            },
        ),
        sample(
            FrameKind::Bans,
            &BansPayload {
                rows: vec![BanWire {
                    username: "alice".into(),
                    name: "Alice".into(),
                    hue: "hsl(30,55%,45%)".into(),
                    banned_at: 1700000000,
                }],
            },
        ),
        sample(
            FrameKind::Role,
            &RolePayload {
                action: RoleAction::Grant,
                target: "maya".into(),
            },
        ),
        sample(
            FrameKind::Roles,
            &RolesPayload {
                rows: vec![RoleWire {
                    username: "maya".into(),
                    name: "Maya".into(),
                    hue: "hsl(30,55%,45%)".into(),
                }],
            },
        ),
        sample(
            FrameKind::ModAction,
            &ModActionPayload {
                action: ModerationAction::Timeout,
                target: "maya".into(),
                duration_s: 300,
                region: String::new(),
            },
        ),
        sample(
            FrameKind::ModAction,
            &ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "maya".into(),
                duration_s: 300,
                region: "pod3".into(),
            },
        ),
        sample(
            FrameKind::Moderation,
            &ModerationPayload {
                muted: false,
                timeout_ms: 120_045,
                room_timeouts: vec![RoomTimeoutWire {
                    region: "pod3".into(),
                    timeout_ms: 300_005,
                }],
            },
        ),
        sample(
            FrameKind::SfuGrant,
            &SfuGrantPayload {
                grant_id: "grant_1".into(),
                scope_id: "region:large1".into(),
                room: "voffice-v1:region:large1".into(),
                identity: "p_1#abcd1234".into(),
                url: "wss://sfu.example.test".into(),
                access_token: "eyJhbGciOiJIUzI1NiJ9.payload.sig".into(),
                expires_at: 1_700_000_300,
                can_publish: true,
                can_subscribe: true,
                can_publish_sources: vec![
                    "microphone".into(),
                    "screen_share".into(),
                    "screen_share_audio".into(),
                ],
            },
        ),
        sample(
            FrameKind::PodDecorSet,
            &PodDecorSetPayload {
                region: "pod1".into(),
                expected_rev: 0,
                decor: PodDecorDoc {
                    v: 1,
                    floor_theme: Some("sage".into()),
                    rug: Some(PodRugWire {
                        pattern: "border".into(),
                        theme: "coral".into(),
                        x: 24.0,
                        y: 68.0,
                        w: 96.0,
                        h: 64.0,
                    }),
                    base_chair_accent: Some("coral".into()),
                    base_plant_variant: Some("snake:celadon".into()),
                    hide_base_wall_art: false,
                    hide_base_plant: false,
                    hide_base_chair: false,
                    base_desk_pos: None,
                    base_desk_facing: None,
                    base_desk_style: None,
                    hidden_base_props: Vec::new(),
                    wall: vec![PodWallItemWire {
                        id: "w1".into(),
                        object: "framed_print".into(),
                        variant: Some("botanical".into()),
                        x: 20.0,
                        y: 8.0,
                    }],
                    tabletop: vec![PodTabletopItemWire {
                        id: "t1".into(),
                        object: "mug".into(),
                        variant: Some("sage".into()),
                        support: "pod1_desk".into(),
                        dx: -16.0,
                        dy: 2.0,
                    }],
                    ground: vec![PodGroundItemWire {
                        id: "g1".into(),
                        object: "floor_lamp".into(),
                        variant: Some("linen".into()),
                        accent: None,
                        facing: None,
                        x: 124.0,
                        y: 88.0,
                    }],
                },
            },
        ),
        sample(
            FrameKind::PodDecorReset,
            &PodDecorResetPayload {
                region: "pod1".into(),
                expected_rev: Some(1),
            },
        ),
        sample(
            FrameKind::PodDecor,
            &PodDecorPayload {
                region: "pod1".into(),
                rev: 1,
                decor: Some(PodDecorDoc::default()),
            },
        ),
        sample(
            FrameKind::PodDecorSync,
            &PodDecorSyncPayload {
                pods: vec![PodDecorEntryWire {
                    region: "pod1".into(),
                    rev: 1,
                    decor: PodDecorDoc::default(),
                }],
            },
        ),
        sample(
            FrameKind::RosterSnapshot,
            &RosterSnapshotPayload {
                seq: 1,
                chunk: 0,
                total_chunks: 1,
                complete: true,
                peers: vec![PresencePayload {
                    id: "p_2".into(),
                    name: "Lee".into(),
                    x: 540.0,
                    y: 218.0,
                    dir: "right".into(),
                    hue: "hsl(140,55%,45%)".into(),
                    uid: 2,
                    ..PresencePayload::default()
                }],
            },
        ),
        sample(
            FrameKind::Draining,
            &DrainingPayload {
                reconnect_min_ms: 500,
                reconnect_max_ms: 5000,
                reason: "restart".into(),
            },
        ),
        sample(
            FrameKind::Hb,
            &HbPayload {
                ts: 1_700_000_000_000,
                pong: false,
            },
        ),
        sample(
            FrameKind::Hb,
            &HbPayload {
                ts: 1_700_000_000_000,
                pong: true,
            },
        ),
        sample(
            FrameKind::Error,
            &ErrorPayload {
                code: "forbidden".into(),
                message: "not an admin".into(),
                id: String::new(),
            },
        ),
        sample(
            FrameKind::PodDecorSet,
            &PodDecorSetPayload {
                region: "pod1".into(),
                expected_rev: 0,
                decor: PodDecorDoc {
                    v: 1,
                    floor_theme: Some("sage".into()),
                    rug: Some(PodRugWire {
                        pattern: "border".into(),
                        theme: "coral".into(),
                        x: 24.0,
                        y: 68.0,
                        w: 96.0,
                        h: 64.0,
                    }),
                    base_chair_accent: Some("coral".into()),
                    base_plant_variant: Some("snake:celadon".into()),
                    hide_base_wall_art: false,
                    hide_base_plant: false,
                    hide_base_chair: false,
                    base_desk_pos: None,
                    base_desk_facing: None,
                    base_desk_style: None,
                    hidden_base_props: Vec::new(),
                    wall: vec![PodWallItemWire {
                        id: "w1".into(),
                        object: "framed_print".into(),
                        variant: Some("botanical".into()),
                        x: 20.0,
                        y: 8.0,
                    }],
                    tabletop: vec![PodTabletopItemWire {
                        id: "t1".into(),
                        object: "mug".into(),
                        variant: Some("sage".into()),
                        support: "pod1_desk".into(),
                        dx: -16.0,
                        dy: 2.0,
                    }],
                    ground: vec![PodGroundItemWire {
                        id: "g1".into(),
                        object: "floor_lamp".into(),
                        variant: Some("linen".into()),
                        accent: None,
                        facing: None,
                        x: 124.0,
                        y: 88.0,
                    }],
                },
            },
        ),
        sample(
            FrameKind::PodDecorReset,
            &PodDecorResetPayload {
                region: "pod1".into(),
                expected_rev: Some(1),
            },
        ),
        sample(
            FrameKind::PodDecor,
            &PodDecorPayload {
                region: "pod1".into(),
                rev: 1,
                decor: Some(PodDecorDoc::default()),
            },
        ),
        sample(
            FrameKind::PodDecorSync,
            &PodDecorSyncPayload {
                pods: vec![PodDecorEntryWire {
                    region: "pod1".into(),
                    rev: 1,
                    decor: PodDecorDoc::default(),
                }],
            },
        ),
        sample(
            FrameKind::Error,
            &ErrorPayload {
                code: "rate_limited".into(),
                message: "chat".into(),
                id: "m_9".into(),
            },
        ),
    ];
    WireFixture { samples }
}
