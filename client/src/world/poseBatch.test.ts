import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { BIN_OPCODE_POSE_BATCH, MAX_POSE_BATCH_POSES } from "../contracts/pose-batch.generated";
import {
  decodePoseBatchBinary,
  filterPoseEntries,
  salvagePoseBatchFrame,
  sanitizePoseEntries,
} from "./poseBatch";

function encodeUleb128(value: number): number[] {
  const out: number[] = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v = Math.floor(v / 128);
    if (v > 0) byte |= 0x80;
    out.push(byte);
  } while (v > 0);
  return out;
}

function encodePoseEntry(u: number, x: number, y: number, d: -1 | 1, r = false): number[] {
  const xi = Math.round(x * 100);
  const yi = Math.round(y * 100);
  return [
    ...encodeUleb128(u),
    xi & 0xff,
    (xi >>> 8) & 0xff,
    ((xi >>> 16) & 0x0f) | ((yi & 0x0f) << 4),
    (yi >>> 4) & 0xff,
    (yi >>> 12) & 0xff,
    (d === -1 ? 1 : 0) | (r ? 2 : 0),
  ];
}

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

  test("filterPoseEntries enforces map bounds before dedupe", () => {
    expect(
      filterPoseEntries(
        [
          { u: 7, x: 150, y: 200, d: 1 },
          { u: 7, x: 4000, y: 200, d: -1 },
          { u: 7, x: -5, y: 200, d: 1 },
        ],
        3200,
        1800
      )
    ).toEqual([{ u: 7, x: 150, y: 200, d: 1 }]);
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

  test("decodes compact binary pose-bin frames and rejects invalid encodings", () => {
    const raw = new Uint8Array([
      BIN_OPCODE_POSE_BATCH,
      3,
      ...encodePoseEntry(1, 0, 0, 1, false),
      ...encodePoseEntry(300, 1234.56, 567.89, -1, true),
      ...encodePoseEntry(300, 10485.75, 1800, 1, false),
    ]);
    // Duplicate uid collapses to the latest valid pose.
    expect(decodePoseBatchBinary(raw.buffer, BIN_OPCODE_POSE_BATCH)).toEqual([
      { u: 1, x: 0, y: 0, d: 1 },
      { u: 300, x: 10485.75, y: 1800, d: 1 },
    ]);

    const badOpcode = raw.slice();
    badOpcode[0] = 0x09;
    expect(decodePoseBatchBinary(badOpcode, BIN_OPCODE_POSE_BATCH)).toBeNull();
    const badReserved = raw.slice();
    badReserved[8] |= 0x04;
    expect(decodePoseBatchBinary(badReserved, BIN_OPCODE_POSE_BATCH)).toBeNull();
    expect(decodePoseBatchBinary(raw.slice(0, raw.length - 1), BIN_OPCODE_POSE_BATCH)).toBeNull();
    const trailing = new Uint8Array(raw.length + 1);
    trailing.set(raw);
    expect(decodePoseBatchBinary(trailing, BIN_OPCODE_POSE_BATCH)).toBeNull();
    expect(
      decodePoseBatchBinary(new Uint8Array([BIN_OPCODE_POSE_BATCH, 0]), BIN_OPCODE_POSE_BATCH)
    ).toBeNull();
    // Non-minimal terminated ULEB128 (uid 1 encoded with trailing zero byte)
    // is rejected, not decoded as a valid alias.
    const overlongUid = new Uint8Array([
      BIN_OPCODE_POSE_BATCH,
      1,
      0x81,
      0x80,
      0x80,
      0x80,
      0x80,
      0x80,
      0x80,
      0x00,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
    expect(decodePoseBatchBinary(overlongUid, BIN_OPCODE_POSE_BATCH)).toBeNull();
    // Eight continuation bytes with no terminator are rejected as truncated.
    const unterminated = new Uint8Array([BIN_OPCODE_POSE_BATCH, ...Array(8).fill(0x80)]);
    expect(decodePoseBatchBinary(unterminated, BIN_OPCODE_POSE_BATCH)).toBeNull();
  });

  test("decodes contract-emitted binary golden fixtures and rejects invalid ones", () => {
    interface GoldenFixtures {
      schema: string;
      cases: Array<{
        name: string;
        hex: string;
        poses: Array<{ u: number; x: number; y: number; d: number; r?: boolean }>;
      }>;
      invalid: Array<{ name: string; hex: string }>;
    }
    const fixtures = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, "../../../server/tests/pose-bin-fixtures.json"),
        "utf8"
      )
    ) as GoldenFixtures;
    expect(fixtures.schema).toBe("voffice-pose-bin-fixtures/1");
    const hexToBytes = (hex: string): Uint8Array => {
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++)
        out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return out;
    };
    for (const fixture of fixtures.cases) {
      expect(
        decodePoseBatchBinary(hexToBytes(fixture.hex), BIN_OPCODE_POSE_BATCH),
        fixture.name
      ).toEqual(fixture.poses);
    }
    for (const fixture of fixtures.invalid) {
      expect(
        decodePoseBatchBinary(hexToBytes(fixture.hex), BIN_OPCODE_POSE_BATCH),
        fixture.name
      ).toBeNull();
    }
  });
});
