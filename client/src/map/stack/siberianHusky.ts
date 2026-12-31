// Animated Siberian Husky companion beside the first bench in front of the
// Large 1 meeting room (`garden_bench_north_1`): palette-locked, hard-alpha
// pixel-art frames drawn onto a private CanvasTexture.
//
// Default state: sits facing south beside the bench with his fluffy plume
// tail wagging left ↔ right (modeled on the front-sitting Husky pixel-art
// reference: pointed ears, charcoal mask with blaze/brows, icy-blue eyes,
// happy smiling pink tongue, dark V-neck collar chevron, white legs/paws).
// Clicking him plays a visual howl (traced from the 3/4 side-sitting howling
// Husky reference, mirrored up-left: wide open "AWOOO!" mouth, squinting eye
// with a tiny tear, big swept-back ear, bold dark back & shoulder flames,
// curved white haunch, perky white-tipped tail, and pale-blue howl puffs).
// Animation only (no audio). Under prefers-reduced-motion the idle holds
// frame 0 and clicking shows the static howling pose briefly.

import { packToken, type StackToken } from "./palette";
import { createPixelBuffer, type PixelBuffer } from "./raster";
import { MAP_LABELS, MAP_RUNTIME_ERRORS } from "../mapMessages";

export const HUSKY_ANIM_FRAME = { w: 50, h: 50, anchorX: 25, anchorY: 45 } as const;
export const HUSKY_IDLE_FRAME_MS = 180;
export const HUSKY_HOWL_FRAME_MS = 140;
export const HUSKY_REDUCED_HOWL_MS = 1200;

/** World placement beside garden_bench_north_1 (bench rect x346..454,
 * y581..607, in front of Large 1): 12px clear to the right of the bench,
 * shadow/feet on the same floor line as the bench base. */
export const BENCH_HUSKY_PLACEMENT = {
  id: "bench_husky",
  name: MAP_LABELS.companions.husky,
  x: 482,
  y: 606,
} as const;

/** Palette tokens the husky overlay is allowed to paint (all in STACK_PALETTE). */
export const HUSKY_ANIM_TOKENS: readonly StackToken[] = [
  "outline",
  "inkDark",
  "screen",
  "metalDark",
  "metal",
  "metalHi",
  "paperShade",
  "milk",
  "paper",
  "blueDark",
  "blue",
  "blueHi",
  "coralHi",
  "coralFront",
  "shadow",
  "shadowDark",
] as const;

type Glyph =
  | "K"
  | "I"
  | "C"
  | "G"
  | "g"
  | "h"
  | "c"
  | "W"
  | "w"
  | "D"
  | "B"
  | "b"
  | "P"
  | "R"
  | "S"
  | "s";

const TOKEN: Record<Glyph, number> = {
  K: packToken("outline"),
  I: packToken("inkDark"),
  C: packToken("screen"),
  G: packToken("metalDark"),
  g: packToken("metal"),
  h: packToken("metalHi"),
  c: packToken("paperShade"),
  W: packToken("milk"),
  w: packToken("paper"),
  D: packToken("blueDark"),
  B: packToken("blue"),
  b: packToken("blueHi"),
  P: packToken("coralHi"),
  R: packToken("coralFront"),
  S: packToken("shadow"),
  s: packToken("shadowDark"),
};

function put(buf: PixelBuffer, lx: number, ly: number, glyph: Glyph): void {
  const fx = HUSKY_ANIM_FRAME.anchorX + lx;
  const fy = HUSKY_ANIM_FRAME.anchorY + ly;
  if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) return;
  buf.data[fy * buf.width + fx] = TOKEN[glyph] >>> 0;
}

/** Draw an ASCII sprite matrix anchored so `(ox, oy)` is its top-left offset
 * relative to `(HUSKY_ANIM_FRAME.anchorX, HUSKY_ANIM_FRAME.anchorY)`. */
