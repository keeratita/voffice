// Additive pod-decoration voxel models, botanical silhouettes, and style ramps.
//
// Kept separate from `kit.ts` (`KIT`), `decorCatalog.ts` (`PLANT_SPECIES`), and
// `ACCENT_KEYS` so base map composition hashes (`maps/office.json`) and
// deterministic fixture assignments remain byte-identical. Every voxel uses
// existing `STACK_PALETTE` tokens only (hard alpha, palette-locked).

import type { BuiltVolume, RawVolume } from "./vendor/ply2d";
import { box, model } from "./volumes";
import {
  addPlantPot,
  emitPlantBoxes,
  PLANT_LIMITS,
  type PlantBox,
  type PotGlaze,
} from "./decorModels";
import {
  resolveExpandedGroundVolume,
  resolveExpandedTabletopVolume,
} from "./podDecorExpandedModels";
import {
  ACCENT_RAMPS,
  buildArmchair,
  buildChair,
  buildDeskVolume,
  buildSofaVolume,
  type AccentKey,
  type Ramp,
} from "./kit";

export const POD_EXTRA_PLANT_SPECIES = [
  "monstera",
  "bonsai",
  "palm",
  "bamboo",
  "cactus_ball",
  "aloe",
  "orchid",
  "olive",
  "calathea",
  "topiary",
] as const;
export type PodExtraPlantSpecies = (typeof POD_EXTRA_PLANT_SPECIES)[number];

export const POD_EXTRA_ACCENT_RAMPS: Record<string, Ramp> = {
  cream: { main: "sand", hi: "sandHi", front: "sandFront", dark: "sandDark" },
  rose: { main: "rose", hi: "coralHi", front: "coralFront", dark: "coralDark" },
  slate: { main: "metal", hi: "metalHi", front: "metalDark", dark: "ink" },
  espresso: { main: "coffee", hi: "wood", front: "coffeeDark", dark: "bean" },
  brass: { main: "brass", hi: "brassHi", front: "brassDark", dark: "woodDark" },
  walnut: { main: "wood", hi: "woodHi", front: "woodFront", dark: "woodDark" },
  glass: { main: "glassA", hi: "glassHi", front: "blue", dark: "blueDark" },
  crimson: { main: "red", hi: "coralHi", front: "coralFront", dark: "coralDark" },
  olive: { main: "sage", hi: "amberHi", front: "sageFront", dark: "sageDark" },
  ochre: { main: "yell", hi: "amberHi", front: "amberFront", dark: "amberDark" },
};

const DEFAULT_CHAIR_RAMP: Ramp = {
  main: "sage",
  hi: "sageHi",
  front: "sageFront",
  dark: "sageDark",
};

export function resolvePodAccentRamp(accent: string | undefined): Ramp {
  if (!accent) return DEFAULT_CHAIR_RAMP;
  if (accent in POD_EXTRA_ACCENT_RAMPS) return POD_EXTRA_ACCENT_RAMPS[accent]!;
  if (accent in ACCENT_RAMPS) return ACCENT_RAMPS[accent as AccentKey];
  return DEFAULT_CHAIR_RAMP;
}

// Additive plant models.

