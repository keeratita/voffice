// DOM chrome: the HUD and chrome that floats over the Canvas2D world.
// button; server-derived strings render via textContent or esc. The scene
// owns the world; this owns the office UI and the lobby.

import { byId, restoreOnboardingHint } from "../dom";
import { fetchWithTimeout } from "../boundedFetch";
import { accountBridge } from "../app/account-bridge";
import { audioBridge } from "../app/audio-bridge";
import { avatarMenuBridge } from "../app/avatar-menu-bridge";
import { cabinetBridge } from "../app/cabinet-bridge";
import {
  chatBridge,
  normalizeMemberHandle,
  type ChatDirectoryUser,
  type ChatReplyGroup,
  type WhisperGroupMember,
} from "../app/chat-bridge";
import { customizerBridge } from "../app/customizer-bridge";
import { selfCardBridge } from "../app/self-card-bridge";
import { statusBridge } from "../app/status-bridge";
import { toastBridge } from "../app/toast-bridge";
import { lobbyBridge } from "../app/lobby-bridge";
import { resetAppSession, setAppOfficeVisible } from "../app/session-bridges";
import { overlayBridge } from "../app/overlay-bridge";
import {
  voiceBridge,
  type VoiceMemberView,
  type VoiceStagePerson,
  type VoiceStageView,
} from "../app/voice-bridge";
import { sendBrowserNotification } from "../notifications";
import { presenterBridge } from "../app/presenter-bridge";
import { chatChime } from "../audio";
import { PALETTE } from "../colors";
import type { ClientState, ChatNote } from "../state";
import type { Connection, ConnectionStatus } from "../connection";
import type { OfficeScene } from "./office-scene";
import type { Media } from "../media";
import type { Region, Room } from "../map";
import { activeRegions, regionName, regionOf } from "../map";
import { unlockAudio } from "../audio";
import { loadHudChrome } from "../art/hudChrome";
import { ZoneCueModel } from "../interaction";
import { PUSH_TO_TALK_KEY_LABEL } from "../ptt";
import {
  isDoNotDisturb,
  normalizePresenceStatus,
  presenceStatusLabel,
  presenceSummary,
  sanitizeStatusText,
  type PresenceStatus,
} from "../presence";
import { SpeakingTracker } from "../speaking";
import { newMessageId, friendlyChatError, CHAT_ERRORS, CHAT_ERROR_REASONS } from "../messages";
import {
  OFFICE_ERRORS,
  OFFICE_LABELS,
  OFFICE_NOTIFICATIONS,
  OFFICE_STATUS,
  OFFICE_TOASTS,
  POD_MESSAGES,
} from "./officeMessages";
import { prepareChatImage, uploadChatAttachment } from "../chat-images";
import { LIMITS, type AttachmentWire } from "../wire";
import { encodeCharacterStyle, type CharacterLook } from "../map/character/catalog";
import { CharacterCompositor, type CharacterAtlas } from "../map/stack/characterCompositor";

import { ChatChannel, type ChatAckInput } from "./chat-channel";
import { OfficeSpeechBubbles } from "./office-speech-bubbles";
import { ShareController } from "./share-controller";
import { PodController } from "./pod-controller";
import { PodDecorController } from "./pod-decor-controller";
import type { PodDecorDoc } from "../wire";
import { plaqueBaseLabel } from "./plaque-labels";

export { plaqueBaseLabel } from "./plaque-labels";

export type { ChatTab } from "../app/chat-bridge";

export type {
  CustomizerStyleField,
  CustomizerTab,
  CustomizerTabDef,
} from "../app/customizer/customizer-model";
export {
  CUSTOMIZER_PREVIEW_DIRECTIONS,
  CUSTOMIZER_TABS,
  styleOptionPreviewLook,
} from "../app/customizer/customizer-model";

export interface OfficeUiControllerOptions {
  state: ClientState;
  conn: Connection;
  scene: OfficeScene;
  media: Media;
  rooms: Room[];
  /** Logical membership Regions from `maps/office.json` (walled rooms plus
   * wall-less open areas; coffee is open floor). Metadata-only legacy fixtures
   * fall back to room regions merged with any panel labels. */
  regions?: Region[];
  /** Boot-critical baked Character atlas (customizer preview compositor). */
  characterAtlas?: CharacterAtlas;
  onSignOut(): void;
}

export class OfficeUiController {
  private state: ClientState;
  private conn: Connection;
  private scene: OfficeScene;
  private media: Media;
  private rooms: Room[];
  /** Active logical Regions used for membership, chat, occupancy and plaques. */
  private regions: Region[];
  private onSignOut: () => void;
  private lastRoster = "";
  private lastOccupied = "";
  private regionFp = ""; // region sign fingerprint — skip unchanged re-renders
  private zoneCueModel: ZoneCueModel;
  private zoneCueTimer: ReturnType<typeof setTimeout> | null = null;
  private characterCueTimer: ReturnType<typeof setTimeout> | null = null;
  private characterCompositor: CharacterCompositor | null = null;
  private readonly chatChannel: ChatChannel;
  private directoryAbort: AbortController | null = null;
  private readonly speakingTracker = new SpeakingTracker();
  private speakingTimer: ReturnType<typeof setInterval> | null = null;
  private voiceSpeaking = new Set<string>();
  private lastSpeakingIds = new Set<string>();
  private voiceFp = "";
  private voiceJoinAnnounced = false;
  /** Last stage Region we announced ("listen-only stage — raise your hand"). */
  private lastStageNoticeKey = "";
  private officeActive = false;
  private readonly speechBubbles = new OfficeSpeechBubbles();

