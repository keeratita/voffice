import { describe, expect, test } from "vitest";
import { characterShadowDots } from "../map/stack/characterCompositor";
import { CharacterShadowSampler, CharacterViewStore, type PoseSample } from "./characterViews";

const BASE_POSE: PoseSample = {
  x: 500.4,
  y: 700.6,
  dir: "S",
  moving: false,
  walkPhase: 0,
  seated: null,
  glideT: null,
};

describe("CharacterViewStore (pose/spec memo + pooled scratch)", () => {
  test("first sample renders, identical samples skip with zero new allocations", () => {
    const store = new CharacterViewStore();
    expect(store.shouldRender("a", "c1look", 1, BASE_POSE)).toBe(true);
    const afterFirst = store.metrics();
    expect(afterFirst.stateAllocations).toBe(1);
    expect(afterFirst.changes).toBe(1);
    for (let i = 0; i < 500; i++) {
      expect(store.shouldRender("a", "c1look", 1, BASE_POSE)).toBe(false);
    }
    const after = store.metrics();
    expect(after.stateAllocations).toBe(afterFirst.stateAllocations);
    expect(after.scratchAllocations).toBe(0);
    expect(after.skips).toBe(500);
    expect(after.changes).toBe(1);
  });

  test("changes only when a visual input changes (frame boundary, not raw phase)", () => {
    const store = new CharacterViewStore();
    const moving: PoseSample = { ...BASE_POSE, moving: true, walkPhase: 0.1 };
    expect(store.shouldRender("walker", "c1", 1, moving)).toBe(true);
    // Fractional walkPhase changes within the same animation frame do not
    // invalidate the composed frame; this is the hot-loop skip.
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0.45 })).toBe(false);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0.99 })).toBe(false);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 1.0 })).toBe(true);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 1.5 })).toBe(false);
    // Frame number alone; absolute phase can advance full cycles back to same frame.
    // Frame index is floor(phase) % 8: 9 → frame 1 (same as 1.0 above).
    const phase9: PoseSample = { ...moving, walkPhase: 9.0 };
    expect(store.shouldRender("walker", "c1", 1, phase9)).toBe(false);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 10.0 })).toBe(true);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 17.0 })).toBe(true);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 8.25 })).toBe(true);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0.0 })).toBe(false);
    // Direction, motion, look key, prop revision, position all invalidate.
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0, dir: "E" })).toBe(true);
    expect(
      store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0, dir: "E", moving: false })
    ).toBe(true);
    expect(store.shouldRender("walker", "c1", 1, { ...moving, walkPhase: 0, dir: "E" })).toBe(true);
    expect(store.shouldRender("walker", "c1b", 1, { ...moving, walkPhase: 0, dir: "E" })).toBe(
      true
    );
    expect(store.shouldRender("walker", "c1b", 2, { ...moving, walkPhase: 0, dir: "E" })).toBe(
      true
    );
    expect(
      store.shouldRender("walker", "c1b", 2, { ...moving, walkPhase: 0, dir: "E", x: 501.4 })
    ).toBe(true);
    expect(
      store.shouldRender("walker", "c1b", 2, {
        ...moving,
        walkPhase: 0,
        dir: "E",
        x: 501.4,
        y: 700.2,
      })
    ).toBe(true);
  });

  test("seated pose and glide inputs participate in memoisation", () => {
    const store = new CharacterViewStore();
    const seat = {
      sitX: 800.2,
      sitY: 900.4,
      facing: "east",
      sitZ: 3,
      hasBackrest: true,
    };
    const seated: PoseSample = {
      x: 800,
      y: 900,
      dir: "S",
      moving: false,
      seated: seat,
      glideT: null,
    };
    expect(store.shouldRender("s", "c1", 1, seated)).toBe(true);
    expect(store.shouldRender("s", "c1", 1, seated)).toBe(false);
    expect(store.shouldRender("s", "c1", 1, { ...seated, seated: { ...seat, sitX: 801.2 } })).toBe(
      true
    );
    expect(
      store.shouldRender("s", "c1", 1, { ...seated, seated: { ...seat, facing: "west" } })
    ).toBe(true);
    expect(store.shouldRender("s", "c1", 1, { ...seated, seated: { ...seat, sitZ: 4 } })).toBe(
      true
    );
    expect(store.shouldRender("s", "c1", 1, { ...seated, seated: { ...seat, surfaceZ: 15 } })).toBe(
      true
    );
    expect(
      store.shouldRender("s", "c1", 1, { ...seated, seated: { ...seat, hasBackrest: false } })
    ).toBe(true);
    // Glide samples invalidate every frame while active; inactive inputs
    // (glideT >= 1 or null) normalise to the same seated spec.
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: 0.2, glideFromX: 700 })).toBe(
      true
    );
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: 0.5, glideFromX: 700 })).toBe(
      true
    );
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: 0.5, glideFromX: 700 })).toBe(
      false
    );
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: 0.5, glideFromX: 704 })).toBe(
      true
    );
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: 1 })).toBe(true);
    expect(store.shouldRender("s", "c1", 1, { ...seated, glideT: null })).toBe(false);
  });

  test("invalidate/force paths re-render without reallocating state", () => {
    const store = new CharacterViewStore();
    store.shouldRender("a", "look", 1, BASE_POSE);
    const before = store.metrics();
    for (let i = 0; i < 50; i++) {
      store.invalidate("a");
      expect(store.shouldRender("a", "look", 1, BASE_POSE)).toBe(true);
    }
    const after = store.metrics();
    expect(after.stateAllocations).toBe(before.stateAllocations);
    expect(after.scratchAllocations).toBe(before.scratchAllocations);
    expect(after.changes).toBe(before.changes + 50);
    store.invalidateAll();
    expect(store.shouldRender("a", "look", 1, BASE_POSE)).toBe(true);
    expect(store.shouldRender("b", "look", 1, BASE_POSE)).toBe(true);
    expect(store.metrics().entries).toBe(2);
  });

  test("per-avatar scratch buffers are pooled per id/size and removed cleanly", () => {
    const store = new CharacterViewStore();
    const a1 = store.acquireScratch("a", 32 * 46);
    expect(a1).toBeInstanceOf(Uint32Array);
    expect(a1.length).toBe(1472);
    const a2 = store.acquireScratch("a", 32 * 46);
    expect(a2).toBe(a1);
    const b = store.acquireScratch("b", 32 * 46);
    expect(b).not.toBe(a1);
    expect(b.length).toBe(1472);
    expect(store.metrics().scratchAllocations).toBe(2);
    const bigger = store.acquireScratch("a", 32 * 48);
    expect(bigger).not.toBe(a1);
    expect(bigger.length).toBe(1536);
    expect(store.metrics().scratchAllocations).toBe(3);
    store.remove("a");
    store.remove("b");
    expect(store.metrics().entries).toBe(0);
    expect(store.metrics().scratchBuffers).toBe(0);
    const fresh = store.acquireScratch("a", 32 * 46);
    expect(fresh).not.toBe(a1);
    expect(store.metrics().scratchAllocations).toBe(4);
    store.clear();
    expect(store.metrics().entries).toBe(0);
  });

  test("warm steady-state updates allocate no state or scratch memory over thousands of frames", () => {
    const store = new CharacterViewStore();
    for (let i = 0; i < 100; i++) {
      store.acquireScratch(`v${i}`, 32 * 46);
      store.shouldRender(`v${i}`, "c1", 1, { ...BASE_POSE, x: 100 + i, y: 200 + i });
    }
    const warm = store.metrics();
    for (let frame = 0; frame < 500; frame++) {
      for (let i = 0; i < 100; i++) {
        store.shouldRender(`v${i}`, "c1", 1, { ...BASE_POSE, x: 100 + i, y: 200 + i });
      }
    }
    const end = store.metrics();
    expect(end.stateAllocations).toBe(warm.stateAllocations);
    expect(end.scratchAllocations).toBe(warm.scratchAllocations);
    expect(end.skips - warm.skips).toBe(50_000);
    expect(end.changes).toBe(warm.changes);
  });
});

