// Animated Siberian Husky overlay beside the first bench in front of Large 1:
//  - sits beside garden_bench_north_1 with a wagging plume tail idle loop
//  - click plays a purely visual howl animation (head thrown back, open
//    howling mouth, squeezed-shut eyes, tear and pale-blue howl puffs), no audio
//  - strictly STACK_PALETTE-locked, hard-alpha, reduced-motion aware.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  BENCH_HUSKY_PLACEMENT,
  HUSKY_ANIM_FRAME,
  HUSKY_ANIM_TOKENS,
  HUSKY_IDLE_FRAME_COUNT,
  HUSKY_IDLE_FRAME_MS,
  HUSKY_REDUCED_HOWL_FRAME,
  HUSKY_REDUCED_HOWL_MS,
  HUSKY_HOWL_FRAME_COUNT,
  HUSKY_HOWL_FRAME_MS,
  auditPixelBuffer,
  buildHuskyFrames,
  composeStackMap,
  createPixelBuffer,
  huskyIdleFrame,
  huskyStateForTime,
  huskyHowlFrame,
  packToken,
  type LayoutFixtures,
  type PixelBuffer,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import { huskyAnchors } from "../src/runtime/office-husky";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();

const ALLOWED_COLORS = new Set(HUSKY_ANIM_TOKENS.map((t) => packToken(t)));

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

function opaqueInBox(
  buf: PixelBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  let n = 0;
  for (let ly = y0; ly <= y1; ly++) {
    for (let lx = x0; lx <= x1; lx++) {
      const fx = HUSKY_ANIM_FRAME.anchorX + lx;
      const fy = HUSKY_ANIM_FRAME.anchorY + ly;
      if (fx < 0 || fy < 0 || fx >= buf.width || fy >= buf.height) continue;
      if ((buf.data[fy * buf.width + fx]! >>> 24) !== 0) n++;
    }
  }
  return n;
}

describe("bench husky placement", () => {
  test("sits beside the first Large 1 bench, clear of props and seat stands", () => {
    const anchors = huskyAnchors();
    expect(anchors).toHaveLength(1);
    const husky = anchors[0]!;
    expect(husky.id).toBe(BENCH_HUSKY_PLACEMENT.id);
    expect(husky.x).toBe(BENCH_HUSKY_PLACEMENT.x);
    expect(husky.y).toBe(BENCH_HUSKY_PLACEMENT.y);

    const large1 = DOC.rooms.find((r) => r.id === "large1")!;
    const bench = FIXTURES.props.find((p) => p.id === "garden_bench_north_1")!;
    // The bench is the first one directly in front (south) of Large 1.
    expect(bench.rect.y).toBeGreaterThan(large1.y + large1.h);
    expect(bench.x).toBeGreaterThanOrEqual(large1.x);
    expect(bench.x).toBeLessThan(large1.x + large1.w / 2);
    // The husky sits right beside the bench (to its right with a clear gap).
    expect(husky.hitRect.x).toBeGreaterThan(bench.rect.x + bench.rect.w + 8);
    expect(husky.hitRect.x - (bench.rect.x + bench.rect.w)).toBeLessThan(24);
    expect(husky.hitRect.y).toBeLessThan(bench.rect.y + bench.rect.h);
    expect(husky.hitRect.y + husky.hitRect.h).toBeGreaterThan(bench.rect.y);

    for (const p of FIXTURES.props) {
      if (p.surface !== "ground") continue;
      expect(rectsOverlap(husky.hitRect, p.rect), `overlaps ${p.id}`).toBe(false);
    }
    for (const seat of FIXTURES.seats) {
      const inside =
        seat.standX >= husky.hitRect.x &&
        seat.standX <= husky.hitRect.x + husky.hitRect.w &&
        seat.standY >= husky.hitRect.y &&
        seat.standY <= husky.hitRect.y + husky.hitRect.h;
      expect(inside, `blocks ${seat.id}`).toBe(false);
    }
  });
});

