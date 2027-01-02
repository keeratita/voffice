// Interaction-design contract.
//
// Pure motion tokens, reduced-motion lookup, interruptible seat glide, zone
// crossing cue model and seat-hover target model. CSS mirrors the same tokens
// in `:root` (--motion-instant … --motion-medium/--motion-glide, --ease-out)
// and collapses them under `prefers-reduced-motion: reduce`; this module
// keeps the JS-side durations/behaviour consistent for DOM/controllers.
//
// Motion communicates feedback/continuity only: micro hover/press 100–150 ms,
// small panel/selection 200–300 ms, medium door/zone cue 300–400 ms,
// seat glide 140–280 ms ease-out. No bounce/loop; movement cancels glide.

import type { SeatRegistry } from "./map/stack/seats";
import { ZONE_CUE_LABELS } from "./connectionMessages";

export const MOTION_MS = {
  instant: 0,
  micro: 120,
  small: 240,
  medium: 320,
  glide: 220,
  pulse: 150,
} as const;

export type MotionToken = keyof typeof MOTION_MS;

/** Character sit glide contract bounds (14–280 ms ease-out; snap on reduce). */
export const SIT_GLIDE_MIN_MS = 140;
export const SIT_GLIDE_MAX_MS = 280;

export const MOTION_EASING_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";

type MediaMatcher = (query: string) => { matches: boolean };
export interface MotionEnvironment {
  matchMedia?: MediaMatcher;
}

let cachedReducedMotionQuery: {
  env: MotionEnvironment;
  matchMedia: MediaMatcher;
  mql: { matches: boolean };
} | null = null;

/** Read `prefers-reduced-motion: reduce`; safe without a browser/DOM. */
export function prefersReducedMotion(env?: MotionEnvironment | null): boolean {
  const candidate = env ?? (typeof window !== "undefined" ? (window as unknown as MotionEnvironment) : null);
  const matcher = candidate?.matchMedia;
  if (!candidate || !matcher) return false;
  try {
    if (
      !env &&
      cachedReducedMotionQuery?.env === candidate &&
      cachedReducedMotionQuery.matchMedia === matcher
    ) {
      return !!cachedReducedMotionQuery.mql.matches;
    }
    const mql = matcher.call(candidate, "(prefers-reduced-motion: reduce)");
    if (!env) cachedReducedMotionQuery = { env: candidate, matchMedia: matcher, mql };
    return !!mql.matches;
  } catch {
    return false;
  }
}

/** Effective duration for a token; all non-instant motion collapses to 0ms
 * under reduced motion. */
