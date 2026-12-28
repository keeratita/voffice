// Hard-pixel running smoke/dust puffs for the Gather-bright stack map.
//
// Pure simulation + crisp integer-pixel cloud sprites locked to STACK_PALETTE
// (zero partial-alpha, zero Phaser/DOM imports) so running smoke is both
// unit-testable in Node and visually cohesive with the Warm Architect Studio
// + Espresso Café world on every floor (light oak wood, sand rugs, coloured
// carpets, and dark café terrazzo).

import { tokenRgb, type StackToken } from "./palette";

/** Distance-based sprint stride between emitted footfall puffs (map pixels).
 * At 400 px/s run speed this emits a crisp puff roughly every ~40 ms so clouds
 * trail continuously right behind the heels instead of lagging far behind. */
export const RUN_DUST_STEP_PX = 16;
/** Fallback time cadence when step distance isn't supplied (ms). */
export const RUN_DUST_INTERVAL_MS = 42;
/** Hard cap on simultaneous puffs so sprinting stays tidy and rhythmic. */
export const RUN_DUST_MAX_PUFFS = 28;
/** Minimum and extra random lifetime for each puff (ms) — snappy enough that
 * clouds stay tightly tucked behind a 400 px/s runner's heels. */
export const RUN_DUST_MIN_LIFE_MS = 200;
export const RUN_DUST_EXTRA_LIFE_MS = 70;

/** Palette-locked smoke puff tokens (top-left bright cream, warm taupe underside
 * so clouds pop cleanly on both bright oak wood and dark terrazzo/carpets). */
export const RUN_DUST_TOKENS: Readonly<Record<"H" | "P" | "S" | "B", StackToken>> = {
  H: "wallHighlight",
  P: "paperShade",
  S: "wallShade",
  B: "shadowDark",
};

function rgbHex(token: StackToken): number {
  const [r, g, b] = tokenRgb(token);
  return (r << 16) | (g << 8) | b;
}

const PUFF_HEX: Readonly<Record<"H" | "P" | "S" | "B", number>> = {
  H: rgbHex(RUN_DUST_TOKENS.H),
  P: rgbHex(RUN_DUST_TOKENS.P),
  S: rgbHex(RUN_DUST_TOKENS.S),
  B: rgbHex(RUN_DUST_TOKENS.B),
};

/** 4-stage main billowing cloud animation (kick-off → billow → wisp → flecks). */
export const RUN_DUST_MAIN_FRAMES: readonly (readonly string[])[] = [
  // Stage 0: crisp kick-off burst (6×5)
  [
    "..SS..",
    ".SHHS.",
    "SHPPBS",
    ".SPBS.",
    "..BB..",
  ],
  // Stage 1: billowing double-lobe cloud (8×6)
  [
    "..SS....",
    ".SHHSS..",
    "SHHPHHS.",
    "SHPPPBBS",
    ".SPPBBS.",
    "..SBB...",
  ],
  // Stage 2: rising wispy tuft (6×5)
  [
    ".SS...",
    "SHHS..",
    "SPPBS.",
    ".SBB..",
    "....S.",
  ],
  // Stage 3: dissipating pixel flecks (5×4)
  [
    ".HS..",
    ".....",
    "...S.",
    ".H...",
  ],
];

/** 4-stage compact alternate puff for natural step-to-step variation. */
export const RUN_DUST_ALT_FRAMES: readonly (readonly string[])[] = [
  [
    ".SS..",
    "SHHS.",
    "SPBS.",
    ".BB..",
  ],
  [
    ".SS...",
    "SHHSS.",
    "SHPPBS",
    ".SPBS.",
    "..BB..",
  ],
  [
    "SHS.",
    "SPB.",
    ".S..",
  ],
  [
    "HS.",
    "..S",
  ],
];

export interface RunDustPuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  alt: boolean;
  /** Ground map-Y used for depth-testing against walls/props. */
  depthY: number;
}

export interface RunDustSpan {
  x: number;
  y: number;
  w: number;
  hex: number;
  token: StackToken;
}

export interface RunDustEmitOptions {
  reducedMotion?: boolean;
  random?: () => number;
  /** Optional world-pixel distance covered this step (enables stride-locked spacing). */
  distancePx?: number;
}

/** Discrete animation stage (0..3) from normalized lifetime t in [0, 1). */
export function puffStage(t: number): 0 | 1 | 2 | 3 {
  if (t < 0.22) return 0;
  if (t < 0.54) return 1;
  if (t < 0.78) return 2;
  return 3;
}

/** Convert an active puff into crisp integer-coordinate horizontal pixel spans.
 * Pass `out` to reuse span objects across hot-path frames (its contents are replaced). */
export function puffSpans(puff: RunDustPuff, out: RunDustSpan[] = []): RunDustSpan[] {
  out.length = 0;
  const t = puff.max > 0 ? puff.life / puff.max : 1;
  if (t < 0 || t >= 1) return out;
  const stage = puffStage(t);
  const art = (puff.alt ? RUN_DUST_ALT_FRAMES : RUN_DUST_MAIN_FRAMES)[stage];
  const h = art.length;
  const w = art[0].length;
  const ox = Math.round(puff.x - w / 2);
  const oy = Math.round(puff.y - h / 2);
  for (let row = 0; row < h; row++) {
    const line = art[row];
    let col = 0;
    while (col < w) {
      const ch = line[col];
      if (ch !== "H" && ch !== "P" && ch !== "S" && ch !== "B") {
        col++;
        continue;
      }
      let end = col + 1;
      while (end < w && line[end] === ch) end++;
      const x = ox + col;
      const y = oy + row;
      const wSpan = end - col;
      const hex = PUFF_HEX[ch];
      const token = RUN_DUST_TOKENS[ch];
      const span = out[out.length];
      if (span) {
        span.x = x;
        span.y = y;
        span.w = wSpan;
        span.hex = hex;
        span.token = token;
      } else {
        out.push({ x, y, w: wSpan, hex, token });
      }
      col = end;
    }
  }
  return out;
}

