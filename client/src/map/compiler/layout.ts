// Layout v2 single-source compiler core (pure, deterministic, Node stdlib).
//
// The layout source `maps/layout-v2.json` holds the map definition (rooms, doors,
// props, floor zones, starts) plus a prop catalogue describing collision
// footprints and seat slots. This module deterministically derives:
//   • the shared MapDoc (`maps/office.json`) — rooms/regions/walls/solids
//   • the geometry golden (`maps/geometry-golden.json`) — walls/solids/nav
//   • the client composition fixtures (`maps/layout-fixtures.json`) —
//     floors, props, SOLIDS, seats, anchors, door thresholds, starts
// and enforces layout invariants (counts, single door, one connected
// nav component, collision-safe + routable seats, clear door approaches).

// @ts-nocheck -- internal derivation math ported verbatim from the v2 CLI
// compiler to keep byte-identical output; public API + editor inputs are typed.
import {
  CS,
  R,
  COLLIDER,
  WALL_THICKNESS_DEFAULT,
  SOUTH_CUTAWAY_HEIGHT,
  NORTH_FACE_HEIGHTS,
  DEFAULT_NORTH_FACE_HEIGHT,
  ROOM_DOOR_WIDTHS,
  ROOM_CAPS,
} from "../../contracts/layout-rules.generated.ts";
import { PROP_CATALOG } from "../../contracts/prop-catalog.generated.ts";

export {
  CS,
  R,
  COLLIDER,
  WALL_THICKNESS_DEFAULT,
  SOUTH_CUTAWAY_HEIGHT,
  NORTH_FACE_HEIGHTS,
  DEFAULT_NORTH_FACE_HEIGHT,
};
export const NUMBER_TOLERANCE = 1e-9;

export function roomNorthFaceHeight(rt) {
  return Math.min(rt.h, rt.northFace ?? NORTH_FACE_HEIGHTS[rt.kind] ?? DEFAULT_NORTH_FACE_HEIGHT);
}

// ply2d rotZXY maps model front (0, +1) -> (-sin(yaw), +cos(yaw)) on screen
// (+X east, +Y south): south = 0, north = π, east = -π/2, west = +π/2.
const FACING = {
  south: 0,
  north: Math.PI,
  east: -Math.PI / 2,
  west: Math.PI / 2,
};
// Voxel ground-plane y compression used by the stack projector (0.68).
const SEAT_SQUASH = 0.68;

const FACING_VEC = {
  south: { x: 0, y: 1 },
  north: { x: 0, y: -1 },
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
};

/** Deterministic JSON with sorted object keys, used for the source hash. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

/** Pure synchronous SHA-256 (UTF-8 text) — browser + Node identical. */
export function sha256(text) {
  return sha256Hex(new TextEncoder().encode(text));
}

function sha256Hex(bytes) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const len = bytes.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 9 + 63) >> 6) << 6);
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return [...H].map((n) => n.toString(16).padStart(8, "0")).join("");
}

/** Pure base64 (Uint8Array → RFC 4648 standard) identical to Node Buffer.toString. */
export function toBase64(bytes) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += abc[b0 >> 2];
    out += abc[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? abc[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? abc[b2 & 63] : "=";
  }
  return out;
}

export function prettyJson(value) {
  return `${JSON.stringify(value, null, 1)}\n`;
}

/**
 * Room walls for all four door sides. Walls sit outside the interior rect
 * (x..x+w, y..y+h) and leave one centered door gap on the chosen side.
 */
export function roomWalls(rt, wt, ctx = {}) {
  const { x, y, w, h } = rt;
  const door = rt.door;
  const doorW = rt.doorW ?? 0;
  const bars = [];
  const push = (bx, by, bw, bh) => {
    if (bw > 0 && bh > 0) bars.push({ x: bx, y: by, w: bw, h: bh });
  };
  if (Array.isArray(rt.doors) && rt.doors.length > 0) {
    const doors = rt.doors;
    const cut = (lo, hi, gaps) => {
      let out = [[lo, hi]];
      for (const [g0, g1] of gaps.slice().sort((a, b) => a[0] - b[0])) {
        const next = [];
        for (const [a, b] of out) {
          if (g1 <= a || g0 >= b) { next.push([a, b]); continue; }
          if (g0 > a) next.push([a, g0]);
          if (g1 < b) next.push([g1, b]);
        }
        out = next;
      }
      return out;
    };
    const gaps = (side, center) => doors
      .filter((d) => d.side === side)
      .map((d) => {
        const c = center + (d.offset ?? 0);
        return [c - d.width / 2, c + d.width / 2];
      });
    const northH = roomNorthFaceHeight(rt);
    const touchesOuterNorth = Boolean(ctx.touchesOuterNorth);
    const ny = touchesOuterNorth ? y - wt : y + northH - wt;
    const nh = touchesOuterNorth ? wt + northH : wt;
    const westEdge = x - wt;
    const eastEdge = x + w + wt;
    for (const [a, b] of cut(westEdge, eastEdge, gaps("north", x + w / 2))) push(a, ny, b - a, nh);
    const outwardSouth = !ctx.sharedSouth && !ctx.touchesOuterSouth;
    if (!ctx.sharedSouth) {
      const sy = outwardSouth ? y + h + SOUTH_CUTAWAY_HEIGHT : y + h;
      for (const [a, b] of cut(westEdge, eastEdge, gaps("south", x + w / 2))) push(a, sy, b - a, wt);
    }
    const sideY = ctx.sharedNorth ? y - wt : y;
    const sideBottom = outwardSouth ? y + h + wt + SOUTH_CUTAWAY_HEIGHT : y + h;
    for (const [a, b] of cut(sideY, sideBottom, gaps("west", y + h / 2))) push(x - wt, a, wt, b - a);
    for (const [a, b] of cut(sideY, sideBottom, gaps("east", y + h / 2))) push(x + w, a, wt, b - a);
    return bars;
  }
  const hasDoor = Boolean(door);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = doorW / 2;
  const dy = doorW / 2;
  const northH = roomNorthFaceHeight(rt);
  // Floor-level horizontal wall collision is `wt` (7px) at the wall's base so
  // Characters walk behind tall 40px walls on shared walls (e.g. Pod 5 behind
  // Pod 6's north wall) as well as non-shared south walls. Rooms flush against
  // the outer north bar keep a solid `wt + northH` north slab (no dead pocket).
  const touchesOuterNorth = Boolean(ctx.touchesOuterNorth);
  const ny = touchesOuterNorth ? y - wt : y + northH - wt;
  const nh = touchesOuterNorth ? wt + northH : wt;
  if (hasDoor && door === "north") {
    push(x - wt, ny, cx - dx - (x - wt), nh);
    push(cx + dx, ny, x + w + wt - (cx + dx), nh);
  } else {
    push(x - wt, ny, w + 2 * wt, nh);
  }
  const outwardSouth = !ctx.sharedSouth && !ctx.touchesOuterSouth;
  if (!ctx.sharedSouth) {
    const sy = outwardSouth ? y + h + SOUTH_CUTAWAY_HEIGHT : y + h;
    if (hasDoor && door === "south") {
      push(x - wt, sy, cx - dx - (x - wt), wt);
      push(cx + dx, sy, x + w + wt - (cx + dx), wt);
    } else {
      push(x - wt, sy, w + 2 * wt, wt);
    }
  }
  const sideY = ctx.sharedNorth ? y - wt : y;
  const sideBottom = outwardSouth ? y + h + wt + SOUTH_CUTAWAY_HEIGHT : y + h;
  if (hasDoor && door === "west") {
    push(x - wt, sideY, wt, cy - dy - sideY);
    push(x - wt, cy + dy, wt, sideBottom - (cy + dy));
  } else {
    push(x - wt, sideY, wt, sideBottom - sideY);
  }
  if (hasDoor && door === "east") {
    push(x + w, sideY, wt, cy - dy - sideY);
    push(x + w, cy + dy, wt, sideBottom - (cy + dy));
  } else {
    push(x + w, sideY, wt, sideBottom - sideY);
  }
  return bars;
}

