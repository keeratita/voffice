import { POD_DECOR_CATALOG } from "../../contracts/pod-decor.generated";
import {
  clonePodDecorDoc,
  podDecorCapacityBadge,
  podDecorCapacityBlockReason,
  type PodDecorCapacitySummary,
} from "../../podDecor";
import { POD_DECOR_LABELS } from "../../podDecorMessages";
import type { PodDecorDoc } from "../../wire";
import {
  formatVariantLabel,
  type PodDecorBasePropsMeta,
  type PodDecorFacing,
  type PodDecorPlacementTool,
  type PodDecorSelection,
  type PodDecorThumbProvider,
} from "./pod-decor-bridge";

export type PlacementTabId = "floor" | "wall" | "desk";
export type ItemStatus = "Default" | "Custom" | "Hidden";
export type DecorTheme = "everyday" | "christmas" | "halloween" | "cny" | "cozy";
export type DecorThemeFilter = "all" | DecorTheme;

export const DECOR_THEME_FILTERS: readonly { id: DecorThemeFilter; label: string }[] = [
  { id: "all", label: POD_DECOR_LABELS.themes.all },
  { id: "everyday", label: POD_DECOR_LABELS.themes.everyday },
  { id: "christmas", label: POD_DECOR_LABELS.themes.christmas },
  { id: "halloween", label: POD_DECOR_LABELS.themes.halloween },
  { id: "cny", label: POD_DECOR_LABELS.themes.cny },
  { id: "cozy", label: POD_DECOR_LABELS.themes.cozy },
];

export interface CatalogCard {
  readonly object: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly tab: PlacementTabId;
  readonly kind: "ground" | "wall" | "tabletop";
  readonly theme: DecorTheme;
  readonly variant?: string;
  readonly accent?: string;
  readonly allowsFacing: boolean;
  readonly supportsTabletop: boolean;
  readonly isPlant: boolean;
  readonly thumb: string | null;
}

export interface InspectorOption {
  readonly id: string | null;
  readonly label: string;
  readonly ariaLabel: string;
  readonly active: boolean;
  readonly thumb: string | null;
}

export interface SelectedInspector {
  readonly title: string;
  readonly status: ItemStatus;
  readonly surfaceLabel: string;
  readonly thumb: string | null;
  readonly isWall: boolean;
  readonly isRug: boolean;
  readonly isPlant: boolean;
  readonly isAccent: boolean;
  readonly isHidden: boolean;
  readonly canMove: boolean;
  readonly canRotate: boolean;
  readonly facingLabel: string | null;
  readonly patternOptions: readonly InspectorOption[];
  readonly styleLabel: string;
  readonly styleOptions: readonly InspectorOption[];
  readonly colorLabel: string;
  readonly colorOptions: readonly InspectorOption[];
  readonly canPlaceAnother: boolean;
  readonly placeAnotherDisabledReason: string | null;
  readonly capacityBadge: string | null;
  readonly secondaryAction: "remove" | "hide" | "restore" | null;
  readonly secondaryLabel: string;
}

export interface ToolControlSpec {
  readonly title: string;
  readonly thumb: string | null;
  readonly isWall: boolean;
  readonly canRotate: boolean;
  readonly facingLabel: string | null;
  readonly isPlant: boolean;
  readonly styleLabel: string;
  readonly styleOptions: readonly InspectorOption[];
  readonly colorLabel: string;
  readonly colorOptions: readonly InspectorOption[];
}

export interface PodInventoryRow {
  readonly key: string;
  readonly selection: PodDecorSelection;
  readonly label: string;
  readonly detail: string;
  readonly status: ItemStatus;
  readonly surface: PlacementTabId;
  readonly thumb: string | null;
}

export interface PodInventoryGroup {
  readonly surface: PlacementTabId;
  readonly title: string;
  readonly rows: readonly PodInventoryRow[];
}

export interface StartingLook {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly floorTheme: string;
  readonly rugPattern: "border" | "weave" | "herringbone";
  readonly rugTheme: string;
  readonly baseChairAccent: string;
  readonly basePlantVariant: string;
}

export interface PodDecorPrefs {
  favorites: string[];
  recents: string[];
}

const PREFS_STORAGE_KEY = "voffice.podDecor.prefs.v1";

const WALL_ORDER = [
  "framed_print",
  "pinboard",
  "wall_clock",
  "wall_plaque",
  "wall_shelf",
  "whiteboard",
];

export const PLANT_SPECIES = Array.from(
  new Set(POD_DECOR_CATALOG.plantVariants.map((v) => v.split(":")[0]!))
);
export const PLANT_GLAZES = Array.from(
  new Set(POD_DECOR_CATALOG.plantVariants.map((v) => v.split(":")[1]!))
);