function blitAscii(
  buf: PixelBuffer,
  ox: number,
  oy: number,
  rows: readonly string[]
): void {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    for (let c = 0; c < row.length; c++) {
      const ch = row[c]!;
      if (ch === "." || ch === " ") continue;
      const color = TOKEN[ch as Glyph];
      if (color === undefined) {
        throw new RangeError(MAP_RUNTIME_ERRORS.unknownHuskyGlyph(ch));
      }
      put(buf, ox + c, oy + r, ch as Glyph);
    }
  }
}

function drawShadow(buf: PixelBuffer, rx = 12, ry = 2, cy = 1): void {
  for (let dy = -ry; dy <= ry; dy++) {
    const ratio = Math.max(0, 1 - (dy * dy) / (ry * ry + 0.5));
    const half = Math.round(rx * Math.sqrt(ratio));
    if (half <= 0) continue;
    const ly = cy + dy;
    for (let lx = -half; lx < half; lx++) {
      if (((lx + ly) & 1) !== 0) continue;
      const d = (lx / rx) * (lx / rx) + (dy / ry) * (dy / ry);
      put(buf, lx, ly, d < 0.5 ? "S" : "s");
    }
  }
}

// Lush charcoal/silver/snow-white Siberian Husky sickle-plume tail frames
// emerging behind the right haunch of the front-sitting body.
// Grid coords: ox=+7, oy=-28 so col 0 = lx+7, row 0 = ly-28.
const TAIL_CENTER: readonly string[] = [
  ".........KKK....", // -28
  "........KWWwK...", // -27
  ".......KWWwwcK..", // -26
  "......KWWcghgK..", // -25
  "......KWcgGGCK..", // -24
  "......KcgGICIK..", // -23
  "......KgGICICgK.", // -22
  "......KGICICgK..", // -21
  ".....KGICICghK..", // -20
  ".....KGICIgghK..", // -19
  "....KGICIgghK...", // -18
  "....KGICIgghK...", // -17
  "...KGICIgghK....", // -16
  "...KGICIGghK....", // -15
  "..KGIICIGgKK....", // -14
  ".KGIICGgKK......", // -13
  "KGIIGgKK........", // -12
  "KGIgKK..........", // -11
  "KKK.............", // -10
];

const TAIL_RIGHT: readonly string[] = [
  "............KKK.", // -28
  "...........KWWwK", // -27
  "..........KWWwwK", // -26
  ".........KWWcghK", // -25
  ".........KWcgGCK", // -24
  "........KcgGICIK", // -23
  "........KgGICIgK", // -22
  ".......KGICICghK", // -21
  ".......KGICIgghK", // -20
  "......KGICIgghK.", // -19
  ".....KGICIgghK..", // -18
  ".....KGICIgghK..", // -17
  "....KGICIGghK...", // -16
  "...KGIICIGgKK...", // -15
  "..KGIICGgKK.....", // -14
  ".KGIIGgKK.......", // -13
  "KGIIGKK.........", // -12
  "KGIgK...........", // -11
  "KKK.............", // -10
];

const TAIL_LEFT: readonly string[] = [
  "....KKK.........", // -28
  "...KWWwK........", // -27
  "..KWWwwcK.......", // -26
  "..KWcghgK.......", // -25
  "..KcgGGCK.......", // -24
  "..KgGICIK.......", // -23
  "..KGICICgK......", // -22
  "..KGICICghK.....", // -21
  "..KGICIgghK.....", // -20
  "..KGICIgghK.....", // -19
  "..KGICIgghK.....", // -18
  ".KGICIgghK......", // -17
  ".KGICIGghK......", // -16
  ".KGIICGgK.......", // -15
  "KGIICGgK........", // -14
  "KGIIGgK.........", // -13
  "KGIgKK..........", // -12
  "KIKK............", // -11
  "KK..............", // -10
];

