// Voxel volume helpers for the stack runtime.
// `model` / `box` volume pair for the typed,
// vendored ply2d API. Every box is built from a named palette
// token; volumes always request normals so cel shading and outlines bake
// deterministically.

import { PLY2D, type BuiltVolume, type RawVolume } from "./vendor/ply2d";
import { packColor, tokenRgb, type StackToken } from "./palette";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export const STACK_SQUASH = 0.68;
export const STACK_LIFT = 1;
export const TURNTABLE_STEPS = 16;

export const STACK_OUTLINE_OPTS = {
  outlineCol: packColor(tokenRgb("outline")),
  creaseCol: packColor(tokenRgb("inkDark")),
} as const;

export const STACK_LIGHT = PLY2D.makeLight([-0.52, -0.4, 0.75], STACK_SQUASH, {
  ambient: 1.04,
  emissiveBoost: 1.005,
});

export type VolumeBuilder = (b: RawVolume) => void;

/** Build a voxel volume with normals enabled (default centre-xy pivot). */
export function model(
  w: number,
  l: number,
  h: number,
  build: VolumeBuilder,
  pivot?: readonly [number, number, number]
): BuiltVolume {
  if (!Number.isInteger(w) || !Number.isInteger(l) || !Number.isInteger(h) || w <= 0 || l <= 0 || h <= 0) {
    throw new RangeError(MAP_RUNTIME_ERRORS.modelDimsPositiveInt(w, l, h));
  }
  const volume = PLY2D.createVolume(w, l, h);
  build(volume);
  return volume.build({ normals: true, ...(pivot ? { pivot: [pivot[0], pivot[1], pivot[2]] } : {}) });
}

/** Fill one inclusive voxel box from a palette token (MAT_MATTE, optional emissive). */
export function box(
  b: RawVolume,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  token: StackToken,
  emissive = false
): void {
  b.fillBox(x0, y0, z0, x1, y1, z1, tokenRgb(token), PLY2D.MAT_MATTE, emissive);
}
