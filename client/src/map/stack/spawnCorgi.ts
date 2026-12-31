// Animated Pembroke Welsh Corgi overlay at the west-lounge spawn rug:
// palette-locked hard-alpha pixel-art frames drawn onto a private canvas
// texture without mutating map JSON. Idle cycles subtle breathing/blink frames;
// clicking plays the turn-around shake sequence. Under prefers-reduced-motion,
// idle holds frame 0 and clicking briefly shows the static back pose.

import { packToken, type StackToken } from "./palette";
import { createPixelBuffer, type PixelBuffer } from "./raster";
import { MAP_LABELS, MAP_RUNTIME_ERRORS } from "../mapMessages";

export const CORGI_ANIM_FRAME = { w: 32, h: 32, anchorX: 16, anchorY: 26 } as const;
export const CORGI_IDLE_FRAME_MS = 220;
export const CORGI_SHAKE_FRAME_MS = 100;
export const CORGI_REDUCED_SHAKE_MS = 1200;

/** Authored spawn-area placement (clear inside west_lounge sand rug, east of
 * office_spawn (440, 1605), south of west_lounge_armchair_e (bottom 1569)). */
export const SPAWN_CORGI_PLACEMENT = {
  id: "spawn_corgi",
  name: MAP_LABELS.companions.corgi,
  x: 492,
  y: 1602,
} as const;

/** Palette tokens the corgi overlay is allowed to paint (all in STACK_PALETTE). */
export const CORGI_ANIM_TOKENS: readonly StackToken[] = [
  "outline",
  "inkDark",
  "pot",
  "potHi",
  "potDark",
  "amber",
  "amberHi",
  "woodFront",
  "woodDark",
  "milk",
  "paper",
  "sand",
  "coralHi",
  "coralFront",
  "coral",
  "shadow",
  "shadowDark",
] as const;

const TOKEN: Record<string, number> = {
  K: packToken("outline"),
  I: packToken("inkDark"),
  O: packToken("pot"),
  o: packToken("potHi"),
  r: packToken("potDark"),
  A: packToken("amber"),
  H: packToken("amberHi"),
  F: packToken("woodFront"),
  D: packToken("woodDark"),
  M: packToken("milk"),
  p: packToken("paper"),
  S: packToken("sand"),
  P: packToken("coralHi"),
  R: packToken("coralFront"),
  b: packToken("coral"),
  s: packToken("shadow"),
  d: packToken("shadowDark"),
};

/**
 * Draw an ASCII sprite matrix anchored so `(ox, oy)` is its top-left offset
 * relative to `(CORGI_ANIM_FRAME.anchorX, CORGI_ANIM_FRAME.anchorY)`.
 */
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
      const color = TOKEN[ch];
      if (color === undefined) {
        throw new RangeError(MAP_RUNTIME_ERRORS.unknownCorgiGlyph(ch));
      }
      const fx = CORGI_ANIM_FRAME.anchorX + ox + c;
      const fy = CORGI_ANIM_FRAME.anchorY + oy + r;
      if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) continue;
      buf.data[fy * buf.width + fx] = color >>> 0;
    }
  }
}

/** Soft 50% checker-dithered contact shadow matching the office's props. */
function drawContactShadow(buf: PixelBuffer, rx = 8, ry = 2, cy = 1): void {
  for (let dy = -ry; dy <= ry; dy++) {
    const ratio = Math.max(0, 1 - (dy * dy) / (ry * ry + 0.5));
    const half = Math.round(rx * Math.sqrt(ratio));
    if (half <= 0) continue;
    const ly = cy + dy;
    for (let lx = -half; lx < half; lx++) {
      if (((lx + ly) & 1) !== 0) continue;
      const fx = CORGI_ANIM_FRAME.anchorX + lx;
      const fy = CORGI_ANIM_FRAME.anchorY + ly;
      if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) continue;
      const d = (lx / rx) * (lx / rx) + (dy / ry) * (dy / ry);
      buf.data[fy * buf.width + fx] = (d < 0.5 ? TOKEN.d! : TOKEN.s!) >>> 0;
    }
  }
}

// Sitting & smiling poses (21x25, odd-width 17-col head centered on col 8,
// ox=-10, oy=-25, grounded at ly=-1).

