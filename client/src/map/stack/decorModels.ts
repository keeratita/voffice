//  decor models — original procedural voxel families.
//
// All models use only existing STACK_PALETTE tokens via box/model; no
// runtime raster, no floor shadows and no Character volumes. Ground models are
// SOLID; tabletop models are non-solid and lift +1 via tabletopZ. Variant
// builders for existing objects (plants, bookshelves, cabinets, lamps, mugs,
// papers, vases) live here too and always preserve their object envelopes.

import type { RawVolume, BuiltVolume } from "./vendor/ply2d";
import { box, model } from "./volumes";
import type { StackToken } from "./palette";

export interface DecorModel {
  readonly id: string;
  readonly object: string;
  readonly surface: "ground" | "tabletop";
  readonly solid: boolean;
  readonly footprint: { readonly w: number; readonly h: number };
  readonly lift: 0 | 1;
  readonly volume: BuiltVolume;
}

export type PlantSpecies = "fig" | "snake" | "fern" | "vine" | "rosette" | "column" | "bloom" | "herb";
export type PotGlaze = "clay" | "blush" | "denim" | "celadon";
type Ramp3 = { hi: StackToken; main: StackToken; dark: StackToken; deep: StackToken };

const POT_RAMPS: Record<PotGlaze, Ramp3> = {
  clay: { hi: "potHi", main: "pot", dark: "woodDark", deep: "woodDark" },
  blush: { hi: "coralHi", main: "coral", dark: "coralFront", deep: "coralDark" },
  denim: { hi: "blueHi", main: "blue", dark: "blueFront", deep: "blueDark" },
  celadon: { hi: "mintHi", main: "mint", dark: "mintFront", deep: "mintDark" },
};

export const PLANT_LIMITS = {
  // Taught against chair/desk/bookshelf scale: small pots now sit below chair
  // backs (22 vs 24) and large floor plants align with cabinets/bookshelves
  // (36), keeping decorative greenery subordinate to furniture.
  small: { w: 20, l: 14, h: 22, potTop: 8 },
  large: { w: 26, l: 16, h: 36, potTop: 10 },
} as const;

function addFeet(b: RawVolume, w: number, l: number, top: number, token: StackToken, size = 4, inset = 4): void {
  const s = size - 1;
  const right = w - inset - size;
  const far = l - inset - size;
  box(b, inset, inset, 0, inset + s, inset + s, top, token);
  box(b, right, inset, 0, right + s, inset + s, top, token);
  box(b, inset, far, 0, inset + s, far + s, top, token);
  box(b, right, far, 0, right + s, far + s, top, token);
}

/* -------------------------------- pots ----------------------------------- */

export function addPlantPot(b: RawVolume, w: number, _l: number, _potTop: number, glaze: PotGlaze): void {
  const ramp = POT_RAMPS[glaze];
  const large = w === 26;
  if (large) {
    // Rounded chamfered ceramic pot: tapered dark foot, curved body, bright
    // lip rim and dark soil bed (large: 26×16, potTop=10).
    box(b, 8, 4, 0, 17, 11, 1, ramp.deep);
    box(b, 7, 5, 0, 18, 10, 1, ramp.deep);
    box(b, 7, 3, 1, 18, 12, 7, ramp.main);
    box(b, 6, 4, 2, 19, 11, 7, ramp.main);
    box(b, 7, 12, 2, 10, 12, 6, ramp.hi);
    box(b, 17, 11, 2, 19, 11, 6, ramp.dark);
    box(b, 6, 2, 8, 19, 13, 9, ramp.main);
    box(b, 5, 3, 8, 20, 12, 9, ramp.main);
    box(b, 6, 2, 9, 19, 13, 9, ramp.hi);
    box(b, 5, 3, 9, 20, 12, 9, ramp.hi);
    box(b, 7, 4, 9, 18, 11, 9, "coffeeDark");
  } else {
    // Rounded chamfered small ceramic pot (20×14, potTop=8).
    box(b, 6, 4, 0, 13, 9, 1, ramp.deep);
    box(b, 5, 5, 0, 14, 8, 1, ramp.deep);
    box(b, 5, 3, 1, 14, 10, 5, ramp.main);
    box(b, 4, 4, 2, 15, 9, 5, ramp.main);
    box(b, 5, 10, 2, 7, 10, 4, ramp.hi);
    box(b, 13, 9, 2, 15, 9, 4, ramp.dark);
    box(b, 4, 2, 6, 15, 11, 7, ramp.main);
    box(b, 3, 3, 6, 16, 10, 7, ramp.main);
    box(b, 4, 2, 7, 15, 11, 7, ramp.hi);
    box(b, 3, 3, 7, 16, 10, 7, ramp.hi);
    box(b, 5, 4, 6, 14, 9, 7, "coffeeDark");
  }
}

export type PlantBox = readonly [number, number, number, number, number, number, StackToken];
// PlantBox coords: small-size x0,y0,dz0,x1,y1,dz1,token (dz relative to pot top).
// For large plants the silhouette scales in x (±1.08 about centre), shifts depth +1
// and stretches above-pot height ×1.7 while staying inside 26×16×40.

export function emitPlantBoxes(b: RawVolume, boxes: readonly PlantBox[], large: boolean): void {
  const lim = large ? PLANT_LIMITS.large : PLANT_LIMITS.small;
  const sx = (x: number) => {
    const n = large ? Math.round(12.5 + (x - 9.5) * 1.08) : x;
    return Math.max(0, Math.min(lim.w - 1, n));
  };
  const sy = (y: number) => {
    const n = large ? y + 1 : y;
    return Math.max(0, Math.min(lim.l - 1, n));
  };
  const spanAbovePot = Math.max(1, lim.h - 1 - lim.potTop);
  const stretch = spanAbovePot / 17;
  const sz = (dz: number) => {
    const n = lim.potTop + Math.round(dz * stretch);
    return Math.max(0, Math.min(lim.h - 1, n));
  };
  for (const [x0, y0, dz0, x1, y1, dz1, token] of boxes) {
    let ax = sx(x0), bx = sx(x1), ay = sy(y0), by = sy(y1), az = sz(dz0), bz = sz(dz1);
    if (ax > bx) [ax, bx] = [bx, ax];
    if (ay > by) [ay, by] = [by, ay];
    if (az > bz) [az, bz] = [bz, az];
    box(b, ax, ay, az, bx, by, bz, token);
  }
}

