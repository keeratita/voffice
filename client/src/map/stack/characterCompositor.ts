// Layered 2D Character compositor — composition contract:
//   structural layers bottom → shoes → top → head (skirt bottom sits above
//   shoes so its hem covers boot cuffs), a single 4-neighbour union ink
//   outline, accessory overlays (glasses then hat) above the outline, then
//   runtime palette recolouring cached per local frame and keyed by the full
//   look (so a look change misses the cache and recomputes the palette map).
//
// Every pixel stays a packed opaque/transparent 32-bit value: no blending, no
// fractional alpha. The compositor is DOM/Canvas-free; presentation and the
// Canvas2D stack scene consume its PixelBuffers.

import {
  CHARACTER_COMPOSED_FRAME_COUNT,
  CHARACTER_FRAME_HEIGHT,
  CHARACTER_FRAME_WIDTH,
  CHARACTER_LOCAL_FRAME_COUNT,
  CHARACTER_META,
  accessoryLayerBase,
  bottomLayerBase,
  characterLookKey,
  headLayerBase,
  localFrameIndex,
  paletteByGroup,
  sanitizeCharacterLook,
  seatedLocalFrameIndex,
  shoeLayerBase,
  structuralLayerOrder,
  topLayerBase,
  type CharacterCatalog,
  type CharacterLook,
  type CharacterPaletteGroup,
  type CharacterSheetMeta,
} from "../character/catalog";
import { packColor, type Rgb } from "./palette";
import {
  assertIntegerScale,
  createPixelBuffer,
  toRgbaBytes,
  type PixelBuffer,
} from "./raster";
import { STACK_SQUASH } from "./volumes";
import type { SeatFixture } from "./layoutFixtures";
import type { Stage } from "./vendor/ply2d";
import { MAP_CHARACTER_ERRORS } from "../mapMessages";

/** Standing Character depth bias against the stack z-buffer. */
export const CHARACTER_DEPTH_BIAS = 0.25;
/**
 * Cushion-clearing seated depth bias: used for south-facing seats, side-facing
 * (east/west) seats, and backless seats in any facing (bar stools, communal
 * benches). In all of these cases no backrest sits between the camera and the
 * sitter, so the complete seated pose (lap, legs, shoes) must draw cleanly on
 * top of the cushion instead of sinking into the seat.
 */
export const CHARACTER_SEAT_DEPTH_BIAS = 20.0;
/**
 * North-facing backed-seat depth bias. Here the backrest sits directly between
 * the south camera and the sitter; this bias keeps the head and
 * shoulders visible above the backrest while naturally occluding the lower
 * back/legs instead of pasting the full back pose over the seat back.
 */
export const CHARACTER_BACK_SEAT_DEPTH_BIAS = 3.0;
/** Seated butt contact height above the seat's base layer (12). */
export const CHARACTER_SEAT_CONTACT_Z = 12;

/** Direction- and backrest-aware seated bias: only north-facing seats with a
 * backrest use the backrest-occlusion bias; south, side-facing (E/W), and
 * backless seats (stools/communal benches) use the cushion-clearing bias so
 * the Character's legs and shoes are never tucked into the seat. */
export function seatDepthBiasFor(
  facing: SeatFixture["facing"],
  hasBackrest = true
): number {
  return facing === "north" && hasBackrest
    ? CHARACTER_BACK_SEAT_DEPTH_BIAS
    : CHARACTER_SEAT_DEPTH_BIAS;
}

export type CharacterDir = "S" | "N" | "E" | "W";
export type CharacterDrawDir = "E" | "W";

export interface CharacterAtlas {
  readonly meta: CharacterSheetMeta;
  readonly width: number;
  readonly height: number;
  readonly frameW: number;
  readonly frameH: number;
  readonly cols: number;
  /** Decode one local-frame cell (columns/rows of 32×46 cells) lazily. */
  getCell(frameIndex: number): PixelBuffer;
}

/**
 * Wrap a decoded baked character sheet (`character_sheet.png`) + its baked
 * metadata into the compositor's cell source. Cells are extracted lazily and
 * cached; validating the sheet dimensions here keeps baked/runtime drift loud.
 */
