// Pure, framework-free Home pod decoration helpers shared between the live
// dirty-rect renderer, controller, ghost preview and unit tests. Geometry and
// validation mirror `server/src/app/space/pod_decor.rs`; server remains authority.

import { SIDE_WALL_WIDTH } from "./contracts/layout-rules.generated";
import { POD_DECOR_CATALOG } from "./contracts/pod-decor.generated";
import { PROP_CATALOG } from "./contracts/prop-catalog.generated";
import { COLLIDER, innerBounds, SOUTH_CUTAWAY_HEIGHT } from "./map/geometry";
import { deriveSeatAnchor } from "./map/seatAnchor";
import type { MapDoc, Room, Wall } from "./map/types";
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

export const WALL_BAND_PAD = 2;
export const COLLIDER_R = COLLIDER;

const DESK_FACINGS = ["south", "west", "north", "east"] as const;
export type DeskFacing = (typeof DESK_FACINGS)[number];

export function isValidDeskFacing(value: string | null | undefined): value is DeskFacing {
  return (
    value === null || value === undefined || (DESK_FACINGS as readonly string[]).includes(value)
  );
}

/** Authored facing of the base pod desk; used as the unrotated default. */
export function defaultDeskFacing(base: PodBaseProps): DeskFacing {
  const authored = base.desk?.facing ?? "south";
  return (DESK_FACINGS as readonly string[]).includes(authored)
    ? (authored as DeskFacing)
    : "south";
}

/** Effective base-desk facing for the persisted decor overlay. */
export function baseDeskFacing(
  base: PodBaseProps,
  doc: PodDecorDoc | null | undefined
): DeskFacing {
  const override = doc?.baseDeskFacing;
  return typeof override === "string" && (DESK_FACINGS as readonly string[]).includes(override)
    ? (override as DeskFacing)
    : defaultDeskFacing(base);
}

/** Rotate a screen-space offset from one cardinal desk facing to another. */
export function rotateDeskOffset(
  dx: number,
  dy: number,
  from: DeskFacing,
  to: DeskFacing
): { x: number; y: number } {
  const yawOf = (facing: DeskFacing): number => {
    switch (facing) {
      case "south":
        return 0;
      case "west":
        return 90;
      case "north":
        return 180;
      case "east":
        return 270;
    }
  };
  const delta = (((yawOf(to) - yawOf(from)) % 360) + 360) % 360;
  if (delta === 0) return { x: dx, y: dy };
  if (delta === 90) return { x: -dy, y: dx };
  if (delta === 180) return { x: -dx, y: -dy };
  return { x: dy, y: -dx };
}

/** Footprint of the base desk in its current orientation (room-local coordinates). */
export function baseDeskFootprintLocal(
  room: Room,
  base: PodBaseProps,
  doc: PodDecorDoc | null | undefined
): Wall | null {
  if (!base.desk) return null;
  const pos = baseDeskPosLocal(room, base, doc);
  if (!pos) return null;
  const facing = baseDeskFacing(base, doc);
  const size = orientedFootprint(base.desk.object, facing);
  return {
    x: pos.x - size.w / 2,
    y: pos.y - size.h / 2,
    w: size.w,
    h: size.h,
  };
}

/** Rotated screen-space offset of an authored base-tabletop prop relative to desk center. */
export function baseTabletopOffset(
  base: PodBaseProps,
  doc: PodDecorDoc | null | undefined,
  tp: PropFixture
): { x: number; y: number } {
  if (!base.desk) return { x: 0, y: 0 };
  const dx = tp.x - base.desk.x;
  const dy = tp.y - base.desk.y;
  return rotateDeskOffset(dx, dy, defaultDeskFacing(base), baseDeskFacing(base, doc));
}

export function baseTabletopCenterLocal(
  room: Room,
  base: PodBaseProps,
  doc: PodDecorDoc | null | undefined,
  tp: PropFixture
): { x: number; y: number } | null {
  const deskPos = baseDeskPosLocal(room, base, doc);
  if (!deskPos || !base.desk) return null;
  const off = baseTabletopOffset(base, doc, tp);
  return { x: deskPos.x + off.x, y: deskPos.y + off.y };
}

