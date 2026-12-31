// Additive seasonal & cozy pod-decoration voxel models (Christmas, Halloween,
// Chinese New Year, Cozy). Kept separate from `kit.ts` so base map hashes
// remain byte-identical. Every voxel uses `STACK_PALETTE` tokens only.

import type { BuiltVolume } from "./vendor/ply2d";
import { box, model } from "./volumes";

const groundCache = new Map<string, BuiltVolume>();
const tabletopCache = new Map<string, BuiltVolume>();

function cached(
  cache: Map<string, BuiltVolume>,
  key: string,
  make: () => BuiltVolume
): BuiltVolume {
  const hit = cache.get(key);
  if (hit) return hit;
  const built = make();
  cache.set(key, built);
  return built;
}

/* ----------------------------- Christmas --------------------------------- */

function buildChristmasTree(variant: string | undefined): BuiltVolume {
  const snowy = variant === "snowy";
  const gold = variant === "gold";
  const leaf = gold ? "brassDark" : "sageDark";
  const leafMid = gold ? "amberFront" : "sageFront";
  const leafTop = snowy ? "milk" : gold ? "brass" : "sage";
  const leafHi = snowy ? "paper" : gold ? "brassHi" : "sageHi";
  const ornamentA = gold ? "milk" : "red";
  const ornamentB = snowy ? "blueHi" : "brassHi";
  return model(30, 26, 48, (b) => {
    // Wood stand & trunk
    box(b, 11, 9, 0, 18, 16, 2, "woodDark");
    box(b, 13, 11, 2, 16, 14, 9, "woodFront");
    // Lower skirt
    box(b, 2, 2, 7, 27, 23, 13, leaf);
    box(b, 3, 3, 13, 26, 22, 16, leafMid);
    box(b, 4, 4, 16, 25, 21, 17, leafTop);
    // Mid tier
    box(b, 5, 4, 18, 24, 21, 24, leafMid);
    box(b, 6, 5, 24, 23, 20, 27, leafTop);
    // Upper tier
    box(b, 8, 7, 28, 21, 18, 34, leafMid);
    box(b, 9, 8, 34, 20, 17, 36, leafTop);
    // Crown & star topper
    box(b, 11, 10, 37, 18, 15, 41, leafHi);
    box(b, 13, 11, 42, 16, 14, 44, "brass");
    box(b, 14, 12, 44, 15, 13, 47, "brassHi");
    // Ornaments & warm lights
    box(b, 5, 22, 10, 7, 23, 12, ornamentA);
    box(b, 21, 22, 11, 23, 23, 13, ornamentB);
    box(b, 13, 23, 12, 15, 23, 14, "glow");
    box(b, 8, 21, 20, 10, 21, 22, ornamentB);
    box(b, 18, 21, 22, 20, 21, 24, ornamentA);
    box(b, 11, 18, 30, 13, 18, 32, ornamentA);
    box(b, 16, 18, 32, 18, 18, 33, "glow");
    // Wrapped mini parcel at base
    box(b, 3, 15, 0, 9, 21, 5, "red");
    box(b, 5, 15, 0, 6, 21, 5, "brassHi");
    box(b, 3, 17, 5, 9, 18, 5, "brassHi");
  });
}

function buildGiftStack(variant: string | undefined): BuiltVolume {
  const mint = variant === "mint_cream";
  const mixed = variant === "mixed";
  const c1 = mint ? "mint" : "red";
  const r1 = mint ? "milk" : "brassHi";
  const c2 = mint ? "paper" : mixed ? "sage" : "coral";
  const r2 = mint ? "brass" : mixed ? "brassHi" : "milk";
  const c3 = mixed ? "blue" : mint ? "sage" : "amber";
  return model(22, 18, 20, (b) => {
    // Large base box
    box(b, 1, 2, 0, 14, 15, 9, c1);
    box(b, 7, 2, 0, 8, 15, 9, r1);
    box(b, 1, 8, 0, 14, 9, 9, r1);
    // Side box
    box(b, 14, 6, 0, 21, 16, 7, c3);
    box(b, 17, 6, 0, 18, 16, 7, "milk");
    box(b, 14, 10, 7, 21, 11, 7, "milk");
    // Stacked top box & bow
    box(b, 4, 4, 10, 13, 13, 16, c2);
    box(b, 8, 4, 10, 9, 13, 16, r2);
    box(b, 4, 8, 10, 13, 9, 16, r2);
    box(b, 6, 7, 17, 11, 10, 19, r2);
  });
}

