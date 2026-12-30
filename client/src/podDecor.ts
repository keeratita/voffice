// Pure, framework-free Home pod decoration helpers shared between the live
// dirty-rect renderer, controller, ghost preview and unit tests. Geometry and
// validation mirror `server/src/app/space/pod_decor.rs`; server remains authority.

import { SIDE_WALL_WIDTH } from "./contracts/layout-rules.generated";
import { POD_DECOR_CATALOG } from "./contracts/pod-decor.generated";
import { PROP_CATALOG } from "./contracts/prop-catalog.generated";
import type { Room, Wall } from "./map/types";
import { northFaceHeight } from "./map/stack/backdrop";
import type { Facing, LayoutFixtures, PropFixture, SeatFixture } from "./map/stack/layoutFixtures";
import { facingYaw } from "./map/stack/seats";
import { LIMITS } from "./wire";
import type {
  PodDecorDoc,
  PodGroundItemWire,
  PodRugWire,
  PodTabletopItemWire,
  PodWallItemWire,
} from "./wire";

export const DOOR_KEEP_OUT_DEPTH = 32;
export const WALL_BAND_PAD = 2;
export const BFS_CELL = 16;
export const COLLIDER_R = 10;

export type PodDecorObjectId = keyof typeof POD_DECOR_CATALOG.objects;

export interface PodDecorBounds {
  room: Wall;
  northFace: number;
  floor: Wall;
  wall: Wall;
  doorKeepOuts: Wall[];
  northDoorGaps: Array<[number, number]>;
}

export interface PodBaseProps {
  desk: PropFixture | null;
  chair: PropFixture | null;
  chairSeat: SeatFixture | null;
  plant: PropFixture | null;
  wallArt: PropFixture | null;
  tabletop: PropFixture[];
}

export interface PodDecorValidation {
  ok: boolean;
  reason?: string;
  code?: "pod_decor_invalid" | "pod_decor_occupied" | "pod_decor_blocked_path";
}

export function emptyPodDecorDoc(): PodDecorDoc {
  return {
    v: 1,
    floorTheme: null,
    rug: null,
    baseChairAccent: null,
    basePlantVariant: null,
    hideBaseWallArt: false,
    hideBasePlant: false,
    hiddenBaseProps: [],
    wall: [],
    tabletop: [],
    ground: [],
  };
}

export function clonePodDecorDoc(doc: PodDecorDoc): PodDecorDoc {
  return {
    v: 1,
    floorTheme: doc.floorTheme ?? null,
    rug: doc.rug ? { ...doc.rug } : null,
    baseChairAccent: doc.baseChairAccent ?? null,
    basePlantVariant: doc.basePlantVariant ?? null,
    hideBaseWallArt: !!doc.hideBaseWallArt,
    hideBasePlant: !!doc.hideBasePlant,
    hiddenBaseProps: [...(doc.hiddenBaseProps ?? [])],
    wall: (doc.wall ?? []).map((w) => ({ ...w })),
    tabletop: (doc.tabletop ?? []).map((t) => ({ ...t })),
    ground: (doc.ground ?? []).map((g) => ({ ...g })),
  };
}

function roomDoors(room: Room): Array<{ side: string; width: number; offset: number }> {
  if (Array.isArray(room.doors) && room.doors.length > 0) {
    return room.doors.map((d) => ({ side: d.side, width: d.width, offset: d.offset ?? 0 }));
  }
  if (room.door && room.doorW > 0) {
    return [{ side: room.door, width: room.doorW, offset: 0 }];
  }
  return [];
}

