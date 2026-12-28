// Espresso Bar barista NPC tests (one boy, one girl):
//  - stand behind coffee_counter inside the Espresso Bar open region, clear of
//    backbars, ground SOLIDS, and seat stand points
//  - use valid canonical Character catalog looks (masc & fem)
//  - compose deterministic, hard-alpha (0 partial-alpha) idle + greet frames
//    with STACK_PALETTE-locked barista uniforms and distinct idle/greet art
//  - remain clearly visible above coffee_counter under real prop/wall z-buffer
//    occlusion while their lower bodies tuck naturally behind the counter
//  - honour manual-clock timing and prefers-reduced-motion.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  CHARACTER_META,
  validateCharacterLook,
} from "../src/map/character/catalog";
import {
  BARISTA_FRAME,
  BARISTA_GREET_FRAME_COUNT,
  BARISTA_GREET_FRAME_MS,
  BARISTA_IDLE_FRAME_COUNT,
  BARISTA_IDLE_FRAME_MS,
  BARISTA_REDUCED_GREET_FRAME,
  BARISTA_REDUCED_GREET_MS,
  ESPRESSO_BARISTAS,
  MutableCharacterRenderSpec,
  auditPixelBuffer,
  baristaStateForTime,
  buildBaristaFrames,
  composeStackMap,
  wallFaceDepthForMapPixel,
  type LayoutFixtures,
  type PixelBuffer,
} from "../src/map/stack";
import { CharacterCompositor } from "../src/map/stack/characterCompositor";
import type { MapDoc } from "../src/map/types";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";
import { loadCharacterAtlasForTest } from "./helpers/characterAtlas";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;
const IMAGES = loadBakedWorldImagesForTest();
const ATLAS = loadCharacterAtlasForTest();
const COMP = new CharacterCompositor(ATLAS);

function sig(buf: PixelBuffer): string {
  return createHash("sha256")
    .update(Buffer.from(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength))
    .digest("hex");
}

function visiblePixelsAgainstMap(
  map: ReturnType<typeof composeStackMap>,
  barista: (typeof ESPRESSO_BARISTAS)[number],
  frame: PixelBuffer
): { visible: number; occluded: number; headVisible: number; lowerOccluded: number } {
  const zBuf = map.scene.stage.zBuf;
  const wallOcc = map.wallOcclusion;
  const camDepth = (sceneY: number, z: number) => map.scene.cameraDepthOf(sceneY, z);
  const spec = new MutableCharacterRenderSpec().update(
    {
      x: barista.x,
      y: barista.y,
      dir: "S",
      moving: false,
      walkPhase: 0,
      seated: null,
      glideT: null,
    },
    CHARACTER_META,
    camDepth,
    DOC.size.h
  );
  const imgLeft = spec.left - BARISTA_FRAME.padLeft;
  const imgTop = spec.top - BARISTA_FRAME.padTop;
  let visible = 0;
  let occluded = 0;
  let headVisible = 0;
  let lowerOccluded = 0;
  for (let r = 0; r < frame.height; r++) {
    const my = imgTop + r;
    const baseRow = Math.max(0, Math.min(CHARACTER_META.frameH - 1, r - BARISTA_FRAME.padTop));
    const d = spec.depthAt(baseRow);
    for (let c = 0; c < frame.width; c++) {
      const raw = frame.data[r * frame.width + c]! >>> 0;
      if ((raw >>> 24) === 0) continue;
      const mx = imgLeft + c;
      const idx = my * DOC.size.w + mx;
      const faceId = wallOcc.faceAt[idx]!;
      const wallHidden =
        faceId !== 0 &&
        d <= wallFaceDepthForMapPixel(wallOcc.faces[faceId - 1]!, my, DOC.size.h, camDepth);
      const shown = !wallHidden && d > zBuf[idx]!;
      if (shown) {
        visible++;
        if (baseRow >= 6 && baseRow <= 19) headVisible++;
      } else {
        occluded++;
        if (baseRow >= 28) lowerOccluded++;
      }
    }
  }
  return { visible, occluded, headVisible, lowerOccluded };
}

