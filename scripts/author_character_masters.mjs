#!/usr/bin/env node
// Deterministic 4x layered HD Character master authorer (art/masters/character/).
//
// Generates all 317 build-only 4x layered component master sheets (base + tonal
// detail), `art/masters/character/manifest.json`, and the compile-time client
// catalog module from the canonical codixel pixel-art definitions in
// `art/hero/hero_lib.js` + `art/hero/customization.json`:
//   - 153 gender-aware heads (masc 9x9 + fem 8x9)
//   - 56 gender-aware tops (28 styles; Kimono and Qipao feminine-only)
//   - 40 gender-aware bottoms (20 styles per gender)
//   - 32 gender-aware shoes (16 styles per gender)
//   - 36 accessory overlays (15 glasses + 21 hats)
//   × 40 local frames per layer set (S/N/E/W stand+8 walk, sitS, sitN, sitE, sitW)
//   = 12,680 cells packed into `character.atlas`.
//
// CLI:
//   node scripts/author_character_masters.mjs --write
//   node scripts/author_character_masters.mjs --check

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { encodePngBatch } from "./lib/png.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const MASTERS_DIR = path.join(ROOT, "art/masters/character");
const COMPONENTS_DIR = path.join(MASTERS_DIR, "components");
const MANIFEST_PATH = path.join(MASTERS_DIR, "manifest.json");
const CUSTOM_PATH = path.join(ROOT, "art/hero/customization.json");
const CATALOG_GENERATED_PATH = path.join(ROOT, "client/src/map/character/catalog.generated.ts");

const SUPERSAMPLE = 4;
const COLS = 16;
const LOCAL_FRAMES = 40;

const L = require(path.join(ROOT, "art/hero/hero_lib.js"));
const CUSTOM_RAW = fs.readFileSync(CUSTOM_PATH);
const CUSTOM = JSON.parse(CUSTOM_RAW.toString("utf8"));
const CATALOG_SHA256 = crypto.createHash("sha256").update(CUSTOM_RAW).digest("hex");

const rgbOf = (c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255];
const BASE_PALETTE_TOKENS = {};
const PACKED_TO_TOKEN = new Map();
for (const [name, packed] of Object.entries(L.PAL)) {
  BASE_PALETTE_TOKENS[name] = rgbOf(packed);
  PACKED_TO_TOKEN.set(packed >>> 0, name);
}

// Semantic base/detail token split: every opaque pixel lives on `base` (using
// its ramp's mid-tone on tonal highlights/shadows) while highlights, glints,
// seams, blush and accents live on `detail` so base + detail reproduces the
// authored 1x pixel grid identically through `bake_art.mjs`.
const DETAIL_TO_BASE = {
  hDeep: "hMid",
  hDark: "hMid",
  hLit: "hMid",
  hHi: "hMid",
  hGlint: "hMid",
  skShade: "skin",
  skShade2: "skin",
  skinLit: "skin",
  skinHi: "skin",
  blush: "skin",
  irisHi: "iris",
  glint: "iris",
  hoodDark: "hood",
  hoodLit: "hood",
  hoodHi: "hood",
  cord: "hood",
  jeansDark: "jeans",
  jeansLit: "jeans",
  jeansHi: "jeans",
  shoeDark: "shoe",
  shoeLit: "shoe",
  soleShade: "sole",
  tealHi: "teal",
  glassLit: "glass",
  glassHi: "glass",
  lensHi: "lens",
  hatDark: "hat",
  hatLit: "hat",
  hatHi: "hat",
  hatTrim: "hat",
};

const styleAllowedForGender = (def, genderId) =>
  !def || !def.genders || def.genders.includes(genderId);

function buildFrameLayout() {
  const layout = {};
  let cursor = 0;
  for (const dir of ["S", "N", "E"]) {
    const stand = cursor++;
    const walk = [];
    for (let f = 0; f < 8; f++) walk.push(cursor++);
    layout[dir] = { stand, walk };
  }
  layout.W = { stand: cursor++, walk: Array.from({ length: 8 }, () => cursor++) };
  layout.sitS = cursor++;
  layout.sitN = cursor++;
  layout.sitE = cursor++;
  layout.sitW = cursor++;
  if (cursor !== LOCAL_FRAMES) throw new Error(`expected ${LOCAL_FRAMES} local frames, got ${cursor}`);
  return layout;
}

