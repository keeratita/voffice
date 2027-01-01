// Composition tests, updated for layout v3 Option C:
//   full composed map = backdrop + deterministic accented kit props + door cue
//   + wayfinding; varied pods/meetings, aligned work neighbourhoods, library
//   commons/lobbies/corridor micro-zones and the widened café wing.

import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ACCENT_KEYS,
  ACCENT_RAMPS,
  ALL_KIT_MODELS,
  KIT,
  STACK_PALETTE,
  TABLETOP_LIFT,
  WAYFINDING_DECALS,
  accentChairVolume,
  accentForKey,
  accentForTheme,
  accentSofaVolume,
  auditPixelBuffer,
  buildSeatRegistry,
  cacheFor,
  composedCacheStats,
  decorVariantAssignments,
  resolveWallArt,
  variantFamilyForObject,
  composeRegionFrame,
  composeStackMap,
  connectingDoorCue,
  createPixelBuffer,
  cropPixelBuffer,
  facingYaw,
  getPixel,
  kitByObject,
  packToken,
  northFaceHeight,
  paintStackBackdrop,
  scalePixelBuffer,
  tabletopZ,
  type ComposedMap,
  type ComposedProp,
  type LayoutFixtures,
  type PixelBuffer,
  type PropFixture,
  type SeatFixture,
} from "../src/map/stack";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";
import { Nav } from "../src/nav";
import { deriveCollision } from "../src/map/geometry";
import type { MapDoc } from "../src/map/types";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();
const METRICS = JSON.parse(
  readFileSync(resolve(ROOT, "art/reports/metrics-snapshot.json"), "utf8")
);

const MAP: ComposedMap = composeStackMap(DOC, FIXTURES, IMAGES);
const FRAME: PixelBuffer = MAP.render();
const FRAME_AUDIT = auditPixelBuffer(FRAME);

const byZone = (zone: string): ComposedProp[] => MAP.props.filter((p) => p.prop.zone === zone);
const fixturesInZone = (zone: string): PropFixture[] =>
  FIXTURES.props.filter((p) => p.zone === zone);
