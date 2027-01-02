// Tile backdrop kit tests: baked world-input contracts, floors/rugs,
// 3/4 walls with exact N/S/E/W door gaps, fixtures/decals/shadows and the
// full layout-v2 backdrop hard-pixel/palette audit.

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MapDoc, Room } from "../src/map/types";
import {
  NORTH_FACE_HEIGHTS,
  OUTER_TOP_FACE_HEIGHT,
  RUG_THEME_RAMPS,
  SIDE_WALL_WIDTH,
  SOUTH_CUTAWAY_HEIGHT,
  findRoomForProp,
  omittedSouthWallRooms,
  paintCarpetFloor,
  paintDecal,
  paintFloorFixture,
  paintGroundContactShadow,
  paintOuterFrameWalls,
  paintPaverFloor,
  paintRoomWalls,
  paintRug,
  paintSideDoorThresholds,
  paintStackBackdrop,
  paintStructuralSlabs,
  paintTallFaceStrip,
  paintTerrazzoFloor,
  paintWallFixture,
  paintWoodFloor,
  structuralWallRects,
  wallOccluderFaces,
} from "../src/map/stack/backdrop";
import { createWallOcclusionMap } from "../src/map/stack/wallOcclusion";
import { assertPaletteLocked } from "./helpers/paletteAssert";
import {
  loadBakedWorldImagesForTest,
  readBakedWorldMetaForTest,
} from "./helpers/bakedWorld";
import {
  CARPET_THEMES,
  CARPET_TILES,
  DECAL_CELLS,
  MATERIAL_PATTERNS,
  RUG_BORDER_PX,
  RUG_MOTIF_CELLS,
  WALL_FIXTURE_IMAGES,
  WALL_PANEL_BANDS,
  WALL_PANEL_STRIP,
  WORLD_ARTIFACT_IDS,
  WORLD_IMAGE_URLS,
  type WorldImageKey,
} from "../src/map/stack/worldAssets";
import {
  auditPixelBuffer,
  createPixelBuffer,
  fillRect,
  getPixel,
  packToken,
  paletteColorKeys,
  type PixelBuffer,
} from "../src/map/stack";
import type { FloorZoneFixture, LayoutFixtures, PropFixture } from "../src/map/stack/layoutFixtures";

const ROOT = resolve(__dirname, "..", "..");
const IMAGES = loadBakedWorldImagesForTest();

function loadMapAndFixtures(): { doc: MapDoc; fixtures: LayoutFixtures } {
  const doc = JSON.parse(
    readFileSync(resolve(ROOT, "maps/office.json"), "utf8")
  ) as MapDoc;
  const fixtures = JSON.parse(
    readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
  ) as LayoutFixtures;
  return { doc, fixtures };
}

describe("baked world asset grading + metadata locks", () => {
  test("every baked world artifact is hard-alpha, colour-capped and palette-locked", () => {
    const keys = Object.keys(WORLD_IMAGE_URLS) as WorldImageKey[];
    expect(keys.length).toBe(Object.keys(WORLD_ARTIFACT_IDS).length);
    const palette = paletteColorKeys(false);
    for (const key of keys) {
      const image = IMAGES[key]!;
      const audit = auditPixelBuffer(image);
      expect(audit.partialAlpha, `${key} partial alpha`).toBe(0);
      expect(audit.distinctColors, `${key} colours`).toBeLessThanOrEqual(256);
      assertPaletteLocked(image, palette, key);
      const meta = readBakedWorldMetaForTest(key);
      expect(meta.artifact).toBe(WORLD_ARTIFACT_IDS[key]);
      expect(meta.width).toBe(image.width);
      expect(meta.height).toBe(image.height);
    }
  });

  test("atlas cells, wall bands and material tokens match baked metadata", () => {
    expect((Object.keys(CARPET_TILES) as string[]).sort()).toEqual(
      [...CARPET_THEMES].sort()
    );
    const carpetMeta = readBakedWorldMetaForTest("carpets") as {
      tiles: Array<{ id: string; x: number; y: number; w: number; h: number }>;
      atlas: { cellW: number; cellH: number };
    };
    for (const tile of carpetMeta.tiles) {
      const cell = CARPET_TILES[tile.id as keyof typeof CARPET_TILES];
      expect({ x: cell.x, y: cell.y, w: cell.w, h: cell.h }).toEqual({
        x: tile.x, y: tile.y, w: tile.w, h: tile.h,
      });
    }
    const rugMeta = readBakedWorldMetaForTest("rugMotifs") as {
      motifs: Array<{ id: string; x: number; y: number; w: number; h: number }>;
    };
    for (const motif of rugMeta.motifs) {
      const cell = RUG_MOTIF_CELLS[motif.id as keyof typeof RUG_MOTIF_CELLS];
      expect({ x: cell.x, y: cell.y, w: cell.w, h: cell.h }).toEqual({
        x: motif.x, y: motif.y, w: motif.w, h: motif.h,
      });
    }
    const decalMeta = readBakedWorldMetaForTest("signage") as {
      cells: Array<{ id: string; x: number; y: number; w: number; h: number }>;
    };
    for (const cell of decalMeta.cells) {
      const constCell = DECAL_CELLS[cell.id as keyof typeof DECAL_CELLS];
      expect({ x: constCell.x, y: constCell.y, w: constCell.w, h: constCell.h }).toEqual({
        x: cell.x, y: cell.y, w: cell.w, h: cell.h,
      });
    }
    const wallMeta = readBakedWorldMetaForTest("wallPanel") as {
      wallBands: Record<string, number[]>;
    };
    for (const band of Object.keys(WALL_PANEL_BANDS) as Array<keyof typeof WALL_PANEL_BANDS>) {
      expect([...WALL_PANEL_BANDS[band]]).toEqual(wallMeta.wallBands[band]);
    }
    expect(WALL_PANEL_BANDS.face[0]).toBe(6);
    expect(WALL_PANEL_BANDS.base[0]).toBe(26);
    expect(WALL_PANEL_STRIP).toEqual({ w: 64, h: 32 });
    const materialMeta = readBakedWorldMetaForTest("materials") as {
      materials: Array<{
        id: string; index: number; x: number; y: number; w: number; h: number;
        baseToken: string; altToken: string; highlightToken: string; shadowToken: string;
      }>;
    };
    expect(MATERIAL_PATTERNS.length).toBe(materialMeta.materials.length);
    for (const def of MATERIAL_PATTERNS) {
      const src = materialMeta.materials.find((m) => m.id === def.id)!;
      expect(src).toBeDefined();
      expect({ x: def.cell.x, y: def.cell.y, w: def.cell.w, h: def.cell.h }).toEqual({
        x: src.x, y: src.y, w: src.w, h: src.h,
      });
      expect(def.baseToken).toBe(src.baseToken);
      expect(def.altToken).toBe(src.altToken);
      expect(def.highlightToken).toBe(src.highlightToken);
      expect(def.shadowToken).toBe(src.shadowToken);
    }
    expect(WALL_FIXTURE_IMAGES).toEqual({
      window: "window",
      whiteboard: "whiteboard",
      presentation_screen: "screen",
      menu_board: "menuBoard",
    });
    // rug motif frame is the baked 7px border in the border cell
    expect(RUG_BORDER_PX).toBe(7);
    // Every border frame ramp maps to real stack tokens.
    for (const ramp of Object.values(RUG_THEME_RAMPS)) {
      for (const token of Object.values(ramp)) {
        expect(packToken(token)).toBeGreaterThan(0);
      }
    }
  });
});

