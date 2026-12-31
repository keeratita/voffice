// Core voxel furniture & decor kit for the stack map.
//
// Palette-locked voxel models for the typed stack runtime, covering the
// redesigned open work neighbourhoods, pods/meeting rooms, reception/hall/nooks
// and coffee-shop family. Every model is assembled exclusively through `box` +
// palette tokens and built with normals. Character voxel volumes are
// intentionally NOT part of this kit: the Character is the layered 2D compositor.
//
// Footprints: ground furniture entries declare `footprint {w,h}` that
// mirrors the layout-v2 `propCatalog` single source (checked by tests). The
// shared map's derived SOLIDS remain the collision authority; these values
// are the visual/placement declarations consumed by compositions and previews.
// Tabletop entries carry `lift: 1` and are placed with `tabletopZ(support)`
// so their lowest voxel layer sits exactly one layer above the support's top
// layer (never coplanar). No model contains a floor-shadow sprite.

import type { RawVolume, BuiltVolume } from "./vendor/ply2d";
import { box, model } from "./volumes";
import type { StackToken } from "./palette";
import { DECOR_MODELS } from "./decorModels";
import { FOUNTAIN_FOOTPRINT, fountainVolume } from "./fountain";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export type KitSurface = "ground" | "tabletop";

export interface Footprint {
  readonly w: number;
  readonly h: number;
}

export interface KitModel {
  readonly id: string;
  /** Layout prop-catalog object name (`snake_case`) for layout v2 coverage. */
  readonly object: string;
  readonly surface: KitSurface;
  readonly solid: boolean;
  readonly footprint: Footprint;
  /** `1` for tabletop items (placed one layer above their support). */
  readonly lift: 0 | 1;
  readonly volume: BuiltVolume;
}

export type Ramp = { main: StackToken; hi: StackToken; front: StackToken; dark: StackToken };

const MINT: Ramp = { main: "mint", hi: "mintHi", front: "mintFront", dark: "mintDark" };
const CORAL: Ramp = { main: "coral", hi: "coralHi", front: "coralFront", dark: "coralDark" };
const BLUE: Ramp = { main: "blue", hi: "blueHi", front: "blueFront", dark: "blueDark" };

export const TABLETOP_LIFT = 1 as const;

/** Height (z) to place a tabletop model at so its bottom layer is +1 voxel
 * above the support's highest occupied layer (`support.h - 1`). */
export function tabletopZ(support: BuiltVolume | KitModel | number): number {
  const height =
    typeof support === "number"
      ? support
      : "volume" in support
        ? support.volume.h
        : support.h;
  if (!Number.isInteger(height) || height <= 0) {
    throw new RangeError(MAP_RUNTIME_ERRORS.supportHeightPositiveInt(height));
  }
  return height + (TABLETOP_LIFT - 1);
}

/** Lowest occupied layer of a tabletop volume placed at `z`; used by tests. */
export function lowestOccupiedLayer(volume: BuiltVolume): number {
  const { w, l, h, occ, strideZ } = volume;
  for (let z = 0; z < h; z++) {
    for (let y = 0; y < l; y++) {
      for (let x = 0; x < w; x++) {
        if (occ[z * (strideZ ?? w * l) + y * w + x]) return z;
      }
    }
  }
  return -1;
}

export function highestOccupiedLayer(volume: BuiltVolume): number {
  const { w, l, h, occ, strideZ } = volume;
  for (let z = h - 1; z >= 0; z--) {
    for (let y = 0; y < l; y++) {
      for (let x = 0; x < w; x++) {
        if (occ[z * (strideZ ?? w * l) + y * w + x]) return z;
      }
    }
  }
  return -1;
}

/* ---------------------------- shared builders ----------------------------- */

function addFeet(
  b: RawVolume,
  w: number,
  l: number,
  top: number,
  token: StackToken,
  size = 4,
  inset = 4
): void {
  const s = size - 1;
  const right = w - inset - size;
  const far = l - inset - size;
  box(b, inset, inset, 0, inset + s, inset + s, top, token);
  box(b, right, inset, 0, right + s, inset + s, top, token);
  box(b, inset, far, 0, inset + s, far + s, top, token);
  box(b, right, far, 0, right + s, far + s, top, token);
}

export function buildDeskVolume(w: number, l: number, h: number, tall: boolean, ramp: Ramp = MINT): BuiltVolume {
  return model(w, l, h, (b) => {
    const legTop = tall ? 11 : 10;
    addFeet(b, w, l, legTop, ramp.dark, 4, 4);
    const bodyTop = h - 5;
    box(b, 2, 4, legTop + 1, w - 3, l - 5, bodyTop, ramp.front);
    // Modesty/drawer apron on the front face.
    box(b, 8, l - 4, legTop + 2, Math.min(27, w - 10), l - 2, bodyTop - 1, ramp.dark);
    box(b, 15, l - 4, legTop + 4, 18, l - 2, legTop + 5, "brass");
    // Desktop: surface highlight is the final layer (h - 1).
    box(b, 1, 1, h - 4, w - 2, l - 2, h - 2, ramp.main);
    box(b, 1, 1, h - 1, w - 2, l - 2, h - 1, ramp.hi);
  });
}

function buildDeskBank(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    const legTop = 10;
    addFeet(b, w, l, legTop, MINT.dark, 4, 5);
    // center support frames
    const mid = Math.floor(w / 2) - 2;
    box(b, mid, 6, 0, mid + 3, 9, legTop, MINT.dark);
    box(b, mid, l - 10, 0, mid + 3, l - 7, legTop, MINT.dark);
    const bodyTop = h - 5;
    box(b, 2, 4, legTop + 1, w - 3, l - 5, bodyTop, MINT.front);
    // Two pedestal drawers, one per workstation.
    const drawerTop = bodyTop - 1;
    for (const dx of [14, w - 42]) {
      box(b, dx, l - 4, legTop + 2, dx + 21, l - 2, drawerTop, MINT.dark);
      box(b, dx + 7, l - 4, legTop + 4, dx + 10, l - 2, legTop + 5, "brass");
    }
    box(b, 1, 1, h - 4, w - 2, l - 2, h - 2, MINT.main);
    box(b, 1, 1, h - 1, w - 2, l - 2, h - 1, MINT.hi);
  });
}

function buildLongTable(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    const topStart = h - 4;
    const legTop = topStart - 6;
    const legW = 5;
    // Four corner legs + midpoint trestles for the long training tables.
    for (const px of [8, w - 8 - legW + 1]) {
      for (const py of [6, l - 6 - legW + 1]) {
        box(b, px, py, 0, px + legW - 1, py + legW - 1, legTop, MINT.dark);
      }
    }
    const midX = Math.floor(w / 2) - 2;
    box(b, midX, 7, 0, midX + 3, 11, legTop, MINT.dark);
    box(b, midX, l - 12, 0, midX + 3, l - 8, legTop, MINT.dark);
    // Deep apron frame beneath the slab.
    box(b, 3, 5, legTop + 1, w - 4, l - 6, topStart - 1, MINT.front);
    box(b, 6, l - 4, topStart - 2, w - 7, l - 2, topStart - 1, MINT.dark);
    box(b, 1, 2, topStart, w - 2, l - 3, h - 2, MINT.main);
    box(b, 1, 2, h - 1, w - 2, l - 3, h - 1, MINT.hi);
  });
}

function buildWoodTable(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    const topStart = h - 4;
    const legTop = topStart - 4;
    addFeet(b, w, l, legTop, "brass", 4, 4);
    box(b, 2, 4, legTop + 1, w - 3, l - 5, topStart - 1, "woodFront");
    box(b, 1, 1, topStart, w - 2, l - 2, h - 2, "wood");
    box(b, 1, 1, h - 1, w - 2, l - 2, h - 1, "woodHi");
  });
}

export function buildSofaVolume(w: number, l: number, ramp: Ramp): BuiltVolume {
  const h = 27;
  return model(w, l, h, (b) => {
    addFeet(b, w, l, 3, "brass", 4, 5);
    // Plinth / base frame with rounded front corners and dark shadow lip.
    box(b, 1, 4, 2, w - 2, l - 4, 9, ramp.dark);
    box(b, 0, 5, 3, w - 1, l - 5, 10, ramp.front);
    // Split plush seat cushions with crisp centre crease and soft bevelled tops.
    const mid = Math.floor(w / 2);
    box(b, 4, 11, 7, mid - 2, l - 4, 12, ramp.main);
    box(b, mid + 1, 11, 7, w - 5, l - 4, 12, ramp.main);
    box(b, 5, 12, 13, mid - 3, l - 5, 14, ramp.hi);
    box(b, mid + 2, 12, 13, w - 6, l - 5, 14, ramp.hi);
    // Front cushion piping roll.
    box(b, 5, l - 4, 11, mid - 3, l - 3, 12, ramp.hi);
    box(b, mid + 2, l - 4, 11, w - 6, l - 3, 12, ramp.hi);
    box(b, mid - 1, 10, 8, mid, l - 4, 13, ramp.dark);
    // Sculpted thick backrest with rounded top crest and tufted button dimples.
    box(b, 2, 3, 10, w - 3, 10, 23, ramp.main);
    box(b, 2, 3, 10, w - 3, 5, 24, ramp.front);
    box(b, 3, 3, 24, w - 4, 9, 25, ramp.hi);
    box(b, 5, 4, 26, w - 6, 8, 26, ramp.hi);
    // Upholstered rear shell (y=3): wood/brass lower apron rail, framed twin
    // back panels with vertical side piping, centre seam and lumbar tuck.
    box(b, 2, 3, 3, w - 3, 4, 5, "woodDark");
    box(b, 3, 3, 4, w - 4, 3, 4, "woodFront");
    box(b, 4, 3, 3, w - 5, 3, 3, "brass");
    box(b, 2, 3, 6, w - 3, 3, 23, ramp.front);
    box(b, 2, 3, 10, w - 3, 3, 10, ramp.dark); // lower lumbar seam
    box(b, 6, 3, 11, mid - 3, 3, 21, ramp.main);
    box(b, mid + 2, 3, 11, w - 7, 3, 21, ramp.main);
    box(b, mid - 1, 3, 6, mid, 3, 24, ramp.dark); // rear centre split seam
    box(b, 5, 3, 6, 5, 3, 23, ramp.dark); // left arm/back seam
    box(b, w - 6, 3, 6, w - 6, 3, 23, ramp.dark); // right arm/back seam
    box(b, 4, 3, 22, w - 5, 3, 22, ramp.dark); // upper welt shadow
    box(b, 4, 3, 23, w - 5, 3, 23, ramp.hi); // upper welt highlight
    // Rear stitched button pips on each back panel for north-facing views.
    for (const bx of [Math.floor(mid / 2), mid + Math.floor(mid / 2) - 1] as const) {
      box(b, bx, 3, 16, bx + 1, 3, 17, ramp.dark);
      box(b, bx, 3, 18, bx + 1, 3, 18, ramp.hi);
    }
    // Centre backrest seam and four subtle tufted button pips on the front.
    box(b, mid - 1, 4, 12, mid, 10, 25, ramp.front);
    for (const bx of [16, 32, w - 33, w - 17] as const) {
      box(b, bx, 10, 18, bx + 1, 10, 19, ramp.dark);
      box(b, bx, 10, 20, bx + 1, 10, 20, ramp.hi);
    }
    // Rounded chunky armrests with top roll highlights.
    for (const [ax0, ax1] of [[0, 5], [w - 6, w - 1]] as const) {
      box(b, ax0, 4, 10, ax1, l - 4, 20, ramp.front);
      box(b, ax0 + 1, 3, 11, ax1 - 1, l - 3, 21, ramp.main);
      box(b, ax0 + 1, 4, 22, ax1 - 1, l - 4, 22, ramp.hi);
      box(b, ax0 + 1, l - 3, 15, ax1 - 1, l - 2, 17, ramp.hi);
    }
  });
}

export function buildArmchair(w: number, l: number, ramp: Ramp): BuiltVolume {
  return model(w, l, 24, (b) => {
    addFeet(b, w, l, 2, "brass", 3, 4);
    box(b, 1, 4, 2, w - 2, l - 4, 8, ramp.dark);
    box(b, 0, 5, 3, w - 1, l - 5, 9, ramp.front);
    // Plush single seat cushion with rounded top highlight.
    box(b, 4, 10, 6, w - 5, l - 4, 11, ramp.main);
    box(b, 5, 11, 12, w - 6, l - 5, 13, ramp.hi);
    box(b, 5, l - 4, 10, w - 6, l - 3, 11, ramp.hi);
    // Sculpted backrest with rounded crest and two tufted button dimples.
    box(b, 2, 3, 10, w - 3, 9, 20, ramp.main);
    box(b, 2, 3, 10, w - 3, 5, 21, ramp.front);
    box(b, 3, 3, 21, w - 4, 8, 22, ramp.hi);
    box(b, 5, 4, 23, w - 6, 7, 23, ramp.hi);
    // Upholstered rear shell (y=3): wood/brass lower apron rail, side piping,
    // inset lumbar cushion panel and upper welt crest.
    box(b, 2, 3, 3, w - 3, 4, 5, "woodDark");
    box(b, 3, 3, 4, w - 4, 3, 4, "woodFront");
    box(b, 4, 3, 3, w - 5, 3, 3, "brass");
    box(b, 2, 3, 6, w - 3, 3, 20, ramp.front);
    box(b, 2, 3, 9, w - 3, 3, 9, ramp.dark);
    box(b, 7, 3, 10, w - 8, 3, 18, ramp.main);
    box(b, 6, 3, 6, 6, 3, 20, ramp.dark);
    box(b, w - 7, 3, 6, w - 7, 3, 20, ramp.dark);
    box(b, 5, 3, 19, w - 6, 3, 19, ramp.dark);
    box(b, 5, 3, 20, w - 6, 3, 20, ramp.hi);
    const rmid = Math.floor(w / 2);
    box(b, rmid - 1, 3, 10, rmid, 3, 18, ramp.dark); // crisp vertical stitch
    for (const bx of [12, w - 14] as const) {
      box(b, bx, 9, 16, bx + 1, 9, 17, ramp.dark);
      box(b, bx, 9, 18, bx + 1, 9, 18, ramp.hi);
    }
    // Rounded armrests with top highlight roll.
    for (const [ax0, ax1] of [[0, 5], [w - 6, w - 1]] as const) {
      box(b, ax0, 4, 10, ax1, l - 4, 17, ramp.front);
      box(b, ax0 + 1, 3, 11, ax1 - 1, l - 3, 18, ramp.main);
      box(b, ax0 + 1, 4, 19, ax1 - 1, l - 4, 19, ramp.hi);
    }
  });
}

function buildReceptionDesk(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    addFeet(b, w, l, 9, "mintDark", 4, 5);
    box(b, 1, 4, 10, w - 2, l - 3, 19, MINT.front);
    // Wooden front panel with a brass credential strip.
    box(b, w / 2 - 24, l - 4, 8, w / 2 + 23, l - 2, 19, "woodFront");
    box(b, w / 2 - 16, l - 4, 15, w / 2 + 15, l - 2, 16, "brass");
    box(b, 1, 1, 20, w - 2, l - 2, h - 2, MINT.main);
    box(b, 1, 1, h - 1, w - 2, l - 2, h - 1, MINT.hi);
  });
}