function buildSnowmanPlush(): BuiltVolume {
  return model(20, 18, 32, (b) => {
    // Base snowball
    box(b, 3, 2, 0, 16, 15, 10, "milk");
    box(b, 4, 3, 10, 15, 14, 12, "paper");
    // Coal buttons
    box(b, 9, 15, 5, 10, 15, 6, "inkDark");
    box(b, 9, 15, 8, 10, 15, 9, "inkDark");
    // Mid torso
    box(b, 5, 4, 12, 14, 13, 19, "milk");
    // Stick arms
    box(b, 0, 8, 16, 4, 9, 17, "woodDark");
    box(b, 15, 8, 16, 19, 9, 17, "woodDark");
    // Red scarf
    box(b, 5, 4, 19, 14, 13, 21, "red");
    box(b, 12, 13, 14, 14, 15, 20, "coral");
    // Head & carrot nose
    box(b, 6, 5, 22, 13, 12, 27, "milk");
    box(b, 7, 12, 25, 8, 12, 26, "inkDark");
    box(b, 11, 12, 25, 12, 12, 26, "inkDark");
    box(b, 9, 12, 23, 10, 15, 24, "coral");
    // Top hat with red band
    box(b, 4, 3, 28, 15, 14, 28, "inkDark");
    box(b, 6, 5, 29, 13, 12, 30, "inkDark");
    box(b, 6, 5, 29, 13, 12, 29, "red");
    box(b, 6, 5, 31, 13, 12, 31, "ink");
  });
}

function buildFireplaceFaux(): BuiltVolume {
  return model(44, 18, 28, (b) => {
    // Raised hearth base
    box(b, 0, 0, 0, 43, 17, 2, "wallShade");
    box(b, 1, 1, 2, 42, 16, 2, "paperShade");
    // Brick pillars & back
    box(b, 2, 1, 3, 41, 13, 23, "wallFace");
    box(b, 2, 2, 3, 11, 14, 23, "coralFront");
    box(b, 32, 2, 3, 41, 14, 23, "coralFront");
    box(b, 12, 13, 17, 31, 14, 23, "coralFront");
    // Firebox & warm flames
    box(b, 12, 2, 3, 31, 12, 16, "inkDark");
    box(b, 15, 5, 3, 28, 8, 5, "woodDark");
    box(b, 17, 6, 6, 26, 9, 9, "coral");
    box(b, 19, 7, 9, 24, 9, 12, "amber");
    box(b, 20, 7, 11, 22, 8, 14, "glow");
    // Wood mantle top (supports tabletop items)
    box(b, 0, 0, 24, 43, 16, 26, "wood");
    box(b, 0, 0, 27, 43, 16, 27, "woodHi");
    // Hanging pine trim + mini stockings
    box(b, 4, 15, 22, 39, 16, 23, "sageDark");
    box(b, 8, 15, 16, 11, 16, 21, "red");
    box(b, 20, 15, 17, 23, 16, 21, "sage");
    box(b, 32, 15, 16, 35, 16, 21, "red");
  });
}

