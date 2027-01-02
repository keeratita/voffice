// Zero-allocation retained Canvas2D command recorder covering the narrow
// overlay subset used in vOffice:
// clear, fillStyle, fillRect, lineStyle, strokeRect, lineBetween.

const OP_FILL_RECT = 1;
const OP_STROKE_RECT = 2;
const OP_LINE_BETWEEN = 3;
const OP_HALO_PILL = 4;
const HALO_DASH = [7, 6];
const EMPTY_DASH: number[] = [];
const HALO_FILL_CSS = new Array<string>(21);
const HALO_GLOW_CSS = new Array<string>(21);
const HALO_STROKE_CSS = new Array<string>(21);

function haloFillCss(q: number): string {
  return (HALO_FILL_CSS[q] ??= `rgba(42, 232, 92, ${((0.075 * q) / 20).toFixed(3)})`);
}

function haloGlowCss(q: number): string {
  return (HALO_GLOW_CSS[q] ??= `rgba(38, 224, 90, ${((0.24 * q) / 20).toFixed(3)})`);
}

function haloStrokeCss(q: number): string {
  return (HALO_STROKE_CSS[q] ??= `rgba(30, 230, 82, ${(0.88 + (0.12 * q) / 20).toFixed(3)})`);
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function colorKey(hex: number, alpha: number): number {
  const rgb = hex & 0xffffff;
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return rgb * 256 + a;
}

function keyToCss(key: number): string {
  const a = key % 256;
  const rgb = (key - a) / 256;
  const r = (rgb >>> 16) & 255;
  const g = (rgb >>> 8) & 255;
  const b = rgb & 255;
  if (a >= 255) return `rgb(${r},${g},${b})`;
  return `rgba(${r},${g},${b},${(a / 255).toFixed(3)})`;
}

export class CanvasGraphics {
  readonly kind = "graphics" as const;
  depth: number;
  order: number;
  visible = true;
  private destroyed = false;
  private readonly onDepthChange: () => void;
  private readonly onDestroy: (self: CanvasGraphics) => void;

  private ops: number[] = [];
  private ax: number[] = [];
  private ay: number[] = [];
  private bx: number[] = [];
  private by: number[] = [];
  private keys: number[] = [];
  private widths: number[] = [];
  private count = 0;

  private curFillKey = 0xff;
  private curLineKey = 0xff;
  private curLineW = 1;
  private readonly colorCache = new Map<number, string>();

  constructor(
    depth: number,
    order: number,
    onDepthChange: () => void,
    onDestroy: (self: CanvasGraphics) => void
  ) {
    this.depth = depth;
    this.order = order;
    this.onDepthChange = onDepthChange;
    this.onDestroy = onDestroy;
  }

  setDepth(depth: number): this {
    if (this.depth !== depth) {
      this.depth = depth;
      this.onDepthChange();
    }
    return this;
  }

  setVisible(visible: boolean): this {
    this.visible = visible;
    return this;
  }

  clear(): this {
    this.count = 0;
    return this;
  }

  fillStyle(hex: number, alpha = 1): this {
    this.curFillKey = colorKey(hex, alpha);
    return this;
  }

  lineStyle(width: number, hex: number, alpha = 1): this {
    this.curLineW = width;
    this.curLineKey = colorKey(hex, alpha);
    return this;
  }

  private push(op: number, a: number, b: number, c: number, d: number, key: number, w: number): void {
    const i = this.count++;
    this.ops[i] = op;
    this.ax[i] = a;
    this.ay[i] = b;
    this.bx[i] = c;
    this.by[i] = d;
    this.keys[i] = key;
    this.widths[i] = w;
  }

  fillRect(x: number, y: number, w: number, h: number): this {
    this.push(OP_FILL_RECT, x, y, w, h, this.curFillKey, 0);
    return this;
  }

  strokeRect(x: number, y: number, w: number, h: number): this {
    this.push(OP_STROKE_RECT, x, y, w, h, this.curLineKey, this.curLineW);
    return this;
  }

  lineBetween(x1: number, y1: number, x2: number, y2: number): this {
    this.push(OP_LINE_BETWEEN, x1, y1, x2, y2, this.curLineKey, this.curLineW);
    return this;
  }

  /**
   * Draw a Gather-style glowing dashed rounded-pill floor halo.
   * Packed into parallel numeric arrays to keep the 60 Hz frame path allocation-free.
   * `keys` holds the packed pulse intensity (0..1000); `widths` holds dash offset in px.
   */
  haloPill(x: number, y: number, w: number, h: number, pulse = 1, dashOffset = 0): this {
    const packedPulse = Math.round(Math.max(0, Math.min(1, pulse)) * 1000);
    this.push(OP_HALO_PILL, x, y, w, h, packedPulse, dashOffset);
    return this;
  }

  private css(key: number): string {
    let cached = this.colorCache.get(key);
    if (cached === undefined) {
      cached = keyToCss(key);
      this.colorCache.set(key, cached);
    }
    return cached;
  }

  replay(ctx: CanvasRenderingContext2D): void {
    if (!this.visible || this.count === 0) return;
    let lastFill = -1;
    let lastStroke = -1;
    let lastW = -1;
    let inLinePath = false;
    for (let i = 0; i < this.count; i++) {
      const op = this.ops[i]!;
      const key = this.keys[i]!;
      if (op === OP_LINE_BETWEEN) {
        const w = this.widths[i]!;
        if (!inLinePath || key !== lastStroke || w !== lastW) {
          if (inLinePath) ctx.stroke();
          if (key !== lastStroke) {
            ctx.strokeStyle = this.css(key);
            lastStroke = key;
          }
          if (w !== lastW) {
            ctx.lineWidth = w;
            lastW = w;
          }
          ctx.beginPath();
          inLinePath = true;
        }
        ctx.moveTo(this.ax[i]!, this.ay[i]!);
        ctx.lineTo(this.bx[i]!, this.by[i]!);
        continue;
      }
      if (inLinePath) {
        ctx.stroke();
        inLinePath = false;
      }
      if (op === OP_HALO_PILL) {
        const x = this.ax[i]!;
        const y = this.ay[i]!;
        const w = this.bx[i]!;
        const h = this.by[i]!;
        const radius = Math.min(w / 2, h / 2, 26);
        const pulse = key / 1000;
        const q = Math.max(0, Math.min(20, Math.round(pulse * 20)));
        const dashOffset = this.widths[i]!;
        const prevJoin = ctx.lineJoin;
        const prevCap = ctx.lineCap;
        // Faint interior floor tint + soft outer stroke (avoids Gaussian
        // shadowBlur passes every frame) + dashed emerald perimeter.
        traceRoundedRect(ctx, x, y, w, h, radius);
        ctx.fillStyle = haloFillCss(q);
        ctx.fill();
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        ctx.strokeStyle = haloGlowCss(q);
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.setLineDash(HALO_DASH);
        ctx.lineDashOffset = -dashOffset;
        ctx.strokeStyle = haloStrokeCss(q);
        ctx.lineWidth = 2.75;
        ctx.stroke();
        ctx.setLineDash(EMPTY_DASH);
        ctx.lineDashOffset = 0;
        ctx.lineJoin = prevJoin;
        ctx.lineCap = prevCap;
        lastFill = -1;
        lastStroke = -1;
        lastW = -1;
        continue;
      }
      if (op === OP_FILL_RECT) {
        if (key !== lastFill) {
          ctx.fillStyle = this.css(key);
          lastFill = key;
        }
        ctx.fillRect(this.ax[i]!, this.ay[i]!, this.bx[i]!, this.by[i]!);
      } else if (op === OP_STROKE_RECT) {
        const w = this.widths[i]!;
        if (key !== lastStroke) {
          ctx.strokeStyle = this.css(key);
          lastStroke = key;
        }
        if (w !== lastW) {
          ctx.lineWidth = w;
          lastW = w;
        }
        ctx.strokeRect(this.ax[i]!, this.ay[i]!, this.bx[i]!, this.by[i]!);
      }
    }
    if (inLinePath) ctx.stroke();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.count = 0;
    this.onDestroy(this);
  }
}