function buildCounterBar(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    addFeet(b, w, l, 9, MINT.dark, 5, 5);
    box(b, 1, 3, 8, w - 1, l - 3, 22, MINT.front);
    // Repeating milled-front cabinets with brass pulls along the customer face.
    for (let x = 10; x + 18 < w - 6; x += 24) {
      box(b, x, l - 3, 10, x + 17, l - 2, 20, MINT.dark);
      box(b, x + 7, l - 3, 15, x + 10, l - 2, 16, "brass");
    }
    // Lower brass rail + flush laminated top extending cleanly to the east miter.
    box(b, 0, 1, 23, w - 1, l - 2, 27, MINT.main);
    box(b, 0, 1, 28, w - 1, l - 2, h - 1, MINT.hi);
    box(b, 0, l - 3, 23, w - 1, l - 2, 26, "brass");
  });
}

function buildCoffeeTable(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    addFeet(b, w, l, 7, "brass", 3, 4);
    box(b, 1, 4, 8, w - 2, l - 5, h - 5, "woodFront");
    box(b, 0, 1, h - 4, w - 1, l - 2, h - 2, "wood");
    box(b, 0, 1, h - 1, w - 1, l - 2, h - 1, "woodHi");
  });
}

function buildBistroTable(w: number, l: number, h: number): BuiltVolume {
  // Round café pedestal bistro table (64×30×14): stepped oval timber top with a
  // three-tone bevel rim, turned central column with brass collars and a
  // weighted dark cast-iron base disc — informed by the café furniture boards.
  // Keeps the same 64×30×14 support envelope as the lounge coffee table.
  return model(w, l, h, (b) => {
    const cx = (w - 1) / 2;
    const cy = (l - 1) / 2;
    const oval = (z0: number, z1: number, rx: number, ry: number, token: StackToken) => {
      for (let y = 0; y < l; y++) {
        const ny = (y - cy) / ry;
        const rem = 1 - ny * ny;
        if (rem <= 0) continue;
        const half = rx * Math.sqrt(rem);
        const x0 = Math.max(0, Math.ceil(cx - half - 1e-9));
        const x1 = Math.min(w - 1, Math.floor(cx + half + 1e-9));
        if (x0 <= x1) box(b, x0, y, z0, x1, y, z1, token);
      }
    };
    // Cast base disc, metal wear ring and turned pedestal column.
    oval(0, 1, 18.6, 9.2, "inkDark");
    oval(2, 2, 18.0, 8.9, "ink");
    oval(2, 2, 16.6, 8.0, "metalDark");
    box(b, 26, 10, 3, 37, 19, 4, "woodFront");
    box(b, 27, 11, 4, 36, 18, 4, "wood");
    box(b, 28, 11, 5, 35, 18, 8, "woodFront");
    box(b, 29, 12, 5, 30, 18, 8, "woodDark");
    box(b, 28, 11, 9, 35, 18, 10, "brass");
    box(b, 29, 12, 9, 34, 17, 10, "brassHi");
    box(b, 24, 9, 10, 39, 20, 10, "woodDark");
    // Bevelled oval top: darker bevel, warm mid lip and bright top plane at z13.
    oval(11, 11, 31.7, 14.8, "woodFront");
    oval(12, 12, 31.7, 14.8, "wood");
    oval(13, 13, 31.7, 14.8, "woodHi");
  });
}

function buildSideboardCabinet(w: number, l: number): BuiltVolume {
  return model(w, l, 36, (b) => {
    box(b, 0, 0, 0, w - 1, l - 2, 27, "wood");
    box(b, 0, 0, 0, 1, l - 2, 27, "woodDark");
    box(b, w - 2, 0, 0, w - 1, l - 2, 27, "woodDark");
    box(b, 0, 0, 28, w - 1, l - 2, 30, "woodHi");
    // Two inset drawer fronts on the visible (south) face.
    for (const [z0, z1, kz] of [[3, 12, 8], [16, 25, 21]] as const) {
      box(b, 3, l - 1, z0, w - 4, l - 1, z1, "woodFront");
      box(b, 5, l - 1, z0 + 1, w - 6, l - 1, z0 + 2, "woodHi");
      box(b, Math.floor(w / 2) - 2, l - 1, kz, Math.floor(w / 2) + 1, l - 1, kz + 1, "brass");
    }
    // Small vessels on top (highest layer fills the 36px envelope).
    box(b, 4, 3, 31, 9, 8, 35, "sage");
    box(b, 13, 5, 31, 18, 10, 34, BLUE.front);
  });
}

function buildBookshelf(w: number, l: number): BuiltVolume {
  return model(w, l, 36, (b) => {
    const f = l - 2; // back slab depth, books protrude on the front plane
    box(b, 0, 0, 0, w - 1, f, 27, "wood");
    box(b, 0, 0, 0, 1, f, 27, "woodDark");
    box(b, w - 2, 0, 0, w - 1, f, 27, "woodDark");
    box(b, 0, 0, 28, w - 1, f, 30, "woodHi");
    const bookTokens: StackToken[] = [
      "coralFront", "blueFront", "sageDark", "brass", "red", "mintFront", "pot", "amber",
    ];
    for (let shelf = 0; shelf < 3; shelf++) {
      const z0 = 4 + shelf * 8;
      box(b, 2, l - 1, z0, w - 3, l - 1, z0, "woodDark");
      let x = 3;
      let i = shelf * 4;
      while (x < w - 4) {
        const bw = 2 + (i % 3);
        const bh = 4 + (i % 2);
        if (x + bw - 1 > w - 3) break;
        box(b, x, l - 1, z0 + 1, x + bw - 1, l - 1, Math.min(26, z0 + bh), bookTokens[i % bookTokens.length]);
        x += bw + 1;
        i++;
      }
    }
    box(b, 6, 4, 31, 11, 9, 34, "sage");
    box(b, 20, 5, 31, 25, 9, 33, BLUE.front);
    box(b, 34, 4, 31, 38, 9, 35, "red");
  });
}

function buildPlantVolume(w: number, l: number, h: number, large: boolean): BuiltVolume {
  return model(w, l, h, (b) => {
    if (large) {
      box(b, 6, 3, 0, 19, 12, 8, "pot");
      box(b, 6, 3, 8, 19, 12, 9, "potHi");
      box(b, 9, 5, 10, 16, 10, 24, "sageDark");
      box(b, 3, 2, 16, 22, 13, 28, "sage");
      box(b, 7, 4, 22, 18, 12, 34, "sageHi");
      box(b, 9, 5, 34, 16, 10, h - 1, "sage");
      box(b, 0, 5, 14, 3, 12, 24, "sage");
      box(b, 22, 5, 16, 25, 13, 26, "sage");
      box(b, 5, 1, 24, 10, 4, 32, "sageHi");
      box(b, 16, 11, 26, 21, 14, 34, "sageHi");
    } else {
      box(b, 4, 3, 0, 15, 10, 6, "pot");
      box(b, 4, 3, 6, 15, 10, 7, "potHi");
      box(b, 7, 4, 8, 12, 9, 17, "sageDark");
      box(b, 2, 2, 12, 17, 11, 20, "sage");
      box(b, 5, 4, 17, 14, 10, h - 1, "sageHi");
      box(b, 0, 4, 11, 2, 10, 17, "sage");
      box(b, 17, 4, 12, 19, 10, 18, "sage");
    }
  });
}

function buildFloorLamp(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    // Weighted circular brass base disc + collar.
    box(b, 5, 3, 0, 12, 12, 1, "brassDark");
    box(b, 3, 5, 0, 14, 10, 1, "brassDark");
    box(b, 4, 4, 1, 13, 11, 2, "brass");
    box(b, 6, 5, 2, 11, 10, 2, "brassHi");
    // Slim brass pole + subtle pull-chain under the right shade rim.
    box(b, 8, 7, 3, 9, 8, 28, "brass");
    box(b, 8, 7, 3, 8, 8, 28, "brassDark");
    box(b, 12, 8, 24, 12, 8, 28, "brassHi");
    box(b, 12, 8, 23, 12, 8, 23, "brassDark");
    // Tapered drum/cone shade flaring down with warm glowing rim.
    box(b, 2, 3, 29, 15, 12, 32, MINT.main);
    box(b, 3, 4, 33, 14, 11, 36, MINT.main);
    box(b, 4, 5, 37, 13, 10, 39, MINT.hi);
    box(b, 5, 6, 40, 12, 9, 40, MINT.hi);
    box(b, 8, 7, 41, 9, 8, h - 1, "brassHi");
    box(b, 4, 5, 29, 13, 10, 31, "glow", true);
  });
}

function buildWaterCooler(w: number, l: number, h: number): BuiltVolume {
  return model(w, l, h, (b) => {
    box(b, 1, 1, 0, 20, 14, 26, "board");
    box(b, 1, 1, 7, 20, 14, 8, "blueDark");
    box(b, 0, 1, 0, 21, 15, 2, "coffeeDark");
    box(b, 6, 2, 27, 15, 12, h - 1, BLUE.front);
    box(b, 7, 3, h - 1, 14, 11, h - 1, BLUE.hi);
    box(b, 8, 15, 14, 13, 15, 17, "screenGlow", true);
    box(b, 9, 15, 20, 12, 15, 22, "red");
  });
}

function buildMonitor(): BuiltVolume {
  // Compact traditional 4:3 desktop monitor (24×9×18): dark bezel, weighted
  // tilting stand, webcam dot, spreadsheet/work-panel screen face.
  return model(24, 9, 18, (b) => {
    box(b, 7, 5, 0, 16, 8, 1, "metalDark");
    box(b, 8, 5, 1, 15, 8, 1, "metal");
    box(b, 10, 3, 2, 13, 5, 5, "metalDark");
    box(b, 10, 2, 5, 13, 5, 6, "metal");
    box(b, 0, 0, 5, 23, 3, 17, "ink");
    box(b, 1, 1, 6, 22, 3, 16, "inkDark");
    // Rear casing (y=0): bevelled dark panel, vents, VESA collar & emblem.
    box(b, 2, 0, 16, 21, 0, 16, "metalDark");
    box(b, 2, 0, 6, 21, 0, 6, "metalDark");
    box(b, 2, 0, 7, 21, 0, 15, "coffeeDark");
    box(b, 4, 0, 14, 9, 0, 14, "inkDark");
    box(b, 14, 0, 14, 19, 0, 14, "inkDark");
    box(b, 11, 0, 13, 12, 0, 13, "metalHi");
    box(b, 9, 0, 7, 14, 0, 10, "metalDark");
    box(b, 10, 0, 8, 13, 0, 9, "metal");
    box(b, 11, 0, 5, 12, 0, 6, "inkDark");
    box(b, 2, 3, 7, 21, 3, 15, "screen");
    // Spreadsheet-style window content (front plane y=3).
    box(b, 3, 3, 14, 20, 3, 15, "screenGlow", true);
    box(b, 4, 3, 14, 9, 3, 14, "blueHi");
    box(b, 4, 3, 11, 16, 3, 12, "screenGlow", true);
    box(b, 4, 3, 9, 12, 3, 10, "screenGlow", true);
    box(b, 14, 3, 8, 19, 3, 11, "coralHi");
    box(b, 4, 3, 7, 18, 3, 7, "blueFront");
    box(b, 11, 3, 16, 12, 3, 16, "sageHi", true);
  });
}

function buildMonitorWide(): BuiltVolume {
  // Modern 16:9 widescreen monitor (34×9×18): slim charcoal bezel, brushed
  // metal stand and a split code-editor / chart view.
  return model(34, 9, 18, (b) => {
    box(b, 11, 5, 0, 22, 8, 1, "metalDark");
    box(b, 12, 5, 1, 21, 8, 1, "metal");
    box(b, 15, 3, 2, 18, 5, 4, "metalDark");
    box(b, 15, 2, 4, 18, 5, 5, "metal");
    box(b, 0, 0, 5, 33, 2, 16, "ink");
    // Rear casing (y=0): brushed bezel lips, split vents, VESA hub & emblem.
    box(b, 2, 0, 15, 31, 0, 15, "metalDark");
    box(b, 2, 0, 6, 31, 0, 6, "metalDark");
    box(b, 2, 0, 7, 31, 0, 14, "coffeeDark");
    box(b, 5, 0, 13, 12, 0, 13, "inkDark");
    box(b, 21, 0, 13, 28, 0, 13, "inkDark");
    box(b, 16, 0, 12, 17, 0, 12, "metalHi");
    box(b, 14, 0, 7, 19, 0, 10, "metalDark");
    box(b, 15, 0, 8, 18, 0, 9, "metal");
    box(b, 16, 0, 5, 17, 0, 6, "inkDark");
    box(b, 1, 2, 6, 32, 2, 15, "screen");
    // Editor pane left, chart/widget pane right.
    box(b, 2, 2, 14, 18, 2, 5, "blueDark");
    box(b, 3, 2, 14, 9, 2, 14, "screenGlow", true);
    box(b, 3, 2, 12, 16, 2, 12, "screenGlow", true);
    box(b, 3, 2, 10, 11, 2, 10, "blueHi");
    box(b, 3, 2, 8, 13, 2, 8, "screenGlow", true);
    box(b, 21, 2, 6, 31, 2, 13, "screen");
    box(b, 22, 2, 12, 30, 2, 13, "screenGlow", true);
    box(b, 23, 2, 9, 25, 2, 11, "coralHi");
    box(b, 27, 2, 8, 29, 2, 11, "amberHi");
    box(b, 22, 2, 7, 30, 2, 7, "blueHi");
    box(b, 2, 2, 6, 31, 2, 6, "coffeeDark");
    box(b, 16, 2, 15, 17, 2, 15, "sageHi", true);
  });
}

