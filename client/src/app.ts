// Wire frame → app dispatch: routes every server frame to the
// state/scene/HUD/media layers. This is the client's single inbound path.
// Payload shapes come from `wire.ts` — the same types the fixtures pin —
// so a wire change is caught by the compiler, not at runtime.

import type { ServerFrame } from "./wire";
import { DEFAULT_STYLE, LIMITS } from "./wire";
import { Connection } from "./connection";
import { APP_TOASTS } from "./connectionMessages";
import { ClientState, ChatNote } from "./state";
import type { OfficeUiController } from "./runtime/office-ui-controller";
import type { OfficeScene } from "./runtime/office-scene";
import type { Room } from "./map";
import { Media } from "./media";
import { MEDIA_ERRORS } from "./mediaMessages";
import { chime } from "./audio";
import { hexToGlow, hslToHex, PALETTE } from "./colors";
import { normalizeMessageId, messageTimestamp, parseAttachmentWire } from "./messages";
import { isDoNotDisturb } from "./presence";
import { presenceUiChanged, presenceUiSnapshot } from "./world/presenceUi";
import { filterPoseEntries } from "./world/poseBatch";
import { overlayBridge } from "./app/overlay-bridge";
import { statusBridge } from "./app/status-bridge";

export interface MapUpdateInfo {
  mapId: string;
  mapRev: number;
  mapRef: string;
  fixturesRef: string;
}

export interface AppDeps {
  state: ClientState;
  conn: Connection;
  scene: OfficeScene;
  hud: OfficeUiController;
  media: Media;
  rooms: Room[];
  /** Fetch + apply a published map revision (Map Editor live reload). */
  onMapUpdate?: (info: MapUpdateInfo) => void;
}

/// The viewport voice ring: a soft glow around the
/// screen while a conversation is live; the ring takes the first joiner's hue.
function voiceRing(on: boolean, hue?: string): void {
  // the participant hue arrives as `hsl(h,55%,45%)` — convert before glowing
  // (hexToGlow expects #rrggbb; feeding it hsl produced an invalid color and
  // the ring never rendered)
  const glow = hue ? hexToGlow(hslToHex(hue)) : undefined;
  overlayBridge.setVoiceRing(on, glow);
}

/// True when I'm still in any conversation — the ring stays on until the
/// last one drops. Scope membership IS the conversation: standing in an
/// empty room (scopeRegion set, no members) is not one.
function inAnyConversation(state: ClientState): boolean {
  return (state.scopeOf.get(state.meId ?? "")?.size ?? 0) > 0;
}

function refreshPresenceHud(hud: OfficeUiController): void {
  hud.renderDots();
  hud.renderPlaques();
  hud.regionSign();
}

