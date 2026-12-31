// Browser acquisition adapter for the boot-critical baked Character pack.
// Imports only the baked hard-pixel sheet + runtime index under
// client/src/assets/baked/character/ — never HD masters; the decoded pixels
// pass through the same hard-alpha PixelBuffer conversion as the world assets.
// Index validation, addressing, palette derivation and cell caching belong to
// the Character pack module.

import sheetUrl from "../../assets/baked/character/character_sheet.png";
// The loader attribute makes the build emit a content-hashed JSON asset URL
// instead of inlining the baked index into the initial JS bundle.
import rawIndexUrl from "../../assets/baked/character/character_sheet.json" with { loader: "file" };
import { pixelBufferFromRgba, type PixelBuffer } from "../stack/raster";
import { createCharacterPack, type CharacterPack } from "./characterPack";
import { MAP_ASSET_ERRORS } from "../mapMessages";

export const CHARACTER_PACK_IMAGE_URL = sheetUrl;
export const CHARACTER_PACK_INDEX_URL = rawIndexUrl as unknown as string;

function decodePackImage(url: string): Promise<PixelBuffer> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined" || typeof document === "undefined") {
      reject(new Error(MAP_ASSET_ERRORS.characterPackDomUnavailable));
      return;
    }
    const image = new Image();
    image.onload = () => {
      try {
        if (!image.naturalWidth || !image.naturalHeight) {
          throw new Error(MAP_ASSET_ERRORS.characterPackImageEmpty);
        }
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(MAP_ASSET_ERRORS.characterPackCanvasUnavailable);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const rgba = new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength);
        resolve(pixelBufferFromRgba(canvas.width, canvas.height, rgba));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    image.onerror = () => reject(new Error(MAP_ASSET_ERRORS.characterPackImageLoadFailed(url)));
    image.src = url;
  });
}

async function fetchPackIndex(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      MAP_ASSET_ERRORS.loadFailed(MAP_ASSET_ERRORS.characterPackIndexLabel, res.status, url)
    );
  }
  return res.json() as Promise<unknown>;
}

/** Fetch + decode the baked Character pack and hand it to the pack module. */
export async function loadCharacterPack(
  imageUrl: string = CHARACTER_PACK_IMAGE_URL,
  indexUrl: string = CHARACTER_PACK_INDEX_URL
): Promise<CharacterPack> {
  const [index, sheet] = await Promise.all([fetchPackIndex(indexUrl), decodePackImage(imageUrl)]);
  return createCharacterPack(index, sheet);
}
