// Baked world-art inputs consumed by the stack backdrop/kit.
//
// Only baked hard-pixel outputs under `client/src/assets/baked/world/` are
// referenced here — never the HD masters under `art/masters/` and never
// runtime PNGs from the legacy sprite folders. In the browser the loader
// decodes each baked image into the same opaque/transparent PixelBuffer used
// by the pure backdrop painters; tests inject buffers decoded from the same
// committed PNG bytes so Node and browser see identical pixels.
//
// Metadata constants mirror the committed baked JSON descriptors and are
// asserted against them in `backdrop.test.ts` so atlas cell coordinates,
// wall bands and material tokens cannot drift.

import woodUrl from "../../assets/baked/world/floor_wood.png";
import carpetsUrl from "../../assets/baked/world/floor_carpets.png";
import terrazzoUrl from "../../assets/baked/world/floor_terrazzo.png";
import rugMotifsUrl from "../../assets/baked/world/rug_motifs.png";
import wallPanelUrl from "../../assets/baked/world/wall_panel.png";
import windowUrl from "../../assets/baked/world/fixture_window.png";
import whiteboardUrl from "../../assets/baked/world/fixture_whiteboard.png";
import screenUrl from "../../assets/baked/world/fixture_screen.png";
import menuBoardUrl from "../../assets/baked/world/fixture_menu_board.png";
import wallLifeUrl from "../../assets/baked/world/fixture_wall_life.png";
import boardVariantsUrl from "../../assets/baked/world/board_variants.png";
import signageUrl from "../../assets/baked/world/decals_signage.png";
import materialsUrl from "../../assets/baked/world/prop_material_patterns.png";
import { pixelBufferFromRgba, type PixelBuffer, type Rect } from "./raster";
import { MAP_ASSET_ERRORS } from "../mapMessages";

export const WORLD_IMAGE_URLS = {
  wood: woodUrl,
  carpets: carpetsUrl,
  terrazzo: terrazzoUrl,
  rugMotifs: rugMotifsUrl,
  wallPanel: wallPanelUrl,
  window: windowUrl,
  whiteboard: whiteboardUrl,
  screen: screenUrl,
  menuBoard: menuBoardUrl,
  wallLife: wallLifeUrl,
  boardVariants: boardVariantsUrl,
  signage: signageUrl,
  materials: materialsUrl,
} as const;

export type WorldImageKey = keyof typeof WORLD_IMAGE_URLS;

export const ALL_WORLD_IMAGE_KEYS = Object.keys(WORLD_IMAGE_URLS) as WorldImageKey[];

export const WORLD_ARTIFACT_IDS: Record<WorldImageKey, string> = {
  wood: "world.floor.wood",
  carpets: "world.floor.carpets",
  terrazzo: "world.floor.terrazzo",
  rugMotifs: "world.backdrop.rug_motifs",
  wallPanel: "world.wall.panel",
  window: "world.fixture.window",
  whiteboard: "world.fixture.whiteboard",
  screen: "world.fixture.presentation_screen",
  menuBoard: "world.fixture.menu_board",
  wallLife: "world.fixture.wall_life",
  boardVariants: "world.board_variants",
  signage: "world.decals.signage",
  materials: "world.prop.material_patterns",
};

export type WorldBakedImages = Partial<Record<WorldImageKey, PixelBuffer>>;

export const CARPET_THEMES = ["mint", "coral", "blue", "sage", "amber", "sand"] as const;
export type CarpetTheme = (typeof CARPET_THEMES)[number];

export const CARPET_TILES: Record<CarpetTheme, Rect> = {
  mint: { x: 0, y: 0, w: 64, h: 64 },
  coral: { x: 64, y: 0, w: 64, h: 64 },
  blue: { x: 128, y: 0, w: 64, h: 64 },
  sage: { x: 0, y: 64, w: 64, h: 64 },
  amber: { x: 64, y: 64, w: 64, h: 64 },
  sand: { x: 128, y: 64, w: 64, h: 64 },
};

export type RugPattern = "border" | "weave" | "herringbone";

export const RUG_MOTIF_CELLS: Record<RugPattern, Rect> = {
  border: { x: 0, y: 0, w: 64, h: 64 },
  weave: { x: 64, y: 0, w: 64, h: 64 },
  herringbone: { x: 128, y: 0, w: 64, h: 64 },
};

export const RUG_BORDER_PX = 7;

export const WALL_PANEL_BANDS = {
  outline: [0, 0] as readonly [number, number],
  highlight: [1, 1] as readonly [number, number],
  cap: [2, 4] as readonly [number, number],
  shade: [5, 5] as readonly [number, number],
  face: [6, 25] as readonly [number, number],
  base: [26, 28] as readonly [number, number],
  contactShadow: [29, 31] as readonly [number, number],
} as const;

export const WALL_PANEL_STRIP = { w: 64, h: 32 } as const;

