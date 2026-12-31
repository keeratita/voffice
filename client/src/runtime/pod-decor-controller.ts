// Live Home pod decoration session controller: handles drag/drop ghost
// preview at 60 FPS (zero WS frames while dragging), serialized live commits
// (`expectedRev` + coalesced pending doc), undo/redo snapshots, rollback on
// server rejection, semantic mutations, and keyboard shortcuts respecting
// `isTyping()`.

import { POD_DECOR_CATALOG } from "../contracts/pod-decor.generated";
import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import {
  podDecorBridge,
  type PodDecorBaseItemMeta,
  type PodDecorPlacementTool,
  type PodDecorSelectedPatch,
  type PodDecorSelection,
} from "../app/pod-decor/pod-decor-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import { isTyping } from "../dom";
import type { Room, Wall } from "../map/types";
import { accentForProp } from "../map/stack/compose";
import { decorVariantAssignments } from "../map/stack/decorCatalog";
import type { LayoutFixtures, PropFixture } from "../map/stack/layoutFixtures";
import { STACK_LIFT, STACK_SQUASH } from "../map/stack/volumes";
import type { WorldBakedImages } from "../map/stack/worldAssets";
import { resolveGroundVolume, resolveTabletopVolume } from "./pod-decor-layer";
import { createPodDecorThumbProvider } from "./pod-decor-thumbs";
import {
  clonePodDecorDoc,
  emptyPodDecorDoc,
  extractPodBaseProps,
  gridSnap,
  makeDecorItemId,
  orientedFootprint,
  podEditableBounds,
  type PodBaseProps,
  validatePodDecor,
} from "../podDecor";
import type { ClientState } from "../state";
import type { PodDecorDoc } from "../wire";

const UNDO_CAP = 50;
const FACING_ORDER = ["south", "west", "north", "east"] as const;
const DEFAULT_RUG_RECT = { x: 24, y: 68, w: 80, h: 52 } as const;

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
  worldImages?(): WorldBakedImages;
  regionNameOf(regionId: string): string;
  toast(text: string, hue: string): void;
  applyPodDecorVisual(region: string, decor: PodDecorDoc | null): void;
  focusPodCamera(room: Room): void;
  setGhostOverlay(ghost: PodDecorGhostState | null): void;
}

interface SelectionEditResult {
  changed: boolean;
  nextSelection?: PodDecorSelection | null;
}

interface SelectionAdapter {
  exists(): boolean;
  rect(): Wall | null;
  update?(next: PodDecorDoc, patch: PodDecorSelectedPatch): SelectionEditResult;
  rotate?(next: PodDecorDoc): boolean;
  nudge?(next: PodDecorDoc, dx: number, dy: number): SelectionEditResult;
  remove?(next: PodDecorDoc): boolean;
  moveTo?(next: PodDecorDoc, lx: number, ly: number): boolean;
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
  private dragStart: {
    kind: PodDecorSelection["kind"];
    id: string;
    origX: number;
    origY: number;
  } | null = null;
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
    if (ev.key.toLowerCase() === "r" && this.activeTool) {
      ev.preventDefault();
      this.rotateActiveTool();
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
      rotateActiveTool: () => this.rotateActiveTool(),
      setFloorTheme: (theme) => this.setFloorTheme(theme),
      toggleRug: (pattern) => this.toggleRug(pattern),
      setRugPattern: (pattern) => this.setRugPattern(pattern),
      setRugTheme: (theme) => this.setRugTheme(theme),
      setBaseChairAccent: (accent) => this.setBaseChairAccent(accent),
      setBasePlantVariant: (variant) => this.setBasePlantVariant(variant),
      toggleHideBaseWallArt: () => this.toggleHideBaseWallArt(),
      toggleHideBasePlant: () => this.toggleHideBasePlant(),
      updateSelected: (patch) => this.updateSelected(patch),
      clearSelection: () => this.setSelection(null),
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

  /** Called by the scene when lazy baked world tiles finish loading. */
  onWorldImagesUpdated(): void {
    if (!this.activeRegion) return;
    this.syncThumbs();
  }

  private currentRoom(): Room | null {
    if (!this.activeRegion) return null;
    return this.host.rooms().find((r) => r.id === this.activeRegion && r.kind === "pod") ?? null;
  }

  private syncThumbs(): void {
    podDecorBridge.thumbs.set(
      createPodDecorThumbProvider(this.host.worldImages?.() ?? null, this.host.fixtures())
    );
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
    this.syncThumbs();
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
    podDecorBridge.baseProps.set(null);
    podDecorBridge.thumbs.set(null);
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.onKeyDown);
  }

