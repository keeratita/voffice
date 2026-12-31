// Character catalog + look model.
//
// The baked character atlas metadata carries the canonical catalog
// (`art/hero/customization.json` -> `character.customization`): option lists,
// style ids/names, palette ramps, gender gating, presets and layer set bases.
// The client never duplicates those lists; the HUD customizer, compositor and
// look validation all read from this single module.
//
// Wire representation: the server's existing `style` field accepts
// `[A-Za-z0-9_-]{1,32}` and treats it opaquely. A layered Character look is
// packed into a deterministic 55-bit BigInt value rendered as `c3<base36>`
// (≤13 chars). Legacy 43-bit `c1<base36>` and 53-bit `c2<base36>` tokens
// continue to decode so existing saved looks stay compatible; unknown tokens
// fall back to default.

import characterSheetJson from "../../assets/baked/character/character_sheet.json";
import { MAP_CHARACTER_ERRORS } from "../mapMessages";

export interface CharacterPaletteDef {
  id: string;
  name: string;
  ramp: number[][];
}

export interface CharacterGroupDef {
  keys: string[];
  swatchIndex: number;
  palettes: CharacterPaletteDef[];
}

export interface CharacterGenderDef {
  id: string;
  name: string;
  hairStyles: number[];
}

export interface CharacterStyleDef {
  id: string;
  name: string;
  genders?: string[];
}

export interface CharacterPresetDef {
  id: string;
  name: string;
  swatch: number[];
  gender: string;
  hairStyle: number;
  hair: string;
  eyeStyle: number;
  eyes: string;
  topStyle: number;
  top: string;
  bottomStyle: number;
  bottom: string;
  shoeStyle: number;
  shoes: string;
  skin: string;
  glassesStyle: number;
  glasses: string;
  hatStyle: number;
  hat: string;
}

export type CharacterPaletteGroup =
  "hair" | "top" | "bottom" | "shoes" | "eyes" | "skin" | "glasses" | "hat";

export interface CharacterCatalog {
  genders: CharacterGenderDef[];
  hairStyles: { id: string; name: string }[];
  eyeStyles: { id: string; name: string }[];
  shoeStyles: { id: string; name: string }[];
  glassesStyles: { id: string; name: string }[];
  hatStyles: { id: string; name: string }[];
  groups: Record<CharacterPaletteGroup, CharacterGroupDef>;
  presets: CharacterPresetDef[];
  topStyles: CharacterStyleDef[];
  bottomStyles: { id: string; name: string }[];
}

export interface CharacterHeadSet {
  gender: string;
  hair: number;
  eyes: number;
  base: number;
}

export interface CharacterStyleLayerSet {
  gender?: string;
  style: number;
  id: string;
  name: string;
  base: number;
}

export interface CharacterAccessoryLayerSet {
  kind: "glasses" | "hat";
  style: number;
  name: string;
  base: number;
}

export interface CharacterFrameSet {
  stand: number;
  walk: number[];
}

export interface CharacterFrames {
  S: CharacterFrameSet;
  N: CharacterFrameSet;
  E: CharacterFrameSet;
  W: CharacterFrameSet;
  sitS: number;
  sitN: number;
  sitE: number;
  sitW: number;
}

export interface CharacterSheetMeta {
  schema: string;
  artifact: string;
  kind: string;
  deliveryClass: string;
  width: number;
  height: number;
  frameW: number;
  frameH: number;
  cols: number;
  rows: number;
  frameCount: number;
  packedFrameCount?: number;
  frameMap?: number[];
  basePalette: Record<string, [number, number, number]>;
  heads: CharacterHeadSet[];
  tops: CharacterStyleLayerSet[];
  bottoms: CharacterStyleLayerSet[];
  shoes: CharacterStyleLayerSet[];
  accessories: CharacterAccessoryLayerSet[];
  frames: CharacterFrames;
  standAnchorRow: number;
  sitContactRow: number;
  customization: CharacterCatalog;
}

export type CharacterGender = "masc" | "fem";