function renderComponentMasters(frames) {
  const fw = L.CW;
  const fh = L.CH;
  const rows = Math.ceil(frames.length / COLS);
  const outW = fw * COLS * SUPERSAMPLE;
  const outH = fh * rows * SUPERSAMPLE;
  const baseRgba = new Uint8Array(outW * outH * 4);
  const detailRgba = new Uint8Array(outW * outH * 4);

  const stamp4x = (dst, lx, ly, rgb) => {
    const x0 = lx * SUPERSAMPLE;
    const y0 = ly * SUPERSAMPLE;
    for (let sy = 0; sy < SUPERSAMPLE; sy++) {
      const rowOff = ((y0 + sy) * outW + x0) * 4;
      for (let sx = 0; sx < SUPERSAMPLE; sx++) {
        const i = rowOff + sx * 4;
        dst[i] = rgb[0];
        dst[i + 1] = rgb[1];
        dst[i + 2] = rgb[2];
        dst[i + 3] = 255;
      }
    }
  };

  for (let fi = 0; fi < frames.length; fi++) {
    const buf = frames[fi];
    const cx0 = (fi % COLS) * fw;
    const cy0 = Math.floor(fi / COLS) * fh;
    for (let y = 0; y < fh; y++) {
      for (let x = 0; x < fw; x++) {
        const px = buf.px[y * fw + x] >>> 0;
        if ((px >>> 24) === 0) continue;
        const tok = PACKED_TO_TOKEN.get(px);
        if (!tok) {
          throw new Error(`unmapped pixel colour 0x${px.toString(16)} at frame ${fi} (${x},${y})`);
        }
        const lx = cx0 + x;
        const ly = cy0 + y;
        const detailBase = DETAIL_TO_BASE[tok];
        if (detailBase) {
          stamp4x(baseRgba, lx, ly, BASE_PALETTE_TOKENS[detailBase]);
          stamp4x(detailRgba, lx, ly, BASE_PALETTE_TOKENS[tok]);
        } else {
          stamp4x(baseRgba, lx, ly, BASE_PALETTE_TOKENS[tok]);
        }
      }
    }
  }

  return {
    width: outW,
    height: outH,
    baseRgba,
    detailRgba,
  };
}

