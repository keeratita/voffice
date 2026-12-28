// Read-only client types for `maps/layout-fixtures.json`
// (`voffice-layout-fixtures/2`, emitted by `scripts/derive_layout.mjs`).
// Runtime geometry/collision authority stays `maps/office.json`; this fixture
// carries the client composition contract (floors, props, seats, doors).
// Carries floors, wall/ground/tabletop props, seats, doors and route starts
// consumed by the stack composition.

import type { Rect } from "./raster";

export type DoorSide = "north" | "south" | "east" | "west";
export type Facing = "north" | "south" | "east" | "west";
export type SurfaceKind = "ground" | "tabletop" | "wall";

export interface Point {
  x: number;
  y: number;
}

export interface FrameFixture {
  margin: number;
  thickness: number;
  inner: { west: number; east: number; north: number; south: number };
}

export interface StartFixture extends Point {
  id: string;
  label: string;
  zone: string;
}

export interface FloorZoneFixture {
  id: string;
  zone: string;
  roomId?: string;
  layer: number;
  kind: string;
  theme: string;
  pattern?: string;
  rect: Rect;
}

export interface PropFixture {
  id: string;
  object: string;
  zone: string;
  surface: SurfaceKind;
  x: number;
  y: number;
  w: number;
  h: number;
  rect: Rect;
  yaw: number;
  facing: Facing;
  lift: number;
  solid: boolean;
  support?: string;
  layer?: string;
  label?: string;
  /** Optional deterministic decor variant selector; never affects geometry. */
  variant?: string;
  /** Layout v3 explicit accent override (falls back to legacy ID rules). */
  accent?: string;
}

export interface ActorFixture {
  id: string;
  object: string;
  actorKind: string;
  name: string;
  zone: string;
  x: number;
  y: number;
  facing: Facing;
}

export interface WallSegmentFixture {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  northFace?: number;
  doors?: Array<{ offset: number; width: number }>;
}

export interface SharedWallFixture {
  a: string;
  b: string;
  orientation: "horizontal" | "vertical";
  wall: Rect;
}

export interface DoorFixture {
  id: string;
  roomId: string;
  side: DoorSide;
  width: number;
  connecting: boolean;
  gap: { x0: number; y0: number; x1: number; y1: number };
  threshold: Point;
  inside: Rect;
  outside: Rect;
  navCrossingCells: number;
}

export interface SeatFixture {
  id: string;
  objectId: string;
  label: string;
  category: string;
  zone: string;
  sx: number;
  sy: number;
  sitX: number;
  sitY: number;
  sitZ: number;
  /** Exact model cushion-top voxel height (`seatSurface.z`), unclamped. */
  surfaceZ?: number;
  /** True when the seat model has backrest voxels rising above `surfaceZ`. */
  hasBackrest?: boolean;
  standX: number;
  standY: number;
  yaw: number;
  facing: Facing;
  hitR: number;
  sitR: number;
}

export interface SolidFixture extends Rect {
  propId: string;
}

export interface LayoutFixtures {
  schema: string;
  layoutVersion: number;
  source: string;
  sourceHash: string;
  size: { w: number; h: number };
  frame: FrameFixture;
  spawn: StartFixture;
  starts: StartFixture[];
  sharedWalls: SharedWallFixture[];
  doorsBySide: Record<DoorSide, number>;
  doors: DoorFixture[];
  floors: FloorZoneFixture[];
  props: PropFixture[];
  solids: SolidFixture[];
  seats: SeatFixture[];
  seatSitY: Record<string, number>;
  routesSummary: { total: number; reachableFromAllStarts: number; failed: unknown[] };
  /** Layout v3: catalog-registered animated actor/NPC placements. */
  actors?: ActorFixture[];
  /** Layout v3: free-standing partition walls (also on MapDoc.wallSegments). */
  wallSegments?: WallSegmentFixture[];
}
