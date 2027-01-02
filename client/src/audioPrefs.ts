// Persisted audio preferences: localStorage-backed, tolerant of missing,
// corrupt or partially-valid data, and clamped so stored values can never
// produce an invalid volume or a runaway device id.

export const AUDIO_PREFS_KEY = "voffice.audio-prefs.v1";

export interface AudioPrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AudioPrefsSnapshot {
  pttEnabled: boolean;
  chimeEnabled: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  inputDeviceId?: string;
  outputVolume: number;
  peerVolumes: Map<string, number>;
  peerMuted: Set<string>;
}

export function defaultAudioPreferences(): AudioPrefsSnapshot {
  return {
    pttEnabled: false,
    chimeEnabled: true,
    noiseSuppression: true,
    echoCancellation: true,
    outputVolume: 1,
    peerVolumes: new Map(),
    peerMuted: new Set(),
  };
}

export function clampVolume(value: unknown, fallback = 1): number {
  const n = typeof value === "number" ? value : fallback;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export const MAX_PERSISTED_PEER_PREFS = 200;

export function parseAudioPreferences(raw: string | null | undefined): AudioPrefsSnapshot {
  const out = defaultAudioPreferences();
  if (!raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.pttEnabled === "boolean") out.pttEnabled = obj.pttEnabled;
  if (typeof obj.chimeEnabled === "boolean") out.chimeEnabled = obj.chimeEnabled;
  if (typeof obj.noiseSuppression === "boolean") out.noiseSuppression = obj.noiseSuppression;
  if (typeof obj.echoCancellation === "boolean") out.echoCancellation = obj.echoCancellation;
  if (
    typeof obj.inputDeviceId === "string" &&
    obj.inputDeviceId.trim().length > 0 &&
    obj.inputDeviceId.length <= 256
  ) {
    out.inputDeviceId = obj.inputDeviceId;
  }
  if (typeof obj.outputVolume === "number") {
    out.outputVolume = clampVolume(obj.outputVolume, out.outputVolume);
  }
  if (obj.peerVolumes && typeof obj.peerVolumes === "object" && !Array.isArray(obj.peerVolumes)) {
    for (const [id, value] of Object.entries(obj.peerVolumes as Record<string, unknown>)) {
      if (!id || typeof value !== "number" || !Number.isFinite(value)) continue;
      if (out.peerVolumes.size >= MAX_PERSISTED_PEER_PREFS) break;
      out.peerVolumes.set(id, clampVolume(value, 1));
    }
  }
  if (Array.isArray(obj.peerMuted)) {
    for (const id of obj.peerMuted) {
      if (typeof id !== "string" || id.length === 0) continue;
      if (out.peerMuted.size >= MAX_PERSISTED_PEER_PREFS) break;
      out.peerMuted.add(id);
    }
  }
  return out;
}

export function serializeAudioPreferences(prefs: AudioPrefsSnapshot): string {
  const peerVolumes: Record<string, number> = {};
  for (const id of [...prefs.peerVolumes.keys()].sort().slice(-MAX_PERSISTED_PEER_PREFS)) {
    const value = prefs.peerVolumes.get(id);
    if (value !== undefined) peerVolumes[id] = clampVolume(value, 1);
  }
  const out: Record<string, unknown> = {
    version: 1,
    pttEnabled: !!prefs.pttEnabled,
    chimeEnabled: !!prefs.chimeEnabled,
    noiseSuppression: !!prefs.noiseSuppression,
    echoCancellation: !!prefs.echoCancellation,
    outputVolume: clampVolume(prefs.outputVolume, 1),
    peerVolumes,
    peerMuted: [...prefs.peerMuted]
      .filter((id) => id.length > 0)
      .sort()
      .slice(-MAX_PERSISTED_PEER_PREFS),
  };
  if (prefs.inputDeviceId) out.inputDeviceId = prefs.inputDeviceId;
  return JSON.stringify(out);
}

function defaultStorage(): AudioPrefStorage | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // storage access can throw in privacy contexts; preferences stay in-memory
  }
  return null;
}

export function loadAudioPreferences(
  storage: AudioPrefStorage | null = defaultStorage()
): AudioPrefsSnapshot {
  if (!storage) return defaultAudioPreferences();
  try {
    return parseAudioPreferences(storage.getItem(AUDIO_PREFS_KEY));
  } catch {
    return defaultAudioPreferences();
  }
}

export function saveAudioPreferences(
  prefs: AudioPrefsSnapshot,
  storage: AudioPrefStorage | null = defaultStorage()
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(AUDIO_PREFS_KEY, serializeAudioPreferences(prefs));
    return true;
  } catch {
    return false;
  }
}
