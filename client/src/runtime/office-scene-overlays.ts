// World-space Graphics overlays owned by OfficeScene: run dust, the link tree
// between open-floor conversants, and hover/target markers. Split out so the
// scene keeps orchestration and per-frame wiring rather than pixel loops.

import type { CanvasGraphics } from "./canvas-graphics";
import { type Region, regionOf } from "../map";
import {
  type ComposedMap,
  RunDustSystem,
  type RunDustSpan,
  groundDepthFor,
  puffSpans,
  wallFaceDepthForMapPixel,
} from "../map/stack";
import { CHARACTER_DEPTH_BIAS } from "../map/stack/characterCompositor";
import type { CharacterController } from "../map/stack/characterController";
import type { SeatFixture } from "../map/stack";
import type { ClientState } from "../state";
import { prefersReducedMotion } from "../interaction";
import { hexFromToken } from "./office-scene-types";

const EMPTY_SCOPE: ReadonlySet<string> = new Set<string>();

/** Reusable scratch buffers for the per-frame overlay hot path. */
export interface OverlayScratch {
  wallRows: Map<number, number>;
  spans: RunDustSpan[];
}

export function makeOverlayScratch(): OverlayScratch {
  return { wallRows: new Map<number, number>(), spans: [] };
}

/** Voxel-crisp running-dust puffs, occluded by the composed prop/wall z-buffer.
 * Arguments stay positional and scratch buffers are reused so the per-frame
 * overlay path allocates nothing once warmed. */
export function drawRunDustOverlay(
  g: CanvasGraphics | null,
  overviewMode: boolean,
  composed: ComposedMap | null,
  runDust: RunDustSystem,
  mapW: number,
  mapH: number,
  propZ: Float32Array,
  scratch: OverlayScratch = makeOverlayScratch()
): void {
  if (!g) return;
  g.clear();
  if (overviewMode || !composed || runDust.length === 0) return;
  const wallOcc = composed.wallOcclusion;
  const cameraDepth = composed.scene.cameraDepthOf;
  const wallRowCache = scratch.wallRows;
  const spans = scratch.spans;
  for (const puff of runDust.puffs) {
    const puffDepth = groundDepthFor(puff.depthY, mapH, cameraDepth) + CHARACTER_DEPTH_BIAS;
    puffSpans(puff, spans);
    for (let s = 0; s < spans.length; s++) {
      const span = spans[s]!;
      let runStart = -1;
      for (let k = 0; k < span.w; k++) {
        const mx = span.x + k;
        const my = span.y;
        let hidden = true;
        if (mx >= 0 && my >= 0 && mx < mapW && my < mapH) {
          const idx = my * mapW + mx;
          hidden = propZ[idx] >= puffDepth;
          if (!hidden) {
            const faceId = wallOcc.faceAt[idx];
            if (faceId !== 0) {
              const key = my * 256 + faceId;
              let wallDepth = wallRowCache.get(key);
              if (wallDepth === undefined) {
                wallDepth = wallFaceDepthForMapPixel(
                  wallOcc.faces[faceId - 1],
                  my,
                  mapH,
                  cameraDepth
                );
                wallRowCache.set(key, wallDepth);
              }
              if (puffDepth <= wallDepth) hidden = true;
            }
          }
        }
        if (!hidden && runStart < 0) {
          runStart = mx;
        } else if (hidden && runStart >= 0) {
          g.fillStyle(span.hex, 1);
          g.fillRect(runStart, span.y, mx - runStart, 1);
          runStart = -1;
        }
      }
      if (runStart >= 0) {
        g.fillStyle(span.hex, 1);
        g.fillRect(runStart, span.y, span.x + span.w - runStart, 1);
      }
    }
  }
}

export interface LinkTreePoint {
  x: number;
  y: number;
  id: string;
}

export interface LinkTreeCache {
  fingerprint: string;
  edges: Array<[number, number, number, number]>;
  /** Reusable point objects for the per-frame fingerprint/MST input. */
  points: LinkTreePoint[];
}

export function makeLinkTreeCache(): LinkTreeCache {
  return { fingerprint: "", edges: [], points: [] };
}

