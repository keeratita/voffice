// Character runtime tests: canonical catalog, look validation/remap
// and wire encoding, layered compositor ordering/outline/overlays/recolour
// cache, depth placement + z-buffer writes/pick, and the pure
// walk/click-to-walk/auto-sit/sit-glide CharacterController against the real
// layout fixtures.

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CHARACTER_CATALOG,
  DEFAULT_CHARACTER_LOOK,
  WIRE_STYLE_PATTERN,
  changeCharacterGender,
  characterLookKey,
  encodeCharacterStyle,
  hairAllowedForGender,
  listPresets,
  localFrameIndex,
  lookForStyle,
  lookFromPreset,
  paletteByGroup,
  paletteSwatchRgb,
  remapHairStyle,
  sanitizeCharacterLook,
  seatedLocalFrameIndex,
  structuralLayerOrder,
  tryDecodeCharacterStyle,
  validateCharacterLook,
  type CharacterLook,
} from "../src/map/character/catalog";
import {
  CHARACTER_BACK_SEAT_DEPTH_BIAS,
  CHARACTER_DEPTH_BIAS,
  CHARACTER_SEAT_DEPTH_BIAS,
  CharacterCompositor,
  MutableCharacterRenderSpec,
  characterRenderSpec,
  characterShadowDots,
  characterShadowPixels,
  seatDepthBiasFor,
  groundDepthFor,
  pickCharacterDepth,
  writeCharacterIntoStage,
  type CharacterRenderSpec,
} from "../src/map/stack/characterCompositor";
import {
  WALL_OCCLUDED_ALPHA,
  renderCharacterView,
  wallOccludedPixel,
  type AvatarRenderHost,
} from "../src/runtime/office-avatar-paint";
import { CharacterShadowSampler, CharacterViewStore } from "../src/world/characterViews";
import {
  RUN_DUST_INTERVAL_MS,
  RUN_DUST_MAX_PUFFS,
  RUN_DUST_STEP_PX,
  RUN_DUST_TOKENS,
  RunDustSystem,
  puffSpans,
  puffStage,
} from "../src/map/stack/runDust";
import { STACK_PALETTE } from "../src/map/stack/palette";
import {
  CHARACTER_COLLIDER,
  CHARACTER_NO_SIT_AFTER_STAND_MS,
  CHARACTER_RUN_FPS,
  CHARACTER_WALK_FPS,
  CHARACTER_WAYPOINT_EPS,
  CharacterController,
  characterDirectionForSeat,
  characterSitFrameForSeat,
  chooseCharacterDirection,
  wireFacingForCharacter,
} from "../src/map/stack/characterController";
import {
  auditPixelBuffer,
  buildSeatRegistry,
  composeStackMap,
  kitByObject,
  packColor,
  structuralWallRects,
  wallFaceDepthAtPixel,
  wallOccludesAtPixel,
  type LayoutFixtures,
} from "../src/map/stack";
import type { MapDoc } from "../src/map/types";
import type { SeatFixture } from "../src/map/stack/layoutFixtures";
import { deriveCollision, innerBounds } from "../src/map/geometry";
import { Nav } from "../src/nav";
import { loadCharacterPackForTest } from "./helpers/characterPack";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const DOC = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

const PACK = loadCharacterPackForTest();
const COMP = new CharacterCompositor(PACK);

function packedRgb(rgb: readonly number[]): number {
  return packColor([rgb[0], rgb[1], rgb[2]]);
}

function oracleFrame(lookRaw: CharacterLook, localFrame: number): PixelBufferLite {
  const look = sanitizeCharacterLook(lookRaw);
  const fw = PACK.frameWidth;
  const fh = PACK.frameHeight;
  const size = fw * fh;
  const out = new Uint32Array(size);
  const merge = (cell: { data: Uint32Array } | null) => {
    if (!cell) return;
    for (let i = 0; i < size; i++) if (cell.data[i] >>> 24) out[i] = cell.data[i];
  };
  for (const layer of structuralLayerOrder(look)) {
    merge(PACK.cellForLook(look, layer, localFrame));
  }
  const src = out.slice();
  const ink = PACK.baseColor("ink");
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = y * fw + x;
      if (src[i] >>> 24) continue;
      const n =
        (x > 0 && src[i - 1] >>> 24) ||
        (x < fw - 1 && src[i + 1] >>> 24) ||
        (y > 0 && src[i - fw] >>> 24) ||
        (y < fh - 1 && src[i + fw] >>> 24);
      if (n) out[i] = ink;
    }
  }
  merge(PACK.cellForLook(look, "glasses", localFrame));
  merge(PACK.cellForLook(look, "hat", localFrame));
  const recolor = PACK.recolorMapFor(look);
  for (let i = 0; i < size; i++) {
    const px = out[i];
    if (px >>> 24) {
      const m = recolor.get(px);
      if (m !== undefined) out[i] = m;
    }
  }
  return { width: fw, height: fh, data: out };
}

interface PixelBufferLite {
  width: number;
  height: number;
  data: Uint32Array;
}

describe("Character catalog, look rules & wire encoding", () => {
  test("canonical catalog matches names/content and gender hair lists", () => {
    const cat = CHARACTER_CATALOG;
    expect(cat.hairStyles.map((s) => s.name)).toEqual([
      "Tousled",
      "Long waves",
      "Short crop",
      "Bob",
      "Buzz",
      "High ponytail",
      "Top bun",
      "Curly",
      "Dreadlocks",
      "Regent",
      "Spiky",
      "Side part",
      "Twin tails",
      "Pixie cut",
      "Side braid",
    ]);
    expect(cat.topStyles.map((s) => s.name)).toEqual([
      "Hoodie",
      "T-shirt",
      "Tank top",
      "Sweater",
      "Button shirt",
      "Kimono",
      "Blouse",
      "Cardigan",
      "Polo",
      "Blazer",
      "Vest",
      "Turtleneck",
      "Varsity jacket",
      "Trench coat",
      "Flannel",
      "Jersey",
      "Poncho",
      "Santa coat",
      "Holiday sweater",
      "Witch cloak",
      "Skeleton tee",
      "Tang jacket",
      "Qipao",
      "Rain slicker",
      "Hawaiian shirt",
      "Rugby jersey",
      "Denim jacket",
      "Quilted parka",
      "Cropped cardigan",
    ]);
    expect(cat.bottomStyles.map((s) => s.name)).toEqual([
      "Jeans",
      "Trousers",
      "Shorts",
      "Skirt",
      "Chinos",
      "Cargo pants",
      "Joggers",
      "Culottes",
      "Capris",
      "Long skirt",
      "Plaid skirt",
      "Bermuda",
      "Overalls",
      "Leggings",
      "Festive trousers",
      "Costume skirt",
      "Board shorts",
      "Tulle skirt",
      "Hakama",
      "Palazzo pants",
    ]);
    expect(cat.shoeStyles.map((s) => s.name)).toEqual([
      "Sneakers",
      "Boots",
      "Loafers",
      "Sandals",
      "High-tops",
      "Mary Janes",
      "Heels",
      "Slippers",
      "Chelsea boots",
      "Fur boots",
      "Buckle boots",
      "Embroidered flats",
      "Platform boots",
      "Trail runners",
      "Ballet flats",
      "Espadrilles",
    ]);
    expect(cat.eyeStyles.map((s) => s.name)).toEqual([
      "Bright",
      "Sleepy",
      "Wink",
      "Happy",
      "Surprised",
      "Determined",
      "Starry",
      "Smug",
      "Shy",
    ]);
    expect(cat.glassesStyles.map((s) => s.name)).toEqual([
      "None",
      "Round",
      "Square",
      "Shades",
      "Aviator",
      "Cat-eye",
      "Half-rim",
      "Visor",
      "Monocle",
      "Snow goggles",
      "Spooky mask",
      "Festival shades",
      "Rimless",
      "Heart glasses",
      "Butterfly",
      "Pince-nez",
    ]);
    expect(cat.hatStyles.map((s) => s.name)).toEqual([
      "None",
      "Cap",
      "Beanie",
      "Bucket hat",
      "Beret",
      "Fedora",
      "Sun hat",
      "Cowboy hat",
      "Headphones",
      "Headband",
      "Santa hat",
      "Antler headband",
      "Witch hat",
      "Pumpkin hood",
      "Mandarin cap",
      "Lion hood",
      "Top hat",
      "Chef toque",
      "Sailor cap",
      "Ski helmet",
      "Flower crown",
      "Bunny ears",
    ]);
    expect(cat.presets.map((p) => p.name)).toEqual([
      "Sunny",
      "Mint",
      "Sky",
      "Rose",
      "Indigo",
      "Sakura",
      "Winter",
      "Spooky",
      "Lunar",
    ]);
    expect(cat.genders.map((g) => g.id)).toEqual(["masc", "fem"]);
    expect(cat.genders[0].hairStyles).toEqual([0, 2, 4, 7, 8, 9, 10, 11, 14]);
    expect(cat.genders[1].hairStyles).toEqual([1, 3, 5, 6, 7, 12, 13, 14]);
    expect(cat.topStyles[5]).toMatchObject({ id: "kimono", genders: ["fem"] });
    expect(cat.topStyles[22]).toMatchObject({ id: "qipao", genders: ["fem"] });
    expect(cat.groups.hair.palettes.length).toBe(5);
    expect(cat.groups.top.palettes.length).toBe(8);
    expect(cat.groups.bottom.palettes.length).toBe(8);
    expect(cat.groups.shoes.palettes.length).toBe(6);
    expect(cat.groups.eyes.palettes.length).toBe(5);
    expect(cat.groups.skin.palettes.length).toBe(4);
    expect(cat.groups.glasses.palettes.length).toBe(5);
    expect(cat.groups.hat.palettes.length).toBe(8);
    expect(DEFAULT_CHARACTER_LOOK).toEqual(lookFromPreset("sunny"));
  });

  test("presets validate; gender changes remap hair ordinals and gate Kimono", () => {
    for (const p of listPresets()) {
      expect(validateCharacterLook(lookFromPreset(p))).toEqual([]);
    }
    expect(hairAllowedForGender("masc", 8)).toBe(true);
    expect(hairAllowedForGender("fem", 8)).toBe(false);
    expect(hairAllowedForGender("fem", 7)).toBe(true);
    // masc hair list [0,2,4,7,8,9]; fem [1,3,5,6,7]: ordinal position remaps.
    expect(remapHairStyle("masc", "fem", 2)).toBe(3); // Short crop -> Bob
    expect(remapHairStyle("masc", "fem", 8)).toBe(7); // Dreadlocks clamp -> Curly
    expect(remapHairStyle("fem", "masc", 1)).toBe(0); // Long waves -> Tousled
    expect(remapHairStyle("fem", "masc", 6)).toBe(7); // Top bun -> Curly
    expect(remapHairStyle("fem", "fem", 7)).toBe(7); // shared Curly keeps id

    const sakura = lookFromPreset("sakura"); // fem + Kimono (topStyle 5)
    expect(sakura.gender).toBe("fem");
    expect(sakura.topStyle).toBe(5);
    const toMasc = changeCharacterGender(sakura, "masc")!;
    expect(toMasc.gender).toBe("masc");
    expect(toMasc.topStyle).toBe(0); // Kimono falls back to Hoodie
    expect(hairAllowedForGender("masc", toMasc.hairStyle)).toBe(true);
    expect(validateCharacterLook(toMasc)).toEqual([]);
    expect(changeCharacterGender(sakura, "unknown")).toBeNull();

    // Invalid gender/hair/Kimono/palette combinations are rejected clearly.
    const bad = { ...lookFromPreset("sunny"), hairStyle: 1, topStyle: 5, hair: "purple" };
    const problems = validateCharacterLook(bad);
    expect(problems.some((p) => p.includes("hairStyle"))).toBe(true);
    expect(problems.some((p) => p.includes("gender-restricted"))).toBe(true);
    expect(problems.some((p) => p.includes("hair palette"))).toBe(true);
    const sanitized = sanitizeCharacterLook(bad);
    expect(validateCharacterLook(sanitized)).toEqual([]);
    expect(sanitized.gender).toBe("masc");
    expect(sanitized.hairStyle).not.toBe(1);
    expect(sanitized.topStyle).toBe(0);
    expect(sanitized.hair).toBe("brown");
    expect(paletteSwatchRgb("hair", "brown")).toEqual([103, 68, 50]);
    expect(paletteByGroup("hair", "silver")?.name).toBe("Silver");
  });

  test("wire style token round-trips every preset/all-alpha combos and stays server-safe", () => {
    for (const p of listPresets()) {
      const look = lookFromPreset(p);
      const style = encodeCharacterStyle(look);
      expect(style).toMatch(WIRE_STYLE_PATTERN);
      expect(style.length).toBeLessThanOrEqual(32);
      expect(style.startsWith("c3")).toBe(true);
      expect(tryDecodeCharacterStyle(style)).toEqual(look);
      expect(characterLookKey(look)).toBe(style);
      expect(lookForStyle(style)).toEqual(look);
    }
    // New high-index styles round-trip cleanly in 55-bit BigInt c3 tokens.
    const maxStyles: CharacterLook = {
      gender: "fem",
      hairStyle: 14,
      hair: "black",
      eyeStyle: 8,
      eyes: "violet",
      topStyle: 16,
      top: "charcoal",
      bottomStyle: 13,
      bottom: "steel",
      shoeStyle: 8,
      shoes: "charcoal",
      skin: "deep",
      glassesStyle: 8,
      glasses: "noir",
      hatStyle: 9,
      hat: "charcoal",
    };
    const maxToken = encodeCharacterStyle(maxStyles);
    expect(maxToken.startsWith("c3")).toBe(true);
    expect(maxToken.length).toBeLessThanOrEqual(32);
    expect(tryDecodeCharacterStyle(maxToken)).toEqual(maxStyles);
    expect(structuralLayerOrder({ ...maxStyles, bottomStyle: 9 })).toEqual([
      "shoes",
      "bottom",
      "top",
      "head",
    ]);
    expect(structuralLayerOrder({ ...maxStyles, bottomStyle: 10 })).toEqual([
      "shoes",
      "bottom",
      "top",
      "head",
    ]);
    // Legacy 53-bit c2 and 43-bit c1 tokens decode identically for saved accounts.
    expect(tryDecodeCharacterStyle("c2wmk5i6ri3r")).toEqual({
      ...lookFromPreset("rose"),
      topStyle: 22,
      bottomStyle: 15,
      shoeStyle: 11,
      glassesStyle: 11,
      hatStyle: 15,
    });
    // Pack Sunny (all zero indices/palettes) -> c10.
    expect(tryDecodeCharacterStyle("c10")).toEqual(lookFromPreset("sunny"));
    // Legacy packed Rose preset (fem=1, hair=3, plum=3, eyes=2, rose=3, top=3, rose=3, bottom=3, plum=2, shoe=1, cherry=2, skin=ivory=1, glasses=0, tortoise=0, hat=4, cream=2).
    const legacyFields: Array<[number, number]> = [
      [1, 1],
      [3, 4],
      [3, 3],
      [2, 2],
      [3, 3],
      [3, 3],
      [3, 3],
      [3, 2],
      [2, 3],
      [1, 2],
      [2, 3],
      [1, 2],
      [0, 2],
      [0, 3],
      [4, 3],
      [2, 3],
    ];
    let legacyPacked = 0;
    let legacyShift = 0;
    for (const [val, bits] of legacyFields) {
      legacyPacked += val * 2 ** legacyShift;
      legacyShift += bits;
    }
    expect(tryDecodeCharacterStyle(`c1${legacyPacked.toString(36)}`)).toEqual(
      lookFromPreset("rose")
    );
    const extreme: CharacterLook = {
      gender: "fem",
      hairStyle: 9 - 1, // dreadlocks (fem list includes 7; 8 not offered -> sanitize)
      hair: "black",
      eyeStyle: 3,
      eyes: "violet",
      topStyle: 6,
      top: "charcoal",
      bottomStyle: 3,
      bottom: "steel",
      shoeStyle: 1,
      shoes: "cherry",
      skin: "deep",
      glassesStyle: 2,
      glasses: "noir",
      hatStyle: 4,
      hat: "forest",
    };
    const decoded = tryDecodeCharacterStyle(encodeCharacterStyle(extreme))!;
    expect(decoded).not.toBeNull();
    expect(validateCharacterLook(decoded)).toEqual([]);
    const expanded: CharacterLook = {
      ...maxStyles,
      topStyle: 28,
      bottomStyle: 17,
      shoeStyle: 15,
      glassesStyle: 15,
      hatStyle: 21,
    };
    const expandedToken = encodeCharacterStyle(expanded);
    expect(expandedToken.startsWith("c3")).toBe(true);
    expect(expandedToken.length).toBeLessThanOrEqual(32);
    expect(tryDecodeCharacterStyle(expandedToken)).toEqual(expanded);
    // Legacy/whole-sprite and garbage values fall back to canonical default.
    for (const legacy of [
      "megaman-x",
      "zero",
      "mickey",
      "sailormoon",
      "",
      null,
      undefined,
      "c1!!!!",
      "c1zzzzzzzzz",
      "c2zzzzzzzzzz",
      "c3zzzzzzzzzz",
    ]) {
      expect(lookForStyle(legacy)).toEqual(DEFAULT_CHARACTER_LOOK);
    }
    expect(tryDecodeCharacterStyle("megaman-x")).toBeNull();
  });
});

