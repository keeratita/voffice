// @ts-nocheck -- legacy pipeline test migrated from node:test to Vitest.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";

import {
  __internals,
  BakeError,
  bakeAll,
  bakeArtifact,
  mergeFamilyManifest,
  validateManifestForTest as validateManifest,
} from "../../../scripts/bake_art.mjs";
import {
  changeGender,
  createAtlasAccessor,
  lookFromPreset,
  recolorMapFor,
  renderLookFrame,
  sanitizeLook,
  structuralLayerKeys,
  styleAllowedForGender,
  validateLook,
} from "../../../scripts/lib/characterAtlas.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const BAKED_DIR = path.join(ROOT, "client/src/assets/baked");
const PREVIEW_DIR = path.join(ROOT, "art/previews");

function tmpDir(prefix = "voffice-bake-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRgbaPng(file, width, height, pixels) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = pixels[i] ?? [0, 0, 0, 0];
    const di = i * 4;
    data[di] = p[0];
    data[di + 1] = p[1];
    data[di + 2] = p[2];
    data[di + 3] = p[3];
  }
  fs.writeFileSync(file, __internals.encodePng(width, height, data));
  return file;
}

function baseManifest(overrides = {}) {
  return {
    schema: "voffice-art-manifest/1",
    family: "demo",
    description: "test artifact",
    supersample: 2,
    bake: { sampler: "palette-vote", coverageThreshold: 0.5, maxColorDistance: 24 },
    paletteGroups: {
      demo: {
        tokens: { ink: [38, 47, 74], paper: [247, 239, 223], brass: [201, 151, 62] },
      },
    },
    artifacts: [
      {
        id: "demo.tile",
        name: "Demo tile",
        owner: "test",
        deliveryClass: "boot-critical",
        dependencies: [],
        runtime: { image: "demo/tile.png", meta: "demo/tile.json" },
        output: { kind: "tile", width: 2, height: 2 },
        layers: [{ id: "base", file: "master@2x.png", paletteGroup: "demo", role: "base" }],
        outline: { mode: "none" },
        gate: { maxColors: 256, hardAlpha: true },
        metadata: { usageNote: "demo" },
      },
    ],
    ...overrides,
  };
}

