// Animated South Street fountain:
//  - static three-tier stone fountain volume integrated into KIT + layout
//  - placed in the first marked South Street gap without breaking nav/seats
//  - seamless 12-frame hard-alpha waterfall overlay, palette-locked & reduced-motion aware.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  ALL_KIT_MODELS,
  FOUNTAIN_ENVELOPE,
  FOUNTAIN_FOOTPRINT,
  FOUNTAIN_WATER_FRAME,
  FOUNTAIN_WATER_FRAME_COUNT,
  FOUNTAIN_WATER_FRAME_MS,
  FOUNTAIN_WATER_TOKENS,
  KIT,
  auditPixelBuffer,
  buildFountainWaterFrames,
  cacheFor,
  composeStackMap,
  createPixelBuffer,
  fountainFrameForTime,
  fountainVolume,
  fountainWaterFrame,
  getPixel,
  kitByObject,
  packToken,
  tokenRgb,
  turntableSizeFor,
  type LayoutFixtures,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();

const WATER_COLOURS = new Set(FOUNTAIN_WATER_TOKENS.map((token) => packToken(token)));

function occupied(vol: ReturnType<typeof fountainVolume>, x: number, y: number, z: number): boolean {
  return vol.occ[z * vol.strideZ + y * vol.w + x] !== 0;
}

function frameSignature(frame: ReturnType<typeof fountainWaterFrame>): string {
  return createHash("sha256")
    .update(Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength))
    .digest("hex");
}

describe("stone fountain model", () => {
  test("validated 92×68×56 ground SOLID in KIT; octagonal footprint, normals and cache fit", () => {
    expect(FOUNTAIN_ENVELOPE).toEqual({ w: 92, l: 68, h: 56 });
    expect(FOUNTAIN_FOOTPRINT).toEqual({ w: 92, h: 68 });
    const kit = KIT.fountain;
    expect(kit.object).toBe("fountain");
    expect(kit.surface).toBe("ground");
    expect(kit.solid).toBe(true);
    expect(kit.lift).toBe(0);
    expect(kitByObject("fountain")).toBe(kit);
    expect(kit.volume.w).toBe(92);
    expect(kit.volume.l).toBe(68);
    expect(kit.volume.h).toBe(56);
    expect(ALL_KIT_MODELS.filter((m) => m.object === "fountain")).toHaveLength(1);

    const vol = kit.volume;
    expect(vol.occCount).toBeGreaterThan(5_000);
    expect(vol.vNorm).not.toBeNull();
    // Chamfered octagonal plan: plinth corners are cut, centre is solid.
    expect(occupied(vol, 0, 0, 0)).toBe(false);
    expect(occupied(vol, 91, 0, 0)).toBe(false);
    expect(occupied(vol, 0, 67, 0)).toBe(false);
    expect(occupied(vol, 91, 67, 0)).toBe(false);
    expect(occupied(vol, 45, 33, 0)).toBe(true);
    // Tier silhouette: main-basin water at z=11, middle rim at z=30, upper
    // rim at z=46 and the finial apex at z=55 (the model's top layer).
    expect(occupied(vol, 25, 32, 11)).toBe(true);
    expect(occupied(vol, 45, 21, 30)).toBe(true);
    expect(occupied(vol, 45, 26, 46)).toBe(true);
    expect(occupied(vol, 45, 33, 55)).toBe(true);
    // Main-pool surface voxels are painted with water tokens, not stone.
    // (Static water also uses the blueHi/blueFront/screen shading tokens.)
    const staticWaterTokens = [
      ...FOUNTAIN_WATER_TOKENS,
      "blueHi",
      "blueFront",
      "screen",
      "blueDark",
    ] as const;
    const waterRgb = new Set(
      staticWaterTokens.map((t) => {
        const [r, g, b] = tokenRgb(t);
        return `${r},${g},${b}`;
      })
    );
    const idx = (11 * vol.strideZ + 32 * vol.w + 25) * 3;
    expect(waterRgb.has(`${vol.rgb[idx]},${vol.rgb[idx + 1]},${vol.rgb[idx + 2]}`)).toBe(true);

    const cache = cacheFor(vol);
    const size = turntableSizeFor(vol);
    const sprite = cache.get(0);
    expect(sprite.runCount).toBeGreaterThan(0);
    const anchor = size >> 1;
    expect(sprite.minDx).toBeGreaterThan(-anchor);
    expect(sprite.maxDx).toBeLessThan(size - anchor);
    expect(sprite.minDy).toBeGreaterThan(-anchor);
    expect(sprite.maxDy).toBeLessThan(size - anchor);
  });
});