function extraPlantTemplate(species: PodExtraPlantSpecies): readonly PlantBox[] {
  switch (species) {
    case "monstera":
      return [
        [9, 6, 0, 10, 7, 7, "sageDark"],
        [5, 4, 4, 6, 6, 8, "sageDark"],
        [13, 5, 4, 14, 7, 9, "sageDark"],
        // Broad split leaf left
        [1, 3, 7, 6, 8, 9, "sage"],
        [2, 4, 10, 5, 7, 10, "sageHi"],
        [1, 5, 8, 2, 6, 9, "sageFront"],
        // Broad leaf right
        [12, 4, 8, 18, 9, 10, "sage"],
        [13, 5, 11, 17, 8, 11, "sageHi"],
        // Tall crown fenestrated leaf
        [6, 3, 12, 13, 9, 14, "sageFront"],
        [7, 4, 15, 12, 8, 16, "sageHi"],
        [8, 6, 17, 11, 7, 17, "sageHi"],
      ];
    case "bonsai":
      return [
        // Gnarled leaning trunk
        [9, 6, 0, 11, 8, 4, "woodDark"],
        [7, 5, 4, 10, 8, 8, "woodFront"],
        [8, 5, 8, 11, 7, 11, "wood"],
        // Left cloud pad
        [2, 4, 7, 8, 9, 9, "sageFront"],
        [3, 4, 10, 7, 8, 10, "sageHi"],
        // Right lower pad
        [11, 5, 9, 17, 9, 11, "sage"],
        [12, 6, 12, 16, 8, 12, "sageHi"],
        // Crown cloud pad
        [6, 4, 12, 14, 8, 15, "sage"],
        [7, 5, 16, 13, 7, 16, "sageHi"],
      ];
    case "palm":
      return [
        [9, 6, 0, 10, 8, 9, "woodFront"],
        // Arching fan fronds radiating from crown
        [8, 5, 9, 11, 8, 12, "sage"],
        [1, 3, 11, 7, 6, 13, "sage"],
        [0, 2, 9, 3, 5, 11, "sageHi"],
        [12, 3, 11, 18, 6, 13, "sage"],
        [16, 2, 9, 19, 5, 11, "sageHi"],
        [3, 7, 12, 8, 10, 14, "sageFront"],
        [11, 7, 12, 16, 10, 14, "sageFront"],
        [6, 4, 13, 13, 9, 15, "sageHi"],
        [7, 5, 16, 12, 7, 17, "sageHi"],
      ];
    case "bamboo":
      return [
        // Three segmented culms
        [4, 5, 0, 5, 7, 15, "sageFront"],
        [4, 5, 5, 5, 7, 5, "sageDark"],
        [4, 5, 11, 5, 7, 11, "sageDark"],
        [9, 6, 0, 10, 8, 17, "sage"],
        [9, 6, 6, 10, 8, 6, "sageDark"],
        [9, 6, 12, 10, 8, 12, "sageDark"],
        [14, 5, 0, 15, 7, 13, "sageFront"],
        [14, 5, 8, 15, 7, 8, "sageDark"],
        // Airy bamboo sprigs
        [1, 4, 13, 4, 6, 14, "sageHi"],
        [10, 5, 14, 13, 7, 16, "sageHi"],
        [15, 4, 11, 18, 6, 13, "sageHi"],
        [7, 4, 16, 12, 6, 17, "sageHi"],
      ];
    case "cactus_ball":
      return [
        // Plump ribbed barrel body
        [6, 3, 0, 13, 10, 2, "sageDark"],
        [5, 2, 2, 14, 11, 7, "sage"],
        [6, 3, 8, 13, 10, 10, "sage"],
        [7, 4, 11, 12, 9, 11, "sageHi"],
        // Vertical ribs
        [7, 2, 3, 7, 11, 9, "sageDark"],
        [12, 2, 3, 12, 11, 9, "sageDark"],
        [9, 1, 3, 10, 12, 8, "sageFront"],
        // Asymmetric side pup
        [2, 5, 2, 4, 8, 5, "sageFront"],
        [3, 6, 5, 4, 7, 6, "sageHi"],
        // Bright cactus crown bloom
        [8, 5, 12, 11, 8, 14, "coralHi"],
        [9, 6, 14, 10, 7, 15, "amberHi"],
      ];
    case "aloe":
      return [
        [7, 5, 0, 12, 8, 4, "sageDark"],
        // Spiky radiating thick blades
        [1, 5, 1, 5, 7, 5, "sage"],
        [2, 5, 6, 4, 7, 10, "sageHi"],
        [14, 5, 1, 18, 7, 5, "sage"],
        [15, 5, 6, 17, 7, 10, "sageHi"],
        [5, 3, 2, 8, 6, 11, "sageFront"],
        [6, 3, 12, 7, 5, 15, "sageHi"],
        [11, 3, 2, 14, 6, 12, "sageFront"],
        [12, 3, 13, 13, 5, 15, "sageHi"],
        [8, 5, 4, 11, 8, 16, "sage"],
        [9, 6, 16, 10, 7, 17, "mintHi"],
      ];
    case "orchid":
      return [
        // Broad flat basal leaves
        [3, 4, 0, 16, 9, 2, "sageFront"],
        [5, 3, 2, 14, 10, 3, "sage"],
        // Graceful arching flower spike
        [9, 6, 3, 10, 7, 12, "sageDark"],
        [10, 6, 11, 13, 7, 13, "sageDark"],
        [13, 6, 9, 14, 7, 12, "sageDark"],
        // Delicate pale/rose blossoms
        [7, 4, 11, 10, 7, 14, "milk"],
        [8, 5, 12, 9, 6, 13, "rose"],
        [11, 4, 13, 14, 7, 16, "milk"],
        [12, 5, 14, 13, 6, 15, "coralHi"],
        [13, 4, 8, 17, 7, 11, "milk"],
        [14, 5, 9, 16, 6, 10, "rose"],
      ];
    case "olive":
      return [
        // Slender woody trunk
        [9, 6, 0, 10, 7, 10, "woodDark"],
        [8, 5, 7, 11, 8, 10, "woodFront"],
        // Airy spreading silvery-sage canopy
        [1, 4, 10, 7, 8, 13, "mint"],
        [12, 3, 11, 18, 9, 14, "mint"],
        [4, 4, 12, 15, 9, 15, "sage"],
        [5, 4, 15, 14, 9, 16, "mintHi"],
        [7, 5, 17, 12, 8, 17, "mintHi"],
        [1, 5, 13, 4, 7, 14, "sageHi"],
        [15, 5, 14, 18, 7, 15, "sageHi"],
      ];
    case "calathea":
      return [
        [6, 5, 0, 13, 8, 4, "sageDark"],
        // Upright oval patterned leaves (coral underside hint)
        [2, 4, 4, 6, 8, 10, "coralFront"],
        [2, 4, 10, 6, 8, 12, "sage"],
        [3, 5, 12, 5, 7, 13, "mintHi"],
        [13, 4, 4, 17, 8, 10, "coralFront"],
        [13, 4, 10, 17, 8, 12, "sage"],
        [14, 5, 12, 16, 7, 13, "mintHi"],
        [7, 3, 6, 12, 9, 14, "sageFront"],
        [8, 4, 14, 11, 8, 16, "mintHi"],
        [8, 5, 16, 11, 7, 17, "sageHi"],
      ];
    case "topiary":
      return [
        // Central pruned stem
        [9, 6, 0, 10, 7, 11, "woodFront"],
        // Lower compact trimmed sphere
        [6, 4, 4, 13, 9, 9, "sageFront"],
        [5, 5, 5, 14, 8, 8, "sage"],
        [7, 4, 9, 12, 9, 10, "sage"],
        // Upper compact trimmed sphere
        [6, 4, 12, 13, 9, 16, "sage"],
        [7, 5, 16, 12, 8, 17, "sageHi"],
        [5, 5, 13, 14, 8, 15, "sageHi"],
      ];
  }
}