function buildNutcracker(): BuiltVolume {
  return model(14, 14, 34, (b) => {
    box(b, 1, 1, 0, 12, 12, 2, "brass");
    // Boots
    box(b, 3, 5, 3, 5, 9, 9, "inkDark");
    box(b, 8, 5, 3, 10, 9, 9, "inkDark");
    // Trousers & red coat
    box(b, 3, 5, 10, 10, 9, 14, "paper");
    box(b, 2, 4, 15, 11, 10, 22, "red");
    box(b, 5, 10, 16, 8, 10, 21, "brassHi");
    box(b, 2, 4, 16, 11, 10, 17, "inkDark");
    // Face & white beard
    box(b, 3, 4, 23, 10, 10, 27, "paper");
    box(b, 4, 10, 23, 9, 11, 25, "milk");
    box(b, 5, 10, 26, 5, 10, 26, "inkDark");
    box(b, 8, 10, 26, 8, 10, 26, "inkDark");
    // Tall shako hat
    box(b, 2, 3, 28, 11, 11, 32, "inkDark");
    box(b, 4, 11, 29, 9, 11, 31, "brassHi");
    box(b, 3, 4, 33, 10, 10, 33, "brass");
  });
}

function buildSnowGlobe(): BuiltVolume {
  return model(10, 10, 12, (b) => {
    box(b, 1, 1, 0, 8, 8, 2, "woodDark");
    box(b, 2, 2, 2, 7, 7, 3, "brass");
    box(b, 2, 2, 4, 7, 7, 9, "glassA");
    box(b, 3, 3, 10, 6, 6, 11, "glassHi");
    box(b, 4, 4, 4, 5, 5, 7, "sageDark");
    box(b, 2, 7, 5, 2, 7, 5, "milk");
    box(b, 6, 7, 8, 6, 7, 8, "milk");
  });
}

function buildGingerbreadHouse(): BuiltVolume {
  return model(12, 10, 11, (b) => {
    box(b, 0, 0, 0, 11, 9, 0, "milk");
    box(b, 1, 1, 1, 10, 8, 5, "woodFront");
    box(b, 4, 8, 1, 7, 8, 4, "woodDark");
    box(b, 2, 8, 3, 3, 8, 4, "glow");
    box(b, 8, 8, 3, 9, 8, 4, "glow");
    // Frosted roof & gumdrops
    box(b, 0, 1, 6, 11, 8, 7, "milk");
    box(b, 2, 2, 8, 9, 7, 9, "wood");
    box(b, 3, 3, 10, 8, 6, 10, "milk");
    box(b, 2, 7, 8, 3, 7, 8, "red");
    box(b, 8, 7, 8, 9, 7, 8, "sage");
  });
}

function buildHotCocoaMug(): BuiltVolume {
  return model(8, 8, 8, (b) => {
    box(b, 1, 1, 0, 5, 5, 6, "red");
    box(b, 2, 2, 6, 4, 4, 6, "coffeeDark");
    box(b, 2, 2, 7, 3, 3, 7, "milk");
    box(b, 4, 4, 7, 4, 4, 7, "milk");
    box(b, 6, 2, 2, 7, 4, 4, "milk");
  });
}

function buildMiniChristmasTree(): BuiltVolume {
  return model(10, 10, 14, (b) => {
    box(b, 2, 2, 0, 7, 7, 3, "pot");
    box(b, 3, 3, 3, 6, 6, 3, "potDark");
    box(b, 1, 1, 4, 8, 8, 6, "sageDark");
    box(b, 2, 2, 7, 7, 7, 9, "sageFront");
    box(b, 3, 3, 10, 6, 6, 11, "sageHi");
    box(b, 4, 4, 12, 5, 5, 13, "brassHi");
    box(b, 2, 8, 5, 2, 8, 5, "red");
    box(b, 6, 7, 8, 6, 7, 8, "glow");
  });
}

/* ----------------------------- Halloween --------------------------------- */