export type DecalId =
  | "arrow_right"
  | "arrow_left"
  | "arrow_up"
  | "arrow_down"
  | "coffee_cup"
  | "door_arch";

export const DECAL_CELLS: Record<DecalId, Rect> = {
  arrow_right: { x: 0, y: 0, w: 32, h: 32 },
  arrow_left: { x: 32, y: 0, w: 32, h: 32 },
  arrow_up: { x: 64, y: 0, w: 32, h: 32 },
  arrow_down: { x: 0, y: 32, w: 32, h: 32 },
  coffee_cup: { x: 32, y: 32, w: 32, h: 32 },
  door_arch: { x: 64, y: 32, w: 32, h: 32 },
};

export interface MaterialPatternDef {
  id: string;
  index: number;
  cell: Rect;
  baseToken: string;
  altToken: string;
  highlightToken: string;
  shadowToken: string;
}

export const MATERIAL_PATTERNS: MaterialPatternDef[] = [
  {
    id: "wood", index: 0, cell: { x: 0, y: 0, w: 32, h: 32 },
    baseToken: "wood", altToken: "woodFront", highlightToken: "woodHi", shadowToken: "woodDark",
  },
  {
    id: "fabric", index: 1, cell: { x: 32, y: 0, w: 32, h: 32 },
    baseToken: "mint", altToken: "mintFront", highlightToken: "mintHi", shadowToken: "mintDark",
  },
  {
    id: "metal", index: 2, cell: { x: 64, y: 0, w: 32, h: 32 },
    baseToken: "metal", altToken: "metalDark", highlightToken: "metalHi", shadowToken: "metalDark",
  },
  {
    id: "ceramic", index: 3, cell: { x: 0, y: 32, w: 32, h: 32 },
    baseToken: "paper", altToken: "paperShade", highlightToken: "board", shadowToken: "boardShade",
  },
  {
    id: "screen", index: 4, cell: { x: 32, y: 32, w: 32, h: 32 },
    baseToken: "screen", altToken: "screen", highlightToken: "screenGlow", shadowToken: "inkDark",
  },
  {
    id: "foliage", index: 5, cell: { x: 64, y: 32, w: 32, h: 32 },
    baseToken: "sage", altToken: "sageDark", highlightToken: "sageHi", shadowToken: "sageDark",
  },
];

/** Wall-mounted baked fixture images keyed by layout prop object name. */
export const WALL_FIXTURE_IMAGES = {
  window: "window",
  whiteboard: "whiteboard",
  presentation_screen: "screen",
  menu_board: "menuBoard",
} as const satisfies Record<string, WorldImageKey>;

export type WallFixtureObject = keyof typeof WALL_FIXTURE_IMAGES;

/** Wall-life atlas (world.fixture.wall_life, 280×64, 13 cells). */
export interface WallArtCell {
  readonly id: string;
  readonly object: string;
  readonly variant: string;
  readonly cell: Rect;
}

export const WALL_LIFE_CELLS = [
  { id: "wall_clock:morning", object: "wall_clock", variant: "morning", cell: { x: 0, y: 0, w: 24, h: 24 } },
  { id: "wall_clock:afternoon", object: "wall_clock", variant: "afternoon", cell: { x: 26, y: 0, w: 24, h: 24 } },
  { id: "pinboard:notes", object: "pinboard", variant: "notes", cell: { x: 54, y: 0, w: 40, h: 26 } },
  { id: "pinboard:mood", object: "pinboard", variant: "mood", cell: { x: 96, y: 0, w: 40, h: 26 } },
  { id: "wall_plaque:espresso", object: "wall_plaque", variant: "espresso", cell: { x: 140, y: 0, w: 44, h: 20 } },
  { id: "wall_plaque:all_hands", object: "wall_plaque", variant: "all_hands", cell: { x: 186, y: 0, w: 44, h: 20 } },
  { id: "wall_plaque:focus", object: "wall_plaque", variant: "focus", cell: { x: 232, y: 0, w: 44, h: 20 } },
  { id: "framed_print:blueprint", object: "framed_print", variant: "blueprint", cell: { x: 0, y: 31, w: 20, h: 28 } },
  { id: "framed_print:botanical", object: "framed_print", variant: "botanical", cell: { x: 22, y: 31, w: 20, h: 28 } },
  { id: "framed_print:arches", object: "framed_print", variant: "arches", cell: { x: 44, y: 31, w: 20, h: 28 } },
  { id: "framed_print:still", object: "framed_print", variant: "still", cell: { x: 66, y: 31, w: 20, h: 28 } },
  { id: "wall_shelf:jars", object: "wall_shelf", variant: "jars", cell: { x: 92, y: 34, w: 44, h: 14 } },
  { id: "wall_shelf:vine", object: "wall_shelf", variant: "vine", cell: { x: 138, y: 34, w: 44, h: 14 } },
] as const satisfies readonly WallArtCell[];

