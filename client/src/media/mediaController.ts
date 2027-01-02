// MediaController: policy/state machine on top of a swappable MediaTransport.

import type { Connection } from "../connection";
import { AudioSinks } from "./audioSinks";
import { VideoPresenter } from "./videoPresenter";
import { loadAudioPreferences, saveAudioPreferences } from "../audioPrefs";
import {
  loadShareQuality,
  saveShareQuality,
  sharePreset,
  type ShareQualityId,
} from "../sharePrefs";
import type { SfuGrantPayload } from "../wire";
import { HybridMediaTransport } from "./hybrid";
import { LocalMediaCapture } from "./localCapture";
import { MEDIA_ERRORS } from "../mediaMessages";
import { MeshTransport } from "./meshTransport";
import {
  captureBlocker,
  captureBlockerMessage,
  type MediaControllerState,
  type MediaEvents,
  type MediaPreferences,
  type MediaSinksOptions,
  type MediaTransport,
} from "./types";

export class MediaController {
  readonly conn: Connection;
  readonly transport: MediaTransport;
  readonly preferences: MediaPreferences;
  private events: MediaEvents;
  private onMicChanged: (on: boolean) => void;
  private onShareChanged: (on: boolean) => void;
  private micOn = false;
  private shareOn = false;
  private pttPressed = false;
  private role = "active";
  private listenOnly = false;
  private outside = false;
  private state: MediaControllerState = "idle";
  private blurHandler?: () => void;
  /** Bumped by forceMute/closeAll so stale permission/picker resolves cannot
   * overwrite state or report capture as live. */
  private lifecycle = 0;

  constructor(
    conn: Connection,
    events: MediaEvents,
    onMicChanged: (on: boolean) => void,
    onShareChanged: (on: boolean) => void,
    sinks: MediaSinksOptions = {},
    transportOverride?: MediaTransport
  ) {
    const stored = loadAudioPreferences();
    const storedShareQuality = loadShareQuality();
    this.preferences = {
      pttEnabled: stored.pttEnabled,
      chimeEnabled: stored.chimeEnabled,
      noiseSuppression: stored.noiseSuppression,
      echoCancellation: stored.echoCancellation,
      shareQuality: storedShareQuality,
      inputDeviceId: stored.inputDeviceId,
      outputVolume: stored.outputVolume,
      peerVolumes: stored.peerVolumes,
      peerMuted: stored.peerMuted,
    };
    this.conn = conn;
    this.events = events;
    this.onMicChanged = onMicChanged;
    this.onShareChanged = onShareChanged;
    const playbackPrefs = this.preferences;
    if (transportOverride) {
      this.transport = transportOverride;
    } else {
      // Hybrid topology: one shared `LocalMediaCapture` pipeline feeds both
      // peer transports symmetrically (`MeshTransport` for <=10 cohorts, lazily
      // imported LiveKit SFU backend on a valid server-minted `SfuGrant`).
      const audioSinks = sinks.audioSinks ?? new AudioSinks();
      const presenter = sinks.presenter ?? new VideoPresenter();
      const playbackFor = (peerId: string) => ({
        volume: (playbackPrefs.peerVolumes.get(peerId) ?? 1) * playbackPrefs.outputVolume,
        muted: playbackPrefs.peerMuted.has(peerId),
      });
      const capture = new LocalMediaCapture({
        presenter,
        onError: (message, code) => events.onError(message, code),
        onShareAudio: (available, muted) => events.onShareAudio?.(available, muted),
        onShareVideoEnded: () => this.handleExternalShareEnded(),
      });
      const mesh = new MeshTransport(conn, events, {
        ...sinks,
        audioSinks,
        presenter,
        capture,
        playbackFor,
      });
      this.transport = new HybridMediaTransport({
        mesh,
        capture,
        presenter,
        audioSinks,
        playbackFor,
        sfuFactory: sinks.sfuFactory,
        events: { onError: (message, code) => events.onError(message, code) },
        resolveName: (peerId) => conn.state.participants?.get(peerId)?.name,
      });
    }
    this.transport.setPreferredAudioDevice(this.preferences.inputDeviceId);
    this.transport.setAudioProcessing?.(
      this.preferences.noiseSuppression,
      this.preferences.echoCancellation
    );
    this.transport.setShareQuality?.(this.preferences.shareQuality);
    if (this.preferences.pttEnabled) this.setPushToTalk(true);
  }

  private persistPreferences(): void {
    saveAudioPreferences(this.preferences);
  }