const TAILS = {
  center: TAIL_CENTER,
  right: TAIL_RIGHT,
  left: TAIL_LEFT,
} as const;

function drawTail(buf: PixelBuffer, tail: readonly string[]): void {
  blitAscii(buf, 7, -28, tail);
}

// Front-sitting Siberian Husky body modeled on the pixel-art Husky reference
// (strictly 23 cols, ox=-11, oy=-17, exact palindrome symmetry around col 11):
//  - Connected dark charcoal + cool slate V-neck collar dipping into white chest
//  - Fluffy snow-white chest with soft cream shading (no dark belly bullseye)
//  - Curved dark haunches tapering into white thigh flashes & tucked hind paws
//  - Sturdy straight white front legs with neat rounded toes
const IDLE_BODY: readonly string[] = [
  "..KIIICCIIIIIIICCIIIK..", // -17 (connected charcoal/slate collar band)
  "..KIICCcWWIIIWWcCCIIK..", // -16 (clean V-neck chevron dip into chest)
  "..KICChWWWWCWWWWhCCIK..", // -15
  ".KICCgWWWWWWWWWWWgCCIK.", // -14
  ".KICcWWWWWWWWWWWWWcCIK.", // -13
  ".KICcWWwWWWWWWWwWWcCIK.", // -12
  "KIICcWWwKWWcWWKwWWcCIIK", // -11
  "KIICKWWwKWWWWWKWWwKCIIK", // -10
  "KICCKWWwKWWWWWKWWwKCCIK", // -9
  "KICIKWWwKWcccWKWWwKICIK", // -8  (soft warm cream belly shadow)
  "KICIKWWwKchhhcKWWwKICIK", // -7
  "KIGWKWWwKchggcKWWwKWGIK", // -6  (curved white thigh flashes)
  "KIWWKWWwKchggcKWWwKWWIK", // -5
  "KWWcKWWwKKhhhKKWWwKcWWK", // -4
  "KWWcKWWwK.KKK.KWWwKcWWK", // -3  (symmetric tucked white hind paws)
  "KWWcKWWwK.....KWWwKcWWK", // -2
  "KWgcKWgwK.....KwgWKcgWK", // -1  (clean toe ticks)
  ".KKK.KKK.......KKK.KKK.", //  0
];

// Front-sitting Siberian Husky head (strictly 23 cols, ox=-11, oy=-36,
// exact odd-width symmetry around col 11 = lx 0, top-left eye glint):
//  - Tall sharp pointed ears with warm pink inside & cool slate outer sheen
//  - Crisp charcoal/slate mask, white vertical blaze & eyebrow diamonds
//  - Bright, soulful icy-blue eyes (white glint top-left + crisp dark pupil)
//  - Inverted-triangle black nose, happy upturned smile & neat 3px pink tongue
const IDLE_HEAD: readonly string[] = [
  "...KK.............KK...", // -36 (tall pointed Husky ear tips)
  "..KIGK...........KGIK..", // -35
  "..KIPGK.........KGPIK..", // -34
  ".KICPGGK.KKKKK.KGGPCIK.", // -33
  ".KICPPGKICCCCCIKGPPCIK.", // -32
  ".KICPPRICCCWCCCIRPPCIK.", // -31 (crisp narrow white forehead blaze)
  ".KIGPGICWWCWCWWCIGPGIK.", // -30 (signature white brow diamonds)
  ".KIICIIWWICWCIWWIICIIK.", // -29
  "..KIICIIICWWWCIIICIIK..", // -28 (clean dark upper lash ridge)
  ".KIICIwbBIWWWIwbBICIIK.", // -27 (bright glacial-blue upper iris + white glint)
  ".KIWWcbKBWWWWWbKBcWWIK.", // -26 (soulful icy-blue lower iris + dark pupil)
  "KWWcWWWWWWwwwWWWWWWcWWK", // -25 (fluffy wide snow-white cheek tufts)
  "KWWWWWWWWcIKIcWWWWWWWWK", // -24 (rounded black button nose top)
  ".KccWWWWKWWKWWKWWWWccK.", // -23 (nose philtrum + upturned smile corners)
  "..KccWWWWKRRRKWWWWccK..", // -22 (rosy open smile mouth)
  "...KchWWWKPPPKWWWhcK...", // -21 (neat rounded 3px pink tongue)
  "....KchWWcKKKcWWhcK....", // -20
  ".....KKchWWWWWhcKK.....", // -19 (clean white chin)
  ".....KIIICCWCCIIIK.....", // -18 (seamless join into V-neck collar)
];

