import { describe, expect, test, vi } from "vitest";
import { type HoverPickLike, HoverPickScheduler, type HoverRequest } from "./hoverPick";

interface Picked extends HoverPickLike {
  kind: string;
  id: string;
  name: string;
}

function setup(pickFn?: (wx: number, wy: number) => Picked | null) {
  const scheduled: Array<{ handle: number; cb: () => void }> = [];
  const cancelled: number[] = [];
  let nextHandle = 1;
  let pickCalls = 0;
  const publishes: Array<{ pick: Picked; request: HoverRequest }> = [];
  const clears: number[] = [];
  const scheduler = new HoverPickScheduler<Picked>({
    pick: (wx, wy) => {
      pickCalls++;
      return pickFn ? pickFn(wx, wy) : { kind: "prop", id: "desk_1", name: "a desk" };
    },
    publish: (pick, request) => publishes.push({ pick, request }),
    clear: () => clears.push(1),
    clamp: (x, y) => ({ left: Math.min(x, 100), top: Math.min(y, 100) }),
    schedule: (cb) => {
      const handle = nextHandle++;
      scheduled.push({ handle, cb });
      return handle;
    },
    cancel: (handle) => cancelled.push(handle),
  });
  return {
    scheduler,
    scheduled,
    cancelled,
    publishes,
    clears,
    pickCalls: () => pickCalls,
  };
}

function tick(h: ReturnType<typeof setup>): void {
  const entry = h.scheduled[h.scheduled.length - 1];
  if (!entry) throw new Error("no scheduled hover frame");
  h.scheduled.pop();
  entry.cb();
}

