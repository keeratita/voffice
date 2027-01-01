// Map geometry — the client's derivation of the shared map file.
// Deliberately duplicated with the Rust `map.rs` and pinned to the committed
// golden fixture (`maps/geometry-golden.json`) by Vitest, exactly like the
// server's `cargo test` — the drift bound is described in §"one
// deferred WASM seam". Constants must never drift from `server/src/map.rs`.

import type { MapDoc, Region, Room, RoomDoor, Wall } from "./types";
import {
  CS,
  R,
  COLLIDER,
  MIN_LANE,
  SPOT,
  SOUTH_CUTAWAY_HEIGHT,
  NORTH_FACE_HEIGHTS,
  DEFAULT_NORTH_FACE_HEIGHT,
  ROOM_RULES,
  ROOM_CAPS,
  ROOM_DOOR_WIDTHS,
  EXPECTED_ROOM_COUNTS,
} from "../contracts/layout-rules.generated";
import { MAP_COMPILER_ERRORS, MAP_LABELS } from "./mapMessages";

export {
  CS,
  R,
  COLLIDER,
  MIN_LANE,
  SPOT,
  SOUTH_CUTAWAY_HEIGHT,
  NORTH_FACE_HEIGHTS,
  DEFAULT_NORTH_FACE_HEIGHT,
};

/** Validate a loaded MapDoc against the generated layout rules (single
 * source `maps/layout-rules.json`): room caps/door widths, known kinds and
 * layout counts. */
export type AuditProfile = "voffice-layout-v4" | "custom";
const CUSTOM_ROOM_KINDS = new Set(["pod", "booth", "meeting", "large", "coffee", "open_room"]);

/** Layout v3 rooms may carry 0..N doors; legacy rooms use single door/doorW. */
export function roomDoors(room: Room): RoomDoor[] {
  if (Array.isArray(room.doors) && room.doors.length > 0) {
    return room.doors.map((d) => ({
      side: d.side,
      width: d.width ?? room.doorW,
      offset: d.offset ?? 0,
      connecting: d.connecting,
    }));
  }
  if (room.door === "north" || room.door === "south" || room.door === "east" || room.door === "west") {
    return [
      {
        side: room.door,
        width: room.doorW,
        offset: 0,
        connecting: room.kind === "coffee",
      },
    ];
  }
  return [];
}

/** Validate a loaded MapDoc against the generated layout rules (single
 * source `maps/layout-rules.json`): room caps/door widths, known kinds and
 * layout counts. The `"custom"` profile checks only engine safety bounds
 * so user-published maps do not need the preset room counts. */