function buildJackOLanternFloor(variant: string | undefined): BuiltVolume {
  const spooky = variant === "spooky";
  const stacked = variant === "stack";
  const body = spooky ? "coralFront" : "coral";
  const hi = spooky ? "amber" : "coralHi";
  const eye = spooky ? "screenGlow" : "glow";
  return model(24, 20, stacked ? 30 : 20, (b) => {
    // Primary large pumpkin
    box(b, 2, 3, 0, 16, 16, 11, body);
    box(b, 3, 4, 12, 15, 15, 13, hi);
    box(b, 8, 8, 14, 10, 11, 16, "sageDark");
    box(b, 5, 16, 7, 7, 16, 9, eye);
    box(b, 11, 16, 7, 13, 16, 9, eye);
    box(b, 6, 16, 3, 12, 16, 4, eye);
    if (stacked) {
      box(b, 5, 5, 15, 15, 14, 23, "amberFront");
      box(b, 6, 6, 24, 14, 13, 25, "amber");
      box(b, 9, 8, 26, 11, 10, 29, "sageDark");
      box(b, 7, 14, 19, 8, 14, 21, "glow");
      box(b, 12, 14, 19, 13, 14, 21, "glow");
    } else {
      // Side mini pumpkin
      box(b, 15, 10, 0, 22, 17, 7, "amberFront");
      box(b, 18, 13, 8, 19, 14, 10, "sageDark");
      box(b, 17, 17, 4, 18, 17, 5, eye);
      box(b, 20, 17, 4, 21, 17, 5, eye);
    }
  });
}

function buildCauldron(variant: string | undefined): BuiltVolume {
  const brew = variant === "amber" ? "amber" : "sage";
  const brewHi = variant === "amber" ? "glow" : "mintHi";
  return model(22, 20, 20, (b) => {
    // Tripod feet
    box(b, 3, 4, 0, 5, 6, 3, "inkDark");
    box(b, 16, 4, 0, 18, 6, 3, "inkDark");
    box(b, 9, 14, 0, 12, 16, 3, "inkDark");
    // Rounded iron bowl
    box(b, 2, 2, 3, 19, 17, 12, "inkDark");
    box(b, 1, 4, 5, 20, 15, 10, "ink");
    box(b, 3, 3, 13, 18, 16, 15, "ink");
    // Rim & glowing potion
    box(b, 4, 4, 14, 17, 15, 15, brew);
    box(b, 7, 7, 16, 10, 10, 17, brewHi);
    box(b, 13, 10, 16, 15, 12, 19, brewHi);
  });
}

function buildGhostLamp(): BuiltVolume {
  return model(18, 16, 30, (b) => {
    // Base & glow column
    box(b, 4, 3, 0, 13, 12, 2, "inkDark");
    // Draped sheet ghost body
    box(b, 2, 2, 3, 15, 13, 9, "paperShade");
    box(b, 3, 3, 9, 14, 12, 22, "milk");
    box(b, 4, 4, 23, 13, 11, 27, "milk");
    box(b, 6, 5, 28, 11, 10, 29, "glow");
    // Scalloped bottom hem
    box(b, 1, 4, 3, 3, 11, 6, "milk");
    box(b, 14, 4, 3, 16, 11, 6, "milk");
    // Expressive eyes & mouth
    box(b, 5, 12, 20, 6, 12, 22, "inkDark");
    box(b, 11, 12, 20, 12, 12, 22, "inkDark");
    box(b, 8, 12, 16, 9, 12, 18, "inkDark");
  });
}

function buildScarecrowStand(): BuiltVolume {
  return model(22, 18, 38, (b) => {
    box(b, 6, 5, 0, 15, 12, 1, "woodDark");
    box(b, 9, 7, 2, 12, 10, 28, "woodFront");
    // Crossbar & plaid tunic
    box(b, 1, 7, 20, 20, 10, 22, "wood");
    box(b, 5, 5, 11, 16, 12, 23, "coralFront");
    box(b, 1, 6, 18, 4, 11, 21, "amber");
    box(b, 17, 6, 18, 20, 11, 21, "amber");
    // Burlap head
    box(b, 7, 5, 24, 14, 12, 30, "sand");
    box(b, 8, 12, 27, 9, 12, 28, "inkDark");
    box(b, 12, 12, 27, 13, 12, 28, "inkDark");
    // Pointed wide hat
    box(b, 3, 2, 31, 18, 15, 32, "woodDark");
    box(b, 6, 5, 33, 15, 12, 35, "inkDark");
    box(b, 8, 7, 36, 13, 10, 37, "ink");
  });
}

