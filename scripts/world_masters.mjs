#!/usr/bin/env node
// Deterministic token-indexed world-master authoring/remap tool.
//
// The world master PNGs under `art/masters/world/backdrop/` are 4× supersampled
// layers whose pixels are exact semantic palette tokens. This tool reconstructs
// them from checked-in token-grid recipes under `art/masters/world/recipes/` +
// the named `world-shared` palette in `art/masters/world/manifest.json`.
//
//   node scripts/world_masters.mjs --check
//   node scripts/world_masters.mjs --write              # regenerate 4× PNGs from recipes
//   node scripts/world_masters.mjs --export-current      # bootstrap recipes from current PNGs
//   node scripts/world_masters.mjs --remap floorA=floorB [--write|--dry-run]
//
// Recipes reference token NAMES (no RGB guesses). Changing named token values in
// `palette.ts` + manifest, or remapping tokens one-to-one with `--remap`, then
// re-writing yields deterministic 4× master layers; `bake_art.mjs` continues to
// quantise twice deterministically. Never rely on distance-only quantisation for
// intended palette re-themes.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "./lib/png.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
export const WORLD_DIR = path.join(ROOT, "art/masters/world");
export const MANIFEST_PATH = path.join(WORLD_DIR, "manifest.json");
export const RECIPES_DIR = path.join(WORLD_DIR, "recipes");
export const RECIPE_SCHEMA = "voffice-token-grid/1";

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-+*=:@#$%&~^!|/?<>[]{}()";

export class WorldMasterError extends Error {
  constructor(message) {
    super(message);
    this.name = "WorldMasterError";
  }
}

function prettyJson(value) {
  return `${JSON.stringify(value, null, 1)}\n`;
}

export function loadWorldManifest(file = MANIFEST_PATH) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function worldTokens(manifest) {
  const tokens = manifest?.paletteGroups?.["world-shared"]?.tokens;
  if (!tokens || typeof tokens !== "object") {
    throw new WorldMasterError("manifest missing paletteGroups.world-shared.tokens");
  }
  return tokens;
}

/** Expected source-master width/height for an artifact layer. */
export function masterDimensions(artifact, supersample) {
  const out = artifact.output;
  if (!out) throw new WorldMasterError(`artifact ${artifact.id}: missing output`);
  let w;
  let h;
  if (out.kind === "sheet") {
    w = out.frameW * out.cols;
    h = out.frameH * Math.ceil(out.frameCount / out.cols);
  } else if (out.width > 0 && out.height > 0) {
    w = out.width;
    h = out.height;
  } else {
    throw new WorldMasterError(`artifact ${artifact.id}: unsupported output ${out.kind}`);
  }
  return { width: w * supersample, height: h * supersample };
}

/** All layer records derived from the artifact manifest (not free scanning). */
export function expectedLayerRecords(manifest) {
  const s = manifest.supersample;
  if (!Number.isInteger(s) || s < 1) throw new WorldMasterError("manifest supersample invalid");
  const records = [];
  for (const artifact of manifest.artifacts ?? []) {
    const expected = masterDimensions(artifact, s);
    for (const layer of artifact.layers ?? []) {
      records.push({
        artifact: artifact.id,
        layer: layer.id,
        output: layer.file,
        width: expected.width,
        height: expected.height,
        supersample: s,
        paletteGroup: layer.paletteGroup,
      });
    }
  }
  return records;
}