  constructor(opts: OfficeUiControllerOptions) {
    this.state = opts.state;
    this.conn = opts.conn;
    this.scene = opts.scene;
    this.media = opts.media;
    this.rooms = opts.rooms;
    this.regions = activeRegions(opts.rooms, opts.regions ?? []);
    this.onSignOut = opts.onSignOut;
    this.characterCompositor = opts.characterAtlas
      ? new CharacterCompositor(opts.characterAtlas)
      : null;
    const controller = this;
    this.chatChannel = new ChatChannel({
      state: this.state,
      get conn(): Connection {
        return controller.conn;
      },
      toast: (text, hue) => this.toast(text, hue),
      regionAt: (x, y) => this.regionAt(x, y),
      alertChat: (kind, note) => this.alertChat(kind, note),
      onMapBubble: (note) => {
        const senderId = note.me ? this.state.meId : note.username
          ? [...this.state.participants.values()].find((p) => p.username === note.username)?.id ?? null
          : this.state.participantByName(note.who)?.id ?? null;
        if (!senderId) return;
        this.speechBubbles.show(
          senderId,
          note.who,
          note.text || (note.attachment ? OFFICE_LABELS.imagePlaceholder : ""),
          note.hue,
          this.scene.avatarScreenPos(senderId)
        );
      },
    });
    this.zoneCueModel = new ZoneCueModel((regionId) => {
      const region = this.regions.find((r) => r.id === regionId);
      return region ? regionName(region) : regionId;
    });

    this.shareController = new ShareController({
      get state() {
        return controller.state;
      },
      get conn() {
        return controller.conn;
      },
      get media() {
        return controller.media;
      },
      canTalk: () => this.canTalk(),
      toast: (text, hue) => controller.toast(text, hue),
      syncSelfCard: () => controller.syncSelfCard(),
      regionNameOf: (id) => controller.regionNameOf(id),
      regionAt: (x, y) => controller.regionAt(x, y),
    });
    this.podController = new PodController({
      get state() {
        return controller.state;
      },
      get conn() {
        return controller.conn;
      },
      get regions() {
        return controller.regions;
      },
      toast: (text, hue) => controller.toast(text, hue),
      regionAt: (x, y) => controller.regionAt(x, y),
      regionNameOf: (id) => controller.regionNameOf(id),
    });
    this.podDecorController = new PodDecorController({
      get state() {
        return controller.state;
      },
      get conn() {
        return controller.conn;
      },
      rooms: () => controller.scene.currentRooms(),
      fixtures: () => controller.scene.currentFixtures(),
      worldImages: () => controller.scene.currentWorldImages(),
      regionNameOf: (id) => controller.regionNameOf(id),
      toast: (text, hue) => controller.toast(text, hue),
      applyPodDecorVisual: (region, decor) => controller.scene.applyPodDecorVisual(region, decor),
      focusPodCamera: (room, insets) => controller.scene.focusPodCamera(room, insets),
      focusWorldPoint: (wx, wy, insets) => controller.scene.focusWorldPoint?.(wx, wy, insets),
      screenToWorld: (cx, cy) => controller.scene.cameraToWorld(cx, cy),
      setGhostOverlay: (ghost) => controller.scene.setPodDecorGhost(ghost),
    });
    this.scene.setPodDecorInput?.({
      onPointerDown: (wx, wy, cx, cy) =>
        this.podDecorController.handlePointerDown(wx, wy, cx, cy),
      onMove: (wx, wy, cx, cy) => this.podDecorController.handlePointerMove(wx, wy, cx, cy),
      onPointerUp: (wx, wy, cx, cy) =>
        this.podDecorController.handlePointerUp(wx, wy, cx, cy),
      onPointerCancel: () => this.podDecorController.handlePointerCancel(),
      onClick: (wx, wy) => this.podDecorController.handleWorldClick(wx, wy),
      onWorldImagesUpdated: () => this.podDecorController.onWorldImagesUpdated(),
      onScreenProjection: (l, t, w, h, vl, vt, vw, vh) =>
        this.podDecorController.updateSelectedScreenProjection(l, t, w, h, vl, vt, vw, vh),
      onClearScreenProjection: () => this.podDecorController.clearSelectedScreenProjection(),
    });

    customizerBridge.setCompositor(this.characterCompositor);
    customizerBridge.register({
      saveLook: (look) => this.saveCustomizerLook(look),
      invalidLook: () => this.toast(OFFICE_ERRORS.invalidCharacterLook, PALETTE.brass),
      expanded: (expanded) => selfCardBridge.setCustomizerExpanded(expanded),
    });

    audioBridge.register({
      close: () => this.closeAudioSettings(),
      selectDevice: (deviceId) => void this.selectAudioDevice(deviceId),
      setOutputVolume: (volume) => {
        this.media.setOutputVolume(volume);
        this.syncAudioBridge();
      },
      setPushToTalk: (enabled) => {
        this.media.setPushToTalk(enabled);
        this.syncAudioBridge();
      },
      setChimeEnabled: (enabled) => {
        this.media.setChimeEnabled(enabled);
        this.syncAudioBridge();
      },
      setNoiseSuppression: (enabled) => {
        this.media.setNoiseSuppression?.(enabled);
        this.syncAudioBridge();
      },
      setEchoCancellation: (enabled) => {
        this.media.setEchoCancellation?.(enabled);
        this.syncAudioBridge();
      },
    });

    voiceBridge.register({
      stageAction: (action) => {
        if (typeof this.conn.sendStage === "function") this.conn.sendStage(action);
      },
      setPeerMuted: (target, muted) => {
        this.media.setPeerMuted(target, muted);
        const vol = this.media.preferences?.peerVolumes?.get(target) ?? 1;
        const isMuted = this.media.preferences?.peerMuted?.has(target) ?? muted;
        voiceBridge.setPeerPlayback(target, vol, isMuted);
        if (this.avMenuTarget === target) avatarMenuBridge.setPeerPlayback(vol, isMuted);
      },
      setPeerVolume: (target, volume) => {
        this.media.setPeerVolume(target, volume);
        const vol = this.media.preferences?.peerVolumes?.get(target) ?? volume;
        const isMuted = this.media.preferences?.peerMuted?.has(target) ?? false;
        voiceBridge.setPeerPlayback(target, vol, isMuted);
        if (this.avMenuTarget === target) avatarMenuBridge.setPeerPlayback(vol, isMuted);
      },
      whisperPeer: (target) => {
        this.startWhisper(target);
      },
      pokePeer: (target) => {
        this.conn.sendPoke(target);
      },
      openProfile: (target) => {
        this.openAvMenu(target);
      },
      speakingTick: () => this.tickSpeaking(),
    });

    presenterBridge.register({
      selectPresenter: (peerId) => {
        this.media.selectPresenter?.(peerId);
      },
    });

    statusBridge.register({
      claim: () => this.toggleClaim(),
      cabinet: () => cabinetBridge.show(),
      whisper: (id, username) => {
        if (this.state.participantById(id)) this.startWhisper(id);
        else if (username) this.startWhisperMember(username);
        else this.toast(OFFICE_ERRORS.personSteppedOut, this.state.meHue);
      },
      poke: (id) => {
        if (!this.state.participantById(id)) {
          this.toast(OFFICE_ERRORS.notAtDesk, PALETTE.brass);
          return;
        }
        this.conn.sendPoke(id);
      },
      setPresence: (status, text) => this.setOwnPresence(status, text),
      roomTimeout: (region, username) => {
        this.conn.sendModAction("room_timeout", username, { durationS: 300, region });
        const target = [...this.state.participants.values()].find((p) => p.username === username);
        this.toast(
          POD_MESSAGES.removedFromPodForFiveMinutes(
            target?.name ?? username,
            this.podController.podLabel(region)
          ),
          this.state.meHue
        );
      },
      lock: (region, locked) => this.podController.setPodLock(region, locked),
      decorate: (region) => this.podDecorController.open(region),
      knock: (region) => this.podController.knockPod(region),
      respondKnock: (region, username, admit) => this.podController.decideKnock(region, username, admit),
      keeperUnlock: (region) => {
        if (typeof this.conn.sendPodLock !== "function") return;
        this.conn.sendPodLock(region, false);
        this.toast(POD_MESSAGES.keeperUnlocked(this.podController.podLabel(region)), this.state.meHue);
      },
      reconnect: () => this.conn.connect(),
    });

    overlayBridge.register({
      zoomIn: () => this.scene.zoomIn(),
      zoomOut: () => this.scene.zoomOut(),
      zoomFit: () => this.scene.zoomFit(),
      goToCharacter: () => this.scene.goToCharacter(),
      virtualMove: (dx, dy, run) => this.scene.setVirtualInput?.(dx, dy, run),
    });
    // Establish the silent boot baseline now rather than swallowing the first
    // real crossing as an "initial" observation (regionSign is called on
    // movement settle, not necessarily at boot).
    this.zoneCueModel.observe(this.regionAt(this.state.meX, this.state.meY)?.id ?? null);

    accountBridge.register({
      rename: (profile) => this.applyAccountRename(profile),
      signOut: () => void this.signOut(),
      toast: (message, hue) => this.toast(message, hue ?? this.state.meHue),
    });

    chatBridge.register({
      open: () => this.chatChannel.refresh(),
      selectTab: () => this.chatChannel.refresh(),
      send: (text, attachment, replyTo) => {
        if (this.state.meTimedOut) {
          this.toast(OFFICE_ERRORS.chatTimedOutLocked, PALETTE.brass);
          return;
        }
        this.chatChannel.send(text, attachment, replyTo);
      },
      editMessage: (id, text) => {
        this.chatChannel.editMessage(id, text);
      },
      deleteMessage: (id) => {
        this.chatChannel.deleteMessage(id);
      },
      reaction: (id, emoji, add) => {
        this.chatChannel.toggleReaction(id, emoji, add);
      },
      search: (query) => this.chatChannel.search(query),
      uploadAttachment: async (file, scope = "dm", signal): Promise<AttachmentWire> => {
        const prepared = await prepareChatImage(file);
        return uploadChatAttachment(prepared.blob, fetch, scope, signal);
      },
      clearWhisper: () => this.clearWhisperTo(),
      refreshDirectory: () => this.refreshDirectory(),
      whisperMember: (username) => this.startWhisperMember(username),
      whisperGroup: (usernames) => this.startWhisperGroup(usernames),
      replyWhisper: (from, who, group) => this.replyToWhisper(from, who, group),
      selectThread: (threadKey) => this.openDmThread(threadKey),
      backToInbox: () => this.clearWhisperTo(),
      refreshDmThreads: () => this.conn.sendDmThreadsRequest?.(),
      typing: (typing) => this.chatChannel.sendTyping(typing),
      sendQuickChat: (text) => this.sendQuickChat(text),
      retryMessage: (id) => this.chatChannel.retry(id),
      discardMessage: (id) => {
        this.chatChannel.discard(id);
      },
      loadOlderHistory: () => this.chatChannel.loadOlder(),
    });

    cabinetBridge.register({
      open: () => {
        this.refreshCabinetSnapshot();
        // Welcome/presence snapshots do not include banned accounts, so request
        // bans eagerly; the Banned tab count is correct on first cabinet open.
        this.conn.sendBansRequest();
      },
      selectTab: (tab) => {
        this.refreshCabinetSnapshot();
        if (tab === "banned") this.conn.sendBansRequest();
      },
      kick: (person) => {
        this.conn.sendKick(person.id);
        this.toast(OFFICE_TOASTS.kicked(person.name), person.hue);
      },
      ban: (person) => {
        this.conn.sendBan(person.id);
        this.toast(OFFICE_TOASTS.banned(person.name), person.hue);
        this.conn.sendBansRequest();
      },
      unban: (username) => {
        this.conn.sendUnban(username);
        this.conn.sendBansRequest();
      },
      mute: (person, muted) => {
        if (!person.username) return;
        this.conn.sendModAction(muted ? "mute" : "unmute", person.username);
        this.toast(OFFICE_TOASTS.muteChanged(person.name, muted), person.hue);
      },
      timeout: (person, durationS) => {
        if (!person.username) return;
        this.conn.sendModAction("timeout", person.username, { durationS });
        const label =
          durationS >= 3600
            ? OFFICE_LABELS.durationHour
            : durationS >= 900
              ? OFFICE_LABELS.durationFifteenMinutes
              : OFFICE_LABELS.durationFiveMinutes;
        this.toast(OFFICE_TOASTS.timedOutFor(person.name, label), person.hue);
      },
      clearTimeout: (person) => {
        if (!person.username) return;
        this.conn.sendModAction("untimeout", person.username);
        this.toast(OFFICE_TOASTS.timeoutCleared(person.name), person.hue);
      },
      setRole: (person, grant) => {
        if (!person.username || !this.state.isAdmin) return;
        this.conn.sendRoleAction(grant ? "grant" : "revoke", person.username);
        this.toast(
          grant
            ? OFFICE_TOASTS.moderatorGranted(person.name)
            : OFFICE_TOASTS.moderatorRevoked(person.name),
          person.hue
        );
      },
      signOut: () => void this.signOut(),
      toast: (message, hue) => this.toast(message, hue ?? this.state.meHue),
    });

    avatarMenuBridge.register({
      poke: () => {
        const target = this.avMenuTarget;
        if (target) this.conn.sendPoke(target);
        this.closeAvMenu();
      },
      whisper: () => {
        const target = this.avMenuTarget;
        if (target) this.startWhisper(target);
        this.closeAvMenu();
      },
      close: () => this.closeAvMenu(),
      volume: (volume) => {
        const target = this.avMenuTarget;
        if (!target) return;
        this.media.setPeerVolume(target, volume);
        const vol = this.media.preferences?.peerVolumes?.get(target) ?? volume;
        const isMuted = this.media.preferences?.peerMuted?.has(target) ?? false;
        avatarMenuBridge.setPeerPlayback(vol, isMuted);
        voiceBridge.setPeerPlayback(target, vol, isMuted);
      },
      mute: (muted) => {
        const target = this.avMenuTarget;
        if (!target) return;
        this.media.setPeerMuted(target, muted);
        const vol = this.media.preferences?.peerVolumes?.get(target) ?? 1;
        const isMuted = this.media.preferences?.peerMuted?.has(target) ?? muted;
        avatarMenuBridge.setPeerPlayback(vol, isMuted);
        voiceBridge.setPeerPlayback(target, vol, isMuted);
      },
    });

    selfCardBridge.register({
      mic: () => this.toggleMic(),
      share: () => this.shareController.toggleShare(),
      replaceShare: () => this.shareController.replaceShare(),
      toggleShareAudio: () => this.shareController.toggleShareAudio(),
      setShareQuality: (quality) => this.shareController.applyShareQuality(quality),
      respondShareRequest: (id, approve) => this.shareController.respondShareRequest(id, approve),
      cancelShareRequest: () => this.shareController.cancelShareRequest(),
      setSharePinMovement: (pinned) => this.setSharePinMovement(pinned),
      pttDown: () => void this.media.pressPushToTalk(),
      pttUp: () => void this.media.releasePushToTalk(),
      home: () => this.runHome(),
      customizer: () => customizerBridge.show(this.state.meStyle),
      audio: () => void this.openAudioSettings(),
      account: () =>
        accountBridge.show({
          name: this.state.meName,
          hue: this.state.meHue,
          isAdmin: this.state.isAdmin,
        }),
      names: () => {
        const enabled = this.scene.toggleObjectNames();
        selfCardBridge.setNamesPressed(enabled);
        this.characterCue(enabled ? OFFICE_STATUS.objectNamesOn : OFFICE_STATUS.objectNamesOff);
      },
    });

    // decorative baked chrome loads asynchronously; HUD controls stay usable
    // with their DOM/CSS styling and boot-critical skeleton frame meanwhile.
    void loadHudChrome();
    // the ledger starts collapsed — the chat bubble is the resting state
    // (default collapsed behavior); the HUD stays hidden until sign-in.
    resetAppSession();
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    window.addEventListener("keydown", unlockAudio, { once: true });
  }