export function validateRoomRules(
  doc: MapDoc,
  profile: AuditProfile = "voffice-layout-v4"
): string[] {
  const problems: string[] = [];
  const counts: Record<string, number> = {};
  const custom = profile === "custom";
  for (const room of doc.rooms ?? []) {
    if (custom) {
      if (!CUSTOM_ROOM_KINDS.has(room.kind)) {
        problems.push(MAP_COMPILER_ERRORS.unknownRoomKindWithId(room.kind, room.id));
        continue;
      }
      if (![room.x, room.y, room.w, room.h, room.cap].every((n) => Number.isFinite(n))) {
        problems.push(MAP_COMPILER_ERRORS.roomNonFiniteGeometry(room.id));
        continue;
      }
      if (!(room.w > 0) || !(room.h > 0) || !(room.cap >= 0)) {
        problems.push(MAP_COMPILER_ERRORS.roomInvalidSizeCap(room.id));
      }
      for (const door of roomDoors(room)) {
        if (!(["north", "south", "east", "west"] as const).includes(door.side)) {
          problems.push(MAP_COMPILER_ERRORS.roomBadDoorSide(room.id, door.side));
        }
        const min = door.connecting ? 64 : 48;
        if (!(door.width >= min)) {
          problems.push(MAP_COMPILER_ERRORS.roomDoorWidthBelowMin(room.id, door.width, min));
        }
        if (door.offset !== undefined && !Number.isFinite(door.offset)) {
          problems.push(MAP_COMPILER_ERRORS.roomNonFiniteDoorOffset(room.id));
        }
      }
      // open_room / custom caps are allowed; ground/tabletop/wall geometry
      // validity comes from the authoritative compiler audit.
      if (doc.wallSegments) {
        for (const seg of doc.wallSegments) {
          if (![seg.x, seg.y, seg.w, seg.h].every((n) => Number.isFinite(n)) || !(seg.w > 0 && seg.h > 0)) {
            problems.push(MAP_COMPILER_ERRORS.wallInvalidGeometry(seg.id));
          }
        }
      }
      continue;
    }
    const rule = ROOM_RULES[room.kind];
    if (!rule) {
      problems.push(MAP_COMPILER_ERRORS.unknownRoomKindWithId(room.kind, room.id));
      continue;
    }
    counts[room.kind] = (counts[room.kind] ?? 0) + 1;
    if (room.cap !== ROOM_CAPS[room.kind]) {
      problems.push(MAP_COMPILER_ERRORS.roomCapMismatch(room.id, room.cap, ROOM_CAPS[room.kind]));
    }
    if (room.doorW !== ROOM_DOOR_WIDTHS[room.kind]) {
      problems.push(
        MAP_COMPILER_ERRORS.roomDoorWMismatch(room.id, room.doorW, ROOM_DOOR_WIDTHS[room.kind])
      );
    }
  }
  if (custom) return problems;
  for (const [kind, expected] of Object.entries(EXPECTED_ROOM_COUNTS)) {
    if ((counts[kind] ?? 0) !== expected) {
      problems.push(MAP_COMPILER_ERRORS.roomCountMismatch(kind, counts[kind] ?? 0, expected));
    }
  }
  return problems;
}

export function roomNorthFaceHeight(rt: Room): number {
  const raw = rt.northFace ?? NORTH_FACE_HEIGHTS[rt.kind] ?? DEFAULT_NORTH_FACE_HEIGHT;
  return Math.min(rt.h, raw);
}

export type DoorSide = "north" | "south" | "east" | "west";

export interface RoomWallContext {
  touchesOuterNorth?: boolean;
  touchesOuterSouth?: boolean;
  sharedSouth?: boolean;
  sharedNorth?: boolean;
}

