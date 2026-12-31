// Two Espresso Bar barista NPCs (one boy, one girl): pure, DOM/Phaser-free
// composition and timing helpers layered on top of the canonical Character
// compositor (`character_sheet.png`) so they share the exact proportions,
// hair/face craft, and hard-alpha union ink outline of player Characters.
//
// Each barista wears a matching café-sage apron with brass rivets/pocket and a
// crisp cream collar peek, stands behind `coffee_counter` facing south, runs a
// staggered gentle idle loop (subtle breathing bob + occasional natural blink),
// and plays a purely visual friendly wave/smile greeting when clicked (no audio).
// Under `prefers-reduced-motion`, idle holds frame 0 and clicking shows a
// static waving pose briefly.

import type { CharacterLook } from "../character/catalog";
import type { ActorFixture, LayoutFixtures } from "./layoutFixtures";
import { packColor, packToken, type Rgb, type StackToken } from "./palette";
import { createPixelBuffer, type PixelBuffer } from "./raster";
import type { CharacterCompositor } from "./characterCompositor";
import { MAP_LABELS } from "../mapMessages";

/** Padded cell around the native 32×46 Character frame so a raised wave hand
 * and tiny greeting sparkles fit cleanly without clipping. */
export const BARISTA_FRAME = {
  w: 40,
  h: 50,
  padLeft: 4,
  padTop: 4,
} as const;

export const BARISTA_IDLE_FRAME_COUNT = 8;
export const BARISTA_IDLE_FRAME_MS = 320;
export const BARISTA_GREET_FRAME_COUNT = 8;
export const BARISTA_GREET_FRAME_MS = 140;
export const BARISTA_REDUCED_GREET_FRAME = 3;
export const BARISTA_REDUCED_GREET_MS = 1200;

/** STACK_PALETTE tokens used for the barista apron, collar, pocket, mug, and
 * greeting sparkle accents (all strictly opaque). */
export const BARISTA_EXTRA_TOKENS: readonly StackToken[] = [
  "outline",
  "sageDark",
  "sageFront",
  "sage",
  "sageHi",
  "brass",
  "brassHi",
  "milk",
  "paper",
  "woodDark",
  "coffeeDark",
  "coral",
  "coralHi",
] as const;

export type BaristaMode = "idle" | "greet";

export interface EspressoBaristaSpec {
  readonly id: string;
  readonly name: string;
  readonly gender: "masc" | "fem";
  /** World-space standing feet anchor (matches CharacterController coordinates). */
  readonly x: number;
  readonly y: number;
  /** Stagger offset (ms) so the pair never breathes or blinks in lockstep. */
  readonly idleOffsetMs: number;
  /** Polite live-region cue announced when clicked. */
  readonly greetCue: string;
  /** Subtle apron badge accent token. */
  readonly pinToken: "brassHi" | "coralHi";
  /** Canonical Character catalog look (validated by Character tests). */
  readonly look: CharacterLook;
}

/**
 * Standing placements behind `coffee_counter` (`x: 2500..2820, y: 212..268`),
 * centered in the open gap between `coffee_backbar_w` (`x: 2568..2616`) and
 * `coffee_backbar_e` (`x: 2720..2768`), directly under the main menu board and
 * well clear of the tall espresso machine (`x: 2517..2543`) and pastry dome.
 */
