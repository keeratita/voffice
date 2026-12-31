// Structured Map Editor diagnostics derived from pure compiler errors and
// optional server validation JSON.

import type { LayoutSpecV3, RoomSpecV3 } from "../map/compiler/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { EDITOR_ERRORS } from "./editor-messages";

export type DiagSeverity = "error" | "warning";

export interface EditorDiagnostic {
  severity: DiagSeverity;
  code: string;
  message: string;
  entityId?: string;
  focusRect?: { x: number; y: number; w: number; h: number };
}

export interface RawDiagnostic {
  severity?: string;
  code?: string;
  message?: string;
  entityId?: string;
  focusRect?: { x: number; y: number; w: number; h: number } | null;
}

/** Normalize server diagnostics (snake/camel shapes) for the editor UI. */
export function normalizeDiagnostics(items: readonly RawDiagnostic[] | undefined): EditorDiagnostic[] {
  if (!Array.isArray(items)) return [];
  return items.map((d) => ({
    severity: d.severity === "warning" ? "warning" : "error",
    code: d.code ?? "diagnostic",
    message: d.message ?? d.code ?? EDITOR_ERRORS.defaultDiagnostic,
    ...(d.entityId ? { entityId: d.entityId } : {}),
    ...(d.focusRect ? { focusRect: d.focusRect } : {}),
  }));
}

function rectForProp(propId: string, fixtures?: LayoutFixtures) {
  const p = fixtures?.props.find((f) => f.id === propId);
  return p ? { x: p.rect.x, y: p.rect.y, w: p.rect.w, h: p.rect.h } : undefined;
}

function rectForEntity(entityId: string | undefined, spec: LayoutSpecV3, fixtures?: LayoutFixtures) {
  if (!entityId) return undefined;
  const propRect = rectForProp(entityId, fixtures);
  if (propRect) return propRect;
  const room: RoomSpecV3 | undefined = spec.rooms.find((r) => r.id === entityId);
  if (room) return { x: room.x, y: room.y, w: room.w, h: room.h };
  const open = (spec.openRegions ?? []).find((r) => r.id === entityId);
  if (open) return { ...open.rect };
  const door = fixtures?.doors.find((d) => d.id === entityId);
  if (door) {
    return {
      x: door.gap.x0,
      y: door.gap.y0,
      w: door.gap.x1 - door.gap.x0,
      h: door.gap.y1 - door.gap.y0,
    };
  }
  return undefined;
}

/** Convert compiler `errors[]` strings into clickable structured diagnostics. */
export function mapCompilerErrors(
  errors: readonly string[],
  spec: LayoutSpecV3,
  fixtures?: LayoutFixtures
): EditorDiagnostic[] {
  return errors.map((message) => {
    const bank = /bank is not in its facing half-plane/.exec(message);
    void bank;
    let code = "layout_invalid";
    let entityId: string | undefined;
    const propBlocksDoor = /^prop (\S+) blocks door approach (\S+)/.exec(message);
    if (propBlocksDoor) {
      code = "prop_blocks_door";
      entityId = propBlocksDoor[1];
    } else if (/^door (\S+) has no navigable gap/.exec(message)) {
      code = "door_blocked";
      entityId = /^door (\S+) has no navigable gap/.exec(message)?.[1];
    } else if (/prop (\S+) faces (\S+), but/.exec(message) || /faces target/.exec(message)) {
      code = "prop_facing";
      entityId = /prop (\S+)/.exec(message)?.[1];
    } else if (/^prop (\S+): tabletop anchor is outside support/.exec(message)) {
      code = "tabletop_support";
      entityId = /^prop (\S+)/.exec(message)?.[1];
    } else if (/^tabletop support/.exec(message) || /not found/.exec(message)) {
      code = "prop_support";
      entityId = /^prop (\S+)/.exec(message)?.[1];
    } else if (/^ground props overlap: (\S+) vs (\S+)/.exec(message)) {
      code = "ground_props_overlap";
      entityId = /^ground props overlap: (\S+)/.exec(message)?.[1];
    } else if (/^seat (\S+)/.exec(message)) {
      code = "seat_invalid";
      entityId = /^seat (\S+)/.exec(message)?.[1];
    } else if (/nav grid must be one connected/.exec(message) || /nav grid .* component/.exec(message)) {
      code = "nav_disconnected";
    } else if (/^regions overlap: (\S+) vs/.exec(message)) {
      code = "regions_overlap";
      entityId = /^regions overlap: (\S+)/.exec(message)?.[1];
    } else if (/^room (\S+) escapes/.exec(message) || /^room (\S+):/.exec(message)) {
      code = "room_invalid";
      entityId = /^room (\S+?)[ :.]/.exec(message)?.[1];
    } else if (/^open region (\S+)/.exec(message)) {
      code = "open_region_invalid";
      entityId = /^open region (\S+)/.exec(message)?.[1];
    } else if (/^prop (\S+):/.exec(message)) {
      code = "prop_invalid";
      entityId = /^prop (\S+)/.exec(message)?.[1];
    } else if (/must declare schema|missing size|missing .*|escapes map bounds/i.exec(message)) {
      code = "spec_invalid";
    }
    const focusRect = rectForEntity(entityId, spec, fixtures);
    return {
      severity: "error",
      code,
      message,
      ...(entityId ? { entityId } : {}),
      ...(focusRect ? { focusRect } : {}),
    };
  });
}
