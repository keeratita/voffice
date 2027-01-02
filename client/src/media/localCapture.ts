// Local media capture pipeline: owns browser microphone (`getUserMedia`) and
// screen-share (`getDisplayMedia`) acquisition, device switching, audio
// processing constraints, display quality constraints, local preview, local
// mic level metering, and native `track.ended` propagation.
//
// Kept transport-agnostic so both `MeshTransport` and `SfuBackend` consume the
// exact same captured `MediaStream` tracks without duplicating capture or
// mutating session state behind `MediaController`'s back.

import { sharePreset, type ShareQualityId } from "../sharePrefs";
import type { MediaErrorCode } from "../media";
import { MEDIA_ERRORS } from "../mediaMessages";
import { AudioLevelBank } from "./levelMeter";
import type { SfuLocalMedia } from "./sfuBackend";
import type { VideoPresenter } from "./videoPresenter";

export interface ShareReplacement {
  oldVideos: MediaStreamTrack[];
  oldAudios: MediaStreamTrack[];
  newStream: MediaStream;
  newVideo: MediaStreamTrack;
  newAudio: MediaStreamTrack | null;
  audioMuted: boolean;
}

export interface LocalMediaCaptureOptions {
  presenter: VideoPresenter;
  onError?: (message: string, code?: MediaErrorCode) => void;
  onShareAudio?: (available: boolean, muted: boolean) => void;
  /** Fired when the browser natively ends the active screen-share video track. */
  onShareVideoEnded?: () => void;
  /** Fired when a captured screen-share audio track ends while video continues. */
  onShareAudioEnded?: (track: MediaStreamTrack) => void;
}

export function isLiveMediaTrack(track: MediaStreamTrack): boolean {
  return (track as unknown as { readyState?: string }).readyState !== "ended";
}

export class LocalMediaCapture {
  private readonly presenter: VideoPresenter;
  private readonly levels = new AudioLevelBank();
  private onError?: (message: string, code?: MediaErrorCode) => void;
  private onShareAudio?: (available: boolean, muted: boolean) => void;
  private onShareVideoEnded?: () => void;
  private onShareAudioEnded?: (track: MediaStreamTrack) => void;

  private localStream: MediaStream | null = null;
  private activeShareStream: MediaStream | null = null;
  private preferredDeviceId: string | undefined;
  private noiseSuppression = true;
  private echoCancellation = true;
  private shareQualityId: ShareQualityId = "balanced";
  private shareAudioMutedFlag = false;
  private readonly endedShareAudio = new Set<MediaStreamTrack>();
  /** Bumped on forceMute/closeAll so in-flight permission/picker resolves
   * cannot install stale capture tracks after teardown. */
  private lifecycle = 0;

  constructor(options: LocalMediaCaptureOptions) {
    this.presenter = options.presenter;
    this.onError = options.onError;
    this.onShareAudio = options.onShareAudio;
    this.onShareVideoEnded = options.onShareVideoEnded;
    this.onShareAudioEnded = options.onShareAudioEnded;
  }

  /** Attach or update upward lifecycle hooks once the owning coordinator exists. */
  setCallbacks(callbacks: {
    onShareVideoEnded?: () => void;
    onShareAudioEnded?: (track: MediaStreamTrack) => void;
  }): void {
    if (callbacks.onShareVideoEnded !== undefined) {
      this.onShareVideoEnded = callbacks.onShareVideoEnded;
    }
    if (callbacks.onShareAudioEnded !== undefined) {
      this.onShareAudioEnded = callbacks.onShareAudioEnded;
    }
  }

  get micStream(): MediaStream | null {
    return this.localStream;
  }

  get shareStream(): MediaStream | null {
    return this.activeShareStream;
  }

  get micEnabled(): boolean {
    return this.localStream?.getAudioTracks().some((t) => t.enabled) ?? false;
  }

  shareQuality(): ShareQualityId {
    return this.shareQualityId;
  }

  /** Live audio tracks from the active share stream (excluding ended tracks). */
  liveShareAudioTracks(): MediaStreamTrack[] {
    if (!this.activeShareStream) return [];
    return this.activeShareStream
      .getAudioTracks()
      .filter((t) => isLiveMediaTrack(t) && !this.endedShareAudio.has(t));
  }