// Default open-mouth smile frame.
const SMILE_A: readonly string[] = [
  ".KKK.........KKK.....", // -25
  "KOOOK.......KOOOK....", // -24
  "KOppOK.....KOppOK....", // -23
  "KOpSOKKKKKKKOSpOK....", // -22
  "KOFOrOOpppOOrOFOK....", // -21
  ".KOOOKOpppOKOOOK.....", // -20
  ".KOOOOOpppOOOOOK.....", // -19
  ".KOOpIOpppOpIOOK.....", // -18
  ".KOOIIOpppOIIOOK.....", // -17
  ".KpppppIPIpppppK.....", // -16
  ".KppKpppIpppKppK.....", // -15
  ".KSppKKPbPKKppSK.....", // -14
  "..KSSpSPbPSpSSK......", // -13
  "..KDFpppSpppFDK......", // -12
  ".KOpppppppppppppKK...", // -11
  ".KppppppppppppppOOK..", // -10
  ".KpppppppppppppOOOOK.", // -9
  ".KSpppppppppppSOOOOOK", // -8
  ".KSSpppppppppSOOppOOK", // -7
  "..KSSpppSSppSFOOppOOK", // -6
  "..KFKppSSKKppSOpSOOOK", // -5
  "..KppKSSK.KppKOppOOOK", // -4
  "..KpSpSSK.KpSpKpppOOK", // -3
  "..KAOAOKK.KAOAKKKppKK", // -2
  "..KKKKK...KKKKK.KKKK.", // -1
];

// Breathing bounce frame (ears lowered 1px, extended tongue).
const SMILE_B: readonly string[] = [
  ".....................", // -25
  ".KKK.........KKK.....", // -24
  "KOOOK.......KOOOK....", // -23
  "KOppOKKKKKKKOppOK....", // -22
  "KOpSOFOpppOFOSpOK....", // -21
  ".KOFOKOpppOKOFOK.....", // -20
  ".KOOOOOpppOOOOOK.....", // -19
  ".KOOpIOpppOpIOOK.....", // -18
  ".KOOIIOpppOIIOOK.....", // -17
  ".KpppppIPIpppppK.....", // -16
  ".KppKpppIpppKppK.....", // -15
  ".KSppKKPbPKKppSK.....", // -14
  "..KSSpSPbPSpSSK......", // -13
  "..KDFppSbSppFDK......", // -12
  ".KOpppppppppppppKK...", // -11
  ".KppppppppppppppOOK..", // -10
  ".KpppppppppppppOOOOK.", // -9
  ".KSpppppppppppSOOOOOK", // -8
  ".KSSpppppppppSOOppOOK", // -7
  "..KSSpppSSppSFOOppOOK", // -6
  "..KFKppSSKKppSOpSOOOK", // -5
  "..KppKSSK.KppKOppOOOK", // -4
  "..KpSpSSK.KpSpKpppOOK", // -3
  "..KAOAOKK.KAOAKKKppKK", // -2
  "..KKKKK...KKKKK.KKKK.", // -1
];

// Wide-grin frame with rosy cheeks.
const SMILE_WIDE: readonly string[] = [
  ".KKK.........KKK.....", // -25
  "KOOOK.......KOOOK....", // -24
  "KOppOK.....KOppOK....", // -23
  "KOpSOKKKKKKKOSpOK....", // -22
  "KOFOrOOpppOOrOFOK....", // -21
  ".KOOOOOpppOOOOOK.....", // -20
  ".KOOIOOpppOOIOOK.....", // -19
  ".KOIOIOpppOIOIOK.....", // -18
  ".KPPppOpppOppPPK.....", // -17
  ".KpppppIPIpppppK.....", // -16
  ".KppKpppRpppKppK.....", // -15
  ".KSppKKPbPKKppSK.....", // -14
  "..KSSpSPbPSpSSK......", // -13
  "..KDFpppSpppFDK......", // -12
  ".KOpppppppppppppKK...", // -11
  ".KppppppppppppppOOK..", // -10
  ".KpppppppppppppOOOOK.", // -9
  ".KSpppppppppppSOOOOOK", // -8
  ".KSSpppppppppSOOppOOK", // -7
  "..KSSpppSSppSFOOppOOK", // -6
  "..KFKppSSKKppSOpSOOOK", // -5
  "..KppKSSK.KppKOppOOOK", // -4
  "..KpSpSSK.KpSpKpppOOK", // -3
  "..KAOAOKK.KAOAKKKppKK", // -2
  "..KKKKK...KKKKK.KKKK.", // -1
];