describe("Character compositor", () => {
  test("baked Character pack satisfies the 40-frame/gendered-layer-set contract and anchors", () => {
    expect(PACK.frameWidth).toBe(32);
    expect(PACK.frameHeight).toBe(46);
    expect(PACK.standAnchorRow).toBe(41);
    expect(PACK.sitContactRow).toBe(34);
    const sunny = lookFromPreset("sunny");
    const cell = PACK.cellForLook(sunny, "head", 0)!;
    expect(cell.width).toBe(32);
    expect(cell.height).toBe(46);
    expect(PACK.cellForLook(sunny, "head", 0)).toBe(cell); // lazy cell cache reuse
    expect(cell.data.length).toBe(32 * 46);
    expect(() => PACK.cellForLook(sunny, "head", -1)).toThrow(RangeError);
    expect(() => PACK.cellForLook(sunny, "head", 40)).toThrow(RangeError);
    expect(PACK.cellForLook(sunny, "glasses", 0)).toBeNull();
    expect(PACK.cellForLook(sunny, "hat", 0)).toBeNull();
    expect(PACK.cellForLook({ ...sunny, glassesStyle: 1 }, "glasses", 0)).not.toBeNull();
    expect(PACK.cellForLook({ ...sunny, hatStyle: 1 }, "hat", 0)).not.toBeNull();

    // Every structural and equipped accessory layer resolves every local frame.
    const structural = ["bottom", "shoes", "top", "head"] as const;
    for (const look of listPresets().map(lookFromPreset)) {
      for (const layer of structural) {
        for (let localFrame = 0; localFrame < 40; localFrame++) {
          const part = PACK.cellForLook(look, layer, localFrame);
          expect(part, `${look.topStyle}/${layer}/${localFrame}`).not.toBeNull();
          expect(part!.width).toBe(32);
          expect(part!.height).toBe(46);
        }
      }
      for (const layer of ["glasses", "hat"] as const) {
        const style = layer === "glasses" ? look.glassesStyle : look.hatStyle;
        const part = PACK.cellForLook(look, layer, 39);
        if (style === 0) expect(part).toBeNull();
        else expect(part).not.toBeNull();
      }
    }
    // Unknown catalog style selections surface from the pack's addressing seam.
    expect(() => PACK.cellForLook({ ...sunny, topStyle: 99 }, "top", 0)).toThrow(
      /Missing top layer set style=99/
    );
    expect(() => PACK.cellForLook({ ...sunny, glassesStyle: 99 }, "glasses", 0)).toThrow(
      /Missing glasses layer set style=99/
    );
  });

  test("composes every preset × all 40 baked local frames (incl. directional sitS/N/E/W) hard-pixel/deterministic", () => {
    for (const preset of listPresets()) {
      const look = lookFromPreset(preset);
      for (const f of Array.from({ length: 40 }, (_, i) => i)) {
        const a = COMP.getFrame(look, f);
        const b = COMP.composeFrame(look, f);
        expect(a.data.length, `${preset.id} f${f}`).toBe(32 * 46);
        expect(Buffer.compare(Buffer.from(a.data.buffer), Buffer.from(b.data.buffer))).toBe(0);
        const audit = auditPixelBuffer(a);
        expect(audit.partialAlpha).toBe(0);
        expect(audit.distinctColors).toBeLessThanOrEqual(256);
        expect(audit.opaque, `${preset.id} f${f} non-empty`).toBeGreaterThan(20);
      }
      // All four baked seated poses (sitS/sitN/sitE/sitW) are distinct, and
      // sitW is the exact horizontal mirror of sitE on the 32x46 cell.
      const front = COMP.getFrame(look, 36);
      const back = COMP.getFrame(look, 37);
      const east = COMP.getFrame(look, 38);
      const west = COMP.getFrame(look, 39);
      expect(
        Buffer.compare(Buffer.from(front.data.buffer), Buffer.from(back.data.buffer))
      ).not.toBe(0);
      expect(Buffer.compare(Buffer.from(east.data.buffer), Buffer.from(west.data.buffer))).not.toBe(
        0
      );
      expect(Buffer.compare(Buffer.from(east.data.buffer), Buffer.from(back.data.buffer))).not.toBe(
        0
      );
      expect(
        Buffer.compare(Buffer.from(east.data.buffer), Buffer.from(front.data.buffer))
      ).not.toBe(0);
      for (let r = 0; r < 46; r++) {
        for (let c = 0; c < 32; c++) {
          expect(west.data[r * 32 + (31 - c)]).toBe(east.data[r * 32 + c]);
        }
      }
      const opFirst = (cell: PixelBufferLite) => {
        for (let r = 0; r < 46; r++) {
          for (let c = 0; c < 32; c++) if (cell.data[r * 32 + c] >>> 24) return r;
        }
        return 99;
      };
      // Side seated frames align to the same seated contact band as sitS/sitN.
      expect(opFirst(east)).toBe(opFirst(back));
      expect(opFirst(west)).toBe(opFirst(back));
    }
    // Repeated full pass is cached (no recomposition) and byte-identical.
    COMP.resetCacheStats();
    const again = COMP.getFrame(lookFromPreset("rose"), 22);
    expect(again).toBe(COMP.getFrame(lookFromPreset("rose"), 22));
    expect(COMP.cacheStats().hits).toBe(2);
    expect(COMP.cacheStats().misses).toBe(0);
  });

  test("layer ordering covers skirt-over-shoes and boots-over-cuffs", () => {
    const skirtLook: CharacterLook = { ...lookFromPreset("rose"), bottomStyle: 3, shoeStyle: 1 };
    const trouserBoot: CharacterLook = {
      ...lookFromPreset("indigo"),
      bottomStyle: 1,
      shoeStyle: 1,
    };
    expect(structuralLayerOrder(skirtLook)).toEqual(["shoes", "bottom", "top", "head"]);
    expect(structuralLayerOrder(trouserBoot)).toEqual(["bottom", "shoes", "top", "head"]);
    for (const localFrame of [0, 1, 4, 9, 18, 21]) {
      const gotSkirt = COMP.getFrame(skirtLook, localFrame);
      const expSkirt = oracleFrame(skirtLook, localFrame);
      expect(
        Buffer.compare(Buffer.from(gotSkirt.data.buffer), Buffer.from(expSkirt.data.buffer))
      ).toBe(0);
      const gotBoot = COMP.getFrame(trouserBoot, localFrame);
      const expBoot = oracleFrame(trouserBoot, localFrame);
      expect(
        Buffer.compare(Buffer.from(gotBoot.data.buffer), Buffer.from(expBoot.data.buffer))
      ).toBe(0);
    }
    // Prove the order actually matters: swapping skirt/shoes changes pixels.
    const f = 1;
    const shoes = PACK.cellForLook(skirtLook, "shoes", f)!;
    const bottom = PACK.cellForLook(skirtLook, "bottom", f)!;
    let conflicts = 0;
    for (let i = 0; i < shoes.data.length; i++) {
      if (shoes.data[i] >>> 24 && bottom.data[i] >>> 24 && shoes.data[i] !== bottom.data[i])
        conflicts++;
    }
    expect(conflicts).toBeGreaterThan(0);
    const wrongOrder = new Uint32Array(32 * 46);
    for (let i = 0; i < wrongOrder.length; i++) {
      if (bottom.data[i] >>> 24) wrongOrder[i] = bottom.data[i];
      if (shoes.data[i] >>> 24) wrongOrder[i] = shoes.data[i];
      // skirt-over-shoes requires bottom after shoes; this loop is shoes-after-bottom
    }
    // Compare against composed frames at conflict pixels (later top/head may
    // cover, so at least one conflict pixel must disagree with the wrong order).
    const got = COMP.composeFrame(skirtLook, f);
    let differs = 0;
    for (let i = 0; i < got.data.length; i++) {
      if (got.data[i] !== wrongOrder[i] && shoes.data[i] >>> 24 && bottom.data[i] >>> 24) differs++;
    }
    expect(differs).toBeGreaterThan(0);
  });

  test("union ink outline surrounds the structural silhouette once; overlays sit above it", () => {
    const look = { ...lookFromPreset("mint"), glassesStyle: 2, hatStyle: 1 };
    const noAcc = { ...look, glassesStyle: 0, hatStyle: 0 };
    const frame = 19;
    const got = COMP.getFrame(look, frame);
    const exp = oracleFrame(noAcc, frame);
    const ink = PACK.baseColor("ink");
    let outlinePixels = 0;
    for (let i = 0; i < got.data.length; i++) {
      if (exp.data[i] === ink) {
        outlinePixels++;
        // Union outline stays under glasses/hat overlays or untinted.
        expect(got.data[i] === ink || got.data[i] >>> 24 === 255).toBe(true);
      }
    }
    expect(outlinePixels).toBeGreaterThan(25);
    // Full oracle equality proves glasses overlay then hat overlay above the
    // recoloured structural union + outline.
    const withAccessories = oracleFrame(look, frame);
    expect(
      Buffer.compare(Buffer.from(got.data.buffer), Buffer.from(withAccessories.data.buffer))
    ).toBe(0);
    const accessoriesAdded = got.data.filter(
      (_px, i) => got.data[i] >>> 24 !== 0 && exp.data[i] >>> 24 === 0
    );
    expect(accessoriesAdded.length).toBeGreaterThan(5);
    const glassesCell = PACK.cellForLook(look, "glasses", frame)!;
    let glassesVisible = 0;
    for (let i = 0; i < got.data.length; i++) {
      if (glassesCell.data[i] >>> 24) {
        // Recoloured accessory/body pixel stays opaque where the overlay sits.
        expect(got.data[i] >>> 24).not.toBe(0);
        glassesVisible++;
      }
    }
    expect(glassesVisible).toBeGreaterThan(5);
  });

  test("gender-aware heads, tops, bottoms & shoes differ visibly for shared hair while hair stays filtered", () => {
    const sharedHair = 7; // Curly is offered to both genders
    const masc: CharacterLook = {
      ...lookFromPreset("sunny"),
      gender: "masc",
      hairStyle: sharedHair,
      eyeStyle: 0,
      hair: "brown",
      eyes: "amber",
    };
    const fem: CharacterLook = { ...masc, gender: "fem" };
    expect(validateCharacterLook(masc)).toEqual([]);
    expect(validateCharacterLook(fem)).toEqual([]);
    const a = COMP.composeFrame(masc, 0);
    const b = COMP.composeFrame(fem, 0);
    let diff = 0;
    for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) diff++;
    expect(diff).toBeGreaterThan(80);
    for (const layer of ["head", "top", "bottom", "shoes"] as const) {
      expect(PACK.cellForLook(masc, layer, 0)).not.toBe(PACK.cellForLook(fem, layer, 0));
    }
    // A gender-restricted hair (Tousled) is rejected for fem.
    expect(
      validateCharacterLook({ ...fem, hairStyle: 0 }).some((p) => p.includes("hairStyle"))
    ).toBe(true);
  });

  test("runtime palette recolour cache invalidates on look change (by look key)", () => {
    const brown: CharacterLook = { ...lookFromPreset("sunny"), hair: "brown" };
    const silver: CharacterLook = { ...lookFromPreset("sunny"), hair: "silver" };
    COMP.clearCache();
    const a = COMP.getFrame(brown, 3);
    const b = COMP.getFrame(silver, 3);
    expect(a).not.toBe(b);
    expect(Buffer.compare(Buffer.from(a.data.buffer), Buffer.from(b.data.buffer))).not.toBe(0);
    const map = PACK.recolorMapFor(silver);
    const baseHairLit = PACK.baseColor("hLit");
    expect(map.get(baseHairLit)).toBe(packedRgb(paletteByGroup("hair", "silver")!.ramp[3]));
    expect(COMP.getFrame(silver, 3)).toBe(b);
    expect(COMP.getFrame(brown, 3)).toBe(a);
    const stats = COMP.cacheStats();
    expect(stats.hits).toBe(2);
    expect(stats.misses).toBe(2);
    expect(stats.looks).toBe(2);
    expect(stats.frames).toBe(2);
    // Eviction keeps the cache bounded.
    const small = new CharacterCompositor(PACK, { maxLooks: 2 });
    small.getFrame(brown, 0);
    small.getFrame(silver, 0);
    small.getFrame({ ...brown, hair: "blonde" }, 0);
    expect(small.cacheStats().looks).toBe(2);
    expect(small.getFrame(brown, 0)).not.toBe(a);
  });

  test("frame selection: walk cycle wraps, stand/sit honour direction/facing", () => {
    expect(localFrameIndex("S", "stand", 0)).toBe(0);
    expect(localFrameIndex("N", "walk", 7)).toBe(17);
    expect(localFrameIndex("E", "walk", 8)).toBe(19);
    expect(localFrameIndex("W", "walk", -1)).toBe(35);
    expect(seatedLocalFrameIndex("south")).toBe(36);
    expect(seatedLocalFrameIndex("north")).toBe(37);
    expect(seatedLocalFrameIndex("east")).toBe(38);
    expect(seatedLocalFrameIndex("west")).toBe(39);
    const look = lookFromPreset("sunny");
    const walk0 = COMP.frameFor(look, "E", "walk", 0);
    const walk1 = COMP.frameFor(look, "E", "walk", 1);
    expect(walk0.data).not.toEqual(walk1.data);
    const southSeat = FIXTURES.seats.find((s) => s.facing === "south")!;
    const northSeat = FIXTURES.seats.find((s) => s.facing === "north")!;
    const eastSeat = FIXTURES.seats.find((s) => s.facing === "east")!;
    const westSeat = FIXTURES.seats.find((s) => s.facing === "west")!;
    expect(COMP.frameForSeat(look, southSeat)).toBe(COMP.getFrame(look, 36));
    expect(COMP.frameForSeat(look, northSeat)).toBe(COMP.getFrame(look, 37));
    expect(COMP.frameForSeat(look, eastSeat)).toBe(COMP.getFrame(look, 38));
    expect(COMP.frameForSeat(look, westSeat)).toBe(COMP.getFrame(look, 39));
  });
});

