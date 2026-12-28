// Screen-share quality presets (persisted per device):
// a tiny local prefs wrapper narrowing capture constraints + sender bitrate.

export const SHARE_PREFS_KEY = "voffice.share-prefs.v1";

export type ShareQualityId = "data" | "balanced" | "sharp";

export interface ShareQualityPreset {
  id: ShareQualityId;
  label: string;
  description: string;
  /** Maximum captured frame dimensions (getDisplayMedia + applyConstraints). */
  width: number;
  height: number;
  frameRate: number;
  /** Target max per-peer video encoder bitrate (bps). */
  maxBitrate: number;
}

export const SHARE_QUALITY_PRESETS: readonly ShareQualityPreset[] = [
  {
    id: "data",
    label: "Data saver",
    description: "640×360 · 12 fps · ~400 kbps — lightest on bandwidth",
    width: 640,
    height: 360,
    frameRate: 12,
    maxBitrate: 400_000,
  },
  {
    id: "balanced",
    label: "Balanced",
    description: "1280×720 · 15 fps · ~1.2 Mbps — default sharp text at modest cost",
    width: 1280,
    height: 720,
    frameRate: 15,
    maxBitrate: 1_200_000,
  },
  {
    id: "sharp",
    label: "Sharp",
    description: "1920×1080 · 24 fps · ~3 Mbps — best for dense slides on fast links",
    width: 1920,
    height: 1080,
    frameRate: 24,
    maxBitrate: 3_000_000,
  },
] as const;

export const DEFAULT_SHARE_QUALITY: ShareQualityId = "balanced";

export interface ShareQualityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function isShareQualityId(value: unknown): value is ShareQualityId {
  return value === "data" || value === "balanced" || value === "sharp";
}

export function sharePreset(id: ShareQualityId | string | undefined): ShareQualityPreset {
  const found = SHARE_QUALITY_PRESETS.find((preset) => preset.id === id);
  return found ?? SHARE_QUALITY_PRESETS.find((preset) => preset.id === DEFAULT_SHARE_QUALITY)!;
}

function defaultStorage(): ShareQualityStorage | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // storage can throw in privacy contexts; prefs stay in-memory
  }
  return null;
}

export function loadShareQuality(
  storage: ShareQualityStorage | null = defaultStorage()
): ShareQualityId {
  if (!storage) return DEFAULT_SHARE_QUALITY;
  try {
    const raw = storage.getItem(SHARE_PREFS_KEY);
    if (!raw) return DEFAULT_SHARE_QUALITY;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") {
      if (isShareQualityId(parsed.quality)) return parsed.quality;
    }
  } catch {
    // malformed/denied storage falls back to balanced
  }
  return DEFAULT_SHARE_QUALITY;
}

export function saveShareQuality(
  quality: ShareQualityId,
  storage: ShareQualityStorage | null = defaultStorage()
): boolean {
  if (!storage || !isShareQualityId(quality)) return false;
  try {
    storage.setItem(SHARE_PREFS_KEY, JSON.stringify({ version: 1, quality }));
    return true;
  } catch {
    return false;
  }
}
