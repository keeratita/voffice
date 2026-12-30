// Live Gather.town-style pod decoration controller: handles drag/drop ghost
// preview at 60 FPS (zero WS frames while dragging), serialized live commits
// (`expectedRev` + coalesced pending doc), undo/redo snapshots, rollback on
// server rejection, and keyboard shortcuts respecting `isTyping()`.

import { POD_DECOR_CATALOG } from "../contracts/pod-decor.generated";
import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import { podDecorBridge, type PodDecorPlacementTool, type PodDecorSelection } from "../app/pod-decor/pod-decor-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import { isTyping } from "../dom";
import type { Room, Wall } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import {
  clonePodDecorDoc,
  emptyPodDecorDoc,
  extractPodBaseProps,
  gridSnap,
  makeDecorItemId,
  orientedFootprint,
  podEditableBounds,
  validatePodDecor,
} from "../podDecor";
import type { ClientState } from "../state";
import type { PodDecorDoc } from "../wire";

const UNDO_CAP = 50;
const FACING_ORDER = ["south", "west", "north", "east"] as const;

export interface PodDecorGhostState {
  region: string;
  bounds: ReturnType<typeof podEditableBounds>;
  lockedDesk: Wall | null;
  previewRect: Wall | null;
  previewValid: boolean;
  previewReason: string;
  selectedRect: Wall | null;
}

export interface PodDecorHost {
  state: ClientState;
  conn: Connection;
  rooms(): Room[];
  fixtures(): LayoutFixtures;
  regionNameOf(regionId: string): string;
  toast(text: string, hue: string): void;
  applyPodDecorVisual(region: string, decor: PodDecorDoc | null): void;
  focusPodCamera(room: Room): void;
  setGhostOverlay(ghost: PodDecorGhostState | null): void;
}