function buildMonitorDual(): BuiltVolume {
  // Dual-display workstation (44×10×19): offset left code screen and right
  // dashboard/chart screen on a shared metal post + cross-arm.
  return model(44, 10, 19, (b) => {
    box(b, 17, 6, 0, 26, 9, 1, "metalDark");
    box(b, 18, 6, 1, 25, 9, 1, "metal");
    box(b, 20, 4, 2, 23, 7, 7, "metalDark");
    box(b, 20, 4, 5, 23, 6, 6, "metal");
    // Cross-arm linking both hinges.
    box(b, 17, 4, 7, 26, 5, 8, "metal");
    // Left screen.
    box(b, 0, 0, 4, 20, 2, 17, "ink");
    box(b, 2, 0, 16, 18, 0, 16, "metalDark");
    box(b, 2, 0, 5, 18, 0, 5, "metalDark");
    box(b, 2, 0, 6, 18, 0, 15, "coffeeDark");
    box(b, 4, 0, 14, 16, 0, 14, "inkDark");
    box(b, 9, 0, 12, 11, 0, 12, "metalHi");
    box(b, 8, 0, 7, 12, 0, 10, "metalDark");
    box(b, 9, 0, 8, 11, 0, 9, "metal");
    box(b, 1, 2, 5, 19, 2, 16, "screen");
    box(b, 2, 2, 15, 18, 2, 16, "blueDark");
    box(b, 3, 2, 15, 9, 2, 15, "screenGlow", true);
    box(b, 3, 2, 13, 17, 2, 13, "screenGlow", true);
    box(b, 3, 2, 11, 12, 2, 11, "blueHi");
    box(b, 3, 2, 9, 15, 2, 9, "screenGlow", true);
    box(b, 3, 2, 7, 18, 2, 7, "blueFront");
    // Right screen (slightly taller).
    box(b, 23, 0, 5, 43, 3, 18, "ink");
    box(b, 25, 0, 17, 41, 0, 17, "metalDark");
    box(b, 25, 0, 6, 41, 0, 6, "metalDark");
    box(b, 25, 0, 7, 41, 0, 16, "coffeeDark");
    box(b, 27, 0, 15, 39, 0, 15, "inkDark");
    box(b, 32, 0, 13, 34, 0, 13, "metalHi");
    box(b, 31, 0, 8, 35, 0, 11, "metalDark");
    box(b, 32, 0, 9, 34, 0, 10, "metal");
    box(b, 24, 3, 6, 42, 3, 17, "screen");
    box(b, 25, 3, 16, 41, 3, 17, "screenGlow", true);
    box(b, 25, 3, 14, 34, 3, 14, "blueDark");
    box(b, 26, 3, 9, 28, 3, 13, "coralHi");
    box(b, 30, 3, 10, 32, 3, 13, "blueHi");
    box(b, 34, 3, 8, 37, 3, 13, "amberHi");
    box(b, 39, 3, 8, 41, 3, 13, "screenGlow", true);
    box(b, 25, 3, 7, 41, 3, 7, "blueFront");
  });
}

function buildAllInOne(): BuiltVolume {
  // Modern all-in-one desktop (28×9×22): light metal chassis, dark glass
  // bezel, bright dashboard screen and a small branded chin beneath.
  return model(28, 9, 22, (b) => {
    box(b, 8, 5, 0, 19, 8, 1, "metalDark");
    box(b, 9, 5, 1, 18, 8, 1, "metal");
    box(b, 11, 3, 2, 16, 5, 4, "metalDark");
    box(b, 11, 2, 4, 16, 5, 5, "metal");
    box(b, 0, 0, 5, 27, 2, 21, "metal");
    // Rear brushed shell (y=0): top sheen, exhaust slit, emblem, hinge & I/O.
    box(b, 2, 0, 20, 25, 0, 20, "metalHi");
    box(b, 8, 0, 19, 19, 0, 19, "metalDark");
    box(b, 2, 0, 6, 25, 0, 6, "metalDark");
    box(b, 12, 0, 14, 15, 0, 16, "paper");
    box(b, 13, 0, 15, 14, 0, 15, "metalHi");
    box(b, 11, 0, 7, 16, 0, 10, "metalDark");
    box(b, 12, 0, 8, 15, 0, 9, "ink");
    box(b, 5, 0, 7, 8, 0, 7, "ink");
    box(b, 20, 0, 7, 22, 0, 7, "ink");
    box(b, 1, 2, 6, 26, 2, 20, "ink");
    box(b, 2, 2, 7, 25, 2, 19, "screen");
    // Dashboard screen content.
    box(b, 3, 2, 18, 24, 2, 19, "blue");
    box(b, 4, 2, 18, 11, 2, 18, "screenGlow", true);
    box(b, 4, 2, 15, 12, 2, 16, "screenGlow", true);
    box(b, 4, 2, 13, 8, 2, 13, "blueHi");
    box(b, 15, 2, 12, 23, 2, 16, "coralHi");
    box(b, 16, 2, 11, 22, 2, 12, "amberHi");
    box(b, 4, 2, 9, 23, 2, 10, "screenGlow", true);
    box(b, 4, 2, 7, 23, 2, 7, "blueFront");
    // Chin strip: speaker vent pips and a warm power LED.
    box(b, 3, 2, 5, 24, 2, 6, "metalHi");
    box(b, 5, 2, 5, 6, 2, 5, "ink");
    box(b, 8, 2, 5, 9, 2, 5, "ink");
    box(b, 20, 2, 5, 21, 2, 5, "amber");
    box(b, 13, 2, 20, 14, 2, 20, "sageHi", true);
  });
}

function buildKeyboard(): BuiltVolume {
  // Full-size office keyboard (26×7×4): dark chassis, light key grid with a
  // dedicated numpad block, coloured modifier/enter accents and space bar.
  return model(26, 7, 4, (b) => {
    box(b, 0, 0, 0, 25, 6, 1, "inkDark");
    box(b, 1, 1, 2, 24, 5, 2, "metalDark");
    // Three raised key rows; dark gutters stay visible.
    for (const y of [1, 3] as const) {
      for (let x = 2; x + 1 <= 16; x += 3) {
        box(b, x, y, 3, x + 1, y, 3, "board");
      }
      for (let x = 18; x + 1 <= 23; x += 3) {
        box(b, x, y, 3, x + 1, y, 3, "boardShade");
      }
    }
    box(b, 2, 5, 3, 5, 5, 3, "blueHi");
    box(b, 6, 5, 3, 8, 5, 3, "board");
    box(b, 10, 5, 3, 16, 5, 3, "boardShade");
    box(b, 18, 5, 3, 23, 5, 3, "metal");
    box(b, 22, 1, 3, 23, 1, 3, "amber");
    box(b, 14, 3, 3, 16, 3, 3, "coralHi");
  });
}

function buildKeyboardCompact(): BuiltVolume {
  // Tenkeyless compact keyboard (22×6×3): slim silver case, low-profile keys
  // and a brighter accent row.
  return model(22, 6, 3, (b) => {
    box(b, 0, 0, 0, 21, 5, 1, "metal");
    box(b, 0, 0, 1, 21, 5, 1, "metalDark");
    box(b, 1, 1, 2, 20, 4, 2, "boardShade");
    for (const y of [2, 3] as const) {
      for (let x = 2; x + 1 <= 19; x += 3) {
        box(b, x, y, 2, x + 1, y, 2, "board");
      }
    }
    box(b, 5, 4, 2, 14, 4, 2, "board");
    box(b, 1, 1, 2, 1, 1, 2, "coralHi");
    box(b, 20, 1, 2, 20, 1, 2, "blueHi");
    box(b, 19, 3, 2, 20, 3, 2, "metal");
  });
}

function buildMouse(): BuiltVolume {
  // Classic wired optical mouse (6×7×5): dark contoured shell, split buttons,
  // central wheel and short USB cable stub.
  return model(6, 7, 5, (b) => {
    box(b, 1, 1, 0, 4, 5, 1, "ink");
    box(b, 1, 1, 2, 4, 5, 2, "inkDark");
    box(b, 2, 0, 2, 3, 2, 3, "ink");
    box(b, 1, 1, 3, 2, 2, 3, "metal");
    box(b, 4, 1, 3, 4, 2, 3, "metal");
    box(b, 2, 2, 4, 3, 2, 4, "brass");
    box(b, 2, 3, 3, 3, 4, 3, "inkDark");
    box(b, 2, 6, 0, 3, 6, 0, "ink");
  });
}

function buildMouseSlim(): BuiltVolume {
  // Wireless travel mouse (7×6×4): low-profile pale shell, dark rim and a
  // thin blue scroll wheel.
  return model(7, 6, 4, (b) => {
    box(b, 1, 0, 0, 5, 4, 1, "metal");
    box(b, 1, 1, 1, 5, 3, 2, "board");
    box(b, 2, 1, 2, 4, 1, 2, "metalHi");
    box(b, 2, 2, 3, 3, 2, 3, "blue");
    box(b, 4, 2, 3, 4, 3, 3, "boardShade");
    box(b, 1, 0, 1, 1, 4, 1, "metalDark");
    box(b, 5, 0, 1, 5, 4, 1, "metalDark");
    box(b, 2, 5, 0, 4, 5, 0, "metalDark");
  });
}

function buildMug(): BuiltVolume {
  return model(7, 6, 7, (b) => {
    box(b, 1, 1, 0, 5, 4, 5, "board");
    box(b, 2, 2, 5, 4, 3, 5, "red");
    box(b, 6, 2, 1, 6, 3, 3, "board");
  });
}

function buildPaper(): BuiltVolume {
  // Stacked desk sheets (16×10×2) with slight offset edge, coral header tab
  // and crisp ruled lines.
  return model(16, 10, 2, (b) => {
    box(b, 0, 1, 0, 14, 9, 0, "boardShade");
    box(b, 1, 0, 0, 15, 8, 1, "paper");
    box(b, 2, 1, 1, 5, 2, 1, "coralFront");
    box(b, 7, 1, 1, 13, 1, 1, "blueFront");
    box(b, 2, 4, 1, 13, 4, 1, "metal");
    box(b, 2, 6, 1, 10, 6, 1, "metal");
  });
}

function buildLaptop(): BuiltVolume {
  // Graphite 14" workstation laptop (footprint 28×16, body 22×12×14):
  // slim 2-voxel lid so the top edge stays razor-thin under oblique camera,
  // crisp separated key rows with wide spacebar, and recessed trackpad.
  return model(28, 16, 14, (b) => {
    // Slim deck (x=3..24, y=4..13, z=0..1), flush with the lid width.
    box(b, 3, 4, 0, 24, 13, 0, "inkDark");
    box(b, 3, 4, 1, 24, 12, 1, "metal");
    box(b, 3, 13, 1, 24, 13, 1, "metalDark");
    box(b, 12, 13, 1, 15, 13, 1, "inkDark"); // thumb opening notch
    // Keyboard well (dark gutter separates row 1 y=6 from row 2 y=9 under 0.68 squash).
    box(b, 4, 5, 1, 23, 9, 1, "ink");
    for (let x = 5; x <= 21; x += 2) {
      box(b, x, 6, 1, x, 6, 1, x === 5 ? "coralHi" : "boardShade");
    }
    for (const x of [5, 7, 19, 21] as const) {
      box(b, x, 9, 1, x, 9, 1, x === 21 ? "blueHi" : "boardShade");
    }
    box(b, 9, 9, 1, 17, 9, 1, "board"); // spacebar
    // Subtle recessed glass trackpad on clean palm rest.
    box(b, 10, 11, 1, 17, 12, 1, "board");
    box(b, 11, 11, 1, 16, 12, 1, "paper");
    // Hinge strip bridging deck and lid.
    box(b, 5, 3, 1, 22, 4, 1, "inkDark");
    // Thin 2-voxel lid (y=2 rear shell, y=3 front display) with 18×9 screen.
    box(b, 3, 2, 2, 24, 3, 13, "inkDark");
    // Brushed rear lid face (y=2).
    box(b, 4, 2, 3, 23, 2, 12, "ink");
    box(b, 4, 2, 12, 23, 2, 12, "metalDark"); // top bevel sheen
    box(b, 4, 2, 3, 23, 2, 3, "metalDark"); // bottom hinge lip
    box(b, 13, 2, 7, 14, 2, 9, "metal"); // minimal centred lid emblem
    // Front display face (y=3): slim 1px bezel and crisp code-editor UI.
    box(b, 4, 3, 2, 23, 3, 12, "ink");
    box(b, 5, 3, 3, 22, 3, 11, "screen");
    box(b, 5, 3, 11, 22, 3, 11, "blueDark"); // window chrome bar
    box(b, 6, 3, 11, 6, 3, 11, "coralHi");
    box(b, 8, 3, 11, 8, 3, 11, "amberHi");
    box(b, 10, 3, 11, 10, 3, 11, "sageHi");
    box(b, 5, 3, 4, 8, 3, 10, "blueDark"); // sidebar
    box(b, 10, 3, 9, 20, 3, 9, "screenGlow", true);
    box(b, 10, 3, 7, 16, 3, 7, "blueHi");
    box(b, 18, 3, 5, 21, 3, 7, "coralHi");
    box(b, 10, 3, 5, 16, 3, 5, "screenGlow", true);
    box(b, 5, 3, 3, 22, 3, 3, "blueFront"); // status bar
  });
}

function buildLaptopAir(): BuiltVolume {
  // Silver 13" ultrabook (footprint 28×15, body 20×11×13):
  // slim 2-voxel anodized lid eliminates the chunky top slab, with spaced
  // key rows, flush silver deck and an airy 16×8 dashboard screen.
  return model(28, 15, 13, (b) => {
    // Flush anodized deck (x=4..23, y=4..12, z=0..1).
    box(b, 4, 4, 0, 23, 12, 0, "metalDark");
    box(b, 4, 4, 1, 23, 11, 1, "metal");
    box(b, 4, 12, 1, 23, 12, 1, "metalDark");
    box(b, 12, 12, 1, 15, 12, 1, "ink"); // front thumb notch
    // Keyboard well (row 1 y=6 separated cleanly from row 2 y=9).
    box(b, 5, 5, 1, 22, 9, 1, "inkDark");
    for (const x of [6, 8, 10, 12, 15, 17, 19, 21] as const) {
      box(b, x, 6, 1, x, 6, 1, x === 6 ? "blueHi" : "board");
    }
    for (const x of [6, 8, 19, 21] as const) {
      box(b, x, 9, 1, x, 9, 1, "board");
    }
    box(b, 10, 9, 1, 17, 9, 1, "boardShade"); // spacebar
    // Flush palm-rest trackpad.
    box(b, 10, 10, 1, 17, 11, 1, "boardShade");
    box(b, 11, 10, 1, 16, 11, 1, "board");
    // Hinge seam bridging deck and lid.
    box(b, 6, 3, 1, 21, 4, 1, "ink");
    // Slim 2-voxel silver lid (y=2 anodized rear, y=3 front bezel/screen).
    box(b, 4, 2, 2, 23, 2, 12, "metal");
    box(b, 5, 2, 12, 22, 2, 12, "board"); // top bevel highlight
    box(b, 5, 2, 2, 22, 2, 2, "ink"); // hinge shadow groove
    box(b, 13, 2, 6, 14, 2, 8, "board"); // minimal lid emblem
    // Front display face (y=3): thin silver rim, dark bezel & 16×8 dashboard.
    box(b, 4, 3, 2, 23, 3, 12, "metal");
    box(b, 5, 3, 3, 22, 3, 11, "ink");
    box(b, 6, 3, 4, 21, 3, 10, "blueDark");
    box(b, 6, 3, 9, 21, 3, 10, "blue"); // airy header band
    box(b, 7, 3, 6, 14, 3, 8, "screenGlow", true); // primary content pane
    box(b, 16, 3, 5, 20, 3, 8, "blueHi"); // side card
    box(b, 6, 3, 4, 21, 3, 4, "blueFront"); // dock strip
  });
}

