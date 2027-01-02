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
import { type CharacterView, hexFromToken } from "./office-scene-types";

const EMPTY_SCOPE: ReadonlySet<string> = new Set<string>();
const HALO_CLUSTER_DIST = 148;
const HALO_CLUSTER_DIST_SQ = HALO_CLUSTER_DIST * HALO_CLUSTER_DIST;
const HALO_PAD_X = 25;
const HALO_PAD_TOP = 20;
const HALO_PAD_BOTTOM = 11;

export interface ConversationHaloPoint {
  x: number;
  y: number;
  id: string;
}

export interface ConversationHaloCluster {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
}

export interface ConversationHaloCache {
  points: ConversationHaloPoint[];
  visited: boolean[];
  queue: number[];
  clusters: ConversationHaloCluster[];
  centroids: Array<{ x: number; y: number }>;
  edges: Array<[number, number, number, number]>;
  clusterCount: number;
  edgeCount: number;
  dirty: boolean;
}

export function makeConversationHaloCache(): ConversationHaloCache {
  return {
    points: [],
    visited: [],
    queue: [],
    clusters: [],
    centroids: [],
    edges: [],
    clusterCount: 0,
    edgeCount: 0,
    dirty: false,
  };
}

function sameEdgeCoords(
  existing: [number, number, number, number] | undefined,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  return !!existing && existing[0] === x1 && existing[1] === y1 && existing[2] === x2 && existing[3] === y2;
}

/**
 * Gather-style shared glowing dashed green floor aura wrapping connected
 * voice-scope participants beneath their feet. Proximity clusters keep nearby
 * peers inside one smooth stadium pill and link separated clusters with a
 * soft dashed emerald connector. Allocation-free after warm-up.
 */
