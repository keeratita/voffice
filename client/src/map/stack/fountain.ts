// South Street three-tier stone fountain: palette-token voxel sculpture plus
// the hand-drawn waterfall frame generator that animates its pools and cascades.
//
// The masonry body is an ordinary ground prop (one static voxel volume merged
// into the composed map's prop z-buffer); the translucent-looking water motion
// is a sparse hard-alpha overlay stepped by the Phaser office scene. Both share
// the same projection constants so animated ripples line up with the carved
// bowls exactly.

import type { BuiltVolume, RawVolume } from "./vendor/ply2d";
import { box, model } from "./volumes";
import { packToken, tokenRgb, type StackToken } from "./palette";
import { createPixelBuffer, type PixelBuffer } from "./raster";

export const FOUNTAIN_ENVELOPE = { w: 92, l: 68, h: 56 } as const;
export const FOUNTAIN_FOOTPRINT = { w: 92, h: 68 } as const;

const CX = (FOUNTAIN_ENVELOPE.w - 1) / 2;
const CY = (FOUNTAIN_ENVELOPE.l - 1) / 2;

/* -------------------------- voxel body builders -------------------------- */

/** Inclusive integer voxel span around a half-voxel centre for a half-width. */
function span(center: number, half: number): [number, number] | null {
  const lo = Math.ceil(center - half - 1e-9);
  const hi = Math.floor(center + half + 1e-9);
  return lo <= hi ? [lo, hi] : null;
}

/** Half-width of an ellipse row (ground-plane radius, voxel units). */
function ellipseHalf(rx: number, ry: number, centerY: number, y: number): number | null {
  const dy = y - centerY;
  const k = dy / ry;
  if (Math.abs(k) > 1 + 1e-9) return null;
  return rx * Math.sqrt(Math.max(0, 1 - k * k));
}

/** Half-width of a chamfered rectangle row: octagonal plan silhouette. */
function octagonHalf(rx: number, ry: number, chamfer: number, centerY: number, y: number): number | null {
  const dy = Math.abs(y - centerY);
  if (dy > ry + 1e-9) return null;
  // 45° chamfered corners: the row inset grows one-for-one past the straight edge.
  const straight = ry - chamfer;
  const inset = dy <= straight + 1e-9 ? 0 : dy - straight;
  return rx - inset;
}

function forRows(
  centerY: number,
  halfAt: (y: number) => number | null,
  fn: (y: number, x0: number, x1: number) => void
): void {
  const yMin = Math.floor(centerY - 60);
  const yMax = Math.ceil(centerY + 60);
  for (let y = yMin; y <= yMax; y++) {
    const half = halfAt(y);
    if (half === null) continue;
    const xs = span(CX, half);
    if (xs) fn(y, xs[0], xs[1]);
  }
}

function fillOctagon(
  b: RawVolume,
  rx: number,
  ry: number,
  chamfer: number,
  z0: number,
  z1: number,
  token: StackToken
): void {
  forRows(
    CY,
    (y) => octagonHalf(rx, ry, chamfer, CY, y),
    (y, x0, x1) => box(b, x0, y, z0, x1, y, z1, token)
  );
}

function fillEllipse(
  b: RawVolume,
  rx: number,
  ry: number,
  z0: number,
  z1: number,
  token: StackToken,
  cx = CX,
  cy = CY
): void {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    const half = ellipseHalf(rx, ry, cy, y);
    if (half === null) continue;
    const xs = span(cx, half);
    if (xs) box(b, xs[0], y, z0, xs[1], y, z1, token);
  }
}