export function createCharacterAtlas(
  meta: CharacterSheetMeta,
  sheet: PixelBuffer
): CharacterAtlas {
  if (sheet.width !== meta.width || sheet.height !== meta.height) {
    throw new RangeError(
      MAP_CHARACTER_ERRORS.sheetSizeMismatch(sheet.width, sheet.height, meta.width, meta.height)
    );
  }
  if (meta.frameW !== CHARACTER_FRAME_WIDTH || meta.frameH !== CHARACTER_FRAME_HEIGHT) {
    throw new RangeError(
      MAP_CHARACTER_ERRORS.cellSizeMismatch(
        meta.frameW,
        meta.frameH,
        CHARACTER_FRAME_WIDTH,
        CHARACTER_FRAME_HEIGHT
      )
    );
  }
  if (meta.frameCount < CHARACTER_LOCAL_FRAME_COUNT * 50) {
    throw new RangeError(MAP_CHARACTER_ERRORS.tooFewFrames(meta.frameCount));
  }
  const packedCount = meta.packedFrameCount ?? meta.frameCount;
  const cells = new Map<number, PixelBuffer>();
  const getCell = (frameIndex: number): PixelBuffer => {
    if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= meta.frameCount) {
      throw new RangeError(MAP_CHARACTER_ERRORS.frameIndexOutOfRange(frameIndex));
    }
    const packedIndex = meta.frameMap ? meta.frameMap[frameIndex] : frameIndex;
    if (!Number.isInteger(packedIndex) || packedIndex < 0 || packedIndex >= packedCount) {
      throw new RangeError(MAP_CHARACTER_ERRORS.packedFrameIndexOutOfRange(packedIndex));
    }
    const hit = cells.get(packedIndex);
    if (hit) return hit;
    const sx = (packedIndex % meta.cols) * meta.frameW;
    const sy = Math.floor(packedIndex / meta.cols) * meta.frameH;
    const cell = createPixelBuffer(meta.frameW, meta.frameH, 0);
    const w = meta.frameW;
    const h = meta.frameH;
    for (let y = 0; y < h; y++) {
      const srcRow = (sy + y) * sheet.width + sx;
      const dstRow = y * w;
      for (let x = 0; x < w; x++) {
        cell.data[dstRow + x] = sheet.data[srcRow + x];
      }
    }
    cells.set(packedIndex, cell);
    return cell;
  };
  return {
    meta,
    width: meta.width,
    height: meta.height,
    frameW: meta.frameW,
    frameH: meta.frameH,
    cols: meta.cols,
    getCell,
  };
}

/** Packed base-palette colour table from baked metadata. */
function basePaletteColors(meta: CharacterSheetMeta): Map<string, number> {
  const out = new Map<string, number>();
  for (const [token, rgb] of Object.entries(meta.basePalette)) {
    out.set(token, packColor(rgb as Rgb));
  }
  return out;
}

/**
 * Runtime palette lookup: maps each base-palette packed pixel colour of a
 * palette group to the chosen palette ramp's packed colour. Only tokens that
 * have a group key are remapped; special colours (ink outline, etc.) stay as
 * authored in the base palette.
 */
export function recolorMapFor(
  look: CharacterLook,
  meta: CharacterSheetMeta = CHARACTER_META
): Map<number, number> {
  const catalog: CharacterCatalog = meta.customization;
  const base = basePaletteColors(meta);
  const map = new Map<number, number>();
  for (const groupName of Object.keys(catalog.groups) as CharacterPaletteGroup[]) {
    const group = catalog.groups[groupName];
    if (!group) continue;
    const palette = paletteByGroup(groupName, look[groupName], catalog);
    if (!palette) {
      throw new Error(MAP_CHARACTER_ERRORS.unknownGroupPalette(groupName, look[groupName]));
    }
    // Group keys map index-for-index onto each palette ramp (ordering authored in sheet metadata).
    if (group.keys.length !== palette.ramp.length) {
      throw new Error(
        MAP_CHARACTER_ERRORS.paletteRampMismatch(
          groupName,
          palette.id,
          palette.ramp.length,
          group.keys.length
        )
      );
    }
    group.keys.forEach((key, i) => {
      const src = base.get(key);
      const ramp = palette.ramp[i];
      if (src === undefined) {
        throw new Error(MAP_CHARACTER_ERRORS.paletteKeyMissing(groupName, key));
      }
      if (!ramp) throw new Error(MAP_CHARACTER_ERRORS.paletteRampMissing(groupName, palette.id, i));
      map.set(src, packColor(ramp as unknown as Rgb));
    });
  }
  return map;
}