export function drawConversationHaloOverlay(
  g: CanvasGraphics,
  state: ClientState,
  avatars: ReadonlyMap<string, CharacterView>,
  overviewMode: boolean,
  timeMs: number,
  cache: ConversationHaloCache,
  reducedMotion: boolean = prefersReducedMotion()
): void {
  g.clear();
  if (overviewMode) {
    cache.points.length = 0;
    cache.clusterCount = 0;
    cache.edgeCount = 0;
    return;
  }
  const meId = state.meId ?? "";
  if (!meId) {
    cache.points.length = 0;
    cache.clusterCount = 0;
    cache.edgeCount = 0;
    return;
  }
  const myScope = state.scopeOf.get(meId) ?? EMPTY_SCOPE;
  if (myScope.size === 0) {
    cache.points.length = 0;
    cache.clusterCount = 0;
    cache.edgeCount = 0;
    return;
  }

  const pts = cache.points;
  const oldLen = pts.length;
  let count = 0;
  let changed = false;
  const pushPoint = (id: string, rawX: number, rawY: number): void => {
    const x = Math.round(rawX);
    const y = Math.round(rawY);
    if (count === oldLen) changed = true;
    const existing = pts[count];
    if (existing) {
      if (existing.id !== id || existing.x !== x || existing.y !== y) changed = true;
      existing.id = id;
      existing.x = x;
      existing.y = y;
    } else {
      pts.push({ id, x, y });
      changed = true;
    }
    count++;
  };

  // Use interpolated display feet from CharacterView whenever available so the
  // floor pill glides at 60 fps alongside walking/seated Characters.
  const myView = avatars.get(meId);
  if (myView) {
    const fx = myView.pose.seated ? myView.pose.seated.sx : myView.pose.x;
    const fy = myView.pose.seated ? myView.pose.seated.sy : myView.pose.y;
    pushPoint(meId, fx, fy);
  } else {
    pushPoint(meId, state.meX, state.meY);
  }
  for (const id of myScope) {
    if (id === meId) continue;
    const view = avatars.get(id);
    if (view) {
      const fx = view.pose.seated ? view.pose.seated.sx : view.pose.x;
      const fy = view.pose.seated ? view.pose.seated.sy : view.pose.y;
      pushPoint(id, fx, fy);
      continue;
    }
    const p = state.participants.get(id);
    if (p) pushPoint(id, p.x, p.y);
  }

  if (count !== oldLen) changed = true;
  if (count < 2) {
    pts.length = count;
    cache.clusterCount = 0;
    cache.edgeCount = 0;
    return;
  }
  pts.length = count;

  if (changed || cache.clusterCount === 0) {
    const visited = cache.visited;
    const queue = cache.queue;
    for (let i = 0; i < count; i++) visited[i] = false;
    let clusterCount = 0;
    for (let start = 0; start < count; start++) {
      if (visited[start]) continue;
      let qHead = 0;
      let qTail = 0;
      visited[start] = true;
      queue[qTail++] = start;
      const first = pts[start]!;
      let minX = first.x;
      let maxX = first.x;
      let minY = first.y;
      let maxY = first.y;
      while (qHead < qTail) {
        const cur = pts[queue[qHead++]!]!;
        if (cur.x < minX) minX = cur.x;
        if (cur.x > maxX) maxX = cur.x;
        if (cur.y < minY) minY = cur.y;
        if (cur.y > maxY) maxY = cur.y;
        for (let j = 0; j < count; j++) {
          if (visited[j]) continue;
          const other = pts[j]!;
          const dx = cur.x - other.x;
          const dy = cur.y - other.y;
          if (dx * dx + dy * dy <= HALO_CLUSTER_DIST_SQ) {
            visited[j] = true;
            queue[qTail++] = j;
          }
        }
      }
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const existing = cache.clusters[clusterCount];
      if (existing) {
        existing.minX = minX;
        existing.maxX = maxX;
        existing.minY = minY;
        existing.maxY = maxY;
        existing.cx = cx;
        existing.cy = cy;
      } else {
        cache.clusters.push({ minX, maxX, minY, maxY, cx, cy });
      }
      clusterCount++;
    }
    cache.clusterCount = clusterCount;

    let edgeCount = 0;
    if (clusterCount >= 2) {
      const centroids = cache.centroids;
      centroids.length = clusterCount;
      for (let i = 0; i < clusterCount; i++) {
        const c = cache.clusters[i]!;
        const existing = centroids[i];
        if (existing) {
          existing.x = c.cx;
          existing.y = c.cy;
        } else {
          centroids[i] = { x: c.cx, y: c.cy };
        }
      }
      const mst = minimumSpanningEdges(centroids);
      edgeCount = mst.length;
      for (let i = 0; i < edgeCount; i++) {
        const [x1, y1, x2, y2] = mst[i]!;
        if (!sameEdgeCoords(cache.edges[i], x1, y1, x2, y2)) {
          if (cache.edges[i]) {
            cache.edges[i]![0] = x1;
            cache.edges[i]![1] = y1;
            cache.edges[i]![2] = x2;
            cache.edges[i]![3] = y2;
          } else {
            cache.edges.push([x1, y1, x2, y2]);
          }
        }
      }
    }
    cache.edgeCount = edgeCount;
  }

  const t = timeMs / 1000;
  const pulse = reducedMotion ? 0.92 : 0.78 + 0.22 * ((Math.sin(t * 2.2) + 1) / 2);
  const dashOffset = reducedMotion ? 0 : (t * 14) % 13;

  // Faint emerald dashed connector only when peers in the same voice scope are
  // spread far enough apart to form separate floor pills.
  if (cache.edgeCount > 0) {
    g.lineStyle(2, 0x22d35a, reducedMotion ? 0.5 : 0.44 + 0.14 * pulse);
    for (let i = 0; i < cache.edgeCount; i++) {
      const [x1, y1, x2, y2] = cache.edges[i]!;
      if (reducedMotion) {
        g.lineBetween(x1, y1, x2, y2);
        continue;
      }
      const len = Math.hypot(x2 - x1, y2 - y1);
      const dash = 8;
      const gap = 7;
      const off = (t * 24) % (dash + gap);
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

  for (let i = 0; i < cache.clusterCount; i++) {
    const c = cache.clusters[i]!;
    const x = c.minX - HALO_PAD_X;
    const y = c.minY - HALO_PAD_TOP;
    const w = c.maxX - c.minX + HALO_PAD_X * 2;
    const h = c.maxY - c.minY + HALO_PAD_TOP + HALO_PAD_BOTTOM;
    g.haloPill(x, y, w, h, pulse, dashOffset);
  }
}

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
  const inTree = new Uint8Array(n);
  const minDistSq = new Float64Array(n);
  const parent = new Int32Array(n);
  minDistSq.fill(Infinity);
  parent.fill(-1);
  inTree[0] = 1;
  const p0 = pts[0]!;
  for (let j = 1; j < n; j++) {
    const pj = pts[j]!;
    const dx = p0.x - pj.x;
    const dy = p0.y - pj.y;
    minDistSq[j] = dx * dx + dy * dy;
    parent[j] = 0;
  }
  const edges: Array<[number, number, number, number]> = [];
  for (let r = 1; r < n; r++) {
    let best = -1;
    let bd = Infinity;
    for (let j = 1; j < n; j++) {
      if (inTree[j]) continue;
      const d = minDistSq[j]!;
      if (d < bd) {
        bd = d;
        best = j;
      }
    }
    if (best < 0) break;
    inTree[best] = 1;
    const from = parent[best]!;
    const pf = pts[from]!;
    const pb = pts[best]!;
    edges.push([pf.x, pf.y, pb.x, pb.y]);
    for (let j = 1; j < n; j++) {
      if (inTree[j]) continue;
      const pj = pts[j]!;
      const dx = pb.x - pj.x;
      const dy = pb.y - pj.y;
      const d = dx * dx + dy * dy;
      if (d < minDistSq[j]!) {
        minDistSq[j] = d;
        parent[j] = best;
      }
    }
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
