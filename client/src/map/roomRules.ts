// Shared room geometry rules for the layout compiler, the runtime collision
// derivation and pod bounds. Framework-free and deterministic so compiler and
// runtime cannot drift; the Rust implementation stays an independent adapter
// audited against the committed golden fixtures.

import {
  DEFAULT_NORTH_FACE_HEIGHT,
  NORTH_FACE_HEIGHTS,
  SOUTH_CUTAWAY_HEIGHT,
} from "../contracts/layout-rules.generated.ts";
import type { MapDoc, Room, RoomDoor, Wall } from "./types";

export interface RoomWallContext {
  touchesOuterNorth?: boolean;
  touchesOuterSouth?: boolean;
  sharedSouth?: boolean;
  sharedNorth?: boolean;
}

/** Height of a room's painted north wall face, clamped to the room height. */
export function roomNorthFaceHeight(rt: Pick<Room, "h" | "kind"> & { northFace?: number }): number {
  const raw = rt.northFace ?? NORTH_FACE_HEIGHTS[rt.kind] ?? DEFAULT_NORTH_FACE_HEIGHT;
  return Math.min(rt.h, raw);
}

/**
 * Structural room walls for all four door sides. Floor-level horizontal wall
 * collision is `wt` (7px) at the wall's base so Characters walk behind tall
 * walls on shared walls (e.g. Pod 5 behind Pod 6's north wall), open-north
 * rooms (side walls start at `ny`), and non-shared south walls. Rooms flush
 * against the outer north bar keep a solid `wt + northH` north slab. Shared
 * south walls omit their duplicate slab (the lower room's north base slab is
 * the shared wall).
 */
export function roomWalls(rt: Room, wt: number, ctx: RoomWallContext = {}): Wall[] {
  const { x, y, w, h } = rt;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const d = rt.doorW / 2;
  const northH = roomNorthFaceHeight(rt);
  const bars: Wall[] = [];
  const push = (bx: number, by: number, bw: number, bh: number) => {
    if (bw > 0 && bh > 0) bars.push({ x: bx, y: by, w: bw, h: bh });
  };
  if (Array.isArray(rt.doors) && rt.doors.length > 0) {
    const doors = rt.doors;
    const span = (lo: number, hi: number, gaps: Array<[number, number]>): Array<[number, number]> => {
      let out: Array<[number, number]> = [[lo, hi]];
      for (const [g0, g1] of gaps.slice().sort((a, b) => a[0] - b[0])) {
        const next: Array<[number, number]> = [];
        for (const [a, b] of out) {
          if (g1 <= a || g0 >= b) {
            next.push([a, b]);
            continue;
          }
          if (g0 > a) next.push([a, g0]);
          if (g1 < b) next.push([g1, b]);
        }
        out = next;
      }
      return out;
    };
    const gaps = (side: RoomDoor["side"], center: number) =>
      doors
        .filter((dr) => dr.side === side)
        .map((dr): [number, number] => {
          const c = center + (dr.offset ?? 0);
          const half = dr.width / 2;
          return [Math.max(0, c - half), c + half];
        });
    const westEdge = x - wt;
    const eastEdge = x + w + wt;
    const outwardSouth = !ctx.sharedSouth && !ctx.touchesOuterSouth;
    const ny = ctx.touchesOuterNorth ? y - wt : y + northH - wt;
    const nh = ctx.touchesOuterNorth ? wt + northH : wt;
    for (const [a, b] of span(westEdge, eastEdge, gaps("north", x + w / 2))) {
      push(a, ny, b - a, nh);
    }
    if (!ctx.sharedSouth) {
      const sy = outwardSouth ? y + h + SOUTH_CUTAWAY_HEIGHT : y + h;
      for (const [a, b] of span(westEdge, eastEdge, gaps("south", x + w / 2))) {
        push(a, sy, b - a, wt);
      }
    }
    const sideY = ctx.sharedNorth ? y - wt : ctx.touchesOuterNorth ? y : ny;
    const sideBottom = outwardSouth ? y + h + wt + SOUTH_CUTAWAY_HEIGHT : y + h;
    for (const [a, b] of span(sideY, sideBottom, gaps("west", y + h / 2))) {
      push(x - wt, a, wt, b - a);
    }
    for (const [a, b] of span(sideY, sideBottom, gaps("east", y + h / 2))) {
      push(x + w, a, wt, b - a);
    }
    return bars;
  }
  const touchesOuterNorth = !!ctx.touchesOuterNorth;
  const ny = touchesOuterNorth ? y - wt : y + northH - wt;
  const nh = touchesOuterNorth ? wt + northH : wt;
  if (rt.door === "north") {
    push(x - wt, ny, cx - d - (x - wt), nh);
    push(cx + d, ny, x + w + wt - (cx + d), nh);
  } else {
    push(x - wt, ny, w + 2 * wt, nh);
  }
  const outwardSouth = !ctx.sharedSouth && !ctx.touchesOuterSouth;
  if (!ctx.sharedSouth) {
    const sy = outwardSouth ? y + h + SOUTH_CUTAWAY_HEIGHT : y + h;
    if (rt.door === "south") {
      push(x - wt, sy, cx - d - (x - wt), wt);
      push(cx + d, sy, x + w + wt - (cx + d), wt);
    } else {
      push(x - wt, sy, w + 2 * wt, wt);
    }
  }
  const sideY = ctx.sharedNorth ? y - wt : touchesOuterNorth ? y : ny;
  const sideBottom = outwardSouth ? y + h + wt + SOUTH_CUTAWAY_HEIGHT : y + h;
  if (rt.door === "west") {
    push(x - wt, sideY, wt, cy - d - sideY);
    push(x - wt, cy + d, wt, sideBottom - (cy + d));
  } else {
    push(x - wt, sideY, wt, sideBottom - sideY);
  }
  if (rt.door === "east") {
    push(x + w, sideY, wt, cy - d - sideY);
    push(x + w, cy + d, wt, sideBottom - (cy + d));
  } else {
    push(x + w, sideY, wt, sideBottom - sideY);
  }
  return bars;
}

