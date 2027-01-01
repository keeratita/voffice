#!/usr/bin/env node
// Deterministic HD-master → baked hard-pixel art pipeline.
//
// Source of truth: layered high-resolution RGBA PNG masters + manifests under
// `art/masters/<family>/`. Runtime outputs live under `client/src/assets/baked/`
// and masters are never bundled. The pipeline:
//   1. validates manifests + master dimensions/frames,
//   2. downsamples each supersampled layer with fixed palette-token voting,
//      hard-alpha coverage threshold, unmapped-colour fail-fast,
//   3. overlays layers in declared order + optional crisp outline pass,
//   4. enforces hard-alpha / colour-cap / frame-completeness gates,
//   5. writes runtime PNGs + metadata + delivery manifest + deterministic 1x/2x/3x
//      previews at `art/previews/` (all committed artifacts are checked by --check).
//
// CLI:
//   node scripts/bake_art.mjs [--family character|world|hud]
//   node scripts/bake_art.mjs --check [--family...]
//   node scripts/bake_art.mjs --measure   (also writes art/reports/bake-baseline.json)
//
// Runtime never loads masters or resamples HD art live.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { encodePng, decodePng } from "./lib/png.mjs";
import {
  createRgba,
  fillRect,
  blit,
  crop,
  scaleNearest,
  checkerPanel,
  drawText,
  textWidth,
  color,
  colorStats,
  nineSlice,
} from "./lib/raster.mjs";
import {
  createAtlasAccessor,
  lookFromPreset,
  changeGender,
  renderLookFrame,
  styleAllowedForGender,
  sanitizeLook,
} from "./lib/characterAtlas.mjs";
import { encodeGif } from "./lib/gif.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

export const BAKE_VERSION = 1;
export const MASTERS_DIR = path.join(ROOT, "art/masters");
export const OUTPUT_DIR = path.join(ROOT, "client/src/assets/baked");
export const PREVIEW_DIR = path.join(ROOT, "art/previews");
export const REPORT_PATH = path.join(ROOT, "art/reports/bake-baseline.json");
export const DELIVERY_CLASSES = ["boot-critical", "contextual-lazy", "deferred-decorative"];

const SAMPLER_DEFAULTS = {
  sampler: "palette-vote",
  coverageThreshold: 0.5,
  maxColorDistance: 24,
};

class BakeError extends Error {
  constructor(message) {
    super(message);
    this.name = "BakeError";
  }
}

