// Pure, framework-free Home pod decoration helpers shared between the live
// dirty-rect renderer, controller, ghost preview and unit tests. Geometry and
// validation mirror `server/src/app/space/pod_decor.rs`; server remains authority.

import { SIDE_WALL_WIDTH } from "./contracts/layout-rules.generated";
import { POD_DECOR_CATALOG } from "./contracts/pod-decor.generated";
import { PROP_CATALOG } from "./contracts/prop-catalog.generated";
import { COLLIDER, roomDoors } from "./map/geometry";
import { deriveSeatAnchor } from "./map/seatAnchor";
import type { Room, Wall } from "./map/types";
import { northFaceHeight } from "./map/stack/backdrop";
import type { Facing, LayoutFixtures, PropFixture, SeatFixture } from "./map/stack/layoutFixtures";
import { POD_DECOR_ERRORS, POD_DECOR_LABELS } from "./podDecorMessages";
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
export const COLLIDER_R = COLLIDER;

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

export interface PodDecorBucketCapacity {
  used: number;
  max: number;
  full: boolean;
  nearLimit: boolean;
}

export interface PodDecorSupportCapacity extends PodDecorBucketCapacity {
  id: string;
  label: string;
}

export interface PodDecorCapacitySummary {
  floor: PodDecorBucketCapacity;
  wall: PodDecorBucketCapacity;
  tabletop: PodDecorBucketCapacity;
  bySupport: Record<string, PodDecorSupportCapacity>;
}

function makeBucketCapacity(used: number, max: number): PodDecorBucketCapacity {
  return {
    used,
    max,
    full: used >= max,
    nearLimit: max - used <= 2,
  };
}

export function isPodDecorCustomized(doc: PodDecorDoc | null | undefined): boolean {
  if (!doc) return false;
  return Boolean(
    doc.floorTheme ||
    doc.rug ||
    doc.baseChairAccent ||
    doc.basePlantVariant ||
    doc.hideBaseWallArt ||
    doc.hideBasePlant ||
    doc.hideBaseChair ||
    doc.baseDeskPos ||
    (doc.hiddenBaseProps?.length ?? 0) > 0 ||
    (doc.wall?.length ?? 0) > 0 ||
    (doc.tabletop?.length ?? 0) > 0 ||
    (doc.ground?.length ?? 0) > 0
  );
}

export function describePodDecorClearSummary(doc: PodDecorDoc | null | undefined): string[] {
  if (!doc) return [];
  const items: string[] = [];
  if (doc.floorTheme) items.push(POD_DECOR_LABELS.clearSummary.customCarpetTheme);
  if (doc.rug) items.push(POD_DECOR_LABELS.clearSummary.areaRug);
  if (doc.baseChairAccent) items.push(POD_DECOR_LABELS.clearSummary.podChairColor);
  if (doc.basePlantVariant) items.push(POD_DECOR_LABELS.clearSummary.basePlantStyle);
  if (doc.baseDeskPos) items.push(POD_DECOR_LABELS.clearSummary.movedPodDesk);
  const groundCount = doc.ground?.length ?? 0;
  if (groundCount > 0) items.push(POD_DECOR_LABELS.clearSummary.floorItems(groundCount));
  const wallCount = doc.wall?.length ?? 0;
  if (wallCount > 0) items.push(POD_DECOR_LABELS.clearSummary.wallItems(wallCount));
  const tabletopCount = doc.tabletop?.length ?? 0;
  if (tabletopCount > 0) items.push(POD_DECOR_LABELS.clearSummary.deskItems(tabletopCount));
  const hiddenCount =
    (doc.hideBaseWallArt ? 1 : 0) +
    (doc.hideBasePlant ? 1 : 0) +
    (doc.hideBaseChair ? 1 : 0) +
    (doc.hiddenBaseProps?.length ?? 0);
  if (hiddenCount > 0) {
    items.push(POD_DECOR_LABELS.clearSummary.revealHiddenDefaults(hiddenCount));
  }
  return items;
}

