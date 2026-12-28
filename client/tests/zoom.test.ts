import { describe, expect, test } from "vitest";
import {
  INTEGER_ZOOM_LEVELS,
  ZOOM_DEFAULT,
  ZOOM_MAX,
  ZOOM_OVERVIEW_FLOOR_RATIO,
  clampOverviewScroll,
  isOverviewZoom,
  nearestZoomLevel,
  overviewCenterScroll,
  overviewScrollLimits,
  stepZoomLevel,
  zoomAtMax,
  zoomAtMin,
  zoomFloor,
  zoomLadder,
} from "../src/zoom";

describe("camera zoom ladder", () => {
  test("overview floor, fit, 1× default and integer levels form one ordered ladder", () => {
    const fit = 0.4375;
    expect(zoomFloor(fit)).toBeCloseTo(fit * ZOOM_OVERVIEW_FLOOR_RATIO, 8);
    expect(zoomLadder(fit)).toEqual([fit * ZOOM_OVERVIEW_FLOOR_RATIO, fit, ...INTEGER_ZOOM_LEVELS]);
    expect(ZOOM_DEFAULT).toBe(1);
    expect(ZOOM_MAX).toBe(4);
  });

  test("any zoom below the 1× default is overview mode", () => {
    const fit = 0.4375;
    const ladder = zoomLadder(fit);
    expect(isOverviewZoom(zoomFloor(fit))).toBe(true);
    expect(isOverviewZoom(fit)).toBe(true);
    expect(isOverviewZoom(0.999)).toBe(true);
    expect(isOverviewZoom(1 - 1.5e-6)).toBe(true);
    expect(isOverviewZoom(1 - 5e-7)).toBe(false); // float-noise guard around exact 1×
    expect(isOverviewZoom(ZOOM_DEFAULT)).toBe(false);
    expect(isOverviewZoom(1.0001)).toBe(false);
    expect(isOverviewZoom(4)).toBe(false);
    // Classification agrees with every ladder stop.
    for (const stop of ladder) expect(isOverviewZoom(stop)).toBe(stop < ZOOM_DEFAULT);
  });

  test("steps hop between nearest stops and clamp at both ends", () => {
    const ladder = zoomLadder(0.4375);
    const [floor, fit] = ladder;
    expect(stepZoomLevel(fit, -1, ladder)).toBe(floor);
    expect(stepZoomLevel(floor, -1, ladder)).toBe(floor); // disabled minimum
    expect(stepZoomLevel(floor, 1, ladder)).toBe(fit);
    expect(stepZoomLevel(fit, 1, ladder)).toBe(1);
    expect(stepZoomLevel(1, -1, ladder)).toBe(fit); // zooming out from default enters overview
    expect(stepZoomLevel(1, 1, ladder)).toBe(2);
    expect(stepZoomLevel(2, 1, ladder)).toBe(3);
    expect(stepZoomLevel(2, -1, ladder)).toBe(1);
    expect(stepZoomLevel(4, 1, ladder)).toBe(4); // disabled maximum
  });

  test("wheel snap targets overview floor vs fit around the midpoint, fit vs 1× around theirs", () => {
    const ladder = zoomLadder(0.4375);
    const [floor, fit] = ladder;
    const mid = (floor + fit) / 2;
    expect(nearestZoomLevel(mid - 0.01, ladder)).toBe(floor);
    expect(nearestZoomLevel(mid + 0.01, ladder)).toBe(fit);
    expect(nearestZoomLevel(0.072, ladder)).toBe(floor);
    expect(nearestZoomLevel(fit * 0.8, ladder)).toBe(fit);
    expect(nearestZoomLevel((fit + 1) / 2 - 0.01, ladder)).toBe(fit);
    expect(nearestZoomLevel((fit + 1) / 2 + 0.01, ladder)).toBe(1);
  });

  test("dial bounds gray out + at max and − at overview floor only", () => {
    const fit = 0.4375;
    expect(zoomAtMax(4)).toBe(true);
    expect(zoomAtMax(3.999)).toBe(true);
    expect(zoomAtMax(2)).toBe(false);
    expect(zoomAtMin(zoomFloor(fit), fit)).toBe(true);
    expect(zoomAtMin(zoomFloor(fit) + 0.0005, fit)).toBe(true);
    expect(zoomAtMin(fit, fit)).toBe(false); // fit can still zoom out to overview
    expect(zoomAtMin(1, fit)).toBe(false);
  });

  test("degenerate or enormous viewports keep the ladder reachable and strictly increasing", () => {
    for (const fit of [0.0625, 0.048, 0.051, 1, 1.024, 4]) {
      const ladder = zoomLadder(fit);
      const floor = zoomFloor(fit);
      expect(ladder.length).toBeGreaterThanOrEqual(2);
      expect(ladder[0]).toBeCloseTo(floor, 9);
      expect(ladder[ladder.length - 1]).toBeCloseTo(ZOOM_MAX, 9);
      for (const stop of ladder) {
        expect(stop).toBeGreaterThanOrEqual(floor - 1e-9);
        expect(stop).toBeLessThanOrEqual(ZOOM_MAX + 1e-9);
      }
      for (let i = 1; i < ladder.length; i++) {
        expect(ladder[i]).toBeGreaterThan(ladder[i - 1]);
      }
      expect(stepZoomLevel(fit, -1, ladder)).toBeLessThan(fit);
      expect(stepZoomLevel(fit, 1, ladder)).toBeGreaterThanOrEqual(fit);
      expect(stepZoomLevel(floor, -1, ladder)).toBeCloseTo(floor, 9);
      expect(stepZoomLevel(floor, 1, ladder)).toBeGreaterThan(floor);
    }
  });

  test("edge fits keep 1× default and fit/integer stops without advertising clamped stops", () => {
    // fit≈0.99 retains both fit and the 1× default.
    const nearOne = zoomLadder(0.99);
    expect(nearOne).toContain(0.99);
    expect(nearOne).toContain(1);
    // fit≈1.01 keeps the 1× default as well as the slightly wider fit stop.
    const overOne = zoomLadder(1.01);
    expect(overOne).toContain(1);
    expect(overOne).toContain(1.01);
    // Viewport fit above 1× keeps all reachable integer detail stops.
    const wide = zoomLadder(1.2);
    expect(wide).toEqual([0.6, 1, 1.2, 2, 3, 4]);
    // fit=4 (or beyond) has floor 2; 1× is unreachable and filtered out.
    const huge = zoomLadder(4);
    expect(huge).toEqual([2, 3, 4]);
    expect(huge).not.toContain(1);
    expect(stepZoomLevel(2, -1, huge)).toBe(2);
    expect(stepZoomLevel(4, -1, huge)).toBe(3);
    expect(zoomLadder(5)).toEqual([2.5, 3, 4]);
  });
});