function plantTemplate(species: PlantSpecies): readonly PlantBox[] {
  switch (species) {
    case "fig":
      return [
        // rooted stem
        [9, 5, 0, 10, 7, 10, "woodFront"],
        // lower tier left/right (sunlit tops)
        [2, 4, 4, 7, 8, 6, "sageFront"],
        [3, 4, 7, 7, 8, 7, "sage"],
        [12, 5, 5, 17, 9, 7, "sageFront"],
        [13, 5, 8, 16, 9, 8, "sage"],
        // middle tier
        [4, 3, 8, 10, 8, 11, "sage"],
        [5, 4, 12, 10, 8, 12, "sageHi"],
        [10, 4, 10, 15, 9, 12, "sage"],
        [11, 4, 13, 14, 9, 13, "sageHi"],
        // crown tier (asymmetric peak)
        [7, 4, 13, 12, 8, 15, "sage"],
        [8, 5, 16, 11, 7, 16, "sageHi"],
        [9, 5, 17, 10, 7, 17, "sageHi"],
      ];
    case "snake":
      return [
        // staggered vertical blades with bright tips
        [2, 5, 2, 3, 7, 11, "sageDark"],
        [3, 5, 12, 4, 7, 14, "sage"],
        [3, 5, 15, 4, 6, 15, "sageHi"],
        [6, 4, 3, 7, 8, 13, "sage"],
        [6, 4, 14, 7, 7, 16, "sageHi"],
        [9, 5, 4, 10, 8, 17, "sage"],
        [10, 5, 17, 10, 6, 17, "sageHi"],
        [12, 4, 2, 13, 7, 12, "sageFront"],
        [13, 4, 13, 13, 6, 13, "sageHi"],
        [15, 5, 1, 16, 8, 10, "sage"],
        [16, 5, 11, 16, 7, 11, "sageHi"],
      ];
    case "fern":
      return [
        // quiet heart/root
        [8, 5, 0, 11, 8, 4, "sageDark"],
        [9, 5, 4, 10, 7, 5, "sage"],
        // left arches stepping down/out
        [6, 5, 2, 8, 8, 4, "sage"],
        [3, 4, 3, 5, 7, 4, "sage"],
        [1, 3, 4, 2, 6, 4, "sageHi"],
        [2, 3, 5, 3, 5, 5, "sageHi"],
        // right arches (slightly offset for asymmetry)
        [11, 5, 2, 13, 8, 5, "sage"],
        [14, 4, 3, 16, 7, 5, "sage"],
        [17, 3, 4, 18, 6, 5, "sageHi"],
        [16, 3, 6, 17, 5, 6, "sageHi"],
        // upper pinnae
        [7, 4, 6, 8, 6, 8, "sageHi"],
        [11, 4, 6, 12, 6, 9, "sageHi"],
        [9, 5, 7, 10, 6, 10, "sage"],
      ];
    case "vine":
      return [
        // dense low mound
        [6, 4, 0, 13, 10, 2, "sageFront"],
        [6, 4, 3, 13, 10, 5, "sage"],
        [7, 4, 6, 12, 9, 6, "sageHi"],
        [8, 5, 7, 11, 8, 8, "sage"],
        // trailing strand front-left, hanging over pot face
        [3, 1, -4, 5, 2, -2, "sage"],
        [2, 1, -6, 4, 2, -5, "sageHi"],
        [2, 0, -8, 3, 1, -7, "sage"],
        // trailing strand right (shorter)
        [14, 2, -2, 16, 3, 0, "sageFront"],
        [15, 1, -4, 17, 2, -3, "sageHi"],
      ];
    case "rosette":
      return [
        // radiating low rings
        [2, 3, 0, 17, 10, 1, "sageFront"],
        [3, 2, 1, 16, 11, 2, "sageFront"],
        [5, 2, 2, 14, 11, 3, "sage"],
        [6, 3, 4, 13, 10, 5, "sage"],
        [8, 4, 6, 11, 9, 7, "sageHi"],
        [9, 5, 8, 10, 8, 8, "sageHi"],
        // warm centre bud
        [9, 5, 8, 10, 8, 8, "amberHi"],
        [5, 5, 4, 6, 6, 4, "coral"],
        [14, 6, 4, 15, 7, 4, "coral"],
      ];
    case "column":
      return [
        // main ribbed column with darker bands
        [8, 5, 0, 11, 8, 12, "sage"],
        [8, 4, 4, 11, 8, 4, "sageDark"],
        [8, 4, 8, 11, 8, 8, "sageDark"],
        [8, 4, 12, 11, 8, 12, "sageDark"],
        [8, 5, 13, 11, 8, 15, "sageHi"],
        [9, 5, 16, 10, 7, 17, "sageHi"],
        // small side arm
        [4, 5, 4, 7, 7, 5, "sageDark"],
        [4, 5, 6, 6, 7, 9, "sage"],
        [5, 5, 10, 6, 7, 11, "sageHi"],
        // little crown bud
        [9, 5, 17, 10, 7, 17, "coralHi"],
      ];
    case "bloom": {
      const bloom = (cx: number, cy: number, dz: number, petal: StackToken, centre: StackToken): PlantBox[] => [
        [cx - 2, cy - 1, dz, cx + 1, cy + 1, dz + 2, petal],
        [cx - 1, cy - 2, dz + 1, cx, cy + 2, dz + 2, petal],
        [cx - 1, cy - 1, dz + 3, cx, cy, dz + 3, centre],
        [cx - 2, cy - 1, dz + 1, cx - 2, cy - 1, dz + 1, petal],
        [cx + 1, cy + 1, dz + 1, cx + 1, cy + 1, dz + 1, petal],
      ];
      return [
        // basal leaves
        [6, 4, 0, 13, 10, 2, "sageFront"],
        [7, 4, 3, 12, 9, 4, "sage"],
        [8, 5, 5, 11, 8, 5, "sageHi"],
        // left stem + bloom
        [4, 5, 3, 4, 6, 9, "sageDark"],
        [2, 4, 5, 3, 6, 6, "sage"],
        [3, 4, 8, 4, 6, 9, "sage"],
        ...bloom(4, 5, 10, "coralHi", "amberHi"),
        // right taller stem + bloom
        [12, 5, 3, 13, 6, 12, "sageDark"],
        [13, 4, 6, 14, 6, 7, "sage"],
        [11, 4, 10, 12, 6, 11, "sageHi"],
        ...bloom(12, 5, 13, "coral", "paper"),
        // tiny filler bud
        [8, 4, 9, 9, 5, 10, "amberHi"],
      ];
    }
    case "herb":
    default:
      return [
        // three soft tufts + sparkle berries
        [2, 4, 0, 7, 9, 2, "sageFront"],
        [3, 4, 3, 6, 8, 4, "sage"],
        [4, 5, 5, 5, 7, 5, "sageHi"],
        [11, 4, 0, 17, 10, 2, "sageFront"],
        [12, 4, 3, 16, 9, 4, "sage"],
        [13, 5, 5, 15, 8, 5, "sageHi"],
        [7, 3, 1, 11, 8, 3, "sage"],
        [8, 4, 4, 10, 7, 5, "sageHi"],
        // berries / tiny blooms
        [3, 5, 6, 3, 5, 6, "red"],
        [6, 5, 5, 6, 5, 5, "amberHi"],
        [10, 4, 6, 10, 4, 6, "coralHi"],
        [14, 5, 6, 14, 5, 6, "red"],
        [16, 6, 4, 16, 6, 4, "amberHi"],
        [8, 3, 5, 8, 3, 5, "coralHi"],
      ];
  }
}