function buildAllComponents() {
  const specs = [];
  const genderName = (id) => (id === "fem" ? "Feminine" : "Masculine");

  // 1. Heads (44)
  for (const g of CUSTOM.genders) {
    for (const h of g.hairStyles) {
      for (let e = 0; e < CUSTOM.eyeStyles.length; e++) {
        const hairName = CUSTOM.hairStyles[h].name;
        const eyeName = CUSTOM.eyeStyles[e].name;
        specs.push({
          id: `character.head.${g.id}.h${h}.e${e}`,
          name: `Character head layer set — ${hairName} / ${eyeName} (${genderName(g.id)})`,
          group: "heads",
          relDir: "components/heads",
          fileStem: `head_${g.id}_${h}_${e}`,
          requireNonEmptyFrames: true,
          meta: { group: "heads", gender: g.id, hair: h, eyes: e },
          sourceData: { gender: g.id, hair: h, eyes: e },
          makeCell: (li) => L.headCell(h, e, li, g.id),
        });
      }
    }
  }

  // 2. Tops (13: 6 masc + 7 fem)
  for (const g of CUSTOM.genders) {
    for (let st = 0; st < CUSTOM.topStyles.length; st++) {
      const def = CUSTOM.topStyles[st];
      if (!styleAllowedForGender(def, g.id)) continue;
      specs.push({
        id: `character.top.${g.id}.${def.id}`,
        name: `Character top layer set — ${def.name} (${genderName(g.id)})`,
        group: "tops",
        relDir: "components/tops",
        fileStem: `top_${g.id}_${st}_${def.id}`,
        requireNonEmptyFrames: true,
        meta: { group: "tops", gender: g.id, style: st, id: def.id, name: def.name },
        sourceData: { gender: g.id, style: st, id: def.id, name: def.name },
        makeCell: (li) => L.topCell(st, li, g.id),
      });
    }
  }

  // 3. Bottoms (8: 4 masc + 4 fem)
  for (const g of CUSTOM.genders) {
    for (let st = 0; st < CUSTOM.bottomStyles.length; st++) {
      const def = CUSTOM.bottomStyles[st];
      specs.push({
        id: `character.bottom.${g.id}.${def.id}`,
        name: `Character bottom layer set — ${def.name} (${genderName(g.id)})`,
        group: "bottoms",
        relDir: "components/bottoms",
        fileStem: `bottom_${g.id}_${st}_${def.id}`,
        requireNonEmptyFrames: true,
        meta: { group: "bottoms", gender: g.id, style: st, id: def.id, name: def.name },
        sourceData: { gender: g.id, style: st, id: def.id, name: def.name },
        makeCell: (li) => L.bottomCell(st, li, g.id),
      });
    }
  }

  // 4. Shoes (8: 4 masc + 4 fem)
  for (const g of CUSTOM.genders) {
    for (let st = 0; st < CUSTOM.shoeStyles.length; st++) {
      const def = CUSTOM.shoeStyles[st];
      specs.push({
        id: `character.shoe.${g.id}.${def.id}`,
        name: `Character shoe layer set — ${def.name} (${genderName(g.id)})`,
        group: "shoes",
        relDir: "components/shoes",
        fileStem: `shoe_${g.id}_${st}_${def.id}`,
        // sitN (frame 37) intentionally occludes feet behind the seat and hips.
        requireNonEmptyFrames: false,
        meta: { group: "shoes", gender: g.id, style: st, id: def.id, name: def.name },
        sourceData: { gender: g.id, style: st, id: def.id, name: def.name },
        makeCell: (li) => L.shoeCell(st, li, g.id),
      });
    }
  }

  // 5. Accessories (7: 3 glasses + 4 hats)
  for (const [kind, styles] of [
    ["glasses", CUSTOM.glassesStyles],
    ["hat", CUSTOM.hatStyles],
  ]) {
    for (let st = 1; st < styles.length; st++) {
      const def = styles[st];
      specs.push({
        id: `character.${kind}.${def.id}`,
        name: `Character ${kind} overlay layer set — ${def.name}`,
        group: "accessories",
        relDir: "components/accessories",
        fileStem: `${kind}_${st}_${def.id}`,
        requireNonEmptyFrames: false,
        meta: { group: "accessories", kind, style: st, name: def.name },
        sourceData: { kind, style: st, name: def.name },
        makeCell: (li) => L.accessoryCell(kind, st, li),
      });
    }
  }

  return specs;
}

