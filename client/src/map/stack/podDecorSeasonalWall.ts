// Additive procedural pixel-art wall decorations (Christmas, Halloween, CNY, Cozy).
// Strictly palette-locked to `STACK_PALETTE` with hard alpha (0 or 255) so no
// base map atlas PNG needs re-baking and base map hashes stay unchanged.

import type { Room } from "../types";
import type { PropFixture } from "./layoutFixtures";
import { packToken, type StackToken } from "./palette";
import { createPixelBuffer, fillRect, type PixelBuffer } from "./raster";

const cache = new Map<string, PixelBuffer>();

function px(buf: PixelBuffer, x: number, y: number, token: StackToken): void {
  const xi = Math.trunc(x);
  const yi = Math.trunc(y);
  if (xi < 0 || yi < 0 || xi >= buf.width || yi >= buf.height) return;
  buf.data[yi * buf.width + xi] = packToken(token);
}

function rect(
  buf: PixelBuffer,
  x: number,
  y: number,
  w: number,
  h: number,
  token: StackToken
): void {
  fillRect(buf, x, y, w, h, packToken(token));
}

function drawWreath(variant: string | undefined): PixelBuffer {
  const buf = createPixelBuffer(24, 24, 0);
  const gold = variant === "gold";
  const ring = gold ? "brass" : "sageDark";
  const hi = gold ? "brassHi" : "sage";
  const bow = gold ? "red" : "red";
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      const d = Math.hypot(x - 11.5, y - 11.5);
      if (d >= 5.2 && d <= 10.6) {
        px(buf, x, y, d > 9.4 ? "inkDark" : (x + y) % 3 === 0 ? hi : ring);
      }
    }
  }
  // Berries & bow
  for (const [bx, by] of [
    [6, 12],
    [17, 10],
    [10, 18],
    [15, 17],
  ]) {
    rect(buf, bx, by, 2, 2, gold ? "milk" : "brassHi");
  }
  rect(buf, 8, 2, 8, 4, bow);
  rect(buf, 11, 3, 2, 2, "brassHi");
  rect(buf, 9, 6, 2, 4, "coral");
  rect(buf, 13, 6, 2, 4, "coral");
  return buf;
}

function drawStockingRow(): PixelBuffer {
  const buf = createPixelBuffer(36, 22, 0);
  rect(buf, 1, 2, 34, 2, "woodDark");
  const colors: StackToken[] = ["red", "sage", "red"];
  for (let i = 0; i < 3; i++) {
    const ox = 4 + i * 11;
    rect(buf, ox, 4, 6, 3, "milk");
    rect(buf, ox, 7, 6, 9, colors[i]!);
    rect(buf, ox, 15, 9, 5, colors[i]!);
    rect(buf, ox + 1, 8, 1, 6, "paper");
  }
  return buf;
}

function drawFairyGarlandXmas(): PixelBuffer {
  const buf = createPixelBuffer(48, 18, 0);
  for (let x = 2; x < 46; x++) {
    const sag = Math.round(Math.sin((x / 46) * Math.PI) * 7);
    rect(buf, x, 2 + sag, 1, 5, x % 2 === 0 ? "sageDark" : "sage");
    if (x % 7 === 4) {
      rect(buf, x - 1, 6 + sag, 3, 3, x % 14 === 4 ? "red" : "glow");
      px(buf, x, 7 + sag, "paper");
    }
  }
  return buf;
}

function drawBatGarland(): PixelBuffer {
  const buf = createPixelBuffer(44, 18, 0);
  for (let x = 1; x < 43; x++) {
    const sag = Math.round(Math.sin((x / 42) * Math.PI) * 4);
    px(buf, x, 3 + sag, "inkDark");
  }
  for (const bx of [8, 22, 35]) {
    const sag = Math.round(Math.sin((bx / 42) * Math.PI) * 4);
    const by = 6 + sag;
    rect(buf, bx - 5, by, 10, 3, "inkDark");
    rect(buf, bx - 3, by - 2, 6, 5, "ink");
    rect(buf, bx - 2, by + 3, 4, 2, "inkDark");
    px(buf, bx - 1, by, "glow");
    px(buf, bx + 1, by, "glow");
  }
  return buf;
}

