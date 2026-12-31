// Automatic sliding doors for every walled room doorway.
//
// The wall openings stay baked into the stack map (navigation and collision
// are unchanged); each room door gets a runtime, palette-locked hard-alpha
// double glass-sliding-door overlay that slides open when any Character
// enters its sensor zone and closes again after a short hold. Each frame is a
// deterministic pair of frameless-hard-pixel frosted-glass leaves drawn with
// palette tokens that are colour-cap-safe with the composed map.

import type { MapDoc } from "../types";
import {
  DEFAULT_NORTH_FACE_HEIGHT,
  NORTH_FACE_HEIGHTS,
  SIDE_WALL_WIDTH,
  SOUTH_CUTAWAY_HEIGHT,
} from "../../contracts/layout-rules.generated";
import { omittedSouthWallRooms } from "./backdrop";
import type { DoorFixture, DoorSide, LayoutFixtures } from "./layoutFixtures";
import { packToken, type StackToken } from "./palette";
import { createPixelBuffer, setPixel, type PixelBuffer, type Rect } from "./raster";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

/** Quantized sliding-frame count and timing: 8 steps × 32ms = 256ms slide. */
export const DOOR_SLIDE_STEPS = 8;
export const DOOR_SLIDE_STEP_MS = 32;
export const DOOR_SLIDE_MS = DOOR_SLIDE_STEPS * DOOR_SLIDE_STEP_MS;
/** Stay fully open this long after the last Character leaves the sensor. */
export const DOOR_HOLD_MS = 450;
/** Lateral padding on the fixture inside/outside sensor rectangles. */
export const DOOR_SENSE_PAD = 8;

/** Palette tokens the sliding-door overlay is allowed to paint. */
export const SLIDING_DOOR_TOKENS: readonly StackToken[] = [
  "outline",
  "woodDark",
  "glassA",
  "glassB",
  "glassHi",
  "brass",
  "brassDark",
  "brassHi",
] as const;

const COLOR = {
  frame: packToken("outline"),
  frameShade: packToken("woodDark"),
  paneTop: packToken("glassB"),
  pane: packToken("glassA"),
  glint: packToken("glassHi"),
  kickHi: packToken("brass"),
  kick: packToken("brassDark"),
  grip: packToken("brassHi"),
  gripShade: packToken("brass"),
} as const;

export interface SlidingDoorAnchor {
  readonly id: string;
  readonly roomId: string;
  readonly side: DoorSide;
  readonly width: number;
  readonly connecting: boolean;
  /** Visual wall-opening aperture in world pixels (texture origin/top-left). */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** True for north/south doors (leaves slide left/right around the centre). */
  readonly horizontal: boolean;
  readonly thresholdX: number;
  readonly thresholdY: number;
  /** Scene depth-sort plane at the threshold ground line. */
  readonly depth: number;
  readonly inside: Rect;
  readonly outside: Rect;
  /** Expanded sensor rectangle: any Character point inside opens the door. */
  readonly sensor: Rect;
}

export interface DoorPoint {
  readonly x: number;
  readonly y: number;
}

export type DoorPhase = "closed" | "opening" | "open" | "closing";

export interface SlidingDoorState {
  readonly phase: DoorPhase;
  /** Quantized open amount: 0 = closed panels filling gap, 8 = fully open. */
  readonly step: number;
  readonly phaseStartMs: number;
  readonly phaseStartStep: number;
  readonly lastOccupiedMs: number | null;
}

export function initialDoorState(nowMs = 0): SlidingDoorState {
  return {
    phase: "closed",
    step: 0,
    phaseStartMs: nowMs,
    phaseStartStep: 0,
    lastOccupiedMs: null,
  };
}

