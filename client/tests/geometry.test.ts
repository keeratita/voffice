import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  MapDoc, Golden, deriveWalls, deriveCollision, blocked, regionOf,
  regionDisplayName, activeRegions, assertMatchesGolden,
} from "../src/map";

const TEST_DIR = import.meta.dirname;
const ROOT = path.resolve(TEST_DIR, "../..");
const MAP_PATH = path.join(ROOT, "maps/office.json");
const GOLDEN_PATH = path.join(ROOT, "maps/geometry-golden.json");
const FIXTURES_PATH = path.join(ROOT, "maps/layout-fixtures.json");

interface Fixtures {
  spawn: { id: string; x: number; y: number };
  starts: Array<{ id: string; x: number; y: number }>;
  doors: Array<{ id: string; roomId: string; width: number; connecting: boolean; navCrossingCells: number }>;
  doorsBySide: Record<string, number>;
  sharedWalls: Array<{ a: string; b: string; orientation: string; wall: { x: number; y: number; w: number; h: number } }>;
  seats: Array<{ id: string; objectId: string; facing: string; standX: number; standY: number; yaw: number }>;
  solids: Array<{ propId: string; x: number; y: number; w: number; h: number }>;
  props: Array<{ id: string; surface: string; lift: number; solid: boolean; rect: { x: number; y: number; w: number; h: number } }>;
  seatSitY: Record<string, number>;
}

function loadDoc(): MapDoc {
  return JSON.parse(fs.readFileSync(MAP_PATH, "utf8"));
}
function loadGolden(): Golden {
  return JSON.parse(fs.readFileSync(GOLDEN_PATH, "utf8")) as Golden;
}
function loadFixtures(): Fixtures {
  return JSON.parse(fs.readFileSync(FIXTURES_PATH, "utf8")) as Fixtures;
}

describe("map geometry golden diff (layout v2)", () => {
  test("derived walls, solids and nav grid match the committed golden byte-for-byte", () => {
    const doc = loadDoc();
    const golden = loadGolden();
    expect(assertMatchesGolden(doc, golden)).toEqual([]);
  });

  test("layout v2/v4 programme totals: 2 large + 4 meeting + 30 pods + 6 booths + 1 coffee shop", () => {
    const doc = loadDoc();
    const count = (kind: string) => doc.rooms.filter((r) => r.kind === kind).length;
    expect(doc.schema).toBe("voffice-map/2");
    expect(doc.layoutVersion).toBe(2);
    expect(count("large")).toBe(2);
    expect(count("meeting")).toBe(4);
    expect(count("pod")).toBe(30);
    expect(count("booth")).toBe(6);
    expect(count("coffee")).toBe(1);
    const coffee = doc.rooms.find((r) => r.kind === "coffee")!;
    expect(coffee.x).toBe(2280);
    expect(coffee.w).toBe(800);
    expect(coffee.door).toBe("west");
    expect(coffee.doorW).toBe(112);
    const large2 = doc.rooms.find((r) => r.id === "large2")!;
    expect(large2.x).toBe(1540);
    expect(large2.door).toBe("south");
  });

  test("golden walls/solids/nav agree with server-style derivation", () => {
    const doc = loadDoc();
    const golden = loadGolden();
    const walls = deriveWalls(doc);
    const collision = deriveCollision(doc);
    expect(golden.walls).toEqual(
      walls.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)])
    );
    expect(golden.solids).toEqual(doc.solids?.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)]));
    expect(collision.length).toBe(walls.length + (doc.solids?.length ?? 0));
  });
});