test("committed bake passes --check and all family outputs pass hard-pixel gates", () => {
  const res = spawnSync(process.execPath, ["scripts/bake_art.mjs", "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /bake_art check OK: 21 artifacts/);

  const manifest = JSON.parse(fs.readFileSync(path.join(BAKED_DIR, "manifest.json"), "utf8"));
  assert.equal(manifest.schema, "voffice-delivery-manifest/1");
  assert.equal(manifest.artifacts.length, 21);
  assert.deepEqual(manifest.byClass, {
    "boot-critical": [
      "character.atlas",
      "hud.skeleton_frame_9slice",
      "world.floor.wood",
      "world.wall.panel",
    ],
    "contextual-lazy": [
      "world.backdrop.rug_motifs",
      "world.board_variants",
      "world.fixture.menu_board",
      "world.fixture.presentation_screen",
      "world.fixture.wall_life",
      "world.fixture.whiteboard",
      "world.fixture.window",
      "world.floor.carpets",
      "world.floor.terrazzo",
      "world.prop.material_patterns",
    ],
    "deferred-decorative": [
      "hud.button_frame_9slice",
      "hud.chip_frame_9slice",
      "hud.divider",
      "hud.icons.sheet",
      "hud.ornament.corner",
      "hud.panel_frame_9slice",
      "world.decals.signage",
    ],
  });
  for (const entry of manifest.artifacts) {
    const imagePath = path.join(BAKED_DIR, entry.image);
    const metaPath = path.join(BAKED_DIR, entry.meta);
    assert.ok(fs.existsSync(imagePath), `missing ${entry.image}`);
    assert.ok(fs.existsSync(metaPath), `missing ${entry.meta}`);
    const bytes = fs.readFileSync(imagePath);
    assert.equal(bytes.length, entry.bytes, `${entry.id} byte count drifted`);
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), entry.sha256);
    const decoded = __internals.decodePng(bytes);
    assert.equal(decoded.width, entry.width);
    assert.equal(decoded.height, entry.height);
    let partial = 0;
    const colors = new Set();
    for (let i = 0; i < decoded.data.length; i += 4) {
      const a = decoded.data[i + 3];
      if (a === 0) continue;
      if (a !== 255) partial++;
      else colors.add(`${decoded.data[i]},${decoded.data[i + 1]},${decoded.data[i + 2]}`);
    }
    assert.equal(partial, 0, `${entry.id} has partial-alpha pixels`);
    assert.ok(colors.size <= 256, `${entry.id} has ${colors.size} colours`);
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    assert.equal(meta.artifact, entry.id);
    assert.equal(meta.deliveryClass, entry.deliveryClass);
    assert.equal(meta.supersample, 4);
    assert.equal(meta.gate.hardAlpha, true);
    assert.equal(meta.gate.partialAlpha, 0);
    assert.ok(typeof meta.owner === "string");
  }

  // deterministic 1x/2x/3x previews for character, world, hud families + walk GIFs
  const expectedPreviews = [
    "preview_cast-1x.png",
    "preview_cast-2x.png",
    "preview_cast-3x.png",
    "preview_custom-1x.png",
    "preview_custom-2x.png",
    "preview_custom-3x.png",
    "preview_world-1x.png",
    "preview_world-2x.png",
    "preview_world-3x.png",
    "preview_hud-1x.png",
    "preview_hud-2x.png",
    "preview_hud-3x.png",
    "character_walk_S.gif",
    "character_walk_E.gif",
  ];
  for (const name of expectedPreviews) {
    assert.ok(fs.existsSync(path.join(PREVIEW_DIR, name)), `missing preview ${name}`);
  }
  // check that preview transparency/palette gates were applied in sweep (PNG signatures valid)
  for (const name of expectedPreviews.filter((n) => n.endsWith(".png"))) {
    const bytes = fs.readFileSync(path.join(PREVIEW_DIR, name));
    const decoded = __internals.decodePng(bytes);
    let partial = 0;
    const colors = new Set();
    for (let i = 0; i < decoded.data.length; i += 4) {
      const a = decoded.data[i + 3];
      if (a === 0) continue;
      if (a !== 255) partial++;
      else colors.add(`${decoded.data[i]},${decoded.data[i + 1]},${decoded.data[i + 2]}`);
    }
    assert.equal(partial, 0, `${name} partial alpha`);
    assert.ok(colors.size <= 256, `${name} colours ${colors.size}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "art/reports/bake-baseline.json")));
});

let cachedFirstFullBake = null;
function getFirstFullBake() {
  if (!cachedFirstFullBake) {
    cachedFirstFullBake = bakeAll({ outputDir: null, previewDir: null });
  }
  return cachedFirstFullBake;
}

test(
  "bakeAll is deterministic: repeated in-memory runs are byte-identical",
  () => {
    const a = getFirstFullBake();
    const b = bakeAll({ outputDir: null, previewDir: null });
    assert.equal(JSON.stringify(a.manifest), JSON.stringify(b.manifest));
    assert.deepEqual([...a.previews.keys()].sort(), [...b.previews.keys()].sort());
    for (const r1 of a.results) {
      const r2 = b.results.find((r) => r.art.id === r1.art.id);
      assert.ok(r2);
      assert.ok(r1.pngBytes.equals(r2.pngBytes), `${r1.art.id} PNG bytes differ across runs`);
      assert.equal(r1.metaText, r2.metaText);
    }
    for (const k of a.previews.keys()) assert.ok(a.previews.get(k).equals(b.previews.get(k)), k);
  },
  // Two full in-memory catalog bakes can exceed the global 60s test timeout
  // on slower CI runners when the suite runs parallel; give this golden test
  // an explicit, bounded budget for its doubled work.
  { timeout: 180_000 }
);

test("character atlas contract matches canonical catalog, 12680 frames, 317 gendered layer sets", () => {
  const meta = JSON.parse(
    fs.readFileSync(path.join(BAKED_DIR, "character/character_sheet.json"), "utf8")
  );
  const custom = JSON.parse(
    fs.readFileSync(path.join(ROOT, "art/hero/customization.json"), "utf8")
  );
  assert.equal(meta.schema, "voffice-baked-art/1");
  assert.equal(meta.artifact, "character.atlas");
  assert.equal(meta.kind, "cell-atlas");
  assert.equal(meta.width, 512);
  assert.ok(meta.packedFrameCount > 0 && meta.packedFrameCount < meta.frameCount);
  assert.equal(meta.frameMap.length, 12680);
  assert.equal(meta.rows, Math.ceil(meta.packedFrameCount / 16));
  assert.equal(meta.height, meta.rows * 46);
  assert.equal(meta.frameW, 32);
  assert.equal(meta.frameH, 46);
  assert.equal(meta.cols, 16);
  assert.equal(meta.frameCount, 12680);
  assert.equal("customization" in meta, false);
  assert.equal(meta.catalogSource, "art/hero/customization.json");
  assert.equal(
    meta.catalogSha256,
    crypto
      .createHash("sha256")
      .update(fs.readFileSync(path.join(ROOT, "art/hero/customization.json")))
      .digest("hex")
  );
  assert.equal(meta.componentCounts.layerSets, 317);
  assert.equal(meta.componentCounts.heads, 153);
  assert.equal(meta.componentCounts.tops, 56);
  assert.equal(meta.componentCounts.bottoms, 40);
  assert.equal(meta.componentCounts.shoes, 32);
  assert.equal(meta.componentCounts.accessories, 36);
  const hero = JSON.parse(fs.readFileSync(path.join(ROOT, "art/hero/out/hero_sheet.json"), "utf8"));
  assert.equal(meta.heads.length, 153);
  assert.equal(meta.tops.length, 56);
  assert.equal(meta.bottoms.length, 40);
  assert.equal(meta.shoes.length, 32);
  assert.equal(meta.accessories.length, 36);
  assert.deepEqual(
    meta.heads.map((h) => ({ gender: h.gender, hair: h.hair, eyes: h.eyes })),
    hero.heads.map((h) => ({ gender: h.gender, hair: h.hair, eyes: h.eyes }))
  );
  assert.deepEqual(
    meta.heads.map((h) => h.base),
    hero.heads.map((h) => h.base)
  );
  assert.deepEqual(
    meta.tops.map((t) => ({
      gender: t.gender,
      style: t.style,
      id: t.id,
      name: t.name,
      base: t.base,
    })),
    hero.tops
  );
  assert.deepEqual(
    meta.bottoms.map((t) => ({
      gender: t.gender,
      style: t.style,
      id: t.id,
      name: t.name,
      base: t.base,
    })),
    hero.bottoms
  );
  assert.deepEqual(
    meta.shoes.map((t) => ({
      gender: t.gender,
      style: t.style,
      id: t.id,
      name: t.name,
      base: t.base,
    })),
    hero.shoes
  );
  assert.deepEqual(
    meta.accessories.map((a) => ({ kind: a.kind, style: a.style, name: a.name, base: a.base })),
    hero.accessories
  );
  assert.deepEqual(meta.frames, hero.frames);
  assert.equal(meta.standAnchorRow, 41);
  assert.equal(meta.sitContactRow, 34);
  assert.deepEqual(
    custom.hairStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.topStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.bottomStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.shoeStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.eyeStyles.map((h) => h.name),
    ["Bright", "Sleepy", "Wink", "Happy", "Surprised", "Determined", "Starry", "Smug", "Shy"]
  );
  assert.deepEqual(
    custom.glassesStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.hatStyles.map((h) => h.name),
    [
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
    ]
  );
  assert.deepEqual(
    custom.presets.map((p) => p.name),
    ["Sunny", "Mint", "Sky", "Rose", "Indigo", "Sakura", "Winter", "Spooky", "Lunar"]
  );
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "art/masters/character/manifest.json"), "utf8")
  );
  assert.equal(manifest.artifacts.length, 317);
  assert.ok(manifest.artifacts.every((a) => a.buildOnly === true && a.output.frameCount === 40));
  assert.equal(manifest.assemblies.length, 1);
  assert.equal(manifest.assemblies[0].sources.length, 317);
  assert.equal(new Set(manifest.assemblies[0].sources.map((s) => s.artifact)).size, 317);
  assert.ok(meta.palette.ink);
  assert.ok(Object.keys(meta.basePalette).length === 49);
  assert.ok(meta.gate.distinctColors <= 256);
  assert.equal(meta.gate.partialAlpha, 0);
});

test("character composition honours presets, extreme combos, gender remap, Kimono gating and skirt order", () => {
  const baked = getFirstFullBake().results.find((r) => r.art.id === "character.atlas");
  assert.ok(baked, "character.atlas present in full bake");
  const accessor = createAtlasAccessor(baked);
  const custom = accessor.meta.customization;
  const sunny = lookFromPreset(custom.presets.find((p) => p.id === "sunny"));

  // Every preset renders front stand + all 4 seated facings within hard-pixel/color gates.
  for (const p of custom.presets) {
    const look = lookFromPreset(p);
    assert.deepEqual(validateLook(look, custom), []);
    for (const frame of [0, 36, 37, 38, 39]) {
      const img = renderLookFrame(accessor, look, frame);
      assert.equal(img.data.length, 32 * 46 * 4);
      const stats = { partial: 0, colors: new Set(), opaque: 0 };
      for (let i = 0; i < img.data.length; i += 4) {
        const a = img.data[i + 3];
        if (a === 0) continue;
        if (a !== 255) stats.partial++;
        else {
          stats.opaque++;
          stats.colors.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`);
        }
      }
      assert.equal(stats.partial, 0, `${p.id} frame ${frame} partial`);
      assert.ok(stats.opaque > 50, `${p.id} frame ${frame} not empty`);
      assert.ok(stats.colors.size <= 256, `${p.id} colours ${stats.colors.size}`);
    }
  }

  // All 40 local frames of an extreme combo are complete and opaque-hard.
  const extreme = sanitizeLook(
    {
      ...sunny,
      hairStyle: 8,
      hair: "black",
      topStyle: 4,
      bottomStyle: 3,
      shoeStyle: 1,
      glassesStyle: 3,
      hatStyle: 4,
    },
    custom
  );
  assert.deepEqual(validateLook(extreme, custom), []);
  for (let f = 0; f < 40; f++) {
    const img = renderLookFrame(accessor, extreme, f);
    assert.ok(
      img.tokens.some((t) => t !== null),
      `extreme frame ${f} empty`
    );
    for (let i = 3; i < img.data.length; i += 4)
      assert.ok(img.data[i] === 0 || img.data[i] === 255);
  }

  // Kimono feminine-only; switching a feminine kimono look to masc falls back to Hoodie (style 0).
  const femLook = lookFromPreset(custom.presets.find((p) => p.id === "sky"));
  const kimono = { ...femLook, topStyle: 5 };
  assert.deepEqual(validateLook(kimono, custom), []);
  const mascKimono = { ...sunny, gender: "masc", topStyle: 5 };
  assert.ok(validateLook(mascKimono, custom).some((e) => e.includes("Kimono")));
  const fallback = changeGender({ ...femLook, topStyle: 5 }, "masc", custom);
  assert.equal(fallback.remappedTop, true);
  assert.equal(fallback.look.topStyle, 0);
  assert.ok(styleAllowedForGender(custom.topStyles[5], "fem"));
  assert.ok(!styleAllowedForGender(custom.topStyles[5], "masc"));
  assert.ok(styleAllowedForGender(custom.topStyles[22], "fem"));
  assert.ok(!styleAllowedForGender(custom.topStyles[22], "masc"));
  const qipaoFallback = changeGender({ ...femLook, topStyle: 22 }, "masc", custom);
  assert.equal(qipaoFallback.remappedTop, true);
  assert.equal(qipaoFallback.look.topStyle, 0);

  // Gender hair remap: fem long waves (1) on masc → first masculine hair (0);
  // shared Curly (7) is preserved for both genders.
  const remapped = changeGender({ ...femLook, hairStyle: 1 }, "masc", custom);
  assert.equal(remapped.remappedHair, true);
  assert.equal(remapped.look.hairStyle, 0);
  const curly = changeGender({ ...femLook, hairStyle: 7 }, "masc", custom);
  assert.equal(curly.look.hairStyle, 7);
  assert.equal(curly.remappedHair, false);

  // Centralised layering exceptions: skirt bottom is above shoes (also boots cuffs);
  // other bottoms go bottom -> shoes. Skirt and jeans must render differently.
  assert.deepEqual(structuralLayerKeys({ ...sunny, bottomStyle: 3 }), [
    "shoes",
    "bottom",
    "top",
    "head",
  ]);
  assert.deepEqual(structuralLayerKeys({ ...sunny, bottomStyle: 15 }), [
    "shoes",
    "bottom",
    "top",
    "head",
  ]);
  assert.deepEqual(structuralLayerKeys({ ...sunny, bottomStyle: 17 }), [
    "shoes",
    "bottom",
    "top",
    "head",
  ]);
  assert.deepEqual(structuralLayerKeys({ ...sunny, bottomStyle: 0 }), [
    "bottom",
    "shoes",
    "top",
    "head",
  ]);
  const skirtBoots = renderLookFrame(
    accessor,
    sanitizeLook({ ...sunny, bottomStyle: 3, shoeStyle: 1 }, custom),
    0
  );
  const trousersBoots = renderLookFrame(
    accessor,
    sanitizeLook({ ...sunny, bottomStyle: 1, shoeStyle: 1 }, custom),
    0
  );
  assert.notDeepEqual(skirtBoots.tokens, trousersBoots.tokens);
  // palette recolouring changes output pixels for the same frame
  const navy = renderLookFrame(accessor, { ...sunny, top: "mint" }, 0);
  const honey = renderLookFrame(accessor, { ...sunny, top: "honey" }, 0);
  assert.notDeepEqual(navy.data, honey.data);
  const recolorA = recolorMapFor({ ...sunny, hair: "black" }, custom);
  const recolorB = recolorMapFor({ ...sunny, hair: "blonde" }, custom);
  assert.notDeepEqual(recolorA.get("hMid"), recolorB.get("hMid"));

  // Accessory overlays (glasses before hat) change composited pixels.
  const plain = renderLookFrame(accessor, sunny, 0);
  const withHat = renderLookFrame(accessor, { ...sunny, hatStyle: 1 }, 0);
  const withShades = renderLookFrame(accessor, { ...sunny, glassesStyle: 3 }, 0);
  assert.notDeepEqual(plain.tokens, withHat.tokens);
  assert.notDeepEqual(plain.tokens, withShades.tokens);

  // Every gender/hair/eye head combo is offered and sanitises without throwing.
  for (const g of custom.genders) {
    for (const h of g.hairStyles) {
      for (let e = 0; e < custom.eyeStyles.length; e++) {
        const l = sanitizeLook({ ...sunny, gender: g.id, hairStyle: h, eyeStyle: e }, custom);
        assert.deepEqual(validateLook(l, custom), []);
      }
    }
  }
});

