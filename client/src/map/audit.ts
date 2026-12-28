// Hard-edge pixel audit: proves the painted map is pixel-perfect (every
// pixel on the texture is either fully opaque or fully transparent, with
// zero partial-alpha anti-aliasing).

import type { MapDoc } from "./types";
import { paintMap } from "./painter";
import type { StackMapContext } from "./stack/style";

export interface HardEdgeReport {
  width: number;
  height: number;
  opaque: number;
  transparent: number;
  partialAlpha: number;
  distinctColors: number;
  /** True when no 2d context could be obtained (audit not runnable). */
  skipped?: boolean;
}

export function hardEdgeAudit(canvas: HTMLCanvasElement): HardEdgeReport {
  const g = canvas.getContext("2d");
  if (!g) {
    return {
      width: 0,
      height: 0,
      opaque: 0,
      transparent: 0,
      partialAlpha: -1,
      distinctColors: 0,
      skipped: true,
    };
  }
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let opaque = 0;
  let transparent = 0;
  let partial = 0;
  const seen = new Set<string>();
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 0) transparent++;
    else if (a === 255) {
      opaque++;
      seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
    } else partial++;
  }
  return {
    width: canvas.width,
    height: canvas.height,
    opaque,
    transparent,
    partialAlpha: partial,
    distinctColors: seen.size,
  };
}

/** Paint + audit the active StackStyle map. */
export function hardEdgeAuditMap(doc: MapDoc, context?: StackMapContext): HardEdgeReport {
  return hardEdgeAudit(paintMap(doc, context));
}