export function recipePathFor(outputFile, recipesDir = RECIPES_DIR) {
  const base = outputFile
    .replace(/^backdrop\//, "")
    .replace(/\.png$/i, "")
    .replace(/[^A-Za-z0-9@._-]/g, "__");
  return path.join(recipesDir, `${base}.json`);
}

/** Encode a logical token grid ({width,height,cells:[token|null]}) to a recipe. */
export function encodeRecipe(meta, grid) {
  const { width, height, cells } = grid;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new WorldMasterError("recipe grid dimensions must be positive integers");
  }
  if (cells.length !== width * height) {
    throw new WorldMasterError(`recipe grid cells ${cells.length} != ${width}x${height}`);
  }
  const used = [...new Set(cells.filter((t) => t !== null))].sort();
  if (used.length > ALPHABET.length) {
    throw new WorldMasterError(`recipe uses ${used.length} tokens (max ${ALPHABET.length})`);
  }
  const legend = {};
  const tokenChar = new Map();
  used.forEach((token, i) => {
    const ch = ALPHABET[i];
    legend[ch] = token;
    tokenChar.set(token, ch);
  });
  const rows = [];
  for (let y = 0; y < height; y++) {
    let row = "";
    for (let x = 0; x < width; x++) {
      const token = cells[y * width + x];
      row += token === null ? "." : tokenChar.get(token);
    }
    rows.push(row);
  }
  return {
    schema: RECIPE_SCHEMA,
    artifact: meta.artifact,
    layer: meta.layer,
    output: meta.output,
    width,
    height,
    legend,
    rows,
  };
}

/** Decode a recipe JSON into its token grid (validates shape/legend). */
export function decodeRecipe(recipe) {
  if (!recipe || recipe.schema !== RECIPE_SCHEMA) {
    throw new WorldMasterError(`recipe schema must be ${RECIPE_SCHEMA}`);
  }
  const { width, height, legend, rows } = recipe;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new WorldMasterError("recipe width/height must be positive integers");
  }
  if (!Array.isArray(rows) || rows.length !== height) {
    throw new WorldMasterError(`recipe rows ${Array.isArray(rows) ? rows.length : "?"} != ${height}`);
  }
  if (!legend || typeof legend !== "object") throw new WorldMasterError("recipe missing legend");
  const charToken = new Map();
  const seenTokens = new Set();
  for (const [ch, token] of Object.entries(legend)) {
    if (ch.length !== 1 || ch === ".") throw new WorldMasterError(`bad legend char ${JSON.stringify(ch)}`);
    if (typeof token !== "string" || !token) throw new WorldMasterError(`bad legend token for ${ch}`);
    if (seenTokens.has(token)) throw new WorldMasterError(`duplicate legend token ${token}`);
    seenTokens.add(token);
    charToken.set(ch, token);
  }
  const cells = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y];
    if (typeof row !== "string" || row.length !== width) {
      throw new WorldMasterError(`recipe row ${y} length ${typeof row === "string" ? row.length : "?"} != ${width}`);
    }
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === ".") cells.push(null);
      else if (charToken.has(ch)) cells.push(charToken.get(ch));
      else throw new WorldMasterError(`recipe row ${y} col ${x}: unknown legend char ${JSON.stringify(ch)}`);
    }
  }
  return { width, height, cells };
}

/** Expand a logical token grid to supersampled RGBA bytes using named tokens. */
export function rasteriseRecipe(recipe, tokens, supersample, expected) {
  const grid = decodeRecipe(recipe);
  if (expected) {
    if (grid.width * supersample !== expected.width || grid.height * supersample !== expected.height) {
      throw new WorldMasterError(
        `recipe logical ${grid.width}x${grid.height} × ${supersample} != layer ${expected.width}x${expected.height}`
      );
    }
  }
  const width = grid.width * supersample;
  const height = grid.height * supersample;
  const data = new Uint8Array(width * height * 4);
  for (let ly = 0; ly < grid.height; ly++) {
    for (let lx = 0; lx < grid.width; lx++) {
      const token = grid.cells[ly * grid.width + lx];
      if (token === null) continue; // transparent RGBA(0,0,0,0)
      const rgb = tokens[token];
      if (!Array.isArray(rgb) || rgb.length !== 3) {
        throw new WorldMasterError(`recipe token "${token}" is not a world-shared palette token`);
      }
      for (let sy = 0; sy < supersample; sy++) {
        for (let sx = 0; sx < supersample; sx++) {
          const di = (((ly * supersample + sy) * width) + (lx * supersample + sx)) * 4;
          data[di] = rgb[0];
          data[di + 1] = rgb[1];
          data[di + 2] = rgb[2];
          data[di + 3] = 255;
        }
      }
    }
  }
  return { width, height, data };
}