// Blink frame with closed mouth.
const SMILE_BLINK: readonly string[] = [
  ".KKK.........KKK.....", // -25
  "KOOOK.......KOOOK....", // -24
  "KOppOK.....KOppOK....", // -23
  "KOpSOKKKKKKKOSpOK....", // -22
  "KOFOrOOpppOOrOFOK....", // -21
  ".KOOOOOpppOOOOOK.....", // -20
  ".KOOOOOpppOOOOOK.....", // -19
  ".KOOIIOpppOIIOOK.....", // -18
  ".KOOOOOpppOOOOOK.....", // -17
  ".KpppppIPIpppppK.....", // -16
  ".KppKpppIpppKppK.....", // -15
  ".KSppKKpppKKppSK.....", // -14
  "..KSSppSSSppSSK......", // -13
  "..KDFpppSpppFDK......", // -12
  ".KOpppppppppppppKK...", // -11
  ".KppppppppppppppOOK..", // -10
  ".KpppppppppppppOOOOK.", // -9
  ".KSpppppppppppSOOOOOK", // -8
  ".KSSpppppppppSOOppOOK", // -7
  "..KSSpppSSppSFOOppOOK", // -6
  "..KFKppSSKKppSOpSOOOK", // -5
  "..KppKSSK.KppKOppOOOK", // -4
  "..KpSpSSK.KpSpKpppOOK", // -3
  "..KAOAOKK.KAOAKKKppKK", // -2
  "..KKKKK...KKKKK.KKKK.", // -1
];

// Turn-around & shake poses.

// Side profile pivot (20x22); horizontally mirrored for the return turn.
const TURN_SIDE_L: readonly string[] = [
  "...KKK..KKK.........", // -22
  "..KOOOKKOOOK........", // -21
  "..KOpOKKOpOK........", // -20
  "..KOFOKKOOOK........", // -19
  "..KOOOOOOOOK........", // -18
  ".KOOOpIOOOOK........", // -17
  "KKpppIIOOOOOK.......", // -16
  "KIppppOOOOOOK.......", // -15
  ".KSSppKOOOOOKKK.....", // -14
  "..KSSppOOOOoooOKK...", // -13
  "..KppppOOOOOOOOOoK..", // -12
  ".KppppOOOOOOOOOOOpK.", // -11
  ".KppppOOOOOOOOOOppK.", // -10
  ".KppSpOFOOOOOOOpppK.", // -9
  ".KSSppFFOOOOOOOpppK.", // -8
  "..KSSpFFOOOOOOFpppK.", // -7
  "..KppKrFOrFFrFSpSpK.", // -6
  "..KppKKrKKKKrKKppK..", // -5
  "..KppK........KppK..", // -4
  "..KpSK........KSpK..", // -3
  "..KAOK........KOAK..", // -2
  "..KKKK........KKKK..", // -1
];

// Neutral back view (20x21, ox=-10, oy=-21) matching idle and pivot height.
const BUTT_CENTER: readonly string[] = [
  "..KKK..........KKK..", // -22
  ".KDrOK........KOrDK.", // -21
  ".KFOOK........KOOFK.", // -20
  ".KOOOKKKKKKKKKKOOOK.", // -19
  ".KrOOOOOOOOOOOOOOrK.", // -18
  "..KOOoOOOOOOOOoOOK..", // -17
  "..KOOOOOOOOOOOOOOK..", // -16
  "...KFOoOOOOOOoOFK...", // -15
  "...KDrOOoHHoOOrDK...", // -14
  "...KOOOOOHHOOOOOK...", // -13
  "..KOOOMpOAAOpMOOOK..", // -12
  "..KOOOMpAAAApMOOOK..", // -11
  "..KOOppMMMMMMppOOK..", // -10
  "..KMMppMpMMpMppMMK..", // -9
  ".KSMpMMMMMMMMMMpMSK.", // -8
  ".KSMMMSMMSSMMSSMMSK.", // -7
  ".KSSMMSSKKKKSSMMSSK.", // -6
  "..KMMMpKK..KKpMMMK..", // -5
  "...KMPPK....KPPMK...", // -4
  "...KPPK......KPPK...", // -3
  "....KK........KK....", // -2
];

