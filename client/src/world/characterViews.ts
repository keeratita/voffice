// Framework-free Character view bookkeeping for the Phaser office scene.
//
// Keeps the hot update path allocation-free after warmup:
//  - evaluates a pose/input snapshot *before* allocating a render spec;
//  - pools per-avatar 32x46 packed-pixel scratch buffers;
//  - fills a reusable shadow-dot sampler instead of allocating arrays per frame.
// Nothing here imports Angular, Phaser or DOM chrome.

export interface SeatedPoseSample {
  sitX: number;
  sitY: number;
  facing: string;
  surfaceZ?: number;
  sitZ: number;
  hasBackrest?: boolean;
}

export interface PoseSample {
  x: number;
  y: number;
  dir: string;
  moving: boolean;
  walkPhase?: number;
  seated?: SeatedPoseSample | null;
  glideT?: number | null;
  glideFromX?: number | null;
  glideFromY?: number | null;
}

export interface CharacterViewMetrics {
  entries: number;
  scratchBuffers: number;
  stateAllocations: number;
  scratchAllocations: number;
  checks: number;
  changes: number;
  skips: number;
}

interface SavedPose {
  valid: boolean;
  lookKey: string;
  propRevision: number;
  x: number;
  y: number;
  dir: string;
  moving: boolean;
  walkFrame: number;
  seated: boolean;
  sitX: number;
  sitY: number;
  facing: string;
  surfaceZ: number;
  sitZ: number;
  hasBackrest: boolean;
  glideT: number;
  glideFromX: number;
  glideFromY: number;
}

function walkFrameOf(pose: PoseSample): number {
  if (!pose.moving) return 0;
  return ((Math.floor(pose.walkPhase ?? 0) % 8) + 8) % 8;
}

function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

/**
 * Pure visual-input memo. `shouldRender` returns true only when an input that
 * can affect the render spec/frame changed; it updates the stored snapshot in
 * place so steady-state frames allocate nothing.
 */
export class CharacterViewStore {
  private readonly poses = new Map<string, SavedPose>();
  private readonly scratches = new Map<string, Uint32Array>();
  private stateAllocations = 0;
  private scratchAllocations = 0;
  private checks = 0;
  private changes = 0;
  private skips = 0;

  shouldRender(id: string, lookKey: string, propRevision: number, pose: PoseSample): boolean {
    this.checks++;
    const frame = walkFrameOf(pose);
    const seated = pose.seated ?? null;
    const sitX = seated?.sitX ?? 0;
    const sitY = seated?.sitY ?? 0;
    const facing = seated?.facing ?? "";
    const surfaceZ = seated?.surfaceZ ?? Number.NaN;
    const sitZ = seated?.sitZ ?? 0;
    const hasBackrest = seated?.hasBackrest ?? false;
    const rawGlide = seated ? pose.glideT : null;
    const glideActive = rawGlide != null && rawGlide >= 0 && rawGlide < 1;
    const glideT = glideActive ? rawGlide : 0;
    const glideFromX = glideActive ? (pose.glideFromX ?? pose.x) : 0;
    const glideFromY = glideActive ? (pose.glideFromY ?? pose.y) : 0;

    let entry = this.poses.get(id);
    if (!entry) {
      entry = {
        valid: false,
        lookKey: "",
        propRevision: 0,
        x: 0,
        y: 0,
        dir: "",
        moving: false,
        walkFrame: 0,
        seated: false,
        sitX: 0,
        sitY: 0,
        facing: "",
        surfaceZ: Number.NaN,
        sitZ: 0,
        hasBackrest: false,
        glideT: 0,
        glideFromX: 0,
        glideFromY: 0,
      };
      this.poses.set(id, entry);
      this.stateAllocations++;
    }
    if (
      entry.valid &&
      entry.lookKey === lookKey &&
      entry.propRevision === propRevision &&
      entry.x === pose.x &&
      entry.y === pose.y &&
      entry.dir === pose.dir &&
      entry.moving === pose.moving &&
      entry.walkFrame === frame &&
      entry.seated === (seated !== null) &&
      entry.sitX === sitX &&
      entry.sitY === sitY &&
      entry.facing === facing &&
      sameNumber(entry.surfaceZ, surfaceZ) &&
      entry.sitZ === sitZ &&
      entry.hasBackrest === hasBackrest &&
      entry.glideT === glideT &&
      entry.glideFromX === glideFromX &&
      entry.glideFromY === glideFromY
    ) {
      this.skips++;
      return false;
    }
    entry.valid = true;
    entry.lookKey = lookKey;
    entry.propRevision = propRevision;
    entry.x = pose.x;
    entry.y = pose.y;
    entry.dir = pose.dir;
    entry.moving = pose.moving;
    entry.walkFrame = frame;
    entry.seated = seated !== null;
    entry.sitX = sitX;
    entry.sitY = sitY;
    entry.facing = facing;
    entry.surfaceZ = surfaceZ;
    entry.sitZ = sitZ;
    entry.hasBackrest = hasBackrest;
    entry.glideT = glideT;
    entry.glideFromX = glideFromX;
    entry.glideFromY = glideFromY;
    this.changes++;
    return true;
  }

