// Pure analog-stick math for the coarse-pointer mobile D-pad.
// Deadzone <18% keeps micro tremors from twitching the Character; the outer
// >80% ring promotes to run without a Shift key. Directions are normalized
// for CharacterController.step's axis intent.

export const VIRTUAL_STICK_DEADZONE = 0.18;
export const VIRTUAL_STICK_RUN_THRESHOLD = 0.8;

export interface StickPoint {
  /** Clamped normalized displacement (-1..1); magnitude ≤ 1. */
  x: number;
  y: number;
  magnitude: number;
}

export interface StickIntent {
  dx: number;
  dy: number;
  run: boolean;
}

/** Clamp a raw pixel offset from the stick centre to the normalized disc. */
export function stickPoint(deltaX: number, deltaY: number, travelRadius: number): StickPoint {
  if (!Number.isFinite(travelRadius) || travelRadius <= 0) {
    return { x: 0, y: 0, magnitude: 0 };
  }
  const rawX = Number.isFinite(deltaX) ? deltaX : 0;
  const rawY = Number.isFinite(deltaY) ? deltaY : 0;
  const rawMagnitude = Math.hypot(rawX, rawY) / travelRadius;
  if (rawMagnitude <= 1e-6) return { x: 0, y: 0, magnitude: 0 };
  const scale = rawMagnitude > 1 ? 1 / rawMagnitude : 1;
  const x = (rawX / travelRadius) * scale;
  const y = (rawY / travelRadius) * scale;
  return { x, y, magnitude: Math.min(1, rawMagnitude) };
}

/** Translate a stick point into CharacterController input intent. */
export function stickIntent(point: StickPoint): StickIntent {
  if (point.magnitude < VIRTUAL_STICK_DEADZONE) return { dx: 0, dy: 0, run: false };
  const length = Math.hypot(point.x, point.y);
  if (length <= 1e-6) return { dx: 0, dy: 0, run: false };
  return {
    dx: point.x / length,
    dy: point.y / length,
    run: point.magnitude > VIRTUAL_STICK_RUN_THRESHOLD,
  };
}