function buildTombstoneProp(): BuiltVolume {
  return model(18, 12, 24, (b) => {
    box(b, 0, 0, 0, 17, 11, 2, "sageDark");
    box(b, 2, 3, 3, 15, 9, 18, "metal");
    box(b, 4, 3, 19, 13, 9, 22, "metal");
    box(b, 6, 4, 23, 11, 8, 23, "metalHi");
    // Engraved cross & moss tuft
    box(b, 8, 9, 8, 9, 9, 17, "inkDark");
    box(b, 5, 9, 13, 12, 9, 14, "inkDark");
    box(b, 2, 7, 3, 5, 10, 6, "sage");
  });
}

function buildMiniPumpkin(): BuiltVolume {
  return model(10, 10, 9, (b) => {
    box(b, 1, 1, 0, 8, 8, 6, "coral");
    box(b, 2, 2, 6, 7, 7, 7, "amber");
    box(b, 4, 4, 7, 5, 5, 8, "sageDark");
    box(b, 2, 8, 3, 3, 8, 4, "glow");
    box(b, 6, 8, 3, 7, 8, 4, "glow");
  });
}

function buildPotionBottle(variant: string | undefined): BuiltVolume {
  const fill = variant === "crimson" ? "red" : variant === "amber" ? "amber" : "mint";
  const hi = variant === "crimson" ? "coralHi" : variant === "amber" ? "glow" : "mintHi";
  return model(8, 8, 12, (b) => {
    box(b, 1, 1, 0, 6, 6, 4, fill);
    box(b, 2, 2, 5, 5, 5, 6, hi);
    box(b, 2, 2, 7, 5, 5, 9, "glassA");
    box(b, 3, 3, 10, 4, 4, 11, "woodFront");
  });
}

function buildSkullCandle(): BuiltVolume {
  return model(10, 10, 13, (b) => {
    box(b, 1, 1, 0, 8, 8, 1, "brassDark");
    box(b, 2, 2, 2, 7, 7, 7, "milk");
    box(b, 3, 7, 4, 4, 7, 5, "inkDark");
    box(b, 6, 7, 4, 7, 7, 5, "inkDark");
    // Wax candle + flame on top
    box(b, 4, 4, 8, 5, 5, 10, "paper");
    box(b, 4, 4, 11, 5, 5, 12, "glow");
  });
}

function buildCandyBowl(): BuiltVolume {
  return model(10, 10, 7, (b) => {
    box(b, 1, 1, 0, 8, 8, 3, "inkDark");
    box(b, 2, 2, 4, 7, 7, 4, "amber");
    box(b, 2, 2, 5, 3, 3, 6, "coral");
    box(b, 5, 2, 5, 6, 4, 6, "mint");
    box(b, 3, 5, 5, 6, 7, 6, "glow");
  });
}

/* ------------------------- Chinese New Year ------------------------------ */

function buildMandarinTree(): BuiltVolume {
  return model(24, 20, 38, (b) => {
    // Red-and-gold ceramic pot
    box(b, 5, 4, 0, 18, 15, 9, "red");
    box(b, 4, 3, 8, 19, 16, 10, "brass");
    box(b, 6, 5, 10, 17, 14, 10, "woodDark");
    // Trunk
    box(b, 10, 8, 11, 13, 11, 18, "woodFront");
    // Lush round canopy
    box(b, 3, 2, 18, 20, 17, 29, "sageDark");
    box(b, 4, 3, 29, 19, 16, 33, "sage");
    box(b, 6, 5, 34, 17, 14, 37, "sageHi");
    // Bright kumquats & red fortune ribbons
    box(b, 4, 17, 21, 6, 17, 23, "amber");
    box(b, 15, 17, 24, 17, 17, 26, "coral");
    box(b, 9, 16, 30, 11, 16, 32, "amberHi");
    box(b, 14, 14, 34, 15, 15, 35, "amber");
    box(b, 7, 17, 25, 8, 17, 28, "red");
    box(b, 17, 16, 20, 18, 17, 23, "red");
  });
}

