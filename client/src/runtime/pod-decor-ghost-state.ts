// Shared ghost-overlay state and viewport helpers for the pod decorator.

import { podDecorBridge } from "../app/pod-decor/pod-decor-bridge";
import type { Wall } from "../map/types";
import { podEditableBounds } from "../podDecor";
import type { PodDecorDoc } from "../wire";

export type PodDecorGhostMode = "idle" | "place" | "drag";
export type PodDecorGhostSurface = "floor" | "wall" | "tabletop" | "rug" | null;

export interface PodDecorGhostState {
  region: string;
  mode: PodDecorGhostMode;
  activeSurface: PodDecorGhostSurface;
  bounds: ReturnType<typeof podEditableBounds>;
  supportRect: Wall | null;
  lockedDesk: Wall | null;
  footprintRect: Wall | null;
  previewRect: Wall | null;
  previewValid: boolean;
  previewReason: string;
  relevantDoorKeepOuts: Wall[];
  relevantNorthGaps: Wall[];
  selectedRect: Wall | null;
}

export interface PodDecorViewportInsets {
  right: number;
  bottom: number;
}

export function defaultViewportInsets(): PodDecorViewportInsets {
  if (typeof window === "undefined") return { right: 364, bottom: 0 };
  const narrow = window.innerWidth <= 720;
  const coarseLandscape =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse) and (max-height: 520px)").matches;
  if (narrow || coarseLandscape) {
    return { right: 0, bottom: Math.round(window.innerHeight * 0.46) };
  }
  return { right: podDecorBridge.railCollapsed() ? 0 : 364, bottom: 0 };
}

export function docsEqual(a: PodDecorDoc, b: PodDecorDoc): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