test("bake fails fast on an unmapped source colour with coordinates", () => {
  const dir = tmpDir();
  const manifest = baseManifest();
  const bad = [210, 0, 0, 255];
  const good = [247, 239, 223, 255];
  const pixels = new Array(16).fill(good);
  pixels[5] = bad;
  writeRgbaPng(path.join(dir, "master@2x.png"), 4, 4, pixels);
  assert.throws(
    () => bakeArtifact({ art: manifest.artifacts[0], manifest, dir, family: "demo" }),
    (err) => {
      assert.ok(err instanceof BakeError);
      assert.match(err.message, /unmapped colour rgb\(210,0,0\)/);
      assert.match(err.message, /master@2x\.png/);
      assert.match(err.message, /source \(1,1\)/);
      assert.match(err.message, /paletteGroup demo/);
      return true;
    }
  );
});

test("bake rejects wrong master dimensions and missing/duplicate manifest entries", () => {
  const dir = tmpDir();
  const manifest = baseManifest();
  writeRgbaPng(path.join(dir, "master@2x.png"), 2, 2, new Array(4).fill([247, 239, 223, 255]));
  assert.throws(
    () => bakeArtifact({ art: manifest.artifacts[0], manifest, dir, family: "demo" }),
    /expected 4x4/
  );
  assert.throws(
    () => validateManifest(manifest, "demo", tmpDir()),
    /master file missing: master@2x\.png/
  );
  const dup = baseManifest();
  dup.artifacts.push({ ...dup.artifacts[0] });
  assert.throws(() => validateManifest(dup, "demo", dir), /duplicate artifact id demo\.tile/);
  const badClass = baseManifest();
  badClass.artifacts[0].deliveryClass = "whenever";
  assert.throws(() => validateManifest(badClass, "demo", dir), /invalid deliveryClass/);
  const badDeps = baseManifest();
  badDeps.artifacts[0].dependencies = ["nope"];
  assert.throws(() => validateManifest(badDeps, "demo", dir), /unknown dependency nope/);
  const missingSource = baseManifest({
    assemblies: [
      {
        id: "demo.atlas",
        name: "demo",
        owner: "test",
        deliveryClass: "boot-critical",
        dependencies: [],
        runtime: { image: "demo/atlas.png", meta: "demo/atlas.json" },
        kind: "cell-atlas",
        frameW: 32,
        frameH: 46,
        cols: 16,
        groups: ["heads"],
        sources: [{ artifact: "nope.artifact" }],
      },
    ],
  });
  assert.throws(
    () => validateManifest(missingSource, "demo", dir),
    /source artifact nope\.artifact not found/
  );
});