export interface CharacterLook {
  gender: string;
  hairStyle: number;
  hair: string;
  eyeStyle: number;
  eyes: string;
  topStyle: number;
  top: string;
  bottomStyle: number;
  bottom: string;
  shoeStyle: number;
  shoes: string;
  skin: string;
  glassesStyle: number;
  glasses: string;
  hatStyle: number;
  hat: string;
}

/** Canonical baked atlas metadata (static JSON import — never masters/HD). */
export const CHARACTER_META = characterSheetJson as unknown as CharacterSheetMeta;

/** Canonical catalog embedded in the baked atlas metadata. */
export const CHARACTER_CATALOG: CharacterCatalog = CHARACTER_META.customization;

export const CHARACTER_FRAME_WIDTH = CHARACTER_META.frameW;
export const CHARACTER_FRAME_HEIGHT = CHARACTER_META.frameH;
export const CHARACTER_ATLAS_COLS = CHARACTER_META.cols;
export const CHARACTER_LOCAL_FRAME_COUNT = 40;
/** Baked side-seated local frames (east/west profile sitting with directional
 * thighs, knees, shoes, and lap-resting arm). */
export const CHARACTER_SEATED_EAST_FRAME = CHARACTER_META.frames.sitE;
export const CHARACTER_SEATED_WEST_FRAME = CHARACTER_META.frames.sitW;
export const CHARACTER_COMPOSED_FRAME_COUNT = CHARACTER_LOCAL_FRAME_COUNT;
/** Historical shift constant retained for any external callers; side-seated
 * frames are now baked directly at sitContactRow in the 40-frame atlas. */
export const CHARACTER_SIDE_SIT_TORSO_SHIFT_Y = 4;

const GROUP_ORDER: CharacterPaletteGroup[] = [
  "hair",
  "top",
  "bottom",
  "shoes",
  "eyes",
  "skin",
  "glasses",
  "hat",
];

export function listPresets(): readonly CharacterPresetDef[] {
  return CHARACTER_CATALOG.presets;
}

export function findPreset(id: string): CharacterPresetDef | undefined {
  return CHARACTER_CATALOG.presets.find((p) => p.id === id);
}

export function lookFromPreset(preset: CharacterPresetDef | string): CharacterLook {
  const p = typeof preset === "string" ? findPreset(preset) : preset;
  if (!p) throw new Error(MAP_CHARACTER_ERRORS.unknownPreset(preset));
  return {
    gender: p.gender,
    hairStyle: p.hairStyle,
    hair: p.hair,
    eyeStyle: p.eyeStyle,
    eyes: p.eyes,
    topStyle: p.topStyle,
    top: p.top,
    bottomStyle: p.bottomStyle,
    bottom: p.bottom,
    shoeStyle: p.shoeStyle,
    shoes: p.shoes,
    skin: p.skin,
    glassesStyle: p.glassesStyle,
    glasses: p.glasses,
    hatStyle: p.hatStyle,
    hat: p.hat,
  };
}

/** The canonical default look: the first catalog preset (Sunny). */
export const DEFAULT_CHARACTER_LOOK: CharacterLook = lookFromPreset(CHARACTER_CATALOG.presets[0]);

export function cloneCharacterLook(look: CharacterLook): CharacterLook {
  return { ...look };
}

export function characterLooksEqual(a: CharacterLook, b: CharacterLook): boolean {
  return (
    a.gender === b.gender &&
    a.hairStyle === b.hairStyle &&
    a.hair === b.hair &&
    a.eyeStyle === b.eyeStyle &&
    a.eyes === b.eyes &&
    a.topStyle === b.topStyle &&
    a.top === b.top &&
    a.bottomStyle === b.bottomStyle &&
    a.bottom === b.bottom &&
    a.shoeStyle === b.shoeStyle &&
    a.shoes === b.shoes &&
    a.skin === b.skin &&
    a.glassesStyle === b.glassesStyle &&
    a.glasses === b.glasses &&
    a.hatStyle === b.hatStyle &&
    a.hat === b.hat
  );
}