describe("bench husky sitting tail-wag idle & howl animation", () => {
  test("all frames are deterministic, hard-alpha, sizable, and strictly STACK_PALETTE locked", () => {
    const frames = buildHuskyFrames();
    expect(frames.idle).toHaveLength(HUSKY_IDLE_FRAME_COUNT);
    expect(frames.howl).toHaveLength(HUSKY_HOWL_FRAME_COUNT);
    for (const buf of [...frames.idle, ...frames.howl]) {
      expect(buf.width).toBe(HUSKY_ANIM_FRAME.w);
      expect(buf.height).toBe(HUSKY_ANIM_FRAME.h);
      const audit = auditPixelBuffer(buf);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.opaque).toBeGreaterThan(350);
      expect(audit.opaque).toBeLessThan(1200);
      for (const px of buf.data) {
        if ((px >>> 24) === 0) continue;
        expect(ALLOWED_COLORS.has(px >>> 0), `unexpected color ${px.toString(16)}`).toBe(true);
      }
    }
    expect(sig(huskyIdleFrame(0))).toBe(sig(huskyIdleFrame(HUSKY_IDLE_FRAME_COUNT)));
    expect(sig(huskyHowlFrame(HUSKY_REDUCED_HOWL_FRAME))).toBe(
      sig(frames.howl[HUSKY_REDUCED_HOWL_FRAME]!)
    );
  });

  test("idle animates the plume tail left/right while the sitting body stays steady", () => {
    const frames = buildHuskyFrames();
    expect(new Set(frames.idle.map(sig)).size).toBeGreaterThanOrEqual(3);
    const right = frames.idle[1]!;
    const left = frames.idle[4]!;
    // Right-wag tail reaches further past the body on the right side.
    expect(opaqueInBox(right, 14, -27, 24, -16)).toBeGreaterThan(
      opaqueInBox(left, 14, -27, 24, -16) + 10
    );
    expect(opaqueInBox(left, 2, -27, 12, -16)).toBeGreaterThan(
      opaqueInBox(right, 2, -27, 12, -16) + 10
    );
    // Head/sitting body pixels are unchanged during idle tail wagging.
    let bodyDiff = 0;
    for (let ly = -34; ly <= 3; ly++) {
      for (let lx = -16; lx <= 5; lx++) {
        const fx = HUSKY_ANIM_FRAME.anchorX + lx;
        const fy = HUSKY_ANIM_FRAME.anchorY + ly;
        if (fx < 0 || fy < 0 || fx >= right.width || fy >= right.height) continue;
        const idx = fy * right.width + fx;
        if (right.data[idx] !== left.data[idx]) bodyDiff++;
      }
    }
    expect(bodyDiff).toBe(0);
  });

  test("click howl throws the head back with an open mouth, tear/puffs and settles", () => {
    const frames = buildHuskyFrames();
    expect(new Set(frames.howl.map(sig)).size).toBeGreaterThanOrEqual(6);
    const idle = frames.idle[0]!;
    const peak = frames.howl[HUSKY_REDUCED_HOWL_FRAME]!;
    expect(sig(peak)).not.toBe(sig(idle));
    // The raised snout/nose reaches above the idle sitting pose.
    expect(opaqueInBox(peak, -9, -44, -2, -39)).toBeGreaterThan(4);
    expect(opaqueInBox(idle, -9, -44, -2, -39)).toBe(0);
    // Open howling mouth: coral throat and pink tongue right beneath the upturned nose.
    const mouthColors = new Set([packToken("coralFront"), packToken("coralHi")]);
    let mouthPx = 0;
    for (let ly = -39; ly <= -34; ly++) {
      for (let lx = -8; lx <= -2; lx++) {
        const fx = HUSKY_ANIM_FRAME.anchorX + lx;
        const fy = HUSKY_ANIM_FRAME.anchorY + ly;
        if (mouthColors.has(peak.data[fy * peak.width + fx]! >>> 0)) mouthPx++;
      }
    }
    expect(mouthPx).toBeGreaterThanOrEqual(6);
    // Dark interior of the open mouth.
    let darkMouthPx = 0;
    for (let ly = -39; ly <= -35; ly++) {
      for (let lx = -8; lx <= -3; lx++) {
        const fx = HUSKY_ANIM_FRAME.anchorX + lx;
        const fy = HUSKY_ANIM_FRAME.anchorY + ly;
        if ((peak.data[fy * peak.width + fx]! >>> 0) === packToken("inkDark")) darkMouthPx++;
      }
    }
    expect(darkMouthPx).toBeGreaterThanOrEqual(4);
    // Pale-blue howl puffs float left of the upturned muzzle.
    const puffColors = new Set([
      packToken("blueDark"),
      packToken("blue"),
      packToken("blueHi"),
      packToken("paper"),
    ]);
    let puffPx = 0;
    for (let ly = -39; ly <= -31; ly++) {
      for (let lx = -17; lx <= -8; lx++) {
        const fx = HUSKY_ANIM_FRAME.anchorX + lx;
        const fy = HUSKY_ANIM_FRAME.anchorY + ly;
        if (puffColors.has(peak.data[fy * peak.width + fx]! >>> 0)) puffPx++;
      }
    }
    expect(puffPx).toBeGreaterThanOrEqual(8);
    // Tiny blue tear beneath the squinting eye on the white cheek.
    const tearIdx = (HUSKY_ANIM_FRAME.anchorY - 32) * peak.width + HUSKY_ANIM_FRAME.anchorX + 0;
    expect(peak.data[tearIdx]! >>> 0).toBe(packToken("blueHi"));
    expect(frames.idle[0]!.data[tearIdx]! >>> 0).not.toBe(packToken("blueHi"));
    // Squinting eye and dark outline mask pixels in the upper face area.
    let faceDark = 0;
    for (let ly = -37; ly <= -31; ly++) {
      for (let lx = -2; lx <= 5; lx++) {
        const fx = HUSKY_ANIM_FRAME.anchorX + lx;
        const fy = HUSKY_ANIM_FRAME.anchorY + ly;
        if ((peak.data[fy * peak.width + fx]! >>> 0) === packToken("outline")) faceDark++;
      }
    }
    expect(faceDark).toBeGreaterThanOrEqual(8);
    // Later howl frames differ from the peak (head bob, jaw tremble and puffs).
    expect(sig(frames.howl[4]!)).not.toBe(sig(peak));
    expect(sig(frames.howl[0]!)).not.toBe(sig(peak));
    expect(frames.howl[0]!.data[tearIdx]! >>> 0).not.toBe(packToken("blueHi"));
  });

  test("compositing idle and howl frames onto the map keeps 0 partial alpha and <=256 colors", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const base = map.render();
    const ox = BENCH_HUSKY_PLACEMENT.x - HUSKY_ANIM_FRAME.anchorX;
    const oy = BENCH_HUSKY_PLACEMENT.y - HUSKY_ANIM_FRAME.anchorY;
    for (const overlay of [
      huskyIdleFrame(0),
      huskyIdleFrame(1),
      huskyIdleFrame(4),
      huskyHowlFrame(HUSKY_REDUCED_HOWL_FRAME),
      huskyHowlFrame(4),
    ]) {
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

  test("timing helper loops tail-wag idle, plays one-shot howl, and respects reduced motion", () => {
    expect(huskyStateForTime(1000, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 0,
      howlDone: false,
    });
    expect(huskyStateForTime(1000 + 4 * HUSKY_IDLE_FRAME_MS, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 4,
      howlDone: false,
    });
    expect(
      huskyStateForTime(1000 + HUSKY_IDLE_FRAME_COUNT * HUSKY_IDLE_FRAME_MS, 1000, null, false)
    ).toEqual({ mode: "idle", frame: 0, howlDone: false });

    expect(huskyStateForTime(2000, 1000, 2000, false)).toEqual({
      mode: "howl",
      frame: 0,
      howlDone: false,
    });
    expect(huskyStateForTime(2000 + 3 * HUSKY_HOWL_FRAME_MS, 1000, 2000, false)).toEqual({
      mode: "howl",
      frame: 3,
      howlDone: false,
    });
    const done = huskyStateForTime(
      2000 + HUSKY_HOWL_FRAME_COUNT * HUSKY_HOWL_FRAME_MS,
      1000,
      2000,
      false
    );
    expect(done.mode).toBe("idle");
    expect(done.howlDone).toBe(true);

    expect(huskyStateForTime(1000 + 5 * HUSKY_IDLE_FRAME_MS, 1000, null, true)).toEqual({
      mode: "idle",
      frame: 0,
      howlDone: false,
    });
    expect(huskyStateForTime(2500, 1000, 2000, true)).toEqual({
      mode: "howl",
      frame: HUSKY_REDUCED_HOWL_FRAME,
      howlDone: false,
    });
    expect(huskyStateForTime(2000 + HUSKY_REDUCED_HOWL_MS, 1000, 2000, true)).toEqual({
      mode: "idle",
      frame: 0,
      howlDone: true,
    });
  });
});
