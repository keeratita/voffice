// Warm Architect Studio + Espresso Café palette tokens for the stack runtime.
//
// The look combines the HUD paper/espresso/brass/sage/ember materials with
// refreshed world ramps: warm limewash walls, oak office floors, travertine
// café terrazzo, sage/slate office accents and terracotta/ochre café accents.
// Token names stay stable for kit compatibility; the Character
// namespace stays separate because shared names carry different values
// (`ink`/`outline`, `glassHi`, etc.):
//
//   STACK_PALETTE - legacy demo tokens + Warm-Architect world-shared
//                       tokens (the master world palette lock). Every value is
//                       duplicated into `art/masters/world/manifest.json`
//                       `world-shared` (plus the kit extras) and
//                       checked by tests.
//   CHARACTER_PALETTE - gender-aware Character base tokens verified
//                       against `client/src/assets/baked/character/character_sheet.json`.
//
// Colours travel through the stack as opaque packed 32-bit RGBA values
// (little-endian memory order r,g,b,a); nothing blends or stores partial
// alpha. CSS string helpers exist only for debug/DOM bridges; world pixels
// stay palette-locked numeric tokens.

import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export type Rgb = readonly [number, number, number];

export const STACK_PALETTE = {
  ink: [46, 40, 42] as const,
  inkDark: [32, 27, 29] as const,
  wallHighlight: [246, 241, 231] as const,
  wallCap: [237, 230, 214] as const,
  wallFace: [212, 203, 184] as const,
  wallShade: [176, 164, 142] as const,
  wallBase: [110, 99, 84] as const,
  wallShadow: [197, 186, 166] as const,
  shadow: [177, 158, 135] as const,
  shadowDark: [147, 128, 108] as const,
  floorHi: [248, 241, 229] as const,
  floorBevel: [242, 232, 216] as const,
  floorA: [238, 223, 200] as const,
  floorB: [229, 211, 184] as const,
  floorMid: [221, 200, 170] as const,
  floorLine: [208, 185, 153] as const,
  floorGrain: [197, 170, 134] as const,
  floorDark: [177, 144, 111] as const,
  terrazzoA: [216, 184, 148] as const,
  terrazzoB: [201, 164, 123] as const,
  terrazzoGrout: [173, 135, 96] as const,
  terrazzoDark: [140, 106, 76] as const,
  mint: [142, 181, 158] as const,
  mintHi: [198, 220, 206] as const,
  mintFront: [111, 149, 128] as const,
  mintDark: [80, 110, 94] as const,
  coral: [206, 126, 104] as const,
  coralHi: [240, 195, 178] as const,
  coralFront: [173, 97, 78] as const,
  coralDark: [125, 66, 52] as const,
  blue: [143, 170, 194] as const,
  blueHi: [196, 214, 225] as const,
  blueFront: [107, 135, 160] as const,
  blueDark: [78, 102, 125] as const,
  sage: [124, 154, 109] as const,
  sageHi: [185, 206, 171] as const,
  sageFront: [95, 122, 82] as const,
  sageDark: [67, 92, 58] as const,
  amber: [217, 178, 102] as const,
  amberHi: [238, 218, 173] as const,
  amberFront: [180, 141, 68] as const,
  amberDark: [126, 90, 34] as const,
  sand: [216, 200, 178] as const,
  sandHi: [236, 226, 207] as const,
  sandFront: [168, 149, 124] as const,
  sandDark: [126, 111, 92] as const,
  wood: [204, 162, 116] as const,
  woodHi: [244, 225, 198] as const,
  woodFront: [156, 107, 70] as const,
  woodDark: [120, 77, 48] as const,
  brass: [201, 151, 62] as const,
  brassHi: [238, 214, 150] as const,
  brassDark: [133, 101, 44] as const,
  paper: [247, 239, 223] as const,
  paperShade: [226, 212, 188] as const,
  screen: [37, 55, 72] as const,
  screenGlow: [140, 202, 216] as const,
  glow: [242, 212, 154] as const,
  board: [238, 230, 216] as const,
  boardShade: [213, 200, 179] as const,
  glassA: [154, 180, 184] as const,
  glassB: [188, 210, 207] as const,
  glassHi: [226, 236, 230] as const,
  metal: [173, 162, 148] as const,
  metalHi: [216, 207, 192] as const,
  metalDark: [125, 117, 106] as const,
  milk: [245, 239, 228] as const,
  bean: [48, 33, 33] as const,
  rose: [192, 118, 100] as const,
  carpetA: [218, 203, 178] as const,
  carpetB: [226, 214, 192] as const,
  carpetLine: [187, 168, 141] as const,
  paverA: [232, 216, 196] as const,
  paverB: [216, 198, 176] as const,
  paverLine: [178, 154, 126] as const,
  outline: [36, 32, 32] as const,
  pot: [186, 122, 86] as const,
  potHi: [224, 176, 142] as const,
  potDark: [131, 83, 58] as const,
  coffee: [162, 145, 128] as const,
  coffeeDark: [104, 90, 78] as const,
  red: [199, 98, 82] as const,
  yell: [212, 180, 108] as const,
} as const;