describe("CharacterShadowSampler (allocation-free shadow dots parity)", () => {
  test("matches characterShadowDots ordering/classification for standing shadow shapes", () => {
    const sampler = new CharacterShadowSampler();
    for (const shadow of [
      { visible: true, cx: 500, cy: 700, rx: 7, ry: 2 },
      { visible: true, cx: 510, cy: 700, rx: 5, ry: 2 },
      { visible: true, cx: 510, cy: 700, rx: 6, ry: 2 },
      { visible: true, cx: 123, cy: 456, rx: 1, ry: 1 },
      { visible: false, cx: 500, cy: 700, rx: 7, ry: 2 },
    ]) {
      const reference = characterShadowDots(shadow);
      const count = sampler.fill(shadow);
      expect(count).toBe(reference.length);
      for (let i = 0; i < count; i++) {
        expect(sampler.xs[i]).toBe(reference[i]?.x);
        expect(sampler.ys[i]).toBe(reference[i]?.y);
        expect(sampler.core[i]).toBe(reference[i]?.core ? 1 : 0);
      }
    }
  });

  test("reuses typed arrays across steady-state fills without allocating", () => {
    const sampler = new CharacterShadowSampler();
    const xs = sampler.xs;
    const ys = sampler.ys;
    const core = sampler.core;
    const shadow = { visible: true, cx: 500, cy: 700, rx: 7, ry: 2 };
    let expected = 0;
    for (let i = 0; i < 1000; i++) {
      expected = sampler.fill(shadow);
      expect(sampler.xs).toBe(xs);
      expect(sampler.ys).toBe(ys);
      expect(sampler.core).toBe(core);
      expect(sampler.count).toBe(expected);
    }
    const metrics = sampler.metrics();
    expect(metrics.allocations).toBe(1);
    expect(metrics.capacity).toBe(256);
    expect(metrics.fills).toBe(1000);
    expect(metrics.dots).toBe(expected * 1000);
  });

  test("grows only when an unexpectedly large shadow exceeds capacity", () => {
    const sampler = new CharacterShadowSampler();
    sampler.fill({ visible: true, cx: 500, cy: 700, rx: 7, ry: 2 });
    const before = sampler.metrics();
    const big = sampler.fill({ visible: true, cx: 500, cy: 700, rx: 140, ry: 12 });
    expect(big).toBeGreaterThan(256);
    const after = sampler.metrics();
    expect(after.allocations).toBeGreaterThan(before.allocations);
    expect(after.capacity).toBeGreaterThanOrEqual(big);
    // Subsequent large fills reuse the grown arrays.
    sampler.fill({ visible: true, cx: 500, cy: 700, rx: 140, ry: 12 });
    expect(sampler.metrics().allocations).toBe(after.allocations);
  });
});