export function computePodDecorCapacity(
  doc: PodDecorDoc | null | undefined,
  baseDeskId: string | null,
  supports: readonly { id: string; label: string }[]
): PodDecorCapacitySummary {
  const floorUsed = doc?.ground?.length ?? 0;
  const wallUsed = doc?.wall?.length ?? 0;
  const tabletopUsed = doc?.tabletop?.length ?? 0;
  const supportCounts = new Map<string, number>();
  for (const item of doc?.tabletop ?? []) {
    supportCounts.set(item.support, (supportCounts.get(item.support) ?? 0) + 1);
  }
  const bySupport: Record<string, PodDecorSupportCapacity> = {};
  for (const sup of supports) {
    const max = sup.id === baseDeskId ? LIMITS.podDecorMaxDeskItems : LIMITS.podDecorMaxSideItems;
    const used = supportCounts.get(sup.id) ?? 0;
    bySupport[sup.id] = {
      id: sup.id,
      label: sup.label,
      ...makeBucketCapacity(used, max),
    };
  }
  return {
    floor: makeBucketCapacity(floorUsed, LIMITS.podDecorMaxGround),
    wall: makeBucketCapacity(wallUsed, LIMITS.podDecorMaxWall),
    tabletop: makeBucketCapacity(tabletopUsed, LIMITS.podDecorMaxTabletop),
    bySupport,
  };
}

/**
 * Single source of truth for placement capacity blocking copy shared by
 * `PodDecorController`, `PodDecorPanelComponent`, and `pod-decor-catalog`.
 */
export function podDecorCapacityBlockReason(
  cap: PodDecorCapacitySummary,
  kind: "ground" | "wall" | "tabletop",
  supportId?: string | null,
  actionVerb = "place another"
): string | null {
  if (kind === "wall" && cap.wall.full) {
    return POD_DECOR_ERRORS.wallLimitReached(cap.wall.used, cap.wall.max, actionVerb);
  }
  if (kind === "ground" && cap.floor.full) {
    return POD_DECOR_ERRORS.floorLimitReached(cap.floor.used, cap.floor.max, actionVerb);
  }
  if (kind === "tabletop") {
    if (cap.tabletop.full) {
      return POD_DECOR_ERRORS.deskLimitReached(cap.tabletop.used, cap.tabletop.max);
    }
    const supInfo = supportId ? cap.bySupport[supportId] : undefined;
    if (supInfo?.full) {
      return POD_DECOR_ERRORS.supportFull(supInfo.label, supInfo.used, supInfo.max);
    }
  }
  return null;
}

/** Short capacity pill label for a placement surface, shown when near or at limit. */
export function podDecorCapacityBadge(
  cap: PodDecorCapacitySummary,
  kind: "ground" | "wall" | "tabletop",
  supportId?: string | null
): string | null {
  if (kind === "wall") {
    return cap.wall.nearLimit || cap.wall.full
      ? POD_DECOR_LABELS.capacity.wall(cap.wall.used, cap.wall.max)
      : null;
  }
  if (kind === "ground") {
    return cap.floor.nearLimit || cap.floor.full
      ? POD_DECOR_LABELS.capacity.floor(cap.floor.used, cap.floor.max)
      : null;
  }
  const supCap = supportId ? cap.bySupport[supportId] : undefined;
  if (cap.tabletop.full) return POD_DECOR_LABELS.capacity.desk(cap.tabletop.used, cap.tabletop.max);
  if (supCap?.full || supCap?.nearLimit) {
    return POD_DECOR_LABELS.capacity.support(supCap.label, supCap.used, supCap.max);
  }
  return cap.tabletop.nearLimit
    ? POD_DECOR_LABELS.capacity.desk(cap.tabletop.used, cap.tabletop.max)
    : null;
}

/** Return only local-room doorway keep-out rects within `margin` px of `localRect`. */
export function relevantDoorKeepOuts(bounds: PodDecorBounds, localRect: Wall, margin = 12): Wall[] {
  const expanded: Wall = {
    x: localRect.x - margin,
    y: localRect.y - margin,
    w: localRect.w + margin * 2,
    h: localRect.h + margin * 2,
  };
  return bounds.doorKeepOuts.filter((k) => rectsOverlap(expanded, k));
}

/** Return local-room north-door wall keep-out rects within `margin` px of `localWallRect`. */
export function relevantNorthDoorGaps(
  bounds: PodDecorBounds,
  localWallRect: Wall,
  margin = 8
): Wall[] {
  const out: Wall[] = [];
  for (const [g0, g1] of bounds.northDoorGaps) {
    if (localWallRect.x - margin < g1 && localWallRect.x + localWallRect.w + margin > g0) {
      out.push({ x: g0, y: bounds.wall.y, w: g1 - g0, h: bounds.wall.h });
    }
  }
  return out;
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
    hideBaseChair: false,
    baseDeskPos: null,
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
    hideBaseChair: !!doc.hideBaseChair,
    baseDeskPos: doc.baseDeskPos ? { x: doc.baseDeskPos.x, y: doc.baseDeskPos.y } : null,
    hiddenBaseProps: [...(doc.hiddenBaseProps ?? [])],
    wall: (doc.wall ?? []).map((w) => ({ ...w })),
    tabletop: (doc.tabletop ?? []).map((t) => ({ ...t })),
    ground: (doc.ground ?? []).map((g) => ({ ...g })),
  };
}