// Left sway frame; paired with ox=-11 so the head and ears remain anchored.
const BUTT_LEFT: readonly string[] = [
  "...KKK..........KKK..", // -22
  "..KDrOK........KOrDK.", // -21
  "..KFOOK........KOOFK.", // -20
  "..KOOOKKKKKKKKKKOOOK.", // -19
  "..KrOOOOOOOOOOOOOOrK.", // -18
  "...KOOoOOOOOOOOoOOK..", // -17
  "..KOOOOOOOOOOOOOOK...", // -16
  "..KFOoOOOOOOoOFK.....", // -15
  "..KDrOOoHHoOOrDK..D..", // -14
  "..KOOOOOHHOOOOOK...D.", // -13
  ".KOOOMpOAAOpMOOOK....", // -12
  ".KOOOMpAAAApMOOOK..D.", // -11
  ".KOOppMMMMMMppOOK...D", // -10
  ".KMMppMpMMpMppMMK..D.", // -9
  "KSMpMMMMMMMMMMpMSK...", // -8
  "KSMMMSMMSSMMSSMMSK...", // -7
  "KSSMMSSKKKKSSMMSSK...", // -6
  ".KMMMpKK..KKpMMMK....", // -5
  "..KMPPK....KPPMK.....", // -4
  "..KPPK......KPPK.....", // -3
  "...KK........KK......", // -2
];

// Right sway frame keeping head and ears aligned with BUTT_CENTER.
const BUTT_RIGHT: readonly string[] = [
  "..KKK..........KKK...", // -22
  ".KDrOK........KOrDK..", // -21
  ".KFOOK........KOOFK..", // -20
  ".KOOOKKKKKKKKKKOOOK..", // -19
  ".KrOOOOOOOOOOOOOOrK..", // -18
  "..KOOoOOOOOOOOoOOK...", // -17
  "...KOOOOOOOOOOOOOOK..", // -16
  ".....KFOoOOOOOOoOFK..", // -15
  "..D..KDrOOoHHoOOrDK..", // -14
  ".D...KOOOOOHHOOOOOK..", // -13
  "....KOOOMpOAAOpMOOOK.", // -12
  ".D..KOOOMpAAAApMOOOK.", // -11
  "D...KOOppMMMMMMppOOK.", // -10
  ".D..KMMppMpMMpMppMMK.", // -9
  "...KSMpMMMMMMMMMMpMSK", // -8
  "...KSMMMSMMSSMMSSMMSK", // -7
  "...KSSMMSSKKKKSSMMSSK", // -6
  "....KMMMpKK..KKpMMMK.", // -5
  ".....KMPPK....KPPMK..", // -4
  ".....KPPK......KPPK..", // -3
  "......KK........KK...", // -2
];

// Reuses BUTT_CENTER with a 1px upward offset in SHAKE_SEQUENCE.
const BUTT_BOUNCE: readonly string[] = BUTT_CENTER;

// Mirror a row horizontally to reuse the side pivot for turning back around.
function mirrorRows(rows: readonly string[]): string[] {
  return rows.map((row) => [...row].reverse().join(""));
}

const TURN_SIDE_R = mirrorRows(TURN_SIDE_L);

interface CorgiPose {
  ox: number;
  oy: number;
  shadowRx: number;
  rows: readonly string[];
}

const IDLE_SEQUENCE: readonly CorgiPose[] = [
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_B },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_WIDE },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_WIDE },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_B },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_BLINK },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
];

