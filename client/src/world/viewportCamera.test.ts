import { describe, expect, test } from "vitest";
import { ViewportCamera } from "./viewportCamera";

describe("ViewportCamera (Phaser BaseCamera parity)", () => {
  test("round-trips worldToScreen and screenToWorld across overview and integer zooms", () => {
    const cam = new ViewportCamera();
    cam.setSize(1281, 721);
    cam.setBounds(0, 0, 3200, 1800);
    for (const zoom of [0.25, 0.4, 0.5, 1, 2, 3, 4]) {
      cam.zoom = zoom;
      cam.centerOn(1234, 876);
      cam.scrollX = cam.clampX(cam.scrollX);
      cam.scrollY = cam.clampY(cam.scrollY);
      const s = cam.worldToScreen(1500, 900);
      const w = cam.screenToWorld(s.x, s.y);
      expect(Math.abs(w.x - 1500)).toBeLessThan(1e-6);
      expect(Math.abs(w.y - 900)).toBeLessThan(1e-6);
    }
  });

  test("floors origin only when roundPixels is true and zoom is integer", () => {
    const cam = new ViewportCamera();
    cam.setSize(1281, 721);
    cam.zoom = 2;
    expect(cam.origin()).toEqual({ ox: 640, oy: 360 });
    cam.zoom = 0.5;
    expect(cam.origin()).toEqual({ ox: 640.5, oy: 360.5 });
    cam.zoom = 2;
    cam.roundPixels = false;
    expect(cam.origin()).toEqual({ ox: 640.5, oy: 360.5 });
  });

  test("clamps scroll cleanly across zoomed-in and ultrawide viewports", () => {
    const cam = new ViewportCamera();
    cam.setSize(1280, 720);
    cam.setBounds(0, 0, 3200, 1800);
    cam.zoom = 1;
    expect(cam.clampX(-50)).toBe(0);
    expect(cam.clampX(5000)).toBe(3200 - 1280);
    expect(cam.clampY(-50)).toBe(0);
    expect(cam.clampY(5000)).toBe(1800 - 720);

    // At 2× zoom, dw = 640, bx = (640 - 1280)/2 = -320, maxX = -320 + 3200 - 640 = 2240.
    cam.zoom = 2;
    expect(cam.clampX(-999)).toBe(-320);
    expect(cam.clampX(9999)).toBe(2240);
    cam.scrollX = -320;
    expect(cam.screenToWorld(0, 0).x).toBeCloseTo(0, 6);
    cam.scrollX = 2240;
    expect(cam.screenToWorld(1280, 0).x).toBeCloseTo(3200, 6);

    // Ultrawide viewport wider than map locks to bx without inverted bounds.
    cam.setSize(3800, 2000);
    cam.zoom = 1;
    expect(cam.clampX(-100)).toBe(0);
    expect(cam.clampX(500)).toBe(0);

    // removeBounds disables clamping for overview mode.
    cam.removeBounds();
    expect(cam.clampX(-1234)).toBe(-1234);
    expect(cam.clampY(9999)).toBe(9999);
  });

  test("applyToContext snaps translation on integer zooms and worldView matches screen corners", () => {
    const cam = new ViewportCamera();
    cam.setSize(1281, 721);
    cam.zoom = 2;
    cam.scrollX = 100.4;
    cam.scrollY = 200.6;
    let captured: number[] = [];
    cam.applyToContext({
      setTransform: (a, b, c, d, e, f) => {
        captured = [a, b, c, d, e, f];
      },
    });
    expect(captured[0]).toBe(2);
    expect(captured[3]).toBe(2);
    expect(Number.isInteger(captured[4])).toBe(true);
    expect(Number.isInteger(captured[5])).toBe(true);

    const view = { left: 0, top: 0, right: 0, bottom: 0 };
    cam.worldView(view);
    const tl = cam.screenToWorld(0, 0);
    const br = cam.screenToWorld(1281, 721);
    expect(view.left).toBeCloseTo(tl.x, 6);
    expect(view.top).toBeCloseTo(tl.y, 6);
    expect(view.right).toBeCloseTo(br.x, 6);
    expect(view.bottom).toBeCloseTo(br.y, 6);
  });
});
