// Runtime module for a baked Character pack.
//
// The pack validates its fetched runtime index, owns style-set/frame addressing,
// palette derivation and the lazy cell cache, and exposes composable cells
// without leaking raw baked metadata. The compile-time catalog lives in
// `catalog.ts`; this module only carries the baked framing and pixel payload.

import {
  CHARACTER_CATALOG,
  CHARACTER_CATALOG_SHA256,
  CHARACTER_COMPOSED_FRAME_COUNT,
  CHARACTER_FRAME_HEIGHT,
  CHARACTER_FRAME_WIDTH,
  CHARACTER_FRAMES,
  CHARACTER_LOCAL_FRAME_COUNT,
  paletteByGroup,
  type CharacterLook,
  type CharacterPaletteGroup,
} from "./catalog";
import { MAP_CHARACTER_ERRORS } from "../mapMessages";
import {
  createPixelBuffer,
  packColor,
  type PackedColor,
  type PixelBuffer,
} from "../stack/raster";

export type CharacterLayerPart = "head" | "top" | "bottom" | "shoes" | "glasses" | "hat";

export interface CharacterPack {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly standAnchorRow: number;
  readonly sitContactRow: number;
  /** Resolve one local-frame cell for a look part; null for an unequipped accessory. */
  cellForLook(look: CharacterLook, layer: CharacterLayerPart, localFrame: number): PixelBuffer | null;
  /** Packed opaque base-palette colour for a token (e.g. ink, eyeDark). */
  baseColor(token: string): PackedColor;
  /** Packed-colour remap for all catalog palette groups selected by the look. */
  recolorMapFor(look: CharacterLook): ReadonlyMap<PackedColor, PackedColor>;
}

/** Structured failure for malformed fetched Character pack data. */
export class CharacterPackError extends Error {
  readonly field: string;
  constructor(field: string, detail: string) {
    super(MAP_CHARACTER_ERRORS.invalidCharacterPack(field, detail));
    this.name = "CharacterPackError";
    this.field = field;
  }
}

interface HeadLayer {
  readonly gender: string;
  readonly hair: number;
  readonly eyes: number;
  readonly base: number;
}

interface StyleLayerSet {
  readonly gender?: string;
  readonly style: number;
  readonly base: number;
}

interface AccessoryLayerSet {
  readonly kind: "glasses" | "hat";
  readonly style: number;
  readonly base: number;
}

interface PackIndex {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly width: number;
  readonly height: number;
  readonly cols: number;
  readonly frameMap: readonly number[];
  readonly heads: readonly HeadLayer[];
  readonly tops: readonly StyleLayerSet[];
  readonly bottoms: readonly StyleLayerSet[];
  readonly shoes: readonly StyleLayerSet[];
  readonly accessories: readonly AccessoryLayerSet[];
  readonly standAnchorRow: number;
  readonly sitContactRow: number;
  readonly basePalette: ReadonlyMap<string, PackedColor>;
}

type RgbTuple = readonly [number, number, number];

// Composition always needs ink, and barista blinking reads eyeDark via baseColor.
const REQUIRED_BASE_TOKENS = ["ink", "eyeDark"] as const;

function fail(field: string, detail: string): never {
  throw new CharacterPackError(field, detail);
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(field, "must be an object");
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) fail(field, "must be an array");
  return value;
}

function intField(
  record: Record<string, unknown>,
  key: string,
  field: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER
): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    fail(`${field}.${key}`, `must be an integer in ${min}..${max}`);
  }
  return value;
}

function stringField(record: Record<string, unknown>, key: string, field: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    fail(`${field}.${key}`, "must be a non-empty string");
  }
  return value;
}

function rgb(value: unknown, field: string): RgbTuple {
  const arr = asArray(value, field);
  if (arr.length !== 3) fail(field, "must contain three 8-bit channels");
  const out = arr.map((channel, i) => {
    if (typeof channel !== "number" || !Number.isInteger(channel) || channel < 0 || channel > 255) {
      fail(`${field}[${i}]`, "channel must be an integer in 0..255");
    }
    return channel;
  });
  return [out[0]!, out[1]!, out[2]!];
}

