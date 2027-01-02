// Framework-free local walktest session for the Map Editor: runs a local
// CharacterController and Nav grid over the latest compiled map without any
// WebSocket connection.

import { deriveCollision, innerBounds } from "../map";
import {
  buildSeatRegistry,
  CharacterController,
  type CharacterControllerContext,
  type LayoutFixtures,
  type SeatRegistry,
} from "../map/stack";
import type { MapDoc } from "../map/types";
import { Nav } from "../nav";
import { EDITOR_ERRORS, EDITOR_STATUS } from "./editor-messages";
import type { MapPoint } from "./shell-types";

export interface WalktestCallbacks {
  onStatus(label: string): void;
  onActiveChange(active: boolean): void;
  onFrame(): void;
}

export class WalktestSession {
  private controller: CharacterController | null = null;
  private seats: SeatRegistry | null = null;
  private raf: number | null = null;
  private last = 0;
  private frame = 0;
  private active = false;
  private label = "";
  private readonly keys = new Set<string>();

  constructor(private readonly callbacks: WalktestCallbacks) {}

  get isActive(): boolean {
    return this.active;
  }

  get currentController(): CharacterController | null {
    return this.controller;
  }

  debugState(): { x: number; y: number; seated: string | null; moving: boolean } | null {
    const c = this.controller;
    return c
      ? {
          x: Math.round(c.x * 10) / 10,
          y: Math.round(c.y * 10) / 10,
          seated: c.seated?.id ?? null,
          moving: c.moving,
        }
      : null;
  }

  start(doc: MapDoc, fixtures: LayoutFixtures): { ok: true } | { ok: false; error: string } {
    let controller: CharacterController;
    let seats: SeatRegistry;
    try {
      const walls = deriveCollision(doc);
      const bounds = innerBounds(doc);
      const nav = new Nav(walls, doc.size.w, doc.size.h);
      seats = buildSeatRegistry(fixtures);
      const ctx: CharacterControllerContext = {
        walls,
        nav,
        seats,
        mapWidth: doc.size.w,
        mapHeight: doc.size.h,
        minX: bounds.minX,
        maxX: bounds.maxX,
        minY: bounds.minY,
        maxY: bounds.maxY,
      };
      const spawn = fixtures.spawn ?? { x: doc.size.w / 2, y: doc.size.h / 2 };
      controller = new CharacterController(ctx, { x: spawn.x, y: spawn.y });
    } catch (err) {
      return {
        ok: false,
        error: EDITOR_ERRORS.walktestFailed(err instanceof Error ? err.message : String(err)),
      };
    }
    this.controller = controller;
    this.seats = seats;
    this.keys.clear();
    this.label = "";
    this.active = true;
    this.callbacks.onStatus(EDITOR_STATUS.walktestControls);
    this.callbacks.onActiveChange(true);
    this.last = performance.now();
    this.raf = requestAnimationFrame((now) => this.tick(now));
    this.callbacks.onFrame();
    return { ok: true };
  }

  stopLoop(): void {
    if (this.raf !== null) cancelAnimationFrame(this.raf);
    this.raf = null;
    this.controller = null;
    this.seats = null;
    this.keys.clear();
  }

  stop(): void {
    this.stopLoop();
    this.active = false;
    this.callbacks.onActiveChange(false);
    this.callbacks.onStatus(EDITOR_STATUS.walktestOff);
    this.callbacks.onFrame();
  }

  keyDown(key: string): boolean {
    if (
      ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(key)
    ) {
      this.keys.add(key);
      return key.startsWith("arrow");
    }
    return false;
  }

  keyUp(key: string): void {
    this.keys.delete(key);
  }

  click(p: MapPoint): void {
    const ctrl = this.controller;
    if (!ctrl) return;
    const seat = this.seats?.atPoint(p.x, p.y, 1);
    if (seat && ctrl.clickSeat(seat)) {
      this.setLabel(EDITOR_STATUS.walkingToSeat(seat.id));
    } else if (ctrl.clickFloor(p.x, p.y)) {
      this.setLabel(EDITOR_STATUS.walking);
    }
  }

  clickSeat(seatId: string): boolean {
    const seat = this.seats?.byId.get(seatId);
    if (!seat || !this.controller) return false;
    const ok = this.controller.clickSeat(seat);
    if (ok) this.callbacks.onStatus(EDITOR_STATUS.walkingToSeat(seat.id));
    return ok;
  }

  private setLabel(next: string): void {
    this.label = next;
    this.callbacks.onStatus(next);
  }

  private tick(now: number): void {
    if (!this.active || !this.controller) return;
    const ctrl = this.controller;
    const dt = Math.max(0, Math.min(50, now - this.last));
    this.last = now;
    let dx = 0;
    let dy = 0;
    if (this.keys.has("a") || this.keys.has("arrowleft")) dx -= 1;
    if (this.keys.has("d") || this.keys.has("arrowright")) dx += 1;
    if (this.keys.has("w") || this.keys.has("arrowup")) dy -= 1;
    if (this.keys.has("s") || this.keys.has("arrowdown")) dy += 1;
    const res = ctrl.step(dt, { dx, dy, run: this.keys.has("shift") }, { allowAutoSit: true });
    const nextLabel = res.seated
      ? EDITOR_STATUS.seatedAt(res.seated.id)
      : res.moving || ctrl.moving
        ? EDITOR_STATUS.walking
        : ctrl.getTarget()
          ? EDITOR_STATUS.walkingToTarget
          : EDITOR_STATUS.standingControls;
    if (nextLabel !== this.label) this.setLabel(nextLabel);
    this.frame++;
    if (this.frame % 3 === 0) this.callbacks.onFrame();
    if (this.active) this.raf = requestAnimationFrame((t) => this.tick(t));
  }
}
