// OfficeScene helpers for live pod decoration patching, effective collision/seat
// merging, and placement/selection overlay drawing.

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
import type { PodDecorGhostState } from "./pod-decor-controller";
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
  for (const [regionId, decor] of applied) {
    const room = doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
    if (!room) continue;
    if (decor.hideBasePlant) {
      const base = extractPodBaseProps(room, fixtures);
      if (base.plant) removed.push(base.plant.rect);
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
  const mergedAll = [...baseSeats.all, ...extraSeats];
  const mergedById = new Map<string, SeatFixture>(mergedAll.map((s) => [s.id, s]));
  return {
    all: mergedAll,
    byId: mergedById,
    atPoint: (x, y, scale = 1) => {
      const k = scale <= 0 ? 1 : scale;
      let best = baseSeats.atPoint(x, y, k);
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
  const { room, floor, wall, doorKeepOuts } = ghost.bounds;
  g.lineStyle(1, 0x7cb494, 0.9);
  g.strokeRect(room.x + floor.x, room.y + floor.y, floor.w, floor.h);
  g.lineStyle(1, 0x9fc2d9, 0.85);
  g.strokeRect(room.x + wall.x, room.y + wall.y, wall.w, wall.h);
  g.fillStyle(0xdc6052, 0.16);
  for (const k of doorKeepOuts) {
    g.fillRect(room.x + k.x, room.y + k.y, k.w, k.h);
  }
  if (ghost.lockedDesk) {
    g.lineStyle(1, 0xc7a35b, 0.85);
    g.strokeRect(ghost.lockedDesk.x, ghost.lockedDesk.y, ghost.lockedDesk.w, ghost.lockedDesk.h);
  }
  if (ghost.selectedRect) {
    g.lineStyle(4, 0x10141a, 0.55);
    g.strokeRect(
      ghost.selectedRect.x - 1,
      ghost.selectedRect.y - 1,
      ghost.selectedRect.w + 2,
      ghost.selectedRect.h + 2
    );
    g.lineStyle(2, 0xf2c94c, 0.95);
    g.strokeRect(
      ghost.selectedRect.x - 1,
      ghost.selectedRect.y - 1,
      ghost.selectedRect.w + 2,
      ghost.selectedRect.h + 2
    );
  }
  if (ghost.previewRect) {
    const color = ghost.previewValid ? 0x38c172 : 0xe3342f;
    g.fillStyle(color, 0.28);
    g.fillRect(ghost.previewRect.x, ghost.previewRect.y, ghost.previewRect.w, ghost.previewRect.h);
    g.lineStyle(2, color, 0.95);
    g.strokeRect(ghost.previewRect.x, ghost.previewRect.y, ghost.previewRect.w, ghost.previewRect.h);
  }
}