function fillEllipseRing(
  b: RawVolume,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  z0: number,
  z1: number,
  token: StackToken,
  cx = CX,
  cy = CY
): void {
  for (let y = Math.floor(cy - outerRy); y <= Math.ceil(cy + outerRy); y++) {
    const outerHalf = ellipseHalf(outerRx, outerRy, cy, y);
    if (outerHalf === null) continue;
    const outerXs = span(cx, outerHalf);
    if (!outerXs) continue;
    const innerHalf = ellipseHalf(innerRx, innerRy, cy, y);
    const innerXs = innerHalf === null ? null : span(cx, innerHalf);
    if (!innerXs) {
      box(b, outerXs[0], y, z0, outerXs[1], y, z1, token);
      continue;
    }
    if (outerXs[0] <= innerXs[0] - 1) box(b, outerXs[0], y, z0, innerXs[0] - 1, y, z1, token);
    if (innerXs[1] + 1 <= outerXs[1]) box(b, innerXs[1] + 1, y, z0, outerXs[1], y, z1, token);
  }
}

function fillOctagonRing(
  b: RawVolume,
  outerRx: number,
  outerRy: number,
  outerChamfer: number,
  innerRx: number,
  innerRy: number,
  innerChamfer: number,
  z0: number,
  z1: number,
  token: StackToken
): void {
  forRows(
    CY,
    (y) => octagonHalf(outerRx, outerRy, outerChamfer, CY, y),
    (y, ox0, ox1) => {
      const innerOctal = octagonHalf(innerRx, innerRy, innerChamfer, CY, y);
      const innerXs = innerOctal === null ? null : span(CX, innerOctal);
      if (!innerXs) {
        box(b, ox0, y, z0, ox1, y, z1, token);
        return;
      }
      if (ox0 <= innerXs[0] - 1) box(b, ox0, y, z0, innerXs[0] - 1, y, z1, token);
      if (innerXs[1] + 1 <= ox1) box(b, innerXs[1] + 1, y, z0, ox1, y, z1, token);
    }
  );
}

/** Fill a water pool cavity with shaded liner below a patterned top surface. */
function fillPool(
  b: RawVolume,
  rx: number,
  ry: number,
  surfaceZ: number,
  linerDepth: number,
  style: "basin" | "bowl"
): void {
  // Liners use only safe palette tokens whose shaded variants already exist
  // in the composed map (the colour-cap gate stays at ≤256).
  fillEllipse(b, rx, ry, surfaceZ - linerDepth, surfaceZ - 1, "blueFront");
  fillEllipse(b, rx, ry, surfaceZ - linerDepth + 1, surfaceZ - 2, "screen");
  for (let y = Math.floor(CY - ry); y <= Math.ceil(CY + ry); y++) {
    const half = ellipseHalf(rx, ry, CY, y);
    if (half === null) continue;
    const xs = span(CX, half);
    if (!xs) continue;
    for (let x = xs[0]; x <= xs[1]; x++) {
      const nx = (x - CX) / rx;
      const ny = (y - CY) / ry;
      const r = Math.hypot(nx, ny);
      let token: StackToken = "glassB";
      if (style === "basin") {
        if (r > 0.88) token = "blue";
        else if (Math.abs(r - 0.62) < 0.057) token = "blueHi";
        else if (Math.abs(r - 0.36) < 0.059) token = "blue";
        else if (r < 0.14) token = "blue";
      } else {
        if (r > 0.86) token = "blue";
        else if (Math.abs(r - 0.45) < 0.095) token = "blueHi";
        else if (r < 0.22) token = "blue";
      }
      b.set(x, y, surfaceZ, tokenRgb(token));
    }
  }
}

/** Raised stone edging blocks on a pool rim top: split into alternating quoins. */
function dressRimTop(
  b: RawVolume,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  z: number,
  sectors = 16
): void {
  b.recolor((x, y, zz) => {
    if (zz !== z) return undefined;
    const nx = (x - CX) / outerRx;
    const ny = (y - CY) / outerRy;
    const nr = Math.hypot(nx, ny);
    const ir = Math.hypot((x - CX) / innerRx, (y - CY) / innerRy);
    if (nr > 1 || ir < 1) return undefined;
    const angle = Math.atan2(ny, nx);
    const sector = Math.floor(((angle + Math.PI * 2) % (Math.PI * 2)) / ((Math.PI * 2) / sectors));
    const frac = (((angle + Math.PI * 2) % (Math.PI * 2)) / ((Math.PI * 2) / sectors)) - sector;
    // Irregular warm quarry-stone blocks separated by dark radial joints so
    // the rim reads as cut masonry rather than a smooth white ring.
    if (frac < 0.063 || frac > 0.937) return { color: tokenRgb("metalDark") };
    const blocks: StackToken[] = [
      "sand",
      "metal",
      "board",
      "sandFront",
      "paper",
      "sand",
      "sandFront",
      "metal",
      "board",
      "sand",
      "metal",
      "sandFront",
    ];
    return { color: tokenRgb(blocks[(sector + Math.round(nr * 3)) % blocks.length]) };
  });
}