// Happy relaxed smile-blink variant for idle frame 6 (23 cols, ox=-11, oy=-36).
const IDLE_HEAD_BLINK: readonly string[] = [
  "...KK.............KK...", // -36
  "..KIGK...........KGIK..", // -35
  "..KIPGK.........KGPIK..", // -34
  ".KICPGGK.KKKKK.KGGPCIK.", // -33
  ".KICPPGKICCCCCIKGPPCIK.", // -32
  ".KICPPRICCCWCCCIRPPCIK.", // -31
  ".KIGPGICWWCWCWWCIGPGIK.", // -30
  ".KIICIIWWICWCIWWIICIIK.", // -29
  "..KIICIIICWWWCIIICIIK..", // -28
  ".KIICIcKcIWWWIcKcICIIK.", // -27 (sweet joyful ^ ^ closed eyes)
  ".KIWWcKWKWWWWWKWKcWWIK.", // -26
  "KWWcWWWWWWwwwWWWWWWcWWK", // -25
  "KWWWWWWWWcIKIcWWWWWWWWK", // -24
  ".KccWWWWKWWKWWKWWWWccK.", // -23
  "..KccWWWWKRRRKWWWWccK..", // -22
  "...KchWWWKPPPKWWWhcK...", // -21
  "....KchWWcKKKcWWhcK....", // -20
  ".....KKchWWWWWhcKK.....", // -19
  ".....KIIICCWCCIIIK.....", // -18
];

function drawBody(buf: PixelBuffer): void {
  drawShadow(buf, 12, 2, 1);
  blitAscii(buf, -11, -17, IDLE_BODY);
}

/** Sitting, alert happy face modeled on the pixel-art Husky reference. */
function drawIdleHead(buf: PixelBuffer, blink = false): void {
  blitAscii(buf, -11, -36, blink ? IDLE_HEAD_BLINK : IDLE_HEAD);
}

const IDLE_TAILS: readonly (keyof typeof TAILS)[] = [
  "center",
  "right",
  "right",
  "center",
  "left",
  "left",
  "center",
  "right",
];

export const HUSKY_IDLE_FRAME_COUNT = IDLE_TAILS.length;

export function huskyIdleFrame(frame: number): PixelBuffer {
  const f =
    ((frame % HUSKY_IDLE_FRAME_COUNT) + HUSKY_IDLE_FRAME_COUNT) % HUSKY_IDLE_FRAME_COUNT;
  const buf = createPixelBuffer(HUSKY_ANIM_FRAME.w, HUSKY_ANIM_FRAME.h, 0);
  drawTail(buf, TAILS[IDLE_TAILS[f]!]);
  drawBody(buf);
  drawIdleHead(buf, f === 6);
  return buf;
}

type HowlStage = "lift" | "mid" | "peak";

interface HowlPose {
  stage: HowlStage;
  headDx: number;
  headDy: number;
  tailDy: number;
  puffs: number;
  tear: boolean;
}

/**
 * Eight-frame visual howl triggered by a click:
 *  - 0: anticipation tilt-up (head lifts 45° up-left, mouth opening)
 *  - 1: rising into skyward howl (first puff & tear appear)
 *  - 2–4: full skyward "AWOOO!" peak with subtle head lift & rising puffs
 *  - 5–6: sustained ease-out with fading puffs
 *  - 7: smooth settle back through the 45° lift toward idle
 */
