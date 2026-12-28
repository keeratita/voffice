// Plain data types shared by the lazy Map Editor shell and its helpers.

import type { RawDiagnostic } from "./diagnostics";

export type EditorTool =
  | "select"
  | "room"
  | "door"
  | "prop"
  | "region"
  | "spawn"
  | "start"
  | "wall"
  | "floor"
  | "erase";

export type Selection =
  | { kind: "room"; id: string }
  | { kind: "prop"; id: string }
  | { kind: "region"; id: string }
  | { kind: "wall"; id: string }
  | { kind: "door"; roomId: string; index: number };

export interface MapPoint {
  x: number;
  y: number;
}

export interface EditorDrag {
  kind: "room" | "region" | "wall" | "move";
  start: MapPoint;
  cur: MapPoint;
  fine: boolean;
  propId?: string;
}

export interface FlatRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CatalogView {
  object: string;
  label: string;
  surface: string;
}

export interface ServerDiagnosticResponse {
  ok?: boolean;
  error?: string;
  diagnostics?: RawDiagnostic[];
  mapId?: string;
  mapRev?: number;
  mapRef?: string;
  fixturesRef?: string;
  summary?: Record<string, unknown>;
}
