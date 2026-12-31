// Runtime overlay for the two Espresso Bar barista NPCs (one boy, one girl).
//
// Follows the same manual-clock CanvasSprite pattern as OfficeAnimals /
// OfficeDoorLayer (hidden in overview mode, honours prefers-reduced-motion,
// disposed on teardown), while using the exact
// CharacterCompositor + per-pixel prop/wall depth occlusion of OfficeScene so
// the counter and tabletop props cleanly occlude their lower bodies and player
// Characters walking south of the bar draw cleanly in front of them.

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import type { CharacterPack } from "../map/character/characterPack";
import {
  BARISTA_FRAME,
  BARISTA_GREET_FRAME_COUNT,
  BARISTA_GREET_FRAME_MS,
  BARISTA_IDLE_FRAME_COUNT,
  BARISTA_IDLE_FRAME_MS,
  ESPRESSO_BARISTAS,
  MutableCharacterRenderSpec,
  baristaStateForTime,
  buildBaristaFrames,
  wallFaceDepthForMapPixel,
  type BaristaFrameSet,
  type BaristaMode,
  type CameraDepthFn,
  type CharacterCompositor,
  type EspressoBaristaSpec,
  type PixelBuffer,
  type WallOcclusionMap,
} from "../map/stack";

export interface BaristaDepthContext {
  readonly mapW: number;
  readonly mapH: number;
  readonly propZ: Float32Array;
  readonly propRevision: number;
  readonly wallOcclusion: WallOcclusionMap;
  readonly cameraDepth: CameraDepthFn;
}

export interface BaristaNpcState {
  id: string;
  name: string;
  gender: "masc" | "fem";
  x: number;
  y: number;
  mode: BaristaMode;
  frame: number;
  drawnFrames: number;
}

export interface BaristaLayerState {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  idleFrameCount: number;
  idleFrameMs: number;
  greetFrameCount: number;
  greetFrameMs: number;
  baristas: BaristaNpcState[];
}

export interface BaristaHit {
  readonly id: string;
  readonly name: string;
  readonly greetCue: string;
  readonly depth: number;
}

interface BaristaSprite {
  readonly spec: EspressoBaristaSpec;
  readonly frames: BaristaFrameSet;
  readonly renderSpec: MutableCharacterRenderSpec;
  readonly imgLeft: number;
  readonly imgTop: number;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly imageData: ImageData;
  readonly scratch: Uint32Array;
  readonly image: CanvasSprite;
  idleStartMs: number;
  greetStartMs: number | null;
  lastKey: string;
  lastPropRevision: number;
  lastMode: BaristaMode;
  lastFrame: number;
  drawnFrames: number;
}

