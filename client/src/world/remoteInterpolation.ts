// Framework-free 60 fps remote-position interpolation.
//
// Remote authority arrives at server tick cadence (typically 10–20 Hz) while
// rendering runs at 60 fps. Each accepted authoritative update starts a short
// linear glide from the currently-displayed position to the new target. The
// interpolation is monotonic on each segment and clamped to [0,1] (no
// overshoot), and sequence-tagged frames older than the last accepted update
// are ignored so late/out-of-order delivery cannot produce backward jitter.

export interface RemotePositionSample {
  x: number;
  y: number;
  /** True while the sample is still gliding toward its target. */
  active: boolean;
  /** True once the displayed position exactly equals the latest target. */
  settled: boolean;
}

export interface RemoteSampleOut {
  x: number;
  y: number;
  active: boolean;
  settled: boolean;
}

export interface PushRemoteOptions {
  /** Authoritative sequence number; older/equal sequences are ignored. */
  seq?: number;
  /** Glide duration in ms (default 100 ms; 0 snaps immediately). */
  durationMs?: number;
  /** Optional arrival wall-clock (tests); defaults to `now` argument only. */
  moving?: boolean;
}

interface Slot {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startMs: number;
  durationMs: number;
  moving: boolean;
  lastSeq: number | null;
}

export interface RemoteInterpolatorMetrics {
  slots: number;
  allocations: number;
  pushes: number;
  accepted: number;
  rejected: number;
}

export const REMOTE_INTERPOLATION_MS = 100;
/** Corrections larger than this snap instead of gliding across the map. */
export const REMOTE_SNAP_DISTANCE_PX = 220;

export class RemotePositionInterpolator {
  private readonly slots = new Map<string, Slot>();
  private allocations = 0;
  private pushes = 0;
  private accepted = 0;
  private rejected = 0;

  constructor(
    readonly interpolationMs: number = REMOTE_INTERPOLATION_MS,
    readonly snapDistancePx: number = REMOTE_SNAP_DISTANCE_PX
  ) {}

  /** Create/reset a slot at an exact position (initial add/resync). */
  seed(id: string, x: number, y: number): void {
    const slot = this.ensureSlot();
    slot.fromX = x;
    slot.fromY = y;
    slot.toX = x;
    slot.toY = y;
    slot.startMs = 0;
    slot.durationMs = 0;
    slot.moving = false;
    slot.lastSeq = null;
    // Reuse/enforce metric count via ensureSlot + map set below.
    this.slots.set(id, slot);
  }

  /**
   * Apply one authoritative remote position. Returns false when rejected as a
   * stale/duplicate sequence (or non-finite input), true when accepted.
   */
  push(id: string, x: number, y: number, nowMs: number, opts: PushRemoteOptions = {}): boolean {
    this.pushes++;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      this.rejected++;
      return false;
    }
    let slot = this.slots.get(id);
    if (!slot) {
      slot = this.ensureSlot();
      this.slots.set(id, slot);
      slot.fromX = x;
      slot.fromY = y;
      slot.toX = x;
      slot.toY = y;
      slot.startMs = nowMs;
      slot.durationMs = 0;
      slot.moving = false;
      slot.lastSeq = opts.seq ?? null;
      this.accepted++;
      return true;
    }
    if (opts.seq !== undefined) {
      if (slot.lastSeq !== null && opts.seq <= slot.lastSeq) {
        this.rejected++;
        return false;
      }
      slot.lastSeq = opts.seq;
    }
    // Start the new glide from the currently displayed position so target
    // changes mid-glide never jump or overshoot the prior segment.
    this.evaluate(slot, nowMs, this.scratchOut);
    const curX = this.scratchOut.x;
    const curY = this.scratchOut.y;
    const dist = Math.hypot(x - curX, y - curY);
    const requested = opts.durationMs ?? this.interpolationMs;
    const snap = requested <= 0 || dist > this.snapDistancePx || dist < 0.0001;
    slot.fromX = snap ? x : curX;
    slot.fromY = snap ? y : curY;
    slot.toX = x;
    slot.toY = y;
    slot.startMs = nowMs;
    slot.durationMs = snap ? 0 : requested;
    slot.moving = opts.moving ?? dist > 0.1;
    this.accepted++;
    return true;
  }

  /** Allocation-free sample into `out`; false if no slot exists for `id`. */
  sampleInto(id: string, nowMs: number, out: RemoteSampleOut): boolean {
    const slot = this.slots.get(id);
    if (!slot) {
      out.x = 0;
      out.y = 0;
      out.active = false;
      out.settled = true;
      return false;
    }
    this.evaluate(slot, nowMs, out);
    return true;
  }

  /** Convenience allocating sample for callers/tests. */
  sample(id: string, nowMs: number): RemotePositionSample | null {
    const slot = this.slots.get(id);
    if (!slot) return null;
    const out: RemoteSampleOut = { x: 0, y: 0, active: false, settled: true };
    this.evaluate(slot, nowMs, out);
    return { x: out.x, y: out.y, active: out.active, settled: out.settled };
  }

  isMoving(id: string): boolean {
    return this.slots.get(id)?.moving ?? false;
  }

  remove(id: string): void {
    this.slots.delete(id);
  }

  clear(): void {
    this.slots.clear();
  }

  metrics(): RemoteInterpolatorMetrics {
    return {
      slots: this.slots.size,
      allocations: this.allocations,
      pushes: this.pushes,
      accepted: this.accepted,
      rejected: this.rejected,
    };
  }

  private readonly scratchOut: RemoteSampleOut = {
    x: 0,
    y: 0,
    active: false,
    settled: true,
  };

  private ensureSlot(): Slot {
    this.allocations++;
    return {
      fromX: 0,
      fromY: 0,
      toX: 0,
      toY: 0,
      startMs: 0,
      durationMs: 0,
      moving: false,
      lastSeq: null,
    };
  }

  private evaluate(slot: Slot, nowMs: number, out: RemoteSampleOut): void {
    if (slot.durationMs <= 0) {
      out.x = slot.toX;
      out.y = slot.toY;
      out.active = false;
      out.settled = true;
      return;
    }
    const elapsed = Math.max(0, nowMs - slot.startMs);
    if (elapsed >= slot.durationMs) {
      out.x = slot.toX;
      out.y = slot.toY;
      out.active = false;
      out.settled = true;
      return;
    }
    const t = elapsed / slot.durationMs;
    // Monotonic ease-out-free linear interpolation: endpoints exact, clamped
    // t in [0,1] so samples never overshoot past the target.
    out.x = slot.fromX + (slot.toX - slot.fromX) * t;
    out.y = slot.fromY + (slot.toY - slot.fromY) * t;
    out.active = true;
    out.settled = false;
  }
}