/** Room-relative editable bounds derived strictly from physical `Room` (never `Region`). */
export function podEditableBounds(room: Room): PodDecorBounds {
  const nf = Math.min(room.h, northFaceHeight(room.kind, room.northFace));
  const sw = SIDE_WALL_WIDTH;
  const doorKeepOuts: Wall[] = [];
  const northDoorGaps: Array<[number, number]> = [];
  for (const d of roomDoors(room)) {
    const cx = room.w / 2 + d.offset;
    const cy = room.h / 2 + d.offset;
    if (d.side === "north") {
      doorKeepOuts.push({ x: cx - d.width / 2, y: nf, w: d.width, h: DOOR_KEEP_OUT_DEPTH });
      northDoorGaps.push([cx - d.width / 2, cx + d.width / 2]);
    } else if (d.side === "south") {
      doorKeepOuts.push({
        x: cx - d.width / 2,
        y: room.h - DOOR_KEEP_OUT_DEPTH,
        w: d.width,
        h: DOOR_KEEP_OUT_DEPTH,
      });
    } else if (d.side === "west") {
      doorKeepOuts.push({ x: sw, y: cy - d.width / 2, w: DOOR_KEEP_OUT_DEPTH, h: d.width });
    } else if (d.side === "east") {
      doorKeepOuts.push({
        x: room.w - sw - DOOR_KEEP_OUT_DEPTH,
        y: cy - d.width / 2,
        w: DOOR_KEEP_OUT_DEPTH,
        h: d.width,
      });
    }
  }
  return {
    room: { x: room.x, y: room.y, w: room.w, h: room.h },
    northFace: nf,
    floor: {
      x: sw,
      y: nf,
      w: Math.max(0, room.w - 2 * sw),
      h: Math.max(0, room.h - nf),
    },
    wall: {
      x: WALL_BAND_PAD,
      y: WALL_BAND_PAD,
      w: Math.max(0, room.w - 2 * WALL_BAND_PAD),
      h: Math.max(0, nf - 2 * WALL_BAND_PAD),
    },
    doorKeepOuts,
    northDoorGaps,
  };
}

export function extractPodBaseProps(room: Room, fixtures: LayoutFixtures): PodBaseProps {
  let desk: PropFixture | null = null;
  let chair: PropFixture | null = null;
  let plant: PropFixture | null = null;
  let wallArt: PropFixture | null = null;
  const tabletop: PropFixture[] = [];
  for (const p of fixtures.props) {
    if (p.zone !== room.id) continue;
    if (p.object === "desk" && !desk) desk = p;
    else if (p.object === "chair" && !chair) chair = p;
    else if (p.object === "plant_small" && !plant) plant = p;
    else if (p.surface === "wall" && !wallArt) wallArt = p;
    else if (p.surface === "tabletop") tabletop.push(p);
  }
  const chairSeat = chair
    ? (fixtures.seats.find((s) => s.objectId === chair!.id) ?? null)
    : null;
  return { desk, chair, chairSeat, plant, wallArt, tabletop };
}

export function gridSnap(x: number, y: number, step: number): { x: number; y: number } {
  if (step <= 0) return { x: Math.round(x), y: Math.round(y) };
  return {
    x: Math.round(x / step) * step,
    y: Math.round(y / step) * step,
  };
}

export function orientedFootprint(object: string, facing?: string | null): { w: number; h: number } {
  const prop = PROP_CATALOG[object];
  const w = prop?.footprint?.w ?? 0;
  const h = prop?.footprint?.h ?? 0;
  if (prop?.footprintRotates && (facing === "east" || facing === "west")) {
    return { w: h, h: w };
  }
  return { w, h };
}

function rectsOverlap(a: Wall, b: Wall): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function rectInside(inner: Wall, outer: Wall): boolean {
  const eps = 0.01;
  return (
    inner.x >= outer.x - eps &&
    inner.y >= outer.y - eps &&
    inner.x + inner.w <= outer.x + outer.w + eps &&
    inner.y + inner.h <= outer.y + outer.h + eps
  );
}

function circleOverlapsRect(x: number, y: number, r: number, rect: Wall): boolean {
  const cx = Math.max(rect.x, Math.min(x, rect.x + rect.w));
  const cy = Math.max(rect.y, Math.min(y, rect.y + rect.h));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy < r * r;
}

function localRectOf(room: Room, prop: PropFixture): Wall {
  return {
    x: prop.rect.x - room.x,
    y: prop.rect.y - room.y,
    w: prop.rect.w,
    h: prop.rect.h,
  };
}

