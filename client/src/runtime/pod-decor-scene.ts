// OfficeScene helpers for live pod decoration patching, effective collision/seat
// merging, and Room Lens placement/selection overlay drawing.

import type { MapDoc, Room, Wall } from "../map";
import {
  type ComposedMap,
  type LayoutFixtures,
  type PixelBuffer,
  type SeatFixture,
  type SeatRegistry,
  type WorldBakedImages,
} from "../map/stack";
import type { Nav } from "../nav";
import {
  buildPodDecorSeats,
  buildPodDecorSolids,
  extractPodBaseProps,
} from "../podDecor";
import type { PodDecorDoc } from "../wire";
import type { CanvasGraphics } from "./canvas-graphics";
import type { PodDecorGhostState } from "./pod-decor-ghost-state";
import { patchPodDecorRect } from "./pod-decor-layer";

export interface PodDecorPatchContext {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  composed: ComposedMap;
  mapFrame: PixelBuffer;
  mapCanvas: HTMLCanvasElement | null;
  propZ: Float32Array;
}

export function patchPodDecorRoom(
  ctx: PodDecorPatchContext,
  regionId: string,
  decor: PodDecorDoc | null
): Room | null {
  const room = ctx.doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
  if (!room) return null;
  patchPodDecorRect(
    {
      doc: ctx.doc,
      fixtures: ctx.fixtures,
      images: ctx.images,
      fullScene: ctx.composed.scene,
      mapFrame: ctx.mapFrame,
      mapCanvas: ctx.mapCanvas,
      propZ: ctx.propZ,
    },
    regionId,
    decor
  );
  return room;
}

export function replayPodDecorRooms(
  ctx: PodDecorPatchContext,
  applied: Map<string, PodDecorDoc>
): boolean {
  let patched = false;
  for (const [regionId, decor] of applied) {
    const room = patchPodDecorRoom(ctx, regionId, decor);
    if (!room) {
      applied.delete(regionId);
      continue;
    }
    patched = true;
  }
  return patched;
}

export function rebuildPodDecorGeometry(params: {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  baseWalls: readonly Wall[];
  walls: Wall[];
  nav: Nav;
  baseSeats: SeatRegistry | null;
  applied: ReadonlyMap<string, PodDecorDoc>;
  changedRoom?: Room;
}): SeatRegistry | null {
  const { doc, fixtures, baseWalls, walls, nav, baseSeats, applied, changedRoom } = params;
  const removed: Wall[] = [];
  const added: Wall[] = [];
  const extraSeats: SeatFixture[] = [];
  const removedSeatIds = new Set<string>();
  for (const [regionId, decor] of applied) {
    const room = doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
    if (!room) continue;
    const base = extractPodBaseProps(room, fixtures);
    if (decor.hideBasePlant && base.plant) removed.push(base.plant.rect);
    if (decor.hideBaseChair && base.chairSeat) removedSeatIds.add(base.chairSeat.id);
    if (decor.baseDeskPos && base.desk) {
      removed.push(base.desk.rect);
      added.push({
        x: room.x + decor.baseDeskPos.x - base.desk.w / 2,
        y: room.y + decor.baseDeskPos.y - base.desk.h / 2,
        w: base.desk.w,
        h: base.desk.h,
      });
    }
    added.push(...buildPodDecorSolids(room, decor));
    extraSeats.push(...buildPodDecorSeats(regionId, room, decor));
  }
  const nextWalls = baseWalls.filter(
    (w) =>
      !removed.some(
        (r) =>
          Math.abs(r.x - w.x) < 0.01 &&
          Math.abs(r.y - w.y) < 0.01 &&
          Math.abs(r.w - w.w) < 0.01 &&
          Math.abs(r.h - w.h) < 0.01
      )
  );
  nextWalls.push(...added);
  walls.length = 0;
  walls.push(...nextWalls);
  if (changedRoom) {
    nav.patchRect(walls, changedRoom);
  } else if (applied.size > 0) {
    for (const regionId of applied.keys()) {
      const room = doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
      if (room) nav.patchRect(walls, room);
    }
  }
  if (!baseSeats) return null;
  const mergedAll = [
    ...baseSeats.all.filter((seat) => !removedSeatIds.has(seat.id)),
    ...extraSeats,
  ];
  const mergedById = new Map<string, SeatFixture>(mergedAll.map((s) => [s.id, s]));
  return {
    all: mergedAll,
    byId: mergedById,
    atPoint: (x, y, scale = 1) => {
      const k = scale <= 0 ? 1 : scale;
      let best = baseSeats.atPoint(x, y, k);
      if (best && removedSeatIds.has(best.id)) best = undefined;
      let bestD = best ? Math.hypot(x - best.sx, y - best.sy) : Infinity;
      for (const seat of extraSeats) {
        const d = Math.hypot(x - seat.sx, y - seat.sy);
        if (d <= seat.hitR * k && d < bestD) {
          best = seat;
          bestD = d;
        }
      }
      return best;
    },
    nearStand: (x, y, scale = 1) => {
      const k = scale <= 0 ? 1 : scale;
      let best = baseSeats.nearStand(x, y, k);
      if (best && removedSeatIds.has(best.id)) best = undefined;
      let bestD = best ? Math.hypot(x - best.standX, y - best.standY) : Infinity;
      for (const seat of extraSeats) {
        const d = Math.hypot(x - seat.standX, y - seat.standY);
        if (d <= seat.sitR * k && d < bestD) {
          best = seat;
          bestD = d;
        }
      }
      return best;
    },
  };
}