export function deriveWallsFromDoc(doc) {
  const wt = doc.wallThickness;
  const walls = doc.bars.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h }));
  const innerNorth = doc.bars.length
    ? Math.min(...doc.bars.map((b) => b.y + b.h))
    : Number.NEGATIVE_INFINITY;
  const innerSouth = doc.bars.length
    ? Math.max(...doc.bars.filter((b) => b.y > innerNorth).map((b) => b.y))
    : Number.POSITIVE_INFINITY;
  const sharedSouth = new Set();
  const sharedNorth = new Set();
  for (const a of doc.rooms) {
    for (const b of doc.rooms) {
      if (a === b) continue;
      const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (xOverlap > 0 && Math.abs(b.y - (a.y + a.h) - wt) <= 1) {
        sharedSouth.add(a.id);
        sharedNorth.add(b.id);
      }
    }
  }
  for (const rt of doc.rooms) {
    walls.push(
      ...roomWalls(rt, wt, {
        touchesOuterNorth: rt.y <= innerNorth + 1,
        touchesOuterSouth: rt.y + rt.h >= innerSouth - 1,
        sharedSouth: sharedSouth.has(rt.id),
        sharedNorth: sharedNorth.has(rt.id),
      })
    );
  }
  for (const seg of doc.wallSegments ?? []) {
    walls.push({ x: seg.x, y: seg.y, w: seg.w, h: seg.h });
  }
  return walls;
}

/** Circle-vs-rect collision, identical to the server and the client geometry. */
export function circleBlocked(rects, x, y, r) {
  for (const w of rects) {
    const cx = Math.max(w.x, Math.min(x, w.x + w.w));
    const cy = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy < r * r) return true;
  }
  return false;
}

export function rectIntersects(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function pointInRect(p, r, tolerance = 0) {
  return (
    p.x >= r.x - tolerance &&
    p.x <= r.x + r.w + tolerance &&
    p.y >= r.y - tolerance &&
    p.y <= r.y + r.h + tolerance
  );
}

/** Concave/convex cell grid identical to the client/server nav derivation. */
export function navGrid(rects, width, height, cs = CS, inflate = R) {
  const nx = Math.ceil(width / cs);
  const ny = Math.ceil(height / cs);
  const cells = new Uint8Array(nx * ny);
  for (let gy = 0; gy < ny; gy++) {
    for (let gx = 0; gx < nx; gx++) {
      const cx = gx * cs;
      const cy = gy * cs;
      for (const w of rects) {
        if (
          Math.max(w.x - inflate, cx) < Math.min(w.x + w.w + inflate, cx + cs) &&
          Math.max(w.y - inflate, cy) < Math.min(w.y + w.h + inflate, cy + cs)
        ) {
          cells[gy * nx + gx] = 1;
          break;
        }
      }
    }
  }
  return { nx, ny, cells };
}

/** Number of 4-connected walkable components (0 = blocked, 1 = free). */
export function navComponents(grid) {
  const { nx, ny, cells } = grid;
  const seen = new Uint8Array(cells.length);
  const components = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] !== 0 || seen[i]) continue;
    const queue = [i];
    seen[i] = 1;
    let head = 0;
    const cellsInComp = [];
    while (head < queue.length) {
      const cur = queue[head++];
      cellsInComp.push(cur);
      const gx = cur % nx;
      const gy = (cur - gx) / nx;
      for (const [ox, oy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const x2 = gx + ox;
        const y2 = gy + oy;
        if (x2 < 0 || y2 < 0 || x2 >= nx || y2 >= ny) continue;
        const ni = y2 * nx + x2;
        if (cells[ni] !== 0 || seen[ni]) continue;
        seen[ni] = 1;
        queue.push(ni);
      }
    }
    components.push(cellsInComp);
  }
  return components;
}

export function cellOfPoint(point, cs = CS) {
  return { gx: Math.floor(point.x / cs), gy: Math.floor(point.y / cs) };
}

export function cellContains(grid, point, cs = CS) {
  const { gx, gy } = cellOfPoint(point, cs);
  return gx >= 0 && gy >= 0 && gx < grid.nx && gy < grid.ny;
}

/**
 * A* route with the goal-cell endpoint exemption: the exact
 * target point must be collision-free with the character radius, but the
 * target nav cell may be blocked by clearance padding. Intermediate cells
 * must be free; the final waypoint is the exact target.
 */
export function findRoute(collision, width, height, start, target, opts = {}) {
  const grid = opts.grid ?? navGrid(collision, width, height);
  const cs = CS;
  const radius = opts.radius ?? COLLIDER;
  if (!pointInsideWalkableBounds(start, collision, grid)) return null;
  if (circleBlocked(collision, target.x, target.y, radius)) return null;
  const free = (gx, gy) =>
    gx >= 0 && gy >= 0 && gx < grid.nx && gy < grid.ny && grid.cells[gy * grid.nx + gx] === 0;
  const s = cellOfPoint(start, cs);
  let sgx = s.gx;
  let sgy = s.gy;
  if (!free(sgx, sgy)) {
    const snapped = nearestFreeCell(grid, sgx, sgy);
    if (!snapped) return null;
    sgx = snapped.gx;
    sgy = snapped.gy;
  }
  const t = cellOfPoint(target, cs);
  const tgx = t.gx;
  const tgy = t.gy;
  if (tgx < 0 || tgy < 0 || tgx >= grid.nx || tgy >= grid.ny) return null;
  const inBoundsCell = (gx, gy) => gx >= 0 && gy >= 0 && gx < grid.nx && gy < grid.ny;
  const key = (gx, gy) => gy * grid.nx + gx;
  const startKey = key(sgx, sgy);
  const goalKey = key(tgx, tgy);
  const INF = Infinity;
  const gScore = new Float64Array(grid.nx * grid.ny).fill(INF);
  const came = new Int32Array(grid.nx * grid.ny).fill(-1);
  const closed = new Uint8Array(grid.nx * grid.ny);
  const heap = new MinHeap();
  const heuristic = (gx, gy) => {
    const dx = Math.abs(gx - tgx);
    const dy = Math.abs(gy - tgy);
    return Math.max(dx, dy) + 0.41 * Math.min(dx, dy);
  };
  gScore[startKey] = 0;
  heap.push(heuristic(sgx, sgy), startKey);
  let found = false;
  let guard = 0;
  while (heap.size() && guard++ < 400_000) {
    const { key: ck } = heap.pop();
    if (closed[ck]) continue;
    closed[ck] = 1;
    if (ck === goalKey) {
      found = true;
      break;
    }
    const cgx = ck % grid.nx;
    const cgy = (ck - cgx) / grid.nx;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (ox === 0 && oy === 0) continue;
        const ngx = cgx + ox;
        const ngy = cgy + oy;
        if (!inBoundsCell(ngx, ngy)) continue;
        const isGoal = ngx === tgx && ngy === tgy;
        if (!isGoal && !free(ngx, ngy)) continue;
        if (ox !== 0 && oy !== 0) {
          // no corner cuts
          if (!free(cgx + ox, cgy) || !free(cgx, cgy + oy)) continue;
        }
        const nk = key(ngx, ngy);
        if (closed[nk]) continue;
        const step = ox !== 0 && oy !== 0 ? Math.SQRT2 : 1;
        const ng = gScore[ck] + step;
        if (ng < gScore[nk]) {
          gScore[nk] = ng;
          came[nk] = ck;
          heap.push(ng + heuristic(ngx, ngy), nk);
        }
      }
    }
  }
  if (!found) return null;
  // reconstruct cell centres, then replace the goal cell with the exact target
  const cellsPath = [];
  let cur = goalKey;
  let steps = 0;
  while (cur !== -1 && steps++ < 100_000) {
    cellsPath.push(cur);
    if (cur === startKey) break;
    cur = came[cur];
  }
  if (cellsPath[cellsPath.length - 1] !== startKey) return null;
  cellsPath.reverse();
  const pts = [];
  for (const ck of cellsPath) {
    const gx = ck % grid.nx;
    const gy = (ck - gx) / grid.nx;
    pts.push({ x: gx * cs + cs / 2, y: gy * cs + cs / 2 });
  }
  // The goal cell may be blocked; always finish at the exact target point.
  if (pts.length && pts[pts.length - 1].x === tgx * cs + cs / 2 && pts[pts.length - 1].y === tgy * cs + cs / 2) {
    pts.pop();
  }
  pts.push({ x: target.x, y: target.y });
  return pts;
}