export const WALL_LIFE_ATLAS = { width: 280, height: 64 } as const;

/** Board content variants atlas (world.board_variants, 280×64, 5 cells). */
export const BOARD_VARIANT_CELLS = [
  { id: "whiteboard:plan", object: "whiteboard", variant: "plan", cell: { x: 0, y: 0, w: 90, h: 28 } },
  { id: "whiteboard:flow", object: "whiteboard", variant: "flow", cell: { x: 94, y: 0, w: 90, h: 28 } },
  { id: "whiteboard:notes", object: "whiteboard", variant: "notes", cell: { x: 188, y: 0, w: 90, h: 28 } },
  { id: "menu_board:brew", object: "menu_board", variant: "brew", cell: { x: 0, y: 32, w: 60, h: 30 } },
  { id: "menu_board:pastry", object: "menu_board", variant: "pastry", cell: { x: 64, y: 32, w: 60, h: 30 } },
] as const satisfies readonly WallArtCell[];

export const BOARD_VARIANTS_ATLAS = { width: 280, height: 64 } as const;

export interface ResolvedWallArt {
  readonly image: WorldImageKey;
  readonly cell?: Rect;
}

/**
 * Resolve a wall prop's baked art image + optional atlas cell. New wall-life
 * objects select by variant (default first cell for the object); whiteboard and
 * menu_board fall back to their classic full images when no content mood is
 * set. The layout fixture ids/rects are bounds-checked by the compiler tests.
 */
export function resolveWallArt(object: string, variant?: string): ResolvedWallArt | null {
  const isClassic = object === "whiteboard" || object === "menu_board";
  if (isClassic && (!variant || variant === "classic")) {
    const classic = WALL_FIXTURE_IMAGES[object as WallFixtureObject];
    return classic ? { image: classic } : null;
  }
  const all: readonly WallArtCell[] = [...WALL_LIFE_CELLS, ...BOARD_VARIANT_CELLS];
  const cellsForObject = all.filter((c) => c.object === object);
  if (cellsForObject.length) {
    const pick = variant ? cellsForObject.find((c) => c.variant === variant) : cellsForObject[0];
    if (!pick) return null;
    const image: WorldImageKey = isClassic ? "boardVariants" : "wallLife";
    return { image, cell: pick.cell };
  }
  const classic = WALL_FIXTURE_IMAGES[object as WallFixtureObject];
  return classic ? { image: classic } : null;
}

/** All atlas cells and definitions locked by backdrop tests. */
export const WALL_ART_CELLS = [...WALL_LIFE_CELLS, ...BOARD_VARIANT_CELLS] as const;

export function requireWorldImage(images: WorldBakedImages, key: WorldImageKey): PixelBuffer {
  const image = images[key];
  if (!image) {
    throw new Error(MAP_ASSET_ERRORS.missingBakedWorldImage(key, WORLD_ARTIFACT_IDS[key]));
  }
  return image;
}

function decodeImageElement(url: string): Promise<PixelBuffer> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined" || typeof document === "undefined") {
      reject(new Error(MAP_ASSET_ERRORS.worldImageDomUnavailable));
      return;
    }
    const image = new Image();
    image.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error(MAP_ASSET_ERRORS.worldImageCanvasUnavailable);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(image, 0, 0);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const rgba = new Uint8Array(
          imageData.data.buffer,
          imageData.data.byteOffset,
          imageData.data.byteLength
        );
        resolve(pixelBufferFromRgba(canvas.width, canvas.height, rgba));
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    image.onerror = () => reject(new Error(MAP_ASSET_ERRORS.worldImageLoadFailed(url)));
    image.src = url;
  });
}

/** Load baked world PNG outputs in the browser and decode them to native
 * PixelBuffers (nearest-neighbour, no resampling). The caller chooses which
 * keys to request so boot-critical vs contextual-lazy scheduling stays explicit. */
export async function loadWorldBakedImages(
  keys: readonly WorldImageKey[] = ALL_WORLD_IMAGE_KEYS
): Promise<WorldBakedImages> {
  const out: WorldBakedImages = {};
  await Promise.all(
    keys.map(async (key) => {
      const buffer = await decodeImageElement(WORLD_IMAGE_URLS[key]);
      out[key] = buffer;
    })
  );
  return out;
}

/** Deterministic 64x64 atlas cell source for a baked carpet theme. */
export function carpetCell(theme: string): { key: "carpets"; cell: Rect } {
  const resolved = resolveCarpetTheme(theme);
  return { key: "carpets", cell: CARPET_TILES[resolved] };
}

export function resolveCarpetTheme(theme: string): CarpetTheme {
  const normalised = theme === "sky" ? "blue" : theme;
  if ((CARPET_THEMES as readonly string[]).includes(normalised)) {
    return normalised as CarpetTheme;
  }
  throw new RangeError(MAP_ASSET_ERRORS.unknownBakedCarpetTheme(theme));
}
