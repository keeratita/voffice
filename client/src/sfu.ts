// Hybrid SFU pure helpers: grant validation, never-camera
// publish source policy, presenter-preset -> LiveKit simulcast mapping and
// LiveKit identity -> vOffice session id recovery.

import type { SfuGrantPayload } from "./wire";
import { sharePreset, type ShareQualityId } from "./sharePrefs";

/** Strict publish allow-list; camera video is permanently excluded. */
export const SFU_PUBLISH_SOURCES = [
  "microphone",
  "screen_share",
  "screen_share_audio",
] as const;

export interface SimulcastLayer {
  width: number;
  height: number;
  frameRate: number;
  maxBitrate: number;
}

export interface ScreenShareSimulcast {
  quality: ShareQualityId;
  /** Highest quality primary encoding. */
  primary: SimulcastLayer;
  /** Lower-quality layers ordered lowest → highest for constrained viewers. */
  layers: SimulcastLayer[];
  /** Audio is always a single uninterrupted track (no audio simulcast). */
  audioSimulcast: false;
}

/**
 * Map one of the three persisted presenter capture presets (Data saver /
 * Balanced / Sharp) onto a LiveKit screen-share encoding + simulcast ladder.
 */
export function screenShareSimulcast(quality: ShareQualityId | string | undefined): ScreenShareSimulcast {
  const preset = sharePreset(quality);
  const id = preset.id;
  const primary: SimulcastLayer = {
    width: preset.width,
    height: preset.height,
    frameRate: preset.frameRate,
    maxBitrate: preset.maxBitrate,
  };
  switch (id) {
    case "data":
      return {
        quality: id,
        primary,
        layers: [{ width: 320, height: 180, frameRate: 8, maxBitrate: 120_000 }],
        audioSimulcast: false,
      };
    case "sharp":
      return {
        quality: id,
        primary,
        layers: [
          { width: 640, height: 360, frameRate: 12, maxBitrate: 400_000 },
          { width: 1280, height: 720, frameRate: 15, maxBitrate: 1_200_000 },
        ],
        audioSimulcast: false,
      };
    case "balanced":
    default:
      return {
        quality: "balanced",
        primary: { width: 1280, height: 720, frameRate: 15, maxBitrate: 1_200_000 },
        layers: [
          { width: 320, height: 180, frameRate: 8, maxBitrate: 150_000 },
          { width: 640, height: 360, frameRate: 12, maxBitrate: 400_000 },
        ],
        audioSimulcast: false,
      };
  }
}

export interface SfuPublishDefaultsShape {
  videoEncoding: { maxBitrate: number; maxFramerate: number };
  screenShareEncoding: { maxBitrate: number; maxFramerate: number };
  screenShareSimulcastLayers: SimulcastLayer[];
  simulcast: boolean;
}

/** LiveKit publish-default options (plain shape; converted to VideoPreset by the backend). */
export function sfuPublishDefaults(quality: ShareQualityId | string | undefined): SfuPublishDefaultsShape {
  const map = screenShareSimulcast(quality);
  return {
    videoEncoding: { maxBitrate: map.primary.maxBitrate, maxFramerate: map.primary.frameRate },
    screenShareEncoding: { maxBitrate: map.primary.maxBitrate, maxFramerate: map.primary.frameRate },
    screenShareSimulcastLayers: map.layers,
    simulcast: true,
  };
}

/** A grant is usable only over WebSocket and never grants camera publication. */
export function isUsableSfuGrant(grant: SfuGrantPayload | null | undefined): boolean {
  if (!grant || typeof grant !== "object") return false;
  if (!grant.room || !grant.identity || !grant.accessToken || !grant.url) return false;
  if (!(grant.url.startsWith("wss://") || grant.url.startsWith("ws://"))) return false;
  if (!Number.isFinite(grant.expiresAt) || grant.expiresAt <= 0) return false;
  if (!Array.isArray(grant.canPublishSources)) return false;
  if (grant.canPublishSources.includes("camera")) return false;
  if (grant.canPublishSources.some((src) => !(SFU_PUBLISH_SOURCES as readonly string[]).includes(src))) {
    return false;
  }
  if (grant.canPublish && grant.canPublishSources.length === 0) return false;
  if (!grant.canSubscribe && !grant.canPublish) return false;
  return true;
}

/** Recover the vOffice participant session id from a per-grant LiveKit identity. */
export function sessionIdFromSfuIdentity(identity: string): string {
  const hash = identity.indexOf("#");
  return hash > 0 ? identity.slice(0, hash) : identity;
}
