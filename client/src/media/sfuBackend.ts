//  SFU backend seam: the hybrid transport delegates to a
// lazily imported LiveKit adapter only while an SFU grant is active. The mesh
// transport remains the sole local capture / preview / device owner so the
// SFU backend publishes the same MediaStreamTracks instead of re-capturing.

import type { ShareQualityId } from "../sharePrefs";
import type { SfuGrantPayload } from "../wire";
import type { MediaErrorCode } from "../media";
import type { AudioSinks } from "./audioSinks";
import type { VideoPresenter } from "./videoPresenter";

export interface SfuLocalMedia {
  micStream: MediaStream | null;
  micEnabled: boolean;
  shareStream: MediaStream | null;
  shareAudioMuted: boolean;
  quality: ShareQualityId;
}

export interface SfuBackendOptions {
  presenter: VideoPresenter;
  audioSinks: AudioSinks;
  playbackFor?: (peerId: string) => { volume: number; muted: boolean } | undefined;
  resolveName?: (peerId: string) => string | undefined;
  onError?: (message: string, code?: MediaErrorCode) => void;
  onState?: (state: "connecting" | "connected" | "reconnecting" | "disconnected" | "error") => void;
  onDisconnected?: (reason: string) => void;
}

export interface SfuBackend {
  readonly kind: string;
  readonly room: string | null;
  readonly state: "disconnected" | "connecting" | "connected" | "reconnecting" | "error";
  connect(grant: SfuGrantPayload, local: SfuLocalMedia): Promise<void>;
  disconnect(): Promise<void>;
  publishMicrophone(stream: MediaStream | null, enabled: boolean): Promise<void>;
  publishScreenShare(
    stream: MediaStream | null,
    state: { muted: boolean; quality: ShareQualityId }
  ): Promise<void>;
  setShareQuality(quality: ShareQualityId): void;
  setShareAudioMuted(muted: boolean): void;
  setPeerPlayback(peerId: string, volume: number, muted: boolean): void;
  forceMute(): void;
  remotePeerGone(peerId: string): void;
  remoteShareStopped(peerId: string): void;
  peerLevels(): Map<string, number>;
  selectPresenter(peerId: string): void;
}