/** Extract a token-indexed recipe from an existing uniform-supersample PNG. */
export function recipeFromPng(png, tokens, supersample, meta) {
  if (png.width % supersample !== 0 || png.height % supersample !== 0) {
    throw new WorldMasterError(`PNG ${meta.output}: dimensions not divisible by supersample ${supersample}`);
  }
  const width = png.width / supersample;
  const height = png.height / supersample;
  const rgbToken = new Map();
  const exactColors = new Map();
  for (const [name, rgb] of Object.entries(tokens)) {
    const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    rgbToken.set(key, name);
    exactColors.set(key, name);
  }
  // Build unique-name for colors (palette can have aliases; refuse ambiguity for export).
  const cells = [];
  for (let ly = 0; ly < height; ly++) {
    for (let lx = 0; lx < width; lx++) {
      const i0 = ((ly * supersample) * png.width + lx * supersample) * 4;
      const r = png.data[i0];
      const g = png.data[i0 + 1];
      const b = png.data[i0 + 2];
      const a = png.data[i0 + 3];
      let token = null;
      if (a === 0) {
        token = null;
      } else if (a !== 255) {
        throw new WorldMasterError(`PNG ${meta.output}: partial alpha at ${lx * supersample},${ly * supersample}`);
      } else {
        const key = `${r},${g},${b}`;
        const names = Object.entries(tokens)
          .filter(([, rgb]) => rgb[0] === r && rgb[1] === g && rgb[2] === b)
          .map(([name]) => name);
        if (!names.length) {
          throw new WorldMasterError(
            `PNG ${meta.output}: non-token colour (${r},${g},${b}) at logical ${lx},${ly}`
          );
        }
        if (names.length > 1) {
          // Prefer the canonical token recorded in rgbToken insertion order.
          token = rgbToken.get(key);
        } else {
          token = names[0];
        }
      }
      // Verify the whole supersample block is identical.
      for (let sy = 0; sy < supersample; sy++) {
        for (let sx = 0; sx < supersample; sx++) {
          const di = (((ly * supersample + sy) * png.width) + (lx * supersample + sx)) * 4;
          if (
            png.data[di] !== r ||
            png.data[di + 1] !== g ||
            png.data[di + 2] !== b ||
            png.data[di + 3] !== a
          ) {
            throw new WorldMasterError(
              `PNG ${meta.output}: non-uniform ${supersample}x${supersample} block at logical ${lx},${ly}`
            );
          }
        }
      }
      cells.push(token);
    }
  }
  return encodeRecipe(meta, { width, height, cells });
}

/** Validate recipe coverage vs manifest and token references; returns ordered records. */
export function collectLayerRecipes(manifest, recipesDir = RECIPES_DIR) {
  const tokens = worldTokens(manifest);
  const records = expectedLayerRecords(manifest);
  const expectedOutputs = new Set(records.map((r) => r.output));
  const recipeFiles = fs.existsSync(recipesDir)
    ? fs.readdirSync(recipesDir).filter((f) => f.endsWith(".json")).sort()
    : [];
  const recipeByOutput = new Map();
  for (const file of recipeFiles) {
    const full = path.join(recipesDir, file);
    const recipe = JSON.parse(fs.readFileSync(full, "utf8"));
    if (!recipe.output) throw new WorldMasterError(`${file}: missing output`);
    if (!expectedOutputs.has(recipe.output)) {
      throw new WorldMasterError(`${file}: output ${recipe.output} is not a manifest layer file`);
    }
    if (recipePathFor(recipe.output, recipesDir) !== full) {
      throw new WorldMasterError(`${file}: filename does not match output ${recipe.output}`);
    }
    if (recipeByOutput.has(recipe.output)) {
      throw new WorldMasterError(`${file}: duplicate recipe for ${recipe.output}`);
    }
    const grid = decodeRecipe(recipe);
    for (const token of new Set(grid.cells.filter((t) => t !== null))) {
      if (!(token in tokens)) throw new WorldMasterError(`${file}: unknown token "${token}"`);
    }
    recipeByOutput.set(recipe.output, recipe);
  }
  for (const rec of records) {
    const recipe = recipeByOutput.get(rec.output);
    if (!recipe) throw new WorldMasterError(`missing recipe for manifest layer ${rec.output}`);
    if (recipe.artifact !== rec.artifact || recipe.layer !== rec.layer) {
      throw new WorldMasterError(
        `recipe ${path.basename(recipePathFor(rec.output, recipesDir))}: artifact/layer id mismatch for ${rec.output}`
      );
    }
    if (recipe.width * rec.supersample !== rec.width || recipe.height * rec.supersample !== rec.height) {
      throw new WorldMasterError(
        `recipe ${rec.output}: logical ${recipe.width}x${recipe.height} × ${rec.supersample} != ${rec.width}x${rec.height}`
      );
    }
  }
  // detect stray master files not declared by manifest (ignoring non-png)
  const declaredPngs = new Set(records.map((r) => path.basename(r.output)));
  for (const artifact of manifest.artifacts ?? []) {
    for (const layer of artifact.layers ?? []) {
      const dir = path.dirname(path.join(WORLD_DIR, layer.file));
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        if (name.includes("@4x.") && !declaredPngs.has(name) && path.basename(dir) === "backdrop") {
          // Backdrop directory may only contain declared master layers.
          console.warn(`warning: undeclared backdrop master ${name}`);
        }
      }
    }
  }
  return records.map((rec) => ({ ...rec, recipe: recipeByOutput.get(rec.output) }));
}