function pointInsideWalkableBounds(point, collision, grid) {
  // Outer wall slabs make every outside point collision-blocked; this keeps
  // the explicit guard symmetric with server bounds.
  if (point.x < 0 || point.y < 0 || point.x > grid.nx * CS || point.y > grid.ny * CS) return false;
  return !circleBlocked(collision, point.x, point.y, COLLIDER);
}

function nearestFreeCell(grid, gx, gy) {
  const seen = new Set();
  const q = [[gx, gy]];
  seen.add(`${gx},${gy}`);
  for (let head = 0; head < q.length; head++) {
    const [cx, cy] = q[head];
    if (cx >= 0 && cy >= 0 && cx < grid.nx && cy < grid.ny && grid.cells[cy * grid.nx + cx] === 0) {
      return { gx: cx, gy: cy };
    }
    for (const [ox, oy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const nx = cx + ox;
      const ny = cy + oy;
      const k = `${nx},${ny}`;
      if (seen.has(k)) continue;
      seen.add(k);
      q.push([nx, ny]);
    }
  }
  return null;
}

class MinHeap {
  constructor() {
    this.items = [];
  }
  size() {
    return this.items.length;
  }
  push(f, key) {
    const a = this.items;
    let i = a.length;
    a.push({ f, key });
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

export function lineClear(collision, a, b, radius = COLLIDER) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  const steps = Math.max(2, Math.ceil(d / 8));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (circleBlocked(collision, a.x + dx * t, a.y + dy * t, radius)) return false;
  }
  return true;
}

/**
 * Compile the versioned layout source into MapDoc, golden, fixtures and
 * audit summaries. Throws on any invariant violation (fail fast).
 * @param {any} spec
 * @param {{strict?: boolean, profile?: string}} [opts]
 */
export function compileLayout(spec: any, { strict = true, profile }: { strict?: boolean; profile?: string } = {}) {
  validateSpecShape(spec);
  const schemaVersion = spec.schema === "voffice-layout/3" ? 3 : 2;
  const auditProfile = profile ?? spec.meta?.profile ?? (schemaVersion === 3 ? "custom" : "voffice-layout-v4");
  const isCustom = auditProfile === "custom";
  const { size, wallThickness: wt } = spec;
  const errors = [];
  const require = (cond, msg) => {
    if (!cond) errors.push(msg);
  };
  const frame = spec.frame ?? null;
  const frameMargin = frame ? frame.margin ?? 0 : 0;
  const frameThickness = frame ? frame.thickness ?? 0 : 0;
  const exterior = frameMargin + frameThickness;
  const bars = Array.isArray(spec.bars)
    ? spec.bars.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h }))
    : frame
      ? [
          { x: 0, y: 0, w: size.w, h: exterior },
          { x: 0, y: size.h - exterior, w: size.w, h: exterior },
          { x: 0, y: 0, w: exterior, h: size.h },
          { x: size.w - exterior, y: 0, w: exterior, h: size.h },
        ]
      : [];
  const inner = frame
    ? { west: exterior, east: size.w - exterior, north: exterior, south: size.h - exterior }
    : { west: 0, east: size.w, north: 0, south: size.h };

  // --- rooms ---------------------------------------------------------------
  const rooms = [];
  const regions = [];
  const seenRoomIds = new Set();
  const roomDoorsById = new Map();
  for (const srcRoom of spec.rooms) {
    const { id, kind, x, y, w, h, cap, door, region } = srcRoom;
    if (seenRoomIds.has(id)) {
      errors.push(`duplicate room id ${id}`);
      continue;
    }
    seenRoomIds.add(id);
    const hasDoorsArray = Array.isArray(srcRoom.doors);
    const rawDoors = hasDoorsArray
      ? srcRoom.doors
      : door
        ? [{ side: door.side, width: door.width }]
        : [];
    const normalizedDoors = [];
    for (let di = 0; di < rawDoors.length; di++) {
      const d = rawDoors[di] ?? {};
      if (!["north", "south", "east", "west"].includes(d.side)) {
        errors.push(`room ${id}: bad door side ${d.side}`);
        continue;
      }
      if (!Number.isFinite(d.width) || d.width < 48) {
        errors.push(`room ${id}: door width must be >= 48px`);
        continue;
      }
      if (!Number.isFinite(d.offset ?? 0)) {
        errors.push(`room ${id}: door offset must be finite`);
        continue;
      }
      if (d.connecting && d.width < 64) {
        errors.push(`room ${id}: connecting door must be >= 64px`);
        continue;
      }
      normalizedDoors.push({
        side: d.side,
        width: d.width,
        offset: d.offset ?? 0,
        ...(d.connecting !== undefined ? { connecting: !!d.connecting } : {}),
      });
    }
    const doorSide = normalizedDoors[0]?.side ?? null;
    const doorW = normalizedDoors[0]?.width ?? 0;
    if (!isCustom && doorSide && !["north", "south", "east", "west"].includes(doorSide)) {
      errors.push(`room ${id}: bad door side ${doorSide}`);
    }
    const openArea = srcRoom.openArea === true;
    const roomOut = {
      id, kind, x, y, w, h, cap, door: doorSide, doorW,
      ...(typeof srcRoom.northFace === "number" ? { northFace: srcRoom.northFace } : {}),
      ...(openArea ? { openArea: true } : {}),
    };
    if (hasDoorsArray) {
      roomOut.doors = normalizedDoors.map((d) => ({
        side: d.side,
        width: d.width,
        offset: d.offset,
        ...(d.connecting ? { connecting: true } : {}),
      }));
    }
    roomDoorsById.set(id, normalizedDoors.map((d) => ({
      side: d.side,
      width: d.width,
      offset: d.offset ?? 0,
      connecting: d.connecting ?? (kind === "coffee"),
    })));
    rooms.push(roomOut);
  }
  // Open-area rooms (the coffee shop) are physical architecture only; their
  // interior acts as open floor and is partitioned by wall-less openRegions.
  // Walled room Regions match the walkable floor between each room's north wall
  // base (`y + northFaceHeight`) and its south floor boundary (extending behind
  // a shared lower room's tall north wall up to its 7px base slab).
  for (const rt of rooms) {
    if (rt.openArea) continue;
    const region = spec.regions?.[rt.id];
    const sharedBelow = rooms.find(
      (b) =>
        b !== rt &&
        Math.min(rt.x + rt.w, b.x + b.w) > Math.max(rt.x, b.x) &&
        Math.abs(b.y - (rt.y + rt.h) - wt) <= 1
    );
    const ry = rt.y + roomNorthFaceHeight(rt);
    const touchesOuterSouth = rt.y + rt.h >= inner.south - 1;
    const rBottom = sharedBelow
      ? sharedBelow.y + roomNorthFaceHeight(sharedBelow) - wt
      : touchesOuterSouth
        ? rt.y + rt.h
        : rt.y + rt.h + SOUTH_CUTAWAY_HEIGHT;
    regions.push({
      id: rt.id,
      name: region?.name ?? rt.id,
      roomId: rt.id,
      kind: rt.kind,
      cap: rt.cap,
      x: rt.x,
      y: ry,
      w: rt.w,
      h: rBottom - ry,
      plaque: region?.plaque ?? rt.id.toUpperCase(),
    });
  }
  const counts = countRooms(spec.rooms);
  if (!isCustom) {
    const expectedTotals = spec.programme.totals;
    require(counts.large === expectedTotals.large, `large room total ${counts.large} !== ${expectedTotals.large}`);
    require(
      counts.meeting === expectedTotals.meeting,
      `small meeting room total ${counts.meeting} !== ${expectedTotals.meeting}`
    );
    require(counts.pod === expectedTotals.pod, `office pod total ${counts.pod} !== ${expectedTotals.pod}`);
    require(counts.coffee === expectedTotals.coffee, `coffee shop total ${counts.coffee} !== ${expectedTotals.coffee}`);
    if (expectedTotals.booth !== undefined) {
      require(counts.booth === expectedTotals.booth, `booth total ${counts.booth} !== ${expectedTotals.booth}`);
    }
  }

  // Sides/doors and caps per kind
  const CUSTOM_KINDS = ["pod", "booth", "meeting", "large", "coffee", "open_room"];
  for (const rt of rooms) {
    if (isCustom) {
      require(CUSTOM_KINDS.includes(rt.kind), `room ${rt.id}: unknown kind ${rt.kind}`);
      require(Number.isFinite(rt.cap) && rt.cap >= 0, `room ${rt.id}: cap must be >= 0`);
      for (const dr of roomDoorsById.get(rt.id) ?? []) {
        if (dr.connecting) require(dr.width >= 64, `room ${rt.id}: connecting door must be >= 64px`);
      }
    } else {
      require(
        ROOM_DOOR_WIDTHS[rt.kind] !== undefined,
        `room ${rt.id}: unknown kind ${rt.kind}`
      );
      require(
        rt.cap === ROOM_CAPS[rt.kind],
        `room ${rt.id}: cap ${rt.cap} != ${ROOM_CAPS[rt.kind]}`
      );
      require(
        rt.doorW === ROOM_DOOR_WIDTHS[rt.kind],
        `room ${rt.id}: doorW ${rt.doorW} != ${ROOM_DOOR_WIDTHS[rt.kind]}`
      );
    }
    require(
      rt.x >= inner.west && rt.y >= inner.north && rt.x + rt.w <= inner.east && rt.y + rt.h <= inner.south,
      `room ${rt.id} escapes inner bounds`
    );
  }
  const coffeeRooms = rooms.filter((r) => r.kind === "coffee");
  const coffeeRoom = coffeeRooms[0];
  if (!isCustom) {
    require(coffeeRooms.length === 1, `expected exactly 1 coffee room, got ${coffeeRooms.length}`);
    const coffeeDoors = coffeeRoom ? (roomDoorsById.get(coffeeRoom.id) ?? []).length : 0;
    require(coffeeDoors === 1, `coffee shop must have exactly one connecting door, got ${coffeeDoors}`);
    // no other room may be inside the coffee shop rect / touch its interior
    for (const rt of rooms) {
      if (rt.id === coffeeRoom?.id) continue;
      require(
        !rectIntersects(rt, coffeeRoom),
        `room ${rt.id} collides with coffee shop`
      );
    }
  }

  // --- open (wall-less) regions --------------------------------------------
  // Regions are logical membership areas, not necessarily walled rooms: the
  // red-box rectangles inside the open café floor and public lounges live here.
  const seenRegionIds = new Set(seenRoomIds);
  const openRegionSpecs = Array.isArray(spec.openRegions) ? spec.openRegions : [];
  let openRegionCount = 0;
  for (const src of openRegionSpecs) {
    const id = src?.id;
    if (typeof id !== "string" || !/^[a-z][a-z0-9_]*$/.test(id)) {
      errors.push(`open region ${String(id)}: id must be snake_case starting with a letter`);
      continue;
    }
    if (id.startsWith("pod")) {
      errors.push(`open region ${id}: id must not use the reserved pod claim prefix`);
    }
    if (seenRegionIds.has(id)) {
      errors.push(`duplicate region id ${id}`);
      continue;
    }
    const rect = src?.rect;
    const rectOk =
      rect &&
      ["x", "y", "w", "h"].every((k) => Number.isFinite(rect[k])) &&
      rect.w > 0 &&
      rect.h > 0;
    if (!rectOk) {
      errors.push(`open region ${id}: rect must have finite x, y, w>0, h>0`);
      continue;
    }
    if (
      rect.x < inner.west ||
      rect.y < inner.north ||
      rect.x + rect.w > inner.east ||
      rect.y + rect.h > inner.south
    ) {
      errors.push(`open region ${id} escapes inner bounds`);
    }
    seenRegionIds.add(id);
    const name = typeof src.name === "string" && src.name.trim() ? src.name.trim() : id;
    regions.push({
      id,
      name,
      kind: "open",
      cap: 0,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      plaque:
        typeof src.plaque === "string" && src.plaque.trim()
          ? src.plaque.trim()
          : name.toUpperCase(),
    });
    openRegionCount++;
  }
  // No non-coffee logical Region may enter the coffee architectural footprint
  // (the wall-less café Regions partition its interior instead).
  for (const rg of regions) {
    if (rg.kind === "open") {
      // wall-less café and lounge Regions intentionally carve their own boxes
      continue;
    }
    if (coffeeRoom && rg.roomId !== coffeeRoom?.id && !isCustom) {
      require(!rectIntersects(rg, coffeeRoom), `region ${rg.id} collides with coffee shop`);
    }
  }
  // Membership regions must be disjoint: walled rooms don't touch, and open
  // regions must neither cut across walled rooms nor overlap each other.
  for (let i = 0; i < regions.length; i++) {
    for (let j = i + 1; j < regions.length; j++) {
      const a = regions[i];
      const b = regions[j];
      if (rectIntersects(a, b)) errors.push(`regions overlap: ${a.id} vs ${b.id}`);
    }
  }

  const wallSegments = (Array.isArray(spec.walls) ? spec.walls : []).map((seg, i) => ({
    id: typeof seg.id === "string" && seg.id ? seg.id : `wall_${i + 1}`,
    x: seg.x,
    y: seg.y,
    w: seg.w,
    h: seg.h,
    ...(typeof seg.northFace === "number" ? { northFace: seg.northFace } : {}),
    ...(Array.isArray(seg.doors) && seg.doors.length
      ? { doors: seg.doors.map((d) => ({ offset: d.offset ?? 0, width: d.width })) }
      : {}),
  }));
  const mapDoc = {
    schema: schemaVersion === 3 ? "voffice-map/3" : "voffice-map/2",
    layoutVersion: spec.version ?? schemaVersion,
    ...(schemaVersion === 3 ? { profile: auditProfile } : {}),
    size: { ...size },
    origin: { x: 0, y: 0 },
    wallThickness: wt,
    bars,
    rooms,
    regions,
    ...(wallSegments.length ? { wallSegments } : {}),
    spawn: { x: spec.spawn.x, y: spec.spawn.y },
    solids: [], // filled after props resolve
  };

  const walls = deriveWallsFromDoc(mapDoc);

  // --- props & seats -------------------------------------------------------
  const catalog = spec.propCatalog ?? PROP_CATALOG;
  const actors = [];
  const props = [];
  const solids = [];
  const seats = [];
  const propById = new Map();
  const seatIds = new Set();
  const propsByZone = new Map();

  const getCatalog = (objectName, propId) => {
    const def = catalog[objectName];
    if (!def) {
      errors.push(`prop ${propId}: unknown object ${objectName}`);
      return null;
    }
    return def;
  };

  const addSeat = (prop, slot, slotIndex) => {
    const suffix = slot.suffix ? `-${slot.suffix}` : slotIndex > 0 ? `-${slotIndex + 1}` : "";
    const id = `${prop.id}${suffix}`;
    if (seatIds.has(id)) {
      errors.push(`duplicate seat id ${id}`);
      return;
    }
    seatIds.add(id);
    const facing = prop.facing ?? "south";
    const yaw = FACING[facing];
    const sx = prop.x + (slot.dx ?? 0);
    const sy = prop.y + (slot.dy ?? 0);
    // Seat contact anchors are derived from the prop model's actual cushion
    // top (`seatSurface: {dy, z, backrest}` in the catalog's local south-facing
    // model space) so different-height seats, backrest presence and rotated
    // props align consistently:
    //   local +dy points toward the seat's facing/front after yaw rotation,
    //   screen x uses ground x directly, screen y is squash-compressed and
    //   lifted by the cushion top voxel height z, and `backrest` records
    //   whether backrest voxels rise above z. Legacy slots without a
    //   seatSurface fall back to sitDX/sitDY.
    let sitX = prop.x + (slot.sitDX ?? slot.dx ?? 0);
    let sitY = prop.y + (slot.sitDY ?? -10);
    const surface = slot.seatSurface;
    if (surface) {
      if (!Number.isFinite(surface.dy) || !Number.isFinite(surface.z)) {
        errors.push(`prop ${prop.id}: seatSurface dy/z must be finite numbers`);
      }
      if (surface.backrest !== undefined && typeof surface.backrest !== "boolean") {
        errors.push(`prop ${prop.id}: seatSurface.backrest must be a boolean`);
      }
      const dyLocal = surface.dy ?? 0;
      sitX += -Math.sin(yaw) * dyLocal;
      sitY = prop.y + (slot.dy ?? 0) + Math.cos(yaw) * dyLocal * SEAT_SQUASH - surface.z;
    }
    const sitZ = slot.sitZ ?? (surface ? Math.max(0, surface.z - 12) : 0);
    const surfaceZ = surface ? surface.z : 12 + sitZ;
    const hasBackrest = surface && typeof surface.backrest === "boolean" ? surface.backrest : true;
    const standDistance = slot.standDistance ?? 24;
    // facing direction on screen plane: yaw 0 = south (+y), π = north (-y),
    // π/2 = east (+x), +π/2 = west (-x) per ply2d rotZXY. Front-mode stands
    // in the facing direction; behind-mode stands opposite it.
    const fv = FACING_VEC[facing];
    const dir = slot.standMode === "front" ? 1 : -1;
    const standX = sx + fv.x * dir * standDistance;
    const standY = sy + fv.y * dir * standDistance;
    seats.push({
      id,
      objectId: prop.id,
      label: prop.label ?? slot.label ?? defLabel(prop.object),
      category: slot.category ?? "chair",
      zone: prop.zone,
      sx,
      sy,
      sitX,
      sitY,
      sitZ,
      surfaceZ,
      hasBackrest,
      standX,
      standY,
      yaw,
      facing,
      hitR: slot.hitR ?? 18,
      sitR: slot.sitR ?? 15,
    });
  };

  const surfaceOf = (def) => def.surface ?? "ground";

  for (const a of Array.isArray(spec.actors) ? spec.actors : []) {
    if (!a || typeof a.id !== "string" || !a.id) { errors.push("actor needs id"); continue; }
    if ([a.x, a.y].some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      errors.push(`actor ${a.id}: needs finite x,y`);
      continue;
    }
    actors.push({
      id: a.id,
      object: a.object ?? a.kind ?? "actor",
      actorKind: a.kind ?? a.actorKind ?? a.object ?? "actor",
      name: a.label ?? a.name ?? defLabel(a.kind ?? a.object ?? "actor"),
      zone: a.zone ?? "office",
      x: a.x,
      y: a.y,
      facing: a.facing ?? "south",
    });
  }

  for (const p of spec.props) {
    const def = getCatalog(p.object, p.id);
    if (!def) continue;
    if (propById.has(p.id)) {
      errors.push(`duplicate prop id ${p.id}`);
      continue;
    }
    const surface = surfaceOf(def);
    const zone = p.zone ?? "office";
    let prop;
    if (surface === "actor") {
      if (typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
        errors.push(`actor ${p.id}: needs finite x,y`);
        continue;
      }
      actors.push({
        id: p.id,
        object: p.object,
        actorKind: def.actorKind ?? p.object,
        name: p.label ?? def.label ?? p.object,
        zone,
        x: p.x,
        y: p.y,
        facing: p.facing ?? "south",
      });
      continue;
    }
    if (surface === "ground") {
      const fp = def.footprint;
      if (!fp || fp.w <= 0 || fp.h <= 0) {
        errors.push(`prop ${p.id}: ground object ${p.object} has no footprint`);
        continue;
      }
      if (typeof p.x !== "number" || typeof p.y !== "number") {
        errors.push(`prop ${p.id}: ground prop needs x,y`);
        continue;
      }
      const x = p.x;
      const y = p.y;
      const yaw = p.facing ? FACING[p.facing] : 0;
      if (p.facing && !(p.facing in FACING)) {
        errors.push(`prop ${p.id}: facing must be north, south, east or west, got ${p.facing}`);
      }
      // Catalogue-marked anisotropic ground props (e.g. bookshelf) rotate their
      // collision footprint with the visual volume when facing east/west.
      const quarterTurn = Boolean(def.footprintRotates) && Math.abs(Math.sin(yaw)) > 0.5;
      const fw = quarterTurn ? fp.h : fp.w;
      const fh = quarterTurn ? fp.w : fp.h;
      const rect = { x: x - fw / 2, y: y - fh / 2, w: fw, h: fh };
      prop = {
        id: p.id,
        object: p.object,
        zone,
        surface,
        x,
        y,
        w: fw,
        h: fh,
        rect,
        yaw,
        facing: p.facing ?? "south",
        lift: 0,
        solid: def.solid !== false,
        ...(p.label ? { label: p.label } : {}),
        ...(typeof p.variant === "string" && p.variant ? { variant: p.variant } : {}),
        ...(typeof p.accent === "string" && p.accent ? { accent: p.accent } : {}),
      };
      if (def.seats && def.seats.length) {
        for (let i = 0; i < def.seats.length; i++) addSeat(prop, def.seats[i], i);
      }
    } else if (surface === "tabletop") {
      const support = propById.get(p.on);
      if (!support) {
        errors.push(`prop ${p.id}: tabletop support ${p.on} not found`);
        continue;
      }
      if (support.surface !== "ground") {
        errors.push(`prop ${p.id}: support ${p.on} is not ground`);
        continue;
      }
      const fp = def.footprint;
      // Tabletop items inherit their support's orientation. Pod desks against
      // the south wall face north, so their monitor/keyboard/clutter offsets
      // rotate 180° around the support centre (the top is rotated with it).
      const faceSign = support.facing === "north" ? -1 : 1;
      const x = support.x + faceSign * (p.dx ?? 0);
      const y = support.y + faceSign * (p.dy ?? 0);
      const rect = { x: x - fp.w / 2, y: y - fp.h / 2, w: fp.w, h: fp.h };
      const inside = pointInRect({ x, y }, support.rect);
      if (!inside) {
        errors.push(`prop ${p.id}: tabletop anchor is outside support ${p.on}`);
      }
      prop = {
        id: p.id,
        object: p.object,
        zone: support.zone,
        surface,
        support: p.on,
        x,
        y,
        w: fp.w,
        h: fp.h,
        rect,
        yaw: support.yaw,
        facing: support.facing,
        lift: 1,
        layer: "surface+1",
        solid: false,
        ...(typeof p.variant === "string" && p.variant ? { variant: p.variant } : {}),
        ...(typeof p.accent === "string" && p.accent ? { accent: p.accent } : {}),
      };
    } else if (surface === "wall") {
      const fp = def.footprint;
      if (typeof p.x !== "number" || typeof p.y !== "number") {
        errors.push(`prop ${p.id}: wall prop needs x,y`);
        continue;
      }
      prop = {
        id: p.id,
        object: p.object,
        zone,
        surface,
        x: p.x,
        y: p.y,
        w: fp.w,
        h: fp.h,
        rect: { x: p.x - fp.w / 2, y: p.y - fp.h / 2, w: fp.w, h: fp.h },
        yaw: 0,
        facing: "south",
        lift: 0,
        solid: false,
        ...(typeof p.variant === "string" && p.variant ? { variant: p.variant } : {}),
      };
    } else {
      errors.push(`prop ${p.id}: unknown surface ${surface}`);
      continue;
    }
    propById.set(prop.id, prop);
    props.push(prop);
    if (surface === "ground" && prop.solid) {
      solids.push({ x: prop.rect.x, y: prop.rect.y, w: prop.rect.w, h: prop.rect.h, propId: prop.id });
    }
    const zl = propsByZone.get(zone) ?? [];
    zl.push(prop);
    propsByZone.set(zone, zl);
  }

  // Validate props that declare whom they face (chairs/stools face their table).
  for (const p of spec.props) {
    if (!p.faces) continue;
    const prop = propById.get(p.id);
    const target = propById.get(p.faces);
    if (!prop || !target) {
      errors.push(`prop ${p.id}: faces target ${p.faces} not found`);
      continue;
    }
    const fv = FACING_VEC[prop.facing];
    const dx = target.x - prop.x;
    const dy = target.y - prop.y;
    // Require the target to lie ahead in the seat's facing direction (or in
    // the perpendicular line when directly abreast); this generalises to all
    // four cardinal facings.
    const ahead = fv.x * dx + fv.y * dy;
    require(
      ahead > 0 || (fv.x === 0 ? dx === 0 : dy === 0),
      `prop ${p.id} faces ${p.faces}, but ${p.faces} is not in its facing half-plane`
    );
  }

  // Ground props must not overlap each other.
  const groundProps = props.filter((p) => p.surface === "ground");
  for (let i = 0; i < groundProps.length; i++) {
    for (let j = i + 1; j < groundProps.length; j++) {
      if (rectIntersects(groundProps[i].rect, groundProps[j].rect)) {
        errors.push(`ground props overlap: ${groundProps[i].id} vs ${groundProps[j].id}`);
      }
    }
  }

  // Tabletop props must sit above a tabletop-capable support prop? Every
  // surface supports items unless catalogue says otherwise; the "on" field
  // and anchor-inside-support check already cover the contract.
  // Collision follows the prop catalog `solid` flag: seats (objects declaring
  // seat slots) are passable/non-colliding, all other ground props are SOLID.
  const solidGroundProps = groundProps.filter((p) => p.solid);
  require(
    solids.length === solidGroundProps.length,
    `expected solids for every collidable ground prop: ${solids.length} vs ${solidGroundProps.length}`
  );

  mapDoc.solids = solids.map(({ x, y, w, h }) => ({ x, y, w, h }));
  // Minimal seat anchors for server-side remote seated-state validation
  // (the client still consumes the richer `maps/layout-fixtures.json` table).
  mapDoc.seats = seats.map(({ id, sx, sy, standX, standY, facing }) => ({
    id,
    sx,
    sy,
    standX,
    standY,
    facing,
  }));

  // --- collision + nav -----------------------------------------------------
  const collision = [...walls, ...mapDoc.solids];
  const grid = navGrid(collision, size.w, size.h);
  const components = navComponents(grid);
  require(components.length === 1, `nav grid must be one connected walkable component, found ${components.length}`);
  const mainComponent = components[0] ?? [];
  const mainComponentSet = new Set(mainComponent);

  // --- floors --------------------------------------------------------------
  const floors = [];
  for (const f of spec.floorZones ?? []) {
    const layer = f.layer ?? 0;
    floors.push({
      id: f.id,
      zone: f.zone,
      ...(f.roomId ? { roomId: f.roomId } : {}),
      layer,
      kind: f.kind,
      theme: f.theme ?? "default",
      rect: { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h },
      ...(f.pattern ? { pattern: f.pattern } : {}),
    });
  }
  for (const rt of rooms) {
    if (!floors.some((f) => f.roomId === rt.id)) {
      if (isCustom) {
        floors.push({
          id: `${rt.id}_floor`,
          zone: rt.id,
          roomId: rt.id,
          layer: 0,
          kind: "wood",
          theme: "sand",
          rect: { x: rt.x, y: rt.y, w: rt.w, h: rt.h },
        });
      } else {
        require(false, `room ${rt.id} has no base floor zone`);
      }
    }
  }
  const zoneFloorOk = floors.every((f) => {
    const r = f.rect;
    return r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 && r.x + r.w <= size.w && r.y + r.h <= size.h;
  });
  require(zoneFloorOk, "floor zone escapes map bounds");

  // --- doors ---------------------------------------------------------------
  const doors = [];
  const doorsBySide = { north: 0, south: 0, east: 0, west: 0 };
  for (const rt of rooms) {
    const specs = roomDoorsById.get(rt.id) ?? [];
    const perSide = new Map();
    for (const dr of specs) {
      const n = (perSide.get(dr.side) ?? 0) + 1;
      perSide.set(dr.side, n);
      const d = doorGeometry(rt, wt, dr);
      if (specs.length > 1 || n > 1) {
        d.id = `${rt.id}.${dr.side}${specs.length > 1 && specs.filter((x) => x.side === dr.side).length > 1 ? `.${n}` : ""}`;
      }
      doorsBySide[d.side]++;
      doors.push({ ...d, connecting: dr.connecting ?? rt.kind === "coffee" });
    }
  }
  const connectingDoors = doors.filter((d) => d.connecting);
  if (!isCustom) {
    require(connectingDoors.length === 1, `expected exactly one connecting door, got ${connectingDoors.length}`);
    if (connectingDoors.length === 1) {
      require(connectingDoors[0].width >= 64, "connecting door must be generous (>=64px)");
    }
  } else {
    for (const d of connectingDoors) require(d.width >= 64, `door ${d.id}: connecting door must be >= 64px`);
  }
  for (const d of doors) {
    // door nav crossing: count free cells intersecting the doorway band
    const crossing = countDoorCrossingCells(d, grid);
    d.navCrossingCells = crossing;
    require(crossing >= (d.connecting ? 2 : 1), `door ${d.id} has no navigable gap (${crossing} cells)`);
    for (const g of groundProps) {
      require(
        !rectIntersects(g.rect, d.inside) && !rectIntersects(g.rect, d.outside),
        `prop ${g.id} blocks door approach ${d.id}`
      );
    }
    // wall gap width must match doorW (deduced from split walls around door)
    if (!isCustom) {
      const roomOfDoor = rooms.find((r) => r.id === d.roomId);
      require(
        roomOfDoor && Math.abs(d.width - roomOfDoor.doorW) < NUMBER_TOLERANCE,
        `door ${d.id} width mismatch`
      );
    }
    // a door must open onto circulation space, never directly into another room
    const outsideRect = {
      x: d.outside.x,
      y: d.outside.y,
      w: d.outside.w,
      h: d.outside.h,
    };
    const adjacentRoom = rooms.find(
      (r) => r.id !== d.roomId && rectIntersects(outsideRect, { x: r.x, y: r.y, w: r.w, h: r.h })
    );
    require(!adjacentRoom, `door ${d.id} outside clearance overlaps room ${adjacentRoom?.id}`);
  }

  // --- starts --------------------------------------------------------------
  const starts = [];
  const startDefs = [spec.spawn, ...(spec.starts ?? [])];
  for (const s of startDefs) {
    if (!s || typeof s.x !== "number" || typeof s.y !== "number") {
      errors.push(`start ${s?.id}: missing coordinates`);
      continue;
    }
    require(
      !circleBlocked(collision, s.x, s.y, COLLIDER),
      `start ${s.id} is inside collision at (${s.x},${s.y})`
    );
    const c = cellOfPoint(s);
    require(
      cellContains(grid, s) && grid.cells[c.gy * grid.nx + c.gx] === 0,
      `start ${s.id} does not sit in a free nav cell`
    );
    starts.push({ id: s.id, label: s.label ?? s.id, x: s.x, y: s.y, zone: s.zone ?? "office" });
  }
  require(
    starts.length >= (isCustom ? 1 : 3),
    isCustom ? `need at least 1 route start` : `need at least 3 route starts, got ${starts.length}`
  );

  // --- seat invariants ------------------------------------------------------
  const routes = [];
  for (const seat of seats) {
    require(
      Number.isFinite(seat.sx) &&
        Number.isFinite(seat.sy) &&
        Number.isFinite(seat.sitX) &&
        Number.isFinite(seat.sitY) &&
        Number.isFinite(seat.standX) &&
        Number.isFinite(seat.standY),
      `seat ${seat.id} has non-finite anchors`
    );
    // sitZ is the cushion-top z above the Character contact base (12), so the
    // tallest current seat (z25 bar stool → sitZ 13) fits tightly in 0..13;
    // surfaceZ records the exact unclamped cushion top layer (1..32).
    const onSeatSurface = Number.isFinite(seat.sitZ) && seat.sitZ >= 0 && seat.sitZ <= 13;
    require(onSeatSurface, `seat ${seat.id}: sitZ out of range 0..13`);
    require(
      Number.isFinite(seat.surfaceZ) && seat.surfaceZ >= 1 && seat.surfaceZ <= 32,
      `seat ${seat.id}: surfaceZ out of range 1..32`
    );
    require(
      typeof seat.hasBackrest === "boolean",
      `seat ${seat.id}: hasBackrest must be boolean`
    );
    // exact stand point collision-free with the authoritative collider
    require(
      !circleBlocked(collision, seat.standX, seat.standY, COLLIDER),
      `seat ${seat.id} stand point (${seat.standX},${seat.standY}) is blocked`
    );
    const sc = cellOfPoint({ x: seat.standX, y: seat.standY });
    require(
      sc.gx >= 0 && sc.gy >= 0 && sc.gx < grid.nx && sc.gy < grid.ny,
      `seat ${seat.id} stand point is outside the nav grid`
    );
    // reachable from every route start with exact goal targeting
    let allReached = true;
    let failedStart = null;
    for (const start of starts) {
      const path = findRoute(collision, size.w, size.h, start, { x: seat.standX, y: seat.standY }, { grid });
      if (!path) {
        allReached = false;
        failedStart = start.id;
        errors.push(`seat ${seat.id} unreachable from ${start.id}`);
        continue;
      }
      const last = path[path.length - 1];
      const exact =
        Math.abs(last.x - seat.standX) < NUMBER_TOLERANCE &&
        Math.abs(last.y - seat.standY) < NUMBER_TOLERANCE;
      if (!exact) {
        allReached = false;
        errors.push(`seat ${seat.id} route from ${start.id} did not end at exact stand point`);
      }
      // every waypoint clear for the character collider
      for (const pt of path) {
        if (circleBlocked(collision, pt.x, pt.y, COLLIDER)) {
          errors.push(`seat ${seat.id} route from ${start.id} hits collision at (${pt.x},${pt.y})`);
          allReached = false;
          break;
        }
      }
      // and every segment between consecutive waypoints swept with the full
      // character collider (a straight A* step can clip furniture corners even
      // when both endpoints clear)
      if (allReached) {
        for (let i = 1; i < path.length; i++) {
          if (!lineClear(collision, path[i - 1], path[i], COLLIDER)) {
            errors.push(
              `seat ${seat.id} route from ${start.id} clips collision between ` +
                `(${path[i - 1].x},${path[i - 1].y}) and (${path[i].x},${path[i].y})`
            );
            allReached = false;
            break;
          }
        }
      }
    }
    const standCell = cellOfPoint({ x: seat.standX, y: seat.standY });
    const inMain = mainComponentSet.has(standCell.gy * grid.nx + standCell.gx);
    routes.push({
      seatId: seat.id,
      zone: seat.zone,
      reachable: allReached,
      failedStart,
      standCellInMainComponent: inMain,
    });
  }
  require(
    seats.every(
      (s) =>
        (s.yaw === 0 ||
          Math.abs(s.yaw - Math.PI) < 1e-12 ||
          Math.abs(s.yaw - Math.PI / 2) < 1e-12 ||
          Math.abs(s.yaw + Math.PI / 2) < 1e-12) &&
        ["north", "south", "east", "west"].includes(s.facing)
    ),
    "seats must face north, south, east or west (yaw 0, ±π/2, π)"
  );

  // --- shared walls (rooms sharing one wall slab — no gap between them) ----
  const sharedWalls = detectSharedWalls(rooms, wt);
  if (!isCustom && spec.programme?.totals?.sharedWallPairs !== undefined) {
    require(
      sharedWalls.length === spec.programme.totals.sharedWallPairs,
      `shared-wall pairs ${sharedWalls.length} !== proposed ${spec.programme.totals.sharedWallPairs}`
    );
  }

  // --- deterministic output contract --------------------------------------
  const seatSitY = {};
  for (const s of seats) seatSitY[s.id] = s.sitY;

  const goldenSource = schemaVersion === 3 ? (spec.meta?.name ?? "layout-v3") : "maps/layout-v2.json";
  const golden = {
    schema: schemaVersion === 3 ? "voffice-geometry-golden/3" : "voffice-geometry-golden/2",
    source: goldenSource,
    sourceHash: sha256(canonicalJson(spec)),
    size: {
      w: size.w,
      h: size.h,
      inner_west: inner.west,
      inner_east: inner.east,
      inner_north: inner.north,
      inner_south: inner.south,
    },
    wallThickness: wt,
    walls: walls.map(rectTuple),
    solids: mapDoc.solids.map(rectTuple),
    nav: {
      cs: CS,
      r: R,
      nx: grid.nx,
      ny: grid.ny,
      cells: toBase64(grid.cells),
    },
    totals: {
      rooms: rooms.length,
      large: counts.large,
      meeting: counts.meeting,
      pod: counts.pod,
      booth: counts.booth,
      coffee: counts.coffee,
      doors: doors.length,
      connectingDoors: connectingDoors.length,
      groundProps: groundProps.length,
      solids: solids.length,
      seats: seats.length,
      seatsReachable: routes.filter((r) => r.reachable).length,
      sharedWalls: sharedWalls.length,
      regions: regions.length,
      openRegions: openRegionCount,
      ...(schemaVersion === 3 ? { actors: actors.length, wallSegments: wallSegments.length } : {}),
    },
    navComponents: components.length,
    doorsBySide,
  };

  const fixtures = {
    schema: schemaVersion === 3 ? "voffice-layout-fixtures/3" : "voffice-layout-fixtures/2",
    layoutVersion: spec.version ?? schemaVersion,
    source: goldenSource,
    sourceHash: golden.sourceHash,
    size: { ...size },
    frame: { margin: frameMargin, thickness: frameThickness, inner },
    spawn: starts[0] ?? null,
    starts,
    sharedWalls,
    doorsBySide,
    doors: doors.map((d) => ({
      id: d.id,
      roomId: d.roomId,
      side: d.side,
      width: d.width,
      connecting: d.connecting,
      gap: d.gap,
      threshold: d.threshold,
      inside: d.inside,
      outside: d.outside,
      navCrossingCells: d.navCrossingCells,
    })),
    floors,
    props: props.map((p) => ({
      id: p.id,
      object: p.object,
      zone: p.zone,
      surface: p.surface,
      ...(p.support ? { support: p.support } : {}),
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
      rect: p.rect,
      yaw: p.yaw,
      facing: p.facing,
      lift: p.lift,
      ...(p.layer ? { layer: p.layer } : {}),
      solid: p.solid,
      ...(p.label ? { label: p.label } : {}),
      ...(p.variant ? { variant: p.variant } : {}),
      ...(p.accent ? { accent: p.accent } : {}),
    })),
    solids: solids.map((s) => ({ propId: s.propId, x: s.x, y: s.y, w: s.w, h: s.h })),
    seats,
    seatSitY,
    routesSummary: {
      total: routes.length,
      reachableFromAllStarts: routes.filter((r) => r.reachable).length,
      failed: routes.filter((r) => !r.reachable).map((r) => r.seatId),
    },
    ...(schemaVersion === 3 ? { actors } : actors.length ? { actors } : {}),
    ...(schemaVersion === 3 ? { wallSegments } : wallSegments.length ? { wallSegments } : {}),
  };

  if (errors.length && strict) {
    throw new Error(`layout compile failed (${errors.length}):\n  - ${errors.join("\n  - ")}`);
  }

  return {
    mapDoc,
    golden,
    fixtures,
    errors,
    report: {
      totals: golden.totals,
      navComponents: components.length,
      navFreeCells: mainComponent.length,
      starts: starts.map((s) => s.id),
      doors: doors.map(({ id, width, navCrossingCells, connecting }) => ({
        id,
        width,
        navCrossingCells,
        connecting,
      })),
      sharedWalls: sharedWalls.length,
      doorsBySide,
      routesSummary: fixtures.routesSummary,
      zones: [...propsByZone.keys()],
    },
  };
}

