// Shared LayoutSpec v2/v3 contract types for the browser Map Editor and the
// pure-TS layout compiler. Source geometry lives in maps/layout-v2.json; the
// editor edits an upgraded v3 copy and exports/publishes it.

export type AuditProfile = "voffice-layout-v4" | "custom";
export type DoorSideName = "north" | "south" | "east" | "west";
export type PropFacing = DoorSideName;

export interface LayoutMeta {
  mapId: string;
  revision: number;
  name: string;
  profile: AuditProfile;
}

export interface DoorSpec {
  side: DoorSideName;
  width: number;
  offset?: number;
  connecting?: boolean;
}

export interface WallSegmentSpec {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  northFace?: number;
  doors?: Array<{ offset: number; width: number }>;
}

export interface RoomSpecV3 {
  id: string;
  kind: "pod" | "booth" | "meeting" | "large" | "coffee" | "open_room" | string;
  x: number;
  y: number;
  w: number;
  h: number;
  cap: number;
  door?: { side: DoorSideName; width: number } | null;
  doorW?: number;
  doors?: DoorSpec[];
  northFace?: number;
  openArea?: boolean;
  region?: { name?: string; plaque?: string };
  floor?: { kind?: string; theme?: string; pattern?: string };
}

export interface OpenRegionSpec {
  id: string;
  name?: string;
  plaque?: string;
  rect: { x: number; y: number; w: number; h: number };
}

export interface PropPlacementV3 {
  id: string;
  object: string;
  zone?: string;
  x?: number;
  y?: number;
  facing?: PropFacing;
  on?: string;
  dx?: number;
  dy?: number;
  faces?: string;
  accent?: string;
  variant?: string;
  label?: string;
}

export interface FloorZoneSpec {
  id: string;
  zone: string;
  roomId?: string;
  layer?: number;
  kind: string;
  theme?: string;
  pattern?: string;
  rect: { x: number; y: number; w: number; h: number };
}

export interface ActorSpec {
  id: string;
  kind?: string;
  object?: string;
  name?: string;
  zone?: string;
  x: number;
  y: number;
  facing?: PropFacing;
}

export interface StartSpec {
  id: string;
  label?: string;
  x: number;
  y: number;
  zone?: string;
}

export interface PortalSpec {
  id: string;
  rect: { x: number; y: number; w: number; h: number };
  targetMapId: string;
  targetSpawnId: string;
  label?: string;
}

export interface LayoutSpecV3 {
  schema: "voffice-layout/3" | "voffice-layout/2";
  version?: number;
  name?: string;
  meta?: LayoutMeta;
  size: { w: number; h: number };
  wallThickness: number;
  frame?: { margin: number; thickness: number } | null;
  bars?: Array<{ x: number; y: number; w: number; h: number }>;
  programme?: {
    totals?: {
      large?: number;
      meeting?: number;
      pod?: number;
      booth?: number;
      coffee?: number;
      sharedWallPairs?: number;
    };
  };
  spawn: StartSpec;
  starts?: StartSpec[];
  openRegions?: OpenRegionSpec[];
  propCatalog?: Record<string, unknown>;
  rooms: RoomSpecV3[];
  floorZones?: FloorZoneSpec[];
  props: PropPlacementV3[];
  walls?: WallSegmentSpec[];
  actors?: ActorSpec[];
  portals?: PortalSpec[];
}
