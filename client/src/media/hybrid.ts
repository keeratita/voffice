// HybridMediaTransport: retains `MeshTransport` for <=10 peer cohorts
// (pods/booths/Nearby/small Regions) and routes SFU-backed large/all-hands or
// opt-in scopes through a self-hosted LiveKit Server sidecar while sharing one
// `LocalMediaCapture` pipeline symmetrically across both peer transports.
//
// `livekit-client` is imported dynamically only when a valid `SfuGrant` arrives
// so it never enters the initial bundle.

import type { MediaErrorCode, MediaTransport } from "../media";
import { MEDIA_ERRORS } from "../mediaMessages";
import { isUsableSfuGrant } from "../sfu";
import type { ShareQualityId } from "../sharePrefs";
import type { SfuGrantPayload } from "../wire";
import type { AudioSinks } from "./audioSinks";
import type { LocalMediaCapture, ShareReplacement } from "./localCapture";
import type { SfuBackend, SfuBackendOptions, SfuLocalMedia } from "./sfuBackend";
import type { VideoPresenter } from "./videoPresenter";

export interface HybridMeshTransport extends MediaTransport {
  /** Peer-only publishing hooks used when `LocalMediaCapture` is shared. */
  publishMic?(stream: MediaStream | null): Promise<void>;
  publishShare?(stream: MediaStream | null): Promise<void>;
  replaceShareOnPeers?(swap: ShareReplacement): Promise<boolean>;
  detachShareAudioTrack?(track: MediaStreamTrack): void;
  applyShareSenderBitrate?(quality: ShareQualityId): void;
  cancelPending?(): void;
  /** Legacy test-double accessors when no `LocalMediaCapture` is supplied. */
  localAudioStream?(): MediaStream | null;
  shareMediaStream?(): MediaStream | null;
  shareQuality?(): ShareQualityId;
}

export interface HybridMediaTransportOptions {
  mesh: HybridMeshTransport;
  /** Shared local capture pipeline (microphone, display capture, local preview). */
  capture?: LocalMediaCapture;
  presenter: VideoPresenter;
  audioSinks: AudioSinks;
  playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  events?: {
    onError(message: string, code?: MediaErrorCode): void;
    onSfuState?(
      state: "mesh" | "connecting" | "connected" | "reconnecting" | "disconnected" | "error"
    ): void;
  };
  /** Test seam: replace the lazily imported LiveKit backend factory. */
  sfuFactory?: (options: SfuBackendOptions) => Promise<SfuBackend>;
  resolveName?: (peerId: string) => string | undefined;
}

export class HybridMediaTransport implements MediaTransport {
  private readonly mesh: HybridMeshTransport;
  private readonly capture: LocalMediaCapture | null;
  private readonly presenter: VideoPresenter;
  private readonly audioSinks: AudioSinks;
  private readonly playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  private readonly events?: HybridMediaTransportOptions["events"];
  private readonly sfuFactory?: (options: SfuBackendOptions) => Promise<SfuBackend>;
  private readonly resolveName?: (peerId: string) => string | undefined;

  private backend: SfuBackend | null = null;
  private grant: SfuGrantPayload | null = null;
  private generation = 0;

  constructor(options: HybridMediaTransportOptions) {
    this.mesh = options.mesh;
    this.capture = options.capture ?? null;
    this.presenter = options.presenter;
    this.audioSinks = options.audioSinks;
    this.playbackFor = options.playbackFor;
    this.events = options.events;
    this.sfuFactory = options.sfuFactory;
    this.resolveName = options.resolveName;
    if (this.capture) {
      this.capture.setCallbacks({
        onShareAudioEnded: (track) => this.handleShareAudioEnded(track),
      });
    }
  }

  /** True while the active transport path is the SFU backend. */
  sfuActive(): boolean {
    return this.backend !== null;
  }

  /** Exposed for telemetry/tests; never contains the access token. */
  sfuGrantSummary(): {
    room: string;
    scopeId: string;
    expiresAt: number;
    canPublish: boolean;
  } | null {
    const g = this.grant;
    if (!g) return null;
    return {
      room: g.room,
      scopeId: g.scopeId,
      expiresAt: g.expiresAt,
      canPublish: g.canPublish,
    };
  }