function countRooms(rooms) {
  const counts = { large: 0, meeting: 0, pod: 0, booth: 0, coffee: 0 };
  for (const r of rooms) {
    if (r.kind in counts) counts[r.kind]++;
  }
  return counts;
}

function rectTuple(r) {
  return [Math.round(r.x), Math.round(r.y), Math.round(r.w), Math.round(r.h)];
}

function defLabel(objectName) {
  const labels = {
    chair: "a chair",
    stool: "a café stool",
    sofa: "the sofa",
    armchair: "the armchair",
  };
  return labels[objectName] ?? `the ${objectName}`;
}

/** Pairs of rooms whose interior rectangles are separated by exactly one wall
 * slab (wt) with overlapping wall span: they share that wall — no gap between
 * the rooms. Outer-frame overlaps are not counted here. */
export function detectSharedWalls(rooms, wt) {
  const tol = NUMBER_TOLERANCE;
  const pairs = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const [a, b] = [rooms[i], rooms[j]];
      const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (overlapX > tol && overlapY > tol) continue; // overlapping rooms are invalid
      // Side-by-side rooms sharing one vertical wall slab (wall runs along y).
      if (overlapY > tol) {
        let gap = null;
        let wallX = null;
        if (b.x >= a.x + a.w) {
          gap = b.x - (a.x + a.w);
          wallX = a.x + a.w;
        } else if (a.x >= b.x + b.w) {
          gap = a.x - (b.x + b.w);
          wallX = b.x + b.w;
        }
        if (gap !== null && Math.abs(gap - wt) < tol) {
          const minY = Math.max(a.y, b.y);
          const maxY = Math.min(a.y + a.h, b.y + b.h);
          pairs.push({
            a: a.id,
            b: b.id,
            orientation: "vertical",
            wall: { x: wallX, y: minY, w: wt, h: maxY - minY },
          });
        }
      }
      // Stacked rooms sharing one horizontal wall slab (wall runs along x).
      if (overlapX > tol) {
        let gap = null;
        let wallY = null;
        if (b.y >= a.y + a.h) {
          gap = b.y - (a.y + a.h);
          wallY = a.y + a.h;
        } else if (a.y >= b.y + b.h) {
          gap = a.y - (b.y + b.h);
          wallY = b.y + b.h;
        }
        if (gap !== null && Math.abs(gap - wt) < tol) {
          const minX = Math.max(a.x, b.x);
          const maxX = Math.min(a.x + a.w, b.x + b.w);
          pairs.push({
            a: a.id,
            b: b.id,
            orientation: "horizontal",
            wall: { x: minX, y: wallY, w: maxX - minX, h: wt },
          });
        }
      }
    }
  }
  return pairs.sort((p, q) => {
    const ka = `${p.a}|${p.b}|${p.orientation}`;
    const kb = `${q.a}|${q.b}|${q.orientation}`;
    return ka.localeCompare(kb);
  });
}

