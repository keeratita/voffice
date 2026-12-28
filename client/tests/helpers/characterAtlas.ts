// Test helper: decode the committed baked Character atlas PNG with the pure
// Node PNG codec (same RGBA bytes the browser loader produces) and wrap it in
// the CharacterAtlas seam used by the runtime compositor.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodePng } from "../../../scripts/lib/png.mjs";
import { pixelBufferFromRgba } from "../../src/map/stack/raster";
import { CHARACTER_META } from "../../src/map/character/catalog";
import {
  createCharacterAtlas,
  type CharacterAtlas,
} from "../../src/map/stack/characterCompositor";

const SHEET_PATH = resolve(__dirname, "../../src/assets/baked/character/character_sheet.png");

export function loadCharacterAtlasForTest(): CharacterAtlas {
  const png = decodePng(readFileSync(SHEET_PATH));
  const buffer = pixelBufferFromRgba(png.width, png.height, png.data);
  return createCharacterAtlas(CHARACTER_META, buffer);
}