/**
 * Build the three-tier stone fountain (92×68×56): stepped octagonal plinth,
 * wide water basin with dressed rim, carved pedestal, a mid serving bowl and a
 * small upper bowl beneath a turned finial. Water beds are baked into the
 * solid (glass/aqua tokens) and become the quiet base layer under the animated
 * overlay.
 */
export function fountainVolume(): BuiltVolume {
  return model(FOUNTAIN_ENVELOPE.w, FOUNTAIN_ENVELOPE.l, FOUNTAIN_ENVELOPE.h, (b) => {
    /* ----------------------- stepped octagonal plinth -------------------- */
    fillOctagon(b, 45.5, 33.5, 17, 0, 2, "sandFront");
    // Thin contact shadow lip under the bottom step.
    fillOctagonRing(b, 45.5, 33.5, 17, 44.0, 32.3, 16.4, 0, 0, "metalDark");
    fillOctagon(b, 42.5, 30.5, 16, 3, 3, "metal"); // lowered step tread
    fillOctagon(b, 41.5, 29.5, 15, 4, 4, "sandFront");

    /* ---------------------------- main basin ----------------------------- */
    const basinOuterRx = 38.5;
    const basinOuterRy = 27.5;
    const basinOuterChamfer = 14;
    const basinInnerRx = 32.5;
    const basinInnerRy = 22.5;
    const basinInnerChamfer = 10;
    // Hollow stone wall: dark footing course, warm ashlar, taupe stringcourse
    // and a dressed quarry-stone coping (recoloured below).
    fillOctagonRing(b, basinOuterRx, basinOuterRy, basinOuterChamfer, basinInnerRx, basinInnerRy, basinInnerChamfer, 4, 5, "metalDark");
    fillOctagonRing(b, basinOuterRx, basinOuterRy, basinOuterChamfer, basinInnerRx, basinInnerRy, basinInnerChamfer, 6, 9, "sandFront");
    fillOctagonRing(b, basinOuterRx, basinOuterRy, basinOuterChamfer, basinInnerRx, basinInnerRy, basinInnerChamfer, 10, 11, "metal");
    fillOctagonRing(b, basinOuterRx, basinOuterRy, basinOuterChamfer, basinInnerRx, basinInnerRy, basinInnerChamfer, 12, 12, "sand");
    fillOctagonRing(b, basinOuterRx, basinOuterRy, basinOuterChamfer, basinInnerRx, basinInnerRy, basinInnerChamfer, 13, 13, "sand");
    dressRimTop(b, basinOuterRx, basinOuterRy, basinInnerRx, basinInnerRy, 13, 16);
    // Recessed pool bed (water top z=11, two voxel layers below the coping).
    fillPoolOctagon(b, basinInnerRx, basinInnerRy, basinInnerChamfer, 11, 5);

    /* ---------------------- lower pedestal and stem ---------------------- */
    fillEllipse(b, 9.5, 7.5, 9, 13, "sandFront");
    fillEllipse(b, 8.5, 6.5, 9, 12, "sand");
    fillEllipse(b, 7.0, 5.4, 14, 16, "sand");
    fillEllipse(b, 5.4, 4.3, 14, 21, "sandFront");
    // Carved front rib + lighter flank so the column reads round, not slab-sided.
    box(b, 44, 37, 15, 47, 37, 21, "board");
    box(b, 36, 33, 15, 36, 34, 20, "sand");
    box(b, 55, 33, 15, 55, 34, 20, "sand");
    // Brass collar ring just below the serving bowl.
    fillEllipse(b, 6.0, 4.8, 20, 20, "brass");
    fillEllipse(b, 6.8, 5.4, 21, 23, "sand");

    /* ----------------------------- mid bowl ------------------------------ */
    const midOuterRx = 19.5;
    const midOuterRy = 13.5;
    const midInnerRx = 14.5;
    const midInnerRy = 9.5;
    const midRimZ = 30;
    const midWaterZ = 28;
    fillEllipse(b, 10.5, 7.8, 24, 24, "metalDark");
    fillEllipse(b, 14.5, 10.2, 25, 25, "sandFront");
    fillEllipse(b, 17.5, 12.0, 26, 26, "sandFront");
    // Closed bowl underside belly at z27; rim wall opens above it.
    fillEllipse(b, midOuterRx, midOuterRy, 27, 27, "metalDark");
    fillEllipseRing(b, midOuterRx, midOuterRy, midInnerRx, midInnerRy, 28, 29, "sandFront");
    fillEllipseRing(b, midOuterRx, midOuterRy, midInnerRx, midInnerRy, 30, 30, "sand");
    fillEllipseRing(b, midOuterRx + 0.4, midOuterRy + 0.4, midInnerRx - 0.4, midInnerRy - 0.4, 29, 29, "metal");
    fillPool(b, midInnerRx, midInnerRy, midWaterZ, 2, "bowl");
    dressRimTop(b, midOuterRx, midOuterRy, midInnerRx, midInnerRy, midRimZ, 14);

    /* --------------------------- upper pedestal -------------------------- */
    fillEllipse(b, 5.4, 4.2, 29, 31, "sand");
    fillEllipse(b, 4.2, 3.3, 30, 38, "sandFront");
    box(b, 44, 36, 31, 47, 36, 37, "board");
    fillEllipse(b, 4.9, 3.8, 34, 34, "brass");
    // Support knop under the upper bowl.
    fillEllipse(b, 6.5, 5.0, 37, 38, "sand");
    fillEllipse(b, 8.6, 6.6, 39, 39, "sandFront");

    /* ----------------------------- top bowl ------------------------------ */
    const topOuterRx = 13.0;
    const topOuterRy = 9.5;
    const topInnerRx = 9.5;
    const topInnerRy = 6.0;
    const topRimZ = 46;
    const topWaterZ = 44;
    fillEllipse(b, 11.2, 8.2, 40, 40, "sandFront");
    // Closed underside at z41 so the upper bowl reads as a sculpted chalice.
    fillEllipse(b, topOuterRx, topOuterRy, 41, 41, "metalDark");
    fillEllipseRing(b, topOuterRx, topOuterRy, topInnerRx, topInnerRy, 42, 43, "sandFront");
    fillEllipseRing(b, topOuterRx, topOuterRy, topInnerRx, topInnerRy, 44, 45, "sand");
    fillEllipseRing(b, topOuterRx, topOuterRy, topInnerRx, topInnerRy, 46, 46, "board");
    fillPool(b, topInnerRx, topInnerRy, topWaterZ, 2, "bowl");
    dressRimTop(b, topOuterRx, topOuterRy, topInnerRx, topInnerRy, topRimZ, 12);

    /* ------------------------------- finial ------------------------------ */
    fillEllipse(b, 2.6, 2.0, 44, 46, "sand");
    fillEllipse(b, 3.1, 2.4, 47, 48, "board");
    fillEllipse(b, 2.2, 1.7, 49, 49, "sandFront");
    fillEllipse(b, 3.6, 2.8, 50, 51, "sand");
    fillEllipse(b, 3.6, 2.8, 52, 52, "board");
    fillEllipse(b, 2.5, 1.9, 53, 53, "sandFront");
    fillEllipse(b, 1.6, 1.2, 54, 54, "board");
    fillEllipse(b, 0.8, 0.7, 55, 55, "brass");
    // Petal-like brass spout bead just below the water jet.
    box(b, 44, 33, 52, 47, 34, 52, "brass");
  });
}