export function doorGeometry(rt, wt, specDoor) {
  const x0 = rt.x;
  const y0 = rt.y;
  const x1 = rt.x + rt.w;
  const y1 = rt.y + rt.h;
  const door = specDoor ?? { side: rt.door, width: rt.doorW, offset: 0 };
  const w = door.width ?? rt.doorW;
  const offset = door.offset ?? 0;
  const doorSide = door.side ?? rt.door;
  const [side, gap, threshold, inside, outside, id] = (() => {
    if (doorSide === "south") {
      const cx = rt.x + rt.w / 2 + offset;
      const gx0 = cx - w / 2;
      const gx1 = cx + w / 2;
      return [
        "south",
        { x0: gx0, y0: y1, x1: gx1, y1: y1 + wt },
        { x: cx, y: y1 + wt / 2 },
        { x: gx0, y: y1 - 44 - wt, w, h: 44 + wt },
        { x: gx0, y: y1 + wt, w, h: 60 },
        `${rt.id}.${doorSide}`,
      ];
    }
    if (doorSide === "north") {
      const cx = rt.x + rt.w / 2 + offset;
      const gx0 = cx - w / 2;
      const gx1 = cx + w / 2;
      return [
        "north",
        { x0: gx0, y0: y0 - wt, x1: gx1, y1: y0 },
        { x: cx, y: y0 - wt / 2 },
        { x: gx0, y: y0 + wt, w, h: 44 },
        { x: gx0, y: y0 - wt - 60, w, h: 60 },
        `${rt.id}.${doorSide}`,
      ];
    }
    if (doorSide === "west") {
      const cy = rt.y + rt.h / 2 + offset;
      const gy0 = cy - w / 2;
      const gy1 = cy + w / 2;
      return [
        "west",
        { x0: x0 - wt, y0: gy0, x1: x0, y1: gy1 },
        { x: x0 - wt / 2, y: cy },
        { x: x0 + wt, y: gy0, w: 44, h: w },
        { x: x0 - wt - 60, y: gy0, w: 60, h: w },
        `${rt.id}.${doorSide}`,
      ];
    }
    const cy = rt.y + rt.h / 2 + offset;
    const gy0 = cy - w / 2;
    const gy1 = cy + w / 2;
    return [
      "east",
      { x0: x1, y0: gy0, x1: x1 + wt, y1: gy1 },
      { x: x1 + wt / 2, y: cy },
      { x: x1 - 44 - wt, y: gy0, w: 44 + wt, h: w },
      { x: x1 + wt, y: gy0, w: 60, h: w },
      `${rt.id}.${doorSide}`,
    ];
  })();
  return { id, roomId: rt.id, side, width: w, gap, threshold, inside, outside };
}