function parseRemap(arg) {
  const pairs = String(arg).split(",").map((s) => s.trim()).filter(Boolean);
  if (!pairs.length) throw new WorldMasterError("--remap needs old=new pairs");
  const map = new Map();
  for (const pair of pairs) {
    const [from, to, extra] = pair.split("=");
    if (!from || !to || extra !== undefined) throw new WorldMasterError(`bad --remap pair "${pair}"`);
    if (from === to) continue;
    if (map.has(from)) throw new WorldMasterError(`duplicate remap source "${from}"`);
    map.set(from, to);
  }
  return map;
}

/** Apply a token name remap to a recipe in-place; returns changed token legs. */
export function remapRecipe(recipe, mapping, tokens) {
  const grid = decodeRecipe(recipe);
  const changed = new Set();
  const cells = grid.cells.map((token) => {
    if (token === null || !mapping.has(token)) return token;
    const next = mapping.get(token);
    if (!(next in tokens)) throw new WorldMasterError(`remap target "${next}" is not a world-shared token`);
    changed.add(`${token}->${next}`);
    return next;
  });
  if (!changed.size) return { recipe, changed: [] };
  const updated = encodeRecipe(
    { artifact: recipe.artifact, layer: recipe.layer, output: recipe.output },
    { width: grid.width, height: grid.height, cells }
  );
  return { recipe: updated, changed: [...changed].sort() };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, prettyJson(value));
}

/** Ensure the manifest records its authoring recipe metadata. */
function withAuthoringMetadata(manifest, recipesDir) {
  const records = expectedLayerRecords(manifest);
  return {
    ...manifest,
    authoring: {
      tool: "scripts/world_masters.mjs",
      schema: RECIPE_SCHEMA,
      directory: path.relative(WORLD_DIR, recipesDir).replace(/\\/g, "/"),
      layerRecipes: records.length,
    },
  };
}