/** Structural walls only (outer bars + room walls + free-standing segments). */
export function deriveRoomWalls(
  doc: Pick<MapDoc, "bars" | "rooms" | "wallThickness" | "wallSegments">
): Wall[] {
  const wt = doc.wallThickness;
  const walls: Wall[] = doc.bars.map((b) => ({ ...b }));
  const innerNorth = doc.bars.length
    ? Math.min(...doc.bars.map((b) => b.y + b.h))
    : Number.NEGATIVE_INFINITY;
  const innerSouth = doc.bars.length
    ? Math.max(...doc.bars.filter((b) => b.y > innerNorth).map((b) => b.y))
    : Number.POSITIVE_INFINITY;
  const sharedSouth = new Set<string>();
  const sharedNorth = new Set<string>();
  for (const a of doc.rooms) {
    for (const b of doc.rooms) {
      if (a === b) continue;
      const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (xOverlap > 0 && Math.abs(b.y - (a.y + a.h) - wt) <= 1) {
        sharedSouth.add(a.id);
        sharedNorth.add(b.id);
      }
    }
  }
  for (const rt of doc.rooms) {
    walls.push(
      ...roomWalls(rt, wt, {
        touchesOuterNorth: rt.y <= innerNorth + 1,
        touchesOuterSouth: rt.y + rt.h >= innerSouth - 1,
        sharedSouth: sharedSouth.has(rt.id),
        sharedNorth: sharedNorth.has(rt.id),
      })
    );
  }
  for (const seg of doc.wallSegments ?? []) {
    walls.push({ x: seg.x, y: seg.y, w: seg.w, h: seg.h });
  }
  return walls;
}

export interface WalkableRoomBounds {
  /** North boundary: room top plus painted north wall face height. */
  y: number;
  /** South boundary: shared lower wall base, outer frame, or south cutaway. */
  bottom: number;
}

/** Shared room -> logical Region walkable `(y, bottom)` bounds. */
export function walkableRoomRegionBounds(
  rt: Pick<Room, "id" | "x" | "y" | "w" | "h" | "kind"> & { northFace?: number },
  rooms: readonly (Pick<Room, "id" | "x" | "y" | "w" | "h" | "kind"> & { northFace?: number })[],
  wt: number,
  innerSouth: number
): WalkableRoomBounds {
  const sharedBelow = rooms.find(
    (b) =>
      b.id !== rt.id &&
      Math.min(rt.x + rt.w, b.x + b.w) > Math.max(rt.x, b.x) &&
      Math.abs(b.y - (rt.y + rt.h) - wt) <= 1
  );
  const y = rt.y + roomNorthFaceHeight(rt);
  const touchesOuterSouth = rt.y + rt.h >= innerSouth - 1;
  const bottom = sharedBelow
    ? sharedBelow.y + roomNorthFaceHeight(sharedBelow) - wt
    : touchesOuterSouth
      ? rt.y + rt.h
      : rt.y + rt.h + SOUTH_CUTAWAY_HEIGHT;
  return { y, bottom };
}

/** Outer-building inner faces (outer bars surround the walkable footprint). */
export function innerBounds(doc: Pick<MapDoc, "bars" | "size">): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  if (!doc.bars.length) return { minX: 0, maxX: doc.size.w, minY: 0, maxY: doc.size.h };
  const west = Math.min(...doc.bars.map((b) => b.x + b.w));
  const east = Math.max(...doc.bars.map((b) => b.x));
  const north = Math.min(...doc.bars.map((b) => b.y + b.h));
  const south = Math.max(...doc.bars.map((b) => b.y));
  return { minX: west, maxX: east, minY: north, maxY: south };
}
