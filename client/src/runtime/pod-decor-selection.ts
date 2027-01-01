// Pure 9-kind selection strategy table for Home pod decoration editing.
//
// Each `SelectionAdapter` encapsulates existence, hit/projection bounds, and
// immutable-draft mutations (`update`, `rotate`, `nudge`, `moveTo`, `remove`,
// `restore`) without reading mutable controller fields. Promoting a room
// default item hides the base prop and appends an equivalent custom item in
// one step.

import { POD_DECOR_CATALOG } from "../contracts/pod-decor.generated";
import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { PodDecorSelection } from "../app/pod-decor/pod-decor-bridge";
import { accentForProp } from "../map/stack/compose";
import { decorVariantAssignments } from "../map/stack/decorCatalog";
import type { LayoutFixtures, PropFixture } from "../map/stack/layoutFixtures";
import { STACK_LIFT } from "../map/stack/volumes";
import type { MapDoc, Room, Wall } from "../map/types";
import {
  baseDeskFacing,
  baseDeskFootprintLocal,
  baseDeskPosLocal,
  baseTabletopCenterLocal,
  baseTabletopOffset,
  defaultDeskFacing,
  gridSnap,
  makeDecorItemId,
  orientedFootprint,
  podEditableBounds,
  rotateDeskOffset,
  validatePodDecor,
  type PodBaseProps,
} from "../podDecor";
import type { PodDecorDoc } from "../wire";
import type { SelectionAdapter, SelectionEditResult } from "./pod-decor-selection-types";

const FACING_ORDER = ["south", "west", "north", "east"] as const;

export interface PodDecorSelectionContext {
  room: Room;
  base: PodBaseProps;
  doc: PodDecorDoc;
  fixtures: LayoutFixtures;
  mapDoc?: MapDoc | null;
  supportCenter(
    doc: PodDecorDoc,
    base: PodBaseProps,
    supportId: string
  ): { x: number; y: number } | null;
  supportHeight(doc: PodDecorDoc, base: PodBaseProps, supportId: string): number;
  visualRectGround(
    object: string,
    variant: string | undefined,
    accent: string | undefined,
    propId: string,
    facing: string | null | undefined,
    lx: number,
    ly: number
  ): Wall;
  visualRectTabletop(
    object: string,
    variant: string | undefined,
    propId: string,
    sx: number,
    sy: number,
    supportH: number
  ): Wall;
}

function nextFacing(current: string | null | undefined): (typeof FACING_ORDER)[number] {
  const idx = FACING_ORDER.indexOf((current ?? "south") as (typeof FACING_ORDER)[number]);
  return FACING_ORDER[(idx + 1) % FACING_ORDER.length]!;
}

// Promotion hides the base prop and appends a custom item in one draft step
// so undo reverts both atomically.
function promoteBaseWallArt(
  next: PodDecorDoc,
  art: PropFixture,
  x: number,
  y: number,
  variantOverride?: string | null
): SelectionEditResult {
  const id = makeDecorItemId("w");
  const variant =
    variantOverride !== undefined
      ? (variantOverride ?? undefined)
      : (art.variant ?? POD_DECOR_CATALOG.objects[art.object]?.defaultVariant);
  next.hideBaseWallArt = true;
  next.wall = [...(next.wall ?? []), { id, object: art.object, variant, x, y }];
  return { changed: true, nextSelection: { kind: "wall", id } };
}

function promoteBasePlant(
  next: PodDecorDoc,
  plant: PropFixture,
  assignments: Map<string, string>,
  x: number,
  y: number
): SelectionEditResult {
  const id = makeDecorItemId("g");
  const variant =
    next.basePlantVariant ??
    plant.variant ??
    assignments.get(plant.id) ??
    POD_DECOR_CATALOG.objects.plant_small?.defaultVariant;
  next.hideBasePlant = true;
  next.basePlantVariant = null;
  next.ground = [...(next.ground ?? []), { id, object: "plant_small", variant, x, y }];
  return { changed: true, nextSelection: { kind: "ground", id } };
}

