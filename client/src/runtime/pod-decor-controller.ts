// Live Home pod decoration session controller: handles drag/drop ghost
// preview with threshold (zero WS frames while dragging), serialized live commits
// (`expectedRev` + coalesced pending doc), undo/redo snapshots, rollback on
// server rejection, semantic mutations, capacity gating, and keyboard shortcuts
// respecting `isTyping()`.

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
import type { Room, Wall } from "../map/types";
import { accentForProp } from "../map/stack/compose";
import { decorVariantAssignments } from "../map/stack/decorCatalog";
import type { LayoutFixtures, PropFixture } from "../map/stack/layoutFixtures";
import { STACK_LIFT, STACK_SQUASH } from "../map/stack/volumes";
import type { WorldBakedImages } from "../map/stack/worldAssets";
import { resolveGroundVolume, resolveTabletopVolume } from "./pod-decor-layer";
import { createPodDecorThumbProvider } from "./pod-decor-thumbs";
import {
  baseDeskPosLocal,
  clonePodDecorDoc,
  computePodDecorCapacity,
  emptyPodDecorDoc,
  extractPodBaseProps,
  isPodDecorCustomized,
  orientedFootprint,
  podDecorCapacityBlockReason,
  podEditableBounds,
  relevantDoorKeepOuts,
  relevantNorthDoorGaps,
  type PodBaseProps,
  type PodDecorBounds,
  validatePodDecor,
} from "../podDecor";
import { POD_DECOR_ERRORS, POD_DECOR_LABELS, POD_DECOR_STATUS } from "../podDecorMessages";
import type { ClientState } from "../state";
import type { PodDecorDoc } from "../wire";
import {
  defaultViewportInsets,
  docsEqual,
  type PodDecorGhostMode,
  type PodDecorGhostState,
  type PodDecorGhostSurface,
  type PodDecorViewportInsets,
} from "./pod-decor-ghost-state";

const UNDO_CAP = 50;
const DRAG_THRESHOLD_PX = 4;
const FACING_ORDER = ["south", "west", "north", "east"] as const;
const DEFAULT_RUG_RECT = { x: 24, y: 68, w: 80, h: 52 } as const;

export interface PodDecorHost {
  state: ClientState;
  conn: Connection;
  rooms(): Room[];
  fixtures(): LayoutFixtures;
  worldImages?(): WorldBakedImages;
  regionNameOf(regionId: string): string;
  toast(text: string, hue: string): void;
  applyPodDecorVisual(region: string, decor: PodDecorDoc | null): void;
  focusPodCamera(room: Room, insets?: PodDecorViewportInsets): void;
  focusWorldPoint?(wx: number, wy: number, insets?: PodDecorViewportInsets): void;
  screenToWorld?(clientX: number, clientY: number): { x: number; y: number };
  setGhostOverlay(ghost: PodDecorGhostState | null): void;
}