function buildBlossomTree(): BuiltVolume {
  return model(26, 22, 42, (b) => {
    box(b, 6, 5, 0, 19, 16, 8, "paperShade");
    box(b, 5, 4, 8, 20, 17, 10, "brass");
    // Sculpted branches
    box(b, 11, 9, 10, 14, 12, 23, "woodDark");
    box(b, 5, 9, 20, 12, 12, 24, "woodFront");
    box(b, 14, 8, 22, 21, 11, 26, "woodFront");
    // Blossom clouds
    box(b, 1, 5, 24, 10, 15, 32, "rose");
    box(b, 2, 6, 32, 9, 14, 34, "coralHi");
    box(b, 14, 4, 26, 24, 14, 34, "coralHi");
    box(b, 15, 5, 34, 23, 13, 36, "milk");
    box(b, 7, 6, 32, 17, 15, 39, "rose");
    box(b, 9, 8, 39, 15, 13, 41, "milk");
  });
}

function buildCnyFloorLantern(): BuiltVolume {
  return model(18, 16, 38, (b) => {
    // Lacquer stand base & post
    box(b, 3, 2, 0, 14, 13, 2, "woodDark");
    box(b, 7, 6, 2, 10, 9, 36, "woodDark");
    box(b, 7, 6, 35, 15, 9, 37, "brass");
    // Hanging red silk lantern
    box(b, 4, 4, 18, 15, 12, 30, "red");
    box(b, 6, 3, 19, 13, 13, 29, "coral");
    box(b, 6, 5, 31, 13, 11, 32, "brassHi");
    box(b, 6, 5, 16, 13, 11, 17, "brassHi");
    // Gold tassel & glow band
    box(b, 8, 13, 22, 11, 13, 26, "glow");
    box(b, 9, 7, 11, 10, 8, 15, "brass");
  });
}

function buildLionHeadStand(): BuiltVolume {
  return model(24, 20, 28, (b) => {
    // Stand plinth
    box(b, 4, 3, 0, 19, 16, 4, "woodDark");
    box(b, 5, 4, 4, 18, 15, 5, "brass");
    // Lion head mask
    box(b, 3, 3, 6, 20, 16, 21, "red");
    box(b, 2, 4, 14, 21, 15, 22, "milk");
    box(b, 9, 6, 22, 14, 12, 27, "brassHi");
    // Bright eyes & gold snout
    box(b, 5, 16, 15, 8, 17, 18, "milk");
    box(b, 15, 16, 15, 18, 17, 18, "milk");
    box(b, 6, 17, 16, 7, 17, 17, "inkDark");
    box(b, 16, 17, 16, 17, 17, 17, "inkDark");
    box(b, 7, 16, 9, 16, 18, 13, "brass");
    box(b, 9, 18, 7, 14, 19, 10, "milk");
  });
}

function buildFortuneScrollStand(): BuiltVolume {
  return model(38, 12, 34, (b) => {
    // 3-panel lacquered folding screen
    box(b, 1, 2, 0, 12, 7, 32, "woodDark");
    box(b, 13, 4, 0, 24, 9, 33, "woodDark");
    box(b, 25, 2, 0, 36, 7, 32, "woodDark");
    // Red & gold silk panels
    box(b, 3, 6, 3, 10, 7, 29, "red");
    box(b, 15, 8, 3, 22, 9, 30, "red");
    box(b, 27, 6, 3, 34, 7, 29, "red");
    box(b, 17, 9, 12, 20, 9, 21, "brassHi");
    box(b, 5, 7, 13, 8, 7, 19, "brass");
    box(b, 29, 7, 13, 32, 7, 19, "brass");
  });
}