function readPalette(value: unknown, field: string): Record<string, RgbTuple> {
  const raw = asRecord(value, field);
  const out: Record<string, RgbTuple> = {};
  for (const [token, entry] of Object.entries(raw)) {
    if (!token) fail(field, "palette token must not be empty");
    out[token] = rgb(entry, `${field}.${token}`);
  }
  return out;
}

function palettesEqual(a: Record<string, RgbTuple>, b: Record<string, RgbTuple>): boolean {
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i]!;
    if (key !== bKeys[i]) return false;
    const ca = a[key]!;
    const cb = b[key]!;
    if (ca[0] !== cb[0] || ca[1] !== cb[1] || ca[2] !== cb[2]) return false;
  }
  return true;
}

function readLayerBase(
  record: Record<string, unknown>,
  field: string,
  frameCount: number,
  seenBases: Set<number>
): number {
  const base = intField(record, "base", field, 0, frameCount - CHARACTER_LOCAL_FRAME_COUNT);
  if (base % CHARACTER_LOCAL_FRAME_COUNT !== 0) {
    fail(`${field}.base`, `must align to ${CHARACTER_LOCAL_FRAME_COUNT}-frame layer sets`);
  }
  if (seenBases.has(base)) fail(`${field}.base`, `duplicate layer base ${base}`);
  seenBases.add(base);
  return base;
}

function readHeads(
  value: unknown,
  frameCount: number,
  seenBases: Set<number>
): HeadLayer[] {
  const raw = asArray(value, "heads");
  if (raw.length === 0) fail("heads", "must not be empty");
  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const field = `heads[${i}]`;
    const record = asRecord(entry, field);
    const gender = stringField(record, "gender", field);
    const hair = intField(record, "hair", field, 0);
    const eyes = intField(record, "eyes", field, 0);
    const base = readLayerBase(record, field, frameCount, seenBases);
    const key = `${gender}/${hair}/${eyes}`;
    if (seen.has(key)) fail(field, `duplicate head layer set ${key}`);
    seen.add(key);
    return { gender, hair, eyes, base };
  });
}

function readStyleSets(
  value: unknown,
  fieldName: string,
  frameCount: number,
  seenBases: Set<number>
): StyleLayerSet[] {
  const raw = asArray(value, fieldName);
  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const field = `${fieldName}[${i}]`;
    const record = asRecord(entry, field);
    const gender =
      record.gender === undefined ? undefined : stringField(record, "gender", field);
    const style = intField(record, "style", field, 0);
    const base = readLayerBase(record, field, frameCount, seenBases);
    const key = `${gender ?? "*"}/${style}`;
    if (seen.has(key)) fail(field, `duplicate ${fieldName} layer set ${key}`);
    seen.add(key);
    return gender === undefined ? { style, base } : { gender, style, base };
  });
}

function readAccessories(
  value: unknown,
  frameCount: number,
  seenBases: Set<number>
): AccessoryLayerSet[] {
  const raw = asArray(value, "accessories");
  const seen = new Set<string>();
  return raw.map((entry, i) => {
    const field = `accessories[${i}]`;
    const record = asRecord(entry, field);
    const kind = record.kind;
    if (kind !== "glasses" && kind !== "hat") {
      fail(`${field}.kind`, 'must be "glasses" or "hat"');
    }
    const style = intField(record, "style", field, 1);
    const base = readLayerBase(record, field, frameCount, seenBases);
    const key = `${kind}/${style}`;
    if (seen.has(key)) fail(field, `duplicate accessory layer set ${key}`);
    seen.add(key);
    return { kind, style, base };
  });
}