  // --- screens ----

  /** Apply a successful Angular account rename to the legacy state, scene,
   * plaques, roster dots and self card. */
  private applyAccountRename(profile: { name: string; hue: string; isAdmin: boolean }): void {
    const st = this.state;
    st.meName = profile.name;
    st.meHue = profile.hue;
    st.isAdmin = profile.isAdmin;
    if (st.meId) {
      this.scene.setAvatarHue(st.meId, profile.hue);
      this.scene.setAvatarName(st.meId, profile.name);
      const me = st.participantById(st.meId);
      if (me) {
        me.name = profile.name;
        me.hue = profile.hue;
      }
    }
    this.renderPlaques();
    this.renderDots();
    this.syncSelfCard();
    this.toast(OFFICE_TOASTS.renamed(profile.name), profile.hue);
  }

  /** Restore an existing session from `GET /me` on reload without showing
   * the lobby (the server validates the HttpOnly session cookie). */
  restoreSession(profile: {
    name: string;
    hue: string;
    isAdmin: boolean;
    username?: string;
    isGuest?: boolean;
  }): void {
    if (this.state.meId) return;
    this.enterOffice(
      profile.name,
      profile.hue,
      profile.isAdmin,
      profile.username,
      !!profile.isGuest
    );
  }

  /** Enter the office after Angular lobby auth/restore returns a profile. */
  enterOffice(
    name: string,
    hue: string,
    isAdmin: boolean,
    username?: string,
    isGuest = false
  ): void {
    const st = this.state;
    st.meName = name;
    st.meUsername = username ?? "";
    st.meHue = hue;
    st.isAdmin = isAdmin;
    st.meGuest = isGuest;
    lobbyBridge.hide();
    byId("office").classList.remove("is-hidden");
    restoreOnboardingHint();
    setAppOfficeVisible(true);
    this.officeActive = true;
    this.voiceJoinAnnounced = false;
    this.lastStageNoticeKey = "";
    statusBridge.setSelfPresence(st.meStatus, st.meStatusText);
    this.startSpeakingMonitor();
    this.syncSelfCard();
    // join the space (the scene draws us at the join position)
    this.conn.connect();
    this.toast(OFFICE_TOASTS.welcomeBack(name), hue);
  }

  async signOut(): Promise<void> {
    // Server-side revocation first (cookie + live WS presence): keeps the
    // 7-day cookie from remaining valid after signing out. Bound the request
    // so a stalled network still tears down local media/session promptly.
    try {
      await fetchWithTimeout(
        "/signout",
        { method: "POST", credentials: "same-origin" },
        { timeoutMs: 3_000 }
      );
    } catch {
      // offline/timeout sign-out still tears down the local session below
    }
    this.conn.close();
    // Stop media tracks/connections and hidden overlays (customizer RAF,
    // cabinet, account modal, avatar menu) so a re-login starts clean.
    this.resetTransientShareUi();
    this.media.closeAll();
    this.onSignOut();
    this.cancelDirectoryRequest();
    accountBridge.close();
    const st = this.state;
    for (const id of [...st.participants.keys()]) this.scene.removeAvatar(id);
    st.resetSession();
    st.resetChat();
    st.whisperTo = null;
    resetAppSession();
    this.resetSessionCaches();
    this.avMenuTarget = null;
    this.avMenuReturnFocus = null;
    byId("office").classList.add("is-hidden");
    lobbyBridge.show();
    // Angular's lobby class binding applies on the next signal-driven render;
    // its visibility effect then focuses the login field.
  }

  /** Clear per-session render fingerprints/timers so a re-login at the same
   * spot still publishes its region sign, occupancy, plaques and cues. */
  private resetSessionCaches(): void {
    this.chatChannel.resetHistory();
    this.speechBubbles.clear();
    this.regionFp = "";
    this.lastRoster = "";
    this.lastOccupied = "";
    this.plaquesPublished = false;
    this.micBusy = false;
    this.shareController.resetCaches();
    this.stopAudioMeter();
    this.stopSpeakingMonitor();
    this.officeActive = false;
    this.voiceJoinAnnounced = false;
    this.lastStageNoticeKey = "";
    this.voiceFp = "";
    this.voiceSpeaking.clear();
    for (const id of this.lastSpeakingIds) this.scene.setPeerSpeaking?.(id, false);
    this.lastSpeakingIds.clear();
    this.speakingTracker.reset();
    if (this.zoneCueTimer) clearTimeout(this.zoneCueTimer);
    this.zoneCueTimer = null;
    statusBridge.hideZoneCue();
    if (this.characterCueTimer) clearTimeout(this.characterCueTimer);
    this.characterCueTimer = null;
    statusBridge.hideCharacterCue();
    this.podController.resetCaches();
    this.podDecorController.resetCaches();
    this.scene.setMovementPinned?.(false);
    this.zoneCueModel.reset();
  }

  // --- world/state → UI sync ----
  onChat(note: ChatNote): void {
    this.chatChannel.onChat(note);
  }

  /** Server chat/whisper acknowledgement: reconcile pending note → sent. */
  onChatAck(ack: ChatAckInput): void {
    this.chatChannel.onAck(ack);
  }

  /** Bounded history page from server (join-time recent + pagination). */
  onChatHistory(page: Parameters<ChatChannel["onHistoryPage"]>[0]): void {
    this.chatChannel.onHistoryPage(page);
  }

  /** Broadcast edit/viewer edit convergence. */
  onChatEdit(edit: Parameters<ChatChannel["onEdit"]>[0]): void {
    this.chatChannel.onEdit(edit);
  }

  /** Broadcast deletion. */
  onChatDelete(id: string): void {
    this.chatChannel.onDelete(id);
  }

  /** Broadcast reaction toggle. */
  onReaction(input: Parameters<ChatChannel["onReaction"]>[0]): void {
    this.chatChannel.onReaction(input);
  }

  /** Retained-history search results. */
  onChatSearchResults(page: Parameters<ChatChannel["onSearchResults"]>[0]): void {
    this.chatChannel.onSearchResults(page);
  }

  /** Persisted DM inbox summary snapshot. */
  onDmThreads(threads: Parameters<ChatChannel["onDmThreads"]>[0]): void {
    this.chatChannel.onDmThreads(threads);
  }

  /** Bounded DM thread history page. */
  onDmHistoryPage(page: Parameters<ChatChannel["onDmHistoryPage"]>[0]): void {
    this.chatChannel.onDmHistoryPage(page);
  }

  /** Ephemeral typing cue. */
  onTyping(ev: Parameters<ChatChannel["onTyping"]>[0]): void {
    this.chatChannel.onTyping(ev);
  }

  /** `/` quick-chat shortcut sends directly to current `Here` scope. */
  private sendQuickChat(raw: string): void {
    const text = raw.trim();
    if (!text) return;
    if (this.state.meTimedOut) {
      this.toast(OFFICE_ERRORS.chatTimedOutLocked, PALETTE.brass);
      return;
    }
    const here = this.regionAt(this.state.meX, this.state.meY);
    const prevTab = chatBridge.activeTab();
    chatBridge.activeTab.set(here ? "region" : "nearby");
    this.chatChannel.send(text);
    chatBridge.activeTab.set(prevTab);
    this.chatChannel.refresh();
  }

  /**
   * Emit mention/whisper cues via optional chat sound and opt-in browser
   * notifications, gated by persisted ChatBridge preferences and permission.
   * DND silences every alert cue while unread counts and mentions still record.
   */
  alertChat(kind: "mention" | "whisper", note: ChatNote): void {
    if (kind === "mention") chatBridge.markMentionUnread();
    if (isDoNotDisturb(this.state.meStatus)) return;
    if (chatBridge.soundEnabled()) chatChime(kind);
    if (chatBridge.notifyEnabled() && chatBridge.notifyPermission() === "granted") {
      // Keep OS-shared/lock-screen notification bodies content-free; open
      // vOffice to read the actual message.
      sendBrowserNotification(
        kind === "mention"
          ? OFFICE_NOTIFICATIONS.mentionedYou(note.who)
          : note.groupId
            ? OFFICE_NOTIFICATIONS.groupWhisper(note.who)
            : OFFICE_NOTIFICATIONS.whisperedYou(note.who),
        OFFICE_NOTIFICATIONS.openToRead,
        note.id
      );
    }
  }

