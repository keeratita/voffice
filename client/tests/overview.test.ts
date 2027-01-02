// Overview circle colors (overview.ts) — the a11y contract for the
// zoomed-out avatar circles: every pickable hue must get a text/background
// pair at ≥ 4.5:1 (13px bold is not large text). Mirrors the pinned
// contrast pairs in colors.test.ts.

import { describe, expect, test } from "vitest";
import { avatarInitials, circleColors, OverviewLayer } from "../src/overview";
import {
  drawConversationHaloOverlay,
  drawLinkTreeOverlay,
  makeConversationHaloCache,
  makeLinkTreeCache,
  minimumSpanningEdges,
} from "../src/runtime/office-scene-overlays";
import { ClientState, type Participant } from "../src/state";
import type { Region } from "../src/map";
import { contrastRatio, hslToHex } from "../src/colors";

describe("overview circle colors", () => {
  test("every pickable hue gets a text/background pair at ≥ 4.5:1", () => {
    // the customizer's hue slider is 0..360 → hsl(h,55%,45%)
    for (let h = 0; h <= 360; h += 5) {
      const hueHex = hslToHex(`hsl(${h},55%,45%)`);
      const { color, bg } = circleColors(hueHex);
      expect(contrastRatio(color, bg), `hue ${h} (${hueHex})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("overview avatar initials", () => {
  test("shows the first two characters uppercased (Root → RO)", () => {
    expect(avatarInitials("Root")).toBe("RO");
    expect(avatarInitials("  root")).toBe("RO");
    expect(avatarInitials("Ada Lovelace")).toBe("AD");
    expect(avatarInitials("x")).toBe("X");
    expect(avatarInitials("éclair")).toBe("ÉC");
    expect(avatarInitials("ßandra")).toBe("SS");
    expect(avatarInitials("😀sam")).toBe("😀S");
    expect(avatarInitials("   ")).toBe("?");
    expect(avatarInitials("")).toBe("?");
  });
});

describe("overview link-tree edges", () => {
  test("connects nearest open-floor neighbours into a spanning tree", () => {
    expect(minimumSpanningEdges([])).toEqual([]);
    expect(minimumSpanningEdges([{ x: 0, y: 0 }])).toEqual([]);
    expect(
      minimumSpanningEdges([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 40, y: 0 },
      ])
    ).toEqual([
      [0, 0, 10, 0],
      [10, 0, 40, 0],
    ]);
    const square = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ];
    const edges = minimumSpanningEdges(square);
    expect(edges.length).toBe(3);
    // Every vertex is reached from the seed at (0,0) (growth order is
    // from already-connected to newly connected).
    const reachable = new Set<string>(["0,0"]);
    for (const [x1, y1, x2, y2] of edges) {
      expect(reachable.has(`${x1},${y1}`)).toBe(true);
      reachable.add(`${x2},${y2}`);
    }
    expect(reachable.size).toBe(4);
  });

  test("self link-tree node uses local meX/meY, not the stale participant row", () => {
    const state = new ClientState();
    state.meId = "me";
    state.meX = 800;
    state.meY = 800;
    state.addParticipant({
      id: "me", name: "Alex", hue: "h", style: "s", x: 100, y: 100,
      dir: "right", run: false, mic: false, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.addParticipant({
      id: "peer", name: "Maya", hue: "h", style: "s", x: 900, y: 800,
      dir: "left", run: false, mic: true, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.scopeOf.get("me")!.add("peer");
    const drawn: number[][] = [];
    const graphics = {
      clear: () => {},
      lineStyle: () => {},
      lineBetween: (...args: number[]) => drawn.push(args),
    } as unknown as Parameters<typeof drawLinkTreeOverlay>[0];
    const cache = makeLinkTreeCache();
    drawLinkTreeOverlay(graphics, state, [], 0, cache, true);
    expect(cache.edges).toEqual([[800, 800, 900, 800]]);
    expect(drawn.length).toBeGreaterThan(0);
    // Second steady frame reuses the cached edge array instead of rebuilding.
    const edgeArr = cache.edges;
    drawLinkTreeOverlay(graphics, state, [], 1, cache, true);
    expect(cache.edges).toBe(edgeArr);
  });

  test("Gather-style conversation floor halo wraps nearby peers in one pill and links distant clusters", () => {
    const state = new ClientState();
    state.meId = "me";
    state.meX = 200;
    state.meY = 300;
    state.addParticipant({
      id: "me", name: "Alex", hue: "h", style: "s", x: 200, y: 300,
      dir: "right", run: false, mic: false, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.addParticipant({
      id: "near", name: "Maya", hue: "h", style: "s", x: 240, y: 300,
      dir: "left", run: false, mic: true, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    const pills: number[][] = [];
    const lines: number[][] = [];
    const graphics = {
      clear: () => {
        pills.length = 0;
        lines.length = 0;
      },
      lineStyle: () => {},
      lineBetween: (...args: number[]) => lines.push(args),
      haloPill: (...args: number[]) => pills.push(args),
    } as unknown as Parameters<typeof drawConversationHaloOverlay>[0];
    const cache = makeConversationHaloCache();
    const avatars = new Map() as Parameters<typeof drawConversationHaloOverlay>[2];

    // Alone (empty scope) draws no floor halo.
    drawConversationHaloOverlay(graphics, state, avatars, false, 0, cache, true);
    expect(pills).toHaveLength(0);
    expect(lines).toHaveLength(0);

    // Side-by-side peers merge into one rounded-pill halo with zero connector lines.
    state.scopeOf.get("me")!.add("near");
    drawConversationHaloOverlay(graphics, state, avatars, false, 0, cache, true);
    expect(pills).toHaveLength(1);
    expect(lines).toHaveLength(0);
    expect(pills[0]![0]).toBe(175); // 200 - 25
    expect(pills[0]![1]).toBe(280); // 300 - 20
    expect(pills[0]![2]).toBe(90); // (240 - 200) + 50
    expect(pills[0]![3]).toBe(31); // 0 + 31

    // Overview hides the world-space halo cleanly.
    drawConversationHaloOverlay(graphics, state, avatars, true, 0, cache, true);
    expect(pills).toHaveLength(0);

    // Adding a far-away peer forms a second pill linked by a dashed connector.
    state.addParticipant({
      id: "far", name: "Sam", hue: "h", style: "s", x: 520, y: 300,
      dir: "left", run: false, mic: false, share: false,
      scope: new Set(), scopeRegion: null, scopeVersion: 0,
    });
    state.scopeOf.get("me")!.add("far");
    drawConversationHaloOverlay(graphics, state, avatars, false, 0, cache, true);
    expect(pills).toHaveLength(2);
    expect(lines).toHaveLength(1);

    // Steady frame reuses pooled cluster & edge arrays.
    const clustersRef = cache.clusters;
    const edgesRef = cache.edges;
    drawConversationHaloOverlay(graphics, state, avatars, false, 16, cache, true);
    expect(cache.clusters).toBe(clustersRef);
    expect(cache.edges).toBe(edgesRef);
  });
});

describe("OverviewLayer 2026-12-27 share visibility", () => {
  interface FakeEl {
    className: string;
    textContent: string;
    title: string;
    style: Record<string, unknown> & { setProperty(name: string, value: string): void };
    children: FakeEl[];
    offsetWidth: number;
    classSet: Set<string>;
    classList: { toggle(name: string, force?: boolean): void; contains(name: string): boolean };
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    removeAttribute(name: string): void;
    addEventListener(): void;
    appendChild(child: FakeEl): void;
    append(...children: FakeEl[]): void;
    remove(): void;
  }
  function fakeEl(): FakeEl {
    const attrs = new Map<string, string>();
    const classSet = new Set<string>();
    const el: FakeEl = {
      className: "",
      textContent: "",
      title: "",
      style: {
        setProperty(name: string, value: string) {
          (this as Record<string, unknown>)[name] = value;
        },
      },
      children: [],
      offsetWidth: 50,
      classSet,
      classList: {
        toggle(name: string, force?: boolean) {
          const next = force === undefined ? !classSet.has(name) : force;
          if (next) classSet.add(name);
          else classSet.delete(name);
        },
        contains(name: string) {
          return classSet.has(name);
        },
      },
      setAttribute(name: string, value: string) {
        attrs.set(name, value);
        if (name === "class") {
          for (const tok of value.split(/\s+/)) if (tok) classSet.add(tok);
        }
      },
      getAttribute(name: string) {
        return attrs.get(name) ?? null;
      },
      removeAttribute(name: string) {
        attrs.delete(name);
      },
      addEventListener() {},
      appendChild(child: FakeEl) {
        this.children.push(child);
      },
      append(...children: FakeEl[]) {
        this.children.push(...children);
      },
      remove() {},
    };
    return el;
  }

  test("includes muted presenters (p.share) and paints region/avatar share markers", () => {
    const originalDoc = (globalThis as unknown as { document: Document }).document;
    const created: FakeEl[] = [];
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => {
        const el = fakeEl();
        created.push(el);
        return el;
      },
      createElementNS: () => fakeEl(),
    };
    try {
      const region: Region = {
        id: "meeting1",
        name: "Meeting 1",
        kind: "meeting",
        cap: 10,
        x: 0,
        y: 0,
        w: 400,
        h: 400,
        plaque: "Meeting 1",
      };
      const state = new ClientState();
      state.meId = "me";
      state.meX = 900;
      state.meY = 900;
      state.addParticipant({
        id: "me",
        name: "Alex",
        hue: "hsl(210,55%,45%)",
        style: "s",
        x: 900,
        y: 900,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        scope: new Set(),
        scopeRegion: null,
        scopeVersion: 0,
      });
      const sharer: Participant = {
        id: "p1",
        name: "Maya",
        hue: "hsl(30,55%,45%)",
        style: "s",
        x: 100,
        y: 100,
        dir: "right",
        run: false,
        mic: false,
        share: true,
        scope: new Set(),
        scopeRegion: "meeting1",
        scopeVersion: 0,
      };
      state.addParticipant(sharer);
      const containerEl = fakeEl();
      const container = containerEl as unknown as HTMLDivElement;
      const layer = new OverviewLayer(container, {
        state,
        regions: [region],
        worldToScreen: (wx, wy) => ({ x: wx, y: wy }),
        zoom: () => 1,
        onCircleClick: () => {},
        onWheel: () => {},
      });
      layer.update();
      const rootLayer = containerEl.children.find((c) => c.className === "ov-layer") as FakeEl;
      expect(rootLayer).toBeTruthy();

      // The muted-but-sharing presenter is included in the in-call group.
      const badge = rootLayer.children.find(
        (c) => c.className.includes("ov-share-badge") || c.getAttribute("class")?.includes("ov-share-badge")
      );
      expect(badge).toBeTruthy();
      expect(badge?.getAttribute("aria-label")).toBe("Screen share active");
      expect(badge?.title).toBe("Screen share active");
      expect(badge?.style.display).not.toBe("none");

      // Region outline gets the share class; the avatar circle gets brass ring.
      const zoneEls = created.filter((el) => el.className.includes("ov-zone") || el.classSet.has("ov-zone"));
      expect(zoneEls.some((el) => el.classSet.has("sharing") && el.style.display !== "none")).toBe(true);
      const circles = rootLayer.children.filter((c) => c.className === "ov-circle");
      expect(circles).toHaveLength(2);
      const sharing = circles.find((c) => c.classSet.has("sharing"));
      expect(sharing).toBeTruthy();
      expect(sharing?.children.find((c) => c.className === "ov-label")?.textContent).toBe("MA");
      expect(sharing?.getAttribute("aria-label")).toContain("sharing screen");
      expect(sharing?.title).toContain("sharing their screen");

      // Clearing share removes markers and hides the badge/zone outline.
      state.participantById("p1")!.share = false;
      layer.update();
      expect(circles.every((c) => !c.classSet.has("sharing"))).toBe(true);
      expect(badge?.style.display).toBe("none");
      expect(zoneEls.every((el) => !el.classSet.has("sharing"))).toBe(true);
    } finally {
      (globalThis as unknown as { document: Document }).document = originalDoc;
    }
  });
});
