import { describe, expect, test } from "vitest";
import {
  VIRTUAL_STICK_DEADZONE,
  VIRTUAL_STICK_RUN_THRESHOLD,
  stickIntent,
  stickPoint,
} from "../src/app/virtual-dpad/virtual-stick";

describe("virtual D-pad analog math", () => {
  test("clamps raw offsets into the normalized disc and ignores invalid input", () => {
    expect(stickPoint(0, 0, 36)).toEqual({ x: 0, y: 0, magnitude: 0 });
    const edge = stickPoint(36, 0, 36);
    expect(edge.magnitude).toBe(1);
    expect(edge.x).toBe(1);
    const past = stickPoint(72, 72, 36);
    expect(past.magnitude).toBe(1);
    expect(Math.hypot(past.x, past.y)).toBeCloseTo(1, 6);
    expect(stickPoint(Infinity, 0, 36).magnitude).toBe(0);
    expect(stickPoint(10, 0, 0).magnitude).toBe(0);
  });

  test("applies the <18% deadzone and normalizes direction beyond it", () => {
    const inside = stickPoint(36 * (VIRTUAL_STICK_DEADZONE - 0.01), 0, 36);
    expect(stickIntent(inside)).toEqual({ dx: 0, dy: 0, run: false });
    const diagonal = stickPoint(18, -18, 36);
    const intent = stickIntent(diagonal);
    expect(intent.run).toBe(false);
    expect(Math.hypot(intent.dx, intent.dy)).toBeCloseTo(1, 6);
    expect(intent.dx).toBeGreaterThan(0);
    expect(intent.dy).toBeLessThan(0);
  });

  test("promotes to auto-run only beyond the 80% outer ring", () => {
    const below = stickPoint(36 * (VIRTUAL_STICK_RUN_THRESHOLD - 0.01), 0, 36);
    const above = stickPoint(36 * (VIRTUAL_STICK_RUN_THRESHOLD + 0.01), 0, 36);
    expect(stickIntent(below).run).toBe(false);
    expect(stickIntent(above).run).toBe(true);
    expect(stickIntent(stickPoint(36, 0, 36)).run).toBe(true);
  });
});