  onError(err: { code: string; message: string; id?: string }): void {
    // Correlated chat/whisper rejection: flip the optimistic note to failed
    // (with retry/discard) instead of leaving a ghost or stacking generic toasts.
    if (err.id) {
      const failed = this.chatChannel.onFailed(err.id, err.code, err.message);
      if (failed) {
        this.toast(failed, PALETTE.brass);
        return;
      }
    }
    this.chatChannel.onError(err.code, err.message);
    if (err.code === "undeliverable") {
      if (err.message === CHAT_ERROR_REASONS.cannotWhisperYourself) {
        this.toast(OFFICE_ERRORS.cannotWhisperYourself, PALETTE.brass);
      } else if (err.message === CHAT_ERROR_REASONS.addresseeNotConnected) {
        this.toast(OFFICE_ERRORS.noColleagueWithHandle, PALETTE.brass);
      } else {
        this.toast(OFFICE_ERRORS.whisperUndeliverable, PALETTE.brass);
      }
    } else if (err.code === "unknown_target" && err.message === "not banned") {
      this.toast(OFFICE_ERRORS.accountNotBanned, PALETTE.brass);
    } else if (err.code === "unknown_target" && err.message === CHAT_ERROR_REASONS.messageNotFound) {
      this.toast(CHAT_ERRORS.noteNotFound, PALETTE.brass);
    } else if (err.code === "unknown_target") {
      this.toast(OFFICE_ERRORS.personSteppedOutRetry, PALETTE.brass);
    } else if (err.code === "forbidden" && err.message.includes(CHAT_ERROR_REASONS.authorToken)) {
      this.toast(CHAT_ERRORS.authorOnly, PALETTE.brass);
    } else if (
      err.code === "attachment_unavailable" ||
      err.code === "attachment_invalid" ||
      err.code === "attachment_too_large" ||
      err.code === "attachment_storage_full" ||
      err.code === "reaction_limit" ||
      err.code === "not_on_open_floor" ||
      err.code === "no_one_nearby" ||
      err.code === "world_chat_disabled"
    ) {
      this.toast(friendlyChatError(err.code, err.message), PALETTE.brass);
    } else if (
      err.code === "rate_limited" &&
      (err.message === "edit" || err.message === "reaction" || err.message === "search")
    ) {
      this.toast(CHAT_ERRORS.rateLimited, PALETTE.brass);
    } else if (
      err.code === "bad_frame" &&
      (err.message === "reaction" ||
        err.message === "chat-edit" ||
        err.message === "chat-delete" ||
        err.message === "chat-search" ||
        err.message === "search query" ||
        err.message === "empty chat edit")
    ) {
      this.toast(friendlyChatError(err.code, err.message), PALETTE.brass);
    } else if (err.code === "invalid_move") {
      // Server position resyncs can arrive in bursts while the client
      // reconciles; keep one "move rejected" notice instead of stacking rows.
      toastBridge.showIfAbsent(err.message || OFFICE_ERRORS.moveRejected, PALETTE.brass);
    } else if (err.code === "not_in_scope") {
      // Listen-only demotion / scope move error path: stop local capture and
      // clear cards even when the scope delta alone did not trip forceMute
      // (e.g. inside a >10 large room where the client is still "in region").
      this.media.forceMute?.();
      this.forceMute();
      if (err.message) this.toast(err.message, PALETTE.brass);
    } else if (err.code === "presenter_taken" || err.code === "presenter_limit") {
      this.shareController.handlePresenterRefusal(err.code);
    } else if (err.code === "no_presenter") {
      this.toast(OFFICE_ERRORS.noPresenter, PALETTE.brass);
    } else if (err.code === "share_request_full") {
      this.toast(OFFICE_ERRORS.shareRequestFull, PALETTE.brass);
    } else if (err.code === "timed_out") {
      chatBridge.setModerationBlocked(true, OFFICE_ERRORS.chatTimedOutLocked);
      this.toast(OFFICE_ERRORS.timedOutWait, PALETTE.brass);
    } else if (err.code === "muted") {
      this.toast(OFFICE_ERRORS.serverMuted, PALETTE.brass);
    } else if (err.code === "room_timeout") {
      this.toast(POD_MESSAGES.roomTimeout, PALETTE.brass);
    } else if (err.code === "invalid_seat") {
      this.toast(OFFICE_ERRORS.invalidSeat, PALETTE.brass);
    } else if (err.code === "pod_locked") {
      this.toast(POD_MESSAGES.locked, PALETTE.brass);
    } else if (err.code === "pod_not_owned") {
      this.toast(POD_MESSAGES.notOwned, PALETTE.brass);
    } else if (err.code === "pod_unlocked") {
      this.podController.clearKnockPending();
      this.toast(POD_MESSAGES.unlocked, PALETTE.brass);
    } else if (err.code === "not_near_pod") {
      this.podController.clearKnockPending();
      this.toast(POD_MESSAGES.notNearPod, PALETTE.brass);
    } else if (err.code === "owner_offline") {
      this.podController.clearKnockPending();
      this.toast(POD_MESSAGES.ownerOffline, PALETTE.brass);
    } else if (err.code === "already_allowed") {
      this.podController.clearKnockPending();
      this.toast(POD_MESSAGES.alreadyAllowed, PALETTE.brass);
    } else if (err.code === "pod_evicted") {
      this.toast(POD_MESSAGES.evicted, PALETTE.brass);
    } else if (err.code === "pod_guest_limit") {
      this.toast(POD_MESSAGES.guestLimit, PALETTE.brass);
    } else if (
      err.code === "pod_decor_invalid" ||
      err.code === "pod_decor_conflict" ||
      err.code === "pod_decor_occupied" ||
      err.code === "pod_decor_blocked_path"
    ) {
      this.podDecorController.onServerError(err.code, err.message);
    } else if (err.code === "rate_limited" && err.message === "pod-decor") {
      this.podDecorController.onServerError(err.code, CHAT_ERRORS.rateLimited);
    } else if (err.code === "rate_limited" && err.message === "knock") {
      this.podController.clearKnockPending();
      this.toast(POD_MESSAGES.knockRateLimited, PALETTE.brass);
    } else if (err.code === "rate_limited" && (err.message === "pod" || err.message === "claim")) {
      this.toast(CHAT_ERRORS.rateLimited, PALETTE.brass);
    } else if (err.code === "forbidden") {
      this.toast(OFFICE_ERRORS.adminActionRefused, PALETTE.brass);
    } else {
      this.toast(err.message, PALETTE.brass);
    }
  }

  onClaims(
    list: Array<{
      regionId: string;
      owner: { name: string; hue: string };
      locked?: boolean;
      admitted?: string[];
    }>,
    mine?: string | null
  ): void {
    const beforeLocks = new Map(
      [...this.state.claims.entries()].map(([id, claim]) => [id, !!claim.locked])
    );
    this.state.setClaims(list, mine);
    for (const [id, claim] of this.state.claims) {
      const was = beforeLocks.get(id);
      if (this.state.home === id && was !== undefined && was !== !!claim.locked) {
        const label = this.podController.podLabel(id);
        // Repeat notices carry the lock state; keep the ownership claim copy
        // minimal and let updateClaimUI flip the chip label.
        this.toast(
          claim.locked ? POD_MESSAGES.lockedNotice(label) : POD_MESSAGES.unlockedNotice(label),
          this.state.meHue
        );
      }
    }
    this.renderPlaques();
    this.updateClaimUI();
    this.podController.refreshAffordances();
    this.syncSelfCard(); // the run-home button's locked state follows the claim
    // Claim changes alter the `· yours` status sign and run-home eligibility
    // without any presence/move frame arriving.
    this.regionSign();
  }

  /** Incoming knock notification from an outsider to the pod owner. */
  onPodKnock(knock: { region: string; from: string; username: string; name: string; hue: string }): void {
    this.podController.onPodKnock(knock);
  }

  onPodDecor(region: string, rev: number, decor: PodDecorDoc | null): void {
    this.podDecorController.onServerPodDecor(region, rev, decor);
  }

  onPodDecorSync(pods: Array<{ region: string; rev: number; decor: PodDecorDoc }>): void {
    this.podDecorController.onServerPodDecorSync(pods);
  }

  /** The owner admitted/declined our knock (or revoked our guest pass). */
  onKnockResult(result: { region: string; accepted: boolean; by: string }): void {
    this.podController.onKnockResult(result);
  }

  onBans(rows: Array<{ username: string; name: string; hue: string; bannedAt: number }>): void {
    this.state.banRows = rows;
    // Only the angular Banned pane consumes this snapshot; an active People
    // or Invites tab is never overwritten by an out-of-order bans frame.
    if (cabinetBridge.open()) cabinetBridge.setBans(rows);
  }

  /** Authoritative co-moderator roster broadcast (roles frame). */
  onRoles(rows: Array<{ username: string; name: string; hue: string }>): void {
    const st = this.state;
    const was = st.isModerator;
    st.moderators = rows.map((r) => ({ ...r }));
    const mine = !!st.meUsername && rows.some((r) => r.username === st.meUsername);
    st.isModerator = mine;
    statusBridge.setGearVisible(st.isAdmin || st.isModerator);
    statusBridge.setEditorVisible(st.isAdmin);
    if (mine && !was) {
      this.toast(OFFICE_TOASTS.youAreModerator, st.meHue);
    } else if (!mine && was) {
      this.toast(OFFICE_TOASTS.moderatorRoleRemoved, PALETTE.brass);
      if (!st.isAdmin && cabinetBridge.open()) cabinetBridge.close();
    }
    this.syncSelfCard();
    if (cabinetBridge.open()) this.refreshCabinetSnapshot();
  }

  /** The server pushed this account's active restrictions. */
  onModerationState(stateView: {
    muted: boolean;
    timeoutMs: number;
    roomTimeouts: Array<{ region: string; timeoutMs: number }>;
  }): void {
    const st = this.state;
    const wasMuted = st.meMuted;
    const wasTimedOut = st.meTimedOut;
    st.meMuted = stateView.muted;
    st.meTimedOut = stateView.timeoutMs > 0;
    st.meRoomTimeouts = stateView.roomTimeouts.map((r) => ({ ...r }));
    selfCardBridge.setModeration(st.meMuted, st.meTimedOut);
    chatBridge.setModerationBlocked(st.meTimedOut, OFFICE_ERRORS.chatTimedOutLocked);
    if ((st.meMuted || st.meTimedOut) && (st.micLive || st.shareLive)) {
      this.media.forceMute?.();
      this.forceMute();
    }
    if (st.meMuted && !wasMuted) {
      this.toast(OFFICE_TOASTS.serverMuted, PALETTE.brass);
    } else if (!st.meMuted && wasMuted) {
      this.toast(OFFICE_TOASTS.serverMuteLifted, st.meHue);
    }
    if (st.meTimedOut && !wasTimedOut) {
      this.toast(OFFICE_TOASTS.timedOut, PALETTE.brass);
    } else if (!st.meTimedOut && wasTimedOut) {
      this.toast(OFFICE_TOASTS.timeoutEnded, st.meHue);
    }
    if (st.meId) {
      const me = st.participantById(st.meId);
      if (me) {
        me.muted = st.meMuted;
        me.timedOut = st.meTimedOut;
      }
    }
    this.syncSelfCard();
    this.renderDots();
  }

  /** Mirror Connection's lifecycle into the status chrome and chat composer. */
  onConnectionStatus(status: ConnectionStatus): void {
    statusBridge.setConnection(status);
    chatBridge.setConnection(status);
    if (status.phase !== "live") {
      this.chatChannel.resetHistory();
    this.speechBubbles.clear();
    } else if (chatBridge.ledgerOpen()) {
      this.chatChannel.refresh();
    }
  }

