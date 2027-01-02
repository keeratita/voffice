import { DEFAULT_STYLE } from "../wire";
import type { PresencePayload } from "../wire";
import { APP_TOASTS } from "../connectionMessages";
import { chime } from "../audio";
import { isDoNotDisturb } from "../presence";
import { presenceUiChanged, presenceUiSnapshot } from "../world/presenceUi";
import { filterPoseEntries } from "../world/poseBatch";
import { statusBridge } from "../app/status-bridge";
import { voiceBridge } from "../app/voice-bridge";
import {
  inAnyConversation,
  popMotion,
  refreshPresenceHud,
  voiceRing,
  type AppDeps,
  type FrameHandlerMap,
} from "./types";

function applySinglePresence(app: AppDeps, p: PresencePayload): boolean {
  const { state, hud, scene, media } = app;
  if (p.gone) {
    if (p.id !== state.meId) {
      const wasWhisperTarget = state.whisperTo === p.id;
      media.remotePeerGone(p.id);
      voiceBridge.removePeer(p.id);
      state.removeParticipant(p.id);
      scene.removeAvatar(p.id);
      hud.setPeerInCall(p.id, false, false);
      hud.syncSelfCard();
      if (wasWhisperTarget) hud.clearWhisperTo();
    }
    state.lastMotionPos.delete(p.id);
    return true;
  }
  if (p.id === state.meId) {
    const prev = state.participantById(p.id);
    const prevUi = prev ? presenceUiSnapshot(prev, hud.regionIdAt(state.meX, state.meY)) : null;
    state.meX = p.x;
    state.meY = p.y;
    state.applyPresence(p);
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
    return !!(nextUi && presenceUiChanged(prevUi, nextUi));
  }
  const known = state.participantById(p.id);
  const prevHue = known?.hue;
  const prevStyle = known?.style;
  const prevName = known?.name;
  const prevShare = known?.share ?? false;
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
  if (prevShare && !p.share) media.remoteShareStopped(p.id);
  if (!known) {
    scene.addAvatar(p.id, p.name, p.hue, p.x, p.y, p.style || DEFAULT_STYLE);
    if (state.scopeOf.get(state.meId ?? "")?.has(p.id)) {
      hud.setPeerInCall(p.id, true, state.participantById(state.meId ?? "")?.scopeRegion != null);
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
  return uiChanged;
}

export const presenceHandlers: FrameHandlerMap = {
  welcome: (app, w) => {
    const { state, hud, scene, media, conn } = app;
    state.lastMotionPos.clear();
    for (const id of [...state.participants.keys()]) {
      if (id !== w.id) {
        state.removeParticipant(id);
        scene.removeAvatar(id);
        state.lastMotionPos.delete(id);
      }
    }
    state.scopeOf.clear();
    hud.resetTransientShareUi?.();
    const queuedAvatar = conn.hasQueuedFrame?.("avatar") ?? false;
    const reconnectStyle = state.meId || queuedAvatar ? state.meStyle : null;
    state.meId = w.id;
    state.isAdmin = w.isAdmin;
    state.isModerator = !!w.isModerator;
    state.meMuted = false;
    state.meTimedOut = false;
    state.meRoomTimeouts = [];
    state.meStyle = reconnectStyle ?? (w.style || DEFAULT_STYLE);
    const hadMic = state.micLive;
    const hadShare = state.shareLive;
    if (hadShare) {
      state.shareLive = false;
      hud.syncSelfCard();
      hud.toast(APP_TOASTS.shareEndedReconnect, state.meHue);
    }
    if (hadMic) {
      void media.setMic(true).then((ok) => {
        if (!ok) {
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
    if (state.meStatus !== "online" || state.meStatusText) {
      conn.sendStatus?.(state.meStatus, state.meStatusText);
    }
    if (reconnectStyle !== null && reconnectStyle !== (w.style || DEFAULT_STYLE)) {
      conn.sendAvatar?.(state.meStyle, state.meHue);
    }
    hud.renderPlaques();
    hud.renderDots();
    hud.syncSelfCard();
    hud.regionSign();
    statusBridge.setGearVisible(w.isAdmin || state.isModerator);
    statusBridge.setEditorVisible(w.isAdmin);
    const serverMapRev = w.mapRev ?? null;
    const serverMapId = w.mapId ?? null;
    if (serverMapId) state.mapId = serverMapId;
    if (w.mapRef) state.mapRef = w.mapRef;
    if (serverMapRev !== null) {
      if (serverMapRev !== state.mapRev && w.mapRef && w.fixturesRef) {
        state.mapRev = serverMapRev;
        app.onMapUpdate?.({
          mapId: serverMapId ?? state.mapId,
          mapRev: serverMapRev,
          mapRef: w.mapRef,
          fixturesRef: w.fixturesRef,
        });
      } else {
        state.mapRev = serverMapRev;
      }
    }
    voiceRing(false);
  },
  "map-update": (app, f) => {
    const info = {
      mapId: f.mapId,
      mapRev: f.mapRev,
      mapRef: f.mapRef,
      fixturesRef: f.fixturesRef,
    };
    app.state.mapId = info.mapId;
    app.state.mapRev = info.mapRev;
    app.state.mapRef = info.mapRef;
    app.onMapUpdate?.(info);
  },
  presence: (app, p) => {
    if (applySinglePresence(app, p)) refreshPresenceHud(app.hud);
  },
  "roster-snapshot": (app, snap) => {
    if (!Array.isArray(snap.peers)) return;
    let changed = false;
    for (const peer of snap.peers) {
      if (applySinglePresence(app, peer)) changed = true;
    }
    if (changed || snap.complete) refreshPresenceHud(app.hud);
  },
  "pose-batch": (app, f) => {
    const { state, scene, hud } = app;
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
  },
  scope: (app, s) => {
    const { state, hud, media, conn } = app;
    if (state.meId) {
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
      media.applyVoicePolicy?.(s.role ?? "active", !!s.listen_only, !inScope && !inRegion);
      if (me?.scopeRegion !== prevRegion && me?.scopeRegion === null) {
        media.clearSfuGrant?.();
      }
      if (joined.length) {
        if (!s.full && media.preferences.chimeEnabled && !isDoNotDisturb(state.meStatus)) {
          chime(true);
        }
        media.onScopeJoined(joined);
        for (const id of joined) hud.setPeerInCall(id, true, !!s.region);
        const first = state.participantById(joined[0]);
        voiceRing(true, first?.hue);
        hud.regionSign();
      }
      if (left.length) {
        media.onScopeLeft(left);
        for (const id of left) hud.setPeerInCall(id, false, false);
        if (!inAnyConversation(state)) voiceRing(false);
      }
      if (!inScope && !inRegion && (state.micLive || state.shareLive)) {
        media.forceMute();
        hud.forceMute();
        conn.sendMediaState(false, false);
      }
      if (left.length > 0 || !inScope) {
        hud.resetTransientShareUi?.();
      }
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
  },
  "convo-teardown": (app, t) => {
    app.media.teardown(t.drop);
    for (const id of t.drop) app.hud.setPeerInCall(id, false, false);
    if (!inAnyConversation(app.state)) voiceRing(false);
  },
  draining: () => {
    // Reconnect jitter bounds are handled directly by Connection before socket close.
  },
  hb: () => {
    // Keepalive frames are handled directly by Connection.
  },
};