/** Fibrous lower liner + patterned top water surface for the big octagonal pool. */
function fillPoolOctagon(
  b: RawVolume,
  rx: number,
  ry: number,
  chamfer: number,
  surfaceZ: number,
  linerDepth: number
): void {
  forRows(
    CY,
    (y) => octagonHalf(rx, ry, chamfer, CY, y),
    (y, x0, x1) => {
      if (surfaceZ - linerDepth <= surfaceZ - 1) {
        box(b, x0, y, surfaceZ - linerDepth, x1, y, surfaceZ - 1, "screen");
      }
      for (let x = x0; x <= x1; x++) {
        const nx = (x - CX) / rx;
        const ny = (y - CY) / ry;
        const r = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);
        let token: StackToken = "glassB";
        if (r > 0.92) token = "blue";
        else if (Math.abs(r - 0.62) < 0.088 && Math.sin(ang * 4 + 0.7) > -0.1) token = "blueHi";
        else if (Math.abs(r - 0.35) < 0.092 && Math.sin(ang * 3 + 1.8) > -0.2) token = "blue";
        else if (r < 0.1) token = "blue";
        b.set(x, y, surfaceZ, tokenRgb(token));
      }
    }
  );
}

/* --------------------------- animated overlay ---------------------------- */

/** Hard-alpha canvas sprite dimensions for one shared waterfall frame. */
export const FOUNTAIN_WATER_FRAME = { w: 100, h: 104, anchorX: 50, anchorY: 76 } as const;
export const FOUNTAIN_WATER_FRAME_COUNT = 12;
export const FOUNTAIN_WATER_FRAME_MS = 110;

