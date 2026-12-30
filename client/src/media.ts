// WebRTC peer mesh. The narrow media boundary:
//   dial(peerId)      — open a P2P connection, negotiate via the relay
//   receive(offer)    — answer an offer from the relay
//   teardown(peerIds) — close the given connections
// Media never flows through the server; the relay forwards offer/answer/
// ice inside the same scope. Mic + screen share only (no camera); the share
// STREAM is scope-gated by membership, while share STATE broadcasts to the
// Space via presence. STUN is always advertised; TURN is optional.

import type { Connection } from "./connection";
import { AudioSinks, streamForTrack } from "./media/audioSinks";
import { AudioLevelBank } from "./media/levelMeter";
import { VideoPresenter } from "./media/videoPresenter";
import { loadAudioPreferences, saveAudioPreferences } from "./audioPrefs";
import {
  loadShareQuality,
  saveShareQuality,
  sharePreset,
  type ShareQualityId,
} from "./sharePrefs";
import { STUN_URLS, type SfuGrantPayload } from "./wire";
import { VOICE_POLICY } from "./contracts/layout-rules.generated";
import { HybridMediaTransport } from "./media/hybrid";

const STUN_FALLBACK: RTCIceServer[] = STUN_URLS.map((urls) => ({ urls }));

export type MediaErrorCode =
  | "permission_denied"
  | "device_unavailable"
  | "presenter_taken"
  | "scope_full"
  | "listen_only"
  | "outside_voice"
  | "renegotiation_failed"
  | "insecure_context"
  | "unsupported"
  | "generic";

export type CaptureKind = "microphone" | "screen";

export type CaptureBlocker = "insecure_context" | "unsupported";

/**
 * Why direct capture cannot even be attempted in this browser/page. Mobile
 * browsers expose `navigator.mediaDevices` only in a secure context (HTTPS or
 * localhost); surfacing that explicitly avoids mislabelling an insecure HTTP
 * page as a denied microphone permission.
 */
export function captureBlocker(kind: CaptureKind): CaptureBlocker | null {
  if (typeof window !== "undefined" && window.isSecureContext === false) {
    return "insecure_context";
  }
  const devices = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  const available =
    kind === "microphone"
      ? typeof devices?.getUserMedia === "function"
      : typeof devices?.getDisplayMedia === "function";
  return available ? null : "unsupported";
}

/** Actionable copy for `captureBlocker` outcomes across desktop and mobile. */
export function captureBlockerMessage(kind: CaptureKind, blocker: CaptureBlocker): string {
  if (blocker === "insecure_context") {
    return kind === "microphone"
      ? "Microphone needs HTTPS — open vOffice over https:// to enable voice"
      : "Screen share needs HTTPS — open vOffice over https:// to present";
  }
  if (kind === "microphone") return "Microphone capture isn't available in this browser";
  return "Screen sharing isn't available in this browser — try Safari 27+ on iOS or a desktop browser";
}

export interface MediaEvents {
  onError(message: string, code?: MediaErrorCode): void;
  /** Optional state transition hook for Angular/signal consumers. */
  onState?(state: MediaControllerState): void;
  /** Screen-share audio availability changed (captured tab/system audio). */
  onShareAudio?(available: boolean, muted: boolean): void;
}

export type MediaControllerState =
  | "idle"
  | "requesting"
  | "active"
  | "muted"
  | "listen-only"
  | "outside"
  | "error";

export interface MediaTransport {
  readonly peers: Map<string, RTCPeerConnection>;
  onScopeJoined(joined: string[]): Promise<void>;
  onScopeLeft(left: string[]): void;
  dial(id: string): Promise<void>;
  onOffer(offer: { from?: string; target: string; sdp: string }): Promise<void>;
  onAnswer(answer: { from?: string; target: string; sdp: string }): Promise<void>;
  onIce(ice: { from?: string; target: string; sdp?: string; candidate: string }): Promise<void>;
  teardown(peerIds: string[]): void;
  closeAll(): void;
  setMic(on: boolean): Promise<boolean>;
  setShare(on: boolean): Promise<boolean>;
  /** Swap the shared capture stream on existing senders without stopping the share. */
  replaceShare?(): Promise<boolean>;
  /** Optional captured screen-share audio (tab/system audio). */
  shareAudioAvailable?(): boolean;
  shareAudioMuted?(): boolean;
  setShareAudioMuted?(muted: boolean): boolean;
  forceMute(): void;
  remotePeerGone(peerId: string): void;
  remoteShareStopped(peerId: string): void;
  setPeerPlayback(peerId: string, volume: number, muted: boolean): void;
  setAudioDevice(deviceId: string | undefined): Promise<boolean>;
  /** Preferred mic input for subsequent capture; undefined = system default. */
  setPreferredAudioDevice(deviceId: string | undefined): void;
  /** Browser-side input processing flags (live applyConstraints + capture). */
  setAudioProcessing?(noiseSuppression: boolean, echoCancellation: boolean): void;
  /** Capture/bitrate quality preset for screen sharing. */
  setShareQuality?(quality: ShareQualityId): void;
  /** Choose which remote presenter's stream is displayed. */
  selectPresenter?(peerId: string): void;
  /** Normalised 0..1 local microphone level (0 when muted/idle). */
  micLevel(): number;
  /** Normalised 0..1 audio levels for peers with an attached remote stream. */
  peerLevels(): Map<string, number>;
  restartIce(peerId: string): Promise<void>;
  /** Hybrid SFU grant entry points (mesh transport ignores/no-ops). */
  applySfuGrant?(grant: SfuGrantPayload): Promise<void> | void;
  clearSfuGrant?(room?: string): void;
  /** Local captured streams owned by the mesh capture pipeline. */
  localAudioStream?(): MediaStream | null;
  shareMediaStream?(): MediaStream | null;
  shareQuality?(): ShareQualityId;
}

export interface MediaSinksOptions {
  audioSinks?: AudioSinks;
  presenter?: VideoPresenter;
  /** Per-peer playback snapshot applied when a remote audio track attaches. */
  playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
}

