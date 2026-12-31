// Character atlas runtime-equivalent renderer for previews/tests.
//
// Composition contract:
//   structural layers bottom -> shoe -> top -> head (skirt bottom sits above shoes),
//   union ink outline generated once, accessory overlays above the outline,
//   runtime palette recolouring from customization.json groups, cached per frame.
// This is build-time verification tooling; the typed client compositor arrives in.

export const FRAME_W = 32;
export const FRAME_H = 46;
export const ATLAS_COLS = 16;

export function createAtlasAccessor(baked) {
  const meta = baked.metadata;
  const fw = baked.shape.frameW ?? meta.frameW;
  const fh = baked.shape.frameH ?? meta.frameH;
  const cols = baked.shape.cols ?? meta.cols;
  const outW = baked.shape.outW ?? meta.width;
  const coordCols = cols;
  const cache = new Map();
  const getFrameTokens = (frameIndex) => {
    const packedIndex = meta.frameMap ? meta.frameMap[frameIndex] : frameIndex;
    if (cache.has(packedIndex)) return cache.get(packedIndex);
    const sx0 = (packedIndex % coordCols) * fw;
    const sy0 = Math.floor(packedIndex / coordCols) * fh;
    const arr = new Array(fw * fh).fill(null);
    for (let y = 0; y < fh; y++) {
      const row = (sy0 + y) * outW + sx0;
      for (let x = 0; x < fw; x++) arr[y * fw + x] = baked.tokens[row + x] ?? null;
    }
    cache.set(packedIndex, arr);
    return arr;
  };
  return {
    meta,
    tokens: baked.tokens,
    palette: baked.palette,
    frameW: fw,
    frameH: fh,
    cols,
    getFrameTokens,
  };
}

export function lookFromPreset(preset) {
  return {
    gender: preset.gender ?? "masc",
    hairStyle: preset.hairStyle ?? 0,
    hair: preset.hair ?? "brown",
    eyeStyle: preset.eyeStyle ?? 0,
    eyes: preset.eyes ?? "amber",
    topStyle: preset.topStyle ?? 0,
    top: preset.top ?? "honey",
    bottomStyle: preset.bottomStyle ?? 0,
    bottom: preset.bottom ?? "indigo",
    shoeStyle: preset.shoeStyle ?? 0,
    shoes: preset.shoes ?? "navy",
    skin: preset.skin ?? "warm",
    glassesStyle: preset.glassesStyle ?? 0,
    glasses: preset.glasses ?? "tortoise",
    hatStyle: preset.hatStyle ?? 0,
    hat: preset.hat ?? "clay",
  };
}

export function styleAllowedForGender(styleDef, genderId) {
  return !styleDef || !styleDef.genders || styleDef.genders.includes(genderId);
}

/** Hair style remap: preserve ordinal position across
 * the gender-filtered hair lists, clamping to the target list end. */
export function remapHairStyle(fromGenderId, targetGender, oldHair, customization) {
  const target = customization.genders.find((g) => g.id === targetGender.id || g.id === targetGender);
  if (!target) throw new Error(`unknown target gender ${JSON.stringify(targetGender)}`);
  const oldDef = typeof oldHair === "number" ? oldHair : 0;
  if (target.hairStyles.includes(oldDef)) return oldDef;
  const src = customization.genders.find((g) => g.id === fromGenderId);
  const order = src ? src.hairStyles.indexOf(oldDef) : -1;
  if (order >= 0) {
    return target.hairStyles[Math.min(order, target.hairStyles.length - 1)];
  }
  return target.hairStyles[0];
}

/** Gender switch with canonical remap rules: gender-filtered hair remapped,
 * gender-restricted tops (Kimono) fall back to Hoodie (style 0). */
export function changeGender(look, targetGenderId, customization) {
  const target = customization.genders.find((g) => g.id === targetGenderId);
  if (!target) return null;
  const patch = { gender: target.id };
  let remappedHair = false;
  if (!target.hairStyles.includes(look.hairStyle)) {
    patch.hairStyle = remapHairStyle(look.gender, target, look.hairStyle, customization);
    remappedHair = patch.hairStyle !== look.hairStyle;
  }
  const topDef = customization.topStyles[look.topStyle ?? 0];
  const remappedTop = !styleAllowedForGender(topDef, target.id);
  if (remappedTop) patch.topStyle = 0;
  return { look: { ...look, ...patch }, remappedHair, remappedTop };
}