export function motionDurationMs(token: MotionToken, env?: MotionEnvironment | null): number {
  if (prefersReducedMotion(env)) return 0;
  return MOTION_MS[token];
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SitGlide {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly durationMs: number;
  readonly elapsedMs: number;
  readonly done: boolean;
}

export interface SitGlideStep {
  glide: SitGlide;
  position: Vec3;
  /** True when the glide reached completion or was reduced to a snap. */
  done: boolean;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/**
 * Begin a seat glide (from standing spot to seated anchor). Durations clamp to
 * [140, 280] ms for ordinary motion; reduced motion produces an immediate
 * completed snap. Linearity of progress is quadratic ease-out.
 */
export function startSitGlide(
  from: Vec3,
  to: Vec3,
  opts: { durationMs?: number; reduced?: boolean } = {}
): SitGlide {
  if (opts.reduced) {
    return { from: { ...from }, to: { ...to }, durationMs: 0, elapsedMs: 0, done: true };
  }
  const requested = opts.durationMs ?? MOTION_MS.glide;
  const durationMs = clamp(requested, SIT_GLIDE_MIN_MS, SIT_GLIDE_MAX_MS);
  return { from: { ...from }, to: { ...to }, durationMs, elapsedMs: 0, done: false };
}

/** Advance a glide by `dtMs` with quadratic ease-out; completes at target. */
export function stepSitGlide(glide: SitGlide, dtMs: number): SitGlideStep {
  if (glide.done || glide.durationMs <= 0) {
    return {
      glide: { ...glide, elapsedMs: glide.elapsedMs, done: true },
      position: { ...glide.to },
      done: true,
    };
  }
  const elapsedMs = clamp(glide.elapsedMs + Math.max(0, dtMs), 0, glide.durationMs);
  const t = elapsedMs / glide.durationMs;
  const k = 1 - (1 - t) * (1 - t); // ease-out quadratic
  const position = {
    x: glide.from.x + (glide.to.x - glide.from.x) * k,
    y: glide.from.y + (glide.to.y - glide.from.y) * k,
    z: glide.from.z + (glide.to.z - glide.from.z) * k,
  };
  const done = elapsedMs >= glide.durationMs;
  return {
    glide: {
      ...glide,
      elapsedMs,
      done,
      from: glide.from,
      to: glide.to,
    },
    position: done ? { ...glide.to } : position,
    done,
  };
}

/** Interruptibility: movement keys or a new pointer target snap to the seat
 * anchor immediately rather than fighting the animation. */
export function cancelSitGlide(glide: SitGlide): SitGlideStep {
  return {
    glide: { ...glide, elapsedMs: glide.durationMs, done: true },
    position: { ...glide.to },
    done: true,
  };
}

// Zone cues.

export interface ZoneObservation {
  readonly from: string | null;
  readonly to: string | null;
  readonly label: string;
  /** Human status cue ("Entering Coffee Shop" / "Back to Open floor"). */
  readonly text: string;
  readonly changed: true;
}

/**
 * Detects region transitions once per crossing. First observation establishes
 * the baseline (no cue at boot); repeated 20 Hz presence calls with the same
 * region produce null. Entering a room / leaving to the open floor / crossing
 * through the office↔coffee door each emit exactly one cue.
 */
export class ZoneCueModel {
  private current: string | null | undefined = undefined;

  constructor(private readonly labelOf: (regionId: string) => string) {}

  get regionId(): string | null | undefined {
    return this.current;
  }

  observe(regionId: string | null): ZoneObservation | null {
    if (this.current === undefined) {
      this.current = regionId;
      return null;
    }
    if (this.current === regionId) return null;
    const from = this.current;
    const to = regionId;
    this.current = regionId;
    if (to !== null) {
      const label = this.labelOf(to);
      return { from, to, label, text: ZONE_CUE_LABELS.entering(label), changed: true };
    }
    return {
      from,
      to,
      label: ZONE_CUE_LABELS.openFloor,
      text: ZONE_CUE_LABELS.backToOpenFloor,
      changed: true,
    };
  }

  reset(): void {
    this.current = undefined;
  }
}

// Seat targets.

export interface SeatHoverObservation {
  changed: boolean;
  seatId: string | null;
  label: string | null;
}

/**
 * Pointer hover/click target state for seats. Updates only when the hovered
 * seat id changes (cheap pointer-move handling) and returns the label for the
 * hover tooltip / cursor state; keyboard movement remains an equivalent route
 * through `SeatRegistry.nearStand` auto-sit.
 */
export class SeatHoverModel {
  private hovered: string | null = null;

  constructor(private readonly seats: SeatRegistry) {}

  get hoveredId(): string | null {
    return this.hovered;
  }

  observe(x: number, y: number, scale = 1): SeatHoverObservation {
    const seat = this.seats.atPoint(x, y, scale);
    const id = seat?.id ?? null;
    const changed = id !== this.hovered;
    this.hovered = id;
    return { changed, seatId: id, label: seat?.label ?? null };
  }

  clear(): boolean {
    const changed = this.hovered !== null;
    this.hovered = null;
    return changed;
  }
}

/** Click/hover target helper: a pointer hit on a seat body resolves the seat;
 * clicking the floor itself is handled by movement targets. */
export function seatClickTarget(
  seats: SeatRegistry,
  x: number,
  y: number,
  scale = 1
): string | null {
  return seats.atPoint(x, y, scale)?.id ?? null;
}

/** Auto-sit check used when movement stops: returns the seat whose passable
 * footprint (+ collider margin) the Character stopped on, or the nearest
 * authorised stand-point circle. */
export function autoSitCandidate(
  seats: SeatRegistry,
  x: number,
  y: number,
  scale = 1
): string | null {
  return seats.nearStand(x, y, scale)?.id ?? null;
}