export class MeshTransport implements MediaTransport {
  static readonly MAX_PEERS = VOICE_POLICY.maxScope;
  private conn: Connection;
  public readonly peers = new Map<string, RTCPeerConnection>();
  private localStream: MediaStream | null = null;
  private shareStream: MediaStream | null = null;
  /** Per-peer dedicated audio transceiver carrying captured screen audio
   * (separate from the mic m-line; reused across share cycles). */
  private readonly shareAudioTx = new Map<string, RTCRtpTransceiver>();
  private shareAudioMutedFlag = false;
  private readonly endedShareAudio = new Set<MediaStreamTrack>();
  private events: MediaEvents;
  private onMicChanged: (on: boolean) => void;
  private onShareChanged: (on: boolean) => void;
  private audioSinks: AudioSinks;
  private presenter: VideoPresenter;
  private playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  private preferredDeviceId: string | undefined;
  /** Input processing constraints (defaults preserve browser defaults). */
  private noiseSuppression = true;
  private echoCancellation = true;
  private shareQualityId: ShareQualityId = "balanced";
  private readonly levels = new AudioLevelBank();
  private readonly remoteAudio = new Map<string, MediaStream>();
  /** One peer can deliver both mic audio and share audio tracks; merge
   * them into a single remote stream fed to the peer's AudioSink. */
  private readonly remoteAudioParts = new Map<
    string,
    Map<MediaStreamTrack, { track: MediaStreamTrack; source: unknown }>
  >();
  private iceServers: RTCIceServer[] = STUN_FALLBACK;
  private iceLoaded = false;
  private iceLoading: Promise<void> | null = null;
  /** Bumped by closeAll/forceMute so in-flight permission/picker promises
   * cannot install capture tracks or fire true callbacks after teardown. */
  private lifecycle = 0;

  constructor(
    conn: Connection,
    events: MediaEvents,
    onMicChanged: (on: boolean) => void,
    onShareChanged: (on: boolean) => void,
    sinks: MediaSinksOptions = {}
  ) {
    this.conn = conn;
    this.events = events;
    this.onMicChanged = onMicChanged;
    this.onShareChanged = onShareChanged;
    this.audioSinks = sinks.audioSinks ?? new AudioSinks();
    this.presenter = sinks.presenter ?? new VideoPresenter();
    this.playbackFor = sinks.playbackFor;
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

  setPreferredAudioDevice(deviceId: string | undefined): void {
    this.preferredDeviceId = deviceId;
  }

  /** Apply noise suppression / echo cancellation live when a mic track
   * exists and retain them for the next capture (device switches included). */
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

  /** Local input meter: RMS lifted 4× so normal speech visibly moves the bars. */
  micLevel(): number {
    const stream = this.localStream;
    const track = stream?.getAudioTracks()[0];
    if (!stream || !track || !track.enabled) return 0;
    return this.levels.level("local", stream, true);
  }

  /** Remote speech levels for the roster/avatar speaking indicators. */
  peerLevels(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [id, stream] of this.remoteAudio) {
      const track = stream.getAudioTracks()[0];
      if (!track || track.readyState === "ended") continue;
      out.set(id, this.levels.level(`peer:${id}`, stream, true));
    }
    return out;
  }