function drawHatchRect(
  g: CanvasGraphics,
  r: Wall,
  step: number,
  color: number,
  alpha: number
): void {
  if (r.w <= 0 || r.h <= 0) return;
  g.lineStyle(1, color, alpha);
  for (let d = -r.h + step; d < r.w; d += step) {
    const u0 = Math.max(0, d);
    const u1 = Math.min(r.w, r.h + d);
    if (u1 <= u0) continue;
    g.lineBetween(r.x + u0, r.y + u0 - d, r.x + u1, r.y + u1 - d);
  }
}

function drawCornerBrackets(
  g: CanvasGraphics,
  r: Wall,
  width: number,
  color: number,
  alpha: number,
  pad: number
): void {
  const x0 = r.x - pad;
  const y0 = r.y - pad;
  const x1 = r.x + r.w + pad;
  const y1 = r.y + r.h + pad;
  const arm = Math.max(4, Math.min(7, Math.floor(Math.min(r.w, r.h) / 3)));
  g.lineStyle(width, color, alpha);
  // Top-left
  g.lineBetween(x0, y0, x0 + arm, y0);
  g.lineBetween(x0, y0, x0, y0 + arm);
  // Top-right
  g.lineBetween(x1 - arm, y0, x1, y0);
  g.lineBetween(x1, y0, x1, y0 + arm);
  // Bottom-left
  g.lineBetween(x0, y1 - arm, x0, y1);
  g.lineBetween(x0, y1, x0 + arm, y1);
  // Bottom-right
  g.lineBetween(x1 - arm, y1, x1, y1);
  g.lineBetween(x1, y1 - arm, x1, y1);
}

function drawSnapTicks(g: CanvasGraphics, r: Wall, color: number, alpha: number): void {
  const t = 3;
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.w;
  const y1 = r.y + r.h;
  g.lineStyle(1, color, alpha);
  g.lineBetween(x0 - t, y0, x0, y0);
  g.lineBetween(x0, y0 - t, x0, y0);
  g.lineBetween(x1, y0, x1 + t, y0);
  g.lineBetween(x1, y0 - t, x1, y0);
  g.lineBetween(x0 - t, y1, x0, y1);
  g.lineBetween(x0, y1, x0, y1 + t);
  g.lineBetween(x1, y1, x1 + t, y1);
  g.lineBetween(x1, y1, x1, y1 + t);
}

