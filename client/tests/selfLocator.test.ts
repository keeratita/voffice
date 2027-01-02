// Off-screen local Character locator placement: edge parking, inset clamping
// and tail orientation toward the actual off-screen anchor.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { SELF_PIN_PATH, SELF_PIN_VIEWBOX } from "../src/overview";
import {
  computeSelfLocator,
  SELF_LOCATOR_CLEARANCE,
  SELF_LOCATOR_INSET,
  type ScreenBox,
} from "../src/runtime/self-locator";

function arrow(angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  // A CSS rotate(θ) maps the downward +y tail vector to (-sin θ, cos θ).
  return { x: -Math.sin(rad), y: Math.cos(rad) };
}

describe("computeSelfLocator", () => {
  test("hides while the local anchor is inside the viewport", () => {
    expect(computeSelfLocator(400, 300, 1000, 800)).toBeNull();
    expect(computeSelfLocator(0, 0, 1000, 800)).toBeNull(); // edges still visible
    expect(computeSelfLocator(1000, 800, 1000, 800)).toBeNull();
    expect(computeSelfLocator(Number.NaN, 0, 1000, 800)).toBeNull();
    expect(computeSelfLocator(0, 0, 0, 800)).toBeNull();
  });

  test("parks on the nearest inset edge and points the tail at the anchor", () => {
    const viewportW = 1000;
    const viewportH = 800;
    const cases = [
      { x: -100, y: 400, ex: SELF_LOCATOR_INSET, ey: 400, dir: { x: -1, y: 0 } },
      { x: 1200, y: 400, ex: viewportW - SELF_LOCATOR_INSET, ey: 400, dir: { x: 1, y: 0 } },
      { x: 500, y: -100, ex: 500, ey: SELF_LOCATOR_INSET, dir: { x: 0, y: -1 } },
      { x: 500, y: 900, ex: 500, ey: viewportH - SELF_LOCATOR_INSET, dir: { x: 0, y: 1 } },
    ];
    for (const c of cases) {
      const p = computeSelfLocator(c.x, c.y, viewportW, viewportH)!;
      expect(p, `placement for ${c.x},${c.y}`).not.toBeNull();
      expect(p.x).toBeCloseTo(c.ex, 5);
      expect(p.y).toBeCloseTo(c.ey, 5);
      const a = arrow(p.angleDeg);
      expect(a.x).toBeCloseTo(c.dir.x, 5);
      expect(a.y).toBeCloseTo(c.dir.y, 5);
    }
  });

  test("diagonal targets get an angled tail aimed from bubble toward anchor", () => {
    const p = computeSelfLocator(1200, 900, 1000, 800)!;
    expect(p.x).toBe(1000 - SELF_LOCATOR_INSET);
    expect(p.y).toBe(800 - SELF_LOCATOR_INSET);
    const a = arrow(p.angleDeg);
    const dx = 1200 - p.x;
    const dy = 900 - p.y;
    const len = Math.hypot(dx, dy);
    expect((a.x * dx + a.y * dy) / len).toBeGreaterThan(0.999);
    // Bubble is fully inside the viewport and safe from the edges.
    expect(p.x).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET);
    expect(p.y).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET);
  });

  test("very small viewports collapse safely to the centre", () => {
    const p = computeSelfLocator(500, -50, 80, 80)!;
    expect(p.x).toBe(40);
    expect(p.y).toBe(40);
  });
});

describe("self-pin caret geometry", () => {
  test("bubble and tail are one closed stroked outline, not a ring plus bolt-on triangle", () => {
    // One subpath: move -> single circle arc -> tangent tail line -> close.
    // The stroke then wraps the whole teardrop without interior white slits.
    expect(SELF_PIN_VIEWBOX).toBe("0 0 38 45");
    expect(SELF_PIN_PATH.match(/[MLAZ]/g)).toEqual(["M", "A", "L", "Z"]);
    expect(SELF_PIN_PATH).toMatch(/^M .+ A 18 18 0 1 1 .+ L 19 44 Z$/);
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/app.css"), "utf8");
    expect(css).toContain(".ov-circle.is-self .ov-pin path");
    expect(css).toContain(".self-locator-pin path");
    expect(css).toMatch(
      /\.ov-circle\.is-self \.ov-pin path \{[^}]*stroke-width:\s*2px;[^}]*stroke-linejoin:\s*round;/
    );
    expect(css).toMatch(
      /\.self-locator-pin path \{[^}]*stroke-width:\s*2px;[^}]*stroke-linejoin:\s*round;/
    );
    expect(css).not.toContain(".ov-circle.is-self::after");
    expect(css).not.toContain(".self-locator::after");
  });
});

function bubbleOverlaps(placement: { x: number; y: number }, box: ScreenBox): boolean {
  const bx = placement.x - 19;
  const by = placement.y - 19;
  return (
    bx < box.x + box.w - 0.001 &&
    box.x < bx + 38 - 0.001 &&
    by < box.y + box.h - 0.001 &&
    box.y < by + 38 - 0.001
  );
}