function validateFrameLayout(value: unknown): void {
  const frames = asRecord(value, "frames");
  for (const dir of ["S", "N", "E", "W"] as const) {
    const expected = CHARACTER_FRAMES[dir];
    const field = `frames.${dir}`;
    const set = asRecord(frames[dir], field);
    const stand = intField(set, "stand", field, 0, CHARACTER_COMPOSED_FRAME_COUNT - 1);
    if (stand !== expected.stand) fail(`${field}.stand`, `expected ${expected.stand}, got ${stand}`);
    const walkRaw = asArray(set.walk, `${field}.walk`);
    if (walkRaw.length !== expected.walk.length) {
      fail(`${field}.walk`, `expected ${expected.walk.length} entries, got ${walkRaw.length}`);
    }
    walkRaw.forEach((entry, i) => {
      if (entry !== expected.walk[i]) {
        fail(`${field}.walk[${i}]`, `expected ${expected.walk[i]}, got ${String(entry)}`);
      }
    });
  }
  for (const key of ["sitS", "sitN", "sitE", "sitW"] as const) {
    const got = intField(frames, key, "frames", 0, CHARACTER_COMPOSED_FRAME_COUNT - 1);
    if (got !== CHARACTER_FRAMES[key]) {
      fail(`frames.${key}`, `expected ${CHARACTER_FRAMES[key]}, got ${got}`);
    }
  }
}

function validateCatalogPalettes(basePalette: Record<string, RgbTuple>): void {
  const groupNames = Object.keys(CHARACTER_CATALOG.groups) as CharacterPaletteGroup[];
  for (const groupName of groupNames) {
    const group = CHARACTER_CATALOG.groups[groupName];
    if (!group || !Array.isArray(group.keys) || !Array.isArray(group.palettes)) {
      fail("catalog", `group ${groupName} is malformed`);
    }
    for (const key of group.keys) {
      if (!(key in basePalette)) {
        fail("basePalette", MAP_CHARACTER_ERRORS.paletteKeyMissing(groupName, key));
      }
    }
    for (const palette of group.palettes) {
      if (!palette || palette.ramp.length !== group.keys.length) {
        fail(
          "catalog",
          MAP_CHARACTER_ERRORS.paletteRampMismatch(
            groupName,
            palette?.id ?? "",
            palette?.ramp.length ?? 0,
            group.keys.length
          )
        );
      }
      palette.ramp.forEach((entry, i) => rgb(entry, `catalog.${groupName}.${palette.id}[${i}]`));
    }
  }
  for (const token of REQUIRED_BASE_TOKENS) {
    if (!(token in basePalette)) {
      fail("basePalette", MAP_CHARACTER_ERRORS.basePaletteMissingToken(token));
    }
  }
}

