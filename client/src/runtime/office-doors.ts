// Runtime overlay for the automatic sliding doors at every walled room doorway.
//
// Doors are purely visual: the baked stack map keeps the open wall gaps and
// navigation/collision remain unchanged. Each door owns a hard-alpha
// CanvasTexture showing one quantized sliding frame; a manual clock opens the
// double leaves when any Character (local or remote) enters its sensor zone,
// holds them open briefly, and slides them shut again. Hidden in the overview
// and snapped open/closed under prefers-reduced-motion without slide easing.

import type { CanvasSprite, CanvasStageHost } from "./canvas-stage";
import { OFFICE_ERRORS } from "./officeMessages";
import type { MapDoc } from "../map";
import {
  DOOR_HOLD_MS,
  DOOR_SLIDE_STEP_MS,
  DOOR_SLIDE_STEPS,
  doorAnchors,
  doorContainsPoint,
  initialDoorState,
  nextSlidingDoorState,
  slidingDoorFrame,
  toRgbaBytes,
  type DoorPhase,
  type LayoutFixtures,
  type PixelBuffer,
  type SlidingDoorAnchor,
  type SlidingDoorState,
} from "../map/stack";

/** Minimal Character view contract consumed by the door detectors. */
export interface DoorCharacterView {
  readonly pose: {
    readonly x: number;
    readonly y: number;
    readonly seated: { readonly sx: number; readonly sy: number } | null;
  };
}

export interface DoorSpriteState {
  id: string;
  roomId: string;
  side: SlidingDoorAnchor["side"];
  connecting: boolean;
  phase: DoorPhase;
  /** 0 closed... `DOOR_SLIDE_STEPS` fully open. */
  step: number;
  open: boolean;
  drawnFrames: number;
}

export interface DoorLayerState {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  stepMs: number;
  holdMs: number;
  slideSteps: number;
  openCount: number;
  movingCount: number;
  drawnFrames: number;
  doors: DoorSpriteState[];
}

interface DoorSprite {
  anchor: SlidingDoorAnchor;
  image: CanvasSprite;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  state: SlidingDoorState;
  shownStep: number;
  drawnFrames: number;
}

const DOOR_GRID_CELL = 128;
const DOOR_GRID_STRIDE = 4096;

export class OfficeDoorLayer {
  private readonly sprites: DoorSprite[] = [];
  private readonly cellBuckets = new Map<number, number[]>();
  private readonly occupiedEpoch: Uint32Array;
  private epoch = 0;
  private overview = false;
  private reducedMotion = false;
  private animating = true;