  /** Mic is a conversation tool: enabled only inside scope; leaving force-mutes. */
  async setMic(on: boolean): Promise<boolean> {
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
        // Bind the mic to the existing sendrecv audio transceiver via
        // replaceTrack: the m-line already allows sending, so no SDP
        // renegotiation (and no simultaneous-offer glare) is needed.
        for (const [id, p] of this.peers) {
          let fallbackAdded = false;
          for (const t of this.localStream.getAudioTracks()) {
            if (!(await this.bindAudioTrack(id, p, t, this.localStream))) fallbackAdded = true;
            if (epoch !== this.lifecycle) return false;
          }
          if (fallbackAdded) {
            this.ignoreNegotiation.add(id);
            this.requestRenegotiate(id);
          }
        }
      }
      if (epoch !== this.lifecycle) return false;
      // muting is a local track state — the peer mesh keeps negotiating
      this.localStream?.getAudioTracks().forEach((t) => (t.enabled = on));
      this.onMicChanged(on);
      return true;
    } catch {
      return false;
    }
  }

  /** Capture screen video + optional tab/system audio. Browsers without
   * display-audio support either return a video-only stream or reject an
   * audio-enabled request with a constraints/type error — fall back once to
   * video-only (never re-prompt after user cancellation/permission denial). */
  private shareVideoConstraints(): MediaTrackConstraints {
    const preset = sharePreset(this.shareQualityId);
    return {
      width: { max: preset.width },
      height: { max: preset.height },
      frameRate: { max: preset.frameRate },
    };
  }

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
        // Mobile display capture can reject desktop-oriented size/rate
        // constraints; keep the picker usable with an unconstrained video
        // request instead of failing the share outright.
        return await devices.getDisplayMedia({ video: true, audio: false });
      }
    }
  }

  private isLiveTrack(track: MediaStreamTrack): boolean {
    return (track as unknown as { readyState?: string }).readyState !== "ended";
  }

  /** Live audio tracks from the active share stream (excluding ended tracks). */
  private liveShareAudioTracks(): MediaStreamTrack[] {
    if (!this.shareStream) return [];
    return this.shareStream
      .getAudioTracks()
      .filter((t) => this.isLiveTrack(t) && !this.endedShareAudio.has(t));
  }

  /** Captured tab/system audio state + local sharer mute control. */
  shareAudioAvailable(): boolean {
    return this.shareStream !== null && this.liveShareAudioTracks().length > 0;
  }

  shareAudioMuted(): boolean {
    return this.shareAudioAvailable() && this.shareAudioMutedFlag;
  }

  /** Expose mesh-owned capture/preview streams for SFU publishing. */
  localAudioStream(): MediaStream | null {
    return this.localStream;
  }

  shareMediaStream(): MediaStream | null {
    return this.shareStream;
  }

  shareQuality(): ShareQualityId {
    return this.shareQualityId;
  }

  setShareAudioMuted(muted: boolean): boolean {
    const tracks = this.liveShareAudioTracks();
    if (!tracks.length) {
      this.shareAudioMutedFlag = false;
      return false;
    }
    this.shareAudioMutedFlag = muted;
    for (const t of tracks) t.enabled = !muted;
    this.events.onShareAudio?.(true, muted);
    return true;
  }

  /** Watch native track ends for the current share: video end stops the
   * capture; audio end detaches that sender while video keeps sharing. */
  private installShareEnded(stream: MediaStream): void {
    for (const track of stream.getTracks()) {
      const cb = () => {
        if (this.shareStream !== stream) return;
        if (track.kind === "video") {
          void this.setShare(false);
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
        for (const [, p] of this.peers) {
          for (const sender of p.getSenders()) {
            if (sender.track !== track) continue;
            const swap = sender.replaceTrack;
            if (typeof swap !== "function") continue;
            try {
              void swap.call(sender, null).catch(() => {});
            } catch {
              // ignore detachment failure; ended track no longer emits audio
            }
          }
        }
        const available = this.shareAudioAvailable();
        if (!available) this.shareAudioMutedFlag = false;
        this.events.onShareAudio?.(available, available ? this.shareAudioMutedFlag : false);
      };
      const t = track as unknown as { addEventListener?: (type: string, cb: () => void) => void };
      t.addEventListener?.("ended", cb);
    }
  }

  /** Slide a share audio track onto the peer's dedicated audio m-line,
   * creating that transceiver lazily (or falling back to addTrack on mocks). */
  private async attachShareAudio(
    id: string,
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream,
    initial: boolean
  ): Promise<boolean> {
    const tx = this.shareAudioTx.get(id);
    if (tx?.sender) {
      if (tx.sender.track === track) return false;
      const swap = tx.sender.replaceTrack;
      if (typeof swap === "function") {
        try {
          await swap.call(tx.sender, track);
          return false;
        } catch {
          // fall through to addTrack fallback
        }
      }
    } else if (!tx) {
      const addTx = pc.addTransceiver as unknown as
        | ((track?: MediaStreamTrack, init?: RTCRtpTransceiverInit) => RTCRtpTransceiver | undefined)
        | undefined;
      let created: RTCRtpTransceiver | undefined;
      if (typeof addTx === "function") {
        try {
          created = addTx.call(pc, track, { direction: "sendonly", streams: [stream] });
        } catch {
          created = undefined;
        }
      }
      if (created) {
        this.shareAudioTx.set(id, created);
        return !initial;
      }
    }
    if (!pc.getSenders().some((s) => s.track === track)) {
      pc.addTrack(track, stream);
      return !initial;
    }
    return false;
  }

  private async attachShareTracks(
    id: string,
    pc: RTCPeerConnection,
    initial: boolean
  ): Promise<boolean> {
    const share = this.shareStream;
    if (!share) return false;
    let needsRenegotiate = false;
    for (const t of share.getVideoTracks()) {
      if (!this.isLiveTrack(t)) continue;
      if (!pc.getSenders().some((s) => s.track === t)) {
        pc.addTrack(t, share);
        if (!initial) needsRenegotiate = true;
      }
    }
    const audio = this.liveShareAudioTracks()[0];
    if (audio) {
      const needs = await this.attachShareAudio(id, pc, audio, share, initial);
      if (needs) needsRenegotiate = true;
    }
    return needsRenegotiate;
  }

  private async attachShareTracksToPeers(initial = false): Promise<void> {
    for (const [id, pc] of this.peers) {
      const needs = await this.attachShareTracks(id, pc, initial);
      if (needs) {
        // Swallow the negotiationneeded queued by addTrack/addTransceiver;
        // the explicit renewal below already includes these m-lines.
        this.ignoreNegotiation.add(id);
        this.requestRenegotiate(id);
      }
    }
  }

  /** Share the screen: STREAM scoped like audio, STATE rides presence, and
   * optional captured tab/system audio rides its own peer audio transceiver
   * (never a local sink -> no sharer echo). */
  async setShare(on: boolean): Promise<boolean> {
    const epoch = this.lifecycle;
    try {
      if (on) {
        const stream = await this.captureDisplay();
        if (epoch !== this.lifecycle) {
          stream.getTracks().forEach((t) => t.stop());
          return false;
        }
        const previous = this.shareStream;
        this.endedShareAudio.clear();
        if (previous) {
          this.shareStream = null;
          previous.getTracks().forEach((t) => t.stop());
        }
        this.shareStream = stream;
        this.shareAudioMutedFlag = false;
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
        this.installShareEnded(stream);
        await this.attachShareTracksToPeers(false);
        // Enforce the selected preset's sender bitrate on the freshly
        // attached share senders (capture constraints alone do not cap them).
        this.applyShareQuality();
        // local muted preview of the outgoing share (video element muted:
        // captured audio is sent to peers, never looped back locally)
        this.presenter.showLocal(this.shareStream);
        this.onShareChanged(on);
        const available = this.shareAudioAvailable();
        this.events.onShareAudio?.(available, available ? this.shareAudioMutedFlag : false);
      } else {
        const old = this.shareStream;
        this.shareStream = null;
        this.endedShareAudio.clear();
        this.shareAudioMutedFlag = false;
        const detaches: Promise<void>[] = [];
        for (const tx of this.shareAudioTx.values()) {
          const sender = tx.sender;
          if (!sender || typeof sender.replaceTrack !== "function" || !sender.track) continue;
          try {
            detaches.push(sender.replaceTrack(null).catch(() => {}));
          } catch {
            // sender is already gone with its peer connection
          }
        }
        await Promise.all(detaches);
        old?.getTracks().forEach((t) => t.stop());
        this.presenter.hideLocal();
        this.onShareChanged(on);
        this.events.onShareAudio?.(false, false);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** Replace the screen source while keeping the share active. The
   * existing peer transceivers swap their outgoing video/audio tracks via
   * replaceTrack (same kinds — no renegotiation unless audio newly appears)
   * and the local preview switches over; mute state carries across replace. */
  async replaceShare(): Promise<boolean> {
    if (!this.shareStream) return this.setShare(true);
    const epoch = this.lifecycle;
    let stream: MediaStream | null = null;
    try {
      stream = await this.captureDisplay();
      if (epoch !== this.lifecycle) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const old = this.shareStream;
      if (!old || old === stream) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newVideo = stream.getVideoTracks().find((t) => this.isLiveTrack(t));
      const newAudio = stream.getAudioTracks().find((t) => this.isLiveTrack(t)) ?? null;
      if (!newVideo) {
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      for (const extra of stream.getAudioTracks()) {
        if (extra !== newAudio) extra.stop();
      }
      const oldVideos = old.getVideoTracks().filter((t) => this.isLiveTrack(t));
      const oldAudios = this.liveShareAudioTracks();
      const wantsMuted = this.shareAudioMutedFlag;
      if (newAudio) newAudio.enabled = !wantsMuted;
      let failed = false;
      const renegPeers = new Set<string>();
      for (const [id, p] of this.peers) {
        let sentAudio = false;
        for (const sender of p.getSenders()) {
          const tr = sender.track;
          if (!tr) continue;
          if (oldVideos.includes(tr)) {
            if (typeof sender.replaceTrack !== "function") {
              failed = true;
              continue;
            }
            try {
              await sender.replaceTrack(newVideo);
            } catch {
              failed = true;
            }
          } else if (oldAudios.includes(tr)) {
            sentAudio = true;
            if (typeof sender.replaceTrack !== "function") {
              failed = true;
              continue;
            }
            try {
              await sender.replaceTrack(newAudio ?? null);
            } catch {
              failed = true;
            }
          }
        }
        if (newAudio && !sentAudio) {
          const tx = this.shareAudioTx.get(id);
          if (tx?.sender) {
            if (tx.sender.track !== newAudio) {
              if (typeof tx.sender.replaceTrack === "function") {
                try {
                  await tx.sender.replaceTrack(newAudio);
                } catch {
                  failed = true;
                }
              } else if (!p.getSenders().some((s) => s.track === newAudio)) {
                p.addTrack(newAudio, stream);
                renegPeers.add(id);
              }
            }
          } else {
            const addTx = p.addTransceiver as unknown as
              | ((track?: MediaStreamTrack, init?: RTCRtpTransceiverInit) => RTCRtpTransceiver | undefined)
              | undefined;
            let created: RTCRtpTransceiver | undefined;
            if (typeof addTx === "function") {
              try {
                created = addTx.call(p, newAudio, { direction: "sendonly", streams: [stream] });
              } catch {
                created = undefined;
              }
            }
            if (created) {
              this.shareAudioTx.set(id, created);
              renegPeers.add(id);
            } else if (!p.getSenders().some((s) => s.track === newAudio)) {
              p.addTrack(newAudio, stream);
              renegPeers.add(id);
            }
          }
        }
      }
      if (failed) {
        // Keep the previous capture untouched so nobody sees a half-swapped
        // outgoing track; the user can retry from the local preview.
        stream.getTracks().forEach((t) => t.stop());
        return false;
      }
      old.getTracks().forEach((t) => t.stop());
      this.endedShareAudio.clear();
      this.shareStream = stream;
      this.shareAudioMutedFlag = !!newAudio && wantsMuted;
      if (newAudio) newAudio.enabled = !this.shareAudioMutedFlag;
      this.installShareEnded(stream);
      for (const id of renegPeers) {
        this.ignoreNegotiation.add(id);
        this.requestRenegotiate(id);
      }
      this.presenter.showLocal(stream);
      this.events.onShareAudio?.(!!newAudio, !!newAudio && this.shareAudioMutedFlag);
      return true;
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      return false;
    }
  }

  forceMute(): void {
    // Cancel in-flight permission/picker acquisitions and stop sharing too.
    this.lifecycle++;
    this.localStream?.getAudioTracks().forEach((t) => (t.enabled = false));
    void this.setShare(false);
  }

  /** Load server-provided STUN + optional short-lived TURN credentials once
   * per media session; failures fall back to public STUN. */
  private async ensureIceConfig(): Promise<void> {
    if (this.iceLoaded) return;
    if (!this.iceLoading) {
      this.iceLoading = (async () => {
        try {
          if (typeof fetch === "function") {
            const res = await fetch("/rtc/config", { credentials: "include" });
            if (res.ok) {
              const body = (await res.json()) as { iceServers?: RTCIceServer[] };
              if (Array.isArray(body.iceServers) && body.iceServers.length > 0) {
                this.iceServers = body.iceServers;
              }
            }
          }
        } catch {
          // public STUN fallback remains
        } finally {
          this.iceLoaded = true;
          this.iceLoading = null;
        }
      })();
    }
    return this.iceLoading;
  }

  /** Merge a peer's incoming audio tracks (mic + captured screen audio)
   * into one stream for the peer's AudioSink, keeping per-peer playback prefs. */
  private attachRemoteAudioTrack(peerId: string, track: MediaStreamTrack, source: unknown): void {
    if (!track) return;
    let parts = this.remoteAudioParts.get(peerId);
    if (!parts) {
      parts = new Map();
      this.remoteAudioParts.set(peerId, parts);
    }
    if (parts.has(track)) return;
    parts.set(track, { track, source });
    const t = track as unknown as { addEventListener?: (type: string, cb: () => void) => void };
    t.addEventListener?.("ended", () => this.removeRemoteAudioTrack(peerId, track));
    this.refreshRemoteAudio(peerId);
  }

  private removeRemoteAudioTrack(peerId: string, track: MediaStreamTrack): void {
    const parts = this.remoteAudioParts.get(peerId);
    if (!parts || !parts.delete(track)) return;
    if (parts.size === 0) {
      this.clearRemoteAudio(peerId);
      return;
    }
    this.refreshRemoteAudio(peerId);
  }

  private refreshRemoteAudio(peerId: string): void {
    const parts = this.remoteAudioParts.get(peerId);
    if (!parts) return;
    const live = [...parts.values()].filter((p) => this.isLiveTrack(p.track));
    if (!live.length) {
      this.clearRemoteAudio(peerId);
      return;
    }
    let stream: unknown = null;
    const MediaStreamCtor = (globalThis as { MediaStream?: new (tracks: unknown[]) => unknown })
      .MediaStream;
    if (live.length === 1 && live[0]!.source) {
      // Preserve the single-source stream identity (and its tracks).
      stream = live[0]!.source;
    } else if (typeof MediaStreamCtor === "function") {
      stream = new MediaStreamCtor(live.map((p) => p.track));
    } else {
      stream = live[0]!.source ?? null;
    }
    if (!stream) return;
    this.remoteAudio.set(peerId, stream as MediaStream);
    this.audioSinks.attach(peerId, stream);
    const playback = this.playbackFor?.(peerId);
    if (playback) {
      this.audioSinks.setVolume(peerId, playback.volume);
      this.audioSinks.setMuted(peerId, playback.muted);
    }
  }

  private clearRemoteAudio(peerId: string): void {
    this.remoteAudioParts.delete(peerId);
    this.remoteAudio.delete(peerId);
    this.audioSinks.remove(peerId);
    this.levels.forget(`peer:${peerId}`);
  }

  private ensurePeer(id: string): RTCPeerConnection {
    let pc = this.peers.get(id);
    if (pc) return pc;
    pc = new RTCPeerConnection({ iceServers: this.iceServers });
    this.peers.set(id, pc);
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.conn.sendRelay("ice", id, "", JSON.stringify(e.candidate));
      }
    };
    // Remote media sinks (MEDIA-1): WebRTC's ontrack is the ONLY path that
    // delivers actual remote audio/video; RTP arrival without this leaves the
    // product silent and screen-shares invisible.
    pc.ontrack = (event: RTCTrackEvent) => {
      if (event.track.kind === "audio") {
        const stream: unknown = streamForTrack({ streams: event.streams, track: event.track });
        if (stream) this.attachRemoteAudioTrack(id, event.track as MediaStreamTrack, stream);
      } else if (event.track.kind === "video") {
        const stream: unknown = streamForTrack({ streams: event.streams, track: event.track });
        if (stream) {
          const name = this.conn.state.participants?.get(id)?.name ?? "Someone";
          this.presenter.showRemote(id, name, stream);
        }
      }
    };
    pc.oniceconnectionstatechange = () => {
      if (pc!.iceConnectionState === "failed") {
        this.teardown([id]);
        // ICE can fail transiently under load (9-browser headless) — if the
        // peer is still in scope, re-open the mesh with backoff instead of
        // leaving the pair silent (the smoke's cap checks read the mesh)
        const n = (this.dialRetries.get(id) ?? 0) + 1;
        this.dialRetries.set(id, n);
        if (n <= 4) {
          setTimeout(() => {
            if (this.conn.state.scopeOf.get(this.conn.state.meId ?? "")?.has(id)) {
              void this.dial(id).catch(() => {
                this.teardown([id]);
                this.events.onError("Voice connection hiccup — retrying", "renegotiation_failed");
              });
            } else {
              this.dialRetries.delete(id);
            }
          }, 1000 * Math.pow(2, n - 1));
        } else {
          this.dialRetries.delete(id);
        }
      }
    };
    pc.onconnectionstatechange = () => {
      // turns queued renegotiations loose only once the mesh stands — a
      // renew offer mid-handshake rolls the DTLS transport back and ICE
      // fails (SSL-role attribution) instead of upgrading
      if (pc!.connectionState === "connected") {
        this.dialRetries.delete(id);
        this.handshakeDone.add(id);
        this.drainRenegotiate(id);
      }
    };
    // Tracks attach AFTER the initial offer — the group forms first, the
    // user unmutes later (the real flow). The audio m-line is sendrecv
    // from the first offer, so unmute needs no renewal at all; only NEW
    // track kinds (screen share → video) genuinely need renegotiation.
    pc.onnegotiationneeded = () => {
      if (this.ignoreNegotiation.delete(id)) return;
      this.requestRenegotiate(id);
    };
    return pc;
  }

  private negotiating = new Set<string>();
  private audioAdded = new Set<string>(); // peer ids whose audio transceiver exists
  private audioTx = new Map<string, RTCRtpTransceiver>(); // existing sendrecv audio m-lines
  // addTransceiver/addTrack queues a negotiationneeded task; when we already
  // account for those changes explicitly (or the initial handshake owns the
  // m-line) swallow that single event so it cannot start a competing offer.
  private ignoreNegotiation = new Set<string>();
  private handshakeDone = new Set<string>();
  private pendingRenegotiate = new Set<string>(); // renewal queued until stable

  /** Request a renewal; drainRenegotiate defers it until the initial
   * handshake is stable/connected and the signalling state allows an offer. */
  private requestRenegotiate(id: string): void {
    this.pendingRenegotiate.add(id);
    this.drainRenegotiate(id);
  }

  /** Start one queued renewal if the peer is ready. Safe to call repeatedly
   * from connection/answer handlers: pending is consumed once. */
  private drainRenegotiate(id: string): void {
    if (this.negotiating.has(id)) return;
    const pc = this.peers.get(id);
    if (!pc) return;
    if (pc.connectionState !== "connected" || !this.handshakeDone.has(id)) return;
    if (pc.signalingState !== "stable") return; // drain after answer/stable
    if (!this.pendingRenegotiate.delete(id)) return;
    void this.renegotiate(id);
  }

  private renegRetries = new Map<string, number>(); // failed-renewal retry count
  private dialRetries = new Map<string, number>(); // failed-ICE re-dial backoff count

  /** Re-negotiate an established peer: new offer when the state is stable.
 Used for new track KINDS (screen share → video); mic changes ride the
 initial sendrecv audio m-line via replaceTrack and need no offer. */
  private async renegotiate(id: string): Promise<void> {
    const pc = this.peers.get(id);
    if (!pc) return; // torn down — nothing to renegotiate
    if (pc.signalingState !== "stable") {
      this.pendingRenegotiate.add(id);
      return;
    }
    this.negotiating.add(id);
    try {
      this.ensureAudio(pc, id);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.conn.sendRelay("offer", id, offer.sdp ?? "", "");
      this.renegRetries.delete(id);
      // The renewal may have just added the screen-share video sender.
      this.applyShareQuality();
    } catch (e) {
      // A dropped renewal must be retried, not lost: a NEW track kind
      // (screen share → video) has no m-line until a renewal lands.
      const n = (this.renegRetries.get(id) ?? 0) + 1;
      this.renegRetries.set(id, n);
      console.warn("renegotiate failed", id, `attempt ${n}`, pc.connectionState, pc.signalingState, e);
      if (n <= 2) {
        this.pendingRenegotiate.add(id);
        queueMicrotask(() => this.drainRenegotiate(id));
      }
    } finally {
      this.negotiating.delete(id);
    }
  }

  /** Open media to a peer in scope. */
  async dial(id: string): Promise<void> {
    await this.ensureIceConfig();
    if (!this.peers.has(id) && this.peers.size >= MeshTransport.MAX_PEERS) {
      this.events.onError("Voice group is full (max 10 peers)", "scope_full");
      return;
    }
    const pc = this.ensurePeer(id);
    try {
      this.ensureAudio(pc, id);
      // attach BEFORE the initial offer so its m-lines already cover any
      // existing local tracks; no follow-up renewal is needed for those.
      await this.attachLocalTracks(id, true);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.handshakeDone.add(id);
      this.conn.sendRelay("offer", id, offer.sdp ?? "", "");
    } catch (err) {
      // Never leave a half-dialed PeerConnection occupying a mesh slot.
      this.teardown([id]);
      throw err;
    }
  }

  /** The audio m-line must exist from the FIRST offer — later additions
 crash Chrome's m-line order check. Sendrecv from the start: a recvonly
 transceiver would NOT qualify for addTrack (it binds a fresh
 transceiver → a duplicated audio m-line), while a sendrecv one lets
 the mic attach to the existing m-line with no renegotiation at all. */
  private ensureAudio(pc: RTCPeerConnection, id: string): void {
    if (this.audioAdded.has(id)) return;
    if (typeof pc.addTransceiver === "function") {
      const tx = pc.addTransceiver("audio", { direction: "sendrecv" });
      if (tx?.sender && typeof tx.sender.replaceTrack === "function") this.audioTx.set(id, tx);
      this.audioAdded.add(id);
      this.ignoreNegotiation.add(id);
    }
  }

  /** Associate the transceiver created by a remote offer with our peer id.
   * Mocks without getTransceivers keep the legacy pre-created path. */
  private adoptRemoteAudio(id: string, pc: RTCPeerConnection): void {
    if (this.audioAdded.has(id)) return;
    const txs = typeof pc.getTransceivers === "function" ? pc.getTransceivers() : [];
    const tx = txs.find((t) => t.receiver?.track?.kind === "audio");
    if (!tx) {
      this.ensureAudio(pc, id);
      return;
    }
    this.audioTx.set(id, tx);
    this.audioAdded.add(id);
    const dir: string = typeof tx.direction === "string" ? tx.direction : "";
    if (dir !== "sendrecv") tx.direction = "sendrecv";
    // Direction flips applied before createAnswer can queue one
    // negotiationneeded task; it is already reflected in the answer.
    this.ignoreNegotiation.add(id);
  }

  /** Attach the mic track to the peer's sendrecv audio transceiver. Returns
   * true when bound via replaceTrack (no renegotiation needed); false when a
   * fallback addTrack was needed (caller must queue a renewal). */
  private async bindAudioTrack(
    id: string,
    pc: RTCPeerConnection,
    track: MediaStreamTrack,
    stream: MediaStream
  ): Promise<boolean> {
    const tx = this.audioTx.get(id);
    if (tx?.sender && typeof tx.sender.replaceTrack === "function") {
      if (tx.sender.track === track) return true;
      try {
        await tx.sender.replaceTrack(track);
        return true;
      } catch {
        // fall through to addTrack fallback
      }
    }
    if (!pc.getSenders().some((s) => s.track === track)) {
      pc.addTrack(track, stream);
      return false;
    }
    return true;
  }

  /** Attach local mic/share tracks. `initial`: called before the initial
   * offer/answer so included tracks need no renewal. Locally added video or
   * fallback audio (FakePC/mocks without transceivers) queues a renewal. */
  private async attachLocalTracks(id: string, initial: boolean): Promise<void> {
    const pc = this.ensurePeer(id);
    let renegotiate = false;
    if (this.localStream) {
      for (const t of this.localStream.getTracks()) {
        if (t.kind === "audio") {
          const bound = await this.bindAudioTrack(id, pc, t, this.localStream);
          if (!bound && !initial) renegotiate = true;
        } else if (!pc.getSenders().some((s) => s.track === t)) {
          pc.addTrack(t, this.localStream);
          if (!initial) renegotiate = true;
        }
      }
    }
    if (this.shareStream) {
      if (await this.attachShareTracks(id, pc, initial)) renegotiate = true;
    }
    if (renegotiate) {
      this.ignoreNegotiation.add(id);
      this.requestRenegotiate(id);
    } else if (initial) {
      this.ignoreNegotiation.add(id);
    }
  }

  async onOffer(offer: { from?: string; target: string; sdp: string; candidate?: string }): Promise<void> {
    // `from` is pinned by the relay at forward (the C→S frame names only the
    // target) — the receiver keys the peer by the SENDER, so the answer and
    // ICE candidates land on this connection.
    // Defensive fallback: a pre-`from` server leaves the sender unknown, so
    // the peer is keyed by the receiver's own id (the old convention) —
    // best-effort only; the shipped pair always stamps `from`.
    const peerId = offer.from || offer.target;
    await this.ensureIceConfig();
    if (!this.peers.has(peerId) && this.peers.size >= MeshTransport.MAX_PEERS) {
      this.events.onError("Voice group is full (max 10 peers)", "scope_full");
      return;
    }
    const pc = this.ensurePeer(peerId);
    try {
      if (pc.signalingState === "have-local-offer" || pc.signalingState === "have-local-pranswer") {
        // renegotiation glare: both sides offered at once (e.g. two users
        // unmuting in the same group) — roll back and take their offer
        await pc.setLocalDescription({ type: "rollback" });
      }
      // remote offer FIRST — its m-lines define the negotiation; attaching
      // local tracks before setRemoteDescription would add an extra local
      // transceiver and the answer's m-lines would mismatch the offer
      await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: offer.sdp }));
      // Adopt the audio m-line the REMOTE offer created (rather than
      // pre-creating a local transceiver, which Chrome leaves unmatched at
      // mid=null and drops from the answer → one-way audio). Flip it to
      // sendrecv before createAnswer so later replaceTrack needs no renewal.
      this.adoptRemoteAudio(peerId, pc);
      await this.attachLocalTracks(peerId, false);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.handshakeDone.add(peerId);
      this.conn.sendRelay("answer", peerId, answer.sdp ?? "", "");
      this.drainRenegotiate(peerId);
    } catch (err) {
      // A failed answer path must release the peer slot for the next attempt.
      this.teardown([peerId]);
      throw err;
    }
  }

  /** Resolve the peer an inbound relay frame belongs to. `from` is pinned by
   *  the relay (new servers) — the direct lookup is the real path. When
   *  `from` is absent (pre-`from` servers, best-effort only): the answer
   *  can only belong to our own outstanding offer, and ICE to a peer we
   *  offered or answered — match those states. */
  private resolvePeer(from: string | undefined): RTCPeerConnection | undefined {
    if (from) {
      const direct = this.peers.get(from);
      if (direct) return direct;
      return undefined;
    }
    const pending = [...this.peers.entries()].filter(
      ([, pc]) =>
        pc.signalingState === "have-local-offer" ||
        pc.signalingState === "have-local-pranswer" ||
        pc.signalingState === "have-remote-offer"
    );
    return pending.length === 1 ? pending[0][1] : undefined;
  }

  async onAnswer(answer: { from?: string; target: string; sdp: string }): Promise<void> {
    const pc = this.resolvePeer(answer.from);
    if (!pc) return;
    // an answer applies ONLY to our own pending offer (have-local-offer).
    // For the offerer the answer IS the first remote description — a
    // remoteDescription guard here would drop it (the pre-arbitration
    // double-dial masked this: both sides were offerer AND answerer).
    if (pc.signalingState !== "have-local-offer") return;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: answer.sdp }));
    } catch {
      // stale negotiation — the next negotiationneeded re-syncs
    }
    const peerId = answer.from ?? answer.target;
    this.handshakeDone.add(peerId);
    // The offerer's renewal answer lands the share video m-line; re-apply the
    // preset bitrate now that the sender's parameters are negotiable.
    this.applyShareQuality();
    this.drainRenegotiate(peerId);
  }

  async onIce(ice: { from?: string; target: string; candidate: string }): Promise<void> {
    const pc = this.resolvePeer(ice.from);
    if (!pc) return;
    try {
      await pc.addIceCandidate(JSON.parse(ice.candidate));
    } catch {
      // late candidates after renegotiation are harmless
    }
  }

  /** Server-directed teardown (scope split, convo-teardown, leave). */
  teardown(peerIds: string[]): void {
    for (const id of peerIds) {
      const pc = this.peers.get(id);
      this.peers.delete(id);
      this.audioAdded.delete(id);
      this.audioTx.delete(id);
      this.ignoreNegotiation.delete(id);
      this.handshakeDone.delete(id);
      this.pendingRenegotiate.delete(id);
      this.negotiating.delete(id);
      this.renegRetries.delete(id);
      this.shareAudioTx.delete(id);
      pc?.close();
      this.presenter.removeRemote(id);
      this.clearRemoteAudio(id);
    }
  }

  /** A scope gain: open mesh connections to every newly joined peer.
 Only the lexicographically-SMALLER side dials — if both dialed, every
 pair would get two offers (glare): rollbacks, mid re-assignment, and
 Chrome's m-line order rejection. The larger side answers the arriving
 offer. */
  async onScopeJoined(joined: string[]): Promise<void> {
    const me = this.conn.state.meId ?? "";
    for (const id of joined) {
      if (!this.peers.has(id) && me !== "" && me < id) {
        try {
          await this.dial(id);
        } catch {
          // One failed offer must not abort the rest of the scope: tear down
          // the half-built peer and report a typed UI error so the user can
          // retry (leave/re-enter or reconnect).
          this.teardown([id]);
          this.events.onError("Couldn't connect voice to someone — try stepping out and back in");
        }
      }
    }
  }

  /** A scope left: same as mapped teardown (server also sends teardown). */
  onScopeLeft(left: string[]): void {
    this.teardown(left);
  }

  /** Presence share=false (or participant gone): the peer stopped sharing
   * (or left) — close their viewer panel without tearing down audio/mic. */
  remoteShareStopped(peerId: string): void {
    this.presenter.removeRemote(peerId);
  }

  /** Participant removed from presence: detach remote audio + presenter. */
  remotePeerGone(peerId: string): void {
    this.presenter.removeRemote(peerId);
    this.shareAudioTx.delete(peerId);
    this.clearRemoteAudio(peerId);
  }

  /** Per-peer playback preferences (volume 0..1 / independent mute). */
  setPeerPlayback(peerId: string, volume: number, muted: boolean): void {
    this.audioSinks.setVolume(peerId, volume);
    this.audioSinks.setMuted(peerId, muted);
  }

  /** Choose a screen-share quality preset for subsequent captures and
   * apply its limitations to an active share (track constraints + sender
   * maxBitrate, best-effort where the browser supports them). */
  setShareQuality(quality: ShareQualityId): void {
    this.shareQualityId = quality;
    this.applyShareQuality();
  }

  private applyShareQuality(): void {
    const preset = sharePreset(this.shareQualityId);
    const videoTracks = this.shareStream?.getVideoTracks() ?? [];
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
    if (!this.shareStream) return;
    const tracks = new Set(videoTracks);
    for (const [, pc] of this.peers) {
      for (const sender of pc.getSenders()) {
        const track = sender.track;
        if (!track || !tracks.has(track)) continue;
        const tunable = sender as unknown as {
          getParameters?: () => RTCRtpSendParameters;
          setParameters?: (params: RTCRtpSendParameters) => Promise<void>;
        };
        if (typeof tunable.getParameters !== "function" || typeof tunable.setParameters !== "function") {
          continue;
        }
        try {
          const params = tunable.getParameters();
          const encodings =
            params.encodings && params.encodings.length > 0
              ? params.encodings
              : [{} as RTCRtpEncodingParameters];
          const next: RTCRtpSendParameters = {
            ...params,
            encodings: encodings.map((encoding) => ({
              ...encoding,
              maxBitrate: preset.maxBitrate,
            })),
          };
          void Promise.resolve(tunable.setParameters(next)).catch(() => {
            // browser/transport may reject encoding parameter changes
          });
        } catch {
          // mock/partial sender without real parameters
        }
      }
    }
  }

  /** Switch the displayed remote presenter stream by peer id. */
  selectPresenter(peerId: string): void {
    this.presenter.select(peerId);
  }

  /** Switch microphone input device via getUserMedia constraints, replacing
   * the transmitted audio track on every bound transceiver. Permission or
   * missing-device failures surface through MediaEvents.onError. */
  async setAudioDevice(deviceId: string | undefined): Promise<boolean> {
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
      for (const [id, p] of this.peers) {
        for (const t of stream.getAudioTracks()) {
          await this.bindAudioTrack(id, p, t, stream);
        }
      }
      old?.getTracks().forEach((t) => t.stop());
      return true;
    } catch {
      this.events.onError(
        "Microphone unavailable — check your browser permissions",
        "permission_denied"
      );
      return false;
    }
  }

  /** ICE restart for one established peer (RFC 8446 / WebRTC restartIce):
   * renegotiates with a fresh ufrag on the existing connection. */
  async restartIce(peerId: string): Promise<void> {
    const pc = this.peers.get(peerId);
    if (!pc) return;
    if (pc.signalingState !== "stable") {
      this.pendingRenegotiate.add(peerId);
      return;
    }
    this.negotiating.add(peerId);
    try {
      const offer = await pc.createOffer({ iceRestart: true } as RTCOfferOptions);
      await pc.setLocalDescription(offer);
      this.conn.sendRelay("offer", peerId, offer.sdp ?? "", "");
    } catch {
      this.events.onError("Voice connection hiccup — retrying", "renegotiation_failed");
    } finally {
      this.negotiating.delete(peerId);
    }
  }

  closeAll(): void {
    this.lifecycle++;
    for (const pc of this.peers.values()) pc.close();
    this.peers.clear();
    this.audioAdded.clear();
    this.audioTx.clear();
    this.ignoreNegotiation.clear();
    this.handshakeDone.clear();
    this.dialRetries.clear();
    this.negotiating.clear();
    this.pendingRenegotiate.clear();
    this.renegRetries.clear();
    this.localStream?.getTracks().forEach((t) => t.stop());
    this.localStream = null;
    this.shareStream?.getTracks().forEach((t) => t.stop());
    this.shareStream = null;
    this.shareAudioTx.clear();
    this.shareAudioMutedFlag = false;
    this.endedShareAudio.clear();
    this.remoteAudioParts.clear();
    this.audioSinks.closeAll();
    this.presenter.clear();
    this.audioSinks.reset();
    this.levels.close();
    this.remoteAudio.clear();
    // refresh TURN credentials on the next session
    this.iceServers = STUN_FALLBACK;
    this.iceLoaded = false;
    this.iceLoading = null;
  }
}