function buildExtraPlant(
  species: PodExtraPlantSpecies,
  glaze: PotGlaze,
  large: boolean
): BuiltVolume {
  const lim = large ? PLANT_LIMITS.large : PLANT_LIMITS.small;
  const template = extraPlantTemplate(species);
  return model(lim.w, lim.l, lim.h, (b) => {
    addPlantPot(b, lim.w, lim.l, lim.potTop, glaze);
    emitPlantBoxes(b, template, large);
  });
}

// Additive seating models.

function legs4(
  b: RawVolume,
  w: number,
  l: number,
  top: number,
  token: Parameters<typeof box>[7],
  s = 3,
  inset = 2
): void {
  const d = s - 1;
  box(b, inset, inset, 0, inset + d, inset + d, top, token);
  box(b, w - inset - s, inset, 0, w - inset - 1, inset + d, top, token);
  box(b, inset, l - inset - s, 0, inset + d, l - inset - 1, top, token);
  box(b, w - inset - s, l - inset - s, 0, w - inset - 1, l - inset - 1, top, token);
}

function buildBeanbag(r: Ramp): BuiltVolume {
  return model(28, 26, 18, (b) => {
    box(b, 3, 2, 0, 24, 23, 4, r.dark);
    box(b, 1, 4, 2, 26, 21, 9, r.main);
    box(b, 4, 1, 2, 23, 24, 8, r.main);
    box(b, 5, 5, 9, 22, 18, 12, r.hi);
    // Slouched backrest puff
    box(b, 4, 1, 9, 23, 8, 15, r.main);
    box(b, 6, 2, 15, 21, 7, 17, r.hi);
    box(b, 10, 14, 11, 17, 19, 12, r.front);
  });
}

function buildPouf(r: Ramp): BuiltVolume {
  return model(22, 22, 13, (b) => {
    box(b, 4, 2, 0, 17, 19, 2, r.dark);
    box(b, 2, 4, 0, 19, 17, 2, r.dark);
    box(b, 2, 3, 2, 19, 18, 9, r.main);
    box(b, 3, 2, 2, 18, 19, 9, r.main);
    // Woven stripe band
    box(b, 2, 3, 5, 19, 18, 6, "milk");
    box(b, 4, 4, 10, 17, 17, 12, r.hi);
  });
}

function buildSwivelChair(r: Ramp): BuiltVolume {
  return model(28, 26, 30, (b) => {
    // 5-star metal base + casters
    box(b, 12, 11, 2, 15, 14, 9, "metalDark");
    box(b, 4, 12, 1, 23, 13, 2, "metal");
    box(b, 13, 3, 1, 14, 22, 2, "metal");
    for (const [cx, cy] of [
      [4, 12],
      [22, 12],
      [13, 3],
      [13, 21],
    ]) {
      box(b, cx, cy, 0, cx + 1, cy + 1, 1, "inkDark");
    }
    // Seat cushion
    box(b, 4, 5, 10, 23, 22, 12, r.front);
    box(b, 5, 6, 13, 22, 21, 14, r.hi);
    // Armrests
    box(b, 2, 7, 11, 3, 18, 17, "metalDark");
    box(b, 24, 7, 11, 25, 18, 17, "metalDark");
    box(b, 1, 7, 18, 4, 19, 18, "ink");
    box(b, 23, 7, 18, 26, 19, 18, "ink");
    // High back + headrest
    box(b, 5, 2, 13, 22, 5, 25, r.main);
    box(b, 6, 3, 23, 21, 5, 25, r.hi);
    box(b, 8, 2, 26, 19, 5, 29, r.dark);
    box(b, 9, 3, 29, 18, 5, 29, r.hi);
  });
}