function buildCoffeeMachine(): BuiltVolume {
  // Twin-group café espresso machine (26×20×26): steel drip tray, espresso
  // chassis, dual portafilters with wood handles, brass pressure gauge, side
  // steam wand and warming rail with tiny espresso cups on top.
  return model(26, 20, 26, (b) => {
    // Drip tray grate & lower base.
    box(b, 1, 2, 0, 24, 19, 2, "ink");
    box(b, 2, 15, 2, 23, 18, 2, "metal");
    for (let x = 4; x <= 21; x += 3) box(b, x, 16, 2, x, 18, 2, "metalDark");
    // Main boiler body with brushed metal fascia and dark side cheeks.
    box(b, 1, 2, 3, 24, 15, 22, "coffee");
    box(b, 1, 2, 3, 2, 15, 22, "coffeeDark");
    box(b, 23, 2, 3, 24, 15, 22, "coffeeDark");
    box(b, 3, 15, 14, 22, 16, 21, "metal");
    box(b, 3, 15, 19, 22, 16, 21, "metalHi");
    // Recessed brew alcove & twin group heads + wooden portafilter handles.
    box(b, 3, 13, 3, 22, 15, 13, "inkDark");
    for (const gx of [6, 16] as const) {
      box(b, gx, 14, 10, gx + 3, 16, 13, "metalDark");
      box(b, gx + 1, 16, 9, gx + 2, 18, 10, "woodFront");
      box(b, gx + 1, 15, 3, gx + 2, 16, 6, "paper"); // espresso cup
    }
    // Pressure gauge & brew indicators + steam wand.
    box(b, 11, 16, 16, 14, 16, 18, "brass");
    box(b, 12, 16, 17, 13, 16, 17, "paper");
    box(b, 4, 16, 16, 5, 16, 17, "coralHi", true);
    box(b, 20, 16, 16, 21, 16, 17, "screenGlow", true);
    box(b, 22, 16, 8, 23, 17, 14, "metalHi");
    // Top cup-warmer tray with rail and two stacked ceramic mugs.
    box(b, 2, 3, 23, 23, 15, 23, "metalDark");
    box(b, 3, 4, 24, 22, 14, 24, "metal");
    box(b, 5, 6, 24, 8, 9, 25, "board");
    box(b, 10, 6, 24, 13, 9, 25, "paper");
    box(b, 16, 6, 24, 19, 9, 25, "coralHi");
  });
}

function buildPastryCase(): BuiltVolume {
  // Open-framed glass pastry showcase (28×16×12): visible golden croissants and
  // iced berry tarts inside a slim perimeter glass frame with glare streaks.
  return model(28, 16, 12, (b) => {
    box(b, 0, 1, 0, 27, 15, 2, "woodFront");
    box(b, 1, 2, 2, 26, 14, 2, "wood");
    box(b, 1, 15, 1, 26, 15, 1, "brass");
    for (const [px, py] of [[1, 1], [26, 1], [1, 14], [26, 14]] as const) {
      box(b, px, py, 3, px, py, 10, "ink");
    }
    box(b, 2, 1, 3, 25, 2, 10, "glassA");
    box(b, 1, 2, 3, 1, 13, 10, "glassB");
    box(b, 26, 2, 3, 26, 13, 10, "glassB");
    box(b, 3, 4, 3, 12, 12, 4, "board");
    box(b, 4, 5, 5, 11, 10, 7, "amber");
    box(b, 5, 6, 8, 9, 8, 8, "amberHi");
    box(b, 15, 4, 3, 24, 12, 4, "board");
    box(b, 16, 5, 5, 23, 10, 7, "coralHi");
    box(b, 18, 6, 8, 21, 9, 8, "red");
    box(b, 1, 1, 10, 26, 2, 11, "glassHi");
    box(b, 1, 13, 10, 26, 14, 11, "glassB");
    box(b, 1, 2, 10, 2, 13, 11, "glassHi");
    box(b, 25, 2, 10, 26, 13, 11, "glassB");
    box(b, 4, 3, 11, 8, 3, 11, "milk");
    box(b, 19, 12, 11, 23, 12, 11, "milk");
  });
}

function buildCupStack(): BuiltVolume {
  return model(12, 10, 14, (b) => {
    box(b, 2, 3, 0, 9, 7, 1, "boardShade");
    box(b, 1, 2, 1, 10, 8, 4, "board");
    box(b, 2, 3, 5, 9, 7, 8, "board");
    box(b, 2, 3, 9, 9, 7, 12, "board");
    box(b, 3, 3, 13, 8, 6, 13, "boardShade");
    box(b, 4, 2, 7, 7, 2, 8, "red");
  });
}

function buildFlowerVase(): BuiltVolume {
  return model(10, 10, 12, (b) => {
    box(b, 3, 3, 0, 6, 6, 5, "pot");
    box(b, 2, 3, 6, 7, 6, 7, "potHi");
    box(b, 4, 4, 8, 5, 5, 10, "sageDark");
    box(b, 2, 2, 9, 4, 4, 11, "coralHi");
    box(b, 5, 5, 9, 7, 7, 11, "sageHi");
    box(b, 3, 4, 10, 6, 5, 11, "coral");
  });
}

export function buildChair(ramp: Ramp = CORAL): BuiltVolume {
  // Upholstered meeting/desk chair (28×26×24): brass legs + rear spine bracket,
  // cushioned seat pan, framed lumbar backrest panel on both front & rear
  // faces, rounded crest corners and anchored slim armrests.
  return model(28, 26, 24, (b) => {
    addFeet(b, 28, 26, 5, "brass", 3, 4);
    // Under-seat brass cross-bar and rear vertical spine joining seat to back.
    box(b, 6, 5, 5, 21, 5, 6, "woodDark");
    box(b, 11, 3, 6, 16, 4, 12, "brass");
    box(b, 12, 3, 6, 15, 3, 12, "woodDark");
    // Seat pan with dark lower apron rail and softly bevelled cushion crown.
    box(b, 3, 4, 6, 24, 21, 7, ramp.dark);
    box(b, 3, 4, 8, 24, 21, 10, ramp.main);
    box(b, 4, 5, 11, 23, 20, 11, ramp.hi);
    box(b, 3, 21, 9, 24, 21, 10, ramp.front);
    // Rounded backrest shell (y=3..4, yaw 0 rear = north).
    box(b, 5, 3, 12, 22, 4, 22, ramp.dark);
    box(b, 6, 3, 23, 21, 4, 23, ramp.front); // chamfered top crest
    // Front backrest face (y=4): padded lumbar cushion + upper roll.
    box(b, 6, 4, 13, 21, 4, 21, ramp.main);
    box(b, 7, 4, 18, 20, 4, 22, ramp.hi);
    box(b, 13, 4, 14, 14, 4, 19, ramp.dark); // subtle vertical stitch
    // Rear backrest face (y=3): framed shell, inset lumbar panel, centre seam
    // and top highlight welt so north-facing chairs read crafted, not blocky.
    box(b, 6, 3, 13, 21, 3, 21, ramp.front);
    box(b, 7, 3, 14, 20, 3, 20, ramp.main);
    box(b, 6, 3, 16, 21, 3, 16, ramp.dark); // horizontal lumbar stitch
    box(b, 13, 3, 13, 14, 3, 21, ramp.dark); // vertical spine stitch
    box(b, 7, 3, 21, 20, 3, 21, ramp.hi); // crisp top crest roll
    box(b, 12, 3, 12, 15, 3, 12, "brass"); // mounting plate lip
    // Sculpted walnut armrests anchored into the backrest shoulder and onto
    // slim brass front posts seated flush with the seat frame.
    for (const isLeft of [true, false] as const) {
      const x0 = isLeft ? 2 : 23;
      const x1 = isLeft ? 4 : 25;
      const px0 = isLeft ? 3 : 23;
      const px1 = isLeft ? 4 : 24;
      const bx0 = isLeft ? 4 : 22;
      const bx1 = isLeft ? 5 : 23;
      // Rear joint bridging flush into the backrest side edge.
      box(b, px0, 4, 10, px1, 5, 15, "woodDark");
      box(b, bx0, 4, 14, bx1, 5, 16, "woodDark");
      // Front slim brass riser anchored on the seat rail.
      box(b, px0, 14, 9, px1, 15, 14, "brass");
      box(b, px0, 15, 10, px1, 15, 13, "brassDark");
      // Continuous rounded walnut rail with warm top cap and chamfered nose.
      box(b, x0, 4, 15, x1, 15, 15, "woodDark");
      box(b, x0, 4, 16, x1, 15, 16, "woodFront");
      box(b, px0, 5, 16, px1, 14, 16, "wood");
      box(b, px0, 16, 15, px1, 16, 16, "woodFront");
    }
  });
}

function buildStool(): BuiltVolume {
  return model(18, 16, 14, (b) => {
    addFeet(b, 18, 16, 4, "brass", 3, 2);
    box(b, 0, 0, 5, 17, 15, 12, CORAL.main);
    box(b, 0, 0, 13, 17, 15, 13, CORAL.hi);
  });
}

function buildBin(): BuiltVolume {
  return model(14, 14, 14, (b) => {
    box(b, 1, 1, 0, 12, 12, 10, "coffeeDark");
    box(b, 2, 2, 10, 11, 11, 12, "coffee");
    box(b, 0, 0, 12, 13, 13, 13, "brass");
    box(b, 5, 13, 1, 8, 13, 2, "ink");
  });
}

function buildLoungeBench(): BuiltVolume {
  return model(96, 28, 18, (b) => {
    addFeet(b, 96, 28, 5, "brass", 4, 5);
    box(b, 1, 3, 6, 94, 24, 9, "woodFront");
    box(b, 0, 2, 10, 95, 25, 10, "wood");
    box(b, 4, 4, 11, 46, 23, 16, MINT.main);
    box(b, 4, 4, 17, 46, 23, 17, MINT.hi);
    box(b, 49, 4, 11, 91, 23, 16, MINT.main);
    box(b, 49, 4, 17, 91, 23, 17, MINT.hi);
  });
}

function buildGardenBench(ramp: Ramp = MINT): BuiltVolume {
  // Clean standalone two-seat studio/garden timber bench (108×26×25) with no
  // glued-on planter trough: hardwood frame with brass foot caps, warm slatted
  // seat, two plush bevelled cushions in varied sage/mustard/coral/cream ramps,
  // sculpted armrests and three horizontal backrest slats under a crest rail.
  return model(108, 26, 25, (b) => {
    // Four slim dark hardwood legs with brass foot caps.
    for (const lx of [4, 100] as const) {
      for (const ly of [4, 19] as const) {
        box(b, lx, ly, 0, lx + 3, ly + 3, 4, "woodDark");
        box(b, lx, ly, 0, lx + 3, ly + 3, 0, "brass");
      }
    }
    // Lightweight apron frame.
    box(b, 2, 4, 5, 105, 23, 5, "woodDark");
    box(b, 1, 4, 6, 106, 23, 7, "woodFront");
    box(b, 2, 23, 6, 105, 24, 7, "wood");
    // Six narrow timber seat slats (top z10).
    for (const [y0, y1] of [
      [7, 8], [10, 11], [13, 14], [16, 17], [19, 20], [21, 22],
    ] as const) {
      box(b, 4, y0, 8, 103, y1, 9, "wood");
      box(b, 4, y0, 10, 103, y1, 10, "woodHi");
    }
    // Two padded bevelled seat cushions with crisp central gap.
    for (const [cx0, cx1] of [[10, 51], [57, 98]] as const) {
      box(b, cx0, 8, 11, cx1, 21, 11, ramp.front);
      box(b, cx0 + 1, 9, 12, cx1 - 1, 20, 12, ramp.main);
      box(b, cx0 + 2, 10, 13, cx1 - 2, 19, 13, ramp.hi);
      box(b, cx0 + 3, 19, 12, cx1 - 3, 20, 12, ramp.front);
    }
    // Sculpted armrests with rounded top rail.
    for (const ax of [0, 104] as const) {
      box(b, ax, 4, 8, ax + 3, 24, 15, "woodFront");
      box(b, ax, 4, 16, ax + 3, 23, 16, "wood");
      box(b, ax + 1, 5, 17, ax + 2, 22, 17, "woodHi");
      box(b, ax, 4, 4, ax + 3, 7, 7, "woodDark");
      box(b, ax, 19, 4, ax + 3, 23, 7, "woodDark");
    }
    // Rear posts & vertical stiles behind backrest slats.
    for (const x0 of [1, 103] as const) {
      box(b, x0, 2, 8, x0 + 3, 5, 24, "woodFront");
    }
    for (const sx of [16, 53, 90] as const) {
      box(b, sx, 2, 10, sx + 1, 4, 22, "woodDark");
    }
    // Three horizontal back slats + chamfered crest rail with brass pins.
    for (const [z0, z1] of [[11, 13], [15, 18], [20, 22]] as const) {
      box(b, 5, 2, z0, 102, 4, z1, "wood");
      box(b, 5, 2, z1, 102, 3, z1, "woodHi");
    }
    box(b, 0, 1, 23, 107, 5, 24, "woodFront");
    box(b, 1, 1, 24, 106, 4, 24, "woodHi");
    box(b, 2, 5, 23, 3, 5, 24, "brass");
    box(b, 104, 5, 23, 105, 5, 24, "brass");
  });
}

