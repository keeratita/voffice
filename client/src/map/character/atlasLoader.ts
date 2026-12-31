// Browser loader for the boot-critical baked Character atlas.
// Only the baked hard-pixel sheet under client/src/assets/baked/character/ is
// imported — never HD masters; the decoded pixels pass through the same
// hard-alpha PixelBuffer conversion as the world assets (nearest-neighbour,
// no live resampling).

import sheetUrl from "../../assets/baked/character/character_sheet.png";
import { pixelBufferFromRgba } from "../stack/raster";
import { createCharacterAtlas, type CharacterAtlas } from "../stack/characterCompositor";
import { CHARACTER_META } from "./catalog";
import { MAP_ASSET_ERRORS } from "../mapMessages";

export const CHARACTER_SHEET_URL = sheetUrl;

function decodeCharacterSheet(url: string): Promise<PixelBufferLike> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined" || typeof document === "undefined") {
      reject(new Error(MAP_ASSET_ERRORS.characterAtlasDomUnavailable));
      return;
    }
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth || CHARACTER_META.width;
        canvas.height = image.naturalHeight || CHARACTER_META.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(MAP_ASSET_ERRORS.characterAtlasCanvasUnavailable);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const rgba = new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength);
        resolve(pixelBufferFromRgba(canvas.width, canvas.height, rgba));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    image.onerror = () => reject(new Error(MAP_ASSET_ERRORS.characterAtlasLoadFailed(url)));
    image.src = url;
  });
}

interface PixelBufferLike {
  width: number;
  height: number;
  data: Uint32Array;
}

/** Decode the baked Character sheet in the browser and build the atlas seam. */
export async function loadCharacterAtlas(url: string = sheetUrl): Promise<CharacterAtlas> {
  const sheet = await decodeCharacterSheet(url);
  return createCharacterAtlas(CHARACTER_META, sheet);
}