export const CHARACTER_PALETTE = {
  almond: [176, 112, 70] as const,
  badge: [250, 242, 222] as const,
  blush: [238, 146, 134] as const,
  cord: [126, 86, 56] as const,
  eyeDark: [35, 28, 38] as const,
  glass: [112, 70, 44] as const,
  glassDark: [56, 36, 28] as const,
  glassHi: [240, 230, 214] as const,
  glassLit: [156, 106, 62] as const,
  glint: [255, 248, 232] as const,
  hDark: [72, 48, 39] as const,
  hDeep: [48, 33, 33] as const,
  hGlint: [228, 184, 116] as const,
  hHi: [186, 134, 83] as const,
  hLit: [142, 97, 65] as const,
  hMid: [103, 68, 50] as const,
  hat: [184, 78, 62] as const,
  hatDark: [116, 54, 46] as const,
  hatHi: [250, 172, 138] as const,
  hatLit: [224, 118, 92] as const,
  hatTrim: [110, 68, 50] as const,
  hood: [228, 172, 102] as const,
  hoodDark: [174, 122, 78] as const,
  hoodHi: [255, 231, 178] as const,
  hoodLit: [248, 204, 138] as const,
  ink: [38, 47, 74] as const,
  iris: [150, 94, 48] as const,
  irisDark: [88, 54, 32] as const,
  irisHi: [210, 144, 70] as const,
  jeans: [70, 89, 136] as const,
  jeansDark: [44, 57, 94] as const,
  jeansHi: [144, 166, 206] as const,
  jeansLit: [104, 128, 176] as const,
  lens: [54, 68, 98] as const,
  lensDark: [30, 38, 60] as const,
  lensHi: [142, 174, 214] as const,
  mouth: [168, 99, 94] as const,
  shoe: [66, 74, 108] as const,
  shoeDark: [42, 46, 70] as const,
  shoeLit: [102, 112, 152] as const,
  skShade: [214, 158, 130] as const,
  skShade2: [230, 178, 150] as const,
  skin: [246, 208, 184] as const,
  skinHi: [255, 240, 226] as const,
  skinLit: [253, 226, 206] as const,
  sole: [220, 224, 236] as const,
  soleShade: [184, 188, 208] as const,
  teal: [84, 172, 158] as const,
  tealHi: [166, 230, 212] as const,
} as const;

export type StackToken = keyof typeof STACK_PALETTE;
export type CharacterToken = keyof typeof CHARACTER_PALETTE;

/** Numeric RGB tuple for a stack/world token (throws on an unknown name). */
export function tokenRgb(token: StackToken): Rgb {
  const rgb = STACK_PALETTE[token];
  if (!rgb) throw new RangeError(MAP_RUNTIME_ERRORS.unknownStackPaletteToken(token));
  return rgb;
}

export function characterRgb(token: CharacterToken): Rgb {
  const rgb = CHARACTER_PALETTE[token];
  if (!rgb) throw new RangeError(MAP_RUNTIME_ERRORS.unknownCharacterToken(token));
  return rgb;
}

/** Pack an RGB triple into an opaque or transparent 32-bit pixel value. */
export function packColor(rgb: Rgb, alpha = 255): number {
  const r = Math.round(rgb[0]);
  const g = Math.round(rgb[1]);
  const b = Math.round(rgb[2]);
  const a = Math.round(alpha);
  return (((a & 255) << 24) | ((b & 255) << 16) | ((g & 255) << 8) | (r & 255)) >>> 0;
}

export function packToken(token: StackToken, alpha = 255): number {
  return packColor(tokenRgb(token), alpha);
}

/** CSS `rgb(...)` bridge for DOM/debug previews (never used for canvas blits). */
export function tokenCss(token: StackToken): string {
  const [r, g, b] = tokenRgb(token);
  return `rgb(${r}, ${g}, ${b})`;
}

export function stackTokens(): StackToken[] {
  return Object.keys(STACK_PALETTE) as StackToken[];
}

export function characterTokens(): CharacterToken[] {
  return Object.keys(CHARACTER_PALETTE) as CharacterToken[];
}

/** Unique opaque packed RGB values across both token namespaces. */
export function paletteColorKeys(includeCharacter = true): Set<number> {
  const out = new Set<number>();
  for (const rgb of Object.values(STACK_PALETTE)) out.add(packColor(rgb));
  if (includeCharacter) for (const rgb of Object.values(CHARACTER_PALETTE)) out.add(packColor(rgb));
  return out;
}
