// Message protocol between the lazy Map Editor and its compose/compile Web
// Worker. Pure serializable data only (structured-clone + transferable frame).

import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import type { WorldBakedImages } from "../map/stack/worldAssets";
import type { MapDoc } from "../map/types";

export interface EditorCompileRequest {
  id: number;
  spec: unknown;
  images: WorldBakedImages;
  background: string;
}

export interface EditorCompileFrame {
  width: number;
  height: number;
  data: Uint32Array;
}

export interface EditorCompileAudit {
  width: number;
  height: number;
  distinctColors: number;
  partialAlpha: number;
}

export interface EditorCompileNav {
  nx: number;
  ny: number;
  cellsBase64: string;
}

export interface EditorCompileOutput {
  mapDoc: MapDoc;
  fixtures: LayoutFixtures;
  errors: string[];
  walls: number[][];
  solids: number[][];
  nav: EditorCompileNav | null;
  frame: EditorCompileFrame | null;
  audit: EditorCompileAudit | null;
  renderError: string | null;
}

export interface EditorCompileResponse {
  id: number;
  ok: boolean;
  output?: EditorCompileOutput;
  error?: string;
}