function buildLoungeChair(r: Ramp): BuiltVolume {
  return model(34, 28, 24, (b) => {
    legs4(b, 34, 28, 8, "woodDark", 3, 3);
    // Angled walnut frame rails
    box(b, 2, 3, 7, 4, 24, 14, "wood");
    box(b, 29, 3, 7, 31, 24, 14, "wood");
    box(b, 3, 4, 7, 30, 23, 9, "woodFront");
    // Wide low cushion
    box(b, 5, 6, 9, 28, 24, 12, r.main);
    box(b, 6, 7, 13, 27, 23, 13, r.hi);
    // Sloped backrest cushion
    box(b, 5, 3, 11, 28, 8, 18, r.front);
    box(b, 6, 2, 18, 27, 7, 22, r.main);
    box(b, 7, 3, 22, 26, 6, 23, r.hi);
  });
}

function buildRockingChair(r: Ramp): BuiltVolume {
  return model(30, 30, 28, (b) => {
    // Curved wooden rockers
    box(b, 3, 0, 0, 5, 29, 1, "woodDark");
    box(b, 24, 0, 0, 26, 29, 1, "woodDark");
    box(b, 3, 0, 2, 5, 3, 3, "wood");
    box(b, 3, 26, 2, 5, 29, 3, "wood");
    box(b, 24, 0, 2, 26, 3, 3, "wood");
    box(b, 24, 26, 2, 26, 29, 3, "wood");
    // Legs
    box(b, 3, 6, 1, 5, 8, 16, "woodFront");
    box(b, 24, 6, 1, 26, 8, 16, "woodFront");
    box(b, 3, 21, 1, 5, 23, 16, "woodFront");
    box(b, 24, 21, 1, 26, 23, 16, "woodFront");
    // Armrests + seat
    box(b, 2, 5, 16, 6, 24, 17, "woodHi");
    box(b, 23, 5, 16, 27, 24, 17, "woodHi");
    box(b, 6, 6, 10, 23, 23, 12, r.main);
    box(b, 7, 7, 13, 22, 22, 13, r.hi);
    // Tall spindle back
    box(b, 6, 4, 12, 23, 6, 26, "wood");
    box(b, 8, 5, 14, 21, 7, 24, r.main);
    box(b, 6, 4, 26, 23, 6, 27, "woodHi");
  });
}

function buildWingbackChair(r: Ramp): BuiltVolume {
  return model(34, 28, 32, (b) => {
    legs4(b, 34, 28, 6, "woodDark", 3, 4);
    box(b, 3, 4, 6, 30, 24, 12, r.front);
    box(b, 7, 8, 12, 26, 23, 15, r.hi);
    // Rolled side arms
    box(b, 2, 5, 12, 7, 24, 19, r.main);
    box(b, 26, 5, 12, 31, 24, 19, r.main);
    box(b, 2, 5, 19, 6, 23, 20, r.hi);
    box(b, 27, 5, 19, 31, 23, 20, r.hi);
    // High back + winged cheeks
    box(b, 4, 1, 12, 29, 7, 30, r.main);
    box(b, 5, 1, 30, 28, 6, 31, r.hi);
    box(b, 3, 4, 19, 7, 11, 29, r.dark);
    box(b, 26, 4, 19, 30, 11, 29, r.dark);
  });
}

function buildBenchWood(r: Ramp): BuiltVolume {
  return model(48, 20, 16, (b) => {
    legs4(b, 48, 20, 9, "woodDark", 4, 3);
    box(b, 3, 8, 7, 44, 11, 9, "woodDark");
    // Slatted oak bench top
    box(b, 1, 1, 10, 46, 18, 12, "wood");
    box(b, 2, 2, 12, 45, 17, 12, "woodHi");
    // Upholstered seat pad
    box(b, 5, 3, 13, 42, 16, 14, r.main);
    box(b, 6, 4, 15, 41, 15, 15, r.hi);
  });
}

function buildFloorCushion(r: Ramp): BuiltVolume {
  return model(24, 24, 8, (b) => {
    box(b, 2, 2, 0, 21, 21, 2, r.dark);
    box(b, 1, 1, 2, 22, 22, 5, r.main);
    box(b, 3, 3, 6, 20, 20, 7, r.hi);
    // Subtle center tuft button
    box(b, 11, 11, 6, 12, 12, 7, r.dark);
  });
}