describe("HoverPickScheduler (rAF throttle + pick/publish cache)", () => {
  test("coalesces multiple pointer moves into one frame/pick/publish (latest wins)", () => {
    const h = setup();
    h.scheduler.request({ wx: 10.2, wy: 20.2, clientX: 110, clientY: 120 });
    h.scheduler.request({ wx: 10.8, wy: 20.9, clientX: 115, clientY: 121 + 80 });
    h.scheduler.request({ wx: 44.1, wy: 55.2, clientX: 160, clientY: 140 });
    expect(h.scheduled.length).toBe(1);
    expect(h.scheduler.metrics().requests).toBe(3);
    tick(h);
    expect(h.scheduled.length).toBe(0);
    expect(h.pickCalls()).toBe(1);
    expect(h.publishes.length).toBe(1);
    expect(h.publishes[0]!.request).toMatchObject({ clientX: 100, clientY: 100 });
    expect(h.publishes[0]!.pick).toEqual({ kind: "prop", id: "desk_1", name: "a desk" });
    expect(h.scheduler.metrics()).toMatchObject({
      requests: 3,
      frames: 1,
      picks: 1,
      publishes: 1,
    });
  });

  test("same map pixel reuses the cached pick; same clamped tooltip skips re-publish", () => {
    const h = setup();
    h.scheduler.request({ wx: 120.2, wy: 140.2, clientX: 40, clientY: 50 });
    tick(h);
    expect(h.pickCalls()).toBe(1);
    expect(h.publishes.length).toBe(1);
    // A later frame within the same map pixel and identical clamped origin:
    // zero pick calls and zero publish writes.
    h.scheduler.request({ wx: 120.6, wy: 140.9, clientX: 40, clientY: 50 });
    tick(h);
    expect(h.pickCalls()).toBe(1);
    expect(h.publishes.length).toBe(1);
    expect(h.scheduler.metrics().cacheHits).toBe(1);
    expect(h.scheduler.metrics().skippedPublishes).toBe(1);
    // Same pixel but new tooltip position (clamped) republishes cached pick.
    h.scheduler.request({ wx: 120.6, wy: 140.9, clientX: 20, clientY: 50 });
    tick(h);
    expect(h.pickCalls()).toBe(1);
    expect(h.publishes.length).toBe(2);
    // New map pixel performs a fresh pick.
    h.scheduler.request({ wx: 121.1, wy: 140.9, clientX: 20, clientY: 50 });
    tick(h);
    expect(h.pickCalls()).toBe(2);
    // Fresh pick on a new pixel with the same pick identity + identical
    // clamped tooltip origin still skips the redundant publish.
    expect(h.publishes.length).toBe(2);
    expect(h.scheduler.metrics().skippedPublishes).toBe(2);
  });

  test("null picks, leave/cancel and hide clear a shown tooltip exactly once", () => {
    const h = setup((wx) => (Math.floor(wx) > 50 ? null : { kind: "prop", id: "id", name: "n" }));
    h.scheduler.request({ wx: 10, wy: 10, clientX: 10, clientY: 10 });
    tick(h);
    expect(h.publishes.length).toBe(1);
    expect(h.clears.length).toBe(0);
    // Moving to a null-pick pixel clears once; repeated null stays clear.
    h.scheduler.request({ wx: 60, wy: 10, clientX: 10, clientY: 10 });
    tick(h);
    expect(h.clears.length).toBe(1);
    h.scheduler.request({ wx: 61, wy: 10, clientX: 10, clientY: 10 });
    tick(h);
    expect(h.clears.length).toBe(1);

    h.scheduler.request({ wx: 10, wy: 10, clientX: 10, clientY: 10 });
    tick(h);
    expect(h.publishes.length).toBe(2);
    // Cancel pending scheduled frame + clear shown tooltip.
    h.scheduler.request({ wx: 12, wy: 10, clientX: 10, clientY: 10 });
    expect(h.scheduled.length).toBe(1);
    const pendingHandle = h.scheduled[0]!.handle;
    h.scheduler.cancel();
    expect(h.cancelled).toEqual([pendingHandle]);
    expect(h.clears.length).toBe(2);
    h.scheduler.cancel();
    expect(h.clears.length).toBe(2);

    h.scheduler.request({ wx: 10, wy: 10, clientX: 10, clientY: 10 });
    tick(h);
    h.scheduler.hide();
    expect(h.clears.length).toBe(3);
    h.scheduler.hide();
    expect(h.clears.length).toBe(3);
  });

  test("stepping a 60 fps pointer stream touches the DOM only on real changes", () => {
    const h = setup((wx) => ({
      kind: "avatar",
      id: String(Math.floor(wx / 20)),
      name: `Avatar ${Math.floor(wx / 20)}`,
    }));
    let publishes = 0;
    let clears = 0;
    for (let frame = 0; frame < 120; frame++) {
      h.scheduler.request({ wx: frame * 0.4, wy: 30, clientX: frame, clientY: 40 });
      tick(h);
    }
    publishes = h.publishes.length;
    clears = h.clears.length;
    expect(clears).toBe(0);
    expect(publishes).toBeLessThan(120);
    expect(h.pickCalls()).toBeLessThanOrEqual(publishes);
    expect(h.scheduler.metrics().cacheHits).toBeGreaterThan(0);
  });
});