export type PodDecorObjectId = keyof typeof POD_DECOR_CATALOG.objects;

export interface PodDecorBounds {
  room: Wall;
  northFace: number;
  floor: Wall;
  wall: Wall;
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
  code?: "pod_decor_invalid" | "pod_decor_occupied";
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
    doc.baseDeskFacing ||
    doc.baseDeskStyle ||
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
  if (doc.baseDeskStyle) items.push(POD_DECOR_LABELS.clearSummary.podDeskStyle);
  if (doc.baseDeskPos) items.push(POD_DECOR_LABELS.clearSummary.movedPodDesk);
  if (doc.baseDeskFacing) items.push(POD_DECOR_LABELS.clearSummary.rotatedPodDesk);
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
    baseDeskFacing: null,
    baseDeskStyle: null,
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
    baseDeskFacing: doc.baseDeskFacing ?? null,
    baseDeskStyle: doc.baseDeskStyle ?? null,
    hiddenBaseProps: [...(doc.hiddenBaseProps ?? [])],
    wall: (doc.wall ?? []).map((w) => ({ ...w })),
    tabletop: (doc.tabletop ?? []).map((t) => ({ ...t })),
    ground: (doc.ground ?? []).map((g) => ({ ...g })),
  };
}

export type PodBoundsMapContext = Pick<MapDoc, "rooms" | "wallThickness" | "bars">;

/**
 * Extra walkable room height extending south behind the room's outward south
 * wall (or behind a shared lower room's north wall up to its collision base).
 * Returns 0 when `mapDoc` is omitted or the room sits flush against the outer
 * south frame bar.
 */
export function podSouthFloorExtension(room: Room, mapDoc?: PodBoundsMapContext | null): number {
  if (!mapDoc) return 0;
  const wt = Math.max(0, Math.round(mapDoc.wallThickness));
  const hasOuterBars = !!mapDoc.bars && mapDoc.bars.length > 0;
  const outerSouthY = hasOuterBars ? innerBounds(mapDoc as MapDoc).maxY : Number.POSITIVE_INFINITY;
  if (
    hasOuterBars &&
    Number.isFinite(outerSouthY) &&
    Math.round(room.y + room.h) >= outerSouthY - 1
  ) {
    return 0;
  }
  const sharedBelow = mapDoc.rooms.find(
    (b) =>
      b !== room &&
      Math.min(room.x + room.w, b.x + b.w) > Math.max(room.x, b.x) &&
      Math.abs(b.y - (room.y + room.h) - wt) <= 1
  );
  const rBottom = sharedBelow
    ? sharedBelow.y + northFaceHeight(sharedBelow.kind, sharedBelow.northFace) - wt
    : room.y + room.h + SOUTH_CUTAWAY_HEIGHT;
  return Math.max(0, Math.round(rBottom - (room.y + room.h)));
}

/** Room-relative editable bounds covering the full walkable floor area (including
 * the south strip behind an outward south wall or shared lower north wall when
 * `mapDoc` is provided) while staying inset from side walls. */