const HOWL_SEQUENCE: readonly HowlPose[] = [
  { stage: "lift", headDx: 0, headDy: 0, tailDy: 1, puffs: 0, tear: false },
  { stage: "mid", headDx: 0, headDy: 1, tailDy: 0, puffs: 1, tear: true },
  { stage: "peak", headDx: 0, headDy: 0, tailDy: 0, puffs: 2, tear: true },
  { stage: "peak", headDx: 0, headDy: 0, tailDy: -1, puffs: 3, tear: true },
  { stage: "peak", headDx: -1, headDy: 0, tailDy: -1, puffs: 4, tear: true },
  { stage: "mid", headDx: 0, headDy: 0, tailDy: 0, puffs: 5, tear: true },
  { stage: "mid", headDx: 0, headDy: 1, tailDy: 0, puffs: 6, tear: true },
  { stage: "lift", headDx: 0, headDy: 1, tailDy: 1, puffs: 7, tear: false },
];

export const HUSKY_HOWL_FRAME_COUNT = HOWL_SEQUENCE.length;
/** Static reduced-motion howl pose (head thrown back, mouth open, tear/puffs). */
export const HUSKY_REDUCED_HOWL_FRAME = 3;

interface PuffSpec {
  x: number;
  y: number;
  size: "lg" | "sm" | "dot";
}

const HOWL_PUFF_SETS: readonly (readonly PuffSpec[])[] = [
  [],
  [
    { x: -11, y: -36, size: "sm" },
    { x: -13, y: -38, size: "dot" },
  ],
  [
    { x: -11, y: -36, size: "lg" },
    { x: -14, y: -38, size: "sm" },
    { x: -16, y: -35, size: "dot" },
  ],
  [
    { x: -11, y: -36, size: "lg" },
    { x: -15, y: -38, size: "lg" },
    { x: -13, y: -33, size: "sm" },
    { x: -17, y: -35, size: "dot" },
  ],
  [
    { x: -12, y: -37, size: "lg" },
    { x: -16, y: -39, size: "sm" },
    { x: -14, y: -34, size: "sm" },
    { x: -18, y: -36, size: "dot" },
  ],
  [
    { x: -12, y: -37, size: "sm" },
    { x: -15, y: -39, size: "dot" },
  ],
  [{ x: -14, y: -38, size: "dot" }],
  [],
];

// Full 3/4 side-sitting howling Husky body traced from the howling Husky
// reference (mirrored to face up-LEFT, strictly 30 cols, ox=-13, oy=-25):
//  - Unified charcoal + cool slate (`I`/`C`) coat with subtle rim light (`G`)
//  - Graceful diagonal sweeping shoulder flames across proud snow-white chest
//  - Clean staggered 3/4 white front legs with neat rounded toes
//  - Plump curved white hind haunch & tucked hind paw
const HOWL_BODY: readonly string[] = [
  ".....KWWWWWWWWWWWCIIIIK.......", // -25 (joins head cleanly with zero step!)
  "....KWWcWWWWWWWWWCCIIIK.......", // -24 (gentle proud chest curve!)
  "....KWWWWccWWWWWWCIICIIK......", // -23 (warm cream neck ruff)
  "...KWWWWWWWWWWWWCIIICIIK......", // -22
  "...KWWWWWWWWWWWCIIIIICIIK.....", // -21 (upper flame sweeps diagonally!)
  "..KWWWWWWWWWWCIIIIICCCIIK.....", // -20
  "..KWWWWWWWWWcCIIICCCCIICIIK...", // -19
  "..KWWWWWWWWWWWCIIIIICICIIK....", // -18
  "..KWWWWWWWWWWWWCIIIIIICIIK....", // -17
  "..KWWWWWWWWWWcCCIIIIICICIIK...", // -16 (lower shoulder curve sweeps gently!)
  "..KWWWWWWWWWcCIIIIIICICIIIK...", // -15
  "...KWWWWWWWWWWCIIIIICICIIIK...", // -14
  "...KWWWWWWWWWWWWWWCIIICIIIK...", // -13
  "...KWWwWWWWWWWWWWWCIIICIIIK...", // -12
  "...KWWwWWWWWWWWWWWCIIIICIIK...", // -11
  "...KWWwWWWWWWWWWWCCIIIICIIK...", // -10
  "...KWWcKWWWWWWWWKIIICGICIIK...", // -9  (dark hip separates front & hind)
  "...KWWcKWWWWWWWcKIIIGWCCIIK...", // -8
  "...KWWcKWWWWWWWcKIIGWWWCIIK...", // -7  (smooth curved white hind haunch)
  "...KWWcKWWWWWWWcKIGWWWWCIIK...", // -6
  "..KWWWcKWWWWWWWcKIGWWWWcIIK...", // -5
  "..KWWWcKWWWKWWWcKKWWWWWWcIK...", // -4
  "..KWWccKWWcKWWWcK.KWWWWWcIK...", // -3
  ".KWWWcWKWWcKWWccK.KWWWWccK....", // -2
  ".KWgcWWKWgcKWgcWK..KWWgcWK....", // -1  (clean rounded paws + toe ticks)
  "..KKKKK.KKK.KKKK....KKKKK.....", //  0
];