describe("Character depth placement, stage writes & picking", () => {
  const fakeCameraDepth = (sceneY: number, z: number) => sceneY * 1.068 + z * 0.073;
  const mapH = DOC.size.h;
  const cell = COMP.getFrame(lookFromPreset("sunny"), 0);

  test("constants + standing/seated placement and per-row depth match the Character render contract", () => {
    expect(CHARACTER_DEPTH_BIAS).toBe(0.25);
    expect(CHARACTER_SEAT_DEPTH_BIAS).toBe(20.0);
    expect(CHARACTER_BACK_SEAT_DEPTH_BIAS).toBe(3.0);
    expect(seatDepthBiasFor("south")).toBe(20.0);
    expect(seatDepthBiasFor("south", false)).toBe(20.0);
    expect(seatDepthBiasFor("east")).toBe(20.0);
    expect(seatDepthBiasFor("west")).toBe(20.0);
    expect(seatDepthBiasFor("north", false)).toBe(20.0);
    expect(seatDepthBiasFor("north", true)).toBe(3.0);
    expect(seatDepthBiasFor("north")).toBe(3.0);
    const pose = { x: 500.4, y: 700.6, dir: "S" as const, moving: false, seated: null };
    const spec = characterRenderSpec(pose, PACK, fakeCameraDepth, mapH);
    expect(spec.seated).toBe(false);
    expect(spec.localFrame).toBe(0);
    expect(spec.left).toBe(Math.round(500.4) - 16);
    expect(spec.top).toBe(Math.round(700.6 + 2) - 41);
    expect(spec.shadow.visible).toBe(true);
    expect(spec.shadow.cy).toBe(Math.round(700.6));
    expect(spec.shadow.rx).toBe(7);
    expect(spec.shadow.ry).toBe(2);
    // Standing shadow hugs the shoe outline (cell row 38 = top + 38) with zero
    // floating gap, stays inside the 32×46 cell, and is horizontally symmetric
    // around cell centre 15.5 (left + 9.. left + 22 for S/N).
    const shadowRows = characterShadowPixels(spec.shadow);
    expect(shadowRows.length).toBeGreaterThanOrEqual(4);
    for (const row of shadowRows) {
      const cy = row.y - spec.top;
      const cx0 = row.x - spec.left;
      const cx1 = row.x1 - spec.left;
      expect(cy).toBeGreaterThanOrEqual(37);
      expect(cy).toBeLessThanOrEqual(41);
      expect(cx0 + cx1).toBe(31); // exact symmetry around 15.5!
    }
    const dots = characterShadowDots(spec.shadow);
    expect(dots.length).toBeGreaterThan(10);
    expect(dots.every((d) => ((d.x + d.y) & 1) === 0)).toBe(true);
    expect(dots.some((d) => d.core)).toBe(true);
    expect(dots.some((d) => !d.core)).toBe(true);
    // Side-facing (E/W) shadow narrows for the slimmer side stance and widens slightly on stride.
    const sideStand = characterRenderSpec(
      { ...pose, dir: "E", moving: false },
      PACK,
      fakeCameraDepth,
      mapH
    );
    expect(sideStand.shadow.rx).toBe(5);
    const ground = groundDepthFor(pose.y, mapH, fakeCameraDepth);
    expect(spec.depthAt(41)).toBeCloseTo(ground + CHARACTER_DEPTH_BIAS, 8);
    expect(spec.depthAt(10)).toBeGreaterThan(spec.depthAt(40));
    const walk = characterRenderSpec(
      { ...pose, dir: "E", moving: true, walkPhase: 9.7 },
      PACK,
      fakeCameraDepth,
      mapH
    );
    expect(walk.localFrame).toBe(20); // E walk[1]: stand 18, walk[0] 19, walk[1] 20
    expect(walk.shadow.rx).toBe(6);
    expect(walk.depthAt(41)).toBeCloseTo(spec.depthAt(41), 8);

    const seat: SeatFixture = FIXTURES.seats.find((s) => s.facing === "south")!;
    const seated = characterRenderSpec(
      { x: seat.sx, y: seat.sy, dir: "S", moving: false, seated: seat, glideT: null },
      PACK,
      fakeCameraDepth,
      mapH
    );
    expect(seated.localFrame).toBe(36);
    expect(seated.left).toBe(Math.round(seat.sitX) - 16);
    expect(seated.top).toBe(Math.round(seat.sitY) - PACK.sitContactRow);
    expect(seated.shadow.visible).toBe(false);
    expect(characterShadowDots(seated.shadow)).toEqual([]);
    const sd = groundDepthFor(seat.sy, mapH, fakeCameraDepth);
    const seatZ = seat.surfaceZ ?? 12 + seat.sitZ;
    expect(seated.depthAt(34)).toBeCloseTo(
      sd + seatZ * 0.68 + CHARACTER_DEPTH_BIAS + CHARACTER_SEAT_DEPTH_BIAS,
      6
    );
    // Seated legs/shoes below sitContactRow stay at cushion surface height
    // instead of plunging beneath the cushion surface into the seat body.
    expect(seated.depthAt(38)).toBeCloseTo(seated.depthAt(34), 8);
    expect(seated.depthAt(20)).toBeGreaterThan(seated.depthAt(34));

    const northBacked = FIXTURES.seats.find((s) => s.id === "west_lounge_armchair_e-seat")!;
    const northSpec = characterRenderSpec(
      { x: northBacked.sx, y: northBacked.sy, dir: "N", moving: false, seated: northBacked },
      PACK,
      fakeCameraDepth,
      mapH
    );
    expect(northSpec.localFrame).toBe(37);
    const nd = groundDepthFor(northBacked.sy, mapH, fakeCameraDepth);
    const northZ = northBacked.surfaceZ ?? 12 + northBacked.sitZ;
    expect(northSpec.depthAt(34)).toBeCloseTo(
      nd + northZ * 0.68 + CHARACTER_DEPTH_BIAS + CHARACTER_BACK_SEAT_DEPTH_BIAS,
      6
    );

    // Backless tall bar stool facing north clears the z25 cushion cleanly.
    const northStool = FIXTURES.seats.find((s) => s.id === "coffee_stool_1-seat")!;
    const stoolSpec = characterRenderSpec(
      { x: northStool.sx, y: northStool.sy, dir: "N", moving: false, seated: northStool },
      PACK,
      fakeCameraDepth,
      mapH
    );
    expect(stoolSpec.localFrame).toBe(37);
    const std = groundDepthFor(northStool.sy, mapH, fakeCameraDepth);
    expect(stoolSpec.depthAt(34)).toBeCloseTo(
      std + 25 * 0.68 + CHARACTER_DEPTH_BIAS + CHARACTER_SEAT_DEPTH_BIAS,
      6
    );
    expect(stoolSpec.depthAt(38)).toBeCloseTo(stoolSpec.depthAt(34), 8);
  });

  test("seat glide eases anchor from standing cell to seated cell and snaps at t=1", () => {
    const seat: SeatFixture = FIXTURES.seats.find((s) => s.facing === "south")!;
    const fromX = seat.standX;
    const fromY = seat.standY;
    const pose = {
      x: seat.standX,
      y: seat.standY,
      dir: "S" as const,
      moving: false,
      seated: seat,
      glideT: 0.5,
      glideFromX: fromX,
      glideFromY: fromY,
    };
    const mid = characterRenderSpec(pose, PACK, fakeCameraDepth, mapH);
    const startLeft = Math.round(fromX) - 16;
    const endLeft = Math.round(seat.sitX) - 16;
    const k = 1 - (1 - 0.5) * (1 - 0.5);
    expect(mid.left).toBe(Math.round(startLeft + (endLeft - startLeft) * k));
    const startTop = Math.round(fromY + 2) - PACK.standAnchorRow;
    const endTop = Math.round(seat.sitY) - PACK.sitContactRow;
    expect(mid.top).toBe(Math.round(startTop + (endTop - startTop) * k));
    const done = characterRenderSpec({ ...pose, glideT: 1 }, PACK, fakeCameraDepth, mapH);
    expect(done.left).toBe(endLeft);
    expect(done.top).toBe(endTop);
  });

  test("stage write uses per-pixel depth vs z-buffer and leaves nearer props opaque", () => {
    const makeStage = () => ({
      aw: 160,
      ah: 140,
      buf32: new Uint32Array(160 * 140),
      zBuf: new Float32Array(160 * 140).fill(-1e9),
      idBuf: new Uint16Array(160 * 140),
      emiBuf: new Uint8Array(160 * 140),
      dirty: 0,
      markDirty() {
        this.dirty++;
      },
    });
    const pose = { x: 100, y: 100, dir: "S" as const, moving: false, seated: null };
    const spec: CharacterRenderSpec = characterRenderSpec(
      pose,
      PACK,
      fakeCameraDepth,
      mapH
    );
    // Choose a row with opaque silhouette pixels.
    let opaqueRow = -1;
    let opaqueCol = -1;
    for (let r = 0; r < 46 && opaqueRow < 0; r++) {
      for (let c = 0; c < 32; c++) {
        if (cell.data[r * 32 + c] >>> 24) {
          opaqueRow = r;
          opaqueCol = c;
          break;
        }
      }
    }
    expect(opaqueRow).toBeGreaterThanOrEqual(0);
    const stage = makeStage();
    const propZ = spec.depthAt(opaqueRow) + 10; // furniture nearer than Character row
    const stageX = spec.left + opaqueCol;
    const stageY = spec.top + opaqueRow;
    const pixelIdx = stageY * stage.aw + stageX;
    expect(stageX).toBeGreaterThanOrEqual(0);
    expect(stageX).toBeLessThan(stage.aw);
    expect(stageY).toBeGreaterThanOrEqual(0);
    expect(stageY).toBeLessThan(stage.ah);
    stage.zBuf[pixelIdx] = propZ;
    const propColour = 0xff112233 >>> 0;
    stage.buf32[pixelIdx] = propColour;
    writeCharacterIntoStage(stage as never, spec, cell);
    expect(stage.zBuf[pixelIdx]).toBeCloseTo(propZ, 3); // prop stayed in front
    expect(stage.buf32[pixelIdx]).toBe(propColour);
    // A lower (farther) prop depth is overwritten by the Character.
    const stage2 = makeStage();
    stage2.zBuf[pixelIdx] = spec.depthAt(opaqueRow) - 10;
    writeCharacterIntoStage(stage2 as never, spec, cell);
    expect(stage2.buf32[pixelIdx]).toBe(cell.data[opaqueRow * 32 + opaqueCol]);
    expect(stage2.zBuf[pixelIdx]).toBeCloseTo(spec.depthAt(opaqueRow), 3);
    expect(stage.dirty).toBeGreaterThan(0);
    expect(stage2.dirty).toBeGreaterThan(0);
  });

  test("picking returns character depth only on opaque cell pixels and compares with props", () => {
    const pose = { x: 200, y: 300, dir: "S" as const, moving: false, seated: null };
    const spec = characterRenderSpec(pose, PACK, fakeCameraDepth, mapH);
    let opaque = { x: 0, y: 0, r: 0 };
    let transparent = { x: 0, y: 0 };
    for (let r = 0; r < 46; r++) {
      for (let c = 0; c < 32; c++) {
        const px = cell.data[r * 32 + c];
        if (px >>> 24 && opaque.x === 0 && opaque.y === 0) {
          opaque = { x: spec.left + c, y: spec.top + r, r };
        }
        if (!(px >>> 24) && transparent.x === 0)
          transparent = { x: spec.left + c, y: spec.top + r };
      }
    }
    const d = pickCharacterDepth(spec, cell, opaque.x, opaque.y);
    expect(d).toBeCloseTo(spec.depthAt(opaque.r), 6);
    expect(pickCharacterDepth(spec, cell, transparent.x, transparent.y)).toBeNull();
    expect(pickCharacterDepth(spec, cell, spec.left - 2, spec.top)).toBeNull();
    // Behind a prop (depth smaller than prop) the character pick loses.
    expect((d ?? 0) < spec.depthAt(0) + 100).toBe(true);
  });

  test("depth occlusion integrates with the real composed stack map", () => {
    const images = loadBakedWorldImagesForTest();
    const composed = composeStackMap(DOC, FIXTURES, images);
    const stage = composed.scene.renderStage();
    expect(stage.width).toBe(DOC.size.w);
    expect(stage.height).toBe(DOC.size.h);
    const seat = FIXTURES.seats.find((s) => s.id === "west_lounge_sofa-left")!;
    const look = lookFromPreset("sunny");
    const zBuf = composed.scene.stage.zBuf;
    // Direction- and backrest-aware seat depth across all seat heights:
    // - south-facing seats, side-facing (east/west) seats, and backless seats
    //   in any facing (bar stools, communal benches) have no backrest between
    //   the camera and sitter, so 100% of the seated pose (lap, legs, shoes)
    //   draws cleanly on top of the cushion (never tucked inside the seat);
    // - north-facing backed seats (chairs, armchairs, sofas) keep the backrest
    //   naturally in front of the lower back/legs while head + shoulders stay
    //   clearly readable above the backrest.
    const propById = new Map(FIXTURES.props.map((p) => [p.id, p]));
    const results = new Map<string, { total: number; visible: number }>();
    const facingCounts: Record<string, number> = { south: 0, north: 0, east: 0, west: 0 };
    for (const candidate of FIXTURES.seats) {
      const owner = propById.get(candidate.objectId)!;
      const model = kitByObject(owner.object)!;
      expect(model, `${candidate.id} has kit model ${owner.object}`).toBeDefined();
      expect(
        candidate.hasBackrest,
        `${candidate.id} hasBackrest matches ${owner.object} voxel height above surfaceZ`
      ).toBe(model.volume.h - 1 > (candidate.surfaceZ ?? 12 + candidate.sitZ));
      const spec = characterRenderSpec(
        { x: candidate.sx, y: candidate.sy, dir: "S", moving: false, seated: candidate },
        PACK,
        (sceneY, z) => composed.scene.cameraDepthOf(sceneY, z),
        DOC.size.h
      );
      // Every seat in every direction (S/N/E/W) anchors to its sit point with
      // the facing-mapped frame and no floor shadow.
      facingCounts[candidate.facing]++;
      expect(spec.left, `${candidate.id} sitX anchor`).toBe(Math.round(candidate.sitX) - 16);
      expect(spec.top, `${candidate.id} sitY anchor`).toBe(
        Math.round(candidate.sitY) - PACK.sitContactRow
      );
      expect(spec.localFrame, `${candidate.id} ${candidate.facing} seated frame`).toBe(
        seatedLocalFrameIndex(candidate.facing)
      );
      expect(spec.shadow.visible).toBe(false);
      const seatedCell = COMP.getFrame(look, spec.localFrame);
      let total = 0;
      let visible = 0;
      for (let r = 0; r < 46; r++) {
        const mapY = spec.top + r;
        if (mapY < 0 || mapY >= DOC.size.h) continue;
        for (let c = 0; c < 32; c++) {
          if (seatedCell.data[r * 32 + c] >>> 24 === 0) continue;
          const mapX = spec.left + c;
          if (mapX < 0 || mapX >= DOC.size.w) continue;
          total++;
          const depth = spec.depthAt(r);
          const wallD = wallFaceDepthAtPixel(composed.wallOcclusion, mapX, mapY, (sy, z) =>
            composed.scene.cameraDepthOf(sy, z)
          );
          if (wallD !== null) {
            expect(depth, `${candidate.id} seated pixel clears painted wall`).toBeGreaterThan(
              wallD
            );
          }
          if (depth > zBuf[mapY * DOC.size.w + mapX]) visible++;
        }
      }
      results.set(candidate.id, { total, visible });
      expect(total, `${candidate.id} seated opaque pixels`).toBeGreaterThan(40);
      if (candidate.facing === "north" && candidate.hasBackrest) {
        expect(visible, `${candidate.id} north backed seat keeps backrest occlusion`).toBeLessThan(
          total
        );
        expect(
          visible / total,
          `${candidate.id} north backed seat head+shoulders visible`
        ).toBeGreaterThan(0.65);
      } else {
        expect(
          visible,
          `${candidate.id} (${owner.object} ${candidate.facing}) sits cleanly on top of cushion (not tucked in)`
        ).toBe(total);
      }
    }
    // All four sitting directions exercised across every seat fixture.
    expect(facingCounts).toEqual({ south: 64, north: 70, east: 8, west: 7 });
    expect(results.size).toBe(FIXTURES.seats.length); // 149/149 seats audited
    expect(results.get("west_lounge_sofa-left")!.visible).toBe(
      results.get("west_lounge_sofa-left")!.total
    );
    expect(results.get("office_high_table_1_stool_w-seat")!.visible).toBe(
      results.get("office_high_table_1_stool_w-seat")!.total
    );
    expect(results.get("coffee_stool_1-seat")!.visible).toBe(
      results.get("coffee_stool_1-seat")!.total
    );
    expect(results.get("coffee_communal_n_bench_s-seat1")!.visible).toBe(
      results.get("coffee_communal_n_bench_s-seat1")!.total
    );
    const armchair = results.get("west_lounge_armchair_e-seat")!;
    expect(armchair.visible).toBeLessThan(armchair.total); // backrest stays in front
    expect(armchair.visible / armchair.total).toBeGreaterThan(0.65);
    // A standing Character slightly behind the sofa is partially occluded by it.
    const behindSpec = characterRenderSpec(
      { x: seat.sx, y: seat.sy - 14, dir: "S", moving: false, seated: null },
      PACK,
      (sceneY, z) => composed.scene.cameraDepthOf(sceneY, z),
      DOC.size.h
    );
    const standingCell = COMP.getFrame(look, behindSpec.localFrame);
    let standingVisible = 0;
    let standingTotal = 0;
    for (let r = 0; r < 46; r++) {
      const mapY = behindSpec.top + r;
      if (mapY < 0 || mapY >= DOC.size.h) continue;
      for (let c = 0; c < 32; c++) {
        if (standingCell.data[r * 32 + c] >>> 24 === 0) continue;
        const mapX = behindSpec.left + c;
        if (mapX < 0 || mapX >= DOC.size.w) continue;
        standingTotal++;
        if (behindSpec.depthAt(r) > zBuf[mapY * DOC.size.w + mapX]) standingVisible++;
      }
    }
    expect(standingTotal).toBeGreaterThan(40);
    expect(standingVisible).toBeLessThan(standingTotal); // furniture occludes some pixels
    expect(standingVisible).toBeGreaterThan(0);

    // Painted 3/4 room walls also occlude Characters: the north tall face
    // stops at its base line, with door gaps left open for passage.
    const W = DOC.size.w;
    const wallCamera = (sceneY: number, z: number) => composed.scene.cameraDepthOf(sceneY, z);
    const northDoorRoom = DOC.rooms.find((r) => r.door === "north")!;
    const northDoorX = Math.round(northDoorRoom.x + northDoorRoom.w / 2);
    const northRow = Math.round(northDoorRoom.y + 2);
    expect(
      composed.wallOcclusion.faceAt[northRow * W + northDoorX],
      "north doorway stays open"
    ).toBe(0);
    expect(
      composed.wallOcclusion.faceAt[northRow * W + Math.round(northDoorRoom.x + 2)]
    ).toBeGreaterThan(0);
    const northCapRow = Math.round(northDoorRoom.y - DOC.wallThickness + 1);
    expect(
      composed.wallOcclusion.faceAt[northCapRow * W + northDoorX],
      "north doorway cap stays open"
    ).toBe(0);
    expect(
      composed.wallOcclusion.faceAt[
        northCapRow * W + Math.round(northDoorRoom.x - DOC.wallThickness + 1)
      ]
    ).toBeGreaterThan(0);
    const southDoorRoom = DOC.rooms.find((r) => r.door === "south")!;
    const southDoorX = Math.round(southDoorRoom.x + southDoorRoom.w / 2);
    const southRow = Math.round(southDoorRoom.y + southDoorRoom.h + DOC.wallThickness + 2);
    expect(
      composed.wallOcclusion.faceAt[southRow * W + southDoorX],
      "south doorway stays open"
    ).toBe(0);
    expect(
      composed.wallOcclusion.faceAt[southRow * W + Math.round(southDoorRoom.x + 2)]
    ).toBeGreaterThan(0);

    // Standing in Pod 1's north wall face (x184,y260): physically behind the
    // 40px tall wall base line y280, so only the head above y240 is visible;
    // the wall blocks the rest and those hidden pixels are not pickable.
    const behindWallSpec = characterRenderSpec(
      { x: 184, y: 260, dir: "S", moving: false, seated: null },
      PACK,
      wallCamera,
      DOC.size.h
    );
    const behindWallCell = COMP.getFrame(look, behindWallSpec.localFrame);
    let bwTotal = 0;
    let bwVisible = 0;
    let bwWallBlocked = 0;
    let hiddenPickSample: { x: number; y: number; depth: number } | null = null;
    for (let r = 0; r < 46; r++) {
      const mapY = behindWallSpec.top + r;
      if (mapY < 0 || mapY >= DOC.size.h) continue;
      for (let c = 0; c < 32; c++) {
        if (behindWallCell.data[r * 32 + c] >>> 24 === 0) continue;
        const mapX = behindWallSpec.left + c;
        if (mapX < 0 || mapX >= W) continue;
        bwTotal++;
        const depth = behindWallSpec.depthAt(r);
        const wallD = wallFaceDepthAtPixel(composed.wallOcclusion, mapX, mapY, wallCamera);
        const blockedByWall = wallD !== null && depth <= wallD;
        const passProp = depth > zBuf[mapY * W + mapX];
        if (blockedByWall) {
          bwWallBlocked++;
          if (!hiddenPickSample) {
            expect(wallOccludesAtPixel(composed.wallOcclusion, mapX, mapY, depth, wallCamera)).toBe(
              true
            );
            hiddenPickSample = { x: mapX, y: mapY, depth };
          }
        }
        if (!blockedByWall && passProp) {
          bwVisible++;
          // No visible Character pixel may land on a painted structural wall
          // slab either (the wall-cap rail above the room face).
          const onSlab = structuralWallRects(DOC).some(
            (s) => mapX >= s.x && mapX < s.x + s.w && mapY >= s.y && mapY < s.y + s.h
          );
          expect(onSlab, `hidden Character leaked onto wall slab at ${mapX},${mapY}`).toBe(false);
        }
      }
    }
    expect(bwTotal).toBeGreaterThan(300);
    expect(bwWallBlocked).toBeGreaterThan(bwTotal * 0.65); // face + structural cap hide body
    expect(bwVisible).toBeGreaterThan(40); // head remains visible above wall cap
    expect(bwVisible).toBeLessThan(bwTotal * 0.5);
    expect(hiddenPickSample).not.toBeNull();

    // In front of the same wall (south of base y280 at y295), the Character
    // wins over every overlapping wall pixel and stays fully drawn.
    const frontWallSpec = characterRenderSpec(
      { x: 240, y: 295, dir: "S", moving: false, seated: null },
      PACK,
      wallCamera,
      DOC.size.h
    );
    const frontCell = COMP.getFrame(look, frontWallSpec.localFrame);
    let fwTotal = 0;
    let fwVisible = 0;
    let fwOverlap = 0;
    for (let r = 0; r < 46; r++) {
      const mapY = frontWallSpec.top + r;
      if (mapY < 0 || mapY >= DOC.size.h) continue;
      for (let c = 0; c < 32; c++) {
        if (frontCell.data[r * 32 + c] >>> 24 === 0) continue;
        const mapX = frontWallSpec.left + c;
        if (mapX < 0 || mapX >= W) continue;
        fwTotal++;
        const depth = frontWallSpec.depthAt(r);
        const wallD = wallFaceDepthAtPixel(composed.wallOcclusion, mapX, mapY, wallCamera);
        if (wallD !== null) {
          fwOverlap++;
          expect(depth, `front Character wins wall pixel at ${mapX},${mapY}`).toBeGreaterThan(
            wallD
          );
        }
        if (depth > zBuf[mapY * W + mapX]) fwVisible++;
      }
    }
    expect(fwOverlap).toBeGreaterThan(30); // sprite really overlaps the painted wall band
    expect(fwTotal).toBeGreaterThan(300);
    expect(fwVisible).toBe(fwTotal);
  });
});