function renderGeneratedCatalog(framesLayout) {
  const catalogEntries = Object.entries(CUSTOM)
    .map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},`)
    .join("\n");
  return Buffer.from(
    `/* Generated by scripts/author_character_masters.mjs from art/hero/customization.json. Do not edit by hand. */\n` +
      `import type { CharacterCatalog, CharacterFrames } from "./catalog";\n\n` +
      `export const GENERATED_CHARACTER_CATALOG_SHA256 = ${JSON.stringify(CATALOG_SHA256)};\n\n` +
      `export const GENERATED_CHARACTER_CATALOG: CharacterCatalog = {\n${catalogEntries}\n};\n\n` +
      `export const GENERATED_CHARACTER_FRAMES: CharacterFrames = ${JSON.stringify(framesLayout)};\n`,
    "utf8"
  );
}

export function generateCharacterMasters() {
  const specs = buildAllComponents();
  const framesLayout = buildFrameLayout();
  const catalogGeneratedBytes = renderGeneratedCatalog(framesLayout);
  const artifacts = [];
  const sources = [];
  const layerRoles = [];
  const files = new Map(); // relative to MASTERS_DIR -> Buffer
  const counts = { heads: 0, tops: 0, bottoms: 0, shoes: 0, accessories: 0 };

  const ENCODE_CHUNK_SPECS = 8;
  for (let start = 0; start < specs.length; start += ENCODE_CHUNK_SPECS) {
    const chunkSpecs = specs.slice(start, start + ENCODE_CHUNK_SPECS);
    const encodeItems = [];
    const relPaths = [];
    for (const spec of chunkSpecs) {
      const frames = [];
      for (let li = 0; li < LOCAL_FRAMES; li++) frames.push(spec.makeCell(li));
      const { width, height, baseRgba, detailRgba } = renderComponentMasters(frames);
      const baseRel = `${spec.relDir}/${spec.fileStem}_base@4x.png`;
      const detailRel = `${spec.relDir}/${spec.fileStem}_detail@4x.png`;
      encodeItems.push({ width, height, rgba: baseRgba }, { width, height, rgba: detailRgba });
      relPaths.push(baseRel, detailRel);
      counts[spec.group]++;

      artifacts.push({
        id: spec.id,
        name: spec.name,
        owner: "Character atlas assembly — build-only component layer set",
        buildOnly: true,
        dependencies: [],
        output: {
          kind: "sheet",
          frameW: L.CW,
          frameH: L.CH,
          cols: COLS,
          frameCount: LOCAL_FRAMES,
        },
        layers: [
          {
            id: "base",
            file: baseRel,
            paletteGroup: "character-base",
            role: "structural-base",
          },
          {
            id: "detail",
            file: detailRel,
            paletteGroup: "character-base",
            role: "tonal-detail",
          },
        ],
        outline: { mode: "none" },
        gate: {
          maxColors: 256,
          hardAlpha: true,
          requireNonEmptyFrames: spec.requireNonEmptyFrames,
        },
        metadata: spec.meta,
      });
      sources.push({
        artifact: spec.id,
        group: spec.group,
        data: spec.sourceData,
      });
      layerRoles.push({
        artifact: spec.id,
        group: spec.group,
        layers: ["base", "detail"],
      });
    }
    const encoded = encodePngBatch(encodeItems);
    for (let i = 0; i < relPaths.length; i++) files.set(relPaths[i], encoded[i]);
  }

  const totalFrames = specs.length * LOCAL_FRAMES;
  const manifest = {
    schema: "voffice-art-manifest/1",
    family: "character",
    description:
      `Full HD Character master family: every canonical gender-aware head/top/bottom/shoe and accessory ` +
      `layer set authored as 4x layered RGBA masters (base + tonal detail), deterministically assembled ` +
      `into the canonical ${totalFrames.toLocaleString("en-US")}-frame atlas (${LOCAL_FRAMES} local frames per layer set).`,
    supersample: SUPERSAMPLE,
    bake: {
      sampler: "palette-vote",
      coverageThreshold: 0.5,
      maxColorDistance: 24,
    },
    paletteGroups: {
      "character-base": {
        description:
          "Canonical 49-token Character base palette; runtime recolouring maps tokens through customization.json groups.",
        tokens: BASE_PALETTE_TOKENS,
      },
    },
    artifacts,
    assemblies: [
      {
        id: "character.atlas",
        name: `Character canonical layered atlas (${totalFrames.toLocaleString("en-US")} cells, ${LOCAL_FRAMES} local frames per layer set)`,
        owner:
          "Client layered Character compositor + customizer; runtime compositor owns layer ordering, union ink outline, accessory overlays and palette recolouring.",
        deliveryClass: "boot-critical",
        dependencies: [],
        runtime: {
          image: "character/character_sheet.png",
          meta: "character/character_sheet.json",
        },
        kind: "cell-atlas",
        frameW: L.CW,
        frameH: L.CH,
        cols: COLS,
        frameCount: totalFrames,
        groups: ["heads", "tops", "bottoms", "shoes", "accessories"],
        gate: {
          maxColors: 256,
          hardAlpha: true,
          requireNonEmptyFrames: true,
        },
        sources,
        metadata: {
          component: "full-character-atlas",
          frames: framesLayout,
          standAnchorRow: 41,
          sitContactRow: L.SIT_CONTACT_ROW,
          catalogSource: "art/hero/customization.json",
          catalogSha256: CATALOG_SHA256,
          customization: CUSTOM,
          componentCounts: {
            ...counts,
            layerSets: specs.length,
            frameCount: totalFrames,
          },
          compositionRules: {
            structuralOrder: ["bottom", "shoe", "top", "head"],
            skirtOverShoes: true,
            bootsOverCuffs: true,
            unionInkOutline: "runtime",
            overlays: ["glasses", "hat"],
            genderRestrictedTops: { kimono: ["fem"], qipao: ["fem"] },
            genderAwareLayers: ["heads", "tops", "bottoms", "shoes"],
            hairAvailabilityFromCatalog: true,
          },
          layerRoles,
        },
      },
    ],
  };

  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 1)}\n`, "utf8");
  return {
    manifest,
    manifestBytes,
    catalogGeneratedBytes,
    files,
    counts,
    layerSets: specs.length,
    totalFrames,
  };
}

