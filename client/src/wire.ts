// GENERATED FILE — do not edit by hand.
// Source: server/contract/src/lib.rs; regenerate with `bun run contract:gen`.
// Wire protocol client contract (types, constants, runtime validators).

import {
  BIN_OPCODE_POSE_BATCH,
  MAX_POSE_BATCH_POSES,
  POSE_BIN_MAX_COORD_CENTIPX,
  VERSION,
} from "./contracts/pose-batch.generated.ts";
export {
  BIN_OPCODE_POSE_BATCH,
  MAX_POSE_BATCH_POSES,
  POSE_BIN_MAX_COORD_CENTIPX,
  VERSION,
};

export const MAP_REF = "/maps/office.json";
export const DEFAULT_STYLE = "megaman-x";
export const POSE_BATCH_CAPABILITY = "pose-batch";
export const POSE_BIN_CAPABILITY = "pose-bin";
export const WS_DEFLATE_CAPABILITY = "ws-deflate";
export const BIN_OPCODE_DEFLATE_JSON = 2;
export const WS_DEFLATE_MIN_BYTES = 256;
export const WS_CLOSE_REPLACED = 4001;
export const WS_CLOSE_RESTART = 1012;
export const ROSTER_SNAPSHOT_CAPABILITY = "roster-snapshot";
export const ROSTER_SNAPSHOT_CHUNK_SIZE = 64;
export const STUN_URLS = ["stun:stun.l.google.com:19302", "stun:global.stun.twilio.com:3478"] as const;
export const REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀"] as const;
export const LIMITS = {
  usernameMin: 3,
  usernameMax: 15,
  passwordMin: 8,
  passwordMax: 128,
  emailMax: 254,
  nameMaxGlyphs: 15,
  chatTextMax: 512,
  statusTextMax: 64,
  podKnockRadius: 64,
  podDecorMaxGround: 12,
  podDecorMaxWall: 8,
  podDecorMaxTabletop: 10,
  podDecorMaxDeskItems: 6,
  podDecorMaxSideItems: 2,
  podDecorMaxBytes: 8192,
  podDecorIdMax: 40,
  podDecorWindowMs: 10000,
  podDecorRate: 15,
  dmGroupMax: 8,
  attachmentMaxBytes: 1048576,
  attachmentMaxEdge: 4096,
  attachmentClientMaxEdge: 1280,
  searchQueryMax: 64,
  searchResultsMax: 30,
  presenterMax: 1,
  shareRequestMax: 16,
  shareGrantTtlMs: 120000,
  moderationTimeoutMinS: 1,
  moderationTimeoutMaxS: 86400,
  moderationMaxRows: 1024,
  maxFrameBytes: 131072,
} as const;

export type WireErrorCode = "invite_invalid" | "bad_username" | "bad_password" | "bad_name" | "bad_email" | "username_taken" | "email_taken" | "email_not_verified" | "email_delivery_disabled" | "verification_token_invalid" | "signup_failed" | "bad_credentials" | "banned" | "auth_required" | "no_account" | "too_many_attempts" | "unavailable" | "space_full" | "invalid_move" | "rate_limited" | "forbidden" | "outbox_overflow" | "unknown_version" | "world_chat_disabled" | "already_allowed" | "already_presenting" | "attachment_invalid" | "attachment_not_found" | "attachment_storage_full" | "attachment_too_large" | "attachment_unavailable" | "bad_allowed_regions" | "bad_duration" | "bad_expiry" | "bad_frame" | "bad_json" | "bad_kind" | "bad_label" | "bad_max_uses" | "bad_spec" | "bad_target" | "bad_target_kind" | "beyond_horizon" | "booking_conflict" | "booking_in_past" | "claim_limit" | "claim_not_inside" | "claim_owned" | "forgot_password_disabled" | "group_too_large" | "guest_pass_invalid" | "invalid_seat" | "map_not_found" | "map_revision_not_found" | "muted" | "no_offer" | "no_one_nearby" | "no_presenter" | "not_found" | "not_in_region" | "not_in_scope" | "not_in_stage" | "not_near_pod" | "not_on_open_floor" | "owner_offline" | "pod_evicted" | "pod_guest_limit" | "pod_locked" | "pod_not_owned" | "pod_unlocked" | "pod_decor_invalid" | "pod_decor_conflict" | "pod_decor_occupied" | "presenter_limit" | "presenter_taken" | "reaction_limit" | "reset_token_invalid" | "revision_overflow" | "room_timeout" | "share_request_full" | "spec_too_large" | "stage_queue_full" | "timed_out" | "too_long" | "undeliverable" | "unknown_session" | "unknown_target" | "join_required";
export const WIRE_ERROR_CODES: readonly WireErrorCode[] = ["invite_invalid", "bad_username", "bad_password", "bad_name", "bad_email", "username_taken", "email_taken", "email_not_verified", "email_delivery_disabled", "verification_token_invalid", "signup_failed", "bad_credentials", "banned", "auth_required", "no_account", "too_many_attempts", "unavailable", "space_full", "invalid_move", "rate_limited", "forbidden", "outbox_overflow", "unknown_version", "world_chat_disabled", "already_allowed", "already_presenting", "attachment_invalid", "attachment_not_found", "attachment_storage_full", "attachment_too_large", "attachment_unavailable", "bad_allowed_regions", "bad_duration", "bad_expiry", "bad_frame", "bad_json", "bad_kind", "bad_label", "bad_max_uses", "bad_spec", "bad_target", "bad_target_kind", "beyond_horizon", "booking_conflict", "booking_in_past", "claim_limit", "claim_not_inside", "claim_owned", "forgot_password_disabled", "group_too_large", "guest_pass_invalid", "invalid_seat", "map_not_found", "map_revision_not_found", "muted", "no_offer", "no_one_nearby", "no_presenter", "not_found", "not_in_region", "not_in_scope", "not_in_stage", "not_near_pod", "not_on_open_floor", "owner_offline", "pod_evicted", "pod_guest_limit", "pod_locked", "pod_not_owned", "pod_unlocked", "pod_decor_invalid", "pod_decor_conflict", "pod_decor_occupied", "presenter_limit", "presenter_taken", "reaction_limit", "reset_token_invalid", "revision_overflow", "room_timeout", "share_request_full", "spec_too_large", "stage_queue_full", "timed_out", "too_long", "undeliverable", "unknown_session", "unknown_target", "join_required"];

export type FrameKind = "join" | "welcome" | "map-update" | "move" | "presence" | "pose-batch" | "scope" | "convo-teardown" | "chat" | "whisper" | "chat-ack" | "chat-edit" | "chat-delete" | "reaction" | "chat-search" | "chat-search-results" | "history" | "history-page" | "dm-threads" | "dm-history" | "dm-history-page" | "typing" | "poke" | "claim" | "release" | "claims" | "pod-lock" | "knock" | "knock-out" | "knock-result" | "pod-guest" | "pod-decor-set" | "pod-decor-reset" | "pod-decor" | "pod-decor-sync" | "offer" | "answer" | "ice" | "media-state" | "status" | "stage" | "share-request" | "share-event" | "avatar" | "kick" | "ban" | "unban" | "bans" | "role" | "roles" | "mod-action" | "moderation" | "sfu-grant" | "roster-snapshot" | "draining" | "hb" | "error";
export type ServerFrameKind = "welcome" | "map-update" | "presence" | "pose-batch" | "scope" | "convo-teardown" | "chat" | "whisper" | "chat-ack" | "chat-edit" | "chat-delete" | "reaction" | "chat-search-results" | "history-page" | "dm-threads" | "dm-history-page" | "typing" | "poke" | "claims" | "knock-out" | "knock-result" | "pod-decor" | "pod-decor-sync" | "offer" | "answer" | "ice" | "stage" | "share-event" | "bans" | "roles" | "moderation" | "sfu-grant" | "roster-snapshot" | "draining" | "hb" | "error";
export type ClientFrameKind = "join" | "move" | "chat" | "whisper" | "chat-edit" | "chat-delete" | "reaction" | "chat-search" | "history" | "dm-threads" | "dm-history" | "typing" | "poke" | "claim" | "release" | "pod-lock" | "knock" | "pod-guest" | "pod-decor-set" | "pod-decor-reset" | "offer" | "answer" | "ice" | "media-state" | "status" | "stage" | "share-request" | "avatar" | "kick" | "ban" | "unban" | "bans" | "role" | "mod-action" | "hb";

export interface AttachmentWire {
  height: number;
  id: string;
  mime: string;
  width: number;
}

export interface AvatarPayload {
  hue: string;
  style: string;
}

export interface BanWire {
  bannedAt: number;
  hue: string;
  /** Mutable display label snapshot at ban time. */
  name: string;
  /** Durable account identity for moderation actions (Unban target). */
  username: string;
}

export interface BansPayload {
  rows: BanWire[];
}

export interface BansRequestPayload {
}

export interface ChatAckPayload {
  id: string;
  /** True when a whisper was queued in the recipient's RAM inbox (delivered on their next join), false for immediate chat/online-whisper delivery. For group whispers: true when at least one recipient copy was queued offline (retries reuse the original ack). */
  offline?: boolean;
  ts: number;
}

export interface ChatDeleteOutPayload {
  id: string;
  kind: ChatKind;
  room?: string;
  thread_key?: string;
}

export interface ChatDeletePayload {
  id: string;
}

export interface ChatEditOutPayload {
  edited_ts: number;
  id: string;
  kind: ChatKind;
  room?: string;
  text: string;
  thread_key?: string;
}

export interface ChatEditPayload {
  id: string;
  text: string;
}

export type ChatKind = "everyone" | "nearby" | "region";

export interface ChatOutPayload {
  /** Attached image metadata when the note carries an image. */
  attachment?: AttachmentWire | null;
  /** Wall-clock epoch-ms of the last edit (0/absent = never edited). */
  edited_ts?: number;
  hue: string;
  id?: string;
  kind: ChatKind;
  name: string;
  /** Aggregated reactions for the requester (count + whether they reacted with this emoji); absent/empty when none. */
  reactions?: ChatReactionWire[];
  /** Optional parent message id for quote-replies. */
  reply_to?: string;
  text: string;
  /** Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items. */
  thread_key?: string;
  ts?: number;
  /** Durable author handle (additive; enables accurate own-message actions on reloaded history when display names collide). */
  username?: string;
}

export interface ChatPayload {
  /** Optional uploaded image id (POST /attachments); empty = text only. Supported on Messages (DM/Group DM) and ephemeral Here sessions. */
  attachment?: string;
  /** Client-generated stable message id (UUID-like, ≤64 bytes); echoed in `ChatOutPayload`/`ChatAckPayload` and reused on retries for dedupe. Absent on legacy frames (additive; server routes them without ack). */
  id?: string;
  kind: ChatKind;
  /** Optional parent message id for quote-replies. */
  reply_to?: string;
  text: string;
}

export interface ChatReactionWire {
  count: number;
  emoji: string;
  mine: boolean;
}

export interface ChatSearchPayload {
  channel: ChatKind;
  /** Requested hit count (0 = server default; clamped to max). */
  limit?: number;
  query: string;
  /** Region id for Region searches; empty = sender's current Region. */
  room?: string;
  /** Canonical DM thread key when searching a `Messages` thread. */
  thread_key?: string;
}

export interface ChatSearchResultsPayload {
  channel: ChatKind;
  items: ChatOutPayload[];
  /** Echo of the trimmed query that produced these results. */
  query: string;
  room?: string;
  /** Canonical DM thread key when results belong to `Messages`. */
  thread_key?: string;
  /** True when more retained matches exist beyond the returned limit. */
  truncated?: boolean;
}

export interface ClaimPayload {
  region: string;
}

export interface ClaimWire {
  /** Durable handles currently admitted to a locked pod (RAM per lock episode; empty when unlocked/legacy). */
  admitted?: string[];
  /** Pod lock state persisted with the claim (additive, legacy=false). */
  locked?: boolean;
  owner: OwnerWire;
  regionId: string;
}

