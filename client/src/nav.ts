// Navigation: 16px walk grid + A* + string pulling.
// Octile heuristic grid navigation:
// no corner-cuts, smoothed with clear-LOS string pulling. The client uses it
// for run-home only — normal walking is client-direct with server validation
// the avatar never teleports along a raw A* path.

import type { Wall } from "./map";
import { CS, R } from "./map";

export interface Pt {
  x: number;
  y: number;
}

interface HeapNode {
  f: number;
  k: number;
}

class BinaryHeap {
  private a: HeapNode[] = [];
  private n = 0;

  size(): number {
    return this.n;
  }

  push(v: HeapNode): void {
    let i = this.n++;
    this.a[i] = v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.a[p].f <= this.a[i].f) break;
      const t = this.a[p];
      this.a[p] = this.a[i];
      this.a[i] = t;
      i = p;
    }
  }

  pop(): HeapNode | undefined {
    const top = this.a[0];
    const last = this.a[--this.n];
    if (this.n > 0) {
      let i = 0;
      this.a[0] = last;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.n && this.a[l].f < this.a[m].f) m = l;
        if (r < this.n && this.a[r].f < this.a[m].f) m = r;
        if (m === i) break;
        const t = this.a[m];
        this.a[m] = this.a[i];
        this.a[i] = t;
        i = m;
      }
    }
    return top;
  }
}

function pointToRectDistSq(px: number, py: number, w: Wall): number {
  const cx = Math.max(w.x, Math.min(px, w.x + w.w));
  const cy = Math.max(w.y, Math.min(py, w.y + w.h));
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function pointToSegDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq)) : 0;
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  return dx * dx + dy * dy;
}

function segIntersectsRect(ax: number, ay: number, bx: number, by: number, w: Wall): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  if (dx === 0) {
    if (ax < w.x || ax > w.x + w.w) return false;
  } else {
    const inv = 1 / dx;
    let s0 = (w.x - ax) * inv;
    let s1 = (w.x + w.w - ax) * inv;
    if (s0 > s1) {
      const tmp = s0;
      s0 = s1;
      s1 = tmp;
    }
    if (s0 > t0) t0 = s0;
    if (s1 < t1) t1 = s1;
    if (t0 > t1) return false;
  }
  const dy = by - ay;
  if (dy === 0) {
    if (ay < w.y || ay > w.y + w.h) return false;
  } else {
    const inv = 1 / dy;
    let s0 = (w.y - ay) * inv;
    let s1 = (w.y + w.h - ay) * inv;
    if (s0 > s1) {
      const tmp = s0;
      s0 = s1;
      s1 = tmp;
    }
    if (s0 > t0) t0 = s0;
    if (s1 < t1) t1 = s1;
    if (t0 > t1) return false;
  }
  return true;
}

export class Nav {
  private nx: number;
  private ny: number;
  private cells: Uint8Array;

  constructor(walls: Wall[], worldW: number, worldH: number) {
    const { nx, ny, cells } = this.buildGrid(walls, worldW, worldH);
    this.nx = nx;
    this.ny = ny;
    this.cells = cells;
  }

  private buildGrid(walls: Wall[], w: number, h: number) {
    const nx = Math.ceil(w / CS);
    const ny = Math.ceil(h / CS);
    const cells = new Uint8Array(nx * ny);
    for (let gy = 0; gy < ny; gy++) {
      for (let gx = 0; gx < nx; gx++) {
        const cx = gx * CS;
        const cy = gy * CS;
        let isBlocked = false;
        for (let i = 0; i < walls.length && !isBlocked; i++) {
          const wl = walls[i];
          if (
            Math.max(wl.x - R, cx) < Math.min(wl.x + wl.w + R, cx + CS) &&
            Math.max(wl.y - R, cy) < Math.min(wl.y + wl.h + R, cy + CS)
          ) {
            isBlocked = true;
          }
        }
        cells[gy * nx + gx] = isBlocked ? 1 : 0;
      }
    }
    return { nx, ny, cells };
  }