function listExistingComponentFiles() {
  const existing = [];
  if (!fs.existsSync(COMPONENTS_DIR)) return existing;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".png")) existing.push(path.relative(MASTERS_DIR, full));
    }
  };
  walk(COMPONENTS_DIR);
  return existing.sort();
}

function main(argv) {
  const write = argv.includes("--write");
  const check = argv.includes("--check") || !write;
  const gen = generateCharacterMasters();

  if (write) {
    // Clean stale PNGs no longer in manifest (e.g. old non-gendered tops/bottoms/shoes)
    const expected = new Set(gen.files.keys());
    let removed = 0;
    for (const rel of listExistingComponentFiles()) {
      if (!expected.has(rel)) {
        fs.unlinkSync(path.join(MASTERS_DIR, rel));
        removed++;
      }
    }
    for (const [rel, bytes] of gen.files.entries()) {
      const full = path.join(MASTERS_DIR, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes);
    }
    fs.writeFileSync(MANIFEST_PATH, gen.manifestBytes);
    fs.mkdirSync(path.dirname(CATALOG_GENERATED_PATH), { recursive: true });
    fs.writeFileSync(CATALOG_GENERATED_PATH, gen.catalogGeneratedBytes);
    console.log(
      `author_character_masters wrote ${gen.files.size} 4x PNGs (${gen.layerSets} layer sets, ${gen.totalFrames} frames) + manifest.json + catalog.generated.ts` +
        (removed ? ` (removed ${removed} stale files)` : "")
    );
    return 0;
  }

  if (check) {
    const diffs = [];
    if (!fs.existsSync(MANIFEST_PATH) || !fs.readFileSync(MANIFEST_PATH).equals(gen.manifestBytes)) {
      diffs.push("manifest.json drifted");
    }
    if (
      !fs.existsSync(CATALOG_GENERATED_PATH) ||
      !fs.readFileSync(CATALOG_GENERATED_PATH).equals(gen.catalogGeneratedBytes)
    ) {
      diffs.push("catalog.generated.ts drifted");
    }
    const existing = listExistingComponentFiles();
    const expected = [...gen.files.keys()].sort();
    for (const rel of existing) {
      if (!gen.files.has(rel)) diffs.push(`unexpected component file ${rel}`);
    }
    for (const rel of expected) {
      const full = path.join(MASTERS_DIR, rel);
      if (!fs.existsSync(full)) diffs.push(`missing ${rel}`);
      else if (!fs.readFileSync(full).equals(gen.files.get(rel))) diffs.push(`bytes drifted: ${rel}`);
    }
    if (diffs.length) {
      console.error(`author_character_masters check FAILED (${diffs.length}):\n  - ${diffs.slice(0, 12).join("\n  - ")}`);
      return 1;
    }
    console.log(
      `author_character_masters check OK: ${gen.files.size} 4x PNGs (${gen.layerSets} layer sets, ${gen.totalFrames} frames) + manifest.json + catalog.generated.ts`
    );
    return 0;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