export function styleAllowedForGender(
  styleDef: CharacterStyleDef | undefined,
  genderId: string
): boolean {
  return !styleDef || !styleDef.genders || styleDef.genders.includes(genderId);
}

export function hairAllowedForGender(
  genderId: string,
  hairStyle: number,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): boolean {
  const g = catalog.genders.find((x) => x.id === genderId);
  return !!g && g.hairStyles.includes(hairStyle);
}

/** Preserve the ordinal hair position across gender-filtered hair lists. */
export function remapHairStyle(
  fromGenderId: string,
  targetGender: CharacterGenderDef | string,
  oldHair: number,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): number {
  const target =
    typeof targetGender === "string"
      ? catalog.genders.find((g) => g.id === targetGender)
      : targetGender;
  if (!target) throw new Error(MAP_CHARACTER_ERRORS.unknownTargetGender(targetGender));
  if (target.hairStyles.includes(oldHair)) return oldHair;
  const src = catalog.genders.find((g) => g.id === fromGenderId);
  const order = src ? src.hairStyles.indexOf(oldHair) : -1;
  if (order >= 0) {
    return target.hairStyles[Math.min(order, target.hairStyles.length - 1)];
  }
  return target.hairStyles[0];
}

/** Gender switch with canonical remaps: gender-filtered hair remapped,
 * gender-restricted tops (Kimono) fall back to Hoodie (style 0). */
export function changeCharacterGender(
  look: CharacterLook,
  targetGenderId: string,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): CharacterLook | null {
  const target = catalog.genders.find((g) => g.id === targetGenderId);
  if (!target) return null;
  const next: CharacterLook = { ...look, gender: target.id };
  if (!target.hairStyles.includes(next.hairStyle)) {
    next.hairStyle = remapHairStyle(look.gender, target, next.hairStyle, catalog);
  }
  const topDef = catalog.topStyles[next.topStyle];
  if (!styleAllowedForGender(topDef, target.id)) next.topStyle = 0;
  return next;
}

export function validateCharacterLook(
  look: CharacterLook,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): string[] {
  const problems: string[] = [];
  const gender = catalog.genders.find((x) => x.id === look.gender);
  if (!gender) {
    problems.push(MAP_CHARACTER_ERRORS.unknownGender(look.gender));
  } else if (!gender.hairStyles.includes(look.hairStyle)) {
    problems.push(MAP_CHARACTER_ERRORS.hairNotOffered(look.hairStyle, gender.id));
  }
  if (!catalog.eyeStyles[look.eyeStyle]) {
    problems.push(MAP_CHARACTER_ERRORS.unknownEyeStyle(look.eyeStyle));
  }
  const top = catalog.topStyles[look.topStyle];
  if (!top) problems.push(MAP_CHARACTER_ERRORS.unknownTopStyle(look.topStyle));
  else if (!styleAllowedForGender(top, look.gender)) {
    problems.push(MAP_CHARACTER_ERRORS.topGenderRestricted(top.name, top.genders?.join("/") ?? ""));
  }
  if (!catalog.bottomStyles[look.bottomStyle]) {
    problems.push(MAP_CHARACTER_ERRORS.unknownBottomStyle(look.bottomStyle));
  }
  if (!catalog.shoeStyles[look.shoeStyle]) {
    problems.push(MAP_CHARACTER_ERRORS.unknownShoeStyle(look.shoeStyle));
  }
  if (!catalog.glassesStyles[look.glassesStyle]) {
    problems.push(MAP_CHARACTER_ERRORS.unknownGlassesStyle(look.glassesStyle));
  }
  if (!catalog.hatStyles[look.hatStyle]) {
    problems.push(MAP_CHARACTER_ERRORS.unknownHatStyle(look.hatStyle));
  }
  for (const groupName of Object.keys(catalog.groups) as CharacterPaletteGroup[]) {
    const group = catalog.groups[groupName];
    if (!group) {
      problems.push(MAP_CHARACTER_ERRORS.unknownPaletteGroup(groupName));
      continue;
    }
    const paletteId = look[groupName];
    if (!group.palettes.some((p) => p.id === paletteId)) {
      problems.push(MAP_CHARACTER_ERRORS.unknownPalette(groupName, paletteId));
    }
  }
  return problems;
}

