// Selection-kind dispatch table for pruning, deleting, nudging, and resolving
// diagnostic entity targets in the Map Editor without repeated if/else chains.

import type { LayoutSpecV3 } from "../map/compiler/types";
import type { Selection } from "./shell-types";
import type { EditorStore } from "./store";

type SelectionKind = Selection["kind"];

interface SelectionOps<K extends SelectionKind> {
  exists(spec: LayoutSpecV3, sel: Extract<Selection, { kind: K }>): boolean;
  remove(store: EditorStore, sel: Extract<Selection, { kind: K }>): void;
  nudge(store: EditorStore, sel: Extract<Selection, { kind: K }>, dx: number, dy: number): void;
}

const SELECTION_OPS: { [K in SelectionKind]: SelectionOps<K> } = {
  room: {
    exists: (spec, sel) => spec.rooms.some((r) => r.id === sel.id),
    remove: (store, sel) => store.removeRoom(sel.id),
    nudge: (store, sel, dx, dy) => {
      const room = store.spec.rooms.find((r) => r.id === sel.id);
      if (room) store.updateRoom(room.id, { x: room.x + dx, y: room.y + dy });
    },
  },
  prop: {
    exists: (spec, sel) => spec.props.some((p) => p.id === sel.id),
    remove: (store, sel) => store.removeProp(sel.id),
    nudge: (store, sel, dx, dy) => {
      const prop = store.spec.props.find((p) => p.id === sel.id);
      if (!prop) return;
      if (prop.on) {
        store.updateProp(prop.id, { dx: (prop.dx ?? 0) + dx, dy: (prop.dy ?? 0) + dy });
      } else if (typeof prop.x === "number" && typeof prop.y === "number") {
        store.updateProp(prop.id, { x: prop.x + dx, y: prop.y + dy });
      }
    },
  },
  region: {
    exists: (spec, sel) => (spec.openRegions ?? []).some((r) => r.id === sel.id),
    remove: (store, sel) => store.removeOpenRegion(sel.id),
    nudge: (store, sel, dx, dy) => {
      const region = store.spec.openRegions?.find((r) => r.id === sel.id);
      if (region) {
        store.updateOpenRegion(region.id, {
          rect: { ...region.rect, x: region.rect.x + dx, y: region.rect.y + dy },
        });
      }
    },
  },
  wall: {
    exists: (spec, sel) => (spec.walls ?? []).some((w) => w.id === sel.id),
    remove: (store, sel) => store.removeWall(sel.id),
    nudge: (store, sel, dx, dy) => {
      const wall = store.spec.walls?.find((w) => w.id === sel.id);
      if (wall) store.updateWall(sel.id, { x: wall.x + dx, y: wall.y + dy });
    },
  },
  door: {
    exists: (spec, sel) => Boolean(spec.rooms.find((r) => r.id === sel.roomId)?.doors?.[sel.index]),
    remove: (store, sel) => store.removeDoor(sel.roomId, sel.index),
    nudge: () => {},
  },
};

export function selectionExists(spec: LayoutSpecV3, sel: Selection): boolean {
  const ops = SELECTION_OPS[sel.kind] as SelectionOps<SelectionKind>;
  return ops.exists(spec, sel);
}

export function deleteSelectedEntity(store: EditorStore, sel: Selection): void {
  const ops = SELECTION_OPS[sel.kind] as SelectionOps<SelectionKind>;
  ops.remove(store, sel);
}

export function nudgeSelectedEntity(
  store: EditorStore,
  sel: Selection,
  dx: number,
  dy: number
): void {
  const ops = SELECTION_OPS[sel.kind] as SelectionOps<SelectionKind>;
  ops.nudge(store, sel, dx, dy);
}

export function resolveDiagnosticSelection(
  spec: LayoutSpecV3,
  entityId: string
): Selection | null {
  if (spec.props.some((p) => p.id === entityId)) return { kind: "prop", id: entityId };
  if (spec.rooms.some((r) => r.id === entityId)) return { kind: "room", id: entityId };
  if ((spec.openRegions ?? []).some((r) => r.id === entityId)) {
    return { kind: "region", id: entityId };
  }
  return null;
}
