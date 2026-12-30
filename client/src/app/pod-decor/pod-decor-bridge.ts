import { InjectionToken, signal } from "@angular/core";
import type { PodDecorDoc } from "../../wire";

export type PodDecorTab = "floor" | "wall" | "style" | "desk" | "furniture";

export interface PodDecorSelection {
  kind: "wall" | "tabletop" | "ground" | "rug";
  id: string;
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
  updateDoc(updater: (doc: PodDecorDoc) => PodDecorDoc): void;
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

  updateDoc(updater: (doc: PodDecorDoc) => PodDecorDoc): void {
    this.handlers.updateDoc?.(updater);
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