function buildBenchPlanter(ramp: Ramp = MINT): BuiltVolume {
  // Refined, realistically proportioned garden-bench + planter unit
  // (184×28×28): left 108×26 two-seat timber bench (seat plane z10, slim
  // apron/arms, three-step backrest, brass foot caps) paired with a right
  // 70×24×11 crisp rectangular chestnut trough: recessed plinth, inset body
  // with even front plank boards, clean 1px overhanging rim (5px border) and a
  // recessed dark soil bed. Planting is compact and strictly upright inside
  // the soil rectangle: a stepped central broad-leaf topiary dome flanked by
  // two mirrored low floral mounds with small pink rose/coral blossoms — no
  // trailing, drooping or hanging foliage.
  return model(184, 28, 28, (b) => {
    /* ----------------------- timber bench (108×26) --------------------- */
    // Four slim dark hardwood legs with low-profile brass foot caps.
    for (const lx of [4, 100] as const) {
      for (const ly of [4, 20] as const) {
        box(b, lx, ly, 0, lx + 3, ly + 3, 4, "woodDark");
        box(b, lx, ly, 0, lx + 3, ly + 3, 0, "brass");
      }
    }
    // Lightweight apron frame: dark underside band, front rail, warm lip.
    box(b, 1, 4, 5, 106, 24, 5, "woodDark");
    box(b, 1, 4, 6, 106, 24, 7, "woodFront");
    box(b, 2, 24, 6, 105, 25, 7, "wood");
    // Six narrow seat slats with 1px breathing gaps (top plane z10).
    for (const [y0, y1] of [
      [7, 8], [10, 11], [13, 14], [16, 17], [19, 20], [22, 23],
    ] as const) {
      box(b, 4, y0, 8, 103, y1, 9, "wood");
      box(b, 4, y0, 10, 103, y1, 10, "woodHi");
    }
    // Two padded seat cushions resting on the slats (crisp 1px gaps); the
    // accent ramp varies sage/mustard/coral/cream cushion finishes at the same
    // envelope (bench-planter accent variants are decoration only).
    for (const [cx0, cx1] of [[12, 50], [58, 96]] as const) {
      box(b, cx0, 9, 11, cx1, 21, 11, ramp.front);
      box(b, cx0 + 1, 10, 12, cx1 - 1, 20, 12, ramp.main);
      box(b, cx0 + 3, 11, 12, cx0 + 20, 13, 12, ramp.hi);
    }
    // Slim armrests (top z17) with dark support posts.
    for (const ax of [0, 104] as const) {
      box(b, ax, 4, 8, ax + 3, 25, 15, "woodFront");
      box(b, ax, 4, 16, ax + 3, 25, 16, "wood");
      box(b, ax, 4, 17, ax + 3, 25, 17, "woodHi");
      box(b, ax, 4, 4, ax + 3, 8, 7, "woodDark");
      box(b, ax, 20, 4, ax + 3, 24, 7, "woodDark");
    }
    // Rear posts + narrow stiles glimpsed between the backrest slats.
    for (const x0 of [1, 103] as const) {
      box(b, x0, 2, 8, x0 + 3, 5, 25, "woodFront");
    }
    for (const sx of [14, 52, 91] as const) {
      box(b, sx, 2, 10, sx + 1, 4, 23, "woodDark");
    }
    // Three clean horizontal back slats + chamfered top crest rail.
    for (const [z0, z1] of [[11, 14], [16, 19], [21, 23]] as const) {
      box(b, 5, 2, z0, 102, 4, z1, "wood");
      box(b, 5, 2, z1, 102, 3, z1, "woodHi");
    }
    box(b, 0, 1, 24, 107, 5, 25, "woodFront");
    box(b, 1, 1, 25, 106, 4, 25, "woodHi");
    // Two tiny brass pins echoing the foot caps.
    box(b, 2, 5, 24, 3, 5, 25, "brass");
    box(b, 104, 5, 24, 105, 5, 25, "brass");

    /* ---------------- crisp planted trough (70×24×11) ------------------- */
    // Straight, consistent rectangular timber container: recessed plinth →
    // inset body with three inlaid front planks → 1px overhanging rim coping
    // (5px border all around a cleanly recessed dark soil bed). No curved or
    // hanging geometry, no loose leaves below the rim.
    box(b, 117, 5, 0, 180, 22, 1, "woodDark");
    box(b, 115, 3, 2, 182, 24, 8, "woodFront");
    // Front plank boards framed by even 2px grooves (regular 13px panels).
    for (const px of [120, 135, 150, 165] as const) {
      box(b, px, 24, 3, px + 12, 24, 7, "wood");
      box(b, px, 24, 8, px + 12, 24, 8, "woodHi");
    }
    // Two-voxel overhanging rim band (top z10) with crisp outer lip lines.
    box(b, 114, 2, 9, 183, 25, 10, "wood");
    box(b, 115, 25, 9, 182, 25, 9, "woodDark");
    box(b, 118, 25, 10, 179, 25, 10, "woodHi");
    box(b, 118, 2, 10, 179, 2, 10, "woodHi");
    box(b, 114, 6, 10, 114, 21, 10, "woodHi");
    box(b, 183, 6, 10, 183, 21, 10, "woodHi");
    // Open the rim's interior and lay a recessed dark soil bed (z9).
    for (let yy = 7; yy <= 20; yy++) {
      for (let xx = 119; xx <= 178; xx++) b.clear(xx, yy, 10);
    }
    box(b, 119, 7, 9, 178, 20, 9, "coffeeDark");

    /* ----------------------- compact raised planting -------------------- */
    // Foliage rises strictly upward inside the soil rectangle (x121..176,
    // y8..19) leaving a clean 1–2px dark-soil margin inside the 5px rim.
    box(b, 121, 8, 10, 176, 19, 13, "sageDark");
    box(b, 123, 9, 13, 174, 18, 14, "sageFront");

    // Left low floral mound — tidy stepped hemisphere (width 16 → 12 → 6).
    box(b, 122, 9, 14, 137, 18, 17, "sageFront");
    box(b, 124, 10, 17, 135, 17, 19, "sage");
    box(b, 127, 11, 19, 132, 16, 20, "sage");
    box(b, 128, 12, 20, 131, 15, 20, "sageHi");

    // Right low floral mound — exact mirror across the planter centre.
    box(b, 160, 9, 14, 175, 18, 17, "sageFront");
    box(b, 162, 10, 17, 173, 17, 19, "sage");
    box(b, 165, 11, 19, 170, 16, 20, "sage");
    box(b, 166, 12, 20, 169, 15, 20, "sageHi");

    // Centre broad-leaf topiary dome — controlled contracting tiers reaching
    // z26, cleanly stepped so every silhouette edge is deliberate.
    box(b, 147, 12, 10, 150, 15, 15, "woodFront"); // central stem
    box(b, 136, 9, 10, 161, 18, 14, "sageFront");
    box(b, 133, 8, 14, 164, 18, 17, "sageFront");
    box(b, 136, 9, 17, 161, 17, 20, "sage");
    box(b, 138, 11, 20, 144, 14, 21, "sageHi");
    box(b, 153, 11, 20, 159, 15, 21, "sageHi");
    box(b, 139, 10, 20, 158, 16, 22, "sage");
    box(b, 142, 11, 22, 155, 15, 24, "sage");
    box(b, 145, 12, 24, 152, 14, 25, "sage");
    box(b, 146, 12, 26, 151, 14, 26, "sageHi");

    // Two controlled small pink flower forms seated flush on the foliage.
    const blossom = (cx: number, cy: number, z: number) => {
      box(b, cx - 1, cy - 1, z, cx + 1, cy + 1, z, "rose");
      box(b, cx - 1, cy, z + 1, cx + 1, cy, z + 1, "coral");
      box(b, cx, cy - 1, z + 1, cx, cy + 1, z + 1, "rose");
      box(b, cx, cy, z + 1, cx, cy, z + 1, "amberHi");
    };
    const bud = (cx: number, cy: number, z: number) => {
      box(b, cx - 1, cy, z, cx + 1, cy, z, "coral");
      box(b, cx, cy - 1, z, cx, cy + 1, z, "coral");
      box(b, cx, cy, z, cx, cy, z + 1, "rose");
    };
    blossom(129, 13, 20);
    blossom(168, 13, 20);
    blossom(137, 16, 20);
    blossom(160, 16, 20);
    blossom(149, 15, 21);
    bud(132, 11, 19);
    bud(165, 11, 19);
    bud(134, 18, 13);
    bud(163, 18, 13);
  });
}

function buildReceptionKiosk(): BuiltVolume {
  return model(28, 18, 32, (b) => {
    box(b, 2, 3, 0, 25, 14, 3, "ink");
    box(b, 7, 5, 4, 20, 12, 15, "ink");
    box(b, 1, 3, 10, 26, 14, 20, MINT.front);
    box(b, 2, 3, 21, 25, 14, 21, "brass");
    // Touch display on the operator/south face.
    box(b, 3, 14, 20, 24, 15, 29, "ink");
    box(b, 5, 15, 22, 22, 16, 27, "screen");
    box(b, 7, 16, 23, 20, 16, 24, "screenGlow", true);
    box(b, 9, 16, 25, 14, 16, 26, MINT.hi);
    box(b, 2, 4, 29, 25, 13, 31, MINT.hi);
  });
}

function buildSignStand(): BuiltVolume {
  return model(18, 8, 34, (b) => {
    box(b, 2, 2, 0, 15, 5, 2, "ink");
    box(b, 7, 3, 3, 10, 4, 22, "brass");
    box(b, 0, 3, 22, 17, 5, 33, "ink");
    box(b, 1, 4, 23, 16, 6, 32, "board");
    box(b, 3, 6, 27, 8, 6, 29, "coralFront");
    box(b, 10, 6, 25, 14, 6, 26, "sageDark");
    box(b, 10, 6, 29, 13, 6, 30, BLUE.front);
  });
}

function buildStageScreen(): BuiltVolume {
  return model(120, 10, 46, (b) => {
    box(b, 52, 2, 0, 57, 7, 12, "ink");
    box(b, 60, 4, 0, 65, 7, 8, "brass");
    box(b, 18, 5, 8, 101, 7, 10, "ink");
    box(b, 2, 2, 11, 117, 6, 45, "ink");
    box(b, 5, 7, 15, 114, 8, 41, "screen");
    box(b, 8, 8, 18, 60, 8, 24, "screenGlow", true);
    box(b, 66, 8, 28, 110, 8, 30, "screenGlow", true);
    box(b, 8, 8, 34, 30, 8, 36, MINT.hi);
    box(b, 78, 8, 22, 100, 8, 25, "coralHi");
  });
}


function buildTopiaryTree(): BuiltVolume {
  // Clipped double-ball topiary in a turned rounded terracotta pot (24×20×36):
  // chamfered round planter with bright rim and recessed dark soil, slim trunk,
  // and two compact clipped foliage spheres built from crisp stepped tiers.
  return model(24, 20, 36, (b) => {
    // Rounded turned terracotta pot (chamfered octagonal/oval layers).
    box(b, 8, 6, 0, 15, 13, 1, "potDark");
    box(b, 7, 7, 0, 16, 12, 1, "potDark");
    box(b, 6, 4, 1, 17, 15, 7, "pot");
    box(b, 5, 5, 2, 18, 14, 7, "pot");
    box(b, 6, 15, 2, 9, 15, 5, "potHi");
    box(b, 16, 14, 2, 18, 14, 5, "potDark");
    box(b, 5, 3, 8, 18, 16, 10, "pot");
    box(b, 4, 4, 8, 19, 15, 10, "pot");
    box(b, 5, 3, 10, 18, 16, 10, "potHi");
    box(b, 4, 4, 10, 19, 15, 10, "potHi");
    for (let yy = 6; yy <= 13; yy++) {
      for (let xx = 7; xx <= 16; xx++) b.clear(xx, yy, 10);
    }
    box(b, 7, 6, 9, 16, 13, 9, "coffeeDark");

    // Exposed trunk between pot rim and lower sphere (plus visible waist).
    box(b, 10, 8, 10, 13, 11, 17, "woodFront");
    box(b, 11, 9, 10, 12, 10, 14, "wood");
    box(b, 11, 9, 17, 11, 10, 23, "woodFront");
    box(b, 12, 9, 17, 13, 10, 23, "wood");
    box(b, 11, 8, 23, 12, 11, 24, "woodFront");

    // Lower clipped sphere (broad 22×14 equator at z16..19, bright crown top).
    box(b, 8, 7, 12, 15, 12, 12, "sageFront");
    box(b, 5, 5, 13, 18, 14, 13, "sageFront");
    box(b, 3, 4, 14, 20, 15, 15, "sageFront");
    box(b, 1, 3, 16, 22, 16, 19, "sage");
    box(b, 3, 4, 20, 20, 15, 21, "sage");
    box(b, 6, 5, 22, 17, 14, 22, "sageHi");
    box(b, 8, 7, 23, 15, 12, 23, "sageHi");

    // Upper clipped sphere (narrower 20×12 equator at z28..31, bright cap).
    box(b, 6, 6, 25, 17, 13, 26, "sageFront");
    box(b, 4, 5, 27, 19, 14, 28, "sage");
    box(b, 2, 4, 29, 21, 15, 31, "sage");
    box(b, 4, 5, 32, 19, 14, 33, "sage");
    box(b, 7, 6, 34, 16, 13, 34, "sageHi");
    box(b, 9, 7, 35, 14, 12, 35, "sageHi");

    // Crisp leaf-clump flecks that read as trimmed foliage rather than noise.
    box(b, 4, 16, 17, 7, 16, 19, "sageDark");
    box(b, 15, 16, 18, 18, 16, 19, "sageFront");
    box(b, 15, 15, 29, 18, 15, 31, "sageHi");
    box(b, 6, 13, 29, 8, 13, 31, "sageFront");
    box(b, 2, 14, 30, 4, 15, 31, "sageFront");
    box(b, 13, 6, 34, 15, 8, 34, "sageDark");
  });
}

function buildFicusTree(): BuiltVolume {
  // Statement potted ficus tree (34×26×42): wide rounded terracotta planter
  // with turned rim and soil bed, gnarled warm-wood trunk with spreading limbs,
  // and a broad layered canopy of clipped cloud lobes and amber fruit flecks.
  return model(34, 26, 42, (b) => {
    // Wide rounded terracotta planter.
    box(b, 11, 8, 0, 22, 17, 1, "potDark");
    box(b, 10, 9, 0, 23, 16, 1, "potDark");
    box(b, 9, 6, 1, 24, 19, 7, "pot");
    box(b, 8, 7, 2, 25, 18, 7, "pot");
    box(b, 8, 5, 7, 25, 20, 10, "pot");
    box(b, 6, 7, 7, 27, 18, 10, "pot");
    box(b, 8, 5, 10, 25, 20, 10, "potHi");
    box(b, 6, 7, 10, 27, 18, 10, "potHi");
    for (let yy = 8; yy <= 17; yy++) {
      for (let xx = 10; xx <= 23; xx++) b.clear(xx, yy, 10);
    }
    box(b, 10, 8, 9, 23, 17, 9, "coffeeDark");
    // Sunlit and shaded pot facets.
    box(b, 9, 19, 2, 12, 19, 6, "potHi");
    box(b, 22, 19, 2, 24, 19, 5, "potDark");
    box(b, 13, 19, 8, 17, 19, 9, "woodDark");

    // Root flare, twisting trunk and two heavy limbs.
    box(b, 12, 9, 10, 21, 16, 12, "woodFront");
    box(b, 15, 10, 10, 18, 15, 14, "wood");
    box(b, 14, 11, 13, 18, 15, 25, "woodFront");
    box(b, 15, 12, 11, 17, 15, 22, "wood");
    box(b, 17, 12, 23, 21, 16, 28, "woodFront");
    box(b, 8, 10, 21, 16, 15, 26, "woodFront");
    box(b, 10, 11, 23, 14, 14, 24, "wood");
    box(b, 12, 9, 22, 13, 10, 25, "woodFront");

    // Core canopy mass so the three foliage cloud lobes overlap solidly.
    box(b, 10, 7, 25, 25, 20, 35, "sage");
    box(b, 12, 9, 24, 23, 18, 31, "sage");

    // Lower-left cloud lobe (reaches x0) with shaded underside.
    box(b, 4, 8, 21, 11, 14, 22, "sageFront");
    box(b, 1, 6, 22, 13, 17, 24, "sageFront");
    box(b, 0, 5, 25, 14, 18, 28, "sage");
    box(b, 3, 6, 29, 10, 15, 29, "sageHi");

    // Lower-right cloud lobe (reaches x33) with a bright upper ledge.
    box(b, 21, 12, 21, 27, 18, 22, "sageFront");
    box(b, 20, 8, 23, 31, 20, 25, "sage");
    box(b, 22, 8, 26, 33, 19, 28, "sage");
    box(b, 24, 10, 29, 30, 17, 29, "sageHi");

    // Upper-left lobe and upper-right lobe frame an uneven double crown.
    box(b, 6, 5, 30, 15, 18, 32, "sage");
    box(b, 8, 6, 33, 17, 18, 36, "sage");
    box(b, 10, 8, 37, 15, 16, 37, "sageHi");
    box(b, 18, 6, 30, 27, 19, 33, "sage");
    box(b, 20, 7, 34, 30, 19, 37, "sage");
    box(b, 22, 10, 38, 28, 18, 38, "sageHi");

    // Central crown linking the lobes up to the 42px cap.
    box(b, 11, 8, 32, 23, 19, 36, "sage");
    box(b, 12, 7, 37, 22, 19, 39, "sage");
    box(b, 13, 8, 39, 21, 18, 40, "sageHi");
    box(b, 15, 10, 40, 19, 16, 41, "sageHi");

    // Leaf-clump shadow grooves and sunlit flecks to keep the canopy crisp.
    box(b, 2, 17, 25, 6, 17, 28, "sageHi");
    box(b, 10, 18, 26, 12, 18, 29, "sageFront");
    box(b, 27, 19, 26, 32, 19, 28, "sageHi");
    box(b, 20, 8, 23, 23, 9, 26, "sageFront");
    box(b, 5, 7, 30, 8, 9, 32, "sageFront");
    box(b, 25, 8, 34, 27, 10, 36, "sageFront");
    box(b, 14, 9, 37, 16, 11, 38, "sageFront");

    // Small warm fruit flecks resting on the sunlit canopy tops.
    box(b, 5, 9, 30, 6, 10, 30, "amberHi");
    box(b, 8, 13, 30, 9, 14, 30, "amber");
    box(b, 27, 13, 30, 28, 14, 30, "amberHi");
    box(b, 12, 11, 38, 13, 12, 38, "amberHi");
    box(b, 24, 13, 39, 25, 14, 39, "amber");
  });
}