describe("CharacterController — movement, click-to-walk, seating", () => {
  const walls = deriveCollision(DOC);
  const nav = new Nav(walls, DOC.size.w, DOC.size.h);
  const seats = buildSeatRegistry(FIXTURES);
  const bounds = innerBounds(DOC);

  function makeController(x: number, y: number, opts: { reducedMotion?: boolean } = {}) {
    return new CharacterController(
      {
        walls,
        nav,
        seats,
        mapWidth: DOC.size.w,
        mapHeight: DOC.size.h,
        minX: bounds.minX,
        minY: bounds.minY,
        maxX: bounds.maxX,
        maxY: bounds.maxY,
      },
      { x, y, reducedMotion: opts.reducedMotion ?? false }
    );
  }

  test("dominant-axis 4-way facing + wire right/left mapping", () => {
    expect(chooseCharacterDirection(1, 0, "S")).toBe("E");
    expect(chooseCharacterDirection(-1, 0, "S")).toBe("W");
    expect(chooseCharacterDirection(0, 1, "E")).toBe("S");
    expect(chooseCharacterDirection(0, -1, "E")).toBe("N");
    expect(chooseCharacterDirection(1, 1, "S")).toBe("S"); // tie goes vertical
    expect(chooseCharacterDirection(0, 0, "N")).toBe("N");
    expect(wireFacingForCharacter("E", "left")).toBe("right");
    expect(wireFacingForCharacter("W", "right")).toBe("left");
    expect(wireFacingForCharacter("N", "right")).toBe("right");
    expect(wireFacingForCharacter("S", "left")).toBe("left");
    // Every cardinal seat facing (S/W/N/E) maps to the matching CharacterDir
    // and a seated frame; snap-sit lands exactly on every direction's anchor.
    const expected: Array<[SeatFixture["facing"], "S" | "W" | "N" | "E"]> = [
      ["south", "S"],
      ["west", "W"],
      ["north", "N"],
      ["east", "E"],
    ];
    const expectedFrame: Record<SeatFixture["facing"], number> = {
      south: 36,
      west: 39,
      north: 37,
      east: 38,
    };
    for (const [facing, dir] of expected) {
      const seat = FIXTURES.seats.find((s) => s.facing === facing)!;
      expect(seat, `${facing} seat fixture exists`).toBeDefined();
      expect(characterDirectionForSeat(seat)).toBe(dir);
      expect(characterSitFrameForSeat(seat)).toBe(expectedFrame[facing]);
      const ctrl = makeController(seat.standX, seat.standY, { reducedMotion: true });
      expect(ctrl.sitOn(seat), `${facing} snap-sit`).toBe(true);
      expect(ctrl.seated?.id).toBe(seat.id);
      expect(ctrl.dir).toBe(dir);
      expect(ctrl.x).toBeCloseTo(seat.sitX, 6);
      expect(ctrl.y).toBeCloseTo(seat.sy, 6);
      expect(ctrl.networkX).toBeCloseTo(seat.standX, 6);
      expect(ctrl.networkY).toBeCloseTo(seat.standY, 6);
    }
  });

  test("walk vs run speed (Shift = speed only), animation cycle and collision sliding", () => {
    const walk = makeController(440, 1605);
    const run = makeController(440, 1605);
    const dtMs = 50;
    const wr = walk.step(dtMs, { dx: 1, dy: 0, run: false });
    const rr = run.step(dtMs, { dx: 1, dy: 0, run: true });
    expect(wr.moved).toBe(true);
    expect(rr.moved).toBe(true);
    expect(walk.dir).toBe("E");
    expect(run.dir).toBe("E");
    expect(run.moving).toBe(true);
    expect(run.x - 440).toBeGreaterThan(walk.x - 440);
    expect(run.walkPhase).toBeCloseTo((dtMs / 1000) * CHARACTER_RUN_FPS, 5);
    expect(walk.walkPhase).toBeCloseTo((dtMs / 1000) * CHARACTER_WALK_FPS, 5);
    expect(run.walkFrame).toBe(Math.floor(run.walkPhase) % 8);
    // Diagonal input normalizes speed (same distance as cardinal for that axis).
    const diag = makeController(440, 1605).step(dtMs, { dx: 1, dy: 1, run: false });
    expect(diag.moved).toBe(true);
    const c = makeController(440, 1605);
    c.step(dtMs, { dx: 1, dy: 1, run: false });
    const straight = 230 * (dtMs / 1000);
    expect(Math.hypot(c.x - 440, c.y - 1605)).toBeCloseTo(straight, 4);
    // Axis-separated collision prevents penetration while sliding on the free axis.
    const nearWall = makeController(140, 140); // outer frame NW outside play; use east outer edge instead
    nearWall.x = 3060;
    nearWall.y = 900;
    let steps = 0;
    while (steps++ < 40) nearWall.step(dtMs, { dx: 1, dy: 0, run: true });
    expect(nearWall.x).toBeLessThanOrEqual(bounds.maxX);
    for (const w of walls) {
      const px = Math.max(w.x, Math.min(nearWall.x, w.x + w.w));
      const py = Math.max(w.y, Math.min(nearWall.y, w.y + w.h));
      expect(Math.hypot(nearWall.x - px, nearWall.y - py)).toBeGreaterThanOrEqual(10 - 1e-6);
    }
  });

  test("click-to-walk uses nav path to an exact seat stand point, then sits (facing-aware)", () => {
    const seat = seats.byId.get("west_lounge_armchair_e-seat")!;
    const ctrl = makeController(FIXTURES.spawn.x, FIXTURES.spawn.y);
    expect(ctrl.clickSeat(seat)).toBe(true);
    const target = ctrl.getTarget()!;
    expect(target.seatId).toBe(seat.id);
    expect(target.x).toBe(seat.standX);
    expect(target.y).toBe(seat.standY);
    let sat: SeatFixture | null = null;
    for (let i = 0; i < 200 && !sat; i++) {
      const res = ctrl.step(50, { dx: 0, dy: 0, run: false });
      if (res.satDown) sat = res.satDown;
    }
    expect(sat?.id).toBe(seat.id);
    expect(ctrl.isSeated).toBe(true);
    expect(ctrl.seated!.facing).toBe("north");
    expect(characterSitFrameForSeat(ctrl.seated!)).toBe(37);
    // visual pivot moves toward the seat anchor; network stays collision-free
    expect(ctrl.x).toBeCloseTo(seat.sx, 1);
    expect(ctrl.networkX).toBeCloseTo(seat.standX, 3);
    expect(ctrl.networkY).toBeCloseTo(seat.standY, 3);
  });

  test("blocked floor clicks are refused; passable seats/floor clicks walk; keys interrupt", () => {
    const ctrl = makeController(FIXTURES.spawn.x, FIXTURES.spawn.y);
    const solid =
      FIXTURES.solids.find((s) => s.propId === "west_lounge_table") ?? FIXTURES.solids[0];
    expect(ctrl.clickFloor(solid.x + solid.w / 2, solid.y + solid.h / 2)).toBe(false);
    expect(ctrl.getTarget()).toBeNull();
    // Seat props are passable/non-colliding: a floor click into a sofa/chair
    // footprint plans a valid path instead of being refused as a solid.
    const sofaSeat = seats.byId.get("west_lounge_sofa-left")!;
    expect(ctrl.clickFloor(sofaSeat.sx, sofaSeat.sy)).toBe(true);
    expect(ctrl.getTarget()).not.toBeNull();
    // North wall collision sits as a 7px base slab at y + northFaceHeight
    // (Pod 1 base 273..280): clicking onto the base slab is refused.
    expect(ctrl.clickFloor(184, 276)).toBe(false);
    const tx = FIXTURES.spawn.x + 60;
    const ty = FIXTURES.spawn.y - 20;
    expect(ctrl.clickFloor(tx, ty)).toBe(true);
    expect(ctrl.getTarget()).not.toBeNull();
    const before = { x: ctrl.x, y: ctrl.y };
    ctrl.step(50, { dx: 0, dy: 0, run: false });
    expect(Math.hypot(ctrl.x - before.x, ctrl.y - before.y)).toBeGreaterThan(0);
    // A movement key immediately interrupts the click path.
    const res = ctrl.step(50, { dx: -1, dy: 0, run: false });
    expect(res.moved).toBe(true);
    expect(ctrl.getTarget()).toBeNull();
    expect(ctrl.dir).toBe("W");
  });

  test("auto-sit triggers after stopping near a stand point; suppressed briefly after stand-up", () => {
    const seat = seats.byId.get("west_lounge_sofa-left")!;
    const ctrl = makeController(seat.standX, seat.standY, { reducedMotion: true });
    // Step in <=50 ms frames (the controller clamps dt).
    expect(ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown).toBeNull();
    expect(ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown).toBeNull();
    expect(ctrl.isSeated).toBe(false);
    const res2 = ctrl.step(50, { dx: 0, dy: 0, run: false });
    expect(res2.satDown?.id).toBe(seat.id);
    expect(ctrl.isSeated).toBe(true);
    expect(ctrl.x).toBe(seat.sx); // reduced motion snaps
    expect(ctrl.y).toBe(seat.sy);
    expect(ctrl.seated!.facing).toBe("south");
    expect(characterSitFrameForSeat(ctrl.seated!)).toBe(36);
    // Moving key while seated stands up at the exact stand point.
    const up = ctrl.step(50, { dx: 0, dy: -1, run: false });
    expect(up.stoodUp?.id).toBe(seat.id);
    expect(ctrl.isSeated).toBe(false);
    expect(ctrl.x).toBeCloseTo(seat.standX, 3);
    // Seats are passable now, so the same movement key continues walking
    // away from the stand point in the stand-up frame.
    expect(ctrl.y).toBeLessThan(seat.standY);
    // The 320 ms post-stand suppression prevents immediate re-sit.
    // Stand-up moved the actor away from the stand point, so walk back to it.
    ctrl.syncAuthoritativePosition(seat.standX, seat.standY);
    let earlySit = null as SeatFixture | null;
    for (let t = 0; t < CHARACTER_NO_SIT_AFTER_STAND_MS - 50; t += 50) {
      const r = ctrl.step(50, { dx: 0, dy: 0, run: false });
      if (r.satDown) earlySit = r.satDown;
    }
    expect(earlySit).toBeNull();
    expect(ctrl.isSeated).toBe(false);
    let lateSit: SeatFixture | null = null;
    for (let i = 0; i < 4 && !lateSit; i++) {
      lateSit = ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown;
    }
    expect(lateSit?.id).toBe(seat.id);
  });

  test("auto-sit triggers when stopping directly on a passable seat footprint", () => {
    const seat = seats.byId.get("west_lounge_armchair_e-seat")!;
    const ctrl = makeController(seat.sx, seat.sy, { reducedMotion: true });
    expect(ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown).toBeNull();
    expect(ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown).toBeNull();
    const sit = ctrl.step(50, { dx: 0, dy: 0, run: false });
    expect(sit.satDown?.id).toBe(seat.id);
    expect(ctrl.isSeated).toBe(true);
    expect(ctrl.x).toBe(seat.sx);
    expect(ctrl.y).toBe(seat.sy);
    // The seat-body origin is recorded as the collision-free network point.
    expect(ctrl.networkX).toBeCloseTo(seat.sx, 6);
    expect(ctrl.networkY).toBeCloseTo(seat.sy, 6);
  });

  test("a floor click onto a passable seat footprint walks there and auto-sits", () => {
    const seat = seats.byId.get("west_lounge_sofa-left")!;
    const ctrl = makeController(seat.standX, seat.standY, { reducedMotion: true });
    expect(ctrl.clickFloor(seat.sx, seat.sy)).toBe(true);
    const target = ctrl.getTarget();
    expect(target?.seatId ?? null).toBeNull();
    let sat: SeatFixture | null = null;
    for (let i = 0; i < 60 && !sat; i++) {
      sat = ctrl.step(50, { dx: 0, dy: 0, run: false }).satDown ?? null;
    }
    expect(sat?.id).toBe(seat.id);
    expect(ctrl.isSeated).toBe(true);
    expect(ctrl.x).toBe(seat.sx);
    expect(ctrl.y).toBe(seat.sy);
  });

  test("ordinary sit glide lasts 140–280ms, is interruptible, and snaps under reduced motion", () => {
    const seat = seats.byId.get("west_lounge_armchair_w-seat")!;
    const ctrl = makeController(seat.standX, seat.standY);
    expect(ctrl.sitOn(seat)).toBe(true);
    expect(ctrl.isSeated).toBe(true);
    expect(ctrl.isGliding).toBe(true);
    const from = ctrl.glideFrom!;
    expect(from.x).toBeCloseTo(seat.standX, 6);
    const mid1 = ctrl.step(50, { dx: 0, dy: 0, run: false });
    expect(mid1.glideFinished).toBe(false);
    ctrl.step(50, { dx: 0, dy: 0, run: false });
    const mid = ctrl.step(10, { dx: 0, dy: 0, run: false });
    expect(mid.glideFinished).toBe(false);
    expect(ctrl.glideT).toBeCloseTo(110 / 220, 3);
    expect(ctrl.y).toBeGreaterThan(seat.standY);
    expect(ctrl.y).toBeLessThanOrEqual(seat.sy);
    let finished = false;
    for (let i = 0; i < 10 && !finished; i++) {
      finished = ctrl.step(40, { dx: 0, dy: 0, run: false }).glideFinished;
    }
    expect(finished).toBe(true);
    expect(ctrl.isGliding).toBe(false);
    expect(ctrl.x).toBe(seat.sx);
    expect(ctrl.y).toBe(seat.sy);

    // Movement key during a glide cancels it and stands up immediately.
    const ctrl2 = makeController(seat.standX, seat.standY);
    ctrl2.sitOn(seat);
    ctrl2.step(40, { dx: 0, dy: 0, run: false });
    const interrupted = ctrl2.step(40, { dx: 1, dy: 0, run: false });
    expect(interrupted.stoodUp?.id).toBe(seat.id);
    expect(ctrl2.isSeated).toBe(false);
    expect(ctrl2.isGliding).toBe(false);

    // Reduced motion snaps on entrance.
    const snapped = makeController(seat.standX, seat.standY, { reducedMotion: true });
    snapped.sitOn(seat);
    expect(snapped.isGliding).toBe(false);
    expect(snapped.x).toBe(seat.sx);
    expect(snapped.y).toBe(seat.sy);
  });

  test("clicking a seat while seated stands up and walks back; click floor while seated stands up", () => {
    const seat = seats.byId.get("west_lounge_sofa-right")!;
    const ctrl = makeController(seat.standX, seat.standY, { reducedMotion: true });
    ctrl.sitOn(seat);
    expect(ctrl.isSeated).toBe(true);
    // Clicking another seat stands up first and walks there.
    const targetSeat = seats.byId.get("west_lounge_armchair_e-seat")!;
    expect(ctrl.clickSeat(targetSeat)).toBe(true);
    expect(ctrl.isSeated).toBe(false);
    expect(ctrl.getTarget()?.seatId).toBe(targetSeat.id);
    // Clicking floor likewise stands up and starts a path.
    ctrl.cancelMovement();
    ctrl.sitOn(seat);
    const tx = FIXTURES.spawn.x;
    const ty = FIXTURES.spawn.y;
    expect(ctrl.clickFloor(tx, ty)).toBe(true);
    expect(ctrl.isSeated).toBe(false);
    expect(ctrl.getTarget()).not.toBeNull();
  });

  test("authoritative self resync snaps standing positions but preserves a matching seated stand", () => {
    const seat = seats.byId.get("west_lounge_sofa-left")!;
    const ctrl = makeController(FIXTURES.spawn.x, FIXTURES.spawn.y, { reducedMotion: true });
    ctrl.sitOn(seat);
    const netX = ctrl.networkX;
    const netY = ctrl.networkY;
    ctrl.syncAuthoritativePosition(netX, netY);
    expect(ctrl.isSeated).toBe(true);
    ctrl.syncAuthoritativePosition(netX + 100, netY);
    expect(ctrl.isSeated).toBe(false);
    expect(ctrl.x).toBe(netX + 100);
    // A mid-path server correction cancels the invalidated click route and
    // snaps to the authoritative position.
    const walker = makeController(FIXTURES.spawn.x, FIXTURES.spawn.y);
    const target = seats.byId.get("west_lounge_armchair_e-seat")!;
    expect(walker.clickSeat(target)).toBe(true);
    expect(walker.getTarget()).not.toBeNull();
    walker.step(50, { dx: 0, dy: 0, run: false });
    walker.syncAuthoritativePosition(FIXTURES.spawn.x, FIXTURES.spawn.y);
    expect(walker.getTarget()).toBeNull();
    expect(walker.moving).toBe(false);
    expect(walker.x).toBe(FIXTURES.spawn.x);
    expect(walker.y).toBe(FIXTURES.spawn.y);
  });

  test("click-to-walk clears tight plant corners around west_spine_plant_1 and long routes", () => {
    const cases: Array<[[number, number], [number, number]]> = [
      [
        [326, 590],
        [320, 500],
      ],
      [
        [320, 560],
        [310, 650],
      ],
      [
        [320, 560],
        [300, 640],
      ],
      [
        [325, 598],
        [320, 500],
      ],
      [
        [325, 598],
        [310, 520],
      ],
      [
        [325, 598],
        [290, 550],
      ],
      [
        [2501, 727],
        [758, 544],
      ],
      [
        [782, 1345],
        [2225, 1241],
      ],
      [
        [2439, 491],
        [704, 613],
      ],
      [
        [2933, 1153],
        [535, 1602],
      ],
    ];
    for (const [[sx, sy], [tx, ty]] of cases) {
      const ctrl = makeController(sx, sy, { reducedMotion: true });
      expect(ctrl.clickFloor(tx, ty), `clickFloor (${sx},${sy})->(${tx},${ty})`).toBe(true);
      for (let i = 0; i < 2000 && ctrl.getTarget(); i++) {
        ctrl.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
      }
      expect(
        Math.hypot(ctrl.x - tx, ctrl.y - ty),
        `reached (${sx},${sy})->(${tx},${ty}), stopped at (${ctrl.x.toFixed(2)},${ctrl.y.toFixed(2)})`
      ).toBeLessThanOrEqual(CHARACTER_WAYPOINT_EPS);
      expect(ctrl.getTarget(), `target cleared (${sx},${sy})->(${tx},${ty})`).toBeNull();
    }
  });

  test("click-to-walk recalculates its path when blocked mid-walk and stops cleanly if trapped", () => {
    const dynWalls = [
      { x: 0, y: 0, w: 300, h: 10 },
      { x: 0, y: 290, w: 300, h: 10 },
      { x: 0, y: 0, w: 10, h: 300 },
      { x: 290, y: 0, w: 10, h: 300 },
    ];
    const ctx = {
      walls: dynWalls,
      nav: new Nav(dynWalls, 300, 300),
      seats,
      mapWidth: 300,
      mapHeight: 300,
      minX: 20,
      minY: 20,
      maxX: 280,
      maxY: 280,
    };
    const ctrl = new CharacterController(ctx, { x: 60, y: 150, reducedMotion: true });
    expect(ctrl.clickFloor(240, 150)).toBe(true);
    // Advance close to x=110, then drop a pillar directly ahead across the line.
    for (let i = 0; i < 12; i++)
      ctrl.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
    expect(ctrl.x).toBeGreaterThan(80);
    expect(ctrl.x).toBeLessThan(120);
    // Insert blocker flush with the character's right edge so stepTowards hits !moved.
    const blockerX = Math.floor(ctrl.x + CHARACTER_COLLIDER) + 0.5;
    dynWalls.push({ x: blockerX, y: 110, w: 30, h: 80 });
    ctx.nav = new Nav(dynWalls, 300, 300);
    for (let i = 0; i < 400 && ctrl.getTarget(); i++) {
      ctrl.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
    }
    expect(Math.hypot(ctrl.x - 240, ctrl.y - 150)).toBeLessThanOrEqual(CHARACTER_WAYPOINT_EPS);
    expect(ctrl.getTarget()).toBeNull();

    // If completely boxed in after clicking, stop cleanly after bounded retries.
    const trappedWalls = [
      { x: 0, y: 0, w: 300, h: 10 },
      { x: 0, y: 290, w: 300, h: 10 },
      { x: 0, y: 0, w: 10, h: 300 },
      { x: 290, y: 0, w: 10, h: 300 },
    ];
    const trappedCtx = {
      ...ctx,
      walls: trappedWalls,
      nav: new Nav(trappedWalls, 300, 300),
    };
    const trapped = new CharacterController(trappedCtx, { x: 60, y: 150, reducedMotion: true });
    expect(trapped.clickFloor(240, 150)).toBe(true);
    trappedWalls.push(
      { x: 60 + CHARACTER_COLLIDER, y: 120, w: 12, h: 60 },
      { x: 60 - CHARACTER_COLLIDER - 12, y: 120, w: 12, h: 60 },
      { x: 30, y: 150 - CHARACTER_COLLIDER - 12, w: 60, h: 12 },
      { x: 30, y: 150 + CHARACTER_COLLIDER, w: 60, h: 12 }
    );
    trappedCtx.nav = new Nav(trappedWalls, 300, 300);
    const stopped = trapped.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
    expect(stopped.stopped).toBe(true);
    expect(stopped.warped).toBe(false);
    expect(trapped.getTarget()).not.toBeNull();
    expect(trapped.moving).toBe(false);
    // After the 10-second auto-travel window, warp directly to the target.
    let warped = false;
    for (let i = 0; i < 700 && !warped; i++) {
      const r = trapped.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
      if (r.warped) {
        warped = true;
        expect(r.moved).toBe(true);
        expect(r.moving).toBe(false);
      }
    }
    expect(warped).toBe(true);
    expect(trapped.getTarget()).toBeNull();
    expect(trapped.x).toBe(240);
    expect(trapped.y).toBe(150);

    // Disconnected click target is accepted immediately and warps after 10s.
    const dividedWalls = [
      { x: 0, y: 0, w: 300, h: 10 },
      { x: 0, y: 290, w: 300, h: 10 },
      { x: 0, y: 0, w: 10, h: 300 },
      { x: 290, y: 0, w: 10, h: 300 },
      { x: 150, y: 10, w: 10, h: 280 },
    ];
    const dividedNav = new Nav(dividedWalls, 300, 300);
    const divided = new CharacterController(
      {
        walls: dividedWalls,
        nav: dividedNav,
        seats,
        mapWidth: 300,
        mapHeight: 300,
        minX: 20,
        minY: 20,
        maxX: 280,
        maxY: 280,
      },
      { x: 60, y: 150, reducedMotion: true }
    );
    expect(divided.clickFloor(230, 150)).toBe(true);
    expect(divided.getTarget()).toMatchObject({ x: 230, y: 150 });
    let disconnectedWarp = false;
    for (let i = 0; i < 700 && !disconnectedWarp; i++) {
      const r = divided.step(16, { dx: 0, dy: 0, run: false }, { allowAutoSit: false });
      disconnectedWarp = r.warped;
    }
    expect(disconnectedWarp).toBe(true);
    expect(divided.x).toBe(230);
    expect(divided.y).toBe(150);
    expect(divided.getTarget()).toBeNull();
  });

  test("Pod 5 walks behind shared Pod 6 north wall (1138) and Pod 6 behind outward south wall (1313)", () => {
    // Shared wall between Pod 5 (south cap y=1108) and Pod 6 (tall north wall
    // y=1115..1155) has a 7px floor-level collision slab at y=1148..1155.
    // Walking or running south from Pod 5 walks behind that 40px wall to y=1138
    // (1148 - COLLIDER=10) while remaining in Pod 5's logical Region.
    for (const [dt, run] of [
      [16, false],
      [50, true],
    ] as const) {
      const p5 = makeController(184, 1060, { reducedMotion: true });
      for (let i = 0; i < 60; i++) p5.step(dt, { dx: 0, dy: 1, run }, { allowAutoSit: false });
      expect(p5.y).toBeGreaterThanOrEqual(1148 - CHARACTER_COLLIDER - 0.1);
      expect(p5.y).toBeLessThanOrEqual(1148 - CHARACTER_COLLIDER);
    }
    const p5Region = DOC.regions!.find((r) => r.id === "pod5")!;
    const p6Region = DOC.regions!.find((r) => r.id === "pod6")!;
    expect(1138 > p5Region.y && 1138 < p5Region.y + p5Region.h).toBe(true);
    expect(1138 > p6Region.y && 1138 < p6Region.y + p6Region.h).toBe(false);
    // Pod 6 walks behind its outward 40px south wall (1290..1330, base slab
    // at 1323..1330) to y=1313 (1323 - 10), still inside Pod 6's Region.
    const p6 = makeController(184, 1235, { reducedMotion: true });
    for (let i = 0; i < 40; i++) p6.step(50, { dx: 0, dy: 1, run: true }, { allowAutoSit: false });
    expect(p6.y).toBeGreaterThanOrEqual(1323 - CHARACTER_COLLIDER - 0.1);
    expect(p6.y).toBeLessThanOrEqual(1323 - CHARACTER_COLLIDER);
    expect(1313 > p6Region.y && 1313 < p6Region.y + p6Region.h).toBe(true);
  });
});