describe("floor, rug and paver painters", () => {
  const palette = paletteColorKeys(false);

  test("wood and terrazzo tiles repeat seamlessly and stay palette-locked", () => {
    for (const paint of [paintWoodFloor, paintTerrazzoFloor]) {
      const buf = createPixelBuffer(128, 96, 0);
      paint(buf, IMAGES, { x: 0, y: 0, w: 128, h: 96 });
      const audit = auditPixelBuffer(buf);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.transparent).toBe(0);
      expect(audit.distinctColors).toBeGreaterThan(3);
      assertPaletteLocked(buf, palette);
      // Tile seams repeat identically at 64px offsets, and the baked 64px
      // tile itself contains no plain 64x64 flat grid block.
      expect(getPixel(buf, 0, 0)).toBe(getPixel(buf, 64, 0));
      expect(getPixel(buf, 10, 20)).toBe(getPixel(buf, 74, 20));
      const horizontal = new Set<number>();
      for (let x = 0; x < 64; x++) horizontal.add(getPixel(buf, x, 5));
      expect(horizontal.size).toBeGreaterThan(2);
    }
  });

  test("carpet tiles map themes (sky -> blue) from the baked sheet", () => {
    const sky = createPixelBuffer(64, 64, 0);
    const blue = createPixelBuffer(64, 64, 0);
    paintCarpetFloor(sky, IMAGES, { x: 0, y: 0, w: 64, h: 64 }, "sky");
    paintCarpetFloor(blue, IMAGES, { x: 0, y: 0, w: 64, h: 64 }, "blue");
    expect(sky.data).toEqual(blue.data);
    expect(() => paintCarpetFloor(blue, IMAGES, { x: 0, y: 0, w: 64, h: 64 }, "purple")).toThrow(
      /unknown baked carpet theme/
    );
    const bow = createPixelBuffer(128, 64, 0);
    paintCarpetFloor(bow, IMAGES, { x: 0, y: 0, w: 128, h: 64 }, "mint");
    expect(getPixel(bow, 4, 4)).toBe(getPixel(bow, 68, 4));
    assertPaletteLocked(bow, palette);
  });

  test("rug motifs recolor per theme/pattern with baked borders and hard alpha", () => {
    const rect = { x: 3, y: 5, w: 180, h: 126 };
    const variants = [
      ["border", "mint"],
      ["border", "coral"],
      ["weave", "blue"],
      ["herringbone", "amber"],
      ["weave", "sand"],
      ["weave", "sage"],
    ] as const;
    const seen = new Set<string>();
    for (const [pattern, theme] of variants) {
      const buf = createPixelBuffer(220, 150, 0);
      paintRug(buf, IMAGES, rect, theme, pattern);
      const audit = auditPixelBuffer(buf);
      expect(audit.partialAlpha).toBe(0);
      assertPaletteLocked(buf, palette);
      // All paint stays inside the rug rect.
      for (let y = 0; y < buf.height; y++) {
        for (let x = 0; x < buf.width; x++) {
          if (getPixel(buf, x, y) === 0) continue;
          expect(x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h).toBe(
            true
          );
        }
      }
      seen.add(buf.data.join(","));
    }
    expect(seen.size).toBe(variants.length);
    // Same pattern, different theme -> different pixels (palette recolor applied).
    const mint = createPixelBuffer(96, 96, 0);
    const coral = createPixelBuffer(96, 96, 0);
    paintRug(mint, IMAGES, { x: 0, y: 0, w: 96, h: 96 }, "mint", "weave");
    paintRug(coral, IMAGES, { x: 0, y: 0, w: 96, h: 96 }, "coral", "weave");
    expect(mint.data).not.toEqual(coral.data);
    expect(() => paintRug(mint, IMAGES, { x: 0, y: 0, w: 96, h: 96 }, "mint", "zigzag" as never)).toThrow(
      /unknown rug motif/
    );
  });

  test("paver floors are palette-locked stepped hard pixels", () => {
    const buf = createPixelBuffer(132, 84, 0);
    paintPaverFloor(buf, { x: 0, y: 0, w: 132, h: 84 });
    const audit = auditPixelBuffer(buf);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.distinctColors).toBeGreaterThan(2);
    assertPaletteLocked(buf, palette);
  });

  test("floor fixture dispatcher paints wood, terrazzo, carpet and rug zones", () => {
    const cases: FloorZoneFixture[] = [
      { id: "f0", zone: "office", layer: 0, kind: "wood", theme: "cream", rect: { x: 0, y: 0, w: 96, h: 64 } },
      { id: "f1", zone: "coffee", layer: 0, kind: "terrazzo", theme: "warm", rect: { x: 0, y: 0, w: 96, h: 64 } },
      { id: "f2", zone: "m1", layer: 1, kind: "carpet", theme: "mint", rect: { x: 0, y: 0, w: 96, h: 64 } },
      { id: "f3", zone: "m1", layer: 2, kind: "rug", theme: "coral", pattern: "border", rect: { x: 4, y: 4, w: 88, h: 56 } },
    ];
    for (const zone of cases) {
      const buf = createPixelBuffer(100, 70, 0);
      paintFloorFixture(buf, IMAGES, zone);
      expect(auditPixelBuffer(buf).opaque).toBeGreaterThan(1000);
    }
    const bad = createPixelBuffer(10, 10, 0);
    expect(() =>
      paintFloorFixture(bad, IMAGES, {
        id: "x", zone: "x", layer: 0, kind: "magic", theme: "x",
        rect: { x: 0, y: 0, w: 10, h: 10 },
      })
    ).toThrow(/unsupported floor fixture/);
  });
});