  constructor(
    private readonly host: CanvasStageHost,
    doc: MapDoc,
    fixtures: LayoutFixtures
  ) {
    const startMs = host.now();
    for (const anchor of doorAnchors(doc, fixtures)) {
      const idx = this.sprites.length;
      this.sprites.push(this.createSprite(anchor, startMs));
      const s = anchor.sensor;
      const cx0 = Math.floor(s.x / DOOR_GRID_CELL);
      const cx1 = Math.floor((s.x + s.w) / DOOR_GRID_CELL);
      const cy0 = Math.floor(s.y / DOOR_GRID_CELL);
      const cy1 = Math.floor((s.y + s.h) / DOOR_GRID_CELL);
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cy * DOOR_GRID_STRIDE + cx;
          let bucket = this.cellBuckets.get(key);
          if (!bucket) {
            bucket = [];
            this.cellBuckets.set(key, bucket);
          }
          bucket.push(idx);
        }
      }
    }
    this.occupiedEpoch = new Uint32Array(this.sprites.length);
  }

  private createSprite(anchor: SlidingDoorAnchor, startMs: number): DoorSprite {
    const canvas = document.createElement("canvas");
    canvas.width = anchor.w;
    canvas.height = anchor.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.doorCanvasContext);
    const imageData = ctx.createImageData(anchor.w, anchor.h);
    const image = this.host.createSprite({
      canvas,
      x: anchor.x,
      y: anchor.y,
      depth: 1000 + anchor.depth,
    });
    const sprite: DoorSprite = {
      anchor,
      image,
      ctx,
      imageData,
      state: initialDoorState(startMs),
      shownStep: -1,
      drawnFrames: 0,
    };
    this.applyFrame(sprite, 0);
    return sprite;
  }

  private readonly frameCache = new Map<string, Uint8Array>();

  private applyFrame(sprite: DoorSprite, step: number): void {
    if (sprite.shownStep === step) return;
    const a = sprite.anchor;
    const key = `${a.side}:${a.w}:${a.h}:${a.connecting ? 1 : 0}:${step}`;
    let rgba = this.frameCache.get(key);
    if (!rgba) {
      const buffer: PixelBuffer = slidingDoorFrame(a, step);
      rgba = toRgbaBytes(buffer);
      this.frameCache.set(key, rgba);
    }
    sprite.imageData.data.set(rgba);
    sprite.ctx.putImageData(sprite.imageData, 0, 0);
    sprite.shownStep = step;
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

  /**
   * Sense all Character positions and advance one sliding frame step when a
   * door's open amount changed. Skipped while the schematic overview is up.
   */
  step(
    nowMs: number,
    overview: boolean,
    reducedMotion: boolean,
    characters: Iterable<DoorCharacterView>
  ): void {
    this.setOverview(overview);
    this.reducedMotion = reducedMotion;
    this.animating = !reducedMotion && !overview;
    if (overview) return;

    if (this.epoch === 0xffffffff) {
      this.occupiedEpoch.fill(0);
      this.epoch = 1;
    } else {
      this.epoch++;
    }
    const epoch = this.epoch;
    for (const view of characters) {
      const seated = view.pose.seated;
      const px = seated ? seated.sx : view.pose.x;
      const py = seated ? seated.sy : view.pose.y;
      const key =
        Math.floor(py / DOOR_GRID_CELL) * DOOR_GRID_STRIDE + Math.floor(px / DOOR_GRID_CELL);
      const bucket = this.cellBuckets.get(key);
      if (!bucket) continue;
      for (let b = 0; b < bucket.length; b++) {
        const idx = bucket[b]!;
        if (this.occupiedEpoch[idx] === epoch) continue;
        if (doorContainsPoint(this.sprites[idx]!.anchor, px, py)) {
          this.occupiedEpoch[idx] = epoch;
        }
      }
    }

    for (let i = 0; i < this.sprites.length; i++) {
      const sprite = this.sprites[i]!;
      const occupied = this.occupiedEpoch[i] === epoch;
      const next = nextSlidingDoorState(sprite.state, nowMs, occupied, reducedMotion);
      sprite.state = next;
      if (next.step !== sprite.shownStep) this.applyFrame(sprite, next.step);
    }
  }

  state(): DoorLayerState {
    let openCount = 0;
    let movingCount = 0;
    let drawnFrames = 0;
    const doors: DoorSpriteState[] = this.sprites.map((sprite) => {
      const phase = sprite.state.phase;
      if (phase === "open") openCount++;
      if (phase === "opening" || phase === "closing") movingCount++;
      drawnFrames += sprite.drawnFrames;
      return {
        id: sprite.anchor.id,
        roomId: sprite.anchor.roomId,
        side: sprite.anchor.side,
        connecting: sprite.anchor.connecting,
        phase,
        step: sprite.state.step,
        open: phase === "open" && sprite.state.step === DOOR_SLIDE_STEPS,
        drawnFrames: sprite.drawnFrames,
      };
    });
    return {
      count: this.sprites.length,
      visible: !this.overview,
      animating: this.animating,
      reducedMotion: this.reducedMotion,
      stepMs: DOOR_SLIDE_STEP_MS,
      holdMs: DOOR_HOLD_MS,
      slideSteps: DOOR_SLIDE_STEPS,
      openCount,
      movingCount,
      drawnFrames,
      doors,
    };
  }

  /** Destroy every door image and release its canvas buffer. */
  destroy(): void {
    for (const sprite of this.sprites) {
      sprite.image.destroy();
    }
    this.sprites.length = 0;
    this.cellBuckets.clear();
  }
}