// Lush perky charcoal/silver/white-tipped Husky plume tail curling happily
// behind the hind haunch (matches Idle's tail texture, ox=+10, oy=-15).
const HOWL_TAIL: readonly string[] = [
  "......KKK...", // -15
  ".....KWWwK..", // -14
  "....KWWwwcK.", // -13
  "...KWWcghGK.", // -12
  "...KWcgGCIK.", // -11
  "..KcgGICCIK.", // -10
  "..KGICICIK..", // -9
  ".KGIICICIK..", // -8
  "KGIICICIK...", // -7
  "KGIICCIK....", // -6
  "KGIICIK.....", // -5
  ".KKKKK......", // -4
];

// Stage A: Anticipation / settle head (tilted ~45° up-left, mouth just parting,
// sleek pointed swept-back ear, strictly 28 cols, ox=-13, oy=-41).
const HOWL_HEAD_LIFT: readonly string[] = [
  "............................", // -41
  "............................", // -40
  "............................", // -39
  ".....KK.....................", // -38 (upturned snout rising!)
  "....KIIKKKK.................", // -37
  "...KIIWWWWCCKK..............", // -36
  "...KIIRWWWWCCCK.............", // -35 (mouth parting to start howl)
  "...KIIPPWWWWWWCIKKK.........", // -34
  "...KWWcWWWWWWWWICgWKK.......", // -33 (sleek pointed triangular ear!)
  "....KWWWWWWWWWWICPWGGKK.....", // -32
  "....KWWWWWWWWWWICPPWWGIK....", // -31
  ".....KWWcWWWWWWICgWWIK......", // -30
  ".....KWWWcWWWWWICGGIK.......", // -29
  ".....KWWWWWWWWWCIICIK.......", // -28
  ".....KWWWccWWWWCIIIIK.......", // -27
  ".....KWWWWWWWWWWCIIIIK......", // -26
  ".....KWWWWWWWWWWWCIIIIK.....", // -25
];