/** Normalize a potentially malformed look into a valid catalog look. */
export function sanitizeCharacterLook(
  look: Partial<CharacterLook> | null | undefined,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): CharacterLook {
  const base = lookFromPreset(catalog.presets[0]);
  const merged: CharacterLook = { ...base, ...(look ?? {}) };
  let g = catalog.genders.find((x) => x.id === merged.gender) ?? catalog.genders[0];
  merged.gender = g.id;
  if (!Number.isInteger(merged.hairStyle) || !g.hairStyles.includes(merged.hairStyle)) {
    merged.hairStyle = remapHairStyle(merged.gender, g, merged.hairStyle, catalog);
  }
  const top = catalog.topStyles[merged.topStyle];
  if (!top || !styleAllowedForGender(top, g.id)) merged.topStyle = 0;
  if (!catalog.bottomStyles[merged.bottomStyle]) merged.bottomStyle = 0;
  if (!catalog.shoeStyles[merged.shoeStyle]) merged.shoeStyle = 0;
  if (!catalog.eyeStyles[merged.eyeStyle]) merged.eyeStyle = 0;
  if (!catalog.glassesStyles[merged.glassesStyle]) merged.glassesStyle = 0;
  if (!catalog.hatStyles[merged.hatStyle]) merged.hatStyle = 0;
  for (const groupName of GROUP_ORDER) {
    const group = catalog.groups[groupName];
    if (!group) continue;
    if (!group.palettes.some((p) => p.id === merged[groupName])) {
      merged[groupName] = base[groupName];
    }
  }
  const problems = validateCharacterLook(merged, catalog);
  if (problems.length) {
    // Last-resort normalization through the first preset's catalog fields.
    g = catalog.genders[0];
    return { ...base };
  }
  return merged;
}

export function paletteByGroup(
  group: CharacterPaletteGroup,
  paletteId: string,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): CharacterPaletteDef | undefined {
  return catalog.groups[group]?.palettes.find((p) => p.id === paletteId);
}

export function paletteSwatchRgb(
  group: CharacterPaletteGroup,
  paletteId: string,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): number[] | null {
  const g = catalog.groups[group];
  const palette = g?.palettes.find((p) => p.id === paletteId);
  if (!g || !palette) return null;
  return palette.ramp[g.swatchIndex] ?? palette.ramp[0] ?? null;
}

// Compact style encoding.

// Legacy `c1` field packing order (LSB → high): 43 bits total.
const LEGACY_LOOK_FIELDS: Array<{
  field: keyof CharacterLook;
  bits: number;
  kind: "gender" | "style" | "palette";
  group?: CharacterPaletteGroup;
}> = [
  { field: "gender", bits: 1, kind: "gender" },
  { field: "hairStyle", bits: 4, kind: "style" },
  { field: "hair", bits: 3, kind: "palette", group: "hair" },
  { field: "eyeStyle", bits: 2, kind: "style" },
  { field: "eyes", bits: 3, kind: "palette", group: "eyes" },
  { field: "topStyle", bits: 3, kind: "style" },
  { field: "top", bits: 3, kind: "palette", group: "top" },
  { field: "bottomStyle", bits: 2, kind: "style" },
  { field: "bottom", bits: 3, kind: "palette", group: "bottom" },
  { field: "shoeStyle", bits: 2, kind: "style" },
  { field: "shoes", bits: 3, kind: "palette", group: "shoes" },
  { field: "skin", bits: 2, kind: "palette", group: "skin" },
  { field: "glassesStyle", bits: 2, kind: "style" },
  { field: "glasses", bits: 3, kind: "palette", group: "glasses" },
  { field: "hatStyle", bits: 3, kind: "style" },
  { field: "hat", bits: 3, kind: "palette", group: "hat" },
];

