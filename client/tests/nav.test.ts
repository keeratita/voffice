import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MapDoc, deriveCollision, navGrid } from "../src/map";
import { Nav } from "../src/nav";
import { planRunHome, stepRunHome, HOME_JOG_SPEED, MIN_GLIDE_MS, COLLIDER } from "../src/runhome";

const ROOT = path.resolve(import.meta.dirname, "../..");
const doc: MapDoc = JSON.parse(fs.readFileSync(path.join(ROOT, "maps/office.json"), "utf8"));
const fixtures = JSON.parse(fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8")) as {
  spawn: { id: string; x: number; y: number };
  starts: Array<{ id: string; x: number; y: number }>;
  seats: Array<{ id: string; zone: string; standX: number; standY: number }>;
};
const collision = deriveCollision(doc);
const nav = new Nav(collision, doc.size.w, doc.size.h);

const HALL: [number, number] = [1250, 510]; // upper street between large rooms and meeting core
const POD1_INSIDE: [number, number] = [230, 370]; // pod1 interior (west terrace), free of furniture

describe("nav A* with layout v2 collision", () => {
  test("house corridor → pod1 interior finds a path that stays walkable", () => {
    const raw = nav.findPath(collision, ...HALL, ...POD1_INSIDE);
    expect(raw).not.toBeNull();
    const pts = nav.smooth(collision, raw);
    expect(pts!.length).toBeGreaterThanOrEqual(2);
    const last = pts![pts!.length - 1];
    expect(last).toEqual({ x: POD1_INSIDE[0], y: POD1_INSIDE[1] });
    // every waypoint is walkable with the character collider
    for (const p of pts!) {
      let blockedPts = 0;
      for (const w of collision) {
        const cx = Math.max(w.x, Math.min(p.x, w.x + w.w));
        const cy = Math.max(w.y, Math.min(p.y, w.y + w.h));
        const dx = p.x - cx;
        const dy = p.y - cy;
        if (dx * dx + dy * dy < COLLIDER * COLLIDER) blockedPts++;
      }
      expect(blockedPts).toBe(0);
    }
  });

  test("no wall-cutting path: target inside a wall returns null", () => {
    expect(nav.findPath(collision, HALL[0], HALL[1], 1200, 100)).toBeNull();
  });

  test("coffee-shop seats route from office spawn across the single connecting door", () => {
    const coffeeSeat = fixtures.seats.find((s) => s.id === "coffee_lounge_sofa_n-left")!;
    const path = nav.findPath(
      collision,
      fixtures.spawn.x,
      fixtures.spawn.y,
      coffeeSeat.standX,
      coffeeSeat.standY
    );
    expect(path).not.toBeNull();
    const last = path![path!.length - 1];
    expect(last).toEqual({ x: coffeeSeat.standX, y: coffeeSeat.standY });
    // the route crosses the widened café west door gap (x < 2280 → x > 2280)
    expect(path!.some((p) => p.x > 2287 && p.y > 844 && p.y < 956)).toBe(true);
  });

  test("goal-cell endpoint exemption works when the stand cell is clearance-blocked", () => {
    // Find a real fixture seat whose stand point is collision-free but whose
    // containing nav cell is blocked by clearance padding.
    const exemptions = fixtures.seats.filter((s) => {
      const gx = Math.floor(s.standX / 16);
      const gy = Math.floor(s.standY / 16);
      const free = !collision.some((w) => {
        const cx = Math.max(w.x, Math.min(s.standX, w.x + w.w));
        const cy = Math.max(w.y, Math.min(s.standY, w.y + w.h));
        return (s.standX - cx) ** 2 + (s.standY - cy) ** 2 < 10 * 10;
      });
      return free && navCellBlocked(gx, gy);
    });
    expect(exemptions.length).toBeGreaterThan(0);
    for (const seat of exemptions.slice(0, 8)) {
      const path = nav.findPath(
        collision,
        fixtures.spawn.x,
        fixtures.spawn.y,
        seat.standX,
        seat.standY
      );
      expect(path, `route to ${seat.id}`).not.toBeNull();
      const last = path![path!.length - 1];
      expect(last, `exact target for ${seat.id}`).toEqual({ x: seat.standX, y: seat.standY });
    }
  });

  test("all fixture seats are reachable from office spawn with exact targets", () => {
    for (const seat of fixtures.seats) {
      const path = nav.findPath(
        collision,
        fixtures.spawn.x,
        fixtures.spawn.y,
        seat.standX,
        seat.standY
      );
      expect(path, `office spawn → ${seat.id}`).not.toBeNull();
      const last = path![path!.length - 1];
      expect(last).toEqual({ x: seat.standX, y: seat.standY });
    }
  });

  test("navigation grid is one connected component and every exact stand point is collision-free", () => {
    const nx = Math.ceil(doc.size.w / 16);
    const ny = Math.ceil(doc.size.h / 16);
    const cells = navGrid(collision, doc.size.w, doc.size.h).cells;
    const seen = new Uint8Array(nx * ny);
    // Seed BFS from the office spawn cell.
    const sx = Math.floor(fixtures.spawn.x / 16);
    const sy = Math.floor(fixtures.spawn.y / 16);
    const seed = sy * nx + sx;
    expect(cells[seed]).toBe(0);
    const queue: number[] = [seed];
    seen[seed] = 1;
    let reached = 0;
    while (queue.length) {
      const cur = queue.pop()!;
      reached++;
      const gx = cur % nx;
      const gy = Math.floor(cur / nx);
      for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const x = gx + ox;
        const y = gy + oy;
        if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
        const k = y * nx + x;
        if (seen[k] || cells[k] !== 0) continue;
        seen[k] = 1;
        queue.push(k);
      }
    }
    let free = 0;
    for (let i = 0; i < cells.length; i++) if (cells[i] === 0) free++;
    expect(reached).toBe(free); // every free cell is in one component
    expect(free).toBeGreaterThan(9000);
    for (const seat of fixtures.seats) {
      let blocked = false;
      for (const w of collision) {
        const px = Math.max(w.x, Math.min(seat.standX, w.x + w.w));
        const py = Math.max(w.y, Math.min(seat.standY, w.y + w.h));
        if ((seat.standX - px) ** 2 + (seat.standY - py) ** 2 < 10 * 10) blocked = true;
      }
      expect(blocked, `${seat.id} stand point exact-free`).toBe(false);
    }
  });

  test("all fixture seats are reachable from the coffee-shop entry", () => {
    const entry = fixtures.starts.find((s) => s.id === "coffee_entry")!;
    for (const seat of fixtures.seats) {
      const path = nav.findPath(collision, entry.x, entry.y, seat.standX, seat.standY);
      expect(path, `coffee entry → ${seat.id}`).not.toBeNull();
      const last = path![path!.length - 1];
      expect(last).toEqual({ x: seat.standX, y: seat.standY });
    }
  });

  test("smooth() preserves full collider clearance along segments past corners", () => {
    const cases: Array<[[number, number], [number, number]]> = [
      [[325, 598], [290, 550]],
      [[2501, 727], [758, 544]],
      [[782, 1345], [2225, 1241]],
      [[2439, 491], [704, 613]],
      [[2933, 1153], [535, 1602]],
    ];
    for (const [[sx, sy], [tx, ty]] of cases) {
      const raw = nav.findPath(collision, sx, sy, tx, ty);
      expect(raw, `raw (${sx},${sy})->(${tx},${ty})`).not.toBeNull();
      const smoothed = nav.smooth(collision, raw)!;
      for (let i = 0; i < smoothed.length - 1; i++) {
        const a = smoothed[i];
        const b = smoothed[i + 1];
        const steps = Math.max(10, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
        let minDist = Infinity;
        let detail = "";
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const x = a.x + (b.x - a.x) * t;
          const y = a.y + (b.y - a.y) * t;
          for (let wi = 0; wi < collision.length; wi++) {
            const w = collision[wi];
            const cx = Math.max(w.x, Math.min(x, w.x + w.w));
            const cy = Math.max(w.y, Math.min(y, w.y + w.h));
            const d = Math.hypot(x - cx, y - cy);
            if (d < minDist) {
              minDist = d;
              if (d < COLLIDER - 1e-6) {
                detail = `(${sx},${sy})->(${tx},${ty}) seg ${i} t=${t.toFixed(2)} vs (${w.x},${w.y},${w.w}x${w.h})`;
              }
            }
          }
        }
        expect(minDist, detail).toBeGreaterThanOrEqual(COLLIDER - 1e-6);
      }
    }
  });
});