export const ESPRESSO_BARISTAS: readonly EspressoBaristaSpec[] = [
  {
    id: "espresso_barista_boy",
    name: MAP_LABELS.baristas.name,
    gender: "masc",
    x: 2642,
    y: 206,
    idleOffsetMs: 0,
    greetCue: MAP_LABELS.baristas.boyGreetCue,
    pinToken: "brassHi",
    look: {
      gender: "masc",
      hairStyle: 2, // Short crop
      hair: "brown",
      eyeStyle: 0, // Bright
      eyes: "amber",
      topStyle: 4, // Button shirt
      top: "honey",
      bottomStyle: 1, // Trousers
      bottom: "charcoal",
      shoeStyle: 2, // Loafers
      shoes: "charcoal",
      skin: "warm",
      glassesStyle: 0,
      glasses: "tortoise",
      hatStyle: 1, // Cap
      hat: "forest",
    },
  },
  {
    id: "espresso_barista_girl",
    name: MAP_LABELS.baristas.name,
    gender: "fem",
    x: 2698,
    y: 206,
    idleOffsetMs: 1280,
    greetCue: MAP_LABELS.baristas.girlGreetCue,
    pinToken: "coralHi",
    look: {
      gender: "fem",
      hairStyle: 5, // High ponytail
      hair: "black",
      eyeStyle: 0, // Bright (swaps to happy smile eyes during greet)
      eyes: "green",
      topStyle: 6, // Blouse
      top: "rose",
      bottomStyle: 3, // Skirt
      bottom: "charcoal",
      shoeStyle: 1, // Boots
      shoes: "charcoal",
      skin: "ivory",
      glassesStyle: 0,
      glasses: "gold",
      hatStyle: 4, // Beret
      hat: "forest",
    },
  },
] as const;

function baristaTemplateFor(actor: ActorFixture, index: number): EspressoBaristaSpec {
  const boy = /boy|masc/i.test(actor.object) || (actor.object !== "barista_girl" && actor.object !== "espresso_barista_girl" && index % 2 === 0);
  const source = boy ? ESPRESSO_BARISTAS[0]! : ESPRESSO_BARISTAS[1]!;
  return {
    ...source,
    id: actor.id,
    name: actor.name || source.name,
    x: actor.x,
    y: actor.y,
    idleOffsetMs: index * 1280,
  };
}

/** Data-driven barista placements: legacy v2 fixtures omit `actors`
 * and keep the authored Espresso Bar pair; v3 custom maps derive baristas
 * solely from their explicit actor fixtures (possibly none). */
export function baristaSpecsFromFixtures(fixtures?: LayoutFixtures): readonly EspressoBaristaSpec[] {
  if (!fixtures || !Array.isArray(fixtures.actors)) return ESPRESSO_BARISTAS;
  const actors = fixtures.actors.filter(
    (actor) =>
      actor.actorKind === "barista" ||
      actor.object === "barista_boy" ||
      actor.object === "barista_girl" ||
      actor.object === "espresso_barista_boy" ||
      actor.object === "espresso_barista_girl"
  );
  return actors.map((actor, index) => baristaTemplateFor(actor, index));
}

export interface BaristaTimeState {
  mode: BaristaMode;
  frame: number;
  greetDone: boolean;
}

/** Pure frame selector for one barista NPC. Reduced motion freezes idle on
 * frame 0 and holds the static wave pose for `BARISTA_REDUCED_GREET_MS`. */
export function baristaStateForTime(
  nowMs: number,
  idleStartMs: number,
  greetStartMs: number | null,
  reducedMotion: boolean
): BaristaTimeState {
  if (greetStartMs !== null) {
    const elapsed = Math.max(0, nowMs - greetStartMs);
    if (reducedMotion) {
      if (elapsed >= BARISTA_REDUCED_GREET_MS) {
        return { mode: "idle", frame: 0, greetDone: true };
      }
      return { mode: "greet", frame: BARISTA_REDUCED_GREET_FRAME, greetDone: false };
    }
    const idx = Math.floor(elapsed / BARISTA_GREET_FRAME_MS);
    if (idx >= BARISTA_GREET_FRAME_COUNT) {
      const idleElapsed = Math.max(0, nowMs - idleStartMs);
      const idleFrame =
        Math.floor(idleElapsed / BARISTA_IDLE_FRAME_MS) % BARISTA_IDLE_FRAME_COUNT;
      return { mode: "idle", frame: idleFrame, greetDone: true };
    }
    return { mode: "greet", frame: idx, greetDone: false };
  }
  if (reducedMotion) {
    return { mode: "idle", frame: 0, greetDone: false };
  }
  const elapsed = Math.max(0, nowMs - idleStartMs);
  const frame = Math.floor(elapsed / BARISTA_IDLE_FRAME_MS) % BARISTA_IDLE_FRAME_COUNT;
  return { mode: "idle", frame, greetDone: false };
}