export function discoverFamilies(filter) {
  const out = [];
  for (const name of fs.readdirSync(MASTERS_DIR).sort()) {
    if (name.startsWith("_") || name.startsWith(".")) continue;
    const dir = path.join(MASTERS_DIR, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const manifestPath = path.join(dir, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    if (filter && name !== filter) continue;
    out.push({ family: name, dir, manifestPath });
  }
  if (filter && out.length === 0) {
    throw new BakeError(`no master manifest found for family "${filter}"`);
  }
  return out;
}

function prettyMeta(obj) {
  return `${JSON.stringify(obj, null, 2)}\n`;
}

function sha256Hex(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function stableManifestHash(manifestObj) {
  return sha256Hex(canonical(manifestObj));
}

const GATE_KEYS = new Set(["maxColors", "hardAlpha", "requireNonEmptyFrames"]);
function gateError(owner, gate) {
  if (gate === undefined || gate === null) return null;
  if (typeof gate !== "object" || Array.isArray(gate)) return `${owner}: gate must be an object`;
  for (const key of Object.keys(gate)) {
    if (!GATE_KEYS.has(key)) return `${owner}: unknown gate key "${key}"`;
  }
  if (gate.hardAlpha !== undefined && gate.hardAlpha !== true) {
    return `${owner}: hardAlpha gate cannot be disabled`;
  }
  if (gate.maxColors !== undefined) {
    if (!Number.isInteger(gate.maxColors) || gate.maxColors < 1 || gate.maxColors > 256) {
      return `${owner}: maxColors gate must be an integer in 1..256`;
    }
  }
  return null;
}
function effectiveGate(artLike, defaults) {
  const gate = { ...defaults, ...(artLike.gate ?? {}) };
  const err = gateError(artLike.id ?? "artifact", artLike.gate);
  if (err) throw new BakeError(err);
  return gate;
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}

export function validateManifest(manifest, family, dir) {
  const fail = (msg) => {
    throw new BakeError(`${family}/manifest.json: ${msg}`);
  };
  if (!manifest || manifest.schema !== "voffice-art-manifest/1") fail("schema must be voffice-art-manifest/1");
  if (manifest.family !== family) fail(`family "${manifest.family}" != directory "${family}"`);
  if (!Number.isInteger(manifest.supersample) || manifest.supersample < 1) {
    fail("supersample must be an integer >= 1");
  }
  const bake = { ...SAMPLER_DEFAULTS, ...(manifest.bake ?? {}) };
  if (bake.sampler !== "palette-vote") fail(`unsupported sampler "${bake.sampler}"`);
  if (!(bake.coverageThreshold > 0 && bake.coverageThreshold <= 1)) fail("coverageThreshold must be in (0,1]");
  if (!(bake.maxColorDistance >= 0)) fail("maxColorDistance must be >= 0");
  if (!manifest.paletteGroups || typeof manifest.paletteGroups !== "object") fail("missing paletteGroups");
  for (const [groupId, group] of Object.entries(manifest.paletteGroups)) {
    if (!group || !group.tokens || typeof group.tokens !== "object") {
      fail(`paletteGroups.${groupId}: missing tokens`);
    }
    const names = Object.keys(group.tokens);
    if (!names.length) fail(`paletteGroups.${groupId}: empty palette`);
    const seenColors = new Set();
    for (const name of names) {
      const rgb = group.tokens[name];
      if (
        !Array.isArray(rgb) ||
        rgb.length !== 3 ||
        rgb.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
      ) {
        fail(`paletteGroups.${groupId}.tokens.${name}: expected [r,g,b] 0..255`);
      }
      const key = rgb.join(",");
      if (seenColors.has(key)) {
        fail(`paletteGroups.${groupId}: duplicate colour ${key} (${name})`);
      }
      seenColors.add(key);
    }
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) fail("missing artifacts");
  const ids = new Set();
  const runtimeImages = new Set();
  const checkRuntimePaths = (owner, runtime, required) => {
    if (!runtime?.image || !runtime?.meta) {
      if (required) fail(`${owner}: runtime.image/meta required`);
      return;
    }
    for (const rel of [runtime.image, runtime.meta]) {
      if (typeof rel !== "string" || !rel || rel.startsWith("/") || rel.split("/").includes("..")) {
        fail(`${owner}: unsafe runtime path ${rel}`);
      }
    }
    if (runtimeImages.has(runtime.image)) fail(`${owner}: duplicate runtime image ${runtime.image}`);
    runtimeImages.add(runtime.image);
  };
  const checkDeliveryClass = (owner, cls) => {
    if (!DELIVERY_CLASSES.includes(cls)) fail(`${owner}: invalid deliveryClass ${cls}`);
  };
  for (const art of manifest.artifacts) {
    if (!art.id) fail("artifact missing id");
    const gateIssue = gateError(`artifact ${art.id}`, art.gate);
    if (gateIssue) fail(gateIssue);
    if (ids.has(art.id)) fail(`duplicate artifact id ${art.id}`);
    ids.add(art.id);
    const buildOnly = art.buildOnly === true;
    if (!buildOnly) {
      checkDeliveryClass(`artifact ${art.id}`, art.deliveryClass);
    } else if (art.deliveryClass !== undefined) {
      checkDeliveryClass(`artifact ${art.id}`, art.deliveryClass);
    }
    if (!Array.isArray(art.dependencies)) fail(`artifact ${art.id}: dependencies must be an array`);
    checkRuntimePaths(`artifact ${art.id}`, art.runtime, !buildOnly);
    if (!Array.isArray(art.layers) || art.layers.length === 0) {
      fail(`artifact ${art.id}: layers required`);
    }
    const layerIds = new Set();
    for (const layer of art.layers) {
      if (!layer.id || !layer.file || !layer.paletteGroup) {
        fail(`artifact ${art.id}: layer requires id/file/paletteGroup`);
      }
      if (layerIds.has(layer.id)) fail(`artifact ${art.id}: duplicate layer id ${layer.id}`);
      layerIds.add(layer.id);
      if (!manifest.paletteGroups[layer.paletteGroup]) {
        fail(`artifact ${art.id}: layer ${layer.id} references missing palette group ${layer.paletteGroup}`);
      }
      if (!fs.existsSync(path.join(dir, layer.file))) {
        fail(`artifact ${art.id}: layer ${layer.id} master file missing: ${layer.file}`);
      }
    }
    if (art.outline && art.outline.mode && art.outline.mode !== "none") {
      if (art.outline.mode !== "outside") fail(`artifact ${art.id}: unsupported outline mode ${art.outline.mode}`);
      if (!art.outline.paletteGroup || !manifest.paletteGroups[art.outline.paletteGroup]) {
        fail(`artifact ${art.id}: outline needs a valid paletteGroup`);
      }
      if (!manifest.paletteGroups[art.outline.paletteGroup].tokens[art.outline.token]) {
        fail(`artifact ${art.id}: outline token ${art.outline.token} missing from palette group`);
      }
    }
  }
  if (manifest.assemblies !== undefined) {
    if (!Array.isArray(manifest.assemblies)) fail("assemblies must be an array");
    for (const asm of manifest.assemblies) {
      if (!asm.id) fail("assembly missing id");
      if (ids.has(asm.id)) fail(`duplicate artifact/assembly id ${asm.id}`);
      ids.add(asm.id);
      checkDeliveryClass(`assembly ${asm.id}`, asm.deliveryClass);
      if (!Array.isArray(asm.dependencies)) fail(`assembly ${asm.id}: dependencies must be an array`);
      checkRuntimePaths(`assembly ${asm.id}`, asm.runtime, true);
      if (asm.kind !== "cell-atlas") fail(`assembly ${asm.id}: unsupported kind ${asm.kind}`);
      for (const key of ["frameW", "frameH", "cols"]) {
        if (!Number.isInteger(asm[key]) || asm[key] <= 0) {
          fail(`assembly ${asm.id}: ${key} must be a positive integer`);
        }
      }
      if (asm.frameCount !== undefined) {
        if (!Number.isInteger(asm.frameCount) || asm.frameCount <= 0) {
          fail(`assembly ${asm.id}: frameCount must be a positive integer when provided`);
        }
      }
      if (!Array.isArray(asm.sources) || asm.sources.length === 0) {
        fail(`assembly ${asm.id}: sources required`);
      }
      if (!Array.isArray(asm.groups)) fail(`assembly ${asm.id}: groups must be an array`);
      const seenGroups = new Set();
      for (const g of asm.groups) {
        if (typeof g !== "string" || !g) fail(`assembly ${asm.id}: invalid group ${g}`);
        if (seenGroups.has(g)) fail(`assembly ${asm.id}: duplicate group ${g}`);
        seenGroups.add(g);
      }
      const gateIssue = gateError(`assembly ${asm.id}`, asm.gate);
      if (gateIssue) fail(gateIssue);
    }
  }
  const allArtifacts = manifest.artifacts ?? [];
  for (const art of allArtifacts) {
    for (const dep of art.dependencies) {
      if (!ids.has(dep)) fail(`artifact ${art.id}: unknown dependency ${dep}`);
      if (dep === art.id) fail(`artifact ${art.id}: self dependency`);
    }
  }
  const allAssemblies = manifest.assemblies ?? [];
  for (const asm of allAssemblies) {
    for (const dep of asm.dependencies) {
      if (!ids.has(dep)) fail(`assembly ${asm.id}: unknown dependency ${dep}`);
      if (dep === asm.id) fail(`assembly ${asm.id}: self dependency`);
    }
    for (const src of asm.sources) {
      if (!src || !src.artifact) fail(`assembly ${asm.id}: source missing artifact`);
      const srcArt = allArtifacts.find((a) => a.id === src.artifact);
      if (!srcArt) fail(`assembly ${asm.id}: source artifact ${src.artifact} not found in artifacts`);
      if (srcArt.output?.kind !== "sheet") {
        fail(`assembly ${asm.id}: source artifact ${src.artifact} must be a sheet artifact`);
      }
      if (src.group !== undefined && !seenGroupsIn(asm.groups, src.group)) {
        fail(`assembly ${asm.id}: source group ${src.group} not declared in groups`);
      }
    }
  }
  return bake;
}

function seenGroupsIn(groups, group) {
  return Array.isArray(groups) && groups.includes(group);
}

/** Merge all palette tokens used by an artifact into one token→RGB map. */
function collectArtifactPalette(art, manifest) {
  const palette = new Map();
  const addGroup = (groupId) => {
    const group = manifest.paletteGroups[groupId];
    for (const [name, rgb] of Object.entries(group.tokens)) {
      const existing = palette.get(name);
      if (existing && existing.join(",") !== rgb.join(",")) {
        throw new BakeError(
          `artifact ${art.id}: palette token "${name}" has conflicting colours across groups`
        );
      }
      palette.set(name, rgb);
    }
  };
  for (const layer of art.layers) addGroup(layer.paletteGroup);
  if (art.outline && art.outline.paletteGroup) addGroup(art.outline.paletteGroup);
  if (palette.size > 256) {
    throw new BakeError(`artifact ${art.id}: palette has ${palette.size} tokens (>256)`);
  }
  return palette;
}

function buildColorResolver(paletteGroupName, tokens) {
  const entries = Object.entries(tokens).map(([name, rgb]) => ({
    name,
    rgb,
    r: rgb[0],
    g: rgb[1],
    b: rgb[2],
  }));
  const cache = new Map();
  return (r, g, b, ctx, sx = ctx.sx, sy = ctx.sy) => {
    const key = (r << 16) | (g << 8) | b;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let best = null;
    let bestD2 = Infinity;
    let bestName = "";
    for (const entry of entries) {
      const dr = r - entry.r;
      const dg = g - entry.g;
      const db = b - entry.b;
      const d2 = dr * dr + dg * dg + db * db;
      if (d2 < bestD2 || (d2 === bestD2 && entry.name < bestName)) {
        bestD2 = d2;
        best = entry;
        bestName = entry.name;
      }
    }
    const dist = Math.sqrt(bestD2);
    if (best === null || dist > ctx.maxColorDistance + 1e-9) {
      throw new BakeError(
        `unmapped colour rgb(${r},${g},${b}) in ${ctx.file} at source (${sx},${sy}) ` +
          `[layer ${ctx.layerId}, paletteGroup ${paletteGroupName}]: nearest token ` +
          `${best ? `"${best.name}" distance ${dist.toFixed(2)}` : "none"} > maxColorDistance ${ctx.maxColorDistance}`
      );
    }
    cache.set(key, best.name);
    return best.name;
  };
}

/**
 * Pack source block samples into one palette token per target pixel using
 * deterministic alpha-weighted token voting + area coverage threshold.
 */
function quantiseLayer(src, outW, outH, scale, resolver, ctx) {
  const outTokens = new Array(outW * outH).fill(null);
  const blockArea = scale * scale;
  const data = src.data;
  const width = src.width;
  const words = data.byteOffset % 4 === 0 ? new Uint32Array(data.buffer, data.byteOffset, width * src.height) : null;
  for (let ty = 0; ty < outH; ty++) {
    for (let tx = 0; tx < outW; tx++) {
      const sy0 = ty * scale;
      const sx0 = tx * scale;
      const firstI = (sy0 * width + sx0) * 4;
      const firstA = data[firstI + 3];
      // Fast path for the authored hard-pixel block layout: an all-transparent
      // or a homogeneous full-alpha supersample block (the overwhelmingly
      // common case for exact-block masters).
      if (firstA === 0 || firstA === 255) {
        let homogeneous = true;
        if (words) {
          const firstWord = words[sy0 * width + sx0];
          if (firstA === 0) {
            outer0: for (let sy = 0; sy < scale; sy++) {
              const row = (sy0 + sy) * width + sx0;
              for (let sx = 0; sx < scale; sx++) {
                if ((data[(row + sx) * 4 + 3]) !== 0) {
                  homogeneous = false;
                  break outer0;
                }
              }
            }
          } else {
            outer255: for (let sy = 0; sy < scale; sy++) {
              const row = (sy0 + sy) * width + sx0;
              for (let sx = 0; sx < scale; sx++) {
                if (words[row + sx] !== firstWord) {
                  homogeneous = false;
                  break outer255;
                }
              }
            }
          }
        } else {
          const fr = data[firstI];
          const fg = data[firstI + 1];
          const fb = data[firstI + 2];
          outer: for (let sy = 0; sy < scale; sy++) {
            const row = ((sy0 + sy) * width + sx0) * 4;
            for (let sx = 0; sx < scale; sx++) {
              const i = row + sx * 4;
              if (data[i + 3] !== firstA) {
                homogeneous = false;
                break outer;
              }
              if (
                firstA === 255 &&
                (data[i] !== fr || data[i + 1] !== fg || data[i + 2] !== fb)
              ) {
                homogeneous = false;
                break outer;
              }
            }
          }
        }
        if (homogeneous) {
          if (firstA === 255) {
            outTokens[ty * outW + tx] = resolver(data[firstI], data[firstI + 1], data[firstI + 2], ctx, sx0, sy0);
          }
          continue;
        }
      }
      const votes = new Map();
      let totalAlpha = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      for (let sy = 0; sy < scale; sy++) {
        const row = ((sy0 + sy) * width + sx0) * 4;
        for (let sx = 0; sx < scale; sx++) {
          const i = row + sx * 4;
          const a = data[i + 3];
          if (a === 0) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const token = resolver(r, g, b, ctx, sx0 + sx, sy0 + sy);
          votes.set(token, (votes.get(token) ?? 0) + a);
          totalAlpha += a;
          sumR += r * a;
          sumG += g * a;
          sumB += b * a;
        }
      }
      if (totalAlpha === 0) continue;
      const coverage = totalAlpha / (255 * blockArea);
      if (coverage < ctx.coverageThreshold - 1e-12) continue;
      const mean = [sumR / totalAlpha, sumG / totalAlpha, sumB / totalAlpha];
      let winner = null;
      let winnerWeight = -1;
      let winnerDist = Infinity;
      for (const [token, weight] of votes) {
        const rgb = ctx.palette.get(token);
        const d2 = (mean[0] - rgb[0]) ** 2 + (mean[1] - rgb[1]) ** 2 + (mean[2] - rgb[2]) ** 2;
        if (
          weight > winnerWeight ||
          (weight === winnerWeight && (d2 < winnerDist || (d2 === winnerDist && token < winner)))
        ) {
          winner = token;
          winnerWeight = weight;
          winnerDist = d2;
        }
      }
      outTokens[ty * outW + tx] = winner;
    }
  }
  return outTokens;
}

function expectedOutputSize(art, manifest) {
  const scale = manifest.supersample;
  const kind = art.output?.kind;
  if (!art.output) throw new BakeError(`artifact ${art.id}: missing output descriptor`);
  if (kind === "sheet") {
    const { frameW, frameH, cols, frameCount } = art.output;
    if (![frameW, frameH, cols, frameCount].every((n) => Number.isInteger(n) && n > 0)) {
      throw new BakeError(`artifact ${art.id}: sheet output needs positive integers frameW/frameH/cols/frameCount`);
    }
    const rows = Math.ceil(frameCount / cols);
    return { kind, scale, outW: frameW * cols, outH: frameH * rows, rows, frameW, frameH, cols, frameCount };
  }
  if (kind === "tile" || kind === "nine-slice" || kind === "image") {
    const { width, height } = art.output;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new BakeError(`artifact ${art.id}: output needs positive integer width/height`);
    }
    return { kind, scale, outW: width, outH: height, width, height };
  }
  throw new BakeError(`artifact ${art.id}: unsupported output kind ${kind}`);
}

function applyOutsideOutline(tokens, outW, outH, shape, tokenName) {
  const next = tokens.slice();
  const frameCells = shape.kind === "sheet"
    ? Array.from({ length: shape.frameCount }, (_, i) => ({
        x0: (i % shape.cols) * shape.frameW,
        y0: Math.floor(i / shape.cols) * shape.frameH,
        x1: (i % shape.cols) * shape.frameW + shape.frameW,
        y1: Math.floor(i / shape.cols) * shape.frameH + shape.frameH,
      }))
    : [{ x0: 0, y0: 0, x1: outW, y1: outH }];
  let added = 0;
  for (const cell of frameCells) {
    for (let y = cell.y0; y < cell.y1; y++) {
      for (let x = cell.x0; x < cell.x1; x++) {
        const i = y * outW + x;
        if (tokens[i] !== null) continue;
        const n =
          (x > cell.x0 && tokens[i - 1] !== null) ||
          (x < cell.x1 - 1 && tokens[i + 1] !== null) ||
          (y > cell.y0 && tokens[i - outW] !== null) ||
          (y < cell.y1 - 1 && tokens[i + outW] !== null);
        if (n) {
          next[i] = tokenName;
          added++;
        }
      }
    }
  }
  return { tokens: next, added };
}

function tokensToPng(tokens, outW, outH, palette, opts = {}) {
  const rgba = new Uint8Array(outW * outH * 4);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === null) continue;
    const rgb = palette.get(tok);
    rgba[i * 4] = rgb[0];
    rgba[i * 4 + 1] = rgb[1];
    rgba[i * 4 + 2] = rgb[2];
    rgba[i * 4 + 3] = 255;
  }
  return encodePng(outW, outH, rgba, opts);
}

