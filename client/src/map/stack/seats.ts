// Seat registry built from the layout-v2 client fixtures.
//
// The layout compiler is the single source for seat ids, labels, anchors,
// facing yaw and hit radii (offsets already derived from each object's group +
// room-door orientation). This module exposes a queryable registry for
// composition, interaction highlighting and tests; it never mutates geometry.

import type { Facing } from "./layoutFixtures";
import type { LayoutFixtures, SeatFixture } from "./layoutFixtures";
import { MAP_COMPILER_ERRORS } from "../mapMessages";

export interface SeatRegistry {
  readonly all: readonly SeatFixture[];
  readonly byId: ReadonlyMap<string, SeatFixture>;
  /** Pointer hit test on the seat body (hitR in seat/canvas pixels). */
  atPoint(x: number, y: number, scale?: number): SeatFixture | undefined;
  /** Proximity auto-sit test: on/at the seat prop footprint (+ margin) or
   * within sitR of its carry-away stand point. */
  nearStand(x: number, y: number, scale?: number): SeatFixture | undefined;
}

/** Extra world-px around a seat prop's collision footprint that still
 * auto-sits when the Character stops on or right beside the seat (matches the
 * Character collider radius so brushing the edge behaves like being on it). */
export const SEAT_AUTO_SIT_MARGIN = 10;

// ply2d rotZXY maps model front (0, +1) -> (-sin(yaw), +cos(yaw)) on screen
// (+X east, +Y south), so east (+x) requires -π/2 and west (-x) requires +π/2.
export function facingYaw(facing: Facing): number {
  switch (facing) {
    case "south":
      return 0;
    case "north":
      return Math.PI;
    case "east":
      return -Math.PI / 2;
    case "west":
      return Math.PI / 2;
  }
}

export function yawFacing(yaw: number): Facing {
  const normalised = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  if (Math.abs(normalised) < 0.01) return "south";
  if (Math.abs(Math.abs(normalised) - Math.PI) < 0.01) return "north";
  if (Math.abs(normalised + Math.PI / 2) < 0.01) return "east";
  return "west";
}

/** Structural validation for the fixture seat table (returns problem strings). */
export function validateSeatFixtures(fixtures: LayoutFixtures): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const objectById = new Map(fixtures.props.map((p) => [p.id, p]));
  for (const seat of fixtures.seats) {
    if (ids.has(seat.id)) problems.push(MAP_COMPILER_ERRORS.duplicateSeatId(seat.id));
    ids.add(seat.id);
    if (!seat.label) problems.push(MAP_COMPILER_ERRORS.seatMissingLabel(seat.id));
    if (!seat.objectId) problems.push(MAP_COMPILER_ERRORS.seatMissingObjectId(seat.id));
    const owner = objectById.get(seat.objectId);
    if (!owner) problems.push(MAP_COMPILER_ERRORS.seatUnknownObject(seat.id, seat.objectId));
    else if (owner.zone !== seat.zone) problems.push(MAP_COMPILER_ERRORS.seatZoneMismatch(seat.id));
    if (!Number.isFinite(seat.sx) || !Number.isFinite(seat.sy)) {
      problems.push(MAP_COMPILER_ERRORS.seatInvalidAnchor(seat.id));
    }
    if (Math.hypot(seat.standX - seat.sx, seat.standY - seat.sy) > 80) {
      problems.push(MAP_COMPILER_ERRORS.seatStandTooFar(seat.id));
    }
    const expected = facingYaw(seat.facing);
    if (Math.abs(Math.atan2(Math.sin(seat.yaw - expected), Math.cos(seat.yaw - expected))) > 0.02) {
      problems.push(MAP_COMPILER_ERRORS.seatYawMismatch(seat.id, seat.yaw, seat.facing));
    }
    if (seat.hitR <= 0 || seat.sitR <= 0) problems.push(MAP_COMPILER_ERRORS.seatInvalidRadii(seat.id));
  }
  return problems;
}

export function buildSeatRegistry(fixtures: LayoutFixtures): SeatRegistry {
  const problems = validateSeatFixtures(fixtures);
  if (problems.length > 0) {
    throw new Error(MAP_COMPILER_ERRORS.invalidSeatFixtures(problems));
  }
  const all = fixtures.seats;
  const byId = new Map(all.map((seat) => [seat.id, seat]));
  const rectByObject = new Map(fixtures.props.map((p) => [p.id, p.rect]));
  const atPoint = (x: number, y: number, scale = 1): SeatFixture | undefined => {
    const k = scale <= 0 ? 1 : scale;
    let best: SeatFixture | undefined;
    let bestD = Infinity;
    for (const seat of all) {
      const r = seat.hitR * k;
      const d = Math.hypot(x - seat.sx, y - seat.sy);
      if (d <= r && d < bestD) {
        best = seat;
        bestD = d;
      }
    }
    return best;
  };
  const nearStand = (x: number, y: number, scale = 1): SeatFixture | undefined => {
    const k = scale <= 0 ? 1 : scale;
    // x/y are world coordinates regardless of hit-radius scale; the collision
    // margin is a world distance and must not grow with canvas zoom.
    const margin = SEAT_AUTO_SIT_MARGIN;
    // Seats are passable, so a Character can stop directly on the seat prop
    // body — the old stand-point-only circle missed ~96% of seat footprints.
    // Prefer a seat whose prop footprint (+ margin) contains the stop, ranked
    // by distance to that seat's anchor; adjacent sofa/bench seats otherwise
    // tie on overlapping stand radii. Fall back to the authored stand circle.
    let bestBody: SeatFixture | undefined;
    let bestBodyD = Infinity;
    let bestStand: SeatFixture | undefined;
    let bestStandD = Infinity;
    for (const seat of all) {
      const rect = rectByObject.get(seat.objectId);
      if (
        rect &&
        x >= rect.x - margin &&
        x <= rect.x + rect.w + margin &&
        y >= rect.y - margin &&
        y <= rect.y + rect.h + margin
      ) {
        const bodyD = Math.hypot(x - seat.sx, y - seat.sy);
        if (bodyD < bestBodyD) {
          bestBody = seat;
          bestBodyD = bodyD;
        }
      }
      const standD = Math.hypot(x - seat.standX, y - seat.standY);
      const r = seat.sitR * k;
      if (standD <= r && standD < bestStandD) {
        bestStand = seat;
        bestStandD = standD;
      }
    }
    return bestBody ?? bestStand;
  };
  return { all, byId, atPoint, nearStand };
}