import { hitTestPodDecorItem } from "./pod-decor-hit-test";
import { buildToolCandidate, type ToolCandidate } from "./pod-decor-placement";
import { resolvePodDecorSelection } from "./pod-decor-selection";
import type {
  ActiveDragState,
  DragEvaluation,
  SelectionAdapter,
  SelectionEditResult,
} from "./pod-decor-selection-types";
import { createPodDecorHotkeys } from "./pod-decor-hotkeys";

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
  private dragState: ActiveDragState | null = null;
  private catalogDragging = false;
  private catalogOverWorld = false;
  private invalidSeq = 0;
  private lastScreenProj: {
    left: number;
    top: number;
    width: number;
    height: number;
    vl: number;
    vt: number;
    vw: number;
    vh: number;
  } | null = null;

  private readonly onKeyDown = createPodDecorHotkeys({
    isOpen: () => !!this.activeRegion,
    isDragging: () => !!this.dragState || this.catalogDragging,
    hasActiveTool: () => !!this.activeTool,
    hasSelection: () => !!this.selection,
    cancelDrag: () => this.handlePointerCancel(),
    cancelTool: () => this.setTool(null),
    clearSelection: () => this.setSelection(null),
    close: () => this.close(),
    undo: () => this.undo(),
    redo: () => this.redo(),
    rotateActiveTool: () => this.rotateActiveTool(),
    rotateSelected: () => this.rotateSelected(),
    nudgeSelected: (dx, dy) => this.nudgeSelected(dx, dy),
    deleteSelected: () => this.deleteSelected(),
    openPopover: () => podDecorBridge.enterPopoverToken.update((n) => n + 1),
  });

  constructor(private readonly host: PodDecorHost) {
    podDecorBridge.register({
      open: (region) => this.open(region),
      close: () => this.close(),
      setTab: () => this.setTool(null),
      selectTool: (tool) => this.selectTool(tool),
      startCatalogDrag: (tool, overWorld, cx, cy) => this.startCatalogDrag(tool, overWorld, cx, cy),
      updateCatalogDrag: (overWorld, cx, cy) => this.updateCatalogDrag(overWorld, cx, cy),
      endCatalogDrag: (overWorld, cx, cy) => this.endCatalogDrag(overWorld, cx, cy),
      cancelCatalogDrag: () => this.cancelCatalogDrag(),
      updateActiveTool: (patch) => this.updateActiveTool(patch),
      rotateActiveTool: () => this.rotateActiveTool(),
      selectItem: (sel) => this.selectItem(sel),
      placeAnotherFromSelected: () => this.placeAnotherFromSelected(),
      restoreSelected: () => this.restoreSelected(),
      restoreHiddenBaseProp: (id) => this.restoreHiddenBaseProp(id),
      setFloorTheme: (theme) => this.setFloorTheme(theme),
      toggleRug: (pattern) => this.toggleRug(pattern),
      setRugPattern: (pattern) => this.setRugPattern(pattern),
      setRugTheme: (theme) => this.setRugTheme(theme),
      setBaseChairAccent: (accent) => this.setBaseChairAccent(accent),
      setBasePlantVariant: (variant) => this.setBasePlantVariant(variant),
      toggleHideBaseWallArt: () => this.toggleHideBaseWallArt(),
      toggleHideBasePlant: () => this.toggleHideBasePlant(),
      applyDoc: (doc) => this.applyDoc(doc),
      updateSelected: (patch) => this.updateSelected(patch),
      clearSelection: () => this.setSelection(null),
      rotateSelected: () => this.rotateSelected(),
      nudgeSelected: (dx, dy) => this.nudgeSelected(dx, dy),
      deleteSelected: () => this.deleteSelected(),
      undo: () => this.undo(),
      redo: () => this.redo(),
      resetPod: () => this.resetPod(),
      reframeCamera: (insets) => {
        const room = this.currentRoom();
        if (room) this.host.focusPodCamera(room, insets);
      },
      centerOnSelected: () => this.centerOnSelected(),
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

  /** Called by the scene after camera transforms to update screen-space anchor of selected item. */
  updateSelectedScreenProjection(
    left: number,
    top: number,
    width: number,
    height: number,
    viewportLeft: number,
    viewportTop: number,
    viewportWidth: number,
    viewportHeight: number
  ): void {
    const l = Math.round(left);
    const t = Math.round(top);
    const w = Math.round(width);
    const h = Math.round(height);
    const vl = Math.round(viewportLeft);
    const vt = Math.round(viewportTop);
    const vw = Math.round(viewportWidth);
    const vh = Math.round(viewportHeight);
    const prev = this.lastScreenProj;
    if (
      prev &&
      prev.left === l &&
      prev.top === t &&
      prev.width === w &&
      prev.height === h &&
      prev.vl === vl &&
      prev.vt === vt &&
      prev.vw === vw &&
      prev.vh === vh
    ) {
      return;
    }
    this.lastScreenProj = { left: l, top: t, width: w, height: h, vl, vt, vw, vh };
    podDecorBridge.selectedScreenRect.set({
      left: l,
      top: t,
      width: w,
      height: h,
      viewportLeft: vl,
      viewportTop: vt,
      viewportWidth: vw,
      viewportHeight: vh,
    });
  }

  clearSelectedScreenProjection(): void {
    if (this.lastScreenProj === null) return;
    this.lastScreenProj = null;
    podDecorBridge.selectedScreenRect.set(null);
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
      this.host.toast(POD_DECOR_ERRORS.claimPodFirst, PALETTE.brass);
      return;
    }
    const room = this.host.rooms().find((r) => r.id === region && r.kind === "pod");
    if (!room) return;
    this.activeRegion = region;
    this.activeTool = null;
    this.selection = null;
    this.dragState = null;
    this.catalogDragging = false;
    this.catalogOverWorld = false;
    this.lastScreenProj = null;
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
    podDecorBridge.tab.set("room");
    podDecorBridge.activeTool.set(null);
    podDecorBridge.selection.set(null);
    podDecorBridge.draggingItem.set(false);
    podDecorBridge.selectedScreenRect.set(null);
    podDecorBridge.railCollapsed.set(false);
    podDecorBridge.stickyPlace.set(false);
    podDecorBridge.previewValid.set(true);
    podDecorBridge.previewReason.set("");
    podDecorBridge.invalidFeedback.set(null);
    podDecorBridge.statusMessage.set(POD_DECOR_STATUS.selectOrEdit);
    podDecorBridge.open.set(true);
    this.host.focusPodCamera(room, defaultViewportInsets());
    this.refreshGhost();
    if (typeof window !== "undefined") window.addEventListener("keydown", this.onKeyDown);
  }

  close(): void {
    if (!this.activeRegion) return;
    this.activeRegion = null;
    this.activeTool = null;
    this.selection = null;
    this.dragState = null;
    this.catalogDragging = false;
    this.catalogOverWorld = false;
    this.pendingDoc = null;
    this.lastScreenProj = null;
    this.host.setGhostOverlay(null);
    podDecorBridge.activeTool.set(null);
    podDecorBridge.selection.set(null);
    podDecorBridge.draggingItem.set(false);
    podDecorBridge.selectedScreenRect.set(null);
    podDecorBridge.previewValid.set(true);
    podDecorBridge.previewReason.set("");
    podDecorBridge.invalidFeedback.set(null);
    podDecorBridge.open.set(false);
    podDecorBridge.region.set(null);
    podDecorBridge.baseProps.set(null);
    podDecorBridge.thumbs.set(null);
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.onKeyDown);
  }

  resetCaches(): void {
    this.close();
  }

  private reportInvalid(reason: string): void {
    const clean = reason || POD_DECOR_ERRORS.cantPlaceThere;
    this.invalidSeq++;
    podDecorBridge.statusMessage.set(clean);
    podDecorBridge.invalidFeedback.set({ reason: clean, seq: this.invalidSeq });
    podDecorBridge.announce(clean);
    this.host.toast(clean, PALETTE.brass);
  }

  private clearInvalidFeedback(): void {
    if (podDecorBridge.invalidFeedback() !== null) {
      podDecorBridge.invalidFeedback.set(null);
    }
  }

  private checkToolCapacity(tool: PodDecorPlacementTool): string | null {
    const doc = this.draftDoc;
    const room = this.currentRoom();
    if (!doc || !room) return null;
    const baseDeskId = podDecorBridge.baseDeskId();
    const supports = podDecorBridge.supports();
    const cap = computePodDecorCapacity(doc, baseDeskId, supports);
    const targetSup =
      tool.kind === "tabletop" ? (tool.support ?? baseDeskId ?? supports[0]?.id) : null;
    return podDecorCapacityBlockReason(cap, tool.kind, targetSup, "place another");
  }

  selectTool(tool: PodDecorPlacementTool | null): void {
    this.clearCatalogDrag();
    if (tool) {
      const capErr = this.checkToolCapacity(tool);
      if (capErr) {
        this.activeTool = null;
        podDecorBridge.activeTool.set(null);
        this.reportInvalid(capErr);
        this.refreshGhost();
        return;
      }
    }
    this.activeTool = tool;
    this.selection = null;
    this.clearInvalidFeedback();
    podDecorBridge.activeTool.set(tool);
    podDecorBridge.selection.set(null);
    this.refreshGhost();
  }

  updateActiveTool(patch: Partial<PodDecorPlacementTool>): void {
    if (!this.activeTool) return;
    const next: PodDecorPlacementTool = { ...this.activeTool, ...patch };
    if (patch.support !== undefined) {
      const capErr = this.checkToolCapacity(next);
      if (capErr) {
        this.reportInvalid(capErr);
        return;
      }
    }
    this.activeTool = next;
    podDecorBridge.activeTool.set(next);
    this.refreshGhost();
  }

  selectItem(sel: PodDecorSelection | null): void {
    if (!sel) {
      this.setSelection(null);
      return;
    }
    const room = this.currentRoom();
    if (!room || !this.draftDoc) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, sel);
    if (!adapter.exists()) return;
    this.activeTool = null;
    this.clearCatalogDrag();
    podDecorBridge.activeTool.set(null);
    this.clearInvalidFeedback();
    this.setSelection(sel);
  }

  centerOnSelected(): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const rect = this.selectedGlobalRect(room);
    if (!rect) return;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    if (this.host.focusWorldPoint) {
      this.host.focusWorldPoint(cx, cy, defaultViewportInsets());
    } else {
      this.host.focusPodCamera(room, defaultViewportInsets());
    }
  }

  placeAnotherFromSelected(): void {
    if (!this.draftDoc || !this.selection) return;
    const sel = this.selection;
    let tool: PodDecorPlacementTool | null = null;
    if (sel.kind === "ground") {
      const item = this.draftDoc.ground?.find((g) => g.id === sel.id);
      if (item) {
        tool = {
          kind: "ground",
          object: item.object,
          variant: item.variant ?? undefined,
          accent: item.accent ?? undefined,
          facing: (item.facing as PodDecorPlacementTool["facing"]) ?? undefined,
        };
      }
    } else if (sel.kind === "wall") {
      const item = this.draftDoc.wall?.find((w) => w.id === sel.id);
      if (item) {
        tool = {
          kind: "wall",
          object: item.object,
          variant: item.variant ?? undefined,
        };
      }
    } else if (sel.kind === "tabletop") {
      const item = this.draftDoc.tabletop?.find((t) => t.id === sel.id);
      if (item) {
        tool = {
          kind: "tabletop",
          object: item.object,
          variant: item.variant ?? undefined,
          support: item.support,
        };
      }
    }
    if (tool) this.selectTool(tool);
  }

  // Semantic Home pod mutations.

  private mutateDraft(mutator: (doc: PodDecorDoc) => boolean | void): boolean {
    if (!this.draftDoc) return false;
    const next = clonePodDecorDoc(this.draftDoc);
    const proceed = mutator(next);
    if (proceed === false) return false;
    return this.commitDoc(next);
  }

  applyDoc(doc: PodDecorDoc): void {
    const next = clonePodDecorDoc(doc);
    if (this.commitDoc(next)) {
      this.reconcileSelection();
      this.refreshGhost();
    }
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
      doc.rug = doc.rug ? { ...doc.rug, pattern } : { pattern, theme, ...DEFAULT_RUG_RECT };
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

  setBasePlantVariant(variant: string | null): boolean {
    return this.mutateDraft((doc) => {
      doc.basePlantVariant = variant ?? null;
    });
  }

  toggleHideBaseWallArt(): boolean {
    const ok = this.mutateDraft((doc) => {
      doc.hideBaseWallArt = !doc.hideBaseWallArt;
    });
    if (ok && this.draftDoc?.hideBaseWallArt && this.selection?.kind === "baseWallArt") {
      this.setSelection(null);
    }
    return ok;
  }

  toggleHideBasePlant(): boolean {
    const ok = this.mutateDraft((doc) => {
      doc.hideBasePlant = !doc.hideBasePlant;
    });
    if (ok && this.draftDoc?.hideBasePlant && this.selection?.kind === "basePlant") {
      this.setSelection(null);
    }
    return ok;
  }

  restoreHiddenBaseProp(id: string): boolean {
    return this.mutateDraft((doc) => {
      const prev = doc.hiddenBaseProps ?? [];
      if (!prev.includes(id)) return false;
      doc.hiddenBaseProps = prev.filter((item) => item !== id);
      return true;
    });
  }

  // Resolve reads against draftDoc and mutate a clone so commitDoc pushes the
  // untouched pre-edit snapshot onto undoStack and rejects cleanly on failure.
  private editSelected(
    run: (adapter: SelectionAdapter, next: PodDecorDoc) => SelectionEditResult | null
  ): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc || !this.selection) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    const next = clonePodDecorDoc(this.draftDoc);
    const result = run(adapter, next);
    if (!result?.changed) return;
    if (this.commitDoc(next) && result.nextSelection !== undefined) {
      this.setSelection(result.nextSelection);
    }
  }

  restoreSelected(): void {
    this.editSelected((adapter, next) => (adapter.restore?.(next) ? { changed: true } : null));
  }

  private resolveSelection(
    room: Room,
    base: PodBaseProps,
    doc: PodDecorDoc,
    sel: PodDecorSelection
  ): SelectionAdapter {
    return resolvePodDecorSelection(
      {
        room,
        base,
        doc,
        fixtures: this.host.fixtures(),
        supportCenter: (targetDoc, targetBase, supportId) =>
          this.supportCenterInDoc(targetDoc, room, targetBase, supportId),
        supportHeight: (targetDoc, targetBase, supportId) =>
          this.supportHeightInDoc(targetDoc, room, targetBase, supportId),
        visualRectGround: (object, variant, accent, propId, facing, lx, ly) =>
          this.visualRectGround(room, object, variant, accent, propId, facing, lx, ly),
        visualRectTabletop: (object, variant, propId, sx, sy, supportH) =>
          this.visualRectTabletop(room, object, variant, propId, sx, sy, supportH),
      },
      sel
    );
  }

  private clearCatalogDrag(): void {
    if (!this.catalogDragging) return;
    this.catalogDragging = false;
    this.catalogOverWorld = false;
    podDecorBridge.draggingItem.set(false);
  }

  private worldPointForClient(clientX: number, clientY: number): { x: number; y: number } {
    return this.host.screenToWorld
      ? this.host.screenToWorld(clientX, clientY)
      : { x: clientX, y: clientY };
  }

  startCatalogDrag(
    tool: PodDecorPlacementTool,
    overWorld: boolean,
    clientX: number,
    clientY: number
  ): boolean {
    if (!this.activeRegion || !this.draftDoc) return false;
    const capErr = this.checkToolCapacity(tool);
    if (capErr) {
      this.reportInvalid(capErr);
      return false;
    }
    this.dragState = null;
    this.activeTool = tool;
    this.selection = null;
    this.catalogDragging = true;
    this.catalogOverWorld = overWorld;
    if (overWorld) {
      const w = this.worldPointForClient(clientX, clientY);
      this.pointerX = w.x;
      this.pointerY = w.y;
    }
    this.clearInvalidFeedback();
    podDecorBridge.activeTool.set(tool);
    podDecorBridge.selection.set(null);
    podDecorBridge.draggingItem.set(true);
    this.refreshGhost();
    return true;
  }

  updateCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void {
    if (!this.catalogDragging) return;
    this.catalogOverWorld = overWorld;
    if (overWorld) {
      const w = this.worldPointForClient(clientX, clientY);
      this.pointerX = w.x;
      this.pointerY = w.y;
    }
    this.refreshGhost();
  }

  endCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void {
    if (!this.catalogDragging) return;
    const tool = this.activeTool;
    this.clearCatalogDrag();
    const room = this.currentRoom();
    if (!overWorld || !tool || !room || !this.draftDoc) {
      this.activeTool = null;
      podDecorBridge.activeTool.set(null);
      this.refreshGhost();
      return;
    }
    const w = this.worldPointForClient(clientX, clientY);
    this.pointerX = w.x;
    this.pointerY = w.y;
    const candidate = this.buildCandidateWithTool(room, w.x, w.y);
    if (candidate && this.commitDoc(candidate.doc)) {
      this.recordRecentObject(tool);
      this.activeTool = null;
      podDecorBridge.activeTool.set(null);
      this.setSelection(candidate.selection);
      return;
    }
    if (!candidate) this.reportInvalid(POD_DECOR_ERRORS.cantPlaceThere);
    this.activeTool = null;
    podDecorBridge.activeTool.set(null);
    this.refreshGhost();
  }

  cancelCatalogDrag(): void {
    if (!this.catalogDragging) return;
    this.clearCatalogDrag();
    this.activeTool = null;
    podDecorBridge.activeTool.set(null);
    this.refreshGhost();
  }

  private setTool(tool: PodDecorPlacementTool | null): void {
    this.clearCatalogDrag();
    this.activeTool = tool;
    podDecorBridge.activeTool.set(tool);
    this.refreshGhost();
  }

  private setSelection(sel: PodDecorSelection | null): void {
    this.selection = sel;
    this.lastScreenProj = null;
    if (!sel) podDecorBridge.selectedScreenRect.set(null);
    podDecorBridge.selection.set(sel);
    this.refreshGhost();
  }

  // Re-check both active drag and selection against the latest draftDoc so
  // server sync, undo, or reset never leaves stale ids alive.
  private reconcileSelection(): void {
    const room = this.currentRoom();
    if (!room || !this.draftDoc) return;
    const base = extractPodBaseProps(room, this.host.fixtures());
    if (this.dragState) {
      const dragAdapter = this.resolveSelection(room, base, this.draftDoc, {
        kind: this.dragState.kind,
        id: this.dragState.id,
      });
      if (!dragAdapter.exists()) {
        this.dragState = null;
        podDecorBridge.draggingItem.set(false);
      }
    }
    if (!this.selection) return;
    const adapter = this.resolveSelection(room, base, this.draftDoc, this.selection);
    if (!adapter.exists()) {
      this.selection = null;
      this.lastScreenProj = null;
      podDecorBridge.selectedScreenRect.set(null);
      podDecorBridge.selection.set(null);
    }
  }

  private supportHeightInDoc(
    doc: PodDecorDoc | null,
    room: Room,
    base: PodBaseProps,
    supportId: string
  ): number {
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

  private supportHeight(room: Room, base: PodBaseProps, supportId: string): number {
    return this.supportHeightInDoc(this.draftDoc, room, base, supportId);
  }

  private supportBoundsRect(room: Room, base: PodBaseProps, supportId: string): Wall | null {
    const fixtures = this.host.fixtures();
    if (base.desk && base.desk.id === supportId) {
      // Shift by h * STACK_LIFT with STACK_SQUASH height so tabletop drops and
      // hit tests track a moved desk's rendered top face instead of its floor box.
      const pos = baseDeskPosLocal(room, base, this.draftDoc) ?? {
        x: base.desk.x - room.x,
        y: base.desk.y - room.y,
      };
      const h = this.supportHeight(room, base, supportId);
      const lift = h * STACK_LIFT;
      return {
        x: room.x + pos.x - base.desk.w / 2,
        y: room.y + pos.y - lift - (base.desk.h * STACK_SQUASH) / 2,
        w: base.desk.w,
        h: base.desk.h * STACK_SQUASH,
      };
    }
    const g = this.draftDoc?.ground?.find((item) => item.id === supportId);
    if (!g) return null;
    const fp = orientedFootprint(g.object, g.facing);
    const h =
      resolveGroundVolume(
        g.object,
        g.variant ?? undefined,
        g.accent ?? undefined,
        fixtures,
        `pd_${room.id}_${g.id}`,
        room.id
      )?.h ?? 0;
    const lift = h * STACK_LIFT;
    return {
      x: room.x + g.x - fp.w / 2,
      y: room.y + g.y - lift - (fp.h * STACK_SQUASH) / 2,
      w: fp.w,
      h: fp.h * STACK_SQUASH,
    };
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
      desk: base.desk ? this.baseItemMeta(base.desk, POD_DECOR_LABELS.surfaces.podDesk) : null,
      chair: base.chair ? this.baseItemMeta(base.chair, POD_DECOR_LABELS.surfaces.podChair) : null,
      plant: base.plant ? this.baseItemMeta(base.plant, POD_DECOR_LABELS.surfaces.podPlant) : null,
      wallArt: base.wallArt ? this.baseItemMeta(base.wallArt) : null,
      tabletop: base.tabletop.map((tp) => this.baseItemMeta(tp)),
    });
    const supports: Array<{ id: string; label: string }> = [];
    if (base.desk) supports.push({ id: base.desk.id, label: POD_DECOR_LABELS.surfaces.podDesk });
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
    if (prev.baseDeskPos) {
      const base = extractPodBaseProps(room, this.host.fixtures());
      if (base.desk) {
        out.push({
          x: room.x + prev.baseDeskPos.x - base.desk.w / 2,
          y: room.y + prev.baseDeskPos.y - base.desk.h / 2,
          w: base.desk.w,
          h: base.desk.h,
        });
      }
    }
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
      this.reportInvalid(verdict.reason || POD_DECOR_ERRORS.cantPlaceThere);
      return false;
    }
    if (pushUndo) {
      this.undoStack.push(clonePodDecorDoc(this.draftDoc));
      if (this.undoStack.length > UNDO_CAP) this.undoStack.shift();
      this.redoStack = [];
    }
    this.clearInvalidFeedback();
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
    podDecorBridge.statusMessage.set(POD_DECOR_STATUS.savedLive);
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
    this.reportInvalid(message || code);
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

  /** Safe, undoable reset that commits an empty decor document via `pod-decor-set`. */
  resetPod(): void {
    const region = this.activeRegion;
    if (!region || !this.draftDoc) return;
    if (!isPodDecorCustomized(this.draftDoc)) return;
    const next = emptyPodDecorDoc();
    if (this.commitDoc(next)) {
      this.setTool(null);
      this.setSelection(null);
      podDecorBridge.statusMessage.set(POD_DECOR_STATUS.resetToDefaults);
      podDecorBridge.announce(POD_DECOR_STATUS.resetAnnouncement);
    }
  }

  updateSelected(patch: PodDecorSelectedPatch): void {
    this.editSelected((adapter, next) => adapter.update?.(next, patch) ?? null);
  }

  rotateActiveTool(): void {
    if (!this.activeTool) return;
    const meta = POD_DECOR_CATALOG.objects[this.activeTool.object];
    if (!meta?.allowsFacing) return;
    const idx = FACING_ORDER.indexOf(
      (this.activeTool.facing ?? "south") as (typeof FACING_ORDER)[number]
    );
    this.updateActiveTool({
      facing: FACING_ORDER[(idx + 1) % FACING_ORDER.length],
    });
  }

  rotateSelected(): void {
    this.editSelected((adapter, next) => adapter.rotate?.(next) ?? null);
  }

  nudgeSelected(dx: number, dy: number): void {
    this.editSelected((adapter, next) => adapter.nudge?.(next, dx, dy) ?? null);
  }

  deleteSelected(): void {
    this.editSelected((adapter, next) =>
      adapter.remove?.(next) ? { changed: true, nextSelection: null } : null
    );
  }

  private evaluateDrag(
    room: Room,
    base: PodBaseProps,
    wx: number,
    wy: number
  ): DragEvaluation | null {
    if (!this.dragState || !this.draftDoc) return null;
    const targetLx = wx - this.dragState.grabOffsetX - room.x;
    const targetLy = wy - this.dragState.grabOffsetY - room.y;
    const sel: PodDecorSelection = { kind: this.dragState.kind, id: this.dragState.id };
    const adapter = this.resolveSelection(room, base, this.draftDoc, sel);
    if (!adapter.moveTo) return null;
    const cand = clonePodDecorDoc(this.draftDoc);
    const res = adapter.moveTo(cand, targetLx, targetLy);
    if (!res.changed) return null;
    const verdict = validatePodDecor(
      cand,
      room,
      base,
      this.priorSolids(room),
      this.participantsInPod(room)
    );
    const targetSel = res.nextSelection ?? sel;
    const targetAdapter = this.resolveSelection(room, base, cand, targetSel);
    const previewRect = targetAdapter.rect();
    const footprintRect = targetAdapter.footprintAt?.(cand) ?? previewRect;
    const supportId = targetAdapter.supportId;
    const supportRect =
      targetAdapter.surface === "tabletop" && supportId
        ? this.supportBoundsRect(room, base, supportId)
        : null;
    return {
      doc: cand,
      verdict,
      nextSelection: res.nextSelection,
      previewRect,
      footprintRect,
      supportRect,
      surface: targetAdapter.surface ?? null,
      isSolid: !!targetAdapter.isSolid,
    };
  }

  handlePointerDown(wx: number, wy: number, clientX?: number, clientY?: number): boolean {
    if (!this.activeRegion || !this.draftDoc || this.activeTool) return false;
    const room = this.currentRoom();
    if (!room) return false;
    this.pointerX = wx;
    this.pointerY = wy;
    const hit = this.hitTestItem(room, wx - room.x, wy - room.y);
    if (!hit) return false;
    const base = extractPodBaseProps(room, this.host.fixtures());
    const adapter = this.resolveSelection(room, base, this.draftDoc, hit);
    if (!adapter.moveTo) return false;
    const anchor = adapter.anchor?.();
    if (!anchor) return false;
    this.dragState = {
      kind: hit.kind,
      id: hit.id,
      startScreenX: clientX ?? wx,
      startScreenY: clientY ?? wy,
      grabOffsetX: wx - anchor.x,
      grabOffsetY: wy - anchor.y,
      active: false,
      eval: null,
    };
    return true;
  }

  handlePointerMove(wx: number, wy: number, clientX?: number, clientY?: number): boolean {
    if (!this.activeRegion) return false;
    if (this.catalogDragging) return true;
    const room = this.currentRoom();
    this.pointerX = wx;
    this.pointerY = wy;
    if (this.dragState && room) {
      const sx = clientX ?? wx;
      const sy = clientY ?? wy;
      if (!this.dragState.active) {
        if (
          Math.hypot(sx - this.dragState.startScreenX, sy - this.dragState.startScreenY) <
          DRAG_THRESHOLD_PX
        ) {
          return true;
        }
        this.dragState.active = true;
        this.clearInvalidFeedback();
        this.setSelection({ kind: this.dragState.kind, id: this.dragState.id });
        podDecorBridge.draggingItem.set(true);
      }
      const base = extractPodBaseProps(room, this.host.fixtures());
      this.dragState.eval = this.evaluateDrag(room, base, wx, wy);
      this.refreshGhost();
      return true;
    }
    this.refreshGhost();
    return this.activeTool !== null;
  }

  handlePointerUp(wx: number, wy: number, _clientX?: number, _clientY?: number): boolean {
    if (!this.dragState) return false;
    const drag = this.dragState;
    this.dragState = null;
    podDecorBridge.draggingItem.set(false);
    const room = this.currentRoom();
    if (!drag.active || !room || !this.draftDoc) {
      this.clearInvalidFeedback();
      this.setSelection({ kind: drag.kind, id: drag.id });
      this.refreshGhost();
      return true;
    }
    const base = extractPodBaseProps(room, this.host.fixtures());
    // Temporarily restore dragState so the final drop uses the original grabOffset.
    this.dragState = { ...drag };
    const finalEval = this.evaluateDrag(room, base, wx, wy) ?? drag.eval;
    this.dragState = null;
    if (!finalEval) {
      this.refreshGhost();
      return true;
    }
    if (docsEqual(finalEval.doc, this.draftDoc)) {
      this.refreshGhost();
      return true;
    }
    if (finalEval.verdict.ok) {
      if (this.commitDoc(finalEval.doc)) {
        this.clearInvalidFeedback();
        if (finalEval.nextSelection !== undefined) {
          this.setSelection(finalEval.nextSelection);
        }
      }
    } else {
      // Invalid drop: snap back to origin, keep item selected, and explain why.
      this.reportInvalid(finalEval.verdict.reason || POD_DECOR_ERRORS.cantPlaceThere);
    }
    this.refreshGhost();
    return true;
  }

  handlePointerCancel(): void {
    if (this.catalogDragging) {
      this.cancelCatalogDrag();
      return;
    }
    if (!this.dragState) return;
    this.dragState = null;
    podDecorBridge.draggingItem.set(false);
    this.refreshGhost();
  }

  handleWorldClick(wx: number, wy: number): boolean {
    if (!this.activeRegion || !this.draftDoc) return false;
    if (this.catalogDragging) return true;
    const room = this.currentRoom();
    if (!room) return false;
    this.pointerX = wx;
    this.pointerY = wy;
    if (this.activeTool) {
      const tool = this.activeTool;
      const candidate = this.buildCandidateWithTool(room, wx, wy);
      if (candidate && this.commitDoc(candidate.doc)) {
        this.recordRecentObject(tool);
        const keepSticky = podDecorBridge.stickyPlace() && !this.checkToolCapacity(tool);
        if (keepSticky) {
          this.refreshGhost();
        } else {
          this.activeTool = null;
          podDecorBridge.activeTool.set(null);
          this.setSelection(candidate.selection);
          if (podDecorBridge.stickyPlace()) {
            podDecorBridge.stickyPlace.set(false);
            podDecorBridge.statusMessage.set(POD_DECOR_STATUS.placedLimitReached);
          }
        }
      }
      return true;
    }
    const hit = this.hitTestItem(room, wx - room.x, wy - room.y);
    if (hit) {
      this.clearInvalidFeedback();
      if (this.selection && this.selection.kind === hit.kind && this.selection.id === hit.id) {
        this.refreshGhost();
      } else {
        this.setSelection(hit);
      }
      return true;
    }
    // Clicking empty space only deselects (direct manipulation requires dragging).
    this.clearInvalidFeedback();
    this.setSelection(null);
    return true;
  }

  private recordRecentObject(tool: PodDecorPlacementTool): void {
    const entry = {
      kind: tool.kind,
      object: tool.object,
      variant: tool.variant,
      accent: tool.accent,
    };
    const prev = podDecorBridge.recentObjects();
    const filtered = prev.filter((item) => item.object !== tool.object || item.kind !== tool.kind);
    podDecorBridge.recentObjects.set([entry, ...filtered].slice(0, 6));
  }

  private hitTestItem(room: Room, lx: number, ly: number): PodDecorSelection | null {
    if (!this.draftDoc) return null;
    return hitTestPodDecorItem({
      room,
      doc: this.draftDoc,
      base: extractPodBaseProps(room, this.host.fixtures()),
      lx,
      ly,
      supportCenter: (base, supportId) => this.supportCenter(room, base, supportId),
      supportHeight: (base, supportId) => this.supportHeight(room, base, supportId),
      visualRectGround: (object, variant, accent, propId, facing, gx, gy) =>
        this.visualRectGround(room, object, variant, accent, propId, facing, gx, gy),
      visualRectTabletop: (object, variant, propId, sx, sy, supportH) =>
        this.visualRectTabletop(room, object, variant, propId, sx, sy, supportH),
    });
  }

  private supportCenterInDoc(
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

  private supportCenter(
    room: Room,
    base: PodBaseProps,
    supportId: string
  ): { x: number; y: number } | null {
    return this.supportCenterInDoc(this.draftDoc, room, base, supportId);
  }

  private buildCandidateWithTool(room: Room, wx: number, wy: number): ToolCandidate | null {
    if (!this.draftDoc || !this.activeTool) return null;
    return buildToolCandidate({
      doc: this.draftDoc,
      tool: this.activeTool,
      room,
      wx,
      wy,
      extractBaseProps: () => extractPodBaseProps(room, this.host.fixtures()),
      supportCenter: (base, supportId) => this.supportCenter(room, base, supportId),
      supportHeight: (base, supportId) => this.supportHeight(room, base, supportId),
      supportBoundsRect: (base, supportId) => this.supportBoundsRect(room, base, supportId),
      visualRectTabletop: (object, variant, propId, sx, sy, supportH) =>
        this.visualRectTabletop(room, object, variant, propId, sx, sy, supportH),
    });
  }

  private selectedGlobalRect(room: Room): Wall | null {
    if (!this.draftDoc || !this.selection) return null;
    const base = extractPodBaseProps(room, this.host.fixtures());
    return this.resolveSelection(room, base, this.draftDoc, this.selection).rect();
  }

  private collectKeepOuts(
    bounds: PodDecorBounds,
    room: Room,
    surface: PodDecorGhostSurface,
    isSolid: boolean,
    footprintRect: Wall | null,
    previewReason: string
  ): { doorKeepOuts: Wall[]; northGaps: Wall[] } {
    if (!footprintRect) return { doorKeepOuts: [], northGaps: [] };
    const localRect = {
      x: footprintRect.x - room.x,
      y: footprintRect.y - room.y,
      w: footprintRect.w,
      h: footprintRect.h,
    };
    if (surface === "floor" && isSolid) {
      const hits = relevantDoorKeepOuts(bounds, localRect, 14);
      const reasonLower = previewReason.toLowerCase();
      // Fall back to all doorway keep-outs on door/path errors so blocked-path
      // BFS rejections still highlight the doorway that lost reachability.
      const source =
        hits.length > 0
          ? hits
          : reasonLower.includes("door") || reasonLower.includes("path")
            ? bounds.doorKeepOuts
            : [];
      return {
        doorKeepOuts: source.map((k) => ({ x: room.x + k.x, y: room.y + k.y, w: k.w, h: k.h })),
        northGaps: [],
      };
    }
    if (surface === "wall") {
      return {
        doorKeepOuts: [],
        northGaps: relevantNorthDoorGaps(bounds, localRect, 10).map((g) => ({
          x: room.x + g.x,
          y: room.y + g.y,
          w: g.w,
          h: g.h,
        })),
      };
    }
    return { doorKeepOuts: [], northGaps: [] };
  }

  private refreshGhost(): void {
    const room = this.currentRoom();
    if (!room) {
      this.host.setGhostOverlay(null);
      return;
    }
    const base = extractPodBaseProps(room, this.host.fixtures());
    const bounds = podEditableBounds(room);

    let mode: PodDecorGhostMode = "idle";
    let activeSurface: PodDecorGhostSurface = null;
    let supportRect: Wall | null = null;
    let footprintRect: Wall | null = null;
    let previewRect: Wall | null = null;
    let previewValid = true;
    let previewReason = "";
    let doorKeepOuts: Wall[] = [];
    let northGaps: Wall[] = [];

    if (this.dragState?.active && this.dragState.eval) {
      mode = "drag";
      const ev = this.dragState.eval;
      activeSurface = ev.surface;
      supportRect = ev.supportRect;
      footprintRect = ev.footprintRect;
      previewRect = ev.previewRect;
      previewValid = ev.verdict.ok;
      previewReason = ev.verdict.reason ?? "";
      ({ doorKeepOuts, northGaps } = this.collectKeepOuts(
        bounds,
        room,
        ev.surface,
        ev.isSolid,
        footprintRect,
        previewReason
      ));
    } else if (this.activeTool) {
      mode = "place";
      activeSurface =
        this.activeTool.kind === "ground"
          ? "floor"
          : this.activeTool.kind === "wall"
            ? "wall"
            : "tabletop";
      if (this.activeTool.kind === "tabletop") {
        const supId = this.activeTool.support ?? base.desk?.id;
        if (supId) supportRect = this.supportBoundsRect(room, base, supId);
      }
      const cand =
        this.catalogDragging && !this.catalogOverWorld
          ? null
          : this.buildCandidateWithTool(room, this.pointerX, this.pointerY);
      if (cand) {
        const verdict = validatePodDecor(
          cand.doc,
          room,
          base,
          this.priorSolids(room),
          this.participantsInPod(room)
        );
        previewRect = cand.rect;
        footprintRect = cand.footprintRect;
        supportRect = cand.supportRect ?? supportRect;
        previewValid = verdict.ok;
        previewReason = verdict.reason ?? "";
        ({ doorKeepOuts, northGaps } = this.collectKeepOuts(
          bounds,
          room,
          activeSurface,
          cand.isSolid,
          footprintRect,
          previewReason
        ));
      }
    }

    podDecorBridge.previewValid.set(previewValid);
    podDecorBridge.previewReason.set(previewReason);
    if (!previewValid && previewReason) {
      podDecorBridge.announce(previewReason);
    }

    this.host.setGhostOverlay({
      region: room.id,
      mode,
      activeSurface,
      bounds,
      supportRect,
      footprintRect,
      previewRect,
      previewValid,
      previewReason,
      relevantDoorKeepOuts: doorKeepOuts,
      relevantNorthGaps: northGaps,
      selectedRect: this.selectedGlobalRect(room),
    });
  }
}
