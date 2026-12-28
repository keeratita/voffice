import { describe, expect, test } from "vitest";
import {
  nearestLockedPod,
  POD_KNOCK_RADIUS,
  rectDistance,
  type PodRegionRect,
} from "../src/pods";
import type { ClaimWire } from "../src/wire";

const POD1: PodRegionRect = { id: "pod1", x: 100, y: 100, w: 120, h: 100 };
const POD2: PodRegionRect = { id: "pod2", x: 300, y: 100, w: 120, h: 100 };

const claim = (over: Partial<ClaimWire> = {}): ClaimWire => ({
  regionId: "pod1",
  owner: { name: "Maya", hue: "hsl(30,55%,45%)" },
  locked: true,
  admitted: [],
  ...over,
});

describe("pod lock knock affordance helpers", () => {
  test("rectDistance measures border distance and is zero inside", () => {
    expect(rectDistance(160, 150, POD1)).toBe(0);
    expect(rectDistance(250, 150, POD1)).toBe(30);
    expect(rectDistance(0, 150, POD1)).toBe(100);
    expect(rectDistance(255, 260, POD1)).toBe(Math.hypot(35, 60));
    expect(POD_KNOCK_RADIUS).toBe(64);
  });

  test("nearestLockedPod ignores unlocked/owned/admitted/far pods and picks nearest", () => {
    const claims = new Map<string, ClaimWire>([
      ["pod1", claim({ regionId: "pod1", locked: false })],
      ["pod2", claim({ regionId: "pod2", owner: { name: "Leo", hue: "h" } })],
    ]);
    expect(nearestLockedPod([POD1, POD2], claims, 430, 150, { home: null, username: "alex" })).toEqual(
      { regionId: "pod2", ownerName: "Leo" }
    );

    // Owner (personalized home) and admitted handles never see a knock prompt.
    expect(nearestLockedPod([POD1, POD2], claims, 430, 150, { home: "pod2", username: "leo" })).toBeNull();
    const admitted = new Map<string, ClaimWire>([
      ["pod2", claim({ regionId: "pod2", admitted: ["Alex"] })],
    ]);
    expect(
      nearestLockedPod([POD2], admitted, 430, 150, { home: null, username: " alex " })
    ).toBeNull();

    // Too far → null; nearer of two locked pods wins.
    expect(nearestLockedPod([POD1, POD2], claims, 10, 10, { home: null, username: "alex" })).toBeNull();
    const both = new Map<string, ClaimWire>([
      ["pod2", claim({ regionId: "pod2", owner: { name: "Leo", hue: "h" } })],
      ["pod1", claim({ regionId: "pod1" })],
    ]);
    expect(
      nearestLockedPod([POD1, POD2], both, 250, 150, { home: null, username: "alex" })?.regionId
    ).toBe("pod1");
    expect(
      nearestLockedPod([POD1, POD2], both, 261, 150, { home: null, username: "alex" })?.regionId
    ).toBe("pod2");
    // Claims pointing at unknown regions are ignored safely.
    const unknown = new Map<string, ClaimWire>([["ghost", claim({ regionId: "ghost" })]]);
    expect(nearestLockedPod([POD1], unknown, 160, 150, { home: null, username: "alex" })).toBeNull();
  });
});
