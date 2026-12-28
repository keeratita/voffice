// Map data types — the shared shape of the map file (one map
// file loaded by both the client and the server, so geometry can never
// drift between them). Level content, not code.

export interface Size {
  w: number;
  h: number;
}

export interface Bar {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A logical membership Region of the Map: a named,
 * bounded area that gates voice/chat/occupancy. Walled room regions carry a
 * `roomId`; wall-less open regions (`kind: "open"`, e.g. a lounge rug or café
 * corner) omit it and have no walls or door. The coffee shop room itself is
 * an open area and contributes no single Region. */
export interface Region {
  id: string;
  name: string;
  /** Physical room backing a walled region; absent for wall-less open areas. */
  roomId?: string;
  /** Logical region kind (`pod`, `booth`, `meeting`, `large`, `open`). */
  kind: string;
  /** Room capacity; open regions are uncapped (`0` → displayed `N/∞`). */
  cap: number;
  x: number;
  y: number;
  w: number;
  h: number;
  plaque: string;
}

/** A physical room of the Map: walls, doors, floor binding and collision.
 * `openArea` marks architecture whose interior acts as open floor (coffee). */
export interface RoomDoor {
  side: "north" | "south" | "east" | "west";
  width: number;
  /** Center offset along the wall in px (default 0 = centered). */
  offset?: number;
  connecting?: boolean;
}

export interface Room {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  cap: number;
  /** Legacy single-door form (first door for v3 rooms). */
  door: string;
  doorW: number;
  /** Layout v3: 0..N doors of any side with optional center offsets. */
  doors?: RoomDoor[];
  /** Optional inverted north-face height override (e.g. compact pod banks). */
  northFace?: number;
  /** True for physical rooms with no membership Region of their own. */
  openArea?: boolean;
}

/** Layout v3 free-standing axis-aligned wall partition. */
export interface WallSegment {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  northFace?: number;
  doors?: Array<{ offset: number; width: number }>;
}

export interface MapDoc {
  /** Present on layout v2/v3; kept optional so older fixtures remain readable. */
  schema?: string;
  layoutVersion?: number;
  /** Active revision/id injected by the Map Editor HTTP layer (additive). */
  mapId?: string;
  mapRev?: number;
  /** Layout audit profile (`custom` skips preset counts/golden checks). */
  profile?: string;
  size: Size;
  wallThickness: number;
  bars: Bar[];
  rooms: Room[];
  /** Layout v3 free-standing interior walls (collision + 3/4 painted faces). */
  wallSegments?: WallSegment[];
  /** Logical membership Regions: walled rooms (except open-area coffee) plus
   * wall-less open regions from the layout `openRegions` list. */
  regions?: Region[];
  /** Ground-furniture collision footprints derived by the layout compiler. */
  solids?: Bar[];
  /** Safe spawn point derived by the layout compiler (layout v2). */
  spawn?: { x: number; y: number };
}

export interface Wall {
  x: number;
  y: number;
  w: number;
  h: number;
}
