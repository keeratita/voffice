// Test helper: decode the committed baked Character sheet with the pure Node
// PNG codec and validate the committed runtime index through the same
// CharacterPack seam the browser loader uses.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "../../../scripts/lib/png.mjs";
import { pixelBufferFromRgba } from "../../src/map/stack/raster";
import { createCharacterPack, type CharacterPack } from "../../src/map/character/characterPack";

const SHEET_PATH = resolve(__dirname, "../../src/assets/baked/character/character_sheet.png");
const INDEX_PATH = resolve(__dirname, "../../src/assets/baked/character/character_sheet.json");

export function loadCharacterPackForTest(): CharacterPack {
  const png = decodePng(readFileSync(SHEET_PATH));
  const buffer = pixelBufferFromRgba(png.width, png.height, png.data);
  const index = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as unknown;
  return createCharacterPack(index, buffer);
}