/// Room walls (all four door sides): every horizontal wall has a floor-level
/// collision thickness of `wt` (7px) at its painted base (`y + northFaceHeight
/// - wt.. y + northFaceHeight` for north walls; `y + h + SOUTH_CUTAWAY_HEIGHT
/// .. y + h + SOUTH_CUTAWAY_HEIGHT + wt` for outward non-shared south walls;
/// `y + h.. y + h + wt` for rooms flush against the outer south bar) so
/// Characters walk behind every 40px tall wall and every room of the same type
/// keeps identical visible floor size. Side walls start at that north base slab
/// for open-north rooms so Characters can walk horizontally behind the wall
/// face, while shared-north rooms keep side walls from `y - wt` to enclose the
/// room above. Shared south walls omit their duplicate slab (the lower room's
/// north base slab is the shared wall). Outer north rooms keep a solid
/// `wt + northH` slab so no unreachable dead pocket forms.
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
    // Generalized 0..N off-center doors: subtract each gap centred at
    // axis_center + offset, preserving the exact collision slab thickness.
    const doors = rt.doors;
    const span = (lo: number, hi: number, gaps: Array<[number, number]>): Array<[number, number]> => {
      let out: Array<[number, number]> = [[lo, hi]];
      for (const [g0, g1] of gaps.sort((a, b) => a[0] - b[0])) {
        const next: Array<[number, number]> = [];
        for (const [a, b] of out) {
          if (g1 <= a || g0 >= b) { next.push([a, b]); continue; }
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
    const nGaps = gaps("north", x + w / 2);
    const sGaps = gaps("south", x + w / 2);
    const wGaps = gaps("west", y + h / 2);
    const eGaps = gaps("east", y + h / 2);
    const westEdge = x - wt, eastEdge = x + w + wt;
    const outwardSouth = !ctx.sharedSouth && !ctx.touchesOuterSouth;
    const ny = ctx.touchesOuterNorth ? y - wt : y + northH - wt;
    const nh = ctx.touchesOuterNorth ? wt + northH : wt;
    for (const [a, b] of span(westEdge, eastEdge, nGaps)) push(a, ny, b - a, nh);
    if (!ctx.sharedSouth) {
      const sy = outwardSouth ? y + h + SOUTH_CUTAWAY_HEIGHT : y + h;
      for (const [a, b] of span(westEdge, eastEdge, sGaps)) push(a, sy, b - a, wt);
    }
    const sideY = ctx.sharedNorth ? y - wt : ctx.touchesOuterNorth ? y : ny;
    const sideBottom = outwardSouth ? y + h + wt + SOUTH_CUTAWAY_HEIGHT : y + h;
    for (const [a, b] of span(sideY, sideBottom, wGaps)) push(x - wt, a, wt, b - a);
    for (const [a, b] of span(sideY, sideBottom, eGaps)) push(x + w, a, wt, b - a);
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

/** Structural walls only (outer bars + room walls). */
export function deriveWalls(doc: MapDoc): Wall[] {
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

/** Authoritative collision set: structural walls + furniture SOLIDS. */
export function deriveCollision(doc: MapDoc): Wall[] {
  const walls = deriveWalls(doc);
  for (const s of doc.solids ?? []) walls.push({ ...s });
  return walls;
}

/** Outer-building inner faces (outer bars surround the walkable footprint). */
export function innerBounds(doc: MapDoc): { minX: number; maxX: number; minY: number; maxY: number } {
  if (!doc.bars.length) return { minX: 0, maxX: doc.size.w, minY: 0, maxY: doc.size.h };
  const west = Math.min(...doc.bars.map((b) => b.x + b.w));
  const east = Math.max(...doc.bars.map((b) => b.x));
  const north = Math.min(...doc.bars.map((b) => b.y + b.h));
  const south = Math.max(...doc.bars.map((b) => b.y));
  return { minX: west, maxX: east, minY: north, maxY: south };
}

/// Circle-vs-rect collision, same as the server.
export function blocked(walls: Wall[], x: number, y: number, r: number): boolean {
  for (const w of walls) {
    const cx = Math.max(w.x, Math.min(x, w.x + w.w));
    const cy = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}

/** Minimal bounded shape accepted by regionOf (Regions and legacy Rooms). */
export interface RegionBounds {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const REGION_GRID_CELL = 128;

interface RegionGrid {
  readonly cols: number;
  readonly rows: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly buckets: Int32Array[];
  readonly length: number;
  readonly first: RegionBounds | undefined;
}

const regionGridCache = new WeakMap<readonly RegionBounds[], RegionGrid>();

function buildRegionGrid(regions: readonly RegionBounds[]): RegionGrid {
  let maxX = 0;
  let maxY = 0;
  for (const rt of regions) {
    if (rt.x + rt.w > maxX) maxX = rt.x + rt.w;
    if (rt.y + rt.h > maxY) maxY = rt.y + rt.h;
  }
  const cols = Math.max(1, Math.ceil(maxX / REGION_GRID_CELL));
  const rows = Math.max(1, Math.ceil(maxY / REGION_GRID_CELL));
  const lists: number[][] = Array.from({ length: cols * rows }, () => []);
  for (let i = 0; i < regions.length; i++) {
    const rt = regions[i]!;
    if (!(rt.w > 0 && rt.h > 0)) continue;
    const cx0 = Math.max(0, Math.min(cols - 1, Math.floor(rt.x / REGION_GRID_CELL)));
    const cy0 = Math.max(0, Math.min(rows - 1, Math.floor(rt.y / REGION_GRID_CELL)));
    const cx1 = Math.max(0, Math.min(cols - 1, Math.floor((rt.x + rt.w) / REGION_GRID_CELL)));
    const cy1 = Math.max(0, Math.min(rows - 1, Math.floor((rt.y + rt.h) / REGION_GRID_CELL)));
    for (let cy = cy0; cy <= cy1; cy++) {
      const row = cy * cols;
      for (let cx = cx0; cx <= cx1; cx++) lists[row + cx]!.push(i);
    }
  }
  return {
    cols,
    rows,
    maxX,
    maxY,
    buckets: lists.map((list) => Int32Array.from(list)),
    length: regions.length,
    first: regions[0],
  };
}

/// The logical Region a point belongs to, from region rectangles (the
/// server-authoritative mirror; wall-less open regions participate identically).
/// Uses a cached 128px uniform spatial grid when `regions.length >= 8`.
export function regionOf<T extends RegionBounds>(
  regions: readonly T[],
  x: number,
  y: number
): T | null {
  if (regions.length < 8) {
    return (
      regions.find((rt) => x > rt.x && x < rt.x + rt.w && y > rt.y && y < rt.y + rt.h) ??
      null
    );
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;
  let grid = regionGridCache.get(regions);
  if (!grid || grid.length !== regions.length || grid.first !== regions[0]) {
    grid = buildRegionGrid(regions);
    regionGridCache.set(regions, grid);
  }
  const cx = Math.floor(x / REGION_GRID_CELL);
  const cy = Math.floor(y / REGION_GRID_CELL);
  if (cx >= grid.cols || cy >= grid.rows) return null;
  const bucket = grid.buckets[cy * grid.cols + cx]!;
  for (let i = 0; i < bucket.length; i++) {
    const rt = regions[bucket[i]!]!;
    if (x > rt.x && x < rt.x + rt.w && y > rt.y && y < rt.y + rt.h) return rt;
  }
  return null;
}

/// Display name for a logical Region or legacy physical Room. Compiled Regions
/// carry authored names; Rooms fall back to default plaque conventions
/// (Pod 1, Focus Booth 1, Meeting Room 1, Large Room 1, Coffee Shop).
export function regionName(rt: { id: string; kind: string; name?: string }): string {
  if (rt.name) return rt.name;
  const n = rt.id.replace(/[^0-9]/g, "");
  if (rt.kind === "pod") return MAP_LABELS.rooms.pod(n);
  if (rt.kind === "booth") return MAP_LABELS.rooms.focusBooth(n);
  if (rt.kind === "meeting") return MAP_LABELS.rooms.meetingRoom(n);
  if (rt.kind === "large") return MAP_LABELS.rooms.largeRoom(n);
  if (rt.kind === "coffee") return MAP_LABELS.rooms.coffeeShop;
  return rt.id;
}

/// Compact human label for a logical Region in schematic summaries (the
/// zoomed-out overview cards + labels). Walled regions use short kind names
/// (`Pod 7`, `Booth 2`, `Meeting 1`, `Large 1`); authored names win, and
/// wall-less open regions show their name (`North Commons`, …).
export function regionDisplayName(rt: Region): string {
  const authored = rt.name?.trim();
  if (authored && authored !== rt.id) return authored;
  const n = rt.id.replace(/[^0-9]/g, "");
  if (rt.kind === "pod") return MAP_LABELS.rooms.podShort(n);
  if (rt.kind === "booth") return MAP_LABELS.rooms.boothShort(n);
  if (rt.kind === "meeting") return MAP_LABELS.rooms.meetingShort(n);
  if (rt.kind === "large") return MAP_LABELS.rooms.largeShort(n);
  if (rt.kind === "open") {
    return rt.id
      .split("_")
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }
  return regionName({ id: rt.roomId ?? rt.id, kind: rt.kind, name: rt.name });
}

const isGeometricRegion = (region: Region): boolean =>
  typeof region.x === "number" &&
  typeof region.y === "number" &&
  typeof region.w === "number" &&
  typeof region.h === "number" &&
  typeof region.cap === "number" &&
  typeof region.kind === "string";

/**
 * Resolve the active logical Regions for a map document. The compiled map's
 * `regions` list is authoritative and includes wall-less open areas while
 * excluding open-area architecture (coffee). Older metadata-only fixtures (or
 * unit tests with synthetic rooms) fall back to synthesizing room Regions and
 * merging any supplied names/plaques.
 */
export function activeRegions(rooms: readonly Room[], regions: readonly Region[] = []): Region[] {
  if (regions.length > 0 && regions.every(isGeometricRegion)) return regions.map((r) => ({ ...r }));
  return rooms
    .filter((room) => room.openArea !== true)
    .map((room) => {
      const meta = regions.find((r) => (r.roomId ?? r.id) === room.id);
    const name = meta?.name?.trim() || regionName(room);
    const plaque = meta?.plaque?.trim() || name.toUpperCase();
    return {
      id: room.id,
      name,
      roomId: room.id,
      kind: room.kind,
      cap: room.cap,
      x: room.x,
      y: room.y,
      w: room.w,
      h: room.h,
      plaque,
    };
  });
}

/** Active Regions for a MapDoc (compiled `regions`, or legacy room fallback). */
export function docRegions(doc: Pick<MapDoc, "rooms" | "regions">): Region[] {
  return activeRegions(doc.rooms, doc.regions ?? []);
}

/// NAV collision: block every 16px cell that touches a wall rect
/// inflated by R. Byte for byte the server's derivation.
export function navGrid(walls: Wall[], w: number, h: number, cs = CS, inflate = R) {
  const nx = Math.ceil(w / cs);
  const ny = Math.ceil(h / cs);
  const cells = new Uint8Array(nx * ny);
  for (let gy = 0; gy < ny; gy++) {
    for (let gx = 0; gx < nx; gx++) {
      const cx = gx * cs;
      const cy = gy * cs;
      for (const wall of walls) {
        if (
          Math.max(wall.x - inflate, cx) < Math.min(wall.x + wall.w + inflate, cx + cs) &&
          Math.max(wall.y - inflate, cy) < Math.min(wall.y + wall.h + inflate, cy + cs)
        ) {
          cells[gy * nx + gx] = 1;
          break;
        }
      }
    }
  }
  return { nx, ny, cells };
}

export interface Golden {
  schema?: string;
  walls?: number[][];
  solids?: number[][];
  nav: { nx: number; ny: number; cells: string };
}

/// Base64-encode Uint8Array (golden fixture comparison).
export function b64encode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function rectTuples(rects: Wall[]): number[][] {
  return rects.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)]);
}

/// The parity gate client-side: derived walls/solids/nav grid must equal the
/// fixture exactly.
export function assertMatchesGolden(doc: MapDoc, golden: Golden): string[] {
  const problems: string[] = [];
  const walls = deriveWalls(doc);
  const solids: Wall[] = (doc.solids ?? []).map((s) => ({ ...s }));
  const collision = deriveCollision(doc);
  const { nx, ny, cells } = navGrid(collision, doc.size.w, doc.size.h);
  if (golden.walls && JSON.stringify(rectTuples(walls)) !== JSON.stringify(golden.walls)) {
    problems.push(MAP_COMPILER_ERRORS.wallsDrifted);
  }
  if (golden.solids && JSON.stringify(rectTuples(solids)) !== JSON.stringify(golden.solids)) {
    problems.push(MAP_COMPILER_ERRORS.solidsDrifted);
  }
  if (nx !== golden.nav.nx || ny !== golden.nav.ny || b64encode(cells) !== golden.nav.cells) {
    problems.push(MAP_COMPILER_ERRORS.navGridDrifted(nx, ny, golden.nav.nx, golden.nav.ny));
  }
  return problems;
}
