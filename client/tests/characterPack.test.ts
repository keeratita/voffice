// Character pack validation seam: a fetched runtime index + decoded sheet must
// pass one strict gate before presentation consumers can touch cells or palettes.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { decodePng } from "../../scripts/lib/png.mjs";
import { lookFromPreset } from "../src/map/character/catalog";
import {
  CharacterPackError,
  createCharacterPack,
  type CharacterPack,
} from "../src/map/character/characterPack";
import { pixelBufferFromRgba, type PixelBuffer } from "../src/map/stack/raster";

const INDEX_PATH = resolve(__dirname, "../src/assets/baked/character/character_sheet.json");
const SHEET_PATH = resolve(__dirname, "../src/assets/baked/character/character_sheet.png");
const RAW_INDEX = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as unknown;
const PNG = decodePng(readFileSync(SHEET_PATH));
const SHEET = pixelBufferFromRgba(PNG.width, PNG.height, PNG.data);

interface TestHeadSet {
  gender: string;
  hair: number;
  eyes: number;
  base: number;
}

interface TestStyleLayerSet {
  gender?: string;
  style: number;
  base: number;
}

interface TestAccessoryLayerSet {
  kind: "glasses" | "hat";
  style: number;
  base: number;
}

interface TestFrameSet {
  stand: number;
  walk: number[];
}

interface TestIndex {
  schema: string;
  kind: string;
  catalogSha256: string;
  frameW: number;
  frameH: number;
  width: number;
  height: number;
  cols: number;
  rows: number;
  frameCount: number;
  packedFrameCount: number;
  frameMap: number[];
  heads: TestHeadSet[];
  tops: TestStyleLayerSet[];
  bottoms: TestStyleLayerSet[];
  shoes: TestStyleLayerSet[];
  accessories: TestAccessoryLayerSet[];
  frames: {
    S: TestFrameSet;
    N: TestFrameSet;
    E: TestFrameSet;
    W: TestFrameSet;
    sitS: number;
    sitN: number;
    sitE: number;
    sitW: number;
  };
  standAnchorRow: number;
  sitContactRow: number;
  basePalette: Record<string, number[]>;
  palette: Record<string, number[]>;
}

function cloneIndex(): TestIndex {
  return JSON.parse(JSON.stringify(RAW_INDEX)) as TestIndex;
}

function mutated(mutator: (index: TestIndex) => void): unknown {
  const index = cloneIndex();
  mutator(index);
  return index;
}

function expectInvalid(index: unknown, field: string, sheet: PixelBuffer = SHEET): void {
  try {
    createCharacterPack(index, sheet);
    throw new Error("expected CharacterPackError");
  } catch (err) {
    expect(err).toBeInstanceOf(CharacterPackError);
    expect((err as CharacterPackError).field).toBe(field);
  }
}

describe("Character pack validation seam", () => {
  test("accepts the committed index and exposes cached cells and derived palettes", () => {
    const pack: CharacterPack = createCharacterPack(RAW_INDEX, SHEET);
    expect(pack.frameWidth).toBe(32);
    expect(pack.frameHeight).toBe(46);
    expect(pack.standAnchorRow).toBe(41);
    expect(pack.sitContactRow).toBe(34);
    const sunny = lookFromPreset("sunny");
    const cell = pack.cellForLook(sunny, "head", 0)!;
    expect(cell).toBe(pack.cellForLook(sunny, "head", 0));
    expect(pack.cellForLook(sunny, "glasses", 0)).toBeNull();
    expect(pack.baseColor("ink")).toBeGreaterThan(0);
    expect(pack.recolorMapFor(sunny).size).toBeGreaterThan(0);
  });

  test("rejects schema, geometry and frame map corruption before exposing a pack", () => {
    expectInvalid(mutated((i) => (i.schema = "voffice-baked-art/2")), "schema");
    expectInvalid(mutated((i) => (i.kind = "sheet")), "kind");
    expectInvalid(mutated((i) => (i.catalogSha256 = "stale")), "catalogSha256");
    expectInvalid(mutated((i) => (i.frameW = 33)), "frameW/frameH");
    expectInvalid(mutated((i) => (i.width += 1)), "width");
    expectInvalid(mutated((i) => (i.rows += 1)), "rows");
    expectInvalid(mutated((i) => (i.height += 1)), "height");
    expectInvalid(mutated((i) => i.frameMap.pop()), "frameMap");
    expectInvalid(mutated((i) => (i.frameMap[10] = i.packedFrameCount)), "frameMap[10]");
    expectInvalid(mutated((i) => (i.frameMap[10] = -1)), "frameMap[10]");
    expectInvalid(mutated((i) => (i.packedFrameCount += 20)), "rows");
  });

  test("rejects misaligned, duplicate, out-of-range and missing layer sets", () => {
    expectInvalid(mutated((i) => (i.heads[0].base = 1)), "heads[0].base");
    expectInvalid(mutated((i) => (i.tops[1].base = i.tops[0].base)), "tops[1].base");
    expectInvalid(mutated((i) => (i.shoes[0].base = i.frameCount)), "shoes[0].base");
    expectInvalid(mutated((i) => i.accessories.pop()), "frameCount");
    expectInvalid(mutated((i) => i.heads.pop()), "frameCount");
  });

  test("rejects frame-layout and anchor drift", () => {
    expectInvalid(mutated((i) => (i.frames.S.stand = 1)), "frames.S.stand");
    expectInvalid(mutated((i) => (i.frames.E.walk[2] = 99)), "frames.E.walk[2]");
    expectInvalid(mutated((i) => (i.frames.sitW = 34)), "frames.sitW");
    expectInvalid(mutated((i) => (i.standAnchorRow = 46)), "index.standAnchorRow");
    expectInvalid(mutated((i) => (i.sitContactRow = -1)), "index.sitContactRow");
  });

  test("rejects base-palette and palette incoherence", () => {
    expectInvalid(
      mutated((i) => {
        delete i.basePalette.ink;
        delete i.palette.ink;
      }),
      "basePalette"
    );
    expectInvalid(
      mutated((i) => {
        delete i.basePalette.hLit;
        delete i.palette.hLit;
      }),
      "basePalette"
    );
    expectInvalid(mutated((i) => (i.basePalette.hLit = [1, 2])), "basePalette.hLit");
    expectInvalid(mutated((i) => (i.basePalette.hLit[0] = 999)), "basePalette.hLit[0]");
    expectInvalid(mutated((i) => (i.palette.hLit[0] = 1)), "palette");
  });

  test("rejects sheet dimensions that disagree with the validated index", () => {
    const badSheet: PixelBuffer = {
      width: SHEET.width - 1,
      height: SHEET.height,
      data: SHEET.data,
    };
    expectInvalid(RAW_INDEX, "sheet", badSheet);
  });
});