  private handleShareAudioEnded(track: MediaStreamTrack): void {
    const backend = this.backend;
    if (backend && this.capture) {
      void backend
        .publishScreenShare(this.capture.shareStream, {
          muted: this.capture.shareAudioMuted(),
          quality: this.capture.shareQuality(),
        })
        .catch(() => {});
      return;
    }
    this.mesh.detachShareAudioTrack?.(track);
  }

  private sfuOptions(): SfuBackendOptions {
    return {
      presenter: this.presenter,
      audioSinks: this.audioSinks,
      playbackFor: this.playbackFor,
      resolveName: this.resolveName,
      onError: (message, code) => this.events?.onError(message, code),
      onState: (state) => this.events?.onSfuState?.(state),
      onDisconnected: (reason) => {
        this.backend = null;
        this.grant = null;
        this.events?.onSfuState?.("mesh");
        void reason;
      },
    };
  }

  private async createBackend(): Promise<SfuBackend> {
    const options = this.sfuOptions();
    if (this.sfuFactory) return this.sfuFactory(options);
    const mod = await import("./livekitSfu");
    return mod.createLiveKitBackend(options);
  }

  private localMedia(): SfuLocalMedia {
    if (this.capture) return this.capture.sfuLocalMedia();
    const micStream = this.mesh.localAudioStream?.() ?? null;
    const tracks = micStream?.getAudioTracks() ?? [];
    const micEnabled = tracks.some((t) => t.enabled);
    const shareStream = this.mesh.shareMediaStream?.() ?? null;
    return {
      micStream,
      micEnabled,
      shareStream,
      shareAudioMuted: this.mesh.shareAudioMuted?.() ?? false,
      quality: this.mesh.shareQuality?.() ?? "balanced",
    };
  }

  /**
   * Apply a server-minted SfuGrant. Invalid grants (or any grant allowing
   * camera sources) are rejected without abandoning the mesh path.
   */
  async applySfuGrant(grant: SfuGrantPayload): Promise<void> {
    if (!isUsableSfuGrant(grant)) {
      this.events?.onError(MEDIA_ERRORS.sfuGrantRejected, "generic");
      return;
    }
    const generation = ++this.generation;
    const previous = this.backend;
    this.backend = null;
    this.grant = null;
    if (previous) {
      try {
        await previous.disconnect();
      } catch {
        // stale backend teardown never blocks a new grant
      }
    }
    if (generation !== this.generation) {
      return;
    }
    // Switching to SFU ends any in-flight mesh negotiations for this scope.
    this.mesh.cancelPending?.();
    if (this.mesh.peers.size > 0) this.mesh.teardown([...this.mesh.peers.keys()]);
    let backend: SfuBackend;
    try {
      backend = await this.createBackend();
    } catch (err) {
      console.error("SFU backend load failed", err);
      this.events?.onError(MEDIA_ERRORS.sfuUnavailable, "generic");
      return;
    }
    if (generation !== this.generation) {
      try {
        await backend.disconnect();
      } catch {
        // ignore stale teardown
      }
      return;
    }
    this.backend = backend;
    this.grant = grant;
    try {
      await backend.connect(grant, this.localMedia());
    } catch (err) {
      console.error("SFU connect failed", err);
      if (this.backend === backend) {
        this.backend = null;
        this.grant = null;
      }
      try {
        await backend.disconnect();
      } catch {
        // ignore
      }
      this.events?.onError(MEDIA_ERRORS.sfuJoinFailed, "generic");
    }
  }

  /** Explicit grant revoke / scope departure (server also kicks via Room Service). */
  clearSfuGrant(room?: string): void {
    if (room && this.grant && this.grant.room !== room) return;
    this.generation++;
    const backend = this.backend;
    this.backend = null;
    this.grant = null;
    if (backend) {
      void backend.disconnect().catch(() => {
        // best-effort teardown
      });
    }
  }

  get peers(): Map<string, RTCPeerConnection> {
    return this.mesh.peers;
  }

