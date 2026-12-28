import { describe, expect, test } from "vitest";
import {
  DEFAULT_SHARE_QUALITY,
  SHARE_PREFS_KEY,
  SHARE_QUALITY_PRESETS,
  isShareQualityId,
  loadShareQuality,
  saveShareQuality,
  sharePreset,
  type ShareQualityStorage,
} from "../src/sharePrefs";

function memoryStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(SHARE_PREFS_KEY, initial);
  const storage: ShareQualityStorage = {
    getItem: (key) => (key === SHARE_PREFS_KEY ? (data.get(key) ?? null) : null),
    setItem: (key, value) => {
      if (key === SHARE_PREFS_KEY) data.set(key, value);
    },
  };
  return { storage, raw: () => data.get(SHARE_PREFS_KEY) ?? null };
}

describe("share quality presets and prefs", () => {
  test("presets cover data saver, balanced default and sharp with monotonic caps", () => {
    expect(SHARE_QUALITY_PRESETS.map((p) => p.id)).toEqual(["data", "balanced", "sharp"]);
    const data = sharePreset("data");
    const balanced = sharePreset("balanced");
    const sharp = sharePreset("sharp");
    expect(DEFAULT_SHARE_QUALITY).toBe("balanced");
    expect(sharePreset(undefined).id).toBe("balanced");
    expect(sharePreset("nope").id).toBe("balanced");
    expect(data).toMatchObject({ width: 640, height: 360, frameRate: 12, maxBitrate: 400_000 });
    expect(balanced).toMatchObject({
      width: 1280,
      height: 720,
      frameRate: 15,
      maxBitrate: 1_200_000,
    });
    expect(sharp).toMatchObject({
      width: 1920,
      height: 1080,
      frameRate: 24,
      maxBitrate: 3_000_000,
    });
    expect(data.maxBitrate).toBeLessThan(balanced.maxBitrate);
    expect(balanced.maxBitrate).toBeLessThan(sharp.maxBitrate);
    expect(isShareQualityId("data")).toBe(true);
    expect(isShareQualityId("ultra")).toBe(false);
  });

  test("loads default balanced for missing, malformed, denied or unknown storage", () => {
    expect(loadShareQuality(null)).toBe("balanced");
    expect(loadShareQuality(memoryStorage().storage)).toBe("balanced");
    for (const raw of ["{bad", "null", "[]", '{"version":1,"quality":"ultra"}', '"data"']) {
      expect(loadShareQuality(memoryStorage(raw).storage)).toBe("balanced");
    }
    const denied: ShareQualityStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadShareQuality(denied)).toBe("balanced");
    expect(saveShareQuality("sharp", null)).toBe(false);
    expect(saveShareQuality("sharp", denied)).toBe(false);
  });

  test("save/load round-trips each valid preset", () => {
    for (const id of ["data", "balanced", "sharp"] as const) {
      const { storage, raw } = memoryStorage();
      expect(saveShareQuality(id, storage)).toBe(true);
      expect(JSON.parse(raw() ?? "{}")).toEqual({ version: 1, quality: id });
      expect(loadShareQuality(storage)).toBe(id);
    }
    const { storage, raw } = memoryStorage();
    expect(saveShareQuality("bogus" as never, storage)).toBe(false);
    expect(raw()).toBeNull();
  });
});