function drawSpookyFrame(): PixelBuffer {
  const buf = createPixelBuffer(28, 24, 0);
  rect(buf, 1, 1, 26, 22, "woodDark");
  rect(buf, 3, 3, 22, 18, "screen");
  // Harvest moon
  for (let y = 5; y <= 12; y++) {
    for (let x = 15; x <= 22; x++) {
      if (Math.hypot(x - 18.5, y - 8.5) <= 3.6) px(buf, x, y, "glow");
    }
  }
  // Hill & silhouette house
  rect(buf, 3, 16, 22, 5, "inkDark");
  rect(buf, 7, 11, 7, 6, "inkDark");
  rect(buf, 6, 9, 9, 2, "ink");
  rect(buf, 9, 13, 2, 2, "amber");
  return buf;
}

function drawCobwebCorner(): PixelBuffer {
  const buf = createPixelBuffer(24, 24, 0);
  for (let i = 0; i < 23; i++) {
    px(buf, i, 0, "paper");
    px(buf, 0, i, "paper");
    px(buf, i, i, "paperShade");
    if (i < 12) {
      px(buf, i * 2, i, "paperShade");
      px(buf, i, i * 2, "paperShade");
    }
  }
  for (const r of [6, 12, 18]) {
    for (let a = 0; a <= Math.PI / 2; a += 0.12) {
      px(buf, Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r), "milk");
    }
  }
  return buf;
}

function drawCnyLanternRow(): PixelBuffer {
  const buf = createPixelBuffer(38, 24, 0);
  rect(buf, 2, 2, 34, 2, "woodDark");
  for (const cx of [10, 28]) {
    rect(buf, cx - 1, 4, 2, 2, "brass");
    rect(buf, cx - 4, 6, 8, 11, "red");
    rect(buf, cx - 5, 8, 10, 7, "coral");
    rect(buf, cx - 3, 6, 6, 1, "brassHi");
    rect(buf, cx - 3, 16, 6, 1, "brassHi");
    rect(buf, cx - 1, 10, 2, 3, "glow");
    rect(buf, cx - 1, 17, 2, 5, "brass");
  }
  return buf;
}

function drawFaiChunCouplet(variant: string | undefined): PixelBuffer {
  const buf = createPixelBuffer(20, 28, 0);
  if (variant === "prosperity") {
    rect(buf, 5, 1, 10, 26, "red");
    rect(buf, 6, 2, 8, 24, "coralFront");
    rect(buf, 7, 3, 6, 22, "red");
    for (const cy of [6, 12, 18]) {
      rect(buf, 8, cy, 4, 3, "brassHi");
      px(buf, 9, cy + 1, "red");
    }
    rect(buf, 4, 1, 12, 1, "brass");
    rect(buf, 4, 26, 12, 1, "brass");
    return buf;
  }
  // Diamond "Fu" plaque
  for (let y = 0; y < 28; y++) {
    for (let x = 0; x < 20; x++) {
      const dist = Math.abs(x - 9.5) + Math.abs(y - 13.5);
      if (dist <= 9.5) px(buf, x, y, dist > 8.2 ? "brassHi" : "red");
    }
  }
  rect(buf, 8, 10, 4, 7, "brassHi");
  rect(buf, 9, 12, 2, 2, "red");
  rect(buf, 9, 1, 2, 4, "brass");
  rect(buf, 9, 23, 2, 4, "brass");
  return buf;
}

function drawFanWallArt(): PixelBuffer {
  const buf = createPixelBuffer(32, 20, 0);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 32; x++) {
      const dx = x - 15.5;
      const dy = 17 - y;
      const d = Math.hypot(dx, dy);
      if (dy >= 0 && d <= 15 && Math.abs(dx) <= dy * 1.65) {
        if (d < 4) px(buf, x, y, "woodDark");
        else if (d > 13.6) px(buf, x, y, "brass");
        else if (Math.abs(Math.round(Math.atan2(dy, dx) * 10)) % 3 === 0) px(buf, x, y, "amber");
        else px(buf, x, y, d > 9 ? "red" : "paper");
      }
    }
  }
  rect(buf, 11, 17, 10, 2, "brass");
  return buf;
}

function drawStringLights(): PixelBuffer {
  const buf = createPixelBuffer(48, 16, 0);
  for (let x = 1; x < 47; x++) {
    const sag = Math.round(Math.sin((x / 46) * Math.PI) * 6);
    px(buf, x, 3 + sag, "inkDark");
    if (x % 6 === 3) {
      rect(buf, x - 1, 4 + sag, 3, 3, "glow");
      px(buf, x, 5 + sag, "paper");
    }
  }
  return buf;
}

