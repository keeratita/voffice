// Shared geometry, facing rotation, support-rect, and visual-rect helpers for
// Home pod decoration. Keeps 2.5D projection math out of PodDecorController.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { Room, Wall } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { STACK_LIFT, STACK_SQUASH } from "../map/stack/volumes";
import {
  baseDeskFacing,
  baseDeskFootprintLocal,
  baseDeskPosLocal,
  extractPodBaseProps,
  orientedFootprint,
  type PodBaseProps,
} from "../podDecor";
import type { PodDecorDoc } from "../wire";
import { resolveGroundVolume, resolveTabletopVolume } from "./pod-decor-layer";

export const FACING_ORDER = ["south", "west", "north", "east"] as const;

export function nextFacing(facing: string | null | undefined): (typeof FACING_ORDER)[number] {
  const idx = FACING_ORDER.indexOf((facing ?? "south") as (typeof FACING_ORDER)[number]);
  return FACING_ORDER[(idx + 1) % FACING_ORDER.length];
}

export function supportCenterInDoc(
  doc: PodDecorDoc | null,
  room: Room,
  base: PodBaseProps,
  supportId: string
): { x: number; y: number } | null {
  if (base.desk && base.desk.id === supportId) {
    return baseDeskPosLocal(room, base, doc);
  }
  const g = doc?.ground?.find((item) => item.id === supportId);
  return g ? { x: g.x, y: g.y } : null;
}

export function supportHeightInDoc(
  doc: PodDecorDoc | null,
  room: Room,
  base: PodBaseProps,
  supportId: string,
  fixtures: LayoutFixtures
): number {
  if (base.desk && base.desk.id === supportId) {
    return (
      resolveGroundVolume(
        base.desk.object,
        base.desk.variant,
        base.desk.accent,
        fixtures,
        base.desk.id,
        room.id
      )?.h ?? 0
    );
  }
  const g = doc?.ground?.find((item) => item.id === supportId);
  if (!g) return 0;
  return (
    resolveGroundVolume(
      g.object,
      g.variant ?? undefined,
      g.accent ?? undefined,
      fixtures,
      `pd_${room.id}_${g.id}`,
      room.id
    )?.h ?? 0
  );
}

export function supportBoundsRect(
  doc: PodDecorDoc | null,
  room: Room,
  base: PodBaseProps,
  supportId: string,
  fixtures: LayoutFixtures
): Wall | null {
  if (base.desk && base.desk.id === supportId) {
    const pos = baseDeskPosLocal(room, base, doc) ?? {
      x: base.desk.x - room.x,
      y: base.desk.y - room.y,
    };
    const lift = supportHeightInDoc(doc, room, base, supportId, fixtures) * STACK_LIFT;
    const size = orientedFootprint(base.desk.object, baseDeskFacing(base, doc));
    return {
      x: room.x + pos.x - size.w / 2,
      y: room.y + pos.y - lift - (size.h * STACK_SQUASH) / 2,
      w: size.w,
      h: size.h * STACK_SQUASH,
    };
  }
  const g = doc?.ground?.find((item) => item.id === supportId);
  if (!g) return null;
  const fp = orientedFootprint(g.object, g.facing);
  const lift =
    (resolveGroundVolume(
      g.object,
      g.variant ?? undefined,
      g.accent ?? undefined,
      fixtures,
      `pd_${room.id}_${g.id}`,
      room.id
    )?.h ?? 0) * STACK_LIFT;
  return {
    x: room.x + g.x - fp.w / 2,
    y: room.y + g.y - lift - (fp.h * STACK_SQUASH) / 2,
    w: fp.w,
    h: fp.h * STACK_SQUASH,
  };
}

export function visualRectGround(
  room: Room,
  fixtures: LayoutFixtures,
  object: string,
  variant: string | undefined,
  accent: string | undefined,
  propId: string,
  facing: string | null | undefined,
  lx: number,
  ly: number
): Wall {
  const fp = orientedFootprint(object, facing);
  const volH = resolveGroundVolume(object, variant, accent, fixtures, propId, room.id)?.h ?? 0;
  const halfVisH = (fp.h * STACK_SQUASH) / 2;
  const top = ly - halfVisH - volH * STACK_LIFT;
  const bottom = ly + halfVisH;
  return { x: room.x + lx - fp.w / 2, y: room.y + top, w: fp.w, h: bottom - top };
}

export function visualRectTabletop(
  room: Room,
  fixtures: LayoutFixtures,
  object: string,
  variant: string | undefined,
  propId: string,
  sx: number,
  sy: number,
  supportH: number
): Wall {
  const fp = PROP_CATALOG[object]?.footprint ?? { w: 10, h: 10 };
  const volH = resolveTabletopVolume(object, variant, fixtures, propId, room.id)?.h ?? 0;
  const baseScreenY = sy - supportH * STACK_LIFT;
  const halfVisH = (fp.h * STACK_SQUASH) / 2;
  const top = baseScreenY - halfVisH - volH * STACK_LIFT;
  const bottom = baseScreenY + halfVisH;
  return { x: room.x + sx - fp.w / 2, y: room.y + top, w: fp.w, h: bottom - top };
}

export function priorPodSolids(
  room: Room,
  confirmedDoc: PodDecorDoc | null,
  fixtures: LayoutFixtures
): Wall[] {
  if (!confirmedDoc) return [];
  const out: Wall[] = [];
  if (confirmedDoc.baseDeskPos || confirmedDoc.baseDeskFacing) {
    const base = extractPodBaseProps(room, fixtures);
    const local = baseDeskFootprintLocal(room, base, confirmedDoc);
    if (local) {
      out.push({ x: room.x + local.x, y: room.y + local.y, w: local.w, h: local.h });
    }
  }
  for (const g of confirmedDoc.ground ?? []) {
    const meta = PROP_CATALOG[g.object];
    if (!meta?.solid) continue;
    const fp = orientedFootprint(g.object, g.facing);
    out.push({ x: room.x + g.x - fp.w / 2, y: room.y + g.y - fp.h / 2, w: fp.w, h: fp.h });
  }
  return out;
}