export const STARTING_LOOKS: readonly StartingLook[] = [
  {
    id: "warm_studio",
    label: "Warm Studio",
    description: "Sand carpet · amber border rug",
    floorTheme: "sand",
    rugPattern: "border",
    rugTheme: "amber",
    baseChairAccent: "amber",
    basePlantVariant: "fig:clay",
  },
  {
    id: "botanical_sage",
    label: "Botanical Sage",
    description: "Sage carpet · mint weave rug",
    floorTheme: "sage",
    rugPattern: "weave",
    rugTheme: "mint",
    baseChairAccent: "sage",
    basePlantVariant: "monstera:celadon",
  },
  {
    id: "slate_focus",
    label: "Slate Focus",
    description: "Blue carpet · coral herringbone",
    floorTheme: "blue",
    rugPattern: "herringbone",
    rugTheme: "coral",
    baseChairAccent: "slate",
    basePlantVariant: "snake:denim",
  },
  {
    id: "terracotta_loft",
    label: "Terracotta Loft",
    description: "Coral carpet · sand weave rug",
    floorTheme: "coral",
    rugPattern: "weave",
    rugTheme: "sand",
    baseChairAccent: "espresso",
    basePlantVariant: "olive:blush",
  },
];

export function applyStartingLookToDoc(look: StartingLook, current: PodDecorDoc): PodDecorDoc {
  const next = clonePodDecorDoc(current);
  next.floorTheme = look.floorTheme;
  next.rug = {
    pattern: look.rugPattern,
    theme: look.rugTheme,
    x: current.rug?.x ?? 24,
    y: current.rug?.y ?? 68,
    w: current.rug?.w ?? 80,
    h: current.rug?.h ?? 52,
  };
  next.baseChairAccent = look.baseChairAccent;
  next.basePlantVariant = look.basePlantVariant;
  next.hideBasePlant = false;
  next.hideBaseChair = false;
  return next;
}

export function isStartingLookActive(look: StartingLook, doc: PodDecorDoc | null): boolean {
  if (!doc) return false;
  return (
    doc.floorTheme === look.floorTheme &&
    doc.rug?.pattern === look.rugPattern &&
    doc.rug?.theme === look.rugTheme &&
    doc.baseChairAccent === look.baseChairAccent &&
    doc.basePlantVariant === look.basePlantVariant &&
    !doc.hideBasePlant &&
    !doc.hideBaseChair
  );
}

export function loadPodDecorPrefs(): PodDecorPrefs {
  try {
    if (typeof localStorage === "undefined") return { favorites: [], recents: [] };
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { favorites: [], recents: [] };
    const parsed = JSON.parse(raw) as Partial<PodDecorPrefs>;
    return {
      favorites: Array.isArray(parsed.favorites)
        ? parsed.favorites.filter((x): x is string => typeof x === "string")
        : [],
      recents: Array.isArray(parsed.recents)
        ? parsed.recents.filter((x): x is string => typeof x === "string")
        : [],
    };
  } catch {
    return { favorites: [], recents: [] };
  }
}

export function savePodDecorPrefs(prefs: PodDecorPrefs): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

function surfaceThumb(
  kind: "wall" | "tabletop" | "ground",
  object: string,
  variant: string | undefined,
  accent: string | undefined,
  facing: PodDecorFacing,
  thumbs: PodDecorThumbProvider | null
): string | null {
  if (!thumbs) return null;
  if (kind === "wall") return thumbs.wall(object, variant);
  return thumbs.voxel(kind, object, variant, accent, facing);
}

export function buildAllCatalogCards(thumbs: PodDecorThumbProvider | null): CatalogCard[] {
  const cards: CatalogCard[] = [];
  const entries = Object.entries(POD_DECOR_CATALOG.objects);

  const wallEntries = entries
    .filter(([, entry]) => entry.category === "wall")
    .sort(([aId, a], [bId, b]) => {
      const ai = WALL_ORDER.indexOf(aId);
      const bi = WALL_ORDER.indexOf(bId);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.label.localeCompare(b.label);
    });

  // Floor (furniture) objects sorted cleanly: seating/plants/storage/decor alphabetically
  const floorEntries = entries
    .filter(([, entry]) => entry.category === "furniture")
    .sort(([, a], [, b]) => a.label.localeCompare(b.label));

  // Desk objects sorted alphabetically
  const deskEntries = entries
    .filter(([, entry]) => entry.category === "desk")
    .sort(([, a], [, b]) => a.label.localeCompare(b.label));

  const pushEntry = (
    id: string,
    entry: (typeof POD_DECOR_CATALOG.objects)[string],
    tab: PlacementTabId
  ) => {
    const kind = entry.surface;
    const variant = entry.defaultVariant;
    const accent = entry.defaultAccent;
    cards.push({
      object: id,
      label: entry.label,
      ariaLabel: entry.label,
      tab,
      kind,
      theme: entry.theme ?? "everyday",
      variant,
      accent,
      allowsFacing: !!entry.allowsFacing,
      supportsTabletop: !!entry.supportsTabletop,
      isPlant: id === "plant_small" || id === "plant_large",
      thumb: surfaceThumb(kind, id, variant, accent, "south", thumbs),
    });
  };

  for (const [id, entry] of floorEntries) pushEntry(id, entry, "floor");
  for (const [id, entry] of wallEntries) pushEntry(id, entry, "wall");
  for (const [id, entry] of deskEntries) pushEntry(id, entry, "desk");
  return cards;
}

