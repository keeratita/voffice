// Canonical seat-anchor math shared by the Map compiler (`map/compiler/layout.ts`)
// and live Home pod decoration (`podDecor.ts`), matching
// `server/contract/src/catalog.rs::derive_seat_anchor`.

import type { Facing } from "./stack/layoutFixtures";

/** Voxel ground-plane y compression used by the stack projector. */
export const SEAT_SQUASH = 0.68;

/** ply2d rotZXY maps model front (0, +1) -> (-sin(yaw), +cos(yaw)) on screen
 * (+X east, +Y south): south = 0, north = π, east = -π/2, west = +π/2. */
export const FACING_YAW: Readonly<Record<Facing, number>> = {
  south: 0,
  north: Math.PI,
  east: -Math.PI / 2,
  west: Math.PI / 2,
};

export const FACING_VEC: Readonly<Record<Facing, { readonly x: number; readonly y: number }>> = {
  south: { x: 0, y: 1 },
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
};

export interface SeatSlotInput {
  dx?: number;
  dy?: number;
  sitDX?: number;
  sitDY?: number;
  sitZ?: number;
  seatSurface?: {
    dy?: number;
    z: number;
    backrest?: boolean;
  };
  standMode?: string;
  standDistance?: number;
  hitR?: number;
  sitR?: number;
}

export interface DerivedSeatAnchor {
  sx: number;
  sy: number;
  sitX: number;
  sitY: number;
  sitZ: number;
  surfaceZ: number;
  hasBackrest: boolean;
  standX: number;
  standY: number;
  yaw: number;
  facing: Facing;
  hitR: number;
  sitR: number;
}

export function rotateSeatOffset(dx: number, dy: number, facing: Facing): [number, number] {
  switch (facing) {
    case "north":
      return [dx, dy];
    case "south":
      return [-dx, -dy];
    case "east":
      return [-dy, dx];
    case "west":
      return [dy, -dx];
  }
}

/**
 * Derive world seat coordinates, visual seated anchor (`sitX`/`sitY`/`sitZ`),
 * and stand point from a prop center, facing, and catalog seat slot.
 *
 * `rotateSlotOffset` is `false` for static Map compilation (preserving authored
 * south/north multi-seat offsets on sofas and benches) and `true` for rotatable
 * Home pod furniture.
 */
export function deriveSeatAnchor(params: {
  propX: number;
  propY: number;
  facing: Facing;
  slot: SeatSlotInput;
  rotateSlotOffset: boolean;
}): DerivedSeatAnchor {
  const { propX, propY, facing, slot, rotateSlotOffset } = params;
  const yaw = FACING_YAW[facing];
  const [ox, oy] = rotateSlotOffset
    ? rotateSeatOffset(slot.dx ?? 0, slot.dy ?? 0, facing)
    : [slot.dx ?? 0, slot.dy ?? 0];
  const sx = propX + ox;
  const sy = propY + oy;
  let sitX = rotateSlotOffset ? sx : propX + (slot.sitDX ?? slot.dx ?? 0);
  let sitY = rotateSlotOffset ? sy + (slot.sitDY ?? -10) : propY + (slot.sitDY ?? -10);
  const surface = slot.seatSurface;
  if (surface) {
    const dyLocal = surface.dy ?? 0;
    sitX += -Math.sin(yaw) * dyLocal;
    sitY = sy + Math.cos(yaw) * dyLocal * SEAT_SQUASH - surface.z;
  }
  const sitZ = slot.sitZ ?? (surface ? Math.max(0, surface.z - 12) : 0);
  const surfaceZ = surface ? surface.z : 12 + sitZ;
  const hasBackrest = surface && typeof surface.backrest === "boolean" ? surface.backrest : true;
  const standDistance = slot.standDistance && slot.standDistance > 0 ? slot.standDistance : 24;
  const fv = FACING_VEC[facing];
  const dir = slot.standMode === "front" ? 1 : -1;
  return {
    sx,
    sy,
    sitX,
    sitY,
    sitZ,
    surfaceZ,
    hasBackrest,
    standX: sx + fv.x * dir * standDistance,
    standY: sy + fv.y * dir * standDistance,
    yaw,
    facing,
    hitR: slot.hitR ?? 18,
    sitR: slot.sitR ?? 15,
  };
}
