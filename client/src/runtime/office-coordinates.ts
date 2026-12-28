// Pure camera ↔ screen projection helpers extracted from `office-scene.ts`
// so the host scene stays under the 2,200-line ratchet. Mirrors Phaser's
// preRender origin rounding for integer zoomed pixels.

import { clampOverviewScroll } from "../zoom";

export interface CameraProjection {
  zoom: number;
  zoomX: number;
  zoomY: number;
  width: number;
  height: number;
  originX: number;
  originY: number;
  roundPixels: boolean;
  scrollX: number;
  scrollY: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export function cameraOrigin(cam: CameraProjection): { ox: number; oy: number } {
  const round = cam.roundPixels && Number.isInteger(cam.zoomX) && Number.isInteger(cam.zoomY);
  const ox = cam.width * cam.originX;
  const oy = cam.height * cam.originY;
  return { ox: round ? Math.floor(ox) : ox, oy: round ? Math.floor(oy) : oy };
}

export function worldToScreen(
  cam: CameraProjection,
  wx: number,
  wy: number,
  out?: ScreenPoint
): ScreenPoint {
  const { ox, oy } = cameraOrigin(cam);
  const x = (wx - cam.scrollX) * cam.zoom + ox * (1 - cam.zoom);
  const y = (wy - cam.scrollY) * cam.zoom + oy * (1 - cam.zoom);
  if (out) {
    out.x = x;
    out.y = y;
    return out;
  }
  return { x, y };
}

export function screenToWorld(cam: CameraProjection, sx: number, sy: number): ScreenPoint {
  const { ox, oy } = cameraOrigin(cam);
  return {
    x: cam.scrollX + (sx - ox * (1 - cam.zoom)) / cam.zoom,
    y: cam.scrollY + (sy - oy * (1 - cam.zoom)) / cam.zoom,
  };
}

export function clientPointForWorld(
  cam: CameraProjection,
  rect: { left: number; top: number; width: number; height: number },
  scaleWidth: number,
  scaleHeight: number,
  wx: number,
  wy: number
): ScreenPoint {
  const s = worldToScreen(cam, wx, wy);
  return {
    x: rect.left + s.x * (rect.width / scaleWidth),
    y: rect.top + s.y * (rect.height / scaleHeight),
  };
}

export interface SceneCamera extends CameraProjection {
  useBounds: boolean;
  clampX(x: number): number;
  clampY(y: number): number;
}

/** Match BaseCamera.preRender clamping eagerly (scroll setters do not clamp). */
export function clampCameraToMap(
  cam: SceneCamera,
  overview: boolean,
  mapW: number,
  mapH: number
): void {
  if (overview) {
    const clamped = clampOverviewScroll(
      cam.scrollX,
      cam.scrollY,
      cam.width,
      cam.height,
      mapW,
      mapH
    );
    cam.scrollX = clamped.x;
    cam.scrollY = clamped.y;
    return;
  }
  if (!cam.useBounds) return;
  cam.scrollX = cam.clampX(cam.scrollX);
  cam.scrollY = cam.clampY(cam.scrollY);
}
