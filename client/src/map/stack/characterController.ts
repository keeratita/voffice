// Character controller: pure movement / click-to-walk / seating state
// machine for the layered 2D Character. DOM- and canvas-free so the
// full interaction flow is unit-testable with the real layout fixtures.
//
// Behavioral rules:
//  - WASD/arrows movement, diagonal normalization, axis-separated collision
//    sliding, SHIFT speed only while walking (no extra states);
//  - 4-way S/N/E/W facing from the dominant movement axis; cardinal walk cycle
//    (stand + 8 frames); run advances the same cycle faster;
//  - click-to-walk uses Nav.findPath (goal-cell endpoint exemption + exact
//    target), then string-pull smoothing; click a seat -> walk to its stand
//    point -> sit; moving/clicking while seated stands up at the stand point;
//  - blocked or >10s auto-walk targets stay pending and warp directly to the
//    destination, reporting `warped` so the scene can send an explicit warp;
//  - stop near a seat -> auto-sit after 120 ms idle (suppressed for 320 ms
//    after standing up); seat glide is an interruptible ≤280 ms ease-out from
//    the interaction contract (instant snap under reduced motion);
//  - seated pose honours seat facing (south = front sitS, north/back = sitN).

import { blocked } from "../../map";
import type { Wall } from "../../map";
import { Nav } from "../../nav";
import type { Pt } from "../../nav";
import {
  MOTION_MS,
  cancelSitGlide,
  startSitGlide,
  stepSitGlide,
  type SitGlide,
} from "../../interaction";
import type { SeatFixture } from "./layoutFixtures";
import type { SeatRegistry } from "./seats";
import { seatedLocalFrameIndex } from "../character/catalog";
import type { CharacterDir } from "./characterCompositor";

export const CHARACTER_COLLIDER = 10;
export const CHARACTER_WALK_SPEED = 230;
export const CHARACTER_RUN_SPEED = 400;
/** Walk-cycle frame rate (frames/second) at walk / run. */
export const CHARACTER_WALK_FPS = 9;
export const CHARACTER_RUN_FPS = 14;
/** Auto-sit delay after keys stop / path completes (idle threshold). */
export const CHARACTER_AUTO_SIT_IDLE_MS = 120;
/** Post-stand suppression so standing up does not immediately re-sit. */
export const CHARACTER_NO_SIT_AFTER_STAND_MS = 320;
/** Waypoint consumption radius in world pixels (waypoint radius threshold). */
export const CHARACTER_WAYPOINT_EPS = 1.6;
/** Max automatic path recalculations when a click-to-walk step is blocked
 * without making progress (smoothed retry, then unsmoothed A* grid path). */
export const CHARACTER_MAX_PATH_REPLANS = 2;
/** Auto-walk/run fallback window before warping directly to an unreachable or
 * slow destination (blocked doors, sealed rooms, long cross-map routes). */
export const CHARACTER_WARP_TIMEOUT_MS = 10_000;