function rotateOffset(dx: number, dy: number, facing: Facing): [number, number] {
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

function standVector(facing: Facing, mode: string, dist: number): [number, number] {
  const base: [number, number] =
    facing === "north" ? [0, 1] : facing === "south" ? [0, -1] : facing === "east" ? [-1, 0] : [1, 0];
  const sign = mode === "front" ? -1 : 1;
  return [base[0] * dist * sign, base[1] * dist * sign];
}

export function buildPodDecorSeats(
  regionId: string,
  room: Room,
  decor: PodDecorDoc
): SeatFixture[] {
  const out: SeatFixture[] = [];
  for (const item of decor.ground ?? []) {
    const prop = PROP_CATALOG[item.object];
    if (!prop?.seats?.length) continue;
    const facing = (item.facing ?? "south") as Facing;
    const yaw = facingYaw(facing);
    for (const s of prop.seats) {
      const suffix = s.suffix || "seat";
      const id = `pd_${regionId}_${item.id}-${suffix}`.slice(0, 64);
      const [rx, ry] = rotateOffset(s.dx ?? 0, s.dy ?? 0, facing);
      const sx = room.x + item.x + rx;
      const sy = room.y + item.y + ry;
      const [sdx, sdy] = standVector(facing, s.standMode || "behind", s.standDistance || 24);
      const sitZ = s.seatSurface?.z ?? s.sitZ ?? 11;
      out.push({
        id,
        objectId: `pd_${regionId}_${item.id}`,
        label: s.label || item.object.replace(/_/g, " "),
        category: s.category || item.object,
        zone: regionId,
        sx,
        sy,
        sitX: sx,
        sitY: sy,
        sitZ,
        surfaceZ: s.seatSurface?.z,
        hasBackrest: s.seatSurface?.backrest,
        standX: sx + sdx,
        standY: sy + sdy,
        yaw,
        facing,
        hitR: s.hitR ?? 18,
        sitR: s.sitR ?? 15,
      });
    }
  }
  return out;
}

export function buildPodDecorSolids(room: Room, decor: PodDecorDoc): Wall[] {
  const out: Wall[] = [];
  for (const item of decor.ground ?? []) {
    const prop = PROP_CATALOG[item.object];
    if (!prop?.solid) continue;
    const { w, h } = orientedFootprint(item.object, item.facing);
    out.push({
      x: room.x + item.x - w / 2,
      y: room.y + item.y - h / 2,
      w,
      h,
    });
  }
  return out;
}

function bfsReachable(bounds: PodDecorBounds, solidsLocal: Wall[], targetsLocal: Array<[number, number]>): boolean {
  const cols = Math.max(1, Math.floor(bounds.floor.w / BFS_CELL));
  const rows = Math.max(1, Math.floor(bounds.floor.h / BFS_CELL));
  const center = (cx: number, cy: number): [number, number] => [
    bounds.floor.x + (cx + 0.5) * BFS_CELL,
    bounds.floor.y + (cy + 0.5) * BFS_CELL,
  ];
  const isBlocked = (cx: number, cy: number): boolean => {
    const [px, py] = center(cx, cy);
    return solidsLocal.some((s) => circleOverlapsRect(px, py, COLLIDER_R - 1, s));
  };
  const visited = new Uint8Array(cols * rows);
  const queue: Array<[number, number]> = [];
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const [px, py] = center(cx, cy);
      const inSeed = bounds.doorKeepOuts.some(
        (d) => px >= d.x && px <= d.x + d.w && py >= d.y && py <= d.y + d.h
      );
      if (inSeed && !isBlocked(cx, cy)) {
        const idx = cy * cols + cx;
        if (!visited[idx]) {
          visited[idx] = 1;
          queue.push([cx, cy]);
        }
      }
    }
  }
  if (queue.length === 0) return false;
  while (queue.length > 0) {
    const [cx, cy] = queue.shift()!;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
      const idx = ny * cols + nx;
      if (visited[idx] || isBlocked(nx, ny)) continue;
      visited[idx] = 1;
      queue.push([nx, ny]);
    }
  }
  for (const [tx, ty] of targetsLocal) {
    let ok = false;
    for (let cy = 0; cy < rows && !ok; cy++) {
      for (let cx = 0; cx < cols; cx++) {
        if (!visited[cy * cols + cx]) continue;
        const [px, py] = center(cx, cy);
        if (Math.hypot(px - tx, py - ty) <= BFS_CELL + COLLIDER_R + 4) {
          ok = true;
          break;
        }
      }
    }
    if (!ok) return false;
  }
  return true;
}