  /** Normalised local microphone level (0 when idle/muted or unsupported). */
  micLevel(): number {
    if (!this.micOn) return 0;
    const raw = this.transport.micLevel();
    return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
  }

  /** Normalised remote peer levels keyed by participant id. */
  peerLevels(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, raw] of this.transport.peerLevels()) {
      if (Number.isFinite(raw)) out.set(id, Math.max(0, Math.min(1, raw)));
    }
    return out;
  }

  get peers(): Map<string, RTCPeerConnection> {
    return this.transport.peers;
  }

  get mediaState(): MediaControllerState {
    return this.state;
  }

  get sharing(): boolean {
    return this.shareOn;
  }

  /** Screen-share audio state + mute control (delegated to transport). */
  shareAudioAvailable(): boolean {
    return this.shareOn && (this.transport.shareAudioAvailable?.() ?? false);
  }

  shareAudioMuted(): boolean {
    return this.shareAudioAvailable() && (this.transport.shareAudioMuted?.() ?? false);
  }

  setShareAudioMuted(muted: boolean): boolean {
    if (!this.shareOn) return false;
    const fn = this.transport.setShareAudioMuted;
    if (!fn) return false;
    return fn.call(this.transport, muted);
  }

  get activeRole(): string {
    return this.role;
  }

  private setState(next: MediaControllerState): void {
    if (this.state === next) return;
    this.state = next;
    this.events.onState?.(next);
  }

  /** Apply server voice policy (scope payload role/listenOnly). */
  applyVoicePolicy(role: string, listenOnly: boolean, outside = false): void {
    this.role = role || "active";
    this.listenOnly = listenOnly;
    this.outside = outside;
    if ((listenOnly || outside) && this.micOn) {
      void this.setMic(false);
    }
    if ((listenOnly || outside) && this.shareOn) {
      void this.setShare(false);
    }
    this.setState(
      listenOnly ? "listen-only" : outside ? "outside" : this.micOn ? "active" : "muted"
    );
  }

  async setMic(on: boolean): Promise<boolean> {
    if (on && (this.listenOnly || this.outside)) {
      this.events.onError(
        this.listenOnly ? MEDIA_ERRORS.listenOnlyMicOff : MEDIA_ERRORS.outsideVoiceMic,
        this.listenOnly ? "listen_only" : "outside_voice"
      );
      this.onMicChanged(false);
      return false;
    }
    if (on && this.preferences.pttEnabled && !this.pttPressed) {
      this.onMicChanged(false);
      return false;
    }
    if (on) {
      const blocker = captureBlocker("microphone");
      if (blocker) {
        this.setState("error");
        this.events.onError(captureBlockerMessage("microphone", blocker), blocker);
        this.onMicChanged(false);
        return false;
      }
    }
    const epoch = this.lifecycle;
    this.setState("requesting");
    const ok = await this.transport.setMic(on);
    if (epoch !== this.lifecycle) return false; // forceMute/closeAll won the race
    if (ok) {
      this.micOn = on;
      this.setState(
        this.listenOnly ? "listen-only" : this.outside ? "outside" : on ? "active" : "muted"
      );
    } else {
      this.setState("error");
      this.events.onError(MEDIA_ERRORS.micUnavailable, "permission_denied");
    }
    this.onMicChanged(on && ok);
    return ok;
  }

  async setShare(on: boolean): Promise<boolean> {
    if (on && (this.listenOnly || this.outside)) {
      this.events.onError(MEDIA_ERRORS.outsideVoiceShare, "outside_voice");
      return false;
    }
    if (on) {
      const blocker = captureBlocker("screen");
      if (blocker) {
        this.events.onError(captureBlockerMessage("screen", blocker), blocker);
        this.onShareChanged(false);
        return false;
      }
    }
    const epoch = this.lifecycle;
    const ok = await this.transport.setShare(on);
    if (epoch !== this.lifecycle) return false;
    if (ok) this.shareOn = on;
    else if (on) this.events.onError(MEDIA_ERRORS.shareUnavailable);
    this.onShareChanged(on && ok);
    return ok;
  }

  /** Native browser "Stop sharing" ended the captured video track: clear
   * session state, unpublish on the active Mesh or SFU transport, and report
   * `share=false` once. */
  private handleExternalShareEnded(): void {
    const wasSharing = this.shareOn;
    this.shareOn = false;
    void this.transport.setShare(false);
    if (wasSharing) this.onShareChanged(false);
  }

  /** Replace the active screen source without ending the shared stage. */
  async replaceShare(): Promise<boolean> {
    if (this.listenOnly || this.outside) {
      this.events.onError(MEDIA_ERRORS.outsideVoiceShare, "outside_voice");
      return false;
    }
    if (!this.shareOn) return this.setShare(true);
    const epoch = this.lifecycle;
    const fn = this.transport.replaceShare;
    const ok = await (fn ? fn.call(this.transport) : this.transport.setShare(true));
    if (epoch !== this.lifecycle) return false;
    if (!ok) {
      this.events.onError(MEDIA_ERRORS.replaceShareFailed);
    }
    return ok;
  }

  // Push-to-talk.
  setPushToTalk(enabled: boolean): void {
    this.preferences.pttEnabled = enabled;
    if (enabled) {
      if (typeof window !== "undefined" && window.addEventListener) {
        if (this.blurHandler) {
          window.removeEventListener("blur", this.blurHandler);
        }
        this.blurHandler = () => {
          this.pttPressed = false;
          if (this.micOn) {
            this.micOn = false;
            this.onMicChanged(false);
            this.setState("muted");
            void this.transport.setMic(false);
          }
        };
        window.addEventListener("blur", this.blurHandler);
      }
      if (this.micOn) {
        this.micOn = false;
        this.onMicChanged(false);
        this.setState("muted");
        void this.transport.setMic(false);
      }
    } else if (this.blurHandler) {
      window.removeEventListener("blur", this.blurHandler);
      this.blurHandler = undefined;
    }
    this.persistPreferences();
  }

  async pressPushToTalk(): Promise<void> {
    if (!this.preferences.pttEnabled) return;
    this.pttPressed = true;
    if (!this.micOn && !this.listenOnly && !this.outside) {
      await this.setMicRaw(true);
    }
  }

  async releasePushToTalk(): Promise<void> {
    this.pttPressed = false;
    if (this.preferences.pttEnabled && this.micOn) {
      await this.setMicRaw(false);
    }
  }

  private async setMicRaw(on: boolean): Promise<void> {
    if (on) {
      const blocker = captureBlocker("microphone");
      if (blocker) {
        this.setState("error");
        this.events.onError(captureBlockerMessage("microphone", blocker), blocker);
        this.onMicChanged(false);
        return;
      }
    }
    const ok = await this.transport.setMic(on);
    if (ok) {
      this.micOn = on;
      this.setState(on ? "active" : "muted");
      this.onMicChanged(on);
    }
  }

  // Devices / preferences.
  async listAudioDevices(): Promise<MediaDeviceInfo[]> {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return [];
      return (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === "audioinput"
      );
    } catch {
      this.events.onError(MEDIA_ERRORS.listMicrophonesFailed, "device_unavailable");
      return [];
    }
  }

  async selectInputDevice(deviceId: string | undefined): Promise<boolean> {
    const ok = await this.transport.setAudioDevice(deviceId);
    if (ok) {
      if (deviceId) this.preferences.inputDeviceId = deviceId;
      else delete this.preferences.inputDeviceId;
      this.persistPreferences();
    } else {
      this.setState("error");
    }
    this.events.onState?.(this.state);
    return ok;
  }

  setOutputVolume(volume: number): void {
    this.preferences.outputVolume = Math.max(0, Math.min(1, volume));
    const peers = new Set<string>([
      ...this.transport.peers.keys(),
      ...this.preferences.peerVolumes.keys(),
      ...this.preferences.peerMuted.keys(),
    ]);
    for (const peerId of peers) this.applyPeerPlayback(peerId);
    this.persistPreferences();
  }

  setPeerVolume(peerId: string, volume: number): void {
    this.preferences.peerVolumes.set(peerId, Math.max(0, Math.min(1, volume)));
    this.applyPeerPlayback(peerId);
    this.persistPreferences();
  }

  setPeerMuted(peerId: string, muted: boolean): void {
    if (muted) this.preferences.peerMuted.add(peerId);
    else this.preferences.peerMuted.delete(peerId);
    this.applyPeerPlayback(peerId);
    this.persistPreferences();
  }

  private applyPeerPlayback(peerId: string): void {
    const vol = (this.preferences.peerVolumes.get(peerId) ?? 1) * this.preferences.outputVolume;
    this.transport.setPeerPlayback(peerId, vol, this.preferences.peerMuted.has(peerId));
  }

  setChimeEnabled(enabled: boolean): void {
    this.preferences.chimeEnabled = enabled;
    this.persistPreferences();
  }

  /** Toggle browser noise suppression (persisted + applied live). */
  setNoiseSuppression(enabled: boolean): void {
    this.preferences.noiseSuppression = !!enabled;
    this.transport.setAudioProcessing?.(
      this.preferences.noiseSuppression,
      this.preferences.echoCancellation
    );
    this.persistPreferences();
  }

  /** Toggle browser echo cancellation (persisted + applied live). */
  setEchoCancellation(enabled: boolean): void {
    this.preferences.echoCancellation = !!enabled;
    this.transport.setAudioProcessing?.(
      this.preferences.noiseSuppression,
      this.preferences.echoCancellation
    );
    this.persistPreferences();
  }

  /** Choose + persist the screen-share quality preset. */
  setShareQuality(quality: ShareQualityId): void {
    if (sharePreset(quality).id !== quality) return;
    this.preferences.shareQuality = quality;
    this.transport.setShareQuality?.(quality);
    saveShareQuality(quality);
  }

  /** Switch the active remote presenter stream. */
  selectPresenter(peerId: string): boolean {
    const fn = this.transport.selectPresenter;
    if (!fn) return false;
    fn.call(this.transport, peerId);
    return true;
  }

  /** Apply a server-minted SFU grant (hybrid transport activates SFU). */
  async applySfuGrant(grant: SfuGrantPayload): Promise<void> {
    const fn = this.transport.applySfuGrant;
    if (!fn) return;
    await fn.call(this.transport, grant);
  }

  /** Drop the active SFU grant (scope/region departure or teardown). */
  clearSfuGrant(room?: string): void {
    this.transport.clearSfuGrant?.(room);
  }

  /** Whether the hybrid transport is currently routing media via SFU. */
  sfuActive(): boolean {
    const t = this.transport as { sfuActive?: () => boolean };
    return typeof t.sfuActive === "function" ? t.sfuActive() : false;
  }

  // Transport delegation.
  async dial(id: string): Promise<void> {
    await this.transport.dial(id);
  }
  async onScopeJoined(joined: string[]): Promise<void> {
    await this.transport.onScopeJoined(joined);
    if (!this.listenOnly && !this.outside) {
      this.setState(this.micOn ? "active" : "muted");
    }
  }
  onScopeLeft(left: string[]): void {
    this.transport.onScopeLeft(left);
  }
  async onOffer(offer: { from?: string; target: string; sdp: string }): Promise<void> {
    await this.transport.onOffer(offer);
  }
  async onAnswer(answer: { from?: string; target: string; sdp: string }): Promise<void> {
    await this.transport.onAnswer(answer);
  }
  async onIce(ice: {
    from?: string;
    target: string;
    sdp?: string;
    candidate: string;
  }): Promise<void> {
    await this.transport.onIce(ice);
  }
  teardown(ids: string[]): void {
    this.transport.teardown(ids);
  }
  forceMute(): void {
    this.lifecycle++;
    this.transport.forceMute();
    this.micOn = false;
    this.shareOn = false;
    this.onMicChanged(false);
    this.onShareChanged(false);
    this.setState(this.listenOnly ? "listen-only" : "muted");
  }
  remotePeerGone(peerId: string): void {
    this.transport.remotePeerGone(peerId);
    const removedVolume = this.preferences.peerVolumes.delete(peerId);
    const removedMute = this.preferences.peerMuted.delete(peerId);
    if (removedVolume || removedMute) {
      this.persistPreferences();
    }
  }
  remoteShareStopped(peerId: string): void {
    this.transport.remoteShareStopped(peerId);
  }
  /** Tear down the transport. `preserveIntent` keeps the desired mic/share
   * flags (host state) intact for a transient WS reconnect so `welcome` can
   * re-assert the mic and detect a dropped share. */
  closeAll(preserveIntent = false): void {
    this.lifecycle++;
    this.transport.closeAll();
    this.micOn = false;
    this.shareOn = false;
    if (!preserveIntent) {
      this.onMicChanged(false);
      this.onShareChanged(false);
    } else {
      // Transient WS drop: the fresh `welcome` then `scope` frames rebuild
      // session state. Clear stale listen-only/outside locks and a held PTT
      // flag so `welcome` can restore a live mic when the new scope allows it
      // (policy still governs once the fresh scope arrives; PTT preference
      // stays enabled so an auto-held mic never reopens unheld).
      this.role = "active";
      this.listenOnly = false;
      this.outside = false;
      this.pttPressed = false;
    }
    if (this.blurHandler) {
      window.removeEventListener("blur", this.blurHandler);
      this.blurHandler = undefined;
    }
    this.setState("idle");
  }
  async restartIce(peerId: string): Promise<void> {
    await this.transport.restartIce(peerId);
  }
}

/// Backwards-compatible primary export used by the legacy app shell/tests.

export class Media extends MediaController {}