function buildDirectorChair(r: Ramp): BuiltVolume {
  return model(28, 24, 26, (b) => {
    // Folding X-frame legs
    box(b, 3, 3, 0, 5, 5, 18, "woodDark");
    box(b, 3, 18, 0, 5, 20, 18, "woodDark");
    box(b, 22, 3, 0, 24, 5, 18, "woodDark");
    box(b, 22, 18, 0, 24, 20, 18, "woodDark");
    box(b, 3, 8, 5, 5, 15, 8, "wood");
    box(b, 22, 8, 5, 24, 15, 8, "wood");
    // Wood armrests
    box(b, 2, 3, 18, 6, 21, 19, "woodHi");
    box(b, 21, 3, 18, 25, 21, 19, "woodHi");
    // Canvas seat & sling backrest
    box(b, 5, 5, 12, 22, 20, 13, r.main);
    box(b, 6, 6, 13, 21, 19, 13, r.hi);
    box(b, 3, 2, 17, 5, 4, 25, "woodDark");
    box(b, 22, 2, 17, 24, 4, 25, "woodDark");
    box(b, 5, 2, 20, 22, 4, 24, r.main);
    box(b, 6, 3, 24, 21, 4, 24, r.hi);
  });
}

function buildClubChair(r: Ramp): BuiltVolume {
  return model(36, 30, 24, (b) => {
    legs4(b, 36, 30, 3, "brassDark", 3, 3);
    box(b, 1, 2, 3, 34, 27, 10, r.front);
    box(b, 7, 8, 10, 28, 26, 13, r.hi);
    // Boxy wide arms
    box(b, 1, 2, 10, 7, 27, 19, r.main);
    box(b, 28, 2, 10, 34, 27, 19, r.main);
    box(b, 2, 3, 19, 6, 26, 19, r.hi);
    box(b, 29, 3, 19, 33, 26, 19, r.hi);
    // Deep boxy back
    box(b, 1, 1, 10, 34, 8, 22, r.main);
    box(b, 2, 2, 22, 33, 7, 23, r.hi);
  });
}

// Additive tabletop models.

function buildDeskLamp(): BuiltVolume {
  return model(14, 12, 18, (b) => {
    box(b, 3, 3, 0, 10, 9, 1, "brassDark");
    box(b, 4, 4, 1, 9, 8, 2, "brass");
    box(b, 6, 3, 2, 7, 4, 13, "brass");
    box(b, 6, 4, 12, 7, 7, 14, "brassHi");
    box(b, 3, 5, 13, 11, 10, 16, "sage");
    box(b, 4, 6, 16, 10, 9, 17, "sageHi");
    box(b, 5, 6, 12, 9, 9, 13, "glow");
  });
}

function buildHeadphones(): BuiltVolume {
  return model(12, 10, 14, (b) => {
    box(b, 3, 2, 0, 8, 7, 1, "woodDark");
    box(b, 5, 4, 1, 6, 5, 11, "wood");
    // Headband arch
    box(b, 2, 3, 11, 9, 6, 13, "inkDark");
    box(b, 3, 4, 13, 8, 5, 13, "metal");
    // Ear cups
    box(b, 1, 2, 5, 3, 7, 10, "ink");
    box(b, 8, 2, 5, 10, 7, 10, "ink");
    box(b, 1, 3, 6, 1, 6, 9, "brass");
    box(b, 10, 3, 6, 10, 6, 9, "brass");
  });
}

function buildSpeaker(): BuiltVolume {
  return model(10, 10, 13, (b) => {
    box(b, 1, 1, 0, 8, 8, 12, "inkDark");
    box(b, 2, 2, 1, 7, 8, 11, "woodFront");
    box(b, 2, 8, 2, 7, 9, 6, "ink");
    box(b, 3, 9, 3, 6, 9, 5, "amber");
    box(b, 3, 8, 8, 6, 9, 10, "metal");
  });
}

function buildMicArm(): BuiltVolume {
  return model(12, 10, 16, (b) => {
    box(b, 3, 2, 0, 8, 7, 1, "inkDark");
    box(b, 5, 3, 1, 6, 5, 10, "metalDark");
    box(b, 5, 4, 9, 7, 6, 10, "metal");
    box(b, 4, 4, 10, 7, 7, 14, "ink");
    box(b, 4, 4, 13, 7, 7, 15, "metalHi");
    box(b, 5, 7, 12, 6, 7, 12, "red");
  });
}

