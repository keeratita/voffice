// Lazy 16-direction turntable span-sprite cache.
// Uses a fixed 16-step yaw table,
// baked outline pass and per-pixel depth stream. Caches are keyed by the
// built volume identity (WeakMap), so every instance of a kit model shares
// one bake; nothing is eager.

import { PLY2D, type BuiltVolume, type TurntableCache } from "./vendor/ply2d";
import {
  STACK_LIFT,
  STACK_LIGHT,
  STACK_OUTLINE_OPTS,
  STACK_SQUASH,
  TURNTABLE_STEPS,
} from "./volumes";

const caches = new WeakMap<BuiltVolume, TurntableCache>();

/** Choose a centred square bake stage big enough for every yaw of a volume.
 * Computed from the maximum XY radius around the pivot plus the vertical
 * lift range; typical props stay well under the fixed 176px limit. */
export function turntableSizeFor(vol: BuiltVolume): number {
  const [px, py] = vol.pivot;
  const maxDx = Math.max(px, vol.w - 1 - px);
  const maxDy = Math.max(py, vol.l - 1 - py);
  const radius = Math.hypot(maxDx, maxDy);
  const vertical = radius * STACK_SQUASH + vol.h;
  const half = Math.ceil(Math.max(radius, vertical)) + 4;
  return Math.max(32, half * 2 + 1);
}

/** Bake (once, lazily) a square 16-direction span-sprite cache for a volume.
 * The same volume object always returns the same cache. */
export function cacheFor(vol: BuiltVolume, opts: { size?: number } = {}): TurntableCache {
  const existing = caches.get(vol);
  if (existing) return existing;
  const size = opts.size ?? turntableSizeFor(vol);
  if (!Number.isInteger(size) || size < 8) {
    throw new RangeError(`turntable cache size must be an integer >= 8, got ${String(size)}`);
  }
  const cast = PLY2D.createTurntableCache(
    (stage, angle, anchorX, anchorY) => {
      const rotation = PLY2D.rotZXY(angle, 0, 0);
      const [px, py, pz] = vol.pivot;
      PLY2D.drawVolumeInverse(
        stage,
        vol,
        {
          M: rotation,
          bx: -(rotation[0] * px + rotation[1] * py + rotation[2] * pz),
          by: -(rotation[3] * px + rotation[4] * py + rotation[5] * pz),
          bz: -(rotation[6] * px + rotation[7] * py + rotation[8] * pz),
          partId: 1,
        },
        {
          originX: anchorX,
          originY: anchorY,
          squash: STACK_SQUASH,
          lift: STACK_LIFT,
          light: STACK_LIGHT,
        }
      );
    },
    {
      steps: TURNTABLE_STEPS,
      size,
      outline: true,
      outlineOpts: STACK_OUTLINE_OPTS,
    }
  );
  caches.set(vol, cast);
  return cast;
}