let scratchPreviewCanvas: HTMLCanvasElement | null = null;

interface CachedLook {
  readonly key: string;
  readonly look: CharacterLook;
  readonly recolor: ReadonlyMap<number, number>;
  readonly frames: Array<PixelBuffer | undefined>;
}

export interface CharacterCacheStats {
  looks: number;
  frames: number;
  hits: number;
  misses: number;
}

/**
 * Look-keyed frame cache. `getFrame(look, localFrame)` sanitizes the look,
 * derives its canonical key (`c2…`; legacy `c1…` still decodes) and caches composed frames per look;
 * changing any look field selects a different cache entry and recomputes the
 * palette recolour map — equivalent to invalidation on the single
 * `heroFrameCache` without leaking stale cells.
 */
export class CharacterCompositor {
  readonly atlas: CharacterAtlas;
  private readonly meta: CharacterSheetMeta;
  private readonly catalog: CharacterCatalog;
  private readonly base: Map<string, number>;
  private readonly lookCache = new Map<string, CachedLook>();
  private readonly lookKeyMemo = new WeakMap<object, string>();
  private readonly maxLooks: number;
  private hits = 0;
  private misses = 0;

  constructor(atlas: CharacterAtlas, opts: { maxLooks?: number } = {}) {
    this.atlas = atlas;
    this.meta = atlas.meta;
    this.catalog = this.meta.customization;
    this.base = basePaletteColors(this.meta);
    this.maxLooks = Math.max(1, opts.maxLooks ?? 128);
  }

  /** Effective meta/cell dimensions (mirrors baked atlas contract). */
  get frameWidth(): number {
    return this.meta.frameW;
  }

  get frameHeight(): number {
    return this.meta.frameH;
  }

  /** Allocation-free cache lookup for the hot render path. */
  private resolveEntry(lookRaw: CharacterLook): CachedLook {
    const memoKey = this.lookKeyMemo.get(lookRaw);
    if (memoKey) {
      const hit = this.lookCache.get(memoKey);
      if (hit) {
        // refresh LRU order
        this.lookCache.delete(memoKey);
        this.lookCache.set(memoKey, hit);
        return hit;
      }
    }
    const look = sanitizeCharacterLook(lookRaw, this.catalog);
    const key = characterLookKey(look, this.catalog);
    let entry = this.lookCache.get(key);
    if (entry) {
      this.lookCache.delete(key);
      this.lookCache.set(key, entry);
    } else {
      entry = {
        key,
        look,
        recolor: recolorMapFor(look, this.meta),
        frames: new Array<PixelBuffer | undefined>(CHARACTER_COMPOSED_FRAME_COUNT),
      };
      this.lookCache.set(key, entry);
      while (this.lookCache.size > this.maxLooks) {
        const oldest = this.lookCache.keys().next().value;
        if (oldest === undefined) break;
        this.lookCache.delete(oldest);
      }
    }
    this.lookKeyMemo.set(lookRaw, key);
    return entry;
  }

  /** Resolved (sanitized) look lookup / palette map for tests + previews. */
  resolveLook(lookRaw: CharacterLook): CachedLook & { recolorMap: ReadonlyMap<number, number> } {
    const entry = this.resolveEntry(lookRaw);
    return { ...entry, recolorMap: entry.recolor };
  }

  /** Compose (or return cached) one local frame of a Character look. */
  getFrame(lookRaw: CharacterLook, localFrame: number): PixelBuffer {
    if (
      !Number.isInteger(localFrame) ||
      localFrame < 0 ||
      localFrame >= CHARACTER_COMPOSED_FRAME_COUNT
    ) {
      throw new RangeError(
        MAP_CHARACTER_ERRORS.localFrameOutOfRange(CHARACTER_COMPOSED_FRAME_COUNT - 1, localFrame)
      );
    }
    const entry = this.resolveEntry(lookRaw);
    const existing = entry.frames[localFrame];
    if (existing) {
      this.hits++;
      return existing;
    }
    this.misses++;
    const composed = this.composeFrame(entry.look, localFrame, entry.recolor);
    const cached = this.lookCache.get(entry.key);
    if (cached) cached.frames[localFrame] = composed;
    return composed;
  }