function navCellBlocked(gx: number, gy: number): boolean {
  // Recompute via Nav grid visibility: target cell <=> probe nearest free path
  // is not needed; the fixture grid is checkable via a cheap helper below.
  // Build the canonical 16px nav grid once (same formula as derive_layout.py).
  const nx = Math.ceil(doc.size.w / 16);
  const ny = Math.ceil(doc.size.h / 16);
  const cx = gx * 16;
  const cy = gy * 16;
  for (const w of collision) {
    if (
      Math.max(w.x - 10, cx) < Math.min(w.x + w.w + 10, cx + 16) &&
      Math.max(w.y - 10, cy) < Math.min(w.y + w.h + 10, cy + 16)
    ) {
      return true;
    }
  }
  void nx;
  void ny;
  return false;
}

describe("run-home plan", () => {
  test("corridor → pod1 yields a job whose speed never exceeds the 340 jog cap", () => {
    const plan = planRunHome(nav, collision, HALL[0], HALL[1], POD1_INSIDE[0], POD1_INSIDE[1]);
    expect(plan).not.toBeNull();
    expect(plan!.jogSpeed).toBeLessThanOrEqual(HOME_JOG_SPEED + 1e-6);
    expect(plan!.durMs).toBeGreaterThanOrEqual(MIN_GLIDE_MS);
  });

  test("walking the plan through the shared resolver never penetrates collision", () => {
    const plan = planRunHome(nav, collision, HALL[0], HALL[1], POD1_INSIDE[0], POD1_INSIDE[1])!;
    let x = HALL[0];
    let y = HALL[1];
    let wp = 0;
    let stuck = 0;
    let frames = 0;
    let penetrated = 0;
    while (!(wp >= plan.pts.length - 1) && frames++ < 4000) {
      const r = stepRunHome(collision, plan, x, y, wp, stuck, 1 / 60);
      x = r.x;
      y = r.y;
      wp = r.wp;
      stuck = r.stuck;
      for (const w of collision) {
        const cx = Math.max(w.x, Math.min(x, w.x + w.w));
        const cy = Math.max(w.y, Math.min(y, w.y + w.h));
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy < COLLIDER * COLLIDER) penetrated++;
      }
      if (r.done) break;
    }
    expect(penetrated).toBe(0);
    expect(frames).toBeLessThan(4000);
  });
});