export interface BaristaFrameSet {
  idle: PixelBuffer[];
  greet: PixelBuffer[];
}

function setPx(buf: PixelBuffer, x: number, y: number, col: number): void {
  if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return;
  buf.data[y * buf.width + x] = col >>> 0;
}

function getPx(buf: PixelBuffer, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= buf.width || y >= buf.height) return 0;
  return buf.data[y * buf.width + x]! >>> 0;
}

function paintBaristaUniform(
  cell: PixelBuffer,
  spec: EspressoBaristaSpec
): void {
  const sd = packToken("sageDark");
  const sf = packToken("sageFront");
  const sg = packToken("sage");
  const sh = packToken("sageHi");
  const br = packToken("brass");
  const bh = packToken("brassHi");
  const mk = packToken("milk");
  const pp = packToken("paper");
  const wd = packToken("woodDark");
  const pin = packToken(spec.pinToken);

  if (spec.gender === "masc") {
    // Crisp white collared shirt peeking out at the top of the bib (rows 20..21).
    for (let x = 13; x <= 18; x++) setPx(cell, x, 20, mk);
    setPx(cell, 14, 21, pp);
    setPx(cell, 15, 21, mk);
    setPx(cell, 16, 21, mk);
    setPx(cell, 17, 21, pp);

    // Shoulder straps (cols 12 & 19, rows 20..22) + brass rivets.
    for (let y = 20; y <= 22; y++) {
      setPx(cell, 12, y, sd);
      setPx(cell, 19, y, sd);
    }
    setPx(cell, 12, 22, bh);
    setPx(cell, 19, 22, br);

    // Forest-sage apron bib & body (rows 22..29, cols 11..20) leaving shirt
    // sleeves visible on the left and right.
    for (let y = 22; y <= 29; y++) {
      for (let x = 11; x <= 20; x++) {
        const edge = x === 11 || x === 20 || y === 29;
        let col = sf;
        if (edge) col = sd;
        else if (y === 22 && x >= 13 && x <= 18) col = sh;
        else if (y <= 24 && x >= 12 && x <= 17) col = sg;
        setPx(cell, x, y, col);
      }
    }
    // Name-tag badge / pin high on the chest so it reads clearly above the counter.
    setPx(cell, 13, 23, pin);
    setPx(cell, 14, 23, mk);
    // Waist tie seam + front pocket.
    for (let x = 11; x <= 20; x++) setPx(cell, x, 25, sd);
    for (let y = 26; y <= 28; y++) {
      for (let x = 13; x <= 18; x++) {
        const border = y === 26 || y === 28 || x === 13 || x === 18;
        setPx(cell, x, y, border ? sd : sg);
      }
    }
    // Tiny wood-handled espresso tamper/pen tucked in pocket corner.
    setPx(cell, 17, 25, wd);
    setPx(cell, 17, 26, bh);
  } else {
    // Crisp cream blouse collar at the neckline (rows 20..21).
    for (let x = 13; x <= 18; x++) setPx(cell, x, 20, mk);
    setPx(cell, 14, 21, mk);
    setPx(cell, 15, 21, pp);
    setPx(cell, 16, 21, pp);
    setPx(cell, 17, 21, mk);

    // Apron neck straps (cols 13 & 18, rows 20..22) + brass rivets.
    for (let y = 20; y <= 22; y++) {
      setPx(cell, 13, y, sd);
      setPx(cell, 18, y, sd);
    }
    setPx(cell, 13, 22, bh);
    setPx(cell, 18, 22, br);

    // Tapered café apron bib & waist (rows 22..29, cols 12..19) keeping the
    // blouse sleeves visible and respecting the inner waist outline.
    for (let y = 22; y <= 29; y++) {
      const x0 = y >= 27 ? 11 : 12;
      const x1 = y >= 27 ? 20 : 19;
      for (let x = x0; x <= x1; x++) {
        const edge = x === x0 || x === x1 || y === 29;
        let col = sf;
        if (edge) col = sd;
        else if (y === 22 && x >= 14 && x <= 17) col = sh;
        else if (y <= 24 && x >= 13 && x <= 16) col = sg;
        setPx(cell, x, y, col);
      }
    }
    // Cute pin badge high on the apron bib.
    setPx(cell, 14, 23, pin);
    setPx(cell, 15, 23, mk);
    // Waist ribbon seam + stitched pocket.
    for (let x = 12; x <= 19; x++) setPx(cell, x, 25, sd);
    for (let y = 26; y <= 28; y++) {
      for (let x = 13; x <= 18; x++) {
        const border = y === 26 || y === 28 || x === 13 || x === 18;
        setPx(cell, x, y, border ? sd : sg);
      }
    }
    // Little café ticket/notepad corner peeking from pocket.
    setPx(cell, 14, 25, mk);
    setPx(cell, 14, 26, pp);
  }
}