describe("layout fixtures contract", () => {
  test("collidable ground props have a SOLID, passable seats do not, tabletop lifts +1", () => {
    const fixtures = loadFixtures();
    const ground = fixtures.props.filter((p) => p.surface === "ground");
    const solidGround = ground.filter((p) => p.solid);
    expect(solidGround.length).toBeGreaterThan(0);
    expect(fixtures.solids.length).toBe(solidGround.length);
    expect(ground.filter((p) => !p.solid).length).toBeGreaterThan(100);
    for (const p of solidGround) {
      expect(p.solid).toBe(true);
      expect(p.lift).toBe(0);
      expect(fixtures.solids.some((s) => s.propId === p.id), `${p.id} SOLID`).toBe(true);
    }
    for (const p of ground.filter((q) => !q.solid)) {
      expect(p.lift).toBe(0);
      expect(fixtures.solids.some((s) => s.propId === p.id), `${p.id} passable seat`).toBe(false);
    }
    for (const p of fixtures.props.filter((x) => x.surface === "tabletop")) {
      expect(p.solid).toBe(false);
      expect(p.lift).toBe(1);
    }
  });

  test("exactly one office↔coffee connecting door with a positive nav gap", () => {
    const fixtures = loadFixtures();
    const connecting = fixtures.doors.filter((d) => d.connecting);
    expect(connecting.length).toBe(1);
    expect(connecting[0].id).toBe("coffee.west");
    expect(connecting[0].navCrossingCells).toBeGreaterThanOrEqual(2);
    for (const d of fixtures.doors) expect(d.navCrossingCells).toBeGreaterThanOrEqual(1);
  });

  test("doors cover all four compass sides and shared-wall clusters share one slab", () => {
    const fixtures = loadFixtures();
    expect(fixtures.doorsBySide).toEqual({ north: 11, south: 7, east: 15, west: 10 });
    expect(fixtures.sharedWalls.length).toBe(42);
    const pairs = fixtures.sharedWalls.map((w) => `${w.a}-${w.b}-${w.orientation}`);
    expect(pairs).toContain("meeting1-meeting2-vertical");
    expect(pairs).toContain("meeting1-meeting3-horizontal");
    expect(pairs).toContain("pod1-pod2-horizontal");
    expect(pairs).toContain("booth1-booth2-vertical");
    expect(pairs).toContain("pod7-pod8-vertical");
    expect(pairs).toContain("pod7-pod10-horizontal");
    expect(pairs).toContain("pod19-pod20-vertical");
  });

  test("seat ids are unique, yaw is north/south, and sitY map matches seats", () => {
    const fixtures = loadFixtures();
    const ids = new Set(fixtures.seats.map((s) => s.id));
    expect(ids.size).toBe(fixtures.seats.length);
    const yawFor: Record<string, number> = { south: 0, north: Math.PI, east: -Math.PI / 2, west: Math.PI / 2 };
    for (const s of fixtures.seats) {
      expect(yawFor[s.facing], `${s.id} facing`).toBeDefined();
      expect(Math.abs(s.yaw - yawFor[s.facing])).toBeLessThan(1e-12);
    }
    expect(Object.keys(fixtures.seatSitY).sort()).toEqual(fixtures.seats.map((s) => s.id).sort());
  });

  test("starts and seats sit in free collision space", () => {
    const doc = loadDoc();
    const fixtures = loadFixtures();
    const collision = deriveCollision(doc);
    expect(fixtures.starts.length).toBeGreaterThanOrEqual(3);
    for (const st of fixtures.starts) {
      expect(blocked(collision, st.x, st.y, 10)).toBe(false);
    }
    for (const seat of fixtures.seats) {
      expect(blocked(collision, seat.standX, seat.standY, 10)).toBe(false);
    }
  });
});