// Legacy `c2` field packing order (LSB -> high): 53 bits. Kept for decoding
// saved accounts while the wider catalog adds styles and accessories.
const LEGACY_C2_LOOK_FIELDS: Array<{
  field: keyof CharacterLook;
  bits: number;
  kind: "gender" | "style" | "palette";
  group?: CharacterPaletteGroup;
}> = [
  { field: "gender", bits: 1, kind: "gender" },
  { field: "hairStyle", bits: 4, kind: "style" },
  { field: "hair", bits: 3, kind: "palette", group: "hair" },
  { field: "eyeStyle", bits: 4, kind: "style" },
  { field: "eyes", bits: 3, kind: "palette", group: "eyes" },
  { field: "topStyle", bits: 5, kind: "style" },
  { field: "top", bits: 3, kind: "palette", group: "top" },
  { field: "bottomStyle", bits: 4, kind: "style" },
  { field: "bottom", bits: 3, kind: "palette", group: "bottom" },
  { field: "shoeStyle", bits: 4, kind: "style" },
  { field: "shoes", bits: 3, kind: "palette", group: "shoes" },
  { field: "skin", bits: 2, kind: "palette", group: "skin" },
  { field: "glassesStyle", bits: 4, kind: "style" },
  { field: "glasses", bits: 3, kind: "palette", group: "glasses" },
  { field: "hatStyle", bits: 4, kind: "style" },
  { field: "hat", bits: 3, kind: "palette", group: "hat" },
];

// Current `c3` field packing order (LSB -> high): 55 bits via BigInt to avoid
// 32-bit truncation. Expanded style slots keep all catalog entries addressable.
const LOOK_FIELDS: Array<{
  field: keyof CharacterLook;
  bits: number;
  kind: "gender" | "style" | "palette";
  group?: CharacterPaletteGroup;
}> = [
  { field: "gender", bits: 1, kind: "gender" },
  { field: "hairStyle", bits: 4, kind: "style" },
  { field: "hair", bits: 3, kind: "palette", group: "hair" },
  { field: "eyeStyle", bits: 4, kind: "style" },
  { field: "eyes", bits: 3, kind: "palette", group: "eyes" },
  { field: "topStyle", bits: 5, kind: "style" },
  { field: "top", bits: 3, kind: "palette", group: "top" },
  { field: "bottomStyle", bits: 5, kind: "style" },
  { field: "bottom", bits: 3, kind: "palette", group: "bottom" },
  { field: "shoeStyle", bits: 4, kind: "style" },
  { field: "shoes", bits: 3, kind: "palette", group: "shoes" },
  { field: "skin", bits: 2, kind: "palette", group: "skin" },
  { field: "glassesStyle", bits: 4, kind: "style" },
  { field: "glasses", bits: 3, kind: "palette", group: "glasses" },
  { field: "hatStyle", bits: 5, kind: "style" },
  { field: "hat", bits: 3, kind: "palette", group: "hat" },
];

export const CHARACTER_STYLE_PREFIX = "c3";
export const CHARACTER_STYLE_LEGACY_C2_PREFIX = "c2";
export const CHARACTER_STYLE_LEGACY_PREFIX = "c1";
export const CHARACTER_STYLE_MAX_LENGTH = 32;
export const CHARACTER_STYLE_PATTERN = /^c[123][0-9a-z]+$/;
/** Server `valid_style`: non-empty ≤32 chars of [A-Za-z0-9_-]. */
export const WIRE_STYLE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