function packRampColor(entry: number[] | undefined, fallback: Rgb): number {
  if (entry && entry.length >= 3) {
    return packColor([entry[0]!, entry[1]!, entry[2]!]);
  }
  return packColor(fallback);
}

function skinColors(
  look: CharacterLook,
  compositor: CharacterCompositor
): { skin: number; skinLit: number; skinHi: number } {
  const skinDef = compositor.atlas.meta.customization.groups.skin.palettes.find(
    (p) => p.id === look.skin
  );
  // Group key order: [skShade, skShade2, skin, skinLit, skinHi, blush, mouth].
  const ramp = skinDef?.ramp ?? [];
  return {
    skin: packRampColor(ramp[2], [246, 208, 184]),
    skinLit: packRampColor(ramp[3], [253, 226, 206]),
    skinHi: packRampColor(ramp[4], [255, 240, 226]),
  };
}

function topColors(
  look: CharacterLook,
  compositor: CharacterCompositor
): { dark: number; main: number; lit: number } {
  const topDef = compositor.atlas.meta.customization.groups.top.palettes.find(
    (p) => p.id === look.top
  );
  // Group key order: [hoodDark, hood, hoodLit, hoodHi, cord].
  const ramp = topDef?.ramp ?? [];
  return {
    dark: packRampColor(ramp[0], [174, 122, 78]),
    main: packRampColor(ramp[1], [228, 172, 102]),
    lit: packRampColor(ramp[2], [248, 204, 138]),
  };
}

function paintBlink(cell: PixelBuffer, look: CharacterLook, compositor: CharacterCompositor): void {
  const { skin: skinCol } = skinColors(look, compositor);
  const lashCol = packColor(compositor.atlas.meta.basePalette.eyeDark as Rgb);
  if (look.gender === "masc") {
    // Boy eyes occupy rows 14..16, cols 12..14 and 19..21.
    for (const [x0, x1] of [
      [12, 14],
      [19, 21],
    ] as const) {
      for (let y = 14; y <= 15; y++) {
        for (let x = x0; x <= x1; x++) setPx(cell, x, y, skinCol);
      }
      for (let x = x0; x <= x1; x++) setPx(cell, x, 16, lashCol);
    }
  } else {
    // Girl bright eyes occupy rows 13..16, cols 10..14 and 19..23.
    for (const [x0, x1] of [
      [10, 14],
      [19, 23],
    ] as const) {
      for (let y = 13; y <= 16; y++) {
        for (let x = x0; x <= x1; x++) setPx(cell, x, y, skinCol);
      }
      for (let x = x0 + 1; x <= x1 - 1; x++) setPx(cell, x, 16, lashCol);
      setPx(cell, x0, 15, lashCol);
      setPx(cell, x1, 15, lashCol);
    }
  }
}