export class OfficeBaristaLayer {
  private readonly pack: CharacterPack;
  private readonly sprites: BaristaSprite[] = [];
  private readonly byId = new Map<string, BaristaSprite>();
  private readonly wallRowCache = new Map<number, number>();
  private lastPropRevision = -1;
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    compositor: CharacterCompositor,
    depthCtx: BaristaDepthContext,
    specs: readonly EspressoBaristaSpec[] = ESPRESSO_BARISTAS
  ) {
    this.pack = compositor.pack;
    const startMs = host.now();
    for (const spec of specs) {
      const sprite = this.createSprite(spec, compositor, depthCtx, startMs);
      this.sprites.push(sprite);
      this.byId.set(spec.id, sprite);
      this.paint(sprite, "idle", 0, depthCtx);
    }
  }

  private createSprite(
    spec: EspressoBaristaSpec,
    compositor: CharacterCompositor,
    depthCtx: BaristaDepthContext,
    startMs: number
  ): BaristaSprite {
    const frames = buildBaristaFrames(compositor, spec);
    const renderSpec = new MutableCharacterRenderSpec().update(
      {
        x: spec.x,
        y: spec.y,
        dir: "S",
        moving: false,
        walkPhase: 0,
        seated: null,
        glideT: null,
      },
      this.pack,
      depthCtx.cameraDepth,
      depthCtx.mapH
    );
    const imgLeft = renderSpec.left - BARISTA_FRAME.padLeft;
    const imgTop = renderSpec.top - BARISTA_FRAME.padTop;

    const canvas = document.createElement("canvas");
    canvas.width = BARISTA_FRAME.w;
    canvas.height = BARISTA_FRAME.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.baristaCanvasContext);
    const imageData = ctx.createImageData(BARISTA_FRAME.w, BARISTA_FRAME.h);
    const image = this.host.createSprite({
      canvas,
      x: imgLeft,
      y: imgTop,
      depth: 1000 + Math.round(spec.y),
    });

    return {
      spec,
      frames,
      renderSpec,
      imgLeft,
      imgTop,
      canvas,
      ctx,
      imageData,
      scratch: new Uint32Array(BARISTA_FRAME.w * BARISTA_FRAME.h),
      image,
      idleStartMs: startMs - spec.idleOffsetMs,
      greetStartMs: null,
      lastKey: "",
      lastPropRevision: -1,
      lastMode: "idle",
      lastFrame: -1,
      drawnFrames: 0,
    };
  }

  private bufferFor(sprite: BaristaSprite, mode: BaristaMode, frame: number): PixelBuffer {
    return mode === "greet" ? sprite.frames.greet[frame]! : sprite.frames.idle[frame]!;
  }

  private wallDepthFor(faceId: number, mapY: number, depthCtx: BaristaDepthContext): number {
    const key = mapY * 256 + faceId;
    let depth = this.wallRowCache.get(key);
    if (depth === undefined) {
      depth = wallFaceDepthForMapPixel(
        depthCtx.wallOcclusion.faces[faceId - 1]!,
        mapY,
        depthCtx.mapH,
        depthCtx.cameraDepth
      );
      this.wallRowCache.set(key, depth);
    }
    return depth;
  }

  private paint(
    sprite: BaristaSprite,
    mode: BaristaMode,
    frame: number,
    depthCtx: BaristaDepthContext
  ): void {
    const key = `${mode}:${frame}`;
    if (sprite.lastKey === key && sprite.lastPropRevision === depthCtx.propRevision) return;
    // Refresh ground depth in case the camera depth function changed on rebuild.
    sprite.renderSpec.update(
      {
        x: sprite.spec.x,
        y: sprite.spec.y,
        dir: "S",
        moving: false,
        walkPhase: 0,
        seated: null,
        glideT: null,
      },
      this.pack,
      depthCtx.cameraDepth,
      depthCtx.mapH
    );
    const cell = this.bufferFor(sprite, mode, frame);
    const fw = cell.width;
    const fh = cell.height;
    const out = sprite.scratch;
    out.fill(0);
    if (this.lastPropRevision !== depthCtx.propRevision) {
      this.wallRowCache.clear();
      this.lastPropRevision = depthCtx.propRevision;
    }
    const { mapW, mapH, propZ, wallOcclusion } = depthCtx;

    for (let r = 0; r < fh; r++) {
      const my = sprite.imgTop + r;
      if (my < 0 || my >= mapH) continue;
      const baseRow = Math.max(0, Math.min(this.pack.frameHeight - 1, r - BARISTA_FRAME.padTop));
      const d = sprite.renderSpec.depthAt(baseRow);
      const rowOff = r * fw;
      for (let c = 0; c < fw; c++) {
        const raw = cell.data[rowOff + c]! >>> 0;
        if ((raw >>> 24) === 0) continue;
        const mx = sprite.imgLeft + c;
        if (mx < 0 || mx >= mapW) continue;
        const idx = my * mapW + mx;
        const faceId = wallOcclusion.faceAt[idx]!;
        if (faceId !== 0 && d <= this.wallDepthFor(faceId, my, depthCtx)) continue;
        if (d > propZ[idx]!) {
          out[rowOff + c] = raw;
        }
      }
    }

    const data = sprite.imageData.data;
    for (let i = 0; i < out.length; i++) {
      const px = out[i]! >>> 0;
      const p = i * 4;
      data[p] = px & 255;
      data[p + 1] = (px >>> 8) & 255;
      data[p + 2] = (px >>> 16) & 255;
      data[p + 3] = (px >>> 24) & 255;
    }
    sprite.ctx.putImageData(sprite.imageData, 0, 0);
    sprite.lastKey = key;
    sprite.lastPropRevision = depthCtx.propRevision;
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

  setOverview(overview: boolean): void {
    if (this.overview === overview) return;
    this.overview = overview;
    this.syncVisibility();
  }

  step(
    nowMs: number,
    overview: boolean,
    reducedMotion: boolean,
    depthCtx: BaristaDepthContext
  ): void {
    this.setOverview(overview);
    this.reducedMotion = reducedMotion;
    this.animating = !reducedMotion && !overview;
    for (const sprite of this.sprites) {
      const next = baristaStateForTime(
        nowMs,
        sprite.idleStartMs,
        sprite.greetStartMs,
        reducedMotion
      );
      if (next.greetDone) sprite.greetStartMs = null;
      if (!overview) this.paint(sprite, next.mode, next.frame, depthCtx);
    }
  }

  /** Depth-tested hit against unoccluded opaque pixels of either barista. */
  pickAt(wx: number, wy: number, depthCtx: BaristaDepthContext): BaristaHit | null {
    if (this.overview) return null;
    const px = Math.floor(wx);
    const py = Math.floor(wy);
    if (px < 0 || py < 0 || px >= depthCtx.mapW || py >= depthCtx.mapH) return null;
    let best: BaristaHit | null = null;
    let bestDepth = -Infinity;
    for (const sprite of this.sprites) {
      const c = px - sprite.imgLeft;
      const r = py - sprite.imgTop;
      if (c < 0 || r < 0 || c >= BARISTA_FRAME.w || r >= BARISTA_FRAME.h) continue;
      // Check against the occluded texture buffer so counter/prop pixels never
      // masquerade as clickable barista hits.
      if ((sprite.scratch[r * BARISTA_FRAME.w + c]! >>> 24) === 0) continue;
      const baseRow = Math.max(0, Math.min(this.pack.frameHeight - 1, r - BARISTA_FRAME.padTop));
      const d = sprite.renderSpec.depthAt(baseRow);
      if (d > bestDepth) {
        bestDepth = d;
        best = {
          id: sprite.spec.id,
          name: sprite.spec.name,
          greetCue: sprite.spec.greetCue,
          depth: d,
        };
      }
    }
    return best;
  }

  /** Trigger (or replay) a barista's visual greeting wave + cue. */
  triggerGreet(
    id: string,
    nowMs: number,
    reducedMotion: boolean,
    depthCtx: BaristaDepthContext
  ): string | null {
    const sprite = this.byId.get(id);
    if (!sprite) return null;
    sprite.greetStartMs = nowMs;
    const next = baristaStateForTime(nowMs, sprite.idleStartMs, sprite.greetStartMs, reducedMotion);
    if (!this.overview) this.paint(sprite, next.mode, next.frame, depthCtx);
    return sprite.spec.greetCue;
  }

  syncHover(
    canvas: HTMLElement | null,
    seatHovered: boolean,
    wx: number,
    wy: number,
    depthCtx: BaristaDepthContext
  ): void {
    const hit = seatHovered ? null : this.pickAt(wx, wy, depthCtx);
    canvas?.classList.toggle("barista-hover", !!hit);
  }

  clearHover(canvas: HTMLElement | null): void {
    canvas?.classList.remove("barista-hover");
  }

  state(): BaristaLayerState {
    return {
      count: this.sprites.length,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      idleFrameCount: BARISTA_IDLE_FRAME_COUNT,
      idleFrameMs: BARISTA_IDLE_FRAME_MS,
      greetFrameCount: BARISTA_GREET_FRAME_COUNT,
      greetFrameMs: BARISTA_GREET_FRAME_MS,
      baristas: this.sprites.map((s) => ({
        id: s.spec.id,
        name: s.spec.name,
        gender: s.spec.gender,
        x: s.spec.x,
        y: s.spec.y,
        mode: s.lastMode,
        frame: s.lastFrame,
        drawnFrames: s.drawnFrames,
      })),
    };
  }

  destroy(): void {
    for (const sprite of this.sprites) {
      sprite.image.destroy();
      sprite.frames.idle.length = 0;
      sprite.frames.greet.length = 0;
    }
    this.sprites.length = 0;
    this.byId.clear();
    this.wallRowCache.clear();
  }
}