export function countDoorCrossingCells(door, grid) {
  // Sample the doorway band's centerline at cell resolution and count free
  // nav cells whose rectangle intersects the centerline (positive width).
  const { gap } = door;
  const { nx, ny, cells } = grid;
  let count = 0;
  if (door.side === "north" || door.side === "south") {
    const cy = (gap.y0 + gap.y1) / 2;
    const gy = Math.floor(cy / CS);
    for (let gx = Math.floor(gap.x0 / CS); gx <= Math.floor(gap.x1 / CS); gx++) {
      if (gx < 0 || gy < 0 || gx >= nx || gy >= ny) continue;
      const x0 = gx * CS;
      const x1 = x0 + CS;
      if (x1 > gap.x0 && x0 < gap.x1 && cells[gy * nx + gx] === 0) count++;
    }
  } else {
    const cx = (gap.x0 + gap.x1) / 2;
    const gx = Math.floor(cx / CS);
    for (let gy = Math.floor(gap.y0 / CS); gy <= Math.floor(gap.y1 / CS); gy++) {
      if (gx < 0 || gy < 0 || gx >= nx || gy >= ny) continue;
      const y0 = gy * CS;
      const y1 = y0 + CS;
      if (y1 > gap.y0 && y0 < gap.y1 && cells[gy * nx + gx] === 0) count++;
    }
  }
  return count;
}