function paintWaveHandAndSparkle(
  buf: PixelBuffer,
  spec: EspressoBaristaSpec,
  compositor: CharacterCompositor,
  frame: number
): void {
  const { skin: skinCol, skinLit, skinHi } = skinColors(spec.look, compositor);
  const sleeve = topColors(spec.look, compositor);
  const ink = packColor(compositor.atlas.meta.basePalette.ink as Rgb);
  const sparkMain = packToken(spec.pinToken);
  const sparkHi = packToken("milk");

  // Both baristas wave on their screen-left side — wide open air for the boy
  // AND keeps the girl's right-side high ponytail completely unobstructed!
  const waveDx = [0, -1, 0, 1, 0, -1, 0, 0] as const;
  const waveDy = [0, -1, -2, -1, -2, -1, 0, 0] as const;
  const swing = waveDx[frame % waveDx.length]!;
  const dy = waveDy[frame % waveDy.length]!;

  // Remove the resting left hanging arm/sleeve AND its outer union outline
  // (cell x=7..10, y=24..29, plus the outer hip outline at x=8..9, y=30) so
  // only the raised waving arm shows when seen unoccluded.
  const pxOff = BARISTA_FRAME.padLeft;
  const pyOff = BARISTA_FRAME.padTop;
  for (let y = 24; y <= 29; y++) {
    for (let x = 7; x <= 10; x++) {
      setPx(buf, pxOff + x, pyOff + y, 0);
    }
  }
  setPx(buf, pxOff + 9, pyOff + 30, 0);
  setPx(buf, pxOff + 10, pyOff + 30, 0);
  // Close the torso side outline cleanly where the hanging arm moved up.
  for (let y = 24; y <= 28; y++) {
    setPx(buf, pxOff + 11, pyOff + y, ink);
  }
  setPx(buf, pxOff + 10, pyOff + 29, ink);

  // Raised sleeve forearm angled up-left from the left shoulder (cell x=12, y=25).
  const sleevePixels: Array<[number, number, number]> = [
    // Inner cuff emerging cleanly out of the shoulder
    [pxOff + 8, pyOff + 21, sleeve.dark],
    [pxOff + 7, pyOff + 21, sleeve.main],
    [pxOff + 7, pyOff + 22, sleeve.dark],
    [pxOff + 6, pyOff + 22, sleeve.lit],
    [pxOff + 6, pyOff + 21, sleeve.main],
    [pxOff + 6, pyOff + 20, sleeve.lit],
    [pxOff + 5, pyOff + 21, sleeve.main],
    [pxOff + 5, pyOff + 20, sleeve.main],
    // Crisp 1px outline framing the sleeve
    [pxOff + 8, pyOff + 20, ink],
    [pxOff + 8, pyOff + 22, ink],
    [pxOff + 7, pyOff + 23, ink],
    [pxOff + 6, pyOff + 23, ink],
    [pxOff + 5, pyOff + 22, ink],
    [pxOff + 4, pyOff + 21, ink],
    [pxOff + 4, pyOff + 20, ink],
    [pxOff + 7, pyOff + 20, ink],
  ];
  for (const [x, y, col] of sleevePixels) setPx(buf, x, y, col);

  // Friendly waving palm hovering cleanly above the cuff (3×3 rounded hand).
  const hx = pxOff + 3 + Math.min(0, swing);
  const hy = pyOff + 17 + dy;
  // Clear a subtle outline halo around the cuff-to-hand join before stamping palm.
  for (let y = hy; y <= hy + 2; y++) {
    for (let x = hx; x <= hx + 2; x++) {
      const col = y === hy && x === hx + 1 ? skinHi : y === hy ? skinLit : skinCol;
      setPx(buf, x, y, col);
    }
  }
  // Tiny raised thumb on the inner side.
  setPx(buf, hx + 3, hy + 1, skinCol);
  // Crisp 1px ink outline around the palm + thumb.
  const palmOutline: Array<[number, number]> = [
    [hx, hy - 1],
    [hx + 1, hy - 1],
    [hx + 2, hy - 1],
    [hx - 1, hy],
    [hx - 1, hy + 1],
    [hx - 1, hy + 2],
    [hx + 3, hy],
    [hx + 4, hy + 1],
    [hx + 3, hy + 2],
    [hx, hy + 3],
    [hx + 1, hy + 3],
    [hx + 2, hy + 3],
  ];
  for (const [x, y] of palmOutline) setPx(buf, x, y, ink);
  // Connect wrist ink smoothly if the palm lifts slightly on peak wave frames.
  if (hy + 3 < pyOff + 20) {
    setPx(buf, pxOff + 5, pyOff + 19, skinCol);
    setPx(buf, pxOff + 4, pyOff + 19, ink);
    setPx(buf, pxOff + 6, pyOff + 19, ink);
  }

  // Cheerful twinkling cafe sparkle floating cleanly above the waving hand.
  if (frame >= 1 && frame <= 6) {
    const sx = pxOff + 1;
    const sy = pyOff + 9 - Math.floor((frame - 1) / 2);
    if (frame % 2 === 1) {
      setPx(buf, sx, sy, sparkHi);
      setPx(buf, sx - 1, sy, sparkMain);
      setPx(buf, sx + 1, sy, sparkMain);
      setPx(buf, sx, sy - 1, sparkMain);
      setPx(buf, sx, sy + 1, sparkMain);
    } else {
      setPx(buf, sx, sy, sparkMain);
      setPx(buf, sx + 1, sy - 1, sparkHi);
    }
  }
}