function validateIndex(rawIndex: unknown): PackIndex {
  const root = asRecord(rawIndex, "index");
  if (root.schema !== "voffice-baked-art/1") {
    fail("schema", `unsupported schema ${String(root.schema)}`);
  }
  if (root.kind !== "cell-atlas") fail("kind", `expected cell-atlas, got ${String(root.kind)}`);
  if (root.catalogSha256 !== CHARACTER_CATALOG_SHA256) {
    fail("catalogSha256", "does not match the compiled Character catalog");
  }

  const frameW = intField(root, "frameW", "index", 1);
  const frameH = intField(root, "frameH", "index", 1);
  if (frameW !== CHARACTER_FRAME_WIDTH || frameH !== CHARACTER_FRAME_HEIGHT) {
    fail(
      "frameW/frameH",
      MAP_CHARACTER_ERRORS.cellSizeMismatch(
        frameW,
        frameH,
        CHARACTER_FRAME_WIDTH,
        CHARACTER_FRAME_HEIGHT
      )
    );
  }
  const width = intField(root, "width", "index", 1);
  const height = intField(root, "height", "index", 1);
  const cols = intField(root, "cols", "index", 1);
  const rows = intField(root, "rows", "index", 1);
  if (width !== frameW * cols) fail("width", `expected frameW * cols = ${frameW * cols}, got ${width}`);
  const frameCount = intField(root, "frameCount", "index", 1);
  const packedFrameCount = intField(root, "packedFrameCount", "index", 1, frameCount);
  if (rows !== Math.ceil(packedFrameCount / cols)) {
    fail("rows", `expected ceil(${packedFrameCount}/${cols}) = ${Math.ceil(packedFrameCount / cols)}`);
  }
  if (height !== frameH * rows) fail("height", `expected frameH * rows = ${frameH * rows}, got ${height}`);

  const seenBases = new Set<number>();
  const heads = readHeads(root.heads, frameCount, seenBases);
  const tops = readStyleSets(root.tops, "tops", frameCount, seenBases);
  const bottoms = readStyleSets(root.bottoms, "bottoms", frameCount, seenBases);
  const shoes = readStyleSets(root.shoes, "shoes", frameCount, seenBases);
  const accessories = readAccessories(root.accessories, frameCount, seenBases);
  const layerSets = heads.length + tops.length + bottoms.length + shoes.length + accessories.length;
  if (frameCount !== layerSets * CHARACTER_LOCAL_FRAME_COUNT) {
    fail(
      "frameCount",
      `${layerSets} layer sets x ${CHARACTER_LOCAL_FRAME_COUNT} = ${layerSets * CHARACTER_LOCAL_FRAME_COUNT}, got ${frameCount}`
    );
  }

  const frameMapRaw = asArray(root.frameMap, "frameMap");
  if (frameMapRaw.length !== frameCount) {
    fail("frameMap", `expected ${frameCount} entries, got ${frameMapRaw.length}`);
  }
  const frameMap = frameMapRaw.map((entry, i) => {
    if (
      typeof entry !== "number" ||
      !Number.isInteger(entry) ||
      entry < 0 ||
      entry >= packedFrameCount
    ) {
      fail(`frameMap[${i}]`, `packed index must be in 0..${packedFrameCount - 1}`);
    }
    return entry;
  });

  const standAnchorRow = intField(root, "standAnchorRow", "index", 0, frameH - 1);
  const sitContactRow = intField(root, "sitContactRow", "index", 0, frameH - 1);
  validateFrameLayout(root.frames);

  const basePalette = readPalette(root.basePalette, "basePalette");
  const palette = readPalette(root.palette, "palette");
  if (!palettesEqual(basePalette, palette)) fail("palette", "must match basePalette");
  validateCatalogPalettes(basePalette);

  const basePalettePacked = new Map<string, PackedColor>();
  for (const [token, [r, g, b]] of Object.entries(basePalette)) {
    basePalettePacked.set(token, packColor([r, g, b]));
  }

  return {
    frameWidth: frameW,
    frameHeight: frameH,
    width,
    height,
    cols,
    frameMap,
    heads,
    tops,
    bottoms,
    shoes,
    accessories,
    standAnchorRow,
    sitContactRow,
    basePalette: basePalettePacked,
  };
}

function headBase(look: CharacterLook, heads: readonly HeadLayer[]): number {
  const exact = heads.find(
    (h) => h.gender === look.gender && h.hair === look.hairStyle && h.eyes === look.eyeStyle
  );
  if (exact) return exact.base;
  const fallback = heads.find((h) => h.hair === look.hairStyle && h.eyes === look.eyeStyle);
  if (!fallback) {
    throw new Error(MAP_CHARACTER_ERRORS.missingHeadLayer(look.hairStyle, look.eyeStyle));
  }
  return fallback.base;
}

function styleBase(
  layers: readonly StyleLayerSet[],
  style: number,
  gender: string | undefined,
  missing: () => Error
): number {
  if (gender) {
    const exact = layers.find((x) => x.gender === gender && x.style === style);
    if (exact) return exact.base;
  }
  const item = layers.find((x) => x.style === style);
  if (!item) throw missing();
  return item.base;
}

function accessoryBase(
  accessories: readonly AccessoryLayerSet[],
  kind: "glasses" | "hat",
  style: number
): number {
  const item = accessories.find((a) => a.kind === kind && a.style === style);
  if (!item) throw new Error(MAP_CHARACTER_ERRORS.missingAccessoryLayer(kind, style));
  return item.base;
}

