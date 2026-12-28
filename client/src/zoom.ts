// Camera zoom model for the live office.
//
// The office opens at the 1× default detail scale (`ZOOM_DEFAULT`). Anything
// below the default renders as the schematic overview; anything at or above
// it is the diorama at integer art-pixel scales, so sprite pixels stay whole
// screen blocks. The camera may descend below the viewport fit into the
// Gather-style overview (`zoomFloor` = half the fit scale) and climb to 4×.
// Wheel zoom glides smoothly and settles on the nearest stop in this ladder;
// dial/keyboard steps hop between stops.

/** Integer detail levels (1 map pixel = k screen pixels). */
export const INTEGER_ZOOM_LEVELS = [1, 2, 3, 4] as const;
/** Default camera zoom (1×): the office's resting detail level. */
export const ZOOM_DEFAULT = INTEGER_ZOOM_LEVELS[0];
export const ZOOM_MAX = INTEGER_ZOOM_LEVELS[INTEGER_ZOOM_LEVELS.length - 1];
/** Lowest overview zoom as a fraction of the fit scale. */
export const ZOOM_OVERVIEW_FLOOR_RATIO = 0.5;
/** Guard against float noise at the exact 1× snap point. */
const ZOOM_OVERVIEW_EPSILON = 1e-6;

/** Overview floor: below the fit scale, still large enough to read the map. */
export function zoomFloor(fitScale: number): number {
  return fitScale * ZOOM_OVERVIEW_FLOOR_RATIO;
}

/** Any value below the 1× default renders as the schematic overview. */
export function isOverviewZoom(zoom: number): boolean {
  return zoom < ZOOM_DEFAULT - ZOOM_OVERVIEW_EPSILON;
}

/**
 * Ordered zoom stops for the current viewport: overview floor → fit →
 * integer detail stops 1×/2×/3×/4×. The fit stop is kept inside the overview
 * range when the viewport fits below 1×; stops closer than ~0.2% are folded
 * so the 1× default survives near-identical fit/scale values.
 */
export function zoomLadder(fitScale: number): number[] {
  const fit = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;
  const floor = zoomFloor(fit);
  const anchoredFit = Math.min(ZOOM_MAX, Math.max(floor, fit));
  // Keep every reachable integer detail stop (including the 1× default);
  // clamp candidates to the reachable [floor, ZOOM_MAX] range so the ladder
  // never advertises a stop that zoomAt would silently clamp away.
  const stops = [floor, anchoredFit, ...INTEGER_ZOOM_LEVELS]
    .filter((z) => Number.isFinite(z) && z >= floor - 1e-9 && z <= ZOOM_MAX + 1e-9)
    .sort((a, b) => a - b);
  const distinct: number[] = [];
  for (const z of stops) {
    const prev = distinct[distinct.length - 1];
    // Fold near-duplicates (~0.2% / 0.5 mp), but always preserve the 1×
    // default explicitly when a fit stop sits right next to it.
    if (
      prev === undefined ||
      Math.abs(z - prev) > Math.max(0.0005, prev * 0.002)
    ) {
      distinct.push(z);
    } else if (Math.abs(z - ZOOM_DEFAULT) < 1e-9) {
      distinct[distinct.length - 1] = ZOOM_DEFAULT;
    }
  }
  return distinct;
}

/** Nearest stop to an arbitrary (mid-glide) zoom value. */
export function nearestZoomLevel(zoom: number, ladder: readonly number[]): number {
  if (ladder.length === 0) return zoom;
  let best = ladder[0];
  let bestDist = Math.abs(zoom - best);
  for (const level of ladder) {
    const dist = Math.abs(zoom - level);
    if (dist < bestDist) {
      best = level;
      bestDist = dist;
    }
  }
  return best;
}

/** Target stop after one dial/keyboard step from the current zoom. */
export function stepZoomLevel(
  zoom: number,
  dir: 1 | -1,
  ladder: readonly number[]
): number {
  if (ladder.length === 0) return zoom;
  const cur = nearestZoomLevel(zoom, ladder);
  const idx = ladder.indexOf(cur);
  const next = Math.max(0, Math.min(ladder.length - 1, idx + dir));
  return ladder[next];
}

export function zoomAtMax(zoom: number): boolean {
  return zoom >= ZOOM_MAX - 0.001;
}

export function zoomAtMin(zoom: number, fitScale: number): boolean {
  return zoom <= zoomFloor(fitScale) + 0.001;
}

/** Scroll-coordinate limits for an overview camera whose world centre must
 * stay inside the map rectangle (scroll = worldCentre - viewport / 2). */
export interface OverviewScrollLimits {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function overviewScrollLimits(
  viewportW: number,
  viewportH: number,
  mapW: number,
  mapH: number
): OverviewScrollLimits {
  const halfW = viewportW / 2;
  const halfH = viewportH / 2;
  return { minX: -halfW, minY: -halfH, maxX: mapW - halfW, maxY: mapH - halfH };
}

/** Scroll placing the map centre at the viewport centre in overview. */
export function overviewCenterScroll(
  viewportW: number,
  viewportH: number,
  mapW: number,
  mapH: number
): { x: number; y: number } {
  return { x: mapW / 2 - viewportW / 2, y: mapH / 2 - viewportH / 2 };
}

export function clampOverviewScroll(
  scrollX: number,
  scrollY: number,
  viewportW: number,
  viewportH: number,
  mapW: number,
  mapH: number
): { x: number; y: number } {
  const limits = overviewScrollLimits(viewportW, viewportH, mapW, mapH);
  return {
    x: Math.max(limits.minX, Math.min(limits.maxX, scrollX)),
    y: Math.max(limits.minY, Math.min(limits.maxY, scrollY)),
  };
}
