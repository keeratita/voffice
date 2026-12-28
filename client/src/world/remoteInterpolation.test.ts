import { describe, expect, test } from "vitest";
import { RemotePositionInterpolator, type RemoteSampleOut } from "./remoteInterpolation";

function makeOut(): RemoteSampleOut {
  return { x: 0, y: 0, active: false, settled: true };
}

describe("RemotePositionInterpolator (60 fps authoritative glides)", () => {
  test("linear interpolation reaches exact targets, monotonic and no overshoot", () => {
    const interp = new RemotePositionInterpolator(100);
    const out = makeOut();
    interp.seed("a", 0, 0);
    expect(interp.sampleInto("a", 0, out)).toBe(true);
    expect(out).toMatchObject({ x: 0, y: 0, active: false, settled: true });

    expect(interp.push("a", 100, 40, 100, { durationMs: 100 })).toBe(true);
    let prevX = -Infinity;
    let prevY = -Infinity;
    for (let t = 100; t <= 200; t += 16.666) {
      interp.sampleInto("a", t, out);
      expect(out.x).toBeGreaterThanOrEqual(prevX);
      expect(out.y).toBeGreaterThanOrEqual(prevY);
      expect(out.x).toBeLessThanOrEqual(100);
      expect(out.y).toBeLessThanOrEqual(40);
      expect(out.x).toBeGreaterThanOrEqual(0);
      expect(out.y).toBeGreaterThanOrEqual(0);
      prevX = out.x;
      prevY = out.y;
    }
    interp.sampleInto("a", 199.999, out);
    expect(out.active).toBe(true);
    expect(out.x).toBeGreaterThan(99);
    interp.sampleInto("a", 200, out);
    expect(out).toEqual({ x: 100, y: 40, active: false, settled: true });
    interp.sampleInto("a", 5000, out);
    expect(out).toEqual({ x: 100, y: 40, active: false, settled: true });
  });

  test("a new authoritative target mid-glide starts from the displayed point with no jump", () => {
    const interp = new RemotePositionInterpolator(100);
    const out = makeOut();
    interp.seed("a", 0, 0);
    interp.push("a", 100, 0, 0);
    interp.sampleInto("a", 50, out);
    const mid = out.x;
    expect(mid).toBeCloseTo(50, 6);
    expect(interp.push("a", 200, 50, 50)).toBe(true);
    interp.sampleInto("a", 50, out);
    expect(out.x).toBeCloseTo(mid, 6);
    expect(out.y).toBe(0);
    interp.sampleInto("a", 100, out);
    expect(out.x).toBeCloseTo(125, 6);
    expect(out.y).toBeCloseTo(25, 6);
    interp.sampleInto("a", 150, out);
    expect(out).toEqual({ x: 200, y: 50, active: false, settled: true });
  });

  test("late/out-of-order sequence frames are rejected and never jitter the glide", () => {
    const interp = new RemotePositionInterpolator(100);
    interp.seed("a", 0, 0);
    expect(interp.push("a", 50, 0, 0, { seq: 1 })).toBe(true);
    expect(interp.push("a", 100, 0, 0, { seq: 2 })).toBe(true);
    const midBefore = interp.sample("a", 30);
    // Late seq 1 and duplicate seq 2 must be ignored.
    expect(interp.push("a", 999, 0, 30, { seq: 1 })).toBe(false);
    expect(interp.push("a", 100, 80, 30, { seq: 2 })).toBe(false);
    const midAfter = interp.sample("a", 30);
    expect(midAfter).toEqual(midBefore);
    // Forward seq 3 updates target; glide resumes from current displayed point.
    expect(interp.push("a", 160, 10, 30, { seq: 3 })).toBe(true);
    const samples = [40, 60, 80, 100, 130].map((t) => interp.sample("a", t)!);
    expect(samples[0]!.x).toBeGreaterThan(midAfter!.x);
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]!.x).toBeGreaterThanOrEqual(samples[i - 1]!.x);
    }
    expect(samples[samples.length - 1]).toMatchObject({ x: 160, y: 10, active: false });
    expect(interp.metrics().rejected).toBe(2);
    expect(interp.metrics().accepted).toBe(3);
  });

  test("large corrections snap, invalid positions reject, and slots reuse allocations", () => {
    const interp = new RemotePositionInterpolator(100, 220);
    const out = makeOut();
    interp.seed("a", 100, 100);
    // > snapDistancePx: instant authoritative correction.
    expect(interp.push("a", 900, 900, 10)).toBe(true);
    interp.sampleInto("a", 10, out);
    expect(out).toEqual({ x: 900, y: 900, active: false, settled: true });

    expect(interp.push("a", Number.NaN, 0, 20)).toBe(false);
    expect(interp.push("a", 0, Number.POSITIVE_INFINITY, 20)).toBe(false);
    expect(interp.metrics().rejected).toBe(2);

    interp.seed("b", 1, 2);
    const warm = interp.metrics();
    expect(warm.slots).toBe(2);
    for (let i = 0; i < 1000; i++) {
      interp.push("a", 900 + (i % 2), 900, i * 16);
      interp.sampleInto("a", i * 16, out);
      interp.sampleInto("missing", i * 16, out);
    }
    const end = interp.metrics();
    expect(end.allocations).toBe(warm.allocations);
    expect(end.slots).toBe(2);
    interp.remove("a");
    expect(interp.metrics().slots).toBe(1);
    interp.clear();
    expect(interp.metrics().slots).toBe(0);
    expect(interp.sampleInto("missing", 0, out)).toBe(false);
  });
});

