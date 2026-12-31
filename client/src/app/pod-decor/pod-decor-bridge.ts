import { InjectionToken, signal } from "@angular/core";
import { POD_DECOR_LABELS } from "../../podDecorMessages";
import type { PodDecorDoc } from "../../wire";

/** Share of viewport height reserved for the compact decorator sheet at rest. */
export const POD_DECOR_SHEET_HALF_FRACTION = 0.64;
/** Taller resting sheet on short viewports so its controls stay reachable. */
export const POD_DECOR_SHEET_SHORT_FRACTION = 0.88;

export function podDecorSheetHalfFraction(viewportHeight: number): number {
  return viewportHeight <= 520 ? POD_DECOR_SHEET_SHORT_FRACTION : POD_DECOR_SHEET_HALF_FRACTION;
}

export type PodDecorTab = "room" | "floor" | "wall" | "desk";
export type PodDecorFacing = "north" | "south" | "east" | "west";

export type PodDecorSelectionKind =
  | "wall"
  | "tabletop"
  | "ground"
  | "rug"
  | "baseDesk"
  | "baseChair"
  | "basePlant"
  | "baseWallArt"
  | "baseTabletop";

export interface PodDecorSelection {
  kind: PodDecorSelectionKind;
  id: string;
}

export interface PodDecorBaseItemMeta {
  readonly id: string;
  readonly object: string;
  readonly label: string;
  readonly variant?: string;
  readonly accent?: string;
  readonly facing?: PodDecorFacing;
}

export interface PodDecorBasePropsMeta {
  readonly desk: PodDecorBaseItemMeta | null;
  readonly chair: PodDecorBaseItemMeta | null;
  readonly plant: PodDecorBaseItemMeta | null;
  readonly wallArt: PodDecorBaseItemMeta | null;
  readonly tabletop: readonly PodDecorBaseItemMeta[];
}

export interface PodDecorSelectedPatch {
  variant?: string | null;
  accent?: string | null;
}

export interface PodDecorPlacementTool {
  kind: "wall" | "tabletop" | "ground";
  object: string;
  variant?: string;
  accent?: string;
  facing?: PodDecorFacing;
  support?: string;
}

