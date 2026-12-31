import { describe, expect, test } from "vitest";
import { MoveThrottle, roundCentipx } from "./moveThrottle";

describe("MoveThrottle", () => {
  test("throttles rapid moves unless forced and clamps overspeed steps", () => {
    const throttle = new MoveThrottle();
    const first = throttle.sample(100, 100, 1000);
    expect(first).toEqual({ x: 100, y: 100 });
    expect(throttle.sample(120, 100, 1010)).toBeNull();
    // 50 ms at 400 u/s allows at most 20 px.
    const clamped = throttle.sample(200, 100, 1050);
    expect(clamped).toEqual({ x: 120, y: 100 });
    // Force sends the exact target immediately.
    const settled = throttle.sample(150.126, 99.999, 1055, true);
    expect(settled).toEqual({ x: 150.13, y: 100 });
  });

  test("normalizes negative zero centipixels", () => {
    expect(Object.is(roundCentipx(-0.001), 0)).toBe(true);
  });
});