export function validatePodDecor(
  doc: PodDecorDoc,
  room: Room,
  base: PodBaseProps,
  priorSolidsGlobal: Wall[] = [],
  participantsGlobal: Array<{ x: number; y: number }> = []
): PodDecorValidation {
  if (doc.v !== 1) return { ok: false, code: "pod_decor_invalid", reason: "Unsupported layout version" };
  const bytes = new TextEncoder().encode(JSON.stringify(doc)).length;
  if (bytes > LIMITS.podDecorMaxBytes) {
    return { ok: false, code: "pod_decor_invalid", reason: "Too much decor data" };
  }
  if (doc.floorTheme && !POD_DECOR_CATALOG.floorThemes.includes(doc.floorTheme)) {
    return { ok: false, code: "pod_decor_invalid", reason: "Unknown carpet theme" };
  }
  if (doc.baseChairAccent && !POD_DECOR_CATALOG.accentKeys.includes(doc.baseChairAccent)) {
    return { ok: false, code: "pod_decor_invalid", reason: "Unknown chair accent" };
  }
  if (doc.basePlantVariant && !POD_DECOR_CATALOG.plantVariants.includes(doc.basePlantVariant)) {
    return { ok: false, code: "pod_decor_invalid", reason: "Unknown plant style" };
  }
  const hiddenList = doc.hiddenBaseProps ?? [];
  if (hiddenList.length > LIMITS.podDecorMaxTabletop) {
    return { ok: false, code: "pod_decor_invalid", reason: "Too many hidden items" };
  }
  const allowedBaseIds = new Set(base.tabletop.map((p) => p.id));
  const seenHidden = new Set<string>();
  for (const id of hiddenList) {
    if (!id || seenHidden.has(id) || !allowedBaseIds.has(id)) {
      return { ok: false, code: "pod_decor_invalid", reason: "Unknown default desk item" };
    }
    seenHidden.add(id);
  }

  const bounds = podEditableBounds(room);
  if (doc.rug) {
    const rug: PodRugWire = doc.rug;
    if (
      !POD_DECOR_CATALOG.rugPatterns.includes(rug.pattern) ||
      !POD_DECOR_CATALOG.floorThemes.includes(rug.theme) ||
      rug.w < POD_DECOR_CATALOG.rugMinSize.w ||
      rug.h < POD_DECOR_CATALOG.rugMinSize.h ||
      !rectInside({ x: rug.x, y: rug.y, w: rug.w, h: rug.h }, bounds.floor)
    ) {
      return { ok: false, code: "pod_decor_invalid", reason: "Rug must stay inside the pod floor" };
    }
  }

  if ((doc.wall?.length ?? 0) > LIMITS.podDecorMaxWall) {
    return { ok: false, code: "pod_decor_invalid", reason: `Max ${LIMITS.podDecorMaxWall} wall items` };
  }
  if ((doc.ground?.length ?? 0) > LIMITS.podDecorMaxGround) {
    return { ok: false, code: "pod_decor_invalid", reason: `Max ${LIMITS.podDecorMaxGround} floor items` };
  }
  if ((doc.tabletop?.length ?? 0) > LIMITS.podDecorMaxTabletop) {
    return { ok: false, code: "pod_decor_invalid", reason: `Max ${LIMITS.podDecorMaxTabletop} tabletop items` };
  }

  const seenIds = new Set<string>();
  const wallRects: Wall[] = [];
  if (!doc.hideBaseWallArt && base.wallArt) wallRects.push(localRectOf(room, base.wallArt));
  for (const item of (doc.wall ?? []) as PodWallItemWire[]) {
    if (!item.id || seenIds.has(item.id)) return { ok: false, code: "pod_decor_invalid", reason: "Duplicate wall item id" };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "wall" || !prop?.footprint) {
      return { ok: false, code: "pod_decor_invalid", reason: "Unsupported wall item" };
    }
    const r: Wall = { x: item.x, y: item.y, w: prop.footprint.w, h: prop.footprint.h };
    if (!rectInside(r, bounds.wall)) {
      return { ok: false, code: "pod_decor_invalid", reason: "Wall item must fit on the north wall" };
    }
    for (const [g0, g1] of bounds.northDoorGaps) {
      if (r.x < g1 && r.x + r.w > g0) {
        return { ok: false, code: "pod_decor_invalid", reason: "Can't cover the doorway" };
      }
    }
    if (wallRects.some((w) => rectsOverlap(r, w))) {
      return { ok: false, code: "pod_decor_invalid", reason: "Overlaps another wall item" };
    }
    wallRects.push(r);
  }

  const fixedSolids: Wall[] = [];
  if (base.desk) fixedSolids.push(localRectOf(room, base.desk));
  if (!doc.hideBasePlant && base.plant) fixedSolids.push(localRectOf(room, base.plant));
  const chairRect = base.chair ? localRectOf(room, base.chair) : null;
  const customSolids: Wall[] = [];
  const seatRects: Wall[] = [];
  const supports = new Map<string, { w: number; h: number; cap: number }>();
  if (base.desk) supports.set(base.desk.id, { w: base.desk.w, h: base.desk.h, cap: LIMITS.podDecorMaxDeskItems });
  const bfsTargets: Array<[number, number]> = [];
  if (base.chairSeat) bfsTargets.push([base.chairSeat.standX - room.x, base.chairSeat.standY - room.y]);

  for (const item of (doc.ground ?? []) as PodGroundItemWire[]) {
    if (!item.id || seenIds.has(item.id)) return { ok: false, code: "pod_decor_invalid", reason: "Duplicate floor item id" };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "ground" || !prop?.footprint) {
      return { ok: false, code: "pod_decor_invalid", reason: "Unsupported floor item" };
    }
    const { w, h } = orientedFootprint(item.object, item.facing);
    const r: Wall = { x: item.x - w / 2, y: item.y - h / 2, w, h };
    if (!rectInside(r, bounds.floor)) {
      return { ok: false, code: "pod_decor_invalid", reason: "Keep furniture inside the pod floor" };
    }
    if (fixedSolids.some((s) => rectsOverlap(r, s)) || customSolids.some((s) => rectsOverlap(r, s))) {
      return { ok: false, code: "pod_decor_invalid", reason: "Overlaps existing furniture" };
    }
    if (chairRect && rectsOverlap(r, chairRect)) {
      return { ok: false, code: "pod_decor_invalid", reason: "Overlaps the desk chair" };
    }
    if (prop.solid) {
      if (bounds.doorKeepOuts.some((k) => rectsOverlap(r, k))) {
        return { ok: false, code: "pod_decor_invalid", reason: "Keep the doorway clear" };
      }
      if (seatRects.some((s) => rectsOverlap(r, s))) {
        return { ok: false, code: "pod_decor_invalid", reason: "Overlaps seating" };
      }
      const global: Wall = { x: room.x + r.x, y: room.y + r.y, w: r.w, h: r.h };
      const existed = priorSolidsGlobal.some(
        (p) => Math.abs(p.x - global.x) < 0.01 && Math.abs(p.y - global.y) < 0.01 && Math.abs(p.w - global.w) < 0.01 && Math.abs(p.h - global.h) < 0.01
      );
      if (!existed && participantsGlobal.some((p) => circleOverlapsRect(p.x, p.y, COLLIDER_R, global))) {
        return { ok: false, code: "pod_decor_occupied", reason: "Move people out of that spot first" };
      }
      customSolids.push(r);
      if (entry.supportsTabletop) supports.set(item.id, { w, h, cap: LIMITS.podDecorMaxSideItems });
    } else {
      if (seatRects.some((s) => rectsOverlap(r, s))) {
        return { ok: false, code: "pod_decor_invalid", reason: "Overlaps seating" };
      }
      seatRects.push(r);
    }
  }

  for (const s of buildPodDecorSeats(room.id, room, doc)) {
    bfsTargets.push([s.standX - room.x, s.standY - room.y]);
  }

  const supportCounts = new Map<string, number>();
  for (const item of (doc.tabletop ?? []) as PodTabletopItemWire[]) {
    if (!item.id || seenIds.has(item.id)) return { ok: false, code: "pod_decor_invalid", reason: "Duplicate tabletop item id" };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "tabletop" || !prop?.footprint) {
      return { ok: false, code: "pod_decor_invalid", reason: "Unsupported tabletop item" };
    }
    const sup = supports.get(item.support);
    if (!sup) return { ok: false, code: "pod_decor_invalid", reason: "No table under that item" };
    const nextCount = (supportCounts.get(item.support) ?? 0) + 1;
    if (nextCount > sup.cap) return { ok: false, code: "pod_decor_invalid", reason: `Max ${sup.cap} items on that surface` };
    supportCounts.set(item.support, nextCount);
    if (
      Math.abs(item.dx) + prop.footprint.w / 2 > sup.w / 2 + 0.01 ||
      Math.abs(item.dy) + prop.footprint.h / 2 > sup.h / 2 + 0.01
    ) {
      return { ok: false, code: "pod_decor_invalid", reason: "Item must fit on the tabletop" };
    }
  }

  if (customSolids.length > 0 || (doc.ground ?? []).length > 0) {
    if (!bfsReachable(bounds, [...fixedSolids, ...customSolids], bfsTargets)) {
      return { ok: false, code: "pod_decor_blocked_path", reason: "Keep a clear path from the door" };
    }
  }
  return { ok: true };
}

export function makeDecorItemId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}
