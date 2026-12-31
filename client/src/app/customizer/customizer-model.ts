import {
  CHARACTER_CATALOG,
  type CharacterLook,
  type CharacterPaletteDef,
  type CharacterPaletteGroup,
  type CharacterStyleDef,
  changeCharacterGender,
  characterLooksEqual,
  cloneCharacterLook,
  lookFromPreset,
  sanitizeCharacterLook,
  styleAllowedForGender,
} from "../../map/character/catalog";
import type { CharacterDir } from "../../map/stack/characterCompositor";
import { CUSTOMIZER_LABELS } from "./customizer-messages";

/** Customizer categories in the exact vertical-tab order. */
export type CustomizerTab =
  "preset" | "gender" | "skin" | "hair" | "eyes" | "top" | "bottom" | "shoes" | "glasses" | "hat";

export type CustomizerMode = "walk" | "stand";

export interface CustomizerTabDef {
  id: CustomizerTab;
  label: string;
  tabId: string;
  panelId: string;
}

export const CUSTOMIZER_TABS: readonly CustomizerTabDef[] = [
  {
    id: "preset",
    label: CUSTOMIZER_LABELS.tabs.preset,
    tabId: "charTabPreset",
    panelId: "charPanelPreset",
  },
  {
    id: "gender",
    label: CUSTOMIZER_LABELS.tabs.gender,
    tabId: "charTabGender",
    panelId: "charPanelGender",
  },
  {
    id: "skin",
    label: CUSTOMIZER_LABELS.tabs.skin,
    tabId: "charTabSkin",
    panelId: "charPanelSkin",
  },
  {
    id: "hair",
    label: CUSTOMIZER_LABELS.tabs.hair,
    tabId: "charTabHair",
    panelId: "charPanelHair",
  },
  {
    id: "eyes",
    label: CUSTOMIZER_LABELS.tabs.eyes,
    tabId: "charTabEyes",
    panelId: "charPanelEyes",
  },
  { id: "top", label: CUSTOMIZER_LABELS.tabs.top, tabId: "charTabTop", panelId: "charPanelTop" },
  {
    id: "bottom",
    label: CUSTOMIZER_LABELS.tabs.bottom,
    tabId: "charTabBottom",
    panelId: "charPanelBottom",
  },
  {
    id: "shoes",
    label: CUSTOMIZER_LABELS.tabs.shoes,
    tabId: "charTabShoes",
    panelId: "charPanelShoes",
  },
  {
    id: "glasses",
    label: CUSTOMIZER_LABELS.tabs.glasses,
    tabId: "charTabGlasses",
    panelId: "charPanelGlasses",
  },
  { id: "hat", label: CUSTOMIZER_LABELS.tabs.hat, tabId: "charTabHat", panelId: "charPanelHat" },
];

export type CustomizerStyleField =
  "hairStyle" | "topStyle" | "bottomStyle" | "shoeStyle" | "eyeStyle" | "glassesStyle" | "hatStyle";

/** Labeled 2×2 preview matrix: Front (south), Back (north), Right (east), Left (west). */
export const CUSTOMIZER_PREVIEW_DIRECTIONS: readonly {
  dir: CharacterDir;
  label: string;
  canvasId: string;
}[] = [
  { dir: "S", label: CUSTOMIZER_LABELS.directions.front, canvasId: "customizerPreview" },
  { dir: "N", label: CUSTOMIZER_LABELS.directions.back, canvasId: "customizerPreviewBack" },
  { dir: "E", label: CUSTOMIZER_LABELS.directions.right, canvasId: "customizerPreviewRight" },
  { dir: "W", label: CUSTOMIZER_LABELS.directions.left, canvasId: "customizerPreviewLeft" },
];

export const CUSTOMIZER_PREVIEW_W = 96;
export const CUSTOMIZER_PREVIEW_H = 112;
export const CUSTOMIZER_PREVIEW_SCALE = 2;
export const CUSTOMIZER_THUMB_W = 64;
export const CUSTOMIZER_THUMB_H = 92;
export const CUSTOMIZER_THUMB_SCALE = 2;
export const CUSTOMIZER_SWATCH_W = 64;
export const CUSTOMIZER_SWATCH_H = 16;

/** Deterministic thumbnail look for one catalog style option laid over a
 * representative base look. Gender-gated hair/top options borrow an eligible
 * gender so even currently-hidden choices render a valid, meaningful preview. */