function drawPennantBanner(): PixelBuffer {
  const buf = createPixelBuffer(44, 16, 0);
  rect(buf, 1, 2, 42, 1, "inkDark");
  const colors: StackToken[] = ["coral", "amber", "mint", "blue"];
  for (let i = 0; i < 6; i++) {
    const ox = 3 + i * 6;
    const col = colors[i % colors.length]!;
    for (let r = 0; r < 6; r++) {
      rect(buf, ox + Math.floor(r / 2), 3 + r, 6 - r, 1, col);
    }
  }
  return buf;
}

function drawHangingVinePlanter(): PixelBuffer {
  const buf = createPixelBuffer(22, 26, 0);
  rect(buf, 10, 1, 2, 6, "woodDark");
  rect(buf, 6, 6, 10, 6, "pot");
  rect(buf, 5, 5, 12, 2, "potHi");
  for (let vx = 6; vx <= 15; vx += 3) {
    const len = vx === 9 || vx === 12 ? 12 : 8;
    for (let r = 0; r < len; r++) {
      px(buf, vx + (r % 3 === 0 ? -1 : 0), 12 + r, r % 2 === 0 ? "sage" : "sageDark");
      px(buf, vx + 1, 12 + r, "sageHi");
    }
  }
  return buf;
}

function drawCozyNeonSign(): PixelBuffer {
  const buf = createPixelBuffer(32, 18, 0);
  rect(buf, 1, 1, 30, 16, "inkDark");
  rect(buf, 2, 2, 28, 14, "screen");
  rect(buf, 3, 3, 26, 1, "brassHi");
  rect(buf, 3, 14, 26, 1, "brassHi");
  rect(buf, 3, 3, 1, 12, "brassHi");
  rect(buf, 28, 3, 1, 12, "brassHi");
  // Minimal warm cup & steam motif
  rect(buf, 12, 8, 8, 4, "glow");
  rect(buf, 20, 9, 2, 2, "amberHi");
  px(buf, 14, 5, "paper");
  px(buf, 17, 5, "paper");
  px(buf, 15, 6, "amberHi");
  px(buf, 18, 6, "amberHi");
  return buf;
}

const WALL_BUILDERS: Record<string, (variant: string | undefined) => PixelBuffer> = {
  christmas_wreath: drawWreath,
  stocking_row: () => drawStockingRow(),
  fairy_garland_xmas: () => drawFairyGarlandXmas(),
  bat_garland: () => drawBatGarland(),
  spooky_frame: () => drawSpookyFrame(),
  cobweb_corner: () => drawCobwebCorner(),
  cny_lantern_row: () => drawCnyLanternRow(),
  fai_chun_couplet: drawFaiChunCouplet,
  fan_wall_art: () => drawFanWallArt(),
  string_lights: () => drawStringLights(),
  pennant_banner: () => drawPennantBanner(),
  hanging_vine_planter: () => drawHangingVinePlanter(),
  cozy_neon_sign: () => drawCozyNeonSign(),
};

export function hasSeasonalWallArt(object: string): boolean {
  return object in WALL_BUILDERS;
}

export function renderSeasonalWallArt(
  object: string,
  variant: string | undefined
): PixelBuffer | null {
  const make = WALL_BUILDERS[object];
  if (!make) return null;
  const key = `${object}:${variant ?? ""}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const built = make(variant);
  cache.set(key, built);
  return built;
}

// Clipped to room bounds so wall art never bleeds across shared walls.
export function paintSeasonalWallArt(target: PixelBuffer, prop: PropFixture, room?: Room): boolean {
  const art = renderSeasonalWallArt(prop.object, prop.variant);
  if (!art) return false;
  const ox = Math.round(prop.rect.x);
  const oy = Math.round(prop.rect.y);
  const minX = room ? Math.max(0, Math.round(room.x)) : 0;
  const minY = room ? Math.max(0, Math.round(room.y)) : 0;
  const maxX = room ? Math.min(target.width, Math.round(room.x + room.w)) : target.width;
  const maxY = room ? Math.min(target.height, Math.round(room.y + room.h)) : target.height;
  for (let sy = 0; sy < art.height; sy++) {
    const dy = oy + sy;
    if (dy < minY || dy >= maxY) continue;
    const sRow = sy * art.width;
    const dRow = dy * target.width;
    for (let sx = 0; sx < art.width; sx++) {
      const pxVal = art.data[sRow + sx] >>> 0;
      if (pxVal >>> 24 === 0) continue;
      const dx = ox + sx;
      if (dx < minX || dx >= maxX) continue;
      target.data[dRow + dx] = pxVal;
    }
  }
  return true;
}
