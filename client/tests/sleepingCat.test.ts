// Animated North Commons sleeping cat overlay:
//  - sparse hard-alpha tail-swish idle loop + click-triggered yawn sequence
//  - strictly palette-locked to STACK_PALETTE (0 partial alpha, <=256 colors)
//  - reduced-motion holds idle frame 0 and displays a static yawn pose on click.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  CAT_ANIM_FRAME,
  CAT_ANIM_TOKENS,
  CAT_IDLE_FRAME_COUNT,
  CAT_IDLE_FRAME_MS,
  CAT_REDUCED_YAWN_FRAME,
  CAT_REDUCED_YAWN_MS,
  CAT_YAWN_FRAME_COUNT,
  CAT_YAWN_FRAME_MS,
  auditPixelBuffer,
  buildCatFrames,
  catIdleFrame,
  catStateForTime,
  catYawnFrame,
  composeStackMap,
  createPixelBuffer,
  packToken,
  type LayoutFixtures,
  type PixelBuffer,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import { catAnchors } from "../src/runtime/office-cat";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();

const ALLOWED_COLORS = new Set(CAT_ANIM_TOKENS.map((t) => packToken(t)));

function sig(buf: PixelBuffer): string {
  return createHash("sha256")
    .update(Buffer.from(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength))
    .digest("hex");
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
      const fx = CAT_ANIM_FRAME.anchorX + lx;
      const fy = CAT_ANIM_FRAME.anchorY + ly;
      if ((buf.data[fy * buf.width + fx]! >>> 24) !== 0) n++;
    }
  }
  return n;
}

describe("sleeping cat anchors", () => {
  test("derives North Commons cat anchor and hit bounds covering ears and tail", () => {
    const anchors = catAnchors(FIXTURES);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]!.id).toBe("north_commons_cat");
    expect(anchors[0]!.x).toBe(1378);
    expect(anchors[0]!.y).toBe(334);
    expect(anchors[0]!.hitRect.y).toBeLessThan(325);
    expect(anchors[0]!.hitRect.h).toBeGreaterThan(18);
  });
});

describe("sleeping cat idle tail & yawn overlay", () => {
  test("all frames are deterministic, hard-alpha, sparse, and palette-locked", () => {
    const frames = buildCatFrames();
    expect(frames.idle).toHaveLength(CAT_IDLE_FRAME_COUNT);
    expect(frames.yawn).toHaveLength(CAT_YAWN_FRAME_COUNT);
    for (const buf of [...frames.idle, ...frames.yawn]) {
      expect(buf.width).toBe(CAT_ANIM_FRAME.w);
      expect(buf.height).toBe(CAT_ANIM_FRAME.h);
      const audit = auditPixelBuffer(buf);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.transparent).toBeGreaterThan(buf.width * buf.height * 0.75);
      expect(audit.opaque).toBeGreaterThan(15);
      for (const px of buf.data) {
        if ((px >>> 24) === 0) continue;
        expect(ALLOWED_COLORS.has(px >>> 0), `unexpected color ${px.toString(16)}`).toBe(true);
      }
    }
    expect(sig(catIdleFrame(0))).toBe(sig(catIdleFrame(CAT_IDLE_FRAME_COUNT)));
    expect(sig(catYawnFrame(CAT_REDUCED_YAWN_FRAME))).toBe(
      sig(frames.yawn[CAT_REDUCED_YAWN_FRAME]!)
    );
  });

  test("idle loop moves the tail across multiple poses while leaving the sleeping head untouched", () => {
    const frames = buildCatFrames();
    const idleSigs = new Set(frames.idle.map(sig));
    expect(idleSigs.size).toBeGreaterThanOrEqual(5);
    for (const buf of frames.idle) {
      // Idle frames animate the tail band above the rump only.
      expect(opaqueInBox(buf, 0, -14, 9, -4)).toBeGreaterThan(15);
      expect(opaqueInBox(buf, -17, -13, -3, -2)).toBe(0);
    }
  });

  test("yawn sequence animates the head, open mouth/tongue, breath puff and stretched tail", () => {
    const frames = buildCatFrames();
    const yawnSigs = new Set(frames.yawn.map(sig));
    expect(yawnSigs.size).toBeGreaterThanOrEqual(6);
    const wide = frames.yawn[CAT_REDUCED_YAWN_FRAME]!;
    // Head band and tall stretch tail both draw on the peak yawn frame.
    expect(opaqueInBox(wide, -12, -10, -3, -2)).toBeGreaterThan(40);
    expect(opaqueInBox(wide, 1, -15, 8, -5)).toBeGreaterThan(25);
    // Open mouth uses coralFront/coralHi inside the face.
    const mouthCoral = new Set([packToken("coralFront"), packToken("coralHi")]);
    let mouthPx = 0;
    for (let ly = -7; ly <= -2; ly++) {
      for (let lx = -11; lx <= -4; lx++) {
        const fx = CAT_ANIM_FRAME.anchorX + lx;
        const fy = CAT_ANIM_FRAME.anchorY + ly;
        if (mouthCoral.has(wide.data[fy * wide.width + fx]! >>> 0)) mouthPx++;
      }
    }
    expect(mouthPx).toBeGreaterThanOrEqual(8);
  });

  test("compositing idle and yawn frames onto the rendered map keeps 0 partial alpha and <=256 colors", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const prop = FIXTURES.props.find((p) => p.id === "north_commons_cat")!;
    const base = map.render();
    const ox = prop.x - CAT_ANIM_FRAME.anchorX;
    const oy = prop.y - CAT_ANIM_FRAME.anchorY;
    for (const overlay of [catIdleFrame(5), catYawnFrame(CAT_REDUCED_YAWN_FRAME)]) {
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

  test("timing helper cycles idle tail, plays one-shot yawn, and respects reduced motion", () => {
    expect(catStateForTime(1000, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 0,
      yawnDone: false,
    });
    expect(catStateForTime(1000 + 5 * CAT_IDLE_FRAME_MS, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 5,
      yawnDone: false,
    });
    expect(
      catStateForTime(1000 + CAT_IDLE_FRAME_COUNT * CAT_IDLE_FRAME_MS, 1000, null, false)
    ).toEqual({ mode: "idle", frame: 0, yawnDone: false });

    // Click triggers one-shot yawn, then completes back to idle.
    expect(catStateForTime(2000, 1000, 2000, false)).toEqual({
      mode: "yawn",
      frame: 0,
      yawnDone: false,
    });
    expect(catStateForTime(2000 + 3 * CAT_YAWN_FRAME_MS, 1000, 2000, false)).toEqual({
      mode: "yawn",
      frame: 3,
      yawnDone: false,
    });
    const after = catStateForTime(
      2000 + CAT_YAWN_FRAME_COUNT * CAT_YAWN_FRAME_MS,
      1000,
      2000,
      false
    );
    expect(after.mode).toBe("idle");
    expect(after.yawnDone).toBe(true);

    // Reduced motion freezes idle at frame 0 and holds a single static yawn frame.
    expect(catStateForTime(1000 + 7 * CAT_IDLE_FRAME_MS, 1000, null, true)).toEqual({
      mode: "idle",
      frame: 0,
      yawnDone: false,
    });
    expect(catStateForTime(2500, 1000, 2000, true)).toEqual({
      mode: "yawn",
      frame: CAT_REDUCED_YAWN_FRAME,
      yawnDone: false,
    });
    expect(catStateForTime(2000 + CAT_REDUCED_YAWN_MS, 1000, 2000, true)).toEqual({
      mode: "idle",
      frame: 0,
      yawnDone: true,
    });
  });
});
