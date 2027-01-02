// Pure-TS Map Editor state store: immutable snapshot history (cap 100) with
// named commands, undo/redo and room/prop/region/floor/spawn mutation helpers.

import type {
  DoorSpec,
  FloorZoneSpec,
  LayoutSpecV3,
  OpenRegionSpec,
  PropPlacementV3,
  RoomSpecV3,
  StartSpec,
  WallSegmentSpec,
} from "../map/compiler/types";
import { EDITOR_ERRORS, EDITOR_HISTORY, EDITOR_LABELS } from "./editor-messages";

export interface EditorHistoryEntry {
  label: string;
  spec: LayoutSpecV3;
}

export const EDITOR_HISTORY_CAP = 100;

export function cloneSpec<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** 16px coarse grid, 4px fine snap, and 7px shared-wall magnetic snap. */
export function snapValue(value: number, fine = false): number {
  const step = fine ? 4 : 16;
  return Math.round(value / step) * step;
}

export interface RectSnap {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function snapRoomRect(rect: RectSnap, others: readonly RoomSpecV3[], fine = false): RectSnap {
  let x = snapValue(rect.x, fine);
  let y = snapValue(rect.y, fine);
  const w = Math.max(48, snapValue(rect.w, fine));
  const h = Math.max(48, snapValue(rect.h, fine));
  if (fine) return { x, y, w, h };
  const wt = 7;
  for (const r of others) {
    for (const cx of [r.x + r.w + wt, r.x - w - wt, r.x, r.x + r.w - w]) {
      if (Math.abs(cx - rect.x) <= 8) x = cx;
    }
    for (const cy of [r.y + r.h + wt, r.y - h - wt, r.y, r.y + r.h - h]) {
      if (Math.abs(cy - rect.y) <= 8) y = cy;
    }
  }
  return { x, y, w, h };
}

export class EditorStore {
  private specValue: LayoutSpecV3;
  private past: EditorHistoryEntry[] = [];
  private future: EditorHistoryEntry[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(spec: LayoutSpecV3) {
    this.specValue = cloneSpec(spec);
  }

  get spec(): LayoutSpecV3 {
    return this.specValue;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get historyLabels(): string[] {
    return this.past.map((e) => e.label);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
  private commit(label: string, next: LayoutSpecV3): void {
    this.past.push({ label, spec: this.specValue });
    if (this.past.length > EDITOR_HISTORY_CAP) this.past.shift();
    this.future = [];
    this.specValue = next;
    this.notify();
  }

  replaceSpec(next: LayoutSpecV3, label: string = EDITOR_HISTORY.replaceSpec): void {
    this.commit(label, cloneSpec(next));
  }

  /** Update the published revision metadata without adding an undo entry. */
  setMetaRevision(revision: number): void {
    if (!this.specValue.meta) return;
    const next = cloneSpec(this.specValue);
    if (next.meta) next.meta.revision = revision;
    this.specValue = next;
  }

  batch(label: string, mutate: (draft: LayoutSpecV3) => void): void {
    const draft = cloneSpec(this.specValue);
    mutate(draft);
    this.commit(label, draft);
  }

  undo(): boolean {
    const entry = this.past.pop();
    if (!entry) return false;
    this.future.push({ label: entry.label, spec: this.specValue });
    this.specValue = entry.spec;
    this.notify();
    return true;
  }

  redo(): boolean {
    const entry = this.future.pop();
    if (!entry) return false;
    this.past.push({ label: entry.label, spec: this.specValue });
    this.specValue = entry.spec;
    this.notify();
    return true;
  }

  setSpawn(x: number, y: number, id = "office_spawn"): void {
    this.batch(EDITOR_HISTORY.setSpawn, (spec) => {
      const prev = spec.spawn;
      const spawn: StartSpec = {
        id: prev?.id || id,
        label: prev?.label ?? EDITOR_LABELS.defaultSpawnLabel,
        x,
        y,
        zone: prev?.zone ?? "office",
      };
      spec.spawn = spawn;
      if (!Array.isArray(spec.starts)) spec.starts = [];
    });
  }

  addRoom(room: Omit<RoomSpecV3, "doors"> & { doors?: DoorSpec[] }, floor?: Partial<FloorZoneSpec>): string {
    this.batch(EDITOR_HISTORY.addRoom, (spec) => {
      spec.rooms.push({
        ...room,
        doors: room.doors?.length ? room.doors : [],
        region: room.region ?? { name: room.id.replace(/_/g, " "), plaque: room.id.toUpperCase() },
      });
      if (!spec.floorZones) spec.floorZones = [];
      if (!spec.floorZones.some((f) => f.roomId === room.id)) {
        spec.floorZones.push({
          id: `${room.id}_floor`,
          zone: room.id,
          roomId: room.id,
          layer: 0,
          kind: floor?.kind ?? room.floor?.kind ?? "wood",
          theme: floor?.theme ?? room.floor?.theme ?? "sand",
          ...(floor?.pattern || room.floor?.pattern ? { pattern: floor?.pattern ?? room.floor?.pattern } : {}),
          rect: { x: room.x, y: room.y, w: room.w, h: room.h },
        });
      }
    });
    return room.id;
  }

  updateRoom(id: string, patch: Partial<RoomSpecV3>): void {
    this.batch(EDITOR_HISTORY.editRoom, (spec) => {
      const room = spec.rooms.find((r) => r.id === id);
      if (!room) return;
      Object.assign(room, patch);
      const zone = (spec.floorZones ?? []).find((f) => f.roomId === id);
      if (zone) zone.rect = { x: room.x, y: room.y, w: room.w, h: room.h };
    });
  }

  /** Clone a room's geometry, doors, floor zone and contained props shifted
   * slightly into free space for quick cluster duplication. */
  duplicateRoom(id: string, shift = 32): string {
    const source0 = this.specValue.rooms.find((r) => r.id === id);
    if (!source0) throw new Error(EDITOR_ERRORS.roomNotFound(id));
    const newId = this.nextId(
      source0.kind === "open_room" ? "room" : source0.kind,
      this.specValue.rooms.map((r) => r.id)
    );
    this.batch(EDITOR_HISTORY.duplicateRoom, (spec) => {
      const source = spec.rooms.find((r) => r.id === id)!;
      const nx = Math.max(0, Math.min(spec.size.w - source.w, source.x + shift));
      const ny = Math.max(0, Math.min(spec.size.h - source.h, source.y + shift));
      const clone: RoomSpecV3 = {
        ...cloneSpec(source),
        id: newId,
        x: nx,
        y: ny,
        doors: cloneSpec(source.doors ?? []),
        region: {
          name: EDITOR_LABELS.copyName(source.region?.name ?? source.id),
          plaque: EDITOR_LABELS.copyPlaque(source.region?.plaque ?? source.id.toUpperCase()),
        },
      };
      spec.rooms.push(clone);
      const zone = (spec.floorZones ?? []).find((f) => f.roomId === id);
      if (zone) {
        spec.floorZones = spec.floorZones ?? [];
        spec.floorZones.push({
          ...cloneSpec(zone),
          id: `${newId}_floor`,
          zone: newId,
          roomId: newId,
          rect: { x: nx, y: ny, w: source.w, h: source.h },
        });
      }
      const usedIds = new Set(spec.props.map((p) => p.id));
      const allocate = (object: string): string => {
        let n = 1;
        for (const pid of usedIds) {
          const match = /^(.*?)(\d+)$/.exec(pid);
          if (match && match[1] === `${object}_`) n = Math.max(n, Number(match[2]) + 1);
        }
        let candidate = `${object}_${n}`;
        while (usedIds.has(candidate)) {
          n++;
          candidate = `${object}_${n}`;
        }
        usedIds.add(candidate);
        return candidate;
      };
      const idMap = new Map<string, string>();
      const originals = spec.props.filter((prop) => prop.zone === id);
      for (const prop of originals) idMap.set(prop.id, allocate(prop.object));
      const dx = nx - source.x;
      const dy = ny - source.y;
      const clones = originals.map((prop) => {
        const copy = cloneSpec(prop);
        copy.id = idMap.get(prop.id)!;
        copy.zone = newId;
        if (!copy.on && typeof copy.x === "number" && typeof copy.y === "number") {
          copy.x = Math.max(0, Math.min(spec.size.w, copy.x + dx));
          copy.y = Math.max(0, Math.min(spec.size.h, copy.y + dy));
        }
        if (copy.on && idMap.has(copy.on)) copy.on = idMap.get(copy.on)!;
        return copy;
      });
      spec.props.push(...clones);
    });
    return newId;
  }

  /** Clone one prop slightly offset; tabletop copies remain bound to their support. */
  duplicateProp(id: string, shift = 16): string {
    const prop = this.specValue.props.find((p) => p.id === id);
    if (!prop) throw new Error(EDITOR_ERRORS.propNotFound(id));
    const newId = this.nextId(prop.object, this.specValue.props.map((p) => p.id));
    this.batch(EDITOR_HISTORY.duplicateProp, (spec) => {
      const source = spec.props.find((p) => p.id === id)!;
      const copy = cloneSpec(source);
      copy.id = newId;
      if (!copy.on && typeof copy.x === "number" && typeof copy.y === "number") {
        copy.x = Math.min(spec.size.w, copy.x + shift);
        copy.y = Math.min(spec.size.h, copy.y + shift);
      }
      spec.props.push(copy);
    });
    return newId;
  }

  removeRoom(id: string): void {
    this.batch(EDITOR_HISTORY.deleteRoom, (spec) => {
      spec.rooms = spec.rooms.filter((r) => r.id !== id);
      spec.floorZones = (spec.floorZones ?? []).filter((f) => f.roomId !== id);
      spec.props = spec.props.filter((p) => p.zone !== id);
    });
  }

  addDoor(roomId: string, door: DoorSpec): void {
    this.batch(EDITOR_HISTORY.addDoor, (spec) => {
      const room = spec.rooms.find((r) => r.id === roomId);
      if (room) room.doors = [...(room.doors ?? []), door];
    });
  }

  updateDoor(roomId: string, index: number, patch: Partial<DoorSpec>): void {
    this.batch(EDITOR_HISTORY.editDoor, (spec) => {
      const door = spec.rooms.find((r) => r.id === roomId)?.doors?.[index];
      if (door) Object.assign(door, patch);
    });
  }

  removeDoor(roomId: string, index: number): void {
    this.batch(EDITOR_HISTORY.deleteDoor, (spec) => {
      const room = spec.rooms.find((r) => r.id === roomId);
      if (room?.doors) room.doors.splice(index, 1);
    });
  }

  addProp(prop: PropPlacementV3): void {
    this.batch(EDITOR_HISTORY.placeProp, (spec) => spec.props.push(prop));
  }

  updateProp(id: string, patch: Partial<PropPlacementV3>): void {
    this.batch(EDITOR_HISTORY.editProp, (spec) => {
      const prop = spec.props.find((p) => p.id === id);
      if (prop) Object.assign(prop, patch);
    });
  }

  moveProp(id: string, x: number, y: number): void {
    this.batch(EDITOR_HISTORY.moveProp, (spec) => {
      const prop = spec.props.find((p) => p.id === id);
      if (!prop) return;
      if (prop.on) {
        const support = spec.props.find((s) => s.id === prop.on);
        if (support && typeof support.x === "number" && typeof support.y === "number") {
          prop.dx = x - support.x;
          prop.dy = y - support.y;
        }
      } else {
        prop.x = x;
        prop.y = y;
      }
    });
  }

  rotateProp(id: string, direction: "cw" | "ccw" = "cw"): void {
    const order = ["south", "west", "north", "east"];
    this.batch(EDITOR_HISTORY.rotateProp, (spec) => {
      const prop = spec.props.find((p) => p.id === id);
      if (!prop) return;
      const idx = Math.max(0, order.indexOf(prop.facing ?? "south"));
      prop.facing = order[(idx + (direction === "cw" ? 1 : 3)) % 4] as PropPlacementV3["facing"];
    });
  }

  removeProp(id: string): void {
    this.batch(EDITOR_HISTORY.deleteProp, (spec) => {
      spec.props = spec.props.filter((p) => p.id !== id && p.on !== id);
    });
  }

  addOpenRegion(region: OpenRegionSpec): void {
    this.batch(EDITOR_HISTORY.addOpenRegion, (spec) => {
      if (!spec.openRegions) spec.openRegions = [];
      spec.openRegions.push(region);
    });
  }

  updateOpenRegion(id: string, patch: Partial<OpenRegionSpec>): void {
    this.batch(EDITOR_HISTORY.editOpenRegion, (spec) => {
      const region = spec.openRegions?.find((r) => r.id === id);
      if (region) Object.assign(region, patch);
    });
  }

  removeOpenRegion(id: string): void {
    this.batch(EDITOR_HISTORY.deleteOpenRegion, (spec) => {
      spec.openRegions = (spec.openRegions ?? []).filter((r) => r.id !== id);
    });
  }

  addStart(start: StartSpec): void {
    this.batch(EDITOR_HISTORY.addRouteStart, (spec) => {
      if (!Array.isArray(spec.starts)) spec.starts = [];
      spec.starts.push(start);
    });
  }

  removeStart(id: string): void {
    this.batch(EDITOR_HISTORY.deleteRouteStart, (spec) => {
      spec.starts = (spec.starts ?? []).filter((s) => s.id !== id);
    });
  }

  addWall(wall: WallSegmentSpec): void {
    this.batch(EDITOR_HISTORY.addWall, (spec) => {
      if (!spec.walls) spec.walls = [];
      spec.walls.push(wall);
    });
  }

  updateWall(id: string, patch: Partial<WallSegmentSpec>): void {
    this.batch(EDITOR_HISTORY.editWall, (spec) => {
      const wall = spec.walls?.find((w) => w.id === id);
      if (wall) Object.assign(wall, patch);
    });
  }

  removeWall(id: string): void {
    this.batch(EDITOR_HISTORY.deleteWall, (spec) => {
      spec.walls = (spec.walls ?? []).filter((w) => w.id !== id);
    });
  }

  /** Paint the room/base floor zone containing a point if present. */
  paintFloorAt(
    x: number,
    y: number,
    style: { kind: string; theme: string; pattern?: string }
  ): boolean {
    const zones = this.specValue.floorZones ?? [];
    const hit = [...zones]
      .reverse()
      .find(
        (f) => x >= f.rect.x && x <= f.rect.x + f.rect.w && y >= f.rect.y && y <= f.rect.y + f.rect.h
      );
    if (!hit) return false;
    this.batch(EDITOR_HISTORY.paintFloor, (spec) => {
      const zone = (spec.floorZones ?? []).find((f) => f.id === hit.id);
      if (!zone) return;
      zone.kind = style.kind;
      zone.theme = style.theme;
      if (style.pattern) zone.pattern = style.pattern;
      else delete zone.pattern;
    });
    return true;
  }

  nextId(prefix: string, existing: Iterable<string>): string {
    const set = new Set(existing);
    let n = 1;
    for (const id of set) {
      const m = /^(.*?)(\d+)$/.exec(id);
      if (m && m[1] === `${prefix}_`) n = Math.max(n, Number(m[2]) + 1);
    }
    let candidate = `${prefix}_${n}`;
    while (set.has(candidate)) {
      n++;
      candidate = `${prefix}_${n}`;
    }
    return candidate;
  }
  nextRoomId(kind: string): string {
    return this.nextId(kind === "open_room" ? "room" : kind, this.specValue.rooms.map((r) => r.id));
  }
  nextPropId(object: string): string {
    return this.nextId(object, this.specValue.props.map((p) => p.id));
  }
  nextRegionId(): string {
    return this.nextId("region", (this.specValue.openRegions ?? []).map((r) => r.id));
  }
  nextWallId(): string {
    return this.nextId("wall", (this.specValue.walls ?? []).map((w) => w.id ?? ""));
  }
}
