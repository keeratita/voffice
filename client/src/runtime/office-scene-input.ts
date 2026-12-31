// Scene pointer, pinch, pan, wheel and keyboard input wiring extracted from
// `office-scene.ts` so the host scene stays comfortably under the 2,200-line
// module-size ratchet.

import { isTyping } from "../dom";
import { zoomFloor, ZOOM_MAX } from "../zoom";
import { CanvasInput, type CanvasPointerEvent } from "./canvas-input";
import type { ViewportCamera } from "../world/viewportCamera";

export interface SceneInputCallbacks {
  getCanvas(): HTMLCanvasElement | null;
  getCam(): ViewportCamera;
  getCamPos(): { x: number; y: number };
  isOverviewMode(): boolean;
  fitScale(): number;
  setFollowing(following: boolean): void;
  setZoomSettle(atMs: number): void;
  now(): number;
  onInteract(): void;
  onZoomKey(dir: 1 | -1): void;
  onZoomAt(factor: number, px: number, py: number, follow: boolean): void;
  onWheelZoom(factor: number, px: number, py: number): void;
  onDragStart?(wx: number, wy: number, p: CanvasPointerEvent): boolean;
  onDragMove?(wx: number, wy: number, p: CanvasPointerEvent): boolean;
  onDragEnd?(wx: number, wy: number, p: CanvasPointerEvent): boolean;
  onDragCancel?(): void;
  onWorldClick(wx: number, wy: number, p: CanvasPointerEvent): void;
  onHover(p: CanvasPointerEvent): void;
  onClearHover(): void;
  onResize(newWidth: number, newHeight: number): void;
  screenToWorld(sx: number, sy: number): { x: number; y: number };
}

export interface SceneInputController {
  readonly input: CanvasInput;
  panTarget: { x: number; y: number } | null;
  panning: boolean;
  pinching: boolean;
  clearGesture(): void;
  destroy(): void;
}

