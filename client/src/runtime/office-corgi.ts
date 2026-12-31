// Runtime overlay for the animated west-lounge spawn Corgi.
//
// Follows the same manual-clock CanvasSprite overlay pattern as
// OfficeCatLayer / OfficeFountainLayer (hidden in overview mode, honours
// prefers-reduced-motion, disposed on scene teardown).
// Sits clear inside the sand rug beside office_spawn (440, 1605), smiling in
// idle and turning around to shake his butt when clicked.

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import {
  CORGI_ANIM_FRAME,
  CORGI_IDLE_FRAME_COUNT,
  CORGI_IDLE_FRAME_MS,
  CORGI_SHAKE_FRAME_COUNT,
  CORGI_SHAKE_FRAME_MS,
  SPAWN_CORGI_PLACEMENT,
  buildCorgiFrames,
  corgiStateForTime,
  toRgbaBytes,
  type CorgiFrameSet,
  type PixelBuffer,
} from "../map/stack";

export interface CorgiAnchor {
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

/** Stable spawn-lounge placement and click bounds for the Corgi companion. */
export function corgiAnchors(fixtures?: LayoutFixtures): CorgiAnchor[] {
  // Legacy v2 fixtures carry no actors array: keep the authored companion.
  const placements =
    fixtures && Array.isArray(fixtures.actors)
      ? fixtures.actors
          .filter((a) => a.actorKind === "corgi" || a.object === "spawn_corgi")
          .map((a) => ({ id: a.id, name: a.name, x: a.x, y: a.y }))
      : [SPAWN_CORGI_PLACEMENT];
  return placements.map(({ id, name, x, y }) => ({
    id,
    name,
    x,
    y,
    hitRect: { x: x - 11, y: y - 22, w: 22, h: 24 },
  }));
}

export interface CorgiSpriteState {
  id: string;
  mode: "idle" | "shake";
  frame: number;
  drawnFrames: number;
}

export interface CorgiLayerState {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  idleFrameCount: number;
  idleFrameMs: number;
  shakeFrameCount: number;
  shakeFrameMs: number;
  corgis: CorgiSpriteState[];
}

interface CorgiSprite {
  anchor: CorgiAnchor;
  image: CanvasSprite;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  idleStartMs: number;
  shakeStartMs: number | null;
  lastKey: string;
  lastMode: "idle" | "shake";
  lastFrame: number;
  drawnFrames: number;
}

export class OfficeCorgiLayer {
  private readonly frames: CorgiFrameSet;
  private readonly rgbaIdle: Uint8ClampedArray[];
  private readonly rgbaShake: Uint8ClampedArray[];
  private readonly sprites: CorgiSprite[] = [];
  private readonly byId = new Map<string, CorgiSprite>();
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    anchors: readonly CorgiAnchor[] = corgiAnchors()
  ) {
    this.frames = buildCorgiFrames();
    this.rgbaIdle = this.frames.idle.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    this.rgbaShake = this.frames.shake.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    const startMs = host.now();
    for (const anchor of anchors) {
      const sprite = this.createSprite(anchor, startMs);
      this.sprites.push(sprite);
      this.byId.set(anchor.id, sprite);
      this.applyFrame(sprite, "idle", 0);
    }
  }

  private createSprite(anchor: CorgiAnchor, idleStartMs: number): CorgiSprite {
    const canvas = document.createElement("canvas");
    canvas.width = CORGI_ANIM_FRAME.w;
    canvas.height = CORGI_ANIM_FRAME.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.corgiCanvasContext);
    const imageData = ctx.createImageData(CORGI_ANIM_FRAME.w, CORGI_ANIM_FRAME.h);
    const image = this.host.createSprite({
      canvas,
      x: anchor.x - CORGI_ANIM_FRAME.anchorX,
      y: anchor.y - CORGI_ANIM_FRAME.anchorY,
      depth: 1000 + Math.round(anchor.y),
    });
    return {
      anchor,
      image,
      ctx,
      imageData,
      idleStartMs,
      shakeStartMs: null,
      lastKey: "",
      lastMode: "idle",
      lastFrame: -1,
      drawnFrames: 0,
    };
  }

  private applyFrame(sprite: CorgiSprite, mode: "idle" | "shake", frame: number): void {
    const key = `${mode}:${frame}`;
    if (sprite.lastKey === key) return;
    const rgba = mode === "shake" ? this.rgbaShake[frame]! : this.rgbaIdle[frame]!;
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

  /** Hit-test against the Corgi's sitting/shaking body bounds. */
  corgiAtPoint(wx: number, wy: number): CorgiAnchor | null {
    if (this.overview) return null;
    for (const sprite of this.sprites) {
      const r = sprite.anchor.hitRect;
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        return sprite.anchor;
      }
    }
    return null;
  }

  /** Trigger (or replay) the turn-around butt-shake animation. */
  triggerShake(id: string, nowMs: number, reducedMotion: boolean): boolean {
    const sprite = this.byId.get(id);
    if (!sprite) return false;
    sprite.shakeStartMs = nowMs;
    const next = corgiStateForTime(nowMs, sprite.idleStartMs, sprite.shakeStartMs, reducedMotion);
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
      const next = corgiStateForTime(
        nowMs,
        sprite.idleStartMs,
        sprite.shakeStartMs,
        reducedMotion
      );
      if (next.shakeDone) sprite.shakeStartMs = null;
      if (!overview) this.applyFrame(sprite, next.mode, next.frame);
    }
  }

  state(): CorgiLayerState {
    return {
      count: this.sprites.length,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      idleFrameCount: CORGI_IDLE_FRAME_COUNT,
      idleFrameMs: CORGI_IDLE_FRAME_MS,
      shakeFrameCount: CORGI_SHAKE_FRAME_COUNT,
      shakeFrameMs: CORGI_SHAKE_FRAME_MS,
      corgis: this.sprites.map((s) => ({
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
    this.rgbaShake.length = 0;
    this.frames.idle.length = 0;
    this.frames.shake.length = 0;
  }
}

export type { PixelBuffer };