describe("region membership (logical Regions incl. wall-less open areas)", () => {
  test("walled pod/booth/meeting/large interiors still resolve to their room regions", () => {
    const doc = loadDoc();
    expect(regionOf(doc.regions!, 150, 330)?.id).toBe("pod1");
    expect(regionOf(doc.regions!, 640, 864)?.id).toBe("meeting1");
    expect(regionOf(doc.regions!, 680, 200)?.id).toBe("large1");
    expect(regionOf(doc.regions!, 760, 1600)?.id).toBe("booth1");
  });

  test("the coffee shop is an open area: café circulation has no region and no Coffee Shop region exists", () => {
    const doc = loadDoc();
    // The architectural coffee room still exists for walls, door and terrazzo.
    const coffee = doc.rooms.find((r) => r.kind === "coffee");
    expect(coffee).toMatchObject({ id: "coffee", door: "west", doorW: 112, openArea: true });
    expect(doc.regions!.some((r) => r.id === "coffee" || r.roomId === "coffee")).toBe(false);
    // Circulation between the red-box seating areas is open floor.
    expect(regionOf(doc.regions!, 2760, 900)).toBeNull();
    expect(regionOf(doc.regions!, 2350, 1050)).toBeNull();
    // Points within the red-box café regions resolve to those open regions.
    expect(regionOf(doc.regions!, 2500, 300)?.id).toBe("coffee_bar");
    expect(regionOf(doc.regions!, 2464, 544)?.id).toBe("coffee_corner_booth");
    expect(regionOf(doc.regions!, 2864, 546)?.id).toBe("coffee_nook");
    expect(regionOf(doc.regions!, 2576, 790)?.id).toBe("coffee_communal_north");
    expect(regionOf(doc.regions!, 2576, 938)?.id).toBe("coffee_communal_south");
    expect(regionOf(doc.regions!, 2496, 1166)?.id).toBe("coffee_reading_nook");
    expect(regionOf(doc.regions!, 2920, 1162)?.id).toBe("coffee_private_booth");
    expect(regionOf(doc.regions!, 2680, 1468)?.id).toBe("coffee_lounge");
  });

  test("red-box public lounge regions are wall-less open regions for all 11 highlighted areas", () => {
    const doc = loadDoc();
    const open = doc.regions!.filter((r) => r.kind === "open");
    expect(open.map((r) => r.id)).toEqual([
      "north_commons", "west_lounge", "south_lounge", "coffee_bar",
      "coffee_corner_booth", "coffee_nook", "coffee_communal_north",
      "coffee_communal_south", "coffee_reading_nook", "coffee_private_booth",
      "coffee_lounge",
    ]);
    expect(open.every((r) => r.cap === 0 && r.roomId === undefined && r.plaque.length > 0)).toBe(true);
    expect(regionOf(doc.regions!, 1240, 286)?.id).toBe("north_commons");
    expect(regionOf(doc.regions!, 440, 1605)?.id).toBe("west_lounge"); // lobby spawn is in the lounge region
    expect(regionOf(doc.regions!, 1980, 1502)?.id).toBe("south_lounge");
    // Wall-less regions are plain rectangles inside the frame and never overlap.
    for (let i = 0; i < doc.regions!.length; i++) {
      for (let j = i + 1; j < doc.regions!.length; j++) {
        const a = doc.regions![i];
        const b = doc.regions![j];
        const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
  });

  test("the open corridors and central aisle resolve to no region", () => {
    const doc = loadDoc();
    expect(regionOf(doc.regions!, 1610, 800)).toBeNull();
    expect(regionOf(doc.regions!, 2200, 900)).toBeNull();
  });

  test("the north wall frame blocks movement; the corridor is walkable", () => {
    const doc = loadDoc();
    const collision = deriveCollision(doc);
    expect(blocked(collision, 1200, 100, 10)).toBe(true);
    expect(blocked(collision, 1610, 800, 10)).toBe(false);
    // furniture SOLIDS participate in collision
    const solid = doc.solids![0];
    expect(blocked(collision, solid.x + solid.w / 2, solid.y + solid.h / 2, 10)).toBe(true);
  });

  test("Characters can walk continuously behind open-north room walls while dividers stay sealed", () => {
    const doc = loadDoc();
    const collision = deriveCollision(doc);
    // pod7..pod9 share north wall face y=524..564 with base slab at y=557..564.
    for (const y of [540, 547]) {
      for (let x = 1040; x <= 1570; x++) {
        expect(blocked(collision, x, y, 10), `(${x}, ${y}) behind pod7-9 north wall`).toBe(false);
      }
    }
    // North base slabs remain solid (doorway on pod8 stays open).
    expect(blocked(collision, 1148, 560, 10)).toBe(true);
    expect(blocked(collision, 1307, 560, 10)).toBe(false);
    expect(blocked(collision, 1466, 560, 10)).toBe(true);
    // Room dividers stay sealed inside pod7..9 and behind pod10..12's shared north wall.
    expect(blocked(collision, 1227, 600, 10)).toBe(true);
    expect(blocked(collision, 1386, 600, 10)).toBe(true);
    expect(blocked(collision, 1227, 700, 10)).toBe(true);
    expect(blocked(collision, 1386, 700, 10)).toBe(true);
    // Other open-north room rows (pod1, meeting1..2, booth1..6) clear their side-wall corners.
    expect(blocked(collision, 272, 260, 10)).toBe(false);
    for (const x of [376, 683, 990]) {
      expect(blocked(collision, x, 680, 10), `meeting1-2 (${x}, 680)`).toBe(false);
    }
    for (const x of [716, 875, 1034, 1193, 1352, 1511, 1670]) {
      expect(blocked(collision, x, 1530, 10), `booth1-6 (${x}, 1530)`).toBe(false);
    }
  });

  test("overview region display names are compact for walled regions and authored for open ones", () => {
    const doc = loadDoc();
    const byId = new Map(doc.regions!.map((r) => [r.id, r]));
    expect(regionDisplayName(byId.get("large1")!)).toBe("Large 1");
    expect(regionDisplayName(byId.get("meeting2")!)).toBe("Meeting 2");
    expect(regionDisplayName(byId.get("pod7")!)).toBe("Pod 7");
    expect(regionDisplayName(byId.get("booth3")!)).toBe("Booth 3");
    expect(regionDisplayName(byId.get("north_commons")!)).toBe("North Commons");
    expect(regionDisplayName(byId.get("coffee_communal_north")!)).toBe("Communal North");
    expect(regionDisplayName(byId.get("coffee_bar")!)).toBe("Espresso Bar");
    expect(doc.regions!.every((r) => regionDisplayName(r).length > 0)).toBe(true);
  });

  test("legacy room fallback skips openArea architecture instead of inventing a Region for it", () => {
    const rooms = [
      { id: "pod1", kind: "pod", x: 10, y: 10, w: 100, h: 100, cap: 5, door: "south", doorW: 64 },
      {
        id: "coffee",
        kind: "coffee",
        x: 200,
        y: 10,
        w: 200,
        h: 200,
        cap: 0,
        door: "west",
        doorW: 112,
        openArea: true,
      },
    ];
    const synthesized = activeRegions(rooms);
    expect(synthesized.map((r) => r.id)).toEqual(["pod1"]);
    expect(synthesized[0]).toMatchObject({ name: "Pod 1", roomId: "pod1", plaque: "POD 1" });
    // Compiled Regions bypass the fallback untouched.
    const compiled = activeRegions(rooms, [
      {
        id: "pod1",
        name: "pod1",
        roomId: "pod1",
        kind: "pod",
        cap: 5,
        x: 10,
        y: 10,
        w: 100,
        h: 100,
        plaque: "POD1",
      },
    ]);
    expect(compiled.map((r) => r.id)).toEqual(["pod1"]);
  });

  test("spatial grid regionOf matches linear scan across the entire office map", () => {
    const doc = loadDoc();
    const regions = doc.regions!;
    expect(regions.length).toBeGreaterThanOrEqual(8);
    for (let y = -16; y < doc.size.h + 16; y += 32) {
      for (let x = -16; x < doc.size.w + 16; x += 32) {
        const want =
          regions.find((rt) => x > rt.x && x < rt.x + rt.w && y > rt.y && y < rt.y + rt.h)?.id ??
          null;
        expect(regionOf(regions, x, y)?.id ?? null).toBe(want);
      }
    }
  });
});