export class PodDecorController {
  private activeRegion: string | null = null;
  private activeTool: PodDecorPlacementTool | null = null;
  private selection: PodDecorSelection | null = null;
  private draftDoc: PodDecorDoc | null = null;
  private confirmedDoc: PodDecorDoc | null = null;
  private baseRev = 0;
  private inFlight = false;
  private pendingDoc: PodDecorDoc | null = null;
  private undoStack: PodDecorDoc[] = [];
  private redoStack: PodDecorDoc[] = [];
  private pointerX = 0;
  private pointerY = 0;
  private dragStart: { kind: PodDecorSelection["kind"]; id: string; origX: number; origY: number } | null = null;
  private lastGhostRect: Wall | null = null;
  private lastGhostValid = true;
  private lastGhostReason = "";
  private readonly onKeyDown = (ev: KeyboardEvent): void => {
    if (!this.activeRegion || isTyping()) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      if (this.activeTool) {
        this.setTool(null);
      } else if (this.selection) {
        this.setSelection(null);
      } else {
        this.close();
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      this.redo();
      return;
    }
    if (!this.selection) return;
    if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      this.deleteSelected();
    } else if (ev.key.toLowerCase() === "r") {
      ev.preventDefault();
      this.rotateSelected();
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      this.nudgeSelected(-4, 0);
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      this.nudgeSelected(4, 0);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      this.nudgeSelected(0, -4);
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      this.nudgeSelected(0, 4);
    }
  };

  constructor(private readonly host: PodDecorHost) {
    podDecorBridge.register({
      open: (region) => this.open(region),
      close: () => this.close(),
      setTab: () => this.setTool(null),
      selectTool: (tool) => {
        this.activeTool = tool;
        this.selection = null;
        podDecorBridge.selection.set(null);
        this.refreshGhost();
      },
      updateDoc: (updater) => {
        if (!this.draftDoc) return;
        const next = updater(clonePodDecorDoc(this.draftDoc));
        this.commitDoc(next);
      },
      rotateSelected: () => this.rotateSelected(),
      nudgeSelected: (dx, dy) => this.nudgeSelected(dx, dy),
      deleteSelected: () => this.deleteSelected(),
      undo: () => this.undo(),
      redo: () => this.redo(),
      resetPod: () => this.resetPod(),
    });
  }

  isOpen(): boolean {
    return this.activeRegion !== null;
  }

  currentRegion(): string | null {
    return this.activeRegion;
  }

  private currentRoom(): Room | null {
    if (!this.activeRegion) return null;
    return this.host.rooms().find((r) => r.id === this.activeRegion && r.kind === "pod") ?? null;
  }

  open(region: string): void {
    if (this.host.state.home !== region) {
      this.host.toast("Claim this pod before decorating it", PALETTE.brass);
      return;
    }
    const room = this.host.rooms().find((r) => r.id === region && r.kind === "pod");
    if (!room) return;
    this.activeRegion = region;
    this.activeTool = null;
    this.selection = null;
    this.dragStart = null;
    const entry = this.host.state.podDecor.get(region);
    this.baseRev = entry?.rev ?? 0;
    this.confirmedDoc = entry ? clonePodDecorDoc(entry.decor) : emptyPodDecorDoc();
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
    this.inFlight = false;
    this.pendingDoc = null;
    this.undoStack = [];
    this.redoStack = [];
    this.syncBridgeMeta(room);
    podDecorBridge.activeTool.set(null);
    podDecorBridge.selection.set(null);
    podDecorBridge.statusMessage.set("Click an item to place or drag existing decor");
    podDecorBridge.open.set(true);
    this.host.focusPodCamera(room);
    this.refreshGhost();
    if (typeof window !== "undefined") window.addEventListener("keydown", this.onKeyDown);
  }

  close(): void {
    if (!this.activeRegion) return;
    this.activeRegion = null;
    this.activeTool = null;
    this.selection = null;
    this.dragStart = null;
    this.pendingDoc = null;
    this.host.setGhostOverlay(null);
    podDecorBridge.activeTool.set(null);
    podDecorBridge.selection.set(null);
    podDecorBridge.open.set(false);
    podDecorBridge.region.set(null);
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.onKeyDown);
  }

  resetCaches(): void {
    this.close();
  }

  private setTool(tool: PodDecorPlacementTool | null): void {
    this.activeTool = tool;
    podDecorBridge.activeTool.set(tool);
    this.refreshGhost();
  }

  private setSelection(sel: PodDecorSelection | null): void {
    this.selection = sel;
    podDecorBridge.selection.set(sel);
    this.refreshGhost();
  }

  private syncBridgeMeta(room: Room): void {
    const base = extractPodBaseProps(room, this.host.fixtures());
    const bounds = podEditableBounds(room);
    podDecorBridge.region.set(room.id);
    podDecorBridge.podLabel.set(this.host.regionNameOf(room.id));
    podDecorBridge.baseDeskId.set(base.desk?.id ?? null);
    podDecorBridge.hasNorthDoor.set(bounds.northDoorGaps.length > 0);
    const supports: Array<{ id: string; label: string }> = [];
    if (base.desk) supports.push({ id: base.desk.id, label: "Pod desk" });
    for (const g of this.draftDoc?.ground ?? []) {
      const meta = POD_DECOR_CATALOG.objects[g.object];
      if (meta?.supportsTabletop) supports.push({ id: g.id, label: meta.label });
    }
    podDecorBridge.supports.set(supports);
    podDecorBridge.doc.set(this.draftDoc ? clonePodDecorDoc(this.draftDoc) : null);
    podDecorBridge.canUndo.set(this.undoStack.length > 0);
    podDecorBridge.canRedo.set(this.redoStack.length > 0);
    podDecorBridge.saving.set(this.inFlight);
  }

  private participantsInPod(room: Room): Array<{ x: number; y: number }> {
    const out: Array<{ x: number; y: number }> = [];
    for (const p of this.host.state.participants.values()) {
      if (p.x >= room.x && p.x <= room.x + room.w && p.y >= room.y && p.y <= room.y + room.h) {
        out.push({ x: p.x, y: p.y });
      }
    }
    return out;
  }

  private priorSolids(room: Room): Wall[] {
    const prev = this.confirmedDoc;
    if (!prev) return [];
    const out: Wall[] = [];
    for (const g of prev.ground ?? []) {
      const meta = PROP_CATALOG[g.object];
      if (!meta?.solid) continue;
      const fp = orientedFootprint(g.object, g.facing);
      out.push({ x: room.x + g.x - fp.w / 2, y: room.y + g.y - fp.h / 2, w: fp.w, h: fp.h });
    }
    return out;
  }

  private commitDoc(next: PodDecorDoc, pushUndo = true): boolean {
    const room = this.currentRoom();
    if (!room || !this.draftDoc) return false;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const verdict = validatePodDecor(next, room, base, this.priorSolids(room), this.participantsInPod(room));
    if (!verdict.ok) {
      podDecorBridge.statusMessage.set(verdict.reason || "Can't place there");
      this.host.toast(verdict.reason || "Can't place there", PALETTE.brass);
      return false;
    }
    if (pushUndo) {
      this.undoStack.push(clonePodDecorDoc(this.draftDoc));
      if (this.undoStack.length > UNDO_CAP) this.undoStack.shift();
      this.redoStack = [];
    }
    this.draftDoc = clonePodDecorDoc(next);
    this.host.applyPodDecorVisual(room.id, this.draftDoc);
    this.syncBridgeMeta(room);
    this.refreshGhost();
    this.enqueueLiveSend(room.id, this.draftDoc);
    return true;
  }

  private enqueueLiveSend(region: string, doc: PodDecorDoc): void {
    if (typeof this.host.conn.sendPodDecorSet !== "function") return;
    if (this.inFlight) {
      this.pendingDoc = clonePodDecorDoc(doc);
      podDecorBridge.saving.set(true);
      return;
    }
    this.inFlight = true;
    podDecorBridge.saving.set(true);
    this.host.conn.sendPodDecorSet(region, this.baseRev, clonePodDecorDoc(doc));
  }

  onServerPodDecorSync(pods: Array<{ region: string; rev: number; decor: PodDecorDoc }>): void {
    this.host.state.podDecor.clear();
    for (const entry of pods) {
      this.host.state.podDecor.set(entry.region, {
        rev: entry.rev,
        decor: clonePodDecorDoc(entry.decor),
      });
      this.host.applyPodDecorVisual(entry.region, entry.decor);
    }
    if (this.activeRegion) {
      const current = this.host.state.podDecor.get(this.activeRegion);
      this.baseRev = current?.rev ?? 0;
      this.confirmedDoc = current ? clonePodDecorDoc(current.decor) : emptyPodDecorDoc();
      if (!this.inFlight) {
        this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
        const room = this.currentRoom();
        if (room) this.syncBridgeMeta(room);
      }
    }
  }

  onServerPodDecor(region: string, rev: number, decor: PodDecorDoc | null): void {
    if (decor) {
      this.host.state.podDecor.set(region, { rev, decor: clonePodDecorDoc(decor) });
    } else {
      this.host.state.podDecor.delete(region);
    }
    this.host.applyPodDecorVisual(region, decor);
    if (this.activeRegion !== region) return;
    this.baseRev = rev;
    this.confirmedDoc = decor ? clonePodDecorDoc(decor) : emptyPodDecorDoc();
    if (this.pendingDoc) {
      const queued = this.pendingDoc;
      this.pendingDoc = null;
      this.inFlight = true;
      podDecorBridge.saving.set(true);
      this.host.conn.sendPodDecorSet?.(region, this.baseRev, queued);
      return;
    }
    this.inFlight = false;
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
    const room = this.currentRoom();
    if (room) this.syncBridgeMeta(room);
    podDecorBridge.saving.set(false);
    podDecorBridge.statusMessage.set("Saved live");
    this.refreshGhost();
  }

  onServerError(code: string, message: string): void {
    if (!this.activeRegion) {
      this.host.toast(message, PALETTE.brass);
      return;
    }
    this.pendingDoc = null;
    this.inFlight = false;
    const entry = this.host.state.podDecor.get(this.activeRegion);
    this.baseRev = entry?.rev ?? this.baseRev;
    this.confirmedDoc = entry ? clonePodDecorDoc(entry.decor) : emptyPodDecorDoc();
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
    this.host.applyPodDecorVisual(this.activeRegion, entry?.decor ?? null);
    const room = this.currentRoom();
    if (room) this.syncBridgeMeta(room);
    podDecorBridge.saving.set(false);
    podDecorBridge.statusMessage.set(message || code);
    this.host.toast(message || "Couldn't save pod decor", PALETTE.brass);
    this.refreshGhost();
  }

  undo(): void {
    if (!this.draftDoc || this.undoStack.length === 0) return;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(clonePodDecorDoc(this.draftDoc));
    this.commitDoc(prev, false);
  }

  redo(): void {
    if (!this.draftDoc || this.redoStack.length === 0) return;
    const next = this.redoStack.pop()!;
    this.undoStack.push(clonePodDecorDoc(this.draftDoc));
    this.commitDoc(next, false);
  }

  resetPod(): void {
    const region = this.activeRegion;
    if (!region || typeof this.host.conn.sendPodDecorReset !== "function") return;
    this.undoStack = [];
    this.redoStack = [];
    this.selection = null;
    this.pendingDoc = null;
    this.inFlight = true;
    podDecorBridge.selection.set(null);
    podDecorBridge.saving.set(true);
    this.host.conn.sendPodDecorReset(region, this.baseRev);
  }

  rotateSelected(): void {
    if (!this.draftDoc || !this.selection || this.selection.kind !== "ground") return;
    const next = clonePodDecorDoc(this.draftDoc);
    const item = next.ground?.find((g) => g.id === this.selection!.id);
    if (!item) return;
    const meta = POD_DECOR_CATALOG.objects[item.object];
    if (!meta?.allowsFacing) return;
    const idx = FACING_ORDER.indexOf((item.facing ?? "south") as (typeof FACING_ORDER)[number]);
    item.facing = FACING_ORDER[(idx + 1) % FACING_ORDER.length];
    this.commitDoc(next);
  }

  nudgeSelected(dx: number, dy: number): void {
    if (!this.draftDoc || !this.selection) return;
    const next = clonePodDecorDoc(this.draftDoc);
    const sel = this.selection;
    if (sel.kind === "wall") {
      const item = next.wall?.find((w) => w.id === sel.id);
      if (!item) return;
      item.x += dx;
      item.y += dy;
    } else if (sel.kind === "ground") {
      const item = next.ground?.find((g) => g.id === sel.id);
      if (!item) return;
      item.x += dx;
      item.y += dy;
    } else if (sel.kind === "tabletop") {
      const item = next.tabletop?.find((t) => t.id === sel.id);
      if (!item) return;
      item.dx += Math.round(dx / 2);
      item.dy += Math.round(dy / 2);
    } else if (sel.kind === "rug" && next.rug) {
      next.rug.x += dx;
      next.rug.y += dy;
    }
    this.commitDoc(next);
  }

  deleteSelected(): void {
    if (!this.draftDoc || !this.selection) return;
    const next = clonePodDecorDoc(this.draftDoc);
    const sel = this.selection;
    if (sel.kind === "wall") next.wall = (next.wall ?? []).filter((w) => w.id !== sel.id);
    else if (sel.kind === "ground") {
      next.ground = (next.ground ?? []).filter((g) => g.id !== sel.id);
      next.tabletop = (next.tabletop ?? []).filter((t) => t.support !== sel.id);
    } else if (sel.kind === "tabletop") next.tabletop = (next.tabletop ?? []).filter((t) => t.id !== sel.id);
    else if (sel.kind === "rug") next.rug = null;
    if (this.commitDoc(next)) this.setSelection(null);
  }

  handlePointerMove(wx: number, wy: number): boolean {
    if (!this.activeRegion) return false;
    this.pointerX = wx;
    this.pointerY = wy;
    this.refreshGhost();
    return this.activeTool !== null || this.dragStart !== null;
  }

  handleWorldClick(wx: number, wy: number): boolean {
    if (!this.activeRegion || !this.draftDoc) return false;
    const room = this.currentRoom();
    if (!room) return false;
    this.pointerX = wx;
    this.pointerY = wy;
    if (this.activeTool) {
      const candidate = this.buildCandidateWithTool(room, wx, wy);
      if (candidate && this.commitDoc(candidate.doc)) {
        this.activeTool = null;
        podDecorBridge.activeTool.set(null);
        this.setSelection(candidate.selection);
      }
      return true;
    }
    const hit = this.hitTestItem(room, wx - room.x, wy - room.y);
    if (hit) {
      if (this.selection && this.selection.kind === hit.kind && this.selection.id === hit.id) {
        // Second click on an already-selected item does nothing; user drags or nudges.
        this.refreshGhost();
      } else {
        this.setSelection(hit);
      }
      return true;
    }
    // Clicking elsewhere inside the pod moves the selected item directly (great for touch too).
    if (this.selection && wx >= room.x && wx <= room.x + room.w && wy >= room.y && wy <= room.y + room.h) {
      const moved = this.moveSelectedTo(room, wx - room.x, wy - room.y);
      if (moved) this.commitDoc(moved);
      return true;
    }
    this.setSelection(null);
    return true;
  }

  private hitTestItem(room: Room, lx: number, ly: number): PodDecorSelection | null {
    const doc = this.draftDoc;
    if (!doc) return null;
    const base = extractPodBaseProps(room, this.host.fixtures());
    for (let i = (doc.tabletop?.length ?? 0) - 1; i >= 0; i--) {
      const item = doc.tabletop![i]!;
      const sup = this.supportCenter(room, base, item.support);
      const fp = PROP_CATALOG[item.object]?.footprint;
      if (!sup || !fp) continue;
      const sx = sup.x + item.dx;
      const sy = sup.y + item.dy;
      if (Math.abs(lx - sx) <= fp.w / 2 + 4 && Math.abs(ly - sy) <= fp.h / 2 + 4) {
        return { kind: "tabletop", id: item.id };
      }
    }
    for (let i = (doc.ground?.length ?? 0) - 1; i >= 0; i--) {
      const item = doc.ground![i]!;
      const fp = orientedFootprint(item.object, item.facing);
      if (Math.abs(lx - item.x) <= fp.w / 2 + 2 && Math.abs(ly - item.y) <= fp.h / 2 + 2) {
        return { kind: "ground", id: item.id };
      }
    }
    for (let i = (doc.wall?.length ?? 0) - 1; i >= 0; i--) {
      const item = doc.wall![i]!;
      const fp = PROP_CATALOG[item.object]?.footprint;
      if (!fp) continue;
      if (lx >= item.x && lx <= item.x + fp.w && ly >= item.y && ly <= item.y + fp.h) {
        return { kind: "wall", id: item.id };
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

  private supportCenter(
    room: Room,
    base: ReturnType<typeof extractPodBaseProps>,
    supportId: string
  ): { x: number; y: number } | null {
    if (base.desk && base.desk.id === supportId) {
      return { x: base.desk.x - room.x, y: base.desk.y - room.y };
    }
    const g = this.draftDoc?.ground?.find((item) => item.id === supportId);
    return g ? { x: g.x, y: g.y } : null;
  }

  private moveSelectedTo(room: Room, lx: number, ly: number): PodDecorDoc | null {
    if (!this.draftDoc || !this.selection) return null;
    const next = clonePodDecorDoc(this.draftDoc);
    const sel = this.selection;
    if (sel.kind === "wall") {
      const item = next.wall?.find((w) => w.id === sel.id);
      const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
      if (!item || !fp) return null;
      const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
      item.x = snapped.x;
      item.y = snapped.y;
    } else if (sel.kind === "ground") {
      const item = next.ground?.find((g) => g.id === sel.id);
      if (!item) return null;
      const snapped = gridSnap(lx, ly, 4);
      item.x = snapped.x;
      item.y = snapped.y;
    } else if (sel.kind === "tabletop") {
      const item = next.tabletop?.find((t) => t.id === sel.id);
      const base = extractPodBaseProps(room, this.host.fixtures());
      const sup = item ? this.supportCenter(room, base, item.support) : null;
      if (!item || !sup) return null;
      const snapped = gridSnap(lx - sup.x, ly - sup.y, 2);
      item.dx = snapped.x;
      item.dy = snapped.y;
    } else if (sel.kind === "rug" && next.rug) {
      const snapped = gridSnap(lx - next.rug.w / 2, ly - next.rug.h / 2, 4);
      next.rug.x = snapped.x;
      next.rug.y = snapped.y;
    }
    return next;
  }

  private buildCandidateWithTool(
    room: Room,
    wx: number,
    wy: number
  ): { doc: PodDecorDoc; selection: PodDecorSelection; rect: Wall } | null {
    if (!this.draftDoc || !this.activeTool) return null;
    const tool = this.activeTool;
    const lx = wx - room.x;
    const ly = wy - room.y;
    const next = clonePodDecorDoc(this.draftDoc);
    const id = makeDecorItemId(tool.kind[0]!);
    if (tool.kind === "wall") {
      const fp = PROP_CATALOG[tool.object]?.footprint;
      if (!fp) return null;
      const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
      next.wall = [...(next.wall ?? []), { id, object: tool.object, variant: tool.variant, x: snapped.x, y: snapped.y }];
      return {
        doc: next,
        selection: { kind: "wall", id },
        rect: { x: room.x + snapped.x, y: room.y + snapped.y, w: fp.w, h: fp.h },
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
      return {
        doc: next,
        selection: { kind: "ground", id },
        rect: { x: room.x + snapped.x - fp.w / 2, y: room.y + snapped.y - fp.h / 2, w: fp.w, h: fp.h },
      };
    }
    const base = extractPodBaseProps(room, this.host.fixtures());
    const supportId = tool.support ?? base.desk?.id;
    const sup = supportId ? this.supportCenter(room, base, supportId) : null;
    const fp = PROP_CATALOG[tool.object]?.footprint;
    if (!supportId || !sup || !fp) return null;
    const snapped = gridSnap(lx - sup.x, ly - sup.y, 2);
    next.tabletop = [
      ...(next.tabletop ?? []),
      { id, object: tool.object, variant: tool.variant, support: supportId, dx: snapped.x, dy: snapped.y },
    ];
    return {
      doc: next,
      selection: { kind: "tabletop", id },
      rect: {
        x: room.x + sup.x + snapped.x - fp.w / 2,
        y: room.y + sup.y + snapped.y - fp.h / 2,
        w: fp.w,
        h: fp.h,
      },
    };
  }

  private selectedGlobalRect(room: Room): Wall | null {
    if (!this.draftDoc || !this.selection) return null;
    const sel = this.selection;
    const base = extractPodBaseProps(room, this.host.fixtures());
    if (sel.kind === "wall") {
      const item = this.draftDoc.wall?.find((w) => w.id === sel.id);
      const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
      return item && fp ? { x: room.x + item.x, y: room.y + item.y, w: fp.w, h: fp.h } : null;
    }
    if (sel.kind === "ground") {
      const item = this.draftDoc.ground?.find((g) => g.id === sel.id);
      if (!item) return null;
      const fp = orientedFootprint(item.object, item.facing);
      return { x: room.x + item.x - fp.w / 2, y: room.y + item.y - fp.h / 2, w: fp.w, h: fp.h };
    }
    if (sel.kind === "tabletop") {
      const item = this.draftDoc.tabletop?.find((t) => t.id === sel.id);
      const sup = item ? this.supportCenter(room, base, item.support) : null;
      const fp = item ? PROP_CATALOG[item.object]?.footprint : null;
      return item && sup && fp
        ? {
            x: room.x + sup.x + item.dx - fp.w / 2,
            y: room.y + sup.y + item.dy - fp.h / 2,
            w: fp.w,
            h: fp.h,
          }
        : null;
    }
    if (sel.kind === "rug" && this.draftDoc.rug) {
      const r = this.draftDoc.rug;
      return { x: room.x + r.x, y: room.y + r.y, w: r.w, h: r.h };
    }
    return null;
  }

  private refreshGhost(): void {
    const room = this.currentRoom();
    if (!room) {
      this.host.setGhostOverlay(null);
      return;
    }
    const base = extractPodBaseProps(room, this.host.fixtures());
    const bounds = podEditableBounds(room);
    const lockedDesk = base.desk
      ? { x: base.desk.rect.x, y: base.desk.rect.y, w: base.desk.rect.w, h: base.desk.rect.h }
      : null;
    let previewRect: Wall | null = null;
    let previewValid = true;
    let previewReason = "";
    if (this.activeTool) {
      const cand = this.buildCandidateWithTool(room, this.pointerX, this.pointerY);
      if (cand) {
        const verdict = validatePodDecor(cand.doc, room, base, this.priorSolids(room), this.participantsInPod(room));
        previewRect = cand.rect;
        previewValid = verdict.ok;
        previewReason = verdict.reason ?? "";
      }
    }
    this.lastGhostRect = previewRect;
    this.lastGhostValid = previewValid;
    this.lastGhostReason = previewReason;
    this.host.setGhostOverlay({
      region: room.id,
      bounds,
      lockedDesk,
      previewRect: this.lastGhostRect,
      previewValid: this.lastGhostValid,
      previewReason: this.lastGhostReason,
      selectedRect: this.selectedGlobalRect(room),
    });
  }
}