describe("3/4 wall facades and door gaps", () => {
  const palette = paletteColorKeys(false);

  function room(over: Partial<Room>): Room {
    return { id: "r", kind: "meeting", x: 40, y: 30, w: 300, h: 232, cap: 10, door: "north", doorW: 72, ...over };
  }

  test("raise-view wall architecture: upright tall outward south facade, capped side walls and matched material language", () => {
    expect(SOUTH_CUTAWAY_HEIGHT).toBe(40);
    expect(SIDE_WALL_WIDTH).toBe(8);
    const wt = 7;
    const r = room({ door: "north" });
    const buf = createPixelBuffer(420, 340, 0);
    paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
    const panel = IMAGES.wallPanel!;
    // Non-shared south wall sits outward below the 7px south cap and reuses
    // the upright tall wall-panel stack at 40px: top row matches the panel
    // outline/header and bottom row is the baseboard/shadow.
    const southTop = r.y + r.h + wt;
    const southBottom = southTop + SOUTH_CUTAWAY_HEIGHT - 1;
    expect(getPixel(buf, r.x + 10, southTop)).toBe(getPixel(panel, 10, 0));
    expect(getPixel(buf, r.x + 10, southBottom)).toBe(getPixel(panel, 10, 31));
    // Side wall depth reaches the 8px thickness with a cap highlight edge,
    // masonry face and inner baseboard/shadow revealing architectural depth.
    expect(getPixel(buf, r.x + 1, r.y + 140)).toBe(packToken("wallHighlight"));
    expect(getPixel(buf, r.x + SIDE_WALL_WIDTH - 1, r.y + 140)).toBe(packToken("wallBase"));
    expect(getPixel(buf, r.x + r.w - SIDE_WALL_WIDTH, r.y + 140)).toBe(packToken("wallBase"));
    // Undecorated floor middle remains clear (walls stay on the perimeter bands).
    expect(getPixel(buf, r.x + r.w / 2, r.y + r.h / 2)).toBe(0);

    // Omitting the south wall (shared horizontal wall / outer south frame)
    // skips the south strip while extending east/west side walls to the bottom edge.
    const sharedBuf = createPixelBuffer(420, 340, 0);
    paintRoomWalls(sharedBuf, r, IMAGES, { omitSouth: true, wallThickness: wt });
    expect(getPixel(sharedBuf, r.x + r.w / 2, southTop)).toBe(0);
    expect(getPixel(sharedBuf, r.x + r.w / 2, r.y + r.h - 1)).toBe(0);
    expect(getPixel(sharedBuf, r.x + 1, r.y + r.h - 1)).toBe(packToken("wallHighlight"));
    expect(getPixel(sharedBuf, r.x + r.w - 2, r.y + r.h - 1)).toBe(packToken("wallHighlight"));
  });

  test("north/side facades stay inside the room rect and outward south facade sits below the cap", () => {
    const wt = 7;
    const r = room({ door: "north" });
    const buf = createPixelBuffer(420, 340, 0);
    paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
    const audit = auditPixelBuffer(buf);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.opaque).toBeGreaterThan(5000);
    assertPaletteLocked(buf, palette);
    const southTop = r.y + r.h + wt;
    const southEnd = southTop + SOUTH_CUTAWAY_HEIGHT;
    for (let y = 0; y < buf.height; y++) {
      for (let x = 0; x < buf.width; x++) {
        if (getPixel(buf, x, y) === 0) continue;
        const inRoom = x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
        const inOutwardSouth = x >= r.x && x < r.x + r.w && y >= southTop && y < southEnd;
        expect(inRoom || inOutwardSouth).toBe(true);
      }
    }
    expect(NORTH_FACE_HEIGHTS.meeting).toBe(40);
    // Wall panel header rows at the top-left of the left segment preserve the
    // baked seam colours (outline, dark shadow, highlights).
    const panel = IMAGES.wallPanel!;
    const outline = getPixel(panel, 0, WALL_PANEL_BANDS.outline[0]);
    const cap = getPixel(panel, 1, WALL_PANEL_BANDS.cap[0]);
    expect(getPixel(buf, r.x + 2, r.y)).toBe(outline);
    expect(getPixel(buf, r.x + 2, r.y + 3)).toBe(cap);
    expect(getPixel(buf, r.x + 2, r.y + 10)).toBe(getPixel(panel, 2, WALL_PANEL_BANDS.face[0] + 4));
    expect(getPixel(buf, r.x + 2, r.y + 25)).toBe(getPixel(panel, 2, 21));
    // Outward south wall and side bands exist at the expected edges.
    expect(getPixel(buf, r.x + 10, southEnd - 3)).not.toBe(0);
    expect(getPixel(buf, r.x + 2, r.y + 100)).not.toBe(0);
    expect(getPixel(buf, r.x + r.w - 3, r.y + 100)).not.toBe(0);
  });

  test("all four door sides cut transparent gaps exactly doorW wide", () => {
    const wt = 7;
    // North door
    {
      const r = room({ door: "north", doorW: 72 });
      const buf = createPixelBuffer(420, 340, 0);
      paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
      const rowY = r.y + 12;
      const spans = measureZeroRun(buf, r.y + 12, r.x, r.w, "x");
      expect(spans[0]).toBe(72);
      const gapStart = r.x + Math.round((r.w - 72) / 2);
      expect(getPixel(buf, gapStart - 1, rowY)).not.toBe(0);
      expect(getPixel(buf, gapStart + 36, rowY)).toBe(0);
      expect(getPixel(buf, gapStart + 72, rowY)).not.toBe(0);
    }
    // South door (outward 40px wall below the 7px south cap)
    {
      const r = room({ door: "south", doorW: 80 });
      const buf = createPixelBuffer(420, 340, 0);
      paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
      const spans = measureZeroRun(buf, r.y + r.h + wt + SOUTH_CUTAWAY_HEIGHT - 1, r.x, r.w, "x");
      expect(spans[0]).toBe(80);
    }
    // East door
    {
      const r = room({ door: "east", doorW: 64 });
      const buf = createPixelBuffer(420, 340, 0);
      paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
      const xProbe = r.x + r.w - 2;
      const spans = measureZeroRun(buf, xProbe, r.y + 40, r.h - 40, "y");
      expect(spans[0]).toBe(64);
      const gapCenter = r.y + Math.round(r.h / 2);
      expect(getPixel(buf, xProbe, gapCenter)).toBe(0);
      expect(getPixel(buf, xProbe, gapCenter - 33)).not.toBe(0);
      expect(getPixel(buf, xProbe, gapCenter - 1)).toBe(0);
    }
    // West door
    {
      const r = room({ door: "west", doorW: 112 });
      const buf = createPixelBuffer(460, 340, 0);
      paintRoomWalls(buf, r, IMAGES, { wallThickness: wt });
      const xProbe = r.x + SIDE_WALL_WIDTH - 2;
      const spans = measureZeroRun(buf, xProbe, r.y + 40, r.h - 40, "y");
      expect(spans[0]).toBe(112);
    }
  });

  test("side-door thresholds continue the inner wall band and skip connecting doors", () => {
    const { doc, fixtures } = loadMapAndFixtures();
    const buf = createPixelBuffer(doc.size.w, doc.size.h, 0);
    paintSideDoorThresholds(buf, doc, fixtures);
    const westDoor = fixtures.doors.find((d) => d.id === "pod7.west")!;
    const westRoom = doc.rooms.find((r) => r.id === westDoor.roomId)!;
    const midY = Math.round((westDoor.gap.y0 + westDoor.gap.y1) / 2);
    expect(getPixel(buf, Math.round(westRoom.x), midY)).toBe(packToken("ink"));
    expect(getPixel(buf, Math.round(westRoom.x) + 1, midY)).toBe(packToken("wallHighlight"));
    expect(getPixel(buf, Math.round(westRoom.x) + SIDE_WALL_WIDTH - 1, midY)).toBe(
      packToken("wallBase")
    );
    expect(getPixel(buf, Math.round(westRoom.x) + 2, Math.round(westDoor.gap.y0))).toBe(
      packToken("wallShade")
    );
    expect(getPixel(buf, Math.round(westRoom.x) + 2, Math.round(westDoor.gap.y1) - 1)).toBe(
      packToken("wallShade")
    );
    const eastDoor = fixtures.doors.find((d) => d.id === "pod1.east")!;
    const eastRoom = doc.rooms.find((r) => r.id === eastDoor.roomId)!;
    const eastX = Math.round(eastRoom.x + eastRoom.w) - SIDE_WALL_WIDTH;
    const eastMidY = Math.round((eastDoor.gap.y0 + eastDoor.gap.y1) / 2);
    expect(getPixel(buf, eastX, eastMidY)).toBe(packToken("wallBase"));
    expect(getPixel(buf, eastX + SIDE_WALL_WIDTH - 1, eastMidY)).toBe(packToken("ink"));
    // Connecting café door stays unpainted so its welcome mat remains unobstructed.
    const connecting = fixtures.doors.find((d) => d.connecting)!;
    const coffeeRoom = doc.rooms.find((r) => r.id === connecting.roomId)!;
    expect(
      getPixel(
        buf,
        Math.round(coffeeRoom.x) + 2,
        Math.round((connecting.gap.y0 + connecting.gap.y1) / 2)
      )
    ).toBe(0);
    // Single-room local origin mode paints the same band inside a pod-decor buffer.
    const localBuf = createPixelBuffer(Math.round(westRoom.w), Math.round(westRoom.h), 0);
    paintSideDoorThresholds(localBuf, doc, fixtures, {
      onlyRoomId: westRoom.id,
      originX: westRoom.x,
      originY: westRoom.y,
    });
    expect(getPixel(localBuf, 0, midY - Math.round(westRoom.y))).toBe(packToken("ink"));
    expect(
      getPixel(localBuf, SIDE_WALL_WIDTH - 1, midY - Math.round(westRoom.y))
    ).toBe(packToken("wallBase"));
  });

  test("tall strip stretches only the baked central face rows for 40/48px walls", () => {
    const short = createPixelBuffer(128, 50, 0);
    const tall = createPixelBuffer(128, 60, 0);
    paintTallFaceStrip(short, IMAGES, 0, 0, 128, 40);
    paintTallFaceStrip(tall, IMAGES, 0, 0, 128, 48);
    expect(auditPixelBuffer(short).partialAlpha).toBe(0);
    expect(auditPixelBuffer(tall).partialAlpha).toBe(0);
    // Headers and footers align; middle face rows repeat.
    expect(getPixel(short, 0, 0)).toBe(getPixel(tall, 0, 0));
    expect(getPixel(short, 0, 37)).toBe(getPixel(tall, 0, 45));
    const panel = IMAGES.wallPanel!;
    expect(getPixel(tall, 5, 34)).toBe(getPixel(panel, 5, 6)); // 28th middle row -> face row 6+8
  });

  test("outer frame walls sit inside frame bars, structural slabs dedupe shared walls", () => {
    const { doc, fixtures } = loadMapAndFixtures();
    const buf = createPixelBuffer(doc.size.w, doc.size.h, 0);
    paintStructuralSlabs(buf, doc);
    const rects = structuralWallRects(doc);
    const keys = new Set(rects.map((r) => `${r.x},${r.y},${r.w},${r.h}`));
    expect(keys.size).toBe(rects.length);
    const barKeys = new Set(doc.bars.map((b) => `${b.x},${b.y},${b.w},${b.h}`));
    for (const r of rects) {
      expect(barKeys.has(`${r.x},${r.y},${r.w},${r.h}`)).toBe(false);
      expect(getPixel(buf, r.x + 1, r.y + 1)).not.toBe(0);
    }
    expect(fixtures.sharedWalls.length).toBe(42);
    const omitted = omittedSouthWallRooms(doc);
    // 19 vertically stacked shared-wall upper rooms + 6 booths + coffee touching y=1680.
    expect(omitted.size).toBe(26);
    expect(omitted.has("pod5")).toBe(true);
    expect(omitted.has("pod6")).toBe(false);
    expect(omitted.has("booth1")).toBe(true);
    expect(omitted.has("coffee")).toBe(true);
    const occFaces = wallOccluderFaces(doc);
    expect(occFaces.some((f) => f.kind === "room-south" && f.roomId === "pod5")).toBe(false);
    expect(occFaces.some((f) => f.kind === "room-south" && f.roomId === "booth1")).toBe(false);
    const pod6South = occFaces.find((f) => f.kind === "room-south" && f.roomId === "pod6");
    expect(pod6South?.h).toBe(SOUTH_CUTAWAY_HEIGHT + doc.wallThickness);
    // Rooms flush with the outer north frame share the single outer-top wall
    // (northFace = 0, no duplicate room-north face).
    const large1 = doc.rooms.find((r) => r.id === "large1")!;
    expect(large1.northFace).toBe(0);
    expect(occFaces.find((f) => f.kind === "room-north" && f.roomId === "large1")).toBeUndefined();
    const capRow = large1.y - doc.wallThickness + 1;
    const capCol = Math.round(large1.x + large1.w / 2);
    const largeOcc = createWallOcclusionMap(doc.size.w, doc.size.h, occFaces);
    const capFace = largeOcc.faceAt[capRow * doc.size.w + capCol];
    expect(capFace).toBeGreaterThan(0);
    expect(occFaces[capFace - 1]?.kind).toBe("outer-top");

    // Synthetic 240×200 frame: 40px inner bounds => [40..200]×[40..160].
    const framedDoc: MapDoc = {
      size: { w: 240, h: 200 },
      wallThickness: 7,
      bars: [
        { x: 0, y: 0, w: 240, h: 40 },
        { x: 0, y: 160, w: 240, h: 40 },
        { x: 0, y: 0, w: 40, h: 200 },
        { x: 200, y: 0, w: 40, h: 200 },
      ],
      rooms: [],
    };
    const outer = createPixelBuffer(240, 200, 0);
    paintOuterFrameWalls(outer, framedDoc, IMAGES);
    // Tall top face ends exactly at the floor edge and occupies only the frame band.
    expect(getPixel(outer, 100, 39)).not.toBe(0);
    expect(getPixel(outer, 100, 40)).toBe(0);
    expect(getPixel(outer, 100, 2)).not.toBe(0);
    // Low bottom cutaway + side strips remain outside the inner floor.
    expect(getPixel(outer, 100, 160)).not.toBe(0);
    expect(getPixel(outer, 100, 160 + SOUTH_CUTAWAY_HEIGHT - 1)).not.toBe(0);
    expect(getPixel(outer, 100, 160 + SOUTH_CUTAWAY_HEIGHT)).toBe(0);
    expect(getPixel(outer, 36, 100)).not.toBe(0);
    expect(getPixel(outer, 40, 100)).toBe(0);
    expect(getPixel(outer, 203, 100)).not.toBe(0);
    expect(getPixel(outer, 199, 100)).toBe(0);
    expect(getPixel(outer, 100, 100)).toBe(0);
    expect(OUTER_TOP_FACE_HEIGHT).toBe(48);
  });
});

