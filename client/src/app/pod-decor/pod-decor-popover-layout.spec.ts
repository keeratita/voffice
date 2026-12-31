import { describe, expect, it } from "vitest";
import { computePopoverLayout } from "./pod-decor-popover-layout";

const VIEWPORT = { width: 1280, height: 800 };
const POPOVER = { popoverWidth: 304, popoverHeight: 300, viewport: VIEWPORT, railWidth: 364 };

describe("computePopoverLayout", () => {
  it("anchors beside the selection without covering it or the folio rail", () => {
    const anchor = { left: 200, top: 220, width: 70, height: 90 };
    const layout = computePopoverLayout({ anchor, ...POPOVER });
    expect(layout.mode).toBe("anchored");
    if (layout.mode !== "anchored") return;
    expect(layout.notchSide).toBe("left");
    expect(layout.left).toBeGreaterThanOrEqual(anchor.left + anchor.width);
    expect(layout.left + POPOVER.popoverWidth).toBeLessThanOrEqual(VIEWPORT.width - 364 - 12);
    expect(layout.top + POPOVER.popoverHeight).toBeLessThanOrEqual(VIEWPORT.height - 12);
  });

  it("flips to the other side near the rail and screen edges", () => {
    const nearRail = { left: 690, top: 260, width: 90, height: 80 };
    const flipped = computePopoverLayout({ anchor: nearRail, ...POPOVER });
    expect(flipped.mode).toBe("anchored");
    if (flipped.mode !== "anchored") return;
    expect(flipped.notchSide).toBe("right");
    expect(flipped.left + POPOVER.popoverWidth).toBeLessThanOrEqual(nearRail.left);

    const nearTop = { left: 500, top: 4, width: 70, height: 50 };
    const below = computePopoverLayout({ anchor: nearTop, ...POPOVER });
    expect(below.mode).toBe("anchored");
    if (below.mode !== "anchored") return;
    expect(below.notchSide).not.toBe("none");
    expect(below.top).toBeGreaterThanOrEqual(nearTop.top + nearTop.height);
  });

  it("returns a pinned edit affordance at the nearest edge when the selection is offscreen", () => {
    const offLeft = computePopoverLayout({
      anchor: { left: -180, top: 240, width: 60, height: 80 },
      ...POPOVER,
    });
    expect(offLeft).toEqual({ mode: "pinned", edge: "left", left: 12, top: expect.any(Number) });

    const offBottom = computePopoverLayout({
      anchor: { left: 480, top: 840, width: 60, height: 80 },
      ...POPOVER,
    });
    expect(offBottom.mode).toBe("pinned");
    if (offBottom.mode !== "pinned") return;
    expect(offBottom.edge).toBe("bottom");
    expect(offBottom.top).toBeGreaterThan(700);
  });

  it("docks hidden defaults beside the folio rail when there is no visual anchor", () => {
    const layout = computePopoverLayout({
      anchor: null,
      popoverWidth: 304,
      popoverHeight: 240,
      viewport: VIEWPORT,
      railWidth: 364,
    });
    expect(layout.mode).toBe("anchored");
    if (layout.mode !== "anchored") return;
    expect(layout.notchSide).toBe("right");
    expect(layout.left + 304).toBeLessThanOrEqual(VIEWPORT.width - 364 - 12);
    expect(layout.top).toBeGreaterThan(12);
  });
});