  // --- chat delegation (Angular app-chat owns the ledger) ----
  private refreshChatFeed(): void {
    this.chatChannel.refresh();
  }

  // --- self card (Angular app-self-card owns the card; HUD supplies state/actions) ----
  private micBusy = false;
  private readonly shareController: ShareController;
  private readonly podController: PodController;
  private readonly podDecorController: PodDecorController;
  private audioMeterTimer: ReturnType<typeof setInterval> | null = null;

  toggleMic(): void {
    if (this.micBusy) return; // a click while the previous toggle is in flight
    const st = this.state;
    const on = !st.micLive;
    // A moderation restriction locks arming the microphone (off stays on).
    if (on && (st.meTimedOut || st.meMuted)) {
      this.toast(
        st.meTimedOut ? OFFICE_ERRORS.micTimedOutLocked : OFFICE_ERRORS.micServerMutedLocked,
        PALETTE.brass
      );
      return;
    }
    // Locking only blocks arming capture; turning an already-live mic OFF
    // must always remain possible (leaving a scope can lock the buttons while
    // a race is still settling).
    if (on && !this.canTalk()) {
      this.toast(OFFICE_ERRORS.micLockedOutsideScope, PALETTE.brass);
      return;
    }
    if (on && this.media.preferences?.pttEnabled) {
      this.toast(OFFICE_ERRORS.pushToTalkHint(PUSH_TO_TALK_KEY_LABEL), PALETTE.brass);
      return;
    }
    this.micBusy = true;
    void this.media.setMic(on).then((ok) => {
      this.micBusy = false;
      st.micLive = ok ? on : false;
      this.syncSelfCard();
    });
  }

  toggleShare(): void {
    this.shareController.toggleShare();
  }

  onShareEvent(ev: {
    kind: "prompt" | "closed" | "approved" | "denied" | "handed_over";
    requester: string;
    name?: string;
    hue?: string;
  }): void {
    this.shareController.onShareEvent(ev);
  }

  /** Set own availability + status text; updates local state/presence
   * immediately, broadcasts the `status` frame, and confirms with a toast.
   * Status is session-scoped (a fresh sign-in/server restart starts Online). */
  setOwnPresence(rawStatus: PresenceStatus, rawText: string): void {
    const st = this.state;
    const status = normalizePresenceStatus(rawStatus);
    const text = sanitizeStatusText(rawText);
    const changed = st.meStatus !== status || st.meStatusText !== text;
    st.meStatus = status;
    st.meStatusText = text;
    if (st.meId) {
      const me = st.participantById(st.meId);
      if (me) {
        me.status = status;
        me.statusText = text;
      }
    }
    statusBridge.setSelfPresence(status, text);
    if (changed) {
      if (typeof this.conn.sendStatus === "function") this.conn.sendStatus(status, text);
      this.renderDots();
      const copy =
        status === "dnd"
          ? text
            ? OFFICE_TOASTS.dndWithText(text)
            : OFFICE_TOASTS.dnd
          : OFFICE_TOASTS.statusSet(presenceSummary(status, text) || presenceStatusLabel(status));
      this.toast(copy, st.meHue);
    }
  }

  /** Swap the local screen-share source without ending the share. */
  replaceShare(): void {
    this.shareController.replaceShare();
  }

  /** Mute/unmute captured tab/system audio on the active screen share. */
  toggleShareAudio(): void {
    this.shareController.toggleShareAudio();
  }

  /** Reflect capture-audio availability/mute from MeshTransport. */
  onShareAudio(available: boolean, muted: boolean): void {
    this.shareController.onShareAudio(available, muted);
  }

  private canTalk(): boolean {
    const st = this.state;
    if (!st.meId) return false;
    // Listen-only stage: listeners cannot publish mic/share even though
    // they stand inside the Region scope; speakers promoted from the queue can.
    if (st.meListenOnly || st.meVoiceRole === "listener") return false;
    // A conversation exists in a named Region OR a floor-group link scoped to
    // the open floor (server-authoritative scope membership). Being inside a
    // named room also arms the controls before the first scope frame lands.
    const inScope = (st.scopeOf.get(st.meId)?.size ?? 0) > 0;
    const me = st.participantById(st.meId);
    return inScope || me?.scopeRegion != null || this.regionAt(st.meX, st.meY) != null;
  }

  syncSelfCard(): void {
    const st = this.state;
    const canTalk = this.canTalk();
    selfCardBridge.setProfile(
      st.meName || OFFICE_LABELS.youFallback,
      st.meHue,
      st.isAdmin,
      st.isModerator,
      st.meGuest
    );
    selfCardBridge.setUsername(st.meUsername);
    chatBridge.setGuest(st.meGuest);
    selfCardBridge.setModeration(st.meMuted, st.meTimedOut);
    selfCardBridge.setMediaState(canTalk, st.micLive, st.shareLive);
    const shareQuality = this.media.preferences?.shareQuality;
    if (shareQuality) selfCardBridge.setShareQuality(shareQuality);
    const hasHome = !!st.home;
    const homeRegion = hasHome ? this.regionById(st.home!) : null;
    const homeLabel = hasHome && homeRegion ? regionName(homeRegion) : "";
    selfCardBridge.setHome(hasHome, homeLabel);
    if (!st.shareLive) {
      if (selfCardBridge.sharePinMovement()) this.scene.setMovementPinned?.(false);
      this.shareController.handleShareInactive();
    }
    // my own mic/share badges ride the same state
    if (st.meId) this.scene.setPeerMedia(st.meId, st.micLive, st.shareLive);
    this.refreshVoiceState();
    this.updatePresenterAudience();
  }

  /** Canonical transient share UI reset (welcome/forceMute/scope-leave/signOut). */
  resetTransientShareUi(): void {
    this.shareController.resetTransientUi();
    this.scene.setMovementPinned?.(false);
  }

  /** Accidental share-exit guard: optional movement pin while
   * presenting inside a Region (prevents accidentally walking out). */
  private setSharePinMovement(pinned: boolean): void {
    const st = this.state;
    if (pinned && (!st.shareLive || !this.canTalk())) {
      selfCardBridge.setSharePinMovement(false);
      this.scene.setMovementPinned?.(false);
      this.toast(OFFICE_ERRORS.pinMovementUnavailable, PALETTE.brass);
      return;
    }
    selfCardBridge.setSharePinMovement(pinned);
    this.scene.setMovementPinned?.(pinned);
    this.toast(pinned ? OFFICE_TOASTS.movementPinned : OFFICE_TOASTS.movementUnpinned, st.meHue);
  }

  forceMute(): void {
    const st = this.state;
    if (st.micLive) {
      st.micLive = false;
      this.toast(OFFICE_TOASTS.outOfVoiceMuted, st.meHue);
    }
    if (st.shareLive) {
      st.shareLive = false;
    }
    this.resetTransientShareUi();
    this.syncSelfCard();
  }

  // --- audio settings ----
  private async openAudioSettings(): Promise<void> {
    const prefs = this.media.preferences;
    audioBridge.show({
      inputDeviceId: prefs?.inputDeviceId,
      outputVolume: prefs?.outputVolume ?? 1,
      pttEnabled: prefs?.pttEnabled ?? false,
      chimeEnabled: prefs?.chimeEnabled ?? true,
      noiseSuppression: prefs?.noiseSuppression ?? true,
      echoCancellation: prefs?.echoCancellation ?? true,
      micState: this.media.mediaState ?? "idle",
    });
    selfCardBridge.setAudioExpanded(true);
    this.startAudioMeter();
    await this.refreshAudioDevices();
  }

  private syncAudioBridge(): void {
    const prefs = this.media.preferences;
    if (!prefs) return;
    audioBridge.setPreferences({
      inputDeviceId: prefs.inputDeviceId,
      outputVolume: prefs.outputVolume,
      pttEnabled: prefs.pttEnabled,
      chimeEnabled: prefs.chimeEnabled,
      noiseSuppression: prefs.noiseSuppression ?? true,
      echoCancellation: prefs.echoCancellation ?? true,
    });
  }

  private closeAudioSettings(): void {
    this.stopAudioMeter();
    audioBridge.hide();
    selfCardBridge.setAudioExpanded(false);
  }

  private async refreshAudioDevices(): Promise<void> {
    const devices = await this.media.listAudioDevices();
    if (!audioBridge.open()) return;
    audioBridge.setDevices(
      devices.map((device, i) => ({
        deviceId: device.deviceId,
        label: device.label || OFFICE_LABELS.microphoneFallback(i + 1),
      }))
    );
  }

  private async selectAudioDevice(deviceId: string | undefined): Promise<void> {
    // MediaController/MeshTransport surface a typed mic error toast on failure;
    // keep the prior preference selected and refresh the list afterward.
    await this.media.selectInputDevice(deviceId);
    this.syncAudioBridge();
    await this.refreshAudioDevices();
  }

  private startAudioMeter(): void {
    this.stopAudioMeter();
    this.audioMeterTimer = setInterval(() => {
      audioBridge.setMicState(this.media.mediaState ?? "idle");
      audioBridge.setMicLevel(this.media.micLevel?.() ?? 0);
    }, 80);
  }

  private stopAudioMeter(): void {
    if (this.audioMeterTimer) clearInterval(this.audioMeterTimer);
    this.audioMeterTimer = null;
  }

  // --- voice scope UI ----
  private startSpeakingMonitor(): void {
    this.stopSpeakingMonitor();
    if (typeof setInterval !== "function") return;
    this.speakingTimer = setInterval(() => this.tickSpeaking(), 120);
  }

  private stopSpeakingMonitor(): void {
    if (this.speakingTimer) clearInterval(this.speakingTimer);
    this.speakingTimer = null;
  }