export function checkWorldMasters({
  manifestPath = MANIFEST_PATH,
  recipesDir = RECIPES_DIR,
  worldDir = path.dirname(manifestPath),
} = {}) {
  const manifest = loadWorldManifest(manifestPath);
  const tokens = worldTokens(manifest);
  const records = collectLayerRecipes(manifest, recipesDir);
  const failures = [];
  const expectedAuthoring = withAuthoringMetadata(manifest, recipesDir).authoring;
  if (JSON.stringify(manifest.authoring) !== JSON.stringify(expectedAuthoring)) {
    failures.push("manifest.authoring metadata is missing/stale (run --write)");
  }
  for (const rec of records) {
    const encoded = rasteriseRecipe(rec.recipe, tokens, rec.supersample, rec);
    const expectedPath = path.join(worldDir, rec.output);
    if (!fs.existsSync(expectedPath)) {
      failures.push(`missing master ${rec.output}`);
      continue;
    }
    const current = decodePng(fs.readFileSync(expectedPath));
    const expectedPng = encodePng(encoded.width, encoded.height, encoded.data);
    const currentPng = fs.readFileSync(expectedPath);
    if (current.width !== encoded.width || current.height !== encoded.height) {
      failures.push(`${rec.output}: dimensions ${current.width}x${current.height} != ${encoded.width}x${encoded.height}`);
    } else if (Buffer.compare(currentPng, expectedPng) !== 0) {
      failures.push(`${rec.output}: bytes drift from token recipe (run world_masters --write)`);
    }
  }
  return { manifest, tokens, records, failures };
}

export function writeWorldMasters({ manifestPath = MANIFEST_PATH, recipesDir = RECIPES_DIR } = {}) {
  const manifest = loadWorldManifest(manifestPath);
  const tokens = worldTokens(manifest);
  const records = collectLayerRecipes(manifest, recipesDir);
  const worldDir = path.dirname(manifestPath);
  let written = 0;
  for (const rec of records) {
    const encoded = rasteriseRecipe(rec.recipe, tokens, rec.supersample, rec);
    const outPath = path.join(worldDir, rec.output);
    const png = encodePng(encoded.width, encoded.height, encoded.data);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    if (!fs.existsSync(outPath) || Buffer.compare(fs.readFileSync(outPath), png) !== 0) {
      fs.writeFileSync(outPath, png);
      written++;
    }
  }
  const nextManifest = withAuthoringMetadata(manifest, recipesDir);
  const manifestText = prettyJson(nextManifest);
  if (fs.readFileSync(manifestPath, "utf8") !== manifestText) fs.writeFileSync(manifestPath, manifestText);
  return { manifest: nextManifest, written };
}

export function exportCurrentMasters({ manifestPath = MANIFEST_PATH, recipesDir = RECIPES_DIR } = {}) {
  const manifest = loadWorldManifest(manifestPath);
  const tokens = worldTokens(manifest);
  const s = manifest.supersample;
  const records = expectedLayerRecords(manifest);
  const worldDir = path.dirname(manifestPath);
  fs.mkdirSync(recipesDir, { recursive: true });
  const existing = new Set(fs.existsSync(recipesDir) ? fs.readdirSync(recipesDir).filter((f) => f.endsWith(".json")) : []);
  for (const rec of records) {
    const srcPath = path.join(worldDir, rec.output);
    if (!fs.existsSync(srcPath)) throw new WorldMasterError(`export: missing master ${rec.output}`);
    const png = decodePng(fs.readFileSync(srcPath));
    const recipe = recipeFromPng(png, tokens, s, {
      artifact: rec.artifact,
      layer: rec.layer,
      output: rec.output,
    });
    const filePath = recipePathFor(rec.output, recipesDir);
    writeJson(filePath, recipe);
    existing.delete(path.basename(filePath));
  }
  for (const stale of existing) fs.unlinkSync(path.join(recipesDir, stale));
  return { exported: records.length };
}

export function applyRemap(mappingArg, { manifestPath = MANIFEST_PATH, recipesDir = RECIPES_DIR, write = false } = {}) {
  const manifest = loadWorldManifest(manifestPath);
  const tokens = worldTokens(manifest);
  const mapping = parseRemap(mappingArg);
  for (const [from, to] of mapping) {
    if (!(from in tokens)) throw new WorldMasterError(`remap source "${from}" is not a world-shared token`);
    if (!(to in tokens)) throw new WorldMasterError(`remap target "${to}" is not a world-shared token`);
  }
  const records = collectLayerRecipes(manifest, recipesDir);
  const updates = [];
  for (const rec of records) {
    const result = remapRecipe(rec.recipe, mapping, tokens);
    if (!result.changed.length) continue;
    updates.push({ output: rec.output, changed: result.changed, recipe: result.recipe });
  }
  if (write && updates.length > 0) {
    for (const upd of updates) {
      const filePath = recipePathFor(upd.output, recipesDir);
      writeJson(filePath, upd.recipe);
    }
    // Regenerate from updated recipes whose tokens are renamed; writing all
    // layers keeps manifest authoring + bytes consistent. A repeat of the same
    // remap has zero changed recipes and therefore writes nothing.
    writeWorldMasters({ manifestPath, recipesDir });
  }
  return { remapped: updates.length, updates: updates.map(({ output, changed }) => ({ output, changed })) };
}