describe("CharacterViewStore and shadow sampler exhaustive contract edges", () => {
  test("walk phase normalization, optional glide fields and NaN surface equivalence", () => {
    const store = new CharacterViewStore();
    const still: PoseSample = { x: 1, y: 2, dir: "S", moving: false };
    expect(store.shouldRender("still", "l", 0, still)).toBe(true);
    // Moving false ignores walkPhase entirely (including large/negative values).
    expect(store.shouldRender("still", "l", 0, { ...still, walkPhase: 33 })).toBe(false);
    expect(store.shouldRender("still", "l", 0, { ...still, walkPhase: -3 })).toBe(false);
    // Moving true with undefined phase is frame 0.
    const walk: PoseSample = { x: 1, y: 2, dir: "S", moving: true };
    expect(store.shouldRender("walk", "l", 0, walk)).toBe(true);
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: 0.99 })).toBe(false);
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: 8 })).toBe(false);
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: 9 })).toBe(true);
    // Negative phases wrap into 0..7 instead of producing negative frames.
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: -0.1 })).toBe(true);
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: -8.1 })).toBe(false);
    expect(store.shouldRender("walk", "l", 0, { ...walk, walkPhase: -8 })).toBe(true);

    const baseSeat = { sitX: 5, sitY: 6, facing: "east", sitZ: 2 };
    const sit = (extra: Partial<PoseSample> = {}, seatExtra: object = {}): PoseSample => ({
      x: 100,
      y: 200,
      dir: "S",
      moving: false,
      seated: { ...baseSeat, ...seatExtra },
      ...extra,
    });
    expect(store.shouldRender("seat", "l", 0, sit())).toBe(true);
    // Missing surfaceZ normalizes to NaN and remains equal; explicit numeric differs.
    expect(store.shouldRender("seat", "l", 0, sit())).toBe(false);
    expect(store.shouldRender("seat", "l", 0, sit({}, { surfaceZ: 0 }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({}, { surfaceZ: Number.NaN }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({}, { surfaceZ: Number.NaN }))).toBe(false);
    expect(store.shouldRender("seat", "l", 0, sit({}, { surfaceZ: 1 }))).toBe(true);
    // sitY and each seated field independently invalidate.
    expect(store.shouldRender("seat", "l", 0, sit({}, { sitY: 7 }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({}, { sitX: 5.5 }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({}, { hasBackrest: false }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({}, { hasBackrest: true }))).toBe(true);
    // Glide inactive values all normalize to the same seated spec.
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: 1 }))).toBe(true);
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: 2, glideFromX: 99 }))).toBe(false);
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: null, glideFromX: 88 }))).toBe(false);
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: Number.NaN }))).toBe(false);
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: -0.1 }))).toBe(false);
    // Active glide falls back to pose x/y only when from components are nullish.
    expect(store.shouldRender("seat", "l", 0, sit({ glideT: 0 }))).toBe(true);
    expect(
      store.shouldRender("seat", "l", 0, sit({ glideT: 0, glideFromX: 100, glideFromY: 200 }))
    ).toBe(false);
    expect(
      store.shouldRender("seat", "l", 0, sit({ glideT: 0, glideFromX: 0, glideFromY: 0 }))
    ).toBe(true);
    expect(
      store.shouldRender("seat", "l", 0, sit({ glideT: 0.5, glideFromX: 100, glideFromY: 301 }))
    ).toBe(true);
    expect(
      store.shouldRender("seat", "l", 0, sit({ glideT: 0.999, glideFromX: 100, glideFromY: 301 }))
    ).toBe(true);
    // Unseated poses ignore glide inputs and seated defaults normalize to null.
    const upright: PoseSample = { x: 1, y: 2, dir: "S", moving: false, seated: null };
    expect(store.shouldRender("up", "l", 0, upright)).toBe(true);
    expect(store.shouldRender("up", "l", 0, { ...upright, glideT: 0.5, glideFromX: 4 })).toBe(
      false
    );
    expect(store.shouldRender("up", "l", 0, { ...upright, glideT: null, glideFromY: 4 })).toBe(
      false
    );
    expect(
      store.shouldRender("up", "l", 0, {
        ...upright,
        seated: { sitX: 0, sitY: 0, facing: "", sitZ: 0 },
      })
    ).toBe(true);
  });

  test("every memoized field, invalidate/remove/clear and scratch sizing are exact", () => {
    const store = new CharacterViewStore();
    expect(store.invalidate("missing")).toBeUndefined();
    expect(store.metrics()).toEqual({
      entries: 0,
      scratchBuffers: 0,
      stateAllocations: 0,
      scratchAllocations: 0,
      checks: 0,
      changes: 0,
      skips: 0,
    });
    const base: PoseSample = {
      x: 10,
      y: 20,
      dir: "W",
      moving: true,
      walkPhase: 3,
      seated: { sitX: 4, sitY: 5, facing: "south", surfaceZ: 9, sitZ: 2, hasBackrest: false },
      glideT: 0.25,
      glideFromX: 7,
      glideFromY: 8,
    };
    expect(store.shouldRender("v", "look", 3, base)).toBe(true);
    const fieldChanges: PoseSample[] = [
      { ...base, x: 10.1 },
      { ...base, y: 20.1 },
      { ...base, dir: "E" },
      { ...base, moving: false },
      { ...base, walkPhase: 4 },
      { ...base, seated: null },
      { ...base, seated: { ...base.seated!, sitX: 4.5 } },
      { ...base, seated: { ...base.seated!, sitY: 5.5 } },
      { ...base, seated: { ...base.seated!, facing: "north" } },
      { ...base, seated: { ...base.seated!, surfaceZ: 10 } },
      { ...base, seated: { ...base.seated!, sitZ: 3 } },
      { ...base, seated: { ...base.seated!, hasBackrest: true } },
      { ...base, glideT: 0.3 },
      { ...base, glideFromX: 7.5 },
      { ...base, glideFromY: 8.5 },
    ];
    for (const pose of fieldChanges) {
      expect(store.shouldRender("v", "look", 3, pose)).toBe(true);
      expect(store.shouldRender("v", "look", 3, base)).toBe(true);
    }
    expect(store.shouldRender("v", "look", 4, base)).toBe(true);
    expect(store.shouldRender("v", "another", 4, base)).toBe(true);
    // Clearing a look validates against fresh state.
    store.invalidate("v");
    expect(store.shouldRender("v", "another", 4, base)).toBe(true);
    store.invalidateAll();
    expect(store.shouldRender("v", "another", 4, base)).toBe(true);
    // Scratch buffers: same length reuses, any different length replaces.
    const s0 = store.acquireScratch("s", 0);
    expect(s0.length).toBe(0);
    expect(store.acquireScratch("s", 0)).toBe(s0);
    const s4 = store.acquireScratch("s", 4);
    expect(s4.length).toBe(4);
    expect(store.acquireScratch("s", 4)).toBe(s4);
    expect(store.metrics().scratchAllocations).toBe(2);
    expect(store.metrics().scratchBuffers).toBe(1);
    store.remove("v");
    expect(store.metrics().entries).toBe(0);
    store.clear();
    expect(store.metrics().entries).toBe(0);
    expect(store.metrics().scratchBuffers).toBe(0);
    // Cumulative counters stay exact.
    expect(store.metrics().stateAllocations).toBe(1);
    expect(store.metrics().changes).toBeGreaterThan(20);
    expect(store.metrics().skips).toBe(0);
  });

  test("shadow defaults, dormant rows, growth and metrics match the oracle", () => {
    const sampler = new CharacterShadowSampler();
    const refDefaults = characterShadowDots({ visible: true, cx: 300, cy: 400 } as never);
    const countDefaults = sampler.fill({ visible: true, cx: 300, cy: 400 });
    expect(countDefaults).toBe(refDefaults.length);
    for (let i = 0; i < countDefaults; i++) {
      expect(sampler.xs[i]).toBe(refDefaults[i]!.x);
      expect(sampler.ys[i]).toBe(refDefaults[i]!.y);
      expect(sampler.core[i]).toBe(refDefaults[i]!.core ? 1 : 0);
    }
    expect(sampler.fill({ visible: false, cx: 0, cy: 0 })).toBe(0);
    expect(sampler.count).toBe(0);
    expect(sampler.fill({ visible: true, cx: 111, cy: 222, rx: 0, ry: 0 })).toBeGreaterThan(0);
    const failedRowRef = characterShadowDots({ visible: true, cx: 50, cy: 50, rx: 1, ry: 9 }, 1, 9);
    const thinCount = sampler.fill({ visible: true, cx: 50, cy: 50, rx: 1, ry: 9 });
    expect(thinCount).toBe(failedRowRef.length);
    for (let i = 0; i < thinCount; i++) {
      expect(sampler.xs[i]).toBe(failedRowRef[i]!.x);
      expect(sampler.ys[i]).toBe(failedRowRef[i]!.y);
      expect(sampler.core[i]).toBe(failedRowRef[i]!.core ? 1 : 0);
    }
    const beforeGrow = sampler.metrics();
    const shape = { visible: true, cx: 320, cy: 410, rx: 30, ry: 12 };
    const refBig = characterShadowDots(shape, 30, 12);
    const bigCount = sampler.fill(shape);
    expect(bigCount).toBe(refBig.length);
    expect(bigCount).toBeGreaterThan(beforeGrow.capacity);
    for (let i = 0; i < bigCount; i++) {
      expect(sampler.xs[i]).toBe(refBig[i]!.x);
      expect(sampler.ys[i]).toBe(refBig[i]!.y);
      expect(sampler.core[i]).toBe(refBig[i]!.core ? 1 : 0);
    }
    const grown = sampler.metrics();
    expect(grown.allocations).toBeGreaterThan(beforeGrow.allocations);
    expect(grown.fills).toBe(beforeGrow.fills + 1);
    expect(grown.dots).toBe(beforeGrow.dots + bigCount);
    expect(grown.capacity).toBeGreaterThanOrEqual(bigCount);
  });
});