describe("RunDustSystem — foot-grounded pixel-art running smoke", () => {
  const fixedRand = () => 0.5;

  test("spawns puffs at foot baseline behind the Character in all 4 directions", () => {
    const x = 500;
    const y = 700;

    // East: trails directly behind back heel at shoe-sole level (not +14px below!)
    const east = new RunDustSystem();
    expect(east.emit(x, y, 1, 0, 16, { random: fixedRand })).toBe(true);
    const ep = east.puffs[0];
    expect(ep.x).toBeLessThan(x - 3);
    expect(Math.abs(ep.y - (y - 1))).toBeLessThanOrEqual(3);
    expect(ep.vx).toBeLessThan(0);
    expect(ep.vy).toBeLessThan(0);

    // West: symmetric mirror behind the east-side trailing heel
    const west = new RunDustSystem();
    expect(west.emit(x, y, -1, 0, 16, { random: fixedRand })).toBe(true);
    const wp = west.puffs[0];
    expect(wp.x).toBeGreaterThan(x + 3);
    expect(Math.abs(wp.y - (y - 1))).toBeLessThanOrEqual(3);
    expect(wp.vx).toBeGreaterThan(0);

    // South: kicks outward left/right past the ankles so clouds don't hide behind the torso
    const south = new RunDustSystem();
    expect(south.emit(x, y, 0, 1, 16, { random: fixedRand })).toBe(true);
    south.emit(x, y, 0, 1, RUN_DUST_INTERVAL_MS, { random: fixedRand });
    expect(south.length).toBe(2);
    expect(south.puffs[0].x).toBeGreaterThan(x + 4);
    expect(south.puffs[1].x).toBeLessThan(x - 4);
    expect(south.puffs[0].y).toBeLessThan(y);
    expect(south.puffs[0].y).toBeGreaterThan(y - 8);

    // North: emerges behind alternating heels right below the shoes
    const north = new RunDustSystem();
    expect(north.emit(x, y, 0, -1, 16, { random: fixedRand })).toBe(true);
    const np = north.puffs[0];
    expect(Math.abs(np.x - x)).toBeGreaterThanOrEqual(2);
    expect(np.y).toBeGreaterThanOrEqual(y);
    expect(np.y).toBeLessThanOrEqual(y + 4);
  });

  test("enforces cadence, reduced-motion suppression, max cap, palette-locked integer spans and expiry", () => {
    const sys = new RunDustSystem();
    // Reduced motion suppresses decorative running puffs completely.
    expect(sys.emit(100, 200, 1, 0, 100, { reducedMotion: true, random: fixedRand })).toBe(false);
    expect(sys.length).toBe(0);

    // First sprint frame fires immediately, then waits RUN_DUST_INTERVAL_MS (or RUN_DUST_STEP_PX).
    expect(sys.emit(100, 200, 1, 0, 16, { random: fixedRand })).toBe(true);
    expect(sys.emit(100, 200, 1, 0, 16, { random: fixedRand })).toBe(false);
    expect(sys.emit(100, 200, 1, 0, RUN_DUST_INTERVAL_MS, { random: fixedRand })).toBe(true);
    expect(sys.length).toBe(2);

    // Distance-based stride emission emits consistently every RUN_DUST_STEP_PX pixels.
    sys.resetCadence();
    expect(sys.emit(100, 200, 1, 0, 16, { distancePx: 6, random: fixedRand })).toBe(true);
    expect(sys.emit(106, 200, 1, 0, 16, { distancePx: 6, random: fixedRand })).toBe(false);
    expect(sys.emit(122, 200, 1, 0, 16, { distancePx: RUN_DUST_STEP_PX, random: fixedRand })).toBe(
      true
    );

    // Resetting cadence lets the next sprint emit immediately again.
    sys.resetCadence();
    expect(sys.emit(100, 200, 1, 0, 16, { random: fixedRand })).toBe(true);

    // All 4 animation stages emit non-empty integer spans strictly in STACK_PALETTE.
    const allowedTokens = new Set(Object.values(RUN_DUST_TOKENS));
    for (const tok of allowedTokens) expect(STACK_PALETTE[tok]).toBeDefined();
    const sample = { ...sys.puffs[0], max: 400 };
    for (const [t, expectedStage] of [
      [0.05, 0],
      [0.35, 1],
      [0.65, 2],
      [0.85, 3],
    ] as const) {
      expect(puffStage(t)).toBe(expectedStage);
      sample.life = t * sample.max;
      const spans = puffSpans(sample);
      expect(spans.length).toBeGreaterThan(0);
      for (const sp of spans) {
        expect(Number.isInteger(sp.x)).toBe(true);
        expect(Number.isInteger(sp.y)).toBe(true);
        expect(Number.isInteger(sp.w) && sp.w > 0).toBe(true);
        expect(allowedTokens.has(sp.token)).toBe(true);
      }
    }

    // Hard cap prevents runaway puff counts during sustained sprints.
    for (let i = 0; i < RUN_DUST_MAX_PUFFS + 10; i++) {
      sys.emit(100 + i, 200, 1, 0, RUN_DUST_INTERVAL_MS, { random: fixedRand });
    }
    expect(sys.length).toBe(RUN_DUST_MAX_PUFFS);

    // Stepping past max lifetime cleanly retires every puff.
    for (let i = 0; i < 40; i++) sys.step(0.05);
    expect(sys.length).toBe(0);
  });
});

