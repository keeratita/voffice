// Pure geometry, hit-testing, placement, and starter-map helpers for the Map
// Editor tools. Keeps snapping/clamping/anchor search independently testable.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type {
  DoorSpec,
  LayoutSpecV3,
  PropPlacementV3,
  WallSegmentSpec,
} from "../map/compiler/types";
import type { LayoutFixtures } from "../map/stack";
import { EDITOR_ERRORS, EDITOR_LABELS } from "./editor-messages";
import type { FlatRect, MapPoint, Selection } from "./shell-types";
import { snapRoomRect, snapValue } from "./store";
import { EDITOR_TEMPLATES, type TemplateDefinition } from "./templates";

export type CardinalSide = "north" | "south" | "east" | "west";

export function isCardinalSide(value: string): value is CardinalSide {
  return value === "north" || value === "south" || value === "east" || value === "west";
}

export function defaultRoomCap(kind: string): number {
  return kind === "pod" ? 5 : kind === "booth" ? 2 : kind === "meeting" ? 10 : 0;
}

export function clampRectToMap(rect: FlatRect, mapW: number, mapH: number): FlatRect {
  const w = Math.min(rect.w, mapW);
  const h = Math.min(rect.h, mapH);
  return {
    x: Math.max(0, Math.min(mapW - w, rect.x)),
    y: Math.max(0, Math.min(mapH - h, rect.y)),
    w,
    h,
  };
}

export function rectForDrag(
  kind: "room" | "region" | "wall" | "move",
  a: MapPoint,
  b: MapPoint,
  fine: boolean,
  spec: LayoutSpecV3 | null,
  fixtures: LayoutFixtures | null,
  propId?: string
): FlatRect {
  if (kind === "move" && propId) {
    const fx = fixtures?.props.find((p) => p.id === propId);
    if (fx) {
      const dx = snapValue(b.x - a.x, fine);
      const dy = snapValue(b.y - a.y, fine);
      return { x: fx.rect.x + dx, y: fx.rect.y + dy, w: fx.rect.w, h: fx.rect.h };
    }
  }
  const x0 = snapValue(Math.min(a.x, b.x), fine);
  const x1 = snapValue(Math.max(a.x, b.x), fine);
  const y0 = snapValue(Math.min(a.y, b.y), fine);
  const y1 = snapValue(Math.max(a.y, b.y), fine);
  const rect = { x: x0, y: y0, w: Math.max(16, x1 - x0), h: Math.max(16, y1 - y0) };
  if (kind === "room" && !fine && spec) {
    return snapRoomRect(rect, spec.rooms);
  }
  return rect;
}

export function defaultDragRect(
  kind: "room" | "region" | "wall",
  p: MapPoint,
  roomWidth: number,
  roomHeight: number
): FlatRect {
  if (kind === "room") {
    const w = Math.max(48, snapValue(roomWidth));
    const h = Math.max(48, snapValue(roomHeight));
    return { x: snapValue(p.x - w / 2), y: snapValue(p.y - h / 2), w, h };
  }
  if (kind === "region") {
    return { x: snapValue(p.x), y: snapValue(p.y), w: 160, h: 112 };
  }
  return { x: snapValue(p.x), y: snapValue(p.y), w: 64, h: 7 };
}

export function buildWallFromDrag(
  id: string,
  start: MapPoint,
  end: MapPoint,
  moved: boolean,
  fine: boolean
): WallSegmentSpec {
  if (!moved) {
    return { id, x: snapValue(end.x, fine), y: snapValue(end.y, fine), w: 64, h: 7, northFace: 40 };
  }
  const dx = Math.abs(end.x - start.x);
  const dy = Math.abs(end.y - start.y);
  if (dx >= dy) {
    return {
      id,
      x: snapValue(Math.min(start.x, end.x), fine),
      y: snapValue(start.y, fine),
      w: Math.max(48, snapValue(dx, fine)),
      h: 7,
      northFace: 40,
    };
  }
  return {
    id,
    x: snapValue(start.x, fine),
    y: snapValue(Math.min(start.y, end.y), fine),
    w: 7,
    h: Math.max(48, snapValue(dy, fine)),
  };
}

