// Shared selection-adapter and drag-evaluation contracts for the pod decorator.

import type { Wall } from "../map/types";
import type {
  PodDecorSelectedPatch,
  PodDecorSelection,
} from "../app/pod-decor/pod-decor-bridge";
import type { PodDecorValidation } from "../podDecor";
import type { PodDecorDoc } from "../wire";
import type { PodDecorGhostSurface } from "./pod-decor-ghost-state";

export interface SelectionEditResult {
  changed: boolean;
  nextSelection?: PodDecorSelection | null;
}

export interface SelectionAdapter {
  exists(): boolean;
  isHidden?(): boolean;
  rect(): Wall | null;
  anchor?(): { x: number; y: number } | null;
  surface?: PodDecorGhostSurface;
  isSolid?: boolean;
  supportId?: string;
  update?(next: PodDecorDoc, patch: PodDecorSelectedPatch): SelectionEditResult;
  rotate?(next: PodDecorDoc): SelectionEditResult;
  nudge?(next: PodDecorDoc, dx: number, dy: number): SelectionEditResult;
  remove?(next: PodDecorDoc): boolean;
  restore?(next: PodDecorDoc): boolean;
  moveTo?(next: PodDecorDoc, lx: number, ly: number): SelectionEditResult;
  footprintAt?(doc: PodDecorDoc): Wall | null;
}

export interface DragEvaluation {
  doc: PodDecorDoc;
  verdict: PodDecorValidation;
  nextSelection?: PodDecorSelection | null;
  previewRect: Wall | null;
  footprintRect: Wall | null;
  supportRect: Wall | null;
  surface: PodDecorGhostSurface;
  isSolid: boolean;
}

export interface ActiveDragState {
  kind: PodDecorSelection["kind"];
  id: string;
  startScreenX: number;
  startScreenY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  active: boolean;
  eval: DragEvaluation | null;
}