function buildCoffeeCart(): BuiltVolume {
  // Mobile espresso push-cart (60×30×42) adapted from the striped-awning coffee
  // carts and kiosk boards: cream cabinet body with warm timber trim, open
  // service counter carrying a cream/steel twin-group espresso machine, pastry
  // tray, stacked cups and jars, side push handle, two spoked dark wheels with
  // brass hubs and a coral/cream striped awning with a scalloped front valance.
  return model(60, 30, 42, (b) => {
    /* ------------------------- chassis & cabinet ------------------------- */
    box(b, 5, 7, 1, 54, 26, 1, "woodDark");
    box(b, 6, 8, 2, 53, 25, 4, "woodFront");
    box(b, 9, 25, 3, 48, 25, 4, "woodDark");
    // Cream panel cabinet with shaded lower front face and warm timber trims.
    box(b, 6, 8, 5, 53, 24, 19, "board");
    box(b, 6, 24, 5, 53, 24, 18, "boardShade");
    box(b, 6, 24, 5, 8, 24, 19, "woodFront");
    box(b, 51, 24, 5, 53, 24, 19, "woodFront");
    box(b, 9, 24, 5, 50, 24, 8, "woodFront");
    box(b, 9, 24, 17, 50, 24, 19, "wood");
    // Recessed left cupboard door with brass knob.
    box(b, 13, 24, 9, 25, 24, 16, "boardShade");
    box(b, 14, 24, 10, 24, 24, 15, "board");
    box(b, 18, 24, 12, 19, 24, 13, "brass");
    // Framed dark chalk menu panel on the right-hand front panel.
    box(b, 29, 24, 9, 49, 24, 16, "woodFront");
    box(b, 31, 24, 10, 47, 24, 15, "inkDark");
    box(b, 34, 24, 13, 41, 24, 13, "board");
    box(b, 34, 24, 11, 39, 24, 11, "boardShade");
    box(b, 42, 24, 13, 44, 24, 13, "amberHi");
    box(b, 42, 24, 11, 44, 24, 11, "coralHi");
    // Little chalk cup icon on the panel.
    box(b, 35, 24, 14, 36, 24, 14, "board");
    box(b, 35, 24, 12, 36, 24, 13, "board");
    box(b, 37, 24, 13, 37, 24, 13, "board");

    /* --------------------------- countertop ------------------------------ */
    box(b, 3, 5, 20, 56, 28, 21, "wood");
    box(b, 3, 28, 20, 56, 28, 21, "woodFront");
    box(b, 3, 5, 22, 56, 28, 22, "woodHi");
    box(b, 3, 5, 20, 3, 28, 21, "woodFront");
    box(b, 56, 5, 20, 56, 28, 21, "woodFront");

    /* ------------------------ service goods ------------------------------ */
    // Twin-group espresso machine on the left counter (cream boiler, steel body,
    // drip grate, portafilter handles, brass gauge, bean hopper and cup rail).
    box(b, 13, 18, 23, 27, 26, 23, "metalDark");
    for (const gx of [14, 17, 20, 23, 25] as const) {
      box(b, gx, 20, 24, gx + 1, 25, 24, "metal");
    }
    box(b, 13, 18, 24, 26, 24, 32, "metalDark");
    box(b, 14, 25, 25, 25, 25, 32, "metal");
    box(b, 14, 25, 29, 25, 25, 31, "woodFront");
    box(b, 14, 25, 26, 16, 25, 27, "metalDark");
    box(b, 22, 25, 26, 24, 25, 27, "metalDark");
    box(b, 13, 26, 26, 15, 27, 28, "metalDark");
    box(b, 12, 27, 27, 14, 27, 28, "woodFront");
    box(b, 21, 26, 26, 23, 27, 28, "metalDark");
    box(b, 23, 27, 27, 25, 27, 28, "woodFront");
    box(b, 19, 25, 30, 21, 25, 32, "brass");
    box(b, 19, 25, 31, 21, 25, 32, "board");
    box(b, 20, 25, 31, 20, 25, 31, "ink");
    box(b, 14, 18, 33, 25, 24, 34, "board");
    box(b, 14, 18, 34, 25, 18, 34, "woodHi");
    box(b, 14, 18, 35, 19, 22, 38, "coffeeDark");
    box(b, 15, 19, 38, 18, 22, 38, "coffee");
    box(b, 20, 19, 35, 26, 20, 36, "metalDark");
    box(b, 21, 20, 36, 22, 21, 37, "board");
    box(b, 24, 20, 36, 25, 21, 37, "board");
    box(b, 27, 14, 23, 28, 15, 28, "metalDark");

    // Pastry tray with croissants, jam tart and small iced cake square.
    box(b, 30, 19, 23, 44, 27, 23, "woodFront");
    box(b, 31, 20, 24, 43, 26, 24, "wood");
    box(b, 30, 19, 24, 30, 27, 25, "woodHi");
    box(b, 44, 19, 24, 44, 27, 25, "woodHi");
    // Croissants (golden stepped crescents).
    for (const [cx, cy] of [[32, 21], [38, 21]] as const) {
      box(b, cx, cy, 25, cx + 3, cy + 3, 25, "woodHi");
      box(b, cx + 1, cy, 26, cx + 2, cy + 2, 26, "amber");
      box(b, cx, cy + 1, 26, cx, cy + 1, 26, "amberHi");
      box(b, cx + 3, cy + 2, 26, cx + 3, cy + 2, 26, "amberHi");
    }
    // Jam tart & berry cake bite.
    box(b, 37, 23, 25, 40, 26, 25, "woodHi");
    box(b, 38, 24, 26, 39, 25, 26, "red");
    box(b, 38, 24, 26, 38, 24, 26, "coralHi");
    box(b, 33, 25, 25, 36, 26, 26, "woodHi");
    box(b, 34, 25, 27, 35, 26, 27, "coralHi");
    box(b, 34, 26, 26, 35, 26, 26, "paper");

    // Stacked takeaway cups and two glass jars on the right counter end.
    box(b, 47, 19, 23, 51, 24, 24, "boardShade");
    box(b, 47, 19, 25, 51, 24, 25, "board");
    box(b, 48, 20, 26, 50, 23, 28, "board");
    box(b, 48, 20, 29, 50, 23, 29, "boardShade");
    box(b, 49, 21, 30, 49, 22, 31, "board");
    box(b, 49, 21, 31, 49, 22, 31, "coffeeDark");
    box(b, 47, 19, 25, 47, 24, 25, "red");
    box(b, 48, 22, 25, 48, 24, 25, "red");
    // Jars at the far-right counter edge.
    box(b, 52, 18, 23, 54, 21, 29, "blueHi");
    box(b, 52, 18, 24, 54, 21, 27, "amber");
    box(b, 52, 18, 29, 54, 21, 30, "woodFront");
    box(b, 52, 18, 30, 54, 21, 30, "brass");
    box(b, 52, 23, 23, 54, 26, 28, "blueHi");
    box(b, 52, 23, 24, 54, 26, 26, "pot");
    box(b, 52, 23, 28, 54, 26, 29, "woodFront");
    box(b, 52, 23, 29, 54, 26, 29, "brass");

    // Small napkin/card tin on the left counter corner.
    box(b, 8, 20, 23, 11, 24, 26, "metalDark");
    box(b, 8, 21, 27, 11, 23, 27, "paper");
    box(b, 9, 22, 28, 10, 22, 28, "coralHi");

    /* ----------------------- awning & supports --------------------------- */
    box(b, 5, 10, 23, 6, 11, 39, "metalDark");
    box(b, 5, 10, 23, 6, 11, 25, "brass");
    box(b, 53, 10, 23, 54, 11, 39, "metalDark");
    box(b, 53, 10, 23, 54, 11, 25, "brass");
    const stripeX = [2, 9, 16, 23, 30, 37, 44, 51] as const;
    for (let i = 0; i < stripeX.length; i++) {
      const x0 = stripeX[i], x1 = x0 + 6;
      const main: StackToken = i % 2 === 0 ? "coral" : "board";
      const hi: StackToken = i % 2 === 0 ? "coralHi" : "paper";
      const shade: StackToken = i % 2 === 0 ? "coralFront" : "boardShade";
      // Pitched striped roof slab over the rear half.
      box(b, x0, 2, 40, x1, 15, 41, main);
      box(b, x0, 2, 40, x1, 15, 40, shade);
      box(b, x0, 14, 41, x1, 15, 41, hi);
      // Hanging front skirt with alternating scalloped tips.
      box(b, x0, 16, 39, x1, 17, 40, main);
      box(b, x0, 16, 39, x1, 16, 39, shade);
      box(b, x0 + 1, 17, 37, x1 - 1, 17, 38, shade);
      box(b, x0 + 2, 17, 38, x1 - 2, 17, 38, main);
    }
    box(b, 2, 15, 41, 57, 15, 41, "woodFront");
    box(b, 2, 15, 40, 57, 15, 40, "brass");

    /* ------------------------ push handle -------------------------------- */
    box(b, 55, 12, 21, 57, 14, 22, "metalDark");
    box(b, 57, 11, 20, 59, 16, 21, "brass");
    box(b, 58, 12, 20, 59, 15, 21, "brassHi");

    /* ------------------------ spoked wheels ------------------------------ */
    const wheel = (cx: number) => {
      for (let z = 0; z <= 12; z++) {
        const dz = z - 6;
        const span = Math.floor(Math.sqrt(Math.max(0, 6.3 * 6.3 - dz * dz)));
        box(b, cx - span, 26, z, cx + span, 29, z, "inkDark");
      }
      // Wooden inner wheel discs with iron spokes and a brass hub.
      for (let z = 2; z <= 10; z++) {
        const dz = z - 6;
        const span = Math.floor(Math.sqrt(Math.max(0, 4.4 * 4.4 - dz * dz)));
        box(b, cx - span, 27, z, cx + span, 29, z, "woodFront");
        box(b, cx - Math.max(0, span - 1), 29, z, cx + Math.max(0, span - 1), 29, z, "wood");
      }
      box(b, cx, 29, 2, cx, 29, 10, "woodDark");
      box(b, cx - 3, 29, 6, cx + 3, 29, 6, "woodDark");
      box(b, cx - 1, 28, 5, cx + 1, 29, 7, "brass");
      box(b, cx, 29, 6, cx, 29, 6, "brassHi");
    };
    wheel(9);
    wheel(50);
  });
}

function buildMenuEasel(): BuiltVolume {
  // Freestanding A-frame chalkboard café menu (18×16×32), adapted from the
  // chalk menu boards in the café references: stepped timber-and-ink board
  // panels leaned back by band, side posts and cap rail, rear A-frame support,
  // chalk "CAFE" title, menu rows/prices and a small cup doodle.
  return model(18, 16, 32, (b) => {
    // Rear folding A-frame support.
    box(b, 2, 2, 0, 3, 4, 13, "woodDark");
    box(b, 14, 2, 0, 15, 4, 13, "woodDark");
    box(b, 2, 2, 8, 15, 4, 9, "woodFront");
    box(b, 2, 4, 0, 3, 4, 2, "woodFront");
    box(b, 14, 4, 0, 15, 4, 2, "woodFront");

    // Front timber feet and lower rail.
    box(b, 1, 13, 0, 2, 15, 2, "woodDark");
    box(b, 15, 13, 0, 16, 15, 2, "woodDark");
    box(b, 1, 14, 2, 16, 15, 3, "woodFront");
    box(b, 1, 14, 3, 16, 14, 3, "woodHi");

    // Four leaning front-board bands: z ranges and their front-face y.
    const bands: readonly { z0: number; z1: number; yb: number; yf: number }[] = [
      { z0: 6, z1: 12, yb: 9, yf: 12 },
      { z0: 13, z1: 18, yb: 8, yf: 11 },
      { z0: 19, z1: 24, yb: 7, yf: 10 },
      { z0: 25, z1: 30, yb: 6, yf: 9 },
    ];
    for (const { z0, z1, yb, yf } of bands) {
      // Dark slate panel inset between warm timber side posts.
      box(b, 2, yb, z0, 15, yf, z1, "inkDark");
      box(b, 0, yb, z0, 1, yf, z1, "woodFront");
      box(b, 16, yb, z0, 17, yf, z1, "woodFront");
      box(b, 0, yf, z0, 1, yf, z1, "wood");
      box(b, 16, yf, z0, 17, yf, z1, "wood");
      // thin chalk ledge along the bottom of each panel.
      box(b, 2, yb, z0, 15, yb, z0, "ink");
    }
    // Crest cap overhanging the top panel.
    box(b, 0, 5, 30, 17, 9, 31, "woodFront");
    box(b, 1, 5, 31, 16, 9, 31, "woodHi");
    box(b, 7, 6, 31, 10, 8, 31, "brass");

    // Chalk title "CAFE" on the top band front face (y = 9, z26..29).
    const chalk = (x0: number, z0: number, x1: number, z1: number, tok: StackToken = "board") => {
      box(b, x0, 9, z0, x1, 9, z1, tok);
    };
    // C
    chalk(2, 26, 4, 26); chalk(2, 27, 2, 28); chalk(2, 29, 4, 29);
    // A
    chalk(6, 26, 6, 28); chalk(8, 26, 8, 28); chalk(6, 27, 8, 27); chalk(7, 29, 7, 29);
    // F
    chalk(10, 26, 10, 29); chalk(10, 29, 12, 29); chalk(10, 27, 11, 27);
    // E
    chalk(14, 26, 15, 26); chalk(14, 27, 14, 29); chalk(14, 29, 15, 29); chalk(14, 28, 14, 28);

    // Upper-mid band (face y = 10, z19..24): three short menu rows + prices.
    box(b, 3, 10, 23, 9, 10, 23, "board");
    box(b, 12, 10, 23, 14, 10, 23, "amberHi");
    box(b, 3, 10, 20, 8, 10, 20, "boardShade");
    box(b, 12, 10, 20, 13, 10, 20, "amberHi");
    box(b, 5, 10, 11, 6, 10, 12, "sageHi"); // tiny herb sprig doodle corner?

    // Mid band (face y = 11, z13..18): two rows and a coral-highlight price.
    box(b, 3, 11, 17, 9, 11, 17, "board");
    box(b, 12, 11, 17, 14, 11, 17, "paper");
    box(b, 3, 11, 14, 7, 11, 14, "boardShade");
    box(b, 12, 11, 14, 13, 11, 14, "coralHi");

    // Lower band (face y = 12, z6..12): chalk coffee-cup doodle + steam + line.
    box(b, 3, 12, 6, 9, 12, 6, "boardShade"); // saucer
    box(b, 4, 12, 7, 6, 12, 9, "board"); // cup body
    box(b, 4, 12, 10, 7, 12, 10, "board"); // rim
    box(b, 7, 12, 8, 7, 12, 8, "board"); // handle
    box(b, 5, 12, 11, 5, 12, 12, "boardShade"); // steam
    box(b, 6, 12, 11, 6, 12, 12, "boardShade");
    box(b, 11, 12, 9, 14, 12, 9, "boardShade"); // menu underline row
    box(b, 12, 12, 7, 14, 12, 7, "amberHi");
  });
}