export function styleOptionPreviewLook(
  base: CharacterLook,
  field: CustomizerStyleField,
  value: number
): CharacterLook {
  let look = cloneCharacterLook(base);
  if (field === "hairStyle") {
    const current =
      CHARACTER_CATALOG.genders.find((g) => g.id === look.gender) ?? CHARACTER_CATALOG.genders[0];
    if (!current?.hairStyles.includes(value)) {
      const eligible = CHARACTER_CATALOG.genders.find((g) => g.hairStyles.includes(value));
      if (eligible)
        look = changeCharacterGender(look, eligible.id) ?? { ...look, gender: eligible.id };
    }
  } else if (field === "topStyle") {
    const def = CHARACTER_CATALOG.topStyles[value];
    if (def && !styleAllowedForGender(def, look.gender)) {
      const eligibleId = def.genders?.[0];
      if (eligibleId)
        look = changeCharacterGender(look, eligibleId) ?? { ...look, gender: eligibleId };
    }
  }
  (look as unknown as Record<string, number>)[field] = value;
  return sanitizeCharacterLook(look);
}

export type CustomizerOptionKind = "preset" | "gender" | "style" | "palette";
export type CustomizerCanvasKind = "thumb" | "swatch";

export interface CustomizerOptionDef {
  key: string;
  kind: CustomizerOptionKind;
  label: string;
  title: string;
  canvasKind: CustomizerCanvasKind;
  presetId?: string;
  genderId?: string;
  styleField?: CustomizerStyleField;
  styleIndex?: number;
  genders?: string[];
  hairFilter?: boolean;
  paletteGroup?: CharacterPaletteGroup;
  paletteId?: string;
}

export interface CustomizerSectionDef {
  label: string | null;
  options: readonly CustomizerOptionDef[];
}

export interface CustomizerPanelDef {
  tab: CustomizerTab;
  tabId: string;
  panelId: string;
  sections: readonly CustomizerSectionDef[];
}

function paletteSection(
  group: CharacterPaletteGroup,
  titleLabel: string,
  sectionLabel: string
): CustomizerSectionDef {
  const palettes = CHARACTER_CATALOG.groups[group]?.palettes ?? [];
  return {
    label: sectionLabel,
    options: palettes.map((pal) => ({
      key: `${group}:palette:${pal.id}`,
      kind: "palette",
      label: pal.name,
      title: CUSTOMIZER_LABELS.optionTitle(titleLabel, pal.name),
      canvasKind: "swatch",
      paletteGroup: group,
      paletteId: pal.id,
    })),
  };
}

function styleSection(
  tab: CustomizerTab,
  field: CustomizerStyleField,
  styles: readonly Pick<CharacterStyleDef, "name" | "genders">[],
  filterHair = false
): CustomizerSectionDef {
  return {
    label: CUSTOMIZER_LABELS.sections.style,
    options: styles.map((style, index) => ({
      key: `${tab}:style:${field}:${index}`,
      kind: "style",
      label: style.name,
      title: CUSTOMIZER_LABELS.optionTitle(CUSTOMIZER_LABELS.sections.style, style.name),
      canvasKind: "thumb",
      styleField: field,
      styleIndex: index,
      genders: style.genders,
      hairFilter: filterHair,
    })),
  };
}

const PANEL_BY_TAB = new Map<CustomizerTab, CustomizerPanelDef>();

function makePanel(tab: CustomizerTab, sections: readonly CustomizerSectionDef[]): void {
  const def = CUSTOMIZER_TABS.find((t) => t.id === tab);
  if (!def) throw new Error(`missing customizer tab ${tab}`);
  PANEL_BY_TAB.set(tab, { tab, tabId: def.tabId, panelId: def.panelId, sections });
}

makePanel("preset", [
  {
    label: null,
    options: CHARACTER_CATALOG.presets.map((p) => ({
      key: `preset:${p.id}`,
      kind: "preset",
      label: p.name,
      title: CUSTOMIZER_LABELS.optionTitle(CUSTOMIZER_LABELS.tabs.preset, p.name),
      canvasKind: "thumb",
      presetId: p.id,
    })),
  },
]);

