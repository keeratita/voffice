// Stack runtime tests: palette locks, vendored ply2d seam, volume
// helpers, lazy 16-direction span-sprite cache determinism/depth, scene
// compositing and integer-only scaling.

import { describe, expect, test } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  CHARACTER_PALETTE,
  STACK_PALETTE,
  auditPixelBuffer,
  cacheFor,
  createPixelBuffer,
  createStackScene,
  fillRect,
  model,
  packColor,
  packToken,
  scalePixelBuffer,
  tokenCss,
  turntableSizeFor,
  assertIntegerScale,
  presentPixelBuffer,
  box,
  STACK_OUTLINE_OPTS,
  STACK_SQUASH,
  TURNTABLE_STEPS,
  composeStackFrame,
  createBackdropBuffer,
  type BuiltVolume,
  type StackToken,
} from "../src/map/stack";

const ROOT = resolve(__dirname, "..", "..");

function tokenNames(): string[] {
  return Object.keys(STACK_PALETTE).sort();
}

describe("stack palette", () => {
  test("world tokens match the baked world-shared master palette lock", () => {
    const manifest = JSON.parse(
      readFileSync(join(ROOT, "art/masters/world/manifest.json"), "utf8")
    ) as { paletteGroups: Record<string, { tokens: Record<string, number[]> }> };
    const worldTokens = manifest.paletteGroups["world-shared"].tokens;
    for (const [name, rgb] of Object.entries(worldTokens)) {
      expect(STACK_PALETTE[name as StackToken], `token ${name}`).toEqual(rgb);
    }
    // Legacy extras beyond world-shared (carpet/paver/outline/pot etc.)
    const prototypeExtras: StackToken[] = [
      "carpetA", "carpetB", "carpetLine", "paverA", "paverB", "paverLine",
      "outline", "pot", "potHi", "potDark", "coffee", "coffeeDark", "red", "yell",
    ];
    expect(tokenNames().filter((n) => !(n in worldTokens))).toEqual(prototypeExtras.slice().sort());
    expect(STACK_PALETTE.outline).toEqual([36, 32, 32]);
  });

  test("Warm Architect Studio + Espresso Cafe theme anchors stay locked", () => {
    const themeAnchors = {
      ink: [46, 40, 42],
      inkDark: [32, 27, 29],
      wallFace: [212, 203, 184],
      wallCap: [237, 230, 214],
      wallBase: [110, 99, 84],
      floorA: [238, 223, 200],
      floorB: [229, 211, 184],
      terrazzoA: [216, 184, 148],
      terrazzoB: [201, 164, 123],
      wood: [204, 162, 116],
      woodFront: [156, 107, 70],
      sage: [124, 154, 109],
      blue: [143, 170, 194],
      coral: [206, 126, 104],
      amber: [217, 178, 102],
      brass: [201, 151, 62],
      paper: [247, 239, 223],
    } as const;
    for (const [name, rgb] of Object.entries(themeAnchors)) {
      expect(STACK_PALETTE[name as StackToken], `theme token ${name}`).toEqual(rgb);
    }
    // Office relies on warm walls + oak floor + sage/slate accents; the cafe wing
    // shifts to darker terrazzo + terracotta/ochre accents while sharing brass/paper HUD chrome.
    const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    expect(lum(STACK_PALETTE.terrazzoA)).toBeLessThan(lum(STACK_PALETTE.floorA));
    expect(lum(STACK_PALETTE.wallFace)).not.toBe(lum(STACK_PALETTE.floorA));
    expect(STACK_PALETTE.brass).toEqual([201, 151, 62]);
    expect(STACK_PALETTE.paper).toEqual([247, 239, 223]);
    expect(STACK_PALETTE.sage).toEqual([124, 154, 109]);
  });

  test("Character H tokens match the baked Character atlas base palette", () => {
    const sheet = JSON.parse(
      readFileSync(join(ROOT, "client/src/assets/baked/character/character_sheet.json"), "utf8")
    ) as { basePalette: Record<string, number[]> };
    expect(Object.keys(CHARACTER_PALETTE).sort()).toEqual(Object.keys(sheet.basePalette).sort());
    for (const [name, rgb] of Object.entries(sheet.basePalette)) {
      expect(CHARACTER_PALETTE[name as keyof typeof CHARACTER_PALETTE], `token ${name}`).toEqual(rgb);
    }
  });

  test("palette tokens pack deterministically and stay under the colour cap", () => {
    expect(packColor(STACK_PALETTE.ink)).toBe(packToken("ink"));
    expect(packColor(STACK_PALETTE.ink) >>> 24).toBe(255);
    expect(tokenCss("floorA")).toBe("rgb(238, 223, 200)");
    const unique = new Set(Object.values(STACK_PALETTE).map((rgb) => packColor(rgb)));
    expect(unique.size).toBeLessThanOrEqual(256);
    expect(tokenNames().length).toBeGreaterThan(70);
  });
});

