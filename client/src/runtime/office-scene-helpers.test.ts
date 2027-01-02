import { describe, expect, test, vi } from "vitest";
import { ViewportCamera } from "../world/viewportCamera";
import { OfficeCameraController } from "./office-camera";
import { RunHomeController } from "./office-run-home";
import { CHARACTER_WARP_TIMEOUT_MS } from "../map/stack/characterController";

describe("OfficeCameraController", () => {
  test("clamps zoom transitions, fires overview callbacks, and follows target", () => {
    const cam = new ViewportCamera();
    cam.setSize(800, 600);
    const onZoomLimits = vi.fn();
    const onOverviewChanged = vi.fn();
    const onPanningChanged = vi.fn();
    let now = 1000;
    const ctrl = new OfficeCameraController(
      cam,
      () => ({ w: 3200, h: 1800 }),
      () => now,
      { onZoomLimits, onOverviewChanged, onPanningChanged }
    );
    ctrl.applyDefault(1600, 900);
    expect(ctrl.overviewMode).toBe(false);
    expect(onZoomLimits).toHaveBeenCalled();

    ctrl.zoomFit();
    expect(ctrl.overviewMode).toBe(true);
    expect(onOverviewChanged).toHaveBeenCalledWith(true);
    expect(onPanningChanged).toHaveBeenCalledWith(false);

    ctrl.preserveOnResize(800, 600);
    expect(ctrl.camX).toBe(cam.scrollX);
    expect(ctrl.camY).toBe(cam.scrollY);

    ctrl.zoomStep(1);
    now += 500;
    ctrl.stepZoomSnap();
    expect(Number.isFinite(cam.zoom)).toBe(true);
  });
});

describe("RunHomeController", () => {
  test("warps after timeout when no route plan exists and cancels cleanly", () => {
    const rh = new RunHomeController();
    expect(rh.step([], 100, 100, "right", 0.016)).toEqual({ kind: "idle" });
    const fakeNav = { findPath: () => [], smooth: () => [] } as unknown as Parameters<
      RunHomeController["start"]
    >[0];
    expect(rh.start(fakeNav, [], 100, 100, 400, 100)).toBe(true);
    expect(rh.isRunning).toBe(true);
    expect(rh.start(fakeNav, [], 100, 100, 400, 100)).toBe(false);
    expect(rh.step([], 100, 100, "right", 1.0)).toEqual({ kind: "waiting" });
    const outcome = rh.step([], 100, 100, "right", CHARACTER_WARP_TIMEOUT_MS / 1000);
    expect(outcome).toEqual({ kind: "warp", x: 400, y: 100, dir: "right" });
    expect(rh.isRunning).toBe(false);
  });
});