test("gate overrides cannot disable alpha or widen the 256-colour cap (PIPE-2)", () => {
  const dir = tmpDir();
  writeRgbaPng(path.join(dir, "master@2x.png"), 2, 2, new Array(4).fill([247, 239, 223, 255]));
  for (const gate of [
    { maxColors: 999, hardAlpha: true },
    { maxColors: 0, hardAlpha: true },
    { maxColors: 256, hardAlpha: false },
    { maxColors: 256, hardAlpha: true, unknownKey: 1 },
  ]) {
    const m = baseManifest();
    m.artifacts[0].gate = gate;
    assert.throws(() => validateManifest(m, "demo", dir), /gate|maxColors|hardAlpha|unknown/);
  }
  const asmGate = baseManifest({
    assemblies: [
      {
        id: "demo.atlas",
        name: "demo",
        owner: "test",
        deliveryClass: "boot-critical",
        dependencies: [],
        runtime: { image: "demo/atlas.png", meta: "demo/atlas.json" },
        kind: "cell-atlas",
        frameW: 32,
        frameH: 46,
        cols: 16,
        groups: ["heads"],
        sources: [{ artifact: "demo.tile" }],
        gate: { maxColors: 999, hardAlpha: true },
      },
    ],
  });
  assert.throws(() => validateManifest(asmGate, "demo", dir), /maxColors gate/);
});