  async onScopeJoined(joined: string[]): Promise<void> {
    if (this.backend) return;
    await this.mesh.onScopeJoined(joined);
  }

  onScopeLeft(left: string[]): void {
    if (this.backend) return;
    this.mesh.onScopeLeft(left);
  }

  async dial(id: string): Promise<void> {
    if (this.backend) return;
    await this.mesh.dial(id);
  }

  async onOffer(offer: { from?: string; target: string; sdp: string }): Promise<void> {
    if (this.backend) return;
    await this.mesh.onOffer(offer);
  }

  async onAnswer(answer: { from?: string; target: string; sdp: string }): Promise<void> {
    if (this.backend) return;
    await this.mesh.onAnswer(answer);
  }

  async onIce(ice: {
    from?: string;
    target: string;
    sdp?: string;
    candidate: string;
  }): Promise<void> {
    if (this.backend) return;
    await this.mesh.onIce(ice);
  }

  teardown(peerIds: string[]): void {
    if (this.backend) {
      for (const id of peerIds) this.backend.remotePeerGone(id);
      return;
    }
    this.mesh.teardown(peerIds);
  }

  closeAll(): void {
    this.generation++;
    const backend = this.backend;
    this.backend = null;
    this.grant = null;
    if (backend) void backend.disconnect().catch(() => {});
    this.capture?.closeAll();
    this.mesh.closeAll();
  }

  async setMic(on: boolean): Promise<boolean> {
    if (this.capture) {
      const ok = await this.capture.setMic(on, async (stream) => {
        if (!this.backend) await this.mesh.publishMic?.(stream);
      });
      if (!ok) return false;
      const backend = this.backend;
      if (backend) {
        await backend.publishMicrophone(this.capture.micStream, on && this.capture.micEnabled);
      }
      return true;
    }
    const ok = await this.mesh.setMic(on);
    if (!ok) return false;
    const backend = this.backend;
    if (backend) {
      const stream = this.mesh.localAudioStream?.() ?? null;
      const enabled = !!stream && stream.getAudioTracks().some((t) => t.enabled);
      await backend.publishMicrophone(stream, on && enabled);
    }
    return ok;
  }

  async setShare(on: boolean): Promise<boolean> {
    if (this.capture) {
      if (on) {
        const ok = await this.capture.startShare(async (stream) => {
          if (!this.backend) await this.mesh.publishShare?.(stream);
        });
        if (!ok) return false;
        const backend = this.backend;
        if (backend) {
          await backend.publishScreenShare(this.capture.shareStream, {
            muted: this.capture.shareAudioMuted(),
            quality: this.capture.shareQuality(),
          });
        }
        return true;
      }
      await this.capture.stopShare(async () => {
        const backend = this.backend;
        if (backend) {
          await backend.publishScreenShare(null, {
            muted: false,
            quality: this.capture!.shareQuality(),
          });
        } else {
          await this.mesh.publishShare?.(null);
        }
      });
      return true;
    }
    const ok = await this.mesh.setShare(on);
    if (!ok) return false;
    const backend = this.backend;
    if (backend) {
      await backend.publishScreenShare(on ? (this.mesh.shareMediaStream?.() ?? null) : null, {
        muted: this.mesh.shareAudioMuted?.() ?? false,
        quality: this.mesh.shareQuality?.() ?? "balanced",
      });
    }
    return ok;
  }

  async replaceShare(): Promise<boolean> {
    if (this.capture) {
      if (!this.capture.shareStream) return this.setShare(true);
      return this.capture.replaceShare(async (swap) => {
        const backend = this.backend;
        if (backend) {
          await backend.publishScreenShare(swap.newStream, {
            muted: swap.audioMuted,
            quality: this.capture!.shareQuality(),
          });
          return true;
        }
        return (await this.mesh.replaceShareOnPeers?.(swap)) ?? false;
      });
    }
    if (this.backend) {
      const ok = this.mesh.replaceShare
        ? await this.mesh.replaceShare()
        : await this.mesh.setShare(true);
      if (!ok) return false;
      const backend = this.backend;
      if (backend) {
        await backend.publishScreenShare(this.mesh.shareMediaStream?.() ?? null, {
          muted: this.mesh.shareAudioMuted?.() ?? false,
          quality: this.mesh.shareQuality?.() ?? "balanced",
        });
      }
      return ok;
    }
    if (!this.mesh.replaceShare) return this.mesh.setShare(true);
    return this.mesh.replaceShare();
  }

