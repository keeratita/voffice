import { describe, expect, test } from "vitest";
import {
  deriveRoomWalls,
  innerBounds,
  roomNorthFaceHeight,
  roomWalls,
  walkableRoomRegionBounds,
} from "../src/map/roomRules";
import type { MapDoc, Room } from "../src/map/types";

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: "r",
    kind: "pod",
    cap: 5,
    x: 100,
    y: 100,
    w: 152,
    h: 152,
    door: "south",
    doorW: 64,
    northFace: 40,
    ...overrides,
  };
}

describe("shared room rules", () => {
  test("north face height honours generated defaults and clamps to room height", () => {
    expect(roomNorthFaceHeight(room({ kind: "meeting", northFace: undefined }))).toBe(40);
    expect(roomNorthFaceHeight(room({ northFace: 0 }))).toBe(0);
    expect(roomNorthFaceHeight(room({ h: 12, northFace: 40 }))).toBe(12);
  });

  test("open-north side walls start at the north base slab while outer-north rooms keep their slab", () => {
    const openNorth = room();
    const walls = roomWalls(openNorth, 7);
    const west = walls.find((w) => w.w === 7 && Math.abs(w.x - (openNorth.x - 7)) < 1e-6)!;
    expect(west.y).toBe(openNorth.y + 40 - 7);
    // Shared-north rooms enclose the room above by starting at y - wt.
    const shared = roomWalls(openNorth, 7, { sharedNorth: true });
    const sharedWest = shared.find((w) => w.w === 7 && Math.abs(w.x - (openNorth.x - 7)) < 1e-6)!;
    expect(sharedWest.y).toBe(openNorth.y - 7);
    // Outer-north rooms use one solid north slab.
    const outer = roomWalls(openNorth, 7, { touchesOuterNorth: true });
    const north = outer.find(
      (w) => Math.abs(w.y - (openNorth.y - 7)) < 1e-6 && Math.abs(w.w - (openNorth.w + 14)) < 1e-6
    )!;
    expect(north.h).toBe(47);
  });

  test("walkable room bounds extend to the shared lower wall base or south cutaway", () => {
    const upper = room({ id: "upper", y: 100, h: 152 });
    const lower = room({ id: "lower", y: 100 + 152 + 7 });
    expect(walkableRoomRegionBounds(upper, [upper, lower], 7, 1600)).toEqual({
      y: upper.y + 40,
      bottom: lower.y + 40 - 7,
    });
    const outerSouth = room({ id: "outer", y: 1448, h: 152 });
    expect(walkableRoomRegionBounds(outerSouth, [outerSouth], 7, 1600)).toEqual({
      y: outerSouth.y + 40,
      bottom: outerSouth.y + outerSouth.h,
    });
    const freeStanding = room({ id: "free", y: 100, h: 152 });
    expect(walkableRoomRegionBounds(freeStanding, [freeStanding], 7, 1600).bottom).toBe(
      freeStanding.y + freeStanding.h + 40
    );
  });

  test("inner bounds and derived walls share the same outer frame facts", () => {
    const doc = {
      size: { w: 600, h: 400 },
      wallThickness: 7,
      bars: [
        { x: 0, y: 0, w: 600, h: 72 },
        { x: 0, y: 328, w: 600, h: 72 },
        { x: 0, y: 0, w: 64, h: 400 },
        { x: 536, y: 0, w: 64, h: 400 },
      ],
      rooms: [room({ x: 64, y: 72, w: 152, h: 120 })],
      solids: [],
    } satisfies Pick<MapDoc, "size" | "wallThickness" | "bars" | "rooms" | "solids">;
    expect(innerBounds(doc)).toEqual({ minX: 64, maxX: 536, minY: 72, maxY: 328 });

    const walls = deriveRoomWalls(doc);
    // Four frame bars plus at least one wall slab per door side.
    expect(walls.length).toBeGreaterThan(4);
    expect(walls.some((w) => w.w === 600 && w.h === 72)).toBe(true);
  });
});
