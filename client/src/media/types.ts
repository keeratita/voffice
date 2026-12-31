// Shared media transport contracts, error codes, and capture blockers.

import type { ShareQualityId } from "../sharePrefs";
import type { SfuGrantPayload } from "../wire";
import type { AudioSinks } from "./audioSinks";
import type { LocalMediaCapture } from "./localCapture";
import type { SfuBackend, SfuBackendOptions } from "./sfuBackend";
import type { VideoPresenter } from "./videoPresenter";
import { MEDIA_ERRORS } from "../mediaMessages";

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
    return kind === "microphone" ? MEDIA_ERRORS.micNeedsHttps : MEDIA_ERRORS.shareNeedsHttps;
  }
  if (kind === "microphone") return MEDIA_ERRORS.micUnsupported;
  return MEDIA_ERRORS.shareUnsupported;
}

export interface MediaEvents {
  onError(message: string, code?: MediaErrorCode): void;
  /** Optional state transition hook for Angular/signal consumers. */
  onState?(state: MediaControllerState): void;
  /** Screen-share audio availability changed (captured tab/system audio). */
  onShareAudio?(available: boolean, muted: boolean): void;
}

export type MediaControllerState =
  "idle" | "requesting" | "active" | "muted" | "listen-only" | "outside" | "error";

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
  /** Shared local capture pipeline (used when coordinating Mesh + SFU). */
  capture?: LocalMediaCapture;
  /** Per-peer playback snapshot applied when a remote audio track attaches. */
  playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  /** Test seam: replace the lazily imported LiveKit SFU backend factory. */
  sfuFactory?: (options: SfuBackendOptions) => Promise<SfuBackend>;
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
