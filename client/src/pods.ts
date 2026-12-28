// Private pod helpers: distance to a locked pod's border + whether the
// local participant may knock. Pure and framework-free for HUD + tests.

import { LIMITS } from "./wire";
import type { ClaimWire } from "./wire";

export const POD_KNOCK_RADIUS = LIMITS.podKnockRadius;

export interface PodRegionRect {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LockedPodTarget {
  regionId: string;
  ownerName: string;
}

/** Shortest distance from a point to the Region's rectangle (0 inside). */
export function rectDistance(x: number, y: number, rect: PodRegionRect): number {
  const dx = Math.max(rect.x - x, 0, x - (rect.x + rect.w));
  const dy = Math.max(rect.y - y, 0, y - (rect.y + rect.h));
  return Math.hypot(dx, dy);
}

/**
 * Nearest locked pod the local participant is allowed to knock on (outside,
 * not owner, not admitted, within the shared knock radius). Owner identity is
 * the server-personalized `home` or admitted handle membership; tied pods
 * sort deterministically by region id.
 */
export function nearestLockedPod(
  regions: readonly PodRegionRect[],
  claims: ReadonlyMap<string, ClaimWire>,
  x: number,
  y: number,
  opts: { home: string | null; username: string; radius?: number }
): LockedPodTarget | null {
  const radius = opts.radius ?? POD_KNOCK_RADIUS;
  const byId = new Map(regions.map((r) => [r.id, r]));
  let best: LockedPodTarget | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [regionId, claim] of claims) {
    if (!claim.locked) continue;
    if (claim.regionId !== regionId) continue;
    if (opts.home === regionId) continue;
    const admitted = (claim.admitted ?? []).map((h) => h.toLowerCase());
    const me = (opts.username ?? "").trim().toLowerCase();
    if (me && admitted.includes(me)) continue;
    const rect = byId.get(regionId);
    if (!rect) continue;
    const distance = rectDistance(x, y, rect);
    if (distance > radius) continue;
    if (distance < bestDistance || (distance === bestDistance && regionId < (best?.regionId ?? ""))) {
      bestDistance = distance;
      best = { regionId, ownerName: claim.owner.name };
    }
  }
  return best;
}