/** Gold link tree connecting open-floor conversants (dashed unless reduced motion). */
export function drawLinkTreeOverlay(
  g: CanvasGraphics,
  state: ClientState,
  regions: readonly Region[],
  timeMs: number,
  cache: LinkTreeCache,
  reducedMotion: boolean = prefersReducedMotion()
): void {
  g.clear();
  const meId = state.meId ?? "";
  const myScope = state.scopeOf.get(meId) ?? EMPTY_SCOPE;
  const pts = cache.points;
  const oldLength = pts.length;
  let count = 0;
  let changed = false;
  const pushPoint = (id: string, x: number, y: number) => {
    if (count === oldLength) changed = true;
    const existing = pts[count];
    if (existing) {
      if (
        existing.id !== id ||
        Math.round(existing.x) !== Math.round(x) ||
        Math.round(existing.y) !== Math.round(y)
      ) {
        changed = true;
      }
      existing.id = id;
      existing.x = x;
      existing.y = y;
    } else {
      pts.push({ id, x, y });
      changed = true;
    }
    count++;
  };
  // Self uses the authoritative local position (the server never echoes normal
  // moves back onto our Participant row).
  if (meId && !regionOf(regions, state.meX, state.meY)) {
    pushPoint(meId, state.meX, state.meY);
  }
  for (const [id, p] of state.participants) {
    if (id === meId) continue;
    if (!regionOf(regions, p.x, p.y) && myScope.has(id)) {
      pushPoint(id, p.x, p.y);
    }
  }
  if (count !== oldLength) changed = true;
  if (count < 2) {
    pts.length = count;
    if (cache.fingerprint !== "" || cache.edges.length) changed = true;
    cache.fingerprint = "";
    cache.edges.length = 0;
    return;
  }
  pts.length = count;
  if (changed) {
    cache.fingerprint = "v";
    const edges = minimumSpanningEdges(pts);
    cache.edges.length = edges.length;
    for (let i = 0; i < edges.length; i++) cache.edges[i] = edges[i]!;
  }
  if (reducedMotion) {
    g.lineStyle(2, 0xc9973e, 0.62);
    for (const [x1, y1, x2, y2] of cache.edges) g.lineBetween(x1, y1, x2, y2);
    return;
  }
  const t = timeMs / 1000;
  g.lineStyle(2, 0xc9973e, 0.6);
  for (const [x1, y1, x2, y2] of cache.edges) {
    const len = Math.hypot(x2 - x1, y2 - y1);
    const dash = 9;
    const gap = 7;
    const off = (t * 34) % (dash + gap);
    for (let s = -off; s < len; s += dash + gap) {
      const a = Math.max(0, Math.min(1, s / len));
      const b = Math.max(0, Math.min(1, (s + dash) / len));
      g.lineBetween(
        x1 + (x2 - x1) * a,
        y1 + (y2 - y1) * a,
        x1 + (x2 - x1) * b,
        y1 + (y2 - y1) * b
      );
    }
  }
}

/** Prim-style nearest-vertex tree seeded at pts[0] (ties keep first discovery). */
export function minimumSpanningEdges(
  pts: ReadonlyArray<{ x: number; y: number }>
): Array<[number, number, number, number]> {
  const n = pts.length;
  if (n < 2) return [];
  const inTree = new Array<boolean>(n).fill(false);
  inTree[0] = true;
  const edges: Array<[number, number, number, number]> = [];
  for (let r = 1; r < n; r++) {
    let best = -1;
    let bx = 0;
    let by = 0;
    let bd = Infinity;
    for (let i = 0; i < n; i++) {
      if (!inTree[i]) continue;
      for (let j = 0; j < n; j++) {
        if (inTree[j]) continue;
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        if (d < bd) {
          bd = d;
          best = j;
          bx = pts[i].x;
          by = pts[i].y;
        }
      }
    }
    if (best < 0) break;
    inTree[best] = true;
    edges.push([bx, by, pts[best].x, pts[best].y]);
  }
  return edges;
}

/** Seat hover brackets + click-to-walk destination cross. */
export function drawTargetMarkerOverlay(
  g: CanvasGraphics | null,
  hoveredSeat: SeatFixture | null,
  controller: CharacterController | null
): void {
  if (!g) return;
  g.clear();
  // Seat hover affordance: static high-contrast hard-pixel corner brackets
  // (never colour-only: pointer cursor + optional tooltip label accompany it;
  // static under reduced motion, no pulse loop).
  const hover = hoveredSeat;
  if (hover) {
    const r = Math.max(10, Math.round(hover.hitR));
    const x0 = Math.round(hover.sx) - r;
    const x1 = Math.round(hover.sx) + r;
    const y0 = Math.round(hover.sy) - r;
    const y1 = Math.round(hover.sy) + r;
    const arm = 7;
    const thick = 2;
    g.fillStyle(hexFromToken("brass"), 1);
    for (const [cx, cy, sx, sy] of [
      [x0, y0, 1, 1],
      [x1, y0, -1, 1],
      [x0, y1, 1, -1],
      [x1, y1, -1, -1],
    ]) {
      const lx = sx > 0 ? cx : cx - arm + 1;
      const ly = sy > 0 ? cy : cy - arm + 1;
      g.fillRect(lx, sy > 0 ? cy : cy - thick + 1, arm, thick);
      g.fillRect(sx > 0 ? cx : cx - thick + 1, ly, thick, arm);
    }
  }
  if (!controller) return;
  const t = controller.getTarget();
  if (!t) return;
  const tx = Math.round(t.x);
  const ty = Math.round(t.y);
  g.fillStyle(hexFromToken("ink"), 1);
  g.fillRect(tx - 1, ty - 4, 3, 9);
  g.fillRect(tx - 4, ty - 1, 9, 3);
  g.fillStyle(hexFromToken("brass"), 1);
  g.fillRect(tx, ty - 2, 1, 5);
  g.fillRect(tx - 2, ty, 5, 1);
}
