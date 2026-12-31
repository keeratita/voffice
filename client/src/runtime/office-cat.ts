// Runtime overlay for the animated North Commons sleeping cat.
//
// The cushion, body and food bowl stay baked into the composed stack map; here
// each placed `sleeping_cat` fixture gets one sparse hard-alpha CanvasTexture
// rendering her moving tail (gentle sleepy loop) and a click-triggered yawn
// sequence. Uses a manual clock and honours prefers-reduced-motion (idle holds
// frame 0; click shows a static yawn pose).

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import {
  CAT_ANIM_FRAME,
  CAT_IDLE_FRAME_COUNT,
  CAT_IDLE_FRAME_MS,
  CAT_YAWN_FRAME_COUNT,
  CAT_YAWN_FRAME_MS,
  buildCatFrames,
  catStateForTime,
  toRgbaBytes,
  type CatFrameSet,
  type LayoutFixtures,
  type PixelBuffer,
} from "../map/stack";

export interface CatAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly hitRect: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

/** Stable world placements and click bounds derived from layout fixtures. */
export function catAnchors(fixtures: LayoutFixtures): CatAnchor[] {
  return fixtures.props
    .filter((p) => p.surface === "ground" && p.object === "sleeping_cat")
    .map((p) => ({
      id: p.id,
      x: p.x,
      y: p.y,
      // Expand upward to cover the perked ears and waving tail tip.
      hitRect: {
        x: p.rect.x - 2,
        y: p.rect.y - 8,
        w: p.rect.w + 4,
        h: p.rect.h + 10,
      },
    }));
}

export interface CatSpriteState {
  id: string;
  mode: "idle" | "yawn";
  frame: number;
  drawnFrames: number;
}

export interface CatLayerState {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  idleFrameCount: number;
  idleFrameMs: number;
  yawnFrameCount: number;
  yawnFrameMs: number;
  cats: CatSpriteState[];
}

interface CatSprite {
  anchor: CatAnchor;
  image: CanvasSprite;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  idleStartMs: number;
  yawnStartMs: number | null;
  lastKey: string;
  lastMode: "idle" | "yawn";
  lastFrame: number;
  drawnFrames: number;
}

export class OfficeCatLayer {
  private readonly frames: CatFrameSet;
  private readonly rgbaIdle: Uint8ClampedArray[];
  private readonly rgbaYawn: Uint8ClampedArray[];
  private readonly sprites: CatSprite[] = [];
  private readonly byId = new Map<string, CatSprite>();
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    anchors: readonly CatAnchor[]
  ) {
    this.frames = buildCatFrames();
    this.rgbaIdle = this.frames.idle.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    this.rgbaYawn = this.frames.yawn.map((buf) => new Uint8ClampedArray(toRgbaBytes(buf)));
    const startMs = host.now();
    for (const [idx, anchor] of anchors.entries()) {
      // Gently stagger multiple cats if more are placed later.
      const sprite = this.createSprite(anchor, startMs - idx * 540);
      this.sprites.push(sprite);
      this.byId.set(anchor.id, sprite);
      this.applyFrame(sprite, "idle", 0);
    }
  }

  private createSprite(anchor: CatAnchor, idleStartMs: number): CatSprite {
    const canvas = document.createElement("canvas");
    canvas.width = CAT_ANIM_FRAME.w;
    canvas.height = CAT_ANIM_FRAME.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.catCanvasContext);
    const imageData = ctx.createImageData(CAT_ANIM_FRAME.w, CAT_ANIM_FRAME.h);
    const image = this.host.createSprite({
      canvas,
      x: anchor.x - CAT_ANIM_FRAME.anchorX,
      y: anchor.y - CAT_ANIM_FRAME.anchorY,
      depth: 1000 + Math.round(anchor.y),
    });
    return {
      anchor,
      image,
      ctx,
      imageData,
      idleStartMs,
      yawnStartMs: null,
      lastKey: "",
      lastMode: "idle",
      lastFrame: -1,
      drawnFrames: 0,
    };
  }

  private applyFrame(sprite: CatSprite, mode: "idle" | "yawn", frame: number): void {
    const key = `${mode}:${frame}`;
    if (sprite.lastKey === key) return;
    const rgba = mode === "yawn" ? this.rgbaYawn[frame]! : this.rgbaIdle[frame]!;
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

  /** Hit-test against each cat's cushion/body plus tail/ear animation bounds. */
  catAtPoint(wx: number, wy: number): CatAnchor | null {
    if (this.overview) return null;
    for (const sprite of this.sprites) {
      const r = sprite.anchor.hitRect;
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        return sprite.anchor;
      }
    }
    return null;
  }

  /** Trigger (or replay) a yawn animation for the named cat fixture. */
  triggerYawn(propId: string, nowMs: number, reducedMotion: boolean): boolean {
    const sprite = this.byId.get(propId);
    if (!sprite) return false;
    sprite.yawnStartMs = nowMs;
    const next = catStateForTime(nowMs, sprite.idleStartMs, sprite.yawnStartMs, reducedMotion);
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
      const next = catStateForTime(
        nowMs,
        sprite.idleStartMs,
        sprite.yawnStartMs,
        reducedMotion
      );
      if (next.yawnDone) sprite.yawnStartMs = null;
      if (!overview) this.applyFrame(sprite, next.mode, next.frame);
    }
  }

  state(): CatLayerState {
    return {
      count: this.sprites.length,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      idleFrameCount: CAT_IDLE_FRAME_COUNT,
      idleFrameMs: CAT_IDLE_FRAME_MS,
      yawnFrameCount: CAT_YAWN_FRAME_COUNT,
      yawnFrameMs: CAT_YAWN_FRAME_MS,
      cats: this.sprites.map((s) => ({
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
    this.rgbaYawn.length = 0;
    this.frames.idle.length = 0;
    this.frames.yawn.length = 0;
  }
}

export type { PixelBuffer };
