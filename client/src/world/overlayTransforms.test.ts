import { describe, expect, test } from "vitest";
import { OverlayTransformPool } from "./overlayTransforms";

describe("OverlayTransformPool (pooled translate + culling)", () => {
  test("writes translate only on value change and culls offscreen overlays once", () => {
    const pool = new OverlayTransformPool();
    let translate = "";
    let translateWrites = 0;
    let display = "";
    let displayWrites = 0;
    const style = {
      get translate() {
        return translate;
      },
      set translate(value: string) {
        translate = value;
        translateWrites++;
      },
      get display() {
        return display;
      },
      set display(value: string) {
        display = value;
        displayWrites++;
      },
    };
    const el = { style };
    const viewport = { width: 1000, height: 600, margin: 50 };

    expect(pool.update("tag:a", el, { x: 100, y: 200, viewport })).toBe("written");
    expect(translate).toBe("100px 200px");
    expect(translateWrites).toBe(1);
    // Idle steady-state frames (camera static): no style writes at all.
    for (let i = 0; i < 60; i++) {
      expect(pool.update("tag:a", el, { x: 100, y: 200, viewport })).toBe("unchanged");
    }
    expect(translateWrites).toBe(1);
    expect(displayWrites).toBe(0);

    expect(pool.update("tag:a", el, { x: 104, y: 206, viewport })).toBe("written");
    expect(translate).toBe("104px 206px");
    expect(translateWrites).toBe(2);

    // Offscreen: hidden once, repeated offscreen updates are unchanged.
    expect(pool.update("tag:a", el, { x: 1200, y: 200, viewport })).toBe("culled");
    expect(display).toBe("none");
    expect(displayWrites).toBe(1);
    expect(pool.update("tag:a", el, { x: 1205, y: 205, viewport })).toBe("unchanged");
    expect(displayWrites).toBe(1);
    expect(pool.update("tag:a", el, { x: 1205, y: 205, viewport })).toBe("unchanged");
    expect(pool.lastResult("tag:a")).toBe("unchanged");

    // Re-enter: display restored and translate written once with the new spot.
    expect(pool.update("tag:a", el, { x: 220, y: 310, viewport })).toBe("written");
    expect(display).toBe("");
    expect(translate).toBe("220px 310px");
    expect(displayWrites).toBe(2);
    expect(translateWrites).toBe(3);
    expect(pool.update("tag:a", el, { x: 220, y: 310, viewport })).toBe("unchanged");
    expect(translateWrites).toBe(3);

    const metrics = pool.metrics();
    expect(metrics.entries).toBe(1);
    expect(metrics.allocations).toBe(1);
    expect(metrics.transformWrites).toBe(3);
    expect(metrics.displayWrites).toBe(2);
    expect(metrics.culls).toBe(1);
  });

  test("pools many overlay keys with bounded entries and rebind on node replacement", () => {
    const pool = new OverlayTransformPool();
    const viewport = { width: 1280, height: 800 };
    const elements: Array<{ style: { translate: string; display: string } }> = [];
    for (let i = 0; i < 100; i++) {
      const el = { style: { translate: "", display: "" } };
      elements.push(el);
      pool.update(`tag:${i}`, el, { x: i * 10, y: i * 5, viewport });
    }
    const warm = pool.metrics();
    expect(warm.entries).toBe(100);
    expect(warm.allocations).toBe(100);
    expect(warm.transformWrites).toBe(100);
    for (let frame = 0; frame < 60; frame++) {
      for (let i = 0; i < 100; i++) {
        pool.update(`tag:${i}`, elements[i]!, { x: i * 10, y: i * 5, viewport });
      }
    }
    const steady = pool.metrics();
    expect(steady.entries).toBe(100);
    expect(steady.allocations).toBe(100);
    expect(steady.transformWrites).toBe(100);
    expect(steady.displayWrites).toBe(0);

    const replacement = { style: { translate: "", display: "" } };
    expect(pool.update("tag:0", replacement, { x: 0, y: 0, viewport })).toBe("written");
    expect(pool.metrics().entries).toBe(100);
    expect(pool.metrics().rebinds).toBe(1);
    expect(replacement.style.translate).toBe("0px 0px");
    expect(pool.update("tag:0", replacement, { x: 0, y: 0, viewport })).toBe("unchanged");

    pool.remove("tag:0");
    expect(pool.has("tag:0")).toBe(false);
    expect(pool.metrics().entries).toBe(99);
    pool.clear();
    expect(pool.metrics().entries).toBe(0);
  });
});