describe("Gather-style wall-occluded Character silhouette", () => {
  const composed = composeStackMap(DOC, FIXTURES, loadBakedWorldImagesForTest());
  composed.render();
  const zBuf = composed.scene.stage.zBuf;
  const camDepth = (sy: number, z: number) => composed.scene.cameraDepthOf(sy, z);

  function renderAt(x: number, y: number, dir: "S" | "N" | "E" | "W" = "S") {
    const look = lookFromPreset("sunny");
    const putData = new Uint8ClampedArray(32 * 46 * 4);
    const spec = new MutableCharacterRenderSpec();
    const view = {
      id: "self",
      name: "Alice",
      isLocal: true,
      look,
      lookKey: characterLookKey(look),
      controller: null,
      remote: { x, y, dir, moving: false, walkPhase: 0, seat: null },
      pose: { x, y, dir, moving: false, walkPhase: 0, seated: null, glideT: null },
      spec,
      imageData: { data: putData, width: 32, height: 46 } as ImageData,
      ctx: { putImageData: () => {} } as unknown as CanvasRenderingContext2D,
      sprite: {
        setVisible: () => {},
        setPosition: () => {},
        setDepth: () => {},
      },
      culled: false,
      dirtyWhileCulled: false,
    };
    const host: AvatarRenderHost = {
      compositor: () => COMP,
      composed: () => composed,
      propRevision: () => 1,
      cameraDepth: () => camDepth,
      mapW: () => DOC.size.w,
      mapH: () => DOC.size.h,
      viewStore: new CharacterViewStore(),
      shadowSampler: new CharacterShadowSampler(),
      shadowCore: () => packColor(STACK_PALETTE.wallBase),
      shadowRim: () => packColor(STACK_PALETTE.shadowDark),
      propZ: () => zBuf,
      wallRowCache: new Map<number, number>(),
      overviewMode: () => false,
      scaleWidth: () => DOC.size.w,
      scaleHeight: () => DOC.size.h,
      zoom: () => 1,
      screenScratch: { x: 0, y: 0 },
      worldToScreen: (wx, wy, out) => {
        const dst = out ?? { x: 0, y: 0 };
        dst.x = wx;
        dst.y = wy;
        return dst;
      },
    };
    renderCharacterView(host, view as unknown as Parameters<typeof renderCharacterView>[1], true);

    const cell = COMP.getFrame(look, spec.localFrame);
    let opaqueCount = 0;
    let ghostCount = 0;
    let shadowCount = 0;
    for (let r = 0; r < 46; r++) {
      const my = spec.top + r;
      const d = spec.depthAt(r);
      for (let c = 0; c < 32; c++) {
        const p = (r * 32 + c) * 4;
        const alpha = putData[p + 3]!;
        const raw = cell.data[r * 32 + c]!;
        const mx = spec.left + c;
        const idx = my * DOC.size.w + mx;
        if ((raw >>> 24) === 0) {
          if (alpha !== 0) shadowCount++;
          continue;
        }
        const wallD = wallFaceDepthAtPixel(composed.wallOcclusion, mx, my, camDepth);
        const behindWall = wallD !== null && d <= wallD;
        if (d <= zBuf[idx]!) {
          expect(alpha).toBe(0);
        } else if (behindWall) {
          ghostCount++;
          expect(alpha).toBe(WALL_OCCLUDED_ALPHA);
          const expected = wallOccludedPixel(raw);
          expect(putData[p]).toBe(expected & 255);
          expect(putData[p + 1]).toBe((expected >>> 8) & 255);
          expect(putData[p + 2]).toBe((expected >>> 16) & 255);
        } else {
          opaqueCount++;
          expect(alpha).toBe(255);
        }
      }
    }
    return { opaqueCount, ghostCount, shadowCount };
  }

  test("renders behind-wall pixels at ghost alpha behind an outward south wall while keeping head crisp and shadows hidden", () => {
    const { opaqueCount, ghostCount, shadowCount } = renderAt(1148, 860, "S");
    expect(opaqueCount).toBeGreaterThan(40);
    expect(ghostCount).toBeGreaterThan(150);
    expect(shadowCount).toBe(0);
  });

  test("renders behind-wall pixels at ghost alpha behind a shared north wall while keeping head crisp and shadows hidden", () => {
    const { opaqueCount, ghostCount, shadowCount } = renderAt(1148, 702, "S");
    expect(opaqueCount).toBeGreaterThan(40);
    expect(ghostCount).toBeGreaterThan(150);
    expect(shadowCount).toBe(0);
  });

  test("leaves Characters fully opaque with floor shadow when standing in the open doorway or hallway", () => {
    const { opaqueCount, ghostCount, shadowCount } = renderAt(1148, 892, "S");
    expect(opaqueCount).toBeGreaterThan(200);
    expect(ghostCount).toBe(0);
    expect(shadowCount).toBeGreaterThan(0);
  });
});