export function validateLook(look, customization) {
  const problems = [];
  const genders = customization.genders;
  const g = genders.find((x) => x.id === look.gender);
  if (!g) problems.push(`unknown gender ${look.gender}`);
  else {
    if (!g.hairStyles.includes(look.hairStyle)) {
      problems.push(`hairStyle ${look.hairStyle} is not offered for gender ${g.id}`);
    }
  }
  if (!customization.eyeStyles[look.eyeStyle]) problems.push(`unknown eye style ${look.eyeStyle}`);
  const top = customization.topStyles[look.topStyle];
  if (!top) problems.push(`unknown top style ${look.topStyle}`);
  else if (!styleAllowedForGender(top, look.gender)) {
    problems.push(`top style ${top.name} is gender-restricted to ${top.genders?.join("/")}`);
  }
  if (!customization.bottomStyles[look.bottomStyle]) problems.push(`unknown bottom style ${look.bottomStyle}`);
  if (!customization.shoeStyles[look.shoeStyle]) problems.push(`unknown shoe style ${look.shoeStyle}`);
  if (!customization.glassesStyles[look.glassesStyle]) problems.push(`unknown glasses style ${look.glassesStyle}`);
  if (!customization.hatStyles[look.hatStyle]) problems.push(`unknown hat style ${look.hatStyle}`);
  for (const groupName of Object.keys(customization.groups)) {
    const group = customization.groups[groupName];
    const paletteId = look[groupName];
    if (!group.palettes.some((p) => p.id === paletteId)) {
      problems.push(`unknown ${groupName} palette ${paletteId}`);
    }
  }
  return problems;
}

export function sanitizeLook(look, customization) {
  const g = customization.genders.find((x) => x.id === look.gender) ?? customization.genders[0];
  const normalized = { ...lookFromPreset(customization.presets[0]), ...look, gender: g.id };
  if (!g.hairStyles.includes(normalized.hairStyle)) {
    normalized.hairStyle = remapHairStyle(look.gender, g, normalized.hairStyle, customization);
  }
  const top = customization.topStyles[normalized.topStyle] ?? customization.topStyles[0];
  if (!styleAllowedForGender(top, g.id)) normalized.topStyle = 0;
  const errors = validateLook(normalized, customization);
  if (errors.length) throw new Error(`sanitizeLook failed: ${errors.join("; ")}`);
  return normalized;
}

function headBaseFor(look, meta) {
  const exact = meta.heads.find(
    (h) => h.gender === look.gender && h.hair === look.hairStyle && h.eyes === look.eyeStyle
  );
  if (exact) return exact.base;
  // Fallback: any gender offering the requested hair/eyes combination.
  const fallback = meta.heads.find((h) => h.hair === look.hairStyle && h.eyes === look.eyeStyle);
  if (!fallback) {
    throw new Error(`No head layer set for hair=${look.hairStyle} eyes=${look.eyeStyle}`);
  }
  return fallback.base;
}

function setByStyle(list, field, value, gender) {
  if (gender) {
    const exact = list.find((x) => x.gender === gender && x[field] === value);
    if (exact) return exact.base;
  }
  const item = list.find((x) => x[field] === value);
  if (!item) throw new Error(`Missing layer set for ${field}=${value}`);
  return item.base;
}

function accessoryBase(meta, kind, style) {
  if (!style) return null;
  const item = meta.accessories.find((a) => a.kind === kind && a.style === style);
  if (!item) throw new Error(`Missing ${kind} layer set style=${style}`);
  return item.base;
}

function overlayInto(out, cell) {
  for (let i = 0; i < out.length; i++) {
    if (cell[i] !== null) out[i] = cell[i];
  }
}