  resetCaches(): void {
    this.close();
  }

  // --- Semantic Home pod mutations -----------------------------------------

  private mutateDraft(mutator: (doc: PodDecorDoc) => boolean | void): boolean {
    if (!this.draftDoc) return false;
    const next = clonePodDecorDoc(this.draftDoc);
    const proceed = mutator(next);
    if (proceed === false) return false;
    return this.commitDoc(next);
  }

  setFloorTheme(theme: string | null): boolean {
    return this.mutateDraft((doc) => {
      doc.floorTheme = theme;
    });
  }

  toggleRug(pattern: string): boolean {
    return this.mutateDraft((doc) => {
      if (doc.rug && doc.rug.pattern === pattern) {
        doc.rug = null;
        return;
      }
      const theme = doc.rug?.theme ?? doc.floorTheme ?? "coral";
      doc.rug = doc.rug
        ? { ...doc.rug, pattern }
        : { pattern, theme, ...DEFAULT_RUG_RECT };
    });
  }

  setRugPattern(pattern: string): boolean {
    return this.mutateDraft((doc) => {
      if (!doc.rug) return false;
      doc.rug = { ...doc.rug, pattern };
      return true;
    });
  }

  setRugTheme(theme: string): boolean {
    return this.mutateDraft((doc) => {
      if (!doc.rug) return false;
      doc.rug = { ...doc.rug, theme };
      return true;
    });
  }

  setBaseChairAccent(accent: string | null): boolean {
    return this.mutateDraft((doc) => {
      doc.baseChairAccent = accent;
    });
  }

  setBasePlantVariant(variant: string): boolean {
    if (!variant) return false;
    return this.mutateDraft((doc) => {
      doc.basePlantVariant = variant;
    });
  }

  toggleHideBaseWallArt(): boolean {
    return this.mutateDraft((doc) => {
      doc.hideBaseWallArt = !doc.hideBaseWallArt;
    });
  }

  toggleHideBasePlant(): boolean {
    return this.mutateDraft((doc) => {
      doc.hideBasePlant = !doc.hideBasePlant;
    });
  }

  // --- Polymorphic 8-kind selection table ----------------------------------

