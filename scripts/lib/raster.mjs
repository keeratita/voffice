// Tiny deterministic RGBA raster helpers for offline previews / floorplans.
// No canvas, no fonts from the OS — any text uses the built-in 5×7 pixel font.

const GLYPHS = {
  " ": ["....." , ".....", ".....", ".....", ".....", ".....", "....."],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".###.", "#...#", "#....", "#....", "#....", "#...#", ".###."],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "#####"],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  0: [".###.", "#...#", "#..##", "#.#.#", "##..#", "#...#", ".###."],
  1: ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  2: [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  3: ["####.", "....#", "....#", ".###.", "....#", "....#", "####."],
  4: ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  5: ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  6: [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  7: ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
  8: [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  9: [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
  _: [".....", ".....", ".....", ".....", ".....", ".....", "#####"],
  ".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
  ":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
  "|": ["..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  "=": [".....", ".....", "#####", ".....", "#####", ".....", "....."],
  "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
  "%": ["#...#", "#..#.", "...#.", "..#..", ".#...", ".#..#", "#...#"],
  "@": [".###.", "#...#", "#.###", "#.#.#", "#.###", "#....", ".###."],
  "(": ["...#.", "..#..", ".#...", ".#...", ".#...", "..#..", "...#."],
  ")": [".#...", "..#..", "...#.", "...#.", "...#.", "..#..", ".#..."],
  ",": [".....", ".....", ".....", ".....", ".##..", ".##..", ".#..."],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  "&": [".##..", "#..#.", "#.#..", ".#...", "#.#.#", "#..#.", ".##.#"],
  "?": [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
};

export function color(value) {
  if (typeof value === "string") {
    const m = /^#?([0-9a-f]{6})$/i.exec(value);
    if (m) {
      const n = parseInt(m[1], 16);
      return [n >> 16, (n >> 8) & 255, n & 255, 255];
    }
    if (/^#?([0-9a-f]{8})$/i.test(value)) {
      const hex = value.replace("#", "");
      const n = parseInt(hex, 16);
      return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
    }
    throw new Error(`unknown color ${value}`);
  }
  if (value.length === 3) return [value[0], value[1], value[2], 255];
  return value;
}

export function createRgba(width, height, fill = [0, 0, 0, 0]) {
  const data = new Uint8Array(width * height * 4);
  const c = color(fill);
  if (c[3] !== 0) {
    for (let i = 0; i < data.length; i += 4) {
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = c[3];
    }
  }
  return { width, height, data };
}

export function fillRect(img, x, y, w, h, c) {
  const col = color(c);
  const x0 = Math.max(0, Math.trunc(x));
  const y0 = Math.max(0, Math.trunc(y));
  const x1 = Math.min(img.width, Math.trunc(x + w));
  const y1 = Math.min(img.height, Math.trunc(y + h));
  for (let yy = y0; yy < y1; yy++) {
    for (let xx = x0; xx < x1; xx++) {
      const i = (yy * img.width + xx) * 4;
      img.data[i] = col[0];
      img.data[i + 1] = col[1];
      img.data[i + 2] = col[2];
      img.data[i + 3] = col[3];
    }
  }
}

export function setPixel(img, x, y, c) {
  const xx = Math.trunc(x);
  const yy = Math.trunc(y);
  if (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height) return;
  const col = color(c);
  const i = (yy * img.width + xx) * 4;
  img.data[i] = col[0];
  img.data[i + 1] = col[1];
  img.data[i + 2] = col[2];
  img.data[i + 3] = col[3];
}

export function getPixel(img, x, y) {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
}

/** Copy opaque pixels of `src` onto `dst` at (dx,dy) (true hard-pixel composite). */
export function blit(src, dst, dx, dy) {
  for (let y = 0; y < src.height; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dst.height) continue;
    for (let x = 0; x < src.width; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dst.width) continue;
      const si = (y * src.width + x) * 4;
      if (src.data[si + 3] === 0) continue;
      const di = (ty * dst.width + tx) * 4;
      dst.data[di] = src.data[si];
      dst.data[di + 1] = src.data[si + 1];
      dst.data[di + 2] = src.data[si + 2];
      dst.data[di + 3] = src.data[si + 3];
    }
  }
}

export function crop(src, x, y, w, h) {
  const out = createRgba(w, h);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const sx = x + xx;
      const sy = y + yy;
      if (sx < 0 || sy < 0 || sx >= src.width || sy >= src.height) continue;
      const si = (sy * src.width + sx) * 4;
      const di = (yy * w + xx) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

export function scaleNearest(src, factor) {
  const f = Math.trunc(factor);
  if (f < 1) throw new Error("scaleNearest: factor must be an integer >= 1");
  if (f === 1) return { ...src, data: src.data.slice() };
  const out = createRgba(src.width * f, src.height * f);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (y * src.width + x) * 4;
      for (let oy = 0; oy < f; oy++) {
        for (let ox = 0; ox < f; ox++) {
          const di = ((y * f + oy) * out.width + (x * f + ox)) * 4;
          out.data[di] = src.data[si];
          out.data[di + 1] = src.data[si + 1];
          out.data[di + 2] = src.data[si + 2];
          out.data[di + 3] = src.data[si + 3];
        }
      }
    }
  }
  return out;
}

/** Create a blank panel filled with checkered transparency indicator. */
export function checkerPanel(width, height, a = "#f6eee2", b = "#e9ddcc") {
  const img = createRgba(width, height, a);
  const ca = color(a);
  const cb = color(b);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const c = ((x >> 3) + (y >> 3)) % 2 === 0 ? ca : cb;
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
      img.data[i + 3] = c[3];
    }
  }
  return img;
}