export function recolorMapFor(look, customization, basePalette = null) {
  const map = new Map();
  for (const [groupName, group] of Object.entries(customization.groups)) {
    const pal = group.palettes.find((p) => p.id === look[groupName]);
    if (!pal) throw new Error(`Unknown palette for ${groupName}: ${look[groupName]}`);
    if (group.keys.length !== pal.ramp.length) {
      throw new Error(
        `Palette ${groupName}/${pal.id} has ${pal.ramp.length} ramp entries for ${group.keys.length} keys`
      );
    }
    group.keys.forEach((key, i) => {
      if (basePalette && !basePalette[key]) {
        throw new Error(`Palette group ${groupName} key ${key} missing from base palette`);
      }
      if (!pal.ramp[i]) throw new Error(`Palette ${groupName}/${pal.id} missing ramp entry ${i}`);
      map.set(key, pal.ramp[i]);
    });
  }
  return map;
}

const SKIRT_BOTTOM_STYLES = new Set([3, 9, 10, 15, 17]);

/** Canonical structural draw order for a look. Skirt bottoms (3, 9, 10, 15) sit
 * above shoes (covering boot cuffs); other bottoms go legs -> shoes. */
export function structuralLayerKeys(look) {
  return SKIRT_BOTTOM_STYLES.has(look.bottomStyle ?? 0)
    ? ["shoes", "bottom", "top", "head"]
    : ["bottom", "shoes", "top", "head"];
}

/** Compose one local frame of a look into an RGBA image (32x46). */
export function renderLookFrame(accessor, lookRaw, localFrame, opts = {}) {
  const meta = accessor.meta;
  const custom = meta.customization;
  const look = sanitizeLook(lookRaw, custom);
  const fw = accessor.frameW;
  const fh = accessor.frameH;
  const headBase = headBaseFor(look, meta);
  const topBase = setByStyle(meta.tops, "style", look.topStyle, look.gender);
  const bottomBase = setByStyle(meta.bottoms, "style", look.bottomStyle, look.gender);
  const shoeBase = setByStyle(meta.shoes, "style", look.shoeStyle, look.gender);
  const out = new Array(fw * fh).fill(null);
  // Structural order: skirt bottom sits above shoes (covers boot cuffs); others legs -> shoes.
  const byKey = {
    bottom: bottomBase,
    shoes: shoeBase,
    top: topBase,
    head: headBase,
  };
  const li = typeof localFrame === "number" ? localFrame : 0;
  for (const key of structuralLayerKeys(look)) {
    overlayInto(out, accessor.getFrameTokens(byKey[key] + li));
  }
  // union ink outline (4-neighbour, one pixel transient pass)
  const ink = "ink";
  const srcSnapshot = out.slice();
  for (let y = 0; y < fh; y++) {
    for (let x = 0; x < fw; x++) {
      const i = y * fw + x;
      if (srcSnapshot[i] !== null) continue;
      const n =
        (x > 0 && srcSnapshot[i - 1] !== null) ||
        (x < fw - 1 && srcSnapshot[i + 1] !== null) ||
        (y > 0 && srcSnapshot[i - fw] !== null) ||
        (y < fh - 1 && srcSnapshot[i + fw] !== null);
      if (n) out[i] = ink;
    }
  }
  // accessory overlays above the outlined body (glasses, then hat)
  if (look.glassesStyle > 0) {
    overlayInto(out, accessor.getFrameTokens(accessoryBase(meta, "glasses", look.glassesStyle) + li));
  }
  if (look.hatStyle > 0) {
    overlayInto(out, accessor.getFrameTokens(accessoryBase(meta, "hat", look.hatStyle) + li));
  }
  // runtime palette recolour (per-pixel token -> palette ramp RGB)
  const recolor = recolorMapFor(look, custom, meta.basePalette ?? null);
  const data = new Uint8Array(fw * fh * 4);
  for (let i = 0; i < out.length; i++) {
    const tok = out[i];
    if (tok === null) continue;
    const rgb = recolor.get(tok) ?? meta.basePalette[tok];
    if (!rgb) throw new Error(`No palette colour for token ${tok}`);
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  void opts;
  return { width: fw, height: fh, data, tokens: out };
}
