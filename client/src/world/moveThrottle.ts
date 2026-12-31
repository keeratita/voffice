// Pure movement throttling and speed clamping for outbound WebSocket moves.
// Keeps the sent delta within the server's run-speed tolerance so stuttered
// frames do not trigger rubber-band resyncs.

export const MOVE_MIN_INTERVAL_MS = 33;
export const MAX_MOVE_SPEED = 400;

export function roundCentipx(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export interface ClampedMove {
  x: number;
  y: number;
}

export class MoveThrottle {
  private lastMoveAt = 0;
  private lastSentX: number | null = null;
  private lastSentY: number | null = null;

  reset(): void {
    this.lastSentX = null;
    this.lastSentY = null;
  }

  sample(x: number, y: number, now: number, force = false): ClampedMove | null {
    if (!force && now - this.lastMoveAt < MOVE_MIN_INTERVAL_MS) return null;
    let sx = x;
    let sy = y;
    const lx = this.lastSentX;
    const ly = this.lastSentY;
    if (!force && lx !== null && ly !== null) {
      const dx = x - lx;
      const dy = y - ly;
      const d = Math.hypot(dx, dy);
      const maxStep = MAX_MOVE_SPEED * ((now - this.lastMoveAt) / 1000);
      if (d > maxStep && d > 0) {
        sx = lx + (dx / d) * maxStep;
        sy = ly + (dy / d) * maxStep;
      }
    }
    sx = roundCentipx(sx);
    sy = roundCentipx(sy);
    this.lastMoveAt = now;
    this.lastSentX = sx;
    this.lastSentY = sy;
    return { x: sx, y: sy };
  }
}