export interface PodDecorScreenRect {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportLeft: number;
  viewportTop: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface PodDecorInvalidFeedback {
  reason: string;
  seq: number;
}

/** Opaque thumbnail seam provided by the runtime so Angular UI never imports
 * baked world atlases, fixtures, or voxel renderers. */
export interface PodDecorThumbProvider {
  wall(object: string, variant?: string): string | null;
  carpet(theme: string): string | null;
  rug(pattern: string, theme: string): string | null;
  voxel(
    surface: "ground" | "tabletop",
    object: string,
    variant?: string,
    accent?: string,
    facing?: PodDecorFacing
  ): string | null;
}

export interface PodDecorHandlers {
  open(region: string): void;
  close(): void;
  setTab(tab: PodDecorTab): void;
  selectTool(tool: PodDecorPlacementTool | null): void;
  startCatalogDrag(
    tool: PodDecorPlacementTool,
    overWorld: boolean,
    clientX: number,
    clientY: number
  ): boolean;
  updateCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void;
  endCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void;
  cancelCatalogDrag(): void;
  updateActiveTool(patch: Partial<PodDecorPlacementTool>): void;
  rotateActiveTool(): void;
  selectItem(sel: PodDecorSelection | null): void;
  placeAnotherFromSelected(): void;
  restoreSelected(): void;
  restoreHiddenBaseProp(id: string): void;
  setFloorTheme(theme: string | null): void;
  toggleRug(pattern: string): void;
  setRugPattern(pattern: string): void;
  setRugTheme(theme: string): void;
  setBaseChairAccent(accent: string | null): void;
  setBasePlantVariant(variant: string | null): void;
  toggleHideBaseWallArt(): void;
  toggleHideBasePlant(): void;
  applyDoc(doc: PodDecorDoc): void;
  updateSelected(patch: PodDecorSelectedPatch): void;
  clearSelection(): void;
  rotateSelected(): void;
  nudgeSelected(dx: number, dy: number): void;
  deleteSelected(): void;
  undo(): void;
  redo(): void;
  resetPod(): void;
  reframeCamera(insets: { right: number; bottom: number }): void;
  centerOnSelected(): void;
}

function titleWord(part: string): string {
  const clean = part.replace(/_/g, " ").trim();
  if (!clean) return "";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/** Human-readable label for catalog variants (`"fig:clay"` -> `"Fig · Clay"`). */
export function formatVariantLabel(raw: string): string {
  return raw.split(":").map(titleWord).filter(Boolean).join(" · ");
}

/**
 * Signal bridge connecting the lazy PodDecorPanelComponent to the runtime
 * PodDecorController without bundling editor UI into the initial JS chunk.
 */
export class PodDecorBridge {
  readonly open = signal(false);
  readonly region = signal<string | null>(null);
  readonly podLabel = signal<string>(POD_DECOR_LABELS.surfaces.pod);
  readonly tab = signal<PodDecorTab>("room");
  readonly doc = signal<PodDecorDoc | null>(null);
  readonly baseDeskId = signal<string | null>(null);
  readonly supports = signal<Array<{ id: string; label: string }>>([]);
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  readonly saving = signal(false);
  readonly statusMessage = signal("");
  readonly selection = signal<PodDecorSelection | null>(null);
  readonly activeTool = signal<PodDecorPlacementTool | null>(null);
  readonly baseProps = signal<PodDecorBasePropsMeta | null>(null);
  readonly thumbs = signal<PodDecorThumbProvider | null>(null);
  readonly previewValid = signal(true);
  readonly previewReason = signal("");
  readonly draggingItem = signal(false);
  readonly selectedScreenRect = signal<PodDecorScreenRect | null>(null);
  readonly stickyPlace = signal(false);
  readonly railCollapsed = signal(false);
  readonly enterPopoverToken = signal(0);
  readonly invalidFeedback = signal<PodDecorInvalidFeedback | null>(null);
  readonly liveAnnouncement = signal("");
  readonly recentObjects = signal<
    Array<{
      kind: "wall" | "tabletop" | "ground";
      object: string;
      variant?: string;
      accent?: string;
    }>
  >([]);

  private handlers: Partial<PodDecorHandlers> = {};

  register(handlers: Partial<PodDecorHandlers>): void {
    this.handlers = handlers;
  }

  requestOpen(region: string): void {
    this.handlers.open?.(region);
  }

  requestClose(): void {
    this.handlers.close?.();
  }

  setTab(tab: PodDecorTab): void {
    this.tab.set(tab);
    this.handlers.setTab?.(tab);
  }

  selectTool(tool: PodDecorPlacementTool | null): void {
    this.activeTool.set(tool);
    this.handlers.selectTool?.(tool);
  }

  startCatalogDrag(
    tool: PodDecorPlacementTool,
    overWorld: boolean,
    clientX: number,
    clientY: number
  ): boolean {
    if (!this.handlers.startCatalogDrag) return false;
    return this.handlers.startCatalogDrag(tool, overWorld, clientX, clientY);
  }

  updateCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void {
    this.handlers.updateCatalogDrag?.(overWorld, clientX, clientY);
  }

  endCatalogDrag(overWorld: boolean, clientX: number, clientY: number): void {
    this.handlers.endCatalogDrag?.(overWorld, clientX, clientY);
  }

  cancelCatalogDrag(): void {
    this.handlers.cancelCatalogDrag?.();
  }

  updateActiveTool(patch: Partial<PodDecorPlacementTool>): void {
    this.handlers.updateActiveTool?.(patch);
  }

  rotateActiveTool(): void {
    this.handlers.rotateActiveTool?.();
  }

  selectItem(sel: PodDecorSelection | null): void {
    this.handlers.selectItem?.(sel);
  }

  placeAnotherFromSelected(): void {
    this.handlers.placeAnotherFromSelected?.();
  }

  restoreSelected(): void {
    this.handlers.restoreSelected?.();
  }

  restoreHiddenBaseProp(id: string): void {
    this.handlers.restoreHiddenBaseProp?.(id);
  }

  setFloorTheme(theme: string | null): void {
    this.handlers.setFloorTheme?.(theme);
  }

  toggleRug(pattern: string): void {
    this.handlers.toggleRug?.(pattern);
  }

  setRugPattern(pattern: string): void {
    this.handlers.setRugPattern?.(pattern);
  }

  setRugTheme(theme: string): void {
    this.handlers.setRugTheme?.(theme);
  }

  setBaseChairAccent(accent: string | null): void {
    this.handlers.setBaseChairAccent?.(accent);
  }

  setBasePlantVariant(variant: string | null): void {
    this.handlers.setBasePlantVariant?.(variant);
  }

  toggleHideBaseWallArt(): void {
    this.handlers.toggleHideBaseWallArt?.();
  }

  toggleHideBasePlant(): void {
    this.handlers.toggleHideBasePlant?.();
  }

  applyDoc(doc: PodDecorDoc): void {
    this.handlers.applyDoc?.(doc);
  }

  updateSelected(patch: PodDecorSelectedPatch): void {
    this.handlers.updateSelected?.(patch);
  }

  clearSelection(): void {
    this.handlers.clearSelection?.();
  }

  rotateSelected(): void {
    this.handlers.rotateSelected?.();
  }

  nudgeSelected(dx: number, dy: number): void {
    this.handlers.nudgeSelected?.(dx, dy);
  }

  deleteSelected(): void {
    this.handlers.deleteSelected?.();
  }

  undo(): void {
    this.handlers.undo?.();
  }

  redo(): void {
    this.handlers.redo?.();
  }

  resetPod(): void {
    this.handlers.resetPod?.();
  }

  reframeCamera(insets: { right: number; bottom: number }): void {
    this.handlers.reframeCamera?.(insets);
  }

  centerOnSelected(): void {
    this.handlers.centerOnSelected?.();
  }

  announce(message: string): void {
    if (!message || this.liveAnnouncement() === message) return;
    this.liveAnnouncement.set(message);
  }

  resetSession(): void {
    this.open.set(false);
    this.region.set(null);
    this.podLabel.set(POD_DECOR_LABELS.surfaces.pod);
    this.tab.set("room");
    this.doc.set(null);
    this.baseDeskId.set(null);
    this.supports.set([]);
    this.canUndo.set(false);
    this.canRedo.set(false);
    this.saving.set(false);
    this.statusMessage.set("");
    this.selection.set(null);
    this.activeTool.set(null);
    this.baseProps.set(null);
    this.thumbs.set(null);
    this.previewValid.set(true);
    this.previewReason.set("");
    this.draggingItem.set(false);
    this.selectedScreenRect.set(null);
    this.stickyPlace.set(false);
    this.railCollapsed.set(false);
    this.enterPopoverToken.set(0);
    this.invalidFeedback.set(null);
    this.liveAnnouncement.set("");
    this.recentObjects.set([]);
  }
}

export const podDecorBridge = new PodDecorBridge();

export const POD_DECOR_BRIDGE = new InjectionToken<PodDecorBridge>("POD_DECOR_BRIDGE", {
  providedIn: "root",
  factory: () => podDecorBridge,
});
