// Thin retained Canvas2D display list replacing Phaser's TextureManager +
// Image display list for vOffice's hard-pixel stack map and overlays.
// Offscreen sprite canvases are drawn directly via ctx.drawImage with depth
// sorting (dirty-flagged) and viewport AABB culling.

import type { ViewportCamera, WorldViewRect } from "../world/viewportCamera";
import { CanvasGraphics } from "./canvas-graphics";

export interface CanvasSprite {
  readonly kind: "sprite";
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  depth: number;
  order: number;
  visible: boolean;
  setPosition(x: number, y: number): this;
  setDepth(depth: number): this;
  setVisible(visible: boolean): this;
  setCanvas(canvas: HTMLCanvasElement): this;
  destroy(): void;
}

export interface CanvasStageHost {
  now(): number;
  createSprite(opts: {
    canvas: HTMLCanvasElement;
    x: number;
    y: number;
    depth: number;
    visible?: boolean;
  }): CanvasSprite;
  createGraphics(depth: number): CanvasGraphics;
}

type StageDrawable = CanvasSprite | CanvasGraphics;

function compareDrawables(a: StageDrawable, b: StageDrawable): number {
  const d = a.depth - b.depth;
  return d !== 0 ? d : a.order - b.order;
}

export class CanvasStage implements CanvasStageHost {
  private items: StageDrawable[] = [];
  private nextOrder = 1;
  private dirtySort = false;
  private currentTime = 0;
  private readonly viewScratch: WorldViewRect = { left: 0, top: 0, right: 0, bottom: 0 };
  private backgroundColor = "#1B2735";

  private readonly markDirty = (): void => {
    this.dirtySort = true;
  };

  private readonly removeItem = (target: StageDrawable): void => {
    const idx = this.items.indexOf(target);
    if (idx < 0) return;
    // Preserve relative order cleanly without creating a new array.
    this.items.splice(idx, 1);
  };

  setTime(nowMs: number): void {
    this.currentTime = nowMs;
  }

  now(): number {
    return this.currentTime;
  }

  setBackgroundColor(hex: string): void {
    this.backgroundColor = hex;
  }

  createSprite(opts: {
    canvas: HTMLCanvasElement;
    x: number;
    y: number;
    depth: number;
    visible?: boolean;
  }): CanvasSprite {
    const self = this;
    let destroyed = false;
    const sprite: CanvasSprite = {
      kind: "sprite",
      canvas: opts.canvas,
      x: opts.x,
      y: opts.y,
      depth: opts.depth,
      order: self.nextOrder++,
      visible: opts.visible ?? true,
      setPosition(x: number, y: number) {
        this.x = x;
        this.y = y;
        return this;
      },
      setDepth(depth: number) {
        if (this.depth !== depth) {
          this.depth = depth;
          self.dirtySort = true;
        }
        return this;
      },
      setVisible(visible: boolean) {
        this.visible = visible;
        return this;
      },
      setCanvas(canvas: HTMLCanvasElement) {
        this.canvas = canvas;
        return this;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        self.removeItem(this);
      },
    };
    this.items.push(sprite);
    this.dirtySort = true;
    return sprite;
  }

  createGraphics(depth: number): CanvasGraphics {
    const gfx = new CanvasGraphics(depth, this.nextOrder++, this.markDirty, this.removeItem);
    this.items.push(gfx);
    this.dirtySort = true;
    return gfx;
  }

  render(ctx: CanvasRenderingContext2D, camera: ViewportCamera): void {
    if (this.dirtySort) {
      this.items.sort(compareDrawables);
      this.dirtySort = false;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = this.backgroundColor;
    ctx.fillRect(0, 0, camera.width, camera.height);
    // Reassert hard-pixel scaling every frame (resizing resets context flags).
    ctx.imageSmoothingEnabled = false;
    camera.applyToContext(ctx);
    const view = camera.worldView(this.viewScratch);
    const items = this.items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (!item.visible) continue;
      if (item.kind === "graphics") {
        item.replay(ctx);
        continue;
      }
      const c = item.canvas;
      const w = c.width;
      const h = c.height;
      if (w === 0 || h === 0) continue;
      if (
        item.x + w < view.left ||
        item.x > view.right ||
        item.y + h < view.top ||
        item.y > view.bottom
      ) {
        continue;
      }
      ctx.drawImage(c, item.x, item.y);
    }
  }

  clear(): void {
    this.items.length = 0;
    this.dirtySort = false;
  }
}