export interface ClaimsPayload {
  list: ClaimWire[];
  /** Recipient's own claimed pod regionId (personalized per frame), if any. */
  mine?: null | string;
}

export interface DmHistoryPagePayload {
  has_more: boolean;
  items: ChatOutPayload[];
  members: string[];
  next_before_seq: number;
  next_before_ts: number;
  thread_key: string;
}

export interface DmHistoryRequestPayload {
  before_seq: number;
  before_ts: number;
  limit: number;
  thread_key: string;
}

export interface DmThreadWire {
  is_group: boolean;
  last_has_attachment: boolean;
  last_hue: string;
  last_text: string;
  last_ts: number;
  last_username: string;
  last_who: string;
  members: string[];
  thread_key: string;
}

export interface DmThreadsPayload {
  threads: DmThreadWire[];
}

export interface DmThreadsRequestPayload {
}

export interface DrainingPayload {
  reason?: string;
  reconnectMaxMs: number;
  reconnectMinMs: number;
}

export interface ErrorPayload {
  code: string;
  /** Correlates chat/whisper rejections with the optimistic pending note's stable id; omitted on unrelated errors. */
  id?: string;
  message: string;
}

export interface HbPayload {
  pong?: boolean;
  ts: number;
}

export interface HistoryPagePayload {
  channel: ChatKind;
  has_more: boolean;
  items: ChatOutPayload[];
  next_before_seq: number;
  next_before_ts: number;
  room: string;
}

export interface HistoryRequestPayload {
  before_seq: number;
  /** Exclusive ordering cursor from a prior page (`next_before_*`); 0 = newest. */
  before_ts: number;
  channel: ChatKind;
  /** Requested page size (0 = server default; clamped to the max). */
  limit: number;
  /** Region id (ignored/empty for Everyone; must match the sender's region). */
  room: string;
}

export interface JoinPayload {
  /** Additive protocol capabilities (e.g. [`POSE_BATCH_CAPABILITY`]). Older servers ignore unknown fields; older clients omit the list and keep receiving per-mover `presence` movement frames. */
  capabilities?: string[];
  dir?: string;
  /** Optional reconnect resume hints allowing the server to skip unchanged static snapshots when the client already holds them. */
  resume?: JoinResumePayload | null;
  x: number;
  y: number;
}

export interface JoinResumePayload {
  mapRev?: null | number;
  scopeVersion?: null | number;
}

export interface KnockOutPayload {
  /** Requester's live participant id. */
  from: string;
  hue: string;
  name: string;
  region: string;
  /** Requester's durable account handle. */
  username: string;
}

export interface KnockPayload {
  region: string;
}

export interface KnockResultPayload {
  accepted: boolean;
  /** Owner display label (who admitted/declined). */
  by: string;
  region: string;
}

export interface MapUpdatePayload {
  fixturesRef: string;
  mapId: string;
  mapRef: string;
  mapRev: number;
}

export interface MediaStatePayload {
  mic: boolean;
  share: boolean;
}

export interface ModActionPayload {
  action: ModerationAction;
  /** Seconds for Timeout/RoomTimeout (validated 1..=MODERATION_TIMEOUT_MAX). */
  duration_s?: number;
  /** Claimed pod Region id for RoomTimeout/RoomClear. */
  region?: string;
  /** Target account's durable username. */
  target: string;
}

export interface ModPayload {
  target: string;
}

export type ModerationAction = "end_share" | "mute" | "room_clear" | "room_timeout" | "timeout" | ("unmute" | "untimeout");

export interface ModerationPayload {
  muted?: boolean;
  /** Active room-scoped blocks (region + remaining ms). */
  roomTimeouts?: RoomTimeoutWire[];
  /** Remaining global timeout in ms (0 = none). */
  timeoutMs?: number;
}

export interface MovePayload {
  dir: string;
  /** The run cycle is a client-state flag that rides the move frames (run is carried on the wire, never inferred from network sampling) and is re-broadcast on presence. */
  run: boolean;
  /** Additive seat field: non-empty seat id = sitting on that seat (x/y remain the collision-free network/stand position); empty/omitted = standing (clears any seat). Server validates the seat id and nearby stand/seat anchor, then re-broadcasts it on presence. */
  seat?: string;
  /** Additive auto-travel fallback flag: explicit relocation to `x`/`y` when auto-walk cannot reach its target (blocked doorway or >10s route). Destination bounds/collision/locked-pod gates still apply server-side. */
  warp?: boolean;
  x: number;
  y: number;
}

export interface OwnerWire {
  hue: string;
  name: string;
}

export interface PodDecorDoc {
  baseChairAccent?: null | string;
  /** Additive cardinal facing override for the pod's default desk. Omitted when unset so legacy persisted docs stay byte-compatible. */
  baseDeskFacing?: null | string;
  /** Additive room-relative center position override for the pod's default desk. Omitted when unset so legacy persisted docs stay byte-compatible. */
  baseDeskPos?: PodPointWire | null;
  /** Additive accent style override for the pod's default desk. Omitted when unset so legacy persisted docs stay byte-compatible. */
  baseDeskStyle?: null | string;
  basePlantVariant?: null | string;
  floorTheme?: null | string;
  ground: PodGroundItemWire[];
  hiddenBaseProps?: string[];
  /** Additive Home pod chair mobility flag: mirrors the legacy base chair with a movable ground chair. Defaults to false and is omitted when false so older persisted docs stay byte-compatible for rollback. */
  hideBaseChair?: boolean;
  hideBasePlant: boolean;
  hideBaseWallArt: boolean;
  rug?: PodRugWire | null;
  tabletop: PodTabletopItemWire[];
  v: number;
  wall: PodWallItemWire[];
}

export interface PodDecorEntryWire {
  decor: PodDecorDoc;
  region: string;
  rev: number;
}

export interface PodDecorPayload {
  decor?: PodDecorDoc | null;
  region: string;
  rev: number;
}

export interface PodDecorResetPayload {
  expectedRev?: null | number;
  region: string;
}

export interface PodDecorSetPayload {
  decor: PodDecorDoc;
  expectedRev: number;
  region: string;
}

export interface PodDecorSyncPayload {
  pods: PodDecorEntryWire[];
}

export interface PodGroundItemWire {
  accent?: null | string;
  facing?: null | string;
  id: string;
  object: string;
  variant?: null | string;
  x: number;
  y: number;
}

export interface PodGuestPayload {
  admitted: boolean;
  region: string;
  /** Target participant's durable username. */
  target: string;
}

export interface PodLockPayload {
  locked: boolean;
  region: string;
}

export interface PodPointWire {
  x: number;
  y: number;
}

export interface PodRugWire {
  h: number;
  pattern: string;
  theme: string;
  w: number;
  x: number;
  y: number;
}

export interface PodTabletopItemWire {
  dx: number;
  dy: number;
  id: string;
  object: string;
  support: string;
  variant?: null | string;
}

export interface PodWallItemWire {
  id: string;
  object: string;
  variant?: null | string;
  x: number;
  y: number;
}

export interface PokeOutPayload {
  from: string;
  hue: string;
  name: string;
}

export interface PokePayload {
  target: string;
}

export interface PoseBatchPayload {
  poses: PoseDeltaPayload[];
}

export interface PoseDeltaPayload {
  /** Facing: -1 = left, 1 = right. */
  d: number;
  r?: boolean;
  /** Numeric participant alias from `PresencePayload.uid`. */
  u: number;
  x: number;
  y: number;
}

export interface PresencePayload {
  dir: string;
  /** True on the removal frame: the participant left / was kicked / banned — clients must drop the avatar and its participant record. Additive since v1 (present absent = normal broadcast). */
  gone?: boolean;
  /** Guest-pass visitor badge (lowest rank; additive, legacy=false). */
  guest?: boolean;
  hue: string;
  id: string;
  mic?: boolean;
  /** Server-muted mic/share sanction (additive, legacy=false). */
  muted?: boolean;
  name: string;
  run?: boolean;
  /** Additive seat id while this Character is seated (empty = standing). */
  seat?: string;
  share?: boolean;
  /** Availability state; additive, absent on legacy frames (= online). */
  status?: PresenceStatus;
  /** Short free-form status line; trimmed/validated server-side (≤64 glyphs). */
  status_text?: string;
  /** The participant's avatar model style (customizer); absent = default. */
  style?: string;
  /** Active timed communications timeout (additive, legacy=false). */
  timed_out?: boolean;
  /** Compact numeric participant alias used by `pose-batch` entries. Absent/0 on removal frames and legacy peers. */
  uid?: number;
  /** Durable account handle (matches GET /members); additive, empty on legacy frames and removal frames. */
  username?: string;
  x: number;
  y: number;
}

export type PresenceStatus = "online" | "away" | "busy" | "dnd";

export interface ReactionOutPayload {
  add: boolean;
  count: number;
  emoji: string;
  from: string;
  hue: string;
  name: string;
  target: string;
  thread_key?: string;
}

export interface ReactionPayload {
  add: boolean;
  emoji: string;
  target: string;
}

export interface RelayPayload {
  candidate?: string;
  /** Pinned by the relay at forward: the sender's participant id. The C→S frame names only the target; the receiver keys its peer connection by the sender. NOTE: this is a COORDINATED-UPGRADE field, not additive — the new client's single-dial flow requires it (an old server relays without `from`, and the answer/ICE then have no sender to key by). Client and server ship in the same binary, so deploy them together. */
  from?: string;
  sdp: string;
  target: string;
}

export type RoleAction = "grant" | "revoke";

export interface RolePayload {
  action: RoleAction;
  /** Target account's durable username (never a display label). */
  target: string;
}

export interface RoleWire {
  hue?: string;
  name?: string;
  username: string;
}

export interface RolesPayload {
  rows: RoleWire[];
}

export interface RoomTimeoutWire {
  region: string;
  timeoutMs?: number;
}

export interface RosterSnapshotPayload {
  chunk: number;
  complete?: boolean;
  peers: PresencePayload[];
  seq: number;
  totalChunks: number;
}

export interface ScopePayload {
  /** Full snapshot: `joined` is the complete member list and the client REPLACES its scope instead of applying deltas. Absent on regular diff frames. */
  full?: boolean;
  joined: string[];
  left: string[];
  /** Listen-only stage mode: this participant subscribes only; no two-way microphone mesh membership. */
  listen_only?: boolean;
  region: null | string;
  /** Voice role: "active" | "speaker" | "listener". */
  role?: string;
  version: number;
}

export interface SfuGrantPayload {
  /** Signed LiveKit JWT, short-lived; never logged. */
  accessToken: string;
  canPublish: boolean;
  /** Explicit publish allow-list (`microphone`, `screen_share`, `screen_share_audio`; never `camera`). */
  canPublishSources: string[];
  canSubscribe: boolean;
  /** Unix epoch seconds when the JWT expires. */
  expiresAt: number;
  /** Unique grant id (revocation/bookkeeping correlation; never a secret). */
  grantId: string;
  /** Unique LiveKit participant identity bound to this grant. */
  identity: string;
  /** `(space_id, scope_id)` LiveKit room name. */
  room: string;
  /** Logical voice scope id (`region:<regionId>`). */
  scopeId: string;
  /** WebSocket URL of the self-hosted LiveKit Server sidecar. */
  url: string;
}

export type ShareEventKind = "ended" | "handed_over" | ("prompt" | "closed" | "approved" | "denied");

export interface ShareEventPayload {
  hue?: string;
  kind: ShareEventKind;
  name?: string;
  /** Requester's participant id. */
  requester: string;
}

export type ShareRequestAction = "approve" | "cancel" | "deny" | "request";

export interface ShareRequestPayload {
  action: ShareRequestAction;
  /** Pending requester session id (required for approve/deny; ignored for request/cancel). */
  target?: string;
}

