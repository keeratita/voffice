import { describe, expect, test } from "vitest";
import { MAX_POSE_BATCH_POSES, salvagePoseBatchFrame, sanitizePoseEntries } from "./poseBatch";

describe("pose-batch fault tolerance", () => {
  test("keeps valid entries and drops individually malformed poses", () => {
    const poses = sanitizePoseEntries([
      { u: 1, x: 10.5, y: 20, d: 1 },
      { u: "bad", x: 1, y: 2, d: 1 },
      { u: 2, x: Number.NaN, y: 3, d: 1 },
      { u: 3, x: 4, y: 5, d: 9 },
      { u: 4, x: 6, y: 7, d: -1, r: true },
      { u: 5, x: 8, y: 9, d: 1, r: "yes" },
      null,
      { u: 6, x: 1e9, y: 0, d: 1 },
    ]);
    expect(poses).toEqual([
      { u: 1, x: 10.5, y: 20, d: 1 },
      { u: 4, x: 6, y: 7, d: -1, r: true },
      { u: 5, x: 8, y: 9, d: 1 },
    ]);
  });

  test("duplicate aliases collapse to the latest valid pose", () => {
    const poses = sanitizePoseEntries([
      { u: 7, x: 1, y: 2, d: 1, r: true },
      { u: 7, x: 3, y: 4, d: -1 },
    ]);
    expect(poses).toEqual([{ u: 7, x: 3, y: 4, d: -1 }]);
  });

  test("bounds the entry count and never throws on hostile shapes", () => {
    const many = Array.from({ length: MAX_POSE_BATCH_POSES + 20 }, (_, i) => ({
      u: i + 1,
      x: i,
      y: i,
      d: 1,
    }));
    expect(sanitizePoseEntries(many)).toHaveLength(MAX_POSE_BATCH_POSES);
    expect(sanitizePoseEntries(null)).toEqual([]);
    expect(sanitizePoseEntries({})).toEqual([]);
    expect(sanitizePoseEntries("nope")).toEqual([]);
  });

  test("salvages a damaged v1 frame and ignores wrong versions or kinds", () => {
    const text = JSON.stringify({
      v: 1,
      t: "pose-batch",
      poses: [
        { u: 1, x: 10, y: 20, d: 1 },
        { u: 2, x: "bad", y: 20, d: 1 },
      ],
    });
    expect(salvagePoseBatchFrame(text)).toEqual([{ u: 1, x: 10, y: 20, d: 1 }]);
    expect(salvagePoseBatchFrame(JSON.stringify({ v: 2, t: "pose-batch", poses: [] }))).toBeNull();
    expect(salvagePoseBatchFrame(JSON.stringify({ v: 1, t: "presence" }))).toBeNull();
    expect(salvagePoseBatchFrame(JSON.stringify({ v: 1, t: "pose-batch", poses: [] }))).toBeNull();
    expect(salvagePoseBatchFrame("{bad json")).toBeNull();
  });
});