// Keyed by surface kind + object id so identical ids across surfaces stay distinct.
export function cardKey(card: Pick<CatalogCard, "kind" | "object">): string {
  return `${card.kind}:${card.object}`;
}

export function cardMatchesQuery(card: CatalogCard, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (card.label.toLowerCase().includes(q) || card.object.toLowerCase().includes(q)) return true;
  const entry = POD_DECOR_CATALOG.objects[card.object];
  if (
    entry?.variants?.some(
      (v) => v.toLowerCase().includes(q) || formatVariantLabel(v).toLowerCase().includes(q)
    )
  ) {
    return true;
  }
  if (entry?.accents?.some((a) => a.toLowerCase().includes(q))) return true;
  return false;
}

export function makeToolFromCard(
  card: CatalogCard,
  activeSupportId: string | undefined
): PodDecorPlacementTool {
  return {
    kind: card.kind,
    object: card.object,
    variant: card.variant,
    accent: card.accent,
    facing: card.kind === "ground" && card.allowsFacing ? "south" : undefined,
    support: card.kind === "tabletop" ? activeSupportId || undefined : undefined,
  };
}

function plantInspectorOptions(
  object: string,
  effectiveVariant: string,
  facing: PodDecorFacing,
  thumbs: PodDecorThumbProvider | null
): Pick<
  SelectedInspector,
  "styleLabel" | "styleOptions" | "colorLabel" | "colorOptions" | "isPlant"
> {
  const [species = "fig", glaze = "clay"] = effectiveVariant.split(":");
  return {
    isPlant: true,
    styleLabel: POD_DECOR_LABELS.fields.plantSpecies,
    styleOptions: PLANT_SPECIES.map((sp) => ({
      id: `${sp}:${glaze}`,
      label: formatVariantLabel(sp),
      ariaLabel: POD_DECOR_LABELS.aria.plantSpecies(formatVariantLabel(sp)),
      active: species === sp,
      thumb: thumbs?.voxel("ground", object, `${sp}:${glaze}`, undefined, facing) ?? null,
    })),
    colorLabel: POD_DECOR_LABELS.fields.potColor,
    colorOptions: PLANT_GLAZES.map((gl) => ({
      id: `${species}:${gl}`,
      label: formatVariantLabel(gl),
      ariaLabel: POD_DECOR_LABELS.aria.potColor(formatVariantLabel(gl)),
      active: glaze === gl,
      thumb: thumbs?.voxel("ground", object, `${species}:${gl}`, undefined, facing) ?? null,
    })),
  };
}

function variantOptions(
  variants: readonly string[],
  currentVariant: string | undefined,
  label: string,
  thumbOf: (variant: string) => string | null
): readonly InspectorOption[] {
  return variants.map((variant) => ({
    id: variant,
    label: formatVariantLabel(variant),
    ariaLabel: POD_DECOR_LABELS.aria.styleOption(label, formatVariantLabel(variant)),
    active: currentVariant === variant,
    thumb: thumbOf(variant),
  }));
}

export function buildToolControlSpec(
  tool: PodDecorPlacementTool,
  thumbs: PodDecorThumbProvider | null
): ToolControlSpec {
  const entry = POD_DECOR_CATALOG.objects[tool.object];
  const title = entry?.label ?? formatVariantLabel(tool.object);
  const facing = (tool.facing ?? "south") as PodDecorFacing;
  const canRotate = tool.kind === "ground" && !!entry?.allowsFacing;
  const facingLabel = canRotate ? formatVariantLabel(facing) : null;
  const isWall = tool.kind === "wall";
  const thumb = surfaceThumb(tool.kind, tool.object, tool.variant, tool.accent, facing, thumbs);

  if (tool.object === "plant_small" || tool.object === "plant_large") {
    const effective = tool.variant ?? entry?.defaultVariant ?? "fig:clay";
    const plantOpts = plantInspectorOptions(tool.object, effective, facing, thumbs);
    return {
      title,
      thumb,
      isWall,
      canRotate,
      facingLabel,
      isPlant: true,
      styleLabel: plantOpts.styleLabel,
      styleOptions: plantOpts.styleOptions,
      colorLabel: plantOpts.colorLabel,
      colorOptions: plantOpts.colorOptions,
    };
  }

  if (entry?.accents?.length) {
    const curAccent = tool.accent ?? entry.defaultAccent ?? entry.accents[0];
    return {
      title,
      thumb,
      isWall,
      canRotate,
      facingLabel,
      isPlant: false,
      styleLabel: "",
      styleOptions: [],
      colorLabel: POD_DECOR_LABELS.fields.color,
      colorOptions: entry.accents.map((accent) => ({
        id: accent,
        label: formatVariantLabel(accent),
        ariaLabel: POD_DECOR_LABELS.aria.colorOption(title, formatVariantLabel(accent)),
        active: curAccent === accent,
        thumb: thumbs?.voxel("ground", tool.object, undefined, accent, facing) ?? null,
      })),
    };
  }

  const variants = entry?.variants ?? [];
  const curVar = tool.variant ?? entry?.defaultVariant;
  return {
    title,
    thumb,
    isWall,
    canRotate,
    facingLabel,
    isPlant: false,
    styleLabel: variants.length > 1 ? POD_DECOR_LABELS.fields.style : "",
    styleOptions:
      variants.length > 1
        ? variantOptions(variants, curVar, title, (v) =>
            surfaceThumb(tool.kind, tool.object, v, undefined, facing, thumbs)
          )
        : [],
    colorLabel: "",
    colorOptions: [],
  };
}