  private resolveSelection(
    room: Room,
    base: PodBaseProps,
    doc: PodDecorDoc,
    sel: PodDecorSelection
  ): SelectionAdapter {
    const assignments = () => decorVariantAssignments(this.host.fixtures());

    switch (sel.kind) {
      case "wall":
        return {
          exists: () => !!doc.wall?.some((w) => w.id === sel.id),
          rect: () => {
            const item = doc.wall?.find((w) => w.id === sel.id);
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
            if (!item || !fp) return false;
            const snapped = gridSnap(lx - fp.w / 2, ly - fp.h / 2, 4);
            item.x = snapped.x;
            item.y = snapped.y;
            return true;
          },
        };

      case "ground":
        return {
          exists: () => !!doc.ground?.some((g) => g.id === sel.id),
          rect: () => {
            const item = doc.ground?.find((g) => g.id === sel.id);
            if (!item) return null;
            return this.visualRectGround(
              room,
              item.object,
              item.variant ?? undefined,
              item.accent ?? undefined,
              `pd_${room.id}_${item.id}`,
              item.facing,
              item.x,
              item.y
            );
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
            if (!item) return false;
            if (!POD_DECOR_CATALOG.objects[item.object]?.allowsFacing) return false;
            const idx = FACING_ORDER.indexOf(
              (item.facing ?? "south") as (typeof FACING_ORDER)[number]
            );
            item.facing = FACING_ORDER[(idx + 1) % FACING_ORDER.length];
            return true;
          },
          nudge: (next, dx, dy) => {
            const item = next.ground?.find((g) => g.id === sel.id);
            if (!item) return { changed: false };
            item.x += dx;
            item.y += dy;
            return { changed: true };
          },
          remove: (next) => {
            next.ground = (next.ground ?? []).filter((g) => g.id !== sel.id);
            next.tabletop = (next.tabletop ?? []).filter((t) => t.support !== sel.id);
            return true;
          },
          moveTo: (next, lx, ly) => {
            const item = next.ground?.find((g) => g.id === sel.id);
            if (!item) return false;
            const snapped = gridSnap(lx, ly, 4);
            item.x = snapped.x;
            item.y = snapped.y;
            return true;
          },
        };

      case "tabletop":
        return {
          exists: () => !!doc.tabletop?.some((t) => t.id === sel.id),
          rect: () => {
            const item = doc.tabletop?.find((t) => t.id === sel.id);
            const sup = item ? this.supportCenter(room, base, item.support) : null;
            if (!item || !sup) return null;
            const supH = this.supportHeight(room, base, item.support);
            return this.visualRectTabletop(
              room,
              item.object,
              item.variant ?? undefined,
              item.id,
              sup.x + item.dx,
              sup.y + item.dy,
              supH
            );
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
            const sup = item ? this.supportCenter(room, base, item.support) : null;
            if (!item || !sup) return false;
            const supH = this.supportHeight(room, base, item.support);
            const snapped = gridSnap(lx - sup.x, ly - (sup.y - supH * STACK_LIFT), 2);
            item.dx = snapped.x;
            item.dy = snapped.y;
            return true;
          },
        };

      case "rug":
        return {
          exists: () => !!doc.rug,
          rect: () =>
            doc.rug
              ? { x: room.x + doc.rug.x, y: room.y + doc.rug.y, w: doc.rug.w, h: doc.rug.h }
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
            if (!next.rug) return false;
            const snapped = gridSnap(lx - next.rug.w / 2, ly - next.rug.h / 2, 4);
            next.rug.x = snapped.x;
            next.rug.y = snapped.y;
            return true;
          },
        };

      case "baseChair":
        return {
          exists: () => !!base.chair,
          rect: () =>
            base.chair
              ? this.visualRectGround(
                  room,
                  base.chair.object,
                  base.chair.variant,
                  doc.baseChairAccent ?? base.chair.accent,
                  base.chair.id,
                  base.chair.facing,
                  base.chair.x - room.x,
                  base.chair.y - room.y
                )
              : null,
          update: (next, patch) => {
            if (patch.accent !== undefined) next.baseChairAccent = patch.accent ?? null;
            return { changed: true };
          },
        };

      case "basePlant":
        return {
          exists: () => !!base.plant && !doc.hideBasePlant,
          rect: () =>
            base.plant && !doc.hideBasePlant
              ? this.visualRectGround(
                  room,
                  base.plant.object,
                  doc.basePlantVariant ?? base.plant.variant,
                  base.plant.accent,
                  base.plant.id,
                  base.plant.facing,
                  base.plant.x - room.x,
                  base.plant.y - room.y
                )
              : null,
          update: (next, patch) => {
            if (patch.variant !== undefined) next.basePlantVariant = patch.variant ?? null;
            return { changed: true };
          },
          nudge: (next, dx, dy) => {
            if (!base.plant) return { changed: false };
            const id = makeDecorItemId("g");
            const variant =
              next.basePlantVariant ??
              base.plant.variant ??
              assignments().get(base.plant.id) ??
              POD_DECOR_CATALOG.objects.plant_small?.defaultVariant;
            next.hideBasePlant = true;
            next.basePlantVariant = null;
            next.ground = [
              ...(next.ground ?? []),
              {
                id,
                object: "plant_small",
                variant,
                x: Math.round(base.plant.x - room.x) + dx,
                y: Math.round(base.plant.y - room.y) + dy,
              },
            ];
            return { changed: true, nextSelection: { kind: "ground", id } };
          },
          remove: (next) => {
            next.hideBasePlant = true;
            return true;
          },
        };

      case "baseWallArt":
        return {
          exists: () => !!base.wallArt && !doc.hideBaseWallArt,
          rect: () =>
            base.wallArt && !doc.hideBaseWallArt ? { ...base.wallArt.rect } : null,
          update: (next, patch) => {
            if (!base.wallArt) return { changed: false };
            const id = makeDecorItemId("w");
            const variant =
              patch.variant !== undefined
                ? (patch.variant ?? undefined)
                : (base.wallArt.variant ??
                  POD_DECOR_CATALOG.objects[base.wallArt.object]?.defaultVariant);
            next.hideBaseWallArt = true;
            next.wall = [
              ...(next.wall ?? []),
              {
                id,
                object: base.wallArt.object,
                variant,
                x: Math.round(base.wallArt.rect.x - room.x),
                y: Math.round(base.wallArt.rect.y - room.y),
              },
            ];
            return { changed: true, nextSelection: { kind: "wall", id } };
          },
          nudge: (next, dx, dy) => {
            if (!base.wallArt) return { changed: false };
            const id = makeDecorItemId("w");
            next.hideBaseWallArt = true;
            next.wall = [
              ...(next.wall ?? []),
              {
                id,
                object: base.wallArt.object,
                variant:
                  base.wallArt.variant ??
                  POD_DECOR_CATALOG.objects[base.wallArt.object]?.defaultVariant,
                x: Math.round(base.wallArt.rect.x - room.x) + dx,
                y: Math.round(base.wallArt.rect.y - room.y) + dy,
              },
            ];
            return { changed: true, nextSelection: { kind: "wall", id } };
          },
          remove: (next) => {
            next.hideBaseWallArt = true;
            return true;
          },
        };

      case "baseTabletop":
        return {
          exists: () =>
            base.tabletop.some((p) => p.id === sel.id) &&
            !(doc.hiddenBaseProps ?? []).includes(sel.id),
          rect: () => {
            if (!base.desk) return null;
            const tp = base.tabletop.find((p) => p.id === sel.id);
            if (!tp || (doc.hiddenBaseProps ?? []).includes(tp.id)) return null;
            const deskH = this.supportHeight(room, base, base.desk.id);
            return this.visualRectTabletop(
              room,
              tp.object,
              tp.variant,
              tp.id,
              tp.x - room.x,
              tp.y - room.y,
              deskH
            );
          },
          update: (next, patch) => {
            if (!base.desk) return { changed: false };
            const tp = base.tabletop.find((p) => p.id === sel.id);
            if (!tp) return { changed: false };
            const id = makeDecorItemId("t");
            const variant =
              patch.variant !== undefined
                ? (patch.variant ?? undefined)
                : (tp.variant ??
                  assignments().get(tp.id) ??
                  POD_DECOR_CATALOG.objects[tp.object]?.defaultVariant);
            next.hiddenBaseProps = [...new Set([...(next.hiddenBaseProps ?? []), tp.id])];
            next.tabletop = [
              ...(next.tabletop ?? []),
              {
                id,
                object: tp.object,
                variant,
                support: base.desk.id,
                dx: Math.round(tp.x - base.desk.x),
                dy: Math.round(tp.y - base.desk.y),
              },
            ];
            return { changed: true, nextSelection: { kind: "tabletop", id } };
          },
          nudge: (next, dx, dy) => {
            if (!base.desk) return { changed: false };
            const tp = base.tabletop.find((p) => p.id === sel.id);
            if (!tp) return { changed: false };
            const id = makeDecorItemId("t");
            next.hiddenBaseProps = [...new Set([...(next.hiddenBaseProps ?? []), tp.id])];
            next.tabletop = [
              ...(next.tabletop ?? []),
              {
                id,
                object: tp.object,
                variant:
                  tp.variant ??
                  assignments().get(tp.id) ??
                  POD_DECOR_CATALOG.objects[tp.object]?.defaultVariant,
                support: base.desk.id,
                dx: Math.round(tp.x - base.desk.x) + Math.round(dx / 2),
                dy: Math.round(tp.y - base.desk.y) + Math.round(dy / 2),
              },
            ];
            return { changed: true, nextSelection: { kind: "tabletop", id } };
          },
          remove: (next) => {
            next.hiddenBaseProps = [...new Set([...(next.hiddenBaseProps ?? []), sel.id])];
            return true;
          },
        };
    }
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