export function podEditableBounds(room: Room, mapDoc?: PodBoundsMapContext | null): PodDecorBounds {
  const nf = Math.min(room.h, northFaceHeight(room.kind, room.northFace));
  const sw = SIDE_WALL_WIDTH;
  const southExt = podSouthFloorExtension(room, mapDoc);
  return {
    room: { x: room.x, y: room.y, w: room.w, h: room.h },
    northFace: nf,
    floor: {
      x: sw,
      y: nf,
      w: Math.max(0, room.w - 2 * sw),
      h: Math.max(0, room.h + southExt - nf),
    },
    wall: {
      x: WALL_BAND_PAD,
      y: WALL_BAND_PAD,
      w: Math.max(0, room.w - 2 * WALL_BAND_PAD),
      h: Math.max(0, nf - 2 * WALL_BAND_PAD),
    },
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

export function validatePodDecor(
  doc: PodDecorDoc,
  room: Room,
  base: PodBaseProps,
  priorSolidsGlobal: Wall[] = [],
  participantsGlobal: Array<{ x: number; y: number }> = [],
  mapDoc?: PodBoundsMapContext | null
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
  if (doc.baseDeskStyle && !POD_DECOR_CATALOG.accentKeys.includes(doc.baseDeskStyle)) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.unknownDeskStyle };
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

  if (
    doc.baseDeskFacing !== null &&
    doc.baseDeskFacing !== undefined &&
    !isValidDeskFacing(doc.baseDeskFacing)
  ) {
    return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.invalidDeskFacing };
  }

  const bounds = podEditableBounds(room, mapDoc);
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
    if (wallRects.some((w) => rectsOverlap(r, w))) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsWallItem };
    }
    wallRects.push(r);
  }

  const fixedSolids: Wall[] = [];
  if (!doc.hideBasePlant && base.plant) fixedSolids.push(localRectOf(room, base.plant));
  const chairRect = base.chair && !doc.hideBaseChair ? localRectOf(room, base.chair) : null;
  const deskFacingChanged = !!base.desk && baseDeskFacing(base, doc) !== defaultDeskFacing(base);
  const deskChanged = !!doc.baseDeskPos || deskFacingChanged;
  if (deskChanged) {
    if (!base.desk) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.noDefaultDesk };
    }
    if (
      doc.baseDeskPos &&
      (!Number.isFinite(doc.baseDeskPos.x) || !Number.isFinite(doc.baseDeskPos.y))
    ) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.invalidDeskPosition };
    }
    const baseDeskLocal = localRectOf(room, base.desk);
    const deskPos = doc.baseDeskPos ?? {
      x: baseDeskLocal.x + baseDeskLocal.w / 2,
      y: baseDeskLocal.y + baseDeskLocal.h / 2,
    };
    const deskSize = orientedFootprint(base.desk.object, baseDeskFacing(base, doc));
    const movedLocal: Wall = {
      x: deskPos.x - deskSize.w / 2,
      y: deskPos.y - deskSize.h / 2,
      w: deskSize.w,
      h: deskSize.h,
    };
    if (!rectInside(movedLocal, bounds.floor)) {
      return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.deskOutsideFloor };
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
  const supports = new Map<string, { w: number; h: number; cap: number; quarterTurn: boolean }>();
  if (base.desk) {
    const facing = baseDeskFacing(base, doc);
    const deskSize = orientedFootprint(base.desk.object, facing);
    supports.set(base.desk.id, {
      w: deskSize.w,
      h: deskSize.h,
      cap: LIMITS.podDecorMaxDeskItems,
      quarterTurn: facing === "east" || facing === "west",
    });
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
      if (entry.supportsTabletop) {
        const quarterTurn =
          !!prop.footprintRotates && (item.facing === "east" || item.facing === "west");
        supports.set(item.id, { w, h, cap: LIMITS.podDecorMaxSideItems, quarterTurn });
      }
    } else {
      if (seatRects.some((s) => rectsOverlap(r, s))) {
        return { ok: false, code: "pod_decor_invalid", reason: POD_DECOR_ERRORS.overlapsSeating };
      }
      seatRects.push(r);
    }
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
    const itemW = sup.quarterTurn ? prop.footprint.h : prop.footprint.w;
    const itemH = sup.quarterTurn ? prop.footprint.w : prop.footprint.h;
    if (
      Math.abs(item.dx) + itemW / 2 > sup.w / 2 + 0.01 ||
      Math.abs(item.dy) + itemH / 2 > sup.h / 2 + 0.01
    ) {
      return {
        ok: false,
        code: "pod_decor_invalid",
        reason: POD_DECOR_ERRORS.itemOutsideTabletop,
      };
    }
  }

  return { ok: true };
}

export function makeDecorItemId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}
