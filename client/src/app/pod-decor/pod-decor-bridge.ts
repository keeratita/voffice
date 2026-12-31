import { InjectionToken, signal } from "@angular/core";
import type { PodDecorDoc } from "../../wire";

export type PodDecorTab = "floor" | "wall" | "style" | "desk" | "furniture";
export type PodDecorFacing = "north" | "south" | "east" | "west";

export type PodDecorSelectionKind =
  | "wall"
  | "tabletop"
  | "ground"
  | "rug"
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
  rotateActiveTool(): void;
  setFloorTheme(theme: string | null): void;
  toggleRug(pattern: string): void;
  setRugPattern(pattern: string): void;
  setRugTheme(theme: string): void;
  setBaseChairAccent(accent: string | null): void;
  setBasePlantVariant(variant: string): void;
  toggleHideBaseWallArt(): void;
  toggleHideBasePlant(): void;
  updateSelected(patch: PodDecorSelectedPatch): void;
  clearSelection(): void;
  rotateSelected(): void;
  nudgeSelected(dx: number, dy: number): void;
  deleteSelected(): void;
  undo(): void;
  redo(): void;
  resetPod(): void;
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
  readonly podLabel = signal("Pod");
  readonly tab = signal<PodDecorTab>("floor");
  readonly doc = signal<PodDecorDoc | null>(null);
  readonly baseDeskId = signal<string | null>(null);
  readonly supports = signal<Array<{ id: string; label: string }>>([]);
  readonly hasNorthDoor = signal(false);
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  readonly saving = signal(false);
  readonly statusMessage = signal("");
  readonly selection = signal<PodDecorSelection | null>(null);
  readonly activeTool = signal<PodDecorPlacementTool | null>(null);
  readonly baseProps = signal<PodDecorBasePropsMeta | null>(null);
  readonly thumbs = signal<PodDecorThumbProvider | null>(null);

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

  rotateActiveTool(): void {
    this.handlers.rotateActiveTool?.();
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

  setBasePlantVariant(variant: string): void {
    this.handlers.setBasePlantVariant?.(variant);
  }

  toggleHideBaseWallArt(): void {
    this.handlers.toggleHideBaseWallArt?.();
  }

  toggleHideBasePlant(): void {
    this.handlers.toggleHideBasePlant?.();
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

  resetSession(): void {
    this.open.set(false);
    this.region.set(null);
    this.podLabel.set("Pod");
    this.tab.set("floor");
    this.doc.set(null);
    this.baseDeskId.set(null);
    this.supports.set([]);
    this.hasNorthDoor.set(false);
    this.canUndo.set(false);
    this.canRedo.set(false);
    this.saving.set(false);
    this.statusMessage.set("");
    this.selection.set(null);
    this.activeTool.set(null);
    this.baseProps.set(null);
    this.thumbs.set(null);
  }
}

export const podDecorBridge = new PodDecorBridge();

export const POD_DECOR_BRIDGE = new InjectionToken<PodDecorBridge>("POD_DECOR_BRIDGE", {
  providedIn: "root",
  factory: () => podDecorBridge,
});