function promoteBaseTabletop(
  next: PodDecorDoc,
  deskId: string,
  tp: PropFixture,
  assignments: Map<string, string>,
  dx: number,
  dy: number,
  variantOverride?: string | null
): SelectionEditResult {
  const id = makeDecorItemId("t");
  const variant =
    variantOverride !== undefined
      ? (variantOverride ?? undefined)
      : (tp.variant ??
        assignments.get(tp.id) ??
        POD_DECOR_CATALOG.objects[tp.object]?.defaultVariant);
  next.hiddenBaseProps = [...new Set([...(next.hiddenBaseProps ?? []), tp.id])];
  next.tabletop = [
    ...(next.tabletop ?? []),
    { id, object: tp.object, variant, support: deskId, dx, dy },
  ];
  return { changed: true, nextSelection: { kind: "tabletop", id } };
}

export function resolvePodDecorSelection(
  ctx: PodDecorSelectionContext,
  sel: PodDecorSelection
): SelectionAdapter {
  const { room, base, doc, fixtures } = ctx;
  const assignments = () => decorVariantAssignments(fixtures);

  switch (sel.kind) {
    case "wall":
      return {
        surface: "wall",
        isSolid: false,
        exists: () => !!doc.wall?.some((w) => w.id === sel.id),
        rect: () => {
          const item = doc.wall?.find((w) => w.id === sel.id);
          const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
          return item && fp ? { x: room.x + item.x, y: room.y + item.y, w: fp.w, h: fp.h } : null;
        },
        anchor: () => {
          const item = doc.wall?.find((w) => w.id === sel.id);
          const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
          return item && fp
            ? { x: room.x + item.x + fp.w / 2, y: room.y + item.y + fp.h / 2 }
            : null;
        },
        footprintAt: (targetDoc) => {
          const item = targetDoc.wall?.find((w) => w.id === sel.id);
          const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
          return item && fp ? { x: room.x + item.x, y: room.y + item.y, w: fp.w, h: fp.h } : null;
        },
        update: (next, patch) => {
          const item = next.wall?.find((w) => w.id === sel.id);
          if (!item) return { changed: false };
          if (patch.variant !== undefined) item.variant = patch.variant ?? undefined;
          return { changed: true };
        },
        nudge: (next, dx, dy) => {
          const item = next.wall?.find((w) => w.id === sel.id);
          if (!item) return { changed: false };
          item.x += dx;
          item.y += dy;
          return { changed: true };
        },
        remove: (next) => {
          next.wall = (next.wall ?? []).filter((w) => w.id !== sel.id);
          return true;
        },
        moveTo: (next, lx, ly) => {
          const item = next.wall?.find((w) => w.id === sel.id);
          const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
          if (!item || !fp) return { changed: false };
          const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
          item.x = snapped.x;
          item.y = snapped.y;
          return { changed: true };
        },
      };

    case "ground": {
      const groundItem = doc.ground?.find((g) => g.id === sel.id);
      const groundProp = groundItem ? PROP_CATALOG[groundItem.object] : null;
      return {
        surface: "floor",
        isSolid: !!groundProp?.solid,
        exists: () => !!doc.ground?.some((g) => g.id === sel.id),
        rect: () => {
          const item = doc.ground?.find((g) => g.id === sel.id);
          if (!item) return null;
          return ctx.visualRectGround(
            item.object,
            item.variant ?? undefined,
            item.accent ?? undefined,
            `pd_${room.id}_${item.id}`,
            item.facing,
            item.x,
            item.y
          );
        },
        anchor: () => {
          const item = doc.ground?.find((g) => g.id === sel.id);
          return item ? { x: room.x + item.x, y: room.y + item.y } : null;
        },
        footprintAt: (targetDoc) => {
          const item = targetDoc.ground?.find((g) => g.id === sel.id);
          if (!item) return null;
          const fp = orientedFootprint(item.object, item.facing);
          return {
            x: room.x + item.x - fp.w / 2,
            y: room.y + item.y - fp.h / 2,
            w: fp.w,
            h: fp.h,
          };
        },
        update: (next, patch) => {
          const item = next.ground?.find((g) => g.id === sel.id);
          if (!item) return { changed: false };
          if (patch.variant !== undefined) item.variant = patch.variant ?? undefined;
          if (patch.accent !== undefined) item.accent = patch.accent ?? undefined;
          return { changed: true };
        },
        rotate: (next) => {
          const item = next.ground?.find((g) => g.id === sel.id);
          if (!item || !POD_DECOR_CATALOG.objects[item.object]?.allowsFacing) {
            return { changed: false };
          }
          item.facing = nextFacing(item.facing);
          return { changed: true };
        },
        nudge: (next, dx, dy) => {
          const item = next.ground?.find((g) => g.id === sel.id);
          if (!item) return { changed: false };
          item.x += dx;
          item.y += dy;
          return { changed: true };
        },
        remove: (next) => {
          // Cascade-remove tabletop items supported by this prop so validation never orphans them.
          next.ground = (next.ground ?? []).filter((g) => g.id !== sel.id);
          next.tabletop = (next.tabletop ?? []).filter((t) => t.support !== sel.id);
          return true;
        },
        moveTo: (next, lx, ly) => {
          const item = next.ground?.find((g) => g.id === sel.id);
          if (!item) return { changed: false };
          const snapped = gridSnap(lx, ly, 4);
          item.x = snapped.x;
          item.y = snapped.y;
          return { changed: true };
        },
      };
    }

    case "tabletop": {
      const tpItem = doc.tabletop?.find((t) => t.id === sel.id);
      return {
        surface: "tabletop",
        isSolid: false,
        supportId: tpItem?.support,
        exists: () => !!doc.tabletop?.some((t) => t.id === sel.id),
        rect: () => {
          const item = doc.tabletop?.find((t) => t.id === sel.id);
          const sup = item ? ctx.supportCenter(doc, base, item.support) : null;
          if (!item || !sup) return null;
          const supH = ctx.supportHeight(doc, base, item.support);
          return ctx.visualRectTabletop(
            item.object,
            item.variant ?? undefined,
            item.id,
            sup.x + item.dx,
            sup.y + item.dy,
            supH
          );
        },
        anchor: () => {
          const item = doc.tabletop?.find((t) => t.id === sel.id);
          const sup = item ? ctx.supportCenter(doc, base, item.support) : null;
          if (!item || !sup) return null;
          const supH = ctx.supportHeight(doc, base, item.support);
          return {
            x: room.x + sup.x + item.dx,
            y: room.y + sup.y + item.dy - supH * STACK_LIFT,
          };
        },
        footprintAt: (targetDoc) => {
          const item = targetDoc.tabletop?.find((t) => t.id === sel.id);
          const sup = item ? ctx.supportCenter(targetDoc, base, item.support) : null;
          const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
          if (!item || !sup || !fp) return null;
          const supH = ctx.supportHeight(targetDoc, base, item.support);
          return {
            x: room.x + sup.x + item.dx - fp.w / 2,
            y: room.y + sup.y + item.dy - supH * STACK_LIFT - fp.h / 2,
            w: fp.w,
            h: fp.h,
          };
        },
        update: (next, patch) => {
          const item = next.tabletop?.find((t) => t.id === sel.id);
          if (!item) return { changed: false };
          if (patch.variant !== undefined) item.variant = patch.variant ?? undefined;
          return { changed: true };
        },
        nudge: (next, dx, dy) => {
          const item = next.tabletop?.find((t) => t.id === sel.id);
          if (!item) return { changed: false };
          item.dx += Math.round(dx / 2);
          item.dy += Math.round(dy / 2);
          return { changed: true };
        },
        remove: (next) => {
          next.tabletop = (next.tabletop ?? []).filter((t) => t.id !== sel.id);
          return true;
        },
        moveTo: (next, lx, ly) => {
          const item = next.tabletop?.find((t) => t.id === sel.id);
          const sup = item ? ctx.supportCenter(next, base, item.support) : null;
          if (!item || !sup) return { changed: false };
          const supH = ctx.supportHeight(next, base, item.support);
          const snapped = gridSnap(lx - sup.x, ly - (sup.y - supH * STACK_LIFT), 2);
          item.dx = snapped.x;
          item.dy = snapped.y;
          return { changed: true };
        },
      };
    }

    case "rug":
      return {
        surface: "rug",
        isSolid: false,
        exists: () => !!doc.rug,
        rect: () =>
          doc.rug
            ? { x: room.x + doc.rug.x, y: room.y + doc.rug.y, w: doc.rug.w, h: doc.rug.h }
            : null,
        anchor: () =>
          doc.rug
            ? { x: room.x + doc.rug.x + doc.rug.w / 2, y: room.y + doc.rug.y + doc.rug.h / 2 }
            : null,
        footprintAt: (targetDoc) =>
          targetDoc.rug
            ? {
                x: room.x + targetDoc.rug.x,
                y: room.y + targetDoc.rug.y,
                w: targetDoc.rug.w,
                h: targetDoc.rug.h,
              }
            : null,
        nudge: (next, dx, dy) => {
          if (!next.rug) return { changed: false };
          next.rug.x += dx;
          next.rug.y += dy;
          return { changed: true };
        },
        remove: (next) => {
          next.rug = null;
          return true;
        },
        moveTo: (next, lx, ly) => {
          if (!next.rug) return { changed: false };
          const snapped = gridSnap(lx - next.rug.w / 2, ly - next.rug.h / 2, 4);
          next.rug.x = snapped.x;
          next.rug.y = snapped.y;
          return { changed: true };
        },
      };

    case "baseDesk": {
      const setDeskPos = (next: PodDecorDoc, lx: number, ly: number): SelectionEditResult => {
        if (!base.desk) return { changed: false };
        const origX = base.desk.x - room.x;
        const origY = base.desk.y - room.y;
        // Snap displacement relative to the base desk origin so an unmoved desk normalizes to null.
        const delta = gridSnap(lx - origX, ly - origY, 4);
        next.baseDeskPos =
          delta.x === 0 && delta.y === 0 ? null : { x: origX + delta.x, y: origY + delta.y };
        return { changed: true };
      };
      return {
        surface: "floor",
        isSolid: true,
        exists: () => !!base.desk,
        rect: () => {
          const pos = baseDeskPosLocal(room, base, doc);
          if (!base.desk || !pos) return null;
          return ctx.visualRectGround(
            base.desk.object,
            base.desk.variant,
            doc.baseDeskStyle ?? base.desk.accent,
            base.desk.id,
            baseDeskFacing(base, doc),
            pos.x,
            pos.y
          );
        },
        anchor: () => {
          const pos = baseDeskPosLocal(room, base, doc);
          return pos ? { x: room.x + pos.x, y: room.y + pos.y } : null;
        },
        footprintAt: (targetDoc) => {
          const local = baseDeskFootprintLocal(room, base, targetDoc);
          if (!local) return null;
          return { x: room.x + local.x, y: room.y + local.y, w: local.w, h: local.h };
        },
        update: (next, patch) => {
          if (!base.desk) return { changed: false };
          if (patch.variant !== undefined) next.baseDeskStyle = patch.variant ?? null;
          return { changed: true };
        },
        rotate: (next) => {
          if (!base.desk) return { changed: false };
          const current = baseDeskFacing(base, next);
          const facing = nextFacing(current);
          next.baseDeskFacing = facing === defaultDeskFacing(base) ? null : facing;
          for (const tp of next.tabletop ?? []) {
            if (tp.support !== base.desk.id) continue;
            const rotated = rotateDeskOffset(tp.dx, tp.dy, current, facing);
            tp.dx = rotated.x;
            tp.dy = rotated.y;
          }
          if (validatePodDecor(next, room, base, [], [], ctx.mapDoc ?? null).ok)
            return { changed: true };
          // A rotated desk is deeper than its default wall-aligned footprint;
          // slide it to the nearest clear grid position instead of refusing rotation.
          const bounds = podEditableBounds(room, ctx.mapDoc ?? null);
          const size = orientedFootprint(base.desk.object, facing);
          const origin = baseDeskPosLocal(room, base, next) ?? {
            x: base.desk.x - room.x,
            y: base.desk.y - room.y,
          };
          const defaultCenter = { x: base.desk.x - room.x, y: base.desk.y - room.y };
          const minX = bounds.floor.x + size.w / 2;
          const maxX = bounds.floor.x + bounds.floor.w - size.w / 2;
          const minY = bounds.floor.y + size.h / 2;
          const maxY = bounds.floor.y + bounds.floor.h - size.h / 2;
          const candidates: Array<{ x: number; y: number; d: number }> = [];
          for (let x = Math.ceil(minX / 4) * 4; x <= maxX + 0.001; x += 4) {
            for (let y = Math.ceil(minY / 4) * 4; y <= maxY + 0.001; y += 4) {
              candidates.push({ x, y, d: (x - origin.x) ** 2 + (y - origin.y) ** 2 });
            }
          }
          candidates.sort((a, b) => a.d - b.d);
          const originalPos = next.baseDeskPos ?? null;
          for (const candidate of candidates) {
            next.baseDeskPos =
              candidate.x === defaultCenter.x && candidate.y === defaultCenter.y
                ? null
                : { x: candidate.x, y: candidate.y };
            if (validatePodDecor(next, room, base, [], [], ctx.mapDoc ?? null).ok)
              return { changed: true };
          }
          next.baseDeskPos = originalPos;
          return { changed: true };
        },
        nudge: (next, dx, dy) => {
          const pos = baseDeskPosLocal(room, base, next);
          if (!pos) return { changed: false };
          return setDeskPos(next, pos.x + dx, pos.y + dy);
        },
        moveTo: (next, lx, ly) => setDeskPos(next, lx, ly),
        restore: (next) => {
          const changed = !!(next.baseDeskPos || next.baseDeskFacing);
          if (!changed) return false;
          next.baseDeskPos = null;
          next.baseDeskFacing = null;
          return true;
        },
      };
    }

    case "baseChair": {
      const defaultAccent = () =>
        base.chair
          ? (accentForProp(base.chair, fixtures)?.accent ??
            POD_DECOR_CATALOG.objects.chair?.defaultAccent ??
            base.chair.accent)
          : undefined;
      const effectiveAccent = () => doc.baseChairAccent ?? defaultAccent();
      const promote = (
        next: PodDecorDoc,
        lx: number,
        ly: number,
        facing: string
      ): SelectionEditResult => {
        if (!base.chair) return { changed: false };
        const id = makeDecorItemId("g");
        const snapped = gridSnap(lx, ly, 4);
        const accent = next.baseChairAccent ?? defaultAccent();
        next.hideBaseChair = true;
        next.baseChairAccent = null;
        next.ground = [
          ...(next.ground ?? []),
          {
            id,
            object: base.chair.object,
            accent,
            facing: facing as (typeof FACING_ORDER)[number],
            x: snapped.x,
            y: snapped.y,
          },
        ];
        return { changed: true, nextSelection: { kind: "ground", id } };
      };
      return {
        surface: "floor",
        isSolid: false,
        exists: () => !!base.chair,
        isHidden: () => !!doc.hideBaseChair,
        rect: () =>
          base.chair && !doc.hideBaseChair
            ? ctx.visualRectGround(
                base.chair.object,
                base.chair.variant,
                effectiveAccent(),
                base.chair.id,
                base.chair.facing,
                base.chair.x - room.x,
                base.chair.y - room.y
              )
            : null,
        anchor: () =>
          base.chair && !doc.hideBaseChair ? { x: base.chair.x, y: base.chair.y } : null,
        update: (next, patch) => {
          if (!base.chair || doc.hideBaseChair) return { changed: false };
          if (patch.accent !== undefined) next.baseChairAccent = patch.accent ?? null;
          return { changed: true };
        },
        rotate: (next) => {
          // Moving or rotating a base chair promotes it into ground[] while hiding the default prop.
          if (!base.chair || doc.hideBaseChair) return { changed: false };
          return promote(
            next,
            base.chair.x - room.x,
            base.chair.y - room.y,
            nextFacing(base.chair.facing)
          );
        },
        nudge: (next, dx, dy) => {
          if (!base.chair || doc.hideBaseChair) return { changed: false };
          return promote(
            next,
            base.chair.x - room.x + dx,
            base.chair.y - room.y + dy,
            base.chair.facing ?? "south"
          );
        },
        moveTo: (next, lx, ly) => {
          if (!base.chair || doc.hideBaseChair) return { changed: false };
          return promote(next, lx, ly, base.chair.facing ?? "south");
        },
        remove: (next) => {
          next.hideBaseChair = true;
          return true;
        },
        restore: (next) => {
          next.hideBaseChair = false;
          return true;
        },
      };
    }

    case "basePlant":
      return {
        surface: "floor",
        isSolid: true,
        exists: () => !!base.plant,
        isHidden: () => !!doc.hideBasePlant,
        rect: () =>
          base.plant && !doc.hideBasePlant
            ? ctx.visualRectGround(
                base.plant.object,
                doc.basePlantVariant ?? base.plant.variant,
                base.plant.accent,
                base.plant.id,
                base.plant.facing,
                base.plant.x - room.x,
                base.plant.y - room.y
              )
            : null,
        anchor: () =>
          base.plant && !doc.hideBasePlant ? { x: base.plant.x, y: base.plant.y } : null,
        update: (next, patch) => {
          if (patch.variant !== undefined) next.basePlantVariant = patch.variant ?? null;
          return { changed: true };
        },
        nudge: (next, dx, dy) => {
          if (!base.plant || doc.hideBasePlant) return { changed: false };
          return promoteBasePlant(
            next,
            base.plant,
            assignments(),
            Math.round(base.plant.x - room.x) + dx,
            Math.round(base.plant.y - room.y) + dy
          );
        },
        moveTo: (next, lx, ly) => {
          if (!base.plant || doc.hideBasePlant) return { changed: false };
          const snapped = gridSnap(lx, ly, 4);
          return promoteBasePlant(next, base.plant, assignments(), snapped.x, snapped.y);
        },
        remove: (next) => {
          next.hideBasePlant = true;
          return true;
        },
        restore: (next) => {
          next.hideBasePlant = false;
          return true;
        },
      };

    case "baseWallArt":
      return {
        surface: "wall",
        isSolid: false,
        exists: () => !!base.wallArt,
        isHidden: () => !!doc.hideBaseWallArt,
        rect: () => (base.wallArt && !doc.hideBaseWallArt ? { ...base.wallArt.rect } : null),
        anchor: () =>
          base.wallArt && !doc.hideBaseWallArt
            ? {
                x: base.wallArt.rect.x + base.wallArt.rect.w / 2,
                y: base.wallArt.rect.y + base.wallArt.rect.h / 2,
              }
            : null,
        update: (next, patch) => {
          if (!base.wallArt || doc.hideBaseWallArt) return { changed: false };
          return promoteBaseWallArt(
            next,
            base.wallArt,
            Math.round(base.wallArt.rect.x - room.x),
            Math.round(base.wallArt.rect.y - room.y),
            patch.variant
          );
        },
        nudge: (next, dx, dy) => {
          if (!base.wallArt || doc.hideBaseWallArt) return { changed: false };
          return promoteBaseWallArt(
            next,
            base.wallArt,
            Math.round(base.wallArt.rect.x - room.x) + dx,
            Math.round(base.wallArt.rect.y - room.y) + dy
          );
        },
        moveTo: (next, lx, ly) => {
          if (!base.wallArt || doc.hideBaseWallArt) return { changed: false };
          const fp = PROP_CATALOG[base.wallArt.object]?.footprint;
          if (!fp) return { changed: false };
          const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
          return promoteBaseWallArt(next, base.wallArt, snapped.x, snapped.y);
        },
        remove: (next) => {
          next.hideBaseWallArt = true;
          return true;
        },
        restore: (next) => {
          next.hideBaseWallArt = false;
          return true;
        },
      };

    case "baseTabletop":
      return {
        surface: "tabletop",
        isSolid: false,
        supportId: base.desk?.id,
        exists: () => base.tabletop.some((p) => p.id === sel.id),
        isHidden: () => (doc.hiddenBaseProps ?? []).includes(sel.id),
        rect: () => {
          if (!base.desk) return null;
          const tp = base.tabletop.find((p) => p.id === sel.id);
          if (!tp || (doc.hiddenBaseProps ?? []).includes(tp.id)) return null;
          const center = baseTabletopCenterLocal(room, base, doc, tp);
          if (!center) return null;
          const deskH = ctx.supportHeight(doc, base, base.desk.id);
          return ctx.visualRectTabletop(tp.object, tp.variant, tp.id, center.x, center.y, deskH);
        },
        anchor: () => {
          if (!base.desk) return null;
          const tp = base.tabletop.find((p) => p.id === sel.id);
          if (!tp || (doc.hiddenBaseProps ?? []).includes(tp.id)) return null;
          const center = baseTabletopCenterLocal(room, base, doc, tp);
          if (!center) return null;
          const deskH = ctx.supportHeight(doc, base, base.desk.id);
          return { x: room.x + center.x, y: room.y + center.y - deskH * STACK_LIFT };
        },
        update: (next, patch) => {
          if (!base.desk || (doc.hiddenBaseProps ?? []).includes(sel.id)) return { changed: false };
          const tp = base.tabletop.find((p) => p.id === sel.id);
          if (!tp) return { changed: false };
          const off = baseTabletopOffset(base, next, tp);
          return promoteBaseTabletop(
            next,
            base.desk.id,
            tp,
            assignments(),
            Math.round(off.x),
            Math.round(off.y),
            patch.variant
          );
        },
        nudge: (next, dx, dy) => {
          if (!base.desk || (doc.hiddenBaseProps ?? []).includes(sel.id)) return { changed: false };
          const tp = base.tabletop.find((p) => p.id === sel.id);
          if (!tp) return { changed: false };
          const off = baseTabletopOffset(base, next, tp);
          return promoteBaseTabletop(
            next,
            base.desk.id,
            tp,
            assignments(),
            Math.round(off.x) + Math.round(dx / 2),
            Math.round(off.y) + Math.round(dy / 2)
          );
        },
        moveTo: (next, lx, ly) => {
          const deskPos = baseDeskPosLocal(room, base, next);
          if (!base.desk || !deskPos || (doc.hiddenBaseProps ?? []).includes(sel.id)) {
            return { changed: false };
          }
          const tp = base.tabletop.find((p) => p.id === sel.id);
          if (!tp) return { changed: false };
          const deskH = ctx.supportHeight(next, base, base.desk.id);
          const snapped = gridSnap(lx - deskPos.x, ly - (deskPos.y - deskH * STACK_LIFT), 2);
          return promoteBaseTabletop(next, base.desk.id, tp, assignments(), snapped.x, snapped.y);
        },
        remove: (next) => {
          next.hiddenBaseProps = [...new Set([...(next.hiddenBaseProps ?? []), sel.id])];
          return true;
        },
        restore: (next) => {
          next.hiddenBaseProps = (next.hiddenBaseProps ?? []).filter((id) => id !== sel.id);
          return true;
        },
      };
  }
}