export function zoneAtPoint(spec: LayoutSpecV3, p: MapPoint): string {
  const room = spec.rooms.find(
    (r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
  );
  if (room) return room.id;
  const open = (spec.openRegions ?? []).find(
    (r) =>
      p.x >= r.rect.x &&
      p.x <= r.rect.x + r.rect.w &&
      p.y >= r.rect.y &&
      p.y <= r.rect.y + r.rect.h
  );
  return open?.id ?? "office";
}

export function hitTestSpec(
  spec: LayoutSpecV3,
  fixtures: LayoutFixtures | null,
  p: MapPoint
): Selection | null {
  if (fixtures) {
    for (let i = fixtures.props.length - 1; i >= 0; i--) {
      const prop = fixtures.props[i];
      if (
        p.x >= prop.rect.x - 4 &&
        p.x <= prop.rect.x + prop.rect.w + 4 &&
        p.y >= prop.rect.y - 4 &&
        p.y <= prop.rect.y + prop.rect.h + 4
      ) {
        if (spec.props.some((sp) => sp.id === prop.id)) return { kind: "prop", id: prop.id };
      }
    }
    const actor = (fixtures.actors ?? []).find(
      (a) => Math.abs(p.x - a.x) <= 18 && Math.abs(p.y - (a.y - 12)) <= 26
    );
    if (actor) return { kind: "prop", id: actor.id };
    const door = fixtures.doors.find((d) => {
      const pad = 18;
      const minX = Math.min(d.gap.x0, d.gap.x1) - pad;
      const maxX = Math.max(d.gap.x0, d.gap.x1) + pad;
      const minY = Math.min(d.gap.y0, d.gap.y1) - pad;
      const maxY = Math.max(d.gap.y0, d.gap.y1) + pad;
      return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
    });
    if (door) {
      const room = spec.rooms.find((r) => r.id === door.roomId);
      const doors = room?.doors;
      if (room && doors && doors.length > 0) {
        const horiz = door.side === "north" || door.side === "south";
        const doorCenter = horiz
          ? (door.gap.x0 + door.gap.x1) / 2
          : (door.gap.y0 + door.gap.y1) / 2;
        let idx = -1;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < doors.length; i++) {
          const d = doors[i];
          if (d.side !== door.side) continue;
          const expected = horiz
            ? room.x + room.w / 2 + (d.offset ?? 0)
            : room.y + room.h / 2 + (d.offset ?? 0);
          const dist = Math.abs(expected - doorCenter);
          if (dist < bestDist) {
            bestDist = dist;
            idx = i;
          }
        }
        if (idx >= 0) return { kind: "door", roomId: room.id, index: idx };
      }
    }
  }
  for (let i = spec.rooms.length - 1; i >= 0; i--) {
    const r = spec.rooms[i];
    if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) {
      return { kind: "room", id: r.id };
    }
  }
  for (const r of [...(spec.openRegions ?? [])].reverse()) {
    if (
      p.x >= r.rect.x &&
      p.x <= r.rect.x + r.rect.w &&
      p.y >= r.rect.y &&
      p.y <= r.rect.y + r.rect.h
    ) {
      return { kind: "region", id: r.id };
    }
  }
  for (const w of [...(spec.walls ?? [])].reverse()) {
    if (p.x >= w.x - 4 && p.x <= w.x + w.w + 4 && p.y >= w.y - 4 && p.y <= w.y + w.h + 4) {
      return { kind: "wall", id: w.id ?? "" };
    }
  }
  return null;
}

export interface PropPlacementInput {
  id: string;
  object: string;
  point: MapPoint;
  fine: boolean;
  facing: CardinalSide;
  accent: string;
  variant: string;
}

export function buildPropPlacement(
  spec: LayoutSpecV3,
  input: PropPlacementInput
): { ok: true; prop: PropPlacementV3 } | { ok: false; error: string } {
  const def = PROP_CATALOG[input.object];
  if (!def) {
    return { ok: false, error: EDITOR_ERRORS.unknownCatalogObject(input.object) };
  }
  const zone = zoneAtPoint(spec, input.point);
  const snapped = { x: snapValue(input.point.x, input.fine), y: snapValue(input.point.y, input.fine) };
  if (def.surface === "actor") {
    return {
      ok: true,
      prop: {
        id: input.id,
        object: input.object,
        zone,
        x: snapped.x,
        y: snapped.y,
        facing: input.facing,
      },
    };
  }
  if (def.surface === "tabletop") {
    const supports = spec.props
      .filter((pr) => {
        if (pr.on) return false;
        const d = PROP_CATALOG[pr.object];
        if (d?.surface !== "ground" || typeof pr.x !== "number" || typeof pr.y !== "number") {
          return false;
        }
        const fp = d.footprint ?? { w: 24, h: 24 };
        const dx = input.point.x - pr.x;
        const dy = input.point.y - pr.y;
        return Math.abs(dx) <= fp.w / 2 + 16 && Math.abs(dy) <= fp.h / 2 + 16;
      })
      .sort((a, b) => {
        const da = Math.hypot(input.point.x - (a.x ?? 0), input.point.y - (a.y ?? 0));
        const db = Math.hypot(input.point.x - (b.x ?? 0), input.point.y - (b.y ?? 0));
        return da - db;
      });
    const support = supports[0];
    if (!support || typeof support.x !== "number" || typeof support.y !== "number") {
      return { ok: false, error: EDITOR_ERRORS.tabletopNeedsSupport };
    }
    return {
      ok: true,
      prop: {
        id: input.id,
        object: input.object,
        zone: support.zone ?? zone,
        on: support.id,
        dx: snapValue(input.point.x - support.x, input.fine),
        dy: snapValue(input.point.y - support.y, input.fine),
      },
    };
  }
  if (def.surface === "wall") {
    return {
      ok: true,
      prop: {
        id: input.id,
        object: input.object,
        zone,
        x: snapped.x + 8,
        y: snapped.y,
        ...(input.accent ? { accent: input.accent } : {}),
        ...(input.variant ? { variant: input.variant } : {}),
      },
    };
  }
  return {
    ok: true,
    prop: {
      id: input.id,
      object: input.object,
      zone,
      x: snapped.x,
      y: snapped.y,
      facing: input.facing,
      ...(input.accent ? { accent: input.accent } : {}),
      ...(input.variant ? { variant: input.variant } : {}),
    },
  };
}

