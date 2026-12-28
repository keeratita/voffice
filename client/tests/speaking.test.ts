// Speaking indicator model + WebAudio level normalisation.

import { describe, expect, test } from "vitest";
import { AudioLevelBank, normalizedRms } from "../src/media/levelMeter";
import { SpeakingTracker } from "../src/speaking";

describe("normalizedRms", () => {
  test("computes RMS lifted 4× and clamped into 0..1", () => {
    expect(normalizedRms([])).toBe(0);
    expect(normalizedRms([0, 0, 0, 0])).toBe(0);
    expect(normalizedRms([0.25, 0.25, 0.25, 0.25])).toBeCloseTo(1, 6);
    expect(normalizedRms([0.05, 0.05, 0.05, 0.05])).toBeCloseTo(0.2, 6);
    expect(normalizedRms([1, 1, 1, 1])).toBe(1);
    expect(normalizedRms([-0.1, 0.1, -0.1, 0.1])).toBeCloseTo(0.4, 6);
    expect(normalizedRms([Number.NaN])).toBe(0);
  });

  test("AudioLevelBank returns 0 safely without AudioContext or stream", () => {
    const bank = new AudioLevelBank();
    expect(bank.level("local", null)).toBe(0);
    expect(bank.level("local", {}, false)).toBe(0);
    expect(bank.level("local", {})).toBe(0); // Node has no AudioContext
    bank.forget("missing");
    bank.close();
  });
});

describe("SpeakingTracker (threshold + hold)", () => {
  test("marks loud levels, holds brief gaps and clears after the hold expires", () => {
    const tracker = new SpeakingTracker();
    const levels = (entry: Record<string, number>) => new Map(Object.entries(entry));
    expect(tracker.update(levels({ me: 0.02 }), 0)).toEqual({
      speaking: new Set(),
      changed: false,
    });
    const first = tracker.update(levels({ me: 0.2, peer: 0 }), 100);
    expect(first.changed).toBe(true);
    expect([...first.speaking]).toEqual(["me"]);
    // Small dip within the hold: indicator stays lit and unchanged.
    expect(tracker.update(levels({ me: 0, peer: 0 }), 300)).toEqual({
      speaking: new Set(["me"]),
      changed: false,
    });
    expect(tracker.update(levels({ me: 0, peer: 0 }), 500)).toEqual({
      speaking: new Set(["me"]),
      changed: false,
    });
    // Past hold (500 - 100 > 400): clears once.
    const cleared = tracker.update(levels({ me: 0, peer: 0 }), 501);
    expect(cleared.changed).toBe(true);
    expect([...cleared.speaking]).toEqual([]);
    expect(tracker.speakingIds().size).toBe(0);
  });

  test("peer speaking arrives and disappears when the peer leaves the level map", () => {
    const tracker = new SpeakingTracker();
    const a = tracker.update(new Map([["me", 0], ["p1", 0.5]]), 10);
    expect([...a.speaking]).toEqual(["p1"]);
    expect(a.changed).toBe(true);
    // p1 no longer in voice scope/levels: prune immediately, ignore hold.
    const b = tracker.update(new Map([["me", 0]]), 20);
    expect(b.changed).toBe(true);
    expect([...b.speaking]).toEqual([]);
  });

  test("threshold boundary, non-finite noise and reset", () => {
    const tracker = new SpeakingTracker();
    const loud = tracker.update(new Map([["me", 0.08]]), 0);
    expect([...loud.speaking]).toEqual(["me"]);
    const noisy = tracker.update(new Map([["me", Number.NaN]]), 10);
    expect(noisy.changed).toBe(false);
    expect([...noisy.speaking]).toEqual(["me"]);
    tracker.reset();
    expect(tracker.speakingIds().size).toBe(0);
    const after = tracker.update(new Map([["me", 0.09]]), 20);
    expect(after.changed).toBe(true);
  });
});
