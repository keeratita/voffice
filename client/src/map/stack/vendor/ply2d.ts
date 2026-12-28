// Typed seam around the pinned, unmodified ply2d global bundle.
// Only this module touches the vendor global (`window.PLY2D`); all stack
// modules import the typed API from here. See PINNED.md for version/license.

import "./ensureWindow";
import "./ply2d-global.js";

export interface BuiltVolume {
  name: string;
  w: number;
  l: number;
  h: number;
  pivot: number[];
  offset: number[];
  strideZ: number;
  occCount: number;
  palCount: number;
  palRgb: Uint8Array;
  vNorm: Int8Array | null;
  vMeta: Uint8Array | null;
  hasSpec: boolean;
  hasEmi: boolean;
  occ: Uint8Array;
  rgb: Uint8Array;
  norm: Float32Array;
  mat: Uint8Array;
  emi: Uint8Array;
}

export interface RawVolume {
  w: number;
  l: number;
  h: number;
  set(
    x: number,
    y: number,
    z: number,
    color: readonly number[],
    material?: number,
    emissive?: boolean
  ): RawVolume;
  clear(x: number, y: number, z: number): RawVolume;
  get(
    x: number,
    y: number,
    z: number
  ): { color: [number, number, number]; material: number; emissive: boolean } | null;
  fillBox(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    color: readonly number[],
    material?: number,
    emissive?: boolean
  ): RawVolume;
  fillSphere(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    color: readonly number[],
    material?: number,
    emissive?: boolean
  ): RawVolume;
  fillCylinder(
    cx: number,
    cy: number,
    z0: number,
    z1: number,
    radius: number,
    color: readonly number[],
    material?: number,
    emissive?: boolean
  ): RawVolume;
  mirrorX(): RawVolume;
  bevel(iterations?: number): RawVolume;
  recolor(
    fn: (
      x: number,
      y: number,
      z: number,
      state: {
        color: [number, number, number];
        material: number;
        emissive: boolean;
      }
    ) =>
      | { color?: readonly number[]; material?: number; emissive?: boolean }
      | null
      | undefined
  ): RawVolume;
  build(opts?: {
    name?: string;
    pivot?: readonly [number, number, number];
    offset?: readonly [number, number, number];
    normals?: boolean;
  }): BuiltVolume;
}

export interface Light {
  lx: number;
  ly: number;
  lz: number;
  hx: number;
  hy: number;
  hz: number;
  sinE: number;
  cosE: number;
  ambient: number;
  emissiveBoost: number;
}

export interface OutlineOpts {
  outlineCol?: number;
  creaseCol?: number;
  sliceRimCol?: number;
  creaseDepth?: number;
  isSpread?: boolean;
}

export interface Stage {
  aw: number;
  ah: number;
  buf32: Uint32Array;
  zBuf: Float32Array;
  idBuf: Uint16Array;
  shBuf: Uint8Array;
  emiBuf: Uint8Array;
  dirtyX0: number;
  dirtyY0: number;
  dirtyX1: number;
  dirtyY1: number;
  _dirtyAll: boolean;
  markDirty(x0: number, y0: number, x1: number, y1: number): void;
  clear(color?: number): void;
  clearFull(color?: number): void;
  setPixel(
    x: number,
    y: number,
    color: number,
    depth: number,
    partId?: number,
    emissive?: number
  ): boolean;
  pick(
    x: number,
    y: number
  ): { partId: number; sliceId: number; rawId: number; depth: number; emissive: boolean; x: number; y: number } | null;
}

export interface SpanSprite {
  runCount: number;
  runs: Int16Array | Int32Array;
  px: Uint32Array;
  dz: Float32Array;
  minDx: number;
  minDy: number;
  maxDx: number;
  maxDy: number;
}

export interface TurntableCache {
  steps: number;
  get(angleRad: number): SpanSprite;
  clear(): void;
  stats(): { hits: number; misses: number; steps: number };
}

