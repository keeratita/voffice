// Wire frame → app dispatch: routes every server frame to the
// state/scene/HUD/media layers. This is the client's single inbound path.
// Payload shapes come from `wire.ts` — the same types the fixtures pin —
// so a wire change is caught by the compiler, not at runtime.

import type { Frame } from "./wire";
import { DEFAULT_STYLE, LIMITS } from "./wire";
import { Connection } from "./connection";
import { ClientState, ChatNote } from "./state";
import type { OfficeUiController } from "./runtime/office-ui-controller";
import type { OfficeScene } from "./runtime/office-scene";
import type { Room } from "./map";
import { Media } from "./media";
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

export function dispatchFrame(app: AppDeps, f: Frame): void {
  const { state, hud, scene, media, conn } = app;
  switch (f.t) {
    case "welcome": {
      const w = f;
      // A new session starts fresh: drop motion-history entries from the
      // previous user/session so the map cannot grow across reconnects.
      previousPos.clear();
      // reconnect: the world is rebuilt from the frames that follow
      // (presence for every current participant, scope for our group) —
      // drop everything from the previous session so departed
      // participants (whose gone frames were emitted while the socket was
      // down and are never replayed) don't linger as ghosts
      for (const id of [...state.participants.keys()]) {
        if (id !== w.id) {
          state.removeParticipant(id);
          scene.removeAvatar(id);
          previousPos.delete(id);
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
        hud.toast("Screen share ended — reconnected", state.meHue);
      }
      if (hadMic) {
        void media.setMic(true).then((ok) => {
          if (!ok) {
            // permission revoked / voice lock while away — don't keep a live
            // badge the server will never confirm, and clear the stale state
            state.micLive = false;
            hud.syncSelfCard();
            hud.toast("Microphone ended — reconnected", state.meHue);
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
        previousPos.delete(p.id);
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
      const c = f as typeof f & Record<string, unknown>;
      // Bidirectional validator accepts both directions at the wire boundary;
      // the inbound dispatcher only consumes the S→C Out shape (name/hue).
      if (typeof c.name !== "string" || typeof c.hue !== "string" || typeof c.text !== "string") {
        break;
      }
      const attachment = parseAttachmentWire(c.attachment);
      const username =
        typeof c.username === "string" && c.username.length > 0 && c.username.length <= 64
          ? c.username
          : undefined;
      const note: ChatNote = {
        id: normalizeMessageId(c.id, "chat"),
        ts: messageTimestamp(c.ts),
        status: "sent",
        kind:
          c.kind === "everyone" || c.kind === "nearby" || c.kind === "region" ? c.kind : "everyone",
        me: false,
        who: c.name,
        hue: c.hue,
        text: c.text,
        ...(username ? { username } : {}),
        ...(attachment ? { attachment } : {}),
        ...(typeof c.reply_to === "string" && c.reply_to ? { replyTo: c.reply_to } : {}),
      };
      hud.onChat(note);
      break;
    }
    case "whisper": {
      const w = f as typeof f & Record<string, unknown>;
      if (
        typeof w.from !== "string" ||
        typeof w.name !== "string" ||
        typeof w.hue !== "string" ||
        typeof w.text !== "string"
      ) {
        break;
      }
      const groupId =
        typeof w.group_id === "string" && w.group_id.length > 0 && w.group_id.length <= 64
          ? w.group_id
          : "";
      const threadKey =
        typeof w.thread_key === "string" && w.thread_key.length > 0 && w.thread_key.length <= 64
          ? w.thread_key
          : "";
      const replyTo =
        typeof w.reply_to === "string" && w.reply_to.length > 0 && w.reply_to.length <= 64
          ? w.reply_to
          : "";
      const username =
        typeof w.username === "string" && w.username.length > 0 && w.username.length <= 64
          ? w.username
          : "";
      const members: string[] = [];
      if (Array.isArray(w.members)) {
        for (const raw of w.members) {
          if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) continue;
          if (members.includes(raw)) continue;
          members.push(raw);
          if (members.length >= LIMITS.dmGroupMax + 1) break;
        }
      }
      const attachment = parseAttachmentWire(w.attachment);
      const note: ChatNote = {
        id: normalizeMessageId(w.id, "whisper"),
        ts: messageTimestamp(w.ts),
        status: "sent",
        kind: "whisper",
        me: false,
        who: w.name,
        hue: w.hue,
        text: w.text,
        from: w.from,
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
      const d = f as typeof f & Record<string, unknown>;
      if (!Array.isArray(d.threads)) break;
      hud.onDmThreads?.(d.threads as unknown as Array<Record<string, unknown>>);
      break;
    }
    case "dm-history-page": {
      const h = f as typeof f & Record<string, unknown>;
      if (typeof h.thread_key !== "string" || !h.thread_key || !Array.isArray(h.items)) break;
      hud.onDmHistoryPage?.({
        threadKey: h.thread_key,
        members: Array.isArray(h.members) ? (h.members as string[]) : [],
        items: h.items as unknown as Array<Record<string, unknown>>,
        hasMore: !!h.has_more,
        nextBeforeTs: typeof h.next_before_ts === "number" ? h.next_before_ts : 0,
        nextBeforeSeq: typeof h.next_before_seq === "number" ? h.next_before_seq : 0,
      });
      break;
    }
    case "typing": {
      const t = f as typeof f & Record<string, unknown>;
      if (typeof t.from !== "string" || typeof t.name !== "string" || typeof t.scope !== "string") {
        break;
      }
      hud.onTyping?.({
        from: t.from,
        username: typeof t.username === "string" ? t.username : "",
        name: t.name,
        scope: t.scope,
        threadKey: typeof t.thread_key === "string" ? t.thread_key : "",
        typing: !!t.typing,
      });
      break;
    }
    case "chat-ack": {
      const ack = f as typeof f & Record<string, unknown>;
      if (typeof ack.id !== "string" || !ack.id || typeof ack.ts !== "number") break;
      hud.onChatAck?.({ id: ack.id, ts: ack.ts, offline: !!ack.offline });
      break;
    }
    case "history-page": {
      const h = f as typeof f & Record<string, unknown>;
      const channel = h.channel === "everyone" || h.channel === "region" ? h.channel : null;
      if (!channel || !Array.isArray(h.items)) break;
      hud.onChatHistory?.({
        channel,
        room: typeof h.room === "string" ? h.room : "",
        items: h.items as unknown as Array<Record<string, unknown>>,
        hasMore: !!h.has_more,
        nextBeforeTs: typeof h.next_before_ts === "number" ? h.next_before_ts : 0,
        nextBeforeSeq: typeof h.next_before_seq === "number" ? h.next_before_seq : 0,
      });
      break;
    }
    case "stage": {
      const s = f as typeof f & Record<string, unknown>;
      if (typeof s.region !== "string" || s.region.length === 0) break;
      const active = !!s.active;
      if (!active) {
        state.stage = null;
      } else {
        const cleanIds = (raw: unknown): string[] => {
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
          typeof s.max_speakers === "number" && Number.isFinite(s.max_speakers)
            ? Math.max(1, Math.min(32, Math.floor(s.max_speakers)))
            : 3;
        state.stage = {
          region: s.region,
          active: true,
          speakers: cleanIds(s.speakers),
          queue: cleanIds(s.queue),
          maxSpeakers,
        };
      }
      hud.syncSelfCard?.();
      break;
    }
    case "share-event": {
      const e = f as typeof f & Record<string, unknown>;
      const kind =
        e.kind === "prompt" ||
        e.kind === "closed" ||
        e.kind === "approved" ||
        e.kind === "denied" ||
        e.kind === "handed_over"
          ? e.kind
          : null;
      if (
        !kind ||
        typeof e.requester !== "string" ||
        e.requester.length === 0 ||
        e.requester.length > 64
      ) {
        break;
      }
      const name = typeof e.name === "string" && e.name.length <= 64 ? e.name : "";
      const hue = typeof e.hue === "string" && e.hue.length <= 64 ? e.hue : "";
      hud.onShareEvent?.({ kind, requester: e.requester, name, hue });
      break;
    }
    case "roles": {
      const r = f as typeof f & Record<string, unknown>;
      if (!Array.isArray(r.rows)) break;
      const rows: Array<{ username: string; name: string; hue: string }> = [];
      for (const raw of r.rows as unknown[]) {
        if (!raw || typeof raw !== "object") continue;
        const row = raw as Record<string, unknown>;
        if (
          typeof row.username !== "string" ||
          row.username.length === 0 ||
          row.username.length > 64
        ) {
          continue;
        }
        const name =
          typeof row.name === "string" && row.name.length <= 64 ? row.name : row.username;
        const hue = typeof row.hue === "string" && row.hue.length <= 64 ? row.hue : "";
        if (rows.some((x) => x.username === row.username)) continue;
        rows.push({ username: row.username, name, hue });
        if (rows.length >= 256) break;
      }
      hud.onRoles(rows);
      break;
    }
    case "moderation": {
      const m = f as typeof f & Record<string, unknown>;
      const muted = m.muted === true;
      const timeoutMs =
        typeof m.timeoutMs === "number" && Number.isFinite(m.timeoutMs) && m.timeoutMs > 0
          ? Math.floor(m.timeoutMs)
          : 0;
      const roomTimeouts: Array<{ region: string; timeoutMs: number }> = [];
      if (Array.isArray(m.roomTimeouts)) {
        for (const raw of m.roomTimeouts as unknown[]) {
          if (!raw || typeof raw !== "object") continue;
          const row = raw as Record<string, unknown>;
          if (
            typeof row.region !== "string" ||
            row.region.length === 0 ||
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
      const e = f as typeof f & Record<string, unknown>;
      if (
        typeof e.id !== "string" ||
        e.id.length === 0 ||
        e.id.length > 64 ||
        typeof e.text !== "string"
      ) {
        break;
      }
      hud.onChatEdit?.({
        id: e.id,
        text: e.text,
        edited_ts: typeof e.edited_ts === "number" ? e.edited_ts : 0,
      });
      break;
    }
    case "chat-delete": {
      const d = f as typeof f & Record<string, unknown>;
      if (typeof d.id !== "string" || d.id.length === 0 || d.id.length > 64) break;
      hud.onChatDelete?.(d.id);
      break;
    }
    case "reaction": {
      const r = f as typeof f & Record<string, unknown>;
      if (
        typeof r.target !== "string" ||
        r.target.length === 0 ||
        r.target.length > 64 ||
        typeof r.emoji !== "string" ||
        typeof r.from !== "string" ||
        typeof r.count !== "number" ||
        !Number.isFinite(r.count)
      ) {
        break;
      }
      hud.onReaction?.({
        target: r.target,
        emoji: r.emoji,
        add: !!r.add,
        from: r.from,
        count: Math.max(0, Math.floor(r.count)),
      });
      break;
    }
    case "chat-search-results": {
      const s = f as typeof f & Record<string, unknown>;
      const channel = s.channel === "everyone" || s.channel === "region" ? s.channel : null;
      if (!channel || !Array.isArray(s.items) || typeof s.query !== "string") break;
      hud.onChatSearchResults?.({
        channel,
        room: typeof s.room === "string" ? s.room : "",
        threadKey: typeof s.thread_key === "string" ? s.thread_key : "",
        query: s.query,
        items: s.items as unknown as Array<Record<string, unknown>>,
        truncated: !!s.truncated,
      });
      break;
    }
    case "poke": {
      const p = f as typeof f & Record<string, unknown>;
      if (typeof p.name !== "string" || typeof p.hue !== "string") break;
      // Silence poke cues entirely (sound, wobble, toast); the
      // sender simply doesn't get an immediate reaction cue.
      if (isDoNotDisturb(state.meStatus)) break;
      // poke wobbles the target (us) + a down-chirp + toast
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
      hud.toast(`${p.name} poked you`, p.hue);
      break;
    }
    case "claims": {
      const c = f;
      hud.onClaims(c.list, c.mine);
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
      const k = f as typeof f & Record<string, unknown>;
      if (
        typeof k.region !== "string" ||
        typeof k.from !== "string" ||
        typeof k.username !== "string" ||
        typeof k.name !== "string" ||
        typeof k.hue !== "string"
      ) {
        break;
      }
      hud.onPodKnock({
        region: k.region,
        from: k.from,
        username: k.username,
        name: k.name,
        hue: k.hue,
      });
      break;
    }
    case "knock-result": {
      const k = f as typeof f & Record<string, unknown>;
      if (
        typeof k.region !== "string" ||
        typeof k.accepted !== "boolean" ||
        typeof k.by !== "string"
      ) {
        break;
      }
      hud.onKnockResult({ region: k.region, accepted: k.accepted, by: k.by });
      break;
    }
    case "bans": {
      const b = f;
      hud.onBans(b.rows);
      break;
    }
    case "error": {
      const e = f as typeof f & { id?: string };
      hud.onError(e);
      break;
    }
    case "offer": {
      const o = f;
      void media
        .onOffer(o)
        .catch(() => hud.toast("Media negotiation hiccup — try again", PALETTE.brass));
      break;
    }
    case "answer": {
      const a = f;
      void media
        .onAnswer(a)
        .catch(() => hud.toast("Media negotiation hiccup — try again", PALETTE.brass));
      break;
    }
    case "ice": {
      const i = f;
      void media
        .onIce({ from: i.from, target: i.target, candidate: i.candidate ?? "" })
        .catch(() => hud.toast("Media negotiation hiccup — try again", PALETTE.brass));
      break;
    }
    case "sfu-grant": {
      void media
        .applySfuGrant(f)
        .catch(() => hud.toast("SFU voice is unavailable — staying on peer mesh", PALETTE.brass));
      break;
    }
    default:
      // unknown frame kinds never wedge the app
      break;
  }
}

/// Stand/walk from position deltas between ticks (small deadband — no stand
/// flicker).
function popMotion(_state: ClientState, id: string, x: number, y: number): "walk" | "stand" {
  const prev = previousPos.get(id);
  previousPos.set(id, { x, y });
  return prev ? (Math.hypot(x - prev.x, y - prev.y) > 3 ? "walk" : "stand") : "stand";
}
const previousPos = new Map<string, { x: number; y: number }>();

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