// Stage B: Mid-howl head (skyward howl, mouth open slightly narrower than peak,
// sleek pointed swept-back ear, strictly 28 cols, ox=-13, oy=-41).
const HOWL_HEAD_MID: readonly string[] = [
  "......KKK...................", // -41 (blunt upturned dark nose)
  ".....KIIIK..................", // -40
  ".....KIIWWKK................", // -39
  ".....KIIRWWKKK..............", // -38
  ".....KIIRWWCCKK.............", // -37
  "....KIIRPPWWWWCKK...........", // -36 (open howling mouth + tongue)
  "....KIIIRPPWWWWWWCK.........", // -35
  "...KWWIIWWWWWWWWWWIKKK......", // -34 (clean rounded white lower jaw)
  "....KWWWWWWWWWWWWWICgWKK....", // -33 (sleek pointed swept-back Husky ear!)
  ".....KWWcWWWWWWWWICPWGGKK...", // -32
  ".....KWWWcWWWWWWWICPPWWGIK..", // -31 (pink & cream inner ear tapering to tip!)
  ".....KWWWWWWWWWWWICgWWIIK...", // -30
  ".....KWWWWWWWWWWWICGGIK.....", // -29
  ".....KWWWWcWWWWWWCIICIK.....", // -28
  ".....KWWWccWWWWWWCIIIIK.....", // -27
  ".....KWWWWWWWWWWWCIIIIK.....", // -26
  ".....KWWWWWWWWWWWCIIIIK.....", // -25
];

// Stage C: Peak "AWOOO!" skyward howling head (wide open coral/pink mouth,
// smooth white cheek, clean dark-and-slate skull cap, sharp pointed swept-back
// ear, strictly 28 cols, ox=-13, oy=-41).
const HOWL_HEAD_PEAK: readonly string[] = [
  "......KKK...................", // -41 (blunt upturned dark nose)
  ".....KIIIK..................", // -40
  ".....KIIWWKK................", // -39
  ".....KIIRWWKKK..............", // -38 (wide open "AWOOO!" mouth)
  ".....KIIRRWWCCKK............", // -37
  "....KIIRRPPWWWWCKK..........", // -36 (coral throat + bright pink tongue)
  "....KIIIRPPWWWWWWCK.........", // -35 (bright white face for squinting eye)
  "...KWWIIWWWWWWWWWWIKKK......", // -34 (rounded projecting white lower jaw)
  "....KWWWWWWWWWWWWWICgWKK....", // -33 (sleek pointed swept-back Husky ear!)
  ".....KWWcWWWWWWWWICPWGGKK...", // -32
  ".....KWWWcWWWWWWWICPPWWGIK..", // -31 (pink & cream inner ear tapering to tip!)
  ".....KWWWWWWWWWWWICgWWIIK...", // -30
  ".....KWWWWWWWWWWWICGGIK.....", // -29
  ".....KWWWWcWWWWWWCIICIK.....", // -28
  ".....KWWWccWWWWWWCIIIIK.....", // -27
  ".....KWWWWWWWWWWWCIIIIK.....", // -26
  ".....KWWWWWWWWWWWCIIIIK.....", // -25 (joins HOWL_BODY with zero seam!)
];

function drawHowlDetails(
  buf: PixelBuffer,
  stage: HowlStage,
  tear: boolean,
  dx: number,
  dy: number
): void {
  // Crisp cute happy squinting eye arch (`◠`) inside the clean white face,
  // comfortably clear of the dark skull cap.
  const eyeYOffset = stage === "lift" ? 2 : 0;
  for (const [x, y] of [
    [-2, -33 + eyeYOffset],
    [-1, -34 + eyeYOffset],
    [0, -34 + eyeYOffset],
    [1, -33 + eyeYOffset],
  ] as const) {
    put(buf, x + dx, y + dy, "K");
  }
  // Tiny glistening icy-blue tear resting cleanly beneath the squinting eye.
  if (tear) {
    put(buf, 0, -32, "b");
    put(buf, 0, -31, "B");
  }
}

