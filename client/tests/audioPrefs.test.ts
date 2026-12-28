// Audio preference persistence: tolerant parse, clamping, deterministic
// serialization and localStorage save/load with corrupt/denied storage safety.

import { describe, expect, test } from "vitest";
import {
  AUDIO_PREFS_KEY,
  clampVolume,
  defaultAudioPreferences,
  loadAudioPreferences,
  parseAudioPreferences,
  saveAudioPreferences,
  serializeAudioPreferences,
  type AudioPrefStorage,
} from "../src/audioPrefs";

function memoryStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(AUDIO_PREFS_KEY, initial);
  const storage: AudioPrefStorage = {
    getItem: (key) => (key === AUDIO_PREFS_KEY ? (data.get(key) ?? null) : null),
    setItem: (key, value) => {
      if (key === AUDIO_PREFS_KEY) data.set(key, value);
    },
  };
  return { storage, raw: () => data.get(AUDIO_PREFS_KEY) ?? null };
}

describe("audio preferences (V1)", () => {
  test("defaults keep chimes on, mute-toggle mode, full volume and no overrides", () => {
    const prefs = defaultAudioPreferences();
    expect(prefs.pttEnabled).toBe(false);
    expect(prefs.chimeEnabled).toBe(true);
    expect(prefs.inputDeviceId).toBeUndefined();
    expect(prefs.outputVolume).toBe(1);
    expect(prefs.peerVolumes.size).toBe(0);
    expect(prefs.peerMuted.size).toBe(0);
  });

  test("missing, malformed or wrong-shape storage falls back to safe defaults", () => {
    for (const raw of [null, undefined, "", "{not json", "null", "3", "[]", '"text"']) {
      const prefs = parseAudioPreferences(raw);
      expect(prefs.pttEnabled).toBe(false);
      expect(prefs.chimeEnabled).toBe(true);
      expect(prefs.outputVolume).toBe(1);
      expect(prefs.peerVolumes.size).toBe(0);
      expect(prefs.peerMuted.size).toBe(0);
    }
  });

  test("valid stored values parse structurally and volumes clamp into 0..1", () => {
    const prefs = parseAudioPreferences(
      JSON.stringify({
        version: 1,
        pttEnabled: true,
        chimeEnabled: false,
        inputDeviceId: "mic-desk",
        outputVolume: 4,
        peerVolumes: { p1: 0.35, p2: -2, p3: 9, bad: "0.5", "": 0.4 },
        peerMuted: ["p1", "p1", "", 7, "p2"],
      })
    );
    expect(prefs.pttEnabled).toBe(true);
    expect(prefs.chimeEnabled).toBe(false);
    expect(prefs.inputDeviceId).toBe("mic-desk");
    expect(prefs.outputVolume).toBe(1);
    expect([...prefs.peerVolumes.entries()]).toEqual([
      ["p1", 0.35],
      ["p2", 0],
      ["p3", 1],
    ]);
    expect([...prefs.peerMuted]).toEqual(["p1", "p2"]);
  });

  test("invalid device ids and booleans are ignored without poisoning other values", () => {
    const prefs = parseAudioPreferences(
      JSON.stringify({
        pttEnabled: "yes",
        chimeEnabled: 0,
        inputDeviceId: "   ",
        outputVolume: -0.5,
        peerVolumes: { p1: 0.5 },
        peerMuted: "p1",
      })
    );
    expect(prefs.pttEnabled).toBe(false);
    expect(prefs.chimeEnabled).toBe(true);
    expect(prefs.inputDeviceId).toBeUndefined();
    expect(prefs.outputVolume).toBe(0);
    expect(prefs.peerVolumes.get("p1")).toBe(0.5);
    expect(prefs.peerMuted.size).toBe(0);
  });

  test("clampVolume handles non-finite, string and missing inputs", () => {
    expect(clampVolume(0.4)).toBe(0.4);
    expect(clampVolume(-3)).toBe(0);
    expect(clampVolume(3)).toBe(1);
    expect(clampVolume(Number.NaN, 0.7)).toBe(0.7);
    expect(clampVolume(Number.POSITIVE_INFINITY, 0.7)).toBe(0.7);
    expect(clampVolume("0.5", 0.8)).toBe(0.8);
    expect(clampVolume(undefined, 0.25)).toBe(0.25);
  });

  test("serialization is deterministic and round-trips through parse", () => {
    const a = defaultAudioPreferences();
    a.pttEnabled = true;
    a.chimeEnabled = false;
    a.inputDeviceId = "mic-a";
    a.outputVolume = 0.55;
    a.peerVolumes.set("zeta", 0.2);
    a.peerVolumes.set("alpha", 0.9);
    a.peerMuted.add("zeta");
    a.peerMuted.add("alpha");
    const b = defaultAudioPreferences();
    b.pttEnabled = true;
    b.chimeEnabled = false;
    b.inputDeviceId = "mic-a";
    b.outputVolume = 0.55;
    b.peerVolumes.set("alpha", 0.9);
    b.peerVolumes.set("zeta", 0.2);
    b.peerMuted.add("alpha");
    b.peerMuted.add("zeta");
    const rawA = serializeAudioPreferences(a);
    const rawB = serializeAudioPreferences(b);
    expect(rawA).toBe(rawB);
    const decoded = JSON.parse(rawA) as Record<string, unknown>;
    expect(decoded).toMatchObject({
      version: 1,
      pttEnabled: true,
      chimeEnabled: false,
      inputDeviceId: "mic-a",
      outputVolume: 0.55,
      peerVolumes: { alpha: 0.9, zeta: 0.2 },
      peerMuted: ["alpha", "zeta"],
    });
    expect(parseAudioPreferences(rawA)).toMatchObject({
      pttEnabled: true,
      chimeEnabled: false,
      inputDeviceId: "mic-a",
      outputVolume: 0.55,
    });
    expect([...parseAudioPreferences(rawA).peerVolumes.keys()]).toEqual(["alpha", "zeta"]);
    expect([...parseAudioPreferences(rawA).peerMuted]).toEqual(["alpha", "zeta"]);
  });

  test("undefined device id is omitted from serialized storage", () => {
    const raw = serializeAudioPreferences(defaultAudioPreferences());
    expect(JSON.parse(raw) as Record<string, unknown>).not.toHaveProperty("inputDeviceId");
  });

  test("save/load round-trips through a storage adapter", () => {
    const { storage, raw } = memoryStorage();
    const prefs = defaultAudioPreferences();
    prefs.chimeEnabled = false;
    prefs.outputVolume = 0.35;
    prefs.peerVolumes.set("p1", 0.7);
    prefs.peerMuted.add("p1");
    expect(saveAudioPreferences(prefs, storage)).toBe(true);
    expect(raw()).toBe(serializeAudioPreferences(prefs));
    const loaded = loadAudioPreferences(storage);
    expect(loaded.chimeEnabled).toBe(false);
    expect(loaded.outputVolume).toBe(0.35);
    expect(loaded.peerVolumes.get("p1")).toBe(0.7);
    expect(loaded.peerMuted.has("p1")).toBe(true);
    // Mutating the loaded copy must not alias the original maps/sets.
    loaded.peerVolumes.set("p2", 0.1);
    expect(prefs.peerVolumes.has("p2")).toBe(false);
  });

  test("null/denied storage degrades gracefully instead of throwing", () => {
    const denied: AudioPrefStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadAudioPreferences(null).outputVolume).toBe(1);
    expect(loadAudioPreferences(denied).chimeEnabled).toBe(true);
    expect(saveAudioPreferences(defaultAudioPreferences(), null)).toBe(false);
    expect(saveAudioPreferences(defaultAudioPreferences(), denied)).toBe(false);
    expect(loadAudioPreferences(memoryStorage("{bad").storage).pttEnabled).toBe(false);
  });
});