makePanel("gender", [
  {
    label: null,
    options: CHARACTER_CATALOG.genders.map((g) => ({
      key: `gender:${g.id}`,
      kind: "gender",
      label: g.name,
      title: CUSTOMIZER_LABELS.optionTitle(CUSTOMIZER_LABELS.tabs.gender, g.name),
      canvasKind: "thumb",
      genderId: g.id,
    })),
  },
]);

makePanel("skin", [
  paletteSection("skin", CUSTOMIZER_LABELS.tabs.skin, CUSTOMIZER_LABELS.sections.tone),
]);
makePanel("hair", [
  styleSection("hair", "hairStyle", CHARACTER_CATALOG.hairStyles, true),
  paletteSection("hair", CUSTOMIZER_LABELS.tabs.hair, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("eyes", [
  styleSection("eyes", "eyeStyle", CHARACTER_CATALOG.eyeStyles),
  paletteSection("eyes", CUSTOMIZER_LABELS.tabs.eyes, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("top", [
  styleSection("top", "topStyle", CHARACTER_CATALOG.topStyles),
  paletteSection("top", CUSTOMIZER_LABELS.tabs.top, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("bottom", [
  styleSection("bottom", "bottomStyle", CHARACTER_CATALOG.bottomStyles),
  paletteSection("bottom", CUSTOMIZER_LABELS.tabs.bottom, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("shoes", [
  styleSection("shoes", "shoeStyle", CHARACTER_CATALOG.shoeStyles),
  paletteSection("shoes", CUSTOMIZER_LABELS.tabs.shoes, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("glasses", [
  styleSection("glasses", "glassesStyle", CHARACTER_CATALOG.glassesStyles),
  paletteSection("glasses", CUSTOMIZER_LABELS.tabs.glasses, CUSTOMIZER_LABELS.sections.colour),
]);
makePanel("hat", [
  styleSection("hat", "hatStyle", CHARACTER_CATALOG.hatStyles),
  paletteSection("hat", CUSTOMIZER_LABELS.tabs.hat, CUSTOMIZER_LABELS.sections.colour),
]);

export const CUSTOMIZER_PANELS: readonly CustomizerPanelDef[] = CUSTOMIZER_TABS.map((tab) =>
  PANEL_BY_TAB.get(tab.id)!
);

export function presetById(id: string) {
  return CHARACTER_CATALOG.presets.find((p) => p.id === id) ?? null;
}

export function paletteById(
  group: CharacterPaletteGroup | undefined,
  id: string | undefined
): CharacterPaletteDef | null {
  if (!group || !id) return null;
  const palettes = CHARACTER_CATALOG.groups[group]?.palettes ?? [];
  return palettes.find((p) => p.id === id) ?? null;
}

export function optionAllowed(option: CustomizerOptionDef, look: CharacterLook): boolean {
  if (option.kind !== "style") return true;
  const gender =
    CHARACTER_CATALOG.genders.find((g) => g.id === look.gender) ?? CHARACTER_CATALOG.genders[0];
  const index = option.styleIndex ?? 0;
  if (option.hairFilter) {
    return !!gender?.hairStyles.includes(index);
  }
  return styleAllowedForGender({ id: "", name: "", genders: option.genders }, look.gender);
}

export function optionPressed(option: CustomizerOptionDef, look: CharacterLook): boolean {
  switch (option.kind) {
    case "gender":
      return look.gender === option.genderId;
    case "preset": {
      const preset = option.presetId ? presetById(option.presetId) : null;
      return !!preset && characterLooksEqual(lookFromPreset(preset), look);
    }
    case "style": {
      if (!optionAllowed(option, look)) return false;
      if (!option.styleField) return false;
      return look[option.styleField] === option.styleIndex;
    }
    case "palette":
      return !!option.paletteGroup && look[option.paletteGroup] === option.paletteId;
  }
}

export function thumbnailLookFor(
  option: CustomizerOptionDef,
  base: CharacterLook
): CharacterLook | null {
  switch (option.kind) {
    case "preset": {
      const preset = option.presetId ? presetById(option.presetId) : null;
      return preset ? lookFromPreset(preset) : null;
    }
    case "gender":
      return option.genderId
        ? (changeCharacterGender(base, option.genderId) ?? { ...base, gender: option.genderId })
        : null;
    case "style":
      return option.styleField && option.styleIndex !== undefined
        ? styleOptionPreviewLook(base, option.styleField, option.styleIndex)
        : null;
    case "palette":
      return null;
  }
}