export function plantVolume(species: PlantSpecies, glaze: PotGlaze, large: boolean): BuiltVolume {
  const lim = large ? PLANT_LIMITS.large : PLANT_LIMITS.small;
  const template = plantTemplate(species);
  return model(lim.w, lim.l, lim.h, (b) => {
    addPlantPot(b, lim.w, lim.l, lim.potTop, glaze);
    emitPlantBoxes(b, template, large);
  });
}

/* -------------------------- variant furniture ---------------------------- */

export type BookshelfStyle = "library" | "studio" | "pantry" | "games";
export function bookshelfStyleVolume(style: BookshelfStyle): BuiltVolume {
  return model(48, 14, 36, (b) => {
    const back = 11;
    const f = 13;
    // Recessed timber carcass (y0..11) so shelf ledges & book spines sit
    // clearly visible on y12..13 from both south and east-rotated angles.
    box(b, 0, 0, 0, 47, back, 27, "wood");
    box(b, 0, 0, 0, 1, f, 27, "woodDark");
    box(b, 46, 0, 0, 47, f, 27, "woodDark");
    box(b, 0, 0, 28, 47, f - 1, 30, "woodHi");
    const palette: StackToken[] =
      style === "library"
        ? (["coralFront", "blueFront", "sageDark", "amber", "red", "paper", "woodFront", "mintFront"] as StackToken[])
        : style === "studio"
          ? ["blueFront", "board", "sageDark", "woodFront", "brass", "coralFront"]
          : style === "pantry"
            ? ["amber", "paper", "pot", "sage", "coralHi", "brass"]
            : ["coral", "blue", "amberHi", "sageHi", "coral", "woodHi"];
    const bookTokens = palette;
    for (let shelf = 0; shelf < 3; shelf++) {
      const z0 = 4 + shelf * 8;
      box(b, 2, back, z0, 45, f, z0, "woodDark");
      if (style === "pantry") {
        let x = 4;
        let i = shelf * 3;
        while (x < 42) {
          const jw = 4 + (i % 3);
          const jh = 4 + (i % 2) * 2;
          box(b, x, f - 1, z0 + 1, Math.min(43, x + jw), f, Math.min(26, z0 + jh), "blueHi");
          box(b, x + 1, f - 1, z0 + 2, Math.min(42, x + jw - 1), f, Math.min(20, z0 + 1 + jh), (["wood", "amber", "pot", "paper", "sage"] as StackToken[])[i % 5]);
          x += jw + 2;
          i++;
        }
      } else if (style === "games") {
        const widths = [7, 5, 9, 6, 8];
        let x = 4;
        for (let k = 0; k < widths.length && x < 42; k++) {
          const bw = Math.min(widths[k], 44 - x);
          const bh = 4 + ((shelf + k) % 3);
          box(b, x, f - 1, z0 + 1, x + bw - 1, f, Math.min(27, z0 + bh), bookTokens[(k + shelf) % bookTokens.length]);
          box(b, x + 1, f, Math.min(26, z0 + bh), x + Math.min(2, bw - 1), f, Math.min(26, z0 + bh), "paper");
          x += bw + 2;
        }
      } else {
        let x = 3;
        let i = shelf * 5;
        while (x < 44) {
          const bw = style === "studio" ? 2 + (i % 4) : 2 + (i % 3);
          const bh = style === "studio" ? 4 + ((i * 3) % 5) : 4 + (i % 3);
          if (x + bw - 1 > 44) break;
          box(b, x, f - 1, z0 + 1, x + bw - 1, f, Math.min(26, z0 + bh), bookTokens[(i + shelf * 2) % bookTokens.length]);
          if (i % 4 === 0) box(b, x, f, z0 + 1, x + bw - 1, f, z0 + 1, "paper");
          x += bw + (style === "studio" && i % 5 === 0 ? 2 : 1);
          i++;
        }
      }
    }
    // Top lip ornaments tailored to shelf content (visible both south and east-rotated).
    if (style === "library") {
      // Bookends holding a mini row of upright colourful hardcovers + tiny potted sprig.
      box(b, 4, 3, 31, 6, 10, 35, "coralFront");
      box(b, 8, 3, 31, 10, 10, 34, "blueFront");
      box(b, 12, 3, 31, 14, 10, 35, "amber");
      box(b, 16, 3, 31, 18, 10, 33, "paper");
      box(b, 23, 4, 31, 28, 9, 32, "pot");
      box(b, 24, 5, 33, 27, 8, 35, "sage");
      box(b, 25, 6, 35, 26, 7, 35, "sageHi");
      box(b, 33, 4, 31, 42, 9, 32, "woodFront");
      box(b, 34, 5, 33, 41, 8, 33, "paper");
      box(b, 35, 5, 34, 40, 8, 34, "coralHi");
    } else if (style === "studio") {
      box(b, 5, 4, 31, 8, 9, 35, "blueFront"); // blueprint rolls
      box(b, 9, 4, 31, 12, 9, 34, "board");
      box(b, 15, 5, 31, 22, 9, 32, "woodFront");
      box(b, 18, 6, 33, 22, 8, 33, "paper");
      box(b, 30, 4, 31, 35, 9, 34, "sage");
      box(b, 40, 5, 31, 42, 9, 32, "brass");
    } else if (style === "pantry") {
      box(b, 5, 4, 31, 10, 9, 35, "blueHi");
      box(b, 6, 4, 32, 9, 9, 34, "amber");
      box(b, 11, 4, 31, 15, 9, 33, "pot");
      box(b, 13, 4, 33, 15, 9, 33, "potHi");
      box(b, 22, 4, 31, 27, 9, 35, "paper");
      box(b, 24, 5, 35, 25, 7, 35, "woodDark");
      box(b, 34, 4, 31, 38, 9, 33, "sage");
      box(b, 41, 5, 31, 43, 9, 32, "red");
    } else {
      box(b, 5, 4, 31, 12, 9, 33, "coral");
      box(b, 6, 5, 34, 11, 8, 34, "paper");
      box(b, 15, 4, 31, 20, 9, 32, "blue");
      box(b, 25, 5, 31, 27, 9, 34, "amberHi");
      box(b, 35, 4, 31, 40, 9, 33, "sageHi");
      box(b, 41, 6, 31, 42, 8, 32, "ink");
    }
  });
}