  shareAudioAvailable(): boolean {
    return this.activeShareStream !== null && this.liveShareAudioTracks().length > 0;
  }

  shareAudioMuted(): boolean {
    return this.shareAudioAvailable() && this.shareAudioMutedFlag;
  }

  /** Snapshot of local tracks and settings handed to an SFU backend on connect. */
  sfuLocalMedia(): SfuLocalMedia {
    return {
      micStream: this.localStream,
      micEnabled: this.micEnabled,
      shareStream: this.activeShareStream,
      shareAudioMuted: this.shareAudioMuted(),
      quality: this.shareQualityId,
    };
  }

  /** Local input meter: RMS lifted 4x so normal speech visibly moves the bars. */
  micLevel(): number {
    const stream = this.localStream;
    const track = stream?.getAudioTracks()[0];
    if (!stream || !track || !track.enabled) return 0;
    return this.levels.level("local", stream, true);
  }

  setPreferredAudioDevice(deviceId: string | undefined): void {
    this.preferredDeviceId = deviceId;
  }

  /** Apply noise suppression / echo cancellation live when a mic track exists
   * and retain them for subsequent captures (device switches included). */
  setAudioProcessing(noiseSuppression: boolean, echoCancellation: boolean): void {
    this.noiseSuppression = noiseSuppression;
    this.echoCancellation = echoCancellation;
    const tracks = this.localStream?.getAudioTracks() ?? [];
    for (const track of tracks) {
      const apply = (
        track as unknown as { applyConstraints?: (c: MediaTrackConstraints) => Promise<void> }
      ).applyConstraints;
      if (typeof apply !== "function") continue;
      try {
        void Promise.resolve(
          apply.call(track, {
            echoCancellation: this.echoCancellation,
            noiseSuppression: this.noiseSuppression,
          })
        ).catch(() => {
          // Browser/device may ignore or reject processing constraints.
        });
      } catch {
        // non-standard applyConstraints shape — keep the current track as-is
      }
    }
  }

  /** Update screen-share quality preset and apply display track constraints best-effort. */
  setShareQuality(quality: ShareQualityId): void {
    this.shareQualityId = quality;
    const preset = sharePreset(quality);
    const videoTracks = this.activeShareStream?.getVideoTracks() ?? [];
    for (const track of videoTracks) {
      const apply = (
        track as unknown as { applyConstraints?: (c: MediaTrackConstraints) => Promise<void> }
      ).applyConstraints;
      if (typeof apply !== "function") continue;
      try {
        void Promise.resolve(
          apply.call(track, {
            width: { max: preset.width },
            height: { max: preset.height },
            frameRate: { max: preset.frameRate },
          })
        ).catch(() => {
          // Browser may ignore or reject display track constraints.
        });
      } catch {
        // non-standard applyConstraints shape — leave the track unchanged
      }
    }
  }

  setShareAudioMuted(muted: boolean): boolean {
    const tracks = this.liveShareAudioTracks();
    if (!tracks.length) {
      this.shareAudioMutedFlag = false;
      return false;
    }
    this.shareAudioMutedFlag = muted;
    for (const t of tracks) t.enabled = !muted;
    this.onShareAudio?.(true, muted);
    return true;
  }

  private captureConstraints(deviceId?: string): MediaTrackConstraints {
    const constraints: MediaTrackConstraints = {
      echoCancellation: this.echoCancellation,
      noiseSuppression: this.noiseSuppression,
    };
    if (deviceId) constraints.deviceId = { exact: deviceId };
    return constraints;
  }