export function drawPodDecorGhostOverlay(
  g: CanvasGraphics | null,
  ghost: PodDecorGhostState | null,
  overviewMode: boolean
): void {
  if (!g) return;
  g.clear();
  if (!ghost || overviewMode) {
    g.setVisible(false);
    return;
  }
  g.setVisible(true);
  const { room, floor, wall } = ghost.bounds;
  const activeLens = ghost.mode === "place" || ghost.mode === "drag";

  // Room Lens bounds appear only while placing or dragging — keep the pod dominant.
  if (activeLens) {
    if (ghost.activeSurface === "floor" || ghost.activeSurface === "rug") {
      g.lineStyle(1, 0x7c9a6d, 0.78);
      g.strokeRect(room.x + floor.x, room.y + floor.y, floor.w, floor.h);
      if (ghost.lockedDesk) {
        g.lineStyle(1, 0xc9973e, 0.65);
        g.strokeRect(
          ghost.lockedDesk.x,
          ghost.lockedDesk.y,
          ghost.lockedDesk.w,
          ghost.lockedDesk.h
        );
      }
    } else if (ghost.activeSurface === "wall") {
      g.lineStyle(1, 0xc9973e, 0.85);
      g.strokeRect(room.x + wall.x, room.y + wall.y, wall.w, wall.h);
    } else if (ghost.activeSurface === "tabletop" && ghost.supportRect) {
      g.lineStyle(1, 0xc9973e, 0.85);
      g.strokeRect(
        ghost.supportRect.x,
        ghost.supportRect.y,
        ghost.supportRect.w,
        ghost.supportRect.h
      );
    }

    // Doorway keep-outs appear only when they affect the current placement or drag.
    for (const k of ghost.relevantDoorKeepOuts) {
      g.fillStyle(0xe2673f, 0.12);
      g.fillRect(k.x, k.y, k.w, k.h);
      drawHatchRect(g, k, 6, 0xe2673f, 0.52);
      g.lineStyle(1, 0xe2673f, 0.82);
      g.strokeRect(k.x, k.y, k.w, k.h);
    }
    for (const gap of ghost.relevantNorthGaps) {
      g.fillStyle(0xe2673f, 0.12);
      g.fillRect(gap.x, gap.y, gap.w, gap.h);
      drawHatchRect(g, gap, 6, 0xe2673f, 0.52);
      g.lineStyle(1, 0xe2673f, 0.82);
      g.strokeRect(gap.x, gap.y, gap.w, gap.h);
    }
  }

  // Selected item uses crisp two-tone ink/brass corner brackets, never a soft halo.
  if (ghost.selectedRect) {
    const bracketAlpha = ghost.mode === "drag" ? 0.5 : 0.96;
    drawCornerBrackets(g, ghost.selectedRect, 3, 0x2a2118, bracketAlpha * 0.8, 1.5);
    drawCornerBrackets(g, ghost.selectedRect, 1.5, 0xd9ac58, bracketAlpha, 0.5);
  }

  // Placement / drag ghost: footprint shadow + snap ticks + sage/ember pattern.
  if (activeLens && ghost.previewRect) {
    const fp = ghost.footprintRect ?? ghost.previewRect;
    g.fillStyle(0x1b2735, 0.24);
    g.fillRect(fp.x + 1, fp.y + 2, fp.w, fp.h);

    if (ghost.previewValid) {
      g.fillStyle(0x7c9a6d, 0.18);
      g.fillRect(fp.x, fp.y, fp.w, fp.h);
      g.lineStyle(1, 0x2a2118, 0.82);
      g.strokeRect(fp.x - 1, fp.y - 1, fp.w + 2, fp.h + 2);
      g.lineStyle(2, 0x7c9a6d, 0.96);
      g.strokeRect(fp.x, fp.y, fp.w, fp.h);
      drawSnapTicks(g, fp, 0xf7efdf, 0.9);
    } else {
      g.fillStyle(0xe2673f, 0.18);
      g.fillRect(fp.x, fp.y, fp.w, fp.h);
      drawHatchRect(g, fp, 5, 0xe2673f, 0.78);
      g.lineStyle(1, 0x2a2118, 0.88);
      g.strokeRect(fp.x - 1, fp.y - 1, fp.w + 2, fp.h + 2);
      g.lineStyle(2, 0xe2673f, 0.96);
      g.strokeRect(fp.x, fp.y, fp.w, fp.h);
      drawSnapTicks(g, fp, 0xe2673f, 0.95);
    }

    if (
      ghost.previewRect.x !== fp.x ||
      ghost.previewRect.y !== fp.y ||
      ghost.previewRect.w !== fp.w ||
      ghost.previewRect.h !== fp.h
    ) {
      const outlineColor = ghost.previewValid ? 0x7c9a6d : 0xe2673f;
      g.lineStyle(1, outlineColor, 0.65);
      g.strokeRect(
        ghost.previewRect.x,
        ghost.previewRect.y,
        ghost.previewRect.w,
        ghost.previewRect.h
      );
    }
  }
}