export type CabinetStyle = "reception" | "study" | "tea" | "service";
export function cabinetStyleVolume(style: CabinetStyle): BuiltVolume {
  return model(26, 16, 36, (b) => {
    box(b, 0, 0, 0, 25, 13, 27, "wood");
    box(b, 0, 0, 0, 1, 13, 27, "woodDark");
    box(b, 24, 0, 0, 25, 13, 27, "woodDark");
    box(b, 0, 0, 28, 25, 13, 30, "woodHi");
    for (const [z0, z1, kz] of [[3, 12, 8], [16, 25, 21]] as const) {
      box(b, 3, 15, z0, 22, 15, z1, style === "reception" || style === "study" ? "woodFront" : "wood");
      box(b, 5, 15, z0 + 1, 20, 15, z0 + 2, style === "study" ? "boardShade" : "woodHi");
      box(b, 11, 15, kz, 14, 15, kz + 1, "brass");
    }
    if (style === "reception") {
      // credential/brochure tray + bell-ish accent on top
      box(b, 4, 3, 31, 19, 8, 31, "board");
      box(b, 6, 4, 32, 13, 7, 32, "paper");
      box(b, 15, 4, 32, 19, 7, 33, "brass");
      box(b, 21, 4, 31, 23, 8, 33, "ink");
    } else if (style === "study") {
      box(b, 4, 4, 31, 11, 9, 33, "boardShade");
      box(b, 5, 4, 34, 10, 8, 34, "paper");
      box(b, 14, 5, 31, 16, 8, 35, "ink");
      box(b, 20, 5, 31, 24, 9, 32, "blueFront");
    } else if (style === "tea") {
      box(b, 4, 4, 31, 7, 8, 34, "board");
      box(b, 8, 4, 31, 11, 8, 33, "coralHi");
      box(b, 14, 4, 31, 20, 9, 32, "woodFront");
      box(b, 15, 4, 33, 19, 8, 33, "paper");
      box(b, 20, 5, 31, 23, 8, 34, "sage");
    } else {
      box(b, 4, 4, 31, 8, 9, 33, "coralFront");
      box(b, 9, 4, 31, 13, 9, 33, "paper");
      box(b, 16, 4, 31, 19, 9, 34, "amber");
      box(b, 20, 5, 31, 23, 9, 32, "sage");
    }
  });
}

export type LampStyle = "linen" | "sage" | "slate";
export function lampStyleVolume(style: LampStyle): BuiltVolume {
  const [shadeHi, shadeMain, shadeFront]: [StackToken, StackToken, StackToken] =
    style === "linen" ? ["amberHi", "amber", "amberFront"] : style === "sage" ? ["sageHi", "sage", "sageFront"] : ["blueHi", "blue", "blueFront"];
  const stem: StackToken = style === "slate" ? "ink" : "brass";
  const stemDark: StackToken = style === "slate" ? "inkDark" : "brassDark";
  const stemHi: StackToken = style === "slate" ? "metalHi" : "brassHi";
  return model(18, 16, 42, (b) => {
    // Weighted circular brass/ink base disc.
    box(b, 5, 3, 0, 12, 12, 1, stemDark);
    box(b, 3, 5, 0, 14, 10, 1, stemDark);
    box(b, 4, 4, 1, 13, 11, 2, stem);
    box(b, 6, 5, 2, 11, 10, 2, stemHi);
    // Slim brass pole + pull-chain pendant (office-example2 inspired).
    box(b, 8, 7, 3, 9, 8, 28, stem);
    box(b, 8, 7, 3, 8, 8, 28, stemDark);
    box(b, 12, 8, 24, 12, 8, 28, stemHi);
    box(b, 12, 8, 23, 12, 8, 23, stemDark);
    // Tapered classic trapezoid lampshade flaring softly toward the glowing rim.
    box(b, 2, 3, 29, 15, 12, 31, shadeFront);
    box(b, 2, 3, 30, 15, 12, 32, shadeMain);
    box(b, 3, 4, 33, 14, 11, 35, shadeMain);
    box(b, 4, 5, 36, 13, 10, 38, shadeHi);
    box(b, 5, 6, 39, 12, 9, 40, shadeHi);
    box(b, 8, 7, 41, 9, 8, 41, stemHi);
    // Warm sunlit inner glow band along the bottom shade opening.
    box(b, 4, 4, 29, 13, 11, 30, "glow", true);
    box(b, 5, 5, 31, 12, 10, 32, "paper", true);
  });
}

export type MugFinish = "diner" | "sage" | "amber" | "coral" | "speckle";
export function mugFinishVolume(finish: MugFinish): BuiltVolume {
  const [body, top, shade, decor]: [StackToken, StackToken, StackToken, StackToken] =
    finish === "diner"
      ? ["board", "paper", "boardShade", "red"]
      : finish === "sage"
        ? ["sage", "sageHi", "sageFront", "sageDark"]
        : finish === "amber"
          ? ["amber", "amberHi", "amberFront", "amberDark"]
          : finish === "coral"
            ? ["coral", "coralHi", "coralFront", "coralDark"]
            : ["blue", "blueHi", "blueFront", "mintHi"];
  const sp = decor;
  return model(7, 6, 7, (b) => {
    box(b, 1, 1, 0, 5, 4, 5, body);
    box(b, 1, 1, 0, 5, 4, 1, shade);
    box(b, 1, 1, 3, 5, 4, 5, body);
    box(b, 2, 2, 5, 4, 3, 5, "coffee");
    if (finish === "speckle") {
      box(b, 2, 1, 2, 2, 1, 2, "paper");
      box(b, 4, 4, 4, 4, 4, 4, "paper");
    } else if (finish === "diner") {
      box(b, 2, 1, 4, 4, 1, 4, sp);
    } else {
      box(b, 2, 1, 4, 4, 1, 4, top);
    }
    box(b, 6, 2, 1, 6, 3, 3, body);
    box(b, 5, 2, 3, 5, 3, 4, shade);
  });
}

export type PaperStyle = "report" | "ruled" | "sketch" | "sticky";
export function paperStyleVolume(style: PaperStyle): BuiltVolume {
  return model(16, 10, 2, (b) => {
    box(b, 0, 0, 0, 15, 9, 1, "board");
    box(b, 0, 0, 0, 15, 9, 0, "boardShade");
    if (style === "report") {
      box(b, 3, 2, 1, 11, 2, 1, "blueFront");
      box(b, 3, 4, 1, 9, 4, 1, "ink");
      box(b, 3, 6, 1, 10, 6, 1, "ink");
    } else if (style === "ruled") {
      for (const y of [2, 4, 6, 8]) box(b, 3, y, 1, 11, y, 1, "blue");
      box(b, 1, 2, 1, 1, 8, 1, "coral");
    } else if (style === "sketch") {
      box(b, 2, 2, 1, 5, 6, 1, "blueFront");
      box(b, 8, 3, 1, 12, 7, 1, "blueFront");
      box(b, 10, 4, 1, 11, 5, 1, "sageDark");
    } else {
      box(b, 2, 2, 1, 5, 5, 1, "amberHi");
      box(b, 8, 2, 1, 12, 4, 1, "coralHi");
      box(b, 2, 6, 1, 6, 8, 1, "mintHi");
      box(b, 9, 6, 1, 12, 8, 1, "amberHi");
    }
  });
}