function makeInspector(
  partial: Pick<SelectedInspector, "title" | "status" | "surfaceLabel" | "thumb"> &
    Partial<Omit<SelectedInspector, "title" | "status" | "surfaceLabel" | "thumb">>
): SelectedInspector {
  return {
    isWall: false,
    isRug: false,
    isPlant: false,
    isAccent: false,
    isHidden: false,
    canMove: true,
    canRotate: false,
    facingLabel: null,
    patternOptions: [],
    styleLabel: "",
    styleOptions: [],
    colorLabel: "",
    colorOptions: [],
    canPlaceAnother: false,
    placeAnotherDisabledReason: null,
    capacityBadge: null,
    secondaryAction: "remove",
    secondaryLabel: POD_DECOR_LABELS.actions.remove,
    ...partial,
  };
}

export function buildSelectedInspector(
  sel: PodDecorSelection,
  doc: PodDecorDoc,
  base: PodDecorBasePropsMeta | null,
  thumbs: PodDecorThumbProvider | null,
  capacity: PodDecorCapacitySummary
): SelectedInspector | null {
  switch (sel.kind) {
    case "rug": {
      if (!doc.rug) return null;
      const { pattern, theme } = doc.rug;
      return makeInspector({
        title: POD_DECOR_LABELS.surfaces.areaRug,
        status: "Custom",
        surfaceLabel: POD_DECOR_LABELS.surfaces.floorRug,
        thumb: thumbs?.rug(pattern, theme) ?? null,
        isRug: true,
        patternOptions: POD_DECOR_CATALOG.rugPatterns.map((p) => ({
          id: p,
          label: formatVariantLabel(p),
          ariaLabel: POD_DECOR_LABELS.aria.rugPattern(formatVariantLabel(p)),
          active: pattern === p,
          thumb: thumbs?.rug(p, theme) ?? null,
        })),
        colorLabel: POD_DECOR_LABELS.fields.color,
        colorOptions: POD_DECOR_CATALOG.floorThemes.map((t) => ({
          id: t,
          label: formatVariantLabel(t),
          ariaLabel: POD_DECOR_LABELS.aria.rugColor(formatVariantLabel(t)),
          active: theme === t,
          thumb: thumbs?.rug(pattern, t) ?? null,
        })),
      });
    }

    case "baseDesk": {
      const desk = base?.desk;
      if (!desk) return null;
      const facing = (doc.baseDeskFacing ?? desk.facing ?? "south") as PodDecorFacing;
      const moved = !!doc.baseDeskPos;
      const rotated = !!doc.baseDeskFacing && doc.baseDeskFacing !== (desk.facing ?? "south");
      const positioned = moved || rotated;
      const style = doc.baseDeskStyle ?? null;
      return makeInspector({
        title: desk.label,
        status: positioned || style ? "Custom" : "Default",
        surfaceLabel: POD_DECOR_LABELS.surfaces.podDesk,
        thumb:
          thumbs?.voxel("ground", desk.object, desk.variant, style ?? desk.accent, facing) ?? null,
        canRotate: true,
        facingLabel: formatVariantLabel(facing),
        secondaryAction: positioned ? "restore" : null,
        secondaryLabel: POD_DECOR_LABELS.actions.resetPosition,
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: [
          {
            id: null,
            label: POD_DECOR_LABELS.fields.defaultOption,
            ariaLabel: POD_DECOR_LABELS.aria.styleOption(
              desk.label,
              POD_DECOR_LABELS.fields.defaultOption
            ),
            active: !style,
            thumb: thumbs?.voxel("ground", desk.object, desk.variant, undefined, facing) ?? null,
          },
          ...POD_DECOR_CATALOG.accentKeys.map((accent) => ({
            id: accent,
            label: formatVariantLabel(accent),
            ariaLabel: POD_DECOR_LABELS.aria.styleOption(desk.label, formatVariantLabel(accent)),
            active: style === accent,
            thumb: thumbs?.voxel("ground", desk.object, desk.variant, accent, facing) ?? null,
          })),
        ],
      });
    }

    case "baseChair": {
      if (!base?.chair) return null;
      const currentAccent = doc.baseChairAccent ?? null;
      const facing = base.chair.facing ?? "south";
      const isHidden = !!doc.hideBaseChair;
      if (isHidden) {
        return makeInspector({
          title: base.chair.label,
          status: "Hidden",
          surfaceLabel: POD_DECOR_LABELS.surfaces.deskChairHidden,
          thumb:
            thumbs?.voxel(
              "ground",
              "chair",
              undefined,
              currentAccent ?? base.chair.accent,
              facing
            ) ?? null,
          isHidden: true,
          canMove: false,
          secondaryAction: "restore",
          secondaryLabel: POD_DECOR_LABELS.actions.restore,
        });
      }
      const entry = POD_DECOR_CATALOG.objects[base.chair.object];
      const canRotate = !!entry?.allowsFacing;
      return makeInspector({
        title: base.chair.label,
        status: currentAccent ? "Custom" : "Default",
        surfaceLabel: POD_DECOR_LABELS.surfaces.deskChair,
        thumb:
          thumbs?.voxel("ground", "chair", undefined, currentAccent ?? base.chair.accent, facing) ??
          null,
        canRotate,
        facingLabel: canRotate ? formatVariantLabel(facing) : null,
        secondaryAction: "hide",
        secondaryLabel: POD_DECOR_LABELS.actions.hide,
        isAccent: true,
        colorLabel: POD_DECOR_LABELS.fields.color,
        colorOptions: [
          {
            id: null,
            label: POD_DECOR_LABELS.fields.defaultOption,
            ariaLabel: POD_DECOR_LABELS.aria.chairColorDefault,
            active: !currentAccent,
            thumb: thumbs?.voxel("ground", "chair", undefined, base.chair.accent, facing) ?? null,
          },
          ...POD_DECOR_CATALOG.accentKeys.map((accent) => ({
            id: accent,
            label: formatVariantLabel(accent),
            ariaLabel: POD_DECOR_LABELS.aria.chairColor(formatVariantLabel(accent)),
            active: currentAccent === accent,
            thumb: thumbs?.voxel("ground", "chair", undefined, accent, facing) ?? null,
          })),
        ],
      });
    }

    case "basePlant": {
      if (!base?.plant) return null;
      const isHidden = !!doc.hideBasePlant;
      const currentVariant =
        doc.basePlantVariant ??
        base.plant.variant ??
        POD_DECOR_CATALOG.objects.plant_small?.defaultVariant ??
        "fig:clay";
      const isCustomized = !!doc.basePlantVariant && doc.basePlantVariant !== base.plant.variant;
      if (isHidden) {
        return makeInspector({
          title: base.plant.label,
          status: "Hidden",
          surfaceLabel: POD_DECOR_LABELS.surfaces.floorDefaultHidden,
          thumb: thumbs?.voxel("ground", "plant_small", currentVariant, undefined, "south") ?? null,
          isHidden: true,
          canMove: false,
          secondaryAction: "restore",
          secondaryLabel: POD_DECOR_LABELS.actions.restore,
        });
      }
      return makeInspector({
        title: base.plant.label,
        status: isCustomized ? "Custom" : "Default",
        surfaceLabel: POD_DECOR_LABELS.surfaces.floorPlant,
        thumb: thumbs?.voxel("ground", "plant_small", currentVariant, undefined, "south") ?? null,
        secondaryAction: "hide",
        secondaryLabel: POD_DECOR_LABELS.actions.hide,
        ...plantInspectorOptions("plant_small", currentVariant, "south", thumbs),
      });
    }

    case "baseWallArt": {
      if (!base?.wallArt) return null;
      const art = base.wallArt;
      const isHidden = !!doc.hideBaseWallArt;
      const entry = POD_DECOR_CATALOG.objects[art.object];
      const currentVariant = art.variant ?? entry?.defaultVariant;
      if (isHidden) {
        return makeInspector({
          title: art.label,
          status: "Hidden",
          surfaceLabel: POD_DECOR_LABELS.surfaces.wallDefaultHidden,
          thumb: thumbs?.wall(art.object, currentVariant) ?? null,
          isWall: true,
          isHidden: true,
          canMove: false,
          secondaryAction: "restore",
          secondaryLabel: POD_DECOR_LABELS.actions.restore,
        });
      }
      const wallFull = capacity.wall.full;
      return makeInspector({
        title: art.label,
        status: "Default",
        surfaceLabel: POD_DECOR_LABELS.surfaces.wallItem,
        thumb: thumbs?.wall(art.object, currentVariant) ?? null,
        isWall: true,
        capacityBadge:
          capacity.wall.nearLimit || wallFull
            ? POD_DECOR_LABELS.capacity.wall(capacity.wall.used, capacity.wall.max)
            : null,
        secondaryAction: "hide",
        secondaryLabel: POD_DECOR_LABELS.actions.hide,
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: variantOptions(
          entry?.variants ?? [],
          currentVariant,
          art.label,
          (v) => thumbs?.wall(art.object, v) ?? null
        ),
      });
    }

    case "baseTabletop": {
      const tp = base?.tabletop.find((p) => p.id === sel.id);
      if (!tp) return null;
      const isHidden = (doc.hiddenBaseProps ?? []).includes(tp.id);
      const entry = POD_DECOR_CATALOG.objects[tp.object];
      const currentVariant = tp.variant ?? entry?.defaultVariant;
      const facing = tp.facing ?? "south";
      if (isHidden) {
        return makeInspector({
          title: tp.label,
          status: "Hidden",
          surfaceLabel: POD_DECOR_LABELS.surfaces.deskDefaultHidden,
          thumb: thumbs?.voxel("tabletop", tp.object, currentVariant, undefined, facing) ?? null,
          isHidden: true,
          canMove: false,
          secondaryAction: "restore",
          secondaryLabel: POD_DECOR_LABELS.actions.restore,
        });
      }
      return makeInspector({
        title: tp.label,
        status: "Default",
        surfaceLabel: POD_DECOR_LABELS.surfaces.deskItem,
        thumb: thumbs?.voxel("tabletop", tp.object, currentVariant, undefined, facing) ?? null,
        secondaryAction: "hide",
        secondaryLabel: POD_DECOR_LABELS.actions.hide,
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: variantOptions(
          entry?.variants ?? [],
          currentVariant,
          tp.label,
          (v) => thumbs?.voxel("tabletop", tp.object, v, undefined, facing) ?? null
        ),
      });
    }

    case "wall": {
      const item = doc.wall?.find((w) => w.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const currentVariant = item.variant ?? entry?.defaultVariant;
      return makeInspector({
        title: label,
        status: "Custom",
        surfaceLabel: POD_DECOR_LABELS.surfaces.wallItem,
        thumb: thumbs?.wall(item.object, currentVariant) ?? null,
        isWall: true,
        canPlaceAnother: true,
        placeAnotherDisabledReason: podDecorCapacityBlockReason(
          capacity,
          "wall",
          null,
          "add another"
        ),
        capacityBadge: podDecorCapacityBadge(capacity, "wall"),
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: variantOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.wall(item.object, v) ?? null
        ),
      });
    }

    case "tabletop": {
      const item = doc.tabletop?.find((t) => t.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const currentVariant = item.variant ?? entry?.defaultVariant;
      const supCap = capacity.bySupport[item.support];
      return makeInspector({
        title: label,
        status: "Custom",
        surfaceLabel: supCap
          ? POD_DECOR_LABELS.surfaces.onSupport(supCap.label)
          : POD_DECOR_LABELS.surfaces.deskItem,
        thumb: thumbs?.voxel("tabletop", item.object, currentVariant, undefined, "south") ?? null,
        canPlaceAnother: true,
        placeAnotherDisabledReason: podDecorCapacityBlockReason(capacity, "tabletop", item.support),
        capacityBadge: podDecorCapacityBadge(capacity, "tabletop", item.support),
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: variantOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.voxel("tabletop", item.object, v, undefined, "south") ?? null
        ),
      });
    }

    case "ground": {
      const item = doc.ground?.find((g) => g.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const facing = (item.facing ?? "south") as PodDecorFacing;
      const canRotate = !!entry?.allowsFacing;
      const facingLabel = canRotate ? formatVariantLabel(facing) : null;
      const currentVariant = item.variant ?? entry?.defaultVariant;
      const currentAccent = item.accent ?? entry?.defaultAccent;
      const placeAnotherDisabledReason = podDecorCapacityBlockReason(
        capacity,
        "ground",
        null,
        "add another"
      );
      const capacityBadge = podDecorCapacityBadge(capacity, "ground");

      if (item.object === "plant_small" || item.object === "plant_large") {
        const effective = currentVariant ?? "fig:clay";
        return makeInspector({
          title: label,
          status: "Custom",
          surfaceLabel: POD_DECOR_LABELS.surfaces.floorItem,
          thumb: thumbs?.voxel("ground", item.object, effective, undefined, facing) ?? null,
          canRotate,
          facingLabel,
          canPlaceAnother: true,
          placeAnotherDisabledReason,
          capacityBadge,
          ...plantInspectorOptions(item.object, effective, facing, thumbs),
        });
      }

      if (entry?.accents?.length) {
        return makeInspector({
          title: label,
          status: "Custom",
          surfaceLabel: canRotate
            ? POD_DECOR_LABELS.surfaces.floorItemFacing(facing)
            : POD_DECOR_LABELS.surfaces.floorItem,
          thumb: thumbs?.voxel("ground", item.object, undefined, currentAccent, facing) ?? null,
          canRotate,
          facingLabel,
          canPlaceAnother: true,
          placeAnotherDisabledReason,
          capacityBadge,
          isAccent: true,
          colorLabel: POD_DECOR_LABELS.fields.color,
          colorOptions: entry.accents.map((accent) => ({
            id: accent,
            label: formatVariantLabel(accent),
            ariaLabel: POD_DECOR_LABELS.aria.colorOption(label, formatVariantLabel(accent)),
            active: currentAccent === accent,
            thumb: thumbs?.voxel("ground", item.object, undefined, accent, facing) ?? null,
          })),
        });
      }

      return makeInspector({
        title: label,
        status: "Custom",
        surfaceLabel: canRotate
          ? POD_DECOR_LABELS.surfaces.floorItemFacing(facing)
          : POD_DECOR_LABELS.surfaces.floorItem,
        thumb: thumbs?.voxel("ground", item.object, currentVariant, currentAccent, facing) ?? null,
        canRotate,
        facingLabel,
        canPlaceAnother: true,
        placeAnotherDisabledReason,
        capacityBadge,
        styleLabel: POD_DECOR_LABELS.fields.style,
        styleOptions: variantOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.voxel("ground", item.object, v, undefined, facing) ?? null
        ),
      });
    }
  }
}

