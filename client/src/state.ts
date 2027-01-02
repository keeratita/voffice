// Client-side state — the single source of truth the UI renders from. The
// server is authoritative; this mirrors it for rendering and sends
// validated user actions. Presence/scope/claims/ban facts come from server
// frames; occupancy chips derive from presence against the map (
// "never from scope membership").

import type {
  AttachmentWire,
  ChatReactionWire,
  ClaimWire,
  PodDecorDoc,
  PoseDeltaPayload,
  PresencePayload,
  ScopePayload,
} from "./wire";
import { DEFAULT_STYLE } from "./wire";
import {
  normalizePresenceStatus,
  sanitizeStatusText,
  type PresenceStatus,
} from "./presence";

export interface Participant {
  id: string;
  /** Compact wire alias used by batched `pose-batch` movement frames. */
  uid?: number;
  /** Durable account handle (`@handle` from presence / GET /members). */
  username?: string;
  /** Additive presence: availability + short status note. */
  status?: PresenceStatus;
  statusText?: string;
  name: string;
  hue: string;
  style: string;
  x: number;
  y: number;
  dir: "right" | "left";
  run: boolean;
  mic: boolean;
  share: boolean;
  /** Moderation: server-muted mic/share and timed communications lock. */
  muted?: boolean;
  timedOut?: boolean;
  /** Lowest-rank guest-pass visitor badge. */
  guest?: boolean;
  /** Additive presence: fixture seat id while seated (absent = standing). */
  seat?: string;
  scope: Set<string>;
  scopeRegion: string | null;
  scopeVersion: number;
}

export type ChatMessageStatus = "pending" | "sent" | "failed";

/** Voice role assigned by the server scope policy. */
export type VoiceRole = "active" | "speaker" | "listener";

/** Active listen-only stage snapshot for my Region. */
export interface StageState {
  region: string;
  active: boolean;
  speakers: string[];
  queue: string[];
  maxSpeakers: number;
}

export interface ChatNote {
  /** Stable client/server message id; reused on retry and dedupe. */
  id: string;
  /** Server epoch-ms timestamp (local send time until the ack reconciles). */
  ts: number;
  /** Delivery lifecycle for optimistic notes (received/server notes are sent). */
  status: ChatMessageStatus;
  /** Friendly failure reason shown on a failed own note. */
  error?: string;
  /** Original wire target for retrying a failed whisper (session id or @handle). */
  wireTarget?: string;
  /** Explicit durable targets for retrying a failed group whisper. */
  wireTargets?: string[];
  /** Stable thread id for group whispers (empty/undefined for singles). */
  groupId?: string;
  /** Deduplicated durable handles of all group members (sender + targets). */
  members?: string[];
  kind: "everyone" | "nearby" | "region" | "whisper";
  me: boolean;
  who: string; // sender display name
  hue: string;
  text: string;
  to?: string; // whisper addressee (me=false: who the note was addressed TO by the sender)
  from?: string; // whisper sender id
  room?: string; // region kind: the room the note belongs to (region chat is per-room)
  /** True when a whisper was queued for off-line delivery (ack.offline). */
  offline?: boolean;
  /** Inbound note mentions the signed-in user (toast/alert highlight). */
  mentionsMe?: boolean;
  /** Durable author handle when known (history/search own-message checks). */
  username?: string;
  /** Epoch-ms of the last edit (absent/0 = never edited). */
  editedTs?: number;
  /** Aggregated reactions for this note (server order + viewer `mine`). */
  reactions?: ChatReactionWire[];
  /** Attached image metadata when the note carries an image. */
  attachment?: AttachmentWire;
  /** Canonical DM thread key (`dm:a:b` or `group:<id>`). */
  threadKey?: string;
  /** Optional parent message id for quote-replies. */
  replyTo?: string;
}

/** Client-side cached state for one persistent DM / Group DM thread. */
export interface DmThreadState {
  threadKey: string;
  isGroup: boolean;
  members: string[];
  lastText: string;
  lastWho: string;
  lastUsername: string;
  lastHue: string;
  lastTs: number;
  lastHasAttachment: boolean;
  unread: number;
  notes: ChatNote[];
  historyLoaded: boolean;
  hasMore: boolean;
  nextBeforeTs: number;
  nextBeforeSeq: number;
}