export function dispatchFrame(app: AppDeps, f: ServerFrame): void {
  const { state, hud, scene, media, conn } = app;
  switch (f.t) {
    case "welcome": {
      const w = f;
      // A new session starts fresh: drop motion-history entries from the
      // previous user/session so the map cannot grow across reconnects.
      state.lastMotionPos.clear();
      // reconnect: the world is rebuilt from the frames that follow
      // (presence for every current participant, scope for our group) —
      // drop everything from the previous session so departed
      // participants (whose gone frames were emitted while the socket was
      // down and are never replayed) don't linger as ghosts
      for (const id of [...state.participants.keys()]) {
        if (id !== w.id) {
          state.removeParticipant(id);
          scene.removeAvatar(id);
          state.lastMotionPos.delete(id);
        }
      }
      state.scopeOf.clear();
      hud.resetTransientShareUi?.();
      // A reconnect or a first connection with a queued customization keeps
      // the locally desired look (mirroring status): the welcome carries the
      // previously persisted row style, which may predate that edit.
      const queuedAvatar = conn.hasQueuedFrame?.("avatar") ?? false;
      const reconnectStyle = state.meId || queuedAvatar ? state.meStyle : null;
      state.meId = w.id;
      state.isAdmin = w.isAdmin;
      state.isModerator = !!w.isModerator;
      state.meMuted = false;
      state.meTimedOut = false;
      state.meRoomTimeouts = [];
      // `||` not `??`: the wire can carry an empty style (the server's
      // default) — empty must mean the default look, not "keep the old"
      state.meStyle = reconnectStyle ?? (w.style || DEFAULT_STYLE);
      // reconnect: the fresh server row starts mic=false and nothing replays
      // our state (the local stream was torn down on drop) — re-assert it so
      // peers don't see us muted until the next toggle. closeAll(true)
      // cleared stale policy flags; the fresh scope frame that follows still
      // governs whether the restored mic may stay live.
      const hadMic = state.micLive;
      const hadShare = state.shareLive;
      if (hadShare) {
        // the share stream is gone; re-prompting for a new pick is worse
        // than dropping the share — reflect it locally and announce it. The
        // server row is cleared once the mic restore settles so the
        // media-state frame carries the final mic/share pair.
        state.shareLive = false;
        hud.syncSelfCard();
        hud.toast(APP_TOASTS.shareEndedReconnect, state.meHue);
      }
      if (hadMic) {
        void media.setMic(true).then((ok) => {
          if (!ok) {
            // permission revoked / voice lock while away — don't keep a live
            // badge the server will never confirm, and clear the stale state
            state.micLive = false;
            hud.syncSelfCard();
            hud.toast(APP_TOASTS.micEndedReconnect, state.meHue);
            conn.sendMediaState(false, state.shareLive);
            return;
          }
          if (hadShare) conn.sendMediaState(state.micLive, false);
        });
      } else if (hadShare) {
        conn.sendMediaState(state.micLive, false);
      }
      // server always re-sends the claim table in welcome; also enroll ME in
      // the participants map so online counts and scope bookkeeping include us
      state.setClaims(w.claims, w.mine);
      state.addParticipant({
        id: w.id,
        username: state.meUsername || undefined,
        status: state.meStatus,
        statusText: state.meStatusText,
        name: state.meName,
        hue: state.meHue,
        style: state.meStyle,
        x: state.meX,
        y: state.meY,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        scope: new Set(),
        scopeRegion: null,
        scopeVersion: 0,
      });
      scene.addAvatar(state.meId, state.meName, state.meHue, state.meX, state.meY, state.meStyle);
      scene.setPeerMedia(state.meId, false, false);
      // Reconnect: the fresh server row starts Online; re-assert any
      // local availability/status text once the join handshake is live.
      if (state.meStatus !== "online" || state.meStatusText) {
        conn.sendStatus?.(state.meStatus, state.meStatusText);
      }
      // Re-assert a customized look that diverged from the persisted welcome
      // row (the queued avatar frame may have expired during a long outage).
      if (reconnectStyle !== null && reconnectStyle !== (w.style || DEFAULT_STYLE)) {
        conn.sendAvatar?.(state.meStyle, state.meHue);
      }
      hud.renderPlaques();
      hud.renderDots();
      // a returning participant's claim becomes the run-home target; the self
      // card must reflect that immediately (claims persist across
      // sessions, the button must not look locked until some later frame)
      hud.syncSelfCard();
      // Reflect the spawn's logical Region immediately (e.g. the wall-less
      // West Lounge) instead of waiting for a later move/presence frame.
      hud.regionSign();
      statusBridge.setGearVisible(w.isAdmin || state.isModerator);
      statusBridge.setEditorVisible(w.isAdmin);
      // The server's authoritative active map revision may differ
      // from the revision fetched at boot (Keeper published during join).
      const serverMapRev = w.mapRev ?? null;
      const serverMapId = w.mapId ?? null;
      if (serverMapId) state.mapId = serverMapId;
      if (w.mapRef) state.mapRef = w.mapRef;
      if (serverMapRev !== null) {
        if (serverMapRev !== state.mapRev && w.mapRef && w.fixturesRef) {
          const nextRev = serverMapRev;
          state.mapRev = nextRev;
          app.onMapUpdate?.({
            mapId: serverMapId ?? state.mapId,
            mapRev: nextRev,
            mapRef: w.mapRef,
            fixturesRef: w.fixturesRef,
          });
        } else {
          state.mapRev = serverMapRev;
        }
      }
      voiceRing(false);
      break;
    }
    case "map-update": {
      const info: MapUpdateInfo = {
        mapId: f.mapId,
        mapRev: f.mapRev,
        mapRef: f.mapRef,
        fixturesRef: f.fixturesRef,
      };
      state.mapId = info.mapId;
      state.mapRev = info.mapRev;
      state.mapRef = info.mapRef;
      app.onMapUpdate?.(info);
      break;
    }
    case "presence": {
      const p = f;
      // a removal frame: the participant left / was kicked / banned — drop the
      // avatar and the participant record (the wire is delta-only; there is
      // no other removal signal). Additive since v1 (absent = normal frame).
      if (p.gone) {
        if (p.id !== state.meId) {
          const wasWhisperTarget = state.whisperTo === p.id;
          media.remotePeerGone(p.id);
          state.removeParticipant(p.id);
          scene.removeAvatar(p.id);
          hud.setPeerInCall(p.id, false, false);
          refreshPresenceHud(hud);
          hud.syncSelfCard();
          if (wasWhisperTarget) hud.clearWhisperTo();
        }
        state.lastMotionPos.delete(p.id);
        return;
      }
      if (p.id === state.meId) {
        // authoritative re-sync of our own position (rejections, joins) —
        // also refresh the participant row: the occupancy chip counts
        // positions from presence and would otherwise
        // under-count by one (my row kept the welcome position)
        const prev = state.participantById(p.id);
        const prevUi = prev ? presenceUiSnapshot(prev, hud.regionIdAt(state.meX, state.meY)) : null;
        state.meX = p.x;
        state.meY = p.y;
        state.applyPresence(p);
        // The server pushes own-position resyncs but never echoes own status
        // changes (presence deltas skip the mover); keep the local status on
        // our own row so the roster/profile stay truthful.
        const me = state.participantById(p.id);
        if (me) {
          me.status = state.meStatus;
          me.statusText = state.meStatusText;
        }
        scene.updateAvatarMotion(
          state.meId,
          p.x,
          p.y,
          p.dir === "left" ? "left" : "right",
          !!p.run,
          p.run ? "walk" : "stand",
          state.participantById(state.meId)?.seat ?? null
        );
        scene.setPeerMedia(state.meId, !!p.mic, !!p.share);
        if (prev && prev.hue !== p.hue) scene.setAvatarHue(state.meId, p.hue);
        if (p.style && prev && prev.style !== p.style) scene.setAvatarStyle(state.meId, p.style);
        const nextUi = me ? presenceUiSnapshot(me, hud.regionIdAt(p.x, p.y)) : null;
        if (nextUi && presenceUiChanged(prevUi, nextUi)) refreshPresenceHud(hud);
        return;
      }
      const known = state.participantById(p.id);
      const prevHue = known?.hue;
      const prevStyle = known?.style;
      const prevName = known?.name;
      const prevShare = known?.share ?? false;
      // Movement-only presence frames are the hot path (20 Hz per moving
      // peer): skip sorted roster/plaque/Region-sign rebuilds unless logical
      // membership or HUD-visible metadata changed.
      const prevUi = known ? presenceUiSnapshot(known, hud.regionIdAt(known.x, known.y)) : null;
      state.applyPresence({
        ...p,
        dir: p.dir === "left" ? "left" : "right",
      });
      const updated = state.participantById(p.id);
      const nextUi = updated ? presenceUiSnapshot(updated, hud.regionIdAt(p.x, p.y)) : null;
      const uiChanged = !known || (nextUi !== null && presenceUiChanged(prevUi, nextUi));
      if (prevName !== undefined && prevName !== p.name) {
        scene.setAvatarName(p.id, p.name);
      }
      // Presence share=false is the authoritative stop signal: remove the
      // remote presenter panel even if the receiver track stayed "live".
      if (prevShare && !p.share) media.remoteShareStopped(p.id);
      if (!known) {
        scene.addAvatar(p.id, p.name, p.hue, p.x, p.y, p.style || DEFAULT_STYLE);
        // scope frames are pushed before a joiner's first presence, so the
        // scope handler's side effects ran before the avatar existed and
        // no-oped — re-derive the in-call state AND the ring hue now that
        // the avatar is here
        if (state.scopeOf.get(state.meId ?? "")?.has(p.id)) {
          hud.setPeerInCall(
            p.id,
            true,
            state.participantById(state.meId ?? "")?.scopeRegion != null
          );
          voiceRing(true, p.hue);
        }
      }
      scene.updateAvatarMotion(
        p.id,
        p.x,
        p.y,
        p.dir === "left" ? "left" : "right",
        !!p.run,
        p.run ? "walk" : popMotion(state, p.id, p.x, p.y),
        state.participantById(p.id)?.seat ?? null
      );
      scene.setPeerMedia(p.id, !!p.mic, !!p.share);
      if (p.style && prevStyle !== p.style) scene.setAvatarStyle(p.id, p.style);
      if (prevHue && prevHue !== p.hue) scene.setAvatarHue(p.id, p.hue);
      if (uiChanged) refreshPresenceHud(hud);
      break;
    }
    case "pose-batch": {
      // Compact per-tick walking poses keyed by participant uID; static
      // metadata, media flags, seats and Region changes still travel as full
      // presence frames. Single-pass bounds filtering + dedupe keeps invalid
      // entries from masking valid poses or teleporting avatars outside the map.
      let hudChanged = false;
      const bounds = scene.mapBounds();
      const mapW = bounds?.w ?? Number.POSITIVE_INFINITY;
      const mapH = bounds?.h ?? Number.POSITIVE_INFINITY;
      for (const pose of filterPoseEntries(f.poses, mapW, mapH)) {
        const known = state.participantByUid(pose.u);
        if (!known || known.id === state.meId) continue;
        const nextDir = pose.d === -1 ? "left" : "right";
        const nextRun = !!pose.r;
        if (
          known.x === pose.x &&
          known.y === pose.y &&
          known.dir === nextDir &&
          known.run === nextRun
        ) {
          continue;
        }
        const prevRegion = hud.regionIdAt(known.x, known.y);
        const updated = state.applyPose(pose);
        if (!updated) continue;
        scene.updateAvatarMotion(
          updated.id,
          updated.x,
          updated.y,
          updated.dir,
          updated.run,
          updated.run ? "walk" : popMotion(state, updated.id, updated.x, updated.y),
          updated.seat ?? null
        );
        if (prevRegion !== hud.regionIdAt(updated.x, updated.y)) hudChanged = true;
      }
      if (hudChanged) refreshPresenceHud(hud);
      break;
    }
    case "scope": {
      const s = f;
      if (state.meId) {
        // a full frame carries the complete member list —
        // derive the actual membership delta so the side effects below
        // (chime, media mesh, in-call rings) fire only for real changes
        const prev = state.scopeOf.get(state.meId) ?? new Set<string>();
        const prevRegion = state.participantById(state.meId)?.scopeRegion ?? null;
        const prevRole = state.meVoiceRole;
        const prevListen = state.meListenOnly;
        state.applyScope(state.meId, s);
        const next = state.scopeOf.get(state.meId) ?? new Set<string>();
        const joined = s.full ? [...next].filter((x) => !prev.has(x)) : s.joined;
        const left = s.full ? [...prev].filter((x) => !next.has(x)) : s.left;
        const me = state.participantById(state.meId);
        const inScope = next.size > 0;
        const inRegion = me?.scopeRegion != null;
        // server scope policy drives listen-only/outside state in the
        // media controller. Outside means neither a Region cohort nor a
        // floor-link conversation (and the controls lock accordingly).
        media.applyVoicePolicy?.(s.role ?? "active", !!s.listen_only, !inScope && !inRegion);
        // Leaving the SFU-backed Region ends its cohort immediately
        // client-side (the server also revokes via Room Service).
        if (me?.scopeRegion !== prevRegion && me?.scopeRegion === null) {
          media.clearSfuGrant?.();
        }
        // a scope gain means a conversation began (they joined us or we joined
        // them) — the chime is the same either way (CONTEXT Conversation chime)
        if (joined.length) {
          if (!s.full && media.preferences.chimeEnabled && !isDoNotDisturb(state.meStatus)) {
            chime(true);
          }
          media.onScopeJoined(joined);
          for (const id of joined) hud.setPeerInCall(id, true, !!s.region);
          // the viewport voice ring lights with the first joiner's hue
          const first = state.participantById(joined[0]);
          voiceRing(true, first?.hue);
          hud.regionSign();
        }
        if (left.length) {
          media.onScopeLeft(left);
          for (const id of left) hud.setPeerInCall(id, false, false);
          if (!inAnyConversation(state)) voiceRing(false);
        }
        // conversation-locked controls: leaving scope (or the region) force-mutes
        // + stops share even when the wire delta is empty (e.g. walking out of
        // a solo Region yields {region:null, joined:[], left:[]}).
        // Server-directed teardown and client discipline both enforce it.
        if (!inScope && !inRegion && (state.micLive || state.shareLive)) {
          media.forceMute();
          hud.forceMute();
          // the server's row still says mic=true — the local force-mute
          // must reach it or peers keep seeing us live (presence pushes
          // carry the stale flag until the next toggle)
          conn.sendMediaState(false, false);
        }
        if (left.length > 0 || !inScope) {
          hud.resetTransientShareUi?.();
        }
        // Membership/eligibility can change without a joined/left delta (solo
        // region exit, floor-group join, listen-only role): keep the self card
        // and controls in sync with the authoritative scope state.
        if (
          joined.length ||
          left.length ||
          !inScope ||
          prevRegion !== (me?.scopeRegion ?? null) ||
          prevRole !== state.meVoiceRole ||
          prevListen !== state.meListenOnly
        ) {
          hud.syncSelfCard();
        }
      }
      hud.renderDots();
      break;
    }
    case "convo-teardown": {
      const t = f;
      media.teardown(t.drop);
      for (const id of t.drop) hud.setPeerInCall(id, false, false);
      if (!inAnyConversation(state)) voiceRing(false);
      break;
    }
    case "chat": {
      if (typeof f.name !== "string" || typeof f.hue !== "string" || typeof f.text !== "string") {
        break;
      }
      const attachment = parseAttachmentWire(f.attachment);
      const username =
        typeof f.username === "string" && f.username.length > 0 && f.username.length <= 64
          ? f.username
          : undefined;
      const note: ChatNote = {
        id: normalizeMessageId(f.id, "chat"),
        ts: messageTimestamp(f.ts),
        status: "sent",
        kind:
          f.kind === "everyone" || f.kind === "nearby" || f.kind === "region" ? f.kind : "everyone",
        me: false,
        who: f.name,
        hue: f.hue,
        text: f.text,
        ...(username ? { username } : {}),
        ...(attachment ? { attachment } : {}),
        ...(f.reply_to ? { replyTo: f.reply_to } : {}),
      };
      hud.onChat(note);
      break;
    }
    case "whisper": {
      if (
        typeof f.from !== "string" ||
        typeof f.name !== "string" ||
        typeof f.hue !== "string" ||
        typeof f.text !== "string"
      ) {
        break;
      }
      const groupId = f.group_id && f.group_id.length <= 64 ? f.group_id : "";
      const threadKey = f.thread_key && f.thread_key.length <= 64 ? f.thread_key : "";
      const replyTo = f.reply_to && f.reply_to.length <= 64 ? f.reply_to : "";
      const username = f.username && f.username.length <= 64 ? f.username : "";
      const members: string[] = [];
      if (Array.isArray(f.members)) {
        for (const raw of f.members) {
          if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) continue;
          if (members.includes(raw)) continue;
          members.push(raw);
          if (members.length >= LIMITS.dmGroupMax + 1) break;
        }
      }
      const attachment = parseAttachmentWire(f.attachment);
      const note: ChatNote = {
        id: normalizeMessageId(f.id, "whisper"),
        ts: messageTimestamp(f.ts),
        status: "sent",
        kind: "whisper",
        me: false,
        who: f.name,
        hue: f.hue,
        text: f.text,
        from: f.from,
        ...(username ? { username } : {}),
        ...(threadKey ? { threadKey } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(attachment ? { attachment } : {}),
        ...(groupId ? { groupId, members } : members.length ? { members } : {}),
      };
      hud.onChat(note);
      break;
    }
    case "dm-threads": {
      if (!Array.isArray(f.threads)) break;
      hud.onDmThreads?.(f.threads);
      break;
    }
    case "dm-history-page": {
      if (!f.thread_key || !Array.isArray(f.items)) break;
      hud.onDmHistoryPage?.({
        threadKey: f.thread_key,
        members: Array.isArray(f.members) ? f.members : [],
        items: f.items,
        hasMore: !!f.has_more,
        nextBeforeTs: typeof f.next_before_ts === "number" ? f.next_before_ts : 0,
        nextBeforeSeq: typeof f.next_before_seq === "number" ? f.next_before_seq : 0,
      });
      break;
    }
    case "typing": {
      if (typeof f.from !== "string" || typeof f.name !== "string" || typeof f.scope !== "string") {
        break;
      }
      hud.onTyping?.({
        from: f.from,
        username: f.username ?? "",
        name: f.name,
        scope: f.scope,
        threadKey: f.thread_key ?? "",
        typing: !!f.typing,
      });
      break;
    }
    case "chat-ack": {
      if (!f.id || typeof f.ts !== "number") break;
      hud.onChatAck?.({ id: f.id, ts: f.ts, offline: !!f.offline });
      break;
    }
    case "history-page": {
      const channel = f.channel === "everyone" || f.channel === "region" ? f.channel : null;
      if (!channel || !Array.isArray(f.items)) break;
      hud.onChatHistory?.({
        channel,
        room: f.room ?? "",
        items: f.items,
        hasMore: !!f.has_more,
        nextBeforeTs: typeof f.next_before_ts === "number" ? f.next_before_ts : 0,
        nextBeforeSeq: typeof f.next_before_seq === "number" ? f.next_before_seq : 0,
      });
      break;
    }
    case "stage": {
      if (!f.region) break;
      if (!f.active) {
        state.stage = null;
      } else {
        const cleanIds = (raw?: readonly string[]): string[] => {
          if (!Array.isArray(raw)) return [];
          const ids: string[] = [];
          for (const item of raw) {
            if (typeof item !== "string" || item.length === 0 || item.length > 64) continue;
            if (ids.includes(item)) continue;
            ids.push(item);
            if (ids.length >= 64) break;
          }
          return ids;
        };
        const maxSpeakers =
          typeof f.max_speakers === "number" && Number.isFinite(f.max_speakers)
            ? Math.max(1, Math.min(32, Math.floor(f.max_speakers)))
            : 3;
        state.stage = {
          region: f.region,
          active: true,
          speakers: cleanIds(f.speakers),
          queue: cleanIds(f.queue),
          maxSpeakers,
        };
      }
      hud.syncSelfCard?.();
      break;
    }
    case "share-event": {
      const kind =
        f.kind === "prompt" ||
        f.kind === "closed" ||
        f.kind === "approved" ||
        f.kind === "denied" ||
        f.kind === "handed_over"
          ? f.kind
          : null;
      if (!kind || !f.requester || f.requester.length > 64) break;
      const name = f.name && f.name.length <= 64 ? f.name : "";
      const hue = f.hue && f.hue.length <= 64 ? f.hue : "";
      hud.onShareEvent?.({ kind, requester: f.requester, name, hue });
      break;
    }
    case "roles": {
      if (!Array.isArray(f.rows)) break;
      const rows: Array<{ username: string; name: string; hue: string }> = [];
      for (const row of f.rows) {
        if (!row || !row.username || row.username.length > 64) continue;
        const name = row.name && row.name.length <= 64 ? row.name : row.username;
        const hue = row.hue && row.hue.length <= 64 ? row.hue : "";
        if (rows.some((x) => x.username === row.username)) continue;
        rows.push({ username: row.username, name, hue });
        if (rows.length >= 256) break;
      }
      hud.onRoles(rows);
      break;
    }
    case "moderation": {
      const muted = f.muted === true;
      const timeoutMs =
        typeof f.timeoutMs === "number" && Number.isFinite(f.timeoutMs) && f.timeoutMs > 0
          ? Math.floor(f.timeoutMs)
          : 0;
      const roomTimeouts: Array<{ region: string; timeoutMs: number }> = [];
      if (Array.isArray(f.roomTimeouts)) {
        for (const row of f.roomTimeouts) {
          if (
            !row ||
            !row.region ||
            row.region.length > 64 ||
            typeof row.timeoutMs !== "number" ||
            !Number.isFinite(row.timeoutMs) ||
            row.timeoutMs <= 0
          ) {
            continue;
          }
          if (roomTimeouts.some((x) => x.region === row.region)) continue;
          roomTimeouts.push({ region: row.region, timeoutMs: Math.floor(row.timeoutMs) });
          if (roomTimeouts.length >= 64) break;
        }
      }
      hud.onModerationState({ muted, timeoutMs, roomTimeouts });
      break;
    }
    case "chat-edit": {
      if (!f.id || f.id.length > 64 || typeof f.text !== "string") break;
      hud.onChatEdit?.({
        id: f.id,
        text: f.text,
        edited_ts: typeof f.edited_ts === "number" ? f.edited_ts : 0,
      });
      break;
    }
    case "chat-delete": {
      if (!f.id || f.id.length > 64) break;
      hud.onChatDelete?.(f.id);
      break;
    }
    case "reaction": {
      if (
        !f.target ||
        f.target.length > 64 ||
        typeof f.emoji !== "string" ||
        typeof f.from !== "string" ||
        typeof f.count !== "number" ||
        !Number.isFinite(f.count)
      ) {
        break;
      }
      hud.onReaction?.({
        target: f.target,
        emoji: f.emoji,
        add: !!f.add,
        from: f.from,
        count: Math.max(0, Math.floor(f.count)),
      });
      break;
    }
    case "chat-search-results": {
      const channel = f.channel === "everyone" || f.channel === "region" ? f.channel : null;
      if (!channel || !Array.isArray(f.items) || typeof f.query !== "string") break;
      hud.onChatSearchResults?.({
        channel,
        room: f.room ?? "",
        threadKey: f.thread_key ?? "",
        query: f.query,
        items: f.items,
        truncated: !!f.truncated,
      });
      break;
    }
    case "poke": {
      if (typeof f.name !== "string" || typeof f.hue !== "string") break;
      if (isDoNotDisturb(state.meStatus)) break;
      if (media.preferences.chimeEnabled) chime(false);
      if (state.meId) {
        const tag = scene.avatarTag(state.meId);
        if (tag) {
          tag.classList.remove("nudged");
          requestAnimationFrame(() => {
            tag.classList.add("nudged");
            setTimeout(() => tag.classList.remove("nudged"), 600);
          });
        }
      }
      hud.toast(APP_TOASTS.pokedYou(f.name), f.hue);
      break;
    }
    case "claims": {
      hud.onClaims(f.list, f.mine);
      break;
    }
    case "pod-decor": {
      hud.onPodDecor(f.region, f.rev, f.decor ?? null);
      break;
    }
    case "pod-decor-sync": {
      hud.onPodDecorSync(f.pods);
      break;
    }
    case "knock-out": {
      if (!f.region || !f.from || !f.username || !f.name || !f.hue) break;
      hud.onPodKnock({
        region: f.region,
        from: f.from,
        username: f.username,
        name: f.name,
        hue: f.hue,
      });
      break;
    }
    case "knock-result": {
      if (!f.region || typeof f.accepted !== "boolean" || typeof f.by !== "string") break;
      hud.onKnockResult({ region: f.region, accepted: f.accepted, by: f.by });
      break;
    }
    case "bans": {
      hud.onBans(f.rows);
      break;
    }
    case "error": {
      hud.onError(f);
      break;
    }
    case "offer": {
      void media
        .onOffer(f)
        .catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
      break;
    }
    case "answer": {
      void media
        .onAnswer(f)
        .catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
      break;
    }
    case "ice": {
      void media
        .onIce({ from: f.from, target: f.target, candidate: f.candidate ?? "" })
        .catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
      break;
    }
    case "sfu-grant": {
      void media
        .applySfuGrant(f)
        .catch(() => hud.toast(MEDIA_ERRORS.sfuUnavailable, PALETTE.brass));
      break;
    }
    default:
      // unknown frame kinds never wedge the app
      break;
  }
}

/// Stand/walk from position deltas between ticks (small deadband — no stand
/// flicker).
function popMotion(state: ClientState, id: string, x: number, y: number): "walk" | "stand" {
  const prev = state.lastMotionPos.get(id);
  state.lastMotionPos.set(id, { x, y });
  return prev ? (Math.hypot(x - prev.x, y - prev.y) > 3 ? "walk" : "stand") : "stand";
}

/// A remote avatar in motion whose presence has been quiet for `settleMs`
/// has settled. The delta heuristic above can't see a stop from one
/// frame: the server broadcasts presence only on change (space.rs
/// push_presence_deltas), so the final frame after a stop is the LAST
/// one — popMotion sees one large delta and keeps the walk cycle running
/// in place forever. The scene's settle pass stands such avatars.
/// `motion === "walk"` covers running too (run is a speed applied while
/// walking — the motion is still "walk"). Exported for unit tests.
export function settleDue(
  now: number,
  lastSeen: number,
  motion: "walk" | "stand",
  settleMs: number
): boolean {
  return motion === "walk" && now - lastSeen > settleMs;
}