function buildSleepingCat(): BuiltVolume {
  // One orange-and-cream tabby cat curled asleep in a loaf shape on a light
  // cream cushion with a small food bowl beside it (28×18×4 envelope — smaller
  // than the 28×26 task chair; the cat mask itself is 16px wide = 57.1% of the
  // task-chair footprint and authored 17 rows tall to compensate the 0.68
  // scene squash). High-contrast dark tabby stripes + raised triangular ears +
  // curled tail against a bright cream cushion make the silhouette unmistakable
  // at 1× reference scale.
  const MASK = [
    "..K....K........",
    ".KPK..KPK.......",
    ".KAAKKAAK.......",
    ".KAOAAOAK.......",
    "KAOOAAOOAK......",
    "KAKKAAKKAK..OOO.",
    ".KAARRAAK.OODDOO",
    "..KCCCCKOOAADDAA",
    "...KAAOOCCOOAADD",
    "..KOOAAOODDOOAAO",
    "..KDDAAOOCCOOAAO",
    "..KOOAAOODDOOAAO",
    "...KAAOOCCOOAAK.",
    "...KDDDDAAOODDK.",
    "....KOOAADDCCK..",
    ".....KDDDDCCK...",
    ".......KKKK.....",
  ];
  const TOKEN: Record<string, StackToken> = {
    A: "amber",
    O: "pot",
    D: "woodDark",
    C: "milk",
    P: "coralHi",
    R: "coralFront",
    K: "inkDark",
  };
  return model(28, 18, 4, (b) => {
    /* -------- light cream oval cushion with warm piping (x0..19, y2..17) --- */
    const disc = (cx: number, cy: number, rx: number, ry: number, z0: number, z1: number, token: StackToken) => {
      for (let y = 0; y < 18; y++) {
        for (let x = 0; x < 28; x++) {
          const nx = (x + 0.5 - cx) / rx;
          const ny = (y + 0.5 - cy) / ry;
          if (nx * nx + ny * ny <= 1) box(b, x, y, z0, x, y, z1, token);
        }
      }
    };
    disc(10, 10.0, 9.8, 7.8, 0, 1, "sandFront");
    disc(10, 10.0, 9.8, 7.8, 2, 2, "coralFront");
    disc(10, 10.0, 9.0, 7.0, 2, 2, "paper");
    disc(10, 10.0, 8.2, 6.2, 2, 2, "milk");

    /* ------ raised top-plane 16×17 tabby silhouette (z3, x2..17/y0..16) ---- */
    for (let ry = 0; ry < MASK.length; ry++) {
      const row = MASK[ry];
      for (let rx = 0; rx < row.length; rx++) {
        const ch = row[rx];
        if (ch === "." || ch === " ") continue;
        const x = 2 + rx;
        const y = ry;
        const tok = TOKEN[ch];
        // Lift the cat body + ears onto z=3 so ply2d outlines the ears and
        // curled silhouette crisply against the bright cream cushion below.
        box(b, x, y, 2, x, y, 3, tok);
      }
    }

    /* -------------- round ceramic food bowl (x21..27, y7..16) -------------- */
    box(b, 22, 8, 0, 26, 14, 0, "metalDark");
    for (let yy = 7; yy <= 15; yy++) {
      const xa = yy === 7 || yy === 15 ? 22 : 21;
      const xb = yy === 7 || yy === 15 ? 26 : 27;
      for (let xx = xa; xx <= xb; xx++) {
        const rim = xx === xa || xx === xb || yy === 7 || yy === 15;
        box(b, xx, yy, rim ? 1 : 2, xx, yy, 2, rim ? (yy === 7 || yy === 15 ? "milk" : "board") : "coffeeDark");
      }
    }
    box(b, 23, 9, 3, 25, 13, 3, "coffeeDark");
    box(b, 22, 10, 3, 26, 12, 3, "coffeeDark");
    box(b, 23, 9, 3, 24, 10, 3, "amber");
    box(b, 24, 11, 3, 25, 12, 3, "pot");
    box(b, 23, 11, 3, 23, 11, 3, "amberHi");
  });
}

function buildBarReturn(): BuiltVolume {
  // Flush east return leg of the café's continuous L-shaped counter (40×136×30).
  // Runs full depth from the counter's north edge (y0) south past the long run,
  // sharing the exact top plane height (z28..29) and MINT finish with no
  // horizontal front-face overlap cutting across the corner. Cabinet doors and
  // brass trim appear only on the exposed customer-facing west/south/east sides.
  return model(40, 136, 30, (b) => {
    addFeet(b, 40, 136, 9, MINT.dark, 5, 5);
    box(b, 0, 3, 8, 38, 133, 22, MINT.front);
    // Exposed west customer face strictly south of the inside L-corner (y >= 58).
    for (const y of [64, 88, 112] as const) {
      box(b, 1, y, 10, 1, y + 18, 20, MINT.dark);
      box(b, 1, y + 7, 15, 1, y + 10, 16, "brass");
    }
    // East outer flank cabinets.
    for (const y of [16, 42, 68, 94, 114] as const) {
      if (y + 18 > 134) continue;
      box(b, 38, y, 10, 38, y + 18, 20, MINT.dark);
      box(b, 38, y + 7, 15, 38, y + 10, 16, "brass");
    }
    // South end-cap doors.
    for (const x of [6, 22] as const) {
      box(b, x, 134, 10, x + 12, 134, 20, MINT.dark);
      box(b, x + 4, 134, 15, x + 7, 134, 16, "brass");
    }
    // Continuous top slab flush with counter_bar on x=0, y=1..55.
    box(b, 0, 1, 23, 39, 134, 27, MINT.main);
    box(b, 0, 1, 28, 39, 135, 29, MINT.hi);
    // Brass customer rail along the south end and exposed west return edge.
    box(b, 0, 134, 23, 39, 135, 26, "brass");
    box(b, 0, 56, 23, 1, 135, 26, "brass");
  });
}

function buildCommunalTable(): BuiltVolume {
  // Long cream café communal table (240×48×18): warm chestnut trestle legs,
  // clean wood apron, bright cream tabletop slab with subtle plank lines and
  // brass corner accents. Eight bench seats sit on the paired benches.
  return model(240, 48, 18, (b) => {
    addFeet(b, 240, 48, 7, "woodDark", 5, 10);
    box(b, 26, 8, 2, 34, 39, 8, "woodDark");
    box(b, 206, 8, 2, 214, 39, 8, "woodDark");
    box(b, 8, 7, 5, 231, 40, 10, "woodFront");
    box(b, 2, 5, 7, 237, 42, 7, "woodDark");
    box(b, 3, 4, 10, 236, 43, 14, "wood");
    box(b, 1, 2, 13, 238, 45, 15, "woodFront");
    box(b, 0, 1, 16, 239, 46, 16, "boardShade");
    box(b, 0, 1, 17, 239, 46, 17, "paper");
    // Subtle cream trim & plank seams on the top plane.
    box(b, 1, 2, 17, 238, 2, 17, "woodHi");
    box(b, 1, 45, 17, 238, 45, 17, "woodHi");
    box(b, 20, 16, 17, 219, 16, 17, "boardShade");
    box(b, 20, 31, 17, 219, 31, 17, "boardShade");
    // Brass end pins.
    box(b, 5, 6, 16, 7, 8, 16, "brass");
    box(b, 232, 6, 16, 234, 8, 16, "brass");
    box(b, 5, 39, 16, 7, 41, 16, "brass");
    box(b, 232, 39, 16, 234, 41, 16, "brass");
  });
}

function buildCommunalBench(ramp: Ramp = MINT): BuiltVolume {
  // Backless café bench (228×16×12): dark timber trestle feet and rails, warm
  // wood seat board and four bevelled accent cushions (four seats at 56px pitch).
  return model(228, 16, 12, (b) => {
    for (const lx of [10, 210] as const) {
      box(b, lx, 4, 0, lx + 5, 11, 6, "woodDark");
      box(b, lx, 4, 0, lx + 5, 11, 0, "brass");
    }
    box(b, 2, 5, 5, 225, 10, 6, "woodFront");
    box(b, 0, 1, 7, 227, 14, 8, "wood");
    box(b, 0, 1, 9, 227, 14, 9, "woodHi");
    for (const cx of [30, 86, 142, 198] as const) {
      box(b, cx - 21, 2, 10, cx + 21, 13, 10, ramp.front);
      box(b, cx - 20, 3, 11, cx + 20, 12, 11, ramp.main);
      box(b, cx - 16, 4, 11, cx - 3, 7, 11, ramp.hi);
      box(b, cx + 4, 8, 11, cx + 16, 11, 11, ramp.main);
    }
  });
}

function buildHighTable(): BuiltVolume {
  // Standing-height café high table (52×24×28): dark cast spider foot, turned
  // timber pedestal with brass collars, and a rounded timber bar top at z23..27.
  // The 28px top height matches the tall bar-stool seat tier (26) while staying
  // 6px higher than standard 22px desks and clearly seating-height above the
  // 14–18px café tables.
  return model(52, 24, 28, (b) => {
    box(b, 13, 7, 0, 38, 20, 1, "inkDark");
    box(b, 4, 10, 0, 47, 17, 0, "inkDark");
    box(b, 2, 11, 1, 49, 16, 2, "ink");
    box(b, 6, 12, 1, 45, 15, 2, "metalDark");
    box(b, 23, 10, 2, 28, 17, 7, "woodDark");
    box(b, 25, 11, 3, 26, 16, 22, "woodFront");
    box(b, 23, 10, 10, 28, 17, 11, "brass");
    box(b, 22, 9, 13, 29, 18, 14, "woodFront");
    box(b, 24, 10, 17, 27, 17, 18, "brass");
    box(b, 25, 11, 19, 26, 16, 22, "woodFront");
    const cx = 25.5, cy = 11.5;
    const oval = (z0: number, z1: number, rx: number, ry: number, token: StackToken) => {
      for (let y = 0; y < 24; y++) {
        const ny = (y - cy) / ry;
        const rem = 1 - ny * ny;
        if (rem <= 0) continue;
        const half = rx * Math.sqrt(rem);
        const x0 = Math.max(0, Math.ceil(cx - half - 1e-9));
        const x1 = Math.min(51, Math.floor(cx + half + 1e-9));
        if (x0 <= x1) box(b, x0, y, z0, x1, y, z1, token);
      }
    };
    oval(23, 23, 24.6, 11.4, "woodFront");
    oval(24, 24, 25.6, 11.9, "wood");
    oval(25, 25, 25.6, 11.9, "wood");
    oval(27, 27, 25.6, 11.9, "woodHi");
    // Top side rim & bright inset surface.
    oval(26, 26, 25.6, 11.9, "wood");
    box(b, 12, 10, 27, 39, 10, 27, "wood");
    box(b, 18, 16, 27, 33, 16, 27, "wood");
    box(b, 23, 22, 27, 28, 22, 27, "woodFront");
  });
}

function buildBarStool(ramp: Ramp = CORAL): BuiltVolume {
  // Tall café bar stool (18×16×26): four slim dark metal legs with brass
  // footrest rung and a padded coral seat cushion at z20..25.
  return model(18, 16, 26, (b) => {
    for (const lx of [1, 14] as const) {
      for (const ly of [1, 12] as const) {
        box(b, lx, ly, 0, lx + 2, ly + 2, 20, "metalDark");
        box(b, lx, ly, 0, lx + 2, ly + 2, 0, "brass");
      }
    }
    box(b, 2, 2, 7, 15, 3, 7, "brass");
    box(b, 2, 12, 7, 15, 13, 7, "brass");
    box(b, 2, 7, 16, 15, 8, 16, "brass");
    // Seat pan and cushion.
    box(b, 1, 1, 20, 16, 14, 21, "brassDark");
    box(b, 1, 1, 22, 16, 14, 24, ramp.main);
    box(b, 2, 2, 25, 15, 13, 25, ramp.hi);
    box(b, 1, 1, 23, 16, 1, 23, ramp.front);
    box(b, 1, 14, 23, 16, 14, 23, ramp.front);
  });
}

function buildCashRegister(): BuiltVolume {
  // Compact café cash register (14×10×9): charcoal drawer base, pale body,
  // angled operator screen with glowing lines, money tray lip and paper roll.
  return model(14, 10, 9, (b) => {
    box(b, 1, 2, 0, 12, 8, 2, "metalDark");
    box(b, 2, 3, 1, 11, 7, 1, "inkDark");
    box(b, 1, 2, 3, 12, 8, 4, "metal");
    box(b, 0, 4, 3, 1, 7, 4, "brass");
    box(b, 12, 4, 3, 13, 7, 4, "brass");
    // Sloped key deck with small keys and fascia.
    box(b, 2, 6, 5, 11, 8, 5, "paperShade");
    for (let x = 3; x <= 10; x += 2) {
      box(b, x, 7, 6, x + 1, 8, 6, "metalDark");
    }
    // Monitor head: dark casing, pale screen with two bright readout lines.
    box(b, 2, 1, 5, 11, 4, 8, "ink");
    box(b, 3, 1, 6, 10, 3, 7, "screen");
    box(b, 4, 2, 7, 9, 2, 7, "screenGlow");
    box(b, 4, 1, 7, 6, 1, 7, "screenGlow");
    // Receipt roll exiting the drawer lip.
    box(b, 7, 9, 3, 10, 9, 5, "milk");
  });
}

