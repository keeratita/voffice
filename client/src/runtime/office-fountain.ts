// Runtime overlay for the animated South Street fountain.
//
// The stone body is baked into the composed stack map; here each placed
// `fountain` fixture gets one hard-alpha CanvasTexture displaying a single
// hand-drawn water frame. A manual frame stepper cycles the 12-frame loop and
// freezes frame 0 under prefers-reduced-motion, keeping ambient motion inside
// the project's Canvas-only + reduced-motion contract. The overlay is a pure
// visual layer: no collision, nav or picking logic depends on it.

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import {
  FOUNTAIN_WATER_FRAME,
  FOUNTAIN_WATER_FRAME_COUNT,
  FOUNTAIN_WATER_FRAME_MS,
  buildFountainWaterFrames,
  fountainFrameForTime,
  toRgbaBytes,
  type LayoutFixtures,
  type PixelBuffer,
} from "../map/stack";

export interface FountainAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

/** Stable world placements derived from the shared layout fixtures. */
export function fountainAnchors(fixtures: LayoutFixtures): FountainAnchor[] {
  return fixtures.props
    .filter((p) => p.surface === "ground" && p.object === "fountain")
    .map((p) => ({ id: p.id, x: p.x, y: p.y }));
}

export interface FountainLayerState {
  count: number;
  frame: number;
  frameCount: number;
  frameMs: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  drawnFrames: number;
}

interface FountainSprite {
  id: string;
  image: CanvasSprite;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
}

export class OfficeFountainLayer {
  private readonly rgbaFrames: Uint8Array[];
  private readonly sprites: FountainSprite[] = [];
  private readonly startMs: number;
  private lastFrame = -1;
  private drawnFrames = 0;
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    anchors: readonly FountainAnchor[]
  ) {
    this.rgbaFrames = buildFountainWaterFrames().map((buf: PixelBuffer) => toRgbaBytes(buf));
    this.startMs = host.now();
    for (const anchor of anchors) {
      this.sprites.push(this.createSprite(anchor));
    }
    this.applyFrame(0);
  }

  private createSprite(anchor: FountainAnchor): FountainSprite {
    const canvas = document.createElement("canvas");
    canvas.width = FOUNTAIN_WATER_FRAME.w;
    canvas.height = FOUNTAIN_WATER_FRAME.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.fountainCanvasContext);
    const imageData = ctx.createImageData(FOUNTAIN_WATER_FRAME.w, FOUNTAIN_WATER_FRAME.h);
    const image = this.host.createSprite({
      canvas,
      x: anchor.x - FOUNTAIN_WATER_FRAME.anchorX,
      y: anchor.y - FOUNTAIN_WATER_FRAME.anchorY,
      depth: 1000 + Math.round(anchor.y),
    });
    return { id: anchor.id, image, ctx, imageData };
  }

  private applyFrame(frame: number): void {
    const rgba = this.rgbaFrames[frame]!;
    for (const sprite of this.sprites) {
      sprite.imageData.data.set(rgba);
      sprite.ctx.putImageData(sprite.imageData, 0, 0);
    }
    this.lastFrame = frame;
    this.drawnFrames++;
  }

  private syncVisibility(): void {
    const visible = !this.overview;
    for (const sprite of this.sprites) {
      if (sprite.image.visible !== visible) sprite.image.setVisible(visible);
    }
  }

  /** Immediate hide/show used by overview transitions (called from fit/zoom). */
  setOverview(overview: boolean): void {
    if (this.overview === overview) return;
    this.overview = overview;
    this.syncVisibility();
  }

  /**
   * Advance the manual frame clock. Reduced motion freezes on frame 0; leaving
   * the overview catches up to the current loop phase; no texture upload
   * happens unless the integer frame changed or a mode toggled.
   */
  step(nowMs: number, overview: boolean, reducedMotion: boolean): void {
    this.setOverview(overview);
    if (this.reducedMotion !== reducedMotion) this.reducedMotion = reducedMotion;
    this.animating = !reducedMotion && !overview;
    const target = fountainFrameForTime(nowMs, this.startMs, reducedMotion);
    if (!overview && target !== this.lastFrame) this.applyFrame(target);
  }

  state(): FountainLayerState {
    return {
      count: this.sprites.length,
      frame: this.lastFrame,
      frameCount: FOUNTAIN_WATER_FRAME_COUNT,
      frameMs: FOUNTAIN_WATER_FRAME_MS,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      drawnFrames: this.drawnFrames,
    };
  }

  /** Destroy images and release canvas buffers on scene teardown. */
  destroy(): void {
    for (const sprite of this.sprites) {
      sprite.image.destroy();
    }
    this.sprites.length = 0;
    this.rgbaFrames.length = 0;
  }
}