describe("HoverPickScheduler additional frame/identity invariants", () => {
  test("null pick caches per map pixel; cancel/hide metrics are exact", () => {
    const h = setup(() => null);
    h.scheduler.request({ wx: 10.9, wy: 10.2, clientX: 5, clientY: 6 });
    tick(h);
    h.scheduler.request({ wx: 10.1, wy: 10.8, clientX: 7, clientY: 8 });
    tick(h);
    expect(h.pickCalls()).toBe(1);
    expect(h.scheduler.metrics()).toEqual({
      requests: 2,
      frames: 2,
      picks: 1,
      cacheHits: 1,
      publishes: 0,
      clears: 0,
      skippedPublishes: 0,
    });
    h.scheduler.flush();
    expect(h.scheduler.metrics().frames).toBe(2);
    h.scheduler.cancel();
    expect(h.cancelled).toEqual([]);
  });

  test("pick identity (kind/id/name) changes republish; hide forces reseed", () => {
    const picks: HoverPickLike[] = [
      {},
      {},
      { kind: "prop" },
      { kind: "prop", id: "a" },
      { kind: "prop", id: "a", name: "Desk" },
      { kind: "prop", id: "a", name: "Chair" },
      { kind: "prop", id: "b", name: "Chair" },
      { kind: "avatar", id: "b", name: "Chair" },
    ];
    let index = 0;
    const publishes: Array<{ pick: HoverPickLike; request: HoverRequest }> = [];
    const callbacks: Array<() => void> = [];
    let handle = 0;
    const scheduler = new HoverPickScheduler<HoverPickLike>({
      pick: () => picks[Math.min(index++, picks.length - 1)]!,
      publish: (pick, request) => publishes.push({ pick, request }),
      clear: () => {},
      schedule: (cb) => {
        callbacks.push(cb);
        return ++handle;
      },
      cancel: () => {},
    });
    let step = 0;
    const nextFrame = (point: HoverRequest) => {
      scheduler.request({ ...point, wx: 1.5 + step++, wy: 1.5 });
      callbacks.shift()!();
    };
    const request: HoverRequest = { wx: 0, wy: 0, clientX: 3, clientY: 4 };
    nextFrame(request);
    expect(publishes.length).toBe(1);
    expect(publishes[0]!.pick).toEqual({});
    expect(publishes[0]!.request).toMatchObject({ clientX: 3, clientY: 4 });
    // A fresh pixel yielding the same empty identity reuses the published
    // key at the same clamped origin and skips a duplicate publish.
    nextFrame(request);
    expect(publishes.length).toBe(1);
    for (let change = 2; change < picks.length; change++) {
      nextFrame(request);
      expect(publishes.length).toBe(change);
      expect(publishes.at(-1)!.pick).toEqual(picks[change]);
    }
    expect(scheduler.metrics().skippedPublishes).toBeGreaterThanOrEqual(1);
    // Same identity+position after hide republishes.
    scheduler.hide();
    nextFrame(request);
    expect(publishes.length).toBe(picks.length);
  });

  test("default clamp/schedule/cancel paths work without injected watchers", () => {
    vi.useFakeTimers();
    try {
      const publishes: Array<{ pick: HoverPickLike; request: HoverRequest }> = [];
      const clears: number[] = [];
      const scheduler = new HoverPickScheduler<HoverPickLike>({
        pick: () => ({ kind: "prop", id: "x", name: "X" }),
        publish: (pick, request) => publishes.push({ pick, request }),
        clear: () => clears.push(1),
      });
      scheduler.request({ wx: 2, wy: 3, clientX: 25.5, clientY: 44.25 });
      vi.advanceTimersByTime(16);
      expect(publishes.length).toBe(1);
      expect(publishes[0]!.request).toMatchObject({ clientX: 25.5, clientY: 44.25 });
      scheduler.request({ wx: 2, wy: 3, clientX: 25.5, clientY: 44.25 });
      scheduler.cancel();
      vi.advanceTimersByTime(16);
      expect(publishes.length).toBe(1);
      expect(clears.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    const callbacks: FrameRequestCallback[] = [];
    const cancelled: number[] = [];
    const oldRaf = globalThis.requestAnimationFrame;
    const oldCancel = globalThis.cancelAnimationFrame;
    try {
      let next = 40;
      globalThis.requestAnimationFrame = (cb) => {
        callbacks.push(cb);
        return ++next;
      };
      globalThis.cancelAnimationFrame = (h) => cancelled.push(h);
      let cleared = 0;
      const scheduler = new HoverPickScheduler<HoverPickLike>({
        pick: () => ({ kind: "prop", id: "x" }),
        publish: () => {},
        clear: () => cleared++,
      });
      scheduler.request({ wx: 0, wy: 0, clientX: 0, clientY: 0 });
      expect(callbacks.length).toBe(1);
      scheduler.cancel();
      expect(cancelled.length).toBe(1);
      scheduler.request({ wx: 0, wy: 0, clientX: 0, clientY: 0 });
      expect(callbacks.length).toBe(2);
      callbacks[1]!(0);
      expect(cleared).toBe(0);
      scheduler.request({ wx: 0, wy: 0, clientX: 0, clientY: 0 });
      callbacks[2]!(0);
      scheduler.hide();
      expect(cleared).toBe(1);
    } finally {
      globalThis.requestAnimationFrame = oldRaf;
      globalThis.cancelAnimationFrame = oldCancel;
    }
  });
});