function fieldValue(
  look: CharacterLook,
  spec: (typeof LOOK_FIELDS)[number],
  catalog: CharacterCatalog
): number | null {
  if (spec.kind === "gender") {
    const idx = catalog.genders.findIndex((g) => g.id === look.gender);
    return idx >= 0 ? idx : null;
  }
  if (spec.kind === "palette") {
    const group = catalog.groups[spec.group!];
    const idx = group.palettes.findIndex((p) => p.id === (look[spec.field] as string));
    return idx >= 0 ? idx : null;
  }
  const value = look[spec.field] as number;
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function parseBase36BigInt(digits: string): bigint | null {
  if (!digits || !/^[0-9a-z]+$/.test(digits)) return null;
  let value = 0n;
  for (let i = 0; i < digits.length; i++) {
    const code = digits.charCodeAt(i);
    const digit = code >= 48 && code <= 57 ? code - 48 : code >= 97 && code <= 122 ? code - 87 : -1;
    if (digit < 0 || digit >= 36) return null;
    value = value * 36n + BigInt(digit);
  }
  return value;
}

/** Encode a valid look into a server-safe opaque `style` token (`c3<base36>`). */
export function encodeCharacterStyle(
  lookRaw: CharacterLook,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): string {
  const look = sanitizeCharacterLook(lookRaw, catalog);
  let packed = 0n;
  let shift = 0n;
  for (const spec of LOOK_FIELDS) {
    const value = fieldValue(look, spec, catalog);
    if (value == null || value >= 1 << spec.bits) {
      throw new Error(MAP_CHARACTER_ERRORS.fieldNotEncodable(spec.field, value));
    }
    packed += BigInt(value) << shift;
    shift += BigInt(spec.bits);
  }
  if (shift > 63n) {
    throw new RangeError(MAP_CHARACTER_ERRORS.packedValueOverflow);
  }
  return `${CHARACTER_STYLE_PREFIX}${packed.toString(36)}`;
}

/** Decode a `c3<base36>` token or legacy `c2`/`c1` tokens into a catalog-valid look, or null. */
export function tryDecodeCharacterStyle(
  style: string | null | undefined,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): CharacterLook | null {
  if (!style || !CHARACTER_STYLE_PATTERN.test(style) || style.length > CHARACTER_STYLE_MAX_LENGTH) {
    return null;
  }
  const fields = style.startsWith(CHARACTER_STYLE_LEGACY_PREFIX)
    ? LEGACY_LOOK_FIELDS
    : style.startsWith(CHARACTER_STYLE_LEGACY_C2_PREFIX)
      ? LEGACY_C2_LOOK_FIELDS
      : LOOK_FIELDS;
  // All style token generations share a 2-character prefix length.
  const digits = style.slice(CHARACTER_STYLE_PREFIX.length);
  const packed = parseBase36BigInt(digits);
  if (packed === null || packed < 0n) return null;
  let shift = 0n;
  const out: Record<string, string | number> = {};
  for (const spec of fields) {
    const mask = (1n << BigInt(spec.bits)) - 1n;
    const raw = Number((packed >> shift) & mask);
    shift += BigInt(spec.bits);
    if (spec.kind === "gender") {
      out.gender = catalog.genders[raw]?.id ?? "";
      if (!out.gender) return null;
    } else if (spec.kind === "palette") {
      out[spec.field] = catalog.groups[spec.group!].palettes[raw]?.id ?? "";
      if (!out[spec.field]) return null;
    } else {
      out[spec.field] = raw;
    }
  }
  const look = out as unknown as CharacterLook;
  if (validateCharacterLook(look, catalog).length) return null;
  return look;
}

/** Resolve any wire style value to a renderable look; legacy/unknown style
 * keys (e.g. `megaman-x`) map to the canonical default Character look. */
export function lookForStyle(
  style: string | null | undefined,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): CharacterLook {
  const decoded = tryDecodeCharacterStyle(style, catalog);
  return decoded
    ? cloneCharacterLook(decoded)
    : cloneCharacterLook(lookFromPreset(catalog.presets[0]));
}

/** Canonical identity key for compositor caches (equal looks share entries). */
export function characterLookKey(
  lookRaw: CharacterLook,
  catalog: CharacterCatalog = CHARACTER_CATALOG
): string {
  return encodeCharacterStyle(lookRaw, catalog);
}

// Layer resolution.

export function headLayerBase(
  look: CharacterLook,
  meta: CharacterSheetMeta = CHARACTER_META
): number {
  const exact = meta.heads.find(
    (h) => h.gender === look.gender && h.hair === look.hairStyle && h.eyes === look.eyeStyle
  );
  if (exact) return exact.base;
  const fallback = meta.heads.find((h) => h.hair === look.hairStyle && h.eyes === look.eyeStyle);
  if (!fallback) {
    throw new Error(MAP_CHARACTER_ERRORS.missingHeadLayer(look.hairStyle, look.eyeStyle));
  }
  return fallback.base;
}

export function topLayerBase(
  style: number,
  meta: CharacterSheetMeta = CHARACTER_META,
  gender?: string
): number {
  if (gender) {
    const exact = meta.tops.find((x) => x.gender === gender && x.style === style);
    if (exact) return exact.base;
  }
  const item = meta.tops.find((x) => x.style === style);
  if (!item) throw new Error(MAP_CHARACTER_ERRORS.missingTopLayer(style));
  return item.base;
}

export function bottomLayerBase(
  style: number,
  meta: CharacterSheetMeta = CHARACTER_META,
  gender?: string
): number {
  if (gender) {
    const exact = meta.bottoms.find((x) => x.gender === gender && x.style === style);
    if (exact) return exact.base;
  }
  const item = meta.bottoms.find((x) => x.style === style);
  if (!item) throw new Error(MAP_CHARACTER_ERRORS.missingBottomLayer(style));
  return item.base;
}

export function shoeLayerBase(
  style: number,
  meta: CharacterSheetMeta = CHARACTER_META,
  gender?: string
): number {
  if (gender) {
    const exact = meta.shoes.find((x) => x.gender === gender && x.style === style);
    if (exact) return exact.base;
  }
  const item = meta.shoes.find((x) => x.style === style);
  if (!item) throw new Error(MAP_CHARACTER_ERRORS.missingShoeLayer(style));
  return item.base;
}

export function accessoryLayerBase(
  kind: "glasses" | "hat",
  style: number,
  meta: CharacterSheetMeta = CHARACTER_META
): number | null {
  if (!style) return null;
  const item = meta.accessories.find((a) => a.kind === kind && a.style === style);
  if (!item) throw new Error(MAP_CHARACTER_ERRORS.missingAccessoryLayer(kind, style));
  return item.base;
}

/** Bottom styles rendered above shoes (covering boot cuffs): skirt, long skirt, plaid skirt, costume skirt. */
export const SKIRT_BOTTOM_STYLES: ReadonlySet<number> = new Set([3, 9, 10, 15, 17]);

/** Canonical structural draw order for a look. Skirt bottoms sit above shoes
 * (covering boot cuffs); other bottoms go legs -> shoes. */
export function structuralLayerOrder(
  look: CharacterLook
): Array<"bottom" | "shoes" | "top" | "head"> {
  return SKIRT_BOTTOM_STYLES.has(look.bottomStyle)
    ? ["shoes", "bottom", "top", "head"]
    : ["bottom", "shoes", "top", "head"];
}

/** Local-frame index (0..39) for a direction/motion/walk frame. */
export function localFrameIndex(
  dir: "S" | "N" | "E" | "W",
  motion: "stand" | "walk",
  walkFrame = 0,
  meta: CharacterSheetMeta = CHARACTER_META
): number {
  const set = meta.frames[dir];
  if (motion === "stand") return set.stand;
  const n = set.walk.length;
  if (n <= 0) return set.stand;
  const idx = ((Math.trunc(walkFrame) % n) + n) % n;
  return set.walk[idx];
}

/** Seated local frame addressing all four seat directions (baked directly in
 * the 40-frame atlas: sitS=36, sitN=37, sitE=38, sitW=39). */
export function seatedLocalFrameIndex(
  seatFacing: "north" | "south" | "east" | "west",
  meta: CharacterSheetMeta = CHARACTER_META
): number {
  if (seatFacing === "south") return meta.frames.sitS;
  if (seatFacing === "north") return meta.frames.sitN;
  return seatFacing === "east" ? meta.frames.sitE : meta.frames.sitW;
}
