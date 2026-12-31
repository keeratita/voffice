import { InjectionToken, signal } from "@angular/core";
import type { LayoutFixtures } from "../../map/stack/layoutFixtures";
import type { WorldBakedImages } from "../../map/stack/worldAssets";
import type { PodDecorDoc } from "../../wire";

export type PodDecorTab = "floor" | "wall" | "style" | "desk" | "furniture";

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
  readonly facing?: "north" | "south" | "east" | "west";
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
  facing?: "north" | "south" | "east" | "west";
  support?: string;
}

export interface PodDecorHandlers {
  open(region: string): void;
  close(): void;
  setTab(tab: PodDecorTab): void;
  selectTool(tool: PodDecorPlacementTool | null): void;
  rotateActiveTool(): void;
  updateDoc(updater: (doc: PodDecorDoc) => PodDecorDoc): void;
  updateSelected(patch: PodDecorSelectedPatch): void;
  clearSelection(): void;
  rotateSelected(): void;
  nudgeSelected(dx: number, dy: number): void;
  deleteSelected(): void;
  undo(): void;
  redo(): void;
  resetPod(): void;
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
  readonly worldImages = signal<WorldBakedImages | null>(null);
  readonly fixtures = signal<LayoutFixtures | null>(null);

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

  updateDoc(updater: (doc: PodDecorDoc) => PodDecorDoc): void {
    this.handlers.updateDoc?.(updater);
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
}

export const podDecorBridge = new PodDecorBridge();

export const POD_DECOR_BRIDGE = new InjectionToken<PodDecorBridge>("POD_DECOR_BRIDGE", {
  providedIn: "root",
  factory: () => podDecorBridge,
});