function drawHowlPuffs(buf: PixelBuffer, frame: number): void {
  const puffs = HOWL_PUFF_SETS[Math.max(0, Math.min(HOWL_PUFF_SETS.length - 1, frame))] ?? [];
  for (const p of puffs) {
    if (p.size === "lg") {
      // Soft 3×2 rounded airy breath puff with pale highlight & icy shadow.
      put(buf, p.x, p.y - 1, "b");
      put(buf, p.x - 1, p.y, "b");
      put(buf, p.x, p.y, "w");
      put(buf, p.x + 1, p.y, "B");
      put(buf, p.x, p.y + 1, "D");
    } else if (p.size === "sm") {
      // Compact 2×2 wispy puff.
      put(buf, p.x, p.y, "w");
      put(buf, p.x + 1, p.y, "b");
      put(buf, p.x, p.y + 1, "B");
    } else {
      // Tiny trailing mist glint.
      put(buf, p.x, p.y, "b");
    }
  }
}

export function huskyHowlFrame(frame: number): PixelBuffer {
  const f = Math.max(0, Math.min(HUSKY_HOWL_FRAME_COUNT - 1, Math.floor(frame)));
  const pose = HOWL_SEQUENCE[f]!;
  const buf = createPixelBuffer(HUSKY_ANIM_FRAME.w, HUSKY_ANIM_FRAME.h, 0);
  drawShadow(buf, 13, 2, 1);
  blitAscii(buf, 10, -15 + pose.tailDy, HOWL_TAIL);
  blitAscii(buf, -13, -25, HOWL_BODY);
  const head =
    pose.stage === "peak"
      ? HOWL_HEAD_PEAK
      : pose.stage === "mid"
        ? HOWL_HEAD_MID
        : HOWL_HEAD_LIFT;
  blitAscii(buf, -13 + pose.headDx, -41 + pose.headDy, head);
  drawHowlDetails(buf, pose.stage, pose.tear, pose.headDx, pose.headDy);
  drawHowlPuffs(buf, pose.puffs);
  return buf;
}

export interface HuskyFrameSet {
  idle: PixelBuffer[];
  howl: PixelBuffer[];
}

export function buildHuskyFrames(): HuskyFrameSet {
  return {
    idle: Array.from({ length: HUSKY_IDLE_FRAME_COUNT }, (_, f) => huskyIdleFrame(f)),
    howl: Array.from({ length: HUSKY_HOWL_FRAME_COUNT }, (_, f) => huskyHowlFrame(f)),
  };
}

export interface HuskyTimeState {
  mode: "idle" | "howl";
  frame: number;
  howlDone: boolean;
}

/**
 * Pure frame selector for the bench husky. Reduced motion freezes idle on
 * frame 0 and holds the static howling pose for `HUSKY_REDUCED_HOWL_MS` after
 * a click.
 */
export function huskyStateForTime(
  nowMs: number,
  idleStartMs: number,
  howlStartMs: number | null,
  reducedMotion: boolean
): HuskyTimeState {
  if (howlStartMs !== null) {
    const elapsed = Math.max(0, nowMs - howlStartMs);
    if (reducedMotion) {
      if (elapsed < HUSKY_REDUCED_HOWL_MS) {
        return { mode: "howl", frame: HUSKY_REDUCED_HOWL_FRAME, howlDone: false };
      }
      return { mode: "idle", frame: 0, howlDone: true };
    }
    const idx = Math.floor(elapsed / HUSKY_HOWL_FRAME_MS);
    if (idx < HUSKY_HOWL_FRAME_COUNT) {
      return { mode: "howl", frame: idx, howlDone: false };
    }
    return {
      mode: "idle",
      frame:
        Math.floor(Math.max(0, nowMs - idleStartMs) / HUSKY_IDLE_FRAME_MS) %
        HUSKY_IDLE_FRAME_COUNT,
      howlDone: true,
    };
  }
  if (reducedMotion) {
    return { mode: "idle", frame: 0, howlDone: false };
  }
  return {
    mode: "idle",
    frame:
      Math.floor(Math.max(0, nowMs - idleStartMs) / HUSKY_IDLE_FRAME_MS) %
      HUSKY_IDLE_FRAME_COUNT,
    howlDone: false,
  };
}
