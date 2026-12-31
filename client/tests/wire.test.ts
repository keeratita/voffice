// Wire contract boundary test: the SAME checked-in fixtures the Rust server
// deserializes must parse in the client ( "the contract
// boundary is tested on both sides"). Any drift breaks this suite.

import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  parseFrame,
  parseServerFrame,
  buildFrame,
  buildClientFrame,
  VERSION,
  LIMITS,
  WIRE_ERROR_CODES,
} from "../src/wire";

const ROOT = path.resolve(import.meta.dirname, "../..");
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "server/tests/wire-fixtures.json"), "utf8")
) as { samples: Array<Record<string, unknown>> };

describe("server wire fixtures", () => {
  test("every frame kind the server ships parses client-side", () => {
    for (const sample of FIXTURES.samples) {
      const f = parseFrame(JSON.stringify(sample));
      expect(f.v).toBe(VERSION);
    }
  });

  test("garbage and unknown versions are refused", () => {
    expect(() => parseFrame("not json")).toThrow();
    expect(() => parseFrame(JSON.stringify({ v: 2, t: "join", x: 0, y: 0 }))).toThrow(
      "unknown_version"
    );
  });

  test("buildFrame round-trips", () => {
    const text = buildFrame("move", { x: 1, y: 2, dir: "right", run: false });
    const f = parseFrame(text) as unknown as { t: string; x: number };
    expect(f.t).toBe("move");
    expect(f.x).toBe(1);
  });

  test("presence gone frame parses with gone=true", () => {
    const sample = FIXTURES.samples.find((s: Record<string, unknown>) => s.t === "presence" && s.gone === true)!;
    const f = parseFrame(JSON.stringify(sample)) as unknown as Record<string, unknown>;
    expect(f.t).toBe("presence");
    expect(f.gone).toBe(true);
  });

  test("avatar frame round-trips (customizer)", () => {
    const text = buildFrame("avatar", { style: "zero", hue: "hsl(200,55%,45%)" });
    const f = parseFrame(text) as unknown as { t: string; style: string; hue: string };
    expect(f.t).toBe("avatar");
    expect(f.style).toBe("zero");
    expect(f.hue).toBe("hsl(200,55%,45%)");
  });

  test("validators reject malformed payloads and unknown kinds", () => {
    expect(() => parseFrame(JSON.stringify({ v: 1, t: "move", y: 2 }))).toThrow("bad_frame");
    expect(() => parseFrame(JSON.stringify({ v: 1, t: "move", x: "nope", y: 2 }))).toThrow(
      "bad_frame"
    );
    expect(() => parseFrame(JSON.stringify({ v: 1, t: "teleport", x: 1 }))).toThrow("bad_frame");
    expect(() => parseFrame(JSON.stringify({ v: 1, t: "chat", kind: "bogus", text: "hi" }))).toThrow(
      "bad_frame"
    );
  });

  test("validators are additive: unknown fields are ignored", () => {
    const ok = JSON.stringify({ v: 1, t: "move", x: 1, y: 2, futureField: true });
    const f = parseFrame(ok) as unknown as Record<string, unknown>;
    expect(f.t).toBe("move");
    expect(f.futureField).toBe(true);
  });

  test("contract constants and error codes are generated from the Rust authority", () => {
    expect(LIMITS.usernameMin).toBe(3);
    expect(LIMITS.passwordMax).toBe(128);
    expect(LIMITS.maxFrameBytes).toBe(128 * 1024);
    expect(WIRE_ERROR_CODES).toContain("inviteInvalid".replace("Invalid", "_invalid") as never);
    expect(WIRE_ERROR_CODES).toContain("too_many_attempts");
  });

  test("directional parseServerFrame rejects C→S kinds and C→S payloads on bidirectional kinds", () => {
    // Valid S→C frames pass strictly.
    const chatOut = parseServerFrame(
      JSON.stringify({ v: 1, t: "chat", kind: "region", text: "hi", name: "Ada", hue: "hsl(30,55%,45%)" })
    );
    expect(chatOut.t).toBe("chat");
    // C→S-only frame kinds are rejected inbound.
    expect(() =>
      parseServerFrame(buildClientFrame("move", { x: 1, y: 2, dir: "right", run: false }))
    ).toThrow("bad_frame");
    expect(() => parseServerFrame(buildClientFrame("join", { x: 1, y: 2 }))).toThrow("bad_frame");
    // C→S payload shapes on bidirectional kinds (missing S→C required fields) are rejected.
    expect(() =>
      parseServerFrame(buildClientFrame("chat", { kind: "region", text: "hi" }))
    ).toThrow("bad_frame");
    expect(() =>
      parseServerFrame(buildClientFrame("stage", { action: "raise" }))
    ).toThrow("bad_frame");
    expect(() =>
      parseServerFrame(buildClientFrame("dm-threads", {}))
    ).toThrow("bad_frame");
  });
});