function buildRedEnvelopeStack(): BuiltVolume {
  return model(10, 8, 6, (b) => {
    box(b, 1, 1, 0, 8, 6, 2, "red");
    box(b, 2, 2, 2, 8, 6, 4, "coralFront");
    box(b, 4, 3, 4, 6, 4, 5, "brassHi");
  });
}

function buildOrangeBowl(): BuiltVolume {
  return model(10, 10, 7, (b) => {
    box(b, 1, 1, 0, 8, 8, 3, "paper");
    box(b, 2, 2, 2, 7, 7, 2, "brass");
    box(b, 2, 2, 4, 4, 4, 6, "amber");
    box(b, 5, 2, 4, 7, 4, 6, "coral");
    box(b, 3, 5, 4, 6, 7, 6, "amberHi");
  });
}

function buildLuckyCat(): BuiltVolume {
  return model(10, 10, 12, (b) => {
    box(b, 1, 1, 0, 8, 8, 1, "red");
    box(b, 2, 2, 2, 7, 7, 8, "milk");
    box(b, 2, 2, 6, 7, 7, 6, "red");
    box(b, 4, 7, 5, 5, 7, 6, "brassHi");
    // Raised waving paw + ears
    box(b, 1, 4, 5, 2, 6, 10, "milk");
    box(b, 2, 3, 9, 3, 5, 11, "coral");
    box(b, 6, 3, 9, 7, 5, 11, "coral");
    box(b, 3, 7, 7, 3, 7, 8, "inkDark");
    box(b, 6, 7, 7, 6, 7, 8, "inkDark");
  });
}

function buildIncenseBurner(): BuiltVolume {
  return model(10, 8, 9, (b) => {
    box(b, 1, 1, 0, 8, 6, 1, "woodDark");
    box(b, 2, 1, 2, 7, 6, 5, "brass");
    box(b, 3, 2, 5, 6, 5, 5, "paperShade");
    box(b, 4, 3, 6, 5, 4, 8, "brassHi");
  });
}

/* -------------------------- Cozy & Wall ---------------------------------- */

function buildPaperLanternLamp(): BuiltVolume {
  return model(18, 16, 34, (b) => {
    box(b, 4, 3, 0, 13, 12, 2, "woodDark");
    box(b, 5, 4, 3, 12, 11, 26, "paper");
    box(b, 4, 4, 6, 13, 11, 22, "glow");
    // Bamboo ribs
    box(b, 4, 4, 10, 13, 11, 10, "paperShade");
    box(b, 4, 4, 16, 13, 11, 16, "paperShade");
    box(b, 6, 5, 27, 11, 10, 31, "paper");
    box(b, 7, 6, 32, 10, 9, 33, "wood");
  });
}

function buildTeaFloorTable(): BuiltVolume {
  return model(40, 24, 12, (b) => {
    box(b, 2, 2, 0, 6, 5, 8, "woodDark");
    box(b, 33, 2, 0, 37, 5, 8, "woodDark");
    box(b, 2, 18, 0, 6, 21, 8, "woodDark");
    box(b, 33, 18, 0, 37, 21, 8, "woodDark");
    box(b, 0, 0, 9, 39, 23, 10, "wood");
    box(b, 1, 1, 11, 38, 22, 11, "woodHi");
  });
}

function buildPlushieMascot(variant: string | undefined): BuiltVolume {
  const cat = variant === "cat";
  const body = cat ? "paper" : "wood";
  const belly = cat ? "milk" : "sandHi";
  const ear = cat ? "coralHi" : "woodDark";
  return model(16, 16, 20, (b) => {
    box(b, 3, 3, 0, 12, 12, 10, body);
    box(b, 5, 12, 2, 10, 12, 8, belly);
    // Head
    box(b, 4, 4, 11, 11, 11, 16, body);
    box(b, 3, 5, 17, 5, 7, 19, ear);
    box(b, 10, 5, 17, 12, 7, 19, ear);
    box(b, 5, 11, 13, 6, 11, 14, "inkDark");
    box(b, 9, 11, 13, 10, 11, 14, "inkDark");
    box(b, 7, 11, 12, 8, 12, 12, "coral");
  });
}