export interface CharacterControllerContext {
  /** Collision set (structural walls + furniture SOLIDS). */
  walls: readonly Wall[];
  nav: Nav;
  seats: SeatRegistry;
  mapWidth: number;
  mapHeight: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CharacterControllerOptions {
  x: number;
  y: number;
  dir?: CharacterDir;
  reducedMotion?: boolean | (() => boolean);
  walkSpeed?: number;
  runSpeed?: number;
}

export interface CharacterInput {
  /** Normalized-ish axis intent: -1..1 (x → east, y → south). */
  dx: number;
  dy: number;
  /** SHIFT held: speed + walk-cycle rate only (motion stays "walk"). */
  run: boolean;
}

export interface CharacterStepResult {
  moved: boolean;
  /** True when the auto-walk timeout/blocked fallback warped to its target. */
  warped: boolean;
  dirChanged: boolean;
  /** Started a sit (auto-sit or click arrival): seat entered. */
  satDown: SeatFixture | null;
  /** Finished a seat glide exactly on its target. */
  glideFinished: boolean;
  /** Stood up from a seat via keys/click. */
  stoodUp: SeatFixture | null;
  /** Was moving last step / became idle this step. */
  stopped: boolean;
  moving: boolean;
  seated: SeatFixture | null;
}

export interface CharacterTarget {
  x: number;
  y: number;
  seatId: string | null;
}

/** Dominant-axis 4-way facing: horizontal beats vertical, ties go vertical
 * (dominant-axis direction comparison). */
export function chooseCharacterDirection(
  dx: number,
  dy: number,
  current: CharacterDir = "S"
): CharacterDir {
  if (dx === 0 && dy === 0) return current;
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? "E" : "W";
  return dy > 0 ? "S" : "N";
}

/** Legacy wire direction (right/left) derived from a 4-way Character facing;
 * vertical movement keeps the previous horizontal wire direction. */
export function wireFacingForCharacter(
  dir: CharacterDir,
  previous: "right" | "left"
): "right" | "left" {
  if (dir === "E") return "right";
  if (dir === "W") return "left";
  return previous;
}

export function characterDirectionForSeat(seat: SeatFixture): CharacterDir {
  if (seat.facing === "east") return "E";
  if (seat.facing === "west") return "W";
  return seat.facing === "north" ? "N" : "S";
}

export function characterSitFrameForSeat(seat: SeatFixture): number {
  return seatedLocalFrameIndex(seat.facing);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

export class CharacterController {
  readonly ctx: CharacterControllerContext;
  private readonly reducedOption: boolean | (() => boolean) | undefined;
  private readonly walkSpeed: number;
  private readonly runSpeed: number;

  /** Current world position: standing/walking/resting free spot (or glide
   * position while seated). When seated at rest this is the seat pivot. */
  x: number;
  y: number;
  z = 0;
  dir: CharacterDir;
  moving = false;
  walkPhase = 0;
  seated: SeatFixture | null = null;
  /** Collision-free position the server knows while visually seated. */
  private seatedNetworkX: number | null = null;
  private seatedNetworkY: number | null = null;
  /** Active sit glide (linear t is derived from elapsed/duration). */
  private glide: SitGlide | null = null;
  private glideFromX = 0;
  private glideFromY = 0;
  private target: CharacterTarget | null = null;
  private path: Pt[] | null = null;
  private pathIdx = 0;
  private pathElapsedMs = 0;
  private pathBlocked = false;
  private replanCount = 0;
  private lastReplanX = 0;
  private lastReplanY = 0;
  private idleMs = 0;
  private noSitMs = 0;
  private wasMoving = false;

  constructor(ctx: CharacterControllerContext, opts: CharacterControllerOptions) {
    this.ctx = ctx;
    this.reducedOption = opts.reducedMotion;
    this.walkSpeed = opts.walkSpeed ?? CHARACTER_WALK_SPEED;
    this.runSpeed = opts.runSpeed ?? CHARACTER_RUN_SPEED;
    this.x = opts.x;
    this.y = opts.y;
    this.dir = opts.dir ?? "S";
  }

  /** Replace the active seat registry (e.g. after live Home pod decoration
   * adds or removes seating) without mutating controller internals. */
  setSeats(seats: SeatRegistry): void {
    this.ctx.seats = seats;
  }

  private reduced(): boolean {
    if (typeof this.reducedOption === "function") return this.reducedOption();
    return !!this.reducedOption;
  }

  get isSeated(): boolean {
    return this.seated !== null;
  }

  get isGliding(): boolean {
    return this.glide !== null && !this.glide.done;
  }

  /** Linear 0..1 progress of the active sit glide, or null outside a glide. */
  get glideT(): number | null {
    if (!this.glide) return null;
    if (this.glide.done || this.glide.durationMs <= 0) return 1;
    return clamp(this.glide.elapsedMs / this.glide.durationMs, 0, 1);
  }

  get glideFrom(): { x: number; y: number } | null {
    if (!this.glide) return null;
    return { x: this.glideFromX, y: this.glideFromY };
  }

  /** Integer walk-cycle frame (0..7) for the current pose. */
  get walkFrame(): number {
    return ((Math.floor(this.walkPhase) % 8) + 8) % 8;
  }

  /** Standing/wire position: while seated this is the collision-free rest
   * point captured on entry (or the stand point fallback) so the server stays
   * inside map colliders; standing up moves it to the seat's stand point. */
  get networkX(): number {
    if (!this.seated) return this.x;
    return this.seatedNetworkX ?? this.seated.standX;
  }

  get networkY(): number {
    if (!this.seated) return this.y;
    return this.seatedNetworkY ?? this.seated.standY;
  }

  getTarget(): CharacterTarget | null {
    return this.target ? { ...this.target } : null;
  }

  getPath(): readonly Pt[] | null {
    return this.path;
  }

  private clearPath(): void {
    this.target = null;
    this.path = null;
    this.pathIdx = 0;
    this.pathElapsedMs = 0;
    this.pathBlocked = false;
    this.replanCount = 0;
  }

  private applySitGlideEnd(seat: SeatFixture): void {
    this.x = seat.sx;
    this.y = seat.sy;
    this.z = seat.sitZ;
    this.glide = null;
  }

  /** Enter a seat from the current position, starting the contract glide (or
   * snapping when reduced motion is on or already on the seat pivot). */
  sitOn(seat: SeatFixture): boolean {
    if (this.seated?.id === seat.id && !this.glide) return false;
    const fromX = this.x;
    const fromY = this.y;
    if (!this.seated) {
      this.seatedNetworkX = fromX;
      this.seatedNetworkY = fromY;
    }
    this.seated = seat;
    this.dir = characterDirectionForSeat(seat);
    this.moving = false;
    this.walkPhase = 0;
    this.idleMs = 0;
    this.clearPath();
    const from = { x: fromX, y: fromY, z: this.z };
    const to = { x: seat.sx, y: seat.sy, z: seat.sitZ };
    if (this.reduced() || Math.hypot(to.x - from.x, to.y - from.y) <= 0.5) {
      this.x = to.x;
      this.y = to.y;
      this.z = to.z;
      this.glide = null;
      return true;
    }
    this.glideFromX = fromX;
    this.glideFromY = fromY;
    this.glide = startSitGlide(from, to, {
      durationMs: MOTION_MS.glide,
      reduced: false,
    });
    return true;
  }

  /** Stand up from the current seat at its stand point. */
  standUp(): SeatFixture | null {
    if (!this.seated) return null;
    const seat = this.seated;
    this.seated = null;
    this.seatedNetworkX = null;
    this.seatedNetworkY = null;
    this.glide = null;
    this.z = 0;
    this.x = seat.standX;
    this.y = seat.standY;
    this.dir = "S";
    this.moving = false;
    this.walkPhase = 0;
    this.idleMs = 0;
    this.noSitMs = CHARACTER_NO_SIT_AFTER_STAND_MS;
    this.clearPath();
    return seat;
  }

  private moveAxis(target: number, isX: boolean): boolean {
    const start = isX ? this.x : this.y;
    const delta = target - start;
    if (delta === 0) return false;
    const walls = this.ctx.walls as Wall[];
    const hits = (v: number) =>
      isX
        ? blocked(walls, v, this.y, CHARACTER_COLLIDER)
        : blocked(walls, this.x, v, CHARACTER_COLLIDER);
    // Sweep in sub-steps <= half the collider radius so fast frames never
    // tunnel past thin 7px walls, then binary-search flush to the surface.
    const maxSub = Math.max(1, CHARACTER_COLLIDER * 0.5);
    const steps = Math.max(1, Math.ceil(Math.abs(delta) / maxSub));
    let lo = start;
    let hi = target;
    let hitWall = false;
    for (let i = 1; i <= steps; i++) {
      const sample = start + (delta * i) / steps;
      if (hits(sample)) {
        hi = sample;
        hitWall = true;
        break;
      }
      lo = sample;
    }
    if (!hitWall) {
      if (isX) this.x = target;
      else this.y = target;
      return true;
    }
    // Binary-search flush up to the first blocked sub-interval boundary.
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      if (hits(mid)) hi = mid;
      else lo = mid;
    }
    if (lo !== start) {
      if (isX) this.x = lo;
      else this.y = lo;
      return true;
    }
    return false;
  }

  private stepCollision(nx: number, ny: number, moved: { x: boolean; y: boolean }): boolean {
    if (this.moveAxis(nx, true)) moved.x = true;
    if (this.moveAxis(ny, false)) moved.y = true;
    return moved.x || moved.y;
  }

  private stepTowards(
    tx: number,
    ty: number,
    speed: number,
    dtMs: number
  ): {
    moved: boolean;
    reached: boolean;
    dx: number;
    dy: number;
  } {
    const ddx = tx - this.x;
    const ddy = ty - this.y;
    const dist = Math.hypot(ddx, ddy);
    if (dist <= 1e-6) return { moved: false, reached: true, dx: 0, dy: 0 };
    const ux = ddx / dist;
    const uy = ddy / dist;
    const step = Math.min(dist, speed * (dtMs / 1000));
    const nx = this.x + ux * step;
    const ny = this.y + uy * step;
    const flags = { x: false, y: false };
    const moved = this.stepCollision(nx, ny, flags);
    return {
      moved,
      reached: Math.hypot(tx - this.x, ty - this.y) <= CHARACTER_WAYPOINT_EPS,
      dx: ux,
      dy: uy,
    };
  }

  /** Advance the controller by dtMs with axis intent + run flag. */
  step(
    dtMsRaw: number,
    input: CharacterInput,
    opts: { allowAutoSit?: boolean } = {}
  ): CharacterStepResult {
    const dtMs = clamp(dtMsRaw, 0, 50);
    const dt = dtMs / 1000;
    const result: CharacterStepResult = {
      moved: false,
      warped: false,
      dirChanged: false,
      satDown: null,
      glideFinished: false,
      stoodUp: null,
      stopped: false,
      moving: false,
      seated: this.seated,
    };
    if (this.noSitMs > 0) this.noSitMs = Math.max(0, this.noSitMs - dtMs);
    const dx = input.dx;
    const dy = input.dy;
    const keyMoving = dx !== 0 || dy !== 0;
    const previousDir = this.dir;

    // 1. Active seat glide: movement keys snap it (stand up happens below),
    //    otherwise ease-out toward the seat until completion.
    if (this.glide) {
      const seat = this.seated;
      if (!seat) {
        this.glide = null;
      } else if (keyMoving) {
        const snapped = cancelSitGlide(this.glide);
        this.x = snapped.position.x;
        this.y = snapped.position.y;
        this.z = snapped.position.z;
        this.glide = null;
      } else {
        const stepped = stepSitGlide(this.glide, dtMs);
        this.glide = stepped.glide;
        this.x = stepped.position.x;
        this.y = stepped.position.y;
        this.z = stepped.position.z;
        if (stepped.done) {
          this.applySitGlideEnd(seat);
          result.glideFinished = true;
        }
        result.seated = seat;
        result.moving = false;
        return result;
      }
    }

    // 2. Keyboard movement intent wins over click-to-walk.
    if (keyMoving) {
      this.idleMs = 0;
      this.clearPath();
      if (this.seated) {
        result.stoodUp = this.standUp();
      }
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const speed = input.run ? this.runSpeed : this.walkSpeed;
      const step = speed * dt;
      const nx = clamp(this.x + ux * step, this.ctx.minX, this.ctx.maxX);
      const ny = clamp(this.y + uy * step, this.ctx.minY, this.ctx.maxY);
      const flags = { x: false, y: false };
      const moved = this.stepCollision(nx, ny, flags);
      if (moved) {
        this.moving = true;
        this.walkPhase += dtMs * 0.001 * (input.run ? CHARACTER_RUN_FPS : CHARACTER_WALK_FPS);
        this.dir = chooseCharacterDirection(ux, uy, this.dir);
        result.moved = true;
        result.moving = true;
        result.dirChanged = this.dir !== previousDir;
      } else {
        this.moving = false;
      }
      this.wasMoving = this.moving;
      result.seated = this.seated;
      return result;
    }

    // 3. Click-to-walk path: consume waypoints at walk speed (run if SHIFT is
    //    held in the input); recalculate if blocked mid-walk, stop at the last
    //    waypoint, then sit if it was a seat target or let idle auto-sit fire.
    //    Unreachable or >10s auto travel falls back to an explicit warp target.
    if (this.target) {
      const target = this.target;
      this.pathElapsedMs += dtMs;
      if (this.pathBlocked) {
        if (this.moving || this.walkPhase !== 0) {
          this.moving = false;
          this.walkPhase = 0;
          result.stopped = true;
        }
        if (this.pathElapsedMs >= CHARACTER_WARP_TIMEOUT_MS) {
          return this.warpToTarget(target, result);
        }
        result.seated = this.seated;
        return result;
      }
      const speed = input.run ? this.runSpeed : this.walkSpeed;
      let mv = { moved: false, reached: false, dx: 0, dy: 0 };
      for (;;) {
        const activePath = this.path;
        while (activePath && this.pathIdx < activePath.length) {
          const wp = activePath[this.pathIdx];
          if (Math.hypot(wp.x - this.x, wp.y - this.y) < CHARACTER_WAYPOINT_EPS) {
            this.pathIdx++;
            continue;
          }
          break;
        }
        if (!activePath || this.pathIdx >= activePath.length) {
          const arrivedTarget = this.target;
          this.clearPath();
          if (this.moving) {
            this.moving = false;
            this.walkPhase = 0;
            result.stopped = true;
          }
          if (arrivedTarget?.seatId) {
            const seat = this.ctx.seats.byId.get(arrivedTarget.seatId);
            if (seat && this.sitOn(seat)) {
              result.satDown = seat;
              result.seated = seat;
              return result;
            }
          }
          mv.reached = true;
          break;
        }
        const wp = activePath[this.pathIdx];
        mv = this.stepTowards(wp.x, wp.y, speed, dtMs);
        if (mv.moved) break;
        if (!this.replanBlockedPath()) {
          // No route survived the obstacle: hold the target and let the
          // 10-second auto-travel fallback warp there.
          this.path = [];
          this.pathIdx = 0;
          this.pathBlocked = true;
          this.moving = false;
          this.walkPhase = 0;
          result.stopped = true;
          if (this.pathElapsedMs >= CHARACTER_WARP_TIMEOUT_MS) {
            return this.warpToTarget(target, result);
          }
          result.seated = this.seated;
          return result;
        }
      }
      if (!mv.reached || mv.moved) {
        if (
          this.pathElapsedMs >= CHARACTER_WARP_TIMEOUT_MS &&
          Math.hypot(this.x - target.x, this.y - target.y) > CHARACTER_WAYPOINT_EPS
        ) {
          return this.warpToTarget(target, result);
        }
        if (
          this.replanCount > 0 &&
          Math.hypot(this.x - this.lastReplanX, this.y - this.lastReplanY) > CHARACTER_WAYPOINT_EPS
        ) {
          this.replanCount = 0;
        }
        this.idleMs = 0;
        this.moving = true;
        this.walkPhase += dtMs * 0.001 * (input.run ? CHARACTER_RUN_FPS : CHARACTER_WALK_FPS);
        this.dir = chooseCharacterDirection(mv.dx, mv.dy, this.dir);
        result.moved = true;
        result.moving = true;
        result.dirChanged = this.dir !== previousDir;
        result.seated = this.seated;
        this.wasMoving = true;
        return result;
      }
    }

    // 4. Idle: stop animation, and auto-sit after the short idle window when
    //    lingering on/near a passable seat's footprint or its stand point.
    if (this.moving || this.walkPhase !== 0) {
      this.moving = false;
      this.walkPhase = 0;
      result.stopped = true;
    } else if (this.wasMoving) {
      result.stopped = true;
    }
    this.wasMoving = false;
    if (!this.seated && opts.allowAutoSit !== false) {
      this.idleMs += dtMs;
      if (this.idleMs >= CHARACTER_AUTO_SIT_IDLE_MS && this.noSitMs <= 0) {
        const near = this.ctx.seats.nearStand(this.x, this.y);
        if (near && this.sitOn(near)) {
          result.satDown = near;
          result.seated = near;
        }
      }
    } else if (this.seated) {
      this.idleMs = 0;
    }
    result.seated = this.seated;
    result.moving = this.moving;
    return result;
  }

  private warpToTarget(target: CharacterTarget, result: CharacterStepResult): CharacterStepResult {
    const dx = target.x - this.x;
    const dy = target.y - this.y;
    const previousDir = this.dir;
    this.x = target.x;
    this.y = target.y;
    this.z = 0;
    this.clearPath();
    this.moving = false;
    this.walkPhase = 0;
    this.idleMs = 0;
    if (dx !== 0 || dy !== 0) this.dir = chooseCharacterDirection(dx, dy, this.dir);
    result.warped = true;
    result.moved = true;
    result.moving = false;
    result.dirChanged = this.dir !== previousDir;
    result.seated = this.seated;
    if (target.seatId) {
      const seat = this.ctx.seats.byId.get(target.seatId);
      if (seat && this.sitOn(seat)) {
        result.satDown = seat;
        result.seated = seat;
      }
    }
    return result;
  }

  private buildPath(tx: number, ty: number, smooth: boolean): Pt[] | null {
    const raw = this.ctx.nav.findPath(this.ctx.walls as Wall[], this.x, this.y, tx, ty);
    if (!raw || raw.length === 0) return null;
    // Prepend the exact start BEFORE smoothing so string-pulling validates
    // (start -> waypoint) instead of overwriting pts[0] across a corner.
    const withStart: Pt[] =
      Math.hypot(raw[0].x - this.x, raw[0].y - this.y) > 1e-3
        ? [{ x: this.x, y: this.y }, ...raw]
        : raw.map((p) => ({ ...p }));
    const pts = smooth ? this.ctx.nav.smooth(this.ctx.walls as Wall[], withStart) : withStart;
    if (!pts || pts.length === 0) return null;
    const anchored = pts.map((p) => ({ ...p }));
    anchored[0] = { x: this.x, y: this.y };
    anchored[anchored.length - 1] = { x: tx, y: ty };
    return anchored;
  }

  private replanBlockedPath(): boolean {
    if (!this.target || this.replanCount >= CHARACTER_MAX_PATH_REPLANS) return false;
    const useSmooth = this.replanCount === 0;
    this.replanCount++;
    this.lastReplanX = this.x;
    this.lastReplanY = this.y;
    const pts = this.buildPath(this.target.x, this.target.y, useSmooth);
    if (!pts) return false;
    this.path = pts;
    this.pathIdx = 0;
    return true;
  }

  /** Plan + start a click-to-walk path to an exact target (goal-cell endpoint
   * exemption and exact target come from Nav.findPath + string pull). */
  walkTo(tx: number, ty: number, seatId: string | null = null): boolean {
    if (blocked(this.ctx.walls as Wall[], tx, ty, CHARACTER_COLLIDER)) return false;
    const pts = this.buildPath(tx, ty, true);
    this.path = pts ?? [];
    this.pathIdx = 0;
    this.replanCount = 0;
    this.pathElapsedMs = 0;
    this.pathBlocked = !pts;
    this.target = { x: tx, y: ty, seatId };
    this.idleMs = 0;
    return true;
  }

  /** Click a seat: stand up first if seated, walk to its stand point and sit. */
  clickSeat(seat: SeatFixture): boolean {
    if (this.seated) this.standUp();
    const dist = Math.hypot(seat.standX - this.x, seat.standY - this.y);
    if (dist <= CHARACTER_WAYPOINT_EPS) {
      return this.sitOn(seat);
    }
    const ok = this.walkTo(seat.standX, seat.standY, seat.id);
    if (!ok) return false;
    return true;
  }

  /** Click floor: stand up first if seated; blocked targets are refused. */
  clickFloor(x: number, y: number): boolean {
    if (this.seated) this.standUp();
    if (x < this.ctx.minX || x > this.ctx.maxX || y < this.ctx.minY || y > this.ctx.maxY) {
      return false;
    }
    if (blocked(this.ctx.walls as Wall[], x, y, CHARACTER_COLLIDER)) return false;
    const dist = Math.hypot(x - this.x, y - this.y);
    if (dist <= CHARACTER_WAYPOINT_EPS) return true;
    return this.walkTo(x, y, null);
  }

  /** Server-authoritative self resync: jump position without collision; keeps
   * seated state only if the server agrees with the seat's stand point. */
  syncAuthoritativePosition(x: number, y: number): void {
    if (this.seated) {
      if (Math.hypot(x - this.networkX, y - this.networkY) > 2) {
        this.standUp();
      } else {
        this.seatedNetworkX = x;
        this.seatedNetworkY = y;
        return;
      }
    }
    if (this.path) {
      // Server correction invalidated the planned route; cancel it so the
      // exact-target path is replanned from the authoritative position.
      this.clearPath();
      this.moving = false;
      this.walkPhase = 0;
    }
    this.x = x;
    this.y = y;
  }

  /** Reset the idle auto-sit accumulator (screenshot/test staging helper). */
  resetIdle(): void {
    this.idleMs = 0;
  }

  /** Run-home / external kinematic driver (already collision-resolved). */
  driveKinematic(
    x: number,
    y: number,
    dir: CharacterDir,
    moving: boolean,
    run: boolean,
    dtMs: number
  ): void {
    if (this.seated) this.standUp();
    this.clearPath();
    this.x = x;
    this.y = y;
    this.z = 0;
    this.dir = dir;
    this.moving = moving;
    if (moving) {
      this.walkPhase += Math.max(0, dtMs) * 0.001 * (run ? CHARACTER_RUN_FPS : CHARACTER_WALK_FPS);
    } else {
      this.walkPhase = 0;
    }
    this.idleMs = 0;
  }

  /** Interrupt an in-progress glide by teleporting to its target seat. */
  snapGlide(): void {
    if (!this.glide || !this.seated) return;
    cancelSitGlide(this.glide);
    this.applySitGlideEnd(this.seated);
  }

  cancelMovement(): void {
    this.clearPath();
    this.moving = false;
    this.walkPhase = 0;
    this.idleMs = 0;
  }
}
