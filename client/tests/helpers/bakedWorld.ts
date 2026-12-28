// Test/preview helper: decode the committed baked world PNGs into the exact
// PixelBuffers the browser loader produces, using the repo's pure-Node PNG
// codec (no canvas/PIL dependency, same RGBA bytes).

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodePng } from "../../../scripts/lib/png.mjs";
import { pixelBufferFromRgba } from "../../src/map/stack/raster";
import {
  ALL_WORLD_IMAGE_KEYS,
  WORLD_ARTIFACT_IDS,
  type WorldBakedImages,
  type WorldImageKey,
} from "../../src/map/stack/worldAssets";

const WORLD_DIR = resolve(__dirname, "../../../client/src/assets/baked/world");

/** Basename (without `.png`/`.json`) of the committed baked world artifact per key. */
export const WORLD_FILE_STEMS: Record<WorldImageKey, string> = {
  wood: "floor_wood",
  carpets: "floor_carpets",
  terrazzo: "floor_terrazzo",
  rugMotifs: "rug_motifs",
  wallPanel: "wall_panel",
  window: "fixture_window",
  whiteboard: "fixture_whiteboard",
  screen: "fixture_screen",
  menuBoard: "fixture_menu_board",
  wallLife: "fixture_wall_life",
  boardVariants: "board_variants",
  signage: "decals_signage",
  materials: "prop_material_patterns",
};

export function bakedWorldBasename(key: WorldImageKey): string {
  const stem = WORLD_FILE_STEMS[key];
  if (!stem) throw new Error(`no baked world file stem for ${key}`);
  return stem;
}

export function loadBakedWorldImagesForTest(
  keys: readonly WorldImageKey[] = ALL_WORLD_IMAGE_KEYS
): WorldBakedImages {
  const out: WorldBakedImages = {};
  for (const key of keys) {
    const stem = bakedWorldBasename(key);
    const png = decodePng(readFileSync(join(WORLD_DIR, `${stem}.png`)));
    out[key] = pixelBufferFromRgba(png.width, png.height, png.data);
  }
  return out;
}

export function readBakedWorldMetaForTest(key: WorldImageKey): Record<string, unknown> {
  const stem = bakedWorldBasename(key);
  return JSON.parse(readFileSync(join(WORLD_DIR, `${stem}.json`), "utf8")) as Record<
    string,
    unknown
  >;
}

export function bakedWorldArtifactIdsForTest(): Record<WorldImageKey, string> {
  return WORLD_ARTIFACT_IDS;
}
