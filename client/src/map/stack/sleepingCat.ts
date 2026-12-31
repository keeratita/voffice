// Animated sleeping cat overlay (North Commons): palette-locked hard-alpha
// sprite frames layered over the static `sleeping_cat` voxel prop.
//
// Idle: a gentle, sleepy 12-frame tail-swish loop emerging from the cat's
// back-right haunch (pauses on a relaxed curl, sways left/center/right, settles
// back). Reduced motion holds the resting frame 0.
//
// Click interaction: triggers a one-shot yawn sequence (perked ears + squinted
// eyes, wide-open pink mouth with tongue and rising sleepy breath puff, curled
// happy stretch tail, brief cute blep, then settle back to idle). Under
// prefers-reduced-motion, clicking displays the static peak yawn pose briefly
// without intermediate twitching frames.

import { packToken, type StackToken } from "./palette";
import { createPixelBuffer, type PixelBuffer } from "./raster";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export const CAT_ANIM_FRAME = { w: 36, h: 28, anchorX: 18, anchorY: 20 } as const;
export const CAT_IDLE_FRAME_MS = 180;
export const CAT_YAWN_FRAME_MS = 160;
export const CAT_REDUCED_YAWN_MS = 1100;

/** Palette tokens the cat overlay is allowed to paint (all in STACK_PALETTE). */
export const CAT_ANIM_TOKENS: readonly StackToken[] = [
  "inkDark",
  "outline",
  "amber",
  "amberHi",
  "pot",
  "woodDark",
  "milk",
  "paper",
  "coralHi",
  "coralFront",
] as const;

const TOKEN: Record<string, number> = {
  K: packToken("outline"),
  I: packToken("inkDark"),
  A: packToken("amber"),
  H: packToken("amberHi"),
  O: packToken("pot"),
  D: packToken("woodDark"),
  M: packToken("milk"),
  p: packToken("paper"),
  P: packToken("coralHi"),
  R: packToken("coralFront"),
};

/**
 * Draw a grid of ASCII glyphs anchored so its top-left maps to local offset
 * `(ox, oy)` relative to the cat prop anchor `(prop.x, prop.y)`.
 * `.` and ` ` leave the pixel transparent so only animated parts draw.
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
        throw new RangeError(MAP_RUNTIME_ERRORS.unknownCatGlyph(ch));
      }
      const fx = CAT_ANIM_FRAME.anchorX + ox + c;
      const fy = CAT_ANIM_FRAME.anchorY + oy + r;
      if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) continue;
      buf.data[fy * buf.width + fx] = color >>> 0;
    }
  }
}

/* ---------------------------- tail pose library -------------------------- */
// All tail poses bridge directly onto the cat's upper-right back/rump outline
// (lx ∈ [+2..+4], ly ∈ [-6..-5]) and curl into the open floor band above her
// back (clear of the food bowl at lx >= +7, ly >= -4).

const TAIL_REST: readonly string[] = [
  // ox = +1, oy = -9  (low, relaxed curl close over the rump)
  "...KKK..",
  "..KHHAK.",
  ".KAAOODK",
  ".KOAAKK.",
  ".KAAK...",
];

const TAIL_CURL: readonly string[] = [
  // ox = +1, oy = -11 (softly lifted arch)
  "...KKK..",
  "..KHHAK.",
  "..KAAOK.",
  "..KODAK.",
  ".KOAAK..",
  ".KAAK...",
  ".KAAK...",
];

const TAIL_MID: readonly string[] = [
  // ox = +1, oy = -13 (tall lazy upright swish)
  "..KKK...",
  ".KHHAK..",
  ".KAODK..",
  "..KAAK..",
  "..KODK..",
  ".KAAK...",
  ".KAAK...",
  ".KAAK...",
  ".KAAK...",
];

const TAIL_LEFT: readonly string[] = [
  // ox = -1, oy = -13 (gentle sway left toward ears)
  ".KKK....",
  "KHHAK...",
  "KAOAK...",
  ".KODK...",
  "..KAAK..",
  "..KOAK..",
  "..KAAK..",
  "...KAK..",
  "...KAK..",
];

const TAIL_RIGHT: readonly string[] = [
  // ox = +1, oy = -12 (playful right tip flick)
  "....KKK.",
  "...KHHAK",
  "...KAODK",
  "..KAAKK.",
  "..KODK..",
  ".KAAK...",
  ".KAAK...",
  ".KAAK...",
];

const TAIL_STRETCH: readonly string[] = [
  // ox = +1, oy = -15 (high happy curled stretch during peak yawn)
  "...KKK..",
  "..KHHAK.",
  "..KAODK.",
  "...KAAK.",
  "..KODAK.",
  "..KAAK..",
  ".KOAAK..",
  ".KAAK...",
  ".KAAK...",
  ".KAAK...",
  ".KAAK...",
];