function buildCandleTrio(): BuiltVolume {
  return model(10, 8, 9, (b) => {
    box(b, 0, 1, 0, 9, 6, 0, "woodDark");
    box(b, 1, 2, 1, 3, 5, 6, "milk");
    box(b, 2, 3, 7, 2, 3, 8, "glow");
    box(b, 4, 2, 1, 6, 5, 4, "amberHi");
    box(b, 5, 3, 5, 5, 3, 6, "glow");
    box(b, 7, 2, 1, 8, 4, 3, "coralHi");
    box(b, 7, 3, 4, 7, 3, 5, "glow");
  });
}

function buildTerrariumJar(): BuiltVolume {
  return model(10, 10, 12, (b) => {
    box(b, 2, 2, 0, 7, 7, 2, "woodDark");
    box(b, 2, 2, 3, 7, 7, 5, "sage");
    box(b, 3, 3, 6, 6, 6, 7, "sageHi");
    box(b, 1, 1, 2, 8, 8, 9, "glassA");
    box(b, 2, 2, 10, 7, 7, 11, "woodFront");
  });
}

const SEASONAL_GROUND_BUILDERS: Record<string, (variant: string | undefined) => BuiltVolume> = {
  christmas_tree: buildChristmasTree,
  gift_stack: buildGiftStack,
  snowman_plush: () => buildSnowmanPlush(),
  fireplace_faux: () => buildFireplaceFaux(),
  nutcracker: () => buildNutcracker(),
  jack_o_lantern_floor: buildJackOLanternFloor,
  cauldron: buildCauldron,
  ghost_lamp: () => buildGhostLamp(),
  scarecrow_stand: () => buildScarecrowStand(),
  tombstone_prop: () => buildTombstoneProp(),
  mandarin_tree: () => buildMandarinTree(),
  blossom_tree: () => buildBlossomTree(),
  cny_floor_lantern: () => buildCnyFloorLantern(),
  lion_head_stand: () => buildLionHeadStand(),
  fortune_scroll_stand: () => buildFortuneScrollStand(),
  paper_lantern_lamp: () => buildPaperLanternLamp(),
  tea_floor_table: () => buildTeaFloorTable(),
  plushie_mascot: buildPlushieMascot,
};

const SEASONAL_TABLETOP_BUILDERS: Record<string, (variant: string | undefined) => BuiltVolume> = {
  snow_globe: () => buildSnowGlobe(),
  gingerbread_house: () => buildGingerbreadHouse(),
  hot_cocoa_mug: () => buildHotCocoaMug(),
  mini_christmas_tree: () => buildMiniChristmasTree(),
  mini_pumpkin: () => buildMiniPumpkin(),
  potion_bottle: buildPotionBottle,
  skull_candle: () => buildSkullCandle(),
  candy_bowl: () => buildCandyBowl(),
  red_envelope_stack: () => buildRedEnvelopeStack(),
  orange_bowl: () => buildOrangeBowl(),
  lucky_cat: () => buildLuckyCat(),
  incense_burner: () => buildIncenseBurner(),
  candle_trio: () => buildCandleTrio(),
  terrarium_jar: () => buildTerrariumJar(),
};

export function resolveSeasonalGroundVolume(
  object: string,
  variant: string | undefined
): BuiltVolume | null {
  const make = SEASONAL_GROUND_BUILDERS[object];
  if (!make) return null;
  const key = `${object}:${variant ?? ""}`;
  return cached(groundCache, key, () => make(variant));
}

export function resolveSeasonalTabletopVolume(
  object: string,
  variant: string | undefined
): BuiltVolume | null {
  const make = SEASONAL_TABLETOP_BUILDERS[object];
  if (!make) return null;
  const key = `${object}:${variant ?? ""}`;
  return cached(tabletopCache, key, () => make(variant));
}