function assertClearAndAimed(
  placement: { x: number; y: number; angleDeg: number } | null,
  anchorX: number,
  anchorY: number,
  obstacles: readonly ScreenBox[]
): void {
  expect(placement).not.toBeNull();
  const p = placement!;
  // Ride the bubble inside the viewport.
  expect(p.x).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET - 0.001);
  expect(p.y).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET - 0.001);
  expect(p.x).toBeLessThanOrEqual(1000 - SELF_LOCATOR_INSET + 0.001);
  expect(p.y).toBeLessThanOrEqual(800 - SELF_LOCATOR_INSET + 0.001);
  // No visible HUD overlap.
  for (const ob of obstacles) expect(bubbleOverlaps(p, ob)).toBe(false);
  // Tail points from bubble toward the off-screen Character.
  const a = arrow(p.angleDeg);
  const dx = anchorX - p.x;
  const dy = anchorY - p.y;
  expect((a.x * dx + a.y * dy) / Math.hypot(dx, dy)).toBeGreaterThan(0.999);
}

describe("computeSelfLocator HUD obstacle avoidance", () => {
  test("slides below a top-center region sign instead of covering it", () => {
    const sign: ScreenBox = { x: 400, y: 20, w: 200, h: 40 };
    const p = computeSelfLocator(500, -100, 1000, 800, SELF_LOCATOR_INSET, [sign]);
    assertClearAndAimed(p, 500, -100, [sign]);
    // Nearest safe spot is just under the expanded sign boundary.
    expect(p!.y).toBeCloseTo(sign.y + sign.h + SELF_LOCATOR_CLEARANCE, 5);
    expect(p!.x).toBeCloseTo(500, 5);
  });

  test("avoids bottom self-card / side dial / corner chrome clusters", () => {
    const obstacles: ScreenBox[] = [
      { x: 10, y: 720, w: 900, h: 70 }, // bottom card
      { x: 10, y: 300, w: 38, h: 180 }, // left map controls
      { x: 400, y: 20, w: 200, h: 40 }, // top region sign
      { x: 900, y: 12, w: 90, h: 32 }, // top-right online pill
    ];
    // Bottom target: raw edge spot is covered by the card, so it lifts above.
    const below = computeSelfLocator(500, 900, 1000, 800, SELF_LOCATOR_INSET, obstacles);
    assertClearAndAimed(below, 500, 900, obstacles);
    expect(below!.y).toBeLessThan(800 - 70 - SELF_LOCATOR_CLEARANCE);

    // Left target: raw mid-edge spot overlaps the map controls.
    const left = computeSelfLocator(-120, 400, 1000, 800, SELF_LOCATOR_INSET, obstacles);
    assertClearAndAimed(left, -120, 400, obstacles);
    // Top-left grading: sign/controls cleared.
    const corner = computeSelfLocator(0, -50, 1000, 800, SELF_LOCATOR_INSET, obstacles);
    assertClearAndAimed(corner, 0, -50, obstacles);
  });

  test("dense phone HUD still finds a clear edge park and tail aim", () => {
    const obstacles: ScreenBox[] = [
      { x: 60, y: 8, w: 230, h: 38 }, // region sign
      { x: 12, y: 12, w: 40, h: 40 }, // gear
      { x: 300, y: 12, w: 78, h: 30 }, // online pill
      { x: 10, y: 315, w: 38, h: 170 }, // zoom dial
      { x: 10, y: 760, w: 310, h: 74 }, // self card
      { x: 328, y: 782, w: 52, h: 52 }, // chat bubble
      { x: 30, y: 742, w: 330, h: 34 }, // hint
    ];
    for (const [ax, ay] of [
      [195, 950],
      [-120, 420],
      [520, 420],
      [195, -120],
    ] as const) {
      const p = computeSelfLocator(ax, ay, 390, 844, SELF_LOCATOR_INSET, obstacles);
      expect(p, `anchor ${ax},${ay}`).not.toBeNull();
      const q = p!;
      for (const ob of obstacles) expect(bubbleOverlaps(q, ob), `anchor ${ax},${ay}`).toBe(false);
      expect(q.x).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET - 0.001);
      expect(q.x).toBeLessThanOrEqual(390 - SELF_LOCATOR_INSET + 0.001);
      expect(q.y).toBeGreaterThanOrEqual(SELF_LOCATOR_INSET - 0.001);
      expect(q.y).toBeLessThanOrEqual(844 - SELF_LOCATOR_INSET + 0.001);
      const a = arrow(q.angleDeg);
      const dx = ax - q.x;
      const dy = ay - q.y;
      expect((a.x * dx + a.y * dy) / Math.hypot(dx, dy)).toBeGreaterThan(0.999);
    }
  });

  test("fully covered view creates no overlapping placement", () => {
    const fullCover: ScreenBox[] = [{ x: -100, y: -100, w: 1200, h: 1000 }];
    expect(computeSelfLocator(500, -100, 1000, 800, SELF_LOCATOR_INSET, fullCover)).toBeNull();
  });
});