const accentOf = (zone: string, object: string): string[] => {
  const ids = FIXTURES.props
    .filter((p) => p.zone === zone && p.object === object)
    .map((p) => p.id);
  return ids.map((id) => MAP.accents.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
};

describe("full composed layout-v3 map", () => {
  test("maps every fixture prop once (scene = fixture non-wall props; wall = fired wall fixtures)", () => {
    const sceneFixtures = FIXTURES.props.filter((p) => p.surface !== "wall");
    const wallFixtureList = FIXTURES.props.filter((p) => p.surface === "wall");
    expect(MAP.props.length).toBe(sceneFixtures.length);
    expect(MAP.wallFixtures.length).toBe(wallFixtureList.length);
    expect(MAP.props.length + MAP.wallFixtures.length).toBe(FIXTURES.props.length);
    expect(METRICS.props.scene).toBe(sceneFixtures.length);
    expect(METRICS.props.wall).toBe(wallFixtureList.length);
    const ids = new Set(MAP.props.map((p) => p.prop.id));
    expect(ids.size).toBe(sceneFixtures.length);
    const expectedOrder = sceneFixtures.map((p) => p.id);
    expect(MAP.props.map((p) => p.prop.id)).toEqual(expectedOrder);
    expect(MAP.scene.list().map((e) => e.id)).toEqual(MAP.props.map((p) => p.prop.id));
    expect(MAP.scene.list().length).toBe(sceneFixtures.length);
    expect(MAP.seats.all.length).toBe(FIXTURES.seats.length);
  });

  test("all kits map to layout objects; footprints/dimensions stay invariant under accents", () => {
    for (const p of MAP.props) {
      // Quarter-turned bookshelves and east/west armchairs swap footprint dimensions to match the rotated volume.
      const quarterTurn =
        (p.prop.object === "bookshelf" || p.prop.object === "armchair") &&
        Math.abs(Math.sin(p.prop.yaw)) > 0.5;
      expect(p.volume.w, `${p.prop.id} w`).toBe(quarterTurn ? p.prop.h : p.prop.w);
      expect(p.volume.l, `${p.prop.id} l`).toBe(quarterTurn ? p.prop.w : p.prop.h);
      const base = kitByObject(p.prop.object);
      expect(base, `kit for ${p.prop.object}`).toBeDefined();
      if (p.accent) {
        expect(p.modelId).toMatch(/^(chair|sofa|armchair|benchPlanter|gardenBench|barStool|communalBench):/);
        expect(p.modelId.endsWith(p.accent)).toBe(true);
      } else if (p.decorVariant) {
        expect(p.modelId).toBe(`${p.prop.object}:${p.decorVariant}`);
        expect(p.volume.w).toBe(base!.footprint.w);
        expect(p.volume.l).toBe(base!.footprint.h);
      } else {
        expect(p.modelId).toBe(base!.id);
        expect(p.volume).toBe(base!.volume);
      }
    }
    for (const key of ACCENT_KEYS) {
      const chair = accentChairVolume(key);
      const sofa = accentSofaVolume(key);
      expect(chair.w).toBe(28);
      expect(chair.l).toBe(26);
      expect(chair.h).toBe(24);
      expect(sofa.w).toBe(92);
      expect(sofa.l).toBe(32);
      expect(sofa.h).toBe(27);
      expect(ACCENT_RAMPS[key].main).toBeTruthy();
    }
    expect(accentChairVolume("coral")).toBe(KIT.chair.volume);
    expect(accentSofaVolume("coral")).toBe(KIT.sofa.volume);
    expect(accentSofaVolume("blue")).toBe(KIT.loungeSofa.volume);
    expect(ALL_KIT_MODELS.length).toBeGreaterThanOrEqual(34);
    const accentable = FIXTURES.props.filter((p) => ["chair", "sofa", "armchair", "bench_planter", "garden_bench", "bar_stool", "communal_bench"].includes(p.object));
    expect(MAP.accents.size).toBe(accentable.length); // chair/sofa/bench accents (decoration only)
  });

  test("tabletop props are lifted exactly one layer above their support height", () => {
    const propById = new Map(FIXTURES.props.map((p) => [p.id, p]));
    const composedById = new Map(MAP.props.map((p) => [p.prop.id, p]));
    let tabletop = 0;
    for (const cp of MAP.props) {
      if (cp.prop.surface === "ground") {
        expect(cp.z, `${cp.prop.id} ground z`).toBe(0);
        continue;
      }
      tabletop++;
      expect(cp.prop.lift).toBe(TABLETOP_LIFT);
      const support = propById.get(cp.prop.support!);
      expect(support, `${cp.prop.id} support ${cp.prop.support}`).toBeDefined();
      const supportComp = composedById.get(support!.id)!;
      expect(cp.z).toBe(tabletopZ(supportComp.volume));
      expect(cp.z).toBe(supportComp.volume.h);
      expect(cp.z - (supportComp.volume.h - 1)).toBe(1);
      expect(cp.z).toBeGreaterThanOrEqual(14);
    }
    expect(tabletop).toBe(FIXTURES.props.filter((p) => p.surface === "tabletop").length);
    expect(tabletop).toBe(METRICS.props.bySurface.tabletop);
    expect(ALL_KIT_MODELS.filter((m) => m.lift === 1).length).toBeGreaterThanOrEqual(9);
  });

  test("full composed frame: 0 partial-alpha, ≤256 colours, all opaque, deterministic", () => {
    expect(FRAME_AUDIT.width).toBe(3200);
    expect(FRAME_AUDIT.height).toBe(1800);
    expect(FRAME_AUDIT.partialAlpha).toBe(0);
    expect(FRAME_AUDIT.transparent).toBe(0);
    expect(FRAME_AUDIT.opaque).toBe(3200 * 1800);
    expect(FRAME_AUDIT.distinctColors).toBeGreaterThan(100);
    expect(FRAME_AUDIT.distinctColors).toBeLessThanOrEqual(256);
    // The margins use the matte background token; sprite shading stays opaque.
    expect(getPixel(FRAME, 5, 5)).toBe(packToken("paperShade"));
    const digest = (buf: PixelBuffer) =>
      createHash("sha256").update(Buffer.from(buf.data.buffer)).digest("hex");
    const again = MAP.render();
    expect(digest(again)).toBe(digest(FRAME));
    // Full recompose from the same fixtures gives the same props/caches/frame.
    const second = composeStackMap(DOC, FIXTURES, IMAGES);
    expect(second.props.map((p) => `${p.prop.id}:${p.modelId}:${p.z}:${p.yaw}`)).toEqual(
      MAP.props.map((p) => `${p.prop.id}:${p.modelId}:${p.z}:${p.yaw}`)
    );
    expect(accentForKey("pod1")).toBe(accentForKey("pod1"));
    expect(
      Buffer.compare(Buffer.from(second.backdrop.data.buffer), Buffer.from(MAP.backdrop.data.buffer))
    ).toBe(0);
  });

  test("cache reuse: unique volumes lazily bake yaw directions for all scene props", () => {
    const stats = composedCacheStats(MAP);
    expect(stats.uniqueVolumes).toBeGreaterThan(0);
    expect(stats.uniqueVolumes).toBeLessThanOrEqual(MAP.props.length);
    expect(stats.cacheMisses).toBeGreaterThanOrEqual(stats.uniqueVolumes);
    expect(stats.cacheMisses).toBe(stats.bakedDirections);
    expect(stats.cacheHits).toBeGreaterThan(0);
    expect(stats.cacheHits + stats.cacheMisses).toBeGreaterThanOrEqual(MAP.props.length);
  });
});

describe("pods, workstation bays and deterministic accents", () => {
  test("all 30 pods and 6 focus booths carry their backdrop + voxel props; old open desk groups are gone", () => {
    const podRooms = DOC.rooms.filter((r) => r.kind === "pod");
    expect(podRooms.length).toBe(30);
    const boothRooms = DOC.rooms.filter((r) => r.kind === "booth");
    expect(boothRooms.length).toBe(6);
    const podProps = podRooms.flatMap((room) => byZone(room.id));
    expect(podProps.length).toBe(
      podRooms.reduce((n, r) => n + fixturesInZone(r.id).filter((p) => p.surface !== "wall").length, 0)
    );
    const objectSets = new Set<string>();
    const displayTypes = new Set<string>();
    const keyboardTypes = new Set<string>();
    const mouseTypes = new Set<string>();
    for (const room of podRooms) {
      const zone = room.id;
      const props = byZone(zone);
      expect(props.filter((p) => p.prop.surface === "ground").map((p) => p.prop.object).sort()).toEqual(
        ["chair", "desk", "plant_small"]
      );
      const accessories = props.filter((p) => p.prop.surface === "tabletop").map((p) => p.prop.object).sort();
      expect(accessories.every((o) => /^(monitor(_wide|_dual)?|all_in_one|laptop(_air)?|keyboard(_compact)?|mouse(_slim)?|mug|paper|flower_vase|pen_cup|notebook|book_stack|fruit_bowl|tablet)$/.test(o))).toBe(true);
      for (const p of props.filter((p) => p.prop.surface === "tabletop")) {
        expect(p.prop.support).toBe(`${zone}_desk`);
      }
      const n = Number(zone.slice(3));
      if (n <= 6) {
        expect(accessories.length).toBeGreaterThanOrEqual(4);
        expect(accessories.length).toBeLessThanOrEqual(6);
        objectSets.add(accessories.join(","));
      } else {
        // Compact 152×152 pod bank rooms: one desk/chair/plant and one display.
        expect(props.some((p) => p.prop.surface === "wall")).toBe(false);
        const displays = props.filter((p) => ["monitor", "monitor_wide", "monitor_dual", "all_in_one"].includes(p.prop.object));
        expect(displays.length, `${zone} display`).toBe(1);
        expect(["monitor", "monitor_wide"]).toContain(displays[0].prop.object);
        displayTypes.add(displays[0].prop.object);
        keyboardTypes.add(accessories.find((o) => o.startsWith("keyboard"))!);
        mouseTypes.add(accessories.find((o) => o.startsWith("mouse"))!);
        expect(accessories.length).toBeGreaterThanOrEqual(3);
        expect(accessories.length).toBeLessThanOrEqual(6);
        objectSets.add(accessories.join(","));
      }
    }
    expect(objectSets.size).toBeGreaterThanOrEqual(4);
    expect(displayTypes.size).toBe(2);
    expect(keyboardTypes.size).toBe(2);
    expect(mouseTypes.size).toBe(2);
    for (const room of boothRooms) {
      const props = byZone(room.id);
      expect(props.filter((p) => p.prop.surface === "ground").map((p) => p.prop.object).sort()).toEqual(
        ["chair", "desk", "plant_small"]
      );
      expect(MAP.seats.all.filter((s) => s.zone === room.id).length).toBe(1);
    }
    // Removed open workstation bays/project/huddle groups.
    expect(byZone("workstation_commons").length).toBe(0);
    expect(byZone("central_collab").length).toBe(0);
    expect(byZone("central_huddle").length).toBe(0);
    expect(FIXTURES.props.some((p) => ["desk_bank", "long_table"].includes(p.object) && p.zone !== "large1" && p.zone !== "large2")).toBe(false);
    expect(FIXTURES.props.some((p) => p.id.startsWith("bay"))).toBe(false);
  });

  test("accents are deterministic, vary by room id/bay, and only decorate", () => {
    const podAccents = Array.from({ length: 30 }, (_, i) => accentOf(`pod${i + 1}`, "chair")[0]);
    expect(podAccents.every((a): a is string => !!a)).toBe(true);
    expect(podAccents[0]).toBe("mint"); // pod1 mint carpet
    expect(podAccents[1]).toBe("coral"); // pod2 coral carpet
    expect(podAccents[0]).not.toBe(podAccents[1]);
    expect(new Set(podAccents).size).toBeGreaterThanOrEqual(3);
    // New pod-bank pods derive their chair accent from their sage/mint/blue carpet tint.
    for (let n = 7; n <= 30; n++) {
      const floor = FIXTURES.floors.find((f) => f.roomId === `pod${n}`)!;
      expect(accentOf(`pod${n}`, "chair")[0], `pod${n} accent`).toBe(
        floor.theme === "blue" ? "blue" : floor.theme
      );
    }
    for (const room of ["meeting1", "meeting2", "meeting3", "meeting4"]) {
      const accents = accentOf(room, "chair");
      expect(accents.length).toBe(4);
      expect(new Set(accents).size).toBe(1);
    }
    expect(accentOf("meeting1", "chair")[0]).not.toBe(accentOf("meeting2", "chair")[0]);
    expect(accentOf("meeting1", "chair")[0]).toBe("coral");
    expect(accentOf("meeting2", "chair")[0]).toBe("mint");
    expect(accentOf("meeting3", "chair")[0]).toBe("blue");
    expect(accentOf("meeting4", "chair")[0]).toBe("amber");
    expect(accentOf("large1", "chair")[0]).toBe("sage"); // large1 room carpet sage (no enclosed-room rug overlay)
    expect(accentOf("large2", "chair")[0]).toBe("blue");
    // Same seed always picks the same accent; accents never touch geometry/spacing.
    expect(accentOf("pod3", "chair")).toEqual(["mint"]);
    expect(accentForKey("pod3")).toBe(accentForKey("pod3"));
    expect(accentForTheme("sky")).toBe("blue");
    expect(accentForTheme("sand")).toBe("amber");
    const withoutAccents = composeStackMap(DOC, FIXTURES, IMAGES, { accents: false });
    expect(withoutAccents.accents.size).toBe(0);
    expect(withoutAccents.props.map((p) => `${p.prop.x},${p.prop.y},${p.z},${p.yaw}`)).toEqual(
      MAP.props.map((p) => `${p.prop.x},${p.prop.y},${p.z},${p.yaw}`)
    );
    // Footprints unchanged; collision SOLIDS now exclude passable seat props.
    expect(FIXTURES.solids.length).toBe(
      FIXTURES.props.filter((p) => p.surface === "ground" && p.solid).length
    );
    expect(FIXTURES.props.filter((p) => p.surface === "ground" && !p.solid).length).toBeGreaterThan(100);
  });

  test("focus booths and north/south-door pod-bank desks keep canonical facing/yaw", () => {
    const byId = new Map(FIXTURES.props.map((p) => [p.id, p]));
    for (let n = 1; n <= 6; n++) {
      const prefix = `booth${n}`;
      const desk = byId.get(`${prefix}_desk`)!;
      const chair = byId.get(`${prefix}_chair`)!;
      expect(desk.facing).toBe("north");
      expect(desk.yaw).toBeCloseTo(Math.PI, 6);
      expect(MAP.scene.get(`${prefix}_desk`)!.yaw).toBeCloseTo(Math.PI, 6);
      const tops = FIXTURES.props.filter((p) => p.support === `${prefix}_desk`);
      expect(tops.length).toBeGreaterThanOrEqual(3);
      for (const p of tops as PropFixture[]) {
        expect(p.facing, `${p.id} facing`).toBe("north");
        expect(p.yaw, `${p.id} yaw`).toBeCloseTo(Math.PI, 6);
        expect(MAP.scene.get(p.id)!.yaw, `${p.id} scene yaw`).toBeCloseTo(Math.PI, 6);
      }
      expect(chair.facing).toBe("south");
      expect(chair.yaw).toBe(0);
      expect(chair.y).toBeLessThan(desk.y);
      expect(MAP.scene.get(`${prefix}_chair`)!.yaw).toBe(0);
    }
    // Pod-bank north doors (8,14,20,26) rotate desk + accessories; other bank pods stay south yaw.
    for (const n of [8, 14, 20, 26]) {
      const prefix = `pod${n}`;
      const desk = byId.get(`${prefix}_desk`)!;
      expect(desk.facing).toBe("north");
      expect(desk.yaw).toBeCloseTo(Math.PI, 6);
      expect(byId.get(`${prefix}_chair`)!.facing).toBe("south");
      for (const p of FIXTURES.props.filter((q) => q.support === `${prefix}_desk`) as PropFixture[]) {
        expect(p.facing).toBe("north");
        expect(p.yaw).toBeCloseTo(Math.PI, 6);
      }
    }
    for (const n of [7, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 27, 28, 29, 30]) {
      const desk = byId.get(`pod${n}_desk`)!;
      expect(desk.facing).toBe("south");
      expect(desk.yaw).toBe(0);
      expect(MAP.scene.get(`pod${n}_desk`)!.yaw).toBe(0);
    }
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const room = DOC.rooms.find((r) => r.id === `pod${n}`)!;
      const desk = byId.get(`pod${n}_desk`)!;
      const chair = byId.get(`pod${n}_chair`)!;
      const plant = byId.get(`pod${n}_plant`)!;
      expect(desk.facing).toBe("south");
      expect(desk.yaw).toBe(0);
      expect(MAP.scene.get(`pod${n}_desk`)!.yaw).toBe(0);
      for (const p of FIXTURES.props.filter((q) => q.support === `pod${n}_desk`)) {
        expect(p.facing).toBe("south");
        expect(p.yaw).toBe(0);
      }
      expect(desk.x).toBe(room.x + 64);
      expect(desk.y).toBe(room.y + 54);
      expect(desk.rect.y).toBe(room.y + northFaceHeight("pod", room.northFace));
      expect(chair.x).toBe(room.x + 64);
      expect(chair.y).toBe(room.y + 87);
      expect(plant.rect.x).toBeGreaterThanOrEqual(room.x + 6);
      expect(plant.rect.x + plant.rect.w).toBeLessThanOrEqual(room.x + room.w - 6);
      expect(plant.rect.y + plant.rect.h).toBeLessThanOrEqual(room.y + room.h - 14 - 6);
    }
  });

  test("pod accents and props stay clear of door approaches and stand points", () => {
    for (const room of DOC.rooms.filter((r) => r.kind === "pod")) {
      const doors = FIXTURES.doors.filter((d) => d.roomId === room.id);
      expect(doors.length).toBe(1);
      for (const prop of byZone(room.id)) {
        if (prop.prop.surface !== "ground") continue;
        const rect = prop.prop.rect;
        for (const clearance of [doors[0].inside, doors[0].outside]) {
          const overlaps = !(
            clearance.x + clearance.w <= rect.x ||
            rect.x + rect.w <= clearance.x ||
            clearance.y + clearance.h <= rect.y ||
            rect.y + rect.h <= clearance.y
          );
          expect(overlaps, `${prop.prop.id} near pod door`).toBe(false);
        }
        for (const seat of MAP.seats.all.filter((s) => s.zone === room.id)) {
          const blocks =
            seat.standX >= rect.x &&
            seat.standX < rect.x + rect.w &&
            seat.standY >= rect.y &&
            seat.standY < rect.y + rect.h;
          expect(blocks, `${prop.prop.id} blocks ${seat.id}`).toBe(false);
        }
      }
    }
  });

  test("pod close-up render is hard-pixel and contains composed furniture", () => {
    const crop = composeRegionFrame(MAP, { x: 104, y: 228, w: 240, h: 370 }, 2);
    const audit = auditPixelBuffer(crop);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.opaque).toBe(480 * 740);
    expect(audit.distinctColors).toBeGreaterThan(40);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    // Centre of pod1 carpet is not the bare mint carpet anymore (desk/chair/plant voxels).
    expect(audit.distinctColors).toBeGreaterThan(60);
  });
});