function buildSideTable(): BuiltVolume {
  // Small round pedestal side table (30×24×14) with a cream-and-wood top,
  // bevelled timber edge, slim turned pedestal with brass collar and dark
  // circular foot — replaces rectangular boxes at bench ends and anchors the
  // café reading nook and private booth.
  return model(30, 24, 14, (b) => {
    const cx = 14.5;
    const cy = 11.5;
    const oval = (z0: number, z1: number, rx: number, ry: number, token: StackToken) => {
      for (let y = 0; y < 24; y++) {
        const ny = (y - cy) / ry;
        const rem = 1 - ny * ny;
        if (rem <= 0) continue;
        const half = rx * Math.sqrt(rem);
        const x0 = Math.max(0, Math.ceil(cx - half - 1e-9));
        const x1 = Math.min(29, Math.floor(cx + half + 1e-9));
        if (x0 <= x1) box(b, x0, y, z0, x1, y, z1, token);
      }
    };
    // Cast base disc & slim turned pedestal with brass ring.
    oval(0, 1, 9.2, 7.0, "inkDark");
    oval(2, 2, 8.2, 6.2, "metalDark");
    box(b, 12, 9, 3, 17, 14, 8, "woodFront");
    box(b, 13, 10, 3, 16, 13, 8, "wood");
    box(b, 12, 9, 9, 17, 14, 10, "brass");
    box(b, 13, 10, 9, 16, 13, 10, "brassHi");
    // Rounded bevelled wooden rim + cream top plane (z13).
    oval(11, 11, 14.2, 11.2, "woodFront");
    oval(12, 12, 14.6, 11.6, "wood");
    oval(13, 13, 14.6, 11.6, "woodHi");
    oval(13, 13, 12.6, 9.8, "paper");
  });
}

/* ------------------------------ model catalog ------------------------------ */

function kitModel(
  id: string,
  object: string,
  surface: KitSurface,
  solid: boolean,
  footprint: Footprint,
  volume: BuiltVolume
): KitModel {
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

const SIMPLE_TABLETOP = (w: number, l: number): Footprint => ({ w, h: l });

export const KIT = {
  ...DECOR_MODELS,
  desk: kitModel("desk", "desk", "ground", true, { w: 72, h: 28 }, buildDeskVolume(72, 28, 22, false)),
  deskTall: kitModel("deskTall", "desk_tall", "ground", true, { w: 84, h: 34 }, buildDeskVolume(84, 34, 24, true)),
  deskBank: kitModel("deskBank", "desk_bank", "ground", true, { w: 196, h: 48 }, buildDeskBank(196, 48, 22)),
  longTable: kitModel("longTable", "long_table", "ground", true, { w: 320, h: 56 }, buildLongTable(320, 56, 18)),
  meetingTable: kitModel("meetingTable", "meeting_table", "ground", true, { w: 132, h: 48 }, buildLongTable(132, 48, 18)),
  cafeTable: kitModel("cafeTable", "cafe_table", "ground", true, { w: 104, h: 52 }, buildWoodTable(104, 52, 16)),
  coffeeTable: kitModel("coffeeTable", "coffee_table", "ground", true, { w: 64, h: 30 }, buildCoffeeTable(64, 30, 14)),
  bistroTable: kitModel("bistroTable", "bistro_table", "ground", true, { w: 64, h: 30 }, buildBistroTable(64, 30, 14)),
  receptionDesk: kitModel("receptionDesk", "reception_desk", "ground", true, { w: 110, h: 30 }, buildReceptionDesk(110, 30, 26)),
  counterBar: kitModel("counterBar", "counter_bar", "ground", true, { w: 320, h: 56 }, buildCounterBar(320, 56, 30)),
  sofa: kitModel("sofa", "sofa", "ground", false, { w: 92, h: 32 }, buildSofaVolume(92, 32, CORAL)),
  loungeSofa: kitModel("loungeSofa", "lounge_sofa", "ground", false, { w: 92, h: 32 }, buildSofaVolume(92, 32, BLUE)),
  armchair: kitModel("armchair", "armchair", "ground", false, { w: 40, h: 30 }, buildArmchair(40, 30, BLUE)),
  chair: kitModel("chair", "chair", "ground", false, { w: 28, h: 26 }, buildChair()),
  stool: kitModel("stool", "stool", "ground", false, { w: 18, h: 16 }, buildStool()),
  plantLarge: kitModel("plantLarge", "plant_large", "ground", true, { w: 26, h: 16 }, buildPlantVolume(26, 16, 36, true)),
  plantSmall: kitModel("plantSmall", "plant_small", "ground", true, { w: 20, h: 14 }, buildPlantVolume(20, 14, 22, false)),
  floorLamp: kitModel("floorLamp", "floor_lamp", "ground", true, { w: 18, h: 16 }, buildFloorLamp(18, 16, 42)),
  cabinet: kitModel("cabinet", "cabinet", "ground", true, { w: 26, h: 16 }, buildSideboardCabinet(26, 16)),
  bookshelf: kitModel("bookshelf", "bookshelf", "ground", true, { w: 48, h: 14 }, buildBookshelf(48, 14)),
  waterCooler: kitModel("waterCooler", "water_cooler", "ground", true, { w: 22, h: 16 }, buildWaterCooler(22, 16, 38)),
  bin: kitModel("bin", "bin", "ground", true, { w: 14, h: 14 }, buildBin()),
  loungeBench: kitModel("loungeBench", "lounge_bench", "ground", false, { w: 96, h: 28 }, buildLoungeBench()),
  gardenBench: kitModel("gardenBench", "garden_bench", "ground", false, { w: 108, h: 26 }, buildGardenBench()),
  fountain: kitModel("fountain", "fountain", "ground", true, FOUNTAIN_FOOTPRINT, fountainVolume()),
  benchPlanter: kitModel("benchPlanter", "bench_planter", "ground", false, { w: 184, h: 28 }, buildBenchPlanter()),
  barReturn: kitModel("barReturn", "bar_return", "ground", true, { w: 40, h: 136 }, buildBarReturn()),
  communalTable: kitModel("communalTable", "communal_table", "ground", true, { w: 240, h: 48 }, buildCommunalTable()),
  communalBench: kitModel("communalBench", "communal_bench", "ground", false, { w: 228, h: 16 }, buildCommunalBench()),
  highTable: kitModel("highTable", "high_table", "ground", true, { w: 52, h: 24 }, buildHighTable()),
  barStool: kitModel("barStool", "bar_stool", "ground", false, { w: 18, h: 16 }, buildBarStool()),
  coffeeCart: kitModel("coffeeCart", "coffee_cart", "ground", true, { w: 60, h: 30 }, buildCoffeeCart()),
  menuEasel: kitModel("menuEasel", "menu_easel", "ground", true, { w: 18, h: 16 }, buildMenuEasel()),
  topiaryTree: kitModel("topiaryTree", "topiary_tree", "ground", true, { w: 24, h: 20 }, buildTopiaryTree()),
  ficusTree: kitModel("ficusTree", "ficus_tree", "ground", true, { w: 34, h: 26 }, buildFicusTree()),
  sleepingCat: kitModel("sleepingCat", "sleeping_cat", "ground", true, { w: 28, h: 18 }, buildSleepingCat()),
  cashRegister: kitModel("cashRegister", "cash_register", "tabletop", false, { w: 14, h: 10 }, buildCashRegister()),
  sideTable: kitModel("sideTable", "side_table", "ground", true, { w: 30, h: 24 }, buildSideTable()),
  receptionKiosk: kitModel("receptionKiosk", "reception_kiosk", "ground", true, { w: 28, h: 18 }, buildReceptionKiosk()),
  signStand: kitModel("signStand", "sign_stand", "ground", true, { w: 18, h: 8 }, buildSignStand()),
  stageScreen: kitModel("stageScreen", "stage_screen", "ground", true, { w: 120, h: 10 }, buildStageScreen()),
  // Tabletop items (lift = 1; solid = false).
  monitor: kitModel("monitor", "monitor", "tabletop", false, SIMPLE_TABLETOP(24, 9), buildMonitor()),
  monitorWide: kitModel("monitorWide", "monitor_wide", "tabletop", false, SIMPLE_TABLETOP(34, 9), buildMonitorWide()),
  monitorDual: kitModel("monitorDual", "monitor_dual", "tabletop", false, SIMPLE_TABLETOP(44, 10), buildMonitorDual()),
  allInOne: kitModel("allInOne", "all_in_one", "tabletop", false, SIMPLE_TABLETOP(28, 9), buildAllInOne()),
  keyboard: kitModel("keyboard", "keyboard", "tabletop", false, SIMPLE_TABLETOP(26, 7), buildKeyboard()),
  keyboardCompact: kitModel("keyboardCompact", "keyboard_compact", "tabletop", false, SIMPLE_TABLETOP(22, 6), buildKeyboardCompact()),
  mouse: kitModel("mouse", "mouse", "tabletop", false, SIMPLE_TABLETOP(6, 7), buildMouse()),
  mouseSlim: kitModel("mouseSlim", "mouse_slim", "tabletop", false, SIMPLE_TABLETOP(7, 6), buildMouseSlim()),
  mug: kitModel("mug", "mug", "tabletop", false, SIMPLE_TABLETOP(7, 6), buildMug()),
  paper: kitModel("paper", "paper", "tabletop", false, SIMPLE_TABLETOP(16, 10), buildPaper()),
  laptop: kitModel("laptop", "laptop", "tabletop", false, SIMPLE_TABLETOP(28, 16), buildLaptop()),
  laptopAir: kitModel("laptopAir", "laptop_air", "tabletop", false, SIMPLE_TABLETOP(28, 15), buildLaptopAir()),
  coffeeMachine: kitModel("coffeeMachine", "coffee_machine", "tabletop", false, SIMPLE_TABLETOP(26, 20), buildCoffeeMachine()),
  pastryCase: kitModel("pastryCase", "pastry_case", "tabletop", false, SIMPLE_TABLETOP(28, 16), buildPastryCase()),
  cupStack: kitModel("cupStack", "cup_stack", "tabletop", false, SIMPLE_TABLETOP(12, 10), buildCupStack()),
  flowerVase: kitModel("flowerVase", "flower_vase", "tabletop", false, SIMPLE_TABLETOP(10, 10), buildFlowerVase()),
} as const;

/** Shared accent ramps used by deterministic room/workstation variants.
 * Variants reuse the same palette tokens as the base kit and keep identical
 * dimensions/footprints, so accents change decoration only, never collision. */
export type AccentKey = "coral" | "blue" | "mint" | "sage" | "amber" | "cream";
export const ACCENT_KEYS: readonly AccentKey[] = ["coral", "blue", "mint", "sage", "amber"];
export const ACCENT_RAMPS: Record<AccentKey, Ramp> = {
  coral: CORAL,
  blue: BLUE,
  mint: MINT,
  sage: { main: "sage", hi: "sageHi", front: "sageFront", dark: "sageDark" },
  amber: { main: "amber", hi: "amberHi", front: "amberFront", dark: "amberDark" },
  cream: { main: "sand", hi: "sandHi", front: "sandFront", dark: "sandDark" },
};

const accentChairVolumes = new Map<AccentKey, BuiltVolume>();
const accentGardenBenchVolumes = new Map<AccentKey, BuiltVolume>();
const accentBenchPlanterVolumes = new Map<AccentKey, BuiltVolume>();
const accentSofaVolumes = new Map<AccentKey, BuiltVolume>();
const accentArmchairVolumes = new Map<AccentKey, BuiltVolume>();

/** Accent chair variant (same 28×26×24 chair envelope as KIT.chair). */
export function accentChairVolume(accent: AccentKey): BuiltVolume {
  if (accent === "coral") return KIT.chair.volume;
  const cached = accentChairVolumes.get(accent);
  if (cached) return cached;
  const built = buildChair(ACCENT_RAMPS[accent]);
  accentChairVolumes.set(accent, built);
  return built;
}

/** Accent two-seat sofa variant (same 92×32×27 envelope as KIT.sofa). */
export function accentSofaVolume(accent: AccentKey): BuiltVolume {
  if (accent === "coral") return KIT.sofa.volume;
  if (accent === "blue") return KIT.loungeSofa.volume;
  const cached = accentSofaVolumes.get(accent);
  if (cached) return cached;
  const built = buildSofaVolume(92, 32, ACCENT_RAMPS[accent]);
  accentSofaVolumes.set(accent, built);
  return built;
}

/** Accent armchair variant (same 40×30×24 envelope as KIT.armchair). */
export function accentArmchairVolume(accent: AccentKey): BuiltVolume {
  if (accent === "blue") return KIT.armchair.volume;
  const cached = accentArmchairVolumes.get(accent);
  if (cached) return cached;
  const built = buildArmchair(40, 30, ACCENT_RAMPS[accent]);
  accentArmchairVolumes.set(accent, built);
  return built;
}

/** Accent standalone garden-bench cushion variant (same 108×26×25 envelope; decoration only). */
export function accentGardenBenchVolume(accent: AccentKey): BuiltVolume {
  if (accent === "mint") return KIT.gardenBench.volume;
  const cached = accentGardenBenchVolumes.get(accent);
  if (cached) return cached;
  const built = buildGardenBench(ACCENT_RAMPS[accent]);
  accentGardenBenchVolumes.set(accent, built);
  return built;
}

/** Accent bench-planter cushion variant (same 184×28×28 envelope; decoration only). */
export function accentBenchPlanterVolume(accent: AccentKey): BuiltVolume {
  if (accent === "mint") return KIT.benchPlanter.volume;
  const cached = accentBenchPlanterVolumes.get(accent);
  if (cached) return cached;
  const built = buildBenchPlanter(ACCENT_RAMPS[accent]);
  accentBenchPlanterVolumes.set(accent, built);
  return built;
}

const accentBarStoolVolumes = new Map<AccentKey, BuiltVolume>();

/** Accent bar-stool cushion variant (same 18×16×26 envelope; decoration only). */
export function accentBarStoolVolume(accent: AccentKey): BuiltVolume {
  if (accent === "coral") return KIT.barStool.volume;
  const cached = accentBarStoolVolumes.get(accent);
  if (cached) return cached;
  const built = buildBarStool(ACCENT_RAMPS[accent]);
  accentBarStoolVolumes.set(accent, built);
  return built;
}

const accentCommunalBenchVolumes = new Map<AccentKey, BuiltVolume>();

/** Accent communal-bench cushion variant (same 240×16×12 envelope; decoration only). */
export function accentCommunalBenchVolume(accent: AccentKey): BuiltVolume {
  if (accent === "mint") return KIT.communalBench.volume;
  const cached = accentCommunalBenchVolumes.get(accent);
  if (cached) return cached;
  const built = buildCommunalBench(ACCENT_RAMPS[accent]);
  accentCommunalBenchVolumes.set(accent, built);
  return built;
}

export type KitId = keyof typeof KIT;

export const ALL_KIT_MODELS: KitModel[] = Object.values(KIT);

/** Look up a kit model by its layout-v2 prop-catalog object name. */
export function kitByObject(object: string): KitModel | undefined {
  return ALL_KIT_MODELS.find((model) => model.object === object);
}

/** Ground kit models that cover layout-v2 solid prop objects (tabletops excluded). */
export const GROUND_KIT_MODELS: KitModel[] = ALL_KIT_MODELS.filter((m) => m.surface === "ground");
export const TABLETOP_KIT_MODELS: KitModel[] = ALL_KIT_MODELS.filter((m) => m.surface === "tabletop");

/** Support models used for tabletop lifts (volume.h = top surface z for lifting). */
export const SUPPORT_MODEL_IDS: KitId[] = [
  "desk", "deskTall", "deskBank", "longTable", "meetingTable",
  "cafeTable", "coffeeTable", "bistroTable", "receptionDesk", "counterBar",
  "communalTable", "highTable", "sideTable",
];