export function buildDoorPlacement(
  spec: LayoutSpecV3,
  p: MapPoint,
  side: CardinalSide,
  desiredWidth: number
): { roomId: string; index: number; door: DoorSpec } | null {
  const room = [...spec.rooms]
    .reverse()
    .find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
  if (!room) return null;
  const span = side === "north" || side === "south" ? room.w : room.h;
  const width = Math.max(48, Math.min(Math.round(span - 16), Math.round(desiredWidth)));
  const baseCenter =
    side === "north" || side === "south" ? room.x + room.w / 2 : room.y + room.h / 2;
  const clickAlong = side === "north" || side === "south" ? p.x : p.y;
  let offset = Math.round((clickAlong - baseCenter) / 4) * 4;
  const maxOffset = Math.max(0, span / 2 - width / 2 - 8);
  offset = Math.max(-maxOffset, Math.min(maxOffset, offset));
  const index = room.doors?.length ?? 0;
  return { roomId: room.id, index, door: { side, width, offset } };
}

export function resolveTemplateDefinition(templateId: string): TemplateDefinition {
  return EDITOR_TEMPLATES.find((t) => t.id === templateId) ?? EDITOR_TEMPLATES[0];
}

export function findTemplateAnchor(
  spec: LayoutSpecV3,
  anchor: MapPoint,
  dims: { w: number; h: number }
): MapPoint {
  let x = snapValue(anchor.x - dims.w / 2);
  let y = snapValue(anchor.y - dims.h / 2);
  x = Math.max(16, Math.min(spec.size.w - dims.w - 16, x));
  y = Math.max(16, Math.min(spec.size.h - dims.h - 16, y));
  const overlaps = (rx: number, ry: number) =>
    spec.rooms.some(
      (r) =>
        rx < r.x + r.w + 7 && rx + dims.w + 7 > r.x && ry < r.y + r.h + 7 && ry + dims.h + 7 > r.y
    );
  for (let tries = 0; tries < 24 && overlaps(x, y); tries++) {
    x += 64;
    if (x + dims.w > spec.size.w - 16) {
      x = 16;
      y += 64;
    }
    y = Math.max(16, Math.min(spec.size.h - dims.h - 16, y));
  }
  return { x, y };
}

export function newBlankMapSpec(revision: number): LayoutSpecV3 {
  return {
    schema: "voffice-layout/3",
    version: 3,
    meta: {
      mapId: "default",
      revision,
      name: EDITOR_LABELS.blankMapName,
      profile: "custom",
    },
    size: { w: 960, h: 640 },
    wallThickness: 7,
    bars: [],
    rooms: [
      {
        id: "studio",
        kind: "open_room",
        x: 96,
        y: 96,
        w: 256,
        h: 192,
        cap: 0,
        doors: [{ side: "south", width: 64, offset: 0 }],
        region: {
          name: EDITOR_LABELS.defaultRegionName,
          plaque: EDITOR_LABELS.defaultRegionPlaque,
        },
        floor: { kind: "wood", theme: "sand" },
      },
    ],
    openRegions: [],
    props: [
      { id: "studio_desk", object: "desk", zone: "studio", x: 160, y: 140 },
      { id: "studio_chair", object: "chair", zone: "studio", x: 210, y: 200, facing: "west" },
    ],
    floorZones: [
      {
        id: "studio_floor",
        zone: "studio",
        roomId: "studio",
        layer: 0,
        kind: "wood",
        theme: "sand",
        rect: { x: 96, y: 96, w: 256, h: 192 },
      },
    ],
    spawn: {
      id: "office_spawn",
      label: EDITOR_LABELS.defaultSpawnLabel,
      x: 480,
      y: 480,
      zone: "office",
    },
    starts: [],
    walls: [],
    actors: [],
    portals: [],
  };
}