export class ClientState {
  meId: string | null = null;
  meName = "";
  meUsername = "";
  meHue = "";
  meStyle = DEFAULT_STYLE;
  isAdmin = false;
  /** Durable co-moderator role + roster snapshot. */
  isModerator = false;
  /** Guest-pass visitor (lowest rank; profile/roster badge). */
  meGuest = false;
  meEmail: string | null = null;
  meEmailVerified = false;
  mePendingEmail: string | null = null;
  moderators: Array<{ username: string; name: string; hue: string }> = [];
  /** Own restrictions (server-pushed via `moderation`). */
  meMuted = false;
  meTimedOut = false;
  meRoomTimeouts: Array<{ region: string; timeoutMs: number }> = [];
  mapRef = "";
  mapId = "default";
  mapRev = 1;
  meX = 1200;
  meY = 466;
  /** Map spawn for session resets (Boot updates from the layout fixtures). */
  spawnX = 1200;
  spawnY = 466;
  meFacing: "right" | "left" = "right";
  meRun = false;
  micLive = false;
  shareLive = false;
  /** Own session availability/status (server-broadcast via presence). */
  meStatus: PresenceStatus = "online";
  meStatusText = "";
  /** Server-assigned voice role / listen-only lock + stage snapshot. */
  meVoiceRole: VoiceRole = "active";
  meListenOnly = false;
  stage: StageState | null = null;

  home: string | null = null; // claimed regionId
  claims = new Map<string, ClaimWire>(); // regionId → wire row
  podDecor = new Map<string, { rev: number; decor: PodDecorDoc }>(); // regionId → room-relative decor
  banRows: Array<{ username: string; name: string; hue: string; bannedAt: number }> = [];

  // presence-derived: every participant incl. me id
  participants = new Map<string, Participant>();
  // Last rendered position per remote participant for walk/stand delta motion.
  lastMotionPos = new Map<string, { x: number; y: number }>();
  // membership derived from the latest scope frames: id → ids in scope
  scopeOf = new Map<string, Set<string>>();

  chat: Record<"everyone" | "nearby" | "whisper", ChatNote[]> = {
    everyone: [], nearby: [], whisper: [],
  };
  // region chat is per-room: notes are keyed
  // by room id so channels never leak across rooms
  regionChat = new Map<string, ChatNote[]>();
  whisperTo: string | null = null; // single-whisper target (participant id or durable username)
  /** Active group DM durable recipient handles (non-empty = group mode). */
  whisperTargets: string[] = [];
  whisperGroupId: string | null = null;
  /** Persisted DM/Group DM thread inbox + active isolated thread key. */
  dmThreads = new Map<string, DmThreadState>();
  activeThreadKey: string | null = null;

  private byName = new Map<string, string>(); // display name → participant id
  private uidToId = new Map<number, string>(); // pose-batch alias → participant id

  get me(): Participant | null {
    return this.meId ? this.participants.get(this.meId) ?? null : null;
  }

  participantById(id: string): Participant | undefined {
    return this.participants.get(id);
  }

  participantByUid(uid: number): Participant | undefined {
    const id = this.uidToId.get(uid);
    return id ? this.participants.get(id) : undefined;
  }

  participantByName(name: string): Participant | undefined {
    const id = this.byName.get(name);
    return id ? this.participants.get(id) : undefined;
  }

  private trackUid(id: string, previousUid: number | undefined, nextUid: number | undefined): void {
    if (
      previousUid !== undefined &&
      previousUid !== nextUid &&
      this.uidToId.get(previousUid) === id
    ) {
      this.uidToId.delete(previousUid);
    }
    if (nextUid !== undefined) this.uidToId.set(nextUid, id);
  }