function measureZeroRun(
  buf: PixelBuffer,
  fixed: number,
  start: number,
  length: number,
  axis: "x" | "y"
): number[] {
  const runs: number[] = [];
  let run = 0;
  for (let i = 0; i < length; i++) {
    const x = axis === "x" ? start + i : fixed;
    const y = axis === "x" ? fixed : start + i;
    if (getPixel(buf, x, y) === 0) run++;
    else {
      if (run > 0) runs.push(run);
      run = 0;
    }
  }
  if (run > 0) runs.push(run);
  return runs.filter((r) => r >= 16).sort((a, b) => b - a);
}

describe("fixtures, decals and backdrop shadows", () => {
  test("baked wall fixtures embed in their room and skip cleanly when lazy-missing", () => {
    const r: Room = { id: "rm", kind: "meeting", x: 20, y: 20, w: 300, h: 232, cap: 10, door: "north", doorW: 72 };
    const prop: PropFixture = {
      id: "wb", object: "whiteboard", zone: "rm", surface: "wall",
      x: 170, y: 60, w: 90, h: 28,
      rect: { x: 125, y: 55, w: 90, h: 28 }, yaw: 0, facing: "south", lift: 0, solid: false,
    };
    const afterWalls = createPixelBuffer(360, 280, 0);
    paintRoomWalls(afterWalls, r, IMAGES);
    const withFixture = createPixelBuffer(360, 280, 0);
    paintRoomWalls(withFixture, r, IMAGES);
    expect(paintWallFixture(withFixture, IMAGES, prop, r)).toBe(true);
    expect(withFixture.data).not.toEqual(afterWalls.data);
    // fixture replaced wall/floor pixels inside its rect
    const center = getPixel(withFixture, 170, 69);
    expect(center).not.toBe(0);
    // missing contextual asset leaves buffer unchanged and reports pending
    const noWhiteboard = { ...IMAGES, whiteboard: undefined };
    const untouched = createPixelBuffer(360, 280, 0);
    expect(paintWallFixture(untouched, noWhiteboard, prop, r)).toBe(false);
    expect(auditPixelBuffer(untouched).opaque).toBe(0);
    // unknown wall prop objects are ignored, not thrown
    expect(paintWallFixture(untouched, IMAGES, { ...prop, object: "poster" } as PropFixture)).toBe(false);
  });

  test("window fixture draws the baked 36×22 pane at native scale", () => {
    const buf = createPixelBuffer(80, 60, 0);
    const prop: PropFixture = {
      id: "w", object: "window", zone: "z", surface: "wall", x: 40, y: 25, w: 36, h: 22,
      rect: { x: 20, y: 12, w: 36, h: 22 }, yaw: 0, facing: "south", lift: 0, solid: false,
    };
    expect(paintWallFixture(buf, IMAGES, prop)).toBe(true);
    const audit = auditPixelBuffer(buf);
    expect(audit.opaque).toBeGreaterThan(300);
    expect(audit.partialAlpha).toBe(0);
    assertPaletteLocked(buf, paletteColorKeys(false));
  });

  test("baked floor decals stamp exactly their 32×32 cell", () => {
    const buf = createPixelBuffer(100, 80, 0);
    paintDecal(buf, IMAGES, "coffee_cup", 20, 20);
    const audit = auditPixelBuffer(buf);
    expect(audit.opaque).toBeGreaterThan(40);
    expect(audit.partialAlpha).toBe(0);
    for (let y = 0; y < buf.height; y++) {
      for (let x = 0; x < 100; x++) {
        if (getPixel(buf, x, y) === 0) continue;
        expect(x >= 20 && x < 52 && y >= 20 && y < 52).toBe(true);
      }
    }
    const right = createPixelBuffer(40, 40, 0);
    const left = createPixelBuffer(40, 40, 0);
    paintDecal(right, IMAGES, "arrow_right", 0, 0);
    paintDecal(left, IMAGES, "arrow_left", 0, 0);
    expect(right.data).not.toEqual(left.data);
    // centred stamp at 50,40 covers 34..66 x 24..56
    const centred = createPixelBuffer(100, 100, 0);
    paintDecal(centred, IMAGES, "door_arch", 50, 40, { centre: true });
    expect(getPixel(centred, 33, 40)).toBe(0);
    let centredOpaque = 0;
    for (let y = 0; y < centred.height; y++) {
      for (let x = 0; x < centred.width; x++) {
        if (getPixel(centred, x, y) === 0) continue;
        centredOpaque++;
        expect(x >= 34 && x < 66 && y >= 24 && y < 56).toBe(true);
      }
    }
    expect(centredOpaque).toBeGreaterThan(40);
    expect(() => paintDecal(centred, IMAGES, "star" as never, 0, 0)).toThrow(/unknown baked decal/);
  });

  test("contact shadows are backdrop-only hard ellipses for solid ground props", () => {
    const palette = paletteColorKeys(false);
    const rect = { x: 20, y: 20, w: 104, h: 52 };
    const ground: PropFixture = {
      id: "t", object: "cafe_table", zone: "coffee", surface: "ground",
      x: 72, y: 46, w: 104, h: 52, rect, yaw: 0, facing: "south", lift: 0, solid: true,
    };
    const tabletop: PropFixture = { ...ground, surface: "tabletop", solid: false, lift: 1 };
    const gb = createPixelBuffer(160, 120, 0);
    paintGroundContactShadow(gb, ground);
    const tb = createPixelBuffer(160, 120, 0);
    paintGroundContactShadow(tb, tabletop);
    expect(auditPixelBuffer(tb).opaque).toBe(0);
    const audit = auditPixelBuffer(gb);
    expect(audit.opaque).toBeGreaterThan(50);
    expect(audit.partialAlpha).toBe(0);
    assertPaletteLocked(gb, palette);
  });
});