test("family merge fails loudly on a corrupt existing delivery manifest (PIPE-6)", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "manifest.json"), "{not json");
  const incoming = { schema: "voffice-delivery-manifest/1", artifacts: [], byClass: {} };
  assert.throws(() => mergeFamilyManifest(incoming, dir), /corrupt/);
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ schema: "other", artifacts: [] })
  );
  assert.throws(() => mergeFamilyManifest(incoming, dir), /schema/);
});

test("recolor map fails fast on key/ramp length mismatch (PIPE-6)", () => {
  const custom = JSON.parse(
    fs.readFileSync(path.join(ROOT, "art/hero/customization.json"), "utf8")
  );
  const group = Object.values(custom.groups)[0];
  assert.ok(group.palettes[0].ramp.length > 1);
  group.palettes[0].ramp = group.palettes[0].ramp.slice(0, 1);
  assert.throws(() => recolorMapFor({ hair: group.palettes[0].id }, custom), /ramp entries/);
});

test("alpha coverage vote enforces hard alpha and palette voting is deterministic", () => {
  const dir = tmpDir();
  const manifest = baseManifest();
  const paper = [247, 239, 223, 255];
  const brass = [201, 151, 62, 255];
  const transparent = [0, 0, 0, 0];
  const pixels = new Array(16).fill(transparent);
  const setBlock = (tx, ty, block) => {
    const coords = [
      [tx * 2, ty * 2],
      [tx * 2 + 1, ty * 2],
      [tx * 2, ty * 2 + 1],
      [tx * 2 + 1, ty * 2 + 1],
    ];
    for (let i = 0; i < 4; i++) {
      const [x, y] = coords[i];
      pixels[y * 4 + x] = block[i];
    }
  };
  setBlock(0, 0, [paper, paper, transparent, transparent]);
  setBlock(1, 0, [paper, paper, brass, transparent]);
  setBlock(0, 1, [transparent, transparent, transparent, transparent]);
  setBlock(1, 1, [brass, brass, transparent, transparent]);
  writeRgbaPng(path.join(dir, "master@2x.png"), 4, 4, pixels);
  const r1 = bakeArtifact({ art: manifest.artifacts[0], manifest, dir, family: "demo" });
  const r2 = bakeArtifact({ art: manifest.artifacts[0], manifest, dir, family: "demo" });
  assert.ok(r1.pngBytes.equals(r2.pngBytes));
  const decoded = __internals.decodePng(r1.pngBytes);
  const px = (x, y) => [...decoded.data.slice((y * 2 + x) * 4, (y * 2 + x) * 4 + 4)];
  assert.deepEqual(px(0, 0), paper);
  assert.deepEqual(px(1, 0), paper);
  assert.deepEqual(px(0, 1), [0, 0, 0, 0]);
  assert.deepEqual(px(1, 1), brass);
  assert.equal(r1.stats.partial, 0);
});