function countTokensPerFrame(tokens, shape) {
  if (shape.kind !== "sheet") return null;
  const counts = new Array(shape.frameCount).fill(0);
  for (let i = 0; i < shape.frameCount; i++) {
    const x0 = (i % shape.cols) * shape.frameW;
    const y0 = Math.floor(i / shape.cols) * shape.frameH;
    let opaque = 0;
    for (let y = 0; y < shape.frameH; y++) {
      for (let x = 0; x < shape.frameW; x++) {
        if (tokens[(y0 + y) * shape.outW + x0 + x] !== null) opaque++;
      }
    }
    counts[i] = opaque;
  }
  return counts;
}

/**
 * Bake one artifact from its master layers. Returns bytes + metadata object.
 */
export function bakeArtifact({
  art,
  manifest,
  dir,
  family,
  _validated = null,
  _skipBuildOnlyPng = false,
}) {
  const bake = _validated?.bake ?? validateManifest(manifest, family, dir);
  const shape = expectedOutputSize(art, manifest);
  const scale = manifest.supersample;
  const srcW = shape.outW * scale;
  const srcH = shape.outH * scale;
  const palette = collectArtifactPalette(art, manifest);

  let merged = new Array(shape.outW * shape.outH).fill(null);
  const layerStats = [];
  for (const layer of art.layers) {
    const file = path.join(dir, layer.file);
    let layerImg;
    try {
      layerImg = decodePng(fs.readFileSync(file));
    } catch (e) {
      throw new BakeError(`artifact ${art.id}: layer ${layer.id} (${layer.file}): ${e.message}`);
    }
    if (layerImg.width !== srcW || layerImg.height !== srcH) {
      throw new BakeError(
        `artifact ${art.id}: layer ${layer.id} (${layer.file}) is ${layerImg.width}x${layerImg.height}, ` +
          `expected ${srcW}x${srcH} (= ${shape.outW}x${shape.outH} x supersample ${scale})`
      );
    }
    const group = manifest.paletteGroups[layer.paletteGroup];
    let resolver = _validated?.colorResolvers.get(layer.paletteGroup);
    if (!resolver) {
      resolver = buildColorResolver(layer.paletteGroup, group.tokens);
      _validated?.colorResolvers.set(layer.paletteGroup, resolver);
    }
    let paletteMap = _validated?.paletteMaps.get(layer.paletteGroup);
    if (!paletteMap) {
      paletteMap = new Map(Object.entries(group.tokens));
      _validated?.paletteMaps.set(layer.paletteGroup, paletteMap);
    }
    const ctx = {
      bake,
      palette: paletteMap,
      coverageThreshold: bake.coverageThreshold,
      maxColorDistance: bake.maxColorDistance,
      file: layer.file,
      layerId: layer.id,
    };
    const tokens = quantiseLayer(layerImg, shape.outW, shape.outH, scale, resolver, ctx);
    let opaque = 0;
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] !== null) {
        merged[i] = tokens[i];
        opaque++;
      }
    }
    layerStats.push({ id: layer.id, opaque });
  }

  let outlineAdded = 0;
  if (art.outline && art.outline.mode === "outside") {
    const res = applyOutsideOutline(merged, shape.outW, shape.outH, shape, art.outline.token);
    merged = res.tokens;
    outlineAdded = res.added;
  }

  // hard-alpha / colour-cap gates on the final token grid
  const distinctColors = new Set();
  for (const tok of merged) {
    if (tok !== null) {
      const rgb = palette.get(tok);
      distinctColors.add((rgb[0] << 16) | (rgb[1] << 8) | rgb[2]);
    }
  }
  const gate = effectiveGate(art, {
    maxColors: 256,
    hardAlpha: true,
    requireNonEmptyFrames: true,
  });
  if (distinctColors.size > gate.maxColors) {
    throw new BakeError(
      `artifact ${art.id}: ${distinctColors.size} rendered colours exceeds gate ${gate.maxColors}`
    );
  }

  const frameCounts = shape.kind === "sheet" ? countTokensPerFrame(merged, shape) : null;
  if (shape.kind === "sheet") {
    if (gate.requireNonEmptyFrames) {
      const empty = frameCounts
        .map((n, i) => (n === 0 ? i : -1))
        .filter((i) => i >= 0);
      if (empty.length) {
        throw new BakeError(`artifact ${art.id}: empty frames ${empty.join(",")} (frame contract incomplete)`);
      }
    }
    // pixels outside the declared frame grid must be transparent
    for (let i = shape.frameCount; i < shape.cols * shape.rows; i++) {
      const x0 = (i % shape.cols) * shape.frameW;
      const y0 = Math.floor(i / shape.cols) * shape.frameH;
      for (let y = 0; y < shape.frameH; y++) {
        for (let x = 0; x < shape.frameW; x++) {
          if (merged[(y0 + y) * shape.outW + x0 + x] !== null) {
            throw new BakeError(`artifact ${art.id}: opaque pixels outside frameCount in spare cell ${i}`);
          }
        }
      }
    }
  }

  // Build-only component sheets are never written to disk; `bakeCellAtlas` reads
  // `tokens`/`palette`/`shape` directly and runs the full PNG round-trip gate on
  // the published atlas. Skip throwaway encode/decode work during `bakeAll()`.
  let pngBytes = null;
  let stats;
  if (_skipBuildOnlyPng && art.buildOnly === true) {
    let opaque = 0;
    for (let i = 0; i < merged.length; i++) if (merged[i] !== null) opaque++;
    stats = {
      partial: 0,
      transparent: merged.length - opaque,
      opaque,
      distinctColors: distinctColors.size,
    };
  } else {
    pngBytes = tokensToPng(merged, shape.outW, shape.outH, palette);
    const decodedCheck = decodePng(pngBytes);
    stats = colorStats(decodedCheck);
    if (stats.partial !== 0) {
      throw new BakeError(`artifact ${art.id}: output has ${stats.partial} partial-alpha pixels`);
    }
    if (stats.distinctColors > gate.maxColors) {
      throw new BakeError(`artifact ${art.id}: output distinct colours ${stats.distinctColors} > ${gate.maxColors}`);
    }
  }

  const paletteObj = {};
  for (const [name, rgb] of [...palette.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    paletteObj[name] = rgb;
  }

  const metadata = {
    schema: "voffice-baked-art/1",
    artifact: art.id,
    name: art.name ?? art.id,
    owner: art.owner ?? "",
    family,
    deliveryClass: art.deliveryClass,
    kind: shape.kind,
    supersample: scale,
    width: shape.outW,
    height: shape.outH,
    ...(shape.kind === "sheet"
      ? {
          frameW: shape.frameW,
          frameH: shape.frameH,
          cols: shape.cols,
          rows: shape.rows,
          frameCount: shape.frameCount,
        }
      : {}),
    palette: paletteObj,
    layerRoles: art.layers.map((l) => ({ id: l.id, role: l.role ?? "component" })),
    ...(outlineAdded ? { outlineAdded } : {}),
    gate: {
      hardAlpha: true,
      partialAlpha: stats.partial,
      distinctColors: stats.distinctColors,
      maxColors: gate.maxColors,
    },
    ...(art.metadata ?? {}),
  };
  if (shape.kind === "sheet") metadata.framePixels = frameCounts;

  const metaText = prettyMeta(metadata);
  return {
    art,
    family,
    publish: art.buildOnly !== true,
    shape,
    palette,
    tokens: merged,
    pngBytes,
    metaText,
    metadata,
    layerStats,
    outlineAdded,
    stats,
  };
}

/** Assemble multiple baked component sheet artifacts into one cell atlas
 * (e.g. the canonical 2,508-frame Character layer atlas). Component artifacts
 * are build-only; only the final atlas is delivered to the runtime. */