function buildSucculentMini(): BuiltVolume {
  return model(8, 8, 10, (b) => {
    box(b, 2, 2, 0, 5, 5, 3, "pot");
    box(b, 1, 1, 3, 6, 6, 4, "potHi");
    box(b, 2, 2, 4, 5, 5, 4, "coffeeDark");
    box(b, 1, 2, 5, 6, 5, 6, "mint");
    box(b, 2, 1, 5, 5, 6, 7, "sage");
    box(b, 3, 3, 7, 4, 4, 9, "mintHi");
  });
}

function buildTeaPot(): BuiltVolume {
  return model(12, 10, 10, (b) => {
    box(b, 3, 2, 0, 8, 7, 1, "coralDark");
    box(b, 2, 1, 1, 9, 8, 6, "coral");
    box(b, 3, 2, 7, 8, 7, 7, "coralHi");
    box(b, 5, 4, 8, 6, 5, 9, "milk");
    // Spout & handle
    box(b, 0, 4, 3, 1, 5, 6, "coralHi");
    box(b, 10, 3, 2, 11, 6, 6, "coralDark");
  });
}

function buildCandle(): BuiltVolume {
  return model(8, 8, 8, (b) => {
    box(b, 2, 2, 0, 5, 5, 4, "glassA");
    box(b, 2, 2, 4, 5, 5, 4, "milk");
    box(b, 3, 3, 5, 4, 4, 6, "glow");
    box(b, 3, 3, 7, 4, 4, 7, "amberHi");
  });
}

function buildGlobe(): BuiltVolume {
  return model(12, 12, 16, (b) => {
    box(b, 3, 3, 0, 8, 8, 1, "woodDark");
    box(b, 5, 5, 1, 6, 6, 4, "brass");
    box(b, 2, 5, 4, 9, 6, 13, "brassDark");
    // Ocean sphere with land patches
    box(b, 3, 3, 5, 8, 8, 12, "blue");
    box(b, 2, 4, 6, 9, 7, 11, "blue");
    box(b, 4, 7, 7, 6, 8, 10, "sage");
    box(b, 6, 3, 8, 8, 4, 11, "sageHi");
    box(b, 5, 5, 13, 6, 6, 14, "brassHi");
  });
}

function buildAlarmClock(): BuiltVolume {
  return model(10, 8, 9, (b) => {
    box(b, 2, 2, 0, 2, 5, 1, "brassDark");
    box(b, 7, 2, 0, 7, 5, 1, "brassDark");
    box(b, 1, 1, 1, 8, 6, 6, "coral");
    box(b, 2, 6, 2, 7, 7, 5, "milk");
    box(b, 4, 7, 3, 5, 7, 4, "ink");
    // Twin bells
    box(b, 1, 2, 7, 3, 5, 8, "brassHi");
    box(b, 6, 2, 7, 8, 5, 8, "brassHi");
  });
}

function buildCalendar(): BuiltVolume {
  return model(12, 8, 10, (b) => {
    box(b, 1, 1, 0, 10, 6, 1, "woodDark");
    box(b, 1, 2, 1, 10, 5, 8, "paper");
    box(b, 1, 2, 7, 10, 6, 9, "coral");
    box(b, 3, 5, 3, 4, 5, 4, "inkDark");
    box(b, 6, 5, 3, 8, 5, 4, "sage");
    box(b, 3, 5, 5, 8, 5, 5, "paperShade");
  });
}

// Additive furniture models.

function buildMiniFridge(): BuiltVolume {
  return model(24, 20, 28, (b) => {
    box(b, 2, 2, 0, 21, 17, 1, "inkDark");
    box(b, 1, 1, 2, 22, 18, 25, "mint");
    box(b, 2, 2, 26, 21, 17, 27, "mintHi");
    // Door seam + chrome handle
    box(b, 2, 18, 17, 21, 18, 17, "mintDark");
    box(b, 17, 18, 9, 19, 19, 14, "metalHi");
    box(b, 17, 18, 20, 19, 19, 23, "metalHi");
  });
}

function buildCoatRack(): BuiltVolume {
  return model(16, 16, 42, (b) => {
    box(b, 7, 7, 2, 8, 8, 40, "wood");
    box(b, 6, 6, 40, 9, 9, 41, "woodHi");
    // Tripod base
    box(b, 2, 7, 0, 13, 8, 2, "woodDark");
    box(b, 7, 2, 0, 8, 13, 2, "woodDark");
    // Pegs + draped scarf/tote accent
    box(b, 3, 7, 34, 12, 8, 35, "brass");
    box(b, 7, 3, 36, 8, 12, 37, "brass");
    box(b, 2, 6, 24, 5, 9, 34, "coral");
    box(b, 10, 6, 26, 13, 9, 35, "blue");
  });
}