  private reconcileSelection(): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    if (!this.resolveSelection(room, base, this.draftDoc, this.selection).exists()) {
      this.selection = null;
      podDecorBridge.selection.set(null);
    }
  }

  private supportHeight(room: Room, base: PodBaseProps, supportId: string): number {
    const fixtures = this.host.fixtures();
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
    const g = this.draftDoc?.ground?.find((item) => item.id === supportId);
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

  private visualRectGround(
    room: Room,
    object: string,
    variant: string | undefined,
    accent: string | undefined,
    propId: string,
    facing: string | null | undefined,
    lx: number,
    ly: number
  ): Wall {
    const fp = orientedFootprint(object, facing);
    const volH =
      resolveGroundVolume(object, variant, accent, this.host.fixtures(), propId, room.id)?.h ?? 0;
    const halfVisH = (fp.h * STACK_SQUASH) / 2;
    const top = ly - halfVisH - volH * STACK_LIFT;
    const bottom = ly + halfVisH;
    return { x: room.x + lx - fp.w / 2, y: room.y + top, w: fp.w, h: bottom - top };
  }

  private visualRectTabletop(
    room: Room,
    object: string,
    variant: string | undefined,
    propId: string,
    sx: number,
    sy: number,
    supportH: number
  ): Wall {
    const fp = PROP_CATALOG[object]?.footprint ?? { w: 10, h: 10 };
    const volH =
      resolveTabletopVolume(object, variant, this.host.fixtures(), propId, room.id)?.h ?? 0;
    const baseScreenY = sy - supportH * STACK_LIFT;
    const halfVisH = (fp.h * STACK_SQUASH) / 2;
    const top = baseScreenY - halfVisH - volH * STACK_LIFT;
    const bottom = baseScreenY + halfVisH;
    return { x: room.x + sx - fp.w / 2, y: room.y + top, w: fp.w, h: bottom - top };
  }

  private baseItemMeta(prop: PropFixture, fallbackLabel?: string): PodDecorBaseItemMeta {
    const fixtures = this.host.fixtures();
    const assignments = decorVariantAssignments(fixtures);
    const catalogEntry = POD_DECOR_CATALOG.objects[prop.object];
    return {
      id: prop.id,
      object: prop.object,
      label: fallbackLabel ?? catalogEntry?.label ?? prop.object.replace(/_/g, " "),
      variant: prop.variant ?? assignments.get(prop.id) ?? catalogEntry?.defaultVariant,
      accent: prop.accent ?? accentForProp(prop, fixtures)?.accent ?? catalogEntry?.defaultAccent,
      facing: prop.facing,
    };
  }

  private syncBridgeMeta(room: Room): void {
    const base = extractPodBaseProps(room, this.host.fixtures());
    const bounds = podEditableBounds(room);
    podDecorBridge.region.set(room.id);
    podDecorBridge.podLabel.set(this.host.regionNameOf(room.id));
    podDecorBridge.baseDeskId.set(base.desk?.id ?? null);
    podDecorBridge.hasNorthDoor.set(bounds.northDoorGaps.length > 0);
    podDecorBridge.baseProps.set({
      chair: base.chair ? this.baseItemMeta(base.chair, "Pod chair") : null,
      plant: base.plant ? this.baseItemMeta(base.plant, "Pod plant") : null,
      wallArt: base.wallArt ? this.baseItemMeta(base.wallArt) : null,
      tabletop: base.tabletop.map((tp) => this.baseItemMeta(tp)),
    });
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
    const verdict = validatePodDecor(
      next,
      room,
      base,
      this.priorSolids(room),
      this.participantsInPod(room)
    );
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
        this.reconcileSelection();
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
    this.reconcileSelection();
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
    this.reconcileSelection();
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
    if (this.commitDoc(prev, false)) this.reconcileSelection();
  }

  redo(): void {
    if (!this.draftDoc || this.redoStack.length === 0) return;
    const next = this.redoStack.pop()!;
    this.undoStack.push(clonePodDecorDoc(this.draftDoc));
    if (this.commitDoc(next, false)) this.reconcileSelection();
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

  updateSelected(patch: PodDecorSelectedPatch): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    if (!adapter.update) return;
    const next = clonePodDecorDoc(this.draftDoc);
    const result = adapter.update(next, patch);
    if (!result.changed) return;
    if (this.commitDoc(next) && result.nextSelection !== undefined) {
      this.setSelection(result.nextSelection);
    }
  }

  rotateActiveTool(): void {
    if (!this.activeTool) return;
    const meta = POD_DECOR_CATALOG.objects[this.activeTool.object];
    if (!meta?.allowsFacing) return;
    const idx = FACING_ORDER.indexOf(
      (this.activeTool.facing ?? "south") as (typeof FACING_ORDER)[number]
    );
    this.setTool({
      ...this.activeTool,
      facing: FACING_ORDER[(idx + 1) % FACING_ORDER.length],
    });
  }

  rotateSelected(): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    if (!adapter.rotate) return;
    const next = clonePodDecorDoc(this.draftDoc);
    if (adapter.rotate(next)) this.commitDoc(next);
  }

  nudgeSelected(dx: number, dy: number): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    if (!adapter.nudge) return;
    const next = clonePodDecorDoc(this.draftDoc);
    const result = adapter.nudge(next, dx, dy);
    if (!result.changed) return;
    if (this.commitDoc(next) && result.nextSelection !== undefined) {
      this.setSelection(result.nextSelection);
    }
  }

  deleteSelected(): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    if (!adapter.remove) return;
    const next = clonePodDecorDoc(this.draftDoc);
    if (adapter.remove(next) && this.commitDoc(next)) this.setSelection(null);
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
        this.refreshGhost();
      } else {
        this.setSelection(hit);
      }
      return true;
    }
    // Clicking elsewhere inside the pod moves custom selected items directly (touch-friendly);
    // pre-existing base items have no `moveTo` adapter so accidental taps simply deselect.
    if (
      this.selection &&
      wx >= room.x &&
      wx <= room.x + room.w &&
      wy >= room.y &&
      wy <= room.y + room.h
    ) {
      const base = extractPodBaseProps(room, this.host.fixtures());
      const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
      if (adapter.moveTo) {
        const next = clonePodDecorDoc(this.draftDoc);
        if (adapter.moveTo(next, wx - room.x, wy - room.y)) this.commitDoc(next);
        return true;
      }
    }
    this.setSelection(null);
    return true;
  }

  private hitTestItem(room: Room, lx: number, ly: number): PodDecorSelection | null {
    const doc = this.draftDoc;
    if (!doc) return null;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const hiddenBase = new Set(doc.hiddenBaseProps ?? []);
    const wx = room.x + lx;
    const wy = room.y + ly;
    const hitRect = (r: Wall, pad = 2) =>
      wx >= r.x - pad && wx <= r.x + r.w + pad && wy >= r.y - pad && wy <= r.y + r.h + pad;
    const exactHit = (r: Wall) =>
      wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h;

    const tabletopCandidates: Array<{ sel: PodDecorSelection; r: Wall; dist: number; y: number }> =
      [];
    for (let i = (doc.tabletop?.length ?? 0) - 1; i >= 0; i--) {
      const item = doc.tabletop![i]!;
      const sup = this.supportCenter(room, base, item.support);
      if (!sup) continue;
      const supH = this.supportHeight(room, base, item.support);
      const r = this.visualRectTabletop(
        room,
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
    if (base.desk) {
      const deskH = this.supportHeight(room, base, base.desk.id);
      for (let i = base.tabletop.length - 1; i >= 0; i--) {
        const tp = base.tabletop[i]!;
        if (hiddenBase.has(tp.id)) continue;
        const r = this.visualRectTabletop(
          room,
          tp.object,
          tp.variant,
          tp.id,
          tp.x - room.x,
          tp.y - room.y,
          deskH
        );
        if (hitRect(r, 3)) {
          tabletopCandidates.push({
            sel: { kind: "baseTabletop", id: tp.id },
            r,
            dist: Math.hypot(wx - (r.x + r.w / 2), wy - (r.y + r.h / 2)),
            y: tp.y - room.y,
          });
        }
      }
    }
    if (tabletopCandidates.length > 0) {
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
      const r = this.visualRectGround(
        room,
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
    if (base.chair) {
      const r = this.visualRectGround(
        room,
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
      const r = this.visualRectGround(
        room,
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
      if (
        lx >= rx &&
        lx <= rx + base.wallArt.rect.w &&
        ly >= ry &&
        ly <= ry + base.wallArt.rect.h
      ) {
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

  private supportCenter(
    room: Room,
    base: PodBaseProps,
    supportId: string
  ): { x: number; y: number } | null {
    if (base.desk && base.desk.id === supportId) {
      return { x: base.desk.x - room.x, y: base.desk.y - room.y };
    }
    const g = this.draftDoc?.ground?.find((item) => item.id === supportId);
    return g ? { x: g.x, y: g.y } : null;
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
      next.wall = [
        ...(next.wall ?? []),
        { id, object: tool.object, variant: tool.variant, x: snapped.x, y: snapped.y },
      ];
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
        rect: {
          x: room.x + snapped.x - fp.w / 2,
          y: room.y + snapped.y - fp.h / 2,
          w: fp.w,
          h: fp.h,
        },
      };
    }
    const base = extractPodBaseProps(room, this.host.fixtures());
    const supportId = tool.support ?? base.desk?.id;
    const sup = supportId ? this.supportCenter(room, base, supportId) : null;
    const fp = PROP_CATALOG[tool.object]?.footprint;
    if (!supportId || !sup || !fp) return null;
    const supH = this.supportHeight(room, base, supportId);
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
    return {
      doc: next,
      selection: { kind: "tabletop", id },
      rect: this.visualRectTabletop(
        room,
        tool.object,
        tool.variant,
        id,
        sup.x + snapped.x,
        sup.y + snapped.y,
        supH
      ),
    };
  }

  private selectedGlobalRect(room: Room): Wall | null {
    if (!this.draftDoc || !this.selection) return null;
    const base = extractPodBaseProps(room, this.host.fixtures());
    return this.resolveSelection(room, base, this.draftDoc, this.selection).rect();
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
      ? {
          x: base.desk.rect.x,
          y: base.desk.rect.y,
          w: base.desk.rect.w,
          h: base.desk.rect.h,
        }
      : null;
    let previewRect: Wall | null = null;
    let previewValid = true;
    let previewReason = "";
    if (this.activeTool) {
      const cand = this.buildCandidateWithTool(room, this.pointerX, this.pointerY);
      if (cand) {
        const verdict = validatePodDecor(
          cand.doc,
          room,
          base,
          this.priorSolids(room),
          this.participantsInPod(room)
        );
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