describe("South Street placement", () => {
  test("two fountains sit in the marked gaps, raised to match the reference, clear of neighbours and nav intact", () => {
    const left = FIXTURES.props.find((p) => p.id === "south_street_fountain");
    const right = FIXTURES.props.find((p) => p.id === "south_street_fountain_east");
    expect(left).toBeDefined();
    expect(right).toBeDefined();
    for (const fountain of [left!, right!]) {
      expect(fountain.object).toBe("fountain");
      expect(fountain.zone).toBe("south_street_fountain");
      expect(fountain.surface).toBe("ground");
      expect(fountain.solid).toBe(true);
      expect(fountain.y).toBe(1379); // +19px total with South Street row to keep >=32px clearance from pod17.south & booth.north
      expect(fountain.w).toBe(92);
      expect(fountain.h).toBe(68);
      expect(fountain.label).toBe("the South Street fountain");
    }
    // Left gap: centred between the side table after bench 1 and bench 2 (42px each side).
    expect(left!.x).toBe(1033);
    expect(left!.rect).toEqual({ x: 987, y: 1345, w: 92, h: 68 });
    // Right gap: mirrored between the side table after bench 2 and bench 3 (42px each side).
    expect(right!.x).toBe(1363);
    expect(right!.rect).toEqual({ x: 1317, y: 1345, w: 92, h: 68 });
    const table1 = FIXTURES.props.find((p) => p.id === "bench_side_table_south_1")!;
    const bench2 = FIXTURES.props.find((p) => p.id === "garden_bench_south_2")!;
    const table2 = FIXTURES.props.find((p) => p.id === "bench_side_table_south_2")!;
    const bench3 = FIXTURES.props.find((p) => p.id === "garden_bench_south_3")!;
    expect(left!.rect.x - (table1.rect.x + table1.rect.w)).toBe(42);
    expect(bench2.rect.x - (left!.rect.x + left!.rect.w)).toBe(42);
    expect(right!.rect.x - (table2.rect.x + table2.rect.w)).toBe(42);
    expect(bench3.rect.x - (right!.rect.x + right!.rect.w)).toBe(42);
    expect(new Set([left!.x, right!.x]).size).toBe(2);

    for (const fountain of [left!, right!]) {
      const solid = FIXTURES.solids.find((s) => s.propId === fountain.id);
      expect(solid).toMatchObject(fountain.rect);
      expect(
        DOC.solids?.some((s) => s.x === fountain.rect.x && s.y === fountain.rect.y && s.w === 92 && s.h === 68)
      ).toBe(true);
    }
    // Existing seats are untouched: still 149, and the passable bench row stays clear of both footprints.
    expect(FIXTURES.seats.length).toBe(149);
    expect(FIXTURES.seats.some((s) => s.objectId.includes("fountain"))).toBe(false);
    for (const seat of FIXTURES.seats) {
      for (const fountain of [left!, right!]) {
        const inside =
          seat.standX >= fountain.rect.x &&
          seat.standX < fountain.rect.x + fountain.rect.w &&
          seat.standY >= fountain.rect.y &&
          seat.standY < fountain.rect.y + fountain.rect.h;
        expect(inside, `${seat.id} stand blocked by ${fountain.id}`).toBe(false);
      }
    }
    expect(FIXTURES.routesSummary.failed).toEqual([]);
    expect(FIXTURES.routesSummary.reachableFromAllStarts).toBe(149);
  });

  test("composed map renders both static fountains, hard-pixel palette-locked", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const matches = map.props.filter((p) => p.prop.object === "fountain");
    expect(matches.map((p) => p.prop.id)).toEqual([
      "south_street_fountain",
      "south_street_fountain_east",
    ]);
    for (const match of matches) {
      expect(match.modelId).toBe("fountain");
      expect(match.volume).toBe(KIT.fountain.volume);
      expect(match.accent).toBeNull();
      expect(match.decorVariant).toBeNull();
      expect(match.z).toBe(0);
      expect(map.scene.get(match.prop.id)).toBeDefined();
    }
    const frame = map.render();
    const audit = auditPixelBuffer(frame);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    // Static water glass is visibly painted over the plain wood floor in both gaps.
    const gapFloor = composeStackMap(
      DOC,
      { ...FIXTURES, props: FIXTURES.props.filter((p) => p.object !== "fountain") },
      IMAGES
    ).render();
    let changed = 0;
    for (let y = 1270; y < 1430; y++) {
      for (let x = 960; x < 1420; x++) {
        if (getPixel(frame, x, y) !== getPixel(gapFloor, x, y)) changed++;
      }
    }
    expect(changed).toBeGreaterThan(5_000);
  });
});