function buildFloorMirror(): BuiltVolume {
  return model(22, 14, 44, (b) => {
    // Rear lean stand
    box(b, 4, 2, 0, 17, 4, 2, "woodDark");
    box(b, 10, 3, 2, 11, 6, 18, "woodFront");
    // Tall brass frame + reflective glass pane
    box(b, 1, 7, 0, 20, 11, 42, "brass");
    box(b, 2, 7, 42, 19, 11, 43, "brassHi");
    box(b, 3, 10, 3, 18, 12, 40, "glassA");
    box(b, 4, 11, 24, 9, 12, 37, "glassHi");
    box(b, 12, 11, 8, 16, 12, 18, "glassB");
  });
}

function buildRecordPlayer(): BuiltVolume {
  return model(30, 18, 24, (b) => {
    legs4(b, 30, 18, 8, "woodDark", 3, 2);
    box(b, 1, 2, 8, 28, 16, 19, "wood");
    box(b, 2, 2, 19, 27, 16, 19, "woodHi");
    // Record cubby slots on front
    box(b, 3, 16, 10, 13, 17, 17, "inkDark");
    box(b, 5, 16, 10, 6, 17, 16, "coral");
    box(b, 8, 16, 10, 9, 17, 16, "amber");
    box(b, 16, 16, 10, 26, 17, 17, "inkDark");
    box(b, 18, 16, 10, 19, 17, 16, "blue");
    // Turntable deck + vinyl platter
    box(b, 5, 4, 20, 24, 14, 21, "paperShade");
    box(b, 7, 5, 22, 17, 13, 22, "inkDark");
    box(b, 11, 8, 23, 13, 10, 23, "coralHi");
    box(b, 20, 6, 22, 22, 12, 22, "metalHi");
  });
}

function buildAirPurifier(): BuiltVolume {
  return model(16, 16, 28, (b) => {
    box(b, 3, 3, 0, 12, 12, 1, "metalDark");
    box(b, 2, 2, 2, 13, 13, 25, "milk");
    box(b, 3, 3, 26, 12, 12, 27, "paperShade");
    // Front intake grill + power ring
    box(b, 4, 13, 5, 11, 14, 15, "inkDark");
    box(b, 5, 14, 22, 10, 14, 23, "screenGlow");
  });
}

function buildGuitarStand(): BuiltVolume {
  return model(18, 14, 32, (b) => {
    // A-frame stand
    box(b, 3, 2, 0, 14, 11, 1, "inkDark");
    box(b, 4, 3, 1, 5, 6, 12, "metalDark");
    box(b, 12, 3, 1, 13, 6, 12, "metalDark");
    // Acoustic guitar body
    box(b, 3, 6, 3, 14, 10, 11, "wood");
    box(b, 4, 6, 12, 13, 10, 17, "amber");
    box(b, 7, 10, 10, 10, 11, 13, "inkDark");
    // Neck + headstock
    box(b, 8, 7, 18, 9, 9, 28, "woodDark");
    box(b, 7, 6, 29, 10, 9, 31, "woodFront");
  });
}

function buildCatTree(): BuiltVolume {
  return model(26, 22, 40, (b) => {
    box(b, 1, 1, 0, 24, 20, 2, "sand");
    // Cozy hideout cube
    box(b, 2, 3, 3, 14, 14, 13, "sandFront");
    box(b, 5, 14, 5, 11, 15, 11, "inkDark");
    // Sisal scratching post
    box(b, 18, 8, 3, 21, 11, 24, "amberFront");
    // Mid perch
    box(b, 2, 4, 14, 15, 16, 15, "sandHi");
    box(b, 14, 6, 24, 24, 15, 26, "sandHi");
    // Tall post + crown perch
    box(b, 7, 7, 16, 10, 10, 35, "amber");
    box(b, 3, 4, 36, 16, 16, 39, "sand");
    box(b, 4, 5, 39, 15, 15, 39, "coralHi");
  });
}

function buildRoundTable(): BuiltVolume {
  return model(36, 36, 16, (b) => {
    legs4(b, 36, 36, 12, "woodDark", 4, 7);
    box(b, 6, 2, 13, 29, 33, 14, "wood");
    box(b, 2, 6, 13, 33, 29, 14, "wood");
    box(b, 4, 4, 13, 31, 31, 14, "wood");
    box(b, 6, 2, 15, 29, 33, 15, "woodHi");
    box(b, 2, 6, 15, 33, 29, 15, "woodHi");
  });
}

function buildStorageCube(): BuiltVolume {
  return model(32, 16, 24, (b) => {
    box(b, 0, 0, 0, 31, 14, 22, "woodFront");
    box(b, 0, 0, 22, 31, 15, 23, "woodHi");
    // 2×2 cubby bays + woven baskets
    for (const [x0, x1] of [
      [2, 14],
      [17, 29],
    ]) {
      box(b, x0, 13, 2, x1, 15, 10, "sand");
      box(b, x0 + 4, 15, 6, x1 - 4, 15, 7, "woodDark");
      box(b, x0, 13, 13, x1, 15, 20, x0 === 2 ? "mint" : "coral");
      box(b, x0 + 4, 15, 16, x1 - 4, 15, 17, "ink");
    }
  });
}