describe("Espresso Bar baristas", () => {
  test("places exactly one boy and one girl behind the Espresso Bar, clear of SOLIDS and backbars", () => {
    expect(ESPRESSO_BARISTAS).toHaveLength(2);
    const genders = ESPRESSO_BARISTAS.map((b) => b.gender).sort();
    expect(genders).toEqual(["fem", "masc"]);

    const counter = FIXTURES.props.find((p) => p.id === "coffee_counter")!;
    const backbarW = FIXTURES.props.find((p) => p.id === "coffee_backbar_w")!;
    const backbarE = FIXTURES.props.find((p) => p.id === "coffee_backbar_e")!;
    const barRegion = DOC.regions!.find((r) => r.id === "coffee_bar")!;

    for (const barista of ESPRESSO_BARISTAS) {
      expect(validateCharacterLook(barista.look)).toEqual([]);
      expect(barista.look.gender).toBe(barista.gender);
      // Standing behind the north edge of coffee_counter, south of both backbars.
      expect(barista.y).toBeLessThan(counter.rect.y);
      expect(barista.y).toBeGreaterThan(backbarW.rect.y + backbarW.rect.h);
      expect(barista.y).toBeGreaterThan(backbarE.rect.y + backbarE.rect.h);
      // Positioned in the open gap between the two backbar shelves.
      expect(barista.x).toBeGreaterThan(backbarW.rect.x + backbarW.rect.w);
      expect(barista.x).toBeLessThan(backbarE.rect.x);
      // Horizontally inside the Espresso Bar region.
      expect(barista.x).toBeGreaterThanOrEqual(barRegion.x);
      expect(barista.x).toBeLessThanOrEqual(barRegion.x + barRegion.w);
      // Feet do not collide with any SOLID rect.
      for (const s of DOC.solids ?? []) {
        const inside =
          barista.x >= s.x &&
          barista.x <= s.x + s.w &&
          barista.y >= s.y &&
          barista.y <= s.y + s.h;
        expect(inside, `${barista.id} inside solid ${JSON.stringify(s)}`).toBe(false);
      }
    }

    // Well separated so silhouettes never crowd or overlap.
    const [a, b] = ESPRESSO_BARISTAS;
    expect(Math.abs(a!.x - b!.x)).toBeGreaterThanOrEqual(40);
  });

  test("renders deterministic hard-alpha idle and greet frames with distinct poses", () => {
    for (const barista of ESPRESSO_BARISTAS) {
      const frames = buildBaristaFrames(COMP, barista);
      expect(frames.idle).toHaveLength(BARISTA_IDLE_FRAME_COUNT);
      expect(frames.greet).toHaveLength(BARISTA_GREET_FRAME_COUNT);

      for (const buf of [...frames.idle, ...frames.greet]) {
        expect(buf.width).toBe(BARISTA_FRAME.w);
        expect(buf.height).toBe(BARISTA_FRAME.h);
        const audit = auditPixelBuffer(buf);
        expect(audit.partialAlpha).toBe(0);
        expect(audit.opaque).toBeGreaterThan(450);
      }

      // Idle varies (rest, inhale bob, natural blink) and greet differs from idle.
      expect(new Set(frames.idle.map(sig)).size).toBeGreaterThanOrEqual(3);
      expect(new Set(frames.greet.map(sig)).size).toBeGreaterThanOrEqual(4);
      expect(sig(frames.greet[BARISTA_REDUCED_GREET_FRAME]!)).not.toBe(sig(frames.idle[0]!));

      // Deterministic rebuild matches byte-for-byte.
      const rebuild = buildBaristaFrames(COMP, barista);
      expect(sig(rebuild.idle[0]!)).toBe(sig(frames.idle[0]!));
      expect(sig(rebuild.greet[3]!)).toBe(sig(frames.greet[3]!));
    }
  });

  test("stands naturally behind coffee_counter: heads and aprons visible, lower bodies occluded", () => {
    const map = composeStackMap(DOC, FIXTURES, IMAGES);
    map.render();
    for (const barista of ESPRESSO_BARISTAS) {
      const frames = buildBaristaFrames(COMP, barista);
      const vis = visiblePixelsAgainstMap(map, barista, frames.idle[0]!);
      expect(vis.visible, `${barista.id} visible`).toBeGreaterThan(220);
      expect(vis.headVisible, `${barista.id} head visible`).toBeGreaterThan(150);
      expect(vis.lowerOccluded, `${barista.id} lower body occluded by counter`).toBeGreaterThan(30);
    }
  });

  test("timing helper loops idle, plays one-shot greet, and respects reduced motion", () => {
    expect(baristaStateForTime(1000, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 0,
      greetDone: false,
    });
    expect(baristaStateForTime(1000 + 6 * BARISTA_IDLE_FRAME_MS, 1000, null, false)).toEqual({
      mode: "idle",
      frame: 6,
      greetDone: false,
    });
    expect(
      baristaStateForTime(1000 + BARISTA_IDLE_FRAME_COUNT * BARISTA_IDLE_FRAME_MS, 1000, null, false)
    ).toEqual({ mode: "idle", frame: 0, greetDone: false });

    expect(baristaStateForTime(2000, 1000, 2000, false)).toEqual({
      mode: "greet",
      frame: 0,
      greetDone: false,
    });
    expect(baristaStateForTime(2000 + 3 * BARISTA_GREET_FRAME_MS, 1000, 2000, false)).toEqual({
      mode: "greet",
      frame: 3,
      greetDone: false,
    });
    const done = baristaStateForTime(
      2000 + BARISTA_GREET_FRAME_COUNT * BARISTA_GREET_FRAME_MS,
      1000,
      2000,
      false
    );
    expect(done.mode).toBe("idle");
    expect(done.greetDone).toBe(true);

    expect(baristaStateForTime(1000 + 5 * BARISTA_IDLE_FRAME_MS, 1000, null, true)).toEqual({
      mode: "idle",
      frame: 0,
      greetDone: false,
    });
    expect(baristaStateForTime(2500, 1000, 2000, true)).toEqual({
      mode: "greet",
      frame: BARISTA_REDUCED_GREET_FRAME,
      greetDone: false,
    });
    expect(baristaStateForTime(2000 + BARISTA_REDUCED_GREET_MS, 1000, 2000, true)).toEqual({
      mode: "idle",
      frame: 0,
      greetDone: true,
    });
  });
});