  /** Participant ids currently in my voice scope (self first, unique). */
  private voiceScopeIds(): string[] {
    const st = this.state;
    const meId = st.meId;
    if (!meId) return [];
    const me = st.participantById(meId);
    const active = (st.scopeOf.get(meId)?.size ?? 0) > 0 || me?.scopeRegion != null;
    if (!active) return [];
    const ids: string[] = [meId];
    for (const id of st.scopeOf.get(meId) ?? []) {
      if (id !== meId && st.participants.has(id) && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  private tickSpeaking(): void {
    const st = this.state;
    const ids = this.voiceScopeIds();
    const now = Date.now();
    if (!st.meId || ids.length === 0) {
      const update = this.speakingTracker.update(new Map(), now);
      if (update.changed) {
        this.voiceSpeaking = new Set(update.speaking);
        this.applySpeakingState();
      }
      return;
    }
    const levels = new Map<string, number>();
    for (const id of ids) levels.set(id, 0);
    levels.set(st.meId, this.media.micLevel?.() ?? 0);
    const remote = this.media.peerLevels?.();
    if (remote) {
      for (const id of ids) {
        if (id === st.meId) continue;
        const level = remote.get(id);
        if (typeof level === "number") levels.set(id, level);
      }
    }
    const update = this.speakingTracker.update(levels, now);
    if (!update.changed) return;
    this.voiceSpeaking = new Set(update.speaking);
    this.applySpeakingState();
  }

  private applySpeakingState(): void {
    const ids = new Set([...this.lastSpeakingIds, ...this.voiceSpeaking]);
    for (const id of ids) {
      this.scene.setPeerSpeaking?.(id, this.voiceSpeaking.has(id));
    }
    this.lastSpeakingIds = new Set(this.voiceSpeaking);
    this.refreshVoiceState();
  }

  private buildVoiceStage(
    st: ClientState,
    meId: string,
    regionId: string | null,
    active: boolean
  ): VoiceStageView | null {
    const raw = st.stage;
    if (!active || !raw || !raw.active || raw.region !== regionId) return null;
    const person = (id: string): VoiceStagePerson | null => {
      const p = st.participantById(id);
      if (!p) return null;
      return {
        id,
        name: p.name,
        hue: p.hue,
        isMe: id === meId,
        micLive: id === meId ? st.micLive : p.mic,
        speaking: this.voiceSpeaking.has(id),
      };
    };
    const speakers = raw.speakers.map(person).filter((p): p is VoiceStagePerson => !!p);
    const queue = raw.queue.map(person).filter((p): p is VoiceStagePerson => !!p);
    let occupants = 0;
    for (const p of st.participants.values()) {
      const pos = p.id === meId ? { x: st.meX, y: st.meY } : p;
      if (this.regionAt(pos.x, pos.y)?.id === raw.region) occupants++;
    }
    const listeningCount = Math.max(0, occupants - speakers.length);
    return {
      active: true,
      region: raw.region,
      speakers,
      queue,
      maxSpeakers: raw.maxSpeakers,
      listeningCount,
    };
  }

  private refreshVoiceState(): void {
    const st = this.state;
    const meId = st.meId;
    const inScope = meId ? (st.scopeOf.get(meId)?.size ?? 0) > 0 : false;
    const me = meId ? st.participantById(meId) : undefined;
    const regionId = me?.scopeRegion ?? null;
    const active = !!meId && (inScope || regionId !== null);
    let space = "";
    if (active) {
      if (regionId) {
        const region = this.regionById(regionId);
        space = region ? regionName(region) : regionId;
      } else {
        space = OFFICE_LABELS.nearby;
      }
    }
    const ids = active ? this.voiceScopeIds() : [];
    const members: VoiceMemberView[] = [];
    for (const id of ids) {
      const p = st.participantById(id);
      if (!p) continue;
      members.push({
        id,
        name: p.name,
        hue: p.hue,
        isMe: id === meId,
        micLive: id === meId ? st.micLive : p.mic,
        speaking: this.voiceSpeaking.has(id),
      });
    }
    members.sort((a, b) => (a.isMe === b.isMe ? a.name.localeCompare(b.name) : a.isMe ? -1 : 1));
    const others = Math.max(0, members.length - 1);
    const ownRole = st.meVoiceRole;
    const listenOnly = st.meListenOnly;
    const stage = meId ? this.buildVoiceStage(st, meId, regionId, active) : null;
    const label = !active
      ? OFFICE_STATUS.outsideVoiceArea
      : stage
        ? ownRole === "speaker"
          ? OFFICE_STATUS.onStage
          : OFFICE_STATUS.listeningToStage
        : others > 0
          ? OFFICE_STATUS.inVoiceWith(others)
          : OFFICE_STATUS.inVoice;
    const speakingIds = members
      .filter((m) => m.speaking)
      .map((m) => m.id)
      .sort();
    const stageFp = stage
      ? `${stage.region}:${stage.maxSpeakers}:${stage.listeningCount}|` +
        stage.speakers
          .map(
            (p) =>
              `s:${p.id}:${p.micLive ? "1" : "0"}:${p.speaking ? "1" : "0"}:${p.isMe ? "1" : "0"}`
          )
          .join(",") +
        "|" +
        stage.queue.map((p) => `q:${p.id}:${p.isMe ? "1" : "0"}`).join(",")
      : "";
    const fp = `${active}|${ownRole}|${listenOnly ? "1" : "0"}|${stageFp}|${space}|${label}|${members
      .map(
        (m) =>
          `${m.id}:${m.name}:${m.hue}:${m.isMe ? "1" : "0"}:${m.micLive ? "1" : "0"}:${m.speaking ? "1" : "0"}`
      )
      .join(",")}`;
    if (fp === this.voiceFp) return;
    this.voiceFp = fp;
    voiceBridge.setSnapshot({
      active,
      label,
      space,
      otherCount: others,
      members,
      speakingIds,
      ownRole,
      listenOnly,
      stage,
    });
    const prefs = this.media.preferences;
    if (prefs) {
      for (const m of members) {
        if (m.isMe) continue;
        voiceBridge.setPeerPlayback(
          m.id,
          prefs.peerVolumes?.get(m.id) ?? 1,
          prefs.peerMuted?.has(m.id) ?? false
        );
      }
    }
    if (!stage) this.lastStageNoticeKey = "";
    if (this.officeActive && !stage && active && others > 0 && !this.voiceJoinAnnounced) {
      this.voiceJoinAnnounced = true;
      // Join-muted default: joining a conversation never arms the mic
      // implicitly. (Solo in a region has no one to hear yet, so skip the
      // notice until someone actually shares the voice scope.)
      this.toast(OFFICE_TOASTS.voiceJoinedMuted(space, others), st.meHue);
    }
    if (
      this.officeActive &&
      stage &&
      ownRole === "listener" &&
      this.lastStageNoticeKey !== stage.region
    ) {
      this.lastStageNoticeKey = stage.region;
      this.toast(OFFICE_TOASTS.stageListenOnly(space), st.meHue);
    }
  }

  /** Publish how many people can see the presenter + their scope label. */
  updatePresenterAudience(): void {
    this.shareController.updateAudience();
  }

  private runHome(): void {
    const st = this.state;
    if (!st.home) {
      this.toast(POD_MESSAGES.runHomeLocked, PALETTE.brass);
      return;
    }
    const home = this.regionById(st.home);
    const homeRoom = home
      ? (this.rooms.find((rt) => rt.id === (home.roomId ?? home.id)) ?? null)
      : null;
    if (!home || !homeRoom) return;
    const here = this.regionAt(st.meX, st.meY);
    if (here && here.id === st.home) {
      this.toast(POD_MESSAGES.alreadyHome(regionName(home)), st.meHue);
      return;
    }
    // the scene runs the jog to the physical pod room; it reports position via
    // onMove and settle via onRunHomeEnd
    const ok = this.scene.runHomeTo(homeRoom);
    if (!ok) this.toast(POD_MESSAGES.noPathHome, PALETTE.brass);
  }

  // --- claims chip (Angular app-office-status owns the chip; HUD routes the action) ----
  private toggleClaim(): void {
    const st = this.state;
    const here = this.regionAt(st.meX, st.meY);
    if (!here || here.kind !== "pod") return;
    if (st.home && st.home !== here.id) {
      const mine = this.regionById(st.home);
      this.toast(
        POD_MESSAGES.alreadyOwnPod(mine ? regionName(mine) : POD_MESSAGES.aPodFallback),
        PALETTE.brass
      );
      return;
    }
    if (st.home === here.id) {
      this.conn.sendRelease(here.id);
      st.home = null;
      this.toast(POD_MESSAGES.podReleased(regionName(here)), st.meHue);
    } else {
      const owner = this.state.claimOwner(here.id);
      if (owner) {
        this.toast(POD_MESSAGES.podOwnedBy(regionName(here), owner), PALETTE.brass);
      } else {
        this.conn.sendClaim(here.id);
        this.toast(POD_MESSAGES.podClaimed(regionName(here)), st.meHue);
      }
    }
    this.updateClaimUI();
    // Optimistic release changes `st.home` immediately; refresh the sign and
    // self card without waiting for the authoritative claims frame.
    this.regionSign();
    this.syncSelfCard();
  }

  updateClaimUI(): void {
    const st = this.state;
    const here = this.regionAt(st.meX, st.meY);
    const inPod = !!here && here.kind === "pod";
    if (inPod) {
      if (st.home === here!.id) {
        statusBridge.setClaim(POD_MESSAGES.releaseMyPod, false);
      } else if (st.home) {
        // One Home pod per account: don't advertise a claim action in other
        // pods (the server would refuse claim_limit anyway).
        statusBridge.setClaimHidden(true);
      } else {
        const owner = st.claimOwner(here!.id);
        if (owner && owner !== st.meName) {
          statusBridge.setClaim(POD_MESSAGES.ownedBy(owner), true);
        } else {
          statusBridge.setClaim(POD_MESSAGES.claimPod, false);
        }
      }
    } else {
      statusBridge.setClaimHidden(true);
    }
    // Lock and Decorate chips only while standing inside your own claimed pod.
    if (inPod && here && st.home === here.id) {
      const locked = !!st.claims.get(here.id)?.locked;
      statusBridge.setAuthoredLock(
        true,
        locked,
        locked ? POD_MESSAGES.unlockPod : POD_MESSAGES.lockPod,
        here.id
      );
      statusBridge.setDecorate(true, here.id);
    } else {
      statusBridge.setAuthoredLock(false, false, POD_MESSAGES.lockPod, null);
      statusBridge.setDecorate(false, null);
      if (this.podDecorController.currentRegion() && this.podDecorController.currentRegion() !== here?.id) {
        this.podDecorController.close();
      }
    }
  }

  /** Logical Region id at a world point (null on open floor). */
  regionIdAt(x: number, y: number): string | null {
    return this.regionAt(x, y)?.id ?? null;
  }

  private regionAt(x: number, y: number): Region | null {
    return regionOf(this.regions, x, y);
  }

  private regionNameOf(regionId: string): string {
    const region = this.regionById(regionId);
    return region ? regionName(region) : regionId;
  }

  private regionById(id: string): Region | null {
    return this.regions.find((r) => r.id === id) ?? null;
  }

  /** Quiet door/zone crossing cue: the model emits once per change, repeated
   * presence-driven regionSign calls are silent, and the live region updates
   * only when the crossing is real. */
  private emitZoneCue(here: Region | null): void {
    const event = this.zoneCueModel.observe(here ? here.id : null);
    if (!event) return;
    statusBridge.showZoneCue(event.text);
    if (this.zoneCueTimer) clearTimeout(this.zoneCueTimer);
    this.zoneCueTimer = setTimeout(() => {
      statusBridge.hideZoneCue();
      this.zoneCueTimer = null;
    }, 1600);
  }

  /** Polite live-region cue for sit/stand transitions (same quiet chip look
   * as the once-per-crossing door/zone cue). */
  characterCue(text: string): void {
    statusBridge.showCharacterCue(text);
    if (this.characterCueTimer) clearTimeout(this.characterCueTimer);
    this.characterCueTimer = setTimeout(() => {
      statusBridge.hideCharacterCue();
      this.characterCueTimer = null;
    }, 1500);
  }

  regionSign(): void {
    const st = this.state;
    const here = this.regionAt(st.meX, st.meY);
    this.emitZoneCue(here);
    this.podController.refreshAffordances();
    // occupancy derives from presence — re-render only when
    // it actually changed. Presence frames arrive at 20Hz and the chip
    // must track people entering/leaving my region even when my scope
    // doesn't change — the fingerprint
    // makes the per-frame call cheap.
    let occ = 0;
    if (here) {
      for (const p of st.participants.values()) {
        // the server never echoes my own presence back to me (push_presence_
        // deltas skips the mover) — count me from the authoritative local
        // position, or the chip under-counts by one the moment I move
        const pos = p.id === st.meId ? { x: st.meX, y: st.meY } : p;
        if (this.regionAt(pos.x, pos.y)?.id === here.id) occ++;
      }
    }
    const fp = `${here?.id ?? ""}|${occ}|${st.home === here?.id}`;
    // Pod plaque occupancy includes the local mover too even while it stays in
    // the same logical region; renderPlaques keys on its own fingerprint so
    // calling it before the steady-frame early return stays cheap.
    this.renderPlaques();
    if (fp === this.regionFp) return;
    this.regionFp = fp;
    // the mic/share buttons follow the room boundary — walking out of a
    // room must lock them immediately (they were only synced on toggles)
    this.syncSelfCard();
    statusBridge.setRegion(
      here
        ? regionName(here) + (st.home === here.id ? OFFICE_LABELS.yoursSuffix : "")
        : OFFICE_LABELS.openFloor
    );
    statusBridge.setOccupancy(occ, here ? here.cap : null);
    // the contextual chat rail slot and channel feed follow the room you're in
    const roomLabel = here ? regionName(here) : null;
    const prevRoomLabel = chatBridge.roomName();
    const prevRoomId = chatBridge.roomId();
    chatBridge.setRoomName(roomLabel, here?.id ?? null);
    chatBridge.setReachCounts({
      everyone: st.participants.size,
      nearby: here ? 0 : st.meId ? (st.scopeOf.get(st.meId)?.size ?? 0) : 0,
      region: here ? occ : 0,
      podLocked: !!here && !!st.claims.get(here.id)?.locked,
    });
    if (roomLabel !== prevRoomLabel) {
      if (roomLabel !== null) chatBridge.clearTabUnread("nearby");
      else chatBridge.clearTabUnread("region");
      if (prevRoomId && prevRoomId !== (here?.id ?? null)) {
        st.regionChat.delete(prevRoomId);
      }
      if (chatBridge.activeTab() === "region" || chatBridge.activeTab() === "nearby") {
        this.refreshChatFeed();
      }
    }
    this.updateClaimUI();
  }

  /** Adopt a live Map Editor revision (doc rooms/regions changed). */
  applyMapPackage(rooms: Room[], regions: Region[]): void {
    this.rooms = rooms;
    this.regions = activeRegions(rooms, regions);
    this.regionFp = "";
    this.lastOccupied = "";
    this.lastRoster = "";
    this.plaquesPublished = false;
    this.voiceFp = "";
    this.lastStageNoticeKey = "";
    this.zoneCueModel.reset();
    this.chatChannel.resetHistory();
    this.speechBubbles.clear();
    this.syncSelfCard();
    this.renderPlaques();
    this.renderDots();
    this.regionSign();
  }

  // --- plaques (hover-reveal labels + claimed pod names) ----
  private plaquesPublished = false;

  /** Pointer hovered a map region (scene owns the canvas hover projection). */
  hoverPlaque(regionId: string | null): void {
    overlayBridge.setHoverRegion(regionId);
  }

  renderPlaques(): void {
    const st = this.state;
    const posOf = (p: { id: string; x: number; y: number }): { x: number; y: number } =>
      p.id === st.meId ? { x: st.meX, y: st.meY } : p;
    const occFp =
      [...st.participants.values()]
        .map((p) => `${p.id}:${this.regionAt(posOf(p).x, posOf(p).y)?.id ?? ""}`)
        .sort()
        .join("|") +
      ";" +
      [...st.claims.entries()]
        .map(([k, v]) => `${k}=${v.owner.name}:${v.locked ? 1 : 0}`)
        .sort()
        .join(",");
    if (occFp === this.lastOccupied && this.plaquesPublished) return;
    this.lastOccupied = occFp;
    this.plaquesPublished = true;
    const views = this.regions.map((r) => {
      const base = plaqueBaseLabel(r, this.regions);
      let label = base;
      if (r.kind === "pod") {
        const claim = st.claims.get(r.id);
        const owner = st.claimOwner(r.id);
        if (owner) label = POD_MESSAGES.ownerPossessive(owner);
        let occ = 0;
        for (const pp of st.participants.values()) {
          const pos = posOf(pp);
          if (this.regionAt(pos.x, pos.y)?.id === r.id) occ++;
        }
        label += ` · ${occ}/${r.cap}`;
        if (claim?.locked) label += POD_MESSAGES.lockedSuffix;
      }
      return { id: r.id, base, label, small: r.kind === "pod" };
    });
    overlayBridge.setPlaques(views);
  }

  // --- toasts (Angular app-toasts owns the queue) + online dots ----
  toast(text: string, hue: string): void {
    toastBridge.show(text, hue);
  }

  renderDots(): void {
    const st = this.state;
    const here = this.regionAt(st.meX, st.meY);
    let occ = 0;
    if (here) {
      for (const p of st.participants.values()) {
        const pos = p.id === st.meId ? { x: st.meX, y: st.meY } : p;
        if (this.regionAt(pos.x, pos.y)?.id === here.id) occ++;
      }
    }
    chatBridge.setReachCounts({
      everyone: st.participants.size,
      nearby: here ? 0 : st.meId ? (st.scopeOf.get(st.meId)?.size ?? 0) : 0,
      region: here ? occ : 0,
      podLocked: !!here && !!st.claims.get(here.id)?.locked,
    });
    // participants already includes ME since welcome (app.ts enrolls us);
    // don't double-count by unshifting a second copy
    const list = [...st.participants.values()];
    const users = list
      .map((p) => {
        const x = p.id === st.meId ? st.meX : p.x;
        const y = p.id === st.meId ? st.meY : p.y;
        const region = this.regionAt(x, y);
        return {
          id: p.id,
          username: p.username || undefined,
          name: p.name,
          hue: p.hue,
          isMe: p.id === st.meId,
          where: region ? regionName(region) : OFFICE_LABELS.openFloor,
          status: p.status ?? "online",
          statusText: p.statusText ?? "",
          muted: !!p.muted,
          timedOut: !!p.timedOut,
          guest: !!p.guest,
        };
      })
      .sort((a, b) => (a.isMe === b.isMe ? a.name.localeCompare(b.name) : a.isMe ? -1 : 1));
    const fp = users
      .map(
        (u) =>
          `${u.id}:${u.username ?? ""}:${u.name}:${u.hue}:${u.isMe}:${u.where}:${u.status}:${u.statusText}:${u.muted ? 1 : 0}:${u.timedOut ? 1 : 0}:${u.guest ? 1 : 0}`
      )
      .join(",");
    if (fp !== this.lastRoster) {
      this.lastRoster = fp;
      statusBridge.setOnline(
        users.length,
        users.map((u) => u.hue),
        users
      );
    }
    // Voice roster "In voice with N" + per-member mic/speaking state.
    this.refreshVoiceState();
    this.updatePresenterAudience();
    // Live-open cabinet keeps its People pane in sync with presence changes.
    if (cabinetBridge.open()) this.refreshCabinetSnapshot();
  }

  // --- avatar menu ----
  private avMenuTarget: string | null = null;
  private avMenuReturnFocus: HTMLElement | null = null;

  openAvMenu(id: string): void {
    if (id === this.state.meId) return; // my own avatar has no menu
    const p = this.state.participantById(id);
    if (!p) return;
    // the menu's own target — whisperTo stays the ACTIVE whisper addressee
    // (set only by startWhisper), so closing the menu mid-whisper can
    // never redirect the next whisper to the menu target
    this.avMenuTarget = id;
    const active = document.activeElement;
    this.avMenuReturnFocus =
      typeof HTMLElement !== "undefined" &&
      active instanceof HTMLElement &&
      active !== document.body &&
      !active.closest("#avMenu")
        ? active
        : null;
    const prefs = this.media.preferences;
    avatarMenuBridge.setPeerPlayback(
      prefs?.peerVolumes?.get(id) ?? 1,
      prefs?.peerMuted?.has(id) ?? false
    );
    avatarMenuBridge.show({
      id,
      name: p.name,
      hue: p.hue,
      anchor: this.scene.avatarScreenPos(id),
    });
  }

  private closeAvMenu(): void {
    if (!avatarMenuBridge.open()) return;
    avatarMenuBridge.close();
    // never touches whisperTo — an active whisper survives a menu close
    this.avMenuTarget = null;
    const returnTo = this.avMenuReturnFocus;
    this.avMenuReturnFocus = null;
    if (returnTo && returnTo.isConnected) returnTo.focus();
  }

  /** Drop the whisper addressee/group/active thread (back to Messages inbox). */
  clearWhisperTo(): void {
    const st = this.state;
    st.whisperTo = null;
    st.whisperTargets = [];
    st.whisperGroupId = null;
    st.activeThreadKey = null;
    chatBridge.setActiveThreadKey(null);
    chatBridge.setWhisper(null);
    chatBridge.setNotes([]);
  }

  /** Open an isolated DM / Group DM thread from the Messages inbox. */
  private openDmThread(threadKey: string): void {
    const st = this.state;
    const thread = st.dmThreads.get(threadKey);
    if (!thread) return;
    st.activeThreadKey = threadKey;
    chatBridge.setActiveThreadKey(threadKey);
    const selfLower = (st.meUsername || "").trim().toLowerCase();
    const others = thread.members.filter((m) => m.toLowerCase() !== selfLower);
    if (thread.isGroup) {
      const groupId = threadKey.replace(/^group:/, "");
      st.whisperTo = null;
      st.whisperTargets = [...others];
      st.whisperGroupId = groupId;
      const members: WhisperGroupMember[] = others.map((username) => {
        const dir = chatBridge.directory().find((u) => u.username === username);
        const live = [...st.participants.values()].find((p) => p.username === username);
        return {
          username,
          name: dir?.name ?? live?.name ?? `@${username}`,
          hue: dir?.hue ?? live?.hue ?? st.meHue,
        };
      });
      chatBridge.setWhisperGroup(members, groupId);
    } else {
      const handle = others[0] ?? "";
      const live = [...st.participants.values()].find((p) => p.username === handle);
      const dir = chatBridge.directory().find((u) => u.username === handle);
      st.whisperTo = live?.id ?? handle;
      st.whisperTargets = [];
      st.whisperGroupId = null;
      chatBridge.setWhisper(live?.name ?? dir?.name ?? `@${handle}`, {
        status: live || dir?.online ? "online" : dir ? "offline" : null,
        username: handle || null,
      });
    }
    this.chatChannel.refresh();
    chatBridge.requestComposerFocus();
  }

  private startWhisper(id: string): void {
    const p = this.state.participantById(id);
    if (!p) return;
    const st = this.state;
    const threadKey =
      p.username && st.meUsername
        ? this.chatChannel.canonicalDmKey(st.meUsername, p.username)
        : `dm:${id}`;
    st.whisperTo = id;
    st.whisperTargets = [];
    st.whisperGroupId = null;
    st.activeThreadKey = threadKey;
    chatBridge.setActiveThreadKey(threadKey);
    if (!chatBridge.ledgerOpen()) chatBridge.openLedger();
    chatBridge.selectTab("whisper");
    chatBridge.setWhisper(p.name, { status: "online", username: p.username ?? null });
    this.chatChannel.refresh();
    chatBridge.requestComposerFocus();
  }

  /** Address a whisper by durable member username from the directory picker. */
  private startWhisperMember(raw: string): void {
    const username = normalizeMemberHandle(raw);
    if (!username) return;
    const member = chatBridge.directory().find((u) => u.username === username);
    const name = member?.name ?? `@${username}`;
    const st = this.state;
    const threadKey = st.meUsername
      ? this.chatChannel.canonicalDmKey(st.meUsername, username)
      : null;
    st.whisperTo = username;
    st.whisperTargets = [];
    st.whisperGroupId = null;
    st.activeThreadKey = threadKey;
    chatBridge.setActiveThreadKey(threadKey);
    if (!chatBridge.ledgerOpen()) chatBridge.openLedger();
    chatBridge.selectTab("whisper");
    chatBridge.setWhisper(name, {
      status: member ? (member.online ? "online" : "offline") : null,
      username,
    });
    if (member && !member.online) {
      this.toast(OFFICE_TOASTS.whisperingOffline(name), member.hue);
    }
    this.chatChannel.refresh();
    chatBridge.requestComposerFocus();
  }

  /** Activate a directory-started or replied group DM thread. */
  private startWhisperGroup(rawHandles: readonly string[], groupId?: string | null): void {
    const st = this.state;
    const selfLower = (st.meUsername || "").trim().toLowerCase();
    const seen = new Set<string>();
    const handles: string[] = [];
    for (const raw of rawHandles) {
      const username = normalizeMemberHandle(raw);
      if (!username || username === selfLower || seen.has(username)) continue;
      seen.add(username);
      handles.push(username);
      if (handles.length >= LIMITS.dmGroupMax) break;
    }
    if (handles.length === 0) {
      this.toast(OFFICE_ERRORS.pickGroupColleague, PALETTE.brass);
      return;
    }
    const members: WhisperGroupMember[] = handles.map((username) => {
      const member = chatBridge.directory().find((u) => u.username === username);
      const peer = [...st.participants.values()].find((p) => p.username === username);
      return {
        username,
        name: member?.name ?? peer?.name ?? `@${username}`,
        hue: member?.hue ?? peer?.hue ?? st.meHue,
      };
    });
    const id = groupId || newMessageId("g");
    const threadKey = `group:${id}`;
    st.whisperTo = null;
    st.whisperTargets = handles;
    st.whisperGroupId = id;
    st.activeThreadKey = threadKey;
    chatBridge.setActiveThreadKey(threadKey);
    if (!chatBridge.ledgerOpen()) chatBridge.openLedger();
    chatBridge.selectTab("whisper");
    chatBridge.setWhisperGroup(members, id);
    this.chatChannel.refresh();
    chatBridge.requestComposerFocus();
  }

  /** Reply to an incoming whisper: online senders arrive under their session
   * id, offline-delivered senders under their durable username. If the old
   * session id no longer resolves, fall back to a unique directory name. */
  private replyToWhisper(from: string | undefined, who: string, group?: ChatReplyGroup): void {
    if (group && group.groupId) {
      const selfLower = (this.state.meUsername || "").trim().toLowerCase();
      const others = [...new Set(group.members)]
        .map((handle) => normalizeMemberHandle(handle))
        .filter((handle): handle is string => !!handle && handle !== selfLower);
      if (others.length > 0) {
        this.startWhisperGroup(others, group.groupId);
        return;
      }
    }
    if (!from) {
      this.toast(OFFICE_TOASTS.pickInWhispersToReply(who), this.state.meHue);
      return;
    }
    const peer = this.state.participantById(from);
    if (peer) {
      this.startWhisper(peer.id);
      return;
    }
    const handle = normalizeMemberHandle(from);
    if (handle) {
      this.startWhisperMember(handle);
      return;
    }
    const named = chatBridge.directory().filter((u) => u.name === who);
    if (named.length === 1) {
      this.startWhisperMember(named[0]!.username);
      return;
    }
    this.toast(OFFICE_TOASTS.cannotAddressWhisper(who), this.state.meHue);
  }

  /** Fetch the authenticated colleague directory (GET /members) for the
   * Whispers recipient picker. One request at a time; stale responses after
   * sign-out are discarded via their abort signal. */
  private refreshDirectory(): void {
    if (this.directoryAbort) return;
    if (typeof fetch !== "function") {
      chatBridge.setDirectoryError();
      return;
    }
    const ctrl = new AbortController();
    this.directoryAbort = ctrl;
    chatBridge.setDirectoryLoading();
    void fetchWithTimeout(
      "/members",
      { credentials: "same-origin" },
      { outerSignal: ctrl.signal },
      async (resp) => {
        if (!resp.ok) throw new Error(`members ${resp.status}`);
        const body = (await resp.json()) as { members?: unknown };
        if (!body || !Array.isArray(body.members)) throw new Error("bad member payload");
        return body.members;
      }
    )
      .then((members) => {
        const users: ChatDirectoryUser[] = [];
        const seen = new Set<string>();
        for (const raw of members) {
          if (!raw || typeof raw !== "object") continue;
          const row = raw as Record<string, unknown>;
          if (
            typeof row.username !== "string" ||
            typeof row.name !== "string" ||
            typeof row.hue !== "string" ||
            typeof row.online !== "boolean"
          ) {
            continue;
          }
          const username = row.username.trim().toLowerCase();
          if (!username || seen.has(username)) continue;
          seen.add(username);
          users.push({ username, name: row.name, hue: row.hue, online: row.online });
        }
        if (this.directoryAbort !== ctrl) return;
        chatBridge.setDirectory(users);
      })
      .catch(() => {
        if (this.directoryAbort !== ctrl) return;
        chatBridge.setDirectoryError();
      })
      .finally(() => {
        if (this.directoryAbort !== ctrl) return;
        this.directoryAbort = null;
      });
  }

  private cancelDirectoryRequest(): void {
    const ctrl = this.directoryAbort;
    this.directoryAbort = null;
    ctrl?.abort();
  }

  // --- admin cabinet (Angular app-cabinet owns the modal; HUD supplies snapshots/actions) ----
  private refreshCabinetSnapshot(): void {
    const st = this.state;
    cabinetBridge.setRole(st.isAdmin, st.isModerator);
    cabinetBridge.setPeople(
      [...st.participants.values()]
        .filter((p) => p.id !== st.meId)
        .map((p) => ({
          id: p.id,
          username: p.username,
          name: p.name,
          hue: p.hue,
          muted: !!p.muted,
          timedOut: !!p.timedOut,
          isModerator: !!p.username && st.moderators.some((m) => m.username === p.username),
        }))
    );
    cabinetBridge.setBans(st.banRows);
  }

  // --- character customizer handoff (Angular app-customizer owns the dialog) ----
  private saveCustomizerLook(finalLook: CharacterLook): void {
    const style = encodeCharacterStyle(finalLook);
    const st = this.state;
    // The customizer no longer owns a hue picker: keep the participant's
    // existing name-tag hue untouched and pass it straight through.
    const hue = st.meHue;
    st.meStyle = style;
    this.conn.sendAvatar(style, hue);
    if (st.meId) {
      this.scene.setAvatarStyle(st.meId, style);
      // the server never echoes my own presence back (deltas skip the
      // mover), so my participant row keeps the welcome style — sync it
      // locally so the cabinet and occupancy stay consistent
      const me = st.participantById(st.meId);
      if (me) me.style = style;
    }
    this.toast(OFFICE_TOASTS.characterCustomized, hue);
  }

  // --- presence-driven particle/peer visibility (single owner: scene
  // toggles both the avatar tag state and the breathing connect ring) ----
  setPeerInCall(id: string, inCall: boolean, viaRegion: boolean): void {
    this.scene.setPeerInCall(id, inCall, viaRegion);
  }
}