  /** Raw composition without touching the global cache (deterministic oracle). */
  composeFrame(
    lookRaw: CharacterLook,
    localFrame: number,
    recolor?: ReadonlyMap<number, number>
  ): PixelBuffer {
    if (
      !Number.isInteger(localFrame) ||
      localFrame < 0 ||
      localFrame >= CHARACTER_COMPOSED_FRAME_COUNT
    ) {
      throw new RangeError(
        MAP_CHARACTER_ERRORS.localFrameOutOfRange(CHARACTER_COMPOSED_FRAME_COUNT - 1, localFrame)
      );
    }
    const look = sanitizeCharacterLook(lookRaw, this.catalog);
    const fw = this.meta.frameW;
    const fh = this.meta.frameH;
    const size = fw * fh;
    const out = new Uint32Array(size);

    const layerCell = (base: number | null, frame = localFrame): PixelBuffer | null =>
      base == null ? null : this.atlas.getCell(base + frame);
    const merge = (cell: PixelBuffer | null): void => {
      if (!cell) return;
      const data = cell.data;
      for (let i = 0; i < size; i++) {
        const px = data[i];
        if (px >>> 24) out[i] = px;
      }
    };

    const headBase = headLayerBase(look, this.meta);
    const topBase = topLayerBase(look.topStyle, this.meta, look.gender);
    const bottomBase = bottomLayerBase(look.bottomStyle, this.meta, look.gender);
    const shoeBase = shoeLayerBase(look.shoeStyle, this.meta, look.gender);
    const bases: Record<"bottom" | "shoes" | "top" | "head", number> = {
      bottom: bottomBase,
      shoes: shoeBase,
      top: topBase,
      head: headBase,
    };
    for (const key of structuralLayerOrder(look)) merge(layerCell(bases[key]));

    // Union ink outline around the merged structural silhouette (4-neighbour).
    const ink = this.base.get("ink");
    if (ink === undefined) throw new Error(MAP_CHARACTER_ERRORS.basePaletteMissingInk);
    const src = out.slice();
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        const i = y * fw + x;
        if (src[i] >>> 24) continue;
        const n =
          (x > 0 && src[i - 1] >>> 24) ||
          (x < fw - 1 && src[i + 1] >>> 24) ||
          (y > 0 && src[i - fw] >>> 24) ||
          (y < fh - 1 && src[i + fw] >>> 24);
        if (n) out[i] = ink;
      }
    }

    const overlays: Array<PixelBuffer | null> = [];
    if (look.glassesStyle > 0) {
      overlays.push(layerCell(accessoryLayerBase("glasses", look.glassesStyle, this.meta)));
    }
    if (look.hatStyle > 0) {
      overlays.push(layerCell(accessoryLayerBase("hat", look.hatStyle, this.meta)));
    }
    for (const overlay of overlays) merge(overlay);

    const palette = recolor ?? recolorMapFor(look, this.meta);
    if (palette.size) {
      for (let i = 0; i < size; i++) {
        const px = out[i];
        if (px >>> 24) {
          const mapped = palette.get(px);
          if (mapped !== undefined) out[i] = mapped;
        }
      }
    }
    return { width: fw, height: fh, data: out };
  }

  /** Deterministic local frame for a walk/stand state. */
  frameFor(
    look: CharacterLook,
    dir: CharacterDir,
    motion: "stand" | "walk",
    walkFrame = 0
  ): PixelBuffer {
    return this.getFrame(look, localFrameIndex(dir, motion, walkFrame, this.meta));
  }

  /** Seated frame anchored to a seat's facing (south/front vs back pose). */
  frameForSeat(look: CharacterLook, seat: SeatFixture): PixelBuffer {
    return this.getFrame(look, seatedLocalFrameIndex(seat.facing, this.meta));
  }

  cacheStats(): CharacterCacheStats {
    let frames = 0;
    for (const entry of this.lookCache.values()) {
      for (const frame of entry.frames) if (frame) frames++;
    }
    return { looks: this.lookCache.size, frames, hits: this.hits, misses: this.misses };
  }

  resetCacheStats(): void {
    this.hits = 0;
    this.misses = 0;
  }

  clearCache(): void {
    this.lookCache.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

// Placement and depth.

export interface CharacterShadowPose {
  /** Shadow is drawn only while standing. */
  visible: boolean;
  /** Map-space centre of the contact shadow (`cx = left + 16`, symmetric around cell center 15.5). */
  cx: number;
  /** Map-space baseline row directly beneath the shoes (`round(pose.y)`, cell row 39). */
  cy: number;
  /** Horizontal half-width in native map pixels (wider in S/N, tighter in E/W). */
  rx: number;
  /** Vertical half-height in native map pixels. */
  ry: number;
}

export interface CharacterShadowDot {
  x: number;
  y: number;
  /** Inner sole-contact pixel (`wallBase`) vs outer soft rim (`shadowDark`). */
  core: boolean;
}

export interface CharacterPoseInput {
  x: number;
  y: number;
  dir: CharacterDir;
  moving: boolean;
  /** Continuous walk cycle phase; floor(phase) % 8 picks the walk frame. */
  walkPhase?: number;
  /** Current seated seat, or null when standing/walking. */
  seated: SeatFixture | null;
  /** Linear 0..1 progress while gliding into `seated`. */
  glideT?: number | null;
  /** Starting standing position of the current glide (for anchor blending). */
  glideFromX?: number;
  glideFromY?: number;
}

export interface CharacterRenderSpec {
  localFrame: number;
  /** Integer map-pixel top-left of the 32×46 cell in the composed frame. */
  left: number;
  top: number;
  seated: boolean;
  /** Per-cell-row depth value for the stage z-buffer test. */
  depthAt(r: number): number;
  shadow: CharacterShadowPose;
}

export type CameraDepthFn = (sceneY: number, z: number) => number;

/** Camera depth for a map-space ground y (matches StackScene.cameraDepthOf). */
export function groundDepthFor(
  mapY: number,
  mapHeight: number,
  cameraDepthOf: CameraDepthFn
): number {
  return cameraDepthOf((mapY - mapHeight / 2) / STACK_SQUASH, 0);
}

/**
 * Resolve the Character render placement + per-row z-depth:
 *  - standing: left = round(x)-16, top = round(y+2)-standAnchorRow,
 *    depth(r) = groundDepth + (standAnchorRow-r)*squash + 0.25;
 *  - seated: anchor at seat.sitX/sitY - sitContactRow,
 *    depth(r) = groundDepth + (surfaceZ + max(0, sitContactRow-r))*squash + 0.25
 *    + seatDepthBiasFor(seat.facing, seat.hasBackrest ?? true) — legs/shoes
 *    below sitContactRow stay at cushion surface height surfaceZ instead of
 *    dropping beneath the cushion into the seat body, and only north-facing
 *    backed seats keep the 3.0 backrest-occlusion bias while south/side/backless
 *    seats clear the cushion with 20.0;
 *  - gliding into a seat blends the standing anchor toward the seated anchor
 *    with an ease-out curve and snaps under reduced motion (`glideT=1`).
 * A floor shadow exists only while standing.
 *
 * `MutableCharacterRenderSpec` is the allocation-free hot-path form: the
 * OfficeScene keeps one instance per avatar and calls `update(...)` in place
 * whenever the memoized pose/frame key changes. `characterRenderSpec(...)`
 * returns a fresh instance for pure callers/tests.
 */
export class MutableCharacterRenderSpec implements CharacterRenderSpec {
  localFrame = 0;
  left = 0;
  top = 0;
  seated = false;
  readonly shadow: CharacterShadowPose = { visible: false, cx: 0, cy: 0, rx: 7, ry: 2 };

  private groundDepth = 0;
  private depthMode: 0 | 1 = 0;
  private standAnchorRow = 41;
  private sitContactRow = 18;
  private seatTopZ = 0;
  private seatBias = 0;

  depthAt(r: number): number {
    if (this.depthMode === 1) {
      return (
        this.groundDepth +
        (this.seatTopZ + Math.max(0, this.sitContactRow - r)) * STACK_SQUASH +
        CHARACTER_DEPTH_BIAS +
        this.seatBias
      );
    }
    return (
      this.groundDepth + (this.standAnchorRow - r) * STACK_SQUASH + CHARACTER_DEPTH_BIAS
    );
  }

  update(
    pose: CharacterPoseInput,
    meta: CharacterSheetMeta,
    cameraDepthOf: CameraDepthFn,
    mapHeight: number
  ): this {
    const halfW = Math.floor(meta.frameW / 2);
    const groundDepth = groundDepthFor(pose.y, mapHeight, cameraDepthOf);
    this.groundDepth = groundDepth;
    this.standAnchorRow = meta.standAnchorRow;
    this.sitContactRow = meta.sitContactRow;
    this.shadow.cx = Math.round(pose.x);
    this.shadow.cy = Math.round(pose.y);
    const seat = pose.seated;
    if (seat) {
      const localFrame = seatedLocalFrameIndex(seat.facing, meta);
      let left = Math.round(seat.sitX) - halfW;
      let top = Math.round(seat.sitY) - meta.sitContactRow;
      if (pose.glideT != null && pose.glideT >= 0 && pose.glideT < 1) {
        const fromX = pose.glideFromX ?? pose.x;
        const fromY = pose.glideFromY ?? pose.y;
        const sx0 = Math.round(fromX) - halfW;
        const sy0 = Math.round(fromY + 2) - meta.standAnchorRow;
        const t = Math.min(1, Math.max(0, pose.glideT));
        const k = 1 - (1 - t) * (1 - t);
        left = sx0 + (left - sx0) * k;
        top = sy0 + (top - sy0) * k;
      }
      this.localFrame = localFrame;
      this.left = Math.round(left);
      this.top = Math.round(top);
      this.seated = true;
      this.shadow.visible = false;
      this.shadow.rx = 7;
      this.shadow.ry = 2;
      this.depthMode = 1;
      this.seatTopZ = seat.surfaceZ ?? (CHARACTER_SEAT_CONTACT_Z + seat.sitZ);
      this.seatBias = seatDepthBiasFor(seat.facing, seat.hasBackrest ?? true);
      return this;
    }
    const dir: CharacterDir = meta.frames[pose.dir] ? pose.dir : "S";
    const walkFrame = pose.moving
      ? ((Math.floor(pose.walkPhase ?? 0) % 8) + 8) % 8
      : 0;
    const localFrame = localFrameIndex(dir, pose.moving ? "walk" : "stand", walkFrame, meta);
    this.localFrame = localFrame;
    this.left = Math.round(pose.x) - halfW;
    this.top = Math.round(pose.y + 2) - meta.standAnchorRow;
    this.seated = false;
    const sideView = dir === "E" || dir === "W";
    this.shadow.visible = true;
    this.shadow.rx = sideView ? (pose.moving ? 6 : 5) : 7;
    this.shadow.ry = 2;
    this.depthMode = 0;
    return this;
  }
}

export function characterRenderSpec(
  pose: CharacterPoseInput,
  meta: CharacterSheetMeta,
  cameraDepthOf: CameraDepthFn,
  mapHeight: number
): CharacterRenderSpec {
  return new MutableCharacterRenderSpec().update(pose, meta, cameraDepthOf, mapHeight);
}

/**
 * Absolute map-pixel shadow span rows. Uses an even horizontal span
 * `[cx - half, cx + half - 1]` so the shadow is symmetrically aligned with the
 * Character's 15.5 cell centre (where `cx = left + 16`).
 */
export function characterShadowPixels(
  pose: CharacterShadowPose,
  rx = pose.rx ?? 7,
  ry = pose.ry ?? 2
): Array<{ x: number; y0: number; x1: number; y: number }> {
  if (!pose.visible) return [];
  const rows: Array<{ x: number; y0: number; x1: number; y: number }> = [];
  for (let dy = -ry; dy <= ry; dy++) {
    const ratio = Math.max(0, 1 - (dy * dy) / (ry * ry + 0.45));
    const half = Math.round(rx * Math.sqrt(ratio));
    if (half <= 0) continue;
    rows.push({
      x: pose.cx - half,
      y0: pose.cy + dy,
      x1: pose.cx + half - 1,
      y: pose.cy + dy,
    });
  }
  return rows;
}

/**
 * World-locked 50% checker-dithered contact shadow pixels matching the map's
 * furniture shadows (`paintGroundContactShadow`): soft warm `wallBase` inner
 * sole contact core + `shadowDark` outer rim so the shadow blends naturally
 * with furniture shadows while remaining readable on every floor (oak wood,
 * sand rugs, coloured carpets, and dark café terrazzo) with 0 partial-alpha.
 */
export function characterShadowDots(
  pose: CharacterShadowPose,
  rx = pose.rx ?? 7,
  ry = pose.ry ?? 2
): CharacterShadowDot[] {
  if (!pose.visible) return [];
  const dots: CharacterShadowDot[] = [];
  const centerX = pose.cx - 0.5;
  const rxSafe = Math.max(1, rx);
  const rySafe = Math.max(1, ry);
  for (const row of characterShadowPixels(pose, rx, ry)) {
    const dy = row.y - pose.cy;
    for (let mx = row.x; mx <= row.x1; mx++) {
      if (((mx + row.y) & 1) !== 0) continue;
      const dxn = (mx - centerX) / rxSafe;
      const dyn = dy / rySafe;
      dots.push({ x: mx, y: row.y, core: dxn * dxn + dyn * dyn < 0.55 });
    }
  }
  return dots;
}

/**
 * Write a composed Character frame into a live stack Stage with per-pixel
 * depth-vs-z-buffer: pixels win only when the
 * Character's row depth is greater than the existing prop z, so furniture
 * occludes a Character standing behind it and the head remains visible over
 * lower silhouettes. `idBuf` stays 0 (Characters are picked separately via
 * `pickCharacterDepth` + the Scene's character list).
 */
export function writeCharacterIntoStage(
  stage: Pick<Stage, "aw" | "ah" | "buf32" | "zBuf" | "idBuf" | "emiBuf" | "markDirty">,
  spec: CharacterRenderSpec,
  cell: PixelBuffer
): void {
  const fw = cell.width;
  const fh = cell.height;
  const left = Math.round(spec.left);
  const top = Math.round(spec.top);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let r = 0; r < fh; r++) {
    const py = top + r;
    if (py < 0 || py >= stage.ah) continue;
    const d = spec.depthAt(r);
    const rowOff = r * fw;
    for (let c = 0; c < fw; c++) {
      const raw = cell.data[rowOff + c];
      if ((raw >>> 24) === 0) continue;
      const px = left + c;
      if (px < 0 || px >= stage.aw) continue;
      const i = py * stage.aw + px;
      if (d > stage.zBuf[i]) {
        stage.buf32[i] = raw;
        stage.zBuf[i] = d;
        stage.idBuf[i] = 0;
        stage.emiBuf[i] = 0;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (maxX >= minX && maxY >= minY) stage.markDirty(minX, minY, maxX, maxY);
}

/** Depth at a map-pixel for picking/tooltips, or null if not on an opaque
 * Character pixel. Uses the same rounded cell placement as the stage write. */
export function pickCharacterDepth(
  spec: CharacterRenderSpec,
  cell: PixelBuffer,
  mapX: number,
  mapY: number
): number | null {
  const c = Math.round(mapX) - Math.round(spec.left);
  const r = Math.round(mapY) - Math.round(spec.top);
  if (c < 0 || r < 0 || c >= cell.width || r >= cell.height) return null;
  if ((cell.data[r * cell.width + c] >>> 24) === 0) return null;
  return spec.depthAt(r);
}

/** Draw one composed cell onto a 2D canvas at integer scale (crisp pixels). */
export function drawCharacterCell(
  ctx: CanvasRenderingContext2D,
  cell: PixelBuffer,
  x: number,
  y: number,
  scale = 1
): void {
  const k = assertIntegerScale(scale);
  const rgba = toRgbaBytes(cell);
  const image = new ImageData(new Uint8ClampedArray(rgba), cell.width, cell.height);
  if (k === 1) {
    ctx.putImageData(image, Math.round(x), Math.round(y));
    return;
  }
  if (!scratchPreviewCanvas) scratchPreviewCanvas = document.createElement("canvas");
  if (scratchPreviewCanvas.width !== cell.width) scratchPreviewCanvas.width = cell.width;
  if (scratchPreviewCanvas.height !== cell.height) scratchPreviewCanvas.height = cell.height;
  const sctx = scratchPreviewCanvas.getContext("2d");
  if (!sctx) throw new Error(MAP_CHARACTER_ERRORS.previewCanvasUnavailable);
  sctx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    scratchPreviewCanvas,
    Math.round(x),
    Math.round(y),
    cell.width * k,
    cell.height * k
  );
}