interface TailSpec {
  ox: number;
  oy: number;
  rows: readonly string[];
}

const TAILS = {
  rest: { ox: 1, oy: -9, rows: TAIL_REST },
  curl: { ox: 1, oy: -11, rows: TAIL_CURL },
  mid: { ox: 1, oy: -13, rows: TAIL_MID },
  left: { ox: -1, oy: -13, rows: TAIL_LEFT },
  right: { ox: 1, oy: -12, rows: TAIL_RIGHT },
  stretch: { ox: 1, oy: -15, rows: TAIL_STRETCH },
} as const satisfies Record<string, TailSpec>;

/* ---------------------------- head yawn library -------------------------- */
// The static head spans lx ∈ [-12..-3], ly ∈ [-10..-4] (ear tips at (-10,-10)
// and (-5,-10); ear interiors at (-10,-8) and (-5,-8); face across -11..-4).
// Every pose uses ox = -12, width 10 so columns c=0..9 map to lx=-12..-3 and
// cleanly cover both ears and cheeks with zero static ghost pixels.

interface HeadSpec {
  ox: number;
  oy: number;
  rows: readonly string[];
}

// Wake twitch: ears perk 1px taller, eyes squeeze shut in anticipation.
//  col:   0123456789  (lx: -12..-3)
const HEAD_WAKE: HeadSpec = {
  ox: -12,
  oy: -11,
  rows: [
    ".KK....KK.", // ly=-11
    ".KPK..KPK.", // ly=-10
    ".KAAKKAAK.", // ly=-9
    "KAOAAAAOAK", // ly=-8
    "KAIAAAAIAK", // ly=-7
    "KAAMMMAAAK", // ly=-6
    ".KAKMMKAK.", // ly=-5
    "..KKKKKK..", // ly=-4
  ],
};

// Opening yawn: ears flatten outward slightly, sleepy squint + mouth opening.
const HEAD_OPEN: HeadSpec = {
  ox: -12,
  oy: -10,
  rows: [
    ".KK....KK.", // ly=-10
    "KPKK..KKPK", // ly=-9
    "KAAAKKAAAK", // ly=-8
    "KAIAAAAIAK", // ly=-7
    "KAKRRRRKAK", // ly=-6
    "KKRPRRPRKK", // ly=-5
    "..KRRRRK..", // ly=-4
    "...KKKK...", // ly=-3
  ],
};

// Peak wide yawn: deep coral throat (R), curled pink tongue (P), tiny fang
// glints (M), squeezed-shut happy eyes (I) and crisp dark mouth rim (K).
const HEAD_WIDE: HeadSpec = {
  ox: -12,
  oy: -10,
  rows: [
    "KK......KK", // ly=-10
    "KPKK..KKPK", // ly=-9
    "KAAAKKAAAK", // ly=-8
    "KIIAAAAIIK", // ly=-7
    "KAKMRRMKAK", // ly=-6
    "KKRRRRRRKK", // ly=-5
    ".KRRPPRRK.", // ly=-4
    ".KRPPPPRK.", // ly=-3
    "..KKKKKK..", // ly=-2
  ],
};

// Closing sigh / cute tiny pink tongue blep.
const HEAD_BLEP: HeadSpec = {
  ox: -12,
  oy: -10,
  rows: [
    "..K....K..", // ly=-10
    ".KPK..KPK.", // ly=-9
    "KAAAKKAAAK", // ly=-8
    "KAOAAAAOAK", // ly=-7
    "KAIAAAAIAK", // ly=-6
    "KAAMMMAAAK", // ly=-5
    ".KAKPPKAK.", // ly=-4
    "...KPPK...", // ly=-3
    "....KK....", // ly=-2
  ],
};

// Settling sleepy smile before returning cleanly to the static sleeping face.
const HEAD_SETTLE: HeadSpec = {
  ox: -12,
  oy: -10,
  rows: [
    "..K....K..", // ly=-10
    ".KPK..KPK.", // ly=-9
    "KAAAKKAAAK", // ly=-8
    "KAOAAAAOAK", // ly=-7
    "KAAARRAAAK", // ly=-6
    "KAAKMMKAAK", // ly=-5
    "..KMMMMK..", // ly=-4
  ],
};

interface PuffSpec {
  ox: number;
  oy: number;
  rows: readonly string[];
}

const PUFFS: readonly PuffSpec[] = [
  { ox: -14, oy: -7, rows: ["p."] },
  { ox: -15, oy: -9, rows: ["Mp", ".p"] },
  { ox: -16, oy: -11, rows: ["p.", ".M"] },
  { ox: -17, oy: -13, rows: ["p"] },
];

const IDLE_SEQUENCE: readonly TailSpec[] = [
  TAILS.rest,
  TAILS.rest,
  TAILS.rest,
  TAILS.rest,
  TAILS.curl,
  TAILS.mid,
  TAILS.left,
  TAILS.mid,
  TAILS.curl,
  TAILS.right,
  TAILS.curl,
  TAILS.rest,
];

