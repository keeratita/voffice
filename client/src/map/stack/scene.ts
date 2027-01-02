// Stack scene assembly, placement, depth-sorted rendering and integer
// presentation.
//
// Layout: a native-pixel backdrop canvas under a
// ply2d stage. Voxel props expose cached span sprites with per-pixel depth; an
// empty live `__depth` sentinel forces cached blits through the stage z-buffer
// so props depth-test against each other. The stage holds opaque pixels; the
// backdrop is composited underneath only where the stage is transparent.

import { PLY2D, type BuiltVolume, type PlyScene, type SceneEntity, type Stage } from "./vendor/ply2d";
import { cacheFor, tabletopCacheFor } from "./cache";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";
import {
  assertIntegerScale,
  clonePixelBuffer,
  createPixelBuffer,
  type PixelBuffer,
  toRgbaBytes,
} from "./raster";
import {
  STACK_LIGHT,
  STACK_LIFT,
  STACK_OUTLINE_OPTS,
  STACK_SQUASH,
  model,
} from "./volumes";

export interface StackSceneOptions {
  /** Stage clear colour; 0 (transparent) lets the backdrop show through gaps. */
  background?: number;
  /** Prop floor shadow stamps are unused in the kit; keep false. */
  shadows?: boolean;
  outline?: boolean;
}

export interface StackPlaceOptions {
  z?: number;
  yaw?: number;
  radius?: number;
  /** Optional explicit bake-stage size override (rare; large set pieces). */
  cacheSize?: number;
  /** Lift exposed bottom-edge outline depth so tabletop props stay framed above their support. */
  liftBottomOutline?: boolean;
}

export interface StackPickHit {
  entity: SceneEntity | null;
  /** Depth stored in the stage z-buffer at the hit pixel. */
  depth: number;
}

export interface StackScene {
  readonly width: number;
  readonly height: number;
  readonly stage: Stage;
  place(id: string, volume: BuiltVolume, sx: number, sy: number, opts?: StackPlaceOptions): SceneEntity;
  get(id: string): SceneEntity | undefined;
  remove(id: string): boolean;
  list(): SceneEntity[];
  clear(): void;
  cameraDepthOf(y: number, z: number): number;
  /** Pixel-pick the last rendered prop stage (returns the owning entity). */
  pick(x: number, y: number): SceneEntity | null;
  /** Pixel-pick with the z-buffer depth at that pixel (for Character comparison). */
  pickHit(x: number, y: number): StackPickHit | null;
  /** Render the live stage and return a view over its typed-array buffers. */
  renderStage(): PixelBuffer;
  /** Render and composite over an optional backdrop into a fresh pipeline buffer. */
  renderFrame(backdrop?: PixelBuffer | null): PixelBuffer;
  render(): PixelBuffer;
}

const DEPTH_SENTINEL_ID = "__depth";
let depthSentinelVolume: BuiltVolume | null = null;

function heapSentinel(): BuiltVolume {
  if (!depthSentinelVolume) {
    // Empty voxel volume: paints nothing but keeps a live volume in the scene
    // so cached span-sprite blits always depth-test through the z-buffer.
    depthSentinelVolume = model(1, 1, 1, () => {});
  }
  return depthSentinelVolume;
}

export function stagePixelBuffer(stage: Stage): PixelBuffer {
  return { width: stage.aw, height: stage.ah, data: stage.buf32 };
}

function cachedSpritePixelDepth(
  sprite: import("./vendor/ply2d").SpanSprite,
  dx: number,
  dy: number
): { dz: number } | null {
  let off = 0;
  for (let r = 0; r < sprite.runCount; r++) {
    const ro = r * 3;
    const len = sprite.runs[ro + 2];
    if (sprite.runs[ro] === dy) {
      const rx = sprite.runs[ro + 1];
      if (dx >= rx && dx < rx + len) {
        return { dz: sprite.dz[off + (dx - rx)] };
      }
    }
    off += len;
  }
  return null;
}