describe("zoom ladder edge contracts (mutation hardening)", () => {
  test("exports and invalid fit normalization", () => {
    expect(INTEGER_ZOOM_LEVELS).toEqual([1, 2, 3, 4]);
    expect(ZOOM_DEFAULT).toBe(1);
    expect(ZOOM_MAX).toBe(4);
    expect(ZOOM_OVERVIEW_FLOOR_RATIO).toBe(0.5);
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -2]) {
      expect(zoomLadder(invalid)).toEqual([0.5, 1, 2, 3, 4]);
    }
  });

  test("duplicate folding, clamping and unsorted empty ladders", () => {
    expect(zoomLadder(1)).toEqual([0.5, 1, 2, 3, 4]);
    expect(zoomLadder(2)).toEqual([1, 2, 3, 4]);
    expect(zoomLadder(4)).toEqual([2, 3, 4]);
    expect(zoomLadder(5)).toEqual([2.5, 3, 4]);
    // Near-1 fits fold into the 1× default (never dropping the default).
    const nearlyOne = zoomLadder(0.999);
    expect(nearlyOne.length).toBe(5);
    expect(nearlyOne[0]).toBeCloseTo(0.4995, 8);
    expect(nearlyOne[1]).toBe(1);
    expect(nearlyOne.slice(2)).toEqual([2, 3, 4]);
    // Values with fit below 1× retain every integer detail level.
    const tiny = zoomLadder(0.01);
    expect(tiny.length).toBe(6);
    expect(tiny[0]).toBeCloseTo(0.005, 12);
    expect(tiny[1]).toBeCloseTo(0.01, 12);
    expect(tiny.slice(2)).toEqual([1, 2, 3, 4]);
    // Exact arithmetic+comparison boundary handling.
    expect(nearestZoomLevel(9, [])).toBe(9);
    expect(stepZoomLevel(9, 1, [])).toBe(9);
    expect(stepZoomLevel(9, -1, [])).toBe(9);
    expect(nearestZoomLevel(1.5, [2, 1])).toBe(2);
    expect(nearestZoomLevel(1, [1, 1])).toBe(1);
    expect(stepZoomLevel(2.4, 1, [1, 2, 3, 4])).toBe(3);
    expect(stepZoomLevel(2.4, -1, [1, 2, 3, 4])).toBe(1);
    expect(stepZoomLevel(3.6, 1, [1, 2, 3, 4])).toBe(4);
    expect(stepZoomLevel(3.6, -1, [1, 2, 3, 4])).toBe(3);
    expect(stepZoomLevel(0.6, 1, [0.5, 1, 2, 3, 4])).toBe(1);
    expect(zoomFloor(3)).toBe(1.5);
    expect(zoomAtMax(3.999)).toBe(true);
    expect(zoomAtMax(3.998)).toBe(false);
    expect(zoomAtMin(0.5005, 1)).toBe(true);
    expect(zoomAtMin(0.502, 1)).toBe(false);
    expect(zoomAtMin(2, 1)).toBe(false);
  });
});

describe("overview camera pan bounds", () => {
  test("centre scroll puts the map centre on the viewport centre", () => {
    const center = overviewCenterScroll(1280, 800, 3200, 1800);
    expect(center).toEqual({ x: 3200 / 2 - 1280 / 2, y: 1800 / 2 - 800 / 2 });
    const limits = overviewScrollLimits(1280, 800, 3200, 1800);
    expect(limits).toEqual({ minX: -640, minY: -400, maxX: 2560, maxY: 1400 });
    expect(center.x).toBeGreaterThanOrEqual(limits.minX);
    expect(center.x).toBeLessThanOrEqual(limits.maxX);
  });

  test("clamping keeps the camera centre inside the map and is idempotent", () => {
    // Huge scrolls clamp to the map edges.
    expect(clampOverviewScroll(99_999, -99_999, 1000, 600, 3200, 1800)).toEqual({
      x: 3200 - 500,
      y: -300,
    });
    // In-bounds values pass through untouched.
    const value = clampOverviewScroll(123, 456, 1000, 600, 3200, 1800);
    expect(value).toEqual({ x: 123, y: 456 });
    expect(clampOverviewScroll(value.x, value.y, 1000, 600, 3200, 1800)).toEqual(value);
    // A map smaller than the viewport still has a positive scroll window
    // (window width == map width), so it stays pan-able.
    const small = overviewScrollLimits(2000, 1200, 640, 400);
    expect(small.maxX - small.minX).toBe(640);
    expect(small.maxY - small.minY).toBe(400);
  });
});