export interface SceneCamera {
  x: number;
  y: number;
  vx: number;
  vy: number;
  squash: number;
  lift: number;
  sinE: number;
  cosE: number;
  bounds: { minX: number; maxX: number; minY: number; maxY: number } | null;
  quantizedOrigin(width: number, height: number, scale: number): {
    originX: number;
    originY: number;
    offsetX: number;
    offsetY: number;
  };
  project(x: number, y: number, z: number, width: number, height: number): { x: number; y: number; depth: number };
  unproject(x: number, y: number, z: number, width: number, height: number): [number, number];
  depthOf(y: number, z: number): number;
  follow(targetX: number, targetY: number, dt: number): void;
  snap(x: number, y: number): void;
}

export interface SceneEntityInit {
  id?: string;
  volume?: BuiltVolume;
  cache?: TurntableCache;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  radius?: number;
  shadow?: boolean;
  visible?: boolean;
  swayX?: number;
  swayY?: number;
  sliceSpread?: number;
  data?: Record<string, unknown>;
}

export interface SceneEntity {
  id: string | undefined;
  pickId: number;
  volume: BuiltVolume | undefined;
  cache: TurntableCache | undefined;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  radius: number;
  shadow: boolean;
  visible: boolean;
  swayX: number;
  swayY: number;
  sliceSpread: number;
  data: Record<string, unknown>;
}

export interface PlyScene {
  stage: Stage;
  camera: SceneCamera;
  light: Light;
  background: number;
  outline: boolean;
  outlineOpts: OutlineOpts | undefined;
  shadows: boolean;
  planeHysteresis: number;
  add(entity: SceneEntityInit): SceneEntity;
  remove(id: string): boolean;
  get(id: string): SceneEntity | undefined;
  list(): SceneEntity[];
  clear(): void;
  pick(x: number, y: number): SceneEntity | null;
  render(opts?: {
    scale?: number;
    onBeforeEntities?: (stage: Stage, originX: number, originY: number) => void;
    onAfterOutlines?: (stage: Stage, originX: number, originY: number) => void;
  }): { originX: number; originY: number; offsetX: number; offsetY: number };
  resize(width: number, height: number): void;
}

export interface Ply2dApi {
  createVolume(w: number, l: number, h: number): RawVolume;
  packRgba(r: number, g: number, b: number, a?: number): number;
  makeLight(
    direction?: readonly [number, number, number],
    elevationSine?: number,
    opts?: { ambient?: number; emissiveBoost?: number }
  ): Light;
  MAT_MATTE: number;
  MAT_SATIN: number;
  createScene(
    width: number,
    height: number,
    opts?: {
      squash?: number;
      lift?: number;
      background?: number;
      outline?: boolean;
      outlineOpts?: OutlineOpts;
      shadows?: boolean;
      planeHysteresis?: number;
      light?: Light;
    }
  ): PlyScene;
  drawVolumeInverse(
    stage: Stage,
    volume: BuiltVolume,
    xform: {
      M: number[];
      bx: number;
      by: number;
      bz: number;
      partId?: number;
      swayX?: number;
      swayY?: number;
      sliceSpread?: number;
    },
    opts: {
      originX: number;
      originY: number;
      squash: number;
      lift: number;
      light: Light;
      planeHysteresis?: number;
    }
  ): void;
  applyOutlines(stage: Stage, opts?: OutlineOpts): void;
  createStage(width: number, height: number): Stage;
  rotZXY(angleZ: number, angleX: number, angleY: number): number[];
  createTurntableCache(
    bake: (stage: Stage, angle: number, anchorX: number, anchorY: number) => void,
    opts?: {
      steps?: number;
      size?: number;
      anchorX?: number;
      anchorY?: number;
      outline?: boolean;
      outlineOpts?: OutlineOpts;
    }
  ): TurntableCache;
  bakeSpanSprite(stage: Stage, anchorX: number, anchorY: number, fallbackDepth?: number): SpanSprite;
  blitCachedSprite(
    stage: Stage,
    sprite: SpanSprite,
    anchorX: number,
    anchorY: number,
    depth?: number,
    opts?: { ignoreZ?: boolean }
  ): void;
}

const root = globalThis as unknown as { PLY2D?: Ply2dApi };

if (!root.PLY2D) {
  throw new Error("vendored ply2d runtime did not initialise (missing window/globalThis)");
}

export const PLY2D: Ply2dApi = root.PLY2D;