describe("four small meeting rooms", () => {
  test("all 4 meeting rooms share the same footprint/window band but vary tabletops, plant corners and boards", () => {
    const meetings = DOC.rooms.filter((r) => r.kind === "meeting");
    expect(meetings.length).toBe(4);
    const meetingWalls = FIXTURES.props.filter((p) => p.surface === "wall" && p.zone.startsWith("meeting"));
    expect(meetingWalls.filter((p) => p.object === "whiteboard").length).toBe(4);
    expect(meetingWalls.filter((p) => p.object === "window").length).toBe(4);
    const topSets = new Set<string>();
    const plantCorners = new Set<string>();
    const boardXs = new Set<number>();
    for (const room of meetings) {
      const props = byZone(room.id);
      const ground = props.filter((p) => p.prop.surface === "ground");
      const tops = props.filter((p) => p.prop.surface === "tabletop");
      expect(ground.filter((p) => p.prop.object === "meeting_table").length).toBe(1);
      expect(ground.filter((p) => p.prop.object === "chair").length).toBe(4);
      expect(ground.filter((p) => p.prop.object === "plant_small").length).toBe(1);
      expect(tops.length).toBeGreaterThanOrEqual(2);
      expect(tops.length).toBeLessThanOrEqual(5);
      expect(tops.every((p) => p.prop.support === `${room.id}_table`)).toBe(true);
      topSets.add(tops.map((p) => p.prop.object).sort().join(","));
      const plant = ground.find((p) => p.prop.object === "plant_small")!;
      plantCorners.add(`${plant.prop.x},${plant.prop.y}`);
      boardXs.add(FIXTURES.props.find((p) => p.id === `${room.id}_whiteboard`)!.x);
      expect(room.w).toBe(300);
      expect(room.h).toBe(232);
      // byZone excludes wall fixtures; it must match the fixture scene-prop set.
      expect(props.length).toBe(
        fixturesInZone(room.id).filter((p) => p.surface !== "wall").length
      );
    }
    expect(topSets.size).toBeGreaterThanOrEqual(3);
    expect(plantCorners.size).toBeGreaterThanOrEqual(3);
    expect(boardXs.size).toBeGreaterThanOrEqual(3);
  });

  test("wall fixtures embed in the visible north 3/4 wall face and clear north door gaps", () => {
    for (const prop of FIXTURES.props.filter((p) => p.surface === "wall")) {
      const room = DOC.rooms.find((r) => r.id === prop.zone)!;
      expect(room, `${prop.id} room`).toBeDefined();
      const flushNorth = room.northFace === 0 && room.y <= 120;
      const wallTop = flushNorth ? room.y - 48 : room.y;
      const faceBottom = flushNorth ? room.y : room.y + northFaceHeight(room.kind, room.northFace);
      expect(prop.rect.y, `${prop.id} below wall top`).toBeGreaterThanOrEqual(wallTop);
      expect(prop.rect.y + prop.rect.h, `${prop.id} inside north wall face`).toBeLessThanOrEqual(
        faceBottom
      );
      expect(prop.rect.x, `${prop.id} left inside room`).toBeGreaterThanOrEqual(room.x);
      expect(prop.rect.x + prop.rect.w, `${prop.id} right inside room`).toBeLessThanOrEqual(
        room.x + room.w
      );
      if (room.door === "north") {
        const gapStart = room.x + Math.round((room.w - room.doorW) / 2);
        const gapEnd = gapStart + room.doorW;
        const overlapsDoor = prop.rect.x < gapEnd && prop.rect.x + prop.rect.w > gapStart;
        expect(overlapsDoor, `${prop.id} overlaps north door gap`).toBe(false);
      }
    }
    // Regression: meeting1's whiteboard sits on the visible north face left
    // of its north door; its window is right of the door.
    const wb = FIXTURES.props.find((p) => p.id === "meeting1_whiteboard")!;
    const win = FIXTURES.props.find((p) => p.id === "meeting1_window")!;
    expect(wb.y).toBe(684);
    expect(wb.rect.x + wb.rect.w).toBeLessThanOrEqual(494); // north door gap starts here
    expect(wb.rect.y + wb.rect.h).toBeLessThanOrEqual(704);
    expect(win.y).toBe(684);
    expect(win.rect.x).toBeGreaterThanOrEqual(566); // north door gap ends here
    expect(FIXTURES.props.filter((p) => p.surface === "wall" && p.object === "window").length).toBe(8);
  });

  test("chairs face the compact meeting table with auto-sit yaw parity", () => {
    for (const room of DOC.rooms.filter((r) => r.kind === "meeting")) {
      const zoneFixtures = fixturesInZone(room.id);
      const table = zoneFixtures.find((p) => p.object === "meeting_table")!;
      const chairs = zoneFixtures.filter((p) => p.object === "chair");
      expect(chairs.length).toBe(4);
      for (const chair of chairs) {
        const seat = MAP.seats.all.find((s) => s.objectId === chair.id)!;
        expect(seat).toBeDefined();
        expect(Math.abs(Math.atan2(Math.sin(seat.yaw - facingYaw(seat.facing)), Math.cos(seat.yaw - facingYaw(seat.facing))))).toBeLessThan(0.02);
        const northSide = chair.y < table.y;
        expect(seat.facing).toBe(northSide ? "south" : "north");
        expect(Math.abs(seat.yaw) < 0.01 || Math.abs(Math.abs(seat.yaw) - Math.PI) < 0.01).toBe(true);
      }
    }
  });

  test("deterministic accented meeting furniture keeps doors and stand spots clear", () => {
    const accents = ["meeting1", "meeting2", "meeting3", "meeting4"].map(
      (zone) => accentOf(zone, "chair")[0]
    );
    expect(new Set(accents).size).toBe(4);
    for (const room of DOC.rooms.filter((r) => r.kind === "meeting")) {
      const door = FIXTURES.doors.find((d) => d.roomId === room.id)!;
      expect(door).toBeDefined();
      for (const prop of byZone(room.id)) {
        const rect = prop.prop.rect;
        const overlapsDoor = !(
          door.inside.x + door.inside.w <= rect.x ||
          rect.x + rect.w <= door.inside.x ||
          door.inside.y + door.inside.h <= rect.y ||
          rect.y + rect.h <= door.inside.y
        );
        expect(overlapsDoor, `${prop.prop.id} inside meeting door approach`).toBe(false);
      }
    }
    // Meeting crop: hard-pixel, under colour cap.
    const crop = composeRegionFrame(MAP, { x: 358, y: 636, w: 330, h: 282 }, 2);
    const audit = auditPixelBuffer(crop);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBeGreaterThan(40);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
  });
});

describe("two large rooms", () => {
  test("training layout: 320px table, 10 chairs, screen backdrop, plants, +1 tabletop", () => {
    for (const room of DOC.rooms.filter((r) => r.kind === "large")) {
      const props = byZone(room.id);
      expect(props.length).toBe(fixturesInZone(room.id).filter((p) => p.surface !== "wall").length);
      expect(props.filter((p) => p.prop.object === "chair").length).toBe(METRICS.seats.byZone[room.id]);
      expect(props.filter((p) => p.prop.object === "plant_large").length).toBeGreaterThanOrEqual(2);
      expect(props.filter((p) => p.prop.object === "long_table").length).toBe(1);
      const table = props.find((p) => p.prop.object === "long_table")!;
      expect(table.prop.w).toBe(320);
      expect(table.prop.h).toBe(56);
      const tops = props.filter((p) => p.prop.surface === "tabletop");
      expect(tops.length).toBeGreaterThanOrEqual(4);
      for (const top of tops) expect(top.z).toBe(tabletopZ(table.volume));
    }
    expect(
      FIXTURES.props.filter((p) => p.surface === "wall" && p.object === "presentation_screen").length
    ).toBe(2);
  });

  test("chairs face the long table and room accents differ deterministically", () => {
    for (const room of DOC.rooms.filter((r) => r.kind === "large")) {
      const zoneFixtures = fixturesInZone(room.id);
      const table = zoneFixtures.find((p) => p.object === "long_table")!;
      for (const chair of zoneFixtures.filter((p) => p.object === "chair")) {
        const seat = MAP.seats.all.find((s) => s.objectId === chair.id)!;
        expect(seat.facing).toBe(chair.y < table.y ? "south" : "north");
      }
      expect(new Set(byZone(room.id).filter((p) => p.prop.object === "chair").map((p) => p.accent)).size).toBe(1);
    }
    expect(accentOf("large1", "chair")[0]).toBe("sage");
    expect(accentOf("large2", "chair")[0]).toBe("blue");
    expect(accentOf("large1", "chair")[0]).not.toBe(accentOf("large2", "chair")[0]);
    const crop = composeRegionFrame(MAP, { x: 375, y: 104, w: 610, h: 388 }, 2);
    const audit = auditPixelBuffer(crop);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBeGreaterThan(40);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
  });
});

