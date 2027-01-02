// Pod-decor scene integration helpers: input hook typing, inset-aware camera
// framing and screen-space selection projection.

import type { CanvasGraphics } from "./canvas-graphics";
import type { MapDoc, Room, Wall } from "../map/types";
import type { ComposedMap, LayoutFixtures, PixelBuffer, WorldBakedImages } from "../map/stack";
import { ZOOM_MAX } from "../zoom";
import { clonePodDecorDoc } from "../podDecor";
import type { PodDecorDoc } from "../wire";
import {
  drawPodDecorGhostOverlay,
  patchPodDecorRoom,
  replayPodDecorRooms,
} from "./pod-decor-scene";
import type { PodDecorSilhouettePatch } from "./pod-decor-silhouettes";
import type { PodDecorGhostState } from "./pod-decor-ghost-state";

export interface PodDecorInputHooks {
  onPointerDown?(wx: number, wy: number, clientX: number, clientY: number): boolean;
  onMove(wx: number, wy: number, clientX?: number, clientY?: number): boolean;
  onPointerUp?(wx: number, wy: number, clientX: number, clientY: number): boolean;
  onPointerCancel?(): void;
  onClick(wx: number, wy: number): boolean;
  onWorldImagesUpdated?(): void;
  onScreenProjection?(
    left: number,
    top: number,
    width: number,
    height: number,
    viewportLeft: number,
    viewportTop: number,
    viewportWidth: number,
    viewportHeight: number
  ): void;
  onClearScreenProjection?(): void;
}

export interface PodFocusTarget {
  x: number;
  y: number;
  zoom: number;
}

export interface PodScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PodScreenProjection {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportLeft: number;
  viewportTop: number;
  viewportWidth: number;
  viewportHeight: number;
}

export function computePodFocus(
  room: Room,
  camWidth: number,
  camHeight: number,
  fitScale: number,
  insets: { right: number; bottom: number }
): PodFocusTarget {
  const right = Math.max(0, insets.right);
  const bottom = Math.max(0, insets.bottom);
  const availW = Math.max(120, camWidth - right - 32);
  const availH = Math.max(120, camHeight - bottom - 72);
  const fitZ = Math.floor(Math.min(availW / (room.w + 48), availH / (room.h + 48)));
  const minZ = Math.max(1, Math.ceil(fitScale));
  const baseZ = Math.max(2, Math.min(ZOOM_MAX, Math.round(fitScale * 3) || 2));
  const zoom = Math.max(minZ, Math.min(ZOOM_MAX, Math.min(baseZ, fitZ > 0 ? fitZ : minZ)));
  return {
    x: room.x + room.w / 2 + right / (2 * zoom),
    y: room.y + room.h / 2 + bottom / (2 * zoom),
    zoom,
  };
}

export function computeWorldFocus(
  wx: number,
  wy: number,
  fitScale: number,
  currentZoom: number,
  insets: { right: number; bottom: number }
): PodFocusTarget {
  const right = Math.max(0, insets.right);
  const bottom = Math.max(0, insets.bottom);
  const minZ = Math.max(1, Math.ceil(fitScale));
  const zoom = Math.max(minZ, Math.min(ZOOM_MAX, Math.round(currentZoom) || 2));
  return {
    x: wx + right / (2 * zoom),
    y: wy + bottom / (2 * zoom),
    zoom,
  };
}

export function projectPodSelection(
  selRect: Wall | null,
  canvasRect: PodScreenRect | null,
  overviewMode: boolean,
  camWidth: number,
  camHeight: number,
  worldToScreen: (x: number, y: number, out: { x: number; y: number }) => { x: number; y: number },
  scratch: { x: number; y: number },
  scratchBr: { x: number; y: number }
): PodScreenProjection | null {
  if (
    !selRect ||
    !canvasRect ||
    overviewMode ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0 ||
    camWidth <= 0 ||
    camHeight <= 0
  ) {
    return null;
  }
  const tl = worldToScreen(selRect.x, selRect.y, scratch);
  const br = worldToScreen(selRect.x + selRect.w, selRect.y + selRect.h, scratchBr);
  const sx = canvasRect.width / camWidth;
  const sy = canvasRect.height / camHeight;
  return {
    left: canvasRect.left + tl.x * sx,
    top: canvasRect.top + tl.y * sy,
    width: (br.x - tl.x) * sx,
    height: (br.y - tl.y) * sy,
    viewportLeft: canvasRect.left,
    viewportTop: canvasRect.top,
    viewportWidth: canvasRect.width,
    viewportHeight: canvasRect.height,
  };
}

export function drawScenePodGhost(
  g: CanvasGraphics | null,
  ghost: PodDecorGhostState | null,
  overviewMode: boolean
): void {
  drawPodDecorGhostOverlay(g, ghost, overviewMode);
}

export interface PodDecorSceneContext {
  doc: MapDoc | null;
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  composed: ComposedMap | null;
  mapFrame: PixelBuffer | null;
  mapCanvas: HTMLCanvasElement | null;
  propZ: Float32Array;
  applied: Map<string, PodDecorDoc>;
  onSilhouette?(regionId: string, patch: PodDecorSilhouettePatch | null): void;
  afterPatch(room: Room): void;
  afterReplay(): void;
}

export function applyPodDecorSceneVisual(
  ctx: PodDecorSceneContext,
  regionId: string,
  decor: PodDecorDoc | null
): void {
  if (decor) {
    ctx.applied.set(regionId, clonePodDecorDoc(decor));
  } else {
    ctx.applied.delete(regionId);
  }
  if (!ctx.doc || !ctx.composed || !ctx.mapFrame) return;
  const patchCtx = {
    doc: ctx.doc,
    fixtures: ctx.fixtures,
    images: ctx.images,
    composed: ctx.composed,
    mapFrame: ctx.mapFrame,
    mapCanvas: ctx.mapCanvas,
    propZ: ctx.propZ,
    onSilhouette: ctx.onSilhouette,
  };
  const room = patchPodDecorRoom(patchCtx, regionId, decor);
  if (room) {
    ctx.afterPatch(room);
    // Refresh any stacked pod directly above whose behind-wall silhouette
    // depth-tests against this room's updated north-wall prop z-buffer.
    const wt = Math.max(0, Math.round(ctx.doc.wallThickness));
    for (const above of ctx.doc.rooms) {
      if (above === room || above.kind !== "pod") continue;
      const xOverlap = Math.min(above.x + above.w, room.x + room.w) > Math.max(above.x, room.x);
      if (xOverlap && Math.abs(room.y - (above.y + above.h) - wt) <= 1) {
        const aboveDecor = ctx.applied.get(above.id);
        if (aboveDecor) patchPodDecorRoom(patchCtx, above.id, aboveDecor);
      }
    }
  }
}

export function replayPodDecorScene(ctx: PodDecorSceneContext): void {
  if (!ctx.composed || !ctx.mapFrame || !ctx.doc) return;
  const patched = replayPodDecorRooms(
    {
      doc: ctx.doc,
      fixtures: ctx.fixtures,
      images: ctx.images,
      composed: ctx.composed,
      mapFrame: ctx.mapFrame,
      mapCanvas: ctx.mapCanvas,
      propZ: ctx.propZ,
      onSilhouette: ctx.onSilhouette,
    },
    ctx.applied
  );
  if (patched) ctx.afterReplay();
}