describe("RemotePositionInterpolator uncovered edge and metric contracts", () => {
  test("direct push creates a settled slot, missing samples initialize output safely", () => {
    const interp = new RemotePositionInterpolator(100, 20);
    const out = makeOut();
    expect(interp.isMoving("new")).toBe(false);
    expect(interp.sample("new", 0)).toBeNull();
    expect(interp.sampleInto("new", 0, out)).toBe(false);
    expect(out).toEqual({ x: 0, y: 0, active: false, settled: true });
    expect(interp.push("new", 10, 20, 100, { seq: 0 })).toBe(true);
    expect(interp.sampleInto("new", 100, out)).toBe(true);
    expect(out).toEqual({ x: 10, y: 20, active: false, settled: true });
    expect(interp.isMoving("new")).toBe(false);
    expect(interp.metrics()).toEqual({
      slots: 1,
      allocations: 1,
      pushes: 1,
      accepted: 1,
      rejected: 0,
    });
    // seq 0 is a real sequence number, so a repeat of seq 0 is rejected.
    expect(interp.push("new", 50, 20, 120, { seq: 0 })).toBe(false);
    expect(interp.push("new", 50, 20, 120, { seq: 1 })).toBe(true);
    expect(interp.push("new", 10, 20, 130)).toBe(true);
    expect(interp.push("new", 10, 20, 140, { seq: 1 })).toBe(false);
    const m = interp.metrics();
    expect(m).toEqual({ slots: 1, allocations: 1, pushes: 5, accepted: 3, rejected: 2 });
  });

  test("duration/snap edges, pre-start clamping and moving override semantics", () => {
    const interp = new RemotePositionInterpolator(100, 20);
    const out = makeOut();
    interp.seed("a", 0, 0);
    // duration 0 and negative snap immediately even for tiny distances.
    expect(interp.push("a", 10, 0, 100, { durationMs: 0 })).toBe(true);
    interp.sampleInto("a", 100, out);
    expect(out).toEqual({ x: 10, y: 0, active: false, settled: true });
    expect(interp.push("a", 12, 0, 110, { durationMs: -5 })).toBe(true);
    interp.sampleInto("a", 110, out);
    expect(out).toEqual({ x: 12, y: 0, active: false, settled: true });
    // Tiny correction < 0.0001 also snaps (no meaningless glide).
    expect(interp.push("a", 12.00001, 0, 120, { moving: true })).toBe(true);
    interp.sampleInto("a", 120, out);
    expect(out).toEqual({ x: 12.00001, y: 0, active: false, settled: true });
    expect(interp.isMoving("a")).toBe(true); // explicit moving wins
    expect(interp.push("a", 13, 0, 130, { moving: false })).toBe(true);
    expect(interp.isMoving("a")).toBe(false); // explicit false wins
    expect(interp.push("a", 13.03, 0, 250)).toBe(true);
    expect(interp.isMoving("a")).toBe(false); // distance 0.03 < 0.1 default
    expect(interp.push("a", 14, 0, 260)).toBe(true);
    expect(interp.isMoving("a")).toBe(true); // distance ~0.97 > 0.1 default
    // Sampling before the glide start clamps elapsed to zero (from point).
    interp.seed("b", 0, 0);
    expect(interp.push("b", 10, 0, 200)).toBe(true);
    interp.sampleInto("b", 150, out);
    expect(out.x).toBe(0);
    expect(out.y).toBe(0);
    expect(out.active).toBe(true);
    expect(out.settled).toBe(false);
    interp.sampleInto("b", 200, out);
    expect(out).toEqual({ x: 0, y: 0, active: true, settled: false });
    interp.sampleInto("b", 250, out);
    expect(out).toEqual({ x: 5, y: 0, active: true, settled: false });
    interp.sampleInto("b", 300, out);
    expect(out).toEqual({ x: 10, y: 0, active: false, settled: true });
    // isMoving reflects the latest accepted push flag, not elapsed time.
    expect(interp.isMoving("b")).toBe(true);
  });

  test("seed resets sequence/moving caches and metrics allocation counting", () => {
    const interp = new RemotePositionInterpolator();
    interp.seed("a", 1, 2);
    expect(interp.isMoving("a")).toBe(false);
    expect(interp.push("a", 5, 8, 0, { seq: 9, moving: true })).toBe(true);
    expect(interp.isMoving("a")).toBe(true);
    expect(interp.metrics().allocations).toBe(1);
    interp.seed("a", 1, 2);
    expect(interp.isMoving("a")).toBe(false);
    expect(interp.metrics().slots).toBe(1);
    expect(interp.metrics().allocations).toBe(2);
    expect(interp.metrics().pushes).toBe(1);
    // seed clears lastSeq: seq 9 can be accepted again.
    expect(interp.push("a", 5, 8, 10, { seq: 9 })).toBe(true);
    expect(interp.push("a", 5, 8, 20, { seq: 8 })).toBe(false);
    expect(interp.push("a", Number.NaN, 0, 30)).toBe(false);
    expect(interp.push("a", 0, Number.NaN, 30)).toBe(false);
    expect(interp.push("a", Number.POSITIVE_INFINITY, 1, 30)).toBe(false);
    expect(interp.metrics().rejected).toBe(4);
    expect(interp.metrics().pushes).toBe(6);
    expect(interp.sample("missing", 0)).toBeNull();
  });
});
