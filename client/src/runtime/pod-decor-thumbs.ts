// Runtime thumbnail renderer for the Home pod decoration panel.
//
// Keeps baked world atlases and voxel builders inside `runtime/` so Angular UI
// consumes an opaque `PodDecorThumbProvider` without importing `WorldBakedImages`,
// `LayoutFixtures`, or `pod-decor-layer`. Cached in memory as PNG data URLs;
// safely degrades to `null` when DOM canvas 2D is unavailable.

import type { PodDecorThumbProvider } from "../app/pod-decor/pod-decor-bridge";
import { paintRug } from "../map/stack/backdrop";
import { renderSeasonalWallArt } from "../map/stack/podDecorSeasonalWall";
import type { Facing, LayoutFixtures } from "../map/stack/layoutFixtures";
import {
  createPixelBuffer,
  cropPixelBuffer,
  toRgbaBytes,
  type PixelBuffer,
} from "../map/stack/raster";
import { createStackScene, type StackScene } from "../map/stack/scene";
import { facingYaw } from "../map/stack/seats";
import {
  CARPET_TILES,
  resolveCarpetTheme,
  resolveWallArt,
  type RugPattern,
  type WorldBakedImages,
} from "../map/stack/worldAssets";
import { resolveGroundVolume, resolveTabletopVolume } from "./pod-decor-layer";

const THUMB_SCENE_W = 128;
const THUMB_SCENE_H = 160;
const THUMB_ORIGIN_X = 64;
const THUMB_ORIGIN_Y = 108;

const thumbCache = new Map<string, string>();
let sharedScene: StackScene | null = null;

function getThumbScene(): StackScene {
  if (!sharedScene) {
    sharedScene = createStackScene(THUMB_SCENE_W, THUMB_SCENE_H, {
      shadows: false,
      background: 0,
    });
  }
  return sharedScene;
}

function canRenderCanvas(): boolean {
  return typeof document !== "undefined" && typeof document.createElement === "function";
}

function pixelBufferToDataUrl(buffer: PixelBuffer): string | null {
  if (!canRenderCanvas()) return null;
  const canvas = document.createElement("canvas");
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  const rgba = toRgbaBytes(buffer);
  const imageData = ctx.createImageData
    ? ctx.createImageData(buffer.width, buffer.height)
    : new ImageData(buffer.width, buffer.height);
  imageData.data.set(rgba);
  ctx.putImageData(imageData, 0, 0);
  return typeof canvas.toDataURL === "function" ? canvas.toDataURL("image/png") : null;
}

function opaqueBounds(
  buffer: PixelBuffer
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const { width, height, data } = buffer;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (data[row + x] >>> 24 === 0) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { minX, minY, maxX, maxY };
}

export function wallThumb(
  object: string,
  variant: string | undefined,
  images: WorldBakedImages | null
): string | null {
  if (!canRenderCanvas()) return null;
  const key = `wall:${object}:${variant ?? ""}`;
  const cached = thumbCache.get(key);
  if (cached) return cached;
  const seasonal = renderSeasonalWallArt(object, variant);
  if (seasonal) {
    const url = pixelBufferToDataUrl(seasonal);
    if (url) thumbCache.set(key, url);
    return url;
  }
  if (!images) return null;
  const resolved = resolveWallArt(object, variant);
  if (!resolved) return null;
  const src = images[resolved.image];
  if (!src) return null;
  const buf = resolved.cell ? cropPixelBuffer(src, resolved.cell) : src;
  const url = pixelBufferToDataUrl(buf);
  if (url) thumbCache.set(key, url);
  return url;
}

export function carpetThumb(theme: string, images: WorldBakedImages | null): string | null {
  if (!images?.carpets || !canRenderCanvas()) return null;
  let resolved;
  try {
    resolved = resolveCarpetTheme(theme);
  } catch {
    return null;
  }
  const key = `carpet:${resolved}`;
  const cached = thumbCache.get(key);
  if (cached) return cached;
  const cell = CARPET_TILES[resolved];
  const buf = cropPixelBuffer(images.carpets, { x: cell.x, y: cell.y, w: 32, h: 32 });
  const url = pixelBufferToDataUrl(buf);
  if (url) thumbCache.set(key, url);
  return url;
}

export function rugThumb(
  pattern: string,
  theme: string,
  images: WorldBakedImages | null
): string | null {
  if (!images?.rugMotifs || !canRenderCanvas()) return null;
  if (pattern !== "border" && pattern !== "weave" && pattern !== "herringbone") return null;
  let resolved;
  try {
    resolved = resolveCarpetTheme(theme);
  } catch {
    return null;
  }
  const key = `rug:${pattern}:${resolved}`;
  const cached = thumbCache.get(key);
  if (cached) return cached;
  const buf = createPixelBuffer(48, 32, 0);
  paintRug(buf, images, { x: 0, y: 0, w: 48, h: 32 }, resolved, pattern as RugPattern);
  const url = pixelBufferToDataUrl(buf);
  if (url) thumbCache.set(key, url);
  return url;
}

export function voxelThumb(
  surface: "ground" | "tabletop",
  object: string,
  variant: string | undefined,
  accent: string | undefined,
  fixtures: LayoutFixtures | null,
  facing: Facing = "south"
): string | null {
  if (!fixtures || !canRenderCanvas()) return null;
  const key = `voxel:${surface}:${object}:${variant ?? ""}:${accent ?? ""}:${facing}`;
  const cached = thumbCache.get(key);
  if (cached) return cached;
  const vol =
    surface === "tabletop"
      ? resolveTabletopVolume(object, variant, fixtures, "__thumb", "thumb")
      : resolveGroundVolume(object, variant, accent, fixtures, "__thumb", "thumb");
  if (!vol) return null;
  const scene = getThumbScene();
  scene.clear();
  scene.place("__thumb_item", vol, THUMB_ORIGIN_X, THUMB_ORIGIN_Y, {
    z: 0,
    yaw: facingYaw(facing),
    radius: 8,
  });
  const raw = scene.renderStage();
  const bounds = opaqueBounds(raw);
  if (!bounds) return null;
  const x0 = Math.max(0, bounds.minX - 1);
  const y0 = Math.max(0, bounds.minY - 1);
  const x1 = Math.min(raw.width, bounds.maxX + 2);
  const y1 = Math.min(raw.height, bounds.maxY + 2);
  const cropped = cropPixelBuffer(raw, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  const url = pixelBufferToDataUrl(cropped);
  if (url) thumbCache.set(key, url);
  return url;
}

/** Build a fresh opaque thumbnail provider snapshot backed by the shared cache. */
export function createPodDecorThumbProvider(
  images: WorldBakedImages | null,
  fixtures: LayoutFixtures | null
): PodDecorThumbProvider {
  return {
    wall: (object, variant) => wallThumb(object, variant, images),
    carpet: (theme) => carpetThumb(theme, images),
    rug: (pattern, theme) => rugThumb(pattern, theme, images),
    voxel: (surface, object, variant, accent, facing = "south") =>
      voxelThumb(surface, object, variant, accent, fixtures, facing),
  };
}