/** Room-relative editable bounds derived strictly from physical `Room` (never `Region`). */
export function podEditableBounds(room: Room): PodDecorBounds {
  const nf = Math.min(room.h, northFaceHeight(room.kind, room.northFace));
  const sw = SIDE_WALL_WIDTH;
  const doorKeepOuts: Wall[] = [];
  const northDoorGaps: Array<[number, number]> = [];
  // Reserve DOOR_KEEP_OUT_DEPTH inside each doorway so solid furniture cannot block entry.
  for (const d of roomDoors(room)) {
    const offset = d.offset ?? 0;
    const cx = room.w / 2 + offset;
    const cy = room.h / 2 + offset;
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
  const chairSeat = chair ? (fixtures.seats.find((s) => s.objectId === chair!.id) ?? null) : null;
  return { desk, chair, chairSeat, plant, wallArt, tabletop };
}

export function gridSnap(x: number, y: number, step: number): { x: number; y: number } {
  if (step <= 0) return { x: Math.round(x), y: Math.round(y) };
  return {
    x: Math.round(x / step) * step,
    y: Math.round(y / step) * step,
  };
}

export function orientedFootprint(
  object: string,
  facing?: string | null
): { w: number; h: number } {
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

function sameRect(a: Wall, b: Wall): boolean {
  return (
    Math.abs(a.x - b.x) < 0.01 &&
    Math.abs(a.y - b.y) < 0.01 &&
    Math.abs(a.w - b.w) < 0.01 &&
    Math.abs(a.h - b.h) < 0.01
  );
}

// Absent or null baseDeskPos keeps legacy docs anchored to the authored room desk position.
export function baseDeskPosLocal(
  room: Room,
  base: PodBaseProps,
  doc: PodDecorDoc | null | undefined
): { x: number; y: number } | null {
  if (!base.desk) return null;
  if (doc?.baseDeskPos) return { x: doc.baseDeskPos.x, y: doc.baseDeskPos.y };
  return { x: base.desk.x - room.x, y: base.desk.y - room.y };
}

function localRectOf(room: Room, prop: PropFixture): Wall {
  return {
    x: prop.rect.x - room.x,
    y: prop.rect.y - room.y,
    w: prop.rect.w,
    h: prop.rect.h,
  };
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
    for (const s of prop.seats) {
      const suffix = s.suffix || "seat";
      const id = `pd_${regionId}_${item.id}-${suffix}`.slice(0, 64);
      const anchor = deriveSeatAnchor({
        propX: room.x + item.x,
        propY: room.y + item.y,
        facing,
        slot: s,
        rotateSlotOffset: true,
      });
      out.push({
        id,
        objectId: `pd_${regionId}_${item.id}`,
        label: s.label || item.object.replace(/_/g, " "),
        category: s.category || item.object,
        zone: regionId,
        ...anchor,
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

// Verify every reachable seat stand point remains connected to a doorway keep-out on the BFS grid.
function bfsReachable(
  bounds: PodDecorBounds,
  solidsLocal: Wall[],
  targetsLocal: Array<[number, number]>
): boolean {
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
    for (const [dx, dy] of [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ] as const) {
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
  if (doc.v !== 1)
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unsupportedVersion };
  const bytes = new TextEncoder().encode(JSON.stringify(doc)).length;
  if (bytes > LIMITS.podDecorMaxBytes) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.tooMuchData };
  }
  if (doc.floorTheme && !POD_DECOR_CATALOG.floorThemes.includes(doc.floorTheme)) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unknownCarpetTheme };
  }
  if (doc.baseChairAccent && !POD_DECOR_CATALOG.accentKeys.includes(doc.baseChairAccent)) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unknownChairAccent };
  }
  if (doc.basePlantVariant && !POD_DECOR_CATALOG.plantVariants.includes(doc.basePlantVariant)) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unknownPlantStyle };
  }
  const hiddenList = doc.hiddenBaseProps ?? [];
  if (hiddenList.length > LIMITS.podDecorMaxTabletop) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.tooManyHiddenItems };
  }
  const allowedBaseIds = new Set(base.tabletop.map((p) => p.id));
  const seenHidden = new Set<string>();
  for (const id of hiddenList) {
    if (!id || seenHidden.has(id) || !allowedBaseIds.has(id)) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.unknownDefaultDeskItem,
      };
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
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.rugOutsideFloor };
    }
  }

  if ((doc.wall?.length ?? 0) > LIMITS.podDecorMaxWall) {
    return {
      ok: false,
      code: "pod_decor_invalid",
      reason: POD_DECOR_ERRORS.maxWallItems(LIMITS.podDecorMaxWall),
    };
  }
  if ((doc.ground?.length ?? 0) > LIMITS.podDecorMaxGround) {
    return {
      ok: false,
      code: "pod_decor_invalid",
      reason: POD_DECOR_ERRORS.maxFloorItems(LIMITS.podDecorMaxGround),
    };
  }
  if ((doc.tabletop?.length ?? 0) > LIMITS.podDecorMaxTabletop) {
    return {
      ok: false,
      code: "pod_decor_invalid",
      reason: POD_DECOR_ERRORS.maxTabletopItems(LIMITS.podDecorMaxTabletop),
    };
  }

  const seenIds = new Set<string>();
  const wallRects: Wall[] = [];
  if (!doc.hideBaseWallArt && base.wallArt) wallRects.push(localRectOf(room, base.wallArt));
  for (const item of (doc.wall ?? []) as PodWallItemWire[]) {
    if (!item.id || seenIds.has(item.id))
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.duplicateWallItemId,
      };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "wall" || !prop?.footprint) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unsupportedWallItem };
    }
    const r: Wall = { x: item.x, y: item.y, w: prop.footprint.w, h: prop.footprint.h };
    if (!rectInside(r, bounds.wall)) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.wallItemNorthWall,
      };
    }
    for (const [g0, g1] of bounds.northDoorGaps) {
      if (r.x < g1 && r.x + r.w > g0) {
        return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.cantCoverDoorway };
      }
    }
    if (wallRects.some((w) => rectsOverlap(r, w))) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsWallItem };
    }
    wallRects.push(r);
  }

  const fixedSolids: Wall[] = [];
  if (!doc.hideBasePlant && base.plant) fixedSolids.push(localRectOf(room, base.plant));
  const chairRect = base.chair && !doc.hideBaseChair ? localRectOf(room, base.chair) : null;
  if (doc.baseDeskPos) {
    if (!base.desk) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.noDefaultDesk };
    }
    if (!Number.isFinite(doc.baseDeskPos.x) || !Number.isFinite(doc.baseDeskPos.y)) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.invalidDeskPosition };
    }
    const baseDeskLocal = localRectOf(room, base.desk);
    const movedLocal: Wall = {
      x: doc.baseDeskPos.x - baseDeskLocal.w / 2,
      y: doc.baseDeskPos.y - baseDeskLocal.h / 2,
      w: baseDeskLocal.w,
      h: baseDeskLocal.h,
    };
    if (!rectInside(movedLocal, bounds.floor)) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.deskOutsideFloor };
    }
    if (bounds.doorKeepOuts.some((k) => rectsOverlap(movedLocal, k))) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.keepDoorwayClear };
    }
    if (fixedSolids.some((s) => rectsOverlap(movedLocal, s))) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsFurniture };
    }
    if (chairRect && rectsOverlap(movedLocal, chairRect)) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsDeskChair };
    }
    const movedGlobal: Wall = {
      x: room.x + movedLocal.x,
      y: room.y + movedLocal.y,
      w: movedLocal.w,
      h: movedLocal.h,
    };
    if (!sameRect(movedGlobal, base.desk.rect)) {
      // Allow unchanged pre-existing solids so unrelated edits succeed while a player overlaps one.
      const existed = priorSolidsGlobal.some((p) => sameRect(p, movedGlobal));
      if (
        !existed &&
        participantsGlobal.some((p) => circleOverlapsRect(p.x, p.y, COLLIDER_R, movedGlobal))
      ) {
        return {
          ok: false,
          code: "pod_decor_occupied",
          reason: POD_DECOR_ERRORS.movePeopleOut,
        };
      }
    }
    fixedSolids.push(movedLocal);
  } else if (base.desk) {
    fixedSolids.push(localRectOf(room, base.desk));
  }
  const customSolids: Wall[] = [];
  const seatRects: Wall[] = [];
  const supports = new Map<string, { w: number; h: number; cap: number }>();
  if (base.desk)
    supports.set(base.desk.id, {
      w: base.desk.w,
      h: base.desk.h,
      cap: LIMITS.podDecorMaxDeskItems,
    });
  const bfsTargets: Array<[number, number]> = [];
  if (base.chairSeat && !doc.hideBaseChair) {
    bfsTargets.push([base.chairSeat.standX - room.x, base.chairSeat.standY - room.y]);
  }

  for (const item of (doc.ground ?? []) as PodGroundItemWire[]) {
    if (!item.id || seenIds.has(item.id))
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.duplicateFloorItemId,
      };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "ground" || !prop?.footprint) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.unsupportedFloorItem,
      };
    }
    const { w, h } = orientedFootprint(item.object, item.facing);
    const r: Wall = { x: item.x - w / 2, y: item.y - h / 2, w, h };
    if (!rectInside(r, bounds.floor)) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.furnitureOutsideFloor,
      };
    }
    if (
      fixedSolids.some((s) => rectsOverlap(r, s)) ||
      customSolids.some((s) => rectsOverlap(r, s))
    ) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsFurniture };
    }
    if (chairRect && rectsOverlap(r, chairRect)) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsDeskChair };
    }
    if (prop.solid) {
      if (bounds.doorKeepOuts.some((k) => rectsOverlap(r, k))) {
        return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.keepDoorwayClear };
      }
      if (seatRects.some((s) => rectsOverlap(r, s))) {
        return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsSeating };
      }
      const global: Wall = { x: room.x + r.x, y: room.y + r.y, w: r.w, h: r.h };
      const existed = priorSolidsGlobal.some(
        (p) =>
          Math.abs(p.x - global.x) < 0.01 &&
          Math.abs(p.y - global.y) < 0.01 &&
          Math.abs(p.w - global.w) < 0.01 &&
          Math.abs(p.h - global.h) < 0.01
      );
      if (
        !existed &&
        participantsGlobal.some((p) => circleOverlapsRect(p.x, p.y, COLLIDER_R, global))
      ) {
        return {
          ok: false,
          code: "pod_decor_occupied",
          reason: POD_DECOR_ERRORS.movePeopleOut,
        };
      }
      customSolids.push(r);
      if (entry.supportsTabletop) supports.set(item.id, { w, h, cap: LIMITS.podDecorMaxSideItems });
    } else {
      if (seatRects.some((s) => rectsOverlap(r, s))) {
        return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsSeating };
      }
      seatRects.push(r);
    }
  }

  for (const s of buildPodDecorSeats(room.id, room, doc)) {
    bfsTargets.push([s.standX - room.x, s.standY - room.y]);
  }

  const supportCounts = new Map<string, number>();
  for (const item of (doc.tabletop ?? []) as PodTabletopItemWire[]) {
    if (!item.id || seenIds.has(item.id))
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.duplicateTabletopItemId,
      };
    seenIds.add(item.id);
    const entry = POD_DECOR_CATALOG.objects[item.object];
    const prop = PROP_CATALOG[item.object];
    if (!entry || entry.surface !== "tabletop" || !prop?.footprint) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.unsupportedTabletopItem,
      };
    }
    const sup = supports.get(item.support);
    if (!sup)
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.noTableUnderItem };
    const nextCount = (supportCounts.get(item.support) ?? 0) + 1;
    if (nextCount > sup.cap)
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.maxItemsOnSurface(sup.cap),
      };
    supportCounts.set(item.support, nextCount);
    if (
      Math.abs(item.dx) + prop.footprint.w / 2 > sup.w / 2 + 0.01 ||
      Math.abs(item.dy) + prop.footprint.h / 2 > sup.h / 2 + 0.01
    ) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.itemOutsideTabletop,
      };
    }
  }

  if (customSolids.length > 0 || (doc.ground ?? []).length > 0 || doc.baseDeskPos) {
    if (!bfsReachable(bounds, [...fixedSolids, ...customSolids], bfsTargets)) {
      return {
        ok: false,
        code: "pod_decor_blocked_path",
        reason: POD_DECOR_ERRORS.clearPathFromDoor,
      };
    }
  }
  return { ok: true };
}

export function makeDecorItemId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}