export function bakeCellAtlas({ assembly, manifest, family, bakedById, manifestHash }) {
  const fail = (msg) => {
    throw new BakeError(`assembly ${assembly.id}: ${msg}`);
  };
  const { frameW, frameH, cols } = assembly;
  const scale = manifest.supersample;
  const palette = new Map();
  const groupLists = {};
  for (const g of assembly.groups ?? []) groupLists[g] = [];
  const totalSourceFrames = assembly.sources.reduce((sum, src) => {
    const comp = bakedById.get(src.artifact);
    if (!comp) fail(`source artifact ${src.artifact} was not baked`);
    if (comp.shape.kind !== "sheet") fail(`source ${src.artifact} is not a sheet`);
    return sum + comp.shape.frameCount;
  }, 0);
  const frameCount = assembly.frameCount ?? totalSourceFrames;
  if (totalSourceFrames !== frameCount) {
    fail(`declared frameCount ${frameCount} != source frames ${totalSourceFrames}`);
  }
  const rows = Math.ceil(frameCount / cols);
  const outW = frameW * cols;
  const outH = frameH * rows;
  const tokens = new Array(outW * outH).fill(null);
  const sourcesMeta = [];
  let cursor = 0;
  for (const src of assembly.sources) {
    const comp = bakedById.get(src.artifact);
    if (comp.shape.frameW !== frameW || comp.shape.frameH !== frameH) {
      fail(`source ${src.artifact} cell size ${comp.shape.frameW}x${comp.shape.frameH} != ${frameW}x${frameH}`);
    }
    for (const [name, rgb] of comp.palette) {
      const existing = palette.get(name);
      if (existing && existing.join(",") !== rgb.join(",")) {
        fail(`palette token "${name}" conflicts across sources`);
      }
      palette.set(name, rgb);
    }
    if (src.group !== undefined) {
      if (!(src.group in groupLists)) fail(`undeclared group ${src.group}`);
      groupLists[src.group].push({ ...(src.data ?? {}), base: cursor });
    }
    const compShape = comp.shape;
    for (let i = 0; i < compShape.frameCount; i++) {
      const sx0 = (i % compShape.cols) * compShape.frameW;
      const sy0 = Math.floor(i / compShape.cols) * compShape.frameH;
      const gx = cursor + i;
      const dx0 = (gx % cols) * frameW;
      const dy0 = Math.floor(gx / cols) * frameH;
      for (let y = 0; y < frameH; y++) {
        const srow = (sy0 + y) * compShape.outW + sx0;
        const drow = (dy0 + y) * outW + dx0;
        for (let x = 0; x < frameW; x++) {
          tokens[drow + x] = comp.tokens[srow + x];
        }
      }
    }
    sourcesMeta.push({
      artifact: comp.art.id,
      family: comp.family,
      base: cursor,
      frameCount: compShape.frameCount,
      masterLayerRoles: comp.art.layers.map((l) => ({ id: l.id, role: l.role ?? "component" })),
    });
    cursor += compShape.frameCount;
  }
  if (palette.size > 256) fail(`palette has ${palette.size} tokens (>256)`);
  const paletteObj = {};
  for (const [name, rgb] of [...palette.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    paletteObj[name] = rgb;
  }
  const gate = { maxColors: 256, hardAlpha: true, ...(assembly.gate ?? {}) };
  const gateIssue = gateError(`assembly ${assembly.id}`, assembly.gate);
  if (gateIssue) fail(gateIssue);
  const distinctColors = new Set();
  for (const tok of tokens) {
    if (tok !== null) distinctColors.add(palette.get(tok).join(","));
  }
  if (distinctColors.size > gate.maxColors) {
    fail(`${distinctColors.size} rendered colours exceeds gate ${gate.maxColors}`);
  }
  // Spare cells beyond frameCount must be transparent (already guaranteed by
  // writing only frameCount frames, but assert explicitly for contract safety).
  for (let i = frameCount; i < cols * rows; i++) {
    const x0 = (i % cols) * frameW;
    const y0 = Math.floor(i / cols) * frameH;
    for (let y = 0; y < frameH; y++) {
      for (let x = 0; x < frameW; x++) {
        if (tokens[(y0 + y) * outW + x0 + x] !== null) {
          fail(`opaque pixels outside frameCount in spare cell ${i}`);
        }
      }
    }
  }
  // Deduplicate identical cells into a compact physical atlas grid while
  // keeping logical frame indices (0..frameCount-1) stable via `frameMap`.
  const uniqueCellKeys = new Map();
  const uniqueCells = [];
  const frameMap = new Array(frameCount);
  const cellSize = frameW * frameH;
  for (let i = 0; i < frameCount; i++) {
    const x0 = (i % cols) * frameW;
    const y0 = Math.floor(i / cols) * frameH;
    const cell = new Array(cellSize);
    for (let y = 0; y < frameH; y++) {
      const srcRow = (y0 + y) * outW + x0;
      const dstRow = y * frameW;
      for (let x = 0; x < frameW; x++) {
        cell[dstRow + x] = tokens[srcRow + x];
      }
    }
    const key = cell.map((t) => (t === null ? "" : t)).join("\0");
    let packedIdx = uniqueCellKeys.get(key);
    if (packedIdx === undefined) {
      packedIdx = uniqueCells.length;
      uniqueCellKeys.set(key, packedIdx);
      uniqueCells.push(cell);
    }
    frameMap[i] = packedIdx;
  }
  const packedFrameCount = uniqueCells.length;
  const packedRows = Math.ceil(packedFrameCount / cols);
  const packedOutH = packedRows * frameH;
  const packedTokens = new Array(outW * packedOutH).fill(null);
  for (let i = 0; i < packedFrameCount; i++) {
    const x0 = (i % cols) * frameW;
    const y0 = Math.floor(i / cols) * frameH;
    const cell = uniqueCells[i];
    for (let y = 0; y < frameH; y++) {
      const dstRow = (y0 + y) * outW + x0;
      const srcRow = y * frameW;
      for (let x = 0; x < frameW; x++) {
        packedTokens[dstRow + x] = cell[srcRow + x];
      }
    }
  }
  const pngBytes = tokensToPng(packedTokens, outW, packedOutH, palette, { indexed: true });
  const decodedCheck = decodePng(pngBytes);
  const stats = colorStats(decodedCheck);
  if (stats.partial !== 0) fail(`output has ${stats.partial} partial-alpha pixels`);
  if (stats.distinctColors > gate.maxColors) fail(`output has ${stats.distinctColors} colours`);
  const metadata = {
    schema: "voffice-baked-art/1",
    artifact: assembly.id,
    name: assembly.name ?? assembly.id,
    owner: assembly.owner ?? "",
    family,
    deliveryClass: assembly.deliveryClass,
    kind: "cell-atlas",
    supersample: scale,
    width: outW,
    height: packedOutH,
    frameW,
    frameH,
    cols,
    rows: packedRows,
    frameCount,
    packedFrameCount,
    frameMap,
    palette: paletteObj,
    basePalette: paletteObj,
    gate: {
      hardAlpha: true,
      partialAlpha: stats.partial,
      distinctColors: stats.distinctColors,
      maxColors: gate.maxColors,
    },
    ...groupLists,
    ...(assembly.metadata ?? {}),
  };
  // Omit build-only layerRoles and the presentation catalog from the shipped
  // runtime index: the catalog is generated into compile-time client code,
  // while previews and `--measure` keep both on the in-memory object.
  const runtimeMetadata = { ...metadata };
  delete runtimeMetadata.layerRoles;
  delete runtimeMetadata.customization;
  const metaText = `${JSON.stringify(runtimeMetadata)}\n`;
  if (metadata.layerRoles === undefined) metadata.layerRoles = sourcesMeta;
  return {
    art: {
      id: assembly.id,
      name: assembly.name,
      owner: assembly.owner,
      deliveryClass: assembly.deliveryClass,
      dependencies: assembly.dependencies,
      runtime: assembly.runtime,
      metadata: assembly.metadata,
    },
    assembly: true,
    publish: true,
    family,
    manifestHash,
    shape: {
      kind: "cell-atlas",
      scale,
      outW,
      outH: packedOutH,
      frameW,
      frameH,
      cols,
      rows: packedRows,
      frameCount,
      packedFrameCount,
    },
    palette,
    tokens: packedTokens,
    pngBytes,
    metaText,
    metadata,
    stats,
  };
}

export function bakeAll({ family, outputDir = OUTPUT_DIR, previewDir = PREVIEW_DIR } = {}) {
  const families = discoverFamilies(family);
  const published = [];
  const components = [];
  for (const fam of families) {
    const manifest = JSON.parse(fs.readFileSync(fam.manifestPath, "utf8"));
    const bake = validateManifest(manifest, fam.family, fam.dir);
    const validated = {
      bake,
      colorResolvers: new Map(),
      paletteMaps: new Map(),
    };
    const manifestHash = stableManifestHash({
      schema: manifest.schema,
      family: manifest.family,
      supersample: manifest.supersample,
      bake: { ...SAMPLER_DEFAULTS, ...(manifest.bake ?? {}) },
      paletteGroups: manifest.paletteGroups,
      artifacts: manifest.artifacts,
      assemblies: manifest.assemblies ?? [],
    });
    const bakedById = new Map();
    for (const art of manifest.artifacts) {
      const baked = bakeArtifact({
        art,
        manifest,
        dir: fam.dir,
        family: fam.family,
        _validated: validated,
        _skipBuildOnlyPng: true,
      });
      baked.manifestHash = manifestHash;
      bakedById.set(art.id, baked);
      components.push(baked);
      if (baked.publish) published.push(baked);
    }
    for (const asm of manifest.assemblies ?? []) {
      const assembled = bakeCellAtlas({
        assembly: asm,
        manifest,
        family: fam.family,
        bakedById,
        manifestHash,
      });
      published.push(assembled);
    }
  }
  const manifest = buildDeliveryManifest(published);
  const previews = buildPreviews(published);
  void outputDir;
  void previewDir;
  return { results: published, components, manifest, previews, families };
}

function buildDeliveryManifest(results) {
  const artifacts = results
    .map((r) => {
      const art = r.art;
      return {
        id: art.id,
        family: r.family,
        deliveryClass: art.deliveryClass,
        dependencies: art.dependencies,
        image: art.runtime.image,
        meta: art.runtime.meta,
        bytes: r.pngBytes.length,
        metaBytes: Buffer.byteLength(r.metaText),
        sha256: sha256Hex(r.pngBytes),
        metaSha256: sha256Hex(r.metaText),
        width: r.shape.outW,
        height: r.shape.outH,
        ...(r.shape.kind === "sheet" || r.shape.kind === "cell-atlas"
          ? {
              frameW: r.shape.frameW,
              frameH: r.shape.frameH,
              cols: r.shape.cols,
              frameCount: r.shape.frameCount,
            }
          : {}),
        supersample: r.shape.scale,
        manifestSha256: r.manifestHash,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const byClass = {};
  for (const cls of DELIVERY_CLASSES) {
    byClass[cls] = artifacts.filter((a) => a.deliveryClass === cls).map((a) => a.id);
  }
  return {
    schema: "voffice-delivery-manifest/1",
    bakeVersion: BAKE_VERSION,
    generatedBy: "scripts/bake_art.mjs",
    deliveryClasses: DELIVERY_CLASSES,
    artifacts,
    byClass,
  };
}

let atomicWriteSeq = 0;

/**
 * Write-if-changed via temp file + atomic rename. Identical bytes leave the
 * target (and its mtime) untouched; a failed write never truncates an existing
 * artifact because the rename is the commit point.
 */
export function writeAtomicIfChanged(file, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (fs.existsSync(file)) {
    const existing = fs.readFileSync(file);
    if (existing.equals(buf)) return { file, written: false };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${atomicWriteSeq++}`;
  try {
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup failure; original target remains intact
    }
    throw err;
  }
  return { file, written: true };
}

function writeRuntimeOutputs(results, deliveryManifest, outputDir, { write }) {
  const writes = [];
  for (const r of results) {
    if (r.publish === false) continue;
    writes.push({
      file: path.join(outputDir, r.art.runtime.image),
      data: r.pngBytes,
      kind: "binary",
    });
    writes.push({
      file: path.join(outputDir, r.art.runtime.meta),
      data: Buffer.from(r.metaText, "utf8"),
      kind: "text",
    });
  }
  const manifestPath = path.join(outputDir, "manifest.json");
  writes.push({
    file: manifestPath,
    data: Buffer.from(prettyMeta(deliveryManifest), "utf8"),
    kind: "text",
  });
  if (write) {
    for (const w of writes) writeAtomicIfChanged(w.file, w.data);
    // PIPE-6: prune stale generated PNG/JSON outputs from renames/deletes
    // (never remove non-generated files or anything outside this dir). Keep
    // every artifact listed in the merged delivery manifest so a partial
    // `--family` write never deletes other families' outputs.
    const expected = new Set(writes.map((w) => path.resolve(w.file)));
    for (const artifact of deliveryManifest?.artifacts ?? []) {
      if (typeof artifact.image === "string" && artifact.image) {
        expected.add(path.resolve(outputDir, artifact.image));
      }
      if (typeof artifact.meta === "string" && artifact.meta) {
        expected.add(path.resolve(outputDir, artifact.meta));
      }
    }
    const prune = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) prune(full);
        else if (/\.(png|json)$/.test(entry.name) && !expected.has(path.resolve(full))) {
          fs.unlinkSync(full);
        }
      }
    };
    prune(outputDir);
  }
  return writes;
}

// --------------------------------------------------------------------------
// Deterministic previews at 1x / 2x / 3x
// --------------------------------------------------------------------------
function imagesForGrid(grid, shape, palette) {
  if (shape.kind !== "sheet") {
    return [gridToImage(grid, shape.outW, shape.outH, palette)];
  }
  const frames = [];
  for (let i = 0; i < shape.frameCount; i++) {
    const x0 = (i % shape.cols) * shape.frameW;
    const y0 = Math.floor(i / shape.cols) * shape.frameH;
    const sub = new Array(shape.frameW * shape.frameH).fill(null);
    for (let y = 0; y < shape.frameH; y++) {
      for (let x = 0; x < shape.frameW; x++) {
        sub[y * shape.frameW + x] = grid[(y0 + y) * shape.outW + x0 + x];
      }
    }
    frames.push(gridToImage(sub, shape.frameW, shape.frameH, palette));
  }
  return frames;
}

function gridToImage(grid, w, h, palette) {
  const img = createRgba(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tok = grid[y * w + x];
      if (tok === null) continue;
      const rgb = palette.get(tok);
      const i = (y * w + x) * 4;
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
      img.data[i + 3] = 255;
    }
  }
  return img;
}

function loadBaselineHeadStrip() {
  const hero = decodePng(fs.readFileSync(path.join(ROOT, "art/hero/out/hero_sheet.png")));
  const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "art/hero/out/hero_sheet.json"), "utf8"));
  const head0 = meta.heads.find((h) => h.gender === "masc" && h.hair === 0 && h.eyes === 0);
  const base = head0 ? head0.base : 0;
  const frames = [];
  for (let local = 0; local < 8; local++) {
    const idx = base + local;
    const col = idx % meta.cols;
    const row = Math.floor(idx / meta.cols);
    frames.push(crop(hero, col * meta.frameW, row * meta.frameH, meta.frameW, meta.frameH));
  }
  return frames;
}

function baselineFloorTile() {
  const img = createRgba(64, 64, "#efe2cb");
  fillRect(img, 0, 0, 64, 64, "#efe2cb");
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      if (y % 16 === 0) setPx(img, x, y, "#d8c2a6");
      const band = Math.floor(y / 16);
      const jointPeriod = 32;
      const off = band % 2 === 0 ? 0 : 16;
      if ((x + off) % jointPeriod === 0 && y % 16 !== 0) setPx(img, x, y, "#d8c2a6");
    }
  }
  return img;
}

function setPx(img, x, y, col) {
  const c = color(col);
  const i = (y * img.width + x) * 4;
  img.data[i] = c[0];
  img.data[i + 1] = c[1];
  img.data[i + 2] = c[2];
  img.data[i + 3] = c[3];
}

function baselinePanel(w, h) {
  const img = createRgba(w, h, "#f7efdf");
  fillRect(img, 0, 0, w, h, "#f7efdf");
  fillRect(img, 0, 0, w, 1, "#2a2118");
  fillRect(img, 0, h - 1, w, 1, "#2a2118");
  fillRect(img, 0, 0, 1, h, "#2a2118");
  fillRect(img, w - 1, 0, 1, h, "#2a2118");
  return img;
}

function tileGrid(images, count) {
  const n = images.length;
  const gap = 4;
  const w = n * images[0].width + (n - 1) * gap;
  const h = images[0].height;
  const img = checkerPanel(w, h);
  for (let i = 0; i < n; i++) blit(images[i], img, i * (images[0].width + gap), 0);
  void count;
  return img;
}

function buildPreviewSheet({ title, leftTitle, leftImg, rightTitle, rightImg, scale }) {
  const pad = 14;
  const labelScale = 2;
  const contentW = Math.max(
    Math.max(textWidth(title, labelScale), textWidth(leftTitle, 1), textWidth(rightTitle, 1)),
    Math.max(leftImg.width, rightImg.width) * scale + 8
  );
  const textH = 16;
  const labelH = 14;
  const W = pad * 2 + contentW;
  const H = pad + textH + 6 + labelH + leftImg.height * scale + 12 + labelH + rightImg.height * scale + pad;
  if (!Number.isFinite(W) || !Number.isFinite(H)) {
    throw new BakeError(`preview dimensions invalid W=${W} H=${H} left=${leftImg?.width}x${leftImg?.height} right=${rightImg?.width}x${rightImg?.height} scale=${scale}`);
  }
  const img = createRgba(W, H, "#f7efdf");
  fillRect(img, 0, 0, W, H, "#f7efdf");
  drawText(img, pad, pad, title, "#2a2118", labelScale);
  let y = pad + textH + 6;
  drawText(img, pad, y, leftTitle, "#5c4f40", 1);
  y += labelH;
  blitScaled(leftImg, img, pad + 4, y, scale);
  y += leftImg.height * scale + 12;
  drawText(img, pad, y, rightTitle, "#5c4f40", 1);
  y += labelH;
  blitScaled(rightImg, img, pad + 4, y, scale);
  return img;
}

/** Measurable pixel-detail stats across transparent-background frame images. */
function artMetrics(images) {
  const colors = new Set();
  let opaque = 0;
  let transitions = 0;
  for (const img of images) {
    const { width: w, height: h, data } = img;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] !== 255) continue;
        opaque++;
        const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
        colors.add(key);
        for (const [ox, oy] of [[1, 0], [0, 1]]) {
          const nx = x + ox;
          const ny = y + oy;
          if (nx >= w || ny >= h) continue;
          const ni = (ny * w + nx) * 4;
          if (data[ni + 3] !== 255) continue;
          if (data[i] !== data[ni] || data[i + 1] !== data[ni + 1] || data[i + 2] !== data[ni + 2]) {
            transitions++;
          }
        }
      }
    }
  }
  return { colors: colors.size, opaque, transitions };
}

function blitScaled(src, dst, x, y, scale) {
  if (scale === 1) {
    blit(src, dst, x, y);
    return;
  }
  blit(scaleNearest(src, scale), dst, x, y);
}

function buildCharacterFigureSheet(accessor, items, { title, scale, cols = 6 }) {
  const pad = 14;
  const maxLabel = Math.max(...items.map((it) => textWidth(it.label, 1)));
  const colW = Math.max(32 * scale + 10, maxLabel + 10, 70);
  const rows = Math.ceil(items.length / cols);
  const titleH = 22;
  const rowH = 46 * scale + 18;
  const W = pad * 2 + cols * colW;
  const H = pad + titleH + 6 + rows * rowH + pad;
  const img = checkerPanel(W, H);
  drawText(img, pad, pad, title, "#2a2118", 2);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const look = item.look ?? lookFromPreset(accessor.meta.customization.presets[0]);
    const frame = renderLookFrame(accessor, look, item.localFrame ?? 0);
    const scaled = scale === 1 ? frame : scaleNearest(frame, scale);
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * colW + Math.floor((colW - 32 * scale) / 2);
    const y = pad + titleH + 6 + row * rowH;
    blit(scaled, img, x, y);
    const tw = textWidth(item.label, 1);
    drawText(img, pad + col * colW + Math.max(0, Math.floor((colW - tw) / 2)), y + 46 * scale + 4, item.label, "#2a2118", 1);
  }
  void checkCharacterSheetGate(img);
  return img;
}

/** Contact/audit gate for rendered Character frames: 0 partial alpha and <=256 colours. */
export function checkCharacterSheetGate(img) {
  const stats = colorStats(img);
  if (stats.partial !== 0) throw new BakeError(`character preview has ${stats.partial} partial-alpha pixels`);
  if (stats.distinctColors > 256) throw new BakeError(`character preview has ${stats.distinctColors} colors (>256)`);
  return stats;
}

function buildCharacterAtlasPreviews(baked) {
  const out = new Map();
  const accessor = createAtlasAccessor(baked);
  const meta = baked.metadata;
  const custom = meta.customization;
  const sunny = lookFromPreset(custom.presets.find((p) => p.id === "sunny"));
  const sentences = ["S", "N", "E", "W"];
  void sentences;

  // --- cast sheet: all presets front stand + sitS + sitN + sitE ----
  const castItems = [];
  for (const p of custom.presets) {
    const look = lookFromPreset(p);
    castItems.push({ look, localFrame: meta.frames.S.stand, label: `${p.name} front` });
  }
  for (const p of custom.presets) {
    const look = lookFromPreset(p);
    castItems.push({ look, localFrame: meta.frames.sitS, label: `${p.name} sit S` });
  }
  for (const p of custom.presets) {
    const look = lookFromPreset(p);
    castItems.push({ look, localFrame: meta.frames.sitN, label: `${p.name} sit N` });
  }
  for (const p of custom.presets) {
    const look = lookFromPreset(p);
    castItems.push({ look, localFrame: meta.frames.sitE ?? meta.frames.sitS, label: `${p.name} sit E` });
  }
  // Extreme combinations + ordering checks (also rendered in the audit sheet).
  const extreme = [
    {
      look: sanitizeLook({ ...sunny, hairStyle: 8, hair: "black", topStyle: 4, bottomStyle: 3, shoeStyle: 1, glassesStyle: 3, hatStyle: 4 }, custom),
      localFrame: meta.frames.S.stand,
      label: "DREADLOCKS + SKIRT + BOOTS + SHADES + BERET",
    },
    {
      look: sanitizeLook({ ...lookFromPreset(custom.presets.find((p) => p.id === "sakura")), topStyle: 5, bottomStyle: 3, shoeStyle: 1, glassesStyle: 1, hatStyle: 3 }, custom),
      localFrame: meta.frames.E.stand,
      label: "KIMONO + SKIRT + BOOTS + BUCKET (FEM)",
    },
    {
      look: sanitizeLook({ ...sunny, hairStyle: 9, hair: "plum", topStyle: 6, bottomStyle: 3, shoeStyle: 0, glassesStyle: 2, hatStyle: 0 }, custom),
      localFrame: meta.frames.sitS,
      label: "REGENT + BLOUSE + SKIRT + SNEAKERS",
    },
  ];

  for (const scale of [1, 2, 3]) {
    const castSheet = buildCharacterFigureSheet(accessor, castItems, {
      title: `CHARACTER CAST - ${custom.presets.length} CANONICAL PRESETS (FRONT STAND + SIT)`,
      scale,
      cols: 6,
    });
    out.set(`preview_cast-${scale}x.png`, encodePng(castSheet.width, castSheet.height, castSheet.data));

    const customItems = [];
    const allDefs = [];
    for (let i = 0; i < custom.hairStyles.length; i++) {
      const g = custom.genders.find((gg) => gg.hairStyles.includes(i));
      const base = changeGender(sunny, g.id, custom).look;
      allDefs.push({ look: { ...base, hairStyle: i }, label: `Hair: ${custom.hairStyles[i].name}` });
    }
    for (let st = 0; st < custom.topStyles.length; st++) {
      const def = custom.topStyles[st];
      let baseLook = sunny;
      if (!styleAllowedForGender(def, baseLook.gender)) {
        baseLook = changeGender(sunny, def.genders[0], custom).look;
      }
      allDefs.push({ look: { ...baseLook, topStyle: st }, label: `Top: ${def.name}` });
    }
    for (let st = 0; st < custom.bottomStyles.length; st++) {
      allDefs.push({ look: { ...sunny, bottomStyle: st }, label: `Bottom: ${custom.bottomStyles[st].name}` });
    }
    for (let st = 0; st < custom.shoeStyles.length; st++) {
      allDefs.push({ look: { ...sunny, shoeStyle: st }, label: `Shoes: ${custom.shoeStyles[st].name}` });
    }
    for (let st = 0; st < custom.eyeStyles.length; st++) {
      allDefs.push({ look: { ...sunny, eyeStyle: st }, label: `Eyes: ${custom.eyeStyles[st].name}` });
    }
    for (let st = 1; st < custom.glassesStyles.length; st++) {
      allDefs.push({ look: { ...sunny, glassesStyle: st, glasses: "tortoise" }, label: `Glasses: ${custom.glassesStyles[st].name}` });
    }
    for (let st = 1; st < custom.hatStyles.length; st++) {
      allDefs.push({ look: { ...sunny, hatStyle: st }, label: `Hat: ${custom.hatStyles[st].name}` });
    }
    for (const [groupName, groupLabel] of [
      ["hair", "Hair colour"],
      ["top", "Top colour"],
      ["bottom", "Bottom colour"],
      ["shoes", "Shoe colour"],
      ["eyes", "Eye colour"],
      ["skin", "Skin tone"],
    ]) {
      for (const pal of custom.groups[groupName].palettes) {
        allDefs.push({ look: { ...sunny, [groupName]: pal.id }, label: `${groupLabel}: ${pal.name}` });
      }
    }
    for (const pal of custom.groups.glasses.palettes) {
      allDefs.push({ look: { ...sunny, glassesStyle: 1, glasses: pal.id }, label: `Glasses: ${pal.name}` });
    }
    for (const pal of custom.groups.hat.palettes) {
      allDefs.push({ look: { ...sunny, hatStyle: 1, hat: pal.id }, label: `Hat: ${pal.name}` });
    }
    customItems.push(...allDefs, ...extreme);
    const customSheet = buildCharacterFigureSheet(accessor, customItems, {
      title: "CHARACTER CUSTOMIZER OPTIONS - ALL LAYER STYLES, PALETTES & EXTREMES",
      scale,
      cols: 6,
    });
    out.set(`preview_custom-${scale}x.png`, encodePng(customSheet.width, customSheet.height, customSheet.data));
  }

  // --- animated walk GIFs (S front + E side, Sunny preset) ----
  for (const dir of ["S", "E"]) {
    const frames = meta.frames[dir].walk.map((local) => renderLookFrame(accessor, sunny, local));
    const scaledFrames = frames.map((f) => scaleNearest(f, 3));
    out.set(
      `character_walk_${dir}.gif`,
      encodeGif({ width: 32 * 3, height: 46 * 3, frames: scaledFrames, delayCs: 11, loop: 0 })
    );
  }
  return out;
}

function assertPreviewGate(name, img) {
  const stats = colorStats(img);
  if (stats.partial !== 0) throw new BakeError(`preview ${name}: ${stats.partial} partial-alpha pixels`);
  if (stats.distinctColors > 256) throw new BakeError(`preview ${name}: ${stats.distinctColors} colours (>256)`);
}

function worldPreviewSheet(byId, scale) {
  const pad = 12;
  const titleH = 18;
  const labelH = 16;
  const gap = 12;
  const floorRowH = 128 * scale;
  const wallRowH = 32 * scale;
  const lastRowH = 64 * scale;
  const contentW = Math.max(560 * scale, 260);
  const W = contentW + pad * 2;
  const H = pad + titleH + gap + (floorRowH + labelH) + gap + (wallRowH + labelH) + gap + (lastRowH + labelH) + pad;
  const img = checkerPanel(W, H);
  drawText(img, pad, pad, "WORLD MASTERS - BACKDROP FLOORS / RUGS / 3/4 WALL / FIXTURES / DECALS / MATERIALS", "#2a2118", 2);
  let y = pad + titleH + gap;
  const imgOf = (id) => {
    const r = byId.get(id);
    return gridToImage(r.tokens, r.shape.outW, r.shape.outH, r.palette);
  };
  const drawItem = (src, label, x, yTop) => {
    const scaled = scale === 1 ? src : scaleNearest(src, scale);
    blit(scaled, img, x, yTop);
    drawText(img, x, yTop + src.height * scale + 4, label, "#2a2118", 1);
    return x + scaled.width;
  };
  // Row 1: floor/carpet/terrazzo/rug tiles
  let x = pad;
  x = drawItem(imgOf("world.floor.wood"), "WOOD 64", x, y) + gap * scale;
  x = drawItem(imgOf("world.floor.carpets"), "CARPETS 6x64: MINT CORAL BLUE / SAGE AMBER SAND", x, y) + gap * scale;
  x = drawItem(imgOf("world.floor.terrazzo"), "TERRAZZO 64", x, y) + gap * scale;
  x = drawItem(imgOf("world.backdrop.rug_motifs"), "RUGS: BORDER WEAVE HERRINGBONE", x, y);
  y += floorRowH + labelH + gap;
  // Row 2: 3/4 wall panel repeated + wall fixtures composited at target resolution
  const wallMock = createRgba(320, 32);
  const wp = imgOf("world.wall.panel");
  for (let i = 0; i < 5; i++) blit(wp, wallMock, i * 64, 0);
  const fixtures = [
    ["world.fixture.window", 16, 4],
    ["world.fixture.whiteboard", 62, 2],
    ["world.fixture.menu_board", 160, 1],
  ];
  for (const [id, fx, fy] of fixtures) {
    const im = imgOf(id);
    blit(im, wallMock, fx, fy);
  }
  const wallScaled = scale === 1 ? wallMock : scaleNearest(wallMock, scale);
  blit(wallScaled, img, pad, y);
  drawText(img, pad, y + wallMock.height * scale + 4, "3/4 WALL STRIP 64x32 (repeat-x) + WINDOW 36x22 / WHITEBOARD 90x28 / MENU BOARD 60x30", "#2a2118", 1);
  y += wallRowH + labelH + gap;
  // Row 3: screen, decals sheet, prop material patterns
  x = pad;
  x = drawItem(imgOf("world.fixture.presentation_screen"), "PRESENTATION SCREEN 180x44", x, y) + gap * scale;
  x = drawItem(imgOf("world.decals.signage"), "DECALS 6x32", x, y) + gap * scale;
  x = drawItem(imgOf("world.prop.material_patterns"), "MATERIALS 6x32", x, y);
  void x;
  assertPreviewGate(`world-${scale}x`, img);
  return img;
}

function hudPreviewSheet(byId, scale) {
  const pad = 12;
  const titleH = 18;
  const labelH = 16;
  const gap = 12;
  const contentW = Math.max(500 * scale, 240);
  const W = contentW + pad * 2;
  // Mock chrome pieces rendered at 1x first, scaled as whole hard-pixel groups.
  const imgOf = (id) => {
    const r = byId.get(id);
    return gridToImage(r.tokens, r.shape.outW, r.shape.outH, r.palette);
  };
  const panel1 = nineSlice(imgOf("hud.panel_frame_9slice"), 8, 8, 8, 8, 160, 72);
  // mock chip on a brass fill to demonstrate transparent-centre frame overlay
  const chipBase = createRgba(84, 24, "#C9973E");
  let chipFrame = imgOf("hud.chip_frame_9slice");
  const chip1 = createRgba(84, 24, "#C9973E");
  fillRect(chip1, 0, 0, 84, 24, "#C9973E");
  const chipNine = nineSlice(chipFrame, 6, 6, 6, 6, 84, 24);
  blit(chipNine, chip1, 0, 0);
  const button1 = createRgba(96, 32, "#F7EFDF");
  fillRect(button1, 0, 0, 96, 32, "#F7EFDF");
  const btnNine = nineSlice(imgOf("hud.button_frame_9slice"), 8, 8, 6, 6, 96, 32);
  blit(btnNine, button1, 0, 0);
  const divider1 = imgOf("hud.divider");
  const corner1 = imgOf("hud.ornament.corner");
  const icons1 = imgOf("hud.icons.sheet");
  const skeleton1 = createRgba(84, 24, "#F7EFDF");
  fillRect(skeleton1, 0, 0, 84, 24, "#F7EFDF");
  blit(nineSlice(imgOf("hud.skeleton_frame_9slice"), 6, 6, 6, 6, 84, 24), skeleton1, 0, 0);

  const scaledOf = (s) => (scale === 1 ? s : scaleNearest(s, scale));
  const panelS = scaledOf(panel1);
  const chipS = scaledOf(chip1);
  const buttonS = scaledOf(button1);
  const dividerS = scaledOf(divider1);
  const cornerS = scaledOf(scaleNearest(corner1, 2));
  const iconsS = scaledOf(icons1);
  const skeletonS = scaledOf(skeleton1);

  // Layout rows: panel; chip/button/skeleton row; divider/icons/corner row
  const row2H = Math.max(panelS.height, chipS.height * 2, buttonS.height * 2, skeletonS.height * 2);
  const iconRowH = iconsS.height;
  const H = pad + titleH + gap + (panelS.height + labelH + gap) + (row2H + labelH + gap) + (Math.max(dividerS.height, iconRowH, cornerS.height) + labelH) + pad;
  const img = checkerPanel(W, H);
  drawText(img, pad, pad, "HUD CHROME MASTERS - PANEL / CHIP / BUTTON / DIVIDER / ORNAMENT / ICONS / SKELETON", "#2a2118", 2);
  let y = pad + titleH + gap;
  blit(panelS, img, pad, y);
  drawText(img, pad, y + panelS.height + 4, "PAPER/BRASS 9-SLICE PANEL 32x32 (8px corners) stretched to 160x72", "#2a2118", 1);
  y += panelS.height + labelH + gap;
  let x = pad;
  for (const im of [chipS, buttonS, skeletonS]) {
    blit(im, img, x, y);
    x += Math.max(im.width + 14 * scale, 150);
  }
  drawText(img, pad, y + row2H + 4, "CHIP FRAME 24x24 (6px) on brass chip | BUTTON FRAME 32x24 (8/6px) overlay | SKELETON FRAME 24x24 (pending chrome)", "#2a2118", 1);
  y += row2H + labelH + gap;
  x = pad;
  blit(dividerS, img, x, y);
  x += dividerS.width + 14 * scale;
  blit(iconsS, img, x, y);
  x += iconsS.width + 14 * scale;
  blit(cornerS, img, x, y);
  drawText(img, pad, y + Math.max(dividerS.height, iconRowH, cornerS.height) + 4, "DIVIDER 96x8 | ICONS SHEET 5x24 (MIC SHARE RUN-HOME CUSTOMIZE ACCOUNT) | CORNER ORNAMENT 16x16 (2x)", "#2a2118", 1);
  assertPreviewGate(`hud-${scale}x`, img);
  void chipBase;
  void chipFrame;
  return img;
}

function buildPreviews(results) {
  const out = new Map(); // filename -> Buffer
  const byFamily = new Map();
  for (const r of results) {
    const list = byFamily.get(r.family) ?? [];
    list.push(r);
    byFamily.set(r.family, list);
  }
  const scales = [1, 2, 3];
  for (const [family, list] of byFamily) {
    const byId = new Map(list.map((r) => [r.art.id, r]));
    if (family === "character" && byId.has("character.atlas")) {
      const baked = byId.get("character.atlas");
      const characterPreviews = buildCharacterAtlasPreviews(baked);
      for (const [name, bytes] of characterPreviews.entries()) out.set(name, bytes);
      baked._previewMetrics = {
        previewSheets: [...characterPreviews.keys()].filter((n) => n.endsWith(".png")).length,
        walkGifs: [...characterPreviews.keys()].filter((n) => n.endsWith(".gif")).length,
        frameCount: baked.shape.frameCount,
        distinctColors: baked.stats.distinctColors,
        bytes: baked.pngBytes.length,
      };
      continue;
    }
    if (family === "world" && byId.has("world.floor.wood")) {
      for (const k of scales) {
        const sheet = worldPreviewSheet(byId, k);
        out.set(`preview_world-${k}x.png`, encodePng(sheet.width, sheet.height, sheet.data));
      }
      const totalBytes = list.reduce((s, r) => s + r.pngBytes.length, 0);
      for (const r of list) r._previewMetrics = { familyBytes: totalBytes, artifacts: list.length };
      continue;
    }
    if (family === "hud" && byId.has("hud.panel_frame_9slice")) {
      for (const k of scales) {
        const sheet = hudPreviewSheet(byId, k);
        out.set(`preview_hud-${k}x.png`, encodePng(sheet.width, sheet.height, sheet.data));
      }
      const totalBytes = list.reduce((s, r) => s + r.pngBytes.length, 0);
      for (const r of list) r._previewMetrics = { familyBytes: totalBytes, artifacts: list.length };
      continue;
    }
    // Legacy fallback for older singleton-family fixtures (kept for adapter tests).
    for (const baked of list) {
      if (family === "character" && baked.shape.kind === "sheet") {
        const baseline = loadBaselineHeadStrip().slice(0, 8);
        const bakedFrames = imagesForGrid(baked.tokens, baked.shape, baked.palette).slice(0, 8);
        const baseMetrics = artMetrics(baseline);
        const bakeMetrics = artMetrics(bakedFrames);
        const baseStrip = tileGrid(baseline);
        const bakeStrip = tileGrid(bakedFrames);
        for (const k of scales) {
          const sheet = buildPreviewSheet({
            title: "CHARACTER PILOT: LAYERED HEAD SET (FRAMES 0-7)",
            leftTitle: `BASELINE 1X: ${baseMetrics.colors}C / ${baseMetrics.transitions} TONAL EDGES`,
            leftImg: baseStrip,
            rightTitle: `BAKED 4X LAYERED MASTER: ${bakeMetrics.colors}C / ${bakeMetrics.transitions} TONAL EDGES`,
            rightImg: bakeStrip,
            scale: k,
          });
          out.set(`pilot-character-${k}x.png`, encodePng(sheet.width, sheet.height, sheet.data));
        }
        baked._previewMetrics = {
          baseline: baseMetrics,
          baked: bakeMetrics,
          transitionsDelta: bakeMetrics.transitions - baseMetrics.transitions,
        };
      } else if (family === "world" && baked.shape.kind === "tile") {
        const baseline = baselineFloorTile();
        const bakedTileImg = gridToImage(baked.tokens, baked.shape.outW, baked.shape.outH, baked.palette);
        const baseMetrics = artMetrics([baseline]);
        const bakeMetrics = artMetrics([bakedTileImg]);
        const tile3x = (tileImg) => {
          const img = checkerPanel(tileImg.width * 3 + 8, tileImg.height * 3 + 8);
          for (let y = 0; y < 3; y++) {
            for (let x = 0; x < 3; x++) {
              blit(tileImg, img, 2 + x * (tileImg.width + 1), 2 + y * (tileImg.height + 1));
            }
          }
          return img;
        };
        const baseTiled = tile3x(baseline);
        const bakeTiled = tile3x(bakedTileImg);
        for (const k of scales) {
          const sheet = buildPreviewSheet({
            title: "WORLD PILOT: WOOD FLOOR TILE 64X64 (3X3 SEAMLESS REPEAT)",
            leftTitle: `BASELINE 1X CODE-DRAWN PLANK: ${baseMetrics.colors}C / ${baseMetrics.transitions} EDGES`,
            leftImg: baseTiled,
            rightTitle: `BAKED 4X BASE+GRAIN: ${bakeMetrics.colors}C / ${bakeMetrics.transitions} EDGES`,
            rightImg: bakeTiled,
            scale: k,
          });
          out.set(`pilot-world-${k}x.png`, encodePng(sheet.width, sheet.height, sheet.data));
        }
        baked._previewMetrics = {
          baseline: baseMetrics,
          baked: bakeMetrics,
          transitionsDelta: bakeMetrics.transitions - baseMetrics.transitions,
        };
      } else if (family === "hud" && baked.shape.kind === "nine-slice") {
        const meta = baked.metadata;
        const slice = meta.slice ?? { left: 8, right: 8, top: 8, bottom: 8 };
        const bakedPanel = gridToImage(baked.tokens, baked.shape.outW, baked.shape.outH, baked.palette);
        const bakedStretched = nineSlice(bakedPanel, slice.left, slice.right, slice.top, slice.bottom, 96, 48);
        const baseStretched = baselinePanel(96, 48);
        const baseMetrics = artMetrics([baseStretched]);
        const bakeMetrics = artMetrics([bakedStretched]);
        for (const k of scales) {
          const sheet = buildPreviewSheet({
            title: "HUD PILOT: PAPER/BRASS 9-SLICE PANEL FRAME 32X32",
            leftTitle: `BASELINE 1X FLAT PANEL: ${baseMetrics.colors}C / ${baseMetrics.transitions} EDGES`,
            leftImg: baseStretched,
            rightTitle: `BAKED 4X BASE+ORNAMENT 9-SLICE: ${bakeMetrics.colors}C / ${bakeMetrics.transitions} EDGES`,
            rightImg: bakedStretched,
            scale: k,
          });
          out.set(`pilot-hud-${k}x.png`, encodePng(sheet.width, sheet.height, sheet.data));
        }
        baked._previewMetrics = {
          baseline: baseMetrics,
          baked: bakeMetrics,
          transitionsDelta: bakeMetrics.transitions - baseMetrics.transitions,
          slice,
        };
      }
    }
  }
  return out;
}

function writePreviews(previews, previewDir, { write }) {
  const writes = [];
  for (const [name, bytes] of [...previews.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const file = path.join(previewDir, name);
    writes.push({ file, data: bytes, kind: "binary" });
    if (write) writeAtomicIfChanged(file, bytes);
  }
  return writes;
}

// --------------------------------------------------------------------------
// Measurement / baseline report
// --------------------------------------------------------------------------
function measureOnce(family) {
  const start = process.hrtime.bigint();
  const out = bakeAll({ family, outputDir: null, previewDir: null });
  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  return { out, elapsedMs };
}

export function measureBaseline({ family, reps = 5 } = {}) {
  const runs = [];
  let first = null;
  for (let i = 0; i < reps; i++) {
    const r = measureOnce(family);
    if (!first) first = r.out;
    runs.push(r.elapsedMs);
  }
  const families = discoverFamilies(family);
  const famDir = new Map(families.map((f) => [f.family, f.dir]));
  const componentMasters = new Map();
  for (const comp of first.components) {
    const dir = famDir.get(comp.family);
    if (!comp.art?.layers) continue;
    componentMasters.set(
      comp.art.id,
      comp.art.layers.reduce((sum, l) => sum + fs.statSync(path.join(dir, l.file)).size, 0)
    );
  }
  const artifacts = first.results.map((r) => {
    let masterBytes = 0;
    if (r.assembly && Array.isArray(r.metadata.layerRoles)) {
      for (const role of r.metadata.layerRoles) {
        masterBytes += componentMasters.get(role.artifact) ?? 0;
      }
    } else if (r.art?.layers) {
      const dir = famDir.get(r.family);
      masterBytes = r.art.layers.reduce((sum, l) => sum + fs.statSync(path.join(dir, l.file)).size, 0);
    }
    const runtimeBytes = r.pngBytes.length + Buffer.byteLength(r.metaText);
    return {
      id: r.art.id,
      family: r.family,
      deliveryClass: r.art.deliveryClass,
      imageBytes: r.pngBytes.length,
      metaBytes: Buffer.byteLength(r.metaText),
      totalRuntimeBytes: runtimeBytes,
      masterBytes,
      layerCount: r.assembly ? (r.metadata.layerRoles?.length ?? 0) : (r.art.layers?.length ?? 0),
      supersample: r.shape.scale,
      metrics: r._previewMetrics ?? {},
    };
  });
  const sortedTimes = [...runs].sort((a, b) => a - b);
  const byFamily = {};
  const byDeliveryClass = {};
  for (const a of artifacts) {
    const f = (byFamily[a.family] ??= { artifacts: 0, bytes: 0 });
    f.artifacts++;
    f.bytes += a.totalRuntimeBytes;
    const d = (byDeliveryClass[a.deliveryClass] ??= { artifacts: 0, bytes: 0 });
    d.artifacts++;
    d.bytes += a.totalRuntimeBytes;
  }
  const report = {
    schema: "voffice-bake-baseline/1",
    measuredAt: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    bakeVersion: BAKE_VERSION,
    runs: reps,
    totalMsRuns: runs.map((n) => Number(n.toFixed(2))),
    medianMs: Number(sortedTimes[Math.floor(sortedTimes.length / 2)].toFixed(2)),
    artifacts,
    byFamily,
    byDeliveryClass,
    totals: {
      artifacts: artifacts.length,
      componentLayerSets: first.components.length,
      runtimeBytes: artifacts.reduce((s, a) => s + a.totalRuntimeBytes, 0),
      imageBytes: artifacts.reduce((s, a) => s + a.imageBytes, 0),
      metaBytes: artifacts.reduce((s, a) => s + a.metaBytes, 0),
      masterBytes: artifacts.reduce((s, a) => s + a.masterBytes, 0),
    },
  };
  const text = prettyMeta(report);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, text);
  return report;
}

// --------------------------------------------------------------------------
// CLI
// --------------------------------------------------------------------------
function parseArgs(argv) {
  const args = argv.slice(2);
  const opts = { check: false, write: false, measure: false, family: undefined, outputDir: OUTPUT_DIR, previewDir: PREVIEW_DIR };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--check") opts.check = true;
    else if (a === "--write") opts.write = true;
    else if (a === "--measure") opts.measure = true;
    else if (a === "--family") {
      opts.family = args[++i];
      if (!opts.family) {
        console.error("--family requires a value");
        process.exit(2);
      }
    } else if (a === "--help" || a === "-h") {
      console.log(
        "usage: node scripts/bake_art.mjs [--family <name>] [--check] [--measure]"
      );
      process.exit(0);
    } else {
      console.error(`unknown argument ${a}`);
      process.exit(2);
    }
  }
  return opts;
}

function runCli(argv) {
  const opts = parseArgs(argv);
  if (opts.measure) {
    const report = measureBaseline({ family: opts.family });
    console.log(
      `bake baseline: ${report.artifacts.length} artifacts, runtime ${report.totals.runtimeBytes} bytes ` +
        `(images ${report.totals.imageBytes}, meta ${report.totals.metaBytes}), masters ${report.totals.masterBytes} bytes; ` +
        `median ${report.medianMs} ms over ${report.runs} runs`
    );
    for (const a of report.artifacts) {
      console.log(
        `  ${a.id} [${a.deliveryClass}] image=${a.imageBytes}B meta=${a.metaBytes}B masters=${a.masterBytes}B`
      );
    }
    return;
  }
  if (opts.check) {
    // Always derive the full manifest so a partial-family check still
    // validates the committed delivery manifest as a whole.
    const baked = bakeAll({ family: undefined, outputDir: opts.outputDir, previewDir: opts.previewDir });
    const runtimeWrites = writeRuntimeOutputs(baked.results, baked.manifest, opts.outputDir, {
      write: false,
    });
    const previewWrites = writePreviews(baked.previews, opts.previewDir, { write: false });
    const drift = [];
    for (const w of [...runtimeWrites, ...previewWrites]) {
      if (!fs.existsSync(w.file)) {
        drift.push(`${path.relative(ROOT, w.file)}: missing`);
        continue;
      }
      const actual = fs.readFileSync(w.file);
      const expected = Buffer.isBuffer(w.data) ? w.data : Buffer.from(w.data);
      if (!actual.equals(expected)) drift.push(`${path.relative(ROOT, w.file)}: drifted from deterministic bake`);
    }
    if (drift.length) {
      console.error("bake_art check FAILED:");
      for (const d of drift) console.error(`  - ${d}`);
      process.exit(1);
    }
    const gateSummary = baked.results.map(
      (r) => `${r.art.id}[${r.art.deliveryClass}] ${r.stats.distinctColors}c/${r.shape.outW}x${r.shape.outH} ${r.pngBytes.length}B`
    );
    console.log(`bake_art check OK: ${baked.results.length} artifacts, deterministic, 0 partial-alpha, <=256 colours`);
    for (const line of gateSummary) console.log(`  ${line}`);
    return;
  }

  const baked = bakeAll({ family: opts.family, outputDir: opts.outputDir, previewDir: opts.previewDir });
  const manifestObj = opts.family ? mergeFamilyManifest(baked.manifest, opts.outputDir) : baked.manifest;
  const runtimeWrites = writeRuntimeOutputs(baked.results, manifestObj, opts.outputDir, { write: true });
  const previewWrites = writePreviews(baked.previews, opts.previewDir, { write: true });
  console.log(
    `baked ${baked.results.length} artifacts across ${new Set(baked.results.map((r) => r.family)).size} families`
  );
  for (const r of baked.results) {
    console.log(
      `  wrote ${r.art.runtime.image} (${r.shape.outW}x${r.shape.outH}, ${r.pngBytes.length}B, ` +
        `${r.stats.distinctColors} colours, ${r.art.deliveryClass})`
    );
  }
  void runtimeWrites;
  console.log(`manifest: ${path.relative(ROOT, path.join(opts.outputDir, "manifest.json"))}`);
  console.log(`previews: ${previewWrites.length} files → ${path.relative(ROOT, opts.previewDir)}/`);
}

export function mergeFamilyManifest(newManifest, outputDir) {
  const manifestPath = path.join(outputDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return newManifest;
  let existing;
  try {
    existing = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    // PIPE-6: never silently drop the other families' records when the
    // existing delivery manifest is corrupt.
    throw new BakeError(`existing delivery manifest is corrupt (${manifestPath}): ${err.message}`);
  }
  if (existing.schema !== newManifest.schema) {
    throw new BakeError(
      `existing delivery manifest schema ${String(existing.schema)} != ${newManifest.schema}`
    );
  }
  if (!Array.isArray(existing.artifacts)) {
    throw new BakeError(`existing delivery manifest has no artifacts array (${manifestPath})`);
  }
  const incomingIds = new Set(newManifest.artifacts.map((a) => a.id));
  const incomingFamilies = new Set(newManifest.artifacts.map((a) => a.family));
  const kept = existing.artifacts.filter(
    (a) => !incomingFamilies.has(a.family) && !incomingIds.has(a.id)
  );
  const mergedArtifacts = [...kept, ...newManifest.artifacts].sort((a, b) => a.id.localeCompare(b.id));
  const byClass = {};
  for (const cls of DELIVERY_CLASSES) {
    byClass[cls] = mergedArtifacts.filter((a) => a.deliveryClass === cls).map((a) => a.id);
  }
  return {
    ...newManifest,
    artifacts: mergedArtifacts,
    byClass,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  try {
    runCli(process.argv);
  } catch (e) {
    if (e instanceof BakeError) {
      console.error(`bake_art error: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}

export { BakeError, validateManifest as validateManifestForTest };
export const __internals = {
  quantiseLayer,
  applyOutsideOutline,
  decodePng,
  encodePng,
  canonical,
  sha256Hex,
  writeAtomicIfChanged,
  writeRuntimeOutputs,
  writePreviews,
};