  addParticipant(p: Participant): void {
    const previous = this.participants.get(p.id);
    this.trackUid(p.id, previous?.uid, p.uid);
    this.participants.set(p.id, p);
    this.byName.set(p.name, p.id);
    if (!this.scopeOf.has(p.id)) this.scopeOf.set(p.id, new Set());
  }

  removeParticipant(id: string): void {
    const p = this.participants.get(id);
    // delete the byName entry only if it still points at the removed id —
    // a rejoin under the same name maps the name to a NEW id
    if (p && this.byName.get(p.name) === id) this.byName.delete(p.name);
    if (p?.uid !== undefined && this.uidToId.get(p.uid) === id) this.uidToId.delete(p.uid);
    this.participants.delete(id);
    this.scopeOf.delete(id);
    // strip the departed from everyone's scope so the UI can prune them too
    for (const s of this.scopeOf.values()) s.delete(id);
    if (this.whisperTo === id) this.whisperTo = null;
    // Group whisper targets are durable handles, not session ids: keep the
    // group thread addressable while a member briefly reconnects.
  }

  applyPresence(f: PresencePayload): void {
    const uid =
      typeof f.uid === "number" && Number.isSafeInteger(f.uid) && f.uid > 0 ? f.uid : undefined;
    const p = this.participants.get(f.id);
    if (p) {
      if (uid !== undefined) {
        this.trackUid(f.id, p.uid, uid);
        p.uid = uid;
      }
      if (p.name !== f.name) {
        if (this.byName.get(p.name) === p.id) this.byName.delete(p.name);
        this.byName.set(f.name, p.id);
      }
      p.x = f.x;
      p.y = f.y;
      p.dir = f.dir === "left" ? "left" : "right";
      p.run = !!f.run;
      p.mic = !!f.mic;
      p.share = !!f.share;
      p.muted = !!f.muted;
      p.timedOut = !!f.timed_out;
      p.guest = !!f.guest;
      const seat =
        typeof f.seat === "string" && f.seat.length > 0 && f.seat.length <= 64 ? f.seat : "";
      if (seat) p.seat = seat;
      else delete p.seat;
      // server renames are replaced by rejoin; keep name/hue in sync anyway
      p.name = f.name;
      p.hue = f.hue;
      if (f.username) p.username = f.username;
      p.status = normalizePresenceStatus(f.status);
      p.statusText = sanitizeStatusText(f.status_text);
      // `||` not `??`: the wire can carry an empty style (the server's
      // default) — empty must mean the default look, not "keep the old"
      p.style = f.style || DEFAULT_STYLE;
    } else {
      this.addParticipant({
        id: f.id,
        ...(uid !== undefined ? { uid } : {}),
        username: f.username || undefined,
        status: normalizePresenceStatus(f.status),
        statusText: sanitizeStatusText(f.status_text),
        name: f.name,
        hue: f.hue,
        style: f.style || DEFAULT_STYLE,
        x: f.x,
        y: f.y,
        dir: f.dir === "left" ? "left" : "right",
        run: !!f.run,
        mic: !!f.mic,
        share: !!f.share,
        muted: !!f.muted,
        timedOut: !!f.timed_out,
        guest: !!f.guest,
        ...(typeof f.seat === "string" && f.seat.length > 0 && f.seat.length <= 64
          ? { seat: f.seat }
          : {}),
        scope: new Set(),
        scopeRegion: null,
        scopeVersion: 0,
      });
    }
  }

  /** Apply one batched walking pose (position/facing/run only). Invalid
   * finite/type values are ignored and keep the participant's last pose. */
  applyPose(pose: PoseDeltaPayload): Participant | undefined {
    if (!Number.isFinite(pose.x) || !Number.isFinite(pose.y)) return undefined;
    const id = this.uidToId.get(pose.u);
    const p = id ? this.participants.get(id) : undefined;
    if (!p) return undefined;
    p.x = pose.x;
    p.y = pose.y;
    p.dir = pose.d === -1 ? "left" : "right";
    p.run = !!pose.r;
    return p;
  }