export interface MediaPreferences {
  pttEnabled: boolean;
  chimeEnabled: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  shareQuality: ShareQualityId;
  inputDeviceId?: string;
  outputVolume: number;
  peerVolumes: Map<string, number>;
  peerMuted: Set<string>;
}

/**
 * MediaController: state machine on top of a swappable
 * `MediaTransport`. Owns mic/share/PTT
 * policy, listen-only/outside-scope locks, device selection, per-peer
 * volume/mute and chime preferences; keeps the transport implementations
 * unaware of UI/product preferences.
 */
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
      // Hybrid topology: the mesh transport stays the local capture /
      // preview / device owner for <=10 cohorts; HybridMediaTransport swaps
      // the media path to the lazily loaded LiveKit backend only on a valid
      // SfuGrant (server-authoritative SFU cohort).
      const audioSinks = sinks.audioSinks ?? new AudioSinks();
      const presenter = sinks.presenter ?? new VideoPresenter();
      const playbackFor = (peerId: string) => ({
        volume: (playbackPrefs.peerVolumes.get(peerId) ?? 1) * playbackPrefs.outputVolume,
        muted: playbackPrefs.peerMuted.has(peerId),
      });
      const mesh = new MeshTransport(conn, events, onMicChanged, onShareChanged, {
        ...sinks,
        audioSinks,
        presenter,
        playbackFor,
      });
      this.transport = new HybridMediaTransport({
        mesh,
        presenter,
        audioSinks,
        playbackFor,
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
        this.listenOnly
          ? "Listen-only stage — microphone is off"
          : "Step into a voice area to unmute",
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
      this.setState(this.listenOnly ? "listen-only" : this.outside ? "outside" : on ? "active" : "muted");
    } else {
      this.setState("error");
      this.events.onError(
        "Microphone unavailable — check your browser permissions",
        "permission_denied"
      );
    }
    this.onMicChanged(on && ok);
    return ok;
  }

  async setShare(on: boolean): Promise<boolean> {
    if (on && (this.listenOnly || this.outside)) {
      this.events.onError("Screen share is unavailable outside a voice scope", "outside_voice");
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
    else if (on) this.events.onError("Screen share unavailable — try a different tab or browser");
    this.onShareChanged(on && ok);
    return ok;
  }

  /** Replace the active screen source without ending the shared stage. */
  async replaceShare(): Promise<boolean> {
    if (this.listenOnly || this.outside) {
      this.events.onError("Screen share is unavailable outside a voice scope", "outside_voice");
      return false;
    }
    if (!this.shareOn) return this.setShare(true);
    const epoch = this.lifecycle;
    const fn = this.transport.replaceShare;
    const ok = await (fn ? fn.call(this.transport) : this.transport.setShare(true));
    if (epoch !== this.lifecycle) return false;
    if (!ok) {
      this.events.onError("Couldn't replace the shared screen — try again");
    }
    return ok;
  }

  // --- push-to-talk ------------------------------------------------------
  setPushToTalk(enabled: boolean): void {
    this.preferences.pttEnabled = enabled;
    if (enabled) {
      if (typeof window !== "undefined" && window.addEventListener) {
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

  // --- devices / preferences --------------------------------------------
  async listAudioDevices(): Promise<MediaDeviceInfo[]> {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return [];
      return (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === "audioinput"
      );
    } catch {
      this.events.onError("Couldn't list microphones", "device_unavailable");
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

  // --- transport delegation ---------------------------------------------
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
  async onIce(ice: { from?: string; target: string; sdp?: string; candidate: string }): Promise<void> {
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