interface YawnStep {
  tail: TailSpec;
  head: HeadSpec;
  puff?: PuffSpec;
}

const YAWN_SEQUENCE: readonly YawnStep[] = [
  { tail: TAILS.curl, head: HEAD_WAKE },
  { tail: TAILS.mid, head: HEAD_WAKE },
  { tail: TAILS.mid, head: HEAD_OPEN },
  { tail: TAILS.stretch, head: HEAD_WIDE, puff: PUFFS[0] },
  { tail: TAILS.stretch, head: HEAD_WIDE, puff: PUFFS[1] },
  { tail: TAILS.stretch, head: HEAD_WIDE, puff: PUFFS[2] },
  { tail: TAILS.stretch, head: HEAD_WIDE, puff: PUFFS[3] },
  { tail: TAILS.mid, head: HEAD_OPEN },
  { tail: TAILS.curl, head: HEAD_BLEP },
  { tail: TAILS.right, head: HEAD_BLEP },
  { tail: TAILS.rest, head: HEAD_SETTLE },
];

export const CAT_IDLE_FRAME_COUNT = IDLE_SEQUENCE.length;
export const CAT_YAWN_FRAME_COUNT = YAWN_SEQUENCE.length;
/** Static reduced-motion yawn frame (peak wide yawn without puff drift). */
export const CAT_REDUCED_YAWN_FRAME = 3;

export function catIdleFrame(frame: number): PixelBuffer {
  const f = ((frame % CAT_IDLE_FRAME_COUNT) + CAT_IDLE_FRAME_COUNT) % CAT_IDLE_FRAME_COUNT;
  const buf = createPixelBuffer(CAT_ANIM_FRAME.w, CAT_ANIM_FRAME.h, 0);
  const tail = IDLE_SEQUENCE[f]!;
  blitAscii(buf, tail.ox, tail.oy, tail.rows);
  return buf;
}

export function catYawnFrame(frame: number): PixelBuffer {
  const f = Math.max(0, Math.min(CAT_YAWN_FRAME_COUNT - 1, Math.floor(frame)));
  const buf = createPixelBuffer(CAT_ANIM_FRAME.w, CAT_ANIM_FRAME.h, 0);
  const step = YAWN_SEQUENCE[f]!;
  blitAscii(buf, step.tail.ox, step.tail.oy, step.tail.rows);
  blitAscii(buf, step.head.ox, step.head.oy, step.head.rows);
  if (step.puff) blitAscii(buf, step.puff.ox, step.puff.oy, step.puff.rows);
  return buf;
}

export interface CatFrameSet {
  idle: PixelBuffer[];
  yawn: PixelBuffer[];
}

export function buildCatFrames(): CatFrameSet {
  return {
    idle: Array.from({ length: CAT_IDLE_FRAME_COUNT }, (_, f) => catIdleFrame(f)),
    yawn: Array.from({ length: CAT_YAWN_FRAME_COUNT }, (_, f) => catYawnFrame(f)),
  };
}

export interface CatTimeState {
  mode: "idle" | "yawn";
  frame: number;
  yawnDone: boolean;
}

/**
 * Pure frame selector for one sleeping cat. Reduced motion freezes idle on
 * frame 0 and holds a single static peak yawn pose for `CAT_REDUCED_YAWN_MS`
 * after a click.
 */
export function catStateForTime(
  nowMs: number,
  idleStartMs: number,
  yawnStartMs: number | null,
  reducedMotion: boolean
): CatTimeState {
  if (yawnStartMs !== null) {
    const elapsed = Math.max(0, nowMs - yawnStartMs);
    if (reducedMotion) {
      if (elapsed < CAT_REDUCED_YAWN_MS) {
        return { mode: "yawn", frame: CAT_REDUCED_YAWN_FRAME, yawnDone: false };
      }
      return { mode: "idle", frame: 0, yawnDone: true };
    }
    const idx = Math.floor(elapsed / CAT_YAWN_FRAME_MS);
    if (idx < CAT_YAWN_FRAME_COUNT) {
      return { mode: "yawn", frame: idx, yawnDone: false };
    }
    return {
      mode: "idle",
      frame:
        Math.floor(Math.max(0, nowMs - idleStartMs) / CAT_IDLE_FRAME_MS) %
        CAT_IDLE_FRAME_COUNT,
      yawnDone: true,
    };
  }
  if (reducedMotion) {
    return { mode: "idle", frame: 0, yawnDone: false };
  }
  return {
    mode: "idle",
    frame:
      Math.floor(Math.max(0, nowMs - idleStartMs) / CAT_IDLE_FRAME_MS) %
      CAT_IDLE_FRAME_COUNT,
    yawnDone: false,
  };
}