  applyScope(id: string, s: ScopePayload): void {
    if (id === this.meId) {
      this.meVoiceRole =
        s.role === "speaker" || s.role === "listener" ? s.role : "active";
      this.meListenOnly = !!s.listen_only;
      if (this.stage && this.stage.region !== (s.region ?? null)) this.stage = null;
    }
    const p = this.participants.get(id);
    if (!p) return;
    // a full frame carries the
    // complete member list — replace the set instead of applying deltas,
    // so a dropped scope diff can never leave the scope permanently stale
    let set: Set<string>;
    if (s.full) {
      set = new Set(s.joined);
    } else {
      set = this.scopeOf.get(id) ?? new Set<string>();
      for (const j of s.joined) set.add(j);
      for (const l of s.left) set.delete(l);
    }
    this.scopeOf.set(id, set);
    p.scopeRegion = s.region;
    p.scopeVersion = s.version;
  }

  setClaims(list: ClaimWire[], mine?: string | null): void {
    this.claims.clear();
    for (const c of list) this.claims.set(c.regionId, c);
    // The server personalizes `mine` by account username; when present it is
    // authoritative (null means I own no pod). Only legacy/unit payloads that
    // omit the field fall back to display-name matching.
    if (mine !== undefined) {
      this.home = mine !== null && this.claims.has(mine) ? mine : null;
      return;
    }
    // adopt my own claim if present; a table without it means it was released
    // (or never claimed) — home must not point at a pod I no longer own
    const fallback = [...this.claims.values()].find((c) => c.owner.name === this.meName);
    this.home = fallback?.regionId ?? null;
  }

  claimOwner(regionId: string): string | null {
    return this.claims.get(regionId)?.owner.name ?? null;
  }

  pushChat(note: ChatNote): void {
    const MAX = 200;
    if (note.kind === "region") {
      const room = note.room ?? "";
      const list = this.regionChat.get(room) ?? [];
      list.push(note);
      if (list.length > MAX) list.shift();
      this.regionChat.set(room, list);
      return;
    }
    const tab = note.kind;
    this.chat[tab].push(note);
    if (this.chat[tab].length > MAX) this.chat[tab].shift();
  }

  /** The current room's region-channel notes (empty when on the open floor). */
  regionNotes(roomId: string | null): ChatNote[] {
    return roomId ? this.regionChat.get(roomId) ?? [] : [];
  }

  /** Merge a bounded history page (oldest→newest) into the right
   * channel, deduping stable message ids, sorting by timestamp and trimming
   * to the same 200-note client bound. Existing compatible notes keep status. */
  mergeChatHistory(kind: "everyone" | "region", room: string | undefined, items: ChatNote[]): boolean {
    const MAX = 200;
    let list: ChatNote[];
    if (kind === "region") {
      const roomId = room ?? "";
      if (!roomId) return false;
      list = this.regionChat.get(roomId) ?? [];
    } else {
      list = this.chat.everyone;
    }
    const byId = new Map<string, ChatNote>();
    for (const note of list) if (note.id) byId.set(note.id, note);
    const fresh: ChatNote[] = [];
    for (const item of items) {
      if (!item.id) continue;
      const existing = byId.get(item.id);
      if (existing) {
        if (existing.status === "pending") {
          existing.status = "sent";
          existing.ts = item.ts;
          existing.offline = item.offline;
        }
        continue;
      }
      byId.set(item.id, item);
      fresh.push(item);
    }
    if (fresh.length === 0) return false;
    // Fresh history pages arrive from the server oldest→newest; sort by
    // timestamp while keeping fresh items before existing on ties (older
    // pages correctly precede the live tail).
    const combined = [...fresh, ...list].filter((n) => n.id);
    const tagged = combined.map((note, i) => ({ note, i }));
    tagged.sort((a, b) => a.note.ts - b.note.ts || a.i - b.i);
    const merged = tagged.map((t) => t.note);
    const trimmed = merged.length > MAX ? merged.slice(merged.length - MAX) : merged;
    if (kind === "region") this.regionChat.set(room ?? "", trimmed);
    else this.chat.everyone = trimmed;
    return true;
  }