function copyShifted(
  dst: PixelBuffer,
  src: PixelBuffer,
  offsetX: number,
  offsetY: number,
  bobY: number
): void {
  const fw = src.width;
  const fh = src.height;
  // Keep shoes anchored on rows >= 35; bob head/torso down by 1px on inhale.
  for (let r = 0; r < fh; r++) {
    const dy = r < 35 ? bobY : 0;
    const dstY = offsetY + r + dy;
    if (dstY < 0 || dstY >= dst.height) continue;
    for (let c = 0; c < fw; c++) {
      const px = getPx(src, c, r);
      if ((px >>> 24) === 0) continue;
      setPx(dst, offsetX + c, dstY, px);
    }
  }
}

/** Compose one deterministic 40×50 hard-alpha frame for a barista NPC. */
export function composeBaristaFrame(
  compositor: CharacterCompositor,
  spec: EspressoBaristaSpec,
  mode: BaristaMode,
  frame: number
): PixelBuffer {
  const greetLook: CharacterLook =
    mode === "greet" ? { ...spec.look, eyeStyle: 3 } : spec.look;
  const base = compositor.composeFrame(greetLook, 0);
  const cell = createPixelBuffer(base.width, base.height, 0);
  cell.data.set(base.data);
  paintBaristaUniform(cell, spec);

  const blink = mode === "idle" && frame === 6;
  if (blink) paintBlink(cell, spec.look, compositor);

  // Subtle 1px inhale bob in the middle of the idle loop (feet stay planted).
  const bobY =
    mode === "idle" && (frame === 2 || frame === 3 || frame === 4) ? 1 : 0;
  const out = createPixelBuffer(BARISTA_FRAME.w, BARISTA_FRAME.h, 0);
  copyShifted(out, cell, BARISTA_FRAME.padLeft, BARISTA_FRAME.padTop, bobY);

  if (mode === "greet") {
    paintWaveHandAndSparkle(out, spec, compositor, frame);
  }
  return out;
}

/** Pre-bake all idle + greet frames for one barista NPC. */
export function buildBaristaFrames(
  compositor: CharacterCompositor,
  spec: EspressoBaristaSpec
): BaristaFrameSet {
  return {
    idle: Array.from({ length: BARISTA_IDLE_FRAME_COUNT }, (_, f) =>
      composeBaristaFrame(compositor, spec, "idle", f)
    ),
    greet: Array.from({ length: BARISTA_GREET_FRAME_COUNT }, (_, f) =>
      composeBaristaFrame(compositor, spec, "greet", f)
    ),
  };
}