export type VaseFloral = "tulip" | "daisy" | "branch";
export function vaseFloralVolume(style: VaseFloral): BuiltVolume {
  return model(10, 10, 12, (b) => {
    box(b, 3, 3, 0, 6, 6, 5, "pot");
    box(b, 2, 3, 6, 7, 6, 7, "potHi");
    box(b, 4, 4, 8, 5, 5, 10, "sageDark");
    if (style === "tulip") {
      box(b, 2, 2, 9, 4, 4, 11, "coralHi");
      box(b, 5, 5, 9, 7, 7, 11, "coral");
      box(b, 3, 4, 10, 6, 5, 11, "amberHi");
      box(b, 6, 3, 8, 8, 5, 9, "sageHi");
    } else if (style === "daisy") {
      box(b, 2, 2, 8, 4, 4, 10, "paper");
      box(b, 5, 5, 8, 7, 7, 10, "paper");
      box(b, 3, 3, 10, 3, 3, 10, "amber");
      box(b, 6, 6, 10, 6, 6, 10, "amber");
      box(b, 1, 4, 7, 2, 6, 8, "sage");
    } else {
      box(b, 2, 4, 7, 4, 6, 9, "sage");
      box(b, 3, 3, 9, 5, 5, 11, "sageHi");
      box(b, 6, 3, 6, 8, 5, 8, "sageFront");
      box(b, 6, 2, 8, 7, 3, 10, "sageHi");
    }
  });
}

export function coffeeMachineStyleVolume(style: "steam" | "brew"): BuiltVolume {
  const body: StackToken = style === "steam" ? "coffee" : "sageFront";
  const accent: StackToken = style === "steam" ? "coffeeDark" : "sageDark";
  return model(26, 20, 26, (b) => {
    box(b, 1, 2, 0, 24, 19, 2, "ink");
    box(b, 2, 15, 2, 23, 18, 2, "metal");
    for (let x = 4; x <= 21; x += 3) box(b, x, 16, 2, x, 18, 2, "metalDark");
    box(b, 1, 2, 3, 24, 15, 22, body);
    box(b, 1, 2, 3, 2, 15, 22, accent);
    box(b, 23, 2, 3, 24, 15, 22, accent);
    box(b, 3, 15, 14, 22, 16, 21, "metal");
    box(b, 3, 15, 19, 22, 16, 21, "metalHi");
    box(b, 3, 13, 3, 22, 15, 13, "inkDark");
    for (const gx of [6, 16] as const) {
      box(b, gx, 14, 10, gx + 3, 16, 13, "metalDark");
      box(b, gx + 1, 16, 9, gx + 2, 18, 10, "woodFront");
      box(b, gx + 1, 15, 3, gx + 2, 16, 6, "paper");
    }
    box(b, 11, 16, 16, 14, 16, 18, "brass");
    box(b, 12, 16, 17, 13, 16, 17, "paper");
    box(b, 4, 16, 16, 5, 16, 17, "coralHi", true);
    box(b, 20, 16, 16, 21, 16, 17, "screenGlow", true);
    box(b, 22, 16, 8, 23, 17, 14, "metalHi");
    box(b, 2, 3, 23, 23, 15, 23, "metalDark");
    box(b, 3, 4, 24, 22, 14, 24, "metal");
    box(b, 5, 6, 24, 8, 9, 25, style === "steam" ? "paper" : "mintHi");
    box(b, 10, 6, 24, 13, 9, 25, "board");
    box(b, 16, 6, 24, 19, 9, 25, "coralHi");
  });
}

export function pastryCaseStyleVolume(style: "croissant" | "berry"): BuiltVolume {
  // Open-framed glass pastry showcase (28×16×12): glass walls and rim frame
  // visible golden croissants or berry tarts inside so the pastries read
  // unmistakably from top-down instead of being hidden by a solid white lid.
  return model(28, 16, 12, (b) => {
    box(b, 0, 1, 0, 27, 15, 2, "woodFront");
    box(b, 1, 2, 2, 26, 14, 2, "wood");
    box(b, 1, 15, 1, 26, 15, 1, "brass");
    // Slim corner posts & perimeter glass frame (open center top so goods show!).
    for (const [px, py] of [[1, 1], [26, 1], [1, 14], [26, 14]] as const) {
      box(b, px, py, 3, px, py, 10, "ink");
    }
    box(b, 2, 1, 3, 25, 2, 10, "glassA");
    box(b, 1, 2, 3, 1, 13, 10, "glassB");
    box(b, 26, 2, 3, 26, 13, 10, "glassB");
    // Two interior pastry trays with bold pastries lifted to z7..8.
    box(b, 3, 4, 3, 12, 12, 4, "board");
    box(b, 15, 4, 3, 24, 12, 4, "board");
    if (style === "croissant") {
      box(b, 4, 5, 5, 11, 10, 7, "amber");
      box(b, 5, 6, 8, 9, 8, 8, "amberHi");
      box(b, 16, 5, 5, 23, 10, 7, "woodHi");
      box(b, 17, 6, 8, 22, 9, 8, "amber");
      box(b, 18, 7, 8, 20, 8, 8, "amberHi");
    } else {
      box(b, 4, 5, 5, 11, 10, 7, "coral");
      box(b, 5, 6, 8, 10, 9, 8, "coralHi");
      box(b, 7, 7, 8, 8, 8, 8, "red");
      box(b, 16, 5, 5, 23, 10, 7, "paper");
      box(b, 17, 6, 8, 22, 9, 8, "coralHi");
      box(b, 19, 7, 8, 20, 8, 8, "red");
    }
    // Perimeter top glass frame + narrow diagonal specular glare bar.
    box(b, 1, 1, 10, 26, 2, 11, "glassHi");
    box(b, 1, 13, 10, 26, 14, 11, "glassB");
    box(b, 1, 2, 10, 2, 13, 11, "glassHi");
    box(b, 25, 2, 10, 26, 13, 11, "glassB");
    box(b, 4, 3, 11, 8, 3, 11, "milk");
    box(b, 19, 12, 11, 23, 12, 11, "milk");
  });
}

export type BinFinish = "waste" | "recycle" | "compost";
export function binFinishVolume(finish: BinFinish): BuiltVolume {
  const body: StackToken = finish === "waste" ? "coffeeDark" : finish === "recycle" ? "blueDark" : "sageDark";
  const top: StackToken = finish === "waste" ? "coffee" : finish === "recycle" ? "blue" : "sage";
  return model(14, 14, 14, (b) => {
    box(b, 1, 1, 0, 12, 12, 10, body);
    box(b, 2, 2, 10, 11, 11, 12, top);
    box(b, 0, 0, 12, 13, 13, 13, "brass");
    box(b, 5, 13, 1, 8, 13, 2, "ink");
    if (finish === "recycle") {
      box(b, 4, 13, 5, 6, 13, 7, "screenGlow");
      box(b, 8, 13, 5, 10, 13, 7, "paper");
    } else if (finish === "compost") {
      box(b, 5, 13, 5, 8, 13, 8, "sageHi");
    }
  });
}

/* --------------------- new catalogue model volumes ----------------------- */

