// Pure placement-candidate builder for Home pod decoration tools.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { PodDecorPlacementTool, PodDecorSelection } from "../app/pod-decor/pod-decor-bridge";
import type { Room, Wall } from "../map/types";
import { STACK_LIFT } from "../map/stack/volumes";
import {
  clonePodDecorDoc,
  gridSnap,
  makeDecorItemId,
  orientedFootprint,
  type PodBaseProps,
} from "../podDecor";
import type { PodDecorDoc } from "../wire";

export interface ToolCandidate {
  doc: PodDecorDoc;
  selection: PodDecorSelection;
  rect: Wall;
  footprintRect: Wall;
  supportRect: Wall | null;
  isSolid: boolean;
}

export interface ToolCandidateContext {
  doc: PodDecorDoc;
  tool: PodDecorPlacementTool;
  room: Room;
  wx: number;
  wy: number;
  extractBaseProps(): PodBaseProps;
  supportCenter(base: PodBaseProps, supportId: string): { x: number; y: number } | null;
  supportHeight(base: PodBaseProps, supportId: string): number;
  supportBoundsRect(base: PodBaseProps, supportId: string): Wall | null;
  visualRectTabletop(
    object: string,
    variant: string | undefined,
    propId: string,
    sx: number,
    sy: number,
    supportH: number
  ): Wall;
}

export function buildToolCandidate(ctx: ToolCandidateContext): ToolCandidate | null {
  const { doc, tool, room, wx, wy } = ctx;
  const lx = wx - room.x;
  const ly = wy - room.y;
  const next = clonePodDecorDoc(doc);
  const id = makeDecorItemId(tool.kind[0]!);
  if (tool.kind === "wall") {
    const fp = PROP_CATALOG[tool.object]?.footprint;
    if (!fp) return null;
    const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
    next.wall = [
      ...(next.wall ?? []),
      { id, object: tool.object, variant: tool.variant, x: snapped.x, y: snapped.y },
    ];
    const rect = { x: room.x + snapped.x, y: room.y + snapped.y, w: fp.w, h: fp.h };
    return {
      doc: next,
      selection: { kind: "wall", id },
      rect,
      footprintRect: rect,
      supportRect: null,
      isSolid: false,
    };
  }
  if (tool.kind === "ground") {
    const fp = orientedFootprint(tool.object, tool.facing);
    const snapped = gridSnap(lx, ly, 4);
    next.ground = [
      ...(next.ground ?? []),
      {
        id,
        object: tool.object,
        variant: tool.variant,
        accent: tool.accent,
        facing: tool.facing,
        x: snapped.x,
        y: snapped.y,
      },
    ];
    const rect = {
      x: room.x + snapped.x - fp.w / 2,
      y: room.y + snapped.y - fp.h / 2,
      w: fp.w,
      h: fp.h,
    };
    return {
      doc: next,
      selection: { kind: "ground", id },
      rect,
      footprintRect: rect,
      supportRect: null,
      isSolid: !!PROP_CATALOG[tool.object]?.solid,
    };
  }
  const base = ctx.extractBaseProps();
  const supportId = tool.support ?? base.desk?.id;
  const sup = supportId ? ctx.supportCenter(base, supportId) : null;
  const fp = PROP_CATALOG[tool.object]?.footprint;
  if (!supportId || !sup || !fp) return null;
  const supH = ctx.supportHeight(base, supportId);
  // Snap tabletop offsets relative to the elevated top face (STACK_LIFT) on a 2px grid.
  const snapped = gridSnap(lx - sup.x, ly - (sup.y - supH * STACK_LIFT), 2);
  next.tabletop = [
    ...(next.tabletop ?? []),
    {
      id,
      object: tool.object,
      variant: tool.variant,
      support: supportId,
      dx: snapped.x,
      dy: snapped.y,
    },
  ];
  const footprintRect: Wall = {
    x: room.x + sup.x + snapped.x - fp.w / 2,
    y: room.y + sup.y + snapped.y - supH * STACK_LIFT - fp.h / 2,
    w: fp.w,
    h: fp.h,
  };
  return {
    doc: next,
    selection: { kind: "tabletop", id },
    rect: ctx.visualRectTabletop(
      tool.object,
      tool.variant,
      id,
      sup.x + snapped.x,
      sup.y + snapped.y,
      supH
    ),
    footprintRect,
    supportRect: ctx.supportBoundsRect(base, supportId),
    isSolid: false,
  };
}
