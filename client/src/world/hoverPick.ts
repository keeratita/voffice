// Framework-free rAF-throttled hover pick scheduler with pick + publish cache.
//
// Pointer moves during a frame are coalesced into one pick/render on the next
// animation frame. Repeated coordinates inside the same map pixel reuse the
// cached pick; publishing is skipped when the tooltip identity and clamped
// position are unchanged. Leaves/cancels clear exactly once.

export interface HoverRequest {
  /** World-space pick coordinates. */
  wx: number;
  wy: number;
  /** Viewport-space tooltip anchor. */
  clientX: number;
  clientY: number;
}

export interface HoverPickLike {
  kind?: string;
  id?: string;
  name?: string;
}

export interface HoverPickSchedulerOptions<TPick extends HoverPickLike> {
  pick(wx: number, wy: number): TPick | null;
  /** Called only when tooltip source/pick/key position changes. */
  publish(pick: TPick, request: HoverRequest): void;
  /** Called once when a previously shown tooltip must hide. */
  clear(): void;
  /** Viewport-size clamp helper producing the tooltip box origin. */
  clamp?(clientX: number, clientY: number): { left: number; top: number };
  schedule?(callback: () => void): number;
  cancel?(handle: number): void;
}

export interface HoverPickMetrics {
  requests: number;
  frames: number;
  picks: number;
  cacheHits: number;
  publishes: number;
  clears: number;
  skippedPublishes: number;
}

export class HoverPickScheduler<TPick extends HoverPickLike> {
  private readonly options: HoverPickSchedulerOptions<TPick>;
  private readonly scheduleFn: (callback: () => void) => number;
  private readonly cancelFn: (handle: number) => void;
  private pending: HoverRequest | null = null;
  private frameHandle: number | null = null;
  private mapKey = "";
  private cachedPick: TPick | null = null;
  /** True once a pick (including null) has been resolved for mapKey. */
  private cacheValid = false;
  private publishedKey = "";
  private publishedLeft = Number.NaN;
  private publishedTop = Number.NaN;
  private shown = false;
  private requests = 0;
  private frames = 0;
  private picks = 0;
  private cacheHits = 0;
  private publishes = 0;
  private clears = 0;
  private skippedPublishes = 0;

  constructor(options: HoverPickSchedulerOptions<TPick>) {
    this.options = options;
    this.scheduleFn =
      options.schedule ??
      ((callback) => {
        if (typeof requestAnimationFrame === "function") return requestAnimationFrame(callback);
        return Number(setTimeout(callback, 16));
      });
    this.cancelFn =
      options.cancel ??
      ((handle) => {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(handle);
        else clearTimeout(handle);
      });
  }

  /** Coalesce this pointer position into the next scheduled frame. */
  request(point: HoverRequest): void {
    this.requests++;
    this.pending = point;
    if (this.frameHandle !== null) return;
    const handle = this.scheduleFn(() => {
      if (this.frameHandle === handle) this.frameHandle = null;
      this.flush();
    });
    this.frameHandle = handle;
  }

  /** Process the pending hover immediately (also the rAF callback body). */
  flush(): void {
    this.frameHandle = null;
    const point = this.pending;
    this.pending = null;
    if (!point) return;
    this.frames++;
    const px = Math.floor(point.wx);
    const py = Math.floor(point.wy);
    const mapKey = `${px},${py}`;
    if (this.cacheValid && this.mapKey === mapKey) {
      this.cacheHits++;
    } else {
      // Fresh pick; map-pixel cache reuses within the same ground cell —
      // including empty-floor null results — and never across a pointer leave.
      this.cachedPick = this.options.pick(point.wx, point.wy);
      this.mapKey = mapKey;
      this.cacheValid = true;
      this.picks++;
    }
    const pick = this.cachedPick;
    if (!pick) {
      this.hidePublished();
      return;
    }
    const clamped = this.options.clamp
      ? this.options.clamp(point.clientX, point.clientY)
      : { left: point.clientX, top: point.clientY };
    const key = `${pick.kind ?? ""}|${pick.id ?? ""}|${pick.name ?? ""}`;
    if (
      this.shown &&
      this.publishedKey === key &&
      this.publishedLeft === clamped.left &&
      this.publishedTop === clamped.top
    ) {
      this.skippedPublishes++;
      return;
    }
    this.publishedKey = key;
    this.publishedLeft = clamped.left;
    this.publishedTop = clamped.top;
    this.shown = true;
    this.publishes++;
    this.options.publish(pick, { ...point, clientX: clamped.left, clientY: clamped.top });
  }

  /** Cancel pending frame, drop caches, and clear a shown tooltip once. */
  cancel(): void {
    if (this.frameHandle !== null) {
      this.cancelFn(this.frameHandle);
      this.frameHandle = null;
    }
    this.pending = null;
    this.cachedPick = null;
    this.mapKey = "";
    this.cacheValid = false;
    this.hidePublished();
  }

  /** Immediate hide without waiting a frame (pointer leaves canvas). */
  hide(): void {
    this.pending = null;
    this.cachedPick = null;
    this.mapKey = "";
    this.cacheValid = false;
    this.hidePublished();
  }

  private hidePublished(): void {
    const had = this.shown;
    this.shown = false;
    this.publishedKey = "";
    this.publishedLeft = Number.NaN;
    this.publishedTop = Number.NaN;
    if (had) {
      this.clears++;
      this.options.clear();
    }
  }

  metrics(): HoverPickMetrics {
    return {
      requests: this.requests,
      frames: this.frames,
      picks: this.picks,
      cacheHits: this.cacheHits,
      publishes: this.publishes,
      clears: this.clears,
      skippedPublishes: this.skippedPublishes,
    };
  }
}
