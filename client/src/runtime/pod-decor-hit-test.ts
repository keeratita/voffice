// Hit-testing helper for Home pod decoration items, tracking moved base desks
// and elevated tabletop props.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { PodDecorSelection } from "../app/pod-decor/pod-decor-bridge";
import type { Room, Wall } from "../map/types";
import { baseDeskPosLocal, type PodBaseProps } from "../podDecor";
import type { PodDecorDoc } from "../wire";

export interface PodDecorHitTestContext {
  room: Room;
  doc: PodDecorDoc;
  base: PodBaseProps;
  lx: number;
  ly: number;
  supportCenter(base: PodBaseProps, supportId: string): { x: number; y: number } | null;
  supportHeight(base: PodBaseProps, supportId: string): number;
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

export function hitTestPodDecorItem(ctx: PodDecorHitTestContext): PodDecorSelection | null {
  const { room, doc, base, lx, ly } = ctx;
  const hiddenBase = new Set(doc.hiddenBaseProps ?? []);
  const wx = room.x + lx;
  const wy = room.y + ly;
  const hitRect = (r: Wall, pad = 2) =>
    wx >= r.x - pad && wx <= r.x + r.w + pad && wy >= r.y - pad && wy <= r.y + r.h + pad;
  const exactHit = (r: Wall) =>
    wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h;

  const tabletopCandidates: Array<{ sel: PodDecorSelection; r: Wall; dist: number; y: number }> = [];
  for (let i = (doc.tabletop?.length ?? 0) - 1; i >= 0; i--) {
    const item = doc.tabletop![i]!;
    const sup = ctx.supportCenter(base, item.support);
    if (!sup) continue;
    const supH = ctx.supportHeight(base, item.support);
    const r = ctx.visualRectTabletop(
      item.object,
      item.variant ?? undefined,
      item.id,
      sup.x + item.dx,
      sup.y + item.dy,
      supH
    );
    if (hitRect(r, 3)) {
      tabletopCandidates.push({
        sel: { kind: "tabletop", id: item.id },
        r,
        dist: Math.hypot(wx - (r.x + r.w / 2), wy - (r.y + r.h / 2)),
        y: sup.y + item.dy,
      });
    }
  }
  // Track moved base desks so default tabletop props hit-test at their shifted positions.
  const deskPos = baseDeskPosLocal(room, base, doc);
  const deskDx = base.desk && deskPos ? deskPos.x - (base.desk.x - room.x) : 0;
  const deskDy = base.desk && deskPos ? deskPos.y - (base.desk.y - room.y) : 0;
  if (base.desk) {
    const deskH = ctx.supportHeight(base, base.desk.id);
    for (let i = base.tabletop.length - 1; i >= 0; i--) {
      const tp = base.tabletop[i]!;
      if (hiddenBase.has(tp.id)) continue;
      const sx = tp.x - room.x + deskDx;
      const sy = tp.y - room.y + deskDy;
      const r = ctx.visualRectTabletop(tp.object, tp.variant, tp.id, sx, sy, deskH);
      if (hitRect(r, 3)) {
        tabletopCandidates.push({
          sel: { kind: "baseTabletop", id: tp.id },
          r,
          dist: Math.hypot(wx - (r.x + r.w / 2), wy - (r.y + r.h / 2)),
          y: sy,
        });
      }
    }
  }
  if (tabletopCandidates.length > 0) {
    // Prefer exact bounds over padding, then closest center, then frontmost Y.
    tabletopCandidates.sort((a, b) => {
      const ae = exactHit(a.r) ? 0 : 1;
      const be = exactHit(b.r) ? 0 : 1;
      if (ae !== be) return ae - be;
      if (Math.abs(a.dist - b.dist) > 0.5) return a.dist - b.dist;
      return b.y - a.y;
    });
    return tabletopCandidates[0]!.sel;
  }
  for (let i = (doc.ground?.length ?? 0) - 1; i >= 0; i--) {
    const item = doc.ground![i]!;
    const r = ctx.visualRectGround(
      item.object,
      item.variant ?? undefined,
      item.accent ?? undefined,
      `pd_${room.id}_${item.id}`,
      item.facing,
      item.x,
      item.y
    );
    if (hitRect(r, 2)) return { kind: "ground", id: item.id };
  }
  if (base.chair && !doc.hideBaseChair) {
    const r = ctx.visualRectGround(
      base.chair.object,
      base.chair.variant,
      doc.baseChairAccent ?? base.chair.accent,
      base.chair.id,
      base.chair.facing,
      base.chair.x - room.x,
      base.chair.y - room.y
    );
    if (hitRect(r, 2)) return { kind: "baseChair", id: base.chair.id };
  }
  if (base.plant && !doc.hideBasePlant) {
    const r = ctx.visualRectGround(
      base.plant.object,
      doc.basePlantVariant ?? base.plant.variant,
      base.plant.accent,
      base.plant.id,
      base.plant.facing,
      base.plant.x - room.x,
      base.plant.y - room.y
    );
    if (hitRect(r, 2)) return { kind: "basePlant", id: base.plant.id };
  }
  if (base.desk && deskPos) {
    const r = ctx.visualRectGround(
      base.desk.object,
      base.desk.variant,
      base.desk.accent,
      base.desk.id,
      base.desk.facing,
      deskPos.x,
      deskPos.y
    );
    if (hitRect(r, 2)) return { kind: "baseDesk", id: base.desk.id };
  }
  for (let i = (doc.wall?.length ?? 0) - 1; i >= 0; i--) {
    const item = doc.wall![i]!;
    const fp = PROP_CATALOG[item.object]?.footprint;
    if (!fp) continue;
    if (lx >= item.x && lx <= item.x + fp.w && ly >= item.y && ly <= item.y + fp.h) {
      return { kind: "wall", id: item.id };
    }
  }
  if (base.wallArt && !doc.hideBaseWallArt) {
    const rx = base.wallArt.rect.x - room.x;
    const ry = base.wallArt.rect.y - room.y;
    if (lx >= rx && lx <= rx + base.wallArt.rect.w && ly >= ry && ly <= ry + base.wallArt.rect.h) {
      return { kind: "baseWallArt", id: base.wallArt.id };
    }
  }
  if (doc.rug) {
    const r = doc.rug;
    if (lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h) {
      return { kind: "rug", id: "rug" };
    }
  }
  return null;
}
