// Runtime overlay for the animated Siberian Husky beside the first bench in
// front of the Large 1 meeting room.
//
// Follows the same manual-clock CanvasSprite pattern as OfficeCatLayer /
// OfficeCorgiLayer / OfficeFountainLayer (hidden in overview mode, honours
// prefers-reduced-motion, disposed on teardown).
// He sits beside garden_bench_north_1 with his plume tail wagging, and clicking
// him plays a purely visual howl animation (no audio).

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import {
  BENCH_HUSKY_PLACEMENT,
  HUSKY_ANIM_FRAME,
  HUSKY_IDLE_FRAME_COUNT,
  HUSKY_IDLE_FRAME_MS,
  HUSKY_HOWL_FRAME_COUNT,
  HUSKY_HOWL_FRAME_MS,
  buildHuskyFrames,
  huskyStateForTime,
  toRgbaBytes,
  type HuskyFrameSet,
  type PixelBuffer,
} from "../map/stack";

export interface HuskyAnchor {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly hitRect: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

/** Stable bench-side placement and click bounds for the Husky companion. */
export function huskyAnchors(fixtures?: LayoutFixtures): HuskyAnchor[] {
  // Legacy v2 fixtures carry no actors array: keep the authored companion.
  const placements =
    fixtures && Array.isArray(fixtures.actors)
      ? fixtures.actors
          .filter((a) => a.actorKind === "husky" || a.object === "bench_husky")
          .map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }))
      : [BENCH_HUSKY_PLACEMENT];
  return placements.map(({ id, name, x, y }) => ({
    id,
    name,
    x,
    y,
    // Covers the sitting body, wagging tail and raised howling snout/puffs.
    hitRect: { x: x - 17, y: y - 44, w: 42, h: 48 },
  }));
}

export interface HuskySpriteState {
  id: string;
  mode: "idle" | "howl";
  frame: number;
  drawnFrames: number;
}

export interface HuskyLayerState {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  idleFrameCount: number;
  idleFrameMs: number;
  howlFrameCount: number;
  howlFrameMs: number;
  huskies: HuskySpriteState[];
}

interface HuskySprite {
  anchor: HuskyAnchor;
  image: CanvasSprite;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  idleStartMs: number;
  howlStartMs: number | null;
  lastKey: string;
  lastMode: "idle" | "howl";
  lastFrame: number;
  drawnFrames: number;
}

export class OfficeHuskyLayer {
  private readonly frames: HuskyFrameSet;
  private readonly rgbaIdle: Uint8ClampedArray[];
  private readonly rgbaHowl: Uint8ClampedArray[];
  private readonly sprites: HuskySprite[] = [];
  private readonly byId = new Map<string, HuskySprite>();
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    anchors: readonly HuskyAnchor[] = huskyAnchors()
  ) {
    this.frames = buildHuskyFrames();
    this.rgbaIdle = this.frames.idle.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    this.rgbaHowl = this.frames.howl.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    const startMs = host.now();
    for (const anchor of anchors) {
      const sprite = this.createSprite(anchor, startMs);
      this.sprites.push(sprite);
      this.byId.set(anchor.id, sprite);
      this.applyFrame(sprite, "idle", 0);
    }
  }

  private createSprite(anchor: HuskyAnchor, idleStartMs: number): HuskySprite {
    const canvas = document.createElement("canvas");
    canvas.width = HUSKY_ANIM_FRAME.w;
    canvas.height = HUSKY_ANIM_FRAME.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.huskyCanvasContext);
    const imageData = ctx.createImageData(HUSKY_ANIM_FRAME.w, HUSKY_ANIM_FRAME.h);
    const image = this.host.createSprite({
      canvas,
      x: anchor.x - HUSKY_ANIM_FRAME.anchorX,
      y: anchor.y - HUSKY_ANIM_FRAME.anchorY,
      depth: 1000 + Math.round(anchor.y),
    });
    return {
      anchor,
      image,
      ctx,
      imageData,
      idleStartMs,
      howlStartMs: null,
      lastKey: "",
      lastMode: "idle",
      lastFrame: -1,
      drawnFrames: 0,
    };
  }

  private applyFrame(sprite: HuskySprite, mode: "idle" | "howl", frame: number): void {
    const key = `${mode}:${frame}`;
    if (sprite.lastKey === key) return;
    const rgba = mode === "howl" ? this.rgbaHowl[frame]! : this.rgbaIdle[frame]!;
    sprite.imageData.data.set(rgba);
    sprite.ctx.putImageData(sprite.imageData, 0, 0);
    sprite.lastKey = key;
    sprite.lastMode = mode;
    sprite.lastFrame = frame;
    sprite.drawnFrames++;
  }

  private syncVisibility(): void {
    const visible = !this.overview;
    for (const sprite of this.sprites) {
      if (sprite.image.visible !== visible) sprite.image.setVisible(visible);
    }
  }

  /** Hit-test against the seated husky's body, ears and plume tail. */
  huskyAtPoint(wx: number, wy: number): HuskyAnchor | null {
    if (this.overview) return null;
    for (const sprite of this.sprites) {
      const r = sprite.anchor.hitRect;
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        return sprite.anchor;
      }
    }
    return null;
  }

  /** Trigger (or replay) the visual howl animation. */
  triggerHowl(id: string, nowMs: number, reducedMotion: boolean): boolean {
    const sprite = this.byId.get(id);
    if (!sprite) return false;
    sprite.howlStartMs = nowMs;
    const next = huskyStateForTime(nowMs, sprite.idleStartMs, sprite.howlStartMs, reducedMotion);
    if (!this.overview) this.applyFrame(sprite, next.mode, next.frame);
    return true;
  }

  setOverview(overview: boolean): void {
    if (this.overview === overview) return;
    this.overview = overview;
    this.syncVisibility();
  }

  step(nowMs: number, overview: boolean, reducedMotion: boolean): void {
    this.setOverview(overview);
    this.reducedMotion = reducedMotion;
    this.animating = !reducedMotion && !overview;
    for (const sprite of this.sprites) {
      const next = huskyStateForTime(
        nowMs,
        sprite.idleStartMs,
        sprite.howlStartMs,
        reducedMotion
      );
      if (next.howlDone) sprite.howlStartMs = null;
      if (!overview) this.applyFrame(sprite, next.mode, next.frame);
    }
  }

  state(): HuskyLayerState {
    return {
      count: this.sprites.length,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      idleFrameCount: HUSKY_IDLE_FRAME_COUNT,
      idleFrameMs: HUSKY_IDLE_FRAME_MS,
      howlFrameCount: HUSKY_HOWL_FRAME_COUNT,
      howlFrameMs: HUSKY_HOWL_FRAME_MS,
      huskies: this.sprites.map((s) => ({
        id: s.anchor.id,
        mode: s.lastMode,
        frame: s.lastFrame,
        drawnFrames: s.drawnFrames,
      })),
    };
  }

  /** Destroy images and release canvas buffers on scene teardown. */
  destroy(): void {
    for (const sprite of this.sprites) {
      sprite.image.destroy();
    }
    this.sprites.length = 0;
    this.byId.clear();
    this.rgbaIdle.length = 0;
    this.rgbaHowl.length = 0;
    this.frames.idle.length = 0;
    this.frames.howl.length = 0;
  }
}

export type { PixelBuffer };