function unionRect(rects: readonly Rect[]): Rect {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function sensorRect(
  horizontal: boolean,
  aperture: Rect,
  gap: Rect,
  inside: Rect,
  outside: Rect
): Rect {
  const bounds = unionRect([aperture, gap, inside, outside]);
  if (horizontal) {
    return {
      x: bounds.x - DOOR_SENSE_PAD,
      y: bounds.y,
      w: bounds.w + DOOR_SENSE_PAD * 2,
      h: bounds.h,
    };
  }
  return {
    x: bounds.x,
    y: bounds.y - DOOR_SENSE_PAD,
    w: bounds.w,
    h: bounds.h + DOOR_SENSE_PAD * 2,
  };
}

/**
 * Derive one stable sliding-door anchor per room door fixture. Apertures
 * mirror the painted wall cuts in `backdrop.ts` (N/S wall face + cap span,
 * E/W side band + slab thickness).
 */
export function doorAnchors(doc: MapDoc, fixtures: LayoutFixtures): SlidingDoorAnchor[] {
  const wt = Math.max(0, Math.round(doc.wallThickness));
  const omitSouth = omittedSouthWallRooms(doc);
  return fixtures.doors.map((door) => doorAnchor(doc, door, wt, omitSouth));
}

function doorAnchor(
  doc: MapDoc,
  door: DoorFixture,
  wt: number,
  omitSouth: ReadonlySet<string>
): SlidingDoorAnchor {
  const room = doc.rooms.find((r) => r.id === door.roomId);
  if (!room) throw new RangeError(MAP_RUNTIME_ERRORS.noRoomForDoor(door.id));
  const ry = Math.round(room.y);
  const rh = Math.round(room.h);
  const gx0 = Math.round(door.gap.x0);
  const gy0 = Math.round(door.gap.y0);
  const gx1 = Math.round(door.gap.x1);
  const gy1 = Math.round(door.gap.y1);
  const gap: Rect = { x: gx0, y: gy0, w: gx1 - gx0, h: gy1 - gy0 };
  const northH = Math.min(
    rh,
    room.northFace ?? NORTH_FACE_HEIGHTS[room.kind] ?? DEFAULT_NORTH_FACE_HEIGHT
  );
  let aperture: Rect;
  let horizontal = false;
  switch (door.side) {
    case "north":
      horizontal = true;
      aperture = { x: gx0, y: gy0, w: gx1 - gx0, h: ry + northH - gy0 };
      break;
    case "south":
      horizontal = true;
      aperture = {
        x: gx0,
        y: gy0,
        w: gx1 - gx0,
        h: ry + rh + wt + (omitSouth.has(room.id) ? 0 : SOUTH_CUTAWAY_HEIGHT) - gy0,
      };
      break;
    case "west":
      // Side-wall doors keep the same slim 8px leaves but align outward to the
      // 7px structural wall slab: the leaf's outer edge sits on the doorway's
      // outer boundary and the extra pixel overlaps the wall face by 1px.
      aperture = {
        x: gx0,
        y: gy0,
        w: SIDE_WALL_WIDTH,
        h: gy1 - gy0,
      };
      break;
    default:
      aperture = {
        x: gx1 - SIDE_WALL_WIDTH,
        y: gy0,
        w: SIDE_WALL_WIDTH,
        h: gy1 - gy0,
      };
      break;
  }
  const inside: Rect = {
    x: door.inside.x,
    y: door.inside.y,
    w: door.inside.w,
    h: door.inside.h,
  };
  const outside: Rect = {
    x: door.outside.x,
    y: door.outside.y,
    w: door.outside.w,
    h: door.outside.h,
  };
  return {
    id: door.id,
    roomId: door.roomId,
    side: door.side,
    width: door.width,
    connecting: door.connecting,
    x: aperture.x,
    y: aperture.y,
    w: aperture.w,
    h: aperture.h,
    horizontal,
    thresholdX: door.threshold.x,
    thresholdY: door.threshold.y,
    depth: door.threshold.y,
    inside,
    outside,
    sensor: sensorRect(horizontal, aperture, gap, inside, outside),
  };
}

/** True when a world point lies inside one door's (expanded) sensor zone. */
export function doorContainsPoint(anchor: SlidingDoorAnchor, x: number, y: number): boolean {
  const s = anchor.sensor;
  return x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h;
}

/** True when any Character position opens this door. */
export function doorOccupied(
  anchor: SlidingDoorAnchor,
  points: readonly DoorPoint[]
): boolean {
  for (const p of points) {
    if (doorContainsPoint(anchor, p.x, p.y)) return true;
  }
  return false;
}

function clampStep(step: number): number {
  return Math.max(0, Math.min(DOOR_SLIDE_STEPS, Math.floor(step)));
}

function paintLeaf(
  buf: PixelBuffer,
  lx0: number,
  ly0: number,
  lw: number,
  lh: number,
  leafIndex: 0 | 1,
  horizontal: boolean
): void {
  if (lw <= 0 || lh <= 0) return;
  // Slim side-wall leaves (8px wide) use a single-pixel outline frame; the
  // wider N/S leaves keep the two-pixel bronze frame and shade line.
  const border = Math.min(2, Math.max(1, Math.floor(lw / 8)));
  const gw = lw - border * 2;
  const gh = lh - border * 2;
  const topBand = Math.floor(gh / 3);
  const midY = Math.floor(lh / 2);
  const midX = Math.floor(lw / 2);
  const hx0 = leafIndex === 0 ? lw - 6 : 3;
  const hy0 = leafIndex === 0 ? lh - 6 : 3;
  for (let y = 0; y < lh; y++) {
    for (let x = 0; x < lw; x++) {
      let color: number;
      if (x === 0 || y === 0 || x === lw - 1 || y === lh - 1) {
        color = COLOR.frame;
      } else if (
        border === 2 &&
        (x === 1 || y === 1 || x === lw - 2 || y === lh - 2)
      ) {
        color = COLOR.frameShade;
      } else {
        const gx = x - border;
        const gy = y - border;
        color = gy < topBand ? COLOR.paneTop : COLOR.pane;
        // Frosted diagonal glints: two-pixel slashes every thirteen columns.
        const slant = (gx + gy * 2) % 13;
        if (gy >= border && (slant === 0 || slant === 1) && gx < gw - 1 && gy < gh - 1) {
          color = COLOR.glint;
        }
        if (gy >= gh - 3) {
          color = gy === gh - 3 ? COLOR.kickHi : COLOR.kick;
        }
        // Brass pull bars at the meeting seam (toward the centre, or the
        // floor end for vertical side-wall doors).
        if (horizontal) {
          if (x >= hx0 && x <= hx0 + 1 && y >= midY - 5 && y <= midY + 5) {
            color = x === hx0 ? COLOR.grip : COLOR.gripShade;
          }
        } else if (y >= hy0 && y <= hy0 + 1 && x >= midX - 2 && x <= midX + 2) {
          color = y === hy0 ? COLOR.grip : COLOR.gripShade;
        }
      }
      setPixel(buf, lx0 + x, ly0 + y, color);
    }
  }
}

/**
 * One deterministic hard-alpha door frame for a quantized open step: 0 is
 * closed, 1..`DOOR_SLIDE_STEPS - 1` slides outward from the meeting seam, and
 * `DOOR_SLIDE_STEPS` is fully open. Leaves clip inside the wall aperture (the
 * jambs absorb them).
 */
export function slidingDoorFrame(anchor: SlidingDoorAnchor, step: number): PixelBuffer {
  const stage = clampStep(step);
  const buf = createPixelBuffer(anchor.w, anchor.h, 0);
  const long = anchor.horizontal ? anchor.w : anchor.h;
  const firstLen = Math.floor(long / 2);
  const secondLen = long - firstLen;
  const maxLeaf = Math.max(firstLen, secondLen);
  const slide = Math.round((stage / DOOR_SLIDE_STEPS) * maxLeaf);
  if (anchor.horizontal) {
    paintLeaf(buf, -slide, 0, firstLen, anchor.h, 0, true);
    paintLeaf(buf, firstLen + slide, 0, secondLen, anchor.h, 1, true);
  } else {
    paintLeaf(buf, 0, -slide, anchor.w, firstLen, 0, false);
    paintLeaf(buf, 0, firstLen + slide, anchor.w, secondLen, 1, false);
  }
  return buf;
}

export function buildSlidingDoorFrames(anchor: SlidingDoorAnchor): PixelBuffer[] {
  return Array.from({ length: DOOR_SLIDE_STEPS + 1 }, (_, step) =>
    slidingDoorFrame(anchor, step)
  );
}

function holdStartMs(state: SlidingDoorState): number {
  return Math.max(state.lastOccupiedMs ?? state.phaseStartMs, state.phaseStartMs);
}

function openingStep(state: SlidingDoorState, nowMs: number): number {
  const elapsed = Math.floor(
    Math.max(0, nowMs - state.phaseStartMs) / DOOR_SLIDE_STEP_MS
  );
  return Math.min(DOOR_SLIDE_STEPS, state.phaseStartStep + elapsed);
}

function closingStep(state: SlidingDoorState, nowMs: number): number {
  const elapsed = Math.floor(
    Math.max(0, nowMs - state.phaseStartMs) / DOOR_SLIDE_STEP_MS
  );
  return Math.max(0, state.phaseStartStep - elapsed);
}

/**
 * Pure per-door state step. Any sensed Character opens the double leaves;
 * after the last of them leaves, the door waits `DOOR_HOLD_MS`, slides shut,
 * and can be reopened mid-close. Reduced motion snaps straight open/closed
 * while preserving the same sensor-driven hold.
 */
export function nextSlidingDoorState(
  state: SlidingDoorState,
  nowMs: number,
  occupied: boolean,
  reducedMotion: boolean
): SlidingDoorState {
  const now = Math.max(0, nowMs);
  if (reducedMotion) {
    if (occupied) {
      if (state.phase === "open" && state.step === DOOR_SLIDE_STEPS) {
        return { ...state, lastOccupiedMs: now };
      }
      return {
        phase: "open",
        step: DOOR_SLIDE_STEPS,
        phaseStartMs: now,
        phaseStartStep: DOOR_SLIDE_STEPS,
        lastOccupiedMs: now,
      };
    }
    if (state.phase === "open" && now - holdStartMs(state) < DOOR_HOLD_MS) {
      return state;
    }
    return {
      phase: "closed",
      step: 0,
      phaseStartMs: now,
      phaseStartStep: 0,
      lastOccupiedMs: state.lastOccupiedMs,
    };
  }

  if (state.phase === "closed") {
    if (!occupied) return state;
    return {
      phase: "opening",
      step: 0,
      phaseStartMs: now,
      phaseStartStep: 0,
      lastOccupiedMs: now,
    };
  }

  if (state.phase === "opening") {
    const lastOccupiedMs = occupied ? now : state.lastOccupiedMs;
    const step = openingStep(state, now);
    if (step >= DOOR_SLIDE_STEPS) {
      const completion =
        state.phaseStartMs + (DOOR_SLIDE_STEPS - state.phaseStartStep) * DOOR_SLIDE_STEP_MS;
      return {
        phase: "open",
        step: DOOR_SLIDE_STEPS,
        phaseStartMs: completion,
        phaseStartStep: DOOR_SLIDE_STEPS,
        lastOccupiedMs,
      };
    }
    return { ...state, step, lastOccupiedMs };
  }

  if (state.phase === "open") {
    const lastOccupiedMs = occupied ? now : state.lastOccupiedMs;
    const next = { ...state, lastOccupiedMs };
    if (occupied || now - holdStartMs(next) < DOOR_HOLD_MS) return next;
    return {
      phase: "closing",
      step: DOOR_SLIDE_STEPS,
      phaseStartMs: now,
      phaseStartStep: DOOR_SLIDE_STEPS,
      lastOccupiedMs,
    };
  }

  // closing: slide toward the jambs, reopening from the current step if a
  // Character re-enters the sensor.
  const lastOccupiedMs = occupied ? now : state.lastOccupiedMs;
  const step = closingStep(state, now);
  if (occupied) {
    return {
      phase: "opening",
      step,
      phaseStartMs: now,
      phaseStartStep: step,
      lastOccupiedMs,
    };
  }
  if (step <= 0) {
    return {
      phase: "closed",
      step: 0,
      phaseStartMs: now,
      phaseStartStep: 0,
      lastOccupiedMs,
    };
  }
  return { ...state, step, lastOccupiedMs };
}