export function textWidth(text, scale = 1) {
  return text.length * 6 * scale - scale;
}

export function drawText(img, x, y, text, c, scale = 1) {
  const col = color(c);
  let cursor = Math.trunc(x);
  const top = Math.trunc(y);
  for (const raw of String(text)) {
    const ch = raw.toUpperCase();
    const glyph = GLYPHS[ch] ?? GLYPHS["?"];
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== "#") continue;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const px = cursor + gx * scale + sx;
            const py = top + gy * scale + sy;
            if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
            const i = (py * img.width + px) * 4;
            img.data[i] = col[0];
            img.data[i + 1] = col[1];
            img.data[i + 2] = col[2];
            img.data[i + 3] = col[3];
          }
        }
      }
    }
    cursor += 6 * scale;
  }
}

/** Compose 9-slice at integer scale with no smoothing (for HUD pilot preview). */
export function nineSlice(src, left, right, top, bottom, w, h) {
  const out = createRgba(w, h);
  const sx = [0, left, src.width - right];
  const sw = [left, src.width - left - right, right];
  const dx = [0, left, w - right];
  const dw = [left, w - left - right, right];
  const sy = [0, top, src.height - bottom];
  const sh = [top, src.height - top - bottom, bottom];
  const dy = [0, top, h - bottom];
  const dh = [top, h - top - bottom, bottom];
  for (let ry = 0; ry < 3; ry++) {
    for (let rx = 0; rx < 3; rx++) {
      const piece = crop(src, sx[rx], sy[ry], sw[rx], sh[ry]);
      const scaledX = scaleInteger(piece, dw[rx], dh[ry]);
      blit(scaledX, out, dx[rx], dy[ry]);
    }
  }
  return out;
}

/** Nearest-neighbour stretch (only for integer-ish previews; no smoothing ever). */
function scaleInteger(src, w, h) {
  const out = createRgba(w, h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / w));
      const si = (sy * src.width + sx) * 4;
      const di = (y * w + x) * 4;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

export function colorStats(img) {
  const colors = new Set();
  let partial = 0;
  let opaque = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3];
    if (a === 0) continue;
    if (a !== 255) partial++;
    else {
      opaque++;
      colors.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`);
    }
  }
  return { opaque, partial, distinctColors: colors.size };
}