export type StageAction = "cancel" | "raise" | "yield";

export interface StageActionPayload {
  action: StageAction;
}

export interface StagePayload {
  /** True while the Region is in listen-only stage mode (>10 occupants in a large-room all-hands area). */
  active?: boolean;
  /** Maximum concurrent stage speakers (policy constant). */
  max_speakers?: number;
  /** Listener session ids waiting for a speaker slot, FIFO order. */
  queue?: string[];
  region: string;
  /** Current stage speaker session ids, ordered. */
  speakers?: string[];
}

export interface StatusPayload {
  status: PresenceStatus;
  text: string;
}

export interface TeardownPayload {
  drop: string[];
}

export interface TypingOutPayload {
  from: string;
  hue: string;
  name: string;
  scope: string;
  thread_key?: string;
  typing: boolean;
  username: string;
}

export interface TypingPayload {
  scope: string;
  thread_key?: string;
  typing: boolean;
}

export interface WelcomePayload {
  /** Additive server-supported inbound protocol capabilities (e.g. [`WS_DEFLATE_CAPABILITY`]). Older clients ignore this field; older servers omit it so clients never send binary envelopes unannounced. */
  capabilities?: string[];
  claims: ClaimWire[];
  fixturesRef?: null | string;
  hue: string;
  id: string;
  isAdmin: boolean;
  /** Lowest-rank guest issued by a scoped guest pass (additive). */
  isGuest: boolean;
  /** Durable co-moderator role granted by a keeper (additive). */
  isModerator?: boolean;
  /** Layout v3 / Map Editor (additive, legacy peers may omit): active map id, revision and versioned fixtures URL for boot skew detection. */
  mapId?: null | string;
  mapRef: string;
  mapRev?: null | number;
  /** This account's own claimed pod regionId, if any. Selected server-side by username so duplicate display names cannot claim each other's home. */
  mine?: null | string;
  name: string;
  /** The participant's avatar model style (customizer); absent = default. */
  style?: string;
}

export interface WhisperOutPayload {
  /** Attached image metadata when present. */
  attachment?: AttachmentWire | null;
  /** Last-edit wall-clock epoch-ms (0/absent = never edited). */
  edited_ts?: number;
  from: string;
  /** Thread id present only on group whispers. */
  group_id?: string;
  hue: string;
  id?: string;
  /** Deduplicated durable handles of all group members (sender + recipients) so any member can render/reply without server state. */
  members?: string[];
  name: string;
  /** Aggregated reactions (empty when none). */
  reactions?: ChatReactionWire[];
  /** Optional parent message id for quote-replies. */
  reply_to?: string;
  text: string;
  /** Canonical thread key (`dm:<u1>:<u2>` or `group:<group_id>`). */
  thread_key?: string;
  ts?: number;
  /** Durable sender handle (authoritative own-message match). */
  username?: string;
}

export interface WhisperPayload {
  /** Optional uploaded image attachment id (POST /attachments). */
  attachment?: string;
  /** Client-generated thread id for group whispers (non-empty ≤64B). */
  group_id?: string;
  /** Client-generated stable message id (see `ChatPayload:id`). */
  id?: string;
  /** Optional parent message id for quote-replies. */
  reply_to?: string;
  /** Single-whisper addressee (participant id or durable username); ignored when `targets` is non-empty (group DM mode). */
  target: string;
  /** Explicit multi-recipient targets (≤ `LIMITS.dmGroupMax`); empty keeps the legacy single-recipient path. */
  targets?: string[];
  text: string;
}

export type ServerFrame =
  | { v: number; t: "welcome" } & WelcomePayload
  | { v: number; t: "map-update" } & MapUpdatePayload
  | { v: number; t: "presence" } & PresencePayload
  | { v: number; t: "pose-batch" } & PoseBatchPayload
  | { v: number; t: "scope" } & ScopePayload
  | { v: number; t: "convo-teardown" } & TeardownPayload
  | { v: number; t: "chat" } & ChatOutPayload
  | { v: number; t: "whisper" } & WhisperOutPayload
  | { v: number; t: "chat-ack" } & ChatAckPayload
  | { v: number; t: "chat-edit" } & ChatEditOutPayload
  | { v: number; t: "chat-delete" } & ChatDeleteOutPayload
  | { v: number; t: "reaction" } & ReactionOutPayload
  | { v: number; t: "chat-search-results" } & ChatSearchResultsPayload
  | { v: number; t: "history-page" } & HistoryPagePayload
  | { v: number; t: "dm-threads" } & DmThreadsPayload
  | { v: number; t: "dm-history-page" } & DmHistoryPagePayload
  | { v: number; t: "typing" } & TypingOutPayload
  | { v: number; t: "poke" } & PokeOutPayload
  | { v: number; t: "claims" } & ClaimsPayload
  | { v: number; t: "knock-out" } & KnockOutPayload
  | { v: number; t: "knock-result" } & KnockResultPayload
  | { v: number; t: "pod-decor" } & PodDecorPayload
  | { v: number; t: "pod-decor-sync" } & PodDecorSyncPayload
  | { v: number; t: "offer" } & RelayPayload
  | { v: number; t: "answer" } & RelayPayload
  | { v: number; t: "ice" } & RelayPayload
  | { v: number; t: "stage" } & StagePayload
  | { v: number; t: "share-event" } & ShareEventPayload
  | { v: number; t: "bans" } & BansPayload
  | { v: number; t: "roles" } & RolesPayload
  | { v: number; t: "moderation" } & ModerationPayload
  | { v: number; t: "sfu-grant" } & SfuGrantPayload
  | { v: number; t: "roster-snapshot" } & RosterSnapshotPayload
  | { v: number; t: "draining" } & DrainingPayload
  | { v: number; t: "hb" } & HbPayload
  | { v: number; t: "error" } & ErrorPayload;

export interface ClientPayloadMap {
  join: JoinPayload;
  move: MovePayload;
  chat: ChatPayload;
  whisper: WhisperPayload;
  "chat-edit": ChatEditPayload;
  "chat-delete": ChatDeletePayload;
  reaction: ReactionPayload;
  "chat-search": ChatSearchPayload;
  history: HistoryRequestPayload;
  "dm-threads": DmThreadsRequestPayload;
  "dm-history": DmHistoryRequestPayload;
  typing: TypingPayload;
  poke: PokePayload;
  claim: ClaimPayload;
  release: ClaimPayload;
  "pod-lock": PodLockPayload;
  knock: KnockPayload;
  "pod-guest": PodGuestPayload;
  "pod-decor-set": PodDecorSetPayload;
  "pod-decor-reset": PodDecorResetPayload;
  offer: RelayPayload;
  answer: RelayPayload;
  ice: RelayPayload;
  "media-state": MediaStatePayload;
  status: StatusPayload;
  stage: StageActionPayload;
  "share-request": ShareRequestPayload;
  avatar: AvatarPayload;
  kick: ModPayload;
  ban: ModPayload;
  unban: ModPayload;
  bans: BansRequestPayload;
  role: RolePayload;
  "mod-action": ModActionPayload;
  hb: HbPayload;
}

export type ClientFrame =
  | { v: number; t: "join" } & JoinPayload
  | { v: number; t: "move" } & MovePayload
  | { v: number; t: "chat" } & ChatPayload
  | { v: number; t: "whisper" } & WhisperPayload
  | { v: number; t: "chat-edit" } & ChatEditPayload
  | { v: number; t: "chat-delete" } & ChatDeletePayload
  | { v: number; t: "reaction" } & ReactionPayload
  | { v: number; t: "chat-search" } & ChatSearchPayload
  | { v: number; t: "history" } & HistoryRequestPayload
  | { v: number; t: "dm-threads" } & DmThreadsRequestPayload
  | { v: number; t: "dm-history" } & DmHistoryRequestPayload
  | { v: number; t: "typing" } & TypingPayload
  | { v: number; t: "poke" } & PokePayload
  | { v: number; t: "claim" } & ClaimPayload
  | { v: number; t: "release" } & ClaimPayload
  | { v: number; t: "pod-lock" } & PodLockPayload
  | { v: number; t: "knock" } & KnockPayload
  | { v: number; t: "pod-guest" } & PodGuestPayload
  | { v: number; t: "pod-decor-set" } & PodDecorSetPayload
  | { v: number; t: "pod-decor-reset" } & PodDecorResetPayload
  | { v: number; t: "offer" } & RelayPayload
  | { v: number; t: "answer" } & RelayPayload
  | { v: number; t: "ice" } & RelayPayload
  | { v: number; t: "media-state" } & MediaStatePayload
  | { v: number; t: "status" } & StatusPayload
  | { v: number; t: "stage" } & StageActionPayload
  | { v: number; t: "share-request" } & ShareRequestPayload
  | { v: number; t: "avatar" } & AvatarPayload
  | { v: number; t: "kick" } & ModPayload
  | { v: number; t: "ban" } & ModPayload
  | { v: number; t: "unban" } & ModPayload
  | { v: number; t: "bans" } & BansRequestPayload
  | { v: number; t: "role" } & RolePayload
  | { v: number; t: "mod-action" } & ModActionPayload
  | { v: number; t: "hb" } & HbPayload;

export type Frame =
  | { v: number; t: "join" } & JoinPayload
  | { v: number; t: "welcome" } & WelcomePayload
  | { v: number; t: "map-update" } & MapUpdatePayload
  | { v: number; t: "move" } & MovePayload
  | { v: number; t: "presence" } & PresencePayload
  | { v: number; t: "pose-batch" } & PoseBatchPayload
  | { v: number; t: "scope" } & ScopePayload
  | { v: number; t: "convo-teardown" } & TeardownPayload
  | { v: number; t: "chat" } & ChatOutPayload
  | { v: number; t: "whisper" } & WhisperOutPayload
  | { v: number; t: "chat-ack" } & ChatAckPayload
  | { v: number; t: "chat-edit" } & ChatEditOutPayload
  | { v: number; t: "chat-delete" } & ChatDeleteOutPayload
  | { v: number; t: "reaction" } & ReactionOutPayload
  | { v: number; t: "chat-search" } & ChatSearchPayload
  | { v: number; t: "chat-search-results" } & ChatSearchResultsPayload
  | { v: number; t: "history" } & HistoryRequestPayload
  | { v: number; t: "history-page" } & HistoryPagePayload
  | { v: number; t: "dm-threads" } & DmThreadsPayload
  | { v: number; t: "dm-history" } & DmHistoryRequestPayload
  | { v: number; t: "dm-history-page" } & DmHistoryPagePayload
  | { v: number; t: "typing" } & TypingOutPayload
  | { v: number; t: "poke" } & PokeOutPayload
  | { v: number; t: "claim" } & ClaimPayload
  | { v: number; t: "release" } & ClaimPayload
  | { v: number; t: "claims" } & ClaimsPayload
  | { v: number; t: "pod-lock" } & PodLockPayload
  | { v: number; t: "knock" } & KnockPayload
  | { v: number; t: "knock-out" } & KnockOutPayload
  | { v: number; t: "knock-result" } & KnockResultPayload
  | { v: number; t: "pod-guest" } & PodGuestPayload
  | { v: number; t: "pod-decor-set" } & PodDecorSetPayload
  | { v: number; t: "pod-decor-reset" } & PodDecorResetPayload
  | { v: number; t: "pod-decor" } & PodDecorPayload
  | { v: number; t: "pod-decor-sync" } & PodDecorSyncPayload
  | { v: number; t: "offer" } & RelayPayload
  | { v: number; t: "answer" } & RelayPayload
  | { v: number; t: "ice" } & RelayPayload
  | { v: number; t: "media-state" } & MediaStatePayload
  | { v: number; t: "status" } & StatusPayload
  | { v: number; t: "stage" } & StagePayload
  | { v: number; t: "share-request" } & ShareRequestPayload
  | { v: number; t: "share-event" } & ShareEventPayload
  | { v: number; t: "avatar" } & AvatarPayload
  | { v: number; t: "kick" } & ModPayload
  | { v: number; t: "ban" } & ModPayload
  | { v: number; t: "unban" } & ModPayload
  | { v: number; t: "bans" } & BansPayload
  | { v: number; t: "role" } & RolePayload
  | { v: number; t: "roles" } & RolesPayload
  | { v: number; t: "mod-action" } & ModActionPayload
  | { v: number; t: "moderation" } & ModerationPayload
  | { v: number; t: "sfu-grant" } & SfuGrantPayload
  | { v: number; t: "roster-snapshot" } & RosterSnapshotPayload
  | { v: number; t: "draining" } & DrainingPayload
  | { v: number; t: "hb" } & HbPayload
  | { v: number; t: "error" } & ErrorPayload;

