// Painted 3/4 wall occlusion for Characters.
//
// The tall north room faces, low south cutaways and outer top face are painted
// into the 2D backdrop rather than the ply2d prop stage, so they carried no
// depth for `renderCharacterView`/picking. A Character standing behind a
// painted wall used to draw straight over it. This module keeps a compact
// per-pixel face index built from the exact painted facade rectangles and
// compares Character depth against the wall plane's projected depth.

import type { MapDoc } from "../types";
import { STACK_SQUASH } from "./volumes";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export type WallOccluderKind = "outer-top" | "room-north" | "room-south";

/** One painted 3/4 wall face in native map pixels. `baseY` is the map-space
 * ground line where the wall meets the floor (its bottom screen edge). */
export interface WallOccluderFace {
  x: number;
  y: number;
  w: number;
  h: number;
  baseY: number;
  kind: WallOccluderKind;
  roomId?: string;
}

export interface WallOcclusionMap {
  readonly faces: readonly WallOccluderFace[];
  /** 1-based face id per native map pixel; 0 = no painted wall face. */
  readonly faceAt: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export type WallCameraDepthFn = (sceneY: number, z: number) => number;

/**
 * Build the compact wall-face index from the painted facade rectangles.
 * Faces are generated from the same `splitSpan`/door-gap geometry that paints
 * the backdrop, so door openings stay passable/transparent and never occlude.
 */
export function createWallOcclusionMap(
  width: number,
  height: number,
  faces: readonly WallOccluderFace[]
): WallOcclusionMap {
  if (faces.length > 255) {
    throw new RangeError(MAP_RUNTIME_ERRORS.tooManyWallOccluders(faces.length));
  }
  const faceAt = new Uint8Array(width * height);
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const x0 = Math.max(0, Math.round(f.x));
    const x1 = Math.min(width, Math.round(f.x) + Math.round(f.w));
    const y0 = Math.max(0, Math.round(f.y));
    const y1 = Math.min(height, Math.round(f.y) + Math.round(f.h));
    const id = i + 1;
    if (x1 <= x0 || y1 <= y0) continue;
    for (let y = y0; y < y1; y++) {
      faceAt.fill(id, y * width + x0, y * width + x1);
    }
  }
  return { faces, faceAt, width, height };
}

/**
 * Projected camera depth of a wall-face pixel. The facade is a vertical plane
 * at `face.baseY`; its height above the base is `baseY - mapY`, which lifts by
 * STACK_SQUASH in the ply2d orthographic camera (sinE = squash).
 */
export function wallFaceDepthForMapPixel(
  face: WallOccluderFace,
  mapY: number,
  mapHeight: number,
  cameraDepthOf: WallCameraDepthFn
): number {
  const ground = cameraDepthOf((face.baseY - mapHeight / 2) / STACK_SQUASH, 0);
  return ground + (face.baseY - mapY) * STACK_SQUASH;
}

/** Wall depth at an integer map pixel, or null when no painted wall covers it. */
export function wallFaceDepthAtPixel(
  occlusion: WallOcclusionMap,
  mapX: number,
  mapY: number,
  cameraDepthOf: WallCameraDepthFn
): number | null {
  const x = Math.floor(mapX);
  const y = Math.floor(mapY);
  if (x < 0 || y < 0 || x >= occlusion.width || y >= occlusion.height) return null;
  const id = occlusion.faceAt[y * occlusion.width + x];
  if (id === 0) return null;
  return wallFaceDepthForMapPixel(occlusion.faces[id - 1], y, occlusion.height, cameraDepthOf);
}

/**
 * True when a Character pixel with camera depth `characterDepth` is behind the
 * painted wall face at that map pixel. Equal depths are occluded (the
 * Character only wins when its depth is strictly greater, like the prop
 * z-buffer).
 */
export function wallOccludesAtPixel(
  occlusion: WallOcclusionMap,
  mapX: number,
  mapY: number,
  characterDepth: number,
  cameraDepthOf: WallCameraDepthFn
): boolean {
  const wallDepth = wallFaceDepthAtPixel(occlusion, mapX, mapY, cameraDepthOf);
  return wallDepth !== null && characterDepth <= wallDepth;
}

/** Convenience wrapper for MapDoc-sized callers/tests: resolve painted faces
 * lazily via `wallOccluderFaces` without importing backdrop (kept separate to
 * avoid a runtime cycle). */
export type WallOccluderFaceFactory = (doc: MapDoc) => WallOccluderFace[];