export function vendingMachineVolume(): BuiltVolume {
  return model(30, 18, 46, (b) => {
    box(b, 2, 2, 0, 27, 15, 2, "ink");
    box(b, 1, 2, 3, 28, 16, 43, "ink");
    box(b, 2, 3, 4, 27, 15, 42, "coffeeDark");
    box(b, 3, 16, 5, 24, 16, 39, "screen"); // glass-front dark back plane
    // product shelves (three rows) and stock blocks
    const stocks: StackToken[][] = [
      ["coral", "mintHi", "amberHi", "blueHi", "paper"],
      ["red", "amber", "sageHi", "coralHi", "amberHi"],
      ["blue", "paper", "coralHi", "mint", "amberHi"],
    ];
    for (let row = 0; row < 3; row++) {
      const z = 11 + row * 9;
      box(b, 4, 16, z, 23, 16, z, "boardShade");
      for (let col = 0; col < 5; col++) {
        const x = 4 + col * 4;
        box(b, x, 17, z + 2, x + 2, 17, z + 6, stocks[row][col]);
        box(b, x, 17, z + 1, x + 2, 17, z + 1, "paper");
      }
    }
    // lit header strip + control column + retrieval flap
    box(b, 4, 16, 41, 23, 16, 42, "screenGlow", true);
    box(b, 26, 16, 25, 26, 16, 40, "board");
    for (const z of [27, 32, 37]) box(b, 26, 16, z, 26, 16, z, "screenGlow", true);
    box(b, 26, 16, 22, 26, 16, 24, "ink");
    box(b, 26, 16, 16, 26, 16, 18, "brass");
    box(b, 5, 16, 5, 21, 16, 8, "ink");
    box(b, 6, 16, 6, 20, 16, 7, "ink");
    box(b, 1, 3, 2, 28, 16, 3, "ink");
  });
}

export function retroFridgeVolume(): BuiltVolume {
  return model(28, 18, 38, (b) => {
    addFeet(b, 28, 18, 2, "coffeeDark", 4, 4);
    box(b, 2, 2, 2, 25, 14, 35, "board");
    box(b, 2, 2, 2, 25, 14, 4, "woodHi");
    box(b, 3, 3, 5, 24, 14, 33, "paper");
    box(b, 4, 2, 34, 23, 14, 36, "board");
    box(b, 6, 3, 37, 21, 13, 37, "boardShade");
    // freezer/fridge split and seam shade
    box(b, 3, 15, 25, 24, 15, 25, "coffeeDark");
    box(b, 3, 3, 14, 24, 3, 14, "boardShade");
    // chrome handle and hinges
    box(b, 6, 15, 18, 8, 15, 30, "board");
    box(b, 7, 15, 27, 9, 15, 30, "ink");
    box(b, 23, 15, 10, 23, 15, 22, "boardShade");
    // enamel magnets + little paper note
    box(b, 14, 15, 30, 15, 15, 31, "coral");
    box(b, 18, 15, 29, 19, 15, 30, "amber");
    box(b, 16, 15, 26, 19, 15, 28, "mintHi");
    box(b, 5, 15, 32, 7, 15, 32, "boardShade");
    // top vent slits
    box(b, 8, 6, 36, 20, 10, 36, "boardShade");
    box(b, 9, 7, 35, 19, 9, 35, "coffeeDark");
  });
}

export function lowCoffeeStationVolume(): BuiltVolume {
  return model(44, 18, 32, (b) => {
    addFeet(b, 44, 18, 4, "ink", 4, 4);
    box(b, 1, 2, 4, 42, 14, 22, "wood");
    box(b, 1, 2, 4, 42, 14, 5, "woodDark");
    // milled front drawer panels + brass handles
    for (const [x0, x1] of [[4, 16], [18, 30], [32, 40]]) {
      box(b, x0, 15, 8, x1, 15, 19, "woodFront");
      box(b, x0 + 3, 15, 14, x0 + 6, 15, 15, "brass");
    }
    box(b, 0, 1, 22, 43, 16, 25, "woodHi");
    box(b, 0, 16, 22, 43, 16, 25, "wood");
    box(b, 0, 1, 22, 43, 1, 25, "woodFront");
    // urn / kettle left
    box(b, 7, 4, 26, 18, 12, 31, "boardShade");
    box(b, 8, 5, 31, 17, 11, 31, "board");
    box(b, 9, 5, 24, 16, 11, 25, "coffeeDark");
    box(b, 10, 11, 26, 12, 11, 27, "brass"); // spout
    box(b, 15, 6, 27, 17, 9, 29, "ink"); // handle
    // cup row / jars right
    box(b, 24, 4, 26, 26, 7, 29, "board");
    box(b, 27, 4, 26, 29, 7, 28, "coralHi");
    box(b, 32, 5, 26, 36, 10, 29, "blueHi");
    box(b, 33, 6, 27, 35, 9, 28, "amber");
    box(b, 32, 5, 30, 36, 10, 30, "board");
    box(b, 38, 5, 26, 40, 10, 28, "woodFront");
    box(b, 38, 5, 29, 40, 10, 29, "paper");
    // tap on front
    box(b, 34, 15, 20, 36, 15, 23, "brass");
    box(b, 35, 15, 17, 35, 15, 19, "ink");
  });
}

export function recyclingStationVolume(): BuiltVolume {
  return model(26, 16, 20, (b) => {
    box(b, 1, 1, 0, 24, 13, 2, "ink");
    box(b, 2, 2, 2, 23, 13, 18, "coffeeDark");
    const chutes: [number, number, StackToken, StackToken][] = [
      [3, 8, "blueDark", "blue"],
      [9, 15, "amberDark", "amber"],
      [16, 21, "sageDark", "sage"],
    ];
    for (const [x0, x1, body, lid] of chutes) {
      box(b, x0, 14, 3, x1, 14, 17, body);
      box(b, x0, 14, 16, x1, 14, 18, lid);
      box(b, x0 + 1, 14, 18, x1 - 1, 14, 18, "ink");
      box(b, x0 + 2, 14, 7, x0 + 3, 14, 9, "paper");
    }
    box(b, 1, 2, 19, 24, 13, 19, "boardShade");
    box(b, 12, 3, 19, 15, 5, 19, "ink"); // centre divider lip
  });
}

export function parcelStackVolume(): BuiltVolume {
  return model(20, 16, 22, (b) => {
    // three kraft boxes stacked diagonally with tape and arrows
    box(b, 1, 2, 0, 16, 13, 8, "wood");
    box(b, 2, 3, 9, 15, 12, 9, "paper");
    box(b, 1, 2, 0, 16, 2, 8, "woodFront");
    box(b, 7, 2, 0, 10, 13, 8, "amber");
    box(b, 4, 12, 10, 13, 17, 15, "boardShade"); // second box offset toward back
    box(b, 5, 13, 16, 12, 16, 16, "board");
    box(b, 8, 12, 10, 9, 17, 15, "ink");
    box(b, 7, 10, 15, 12, 14, 20, "woodHi"); // top small box
    box(b, 9, 10, 15, 10, 14, 20, "brass");
    box(b, 15, 10, 1, 15, 11, 2, "ink");
    box(b, 14, 10, 1, 14, 10, 3, "ink");
    box(b, 2, 13, 5, 5, 13, 5, "ink");
  });
}