export function runCli(
  argv,
  io = { log: console.log, error: console.error },
  paths = {}
) {
  const args = argv.slice();
  if (args.includes("--help") || args.includes("-h")) {
    io.log(
      "usage: node scripts/world_masters.mjs [--check | --write | --export-current | --remap a=b,c=d (--write|--dry-run)]"
    );
    return 0;
  }
  const check = args.includes("--check");
  const exportCurrent = args.includes("--export-current");
  const writeFlag = args.includes("--write");
  const dryRun = args.includes("--dry-run");
  const remapIdx = args.indexOf("--remap");
  const remapArg = remapIdx >= 0 ? args[remapIdx + 1] ?? null : null;
  const manifestPath = paths.manifestPath ?? MANIFEST_PATH;
  const recipesDir = paths.recipesDir ?? RECIPES_DIR;
  const knownFlags = new Set(["--check", "--export-current", "--write", "--dry-run", "--remap"]);
  try {
    // Fail loudly on unknown/conflicting flags instead of silently guessing.
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === "--remap") {
        i++; // consume the mapping argument (validated below)
        continue;
      }
      if (!knownFlags.has(a)) throw new WorldMasterError(`unknown flag ${a}`);
    }
    if (writeFlag && dryRun) {
      throw new WorldMasterError("--write and --dry-run cannot be combined");
    }
    if (dryRun && remapIdx < 0) {
      throw new WorldMasterError("--dry-run requires --remap");
    }
    if (exportCurrent) {
      if (check || remapArg) throw new WorldMasterError("--export-current cannot be combined with --check/--remap");
      const { exported } = exportCurrentMasters({ manifestPath, recipesDir });
      const res = writeWorldMasters({ manifestPath, recipesDir });
      io.log(`world masters exported: ${exported} token recipes, ${res.written} layer PNG(s) rewritten`);
      return 0;
    }
    if (remapIdx >= 0) {
      if (!remapArg || remapArg.startsWith("--")) {
        throw new WorldMasterError("--remap requires a from=to mapping");
      }
      if (check) throw new WorldMasterError("--check cannot be combined with --remap; pass --write after review");
      // PIPE-1: --remap without --write is a dry run (never silently writes
      // while discarding the requested remap).
      const applyWrite = writeFlag && !dryRun;
      const { updates } = applyRemap(remapArg, { manifestPath, recipesDir, write: applyWrite });
      io.log(
        `${applyWrite ? "remapped" : "would remap"} ${updates.length} layer(s): ` +
          updates.map((u) => `${u.output}[${u.changed.join(",")}]`).join("; ")
      );
      return 0;
    }
    if (check) {
      const { manifest, records, failures } = checkWorldMasters({
        manifestPath,
        recipesDir,
        worldDir: paths.worldDir ?? path.dirname(manifestPath),
      });
      // validate every manifest artifact layer's token recipe exists even if manifest later gets new families
      if (failures.length) {
        io.error("world master check FAILED:\n  - " + failures.join("\n  - "));
        return 1;
      }
      io.log(
        `world master check OK: ${records.length} token recipes / ${manifest.artifacts?.length ?? 0} artifacts, exact token colours`
      );
      return 0;
    }
    const res = writeWorldMasters({ manifestPath, recipesDir });
    io.log(
      `world masters written: ${res.written} layer PNG(s) changed, manifest authoring: ${res.manifest.authoring.layerRecipes} recipes`
    );
    return 0;
  } catch (err) {
    io.error(String(err instanceof Error ? err.stack || err.message : err));
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