test("outline finalisation adds a one-pixel outside outline without cascading", () => {
  const tokens = new Array(25).fill(null);
  tokens[2 * 5 + 2] = "a";
  const res = __internals.applyOutsideOutline(tokens, 5, 5, { kind: "image" }, "ink");
  assert.equal(res.added, 4);
  assert.equal(res.tokens[2 * 5 + 2], "a");
  for (const idx of [1 * 5 + 2, 2 * 5 + 1, 2 * 5 + 3, 3 * 5 + 2])
    assert.equal(res.tokens[idx], "ink");
  assert.equal(res.tokens[1 * 5 + 1], null);
  assert.equal(res.tokens[3 * 5 + 3], null);
});

test("empty character sheet frames fail the frame-completeness gate", () => {
  const dir = tmpDir();
  const manifest = baseManifest();
  const art = {
    ...manifest.artifacts[0],
    output: { kind: "sheet", frameW: 2, frameH: 2, cols: 2, frameCount: 4 },
    runtime: { image: "demo/sheet.png", meta: "demo/sheet.json" },
  };
  manifest.supersample = 1;
  manifest.artifacts = [art];
  const px = new Array(16).fill([0, 0, 0, 0]);
  px[0] = [247, 239, 223, 255];
  writeRgbaPng(path.join(dir, "master@2x.png"), 4, 4, px);
  art.layers[0].file = "master@2x.png";
  assert.throws(() => bakeArtifact({ art, manifest, dir, family: "demo" }), /empty frames 1,2,3/);
});
