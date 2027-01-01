// Automatic sliding doors for every walled room doorway.
//
// The wall openings stay baked into the stack map (navigation and collision
// are unchanged); each room door gets a runtime, palette-locked hard-alpha
// double glass-sliding-door overlay that slides open when any Character
// enters its sensor zone and closes again after a short hold. Each frame is a
// deterministic pair of walnut-framed frosted-glass leaves with brass pull
// handles and floor trim, drawn with palette tokens that are colour-cap-safe
// with the composed map. Side-wall (east/west) doors match the structural
// wall slab thickness (`wallThickness`) exactly, leaving the inner side-wall
// band cutout as clear floor.

import type { MapDoc } from "../types";
import {
  DEFAULT_NORTH_FACE_HEIGHT,
  NORTH_FACE_HEIGHTS,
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
  "woodFront",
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
  frameBevel: packToken("woodFront"),
  frameShade: packToken("woodDark"),
  paneTop: packToken("glassB"),
  pane: packToken("glassA"),
  glint: packToken("glassHi"),
  kickHi: packToken("brassHi"),
  kick: packToken("brass"),
  kickShade: packToken("brassDark"),
  grip: packToken("brassHi"),
  gripShade: packToken("brass"),
  gripShadow: packToken("brassDark"),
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
    default:
      // Side-wall doors match the structural wall slab exactly (`gx0..gx1`,
      // width `wt`) so the closed leaves stay flush with the corridor wall
      // while the inward cutout reads as open floor.
      aperture = {
        x: gx0,
        y: gy0,
        w: gx1 - gx0,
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

function paintHorizontalLeaf(
  buf: PixelBuffer,
  lx0: number,
  ly0: number,
  lw: number,
  lh: number,
  leafIndex: 0 | 1
): void {
  if (lw <= 0 || lh <= 0) return;
  const isLeft = leafIndex === 0;
  // Top rail: 1px outline, 1px lit bevel, 1px shade.
  // Bottom rail: 3px brass kickplate, 1px wood shade, 1px outline.
  // Outer jamb uses a 2px frame; the center seam uses 1px outline so the
  // closed pair forms a crisp 2px meeting mullion.
  const topRail = 3;
  const botRail = 5;
  const leftB = isLeft ? 2 : 1;
  const rightB = isLeft ? 1 : 2;
  const gx0 = leftB;
  const gx1 = lw - rightB - 1;
  const gy0 = topRail;
  const gy1 = lh - botRail - 1;
  const gw = Math.max(1, gx1 - gx0 + 1);
  const gh = Math.max(1, gy1 - gy0 + 1);
  const hLen = Math.min(11, Math.max(7, Math.floor(gh * 0.36)));
  const hy0 = gy0 + Math.floor((gh - hLen) / 2);
  const hx0 = isLeft ? gx1 - 3 : gx0 + 2;
  const toneSplit = Math.floor((gw + gh) * 0.56);
  const mainGlint = Math.floor((gw + gh) * 0.36);
  const subGlint = mainGlint + 4;

  for (let y = 0; y < lh; y++) {
    for (let x = 0; x < lw; x++) {
      let color: number;
      if (x === 0 || y === 0 || x === lw - 1 || y === lh - 1) {
        color = COLOR.frame;
      } else if (y === 1) {
        if (x === 1 || x === lw - 2) {
          color = COLOR.frameShade;
        } else {
          color = COLOR.frameBevel;
        }
      } else if (y === 2) {
        color = COLOR.frameShade;
      } else if ((isLeft && x === 1) || (!isLeft && x === lw - 2)) {
        color = COLOR.frameShade;
      } else if (y === lh - 2) {
        color = COLOR.frameShade;
      } else if (y === lh - 3) {
        color = COLOR.kickShade;
      } else if (y === lh - 4) {
        color = x === gx0 || x === gx1 ? COLOR.kickShade : COLOR.kick;
      } else if (y === lh - 5) {
        color = x === gx0 || x === gx1 ? COLOR.kick : COLOR.kickHi;
      } else {
        const gx = x - gx0;
        const gy = y - gy0;
        if (gy === 0) {
          // Recessed shadow row directly under the top frame rail.
          color = COLOR.pane;
        } else {
          color = gx + gy < toneSplit ? COLOR.paneTop : COLOR.pane;
        }
        // Paired diagonal glass reflection streaks spanning each pane cleanly.
        const diag = gx + gy;
        if (gy >= 1 && gy <= gh - 1) {
          if (diag === mainGlint || diag === mainGlint + 1 || diag === subGlint) {
            color = COLOR.glint;
          }
        }
        if (isLeft && gx === 0 && gy > 0 && color === COLOR.paneTop) {
          color = COLOR.pane;
        }
        // Vertical brass pull handle beside the center meeting seam.
        if (y >= hy0 && y < hy0 + hLen && x >= hx0 && x <= hx0 + 1) {
          color = x === hx0 ? COLOR.grip : COLOR.gripShade;
        } else if (y === hy0 + hLen && x >= hx0 && x <= hx0 + 1) {
          color = COLOR.gripShadow;
        }
      }
      setPixel(buf, lx0 + x, ly0 + y, color);
    }
  }
}

function paintVerticalLeaf(
  buf: PixelBuffer,
  lx0: number,
  ly0: number,
  lw: number,
  lh: number,
  leafIndex: 0 | 1,
  side: "west" | "east"
): void {
  if (lw <= 0 || lh <= 0) return;
  const isTop = leafIndex === 0;
  // Logical column `c`: 0 is the outer corridor edge, `lw - 1` is the inner
  // room edge (matching the structural wall slab width `wt`). Columns mirror
  // for east doors so the brass floor trim always faces the room interior.
  const outerB = 2;
  const seamB = 1;
  const yStart = isTop ? outerB : seamB;
  const yEnd = isTop ? lh - seamB - 1 : lh - outerB - 1;
  const gh = Math.max(1, yEnd - yStart + 1);
  const hLen = Math.min(6, Math.max(4, Math.floor(gh * 0.20)));
  const hy0 = isTop ? yEnd - 2 - hLen : yStart + 2;
  const handleCol = Math.floor(lw / 2);
  const innerTrimCol = lw - 2;
  const glintStart = Math.floor(gh * 0.34);
  const glintSub = glintStart + 4;

  for (let y = 0; y < lh; y++) {
    const isEndRail = (isTop && y === 1) || (!isTop && y === lh - 2);
    const gy = y - yStart;
    for (let c = 0; c < lw; c++) {
      const px = side === "west" ? c : lw - 1 - c;
      let color: number;
      if (c === 0 || c === lw - 1 || y === 0 || y === lh - 1) {
        color = COLOR.frame;
      } else if (isEndRail) {
        color = c === innerTrimCol ? COLOR.kickShade : COLOR.frameShade;
      } else if (c === 1) {
        // Outer walnut frame edge matching the N/S door top bevel.
        color = COLOR.frameBevel;
      } else if (c === innerTrimCol) {
        // Room-facing brass floor trim echoing the N/S kickplate, spanning
        // the same leaf height (`yStart..yEnd`) as the outer walnut rail.
        color = COLOR.kick;
      } else {
        const gx = c - 2;
        if (gy === 0 || (isTop && y === yEnd)) {
          color = COLOR.pane;
        } else {
          color = c <= handleCol ? COLOR.paneTop : COLOR.pane;
        }
        const sweep = gy - gx * 2;
        if (
          gy >= 1 &&
          gy < gh - 1 &&
          (sweep === glintStart || sweep === glintStart + 1 || sweep === glintSub)
        ) {
          color = COLOR.glint;
        }
        // Slim 1px vertical brass pull handle centered inside the glass core,
        // keeping one clear glass column from both the wood rim and brass trim.
        if (c === handleCol && y >= hy0 && y < hy0 + hLen) {
          color = COLOR.grip;
        } else if (c === handleCol && y === hy0 + hLen) {
          color = COLOR.gripShadow;
        }
      }
      setPixel(buf, lx0 + px, ly0 + y, color);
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
    paintHorizontalLeaf(buf, -slide, 0, firstLen, anchor.h, 0);
    paintHorizontalLeaf(buf, firstLen + slide, 0, secondLen, anchor.h, 1);
  } else {
    const side = anchor.side === "west" ? "west" : "east";
    paintVerticalLeaf(buf, 0, -slide, anchor.w, firstLen, 0, side);
    paintVerticalLeaf(buf, 0, firstLen + slide, anchor.w, secondLen, 1, side);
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