describe("vendored ply2d runtime seam", () => {
  test("vendored copy matches its pinned digest and carries its licence", () => {
    const vendored = readFileSync(
      join(ROOT, "client/src/map/stack/vendor/ply2d-global.js")
    );
    const digest = createHash("sha256").update(vendored).digest("hex");
    expect(digest).toBe("7e4705b6e1df4e72545799e66310751be6dc0e5a0deeb80038b743fa8323fc3c");
    expect(existsSync(join(ROOT, "client/src/map/stack/vendor/PLY2D-LICENSE.txt"))).toBe(true);
    expect(
      readFileSync(join(ROOT, "client/src/map/stack/vendor/PLY2D-LICENSE.txt"), "utf8")
    ).toContain("MIT License");
  });

  test("core stack runtime modules do not load runtime PNGs or sprite sheets", () => {
    for (const file of ["palette.ts", "volumes.ts", "cache.ts", "scene.ts", "raster.ts"]) {
      const src = readFileSync(join(ROOT, "client/src/map/stack", file), "utf8");
      expect(src, `${file} must not import runtime PNGs`).not.toMatch(/\.png["'`]/);
      expect(src, `${file} must not reference Home sheets`).not.toMatch(/assets\/sprites\/Home|hero_sheet/);
    }
  });
});

describe("volume builders", () => {
  test("model() builds normals-enabled volumes from palette tokens", () => {
    const vol = model(10, 8, 6, (b) => {
      box(b, 0, 0, 0, 9, 7, 5, "mint");
    });
    expect(vol.w).toBe(10);
    expect(vol.l).toBe(8);
    expect(vol.h).toBe(6);
    expect(vol.occCount).toBe(10 * 8 * 6);
    expect(vol.pivot).toEqual([4.5, 3.5, 0]);
    expect(vol.vNorm).not.toBeNull();
    expect(vol.vNorm!.length).toBeGreaterThanOrEqual(vol.occCount * 3);
    // face normals exist in all three axes for a filled box (voxel ids start at 1)
    const xs = new Set<number>();
    const ys = new Set<number>();
    const zs = new Set<number>();
    for (let i = 1; i <= vol.occCount; i++) {
      xs.add(vol.vNorm![i * 3]);
      ys.add(vol.vNorm![i * 3 + 1]);
      zs.add(vol.vNorm![i * 3 + 2]);
    }
    expect(xs.size).toBeGreaterThan(1);
    expect(ys.size).toBeGreaterThan(1);
    expect(zs.size).toBeGreaterThan(1);
  });

  test("model() rejects non-positive or fractional dimensions", () => {
    expect(() => model(0, 4, 4, () => {})).toThrow(/positive integers/);
    expect(() => model(4.5, 4, 4, () => {})).toThrow(/positive integers/);
  });
});

describe("turntable span-sprite cache", () => {
  const vol = model(26, 14, 20, (b) => {
    box(b, 0, 0, 18, 25, 13, 20, "coral");
    box(b, 2, 2, 0, 6, 6, 17, "mintDark");
    box(b, 19, 2, 0, 23, 6, 17, "mintDark");
    box(b, 2, 8, 0, 23, 11, 17, "mintFront");
  });

  test("cacheFor reuses one lazy 16-direction cache per volume", () => {
    const cache = cacheFor(vol);
    expect(cacheFor(vol)).toBe(cache);
    expect(cache.steps).toBe(TURNTABLE_STEPS);
    expect(cache.stats()).toMatchObject({ steps: 16, hits: 0, misses: 0 });
    const first = cache.get(0);
    expect(cache.stats().hits).toBe(0);
    expect(cache.stats().misses).toBe(1);
    expect(cache.get(0)).toBe(first);
    expect(cache.stats().hits).toBe(1);
    cache.get(Math.PI / 2);
    expect(cache.stats().misses).toBe(2);

    const other = model(26, 14, 20, (b) => box(b, 0, 0, 0, 25, 13, 19, "coral"));
    expect(cacheFor(other)).not.toBe(cache);
  });

  test("span sprites carry hard pixels, baked outlines and per-pixel depth", () => {
    const sprite = cacheFor(vol).get(0);
    expect(sprite.runCount).toBeGreaterThan(0);
    expect(sprite.px.length).toBe(sprite.dz.length);
    let minDz = Infinity;
    let maxDz = -Infinity;
    let hasOutline = false;
    for (let i = 0; i < sprite.px.length; i++) {
      if (sprite.px[i] >>> 24 !== 255) throw new Error("non-opaque span-sprite pixel");
      minDz = Math.min(minDz, sprite.dz[i]);
      maxDz = Math.max(maxDz, sprite.dz[i]);
      if (sprite.px[i] === STACK_OUTLINE_OPTS.outlineCol) hasOutline = true;
    }
    expect(maxDz).toBeGreaterThan(minDz);
    expect(hasOutline).toBe(true);
    const size = turntableSizeFor(vol);
    const anchor = size >> 1;
    expect(sprite.minDx).toBeGreaterThan(-anchor);
    expect(sprite.maxDx).toBeLessThan(size - anchor);
    expect(sprite.minDy).toBeGreaterThan(-anchor);
    expect(sprite.maxDy).toBeLessThan(size - anchor);
  });

  test("bakes are deterministic across identical volumes and directions", () => {
    const clone = model(26, 14, 20, (b) => {
      box(b, 0, 0, 18, 25, 13, 20, "coral");
      box(b, 2, 2, 0, 6, 6, 17, "mintDark");
      box(b, 19, 2, 0, 23, 6, 17, "mintDark");
      box(b, 2, 8, 0, 23, 11, 17, "mintFront");
    });
    for (const angle of [0, 0.37, Math.PI / 2, Math.PI]) {
      const a = cacheFor(vol).get(angle);
      const b = cacheFor(clone).get(angle);
      expect(a.runs).toEqual(b.runs);
      expect(a.px).toEqual(b.px);
      expect(a.dz).toEqual(b.dz);
      expect([a.minDx, a.minDy, a.maxDx, a.maxDy]).toEqual([
        b.minDx, b.minDy, b.maxDx, b.maxDy,
      ]);
    }
  });

  test("auto bake stage fits a full-width layout-v2 table without clipping", () => {
    const table = model(320, 56, 18, (b) => {
      box(b, 4, 4, 0, 12, 10, 12, "mintDark");
      box(b, 307, 4, 0, 315, 10, 12, "mintDark");
      box(b, 2, 3, 8, 317, 52, 15, "mintFront");
      box(b, 0, 2, 15, 319, 53, 17, "mintHi");
    });
    const cache = cacheFor(table);
    const size = turntableSizeFor(table);
    expect(size).toBeGreaterThan(176);
    const anchor = size >> 1;
    for (let step = 0; step < 16; step++) {
      const sp = cache.get((step * Math.PI * 2) / 16);
      expect(sp.minDx).toBeGreaterThan(-anchor);
      expect(sp.maxDx).toBeLessThan(size - anchor);
      expect(sp.minDy).toBeGreaterThan(-anchor);
      expect(sp.maxDy).toBeLessThan(size - anchor);
    }
  });
});

describe("depth-sorted stack scene rendering", () => {
  const W = 120;
  const H = 100;

  function solid(_name: string, token: StackToken): BuiltVolume {
    return model(28, 28, 28, (b) => box(b, 0, 0, 0, 27, 27, 27, token));
  }

  test("sample scene is deterministic, hard-pixel and palette-capped", () => {
    const backdrop = createBackdropBuffer(W, H, 0);
    fillRect(backdrop, 0, 0, W, H, packToken("floorA"));
    const scene = createStackScene(W, H, { shadows: false });
    const cube = solid("cube", "mint");
    scene.place("cube_a", cube, 48, 58);
    scene.place("cube_b", cube, 76, 70, { yaw: Math.PI / 2 });
    expect(scene.list().length).toBe(2);

    const first = scene.renderFrame(backdrop);
    const again = scene.renderFrame(backdrop);
    expect(again.data).toEqual(first.data);
    expect(first.data.length).toBe(W * H);

    const audit = auditPixelBuffer(first);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    expect(audit.transparent).toBe(0);
    expect(audit.opaque).toBe(W * H);

    const raw = scene.render();
    expect(raw.width).toBe(W);
    expect(raw.height).toBe(H);
    expect(raw.data[(0 * W) + 0] >>> 24).toBe(0);
  });

  test("same volume placed twice shares one baked cache (no duplicate turntable misses)", () => {
    const scene = createStackScene(W, H);
    const cube = solid("cube", "mint");
    scene.place("one", cube, 30, 40);
    scene.place("two", cube, 70, 40);
    scene.renderFrame();
    const stats = cacheFor(cube).stats();
    expect(stats.misses).toBe(1);
    expect(stats.hits).toBe(1);
  });

  test("cached props depth-test per pixel: the nearer prop wins despite placement order", () => {
    const A = solid("a", "coral");
    const B = solid("b", "blue");
    const fill = packToken("floorA");
    const backdrop = () => {
      const buf = createPixelBuffer(W, H, fill);
      return buf;
    };
    const renderPair = (order: "ab" | "ba", pairOverride?: (id: string, vol: BuiltVolume) => void) => {
      const scene = createStackScene(W, H, { background: 0 });
      const placeA = () =>
        scene.place("a", A, 60, 45, { z: 0 });
      const placeB = () =>
        scene.place("b", B, 60, 55, { z: 10 });
      if (order === "ab") {
        placeA();
        placeB();
      } else {
        placeB();
        placeA();
      }
      pairOverride?.(order, order === "ab" ? A : B);
      return scene.renderFrame(backdrop());
    };

    // B has higher world y and z ⇒ larger camera depth than A at the same
    // projected anchor (screen y = sy - z = 45). Compare with solo renders.
    const soloA = (() => {
      const s = createStackScene(W, H, { background: 0 });
      s.place("a", A, 60, 45, { z: 0 });
      return s.renderFrame(backdrop());
    })();
    const soloB = (() => {
      const s = createStackScene(W, H, { background: 0 });
      s.place("b", B, 60, 55, { z: 10 });
      return s.renderFrame(backdrop());
    })();
    const ab = renderPair("ab");
    const ba = renderPair("ba");
    expect(ab.data).toEqual(ba.data);
    let overlap = 0;
    for (let i = 0; i < ab.data.length; i++) {
      const aChanged = soloA.data[i] !== fill;
      const bChanged = soloB.data[i] !== fill;
      if (aChanged && bChanged) {
        overlap++;
        expect(ab.data[i]).toBe(soloB.data[i]);
      }
    }
    expect(overlap).toBeGreaterThan(40);
  });

  test("stage compositing keeps backdrop below transparent stage pixels and throws on partial alpha", () => {
    const stage = createPixelBuffer(4, 2, packToken("mint"));
    const backdrop = createPixelBuffer(4, 2, packToken("floorA"));
    stage.data[2] = 0;
    const out = composeStackFrame(stage, backdrop);
    expect(out.data[0]).toBe(packToken("mint"));
    expect(out.data[2]).toBe(packToken("floorA"));
    const partial = createPixelBuffer(1, 1, 0);
    partial.data[0] = 0x80ffffff >>> 0;
    expect(() => composeStackFrame(partial, createPixelBuffer(1, 1, 0))).toThrow(/partial-alpha/);
  });

  test("scene presentation is integer-only and leaves nonscaling buffers untouched", () => {
    expect(() => assertIntegerScale(1.5)).toThrow(/positive integer/);
    expect(() => assertIntegerScale(0)).toThrow(/positive integer/);
    expect(assertIntegerScale(3)).toBe(3);
    expect(() =>
      presentPixelBuffer(
        { width: 0, height: 0, getContext: () => null } as unknown as HTMLCanvasElement,
        createPixelBuffer(2, 2, packToken("ink")),
        1.5
      )
    ).toThrow(/positive integer/);

    const src = createPixelBuffer(2, 2, packToken("mint"));
    src.data[1] = packToken("coral");
    src.data[2] = packToken("blue");
    const scaled = scalePixelBuffer(src, 2);
    expect(scaled.width).toBe(4);
    expect(scaled.height).toBe(4);
    // nearest-neighbour replication: no blended pixels appear
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        expect(scaled.data[y * 4 + x]).toBe(src.data[(y >> 1) * 2 + (x >> 1)]);
      }
    }
    const audit = auditPixelBuffer(scaled);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBe(3);
    expect(STACK_SQUASH).toBe(0.68);
  });

  test("presentPixelBuffer disables smoothing and passes integer zoom rectangles", () => {
    const origCreate = document.createElement;
    const origImageData = (globalThis as Record<string, unknown>).ImageData;
    const calls: unknown[][] = [];
    const scratchCtx = {
      imageSmoothingEnabled: true,
      putImageData: (img: { width: number; height: number }, x: number, y: number) =>
        calls.push(["scratch.put", img.width, img.height, x, y]),
    };
    const mainCtx = {
      imageSmoothingEnabled: true,
      putImageData: (img: { width: number; height: number }, x: number, y: number) =>
        calls.push(["main.put", img.width, img.height, x, y]),
      drawImage: (
        src: unknown,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        dx: number,
        dy: number,
        dw: number,
        dh: number
      ) => calls.push(["main.draw", src === undefined ? null : src, sx, sy, sw, sh, dx, dy, dw, dh]),
    };
    try {
      (globalThis as Record<string, unknown>).ImageData = class FakeImageData {
        width: number;
        height: number;
        data: Uint8ClampedArray;
        constructor(width: number, height: number) {
          this.width = width;
          this.height = height;
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      };
      (document as unknown as { createElement: () => unknown }).createElement = () => ({
        width: 0,
        height: 0,
        getContext: () => scratchCtx,
      });
      const canvas = { width: 0, height: 0, getContext: () => mainCtx };
      const buf = createPixelBuffer(2, 2, packToken("mint"));
      buf.data[3] = packToken("coral");
      presentPixelBuffer(canvas as unknown as HTMLCanvasElement, buf, 2);
      expect(canvas.width).toBe(4);
      expect(canvas.height).toBe(4);
      expect(mainCtx.imageSmoothingEnabled).toBe(false);
      expect(scratchCtx.imageSmoothingEnabled).toBe(false);
      expect(calls[0]).toEqual(["scratch.put", 2, 2, 0, 0]);
      const draw = calls[1] as unknown[];
      expect(draw[0]).toBe("main.draw");
      expect(draw.slice(2)).toEqual([0, 0, 2, 2, 0, 0, 4, 4]);

      // 1× path writes ImageData directly (still hard-pixel).
      calls.length = 0;
      const canvas1 = { width: 0, height: 0, getContext: () => mainCtx };
      mainCtx.imageSmoothingEnabled = true;
      presentPixelBuffer(canvas1 as unknown as HTMLCanvasElement, buf, 1);
      expect(canvas1.width).toBe(2);
      expect(canvas1.height).toBe(2);
      expect(mainCtx.imageSmoothingEnabled).toBe(false);
      expect(calls).toEqual([["main.put", 2, 2, 0, 0]]);
    } finally {
      (document as unknown as { createElement: typeof origCreate }).createElement = origCreate;
      if (origImageData === undefined) delete (globalThis as Record<string, unknown>).ImageData;
      else (globalThis as Record<string, unknown>).ImageData = origImageData;
    }
  });
});