  /** Authoritative replacement for an ephemeral Region session
   * page (catch-up/clear). Keeps own pending notes for the room, deletes the
   * room entry when both the page and pending notes are empty. */
  replaceRegionChat(room: string, items: ChatNote[]): boolean {
    if (!room) return false;
    const MAX = 200;
    const prev = this.regionChat.get(room) ?? [];
    const itemIds = new Set(items.filter((n) => !!n.id).map((n) => n.id));
    const pending = prev.filter(
      (note) => note.me && note.status === "pending" && (!note.id || !itemIds.has(note.id))
    );
    const combined: ChatNote[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      if (!item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
    }
    combined.sort((a, b) => a.ts - b.ts);
    const withPending = [...combined, ...pending];
    const trimmed = withPending.length > MAX ? withPending.slice(withPending.length - MAX) : withPending;
    if (trimmed.length === 0) {
      if (!this.regionChat.has(room)) return false;
      this.regionChat.delete(room);
      return true;
    }
    this.regionChat.set(room, trimmed);
    return true;
  }

  /** Find a live note across every channel (and DM threads) by stable id. */
  findChatNote(id: string): ChatNote | undefined {
    if (!id) return undefined;
    for (const tab of ["everyone", "nearby", "whisper"] as const) {
      const found = this.chat[tab].find((note) => note.id === id);
      if (found) return found;
    }
    for (const thread of this.dmThreads.values()) {
      const found = thread.notes.find((note) => note.id === id);
      if (found) return found;
    }
    for (const list of this.regionChat.values()) {
      const found = list.find((note) => note.id === id);
      if (found) return found;
    }
    return undefined;
  }

  /** Roll back/remove a failed or pending own note (optimistic ghost cleanup). */
  removeChatNote(id: string): boolean {
    let removed = false;
    for (const tab of ["everyone", "nearby", "whisper"] as const) {
      const list = this.chat[tab];
      const idx = list.findIndex((note) => note.id === id);
      if (idx >= 0) {
        list.splice(idx, 1);
        removed = true;
      }
    }
    for (const thread of this.dmThreads.values()) {
      const idx = thread.notes.findIndex((note) => note.id === id);
      if (idx >= 0) {
        thread.notes.splice(idx, 1);
        removed = true;
      }
    }
    for (const [room, list] of this.regionChat) {
      const idx = list.findIndex((note) => note.id === id);
      if (idx >= 0) {
        list.splice(idx, 1);
        if (list.length === 0) this.regionChat.delete(room);
        removed = true;
      }
    }
    return removed;
  }

  /** Drop live-session state on sign-out; the lobby re-enters clean. */
  resetSession(): void {
    this.participants.clear();
    this.lastMotionPos.clear();
    this.scopeOf.clear();
    this.claims.clear();
    this.podDecor.clear();
    this.home = null;
    this.banRows = [];
    this.meId = null;
    this.meName = "";
    this.meUsername = "";
    this.meHue = "";
    this.meStyle = DEFAULT_STYLE;
    this.isAdmin = false;
    this.isModerator = false;
    this.meGuest = false;
    this.meEmail = null;
    this.meEmailVerified = false;
    this.mePendingEmail = null;
    this.moderators = [];
    this.meMuted = false;
    this.meTimedOut = false;
    this.meRoomTimeouts = [];
    this.micLive = false;
    this.shareLive = false;
    this.meStatus = "online";
    this.meStatusText = "";
    this.meVoiceRole = "active";
    this.meListenOnly = false;
    this.stage = null;
    this.whisperTo = null;
    this.whisperTargets = [];
    this.whisperGroupId = null;
    this.activeThreadKey = null;
    this.byName = new Map();
    this.uidToId = new Map();
    // Never let the next login inherit the previous user's last position.
    this.meX = this.spawnX;
    this.meY = this.spawnY;
    this.meFacing = "right";
    this.meRun = false;
  }

  /** Drop all chat history (sign-out: a re-entry starts clean). */
  resetChat(): void {
    this.chat = { everyone: [], nearby: [], whisper: [] };
    this.regionChat.clear();
    this.dmThreads.clear();
    this.activeThreadKey = null;
  }
}