describe("hall, lobby, north commons, ready rim and connecting door", () => {
  test("bottom lounges and North Commons compose their complete lot furniture over rugs", () => {
    for (const zone of ["west_lounge", "south_lounge"]) {
      const lounge = byZone(zone);
      expect(lounge.length).toBe(fixturesInZone(zone).length);
      for (const object of ["sofa", "armchair", "coffee_table", "floor_lamp", "plant_large"]) {
        expect(lounge.some((p) => p.prop.object === object), `${zone} has ${object}`).toBe(true);
      }
      expect(lounge.filter((p) => p.prop.object === "armchair")).toHaveLength(2);
      expect(lounge.filter((p) => p.prop.object === "plant_large")).toHaveLength(3);
      expect(lounge.some((p) => p.prop.object === "reception_desk")).toBe(false);
      expect(MAP.seats.all.filter((s) => s.zone === zone).length).toBe(4);
      expect(MAP.seats.all.filter((s) => s.zone === zone).length).toBe(METRICS.seats.byZone[zone]);
    }
    const commons = byZone("north_commons");
    expect(commons.length).toBe(fixturesInZone("north_commons").filter((p) => p.surface !== "wall").length);
    for (const object of ["sofa", "armchair", "bistro_table", "bookshelf", "floor_lamp", "ficus_tree", "plant_small", "sleeping_cat"]) {
      expect(commons.some((p) => p.prop.object === object), `commons has ${object}`).toBe(true);
    }
    expect(commons.filter((p) => p.prop.surface === "ground").length).toBe(9);
    expect(commons.filter((p) => p.prop.object === "armchair")).toHaveLength(2);
    const commonsSofa = commons.find((p) => p.prop.id === "north_commons_sofa")!;
    expect(commonsSofa.prop.x).toBe(1240);
    expect(commonsSofa.prop.y).toBe(214);
    expect(MAP.accents.get("north_commons_sofa")).toBe("amber");
    expect(MAP.accents.get("north_commons_armchair_coral")).toBe("coral");
    expect(MAP.accents.get("north_commons_armchair_sage")).toBe("sage");
    expect(MAP.seats.all.filter((s) => s.zone === "north_commons").length).toBe(METRICS.seats.byZone.north_commons);
    expect(MAP.seats.all.filter((s) => s.zone === "north_commons").length).toBe(4);
    // exactly one sleeping cat in the composed map, on the open east side of North Commons rug
    const cats = MAP.props.filter((p) => p.prop.object === "sleeping_cat");
    expect(cats).toHaveLength(1);
    expect(cats[0].prop.zone).toBe("north_commons");
    expect(cats[0].prop.x).toBeGreaterThan(1320);
    expect(FIXTURES.floors.some((f) => f.id === "west_lounge_rug")).toBe(true);
    expect(FIXTURES.floors.find((f) => f.id === "north_commons_rug")?.theme).toBe("coral");
    expect(FIXTURES.floors.some((f) => f.id === "coffee_lounge_rug")).toBe(true);
  });

  test("wayfinding decals are removed (zero floor arrows/markers); connecting-door threshold cue stays palette-locked", () => {
    const connecting = FIXTURES.doors.filter((d) => d.connecting);
    expect(connecting.length).toBe(1);
    expect(connecting[0].id).toBe("coffee.west");
    expect(connecting[0].width).toBe(112);
    expect(connecting[0].navCrossingCells).toBeGreaterThanOrEqual(3);
    // Zero floor arrows, warning markers, or decals anywhere on the floor.
    expect(WAYFINDING_DECALS).toHaveLength(0);

    // Compare composed backdrop against the plain base backdrop: the only
    // differences must lie inside the cue mat/jamb/ticks or decal 32×32 cells.
    const base = createPixelBuffer(DOC.size.w, DOC.size.h, 0);
    paintStackBackdrop(base, DOC, FIXTURES, IMAGES, { background: "paperShade" });
    const cue = connectingDoorCue(connecting[0]);
    const allowed = new Set<number>();
    const markRect = (x: number, y: number, w: number, h: number) => {
      for (let yy = Math.floor(y); yy < Math.ceil(y + h); yy++) {
        for (let xx = Math.floor(x); xx < Math.ceil(x + w); xx++) {
          if (xx >= 0 && yy >= 0 && xx < DOC.size.w && yy < DOC.size.h) {
            allowed.add(yy * DOC.size.w + xx);
          }
        }
      }
    };
    markRect(cue.mat.x - 4, cue.mat.y - 1, cue.mat.w + 8, cue.mat.h + 2);
    for (const j of cue.jambs) markRect(j.x, j.y, j.w, j.h);
    for (const decal of WAYFINDING_DECALS) {
      markRect(decal.x - 16, decal.y - 16, 32, 32);
    }
    let changed = 0;
    for (let i = 0; i < base.data.length; i++) {
      if (base.data[i] !== MAP.backdrop.data[i]) {
        changed++;
        expect(allowed.has(i), `unexpected backdrop diff at index ${i}`).toBe(true);
      }
    }
    expect(changed).toBeGreaterThan(300);
    // Cue mat uses amber/brass/coral/ink palette tokens on the floor.
    const cueTokens = ["ink", "brass", "brassHi", "amber", "coralFront"] as const;
    const cuePacked = new Set(cueTokens.map((token) => packToken(token)));
    expect(cuePacked.size).toBe(cueTokens.length);
    for (const token of cueTokens) expect(STACK_PALETTE[token]).toBeDefined();
    // Every changed cue-mat row sits on the floor, outside wall/prop rects, and
    // draws from the listed palette tokens (no stray colour drift).
    const used = new Set<number>();
    for (let y = cue.mat.y; y < cue.mat.y + cue.mat.h; y++) {
      for (let x = cue.mat.x; x < cue.mat.x + cue.mat.w; x++) {
        const idx = y * MAP.backdrop.width + x;
        if (MAP.backdrop.data[idx] !== base.data[idx] && MAP.backdrop.data[idx] !== 0) {
          used.add(MAP.backdrop.data[idx]!);
        }
      }
    }
    expect(used.size).toBeGreaterThan(0);
    for (const px of used) expect(cuePacked.has(px as (typeof cuePacked extends Set<infer T> ? T : never))).toBe(true);
    const cx = Math.round(cue.mat.x + cue.mat.w / 2);
    const cy = Math.round(cue.mat.y + 20);
    expect(getPixel(MAP.backdrop, cx, cy)).not.toBe(0);
    // Cue/décor is non-colliding: the 112px gap still has nav crossing + clear approaches.
    for (const prop of MAP.props) {
      if (prop.prop.surface !== "ground") continue;
      for (const clearance of [connecting[0].inside, connecting[0].outside]) {
        const r = prop.prop.rect;
        const overlaps = !(
          clearance.x + clearance.w <= r.x ||
          r.x + r.w <= clearance.x ||
          clearance.y + clearance.h <= r.y ||
          r.y + r.h <= clearance.y
        );
        expect(overlaps, `${prop.prop.id} blocks coffee door clearance`).toBe(false);
      }
    }
    // Wayfinding decals stay outside furniture solids and door approaches (except threshold arch).
    for (const decal of WAYFINDING_DECALS) {
      if (decal.id === "door_arch") continue;
      const box = { x: decal.x - 16, y: decal.y - 16, w: 32, h: 32 };
      for (const solid of FIXTURES.solids) {
        const overlaps = !(
          box.x + box.w <= solid.x ||
          solid.x + solid.w <= box.x ||
          box.y + box.h <= solid.y ||
          solid.y + solid.h <= box.y
        );
        expect(overlaps, `${decal.id} overlaps solid ${solid.propId}`).toBe(false);
      }
    }
  });

  test("outer rim/outer frame bay is matte + walls enclosed entirely inside the frame", () => {
    // Margins use the paperShade token; frame starts at the derived inner bounds.
    expect(getPixel(FRAME, 0, 0)).toBe(packToken("paperShade"));
    expect(getPixel(FRAME, 3199, 1799)).toBe(packToken("paperShade"));
    // Inner frame top wall band from the backdrop is lavender wall tokens, not matte.
    expect(getPixel(FRAME, 1600, 100)).not.toBe(packToken("paperShade"));
    expect(getPixel(FRAME, 1600, 100)).not.toBe(0);
  });
});