  private async captureAudio(): Promise<MediaStream> {
    if (this.preferredDeviceId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: this.captureConstraints(this.preferredDeviceId),
          video: false,
        });
      } catch {
        // Saved device disappeared: fall back to the system default once.
        this.preferredDeviceId = undefined;
      }
    }
    return await navigator.mediaDevices.getUserMedia({
      audio: this.captureConstraints(),
      video: false,
    });
  }

  private shareVideoConstraints(): MediaTrackConstraints {
    const preset = sharePreset(this.shareQualityId);
    return {
      width: { max: preset.width },
      height: { max: preset.height },
      frameRate: { max: preset.frameRate },
    };
  }

  /** Capture screen video + optional tab/system audio. Falls back once to
   * video-only when audio capture is unsupported, and once to unconstrained
   * video when mobile browsers reject desktop size/frameRate constraints. */
  private async captureDisplay(): Promise<MediaStream> {
    const devices = navigator.mediaDevices;
    const video = this.shareVideoConstraints();
    try {
      return await devices.getDisplayMedia({ video, audio: true });
    } catch (err) {
      const name = (err as { name?: string } | null)?.name ?? "";
      const msg = String((err as { message?: string } | null)?.message ?? "").toLowerCase();
      const unsupported =
        name === "NotSupportedError" ||
        name === "TypeError" ||
        name === "OverconstrainedError" ||
        name === "ConstraintNotSatisfiedError" ||
        msg.includes("audio");
      if (!unsupported) throw err;
      try {
        return await devices.getDisplayMedia({ video, audio: false });
      } catch (retryErr) {
        const retryName = (retryErr as { name?: string } | null)?.name ?? "";
        const constraintRejected =
          retryName === "OverconstrainedError" ||
          retryName === "ConstraintNotSatisfiedError" ||
          retryName === "TypeError";
        if (!constraintRejected) throw retryErr;
        return await devices.getDisplayMedia({ video: true, audio: false });
      }
    }
  }

  /** Acquire microphone when turning on (if not already captured) and apply
   * local track enabled state. `onAttach` binds the stream onto the active transport. */
  async setMic(on: boolean, onAttach?: (stream: MediaStream) => Promise<void>): Promise<boolean> {
    const epoch = this.lifecycle;
    try {
      if (on) {
        if (!this.localStream) {
          const stream = await this.captureAudio();
          if (epoch !== this.lifecycle) {
            stream.getTracks().forEach((t) => t.stop());
            return false;
          }
          this.localStream = stream;
        }
        if (onAttach) {
          await onAttach(this.localStream);
          if (epoch !== this.lifecycle) return false;
        }
      }
      if (epoch !== this.lifecycle) return false;
      this.localStream?.getAudioTracks().forEach((t) => (t.enabled = on));
      return true;
    } catch {
      return false;
    }
  }

  /** Switch microphone input device via getUserMedia, rebinding the active
   * transport before stopping the previous tracks. */
  async switchAudioDevice(
    deviceId: string | undefined,
    onRebind?: (stream: MediaStream) => Promise<void>
  ): Promise<boolean> {
    const epoch = this.lifecycle;
    try {
      const previousEnabled = this.localStream
        ? this.localStream.getAudioTracks().every((t) => t.enabled)
        : false;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: this.captureConstraints(deviceId),
        video: false,
      });
      if (epoch !== this.lifecycle) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const old = this.localStream;
      this.levels.forget("local");
      this.localStream = stream;
      this.preferredDeviceId = deviceId;
      stream.getAudioTracks().forEach((t) => (t.enabled = previousEnabled || false));
      if (onRebind) await onRebind(stream);
      old?.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      this.onError?.(MEDIA_ERRORS.micUnavailable, "permission_denied");
      return false;
    }
  }

  private shareEndedCleanups: Array<() => void> = [];

  private clearShareEnded(): void {
    if (this.shareEndedCleanups.length === 0) return;
    for (const cleanup of this.shareEndedCleanups) cleanup();
    this.shareEndedCleanups = [];
  }

  private installShareEnded(stream: MediaStream): void {
    this.clearShareEnded();
    for (const track of stream.getTracks()) {
      const cb = () => {
        if (this.activeShareStream !== stream) return;
        if (track.kind === "video") {
          this.onShareVideoEnded?.();
          return;
        }
        if (track.kind !== "audio") return;
        this.endedShareAudio.add(track);
        const media = stream as unknown as { removeTrack?: (t: MediaStreamTrack) => void };
        try {
          media.removeTrack?.(track);
        } catch {
          // stream may have already dropped the track
        }
        this.onShareAudioEnded?.(track);
        const available = this.shareAudioAvailable();
        if (!available) this.shareAudioMutedFlag = false;
        this.onShareAudio?.(available, available ? this.shareAudioMutedFlag : false);
      };
      const t = track as unknown as {
        addEventListener?: (type: string, cb: () => void) => void;
        removeEventListener?: (type: string, cb: () => void) => void;
      };
      t.addEventListener?.("ended", cb);
      if (typeof t.removeEventListener === "function") {
        this.shareEndedCleanups.push(() => t.removeEventListener?.("ended", cb));
      }
    }
  }

  /** Acquire a display capture stream, show muted local preview, and bind onto
   * the active transport. */
  async startShare(onAttach?: (stream: MediaStream) => Promise<void>): Promise<boolean> {
    const epoch = this.lifecycle;
    try {
      const stream = await this.captureDisplay();
      if (epoch !== this.lifecycle) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const previous = this.activeShareStream;
      this.endedShareAudio.clear();
      if (previous) {
        this.activeShareStream = null;
        previous.getTracks().forEach((t) => t.stop());
      }
      this.activeShareStream = stream;
      this.shareAudioMutedFlag = false;
      stream.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
      this.installShareEnded(stream);
      if (onAttach) await onAttach(stream);
      if (epoch !== this.lifecycle || this.activeShareStream !== stream) {
        this.clearShareEnded();
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      this.presenter.showLocal(stream);
      const available = this.shareAudioAvailable();
      this.onShareAudio?.(available, available ? this.shareAudioMutedFlag : false);
      return true;
    } catch {
      return false;
    }
  }

  /** Detach the active share from the transport, stop tracks, hide local
   * preview, and clear share-audio state. */
  async stopShare(onDetach?: () => Promise<void> | void): Promise<void> {
    this.clearShareEnded();
    const old = this.activeShareStream;
    this.activeShareStream = null;
    this.endedShareAudio.clear();
    this.shareAudioMutedFlag = false;
    if (onDetach) await onDetach();
    old?.getTracks().forEach((t) => t.stop());
    this.presenter.hideLocal();
    this.onShareAudio?.(false, false);
  }

  /** Capture a replacement display stream and swap tracks via `applySwap`.
   * If `applySwap` fails, stops the new capture and preserves the old share. */
  async replaceShare(applySwap: (swap: ShareReplacement) => Promise<boolean>): Promise<boolean> {
    if (!this.activeShareStream) return false;
    const epoch = this.lifecycle;
    let stream: MediaStream | null = null;
    try {
      stream = await this.captureDisplay();
      if (epoch !== this.lifecycle) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const old = this.activeShareStream;
      if (!old || old === stream) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newVideo = stream.getVideoTracks().find((t) => isLiveMediaTrack(t));
      const newAudio = stream.getAudioTracks().find((t) => isLiveMediaTrack(t)) ?? null;
      if (!newVideo) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      for (const extra of stream.getAudioTracks()) {
        if (extra !== newAudio) extra.stop();
      }
      const oldVideos = old.getVideoTracks().filter((t) => isLiveMediaTrack(t));
      const oldAudios = this.liveShareAudioTracks();
      const wantsMuted = this.shareAudioMutedFlag;
      if (newAudio) newAudio.enabled = !wantsMuted;
      const ok = await applySwap({
        oldVideos,
        oldAudios,
        newStream: stream,
        newVideo,
        newAudio,
        audioMuted: !!newAudio && wantsMuted,
      });
      if (!ok) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      if (epoch !== this.lifecycle || this.activeShareStream !== old) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      old.getTracks().forEach((t) => t.stop());
      this.endedShareAudio.clear();
      this.activeShareStream = stream;
      this.shareAudioMutedFlag = !!newAudio && wantsMuted;
      if (newAudio) newAudio.enabled = !this.shareAudioMutedFlag;
      this.installShareEnded(stream);
      this.presenter.showLocal(stream);
      this.onShareAudio?.(!!newAudio, !!newAudio && this.shareAudioMutedFlag);
      return true;
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      return false;
    }
  }

  /** Cancel pending captures and disable mic tracks (used by `forceMute`). */
  disableMicAndCancelPending(): void {
    this.lifecycle++;
    this.localStream?.getAudioTracks().forEach((t) => (t.enabled = false));
  }

  /** Release all local capture tracks and metering state. Safe to call twice. */
  closeAll(): void {
    this.lifecycle++;
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    this.clearShareEnded();
    this.activeShareStream?.getTracks().forEach((t) => t.stop());
    this.activeShareStream = null;
    this.shareAudioMutedFlag = false;
    this.endedShareAudio.clear();
    this.levels.close();
  }
}