/**
 * Pure running-dust puff emitter & integrator.
 *
 * Spawn position is anchored to the Character's standing foot baseline
 * (`footY = y - 1`, matching cell row 38 where the shoe outline touches the
 * floor) and tailored per movement direction:
 *  - E / W (and diagonal): directly behind the trailing heel at shoe-sole
 *    height, drifting backward and gently upward.
 *  - S (toward camera): kicks outward left/right from behind the heels so
 *    puffs billow cleanly past the ankles instead of vanishing behind the body.
 *  - N (away from camera): emerges behind alternating heels right below the
 *    shoes with a subtle trailing drift.
 */
export class RunDustSystem {
  private readonly list: RunDustPuff[] = [];
  private distBudget = 0;
  private cooldownMs = 0;
  private stepParity = 0;

  get puffs(): readonly RunDustPuff[] {
    return this.list;
  }

  get length(): number {
    return this.list.length;
  }

  /** Reset cadence when a sprint stops so the next sprint kicks off instantly. */
  resetCadence(): void {
    this.distBudget = 0;
    this.cooldownMs = 0;
  }

  clear(): void {
    this.list.length = 0;
    this.distBudget = 0;
    this.cooldownMs = 0;
    this.stepParity = 0;
  }

  /** Advance sprint emission cadence and spawn a footfall puff when due. */
  emit(
    footX: number,
    footY: number,
    dx: number,
    dy: number,
    dtMs: number,
    opts: RunDustEmitOptions = {}
  ): boolean {
    if (opts.reducedMotion) {
      this.distBudget = 0;
      this.cooldownMs = 0;
      return false;
    }
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return false;
    if (opts.distancePx !== undefined) {
      this.distBudget -= Math.max(0, opts.distancePx);
      if (this.distBudget > 0) return false;
      this.distBudget = RUN_DUST_STEP_PX;
    } else {
      this.cooldownMs -= Math.max(0, dtMs);
      if (this.cooldownMs > 0) return false;
      this.cooldownMs = RUN_DUST_INTERVAL_MS;
    }
    if (this.list.length >= RUN_DUST_MAX_PUFFS) {
      this.list.shift();
    }

    const rand = opts.random ?? Math.random;
    const nx = dx / len;
    const ny = dy / len;
    const side = (this.stepParity & 1) === 0 ? 1 : -1;
    const alt = (this.stepParity & 1) === 1;
    this.stepParity++;

    const jitter = () => (rand() - 0.5) * 2;
    const groundY = footY - 1; // exact shoe-outline row in map coordinates

    let sx: number;
    let sy: number;
    let vx: number;
    let vy: number;
    let depthY: number;

    if (ny > 0 && Math.abs(nx) < 0.5) {
      // Running South: kick outward left/right from behind heels so clouds
      // billow visibly beside the ankles rather than floating over the head.
      sx = footX + side * 7 + jitter() * 0.8;
      sy = groundY - 2 + jitter() * 0.6;
      vx = side * (22 + rand() * 8) - nx * 4;
      vy = -(6 + rand() * 4);
      depthY = footY - 2;
    } else if (ny < 0 && Math.abs(nx) < 0.5) {
      // Running North: emerge directly behind alternating kicking heels.
      sx = footX + side * 3 + jitter() * 0.8;
      sy = groundY + 2 + jitter() * 0.5;
      vx = side * (8 + rand() * 4) - nx * 3;
      vy = 4 + rand() * 3;
      depthY = footY + 2;
    } else {
      // Running East / West / diagonal: trail closely behind the back heel at
      // shoe-sole level, drifting gently back and floating softly upward.
      sx = footX - nx * 6 + jitter() * 1.0;
      sy = groundY - 1 - ny * 2 + side * 0.8 + jitter() * 0.5;
      vx = -nx * (8 + rand() * 6) + jitter() * 1.5;
      vy = -ny * (4 + rand() * 3) - (8 + rand() * 4);
      depthY = footY;
    }

    this.list.push({
      x: sx,
      y: sy,
      vx,
      vy,
      life: 0,
      max: RUN_DUST_MIN_LIFE_MS + rand() * RUN_DUST_EXTRA_LIFE_MS,
      alt,
      depthY,
    });
    return true;
  }

  /** Integrate active puff motion and retire expired puffs. */
  step(dtSec: number): void {
    if (dtSec <= 0 || this.list.length === 0) return;
    const drag = Math.pow(0.9, dtSec * 60);
    for (let i = this.list.length - 1; i >= 0; i--) {
      const p = this.list[i];
      p.life += dtSec * 1000;
      if (p.life >= p.max) {
        this.list.splice(i, 1);
        continue;
      }
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.vx *= drag;
      // Gentle upward air buoyancy as the puff rises and dissipates.
      p.vy = p.vy * drag - 6 * dtSec;
    }
  }
}
