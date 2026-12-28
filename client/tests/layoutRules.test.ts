// Generated layout-rule consumers: authored
// maps/layout-rules.json is emitted for TS/Rust/JS/Python and the real map
// document must satisfy the TS rule table.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  EXPECTED_ROOM_COUNTS,
  ROOM_CAPS,
  ROOM_DOOR_WIDTHS,
  ROOM_RULES,
  VOICE_POLICY,
} from "../src/contracts/layout-rules.generated";
import { validateRoomRules } from "../src/map/geometry";
import type { MapDoc } from "../src/map/types";

const ROOT = resolve(import.meta.dirname, "../..");
const doc = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;

describe("generated layout rules", () => {
  test("single-source room/voice rules are coherent", () => {
    expect(ROOM_RULES["pod"]).toEqual({ doorWidth: 64, cap: 5, expectedRooms: 30 });
    expect(ROOM_RULES["booth"]?.cap).toBe(2);
    expect(ROOM_RULES["meeting"]?.cap).toBe(10);
    expect(ROOM_DOOR_WIDTHS["coffee"]).toBe(112);
    expect(ROOM_CAPS["large"]).toBe(0);
    expect(EXPECTED_ROOM_COUNTS["pod"]).toBe(30);
    expect(VOICE_POLICY.maxScope).toBe(10);
    expect(VOICE_POLICY.stageSpeakers).toBe(3);
  });

  test("the committed office map satisfies caps, door widths and room totals", () => {
    expect(validateRoomRules(doc)).toEqual([]);
  });

  test("violations are reported fail-loud at runtime map load", () => {
    const bad: MapDoc = {
      ...doc,
      rooms: doc.rooms
        .filter((r) => r.kind !== "coffee")
        .map((r) => (r.kind === "pod" ? { ...r, doorW: 44, cap: 9 } : r)),
    };
    const problems = validateRoomRules(bad);
    expect(problems.some((p) => p.includes("doorW 44 != 64"))).toBe(true);
    expect(problems.some((p) => p.includes("cap 9 != 5"))).toBe(true);
    expect(problems.some((p) => p.includes("room count coffee: 0 != 1"))).toBe(true);
  });
});
