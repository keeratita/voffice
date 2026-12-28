// settleDue (app.ts) — a remote avatar whose presence has gone quiet
// while in motion has settled. The server broadcasts presence only on
// change (space.rs push_presence_deltas), so the final frame after a
// stop is the LAST one — the position-delta heuristic (popMotion) sees
// one large delta and keeps the walk cycle running in place forever.

import { describe, expect, test } from "vitest";
import { settleDue } from "../src/app";

describe("settleDue", () => {
  test("a moving avatar with fresh presence has not settled", () => {
    expect(settleDue(1000, 900, "walk", 300)).toBe(false);
  });

  test("a moving avatar whose presence went quiet has settled", () => {
    expect(settleDue(1000, 500, "walk", 300)).toBe(true);
  });

  test("a standing avatar never settles (already standing)", () => {
    expect(settleDue(1000, 0, "stand", 300)).toBe(false);
  });

  test("running is covered by walk (run is a speed while walking)", () => {
    expect(settleDue(1000, 500, "walk", 300)).toBe(true);
  });

  test("the settle window is exclusive of the threshold", () => {
    expect(settleDue(1000, 700, "walk", 300)).toBe(false);
    expect(settleDue(1000, 699, "walk", 300)).toBe(true);
  });
});