/** Screen offsets (away from the prop anchor, +down/-up) for the baked pools.
 * Elliptical ground-plane radii are squashed 0.68× vertically to match ply2d. */
const POOLS = {
  basin: { cy: -11, rx: 31.4, ry: 14.9 },
  mid: { cy: -28, rx: 13.6, ry: 6.2 },
  top: { cy: -44, rx: 8.7, ry: 3.9 },
} as const;

interface FallStream {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: 1 | 2;
  seed: number;
  speed: 1 | 2;
  patterns: readonly (readonly (number | null)[])[];
}

const TOKEN = {
  foam: packToken("glassHi"),
  sparkle: packToken("screenGlow"),
  pale: packToken("glassB"),
  water: packToken("glassA"),
  blue: packToken("blue"),
} as const;

function px(buf: PixelBuffer, lx: number, ly: number, token: number | null): void {
  if (token === null) return;
  const fx = FOUNTAIN_WATER_FRAME.anchorX + Math.round(lx);
  const fy = FOUNTAIN_WATER_FRAME.anchorY + Math.round(ly);
  if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) return;
  buf.data[fy * buf.width + fx] = token >>> 0;
}

function fxEllipseInside(
  lx: number,
  ly: number,
  cy: number,
  rx: number,
  ry: number,
  margin = 0
): boolean {
  const nx = lx / (rx - margin);
  const ny = (ly - cy) / (ry - margin);
  return nx * nx + ny * ny <= 1;
}

/** Ellipse leading edge y at horizontal offset x. */
function ellipseEdgeY(x: number, cy: number, rx: number, ry: number): number {
  const k = Math.max(-1, Math.min(1, x / rx));
  return cy + ry * Math.sqrt(Math.max(0, 1 - k * k));
}

const WATER_DASH: readonly (number | null)[] = [
  TOKEN.sparkle,
  TOKEN.pale,
  null,
  TOKEN.water,
  TOKEN.foam,
  null,
];
const WATER_LACE: readonly (number | null)[] = [
  TOKEN.sparkle,
  null,
  TOKEN.pale,
  TOKEN.water,
  TOKEN.foam,
  null,
  TOKEN.sparkle,
  TOKEN.pale,
];
const WATER_PAIR = [
  [TOKEN.sparkle, TOKEN.pale, null, TOKEN.foam, TOKEN.pale, null],
  [null, TOKEN.water, TOKEN.sparkle, null, TOKEN.pale, TOKEN.foam],
];
const WATER_SLIM: readonly (number | null)[] = [
  TOKEN.pale,
  null,
  TOKEN.sparkle,
  TOKEN.water,
  null,
  TOKEN.foam,
];

