// Pure pixel-buffer raster primitives for the stack runtime.
//
// Every pixel is an opaque or transparent packed 32-bit value
// (little-endian memory order r,g,b,a) stored in a plain Uint32Array.
// No blending, no anti-aliasing and no fractional alpha: the hard-pixel
// gates can therefore be asserted in Node without a canvas 2D context.
// Canvas presentation (browser only) happens in `scene.ts` via integers.

import { packColor } from "./palette";

export type PackedColor = number;
export { packColor };

export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint32Array;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BlitOptions {
  /** Leave destination pixels unchanged where the source pixel is transparent. */
  skipTransparent?: boolean;
  /** Additional destination clip rectangle (intersected with the buffer). */
  clip?: Rect;
}

export interface PixelAudit {
  width: number;
  height: number;
  opaque: number;
  transparent: number;
  partialAlpha: number;
  distinctColors: number;
}

function requireNonNegativeInt(value: number, name: string): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${String(value)}`);
  }
  return value;
}

export function assertIntegerScale(scale: number): number {
  if (!Number.isInteger(scale) || scale < 1) {
    throw new RangeError(`stack scale must be a positive integer, got ${String(scale)}`);
  }
  return scale;
}

export function unpackColor(px: PackedColor): { r: number; g: number; b: number; a: number } {
  return {
    r: px & 255,
    g: (px >>> 8) & 255,
    b: (px >>> 16) & 255,
    a: (px >>> 24) & 255,
  };
}

export function createPixelBuffer(width: number, height: number, fill: PackedColor = 0): PixelBuffer {
  const w = requireNonNegativeInt(width, "width");
  const h = requireNonNegativeInt(height, "height");
  const data = new Uint32Array(w * h);
  if (fill !== 0) data.fill(fill >>> 0);
  return { width: w, height: h, data };
}

export function clonePixelBuffer(src: PixelBuffer): PixelBuffer {
  const data = new Uint32Array(src.data.length);
  data.set(src.data);
  return { width: src.width, height: src.height, data };
}

/** Build a pixel buffer from decoded 8-bit RGBA bytes (e.g. a baked PNG).
 * Rejects partial alpha instead of silently letting soft edges into the stack. */
export function pixelBufferFromRgba(width: number, height: number, rgba: Uint8Array): PixelBuffer {
  const w = requireNonNegativeInt(width, "width");
  const h = requireNonNegativeInt(height, "height");
  if (rgba.length !== w * h * 4) {
    throw new RangeError(`RGBA size mismatch: got ${rgba.length}, expected ${w}x${h}x4`);
  }
  const data = new Uint32Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const a = rgba[i + 3];
    if (a !== 0 && a !== 255) {
      throw new RangeError(`partial-alpha pixel (${a}) is not allowed in stack assets`);
    }
    data[p] = (((a << 24) | (rgba[i + 2] << 16) | (rgba[i + 1] << 8) | rgba[i]) >>> 0) as PackedColor;
  }
  return { width: w, height: h, data };
}

/** Copy RGBA bytes out of a pixel buffer (byte order r,g,b,a). */
export function toRgbaBytes(buffer: PixelBuffer): Uint8Array {
  const out = new Uint8Array(buffer.width * buffer.height * 4);
  for (let i = 0, p = 0; p < buffer.data.length; p++, i += 4) {
    const px = buffer.data[p] >>> 0;
    out[i] = px & 255;
    out[i + 1] = (px >>> 8) & 255;
    out[i + 2] = (px >>> 16) & 255;
    out[i + 3] = (px >>> 24) & 255;
  }
  return out;
}

export interface PixelClip {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function clampClip(buffer: PixelBuffer, clip?: Rect): PixelClip {
  if (!clip) return { x0: 0, y0: 0, x1: buffer.width, y1: buffer.height };
  const x0 = Math.max(0, Math.round(clip.x));
  const y0 = Math.max(0, Math.round(clip.y));
  const x1 = Math.min(buffer.width, Math.round(clip.x + clip.w));
  const y1 = Math.min(buffer.height, Math.round(clip.y + clip.h));
  return { x0, y0, x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
}

/** Hard-edged filled rectangle; clips to buffer, rounds bounds. */
export function fillRect(
  buffer: PixelBuffer,
  x: number,
  y: number,
  w: number,
  h: number,
  color: PackedColor
): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(buffer.width, Math.round(x + w));
  const y1 = Math.min(buffer.height, Math.round(y + h));
  if (x1 <= x0 || y1 <= y0) return;
  const fill = color >>> 0;
  for (let yy = y0; yy < y1; yy++) {
    buffer.data.fill(fill, yy * buffer.width + x0, yy * buffer.width + x1);
  }
}

export function drawRectOutline(
  buffer: PixelBuffer,
  x: number,
  y: number,
  w: number,
  h: number,
  color: PackedColor
): void {
  fillRect(buffer, x, y, w, 1, color);
  fillRect(buffer, x, y + h - 1, w, 1, color);
  fillRect(buffer, x, y, 1, h, color);
  fillRect(buffer, x + w - 1, y, 1, h, color);
}

export function setPixel(buffer: PixelBuffer, x: number, y: number, color: PackedColor): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= buffer.width || iy >= buffer.height) return;
  buffer.data[iy * buffer.width + ix] = color >>> 0;
}

export function getPixel(buffer: PixelBuffer, x: number, y: number): PackedColor {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= buffer.width || iy >= buffer.height) return 0;
  return buffer.data[iy * buffer.width + ix] >>> 0;
}

/**
 * Copy a rectangular source region into a destination buffer.
 * Coordinates are snapped to integers. Partial-alpha source pixels fail fast;
 * transparent source pixels either leave the destination untouched or erase it.
 */
export function blitRegion(
  dst: PixelBuffer,
  src: PixelBuffer,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  dx: number,
  dy: number,
  opts: BlitOptions = {}
): void {
  const skipTransparent = opts.skipTransparent ?? true;
  const clip = clampClip(dst, opts.clip);
  let sxi = Math.round(sx);
  let syi = Math.round(sy);
  let dxInt = Math.round(dx);
  let dyInt = Math.round(dy);
  let w = Math.round(sw);
  let h = Math.round(sh);
  if (w <= 0 || h <= 0) return;
  // Trim against source edges and clip limits.
  if (sxi < 0) {
    dxInt -= sxi;
    w += sxi;
    sxi = 0;
  }
  if (syi < 0) {
    dyInt -= syi;
    h += syi;
    syi = 0;
  }
  const srcMaxW = Math.min(src.width - sxi, w);
  const srcMaxH = Math.min(src.height - syi, h);
  w = srcMaxW;
  h = srcMaxH;
  if (w <= 0 || h <= 0) return;
  // Destination trimming (left/top then right/bottom).
  let leftTrim = Math.max(0, clip.x0 - dxInt);
  let topTrim = Math.max(0, clip.y0 - dyInt);
  let rightLimit = Math.min(clip.x1, dxInt + w);
  let bottomLimit = Math.min(clip.y1, dyInt + h);
  const x0 = dxInt + leftTrim;
  const y0 = dyInt + topTrim;
  const x1 = rightLimit;
  const y1 = bottomLimit;
  if (x1 <= x0 || y1 <= y0) return;
  const copyW = x1 - x0;
  const rowW = dst.width;
  for (let row = y0; row < y1; row++) {
    const sourceRow = (syi + (row - dyInt)) * src.width + sxi + (x0 - dxInt);
    const destRow = row * rowW + x0;
    for (let col = 0; col < copyW; col++) {
      const px = src.data[sourceRow + col] >>> 0;
      const a = px >>> 24;
      if (a === 0) {
        if (!skipTransparent) dst.data[destRow + col] = 0;
      } else if (a === 255) {
        dst.data[destRow + col] = px;
      } else {
        throw new RangeError(`partial-alpha source pixel encountered while blitting (alpha ${a})`);
      }
    }
  }
}

export function blitImage(
  dst: PixelBuffer,
  src: PixelBuffer,
  dx: number,
  dy: number,
  opts: BlitOptions = {}
): void {
  blitRegion(dst, src, 0, 0, src.width, src.height, dx, dy, opts);
}

export interface TileOptions {
  /** Source cell inside the tile atlas; defaults to the whole source image. */
  cell?: { x: number; y: number; w: number; h: number };
  /** World-coordinate origin anchoring the repeating pattern. */
  originX?: number;
  originY?: number;
  clip?: Rect;
}

function positiveMod(value: number, mod: number): number {
  return ((value % mod) + mod) % mod;
}

/**
 * Repeat an opaque tile (or atlas cell) across `rect`, anchored to world
 * origin. Used by the baked floor/carpet/rug backdrop painters; the baked
 * tiles are seamless at native scale, so no live resampling occurs.
 */
export function fillTiled(
  dst: PixelBuffer,
  tile: PixelBuffer,
  rect: Rect,
  opts: TileOptions = {}
): void {
  const cell = opts.cell ?? { x: 0, y: 0, w: tile.width, h: tile.height };
  if (cell.w <= 0 || cell.h <= 0) throw new RangeError("tile cell must be positive");
  if (cell.x < 0 || cell.y < 0 || cell.x + cell.w > tile.width || cell.y + cell.h > tile.height) {
    throw new RangeError(`tile cell ${JSON.stringify(cell)} is outside ${tile.width}x${tile.height}`);
  }
  const r = {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    w: Math.round(rect.w),
    h: Math.round(rect.h),
  };
  if (r.w <= 0 || r.h <= 0) return;
  const originX = opts.originX ?? 0;
  const originY = opts.originY ?? 0;
  const firstTileX = r.x - positiveMod(r.x - originX, cell.w);
  const firstTileY = r.y - positiveMod(r.y - originY, cell.h);
  for (let ty = firstTileY; ty < r.y + r.h; ty += cell.h) {
    for (let tx = firstTileX; tx < r.x + r.w; tx += cell.w) {
      const startX = Math.max(r.x, tx);
      const startY = Math.max(r.y, ty);
      const endX = Math.min(r.x + r.w, tx + cell.w);
      const endY = Math.min(r.y + r.h, ty + cell.h);
      if (endX <= startX || endY <= startY) continue;
      const clip = opts.clip ? intersectRects(r, opts.clip) : r;
      const startClipX = Math.max(startX, clip.x);
      const startClipY = Math.max(startY, clip.y);
      const endClipX = Math.min(endX, clip.x + clip.w);
      const endClipY = Math.min(endY, clip.y + clip.h);
      if (endClipX <= startClipX || endClipY <= startClipY) continue;
      blitRegion(
        dst,
        tile,
        cell.x + (startClipX - tx),
        cell.y + (startClipY - ty),
        endClipX - startClipX,
        endClipY - startClipY,
        startClipX,
        startClipY,
        { skipTransparent: true, clip }
      );
    }
  }
}

export function intersectRects(a: Rect, b: Rect): Rect {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** Create a recoloured copy of an atlas tile/buffer by palette mapping.
 * Pixel lookup is keyed by packed source colour; transparent stays transparent. */
export function recolorPixels(
  src: PixelBuffer,
  mapping: ReadonlyMap<PackedColor, PackedColor>
): PixelBuffer {
  const out = clonePixelBuffer(src);
  for (let i = 0; i < out.data.length; i++) {
    const px = out.data[i] >>> 0;
    if (px >>> 24 === 0) continue;
    const mapped = mapping.get(px);
    if (mapped !== undefined) out.data[i] = mapped >>> 0;
  }
  return out;
}

export function cropPixelBuffer(buffer: PixelBuffer, rect: Rect): PixelBuffer {
  const out = createPixelBuffer(Math.max(1, Math.round(rect.w)), Math.max(1, Math.round(rect.h)), 0);
  blitRegion(out, buffer, Math.round(rect.x), Math.round(rect.y), out.width, out.height, 0, 0, {
    skipTransparent: false,
  });
  return out;
}

/** Strict integer nearest-neighbour scaling (previews/tests; no smoothing). */
export function scalePixelBuffer(buffer: PixelBuffer, scale: number): PixelBuffer {
  const k = assertIntegerScale(scale);
  if (k === 1) return clonePixelBuffer(buffer);
  const out = createPixelBuffer(buffer.width * k, buffer.height * k, 0);
  for (let y = 0; y < buffer.height; y++) {
    for (let x = 0; x < buffer.width; x++) {
      const px = buffer.data[y * buffer.width + x] >>> 0;
      const dy = y * k;
      const dx = x * k;
      for (let oy = 0; oy < k; oy++) {
        const rowOff = (dy + oy) * out.width + dx;
        for (let ox = 0; ox < k; ox++) out.data[rowOff + ox] = px;
      }
    }
  }
  return out;
}

/** Hard-pixel audit over a pixel buffer (alpha ∈ {0,255}, colour cap count). */
export function auditPixelBuffer(buffer: PixelBuffer): PixelAudit {
  let opaque = 0;
  let transparent = 0;
  let partial = 0;
  const seen = new Set<number>();
  for (let i = 0; i < buffer.data.length; i++) {
    const px = buffer.data[i] >>> 0;
    const a = px >>> 24;
    if (a === 0) transparent++;
    else if (a === 255) {
      opaque++;
      seen.add(px);
    } else partial++;
  }
  return {
    width: buffer.width,
    height: buffer.height,
    opaque,
    transparent,
    partialAlpha: partial,
    distinctColors: seen.size,
  };
}
