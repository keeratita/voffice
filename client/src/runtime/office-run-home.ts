// Framework-free run-home jog planner and warp fallback controller.

import { CHARACTER_WARP_TIMEOUT_MS } from "../map/stack/characterController";
import { homeSpot, planRunHome, stepRunHome, type RunHomePlan } from "../runhome";
import type { Room, Wall } from "../map/types";
import type { Nav } from "../nav";
import type { WireFacing } from "./office-scene-types";

export type RunHomeStepOutcome =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "warp"; x: number; y: number; dir: WireFacing }
  | {
      kind: "move";
      x: number;
      y: number;
      dx: number;
      dy: number;
      dir: WireFacing;
      distancePx: number;
    }
  | { kind: "done"; x: number; y: number; dir: WireFacing };

export class RunHomeController {
  private active = false;
  private plan: RunHomePlan | null = null;
  private target: { x: number; y: number } | null = null;
  private wp = 0;
  private stuck = 0;
  private elapsedMs = 0;

  get isRunning(): boolean {
    return this.active;
  }

  targetForRoom(walls: Wall[], room: Room): { x: number; y: number } {
    return homeSpot(walls, room);
  }

  start(
    nav: Nav,
    walls: Wall[],
    fromX: number,
    fromY: number,
    toX: number,
    toY: number
  ): boolean {
    if (this.active) return false;
    this.active = true;
    this.plan = planRunHome(nav, walls, fromX, fromY, toX, toY);
    this.target = { x: toX, y: toY };
    this.wp = 0;
    this.stuck = 0;
    this.elapsedMs = 0;
    return true;
  }

  cancel(): boolean {
    if (!this.active) return false;
    this.clear();
    return true;
  }

  private clear(): void {
    this.active = false;
    this.plan = null;
    this.target = null;
    this.wp = 0;
    this.stuck = 0;
    this.elapsedMs = 0;
  }

  step(
    walls: Wall[],
    meX: number,
    meY: number,
    meFacing: WireFacing,
    dt: number
  ): RunHomeStepOutcome {
    if (!this.active) return { kind: "idle" };
    this.elapsedMs += dt * 1000;
    const plan = this.plan;
    if (!plan) {
      if (this.elapsedMs >= CHARACTER_WARP_TIMEOUT_MS) {
        return this.finishWarp(meX);
      }
      return { kind: "waiting" };
    }
    const r = stepRunHome(walls, plan, meX, meY, this.wp, this.stuck, dt);
    if (!r.done && this.elapsedMs >= CHARACTER_WARP_TIMEOUT_MS) {
      return this.finishWarp(meX);
    }
    this.wp = r.wp;
    this.stuck = r.stuck;
    const dir: WireFacing = r.dir ?? meFacing;
    if (r.done) {
      this.clear();
      return { kind: "done", x: r.x, y: r.y, dir };
    }
    const dx = r.x - meX;
    const dy = r.y - meY;
    return { kind: "move", x: r.x, y: r.y, dx, dy, dir, distancePx: Math.hypot(dx, dy) };
  }

  private finishWarp(meX: number): RunHomeStepOutcome {
    const target = this.target;
    this.clear();
    if (!target) return { kind: "idle" };
    return { kind: "warp", x: target.x, y: target.y, dir: target.x >= meX ? "right" : "left" };
  }
}