  /** Force the next pose check for this view to re-render (look/style reset). */
  invalidate(id: string): void {
    const entry = this.poses.get(id);
    if (entry) entry.valid = false;
  }

  /** Mark every view stale without discarding its pooled buffers/state. */
  invalidateAll(): void {
    for (const entry of this.poses.values()) entry.valid = false;
  }

  /** Per-id reusable packed-pixel buffer (allocated once per id/size). */
  acquireScratch(id: string, length: number): Uint32Array {
    const existing = this.scratches.get(id);
    if (existing && existing.length === length) return existing;
    const next = new Uint32Array(length);
    this.scratches.set(id, next);
    this.scratchAllocations++;
    return next;
  }

  remove(id: string): void {
    this.poses.delete(id);
    this.scratches.delete(id);
  }

  clear(): void {
    this.poses.clear();
    this.scratches.clear();
  }

  metrics(): CharacterViewMetrics {
    return {
      entries: this.poses.size,
      scratchBuffers: this.scratches.size,
      stateAllocations: this.stateAllocations,
      scratchAllocations: this.scratchAllocations,
      checks: this.checks,
      changes: this.changes,
      skips: this.skips,
    };
  }
}

export interface ShadowPoseSample {
  visible: boolean;
  cx: number;
  cy: number;
  rx?: number;
  ry?: number;
}

export interface ShadowSamplerMetrics {
  capacity: number;
  allocations: number;
  fills: number;
  dots: number;
}

/**
 * Zero-allocation replacement for `characterShadowDots(shadow)` on the hot
 * render path. Writes the same checker-dithered sole-contact dots (ordered by
 * row then mx) into preallocated typed arrays; grows only if a larger shadow
 * shape is requested.
 */
export class CharacterShadowSampler {
  xs = new Int16Array(256);
  ys = new Int16Array(256);
  core = new Uint8Array(256);
  count = 0;
  private fills = 0;
  private allocations = 1;
  private dots = 0;

  fill(shadow: ShadowPoseSample): number {
    this.fills++;
    this.count = 0;
    if (!shadow.visible) return 0;
    const rx = Math.max(1, shadow.rx ?? 7);
    const ry = Math.max(1, shadow.ry ?? 2);
    const centerX = shadow.cx - 0.5;
    let n = 0;
    for (let dy = -ry; dy <= ry; dy++) {
      const ratio = Math.max(0, 1 - (dy * dy) / (ry * ry + 0.45));
      const half = Math.round(rx * Math.sqrt(ratio));
      if (half <= 0) continue;
      const y = shadow.cy + dy;
      const dyn = dy / ry;
      for (let mx = shadow.cx - half; mx <= shadow.cx + half - 1; mx++) {
        if (((mx + y) & 1) !== 0) continue;
        if (n >= this.xs.length) this.grow();
        const dxn = (mx - centerX) / rx;
        this.xs[n] = mx;
        this.ys[n] = y;
        this.core[n] = dxn * dxn + dyn * dyn < 0.55 ? 1 : 0;
        n++;
      }
    }
    this.count = n;
    this.dots += n;
    return n;
  }

  private grow(): void {
    const nextLen = this.xs.length * 2;
    const xs = new Int16Array(nextLen);
    const ys = new Int16Array(nextLen);
    const core = new Uint8Array(nextLen);
    xs.set(this.xs);
    ys.set(this.ys);
    core.set(this.core);
    this.xs = xs;
    this.ys = ys;
    this.core = core;
    this.allocations++;
  }

  metrics(): ShadowSamplerMetrics {
    return {
      capacity: this.xs.length,
      allocations: this.allocations,
      fills: this.fills,
      dots: this.dots,
    };
  }
}