describe("widened café wing, varied casual clusters and single connecting door", () => {
  test("café programme: true L-shaped bar + 6 stools, 2 communal tables, 3 east round tables, lounges and booth", () => {
    const coffeeProps = byZone("coffee");
    expect(DOC.rooms.find((r) => r.id === "coffee")!.w).toBe(800);
    expect(coffeeProps.length).toBe(fixturesInZone("coffee").filter((p) => p.surface !== "wall").length);
    const count = (object: string) =>
      coffeeProps.filter((p) => p.prop.surface === "ground" && p.prop.object === object).length;
    expect(count("counter_bar")).toBe(1);
    expect(count("bar_return")).toBe(1);
    expect(count("bar_stool")).toBe(6);
    expect(count("communal_table")).toBe(2);
    expect(count("communal_bench")).toBe(4);
    expect(count("bistro_table")).toBe(4); // 3 east round tables + 1 NW square round coffee table
    expect(count("chair")).toBe(6);
    expect(count("coffee_table")).toBe(2);
    expect(count("side_table")).toBe(2); // SW reading nook + private booth
    expect(count("sofa")).toBe(6); // NW + NE(2) + private booth + SE(2)
    expect(count("armchair")).toBe(5); // NW(1) + SW(2) + SE(2)
    expect(count("bookshelf")).toBe(4); // 2 pantry backbar + 1 SW west-wall + 1 SE south-wall
    expect(count("floor_lamp")).toBe(1);
    expect(count("coffee_cart")).toBe(0);
    expect(count("menu_easel")).toBe(0);
    expect(count("topiary_tree")).toBe(3); // NE corner + SW trio + SE corner
    expect(count("ficus_tree")).toBe(3); // NE lounge ficus + NW corner + SW corner
    expect(count("sleeping_cat")).toBe(0); // cat moved to North Commons only
    expect(count("plant_large")).toBe(8); // 4 communal ends + 1 SE lounge west + 3 east-wall tall pots
    expect(count("plant_small")).toBe(3); // private booth + SW trio small + east-wall small
    expect(count("low_coffee_station")).toBe(1);
    expect(count("retro_fridge")).toBe(1);
    expect(count("vending_machine")).toBe(1);
    expect(count("cafe_table")).toBe(0);
    expect(count("stool")).toBe(0);
    expect(count("laptop")).toBe(0);
    expect(count("desk")).toBe(0);
    const tops = (object: string) => coffeeProps.filter((p) => p.prop.surface === "tabletop" && p.prop.object === object).length;
    expect(tops("coffee_machine")).toBe(1);
    expect(tops("pastry_case")).toBe(2);
    expect(tops("cash_register")).toBe(1);
    expect(coffeeProps.filter((p) => p.prop.surface === "wall")).toHaveLength(0);
    const cafeWalls = FIXTURES.props.filter((p) => p.zone === "coffee" && p.surface === "wall");
    expect(cafeWalls.filter((p) => p.object === "menu_board").length).toBe(3);
    expect(cafeWalls.filter((p) => p.object === "window").length).toBe(4);

    const coffeeSeats = MAP.seats.all.filter((s) => s.zone === "coffee");
    expect(coffeeSeats.filter((s) => s.category === "stool").length).toBe(6);
    expect(coffeeSeats.filter((s) => s.category === "chair").length).toBe(6);
    expect(coffeeSeats.filter((s) => s.category === "sofa").length).toBe(12);
    expect(coffeeSeats.filter((s) => s.category === "armchair").length).toBe(5);
    expect(coffeeSeats.filter((s) => s.category === "bench").length).toBe(16);
    expect(coffeeSeats.length).toBe(45);
    expect(coffeeSeats.length).toBe(METRICS.seats.cafe);
    expect(new Set(coffeeSeats.map((s) => s.id)).size).toBe(coffeeSeats.length);
    for (const seat of coffeeSeats) {
      expect(seat.label.length).toBeGreaterThan(0);
      expect(MAP.seats.byId.get(seat.id)).toBe(seat);
    }
    expect(coffeeProps.some((p) => p.prop.id.startsWith("coffee_bistro_"))).toBe(false);
    expect(coffeeProps.some((p) => p.prop.object === "bench_planter")).toBe(false);
    expect(coffeeProps.some((p) => p.prop.object === "cafe_table")).toBe(false);
  });

  test("coffee non-seat ground props are collidable, seats passable, tabletop items sit +1", () => {
    const coffeeFixtures = fixturesInZone("coffee");
    const solidIds = new Set(FIXTURES.solids.map((s) => s.propId));
    let passableSeats = 0;
    for (const prop of coffeeFixtures.filter((p) => p.surface === "ground")) {
      if (prop.solid) {
        expect(solidIds.has(prop.id), `${prop.id} has SOLID`).toBe(true);
      } else {
        expect(solidIds.has(prop.id), `${prop.id} seat must not collide`).toBe(false);
        expect(["chair", "sofa", "armchair", "bar_stool", "communal_bench"]).toContain(prop.object);
        passableSeats++;
      }
    }
    expect(passableSeats).toBeGreaterThan(20);
    const composed = new Map(byZone("coffee").map((p) => [p.prop.id, p]));
    const supports = new Map(coffeeFixtures.map((p) => [p.id, p]));
    for (const cp of byZone("coffee").filter((p) => p.prop.surface === "tabletop")) {
      expect(cp.z).toBeGreaterThanOrEqual(14);
      const support = supports.get(cp.prop.support!);
      expect(support).toBeDefined();
      const supportCp = composed.get(support!.id)!;
      expect(cp.z).toBe(tabletopZ(supportCp.volume));
      expect(cp.prop.lift).toBe(1);
    }
    for (const fp of coffeeFixtures.filter((p) => p.surface === "tabletop")) {
      const support = supports.get(fp.support!)!;
      expect(["counter_bar", "bar_return", "communal_table", "bistro_table", "coffee_table", "side_table"].includes(support.object), `${fp.id} café support`).toBe(true);
      if (fp.object === "coffee_machine" || fp.object === "cup_stack") {
        expect(support.object, fp.id).toBe("counter_bar");
      }
      if (fp.object === "pastry_case") {
        expect(support.object, fp.id).toBe("bar_return");
        // Nothing sticks out past the return outline.
        expect(fp.rect.x).toBeGreaterThanOrEqual(support.rect.x);
        expect(fp.rect.x + fp.rect.w).toBeLessThanOrEqual(support.rect.x + support.rect.w);
        expect(fp.rect.y).toBeGreaterThanOrEqual(support.rect.y);
        expect(fp.rect.y + fp.rect.h).toBeLessThanOrEqual(support.rect.y + support.rect.h);
      }
      if (fp.object === "cash_register") {
        expect(support.object).toBe("bar_return");
        expect(fp.rect.x).toBeGreaterThanOrEqual(support.rect.x);
        expect(fp.rect.x + fp.rect.w).toBeLessThanOrEqual(support.rect.x + support.rect.w);
        expect(fp.rect.y).toBeGreaterThanOrEqual(support.rect.y);
        expect(fp.rect.y + fp.rect.h).toBeLessThanOrEqual(support.rect.y + support.rect.h);
      }
    }
  });

  test("café seats face their counter, left/right round-table chairs, communal benches and lounges with canonical yaw", () => {
    const seatByObject = new Map<string, SeatFixture[]>();
    for (const seat of MAP.seats.all) {
      const arr = seatByObject.get(seat.objectId) ?? [];
      arr.push(seat);
      seatByObject.set(seat.objectId, arr);
    }
    const coffeeFixtures = fixturesInZone("coffee");
    const counter = coffeeFixtures.find((p) => p.object === "counter_bar")!;
    const returnLeg = coffeeFixtures.find((p) => p.object === "bar_return")!;
    const stools = coffeeFixtures.filter((p) => p.object === "bar_stool");
    for (const stool of stools.filter((p) => p.id !== "coffee_stool_6")) {
      for (const seat of seatByObject.get(stool.id) ?? []) {
        expect(seat.facing).toBe("north");
        expect(seat.yaw).toBeCloseTo(Math.PI, 5);
        expect(stool.y).toBeGreaterThan(counter.y);
      }
    }
    const westStool = stools.find((p) => p.id === "coffee_stool_6")!;
    expect(westStool.y).toBe(306);
    expect(westStool.rect.x + westStool.rect.w + 6).toBe(returnLeg.rect.x);
    const westSeat = seatByObject.get(westStool.id)![0];
    expect(westSeat.facing).toBe("east");
    expect(westSeat.yaw).toBeCloseTo(facingYaw("east"), 5);

    // Three east round café tables each have two opposing chairs LEFT/RIGHT with a 6px table gap.
    const roundTables = coffeeFixtures.filter((p) => p.id.startsWith("coffee_east_round_") && p.object === "bistro_table");
    expect(roundTables.length).toBe(3);
    const caféChairs = coffeeFixtures.filter((p) => p.object === "chair");
    expect(caféChairs.length).toBe(6);
    for (const table of roundTables) {
      const around = caféChairs.filter((c) => Math.abs(c.y - table.y) < 1 && Math.abs(c.x - table.x) === 52);
      expect(around.length, `${table.id} chairs`).toBe(2);
      for (const chair of around) {
        const seats = seatByObject.get(chair.id)!;
        expect(seats.length).toBe(1);
        const facing = chair.x < table.x ? "east" : "west";
        expect(seats[0].facing).toBe(facing);
        expect(seats[0].yaw).toBeCloseTo(facingYaw(facing), 5);
        const gap = chair.x < table.x
          ? table.rect.x - (chair.rect.x + chair.rect.w)
          : chair.rect.x - (table.rect.x + table.rect.w);
        expect(gap, `${chair.id} table gap`).toBe(6);
      }
    }
    // Four communal benches: 4 seats each facing the table they flank.
    for (const [benchId, facing] of ([
      ["coffee_communal_n_bench_n", "south"], ["coffee_communal_n_bench_s", "north"],
      ["coffee_communal_s_bench_n", "south"], ["coffee_communal_s_bench_s", "north"],
    ] as Array<[string, "south" | "north"]>)) {
      const bench = coffeeFixtures.find((p) => p.id === benchId)!;
      expect(bench.facing).toBe(facing);
      const seats = seatByObject.get(bench.id)!;
      expect(seats.length).toBe(4);
      for (const seat of seats) {
        expect(seat.category).toBe("bench");
        expect(seat.label).toBe("the communal bench");
        expect(seat.facing).toBe(facing);
        expect(seat.yaw).toBeCloseTo(facingYaw(facing), 5);
      }
    }
    // Café sofas honour declared facing; NE pair sandwiches the low table.
    for (const sofa of coffeeFixtures.filter((p) => p.object === "sofa")) {
      const seats = seatByObject.get(sofa.id)!;
      expect(seats.length).toBe(2);
      const expected: "north" | "south" = sofa.facing === "north" ? "north" : "south";
      for (const seat of seats) expect(seat.facing).toBe(expected);
    }
    const neN = coffeeFixtures.find((p) => p.id === "coffee_ne_lounge_sofa_n")!;
    const neS = coffeeFixtures.find((p) => p.id === "coffee_ne_lounge_sofa_s")!;
    const neTable = coffeeFixtures.find((p) => p.id === "coffee_ne_lounge_table")!;
    expect(neN.y).toBeLessThan(neTable.y);
    expect(neS.y).toBeGreaterThan(neTable.y);
    expect(seatByObject.get(neN.id)!.map((x) => x.facing)).toEqual(["south", "south"]);
    expect(seatByObject.get(neS.id)!.map((x) => x.facing)).toEqual(["north", "north"]);
    // Café armchairs honour declared cardinal facing (SE/NW face north; SW nook faces east/west).
    for (const arm of coffeeFixtures.filter((p) => p.object === "armchair")) {
      expect(seatByObject.get(arm.id)![0].facing).toBe(arm.facing);
    }
    // Pixel-level orientation regression: east-facing seats put their tall backrest on the WEST
    // side (dx < 0 at topmost dy) so the seat opens east toward the table, and west-facing seats
    // put their tall backrest on the EAST side (dx > 0 at topmost dy) so the seat opens west.
    const topMeanDx = (vol: typeof KIT.chair.volume, yaw: number): number => {
      const sprite = cacheFor(vol).get(yaw);
      let sum = 0;
      let count = 0;
      for (let i = 0; i < sprite.runCount; i++) {
        const dy = sprite.runs[i * 3];
        if (dy > sprite.minDy + 3) continue;
        const dx = sprite.runs[i * 3 + 1];
        const len = sprite.runs[i * 3 + 2];
        for (let k = 0; k < len; k++) {
          sum += dx + k;
          count++;
        }
      }
      return sum / count;
    };
    for (const vol of [KIT.chair.volume, KIT.armchair.volume]) {
      expect(topMeanDx(vol, facingYaw("east"))).toBeLessThan(0);
      expect(topMeanDx(vol, facingYaw("west"))).toBeGreaterThan(0);
    }
    expect(MAP.accents.get("coffee_nw_sofa")).toBe("amber");
    expect(MAP.accents.get("coffee_nw_armchair")).toBe("sage");
    expect(MAP.accents.get("coffee_sw_nook_armchair_w")).toBe("coral");
    expect(MAP.accents.get("coffee_sw_nook_armchair_e")).toBe("sage");
    // Private booth sofa faces south into the room.
    const boothSofa = coffeeFixtures.find((p) => p.id === "coffee_private_booth_sofa")!;
    expect(seatByObject.get(boothSofa.id)!.map((x) => x.facing)).toEqual(["south", "south"]);
    // Bench cushion, bar stool and café chair accents vary deterministically.
    const benchAccents = stools.map((s) => MAP.accents.get(s.id));
    expect(benchAccents.filter((a) => a === "coral" || a === "amber" || a === "sage" || a === "cream" || a === "blue").length).toBe(6);
    expect(new Set(stools.map((s) => MAP.accents.get(s.id))).size).toBeGreaterThanOrEqual(4);
    expect(new Set(caféChairs.map((c) => MAP.accents.get(c.id))).size).toBeGreaterThanOrEqual(3);
    expect(MAP.accents.get("coffee_communal_n_bench_n")).toBe("sage");
    expect(MAP.accents.get("coffee_communal_n_bench_s")).toBe("amber");
    expect(MAP.accents.get("coffee_communal_s_bench_n")).toBe("coral");
    expect(MAP.accents.get("coffee_communal_s_bench_s")).toBe("cream");
  });

  test("navigation crosses the widened single connecting door both ways to every café seat", () => {
    const walls = deriveCollision(DOC);
    const nav = new Nav(walls, DOC.size.w, DOC.size.h);
    const spawnStart = FIXTURES.starts.find((s) => s.id === "office_spawn")!;
    const coffeeSeats = MAP.seats.all.filter((s) => s.zone === "coffee");
    const door = FIXTURES.doors.find((d) => d.connecting)!;
    const gap = door.gap;
    let crossedWays = 0;
    for (const seat of coffeeSeats) {
      const pathToSeat = nav.findPath(walls, spawnStart.x, spawnStart.y, seat.standX, seat.standY);
      expect(pathToSeat, `office spawn -> ${seat.id}`).not.toBeNull();
      const pathBack = nav.findPath(walls, seat.standX, seat.standY, spawnStart.x, spawnStart.y);
      expect(pathBack, `${seat.id} -> office spawn`).not.toBeNull();
      const nearGap = pathToSeat!.some(
        (p) => p.x >= gap.x0 - 20 && p.x <= gap.x1 + 20 && p.y >= gap.y0 && p.y <= gap.y1
      );
      expect(nearGap, `office -> ${seat.id} crosses allowing gap`).toBe(true);
      const nearGapBack = pathBack!.some(
        (p) => p.x >= gap.x0 - 20 && p.x <= gap.x1 + 20 && p.y >= gap.y0 && p.y <= gap.y1
      );
      expect(nearGapBack, `${seat.id} -> office crosses allowing gap`).toBe(true);
      crossedWays++;
    }
    expect(door.gap.x0).toBe(2273);
    expect(door.gap.x1).toBe(2280);
    expect(crossedWays).toBe(coffeeSeats.length);
    expect(FIXTURES.routesSummary.total).toBe(FIXTURES.seats.length);
    expect(FIXTURES.routesSummary.reachableFromAllStarts).toBe(FIXTURES.seats.length);
    expect(FIXTURES.routesSummary.failed.length).toBe(0);
  });

  test("café v3 review crops at 2×/3× are hard-pixel and within colour gate", () => {
    for (const [rect, scale] of [
      [{ x: 2300, y: 125, w: 750, h: 345 }, 3],
      [{ x: 2300, y: 390, w: 760, h: 320 }, 2],
      [{ x: 2270, y: 1020, w: 800, h: 300 }, 2],
      [{ x: 2260, y: 1320, w: 820, h: 360 }, 2],
    ] as const) {
      const crop = composeRegionFrame(MAP, rect, scale);
      const audit = auditPixelBuffer(crop);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.transparent).toBe(0);
      expect(audit.distinctColors).toBeGreaterThan(30);
      expect(audit.distinctColors).toBeLessThanOrEqual(256);
    }
  });
});