describe("waterfall overlay", () => {
  test("12 deterministic frames, hard alpha, palette-locked, transparent except water pixels", () => {
    expect(FOUNTAIN_WATER_FRAME_COUNT).toBe(12);
    expect(FOUNTAIN_WATER_FRAME_MS).toBe(110);
    const frames = buildFountainWaterFrames();
    expect(frames).toHaveLength(12);
    const signatures = new Set<string>();
    for (const frame of frames) {
      expect(frame.width).toBe(FOUNTAIN_WATER_FRAME.w);
      expect(frame.height).toBe(FOUNTAIN_WATER_FRAME.h);
      const audit = auditPixelBuffer(frame);
      expect(audit.partialAlpha, "partial alpha").toBe(0);
      expect(audit.transparent, "overlay stays sparse").toBeGreaterThan(frame.width * frame.height * 0.9);
      expect(audit.opaque).toBeGreaterThan(300);
      expect(audit.opaque).toBeLessThan(650);
      expect(audit.distinctColors).toBeLessThanOrEqual(FOUNTAIN_WATER_TOKENS.length);
      for (const px of frame.data) {
        if ((px >>> 24) === 0) continue;
        expect(WATER_COLOURS.has(px >>> 0), `non-water pixel ${px.toString(16)}`).toBe(true);
      }
      signatures.add(frameSignature(frame));
    }
    expect(signatures.size, "every frame distinct").toBe(12);
    const repeats = buildFountainWaterFrames();
    for (let i = 0; i < 12; i++) {
      expect(frameSignature(frames[i]!)).toBe(frameSignature(repeats[i]!));
      expect(frameSignature(fountainWaterFrame(i + 12))).toBe(frameSignature(frames[i]!));
    }
    // ALL opaque pixels lie inside the frame bounds by construction; verify
    // the jet/droplets reach the top while ripples stay in the pools' band.
    let minY = 999;
    let maxY = -1;
    for (let y = 0; y < FOUNTAIN_WATER_FRAME.h; y++) {
      for (let x = 0; x < FOUNTAIN_WATER_FRAME.w; x++) {
        if ((frames[0]!.data[y * FOUNTAIN_WATER_FRAME.w + x]! >>> 24) === 0) continue;
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    expect(minY).toBeGreaterThan(0);
    expect(minY).toBeLessThan(FOUNTAIN_WATER_FRAME.anchorY - 50);
    expect(maxY).toBeLessThan(FOUNTAIN_WATER_FRAME.anchorY + 16);
  });

  test("falls cascade downward and the 12-frame loop wraps as smoothly as any other step", () => {
    const frames = buildFountainWaterFrames();
    const changedBetween = (a: ReturnType<typeof fountainWaterFrame>, b: ReturnType<typeof fountainWaterFrame>) => {
      let n = 0;
      for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) n++;
      return n;
    };
    const diffs = frames.map((f, i) => changedBetween(f, frames[(i + 1) % frames.length]!));
    for (const d of diffs) {
      expect(d).toBeGreaterThan(350);
      expect(d).toBeLessThan(620);
    }
    // Frame 11 → 0 is statistically identical to the other 11 transitions (no pop).
    const seam = diffs[11]!;
    const others = diffs.slice(0, 11);
    expect(seam).toBeGreaterThanOrEqual(Math.min(...others));
    expect(seam).toBeLessThanOrEqual(Math.max(...others));

    // Genuine churn in the cascade band (anchorY-42.. anchorY-8), not just
    // decorative extent outside the bowls.
    let cascadeChanges = 0;
    for (let y = FOUNTAIN_WATER_FRAME.anchorY - 42; y <= FOUNTAIN_WATER_FRAME.anchorY - 8; y++) {
      for (let x = 20; x < 80; x++) {
        const idx = y * FOUNTAIN_WATER_FRAME.w + x;
        if (frames[0]!.data[idx] !== frames[1]!.data[idx]) cascadeChanges++;
      }
    }
    expect(cascadeChanges).toBeGreaterThan(80);
  });

  test("frame timing helper loops on 12 frames, clamps old clocks and freezes to frame 0 for reduced motion", () => {
    expect(fountainFrameForTime(1000, 1000, false)).toBe(0);
    expect(fountainFrameForTime(1109, 1000, false)).toBe(0);
    expect(fountainFrameForTime(1110, 1000, false)).toBe(1);
    expect(fountainFrameForTime(1000 + 11 * 110, 1000, false)).toBe(11);
    expect(fountainFrameForTime(1000 + 12 * 110, 1000, false)).toBe(0);
    expect(fountainFrameForTime(1000 + 37 * 110 + 55, 1000, false)).toBe(1);
    expect(fountainFrameForTime(500, 1000, false)).toBe(0);
    expect(fountainFrameForTime(1000 + 7 * 110, 1000, true)).toBe(0);
    expect(fountainFrameForTime(1000 + 7 * 110 + 55, 1000, true)).toBe(0);
  });

  test("compositing frame 0 onto both rendered fountains keeps every pixel opaque", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    const props = FIXTURES.props.filter((p) => p.object === "fountain");
    const frame = map.render();
    const water = fountainWaterFrame(0);
    const out = createPixelBuffer(frame.width, frame.height, 0);
    out.data.set(frame.data);
    let overlaid = 0;
    for (const prop of props) {
      const ox = prop.x - FOUNTAIN_WATER_FRAME.anchorX;
      const oy = prop.y - FOUNTAIN_WATER_FRAME.anchorY;
      for (let y = 0; y < water.height; y++) {
        for (let x = 0; x < water.width; x++) {
          const px = water.data[y * water.width + x]! >>> 0;
          if ((px >>> 24) === 0) continue;
          out.data[(oy + y) * out.width + ox + x] = px;
          overlaid++;
        }
      }
    }
    const audit = auditPixelBuffer(out);
    expect(props).toHaveLength(2);
    expect(overlaid).toBeGreaterThan(600);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.opaque).toBe(frame.width * frame.height);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
  });
});