export function createStackScene(
  width: number,
  height: number,
  opts: StackSceneOptions = {}
): StackScene {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(MAP_RUNTIME_ERRORS.sceneDimsPositiveInt(width, height));
  }
  const ply: PlyScene = PLY2D.createScene(width, height, {
    squash: STACK_SQUASH,
    lift: 1.0,
    background: opts.background ?? 0,
    outline: opts.outline ?? true,
    outlineOpts: STACK_OUTLINE_OPTS,
    shadows: opts.shadows ?? false,
    light: STACK_LIGHT,
  });

  const addDepthSentinel = () => {
    ply.add({
      id: DEPTH_SENTINEL_ID,
      volume: heapSentinel(),
      x: -1000,
      y: -950,
      z: 870,
      shadow: false,
      visible: true,
      radius: 0,
    });
  };
  addDepthSentinel();

  const place = (
    id: string,
    volume: BuiltVolume,
    sx: number,
    sy: number,
    placeOpts: StackPlaceOptions = {}
  ): SceneEntity => {
    const cacheOpts = placeOpts.cacheSize ? { size: placeOpts.cacheSize } : undefined;
    return ply.add({
      id,
      cache: placeOpts.liftBottomOutline
        ? tabletopCacheFor(volume, cacheOpts)
        : cacheFor(volume, cacheOpts),
      x: sx - width / 2,
      y: (sy - height / 2) / STACK_SQUASH,
      z: placeOpts.z ?? 0,
      yaw: placeOpts.yaw ?? 0,
      radius: placeOpts.radius ?? 8,
      shadow: false,
      visible: true,
    });
  };

  /** Pick against cached span sprites: stage idBuf
   * is zeroed for cached blits, so the scene walks its cached entities +
   * per-pixel depth stream. Falls back to stage.pick for live volumes. */
  const pickHitAt = (x: number, y: number): StackPickHit | null => {
    const ax = Math.round(x);
    const ay = Math.round(y);
    const ox = Math.floor(width * 0.5);
    const oy = Math.floor(height * 0.5);
    let best: StackPickHit | null = null;
    let bestD = -Infinity;
    for (const e of ply.list()) {
      if (e.id === DEPTH_SENTINEL_ID || !e.id || String(e.id).startsWith("__")) continue;
      if (!e.visible || !e.cache) continue;
      const sp = e.cache.get(e.yaw);
      if (sp.runCount === 0) continue;
      const cx = Math.round(ox + e.x);
      const cy = Math.round(oy + e.y * STACK_SQUASH - e.z * STACK_LIFT);
      const dx = ax - cx;
      const dy = ay - cy;
      if (dx < sp.minDx || dx > sp.maxDx || dy < sp.minDy || dy > sp.maxDy) continue;
      const pix = cachedSpritePixelDepth(sp, dx, dy);
      if (!pix) continue;
      const d = ply.camera.depthOf(e.y, e.z) + pix.dz;
      if (d > bestD) {
        bestD = d;
        best = { entity: e, depth: d };
      }
    }
    if (best) return best;
    // Non-cached/live volume stage pick fallback.
    const hit = ply.stage.pick(ax, ay);
    if (!hit) return null;
    const entity = ply.list().find((e) => e.pickId === hit.partId) ?? null;
    return { entity, depth: hit.depth };
  };

  const staged = (): PixelBuffer => {
    ply.render({ scale: 1 });
    return stagePixelBuffer(ply.stage);
  };

  const stackScene: StackScene = {
    width,
    height,
    get stage() {
      return ply.stage;
    },
    place,
    get: (id) => ply.get(id),
    remove: (id) => (id === DEPTH_SENTINEL_ID ? false : ply.remove(id)),
    list: () => ply.list().filter((entity) => entity.id !== DEPTH_SENTINEL_ID),
    clear() {
      ply.clear();
      addDepthSentinel();
    },
    cameraDepthOf: (y, z) => ply.camera.depthOf(y, z),
    pick: (x, y) => pickHitAt(x, y)?.entity ?? ply.pick(x, y),
    pickHit: (x, y) => pickHitAt(x, y),
    renderStage: staged,
    renderFrame(backdrop?: PixelBuffer | null): PixelBuffer {
      const stage = staged();
      return composeStackFrame(stage, backdrop);
    },
    render(): PixelBuffer {
      const stage = staged();
      return clonePixelBuffer(stage);
    },
  };
  return stackScene;
}

/** Composite a rendered stage over an optional backdrop buffer into fresh pixels.
 * Stage pixels are opaque or transparent; transparent stage pixels keep the backdrop. */