  /** Recompute walkability cells intersecting `rect` (used after live pod decor updates). */
  patchRect(walls: Wall[], rect: Wall): void {
    const gx0 = Math.max(0, Math.floor((rect.x - R) / CS));
    const gy0 = Math.max(0, Math.floor((rect.y - R) / CS));
    const gx1 = Math.min(this.nx - 1, Math.ceil((rect.x + rect.w + R) / CS));
    const gy1 = Math.min(this.ny - 1, Math.ceil((rect.y + rect.h + R) / CS));
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const cx = gx * CS;
        const cy = gy * CS;
        let isBlocked = false;
        for (let i = 0; i < walls.length && !isBlocked; i++) {
          const wl = walls[i];
          if (
            Math.max(wl.x - R, cx) < Math.min(wl.x + wl.w + R, cx + CS) &&
            Math.max(wl.y - R, cy) < Math.min(wl.y + wl.h + R, cy + CS)
          ) {
            isBlocked = true;
          }
        }
        this.cells[gy * this.nx + gx] = isBlocked ? 1 : 0;
      }
    }
  }

  private freeAt(gx: number, gy: number): boolean {
    return gx >= 0 && gy >= 0 && gx < this.nx && gy < this.ny && this.cells[gy * this.nx + gx] === 0;
  }

  private cellOf(x: number, y: number): { gx: number; gy: number } {
    return { gx: Math.floor(x / CS), gy: Math.floor(y / CS) };
  }

  private centerOf(gx: number, gy: number): Pt {
    return { x: gx * CS + CS / 2, y: gy * CS + CS / 2 };
  }

  private walkable(walls: Wall[], x: number, y: number, r: number): boolean {
    for (const w of walls) {
      const px = Math.max(w.x, Math.min(x, w.x + w.w));
      const py = Math.max(w.y, Math.min(y, w.y + w.h));
      const dx = x - px;
      const dy = y - py;
      if (dx * dx + dy * dy < r * r) return false;
    }
    return true;
  }

  /// Nearest free cell (BFS) — the character can stand in positions
  /// whose nav cell is blocked (the walk check is a 10px circle, the
  /// grid a 16px cell + 10px inflation), so the A* start/goal must
  /// snap to a free cell or run-home would refuse near walls.
  private nearestFree(gx: number, gy: number): { gx: number; gy: number } {
    if (this.freeAt(gx, gy)) return { gx, gy };
    const seen = new Set<number>();
    const q: Array<[number, number]> = [[gx, gy]];
    seen.add(gx + gy * this.nx);
    while (q.length) {
      const [cx, cy] = q.shift()!;
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = cx + ox;
        const ny = cy + oy;
        const k = nx + ny * this.nx;
        if (seen.has(k)) continue;
        seen.add(k);
        if (this.freeAt(nx, ny)) return { gx: nx, gy: ny };
        q.push([nx, ny]);
      }
    }
    return { gx, gy };
  }

  /// A* over the walk grid. Returns cell-center waypoints followed by the exact
  /// target point, or null when no path exists (never a straight line through
  /// walls — callers must refuse "no wall-cutting fallback").
  ///
  /// Goal-cell endpoint exemption: a seat stand point can
  /// sit in nav clearance padding while the exact point is collision-free; the
  /// goal cell is therefore allowed as an endpoint, and the last waypoint is
  /// always the exact target, never a snapped cell centre.
  findPath(walls: Wall[], sx: number, sy: number, tx: number, ty: number): Pt[] | null {
    const NAV_RADIUS = 10;
    if (this.walkable(walls, tx, ty, NAV_RADIUS)) {
      // ok — exact target is free
    } else {
      return null;
    }
    const s = this.nearestFree(this.cellOf(sx, sy).gx, this.cellOf(sx, sy).gy);
    const tg = this.cellOf(tx, ty);
    if (!this.freeAt(s.gx, s.gy)) return null;
    if (!this.freeAt(tg.gx, tg.gy) && !this.walkable(walls, tx, ty, NAV_RADIUS)) return null;
    const open = new BinaryHeap();
    const gScore = new Map<number, number>();
    const came = new Map<number, number>();
    const closed = new Set<number>();
    const h = (gx: number, gy: number) => {
      const dx = Math.abs(gx - tg.gx);
      const dy = Math.abs(gy - tg.gy);
      return Math.max(dx, dy) + 0.41 * Math.min(dx, dy);
    };
    const key = (gx: number, gy: number) => gy * this.nx + gx;
    const sk = key(s.gx, s.gy);
    const gk = key(tg.gx, tg.gy);
    gScore.set(sk, 0);
    open.push({ f: h(s.gx, s.gy), k: sk });
    const DIRS: Array<[number, number]> = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ];
    let best: HeapNode | null = null;
    let guard = 0;
    while (open.size() && guard++ < 400_000) {
      const node = open.pop()!;
      if (closed.has(node.k)) continue;
      closed.add(node.k);
      if (node.k === gk) {
        best = node;
        break;
      }
      const gx = node.k % this.nx;
      const gy = (node.k - gx) / this.nx;
      for (const [ox, oy] of DIRS) {
        const ngx = gx + ox;
        const ngy = gy + oy;
        if (!this.inGrid(ngx, ngy)) continue;
        const nk = key(ngx, ngy);
        const isGoal = nk === gk;
        if (!isGoal && !this.freeAt(ngx, ngy)) continue;
        if (ox && oy && (!this.freeAt(gx + ox, gy) || !this.freeAt(gx, gy + oy))) continue; // no corner cuts
        const step = ox && oy ? 1.4142 : 1;
        const ng = gScore.get(node.k)! + step;
        if (gScore.get(nk) === undefined || ng < gScore.get(nk)!) {
          gScore.set(nk, ng);
          came.set(nk, node.k);
          open.push({ f: ng + h(ngx, ngy), k: nk });
        }
      }
    }
    if (!best) return null;
    const path: Pt[] = [];
    let ck = gk;
    let g2 = 0;
    while (g2++ < 60_000) {
      const gx = ck % this.nx;
      const gy = Math.floor(ck / this.nx);
      path.push(gx === tg.gx && gy === tg.gy ? { x: tx, y: ty } : this.centerOf(gx, gy));
      if (ck === sk) break;
      ck = came.get(ck)!;
    }
    path.reverse();
    return path;
  }

  private inGrid(gx: number, gy: number): boolean {
    return gx >= 0 && gy >= 0 && gx < this.nx && gy < this.ny;
  }

  private clearLOS(walls: Wall[], a: Pt, b: Pt): boolean {
    const minX = Math.min(a.x, b.x) - R;
    const maxX = Math.max(a.x, b.x) + R;
    const minY = Math.min(a.y, b.y) - R;
    const maxY = Math.max(a.y, b.y) + R;
    const rSq = R * R;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (w.x > maxX || w.x + w.w < minX || w.y > maxY || w.y + w.h < minY) continue;
      if (segIntersectsRect(a.x, a.y, b.x, b.y, w)) return false;
      if (pointToRectDistSq(a.x, a.y, w) < rSq) return false;
      if (pointToRectDistSq(b.x, b.y, w) < rSq) return false;
      const x1 = w.x + w.w;
      const y1 = w.y + w.h;
      if (
        pointToSegDistSq(w.x, w.y, a.x, a.y, b.x, b.y) < rSq ||
        pointToSegDistSq(x1, w.y, a.x, a.y, b.x, b.y) < rSq ||
        pointToSegDistSq(w.x, y1, a.x, a.y, b.x, b.y) < rSq ||
        pointToSegDistSq(x1, y1, a.x, a.y, b.x, b.y) < rSq
      ) {
        return false;
      }
    }
    return true;
  }

  /// String pulling: replace each subpath with the farthest visible waypoint.
  smooth(walls: Wall[], path: Pt[] | null): Pt[] | null {
    if (!path || path.length < 3) return path;
    const out: Pt[] = [path[0]];
    let i = 0;
    while (i < path.length - 1) {
      let j = path.length - 1;
      while (j > i + 1 && !this.clearLOS(walls, path[i], path[j])) j--;
      out.push(path[j]);
      i = j;
    }
    return out;
  }
}
