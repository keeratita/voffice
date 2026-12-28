// Framework-free, DOM-free 2D viewport camera reproducing Phaser BaseCamera's
// origin, rounding, bounds clamping and world<->screen transform contracts.
// Zero allocations on the per-frame hot path.

export interface CameraBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface WorldViewRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CameraContext2D {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
}

export class ViewportCamera {
  scrollX = 0;
  scrollY = 0;
  zoom = 1;
  width = 1;
  height = 1;
  readonly originX = 0.5;
  readonly originY = 0.5;
  roundPixels = true;
  useBounds = false;
  private bounds: CameraBounds = { x: 0, y: 0, w: 0, h: 0 };

  private readonly originScratch = { ox: 0, oy: 0 };
  private readonly viewTlScratch: Point2D = { x: 0, y: 0 };
  private readonly viewBrScratch: Point2D = { x: 0, y: 0 };

  get zoomX(): number {
    return this.zoom;
  }

  get zoomY(): number {
    return this.zoom;
  }

  setSize(width: number, height: number): void {
    this.width = Number.isFinite(width) && width > 0 ? Math.round(width) : 1;
    this.height = Number.isFinite(height) && height > 0 ? Math.round(height) : 1;
  }

  setBounds(x: number, y: number, w: number, h: number): void {
    this.bounds.x = x;
    this.bounds.y = y;
    this.bounds.w = w;
    this.bounds.h = h;
    this.useBounds = true;
  }

  removeBounds(): void {
    this.useBounds = false;
  }

  /** Matches Phaser BaseCamera.clampX for originX = 0.5 across all zooms. */
  clampX(sx: number): number {
    if (!this.useBounds) return sx;
    const dw = this.width / this.zoom;
    const bx = this.bounds.x + (dw - this.width) * this.originX;
    const maxX = Math.max(bx, bx + this.bounds.w - dw);
    return Math.max(bx, Math.min(maxX, sx));
  }

  /** Matches Phaser BaseCamera.clampY for originY = 0.5 across all zooms. */
  clampY(sy: number): number {
    if (!this.useBounds) return sy;
    const dh = this.height / this.zoom;
    const by = this.bounds.y + (dh - this.height) * this.originY;
    const maxY = Math.max(by, by + this.bounds.h - dh);
    return Math.max(by, Math.min(maxY, sy));
  }

  centerOn(wx: number, wy: number): void {
    this.scrollX = wx - this.width * this.originX;
    this.scrollY = wy - this.height * this.originY;
  }

  origin(out: { ox: number; oy: number } = this.originScratch): { ox: number; oy: number } {
    const round = this.roundPixels && Number.isInteger(this.zoom);
    const ox = this.width * this.originX;
    const oy = this.height * this.originY;
    out.ox = round ? Math.floor(ox) : ox;
    out.oy = round ? Math.floor(oy) : oy;
    return out;
  }

  worldToScreen(wx: number, wy: number, out?: Point2D): Point2D {
    const { ox, oy } = this.origin(this.originScratch);
    const x = (wx - this.scrollX) * this.zoom + ox * (1 - this.zoom);
    const y = (wy - this.scrollY) * this.zoom + oy * (1 - this.zoom);
    if (out) {
      out.x = x;
      out.y = y;
      return out;
    }
    return { x, y };
  }

  screenToWorld(sx: number, sy: number, out?: Point2D): Point2D {
    const { ox, oy } = this.origin(this.originScratch);
    const x = this.scrollX + (sx - ox * (1 - this.zoom)) / this.zoom;
    const y = this.scrollY + (sy - oy * (1 - this.zoom)) / this.zoom;
    if (out) {
      out.x = x;
      out.y = y;
      return out;
    }
    return { x, y };
  }

  worldView(out: WorldViewRect): WorldViewRect {
    const tl = this.screenToWorld(0, 0, this.viewTlScratch);
    const br = this.screenToWorld(this.width, this.height, this.viewBrScratch);
    out.left = tl.x;
    out.top = tl.y;
    out.right = br.x;
    out.bottom = br.y;
    return out;
  }

  applyToContext(ctx: CameraContext2D): void {
    const { ox, oy } = this.origin(this.originScratch);
    let tx = ox * (1 - this.zoom) - this.scrollX * this.zoom;
    let ty = oy * (1 - this.zoom) - this.scrollY * this.zoom;
    if (this.roundPixels && Number.isInteger(this.zoom)) {
      tx = Math.round(tx);
      ty = Math.round(ty);
    }
    ctx.setTransform(this.zoom, 0, 0, this.zoom, tx, ty);
  }
}