describe("layout v3 — non-overlapping rugs, aligned office/common zones, corridor micro-zones", () => {
  const pointInRect = (x: number, y: number, r: { x: number; y: number; w: number; h: number }) =>
    x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
  const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  test("8 calm open-floor rugs, zero rug-on-rug overlaps, layer 2 only", () => {
    const rugs = FIXTURES.floors.filter((f) => f.kind === "rug");
    expect(rugs.length).toBe(8);
    const ids = [
      "north_commons_rug", "west_lounge_rug", "south_lounge_rug",
      "coffee_booth_rug", "coffee_nook_rug",
      "coffee_bistro_w_rug", "coffee_bistro_e_rug", "coffee_lounge_rug",
    ];
    expect(rugs.map((r) => r.id).sort()).toEqual([...ids].sort());
    for (const rug of rugs) {
      expect(rug.layer).toBe(2);
      expect(["mint", "blue", "sand", "coral"]).toContain(rug.theme);
      for (const other of rugs) {
        if (other.id === rug.id) continue;
        expect(overlaps(rug.rect, other.rect), `${rug.id} overlaps ${other.id}`).toBe(false);
      }
      expect(FIXTURES.props.some((p) => p.id === rug.id)).toBe(false);
      expect(FIXTURES.solids.some((s) => s.propId === rug.id)).toBe(false);
    }
    // The old central-collab / huddle / engineering / product rugs are gone.
    for (const removed of ["central_collab_rug", "central_huddle_rug", "engineering_rug", "product_design_rug"]) {
      expect(FIXTURES.floors.some((f) => f.id === removed), `${removed} removed`).toBe(false);
    }
  });

  test("ground props never visually or collisionally straddle a rug border, and shared/café sprites clear outer walls and bench trees", () => {
    const rugs = FIXTURES.floors.filter((f) => f.kind === "rug");
    for (const p of FIXTURES.props.filter((p) => p.surface === "ground")) {
      for (const rug of rugs) {
        if (!overlaps(p.rect, rug.rect)) continue;
        const margins = [
          p.rect.x - rug.rect.x, p.rect.y - rug.rect.y,
          rug.rect.x + rug.rect.w - (p.rect.x + p.rect.w),
          rug.rect.y + rug.rect.h - (p.rect.y + p.rect.h),
        ];
        expect(Math.min(...margins), `${p.id} footprint on ${rug.id}`).toBeGreaterThanOrEqual(16);
      }
    }
    // Rendered 3/4 sprite visual bounding box check: zero straddling and >= 12px inner visual margin on every rug.
    for (const cp of MAP.props) {
      if (cp.prop.surface !== "ground") continue;
      const sprite = cacheFor(cp.volume).get(cp.yaw);
      const bx0 = cp.prop.x + sprite.minDx;
      const bx1 = cp.prop.x + sprite.maxDx;
      const by0 = cp.prop.y + sprite.minDy;
      const by1 = cp.prop.y + sprite.maxDy;
      for (const rug of rugs) {
        const rx0 = rug.rect.x, ry0 = rug.rect.y, rx1 = rug.rect.x + rug.rect.w, ry1 = rug.rect.y + rug.rect.h;
        const visualOverlap = bx1 >= rx0 && bx0 <= rx1 && by1 >= ry0 && by0 <= ry1;
        if (!visualOverlap) continue;
        const mL = bx0 - rx0, mR = rx1 - bx1, mT = by0 - ry0, mB = ry1 - by1;
        expect(Math.min(mL, mR, mT, mB), `${cp.prop.id} visual bbox inside ${rug.id}`).toBeGreaterThanOrEqual(12);
      }
      // Shared & café sprites stay strictly inside outer perimeter walls (x=127..3073, y=127..1673).
      // Appliances tucked flush against the shared outer north wall keep their
      // solid footprints inside the floor (y >= 127) while tall sprites overlap
      // up onto the outer north wall face (y >= 72).
      const wallHuggingNorth = new Set([
        "coffee_backbar_w",
        "coffee_backbar_e",
        "coffee_low_station",
        "coffee_fridge",
        "coffee_vending",
      ]);
      if (
        cp.prop.zone === "coffee" ||
        cp.prop.zone === "north_commons" ||
        cp.prop.zone === "nw_alcove" ||
        cp.prop.zone === "west_spine" ||
        cp.prop.zone.startsWith("bench_") ||
        cp.prop.zone === "booth_door_plants"
      ) {
        expect(bx0, `${cp.prop.id} clears west outer wall`).toBeGreaterThanOrEqual(127);
        expect(bx1, `${cp.prop.id} clears east outer wall`).toBeLessThanOrEqual(3073);
        if (wallHuggingNorth.has(cp.prop.id)) {
          expect(cp.prop.rect.y, `${cp.prop.id} footprint clears north outer wall`).toBeGreaterThanOrEqual(127);
          expect(by0, `${cp.prop.id} sprite stays inside outer north wall face`).toBeGreaterThanOrEqual(72);
        } else {
          expect(by0, `${cp.prop.id} clears north outer wall`).toBeGreaterThanOrEqual(127);
        }
        expect(by1, `${cp.prop.id} clears south outer wall`).toBeLessThanOrEqual(1673);
        if (cp.prop.zone === "coffee") {
          expect(bx0, `${cp.prop.id} clears café divider wall`).toBeGreaterThanOrEqual(2287);
        }
      }
    }
    // Every standalone bench has a visible visual gap below its backing tree/bush.
    for (const bench of MAP.props.filter((p) => p.prop.object === "garden_bench")) {
      const tree = MAP.props.find((p) => p.prop.id === bench.prop.id.replace("garden_bench_", "bench_tree_"))!;
      expect(tree, `${bench.prop.id} backing tree`).toBeDefined();
      const bs = cacheFor(bench.volume).get(bench.yaw);
      const ts = cacheFor(tree.volume).get(tree.yaw);
      expect((bench.prop.y + bs.minDy) - (tree.prop.y + ts.maxDy), `${bench.prop.id} visual tree gap`).toBeGreaterThanOrEqual(6);
    }
  });

  test("office centres: full lounges, pod banks, booths, tree-benches and high tables compose correctly", () => {
    expect(FIXTURES.solids.length).toBe(METRICS.props.groundSolids);
    expect(FIXTURES.props.filter((p) => p.surface === "ground" && p.solid).length).toBe(
      FIXTURES.solids.length
    );
    expect(FIXTURES.props.filter((p) => p.surface === "ground" && !p.solid).length).toBeGreaterThan(100);
    expect(FIXTURES.props.filter((p) => p.surface === "tabletop").length).toBe(METRICS.props.bySurface.tabletop);
    expect(FIXTURES.props.filter((p) => p.surface === "wall").length).toBe(METRICS.props.wall);
    const seatZone = (zone: string) => MAP.seats.all.filter((s) => s.zone === zone);
    expect(seatZone("north_commons").length).toBe(METRICS.seats.byZone.north_commons);
    expect(seatZone("office_high_tables").length).toBe(METRICS.seats.byZone.office_high_tables);
    expect(seatZone("bench_planter_relocated").length).toBe(METRICS.seats.byZone.bench_planter_relocated);
    expect(seatZone("office_high_tables").length).toBe(6);
    expect(seatZone("bench_planter_relocated").length).toBe(8);
    expect(seatZone("south_lounge").length).toBe(METRICS.seats.byZone.south_lounge);
    expect(seatZone("west_lounge").length).toBe(METRICS.seats.byZone.west_lounge);
    expect(seatZone("west_lounge").length).toBe(4);
    expect(seatZone("south_lounge").length).toBe(4);
    expect(seatZone("north_commons").length).toBe(4);
    for (let n = 1; n <= 30; n++) {
      expect(seatZone(`pod${n}`).length).toBe(1);
      expect(byZone(`pod${n}`).filter((p) => p.prop.surface === "ground").length).toBe(3);
    }
    for (let n = 1; n <= 6; n++) {
      expect(seatZone(`booth${n}`).length).toBe(1);
      expect(byZone(`booth${n}`).filter((p) => p.prop.surface === "ground").length).toBe(3);
    }
    for (const stale of ["workstation_commons", "central_collab", "central_huddle", "upper_study", "supply_meeting3_wall", "supply_meeting4_wall", "bench_planter_boulevard", "reception_lounge"]) {
      expect(seatZone(stale).length).toBe(0);
      expect(byZone(stale).length).toBe(0);
      expect(fixturesInZone(stale).length).toBe(0);
    }
    for (const clusterZone of ["cluster_cafe_arrival_vignette", "cluster_cafe_bar_ne", "cluster_reception_corner", "cluster_pod12_corner"]) {
      expect(byZone(clusterZone).length, `${clusterZone} pruned`).toBe(0);
    }
    expect(byZone("south_lounge").length).toBe(fixturesInZone("south_lounge").length);
    expect(byZone("west_lounge").length).toBe(fixturesInZone("west_lounge").length);
    expect(byZone("north_commons").length).toBe(fixturesInZone("north_commons").filter((p) => p.surface !== "wall").length);
    expect(byZone("nw_alcove").length).toBe(fixturesInZone("nw_alcove").length);
    expect(byZone("west_spine").length).toBe(fixturesInZone("west_spine").length);
    for (const [zone, required] of [
      ["north_commons", ["armchair", "bistro_table", "bookshelf", "ficus_tree", "floor_lamp", "plant_small", "sleeping_cat", "sofa"]],
      ["office_high_tables", ["bar_stool", "high_table"]],
      ["south_lounge", ["armchair", "coffee_table", "floor_lamp", "plant_large", "sofa"]],
      ["west_lounge", ["armchair", "coffee_table", "floor_lamp", "plant_large", "sofa"]],
      ["bench_side_table_row", ["side_table"]],
      ["booth_door_plants", ["plant_small"]],
    ] as const) {
      const objects = new Set(byZone(zone).map((p) => p.prop.object));
      for (const object of required) expect(objects.has(object), `${zone} has ${object}`).toBe(true);
    }
    // Three round side tables (one per bottom bench) carry a single mug, never a laptop;
    // six booth corner planters share the baseline y=1476 with distinct species/glazes.
    const benchSideTables = byZone("bench_side_table_row").filter((p) => p.prop.object === "side_table");
    expect(benchSideTables).toHaveLength(3);
    for (const table of benchSideTables) {
      const tops = byZone("bench_side_table_row").filter((p) => p.prop.support === table.prop.id);
      expect(tops).toHaveLength(1);
      expect(tops[0].prop.object).toBe("mug");
    }
    const doorPlants = fixturesInZone("booth_door_plants");
    expect(doorPlants).toHaveLength(6);
    expect(new Set(doorPlants.map((p) => p.y)).size).toBe(1);
    expect(new Set(doorPlants.map((p) => p.variant)).size).toBe(6);
    // Standalone garden benches vary cushion accent and are backed by varied tree/bush species.
    const benchIds = ["garden_bench_north_1", "garden_bench_north_2", "garden_bench_southwest_1", "garden_bench_southwest_2", "garden_bench_south_1", "garden_bench_south_2", "garden_bench_south_3"];
    expect(new Set(benchIds.map((id) => MAP.accents.get(id))).size).toBe(4);
    for (const id of benchIds) {
      const treeId = id.replace("garden_bench", "bench_tree");
      const tree = FIXTURES.props.find((p) => p.id === treeId)!;
      expect(["ficus_tree", "topiary_tree", "plant_large"]).toContain(tree.object);
      expect(MAP.props.some((p) => p.prop.id === treeId && p.prop.zone === `${FIXTURES.props.find((q) => q.id === id)!.zone}_trees`)).toBe(true);
    }
    // Accents stay deterministic: red/mustard/blue/green sofas, coral/sage armchairs, gold lamps.
    expect(MAP.accents.get("north_commons_sofa")).toBe("amber");
    expect(MAP.accents.get("west_lounge_sofa")).toBe("sage");
    expect(MAP.accents.get("south_lounge_sofa")).toBe("amber");
    expect(MAP.accents.get("west_lounge_armchair_w")).toBe("coral");
    expect(MAP.accents.get("west_lounge_armchair_e")).toBe("sage");
    expect(MAP.accents.get("south_lounge_armchair_w")).toBe("coral");
    expect(MAP.accents.get("south_lounge_armchair_e")).toBe("sage");
    expect(MAP.accents.get("coffee_ne_lounge_sofa_n")).toBe("coral");
    expect(MAP.accents.get("coffee_ne_lounge_sofa_s")).toBe("blue");
    expect(MAP.accents.get("coffee_private_booth_sofa")).toBe("coral");
    expect(MAP.accents.get("coffee_lounge_sofa_n")).toBe("coral");
    expect(MAP.accents.get("coffee_lounge_sofa_s")).toBe("blue");
    expect(new Set(["coffee_east_plant_north", "coffee_east_plant_mid", "coffee_east_plant_south", "coffee_east_plant_lower"].map((id) => `${MAP.props.find((p) => p.prop.id === id)!.prop.object}:${MAP.props.find((p) => p.prop.id === id)!.decorVariant ?? ""}`)).size).toBe(4);
    for (const id of ["west_lounge_plant_ne", "west_lounge_plant_sw", "west_lounge_plant_se", "south_lounge_plant_ne", "south_lounge_plant_sw", "south_lounge_plant_se"]) {
      expect(MAP.props.find((p) => p.prop.id === id)?.decorVariant, `${id} decorVariant`).toBeDefined();
    }
    expect(MAP.props.find((p) => p.prop.id === "north_commons_big_plant")?.prop.object).toBe("ficus_tree");
    // Non-seat ground furniture collides; passable seat props are absent from
    // SOLIDS while their stand points stay clear of footprints.
    const solidIds = new Set(FIXTURES.solids.map((s) => s.propId));
    for (const zone of new Set(
      FIXTURES.props.filter((p) => p.surface === "ground").map((p) => p.zone)
    )) {
      for (const cp of byZone(zone).filter((p) => p.prop.surface === "ground")) {
        expect(solidIds.has(cp.prop.id), `${cp.prop.id} SOLID flag`).toBe(cp.prop.solid);
        for (const seat of seatZone(zone).filter((s) => s.objectId === cp.prop.id)) {
          expect(pointInRect(seat.standX, seat.standY, cp.prop.rect), `${seat.id} on footprint`).toBe(false);
        }
      }
    }
    expect(FIXTURES.routesSummary.reachableFromAllStarts).toBe(FIXTURES.seats.length);
  });
});