  shareAudioAvailable(): boolean {
    return this.capture
      ? this.capture.shareAudioAvailable()
      : (this.mesh.shareAudioAvailable?.() ?? false);
  }

  shareAudioMuted(): boolean {
    return this.capture ? this.capture.shareAudioMuted() : (this.mesh.shareAudioMuted?.() ?? false);
  }

  setShareAudioMuted(muted: boolean): boolean {
    const changed = this.capture
      ? this.capture.setShareAudioMuted(muted)
      : (this.mesh.setShareAudioMuted?.(muted) ?? false);
    this.backend?.setShareAudioMuted(muted);
    return changed;
  }

  forceMute(): void {
    if (this.capture) {
      this.capture.disableMicAndCancelPending();
      this.backend?.forceMute();
      void this.setShare(false);
      return;
    }
    this.mesh.forceMute();
    this.backend?.forceMute();
  }

  remotePeerGone(peerId: string): void {
    this.mesh.remotePeerGone(peerId);
    this.backend?.remotePeerGone(peerId);
  }

  remoteShareStopped(peerId: string): void {
    this.mesh.remoteShareStopped(peerId);
    this.backend?.remoteShareStopped(peerId);
  }

  setPeerPlayback(peerId: string, volume: number, muted: boolean): void {
    this.mesh.setPeerPlayback(peerId, volume, muted);
    this.backend?.setPeerPlayback(peerId, volume, muted);
  }

  async setAudioDevice(deviceId: string | undefined): Promise<boolean> {
    if (this.capture) {
      return this.capture.switchAudioDevice(deviceId, async (stream) => {
        if (this.backend) {
          await this.backend.publishMicrophone(stream, this.capture!.micEnabled);
        } else {
          await this.mesh.publishMic?.(stream);
        }
      });
    }
    const ok = await this.mesh.setAudioDevice(deviceId);
    if (ok && this.backend) {
      await this.backend.publishMicrophone(
        this.mesh.localAudioStream?.() ?? null,
        this.mesh
          .localAudioStream?.()
          ?.getAudioTracks()
          .some((t) => t.enabled) ?? false
      );
    }
    return ok;
  }

  setPreferredAudioDevice(deviceId: string | undefined): void {
    if (this.capture) this.capture.setPreferredAudioDevice(deviceId);
    else this.mesh.setPreferredAudioDevice(deviceId);
  }

  setAudioProcessing(noiseSuppression: boolean, echoCancellation: boolean): void {
    if (this.capture) this.capture.setAudioProcessing(noiseSuppression, echoCancellation);
    else this.mesh.setAudioProcessing?.(noiseSuppression, echoCancellation);
  }

  setShareQuality(quality: ShareQualityId): void {
    if (this.capture) {
      this.capture.setShareQuality(quality);
      if (this.backend) this.backend.setShareQuality(quality);
      else this.mesh.applyShareSenderBitrate?.(quality);
      return;
    }
    this.mesh.setShareQuality?.(quality);
    this.backend?.setShareQuality(quality);
  }

  selectPresenter(peerId: string): void {
    this.mesh.selectPresenter?.(peerId);
    this.backend?.selectPresenter(peerId);
  }

  micLevel(): number {
    return this.capture ? this.capture.micLevel() : this.mesh.micLevel();
  }

  peerLevels(): Map<string, number> {
    const levels = this.mesh.peerLevels();
    const backend = this.backend;
    if (!backend) return levels;
    for (const [id, level] of backend.peerLevels()) {
      levels.set(id, level);
    }
    return levels;
  }

  async restartIce(peerId: string): Promise<void> {
    if (this.backend) return;
    await this.mesh.restartIce(peerId);
  }
}