function buildCascadeStreams(): { topToMid: FallStream[]; midToBasin: FallStream[] } {
  const topToMid: FallStream[] = [];
  const topRim = { z: -46, rx: 12.6, ry: 6.2 };
  for (const [idx, deg] of [32, 58, 90, 122, 148].entries()) {
    const theta = (deg * Math.PI) / 180;
    const x0 = Math.cos(theta) * topRim.rx;
    const y0 = topRim.z + Math.sin(theta) * topRim.ry + 0.5;
    const x1 = x0 * 0.88;
    const y1 = ellipseEdgeY(x1 * 0.95, POOLS.mid.cy, POOLS.mid.rx, POOLS.mid.ry) + 0.4;
    const wide = idx === 1 || idx === 2 || idx === 3;
    topToMid.push({
      x0,
      y0,
      x1,
      y1,
      width: wide ? 2 : 1,
      seed: idx * 5 + 1,
      speed: idx % 2 === 0 ? 2 : 1,
      patterns: wide ? WATER_PAIR : [idx === 0 ? WATER_LACE : WATER_SLIM],
    });
  }
  const midToBasin: FallStream[] = [];
  const midRim = { z: -30, rx: 19.2, ry: 9.0 };
  for (const [idx, deg] of [24, 45, 68, 90, 112, 135, 156].entries()) {
    const theta = (deg * Math.PI) / 180;
    const x0 = Math.cos(theta) * midRim.rx;
    const y0 = midRim.z + Math.sin(theta) * midRim.ry + 0.6;
    const x1 = x0 * 0.86;
    const y1 = ellipseEdgeY(x1, POOLS.basin.cy, POOLS.basin.rx, POOLS.basin.ry) + 0.4;
    const wide = idx % 2 === 1;
    const speed: 1 | 2 = idx % 2 === 0 ? 2 : 1;
    midToBasin.push({
      x0,
      y0,
      x1,
      y1,
      width: wide ? 2 : 1,
      seed: 100 + idx * 7,
      speed,
      // 8-row lace patterns need the 2px/frame slide (24px over 12 frames);
      // slower 1px/frame streams use the 6-row dash patterns.
      patterns: wide ? WATER_PAIR : [speed === 2 ? WATER_LACE : WATER_DASH],
    });
  }
  return { topToMid, midToBasin };
}

const STREAMS = buildCascadeStreams();

function drawStream(buf: PixelBuffer, s: FallStream, frame: number): void {
  const yLo = Math.floor(Math.min(s.y0, s.y1));
  const yHi = Math.ceil(Math.max(s.y0, s.y1));
  const spanY = s.y1 - s.y0;
  if (spanY <= 0) return;
  for (let y = yLo; y <= yHi; y++) {
    const t = Math.max(0, Math.min(1, (y - s.y0) / spanY));
    const centre = Math.round(s.x0 + (s.x1 - s.x0) * t);
    for (let k = 0; k < s.width; k++) {
      const x = centre + (s.width === 1 ? 0 : k - 1);
      // Subtracting the frame-driven offset makes the dash pattern slide DOWN
      // 1–2px per frame. Periods 6 and 8 both divide the total 12/24px travel,
      // so frame 11 wraps cleanly onto frame 0.
      const pattern = s.patterns[k % s.patterns.length];
      const idx = y - frame * s.speed + s.seed * 3 + k * 3;
      const pat = pattern[((idx % pattern.length) + pattern.length) % pattern.length];
      if (pat !== null) px(buf, x, y, pat);
    }
  }
}

/**
 * Generate one seamless 12-frame loop of sparse water motion in local screen
 * pixels (x: -50..49, y: -76..27 relative to the fountain's ground anchor).
 * Every opaque pixel comes from STACK_PALETTE; non-water pixels are transparent.
 */