describe("decor polish — catalogue deployment", () => {
  test("variant families are realised deterministically across composed props", () => {
    const assignments = decorVariantAssignments(FIXTURES);
    let variantProps = 0;
    for (const cp of MAP.props) {
      const spec = variantFamilyForObject(cp.prop.object);
      if (spec) {
        variantProps++;
        expect(cp.decorVariant, `${cp.prop.id} decorVariant`).toBe(assignments.get(cp.prop.id));
        expect(cp.modelId).toBe(`${cp.prop.object}:${cp.decorVariant}`);
        const quarterTurn = cp.prop.object === "bookshelf" && Math.abs(Math.sin(cp.prop.yaw)) > 0.5;
        expect(cp.volume.w).toBe(quarterTurn ? cp.prop.h : cp.prop.w);
        expect(cp.volume.l).toBe(quarterTurn ? cp.prop.w : cp.prop.h);
      } else if (!cp.accent) {
        expect(cp.decorVariant).toBeNull();
      }
    }
    expect(variantProps).toBeGreaterThanOrEqual(150);
    // Already-explicit layout selectors survive compiler -> fixture -> compose.
    const explicitCases: Array<[string, string]> = [
      ["meeting2_whiteboard", "flow"],
      ["coffee_menu_board_w", "pastry"],
      ["coffee_backbar_w", "pantry"],
      ["coffee_backbar_e", "pantry"],
      ["coffee_lounge_shelf_s", "studio"],
      ["pod4_wall_print", "botanical"],
      ["coffee_return_pastry_croissant", "croissant"],
      ["coffee_return_pastry_berry", "berry"],
    ];
    for (const [id, variant] of explicitCases) {
      expect(FIXTURES.props.find((p) => p.id === id)?.variant, `${id} fixture variant`).toBe(variant);
      if (FIXTURES.props.find((p) => p.id === id)?.surface !== "wall") {
        expect(MAP.props.find((p) => p.prop.id === id)?.decorVariant, `${id} composed variant`).toBe(variant);
      }
    }
    // Realised family variety is not cosmetic illusion: several finishes show up.
    const realised = (object: string) =>
      new Set(
        MAP.props
          .filter((p) => p.prop.object === object)
          .map((p) => p.decorVariant)
          .filter((v): v is string => !!v)
      ).size;
    expect(realised("plant_small")).toBeGreaterThanOrEqual(8);
    expect(realised("plant_large")).toBeGreaterThanOrEqual(8);
    expect(realised("mug")).toBeGreaterThanOrEqual(4);
    expect(realised("paper")).toBeGreaterThanOrEqual(3);
    expect(realised("flower_vase")).toBeGreaterThanOrEqual(3);
    expect(realised("bookshelf")).toBeGreaterThanOrEqual(3);
    expect(realised("floor_lamp")).toBeGreaterThanOrEqual(1); // all gold lamps
    expect(realised("pastry_case")).toBe(2);
    // Bins/recycling stay in the catalogue (kit + decorCatalog tests), but the
    // user-directed cleanup removed their café west-wall placement.
    expect(realised("bin")).toBe(0);
    // Armchair soft accents extend past the default blue everywhere.
    const armchairs = MAP.props.filter((p) => p.prop.object === "armchair");
    expect(armchairs.every((p) => p.accent && p.modelId === `armchair:${p.accent}`)).toBe(true);
    expect(new Set(armchairs.map((p) => p.accent)).size).toBeGreaterThanOrEqual(2);
    // Adjacent pod identities differ in plant species+glaze AND wall charm.
    const podAssignments = decorVariantAssignments(FIXTURES);
    const podWall = (n: number) =>
      FIXTURES.props.find((p) => p.zone === `pod${n}` && p.surface === "wall")!;
    for (let n = 1; n < 6; n++) {
      const plantA = podAssignments.get(`pod${n}_plant`)!;
      const plantB = podAssignments.get(`pod${n + 1}_plant`)!;
      expect(plantA.split(":")[0], `pod${n}/${n + 1} species`).not.toBe(plantB.split(":")[0]);
      const charmA = `${podWall(n).object}:${podWall(n).variant ?? "default"}`;
      const charmB = `${podWall(n + 1).object}:${podWall(n + 1).variant ?? "default"}`;
      expect(`${plantA}|${charmA}`, `pod${n}/${n + 1} identity channels`).not.toBe(`${plantB}|${charmB}`);
    }
    // The 24 compact pod-bank pods have deterministic distinct plant variants assigned.
    for (let n = 7; n <= 30; n++) {
      const assigned = podAssignments.get(`pod${n}_plant`);
      expect(assigned, `pod${n} plant assignment`).toBeDefined();
      expect(assigned).toMatch(/^(fig|snake|fern|vine|rosette|column|bloom|herb):(clay|blush|denim|celadon)$/);
    }
  });

  test("new pantry, tabletop and wall-life decor keeps envelopes, lift, support containment and spacing", () => {
    // recycling_station + bin remain catalogue models but are intentionally
    // undeployed after the café west-wall cleanup; their envelopes are covered
    // by the kit/decor catalogue tests.
    const newObjects = [
      "bistro_table", "topiary_tree", "ficus_tree", "sleeping_cat",
      "bar_return", "communal_table", "communal_bench", "high_table", "bar_stool",
      "vending_machine", "retro_fridge", "low_coffee_station",
      "cash_register", "side_table",
      "monitor_wide", "monitor_dual", "all_in_one", "laptop_air", "keyboard_compact", "mouse", "mouse_slim",
      "serving_tray", "pastry_dome", "jar_set", "bottle_set", "fruit_bowl", "bread_basket",
      "notebook", "book_stack", "pen_cup", "tablet",
      "wall_clock", "pinboard", "framed_print", "wall_shelf", "wall_plaque",
    ];
    for (const object of newObjects) {
      expect(
        FIXTURES.props.some((p) => p.object === object),
        `catalogue object ${object} is deployed in the single-source layout`
      ).toBe(true);
    }
    const composedById = new Map(MAP.props.map((p) => [p.prop.id, p]));
    for (const prop of FIXTURES.props.filter((p) => newObjects.includes(p.object))) {
      expect(resolveWallArt(prop.object, prop.variant) !== null || prop.surface !== "wall", `${prop.id} wall art mapping`).toBe(true);
      if (prop.surface === "wall") continue;
      const cp = composedById.get(prop.id);
      expect(cp, `${prop.id} composed`).toBeDefined();
      expect(cp!.volume.w).toBe(prop.w);
      expect(cp!.volume.l).toBe(prop.h);
      if (prop.surface === "tabletop") {
        const support = composedById.get(prop.support!)!;
        expect(cp!.z).toBe(tabletopZ(support.volume));
        expect(prop.rect.x).toBeGreaterThanOrEqual(support.prop.rect.x - 1e-6);
        expect(prop.rect.y).toBeGreaterThanOrEqual(support.prop.rect.y - 1e-6);
        expect(prop.rect.x + prop.rect.w).toBeLessThanOrEqual(support.prop.rect.x + support.prop.rect.w + 1e-6);
        expect(prop.rect.y + prop.rect.h).toBeLessThanOrEqual(support.prop.rect.y + support.prop.rect.h + 1e-6);
      }
    }
    // Wall-life atlas cells exist and every wall fixture resolves to baked art.
    for (const prop of FIXTURES.props.filter((p) => p.surface === "wall")) {
      expect(resolveWallArt(prop.object, prop.variant), `${prop.id} resolves baked wall art`).not.toBeNull();
    }
    // Tabletop placements are non-overlapping within each support and lifted +1.
    const tops = FIXTURES.props.filter((p) => p.surface === "tabletop");
    for (let i = 0; i < tops.length; i++) {
      for (let j = i + 1; j < tops.length; j++) {
        const a = tops[i], b = tops[j];
        if (a.support !== b.support) continue;
        const overlap = a.rect.x < b.rect.x + b.rect.w && a.rect.x + a.rect.w > b.rect.x &&
          a.rect.y < b.rect.y + b.rect.h && a.rect.y + a.rect.h > b.rect.y;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
  });
});

describe("standalone wooden garden benches", () => {
  test("seven standalone cushioned garden benches anchor the north, southwest, and south rows with 14 seats", () => {
    const expected: Record<string, [number, number]> = {
      garden_bench_north_1: [400, 594],
      garden_bench_north_2: [820, 594],
      garden_bench_southwest_1: [492, 1268],
      garden_bench_southwest_2: [716, 1268],
      garden_bench_south_1: [845, 1388],
      garden_bench_south_2: [1175, 1388],
      garden_bench_south_3: [1505, 1388],
    };
    for (const [id, [x, y]] of Object.entries(expected)) {
      const cp = MAP.props.find((p) => p.prop.id === id);
      expect(cp, id).toBeDefined();
      expect(cp!.prop.object).toBe("garden_bench");
      expect(cp!.prop.x).toBe(x);
      expect(cp!.prop.y).toBe(y);
      expect(cp!.prop.facing).toBe("south");
      expect(cp!.prop.solid).toBe(false); // seats are passable
      expect(cp!.modelId).toMatch(/^gardenBench:(sage|amber|coral|cream)$/);
      expect(cp!.accent).toBe(cp!.modelId.split(":")[1]);
      expect(cp!.decorVariant).toBeNull();
      expect(cp!.volume.w).toBe(108);
      expect(cp!.volume.l).toBe(26);
      expect(cp!.volume.h).toBe(25);
      const seats = MAP.seats.all.filter((s) => s.objectId === id);
      expect(seats.length, `${id} two seats`).toBe(2);
      expect(seats.map((s) => s.category)).toEqual(["bench", "bench"]);
      expect(seats.every((s) => s.label === "the garden bench" && s.facing === "south")).toBe(true);
      expect(seats.map((s) => s.standX).sort((a, b) => a - b)).toEqual([x - 22, x + 22]);
      expect(seats.map((s) => s.standY)).toEqual([y + 32, y + 32]);
      expect(FIXTURES.solids.some((solid) => solid.propId === id), `${id} passable`).toBe(false);
    }
    const gardenBenchSeats = MAP.seats.all.filter((s) => s.category === "bench" && s.objectId.startsWith("garden_bench"));
    expect(gardenBenchSeats.length).toBe(14);
    expect(MAP.seats.all.filter((s) => s.category === "bench").length).toBe(30); // 14 garden + 16 communal
    expect(FIXTURES.routesSummary.failed).toEqual([]);
    expect(FIXTURES.routesSummary.reachableFromAllStarts).toBe(FIXTURES.seats.length);
    const crop = composeRegionFrame(MAP, { x: 760, y: 1290, w: 260, h: 120 }, 3);
    const audit = auditPixelBuffer(crop);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.distinctColors).toBeGreaterThan(24);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
  });
});

describe("composition alert edges", () => {
  test("mis-matched fixture/map sizes and missing kit models fail loudly", () => {
    expect(() =>
      composeStackMap({ ...DOC, size: { w: 10, h: 10 } }, FIXTURES, IMAGES)
    ).toThrow(/disagree/);
    const badFixtures: LayoutFixtures = {
      ...FIXTURES,
      props: FIXTURES.props.map((p) => (p.id === "pod1_desk" ? { ...p, object: "unknown_thing" } : p)),
    };
    expect(() => composeStackMap(DOC, badFixtures, IMAGES)).toThrow(
      /no kit model covers layout object "unknown_thing"/
    );
  });

  test("door cue geometry exists only for the one connecting door", () => {
    const door = FIXTURES.doors.find((d) => d.connecting)!;
    const cue = connectingDoorCue(door);
    expect(cue.mat.y).toBe(door.gap.y0);
    expect(cue.mat.h).toBe(door.gap.y1 - door.gap.y0);
    expect(cue.jambs.length).toBe(2);
    expect(cue.jambs[0].y + cue.jambs[0].h).toBe(door.gap.y0);
    expect(cue.jambs[1].y).toBe(door.gap.y1);

    const reg = buildSeatRegistry(FIXTURES);
    expect(reg.all.length).toBe(FIXTURES.seats.length);
    expect(reg.atPoint(FIXTURES.seats[0].sx, FIXTURES.seats[0].sy)).toBe(FIXTURES.seats[0]);
    expect(reg.atPoint(-1000, -1000)).toBeUndefined();
    expect(reg.nearStand(FIXTURES.seats[0].standX, FIXTURES.seats[0].standY)?.id).toBe(
      FIXTURES.seats[0].id
    );
    // The same fixture data validates cleanly; duplicate ids fail.
    const dup = { ...FIXTURES, seats: [...FIXTURES.seats, { ...FIXTURES.seats[0] }] };
    expect(() => buildSeatRegistry(dup)).toThrow(/duplicate seat id/);
    expect(cropPixelBuffer(FRAME, { x: 0, y: 0, w: 10, h: 10 }).width).toBe(10);
    expect(scalePixelBuffer(createPixelBuffer(2, 2), 3).width).toBe(6);
    expect(packToken("amber")).toBeGreaterThan(0);
    expect(createPixelBuffer(1, 1).width).toBe(1);
  });

  test("every fixture seat stand point is exact-free in the shared collision map", () => {
    const walls = deriveCollision(DOC);
    for (const seat of FIXTURES.seats) {
      // Circle r=10 at the exact stand point must be free of walls + solids.
      let blocked = false;
      for (const w of walls) {
        const px = Math.max(w.x, Math.min(seat.standX, w.x + w.w));
        const py = Math.max(w.y, Math.min(seat.standY, w.y + w.h));
        if ((seat.standX - px) ** 2 + (seat.standY - py) ** 2 < 10 * 10) blocked = true;
      }
      expect(blocked, `${seat.id} exact stand blocked`).toBe(false);
    }
  });
});