describe("full layout-v2 backdrop paint", () => {
  const { doc, fixtures } = loadMapAndFixtures();

  test("room-height budget keeps every seat stand point clear of inward wall bands", () => {
    const rooms = new Map(doc.rooms.map((r) => [r.id, r]));
    for (const seat of fixtures.seats) {
      const room = rooms.get(seat.zone);
      if (!room) continue;
      const dxl = seat.standX - room.x;
      const dxr = room.x + room.w - seat.standX;
      const dyTop = seat.standY - room.y;
      const dyBottom = room.y + room.h - seat.standY;
      expect(dyTop).toBeGreaterThanOrEqual(NORTH_FACE_HEIGHTS[room.kind] ?? 40);
      // South collision stays on the room boundary (y+h), while pod16/18/28/30
      // stand points sit 36px above the bottom edge (visual 40px wall draws behind).
      expect(dyBottom).toBeGreaterThanOrEqual(36);
      expect(dxl).toBeGreaterThan(SIDE_WALL_WIDTH);
      expect(dxr).toBeGreaterThan(SIDE_WALL_WIDTH);
    }
  });

  test("wall fixtures are inside their rooms and every shared wall rect is structural", () => {
    const outerNorthTopY = 120 - OUTER_TOP_FACE_HEIGHT;
    for (const prop of fixtures.props) {
      if (prop.surface !== "wall") continue;
      const room = findRoomForProp(doc, prop);
      expect(room, `room for ${prop.id}`).toBeDefined();
      const flushNorth = room!.northFace === 0 && room!.y <= 120;
      const wallTop = flushNorth ? outerNorthTopY : room!.y;
      expect(prop.rect.x).toBeGreaterThanOrEqual(room!.x);
      expect(prop.rect.y).toBeGreaterThanOrEqual(wallTop);
      expect(prop.rect.x + prop.rect.w).toBeLessThanOrEqual(room!.x + room!.w);
      expect(prop.rect.y + prop.rect.h).toBeLessThanOrEqual(room!.y + room!.h);
    }
    expect(Object.keys(WALL_FIXTURE_IMAGES).sort()).toEqual([
      "menu_board", "presentation_screen", "whiteboard", "window",
    ]);
  });

  test("full 3200×1800 paint: 0 partial-alpha, ≤256 colours, palette-locked, deterministic", () => {
    const buf = createPixelBuffer(doc.size.w, doc.size.h, 0);
    fillRect(buf, 0, 0, 1, 1, packToken("paperShade"));
    paintStackBackdrop(buf, doc, fixtures, IMAGES);
    const audit = auditPixelBuffer(buf);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    expect(audit.opaque).toBeGreaterThan(4_000_000);
    assertPaletteLocked(buf, paletteColorKeys(false));

    // Spot-check baked content reached the map: a solid wall fixture pixel and a floored spawn point.
    const screenProp = fixtures.props.find((p) => p.id === "large1_screen")!;
    const screenImg = IMAGES.screen!;
    let matched = false;
    for (let dy = 0; dy < screenImg.height && !matched; dy++) {
      for (let dx = 0; dx < screenImg.width; dx++) {
        const sp = getPixel(screenImg, dx, dy);
        if (sp >>> 24 !== 255) continue;
        expect(
          getPixel(buf, Math.round(screenProp.rect.x) + dx, Math.round(screenProp.rect.y) + dy)
        ).toBe(sp);
        matched = true;
        break;
      }
    }
    expect(matched).toBe(true);
    expect(getPixel(buf, 700, 1460)).not.toBe(0);

    // Every outward south doorway fills its full wall-thickness opening with
    // the room's phase-aligned carpet (matching north doorway thresholds).
    const omitSouth = omittedSouthWallRooms(doc);
    const southDoorRooms = doc.rooms.filter((r) => r.door === "south" && !omitSouth.has(r.id));
    expect(southDoorRooms.map((r) => r.id).sort()).toEqual([
      "large1", "large2", "meeting4", "pod11", "pod17", "pod23", "pod29",
    ]);
    for (const r of southDoorRooms) {
      const carpet = fixtures.floors.find((f) => f.kind === "carpet" && (f.roomId === r.id || f.zone === r.id))!;
      const gapStart = Math.round(r.x + (r.w - r.doorW) / 2);
      const rect = {
        x: gapStart,
        y: r.y + r.h,
        w: r.doorW,
        h: doc.wallThickness + SOUTH_CUTAWAY_HEIGHT,
      };
      const expected = createPixelBuffer(doc.size.w, doc.size.h, 0);
      paintCarpetFloor(expected, IMAGES, rect, carpet.theme);
      for (let py = rect.y; py < rect.y + rect.h; py++) {
        for (let px = rect.x; px < rect.x + rect.w; px++) {
          expect(getPixel(buf, px, py), `${r.id} threshold (${px},${py})`).toBe(
            getPixel(expected, px, py)
          );
        }
      }
    }

    // Deterministic repaint.
    const buf2 = createPixelBuffer(doc.size.w, doc.size.h, 0);
    fillRect(buf2, 0, 0, 1, 1, packToken("paperShade"));
    paintStackBackdrop(buf2, doc, fixtures, IMAGES);
    expect(
      Buffer.compare(Buffer.from(buf.data.buffer), Buffer.from(buf2.data.buffer))
    ).toBe(0);
  });

  test("3/4 room facades stay within room rects plus outward south bands and clear all starts", () => {
    const wt = doc.wallThickness;
    const omitSouth = omittedSouthWallRooms(doc);
    const facades = createPixelBuffer(doc.size.w, doc.size.h, 0);
    for (const room of doc.rooms) {
      paintRoomWalls(facades, room, IMAGES, {
        omitSouth: omitSouth.has(room.id),
        wallThickness: wt,
      });
    }
    let escaped = 0;
    for (let y = 0; y < doc.size.h; y++) {
      for (let x = 0; x < doc.size.w; x++) {
        if (getPixel(facades, x, y) === 0) continue;
        const insideSomeRoomOrOutwardSouth = doc.rooms.some((r) => {
          const inRoom = x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
          if (inRoom) return true;
          if (omitSouth.has(r.id)) return false;
          const southTop = r.y + r.h + wt;
          return (
            x >= r.x &&
            x < r.x + r.w &&
            y >= southTop &&
            y < southTop + SOUTH_CUTAWAY_HEIGHT
          );
        });
        if (!insideSomeRoomOrOutwardSouth) escaped++;
      }
    }
    expect(escaped).toBe(0);
    // Public starts sit on open floor outside any wall facade/cutout band.
    for (const start of fixtures.starts) {
      expect(getPixel(facades, start.x, start.y), `start ${start.id}`).toBe(0);
    }
  });

  test("contact shadows differ only on ground-prop shadow pixels and stay in backdrop", () => {
    const tinyDoc: MapDoc = {
      size: { w: 120, h: 80 },
      wallThickness: 7,
      bars: [],
      rooms: [],
    };
    const tableProp: PropFixture = {
      id: "tb", object: "cafe_table", zone: "z", surface: "ground",
      x: 50, y: 40, w: 50, h: 20, rect: { x: 25, y: 30, w: 50, h: 20 },
      yaw: 0, facing: "south", lift: 0, solid: true,
    };
    const fixtures: LayoutFixtures = {
      schema: "voffice-layout-fixtures/2", layoutVersion: 2, source: "", sourceHash: "",
      size: { w: 120, h: 80 },
      frame: { margin: 0, thickness: 0, inner: { west: 0, east: 120, north: 0, south: 80 } },
      spawn: { id: "s", label: "s", x: 0, y: 0, zone: "" }, starts: [], sharedWalls: [],
      doorsBySide: { north: 0, south: 0, east: 0, west: 0 }, doors: [],
      floors: [
        { id: "f", zone: "z", layer: 0, kind: "wood", theme: "cream", rect: { x: 0, y: 0, w: 120, h: 80 } },
      ],
      props: [tableProp],
      solids: [{ propId: "tb", x: 25, y: 30, w: 50, h: 20 }],
      seats: [], seatSitY: {},
      routesSummary: { total: 0, reachableFromAllStarts: 0, failed: [] },
    };
    const withShadow = createPixelBuffer(120, 80, 0);
    paintStackBackdrop(withShadow, tinyDoc, fixtures, IMAGES);
    const withoutShadow = createPixelBuffer(120, 80, 0);
    paintStackBackdrop(withoutShadow, tinyDoc, fixtures, IMAGES, { contactShadows: false });
    expect(withShadow.data).not.toEqual(withoutShadow.data);
    const shadowPx = packToken("shadow");
    let diff = 0;
    for (let i = 0; i < withShadow.data.length; i++) {
      if (withShadow.data[i] === withoutShadow.data[i]) continue;
      diff++;
      expect(withShadow.data[i]).toBe(shadowPx);
    }
    expect(diff).toBeGreaterThan(30);
  });

  test("multi-door structural walls do not overlap and wall segments carve occluder door gaps", () => {
    const doc: MapDoc = {
      size: { w: 400, h: 300 },
      wallThickness: 8,
      bars: [],
      rooms: [
        {
          id: "multi",
          kind: "meeting",
          x: 60,
          y: 80,
          w: 200,
          h: 120,
          cap: 4,
          door: "north",
          doorW: 48,
          doors: [
            { side: "north", width: 48, offset: -40 },
            { side: "north", width: 48, offset: 40 },
            { side: "west", width: 48, offset: 0 },
            { side: "east", width: 48, offset: 0 },
          ],
          northFace: 20,
        },
      ],
      wallSegments: [
        {
          id: "partition",
          x: 60,
          y: 250,
          w: 200,
          h: 12,
          doors: [{ offset: 0, width: 48 }],
        },
      ],
    };
    const rects = structuralWallRects(doc);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const overlap =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap, `rects[${i}] overlaps rects[${j}]`).toBe(false);
      }
    }
    const faces = wallOccluderFaces(doc);
    const northFaces = faces.filter((f) => f.kind === "room-north" && f.roomId === "multi");
    // Padded span covers [x - wt .. x + w + wt] = [52 .. 268] minus two 48px door gaps.
    expect(northFaces[0]?.x).toBe(52);
    const lastNorth = northFaces[northFaces.length - 1]!;
    expect(lastNorth.x + lastNorth.w).toBe(268);
    const segFaces = faces.filter((f) => f.roomId === "partition");
    expect(segFaces).toHaveLength(2);
    expect(segFaces[0]!.x + segFaces[0]!.w).toBe(136);
    expect(segFaces[1]!.x).toBe(184);
  });
});