export function fountainWaterFrame(frame: number): PixelBuffer {
  const f = ((frame % FOUNTAIN_WATER_FRAME_COUNT) + FOUNTAIN_WATER_FRAME_COUNT) % FOUNTAIN_WATER_FRAME_COUNT;
  const buf = createPixelBuffer(FOUNTAIN_WATER_FRAME.w, FOUNTAIN_WATER_FRAME.h, 0);

  /* 1. Top bowl jet: a little rising plume and curling droplets. */
  const jetBaseY = -55;
  const jetRise = (f % 4) < 2 ? 0 : 1;
  for (let r = 0; r <= 5; r++) {
    const y = jetBaseY - r - jetRise;
    const tok = r === 5 ? TOKEN.foam : r % 2 === 0 ? TOKEN.pale : TOKEN.foam;
    px(buf, 0, y, tok);
    if (r > 0 && r < 5) {
      px(buf, r % 2 === 0 ? 1 : -1, y, r === 3 ? TOKEN.pale : TOKEN.sparkle);
    }
  }
  // Crown droplets arc outward and fall back toward the bowl rim.
  for (const side of [-1, 1]) {
    for (let p = 0; p < 4; p++) {
      const phase = (f + p * 3 + (side > 0 ? 1 : 0)) % 12;
      const dx = side * (2 + Math.round(phase * 0.5));
      const dy = -62 + Math.round(Math.abs(phase - 6) * 0.9) - 3;
      const tok = phase < 5 ? TOKEN.foam : phase < 9 ? TOKEN.pale : TOKEN.sparkle;
      if (Math.abs(dx) <= 9) {
        px(buf, side < 0 ? dx : dx - 1, dy, tok);
        if (phase >= 3 && phase <= 7) px(buf, side < 0 ? dx : dx - 1, dy + 1, TOKEN.pale);
      }
    }
  }
  px(buf, 0, jetBaseY + 1, TOKEN.sparkle);

  /* 2. Running cascades between the three bowls. */
  for (const s of STREAMS.topToMid) drawStream(buf, s, f);
  for (const s of STREAMS.midToBasin) drawStream(buf, s, f);

  /* 3. Ripples spreading across each pool (clipped to the water ellipse). */
  const ripple = (
    pool: { cy: number; rx: number; ry: number },
    step: number,
    phaseOffset: number,
    colorEarly: number,
    colorLate: number
  ) => {
    for (let slot = 0; slot < 2; slot++) {
      const life = (f + slot * 6 + phaseOffset) % 12;
      const rx = 2.4 + life * step;
      const t = life / 11;
      const color = t < 0.28 ? colorEarly : t < 0.68 ? TOKEN.foam : colorLate;
      const minX = Math.max(-pool.rx + 1, -rx);
      const maxX = Math.min(pool.rx - 1, rx);
      for (let lx = Math.round(minX); lx <= Math.round(maxX); lx++) {
        const nx = lx / rx;
        const h = Math.sqrt(Math.max(0, 1 - nx * nx));
        const yFront = pool.cy + h * (rx * (pool.ry / pool.rx));
        if (!fxEllipseInside(lx, yFront, pool.cy, pool.rx, pool.ry, 0.6)) continue;
        // Broken arcs: keep the front and side glints, skip chunks for hand-drawn texture.
        const ang = Math.atan2(h, nx);
        if (Math.sin(ang * 9 + slot * 2.1 + phaseOffset) < -0.3) continue;
        px(buf, lx, yFront, color);
        if (life < 4 && lx % 2 === 0) px(buf, lx, yFront + 1, colorLate);
      }
      // A shorter back-wave glimmer for depth.
      if (life >= 3 && life <= 8) {
        for (
          let lx = Math.round(Math.max(-pool.rx + 2, -rx * 0.8));
          lx <= Math.round(Math.min(pool.rx - 2, rx * 0.8));
          lx++
        ) {
          if ((lx + life + slot) % 3 !== 0) continue;
          const nx = lx / rx;
          const yBack =
            pool.cy - Math.sqrt(Math.max(0, 1 - nx * nx)) * (rx * (pool.ry / pool.rx));
          if (fxEllipseInside(lx, yBack, pool.cy, pool.rx, pool.ry, 1)) px(buf, lx, yBack, TOKEN.pale);
        }
      }
    }
  };
  ripple(POOLS.basin, 1.15, 0, TOKEN.sparkle, TOKEN.blue);
  ripple(POOLS.mid, 0.48, 3, TOKEN.foam, TOKEN.pale);
  ripple(POOLS.top, 0.34, 7, TOKEN.foam, TOKEN.pale);

  /* 4. Splash crowns on the basin where the mid-bowl streams strike, plus a
 couple of slow drifting sparkles on the open water. */
  for (const [idx, s] of STREAMS.midToBasin.entries()) {
    const cxp = Math.round(s.x1);
    const cyp = Math.round(s.y1) - 1;
    const phase = (f + idx * 2 + s.seed) % 6;
    const tips: Array<[number, number, number]> = [
      [0, -1, phase < 3 ? TOKEN.foam : TOKEN.pale],
      [-1, 0, TOKEN.pale],
      [1, 0, phase === 1 || phase === 2 ? TOKEN.foam : TOKEN.pale],
      [0, 0, TOKEN.sparkle],
    ];
    if (phase === 0 || phase === 3) tips.push([-2, 1, TOKEN.pale], [2, 1, TOKEN.pale]);
    for (const [dx, dy, tok] of tips) {
      if (fxEllipseInside(cxp + dx, cyp + dy, POOLS.basin.cy, POOLS.basin.rx, POOLS.basin.ry, 0.6)) {
        px(buf, cxp + dx, cyp + dy, tok);
      }
    }
  }
  // Splash pins within the mid bowl under the upper bowl's streams.
  for (const [idx, s] of STREAMS.topToMid.entries()) {
    const cxp = Math.round(s.x1);
    const cyp = Math.round(s.y1) - 1;
    const flick = (f + idx * 3) % 4;
    if (flick < 2) px(buf, cxp, cyp, TOKEN.foam);
    if (flick === 1) px(buf, cxp + (idx % 2 ? 1 : -1), cyp, TOKEN.pale);
  }
  // Quiet drifting glints around the basin (stay within open water, clear of rim).
  for (let i = 0; i < 5; i++) {
    const phase = (f + i * 3) % 12;
    const theta = (i * 2.399 + phase * 0.11) % (Math.PI * 2);
    const rr = 0.46 + 0.33 * Math.sin(i * 1.7 + 0.6);
    const lx = Math.round(Math.cos(theta) * POOLS.basin.rx * rr);
    const ly = Math.round(POOLS.basin.cy + Math.sin(theta) * POOLS.basin.ry * rr);
    if (fxEllipseInside(lx, ly, POOLS.basin.cy, POOLS.basin.rx, POOLS.basin.ry, 1.5)) {
      px(buf, lx, ly, i % 2 === 0 ? TOKEN.pale : TOKEN.sparkle);
    }
  }

  return buf;
}

/** Precomputed frame set for the runtime overlay (built once per page). */
export function buildFountainWaterFrames(): PixelBuffer[] {
  return Array.from({ length: FOUNTAIN_WATER_FRAME_COUNT }, (_, f) => fountainWaterFrame(f));
}

/** Integer loop frame for a scene clock; reduced motion holds frame 0. */
export function fountainFrameForTime(
  nowMs: number,
  startMs: number,
  reducedMotion: boolean
): number {
  if (reducedMotion) return 0;
  return (
    Math.floor(Math.max(0, nowMs - startMs) / FOUNTAIN_WATER_FRAME_MS) %
    FOUNTAIN_WATER_FRAME_COUNT
  );
}

/** Palette tokens the overlay is allowed to paint (locked by the unit gate). */
export const FOUNTAIN_WATER_TOKENS: readonly StackToken[] = [
  "glassHi",
  "glassB",
  "glassA",
  "screenGlow",
  "blue",
] as const;