export function composeStackFrame(stage: PixelBuffer, backdrop?: PixelBuffer | null): PixelBuffer {
  if (!backdrop) return clonePixelBuffer(stage);
  if (backdrop.width !== stage.width || backdrop.height !== stage.height) {
    throw new RangeError(
      MAP_RUNTIME_ERRORS.backdropStageMismatch(
        backdrop.width,
        backdrop.height,
        stage.width,
        stage.height
      )
    );
  }
  const out = clonePixelBuffer(backdrop);
  for (let i = 0; i < stage.data.length; i++) {
    const px = stage.data[i] >>> 0;
    if (px >>> 24 === 255) out.data[i] = px;
    else if (px >>> 24 !== 0) {
      throw new RangeError(MAP_RUNTIME_ERRORS.partialAlphaStage);
    }
  }
  return out;
}

/** Compositing helper: create a transparent output buffer of scene size. */
export function createBackdropBuffer(width: number, height: number, fill = 0): PixelBuffer {
  return createPixelBuffer(width, height, fill);
}

let scratchCanvas: HTMLCanvasElement | null = null;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;
const imageDataCache = new WeakMap<HTMLCanvasElement, ImageData>();

function acquireImageData(canvas: HTMLCanvasElement, width: number, height: number): ImageData {
  let imageData = imageDataCache.get(canvas);
  if (!imageData || imageData.width !== width || imageData.height !== height) {
    imageData = new ImageData(width, height);
    imageDataCache.set(canvas, imageData);
  }
  return imageData;
}

/**
 * Present a native-pixel buffer onto a canvas at an integer zoom level.
 * Nearest-neighbour only: imageSmoothingEnabled is forced off and the native
 * buffer is put unscaled into ImageData, then integer-upscaled via drawImage.
 */
export function presentPixelBuffer(
  canvas: HTMLCanvasElement,
  buffer: PixelBuffer,
  scale = 1
): void {
  const k = assertIntegerScale(scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(MAP_RUNTIME_ERRORS.presentNeeds2dContext);
  const targetW = buffer.width * k;
  const targetH = buffer.height * k;
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;
  ctx.imageSmoothingEnabled = false;
  const targetCanvas = k === 1 ? canvas : (scratchCanvas ?? (scratchCanvas = document.createElement("canvas")));
  const imageData = acquireImageData(targetCanvas, buffer.width, buffer.height);
  if (IS_LITTLE_ENDIAN) {
    new Uint32Array(imageData.data.buffer).set(buffer.data);
  } else {
    imageData.data.set(toRgbaBytes(buffer));
  }
  if (k === 1) {
    ctx.putImageData(imageData, 0, 0);
    return;
  }
  const scratch = scratchCanvas!;
  if (scratch.width !== buffer.width) scratch.width = buffer.width;
  if (scratch.height !== buffer.height) scratch.height = buffer.height;
  const sctx = scratch.getContext("2d");
  if (!sctx) throw new Error(MAP_RUNTIME_ERRORS.presentScratchUnavailable);
  sctx.imageSmoothingEnabled = false;
  sctx.putImageData(imageData, 0, 0);
  ctx.drawImage(
    scratch,
    0,
    0,
    buffer.width,
    buffer.height,
    0,
    0,
    targetW,
    targetH
  );
}

/**
 * Present a native PixelBuffer as a fresh 1× Canvas2D texture source (no
 * smoothing, no scaling). The browser stack map uses this for Canvas2D
 * textures; tests guard on a 2D context being available.
 */
export function pixelBufferToCanvas(buffer: PixelBuffer): HTMLCanvasElement {
  if (typeof document === "undefined") {
    throw new Error(MAP_RUNTIME_ERRORS.bufferToCanvasNeedsDom);
  }
  const canvas = document.createElement("canvas");
  canvas.width = buffer.width;
  canvas.height = buffer.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(MAP_RUNTIME_ERRORS.bufferToCanvasNeeds2d);
  ctx.imageSmoothingEnabled = false;
  const rgba = toRgbaBytes(buffer);
  const imageData = ctx.createImageData
    ? ctx.createImageData(buffer.width, buffer.height)
    : new ImageData(buffer.width, buffer.height);
  imageData.data.set(rgba);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}