export function buildPodInventory(
  doc: PodDecorDoc | null,
  base: PodDecorBasePropsMeta | null,
  supports: readonly { id: string; label: string }[],
  thumbs: PodDecorThumbProvider | null
): PodInventoryGroup[] {
  const floorRows: PodInventoryRow[] = [];
  const wallRows: PodInventoryRow[] = [];
  const deskRows: PodInventoryRow[] = [];
  const supportNames = new Map(supports.map((s) => [s.id, s.label]));
  const hiddenBase = new Set(doc?.hiddenBaseProps ?? []);

  // Custom floor items
  for (const g of doc?.ground ?? []) {
    const entry = POD_DECOR_CATALOG.objects[g.object];
    const label = entry?.label ?? formatVariantLabel(g.object);
    const detailRaw = g.accent ?? g.variant ?? entry?.defaultAccent ?? entry?.defaultVariant;
    const facing = (g.facing ?? "south") as PodDecorFacing;
    floorRows.push({
      key: `ground:${g.id}`,
      selection: { kind: "ground", id: g.id },
      label,
      detail: detailRaw ? formatVariantLabel(detailRaw) : POD_DECOR_LABELS.surfaces.floor,
      status: "Custom",
      surface: "floor",
      thumb:
        thumbs?.voxel("ground", g.object, g.variant ?? undefined, g.accent ?? undefined, facing) ??
        null,
    });
  }

  // Area rug
  if (doc?.rug) {
    floorRows.push({
      key: "rug",
      selection: { kind: "rug", id: "rug" },
      label: POD_DECOR_LABELS.surfaces.areaRug,
      detail: `${formatVariantLabel(doc.rug.pattern)} · ${formatVariantLabel(doc.rug.theme)}`,
      status: "Custom",
      surface: "floor",
      thumb: thumbs?.rug(doc.rug.pattern, doc.rug.theme) ?? null,
    });
  }

  // Base desk, base chair & base plant
  if (base?.desk) {
    const facing = (doc?.baseDeskFacing ?? base.desk.facing ?? "south") as PodDecorFacing;
    const moved = !!doc?.baseDeskPos;
    const rotated = !!doc?.baseDeskFacing && doc.baseDeskFacing !== (base.desk.facing ?? "south");
    const style = doc?.baseDeskStyle ?? null;
    const detailParts: string[] = [];
    if (style) detailParts.push(formatVariantLabel(style));
    if (moved) detailParts.push(POD_DECOR_LABELS.surfaces.moved);
    if (rotated) detailParts.push(POD_DECOR_LABELS.surfaces.rotated);
    const detail = detailParts.length
      ? detailParts.join(" · ")
      : POD_DECOR_LABELS.surfaces.roomDefault;
    floorRows.push({
      key: `baseDesk:${base.desk.id}`,
      selection: { kind: "baseDesk", id: base.desk.id },
      label: base.desk.label,
      detail,
      status: detailParts.length > 0 ? "Custom" : "Default",
      surface: "floor",
      thumb:
        thumbs?.voxel(
          "ground",
          base.desk.object,
          base.desk.variant,
          style ?? base.desk.accent,
          facing
        ) ?? null,
    });
  }
  if (base?.chair) {
    const acc = doc?.baseChairAccent ?? base.chair.accent;
    const hidden = !!doc?.hideBaseChair;
    floorRows.push({
      key: `baseChair:${base.chair.id}`,
      selection: { kind: "baseChair", id: base.chair.id },
      label: base.chair.label,
      detail: hidden
        ? POD_DECOR_LABELS.surfaces.hiddenDefault
        : doc?.baseChairAccent
          ? formatVariantLabel(doc.baseChairAccent)
          : POD_DECOR_LABELS.surfaces.roomDefault,
      status: hidden ? "Hidden" : doc?.baseChairAccent ? "Custom" : "Default",
      surface: "floor",
      thumb: thumbs?.voxel("ground", "chair", undefined, acc, base.chair.facing ?? "south") ?? null,
    });
  }
  if (base?.plant) {
    const hidden = !!doc?.hideBasePlant;
    const variant = doc?.basePlantVariant ?? base.plant.variant;
    floorRows.push({
      key: `basePlant:${base.plant.id}`,
      selection: { kind: "basePlant", id: base.plant.id },
      label: base.plant.label,
      detail: hidden
        ? POD_DECOR_LABELS.surfaces.hiddenDefault
        : variant
          ? formatVariantLabel(variant)
          : POD_DECOR_LABELS.surfaces.roomDefault,
      status: hidden ? "Hidden" : doc?.basePlantVariant ? "Custom" : "Default",
      surface: "floor",
      thumb: thumbs?.voxel("ground", "plant_small", variant, undefined, "south") ?? null,
    });
  }

  // Wall items
  for (const w of doc?.wall ?? []) {
    const entry = POD_DECOR_CATALOG.objects[w.object];
    const label = entry?.label ?? formatVariantLabel(w.object);
    const v = w.variant ?? entry?.defaultVariant;
    wallRows.push({
      key: `wall:${w.id}`,
      selection: { kind: "wall", id: w.id },
      label,
      detail: v ? formatVariantLabel(v) : POD_DECOR_LABELS.surfaces.wall,
      status: "Custom",
      surface: "wall",
      thumb: thumbs?.wall(w.object, v) ?? null,
    });
  }
  if (base?.wallArt) {
    const hidden = !!doc?.hideBaseWallArt;
    const v =
      base.wallArt.variant ?? POD_DECOR_CATALOG.objects[base.wallArt.object]?.defaultVariant;
    wallRows.push({
      key: `baseWallArt:${base.wallArt.id}`,
      selection: { kind: "baseWallArt", id: base.wallArt.id },
      label: base.wallArt.label,
      detail: hidden
        ? POD_DECOR_LABELS.surfaces.hiddenDefault
        : v
          ? formatVariantLabel(v)
          : POD_DECOR_LABELS.surfaces.roomDefault,
      status: hidden ? "Hidden" : "Default",
      surface: "wall",
      thumb: thumbs?.wall(base.wallArt.object, v) ?? null,
    });
  }

  // Desk items (custom + base defaults/hidden)
  for (const t of doc?.tabletop ?? []) {
    const entry = POD_DECOR_CATALOG.objects[t.object];
    const label = entry?.label ?? formatVariantLabel(t.object);
    const v = t.variant ?? entry?.defaultVariant;
    const supName = supportNames.get(t.support) ?? POD_DECOR_LABELS.surfaces.desk;
    deskRows.push({
      key: `tabletop:${t.id}`,
      selection: { kind: "tabletop", id: t.id },
      label,
      detail: v ? `${formatVariantLabel(v)} · ${supName}` : supName,
      status: "Custom",
      surface: "desk",
      thumb: thumbs?.voxel("tabletop", t.object, v, undefined, "south") ?? null,
    });
  }
  for (const tp of base?.tabletop ?? []) {
    const hidden = hiddenBase.has(tp.id);
    const v = tp.variant ?? POD_DECOR_CATALOG.objects[tp.object]?.defaultVariant;
    deskRows.push({
      key: `baseTabletop:${tp.id}`,
      selection: { kind: "baseTabletop", id: tp.id },
      label: tp.label,
      detail: hidden
        ? POD_DECOR_LABELS.surfaces.hiddenDefault
        : v
          ? formatVariantLabel(v)
          : POD_DECOR_LABELS.surfaces.roomDefault,
      status: hidden ? "Hidden" : "Default",
      surface: "desk",
      thumb: thumbs?.voxel("tabletop", tp.object, v, undefined, tp.facing ?? "south") ?? null,
    });
  }

  const groups: PodInventoryGroup[] = [];
  if (floorRows.length) {
    groups.push({ surface: "floor", title: POD_DECOR_LABELS.tabs.floor, rows: floorRows });
  }
  if (wallRows.length) {
    groups.push({ surface: "wall", title: POD_DECOR_LABELS.tabs.wall, rows: wallRows });
  }
  if (deskRows.length) {
    groups.push({ surface: "desk", title: POD_DECOR_LABELS.tabs.desk, rows: deskRows });
  }
  return groups;
}