const SHAKE_SEQUENCE: readonly CorgiPose[] = [
  // Turn around.
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_WIDE },
  { ox: -10, oy: -22, shadowRx: 9, rows: TURN_SIDE_L },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_CENTER },
  // Left-bounce-right shake cycles.
  { ox: -11, oy: -21, shadowRx: 9, rows: BUTT_LEFT },
  { ox: -10, oy: -22, shadowRx: 8, rows: BUTT_BOUNCE },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_RIGHT },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_CENTER },
  { ox: -11, oy: -21, shadowRx: 9, rows: BUTT_LEFT },
  { ox: -10, oy: -22, shadowRx: 8, rows: BUTT_BOUNCE },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_RIGHT },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_CENTER },
  { ox: -11, oy: -21, shadowRx: 9, rows: BUTT_LEFT },
  { ox: -10, oy: -22, shadowRx: 8, rows: BUTT_BOUNCE },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_RIGHT },
  { ox: -10, oy: -21, shadowRx: 9, rows: BUTT_CENTER },
  // Return to idle smile.
  { ox: -10, oy: -22, shadowRx: 9, rows: TURN_SIDE_R },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_WIDE },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_WIDE },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_B },
  { ox: -10, oy: -25, shadowRx: 9, rows: SMILE_A },
];

export const CORGI_IDLE_FRAME_COUNT = IDLE_SEQUENCE.length;
export const CORGI_SHAKE_FRAME_COUNT = SHAKE_SEQUENCE.length;
/** Static reduced-motion butt-turn frame (neutral center back pose). */
export const CORGI_REDUCED_SHAKE_FRAME = 2;

function renderPose(pose: CorgiPose): PixelBuffer {
  const buf = createPixelBuffer(CORGI_ANIM_FRAME.w, CORGI_ANIM_FRAME.h, 0);
  drawContactShadow(buf, pose.shadowRx, 2, 0);
  blitAscii(buf, pose.ox, pose.oy, pose.rows);
  return buf;
}

export function corgiIdleFrame(frame: number): PixelBuffer {
  const f = ((frame % CORGI_IDLE_FRAME_COUNT) + CORGI_IDLE_FRAME_COUNT) % CORGI_IDLE_FRAME_COUNT;
  return renderPose(IDLE_SEQUENCE[f]!);
}

export function corgiShakeFrame(frame: number): PixelBuffer {
  const f = Math.max(0, Math.min(CORGI_SHAKE_FRAME_COUNT - 1, Math.floor(frame)));
  return renderPose(SHAKE_SEQUENCE[f]!);
}

export interface CorgiFrameSet {
  idle: PixelBuffer[];
  shake: PixelBuffer[];
}

export function buildCorgiFrames(): CorgiFrameSet {
  return {
    idle: Array.from({ length: CORGI_IDLE_FRAME_COUNT }, (_, f) => corgiIdleFrame(f)),
    shake: Array.from({ length: CORGI_SHAKE_FRAME_COUNT }, (_, f) => corgiShakeFrame(f)),
  };
}

export interface CorgiTimeState {
  mode: "idle" | "shake";
  frame: number;
  shakeDone: boolean;
}

/**
 * Pure frame selector for the spawn Corgi. Reduced motion freezes idle on
 * frame 0 and holds the static turned-around butt pose for
 * `CORGI_REDUCED_SHAKE_MS` after a click.
 */
export function corgiStateForTime(
  nowMs: number,
  idleStartMs: number,
  shakeStartMs: number | null,
  reducedMotion: boolean
): CorgiTimeState {
  if (shakeStartMs !== null) {
    const elapsed = Math.max(0, nowMs - shakeStartMs);
    if (reducedMotion) {
      if (elapsed < CORGI_REDUCED_SHAKE_MS) {
        return { mode: "shake", frame: CORGI_REDUCED_SHAKE_FRAME, shakeDone: false };
      }
      return { mode: "idle", frame: 0, shakeDone: true };
    }
    const idx = Math.floor(elapsed / CORGI_SHAKE_FRAME_MS);
    if (idx < CORGI_SHAKE_FRAME_COUNT) {
      return { mode: "shake", frame: idx, shakeDone: false };
    }
    return {
      mode: "idle",
      frame:
        Math.floor(Math.max(0, nowMs - idleStartMs) / CORGI_IDLE_FRAME_MS) %
        CORGI_IDLE_FRAME_COUNT,
      shakeDone: true,
    };
  }
  if (reducedMotion) {
    return { mode: "idle", frame: 0, shakeDone: false };
  }
  return {
    mode: "idle",
    frame:
      Math.floor(Math.max(0, nowMs - idleStartMs) / CORGI_IDLE_FRAME_MS) %
      CORGI_IDLE_FRAME_COUNT,
    shakeDone: false,
  };
}