export function createSceneInput(
  parentEl: HTMLElement,
  canvas: HTMLCanvasElement,
  cb: SceneInputCallbacks
): SceneInputController {
  let panLast: { x: number; y: number } | null = null;
  let pointerDown: { x: number; y: number; button: number } | null = null;
  let draggingEntity = false;
  let pinchStartDist = 1;
  let pinchStartZoom = 1;
  let suppressTapUntil = 0;

  const ctrl: SceneInputController = {
    input: undefined as unknown as CanvasInput,
    panTarget: null,
    panning: false,
    pinching: false,
    clearGesture() {
      panLast = null;
      pointerDown = null;
      if (draggingEntity) {
        draggingEntity = false;
        cb.onDragCancel?.();
      }
      ctrl.panning = false;
      cb.getCanvas()?.classList.remove("panning");
      cb.onClearHover();
    },
    destroy() {
      ctrl.input.destroy();
    },
  };

  const finishPinch = (): void => {
    ctrl.pinching = false;
    suppressTapUntil = performance.now() + 350;
    cb.getCanvas()?.classList.remove("pinching");
    ctrl.panTarget = null;
    ctrl.clearGesture();
    // Settle the pinch's free zoom on the nearest overview/fit/integer stop.
    cb.setZoomSettle(cb.now());
  };

  const onTouchStart = (event: TouchEvent): void => {
    if (event.touches.length < 2 || isTyping()) return;
    if (ctrl.pinching) return;
    const a = event.touches[0];
    const b = event.touches[1];
    if (!a || !b) return;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (dist < 1) return;
    event.preventDefault();
    if (draggingEntity) {
      draggingEntity = false;
      cb.onDragCancel?.();
    }
    ctrl.pinching = true;
    pinchStartDist = dist;
    pinchStartZoom = cb.getCam().zoom;
    cb.setZoomSettle(0);
    ctrl.panTarget = null;
    ctrl.clearGesture();
    cb.getCanvas()?.classList.add("pinching");
  };

  const onTouchMove = (event: TouchEvent): void => {
    if (!ctrl.pinching || event.touches.length < 2) return;
    event.preventDefault();
    const a = event.touches[0];
    const b = event.touches[1];
    const targetCanvas = cb.getCanvas();
    if (!a || !b || !targetCanvas) return;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (dist < 1) return;
    const rect = targetCanvas.getBoundingClientRect();
    const cam = cb.getCam();
    const midX = (a.clientX + b.clientX) / 2;
    const midY = (a.clientY + b.clientY) / 2;
    const px = ((midX - rect.left) * cam.width) / rect.width;
    const py = ((midY - rect.top) * cam.height) / rect.height;
    const target = Math.max(
      zoomFloor(cb.fitScale()),
      Math.min(ZOOM_MAX, pinchStartZoom * (dist / pinchStartDist))
    );
    const current = cam.zoom;
    if (Math.abs(target - current) > 0.0005) {
      cb.onZoomAt(target / current, px, py, false);
    }
  };

  const onTouchEnd = (event: TouchEvent): void => {
    if (!ctrl.pinching) return;
    // Keep tracking while one finger of a two-finger pinch lifts; finish once
    // all touches are gone, then let the wheel-style snap settle to the ladder.
    if (event.touches.length >= 2) return;
    if (event.touches.length === 0) event.preventDefault();
    if (event.touches.length > 0) return;
    finishPinch();
  };

  const input = new CanvasInput(parentEl, canvas, {
    getCanvasSize: () => {
      const cam = cb.getCam();
      return { width: cam.width, height: cam.height };
    },
    onZoomKey: cb.onZoomKey,
    onPointerDown: (p) => {
      if (ctrl.pinching) return;
      cb.onInteract();
      input.capturePointer(p.pointerId);
      if (p.button === 0 && !cb.isOverviewMode() && !isTyping() && cb.onDragStart) {
        const w = cb.screenToWorld(p.x, p.y);
        if (cb.onDragStart(w.x, w.y, p)) {
          draggingEntity = true;
          panLast = null;
          pointerDown = null;
          ctrl.panning = false;
          cb.onClearHover();
          return;
        }
      }
      panLast = { x: p.x, y: p.y };
      ctrl.panning = false;
      pointerDown = { x: p.x, y: p.y, button: p.button };
    },
    onPointerMove: (p) => {
      if (ctrl.pinching) {
        cb.onClearHover();
        return;
      }
      if (draggingEntity) {
        const w = cb.screenToWorld(p.x, p.y);
        cb.onDragMove?.(w.x, w.y, p);
        return;
      }
      if (!p.isDown || !panLast) {
        if (cb.isOverviewMode()) cb.onClearHover();
        else cb.onHover(p);
        return;
      }
      const dx = p.x - panLast.x;
      const dy = p.y - panLast.y;
      if (!ctrl.panning) {
        if (Math.hypot(dx, dy) < 4) return;
        ctrl.panning = true;
        cb.setFollowing(false); // manual peek — camera waits until you walk
        ctrl.panTarget = null;
        panLast = { x: p.x, y: p.y };
        cb.onClearHover();
        cb.getCanvas()?.classList.add("panning");
        return;
      }
      if (!ctrl.panTarget) {
        const pos = cb.getCamPos();
        ctrl.panTarget = { x: pos.x, y: pos.y };
      }
      panLast = { x: p.x, y: p.y };
      const zoom = cb.getCam().zoom;
      ctrl.panTarget.x -= dx / zoom;
      ctrl.panTarget.y -= dy / zoom;
    },
    onPointerUp: (p) => {
      if (draggingEntity) {
        draggingEntity = false;
        const w = cb.screenToWorld(p.x, p.y);
        cb.onDragEnd?.(w.x, w.y, p);
        return;
      }
      const wasPanning = ctrl.panning;
      const down = pointerDown;
      panLast = null;
      ctrl.panning = false;
      pointerDown = null;
      cb.getCanvas()?.classList.remove("panning");
      // A pinch owns the gesture: ignore the synthetic tap both fingers would
      // otherwise produce on release.
      if (ctrl.pinching || performance.now() < suppressTapUntil) return;
      if (!wasPanning && down && down.button === 0 && !cb.isOverviewMode() && !isTyping()) {
        const w = cb.screenToWorld(down.x, down.y);
        cb.onWorldClick(w.x, w.y, p);
      }
    },
    onPointerCancel: () => ctrl.clearGesture(),
    onPointerLeave: () => cb.onClearHover(),
    onWheel: (p, deltaY) => {
      if (isTyping()) return;
      cb.onWheelZoom(Math.exp(-deltaY * 0.0018), p.x, p.y);
    },
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onResize: cb.onResize,
  });

  (ctrl as { input: CanvasInput }).input = input;
  return ctrl;
}