function trackedNode(initialTranslate = "", initialDisplay = "") {
  const state = {
    translate: initialTranslate,
    display: initialDisplay,
    translateWrites: 0,
    displayWrites: 0,
  };
  const node = {
    style: {
      get translate() {
        return state.translate;
      },
      set translate(value: string) {
        state.translate = value;
        state.translateWrites++;
      },
      get display() {
        return state.display;
      },
      set display(value: string) {
        state.display = value;
        state.displayWrites++;
      },
    },
  };
  return { node, state };
}

describe("OverlayTransformPool culling, binding and NaN cache contracts", () => {
  test("default margins, zero margin and each offscreen boundary", () => {
    const pool = new OverlayTransformPool();
    const viewport = { width: 100, height: 80 };
    const el = trackedNode().node;
    // Boundary points are inclusive-visible (strict outside comparisons).
    expect(pool.update("k", el, { x: 196, y: 176, viewport })).toBe("written");
    expect(pool.update("k", el, { x: -96, y: -96, viewport })).toBe("written");
    expect(pool.update("k", el, { x: 197, y: 176, viewport })).toBe("culled");
    expect(pool.update("k", el, { x: -97, y: -96, viewport })).toBe("unchanged");
    expect(pool.update("k", el, { x: 10, y: 176, viewport })).toBe("written");
    expect(pool.update("k", el, { x: 10, y: 177, viewport })).toBe("culled");
    expect(pool.update("k", el, { x: 10, y: -96, viewport })).toBe("written");
    expect(pool.update("k", el, { x: 10, y: -97, viewport })).toBe("culled");
    // Advance one axis at a time on fresh keys to hit each side comparison.
    for (const placement of [
      { x: 197, y: 10 },
      { x: -97, y: 10 },
      { x: 10, y: 177 },
      { x: 10, y: -97 },
    ]) {
      const fresh = trackedNode().node;
      expect(
        pool.update(`side:${JSON.stringify(placement)}`, fresh, { ...placement, viewport })
      ).toBe("culled");
    }
    // margin 0 must stay zero (nullish coalescing, not truthiness).
    const zeroMargin = { width: 100, height: 80, margin: 0 };
    expect(pool.update("zero", el, { x: 100, y: 80, viewport: zeroMargin })).toBe("written");
    expect(pool.update("zero", el, { x: 100.01, y: 80, viewport: zeroMargin })).toBe("culled");
    expect(pool.update("zero", el, { x: 0, y: 0, viewport: zeroMargin })).toBe("written");
    expect(pool.update("zero", el, { x: -0.01, y: 0, viewport: zeroMargin })).toBe("culled");
    // No viewport means no culling at any coordinate.
    expect(pool.update("inf", el, { x: 1e9, y: -1e9 })).toBe("written");
  });

  test("display ownership and cull state are restored exactly once with no redundant writes", () => {
    const pool = new OverlayTransformPool();
    const viewport = { width: 100, height: 100 };
    const preHidden = trackedNode("", "none");
    // Already display:none before first offscreen → cull without a display write.
    expect(pool.update("pre", preHidden.node, { x: 500, y: 500, viewport })).toBe("culled");
    expect(preHidden.state.displayWrites).toBe(0);
    expect(pool.lastResult("pre")).toBe("culled");
    expect(pool.metrics().culls).toBe(1);
    expect(pool.update("pre", preHidden.node, { x: 500, y: 500, viewport })).toBe("unchanged");
    expect(pool.metrics().culls).toBe(1);
    expect(pool.lastResult("pre")).toBe("unchanged");
    // Re-enter restores display exactly once even if it was swapped externally.
    preHidden.state.display = "";
    preHidden.state.display = "";
    pool.update("pre", preHidden.node, { x: 20, y: 20, viewport });
    expect(preHidden.state.displayWrites).toBe(0);
    // A fresh visible element that initially carries display:none is not
    // touched until the pool owns a cull; then it is restored to "".
    const hiddenVisible = trackedNode("", "none");
    expect(pool.update("hv", hiddenVisible.node, { x: 20, y: 20, viewport })).toBe("written");
    expect(hiddenVisible.state.display).toBe("none");
    expect(hiddenVisible.state.displayWrites).toBe(0);
    expect(pool.update("hv", hiddenVisible.node, { x: 900, y: 900, viewport })).toBe("culled");
    expect(hiddenVisible.state.displayWrites).toBe(0);
    expect(pool.update("hv", hiddenVisible.node, { x: 20, y: 20, viewport })).toBe("written");
    expect(hiddenVisible.state.display).toBe("");
    expect(hiddenVisible.state.displayWrites).toBe(1);
    expect(pool.metrics().displayWrites).toBe(1);
    // Same coordinates after re-entry are recomputed once then stable.
    expect(pool.update("pre", preHidden.node, { x: 20, y: 20, viewport })).toBe("unchanged");
    // Cull then re-enter at the previous visible coordinate still rewrites once.
    expect(pool.update("pre", preHidden.node, { x: 900, y: 900, viewport })).toBe("culled");
    expect(pool.update("pre", preHidden.node, { x: 20, y: 20, viewport })).toBe("written");
  });

  test("NaN coordinates are cached equivalently; bind/direct methods keep counters exact", () => {
    const pool = new OverlayTransformPool();
    const a = trackedNode().node;
    expect(pool.lastResult("missing")).toBeNull();
    expect(pool.bind("a", a)).toBe(true);
    expect(pool.bind("a", a)).toBe(false);
    expect(pool.metrics()).toMatchObject({ entries: 1, allocations: 1, rebinds: 0 });
    expect(pool.lastResult("a")).toBe("unchanged");
    // NaN === NaN is treated as unchanged after the first write.
    expect(pool.update("a", a, { x: Number.NaN, y: Number.NaN })).toBe("written");
    expect(a.style.translate).toBe("NaNpx NaNpx");
    expect(pool.update("a", a, { x: Number.NaN, y: Number.NaN })).toBe("unchanged");
    // Mixed NaN/numeric remains a change.
    expect(pool.update("a", a, { x: 1, y: Number.NaN })).toBe("written");
    expect(pool.update("a", a, { x: 1, y: Number.NaN })).toBe("unchanged");
    // Swap node without pre-binding: update rebinds once and rewrites.
    const b = trackedNode("", "").node;
    expect(pool.update("a", b, { x: 1, y: Number.NaN })).toBe("written");
    expect(pool.metrics().rebinds).toBe(1);
    expect(pool.metrics().allocations).toBe(1);
    // Explicit bind of replacement resets cache without writing to style.
    const c = trackedNode("", "").node;
    expect(pool.bind("a", c)).toBe(true);
    expect(pool.bind("a", c)).toBe(false);
    expect(pool.metrics().rebinds).toBe(2);
    expect(pool.metrics().transformWrites).toBe(3);
    expect(pool.metrics().unchanged).toBe(2);
    expect(pool.metrics().updates).toBe(5);
    // Binding a fresh key returns true and creates exactly one slot.
    expect(pool.bind("fresh", trackedNode().node)).toBe(true);
    expect(pool.metrics().entries).toBe(2);
    expect(pool.metrics().allocations).toBe(2);
    pool.remove("missing");
    expect(pool.metrics().entries).toBe(2);
    pool.remove("a");
    expect(pool.lastResult("a")).toBeNull();
    expect(pool.bind("plaque:pod1", trackedNode().node)).toBe(true);
    expect(pool.bind("plaque:pod2", trackedNode().node)).toBe(true);
    expect(pool.bind("tag:u1", trackedNode().node)).toBe(true);
    pool.removeByPrefix("plaque:");
    expect(pool.has("plaque:pod1")).toBe(false);
    expect(pool.has("plaque:pod2")).toBe(false);
    expect(pool.has("tag:u1")).toBe(true);
    pool.clear();
    expect(pool.metrics().entries).toBe(0);
    expect(pool.has("fresh")).toBe(false);
  });
});