describe("audio input processing prefs", () => {
  test("noise suppression and echo cancellation default on, parse booleans, and serialize", () => {
    const defaults = defaultAudioPreferences();
    expect(defaults.noiseSuppression).toBe(true);
    expect(defaults.echoCancellation).toBe(true);
    expect(parseAudioPreferences(null)).toMatchObject({
      noiseSuppression: true,
      echoCancellation: true,
    });
    const stored = parseAudioPreferences(
      JSON.stringify({ noiseSuppression: false, echoCancellation: false })
    );
    expect(stored.noiseSuppression).toBe(false);
    expect(stored.echoCancellation).toBe(false);
    // Non-boolean junk falls back to the safe default (on) individually.
    const mixed = parseAudioPreferences(
      JSON.stringify({ noiseSuppression: "off", echoCancellation: false })
    );
    expect(mixed.noiseSuppression).toBe(true);
    expect(mixed.echoCancellation).toBe(false);
    const prefs = defaultAudioPreferences();
    prefs.noiseSuppression = false;
    prefs.echoCancellation = false;
    const raw = serializeAudioPreferences(prefs);
    expect(JSON.parse(raw) as Record<string, unknown>).toMatchObject({
      version: 1,
      noiseSuppression: false,
      echoCancellation: false,
    });
    const roundtrip = parseAudioPreferences(raw);
    expect(roundtrip.noiseSuppression).toBe(false);
    expect(roundtrip.echoCancellation).toBe(false);
  });
});