export function validateSpecShape(spec) {
  const schema = spec?.schema;
  if (schema !== "voffice-layout/2" && schema !== "voffice-layout/3") {
    throw new Error("layout spec must declare schema voffice-layout/2 or voffice-layout/3");
  }
  const v3 = schema === "voffice-layout/3";
  if (!spec.size || !(spec.size.w > 0) || !(spec.size.h > 0)) throw new Error("layout spec missing size");
  if (spec.frame) {
    if (!(spec.frame.margin >= 0) || !(spec.frame.thickness > 0)) {
      throw new Error("layout spec frame must have margin>=0, thickness>0");
    }
  } else if (!v3) {
    throw new Error("layout spec missing frame{margin,thickness}");
  }
  if (spec.bars !== undefined && (!Array.isArray(spec.bars) || spec.bars.some((b) => ![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.w <= 0 || b.h <= 0))) {
    throw new Error("layout spec bars must be an array of finite positive rects");
  }
  if (!Number.isFinite(spec.wallThickness) || spec.wallThickness <= 0) {
    throw new Error("layout spec missing wallThickness");
  }
  if (!Array.isArray(spec.rooms) || !spec.rooms.length) throw new Error("layout spec missing rooms");
  if (spec.openRegions !== undefined && !Array.isArray(spec.openRegions)) {
    throw new Error("layout spec openRegions must be an array");
  }
  if (!Array.isArray(spec.props)) throw new Error("layout spec missing props array");
  if (!v3 && (!spec.propCatalog || typeof spec.propCatalog !== "object")) {
    throw new Error("layout spec missing propCatalog");
  }
  if (!v3 && !spec.programme?.totals) throw new Error("layout spec missing programme.totals");
  if (!spec.spawn) throw new Error("layout spec missing spawn");
}

/**
 * Adapt a v2 single-door LayoutSpec into the editable v3 shape without
 * touching its source bytes. Used by the browser Map Editor when opening the
 * committed office map; CLI/preset compilation continues to consume
 * `maps/layout-v2.json` directly for byte-identical outputs.
 */
export function upgradeSpecV2toV3(spec: any, meta: Record<string, unknown> = {}): any {
  const out = JSON.parse(JSON.stringify(spec));
  out.schema = "voffice-layout/3";
  out.version = 3;
  out.meta = {
    mapId: meta.mapId ?? "default",
    revision: meta.revision ?? 1,
    name: meta.name ?? spec.name ?? "vOffice Map",
    profile: meta.profile ?? "custom",
    ...meta,
  };
  out.rooms = (spec.rooms ?? []).map((r) => {
    const doors = Array.isArray(r.doors)
      ? r.doors
      : r.door
        ? [{ side: r.door.side, width: r.door.width, ...(r.kind === "coffee" ? { connecting: true } : {}) }]
        : [];
    const { door: _legacyDoor, doorW: _legacyDoorW, ...rest } = r;
    return { ...rest, doors };
  });
  return out;
}

export default { compileLayout, upgradeSpecV2toV3 };
