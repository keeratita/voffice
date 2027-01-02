// Furnished cluster templates: one-click pod, focus booth, 4-seat
// meeting room and café corner blueprints (interior floor, furniture,
// tabletop accessories, seats and a clear doorway approach).

import type {
  DoorSpec,
  FloorZoneSpec,
  PropPlacementV3,
  RoomSpecV3,
} from "../map/compiler/types";
import { EDITOR_LABELS } from "./editor-messages";

export type TemplateId = "pod" | "booth" | "meeting" | "cafe";

export interface TemplateBlueprint {
  room: RoomSpecV3;
  floor: FloorZoneSpec;
  props: PropPlacementV3[];
}

export interface TemplateDefinition {
  id: TemplateId;
  label: string;
  kind: string;
  w: number;
  h: number;
}

export const EDITOR_TEMPLATES: readonly TemplateDefinition[] = [
  { id: "pod", label: EDITOR_LABELS.templates.pod, kind: "pod", w: 152, h: 142 },
  { id: "booth", label: EDITOR_LABELS.templates.booth, kind: "booth", w: 152, h: 168 },
  { id: "meeting", label: EDITOR_LABELS.templates.meeting, kind: "meeting", w: 280, h: 200 },
  { id: "cafe", label: EDITOR_LABELS.templates.cafe, kind: "open_room", w: 280, h: 200 },
] as const;

function makeRoom(
  roomId: string,
  kind: string,
  x: number,
  y: number,
  w: number,
  h: number,
  cap: number,
  doorWidth: number,
  plaque: string,
  name: string,
  doorsExtra: DoorSpec[] = []
): RoomSpecV3 {
  return {
    id: roomId,
    kind,
    x,
    y,
    w,
    h,
    cap,
    doors: [{ side: "south", width: doorWidth, offset: 0 }, ...doorsExtra],
    region: { name, plaque },
    floor: { kind: kind === "open_room" ? "terrazzo" : "wood", theme: kind === "open_room" ? "coral" : "sand" },
  };
}

export function buildTemplateBlueprint(
  template: TemplateId,
  roomId: string,
  x: number,
  y: number
): TemplateBlueprint {
  const name = roomId.replace(/_/g, " ");
  if (template === "pod") {
    const room = makeRoom(roomId, "pod", x, y, 152, 142, 5, 64, roomId.toUpperCase(), name);
    const desk = `${roomId}_desk`;
    const props: PropPlacementV3[] = [
      { id: desk, object: "desk", zone: roomId, x: x + 56, y: y + 42 },
      { id: `${roomId}_chair`, object: "chair", zone: roomId, x: x + 76, y: y + 76, facing: "north" },
      { id: `${roomId}_laptop`, object: "laptop", zone: roomId, on: desk, dx: 0, dy: -8 },
      { id: `${roomId}_plant`, object: "plant_small", zone: roomId, x: x + 22, y: y + 110 },
    ];
    return {
      room,
      floor: {
        id: `${roomId}_floor`,
        zone: roomId,
        roomId,
        layer: 0,
        kind: "wood",
        theme: "sand",
        rect: { x, y, w: 152, h: 142 },
      },
      props,
    };
  }
  if (template === "booth") {
    const room = makeRoom(roomId, "booth", x, y, 152, 168, 2, 64, roomId.toUpperCase(), name);
    const desk = `${roomId}_desk`;
    const props: PropPlacementV3[] = [
      { id: desk, object: "desk", zone: roomId, x: x + 56, y: y + 48 },
      { id: `${roomId}_chair`, object: "chair", zone: roomId, x: x + 76, y: y + 82, facing: "north" },
      { id: `${roomId}_laptop`, object: "laptop", zone: roomId, on: desk, dx: 0, dy: -8 },
      { id: `${roomId}_plant`, object: "plant_small", zone: roomId, x: x + 22, y: y + 136 },
    ];
    return {
      room,
      floor: {
        id: `${roomId}_floor`,
        zone: roomId,
        roomId,
        layer: 0,
        kind: "carpet",
        theme: "sage",
        rect: { x, y, w: 152, h: 168 },
      },
      props,
    };
  }
  if (template === "meeting") {
    const room = makeRoom(roomId, "meeting", x, y, 280, 200, 10, 72, roomId.toUpperCase(), name);
    const table = `${roomId}_table`;
    const cx = x + 140;
    const cy = y + 80;
    const props: PropPlacementV3[] = [
      { id: table, object: "meeting_table", zone: roomId, x: cx, y: cy },
      { id: `${roomId}_chair_n`, object: "chair", zone: roomId, x: cx, y: y + 42, facing: "south" },
      { id: `${roomId}_chair_w`, object: "chair", zone: roomId, x: x + 46, y: cy, facing: "east" },
      { id: `${roomId}_chair_e`, object: "chair", zone: roomId, x: x + 234, y: cy, facing: "west" },
      { id: `${roomId}_chair_sw`, object: "chair", zone: roomId, x: x + 48, y: y + 150, facing: "west" },
      { id: `${roomId}_laptop`, object: "laptop", zone: roomId, on: table, dx: -26, dy: -6 },
      { id: `${roomId}_notebook`, object: "notebook", zone: roomId, on: table, dx: 26, dy: -6 },
    ];
    return {
      room,
      floor: {
        id: `${roomId}_floor`,
        zone: roomId,
        roomId,
        layer: 0,
        kind: "wood",
        theme: "amber",
        rect: { x, y, w: 280, h: 200 },
      },
      props,
    };
  }
  const room = makeRoom(roomId, "open_room", x, y, 280, 200, 0, 64, roomId.toUpperCase(), name);
  const tableW = `${roomId}_table_w`;
  const tableE = `${roomId}_table_e`;
  const props: PropPlacementV3[] = [
    { id: tableW, object: "bistro_table", zone: roomId, x: x + 56, y: y + 108 },
    { id: `${roomId}_stool_w`, object: "stool", zone: roomId, x: x + 56, y: y + 150, facing: "north" },
    { id: `${roomId}_mug_w`, object: "mug", zone: roomId, on: tableW, dx: -8, dy: -4 },
    { id: tableE, object: "bistro_table", zone: roomId, x: x + 224, y: y + 108 },
    { id: `${roomId}_stool_e`, object: "stool", zone: roomId, x: x + 224, y: y + 150, facing: "north" },
    { id: `${roomId}_mug_e`, object: "mug", zone: roomId, on: tableE, dx: 6, dy: -4 },
    { id: `${roomId}_plant`, object: "plant_small", zone: roomId, x: x + 24, y: y + 160 },
  ];
  return {
    room,
    floor: {
      id: `${roomId}_floor`,
      zone: roomId,
      roomId,
      layer: 0,
      kind: "terrazzo",
      theme: "coral",
      rect: { x, y, w: 280, h: 200 },
    },
    props,
  };
}