export function servingTrayVolume(): BuiltVolume {
  return model(24, 14, 5, (b) => {
    box(b, 0, 0, 0, 23, 13, 1, "woodDark");
    box(b, 1, 1, 1, 22, 12, 2, "wood");
    box(b, 0, 0, 2, 1, 13, 3, "woodHi");
    box(b, 22, 0, 2, 23, 13, 3, "woodHi");
    box(b, 0, 0, 2, 23, 1, 3, "woodHi");
    box(b, 0, 12, 2, 23, 13, 3, "woodHi");
    // cups + small pastry on tray
    box(b, 4, 3, 2, 7, 6, 4, "paper");
    box(b, 5, 4, 4, 6, 5, 4, "coffeeDark");
    box(b, 8, 4, 2, 9, 5, 3, "board");
    box(b, 11, 4, 2, 16, 9, 3, "board");
    box(b, 12, 5, 4, 15, 8, 4, "amber");
    box(b, 13, 6, 4, 14, 7, 4, "amberHi");
    box(b, 19, 4, 2, 20, 7, 3, "brass");
  });
}

export function pastryDomeVolume(): BuiltVolume {
  return model(18, 14, 14, (b) => {
    box(b, 1, 1, 0, 16, 12, 1, "board");
    box(b, 2, 2, 1, 15, 11, 1, "paper");
    // cake stand + cake layers
    box(b, 4, 4, 2, 13, 10, 5, "woodFront");
    box(b, 5, 5, 6, 12, 9, 7, "coralHi");
    box(b, 6, 6, 8, 11, 8, 8, "amberHi");
    box(b, 8, 7, 9, 9, 7, 9, "red");
    // opaque stepped glass cloche: side bars + ring top + knob
    for (const [x0, y0, x1, y1] of [[1, 2, 1, 10], [16, 2, 16, 10]] as const) {
      box(b, x0, y0, 2, x1, y1, 8, "paper");
    }
    box(b, 3, 2, 2, 14, 3, 2, "mintHi");
    box(b, 3, 1, 2, 14, 1, 8, "paper");
    box(b, 3, 11, 2, 14, 12, 8, "mintHi");
    box(b, 4, 3, 9, 13, 10, 11, "mintHi");
    box(b, 6, 4, 12, 11, 9, 12, "paper");
    box(b, 8, 6, 13, 9, 7, 13, "brass");
    box(b, 3, 3, 7, 3, 4, 8, "mintHi");
    box(b, 14, 9, 6, 14, 10, 7, "mintHi");
  });
}

export function jarSetVolume(): BuiltVolume {
  return model(18, 10, 11, (b) => {
    // three different-height jars with lids
    const jars: [number, number, StackToken][] = [
      [1, 4, "amber"],
      [6, 7, "paper"],
      [12, 5, "pot"],
    ];
    const heights = [8, 10, 7];
    for (let i = 0; i < jars.length; i++) {
      const [x0, x1, fill] = jars[i];
      const top = heights[i];
      box(b, x0, 2, 0, x1, 7, top - 2, "blueHi");
      box(b, x0 + 1, 3, 1, x1 - 1, 6, top - 3, fill);
      box(b, x0, 2, 0, x1, 7, 0, "mintHi");
      box(b, x0 + 1, 2, 4, x1 - 1, 7, 5, "paper");
      box(b, x0, 3, top - 1, x1, 7, top, i === 2 ? "coralFront" : "woodFront");
      box(b, x0 + 1, 4, top, x1 - 1, 6, top, "brass");
    }
  });
}

export function bottleSetVolume(): BuiltVolume {
  return model(10, 8, 14, (b) => {
    const bottles: [number, number, StackToken][] = [
      [0, 2, "amber"],
      [4, 5, "coral"],
      [7, 9, "sage"],
    ];
    const tops = [12, 9, 11];
    for (let i = 0; i < bottles.length; i++) {
      const [x0, x1, liquid] = bottles[i];
      const top = tops[i];
      box(b, x0, 2, 0, x1, 5, top - 3, "blueHi");
      box(b, x0, 2, 1, x1, 5, top - 4, liquid);
      box(b, x0, 2, 0, x0, 5, top - 3, "paper");
      box(b, x0, 3, top - 2, x0, 4, top - 1, "mintHi");
      box(b, x0, 3, top, x0, 4, top, i === 1 ? "coralHi" : "woodFront");
    }
  });
}

export function fruitBowlVolume(): BuiltVolume {
  return model(14, 12, 7, (b) => {
    box(b, 2, 2, 0, 11, 9, 1, "boardShade");
    box(b, 1, 2, 1, 12, 9, 2, "board");
    box(b, 0, 3, 2, 13, 8, 3, "woodHi");
    box(b, 2, 3, 4, 11, 8, 4, "paper");
    // fruit spheres (blocky clusters) in warm tokens
    const fruit: [number, number, StackToken][] = [
      [3, 3, "red"],
      [6, 4, "amberHi"],
      [9, 3, "amberHi"],
      [5, 7, "coral"],
      [9, 7, "sageHi"],
    ];
    for (const [x, y, token] of fruit) box(b, x, y, 4, x + 1, y + 1, 5, token);
    box(b, 4, 4, 5, 4, 4, 5, "paper");
  });
}

export function breadBasketVolume(): BuiltVolume {
  return model(14, 12, 8, (b) => {
    box(b, 1, 1, 0, 12, 10, 2, "woodFront");
    box(b, 2, 2, 2, 11, 9, 3, "wood");
    box(b, 2, 2, 4, 2, 9, 4, "woodDark");
    box(b, 11, 2, 4, 11, 9, 4, "woodDark");
    box(b, 2, 2, 4, 11, 2, 4, "woodDark");
    box(b, 2, 9, 4, 11, 9, 4, "woodDark");
    // linen + loaves
    box(b, 3, 3, 4, 10, 8, 4, "boardShade");
    box(b, 4, 4, 5, 8, 7, 6, "woodHi");
    box(b, 6, 5, 7, 8, 6, 7, "amberHi");
    box(b, 8, 5, 5, 10, 8, 6, "wood");
    box(b, 9, 6, 7, 10, 7, 7, "board");
  });
}

export function notebookVolume(): BuiltVolume {
  // Bound Moleskine-style notebook (14×12×2): stitched spine on the left,
  // cream page block visible on the right/bottom edges, small cover label
  // plate, right-edge elastic strap and bookmark ribbon tail.
  return model(14, 12, 2, (b) => {
    // Cream page block core slightly inset beneath the hardcover.
    box(b, 1, 1, 0, 12, 10, 0, "boardShade");
    box(b, 2, 1, 0, 12, 11, 0, "paper");
    // Hardcover top/back wraps cleanly around the page block.
    box(b, 0, 0, 0, 11, 10, 1, "coralFront");
    box(b, 1, 0, 1, 11, 10, 1, "coral");
    // Stitched leather spine along left edge.
    box(b, 0, 0, 0, 1, 10, 1, "coralDark");
    box(b, 1, 2, 1, 1, 2, 1, "boardShade");
    box(b, 1, 5, 1, 1, 5, 1, "boardShade");
    box(b, 1, 8, 1, 1, 8, 1, "boardShade");
    // Front edge cream pages peek (south face y=10..11, east face x=12).
    box(b, 2, 10, 0, 12, 10, 0, "board");
    box(b, 2, 11, 0, 11, 11, 0, "paper");
    box(b, 12, 1, 0, 12, 10, 0, "paper");
    // Subtle cover title label plate.
    box(b, 3, 2, 1, 7, 5, 1, "board");
    box(b, 4, 3, 1, 6, 3, 1, "ink");
    box(b, 4, 4, 1, 5, 4, 1, "metal");
    // Right-side elastic closure band + peeking bottom bookmark ribbon.
    box(b, 9, 0, 1, 9, 10, 1, "amberHi");
    box(b, 9, 10, 0, 9, 10, 1, "amber");
    box(b, 5, 11, 0, 5, 11, 1, "amber");
  });
}

