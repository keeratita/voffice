// Animated west-lounge spawn Corgi overlay:
//  - sits clear inside the spawn rug beside office_spawn without blocking nav/seats
//  - hard-alpha, STACK_PALETTE-locked smiling idle loop + click butt-shake sequence
//  - honours prefers-reduced-motion (static idle + static butt pose on click).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  CORGI_ANIM_FRAME,
  CORGI_ANIM_TOKENS,
  CORGI_IDLE_FRAME_COUNT,
  CORGI_IDLE_FRAME_MS,
  CORGI_REDUCED_SHAKE_FRAME,
  CORGI_REDUCED_SHAKE_MS,
  CORGI_SHAKE_FRAME_COUNT,
  CORGI_SHAKE_FRAME_MS,
  SPAWN_CORGI_PLACEMENT,
  auditPixelBuffer,
  buildCorgiFrames,
  composeStackMap,
  corgiIdleFrame,
  corgiShakeFrame,
  corgiStateForTime,
  createPixelBuffer,
  packToken,
  type LayoutFixtures,
  type PixelBuffer,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import { corgiAnchors } from "../src/runtime/office-corgi";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();

const ALLOWED_COLORS = new Set(CORGI_ANIM_TOKENS.map((t) => packToken(t)));

function sig(buf: PixelBuffer): string {
  return createHash("sha256")
    .update(Buffer.from(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength))
    .digest("hex");
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

describe("spawn corgi placement", () => {
  test("sits cleanly inside west_lounge sand rug, clear of spawn, props and seat stands", () => {
    const anchors = corgiAnchors();
    expect(anchors).toHaveLength(1);
    const corgi = anchors[0]!;
    const rug = FIXTURES.floors.find((f) => f.id === "west_lounge_rug")!;
    expect(corgi.hitRect.x).toBeGreaterThanOrEqual(rug.rect.x);
    expect(corgi.hitRect.x + corgi.hitRect.w).toBeLessThanOrEqual(rug.rect.x + rug.rect.w);
    expect(corgi.hitRect.y).toBeGreaterThanOrEqual(rug.rect.y);
    expect(corgi.hitRect.y + corgi.hitRect.h).toBeLessThanOrEqual(rug.rect.y + rug.rect.h);

    const spawn = DOC.spawn!;
    const spawnDist = Math.hypot(corgi.x - spawn.x, corgi.y - spawn.y);
    expect(spawnDist).toBeGreaterThanOrEqual(40);
    expect(spawnDist).toBeLessThanOrEqual(100);

    for (const p of FIXTURES.props) {
      if (p.surface !== "ground") continue;
      expect(rectsOverlap(corgi.hitRect, p.rect), `overlaps ${p.id}`).toBe(false);
    }
    for (const seat of FIXTURES.seats) {
      const inside =
        seat.standX >= corgi.hitRect.x &&
        seat.standX <= corgi.hitRect.x + corgi.hitRect.w &&
        seat.standY >= corgi.hitRect.y &&
        seat.standY <= corgi.hitRect.y + corgi.hitRect.h;
      expect(inside, `blocks ${seat.id}`).toBe(false);
    }
  });
});

describe("spawn corgi smiling idle & butt-shake animation", () => {
  test("all frames are deterministic, hard-alpha, and strictly STACK_PALETTE locked", () => {
    const frames = buildCorgiFrames();
    expect(frames.idle).toHaveLength(CORGI_IDLE_FRAME_COUNT);
    expect(frames.shake).toHaveLength(CORGI_SHAKE_FRAME_COUNT);
    for (const buf of [...frames.idle, ...frames.shake]) {
      expect(buf.width).toBe(CORGI_ANIM_FRAME.w);
      expect(buf.height).toBe(CORGI_ANIM_FRAME.h);
      const audit = auditPixelBuffer(buf);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.opaque).toBeGreaterThan(150);
      expect(audit.opaque).toBeLessThan(450);
      for (const px of buf.data) {
        if ((px >>> 24) === 0) continue;
        expect(ALLOWED_COLORS.has(px >>> 0), `unexpected color ${px.toString(16)}`).toBe(true);
      }
    }
    expect(sig(corgiIdleFrame(0))).toBe(sig(corgiIdleFrame(CORGI_IDLE_FRAME_COUNT)));
    expect(sig(corgiShakeFrame(CORGI_REDUCED_SHAKE_FRAME))).toBe(
      sig(frames.shake[CORGI_REDUCED_SHAKE_FRAME]!)
    );
  });

  test("idle loop animates smiling faces and shake sequence shifts butt left/right", () => {
    const frames = buildCorgiFrames();
    expect(new Set(frames.idle.map(sig)).size).toBeGreaterThanOrEqual(4);
    expect(new Set(frames.shake.map(sig)).size).toBeGreaterThanOrEqual(7);
    // Horizontal centroid shifts noticeably left then right across the shake.
    const centroidX = (buf: PixelBuffer): number => {
      let sx = 0;
      let n = 0;
      for (let y = 0; y < buf.height; y++) {
        for (let x = 0; x < buf.width; x++) {
          if ((buf.data[y * buf.width + x]! >>> 24) === 0) continue;
          sx += x;
          n++;
        }
      }
      return sx / n;
    };
    const leftX = centroidX(frames.shake[3]!);
    const rightX = centroidX(frames.shake[5]!);
    expect(rightX - leftX).toBeGreaterThan(1.2);
  });

  test("compositing idle and butt frames onto the map keeps 0 partial alpha and <=256 colors", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const base = map.render();
    const ox = SPAWN_CORGI_PLACEMENT.x - CORGI_ANIM_FRAME.anchorX;
    const oy = SPAWN_CORGI_PLACEMENT.y - CORGI_ANIM_FRAME.anchorY;
    for (const overlay of [corgiIdleFrame(0), corgiIdleFrame(3), corgiShakeFrame(3), corgiShakeFrame(5)]) {
      const out = createPixelBuffer(base.width, base.height, 0);
      out.data.set(base.data);
      for (let y = 0; y < overlay.height; y++) {
        for (let x = 0; x < overlay.width; x++) {
          const px = overlay.data[y * overlay.width + x]! >>> 0;
          if ((px >>> 24) === 0) continue;
          out.data[(oy + y) * out.width + ox + x] = px;
        }
      }
      const audit = auditPixelBuffer(out);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.transparent).toBe(0);
      expect(audit.distinctColors).toBeLessThanOrEqual(256);
    }
  });

  test("timing helper loops smiling idle, plays one-shot butt shake, and honours reduced motion", () => {
    expect(corgiStateForTime(1000, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 0,
      shakeDone: false,
    });
    expect(corgiStateForTime(1000 + 4 * CORGI_IDLE_FRAME_MS, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 4,
      shakeDone: false,
    });
    expect(
      corgiStateForTime(1000 + CORGI_IDLE_FRAME_COUNT * CORGI_IDLE_FRAME_MS, 1000, null, false)
    ).toEqual({ mode: "idle", frame: 0, shakeDone: false });

    expect(corgiStateForTime(2000, 1000, 2000, false)).toEqual({
      mode: "shake",
      frame: 0,
      shakeDone: false,
    });
    expect(corgiStateForTime(2000 + 5 * CORGI_SHAKE_FRAME_MS, 1000, 2000, false)).toEqual({
      mode: "shake",
      frame: 5,
      shakeDone: false,
    });
    const done = corgiStateForTime(
      2000 + CORGI_SHAKE_FRAME_COUNT * CORGI_SHAKE_FRAME_MS,
      1000,
      2000,
      false
    );
    expect(done.mode).toBe("idle");
    expect(done.shakeDone).toBe(true);

    expect(corgiStateForTime(1000 + 5 * CORGI_IDLE_FRAME_MS, 1000, null, true)).toEqual({
      mode: "idle",
      frame: 0,
      shakeDone: false,
    });
    expect(corgiStateForTime(2500, 1000, 2000, true)).toEqual({
      mode: "shake",
      frame: CORGI_REDUCED_SHAKE_FRAME,
      shakeDone: false,
    });
    expect(corgiStateForTime(2000 + CORGI_REDUCED_SHAKE_MS, 1000, 2000, true)).toEqual({
      mode: "idle",
      frame: 0,
      shakeDone: true,
    });
  });
});