const PAYLOAD_SCHEMAS: Record<string, Record<string, unknown>> = {
  JoinPayload: {"$defs":{"JoinResumePayload":{"description":"Optional reconnect resume metadata sent inside `JoinPayload`.","properties":{"mapRev":{"format":"uint32","minimum":0,"type":["integer","null"]},"scopeVersion":{"format":"uint64","minimum":0,"type":["integer","null"]}},"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"capabilities":{"description":"Additive protocol capabilities (e.g. [`POSE_BATCH_CAPABILITY`]).\nOlder servers ignore unknown fields; older clients omit the list and\nkeep receiving per-mover `presence` movement frames.","items":{"type":"string"},"type":"array"},"dir":{"default":"","type":"string"},"resume":{"anyOf":[{"$ref":"#/$defs/JoinResumePayload"},{"type":"null"}],"description":"Optional reconnect resume hints allowing the server to skip unchanged\nstatic snapshots when the client already holds them."},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["x","y"],"title":"JoinPayload","type":"object"},
  WelcomePayload: {"$defs":{"ClaimWire":{"properties":{"admitted":{"default":[],"description":"Durable handles currently admitted to a locked pod (RAM per\nlock episode; empty when unlocked/legacy).","items":{"type":"string"},"type":"array"},"locked":{"default":false,"description":"Pod lock state persisted with the claim (additive, legacy=false).","type":"boolean"},"owner":{"$ref":"#/$defs/OwnerWire"},"regionId":{"type":"string"}},"required":["regionId","owner"],"type":"object"},"OwnerWire":{"properties":{"hue":{"type":"string"},"name":{"type":"string"}},"required":["name","hue"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"capabilities":{"description":"Additive server-supported inbound protocol capabilities (e.g.\n[`WS_DEFLATE_CAPABILITY`]). Older clients ignore this field; older\nservers omit it so clients never send binary envelopes unannounced.","items":{"type":"string"},"type":"array"},"claims":{"items":{"$ref":"#/$defs/ClaimWire"},"type":"array"},"fixturesRef":{"default":null,"type":["string","null"]},"hue":{"type":"string"},"id":{"type":"string"},"isAdmin":{"type":"boolean"},"isGuest":{"default":false,"description":"Lowest-rank guest issued by a scoped guest pass (additive).","type":"boolean"},"isModerator":{"default":false,"description":"Durable co-moderator role granted by a keeper (additive).","type":"boolean"},"mapId":{"default":null,"description":"Layout v3 / Map Editor (additive, legacy peers may omit): active map\nid, revision and versioned fixtures URL for boot skew detection.","type":["string","null"]},"mapRef":{"type":"string"},"mapRev":{"default":null,"format":"uint32","minimum":0,"type":["integer","null"]},"mine":{"default":null,"description":"This account's own claimed pod regionId, if any. Selected server-side\nby username so duplicate display names cannot claim each other's home.","type":["string","null"]},"name":{"type":"string"},"style":{"default":"","description":"The participant's avatar model style (customizer); absent = default.","type":"string"}},"required":["id","name","hue","isAdmin","mapRef","claims"],"title":"WelcomePayload","type":"object"},
  MapUpdatePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C map revision update (Map Editor publish). All references are immutable\nversioned URLs `/maps/{mapId}/{mapRev}/{office,fixtures}.json`.","properties":{"fixturesRef":{"type":"string"},"mapId":{"type":"string"},"mapRef":{"type":"string"},"mapRev":{"format":"uint32","minimum":0,"type":"integer"}},"required":["mapId","mapRev","mapRef","fixturesRef"],"title":"MapUpdatePayload","type":"object"},
  MovePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"dir":{"default":"","type":"string"},"run":{"default":false,"description":"The run cycle is a client-state flag that rides the move frames\n(run is carried on the wire, never inferred from\nnetwork sampling) and is re-broadcast on presence.","type":"boolean"},"seat":{"default":"","description":"Additive seat field: non-empty seat id = sitting on that seat\n(x/y remain the collision-free network/stand position); empty/omitted\n= standing (clears any seat). Server validates the seat id and nearby\nstand/seat anchor, then re-broadcasts it on presence.","type":"string"},"warp":{"description":"Additive auto-travel fallback flag: explicit relocation to `x`/`y`\nwhen auto-walk cannot reach its target (blocked doorway or >10s route).\nDestination bounds/collision/locked-pod gates still apply server-side.","type":"boolean"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["x","y"],"title":"MovePayload","type":"object"},
  PresencePayload: {"$defs":{"PresenceStatus":{"description":"Additive availability state for presence. Legacy frames omit it\n(default = online). DND suppresses recipient-side notification alerts\nclient-side while messages/unread still arrive.","enum":["online","away","busy","dnd"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"dir":{"type":"string"},"gone":{"description":"True on the removal frame: the participant left / was kicked / banned —\nclients must drop the avatar and its participant record. Additive since\nv1 (present absent = normal broadcast).","type":"boolean"},"guest":{"description":"Guest-pass visitor badge (lowest rank; additive, legacy=false).","type":"boolean"},"hue":{"type":"string"},"id":{"type":"string"},"mic":{"type":"boolean"},"muted":{"description":"Server-muted mic/share sanction (additive, legacy=false).","type":"boolean"},"name":{"type":"string"},"run":{"type":"boolean"},"seat":{"description":"Additive seat id while this Character is seated (empty = standing).","type":"string"},"share":{"type":"boolean"},"status":{"$ref":"#/$defs/PresenceStatus","description":"Availability state; additive, absent on legacy frames (= online)."},"status_text":{"description":"Short free-form status line; trimmed/validated server-side (≤64 glyphs).","type":"string"},"style":{"description":"The participant's avatar model style (customizer); absent = default.","type":"string"},"timed_out":{"description":"Active timed communications timeout (additive, legacy=false).","type":"boolean"},"uid":{"description":"Compact numeric participant alias used by `pose-batch` entries.\nAbsent/0 on removal frames and legacy peers.","format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable account handle (matches GET /members); additive, empty on\nlegacy frames and removal frames.","type":"string"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","name","x","y","dir","hue"],"title":"PresencePayload","type":"object"},
  PoseBatchPayload: {"$defs":{"PoseDeltaPayload":{"description":"One walking pose in a batched `pose-batch` frame. Field names are short\nbecause this is the per-tick crowd hot path: a numerical participant alias\nreplaces the 64-hex session id, and only movement state is repeated.","properties":{"d":{"description":"Facing: -1 = left, 1 = right.","format":"int8","maximum":127,"minimum":-128,"type":"integer"},"r":{"type":"boolean"},"u":{"description":"Numeric participant alias from `PresencePayload.uid`.","format":"uint64","minimum":0,"type":"integer"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["u","x","y","d"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"Batched movement frame: one array per recipient per server tick.","properties":{"poses":{"items":{"$ref":"#/$defs/PoseDeltaPayload"},"type":"array"}},"required":["poses"],"title":"PoseBatchPayload","type":"object"},
  ScopePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"full":{"default":false,"description":"Full snapshot: `joined` is the complete member list and\nthe client REPLACES its scope instead of applying deltas. Absent on\nregular diff frames.","type":"boolean"},"joined":{"items":{"type":"string"},"type":"array"},"left":{"items":{"type":"string"},"type":"array"},"listen_only":{"default":false,"description":"Listen-only stage mode: this participant subscribes only;\nno two-way microphone mesh membership.","type":"boolean"},"region":{"default":null,"type":["string","null"]},"role":{"default":"","description":"Voice role: \"active\" | \"speaker\" | \"listener\".","type":"string"},"version":{"format":"uint64","minimum":0,"type":"integer"}},"required":["joined","left","version"],"title":"ScopePayload","type":"object"},
  TeardownPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"drop":{"items":{"type":"string"},"type":"array"}},"required":["drop"],"title":"TeardownPayload","type":"object"},
  ChatOutPayload: {"$defs":{"AttachmentWire":{"description":"Image attachment metadata. Bytes are uploaded via POST /attachments\n(authenticated, bounded); chat notes reference the opaque id and readers\nfetch GET /attachments/{id}.","properties":{"height":{"format":"uint32","minimum":0,"type":"integer"},"id":{"type":"string"},"mime":{"type":"string"},"width":{"format":"uint32","minimum":0,"type":"integer"}},"required":["id","mime","width","height"],"type":"object"},"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"},"ChatReactionWire":{"properties":{"count":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"mine":{"default":false,"type":"boolean"}},"required":["emoji"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C chat: server-stamped with the sender's display data, stable id and\nwall-clock epoch-ms timestamp for ordering/metadata display.","properties":{"attachment":{"anyOf":[{"$ref":"#/$defs/AttachmentWire"},{"type":"null"}],"description":"Attached image metadata when the note carries an image."},"edited_ts":{"description":"Wall-clock epoch-ms of the last edit (0/absent = never edited).","format":"uint64","minimum":0,"type":"integer"},"hue":{"type":"string"},"id":{"default":"","type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"name":{"type":"string"},"reactions":{"description":"Aggregated reactions for the requester (count + whether they\nreacted with this emoji); absent/empty when none.","items":{"$ref":"#/$defs/ChatReactionWire"},"type":"array"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"},"thread_key":{"description":"Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items.","type":"string"},"ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable author handle (additive; enables accurate own-message\nactions on reloaded history when display names collide).","type":"string"}},"required":["kind","text","name","hue"],"title":"ChatOutPayload","type":"object"},
  ChatPayload: {"$defs":{"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"attachment":{"default":"","description":"Optional uploaded image id (POST /attachments); empty = text only.\nSupported on Messages (DM/Group DM) and ephemeral Here sessions.","type":"string"},"id":{"default":"","description":"Client-generated stable message id (UUID-like, ≤64 bytes); echoed in\n`ChatOutPayload`/`ChatAckPayload` and reused on retries for dedupe.\nAbsent on legacy frames (additive; server routes them without ack).","type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"}},"required":["kind","text"],"title":"ChatPayload","type":"object"},
  WhisperOutPayload: {"$defs":{"AttachmentWire":{"description":"Image attachment metadata. Bytes are uploaded via POST /attachments\n(authenticated, bounded); chat notes reference the opaque id and readers\nfetch GET /attachments/{id}.","properties":{"height":{"format":"uint32","minimum":0,"type":"integer"},"id":{"type":"string"},"mime":{"type":"string"},"width":{"format":"uint32","minimum":0,"type":"integer"}},"required":["id","mime","width","height"],"type":"object"},"ChatReactionWire":{"properties":{"count":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"mine":{"default":false,"type":"boolean"}},"required":["emoji"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"attachment":{"anyOf":[{"$ref":"#/$defs/AttachmentWire"},{"type":"null"}],"description":"Attached image metadata when present."},"edited_ts":{"description":"Last-edit wall-clock epoch-ms (0/absent = never edited).","format":"uint64","minimum":0,"type":"integer"},"from":{"type":"string"},"group_id":{"description":"Thread id present only on group whispers.","type":"string"},"hue":{"type":"string"},"id":{"default":"","type":"string"},"members":{"description":"Deduplicated durable handles of all group members (sender +\nrecipients) so any member can render/reply without server state.","items":{"type":"string"},"type":"array"},"name":{"type":"string"},"reactions":{"description":"Aggregated reactions (empty when none).","items":{"$ref":"#/$defs/ChatReactionWire"},"type":"array"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"},"thread_key":{"description":"Canonical thread key (`dm:<u1>:<u2>` or `group:<group_id>`).","type":"string"},"ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable sender handle (authoritative own-message match).","type":"string"}},"required":["from","name","hue","text"],"title":"WhisperOutPayload","type":"object"},
  WhisperPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"attachment":{"description":"Optional uploaded image attachment id (POST /attachments).","type":"string"},"group_id":{"description":"Client-generated thread id for group whispers (non-empty ≤64B).","type":"string"},"id":{"default":"","description":"Client-generated stable message id (see `ChatPayload:id`).","type":"string"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"target":{"description":"Single-whisper addressee (participant id or durable username); ignored\nwhen `targets` is non-empty (group DM mode).","type":"string"},"targets":{"description":"Explicit multi-recipient targets (≤ `LIMITS.dmGroupMax`); empty\nkeeps the legacy single-recipient path.","items":{"type":"string"},"type":"array"},"text":{"type":"string"}},"required":["target","text"],"title":"WhisperPayload","type":"object"},
  ChatAckPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C acknowledgement for a chat or whisper frame: correlates the client's\nstable id, carries the authoritative server timestamp and flags whispers\nqueued for offline delivery. Failures arrive as `ErrorPayload { id }`.","properties":{"id":{"type":"string"},"offline":{"default":false,"description":"True when a whisper was queued in the recipient's RAM inbox (delivered\non their next join), false for immediate chat/online-whisper delivery.\nFor group whispers: true when at least one recipient copy was\nqueued offline (retries reuse the original ack).","type":"boolean"},"ts":{"format":"uint64","minimum":0,"type":"integer"}},"required":["id","ts"],"title":"ChatAckPayload","type":"object"},
  ChatEditOutPayload: {"$defs":{"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C broadcast edit notice for a live chat or DM message (sent to the\nchannel/thread audience, including the author's session so they converge).","properties":{"edited_ts":{"format":"uint64","minimum":0,"type":"integer"},"id":{"type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"room":{"default":"","type":"string"},"text":{"type":"string"},"thread_key":{"type":"string"}},"required":["kind","id","text","edited_ts"],"title":"ChatEditOutPayload","type":"object"},
  ChatEditPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S edit of an own live chat message.","properties":{"id":{"type":"string"},"text":{"type":"string"}},"required":["id","text"],"title":"ChatEditPayload","type":"object"},
  ChatDeleteOutPayload: {"$defs":{"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C broadcast deletion notice for a live chat or DM message.","properties":{"id":{"type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"room":{"default":"","type":"string"},"thread_key":{"type":"string"}},"required":["kind","id"],"title":"ChatDeleteOutPayload","type":"object"},
  ChatDeletePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S deletion of an own live chat message.","properties":{"id":{"type":"string"}},"required":["id"],"title":"ChatDeletePayload","type":"object"},
  ReactionOutPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C reaction toggle broadcast: `count` is the authoritative post-change\ntotal for `(target, emoji)` and `from` identifies the reacting session so\neach client can update its own `mine` flag.","properties":{"add":{"type":"boolean"},"count":{"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"from":{"type":"string"},"hue":{"type":"string"},"name":{"type":"string"},"target":{"type":"string"},"thread_key":{"type":"string"}},"required":["target","emoji","add","from","name","hue","count"],"title":"ReactionOutPayload","type":"object"},
  ReactionPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S toggle of an allowed emoji reaction on a chat or DM note.","properties":{"add":{"default":false,"type":"boolean"},"emoji":{"type":"string"},"target":{"type":"string"}},"required":["target","emoji"],"title":"ReactionPayload","type":"object"},
  ChatSearchPayload: {"$defs":{"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S search over retained history for an accessible DM thread.\n`Everyone` is no longer used (`world_chat_disabled`).","properties":{"channel":{"$ref":"#/$defs/ChatKind"},"limit":{"default":0,"description":"Requested hit count (0 = server default; clamped to max).","format":"uint32","minimum":0,"type":"integer"},"query":{"type":"string"},"room":{"default":"","description":"Region id for Region searches; empty = sender's current Region.","type":"string"},"thread_key":{"description":"Canonical DM thread key when searching a `Messages` thread.","type":"string"}},"required":["channel","query"],"title":"ChatSearchPayload","type":"object"},
  ChatSearchResultsPayload: {"$defs":{"AttachmentWire":{"description":"Image attachment metadata. Bytes are uploaded via POST /attachments\n(authenticated, bounded); chat notes reference the opaque id and readers\nfetch GET /attachments/{id}.","properties":{"height":{"format":"uint32","minimum":0,"type":"integer"},"id":{"type":"string"},"mime":{"type":"string"},"width":{"format":"uint32","minimum":0,"type":"integer"}},"required":["id","mime","width","height"],"type":"object"},"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"},"ChatOutPayload":{"description":"S→C chat: server-stamped with the sender's display data, stable id and\nwall-clock epoch-ms timestamp for ordering/metadata display.","properties":{"attachment":{"anyOf":[{"$ref":"#/$defs/AttachmentWire"},{"type":"null"}],"description":"Attached image metadata when the note carries an image."},"edited_ts":{"description":"Wall-clock epoch-ms of the last edit (0/absent = never edited).","format":"uint64","minimum":0,"type":"integer"},"hue":{"type":"string"},"id":{"default":"","type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"name":{"type":"string"},"reactions":{"description":"Aggregated reactions for the requester (count + whether they\nreacted with this emoji); absent/empty when none.","items":{"$ref":"#/$defs/ChatReactionWire"},"type":"array"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"},"thread_key":{"description":"Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items.","type":"string"},"ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable author handle (additive; enables accurate own-message\nactions on reloaded history when display names collide).","type":"string"}},"required":["kind","text","name","hue"],"type":"object"},"ChatReactionWire":{"properties":{"count":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"mine":{"default":false,"type":"boolean"}},"required":["emoji"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C retained-history search results, newest first (each hit is a full\n`ChatOutPayload` with edited/reaction/attachment metadata populated).","properties":{"channel":{"$ref":"#/$defs/ChatKind"},"items":{"items":{"$ref":"#/$defs/ChatOutPayload"},"type":"array"},"query":{"description":"Echo of the trimmed query that produced these results.","type":"string"},"room":{"default":"","type":"string"},"thread_key":{"description":"Canonical DM thread key when results belong to `Messages`.","type":"string"},"truncated":{"default":false,"description":"True when more retained matches exist beyond the returned limit.","type":"boolean"}},"required":["channel","query","items"],"title":"ChatSearchResultsPayload","type":"object"},
  HistoryRequestPayload: {"$defs":{"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S request for a bounded chat history page. Only Everyone and\nRegion (the sender's current Region) are retained; Nearby/Whispers never.","properties":{"before_seq":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"before_ts":{"default":0,"description":"Exclusive ordering cursor from a prior page (`next_before_*`); 0 = newest.","format":"uint64","minimum":0,"type":"integer"},"channel":{"$ref":"#/$defs/ChatKind"},"limit":{"default":0,"description":"Requested page size (0 = server default; clamped to the max).","format":"uint32","minimum":0,"type":"integer"},"room":{"default":"","description":"Region id (ignored/empty for Everyone; must match the sender's region).","type":"string"}},"required":["channel"],"title":"HistoryRequestPayload","type":"object"},
  HistoryPagePayload: {"$defs":{"AttachmentWire":{"description":"Image attachment metadata. Bytes are uploaded via POST /attachments\n(authenticated, bounded); chat notes reference the opaque id and readers\nfetch GET /attachments/{id}.","properties":{"height":{"format":"uint32","minimum":0,"type":"integer"},"id":{"type":"string"},"mime":{"type":"string"},"width":{"format":"uint32","minimum":0,"type":"integer"}},"required":["id","mime","width","height"],"type":"object"},"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"},"ChatOutPayload":{"description":"S→C chat: server-stamped with the sender's display data, stable id and\nwall-clock epoch-ms timestamp for ordering/metadata display.","properties":{"attachment":{"anyOf":[{"$ref":"#/$defs/AttachmentWire"},{"type":"null"}],"description":"Attached image metadata when the note carries an image."},"edited_ts":{"description":"Wall-clock epoch-ms of the last edit (0/absent = never edited).","format":"uint64","minimum":0,"type":"integer"},"hue":{"type":"string"},"id":{"default":"","type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"name":{"type":"string"},"reactions":{"description":"Aggregated reactions for the requester (count + whether they\nreacted with this emoji); absent/empty when none.","items":{"$ref":"#/$defs/ChatReactionWire"},"type":"array"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"},"thread_key":{"description":"Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items.","type":"string"},"ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable author handle (additive; enables accurate own-message\nactions on reloaded history when display names collide).","type":"string"}},"required":["kind","text","name","hue"],"type":"object"},"ChatReactionWire":{"properties":{"count":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"mine":{"default":false,"type":"boolean"}},"required":["emoji"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C bounded history page, ascending oldest→newest. `next_before_*` is the\nopaque cursor for the next older page; sent at join time (recent page)\nand in response to a History request.","properties":{"channel":{"$ref":"#/$defs/ChatKind"},"has_more":{"default":false,"type":"boolean"},"items":{"items":{"$ref":"#/$defs/ChatOutPayload"},"type":"array"},"next_before_seq":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"next_before_ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"room":{"default":"","type":"string"}},"required":["channel","items"],"title":"HistoryPagePayload","type":"object"},
  DmThreadsPayload: {"$defs":{"DmThreadWire":{"description":"Summary row for the user's `Messages` inbox (1:1 or Group DM).","properties":{"is_group":{"default":false,"type":"boolean"},"last_has_attachment":{"default":false,"type":"boolean"},"last_hue":{"default":"","type":"string"},"last_text":{"default":"","type":"string"},"last_ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"last_username":{"default":"","type":"string"},"last_who":{"default":"","type":"string"},"members":{"default":[],"items":{"type":"string"},"type":"array"},"thread_key":{"type":"string"}},"required":["thread_key"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"threads":{"items":{"$ref":"#/$defs/DmThreadWire"},"type":"array"}},"required":["threads"],"title":"DmThreadsPayload","type":"object"},
  DmThreadsRequestPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","title":"DmThreadsRequestPayload","type":"object"},
  DmHistoryRequestPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"before_seq":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"before_ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"limit":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"thread_key":{"type":"string"}},"required":["thread_key"],"title":"DmHistoryRequestPayload","type":"object"},
  DmHistoryPagePayload: {"$defs":{"AttachmentWire":{"description":"Image attachment metadata. Bytes are uploaded via POST /attachments\n(authenticated, bounded); chat notes reference the opaque id and readers\nfetch GET /attachments/{id}.","properties":{"height":{"format":"uint32","minimum":0,"type":"integer"},"id":{"type":"string"},"mime":{"type":"string"},"width":{"format":"uint32","minimum":0,"type":"integer"}},"required":["id","mime","width","height"],"type":"object"},"ChatKind":{"enum":["everyone","nearby","region"],"type":"string"},"ChatOutPayload":{"description":"S→C chat: server-stamped with the sender's display data, stable id and\nwall-clock epoch-ms timestamp for ordering/metadata display.","properties":{"attachment":{"anyOf":[{"$ref":"#/$defs/AttachmentWire"},{"type":"null"}],"description":"Attached image metadata when the note carries an image."},"edited_ts":{"description":"Wall-clock epoch-ms of the last edit (0/absent = never edited).","format":"uint64","minimum":0,"type":"integer"},"hue":{"type":"string"},"id":{"default":"","type":"string"},"kind":{"$ref":"#/$defs/ChatKind"},"name":{"type":"string"},"reactions":{"description":"Aggregated reactions for the requester (count + whether they\nreacted with this emoji); absent/empty when none.","items":{"$ref":"#/$defs/ChatReactionWire"},"type":"array"},"reply_to":{"description":"Optional parent message id for quote-replies.","type":"string"},"text":{"type":"string"},"thread_key":{"description":"Canonical DM thread key (`dm:a:b` or `group:<id>`) on DM items.","type":"string"},"ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable author handle (additive; enables accurate own-message\nactions on reloaded history when display names collide).","type":"string"}},"required":["kind","text","name","hue"],"type":"object"},"ChatReactionWire":{"properties":{"count":{"default":0,"format":"uint32","minimum":0,"type":"integer"},"emoji":{"type":"string"},"mine":{"default":false,"type":"boolean"}},"required":["emoji"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"has_more":{"default":false,"type":"boolean"},"items":{"items":{"$ref":"#/$defs/ChatOutPayload"},"type":"array"},"members":{"default":[],"items":{"type":"string"},"type":"array"},"next_before_seq":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"next_before_ts":{"default":0,"format":"uint64","minimum":0,"type":"integer"},"thread_key":{"type":"string"}},"required":["thread_key","items"],"title":"DmHistoryPagePayload","type":"object"},
  TypingOutPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"Ephemeral S→C typing status broadcast.","properties":{"from":{"type":"string"},"hue":{"type":"string"},"name":{"type":"string"},"scope":{"type":"string"},"thread_key":{"type":"string"},"typing":{"default":false,"type":"boolean"},"username":{"default":"","type":"string"}},"required":["from","name","hue","scope"],"title":"TypingOutPayload","type":"object"},
  TypingPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"Ephemeral C→S typing status inside Here (`region`/`nearby`) or DM.","properties":{"scope":{"type":"string"},"thread_key":{"type":"string"},"typing":{"default":false,"type":"boolean"}},"required":["scope"],"title":"TypingPayload","type":"object"},
  PokeOutPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"from":{"type":"string"},"hue":{"type":"string"},"name":{"type":"string"}},"required":["from","name","hue"],"title":"PokeOutPayload","type":"object"},
  PokePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"target":{"type":"string"}},"required":["target"],"title":"PokePayload","type":"object"},
  ClaimPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"region":{"type":"string"}},"required":["region"],"title":"ClaimPayload","type":"object"},
  ClaimsPayload: {"$defs":{"ClaimWire":{"properties":{"admitted":{"default":[],"description":"Durable handles currently admitted to a locked pod (RAM per\nlock episode; empty when unlocked/legacy).","items":{"type":"string"},"type":"array"},"locked":{"default":false,"description":"Pod lock state persisted with the claim (additive, legacy=false).","type":"boolean"},"owner":{"$ref":"#/$defs/OwnerWire"},"regionId":{"type":"string"}},"required":["regionId","owner"],"type":"object"},"OwnerWire":{"properties":{"hue":{"type":"string"},"name":{"type":"string"}},"required":["name","hue"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"list":{"items":{"$ref":"#/$defs/ClaimWire"},"type":"array"},"mine":{"default":null,"description":"Recipient's own claimed pod regionId (personalized per frame), if any.","type":["string","null"]}},"required":["list"],"title":"ClaimsPayload","type":"object"},
  PodLockPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"locked":{"default":false,"type":"boolean"},"region":{"type":"string"}},"required":["region"],"title":"PodLockPayload","type":"object"},
  KnockPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"region":{"type":"string"}},"required":["region"],"title":"KnockPayload","type":"object"},
  KnockOutPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"from":{"description":"Requester's live participant id.","type":"string"},"hue":{"type":"string"},"name":{"type":"string"},"region":{"type":"string"},"username":{"description":"Requester's durable account handle.","type":"string"}},"required":["region","from","username","name","hue"],"title":"KnockOutPayload","type":"object"},
  KnockResultPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"accepted":{"type":"boolean"},"by":{"description":"Owner display label (who admitted/declined).","type":"string"},"region":{"type":"string"}},"required":["region","accepted","by"],"title":"KnockResultPayload","type":"object"},
  PodGuestPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"admitted":{"default":false,"type":"boolean"},"region":{"type":"string"},"target":{"description":"Target participant's durable username.","type":"string"}},"required":["region","target"],"title":"PodGuestPayload","type":"object"},
  PodDecorSetPayload: {"$defs":{"PodDecorDoc":{"description":"Room-relative customization overlay for a single Home pod.","properties":{"baseChairAccent":{"type":["string","null"]},"baseDeskFacing":{"description":"Additive cardinal facing override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"baseDeskPos":{"anyOf":[{"$ref":"#/$defs/PodPointWire"},{"type":"null"}],"description":"Additive room-relative center position override for the pod's default\ndesk. Omitted when unset so legacy persisted docs stay byte-compatible."},"baseDeskStyle":{"description":"Additive accent style override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"basePlantVariant":{"type":["string","null"]},"floorTheme":{"type":["string","null"]},"ground":{"default":[],"items":{"$ref":"#/$defs/PodGroundItemWire"},"type":"array"},"hiddenBaseProps":{"items":{"type":"string"},"type":"array"},"hideBaseChair":{"description":"Additive Home pod chair mobility flag: mirrors the legacy base chair\nwith a movable ground chair. Defaults to false and is omitted when\nfalse so older persisted docs stay byte-compatible for rollback.","type":"boolean"},"hideBasePlant":{"default":false,"type":"boolean"},"hideBaseWallArt":{"default":false,"type":"boolean"},"rug":{"anyOf":[{"$ref":"#/$defs/PodRugWire"},{"type":"null"}]},"tabletop":{"default":[],"items":{"$ref":"#/$defs/PodTabletopItemWire"},"type":"array"},"v":{"default":1,"format":"uint8","maximum":255,"minimum":0,"type":"integer"},"wall":{"default":[],"items":{"$ref":"#/$defs/PodWallItemWire"},"type":"array"}},"type":"object"},"PodGroundItemWire":{"properties":{"accent":{"type":["string","null"]},"facing":{"type":["string","null"]},"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"},"PodPointWire":{"description":"Room-relative center position override for a Home pod's default desk.","properties":{"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["x","y"],"type":"object"},"PodRugWire":{"properties":{"h":{"format":"double","type":"number"},"pattern":{"type":"string"},"theme":{"type":"string"},"w":{"format":"double","type":"number"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["pattern","theme","x","y","w","h"],"type":"object"},"PodTabletopItemWire":{"properties":{"dx":{"format":"double","type":"number"},"dy":{"format":"double","type":"number"},"id":{"type":"string"},"object":{"type":"string"},"support":{"type":"string"},"variant":{"type":["string","null"]}},"required":["id","object","support","dx","dy"],"type":"object"},"PodWallItemWire":{"properties":{"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"decor":{"$ref":"#/$defs/PodDecorDoc"},"expectedRev":{"format":"uint64","minimum":0,"type":"integer"},"region":{"type":"string"}},"required":["region","expectedRev","decor"],"title":"PodDecorSetPayload","type":"object"},
  PodDecorResetPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"expectedRev":{"format":"uint64","minimum":0,"type":["integer","null"]},"region":{"type":"string"}},"required":["region"],"title":"PodDecorResetPayload","type":"object"},
  PodDecorPayload: {"$defs":{"PodDecorDoc":{"description":"Room-relative customization overlay for a single Home pod.","properties":{"baseChairAccent":{"type":["string","null"]},"baseDeskFacing":{"description":"Additive cardinal facing override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"baseDeskPos":{"anyOf":[{"$ref":"#/$defs/PodPointWire"},{"type":"null"}],"description":"Additive room-relative center position override for the pod's default\ndesk. Omitted when unset so legacy persisted docs stay byte-compatible."},"baseDeskStyle":{"description":"Additive accent style override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"basePlantVariant":{"type":["string","null"]},"floorTheme":{"type":["string","null"]},"ground":{"default":[],"items":{"$ref":"#/$defs/PodGroundItemWire"},"type":"array"},"hiddenBaseProps":{"items":{"type":"string"},"type":"array"},"hideBaseChair":{"description":"Additive Home pod chair mobility flag: mirrors the legacy base chair\nwith a movable ground chair. Defaults to false and is omitted when\nfalse so older persisted docs stay byte-compatible for rollback.","type":"boolean"},"hideBasePlant":{"default":false,"type":"boolean"},"hideBaseWallArt":{"default":false,"type":"boolean"},"rug":{"anyOf":[{"$ref":"#/$defs/PodRugWire"},{"type":"null"}]},"tabletop":{"default":[],"items":{"$ref":"#/$defs/PodTabletopItemWire"},"type":"array"},"v":{"default":1,"format":"uint8","maximum":255,"minimum":0,"type":"integer"},"wall":{"default":[],"items":{"$ref":"#/$defs/PodWallItemWire"},"type":"array"}},"type":"object"},"PodGroundItemWire":{"properties":{"accent":{"type":["string","null"]},"facing":{"type":["string","null"]},"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"},"PodPointWire":{"description":"Room-relative center position override for a Home pod's default desk.","properties":{"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["x","y"],"type":"object"},"PodRugWire":{"properties":{"h":{"format":"double","type":"number"},"pattern":{"type":"string"},"theme":{"type":"string"},"w":{"format":"double","type":"number"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["pattern","theme","x","y","w","h"],"type":"object"},"PodTabletopItemWire":{"properties":{"dx":{"format":"double","type":"number"},"dy":{"format":"double","type":"number"},"id":{"type":"string"},"object":{"type":"string"},"support":{"type":"string"},"variant":{"type":["string","null"]}},"required":["id","object","support","dx","dy"],"type":"object"},"PodWallItemWire":{"properties":{"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"decor":{"anyOf":[{"$ref":"#/$defs/PodDecorDoc"},{"type":"null"}]},"region":{"type":"string"},"rev":{"format":"uint64","minimum":0,"type":"integer"}},"required":["region","rev"],"title":"PodDecorPayload","type":"object"},
  PodDecorSyncPayload: {"$defs":{"PodDecorDoc":{"description":"Room-relative customization overlay for a single Home pod.","properties":{"baseChairAccent":{"type":["string","null"]},"baseDeskFacing":{"description":"Additive cardinal facing override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"baseDeskPos":{"anyOf":[{"$ref":"#/$defs/PodPointWire"},{"type":"null"}],"description":"Additive room-relative center position override for the pod's default\ndesk. Omitted when unset so legacy persisted docs stay byte-compatible."},"baseDeskStyle":{"description":"Additive accent style override for the pod's default desk. Omitted\nwhen unset so legacy persisted docs stay byte-compatible.","type":["string","null"]},"basePlantVariant":{"type":["string","null"]},"floorTheme":{"type":["string","null"]},"ground":{"default":[],"items":{"$ref":"#/$defs/PodGroundItemWire"},"type":"array"},"hiddenBaseProps":{"items":{"type":"string"},"type":"array"},"hideBaseChair":{"description":"Additive Home pod chair mobility flag: mirrors the legacy base chair\nwith a movable ground chair. Defaults to false and is omitted when\nfalse so older persisted docs stay byte-compatible for rollback.","type":"boolean"},"hideBasePlant":{"default":false,"type":"boolean"},"hideBaseWallArt":{"default":false,"type":"boolean"},"rug":{"anyOf":[{"$ref":"#/$defs/PodRugWire"},{"type":"null"}]},"tabletop":{"default":[],"items":{"$ref":"#/$defs/PodTabletopItemWire"},"type":"array"},"v":{"default":1,"format":"uint8","maximum":255,"minimum":0,"type":"integer"},"wall":{"default":[],"items":{"$ref":"#/$defs/PodWallItemWire"},"type":"array"}},"type":"object"},"PodDecorEntryWire":{"properties":{"decor":{"$ref":"#/$defs/PodDecorDoc"},"region":{"type":"string"},"rev":{"format":"uint64","minimum":0,"type":"integer"}},"required":["region","rev","decor"],"type":"object"},"PodGroundItemWire":{"properties":{"accent":{"type":["string","null"]},"facing":{"type":["string","null"]},"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"},"PodPointWire":{"description":"Room-relative center position override for a Home pod's default desk.","properties":{"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["x","y"],"type":"object"},"PodRugWire":{"properties":{"h":{"format":"double","type":"number"},"pattern":{"type":"string"},"theme":{"type":"string"},"w":{"format":"double","type":"number"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["pattern","theme","x","y","w","h"],"type":"object"},"PodTabletopItemWire":{"properties":{"dx":{"format":"double","type":"number"},"dy":{"format":"double","type":"number"},"id":{"type":"string"},"object":{"type":"string"},"support":{"type":"string"},"variant":{"type":["string","null"]}},"required":["id","object","support","dx","dy"],"type":"object"},"PodWallItemWire":{"properties":{"id":{"type":"string"},"object":{"type":"string"},"variant":{"type":["string","null"]},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","object","x","y"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"pods":{"items":{"$ref":"#/$defs/PodDecorEntryWire"},"type":"array"}},"required":["pods"],"title":"PodDecorSyncPayload","type":"object"},
  RelayPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"candidate":{"default":"","type":"string"},"from":{"default":"","description":"Pinned by the relay at forward: the sender's participant id. The C→S\nframe names only the target; the receiver keys its peer connection by\nthe sender. NOTE: this is a COORDINATED-UPGRADE\nfield, not additive — the new client's single-dial flow requires it\n(an old server relays without `from`, and the answer/ICE then have\nno sender to key by). Client and server ship in the same binary, so\ndeploy them together.","type":"string"},"sdp":{"default":"","type":"string"},"target":{"type":"string"}},"required":["target"],"title":"RelayPayload","type":"object"},
  MediaStatePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S media toggle: the wire's presence carries mic/share, but nothing\ntold the server what they are. This frame updates the participant row\n(rides the next presence push, your mic/share state must be\nvisible to peers).","properties":{"mic":{"type":"boolean"},"share":{"type":"boolean"}},"required":["mic","share"],"title":"MediaStatePayload","type":"object"},
  StatusPayload: {"$defs":{"PresenceStatus":{"description":"Additive availability state for presence. Legacy frames omit it\n(default = online). DND suppresses recipient-side notification alerts\nclient-side while messages/unread still arrive.","enum":["online","away","busy","dnd"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S presence status update: availability + short status text.\nThe server trims/validates the text (≤64 glyphs, no control characters),\nstores both on the participant row and they ride the next `presence` push.","properties":{"status":{"$ref":"#/$defs/PresenceStatus","default":"online"},"text":{"default":"","type":"string"}},"title":"StatusPayload","type":"object"},
  StagePayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C authorititative listen-only stage snapshot for the recipient's Region.\nSent when a stage forms/ends, on any speaker/queue change, and to members\nentering an active stage.","properties":{"active":{"default":false,"description":"True while the Region is in listen-only stage mode (>10 occupants in a\nlarge-room all-hands area).","type":"boolean"},"max_speakers":{"default":0,"description":"Maximum concurrent stage speakers (policy constant).","format":"uint32","minimum":0,"type":"integer"},"queue":{"default":[],"description":"Listener session ids waiting for a speaker slot, FIFO order.","items":{"type":"string"},"type":"array"},"region":{"type":"string"},"speakers":{"default":[],"description":"Current stage speaker session ids, ordered.","items":{"type":"string"},"type":"array"}},"required":["region"],"title":"StagePayload","type":"object"},
  StageActionPayload: {"$defs":{"StageAction":{"description":"Listen-only stage action (C→S `stage` frame).","oneOf":[{"const":"raise","description":"A listener asks to join the speaker queue.","type":"string"},{"const":"cancel","description":"A listener withdraws their queued request.","type":"string"},{"const":"yield","description":"A speaker leaves the stage (next queued listener is promoted).","type":"string"}]}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"action":{"$ref":"#/$defs/StageAction"}},"required":["action"],"title":"StageActionPayload","type":"object"},
  ShareRequestPayload: {"$defs":{"ShareRequestAction":{"description":"Request-to-present actions (C→S `share-request` frame).","oneOf":[{"const":"request","description":"Ask the active presenter(s) in my voice scope for permission to share.","type":"string"},{"const":"cancel","description":"Withdraw my pending request before a presenter answers.","type":"string"},{"const":"approve","description":"A current presenter approves `target` (requester session id).","type":"string"},{"const":"deny","description":"A current presenter declines `target` (requester session id).","type":"string"}]}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"action":{"$ref":"#/$defs/ShareRequestAction"},"target":{"default":"","description":"Pending requester session id (required for approve/deny; ignored for\nrequest/cancel).","type":"string"}},"required":["action"],"title":"ShareRequestPayload","type":"object"},
  ShareEventPayload: {"$defs":{"ShareEventKind":{"description":"Server share-request events: `prompt`/`closed` go to active\npresenters, `approved`/`denied` go to the requester, `ended` goes to a\npresenter whose share was stopped by staff.","oneOf":[{"enum":["prompt","closed","approved","denied"],"type":"string"},{"const":"handed_over","description":"Option B hand-over: the requester started sharing with their grant,\nso the previous presenter must stop its capture and release the stage.","type":"string"},{"const":"ended","description":"Staff ended the recipient's active share; `name`/`hue` carry the actor.","type":"string"}]}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"hue":{"default":"","type":"string"},"kind":{"$ref":"#/$defs/ShareEventKind"},"name":{"default":"","type":"string"},"requester":{"description":"Requester's participant id.","type":"string"}},"required":["kind","requester"],"title":"ShareEventPayload","type":"object"},
  AvatarPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S avatar customization: the participant's chosen model style + hue.\nThe server validates shape (style: non-empty, ≤32 chars, a-z0-9-_; hue\nas `hsl(h,55%,45%)` with h ∈ 0..=360) and broadcasts them on presence.\nThe model set itself is a client rendering capability — unknown keys\nfall back client-side, so the server never needs the registry.","properties":{"hue":{"type":"string"},"style":{"type":"string"}},"required":["style","hue"],"title":"AvatarPayload","type":"object"},
  ModPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"target":{"type":"string"}},"required":["target"],"title":"ModPayload","type":"object"},
  BansPayload: {"$defs":{"BanWire":{"properties":{"bannedAt":{"format":"uint64","minimum":0,"type":"integer"},"hue":{"type":"string"},"name":{"description":"Mutable display label snapshot at ban time.","type":"string"},"username":{"description":"Durable account identity for moderation actions (Unban target).","type":"string"}},"required":["username","name","hue","bannedAt"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"rows":{"items":{"$ref":"#/$defs/BanWire"},"type":"array"}},"required":["rows"],"title":"BansPayload","type":"object"},
  BansRequestPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"C→S request for the staff ban ledger (empty payload).","title":"BansRequestPayload","type":"object"},
  RolePayload: {"$defs":{"RoleAction":{"description":"Durable co-moderator role actions (C→S `role`, keeper only).","enum":["grant","revoke"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"action":{"$ref":"#/$defs/RoleAction"},"target":{"description":"Target account's durable username (never a display label).","type":"string"}},"required":["action","target"],"title":"RolePayload","type":"object"},
  RolesPayload: {"$defs":{"RoleWire":{"description":"One co-moderator roster row (S→C `roles`).","properties":{"hue":{"default":"","type":"string"},"name":{"default":"","type":"string"},"username":{"type":"string"}},"required":["username"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"rows":{"items":{"$ref":"#/$defs/RoleWire"},"type":"array"}},"required":["rows"],"title":"RolesPayload","type":"object"},
  ModActionPayload: {"$defs":{"ModerationAction":{"description":"Moderation sanction/lift actions (C→S `mod-action`).","oneOf":[{"enum":["unmute","untimeout"],"type":"string"},{"const":"mute","description":"Server-mute mic/share for an account (staff only).","type":"string"},{"const":"timeout","description":"Timed communications suspension (staff only).","type":"string"},{"const":"end_share","description":"Stop an online presenter's active screen share without muting them\n(staff only; audited moderation action).","type":"string"},{"const":"room_timeout","description":"Pod owner or staff removes/blocks a member from one claimed pod.","type":"string"},{"const":"room_clear","description":"Lift an active room timeout early.","type":"string"}]}},"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"action":{"$ref":"#/$defs/ModerationAction"},"duration_s":{"default":0,"description":"Seconds for Timeout/RoomTimeout (validated 1..=MODERATION_TIMEOUT_MAX).","format":"uint64","minimum":0,"type":"integer"},"region":{"default":"","description":"Claimed pod Region id for RoomTimeout/RoomClear.","type":"string"},"target":{"description":"Target account's durable username.","type":"string"}},"required":["action","target"],"title":"ModActionPayload","type":"object"},
  ModerationPayload: {"$defs":{"RoomTimeoutWire":{"description":"One active room timeout in the recipient's own moderation state.","properties":{"region":{"type":"string"},"timeoutMs":{"format":"uint64","minimum":0,"type":"integer"}},"required":["region","timeoutMs"],"type":"object"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"Authoritative restrictions for the recipient (S→C `moderation`).","properties":{"muted":{"default":false,"type":"boolean"},"roomTimeouts":{"default":[],"description":"Active room-scoped blocks (region + remaining ms).","items":{"$ref":"#/$defs/RoomTimeoutWire"},"type":"array"},"timeoutMs":{"default":0,"description":"Remaining global timeout in ms (0 = none).","format":"uint64","minimum":0,"type":"integer"}},"title":"ModerationPayload","type":"object"},
  SfuGrantPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C short-lived, role-scoped SFU grant (mirrors a LiveKit access\ntoken claim set). `canPublishSources` is strictly microphone + screen\nshare/audio — webcam camera video is permanently excluded.","properties":{"accessToken":{"description":"Signed LiveKit JWT, short-lived; never logged.","type":"string"},"canPublish":{"type":"boolean"},"canPublishSources":{"description":"Explicit publish allow-list (`microphone`, `screen_share`,\n`screen_share_audio`; never `camera`).","items":{"type":"string"},"type":"array"},"canSubscribe":{"type":"boolean"},"expiresAt":{"description":"Unix epoch seconds when the JWT expires.","format":"int64","type":"integer"},"grantId":{"description":"Unique grant id (revocation/bookkeeping correlation; never a secret).","type":"string"},"identity":{"description":"Unique LiveKit participant identity bound to this grant.","type":"string"},"room":{"description":"`(space_id, scope_id)` LiveKit room name.","type":"string"},"scopeId":{"description":"Logical voice scope id (`region:<regionId>`).","type":"string"},"url":{"description":"WebSocket URL of the self-hosted LiveKit Server sidecar.","type":"string"}},"required":["grantId","scopeId","room","identity","url","accessToken","expiresAt","canPublish","canSubscribe","canPublishSources"],"title":"SfuGrantPayload","type":"object"},
  RosterSnapshotPayload: {"$defs":{"PresencePayload":{"properties":{"dir":{"type":"string"},"gone":{"description":"True on the removal frame: the participant left / was kicked / banned —\nclients must drop the avatar and its participant record. Additive since\nv1 (present absent = normal broadcast).","type":"boolean"},"guest":{"description":"Guest-pass visitor badge (lowest rank; additive, legacy=false).","type":"boolean"},"hue":{"type":"string"},"id":{"type":"string"},"mic":{"type":"boolean"},"muted":{"description":"Server-muted mic/share sanction (additive, legacy=false).","type":"boolean"},"name":{"type":"string"},"run":{"type":"boolean"},"seat":{"description":"Additive seat id while this Character is seated (empty = standing).","type":"string"},"share":{"type":"boolean"},"status":{"$ref":"#/$defs/PresenceStatus","description":"Availability state; additive, absent on legacy frames (= online)."},"status_text":{"description":"Short free-form status line; trimmed/validated server-side (≤64 glyphs).","type":"string"},"style":{"description":"The participant's avatar model style (customizer); absent = default.","type":"string"},"timed_out":{"description":"Active timed communications timeout (additive, legacy=false).","type":"boolean"},"uid":{"description":"Compact numeric participant alias used by `pose-batch` entries.\nAbsent/0 on removal frames and legacy peers.","format":"uint64","minimum":0,"type":"integer"},"username":{"description":"Durable account handle (matches GET /members); additive, empty on\nlegacy frames and removal frames.","type":"string"},"x":{"format":"double","type":"number"},"y":{"format":"double","type":"number"}},"required":["id","name","x","y","dir","hue"],"type":"object"},"PresenceStatus":{"description":"Additive availability state for presence. Legacy frames omit it\n(default = online). DND suppresses recipient-side notification alerts\nclient-side while messages/unread still arrive.","enum":["online","away","busy","dnd"],"type":"string"}},"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C chunked peer roster snapshot emitted on join/resync for capable clients.","properties":{"chunk":{"format":"uint32","minimum":0,"type":"integer"},"complete":{"default":false,"type":"boolean"},"peers":{"items":{"$ref":"#/$defs/PresencePayload"},"type":"array"},"seq":{"format":"uint64","minimum":0,"type":"integer"},"totalChunks":{"format":"uint32","minimum":0,"type":"integer"}},"required":["seq","chunk","totalChunks","peers"],"title":"RosterSnapshotPayload","type":"object"},
  DrainingPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"S→C graceful drain notice instructing clients to jitter reconnects.","properties":{"reason":{"default":"","type":"string"},"reconnectMaxMs":{"format":"uint64","minimum":0,"type":"integer"},"reconnectMinMs":{"format":"uint64","minimum":0,"type":"integer"}},"required":["reconnectMinMs","reconnectMaxMs"],"title":"DrainingPayload","type":"object"},
  HbPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","description":"Bidirectional application-level keepalive heartbeat payload.","properties":{"pong":{"default":false,"type":"boolean"},"ts":{"format":"uint64","minimum":0,"type":"integer"}},"required":["ts"],"title":"HbPayload","type":"object"},
  ErrorPayload: {"$schema":"https://json-schema.org/draft/2020-12/schema","properties":{"code":{"type":"string"},"id":{"description":"Correlates chat/whisper rejections with the optimistic pending note's\nstable id; omitted on unrelated errors.","type":"string"},"message":{"type":"string"}},"required":["code","message"],"title":"ErrorPayload","type":"object"},
};

const SERVER_FRAME_SHAPES: Record<ServerFrameKind, string> = {
  "welcome": "WelcomePayload",
  "map-update": "MapUpdatePayload",
  "presence": "PresencePayload",
  "pose-batch": "PoseBatchPayload",
  "scope": "ScopePayload",
  "convo-teardown": "TeardownPayload",
  "chat": "ChatOutPayload",
  "whisper": "WhisperOutPayload",
  "chat-ack": "ChatAckPayload",
  "chat-edit": "ChatEditOutPayload",
  "chat-delete": "ChatDeleteOutPayload",
  "reaction": "ReactionOutPayload",
  "chat-search-results": "ChatSearchResultsPayload",
  "history-page": "HistoryPagePayload",
  "dm-threads": "DmThreadsPayload",
  "dm-history-page": "DmHistoryPagePayload",
  "typing": "TypingOutPayload",
  "poke": "PokeOutPayload",
  "claims": "ClaimsPayload",
  "knock-out": "KnockOutPayload",
  "knock-result": "KnockResultPayload",
  "pod-decor": "PodDecorPayload",
  "pod-decor-sync": "PodDecorSyncPayload",
  "offer": "RelayPayload",
  "answer": "RelayPayload",
  "ice": "RelayPayload",
  "stage": "StagePayload",
  "share-event": "ShareEventPayload",
  "bans": "BansPayload",
  "roles": "RolesPayload",
  "moderation": "ModerationPayload",
  "sfu-grant": "SfuGrantPayload",
  "roster-snapshot": "RosterSnapshotPayload",
  "draining": "DrainingPayload",
  "hb": "HbPayload",
  "error": "ErrorPayload",
};

const FRAME_SHAPES: Record<FrameKind, readonly string[]> = {
  "join": ["JoinPayload"],
  "welcome": ["WelcomePayload"],
  "map-update": ["MapUpdatePayload"],
  "move": ["MovePayload"],
  "presence": ["PresencePayload"],
  "pose-batch": ["PoseBatchPayload"],
  "scope": ["ScopePayload"],
  "convo-teardown": ["TeardownPayload"],
  "chat": ["ChatOutPayload", "ChatPayload"],
  "whisper": ["WhisperOutPayload", "WhisperPayload"],
  "chat-ack": ["ChatAckPayload"],
  "chat-edit": ["ChatEditOutPayload", "ChatEditPayload"],
  "chat-delete": ["ChatDeleteOutPayload", "ChatDeletePayload"],
  "reaction": ["ReactionOutPayload", "ReactionPayload"],
  "chat-search": ["ChatSearchPayload"],
  "chat-search-results": ["ChatSearchResultsPayload"],
  "history": ["HistoryRequestPayload"],
  "history-page": ["HistoryPagePayload"],
  "dm-threads": ["DmThreadsPayload", "DmThreadsRequestPayload"],
  "dm-history": ["DmHistoryRequestPayload"],
  "dm-history-page": ["DmHistoryPagePayload"],
  "typing": ["TypingOutPayload", "TypingPayload"],
  "poke": ["PokeOutPayload", "PokePayload"],
  "claim": ["ClaimPayload"],
  "release": ["ClaimPayload"],
  "claims": ["ClaimsPayload"],
  "pod-lock": ["PodLockPayload"],
  "knock": ["KnockPayload"],
  "knock-out": ["KnockOutPayload"],
  "knock-result": ["KnockResultPayload"],
  "pod-guest": ["PodGuestPayload"],
  "pod-decor-set": ["PodDecorSetPayload"],
  "pod-decor-reset": ["PodDecorResetPayload"],
  "pod-decor": ["PodDecorPayload"],
  "pod-decor-sync": ["PodDecorSyncPayload"],
  "offer": ["RelayPayload"],
  "answer": ["RelayPayload"],
  "ice": ["RelayPayload"],
  "media-state": ["MediaStatePayload"],
  "status": ["StatusPayload"],
  "stage": ["StagePayload", "StageActionPayload"],
  "share-request": ["ShareRequestPayload"],
  "share-event": ["ShareEventPayload"],
  "avatar": ["AvatarPayload"],
  "kick": ["ModPayload"],
  "ban": ["ModPayload"],
  "unban": ["ModPayload"],
  "bans": ["BansPayload", "BansRequestPayload"],
  "role": ["RolePayload"],
  "roles": ["RolesPayload"],
  "mod-action": ["ModActionPayload"],
  "moderation": ["ModerationPayload"],
  "sfu-grant": ["SfuGrantPayload"],
  "roster-snapshot": ["RosterSnapshotPayload"],
  "draining": ["DrainingPayload"],
  "hb": ["HbPayload"],
  "error": ["ErrorPayload"],
};

function matchesSchema(
  value: unknown,
  schema: Record<string, unknown>,
  root: Record<string, unknown>
): boolean {
  const ref = schema["$ref"];
  if (typeof ref === "string") {
    const defs = root["$defs"] as Record<string, Record<string, unknown>> | undefined;
    const name = ref.split("/").pop() ?? "";
    const target = defs?.[name];
    return target ? matchesSchema(value, target, root) : false;
  }
  if (Array.isArray(schema["oneOf"])) {
    return (schema["oneOf"] as Array<Record<string, unknown>>).some((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Array.isArray(schema["anyOf"])) {
    return (schema["anyOf"] as Array<Record<string, unknown>>).some((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Array.isArray(schema["allOf"])) {
    return (schema["allOf"] as Array<Record<string, unknown>>).every((s) =>
      matchesSchema(value, s, root)
    );
  }
  if (Object.prototype.hasOwnProperty.call(schema, "const")) {
    return value === schema["const"];
  }
  if (Array.isArray(schema["enum"])) {
    return (schema["enum"] as unknown[]).some((item) => item === value);
  }
  const type = schema["type"];
  if (Array.isArray(type)) {
    return type.some((t) => matchesSchema(value, { ...schema, type: t }, root));
  }
  if (type === "null") return value === null;
  if (type === "string") return typeof value === "string";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (type === "boolean") return typeof value === "boolean";
  if (type === "array") {
    if (!Array.isArray(value)) return false;
    const items = schema["items"] as Record<string, unknown> | undefined;
    return items ? value.every((v) => matchesSchema(v, items, root)) : true;
  }
  if (type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const obj = value as Record<string, unknown>;
    const props = (schema["properties"] as Record<string, Record<string, unknown>> | undefined) ?? {};
    const required = (schema["required"] as string[] | undefined) ?? [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) return false;
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && !matchesSchema(obj[key], propSchema, root)) {
        return false;
      }
    }
    for (const key of Object.keys(obj)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        if (schema["additionalProperties"] === false) return false;
        if (schema["additionalProperties"] && typeof schema["additionalProperties"] === "object") {
          if (!matchesSchema(obj[key], schema["additionalProperties"] as Record<string, unknown>, root)) {
            return false;
          }
        }
      }
    }
    return true;
  }
  return true;
}

function parseFrameEnvelope(text: string): { kind: string; frame: Record<string, unknown>; payload: Record<string, unknown> } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("bad_frame: invalid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("bad_frame: not an object");
  }
  const frame = raw as Record<string, unknown>;
  if (typeof frame["v"] !== "number" || typeof frame["t"] !== "string") {
    throw new Error("bad_frame: missing v or t");
  }
  if (frame["v"] !== VERSION) throw new Error(`unknown_version ${frame["v"]}`);
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frame)) {
    if (key !== "v" && key !== "t") payload[key] = value;
  }
  return { kind: frame["t"], frame, payload };
}

export function validateServerFramePayload(kind: string, payload: unknown): boolean {
  const shape = (SERVER_FRAME_SHAPES as Record<string, string | undefined>)[kind];
  if (!shape) return false;
  const schema = PAYLOAD_SCHEMAS[shape];
  return !!schema && matchesSchema(payload, schema, schema);
}

/** Parse and validate an inbound S→C frame strictly against server-emitted schemas. */
export function parseServerFrame(text: string): ServerFrame {
  const { kind, frame, payload } = parseFrameEnvelope(text);
  if (!validateServerFramePayload(kind, payload)) {
    throw new Error(`bad_frame: ${kind} payload`);
  }
  return frame as unknown as ServerFrame;
}

/** Serialize an outbound C→S frame with compile-time checked payload shape. */
export function buildClientFrame<K extends ClientFrameKind>(
  kind: K,
  payload: ClientPayloadMap[K]
): string {
  return JSON.stringify({ v: VERSION, t: kind, ...payload });
}

export function validateFramePayload(kind: string, payload: unknown): boolean {
  const shapes = (FRAME_SHAPES as Record<string, readonly string[] | undefined>)[kind];
  if (!shapes) return false;
  return shapes.some((type) => {
    const schema = PAYLOAD_SCHEMAS[type];
    return !!schema && matchesSchema(payload, schema, schema);
  });
}

export function parseFrame(text: string): Frame {
  const { kind, frame, payload } = parseFrameEnvelope(text);
  if (!validateFramePayload(kind, payload)) {
    throw new Error(`bad_frame: ${kind} payload`);
  }
  return frame as unknown as Frame;
}

export function buildFrame(kind: FrameKind, payload: Record<string, unknown>): string {
  return JSON.stringify({ v: VERSION, t: kind, ...payload });
}