/** Validate a fetched runtime index + decoded sheet and build the Character pack seam. */
export function createCharacterPack(rawIndex: unknown, sheet: PixelBuffer): CharacterPack {
  const index = validateIndex(rawIndex);
  if (sheet.width !== index.width || sheet.height !== index.height) {
    fail(
      "sheet",
      MAP_CHARACTER_ERRORS.sheetSizeMismatch(sheet.width, sheet.height, index.width, index.height)
    );
  }

  const cells = new Map<number, PixelBuffer>();
  const getCell = (frameIndex: number): PixelBuffer => {
    const packedIndex = index.frameMap[frameIndex]!;
    const hit = cells.get(packedIndex);
    if (hit) return hit;
    const sx = (packedIndex % index.cols) * index.frameWidth;
    const sy = Math.floor(packedIndex / index.cols) * index.frameHeight;
    const cell = createPixelBuffer(index.frameWidth, index.frameHeight, 0);
    const rowWidth = index.frameWidth;
    for (let y = 0; y < index.frameHeight; y++) {
      const srcRow = (sy + y) * sheet.width + sx;
      const dstRow = y * rowWidth;
      for (let x = 0; x < rowWidth; x++) {
        cell.data[dstRow + x] = sheet.data[srcRow + x]!;
      }
    }
    cells.set(packedIndex, cell);
    return cell;
  };

  const layerBase = (
    look: CharacterLook,
    layer: "head" | "top" | "bottom" | "shoes" | "glasses" | "hat"
  ): number | null => {
    switch (layer) {
      case "head":
        return headBase(look, index.heads);
      case "top":
        return styleBase(index.tops, look.topStyle, look.gender, () =>
          new Error(MAP_CHARACTER_ERRORS.missingTopLayer(look.topStyle))
        );
      case "bottom":
        return styleBase(index.bottoms, look.bottomStyle, look.gender, () =>
          new Error(MAP_CHARACTER_ERRORS.missingBottomLayer(look.bottomStyle))
        );
      case "shoes":
        return styleBase(index.shoes, look.shoeStyle, look.gender, () =>
          new Error(MAP_CHARACTER_ERRORS.missingShoeLayer(look.shoeStyle))
        );
      case "glasses":
        return look.glassesStyle
          ? accessoryBase(index.accessories, "glasses", look.glassesStyle)
          : null;
      case "hat":
        return look.hatStyle ? accessoryBase(index.accessories, "hat", look.hatStyle) : null;
    }
  };

  return {
    frameWidth: index.frameWidth,
    frameHeight: index.frameHeight,
    standAnchorRow: index.standAnchorRow,
    sitContactRow: index.sitContactRow,

    cellForLook(look, layer, localFrame): PixelBuffer | null {
      if (
        !Number.isInteger(localFrame) ||
        localFrame < 0 ||
        localFrame >= CHARACTER_COMPOSED_FRAME_COUNT
      ) {
        throw new RangeError(
          MAP_CHARACTER_ERRORS.localFrameOutOfRange(CHARACTER_COMPOSED_FRAME_COUNT - 1, localFrame)
        );
      }
      const base = layerBase(look, layer);
      return base === null ? null : getCell(base + localFrame);
    },

    baseColor(token): PackedColor {
      const color = index.basePalette.get(token);
      if (color === undefined) {
        throw new Error(MAP_CHARACTER_ERRORS.basePaletteMissingToken(token));
      }
      return color;
    },

    recolorMapFor(look): ReadonlyMap<PackedColor, PackedColor> {
      const map = new Map<PackedColor, PackedColor>();
      const groupNames = Object.keys(CHARACTER_CATALOG.groups) as CharacterPaletteGroup[];
      for (const groupName of groupNames) {
        const group = CHARACTER_CATALOG.groups[groupName];
        if (!group) continue;
        const palette = paletteByGroup(groupName, look[groupName]);
        if (!palette) {
          throw new Error(MAP_CHARACTER_ERRORS.unknownGroupPalette(groupName, look[groupName]));
        }
        group.keys.forEach((key, i) => {
          const src = index.basePalette.get(key);
          if (src === undefined) {
            throw new Error(MAP_CHARACTER_ERRORS.paletteKeyMissing(groupName, key));
          }
          const ramp = palette.ramp[i];
          if (!ramp) throw new Error(MAP_CHARACTER_ERRORS.paletteRampMissing(groupName, palette.id, i));
          map.set(src, packColor([ramp[0]!, ramp[1]!, ramp[2]!]));
        });
      }
      return map;
    },
  };
}
