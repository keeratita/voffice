// Lazy 16-direction turntable span-sprite cache.
// Uses a fixed 16-step yaw table,
// baked outline pass and per-pixel depth stream. Caches are keyed by the
// built volume identity (WeakMap), so every instance of a kit model shares
// one bake; nothing is eager.

import { PLY2D, type BuiltVolume, type SpanSprite, type TurntableCache } from "./vendor/ply2d";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";
import {
  STACK_LIFT,
  STACK_LIGHT,
  STACK_OUTLINE_OPTS,
  STACK_SQUASH,
  TURNTABLE_STEPS,
} from "./volumes";

const caches = new WeakMap<BuiltVolume, TurntableCache>();
const tabletopCaches = new WeakMap<BuiltVolume, TurntableCache>();

// Outline pixels inherit the depth of the voxel directly above them during
// sprite baking. On a tabletop support at z = support.h - 1, the support pixel
// one row south is closer to the oblique camera (~0.52-0.66 depth), clipping
// the prop's bottom 1px border. Lifting only exposed bottom-edge outline pixels
// keeps body voxels and prop-to-prop sorting exact while grounding tabletop art.
const BOTTOM_OUTLINE_DEPTH_LIFT = 0.75;

function liftBottomOutline(sprite: SpanSprite, outlineCol: number): SpanSprite {
  if (sprite.runCount === 0) return sprite;
  const w = sprite.maxDx - sprite.minDx + 1;
  const h = sprite.maxDy - sprite.minDy + 1;
  const occ = new Uint8Array(w * h);
  for (let r = 0; r < sprite.runCount; r++) {
    const ro = r * 3;
    const row = (sprite.runs[ro] - sprite.minDy) * w;
    const x0 = sprite.runs[ro + 1] - sprite.minDx;
    const len = sprite.runs[ro + 2];
    occ.fill(1, row + x0, row + x0 + len);
  }
  let dz: Float32Array | null = null;
  let off = 0;
  for (let r = 0; r < sprite.runCount; r++) {
    const ro = r * 3;
    const dy = sprite.runs[ro] - sprite.minDy;
    const x0 = sprite.runs[ro + 1] - sprite.minDx;
    const len = sprite.runs[ro + 2];
    for (let i = 0; i < len; i++) {
      const idx = off + i;
      if ((sprite.px[idx] >>> 0) !== outlineCol) continue;
      const hasBelow = dy + 1 < h && occ[(dy + 1) * w + x0 + i] !== 0;
      if (hasBelow) continue;
      if (!dz) dz = new Float32Array(sprite.dz);
      dz[idx] += BOTTOM_OUTLINE_DEPTH_LIFT;
    }
    off += len;
  }
  if (!dz) return sprite;
  return { ...sprite, dz };
}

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
    throw new RangeError(MAP_RUNTIME_ERRORS.turntableCacheSize(size));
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

/** Cache view for tabletop props that lifts exposed bottom-edge outline depth
 * while reusing the underlying turntable bake and telemetry counters. */
export function tabletopCacheFor(vol: BuiltVolume, opts: { size?: number } = {}): TurntableCache {
  const existing = tabletopCaches.get(vol);
  if (existing) return existing;
  const base = cacheFor(vol, opts);
  const lifted = new Map<SpanSprite, SpanSprite>();
  const outlineCol = STACK_OUTLINE_OPTS.outlineCol >>> 0;
  const wrapped: TurntableCache = {
    steps: base.steps,
    get(angleRad: number): SpanSprite {
      const sprite = base.get(angleRad);
      let out = lifted.get(sprite);
      if (!out) {
        out = liftBottomOutline(sprite, outlineCol);
        lifted.set(sprite, out);
      }
      return out;
    },
    clear() {
      lifted.clear();
      base.clear();
    },
    stats: () => base.stats(),
  };
  tabletopCaches.set(vol, wrapped);
  return wrapped;
}