function buildDraftingDesk(): BuiltVolume {
  return model(44, 24, 26, (b) => {
    legs4(b, 44, 24, 19, "metalDark", 3, 2);
    box(b, 3, 18, 6, 40, 20, 7, "metal");
    // Slanted drawing surface + pencil ledge
    box(b, 1, 1, 20, 42, 22, 22, "wood");
    box(b, 1, 1, 23, 42, 14, 24, "woodHi");
    box(b, 1, 2, 25, 42, 6, 25, "paper");
    box(b, 2, 21, 23, 41, 22, 24, "brass");
  });
}

// Volume caches.

const groundCache = new Map<string, BuiltVolume>();
const tabletopCache = new Map<string, BuiltVolume>();

function cached(
  cache: Map<string, BuiltVolume>,
  key: string,
  make: () => BuiltVolume
): BuiltVolume {
  const existing = cache.get(key);
  if (existing) return existing;
  const built = make();
  cache.set(key, built);
  return built;
}

const SEATING_BUILDERS: Record<string, (r: Ramp) => BuiltVolume> = {
  beanbag: buildBeanbag,
  pouf: buildPouf,
  swivel_chair: buildSwivelChair,
  lounge_chair: buildLoungeChair,
  rocking_chair: buildRockingChair,
  wingback_chair: buildWingbackChair,
  bench_wood: buildBenchWood,
  floor_cushion: buildFloorCushion,
  director_chair: buildDirectorChair,
  club_chair: buildClubChair,
};

const FURNITURE_BUILDERS: Record<string, () => BuiltVolume> = {
  mini_fridge: buildMiniFridge,
  coat_rack: buildCoatRack,
  floor_mirror: buildFloorMirror,
  record_player: buildRecordPlayer,
  air_purifier: buildAirPurifier,
  guitar_stand: buildGuitarStand,
  cat_tree: buildCatTree,
  round_table: buildRoundTable,
  storage_cube: buildStorageCube,
  drafting_desk: buildDraftingDesk,
};

const DESK_BUILDERS: Record<string, () => BuiltVolume> = {
  desk_lamp: buildDeskLamp,
  headphones: buildHeadphones,
  speaker: buildSpeaker,
  mic_arm: buildMicArm,
  succulent_mini: buildSucculentMini,
  tea_pot: buildTeaPot,
  candle: buildCandle,
  globe: buildGlobe,
  alarm_clock: buildAlarmClock,
  calendar: buildCalendar,
};

export function resolvePodExtraGroundVolume(
  object: string,
  variant: string | undefined,
  accent: string | undefined
): BuiltVolume | null {
  if (object === "desk" && accent && (accent in ACCENT_RAMPS || accent in POD_EXTRA_ACCENT_RAMPS)) {
    const ramp = resolvePodAccentRamp(accent);
    return cached(groundCache, `desk:${accent}`, () => buildDeskVolume(72, 28, 22, false, ramp));
  }
  if (accent && accent in POD_EXTRA_ACCENT_RAMPS) {
    const ramp = POD_EXTRA_ACCENT_RAMPS[accent]!;
    if (object === "chair") return cached(groundCache, `chair:${accent}`, () => buildChair(ramp));
    if (object === "armchair") {
      return cached(groundCache, `armchair:${accent}`, () => buildArmchair(40, 30, ramp));
    }
    if (object === "sofa") {
      return cached(groundCache, `sofa:${accent}`, () => buildSofaVolume(92, 32, ramp));
    }
  }
  if (object in SEATING_BUILDERS) {
    const key = accent ?? "sage";
    const ramp = resolvePodAccentRamp(key);
    return cached(groundCache, `${object}:${key}`, () => SEATING_BUILDERS[object]!(ramp));
  }
  if (object in FURNITURE_BUILDERS) {
    return cached(groundCache, object, FURNITURE_BUILDERS[object]!);
  }
  if ((object === "plant_small" || object === "plant_large") && variant) {
    const [species, glaze] = variant.split(":");
    if (species && glaze && (POD_EXTRA_PLANT_SPECIES as readonly string[]).includes(species)) {
      const large = object === "plant_large";
      return cached(groundCache, `${object}:${variant}`, () =>
        buildExtraPlant(species as PodExtraPlantSpecies, glaze as PotGlaze, large)
      );
    }
  }
  return resolveExpandedGroundVolume(object);
}

export function resolvePodExtraTabletopVolume(object: string): BuiltVolume | null {
  if (object in DESK_BUILDERS) {
    return cached(tabletopCache, object, DESK_BUILDERS[object]!);
  }
  return resolveExpandedTabletopVolume(object);
}
