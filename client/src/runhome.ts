// Run-home jog: A* over the 16px walk grid + string pulling (nav.ts),
// then walked waypoint-by-waypoint through the SAME collision resolver as
// walking — axis-separated (`blocked`) so the jog slides along walls and
// never cuts a corner or penetrates a wall. No path returns null so the
// scene can hold the target and apply its explicit 10-second auto-travel
// warp fallback instead of cutting a straight line through collision. Pacing
// uses `max(600ms, len/340)`
// animating below the server's jog-cap validation ceiling (340 u/s), so
// every run-home move the client sends is accepted.

import { blocked } from "./map";
import type { Room, Wall } from "./map";
import { Nav } from "./nav";
import type { Pt } from "./nav";

export const HOME_JOG_SPEED = 340; // world units per second
export const MIN_GLIDE_MS = 600; // the established ~600ms floor
export const COLLIDER = 10;

/// A walkable spot inside the room — the centre, or the nearest
/// unblocked point around it (interior partitions can sit on the
/// centre, which would make the run-home plan fail).
export function homeSpot(walls: Wall[], rt: Room): { x: number; y: number } {
  const cx = rt.x + rt.w / 2;
  const cy = rt.y + rt.h / 2;
  const cands: Array<[number, number]> = [
    [cx, cy],
    [cx, rt.y + 60],
    [cx, rt.y + rt.h - 60],
    [rt.x + 60, cy],
    [rt.x + rt.w - 60, cy],
    [cx - 60, cy],
    [cx + 60, cy],
    [cx, rt.y + 90],
    [cx, rt.y + rt.h - 90],
  ];
  for (const [x, y] of cands) {
    if (
      x > rt.x &&
      x < rt.x + rt.w &&
      y > rt.y &&
      y < rt.y + rt.h &&
      !blocked(walls, x, y, COLLIDER)
    ) {
      return { x, y };
    }
  }
  return { x: cx, y: cy };
}

export interface RunHomePlan {
  pts: Pt[]; // waypoints incl. start (avatar feet) and goal (pod centre)
  durMs: number;
  jogSpeed: number;
}

/// Build the jog plan; `null` means no path (caller applies warp fallback).
export function planRunHome(
  nav: Nav,
  walls: Wall[],
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
): RunHomePlan | null {
  const raw = nav.findPath(walls, fromX, fromY, toX, toY);
  const pts = nav.smooth(walls, raw);
  if (!pts || pts.length < 2) return null;
  // anchor the polyline to the real feet and the pod's real centre
  pts[0] = { x: fromX, y: fromY };
  pts[pts.length - 1] = { x: toX, y: toY };
  const totalD = pts.reduce(
    (acc, p, i) => (i === 0 ? acc : acc + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y)),
    0
  );
  const durMs = Math.max(MIN_GLIDE_MS, (totalD / HOME_JOG_SPEED) * 1000);
  const jogSpeed = totalD ? totalD / (durMs / 1000) : HOME_JOG_SPEED;
  return { pts, durMs, jogSpeed };
}

export interface JogResult {
  x: number;
  y: number;
  wp: number;
  stuck: number;
  done: boolean;
  dir: "right" | "left" | null; // the direction actually moved this step
}

/// Advance the jog by `dt` seconds. Waypoints are walked through the shared
/// resolver; a face-plant skips the waypoint after a few stuck frames (the
/// path/collision graphs can disagree at cell edges). Returns the settled
/// position and whether the destination was reached.
export function stepRunHome(
  walls: Wall[],
  plan: RunHomePlan,
  x: number,
  y: number,
  wp: number,
  stuck: number,
  dt: number
): JogResult {
  const pts = plan.pts;
  let stepLen = plan.jogSpeed * Math.min(dt, 0.05); // frame budget, clamped
  let guard = 0;
  let lastDir: "right" | "left" | null = null;
  while (wp < pts.length - 1 && stepLen > 0 && guard++ < 8) {
    const tx = pts[wp + 1].x;
    const ty = pts[wp + 1].y;
    const dxp = tx - x;
    const dyp = ty - y;
    const d = Math.hypot(dxp, dyp);
    if (d < 2) {
      wp++;
      stuck = 0;
      continue;
    }
    const take = Math.min(stepLen, d);
    const mv = blocked(walls, x + (dxp / d) * take, y, COLLIDER) ? x : x + (dxp / d) * take;
    const my = blocked(walls, mv, y + (dyp / d) * take, COLLIDER) ? y : y + (dyp / d) * take;
    if (mv === x && my === y) {
      if (++stuck > 8) {
        wp++;
        stuck = 0;
        continue;
      }
      break;
    }
    x = mv;
    y = my;
    stepLen -= take;
    stuck = 0;
    lastDir = dxp > 0 ? "right" : dxp < 0 ? "left" : lastDir;
  }
  const done = wp >= pts.length - 1;
  return { x, y, wp, stuck, done, dir: lastDir };
}