export function bookStackVolume(): BuiltVolume {
  return model(14, 12, 6, (b) => {
    // base book
    box(b, 0, 1, 0, 13, 10, 1, "blueFront");
    box(b, 1, 2, 1, 12, 9, 1, "paper");
    box(b, 0, 1, 1, 0, 10, 1, "boardShade");
    // middle book offset
    box(b, 2, 2, 2, 13, 11, 3, "sageFront");
    box(b, 3, 3, 3, 12, 10, 3, "paper");
    box(b, 12, 2, 3, 12, 11, 3, "sageDark");
    // top book short
    box(b, 1, 3, 4, 10, 9, 5, "coralFront");
    box(b, 2, 4, 5, 9, 8, 5, "paper");
    box(b, 9, 3, 5, 9, 9, 5, "coralDark");
    box(b, 3, 4, 5, 5, 4, 5, "amber");
  });
}

export function penCupVolume(): BuiltVolume {
  return model(8, 8, 9, (b) => {
    box(b, 1, 1, 0, 6, 6, 5, "board");
    box(b, 1, 1, 0, 6, 6, 0, "boardShade");
    box(b, 2, 2, 5, 5, 5, 5, "coffeeDark");
    // pencils / brush
    box(b, 2, 2, 6, 2, 2, 8, "amber");
    box(b, 2, 2, 8, 2, 2, 8, "ink");
    box(b, 4, 3, 6, 4, 3, 8, "sage");
    box(b, 5, 5, 6, 5, 5, 7, "coralHi");
    box(b, 4, 2, 6, 4, 2, 7, "wood");
  });
}

export function cardHolderVolume(): BuiltVolume {
  return model(10, 8, 7, (b) => {
    box(b, 1, 1, 0, 8, 6, 1, "woodDark");
    box(b, 1, 2, 1, 8, 6, 2, "wood");
    // angled slot + blank card
    box(b, 1, 1, 2, 8, 2, 5, "brass");
    box(b, 2, 2, 2, 7, 2, 5, "ink");
    box(b, 3, 2, 3, 6, 2, 6, "paper");
    box(b, 3, 2, 5, 6, 2, 5, "blueFront");
    box(b, 1, 5, 1, 8, 6, 2, "woodHi");
  });
}

export function deskBellVolume(): BuiltVolume {
  return model(8, 8, 5, (b) => {
    box(b, 1, 1, 0, 6, 6, 1, "ink");
    box(b, 2, 2, 1, 5, 5, 2, "ink");
    box(b, 2, 2, 2, 5, 5, 3, "brass");
    box(b, 3, 3, 3, 4, 4, 4, "paper");
    box(b, 3, 3, 4, 4, 4, 4, "ink");
  });
}

export function tabletVolume(): BuiltVolume {
  return model(22, 14, 3, (b) => {
    box(b, 1, 1, 0, 20, 12, 1, "ink");
    box(b, 2, 2, 1, 19, 11, 1, "screen");
    box(b, 4, 3, 2, 17, 10, 2, "screenGlow", true);
    box(b, 6, 4, 2, 11, 4, 2, "blueHi");
    box(b, 6, 6, 2, 15, 6, 2, "blueHi");
    box(b, 14, 8, 2, 17, 9, 2, "coralHi");
    box(b, 10, 0, 0, 11, 0, 0, "boardShade");
  });
}

function decorModel(
  id: string,
  object: string,
  surface: "ground" | "tabletop",
  solid: boolean,
  footprint: { readonly w: number; readonly h: number },
  volume: BuiltVolume
): DecorModel {
  return {
    id,
    object,
    surface,
    solid,
    footprint,
    lift: surface === "tabletop" ? 1 : 0,
    volume,
  };
}

/** Extended catalogue objects (merged into KIT by kit.ts). */
export const DECOR_MODELS = {
  vendingMachine: decorModel("vendingMachine", "vending_machine", "ground", true, { w: 30, h: 18 }, vendingMachineVolume()),
  retroFridge: decorModel("retroFridge", "retro_fridge", "ground", true, { w: 28, h: 18 }, retroFridgeVolume()),
  lowCoffeeStation: decorModel("lowCoffeeStation", "low_coffee_station", "ground", true, { w: 44, h: 18 }, lowCoffeeStationVolume()),
  recyclingStation: decorModel("recyclingStation", "recycling_station", "ground", true, { w: 26, h: 16 }, recyclingStationVolume()),
  parcelStack: decorModel("parcelStack", "parcel_stack", "ground", true, { w: 20, h: 16 }, parcelStackVolume()),
  servingTray: decorModel("servingTray", "serving_tray", "tabletop", false, { w: 24, h: 14 }, servingTrayVolume()),
  pastryDome: decorModel("pastryDome", "pastry_dome", "tabletop", false, { w: 18, h: 14 }, pastryDomeVolume()),
  jarSet: decorModel("jarSet", "jar_set", "tabletop", false, { w: 18, h: 10 }, jarSetVolume()),
  bottleSet: decorModel("bottleSet", "bottle_set", "tabletop", false, { w: 10, h: 8 }, bottleSetVolume()),
  fruitBowl: decorModel("fruitBowl", "fruit_bowl", "tabletop", false, { w: 14, h: 12 }, fruitBowlVolume()),
  breadBasket: decorModel("breadBasket", "bread_basket", "tabletop", false, { w: 14, h: 12 }, breadBasketVolume()),
  notebook: decorModel("notebook", "notebook", "tabletop", false, { w: 14, h: 12 }, notebookVolume()),
  bookStack: decorModel("bookStack", "book_stack", "tabletop", false, { w: 14, h: 12 }, bookStackVolume()),
  penCup: decorModel("penCup", "pen_cup", "tabletop", false, { w: 8, h: 8 }, penCupVolume()),
  cardHolder: decorModel("cardHolder", "card_holder", "tabletop", false, { w: 10, h: 8 }, cardHolderVolume()),
  deskBell: decorModel("deskBell", "desk_bell", "tabletop", false, { w: 8, h: 8 }, deskBellVolume()),
  tablet: decorModel("tablet", "tablet", "tabletop", false, { w: 22, h: 14 }, tabletVolume()),
} as const;
