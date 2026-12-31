// deterministic decor families and variant resolver.
//
// Variants only switch decoration: every builder preserves the base prop
// object's envelope, footprint, SOLID/tabletop/wall semantics and seat
// anchors. `decorVariantAssignments(fixtures)` creates a deterministic
// per-fixture map (explicit `variant` overrides win; otherwise a seeded,
// conflict-avoiding pick), and `resolveDecorVariant` builds/caches the volume.

import type { BuiltVolume } from "./vendor/ply2d";
import {
  binFinishVolume,
  bookshelfStyleVolume,
  cabinetStyleVolume,
  coffeeMachineStyleVolume,
  lampStyleVolume,
  mugFinishVolume,
  paperStyleVolume,
  pastryCaseStyleVolume,
  plantVolume,
  vaseFloralVolume,
  type BinFinish,
  type BookshelfStyle,
  type CabinetStyle,
  type LampStyle,
  type MugFinish,
  type PaperStyle,
  type VaseFloral,
} from "./decorModels";
import type { LayoutFixtures, PropFixture } from "./layoutFixtures";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";

export const PLANT_SPECIES = [
  "fig",
  "snake",
  "fern",
  "vine",
  "rosette",
  "column",
  "bloom",
  "herb",
] as const;
export type PlantSpecies = (typeof PLANT_SPECIES)[number];

export const POT_GLAZES = ["clay", "blush", "denim", "celadon"] as const;
export type PotGlaze = (typeof POT_GLAZES)[number];

export const BOOKSHELF_STYLES = ["library", "studio", "pantry", "games"] as const;
export const CABINET_STYLES = ["reception", "study", "tea", "service"] as const;
export const LAMP_STYLES = ["linen", "sage", "slate"] as const;
export const MUG_FINISHES = ["diner", "sage", "amber", "coral", "speckle"] as const;
export const PAPER_STYLES = ["report", "ruled", "sketch", "sticky"] as const;
export const VASE_FLORALS = ["tulip", "daisy", "branch"] as const;
export const COFFEE_MACHINE_STYLES = ["steam", "brew"] as const;
export const PASTRY_CASE_STYLES = ["croissant", "berry"] as const;
export const BIN_FINISHES = ["waste", "recycle", "compost"] as const;

export const PLANT_VARIANTS: readonly string[] = PLANT_SPECIES.flatMap((species) =>
  POT_GLAZES.map((glaze) => `${species}:${glaze}`)
);

export interface VariantFamilySpec {
  readonly family: string;
  readonly pool: readonly string[];
  readonly volume: (choice: string) => BuiltVolume;
  /** Default choice when a wall/board variant is absent (only used by board mapping). */
  readonly defaultValue?: string;
}

const plantCache = new Map<string, BuiltVolume>();
function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  const existing = cache.get(key);
  if (existing) return existing;
  const built = make();
  cache.set(key, built);
  return built;
}

const FAMILY_SPECS: Record<string, VariantFamilySpec> = {
  plant_small: {
    family: "plant_small",
    pool: PLANT_VARIANTS,
    volume: (choice) => {
      const [species, glaze] = choice.split(":") as [PlantSpecies, PotGlaze];
      return cached(plantCache, `small:${choice}`, () => plantVolume(species, glaze, false));
    },
  },
  plant_large: {
    family: "plant_large",
    pool: PLANT_VARIANTS,
    volume: (choice) => {
      const [species, glaze] = choice.split(":") as [PlantSpecies, PotGlaze];
      return cached(plantCache, `large:${choice}`, () => plantVolume(species, glaze, true));
    },
  },
  bookshelf: {
    family: "bookshelf",
    pool: BOOKSHELF_STYLES,
    volume: (choice) =>
      cached(bookshelfCache, choice, () => bookshelfStyleVolume(choice as BookshelfStyle)),
  },
  cabinet: {
    family: "cabinet",
    pool: CABINET_STYLES,
    volume: (choice) =>
      cached(cabinetCache, choice, () => cabinetStyleVolume(choice as CabinetStyle)),
  },
  floor_lamp: {
    family: "floor_lamp",
    pool: LAMP_STYLES,
    volume: (choice) => cached(lampCache, choice, () => lampStyleVolume(choice as LampStyle)),
  },
  mug: {
    family: "mug",
    pool: MUG_FINISHES,
    volume: (choice) => cached(mugCache, choice, () => mugFinishVolume(choice as MugFinish)),
  },
  paper: {
    family: "paper",
    pool: PAPER_STYLES,
    volume: (choice) => cached(paperCache, choice, () => paperStyleVolume(choice as PaperStyle)),
  },
  flower_vase: {
    family: "flower_vase",
    pool: VASE_FLORALS,
    volume: (choice) =>
      cached(vaseCache, choice, () => vaseFloralVolume(choice as VaseFloral)),
  },
  coffee_machine: {
    family: "coffee_machine",
    pool: COFFEE_MACHINE_STYLES,
    volume: (choice) =>
      cached(machineCache, choice, () =>
        coffeeMachineStyleVolume(choice as "steam" | "brew")
      ),
  },
  pastry_case: {
    family: "pastry_case",
    pool: PASTRY_CASE_STYLES,
    volume: (choice) =>
      cached(caseCache, choice, () => pastryCaseStyleVolume(choice as "croissant" | "berry")),
  },
  bin: {
    family: "bin",
    pool: BIN_FINISHES,
    volume: (choice) =>
      cached(binCache, choice, () => binFinishVolume(choice as BinFinish)),
  },
};

const bookshelfCache = new Map<string, BuiltVolume>();
const cabinetCache = new Map<string, BuiltVolume>();
const lampCache = new Map<string, BuiltVolume>();
const mugCache = new Map<string, BuiltVolume>();
const paperCache = new Map<string, BuiltVolume>();
const vaseCache = new Map<string, BuiltVolume>();
const machineCache = new Map<string, BuiltVolume>();
const caseCache = new Map<string, BuiltVolume>();
const binCache = new Map<string, BuiltVolume>();

/** Variant families for non-wall layout objects (null when not family-enabled). */
export function variantFamilyForObject(object: string): VariantFamilySpec | null {
  return FAMILY_SPECS[object] ?? null;
}

export function variantPoolForObject(object: string): readonly string[] | null {
  return FAMILY_SPECS[object]?.pool ?? null;
}

export interface DecorVariantResolution {
  readonly family: string;
  readonly choice: string;
  readonly modelId: string;
  readonly volume: BuiltVolume;
}

function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function plantSilhouette(choice: string): string {
  return choice.split(":")[0];
}

/** Validate an explicit variant or throw a descriptive error (fail-fast layout). */
export function normalizeDecorVariant(object: string, variant: string): string {
  const spec = FAMILY_SPECS[object];
  if (!spec) throw new RangeError(MAP_RUNTIME_ERRORS.noDecorVariantFamily(object));
  if (!spec.pool.includes(variant)) {
    throw new RangeError(MAP_RUNTIME_ERRORS.invalidDecorVariant(object, variant, spec.pool));
  }
  return variant;
}

function sameCluster(a: PropFixture, b: PropFixture): boolean {
  if (a.zone === b.zone) return true;
  const ma = /^(pod|meeting|large)(\d+)$/.exec(a.zone);
  const mb = /^(pod|meeting|large)(\d+)$/.exec(b.zone);
  if (!ma || !mb || ma[1] !== mb[1]) return false;
  return Math.abs(Number(ma[2]) - Number(mb[2])) <= 1;
}

function propDistance(a: PropFixture, b: PropFixture): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function conflictScore(
  prop: PropFixture,
  choice: string,
  assigned: ReadonlyArray<{ prop: PropFixture; choice: string }>
): number {
  let score = 0;
  for (const prev of assigned) {
    const sameObject = prev.prop.object === prop.object;
    const clustered = sameCluster(prop, prev.prop);
    const dist = propDistance(prop, prev.prop);
    if (sameObject && prev.choice === choice) {
      if (clustered) score += 1000;
      if (dist < 120) score += 220;
      if (prop.object.startsWith("plant_") && dist < 320) score += 80;
    }
    if (
      sameObject &&
      prop.object.startsWith("plant_") &&
      clustered &&
      plantSilhouette(prev.choice) === plantSilhouette(choice)
    ) {
      score += 300;
    }
    if (
      sameObject &&
      prop.object === "bookshelf" &&
      clustered &&
      prev.choice === choice
    ) {
      score += 400;
    }
  }
  return score;
}

const assignmentCache = new WeakMap<LayoutFixtures, Map<string, string>>();

/**
 * Deterministic per-fixture variant map. Explicit `prop.variant` selectors are
 * validated and honoured; all other props take a seeded pool choice minimising
 * same-room/cluster duplicates (plants also penalise same silhouette peers).
 */
export function decorVariantAssignments(fixtures: LayoutFixtures): Map<string, string> {
  const cachedMap = assignmentCache.get(fixtures);
  if (cachedMap) return cachedMap;
  const out = new Map<string, string>();
  const assignedByObject = new Map<string, Array<{ prop: PropFixture; choice: string }>>();
  // Deterministic fixture order: sort by id for stability independent of raw ordering.
  const ordered = [...fixtures.props].sort((a, b) => a.id.localeCompare(b.id));
  for (const prop of ordered) {
    const spec = FAMILY_SPECS[prop.object];
    if (!spec) continue;
    if (prop.variant) {
      const validated = normalizeDecorVariant(prop.object, prop.variant);
      out.set(prop.id, validated);
      const list = assignedByObject.get(prop.object) ?? [];
      list.push({ prop, choice: validated });
      assignedByObject.set(prop.object, list);
      continue;
    }
    const prev = assignedByObject.get(prop.object) ?? [];
    const start = fnv1a32(`${prop.zone}:${prop.id}:${spec.family}`) % spec.pool.length;
    let best = spec.pool[start];
    let bestScore = Number.POSITIVE_INFINITY;
    for (let step = 0; step < spec.pool.length; step++) {
      const candidate = spec.pool[(start + step) % spec.pool.length];
      const score = conflictScore(prop, candidate, prev);
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
        if (score === 0) break;
      }
    }
    out.set(prop.id, best);
    prev.push({ prop, choice: best });
    assignedByObject.set(prop.object, prev);
  }
  assignmentCache.set(fixtures, out);
  return out;
}

/**
 * Resolve the variant for one prop in a fixture set. Returns null for objects
 * without a variant family (new decor models are fetched through kitByObject).
 * Throws on an explicitly invalid variant selector.
 */
export function resolveDecorVariant(
  prop: PropFixture,
  fixtures: LayoutFixtures
): DecorVariantResolution | null {
  const spec = FAMILY_SPECS[prop.object];
  if (!spec) return null;
  const assignments = decorVariantAssignments(fixtures);
  let choice = assignments.get(prop.id);
  if (choice === undefined) {
    // Synthetic fixture not pre-indexed (tests): validate/derive locally.
    choice = prop.variant
      ? normalizeDecorVariant(prop.object, prop.variant)
      : spec.pool[fnv1a32(`${prop.zone}:${prop.id}:${spec.family}`) % spec.pool.length];
  }
  if (prop.variant && choice !== prop.variant) {
    throw new RangeError(MAP_RUNTIME_ERRORS.explicitVariantNotHonoured(prop.id, prop.variant));
  }
  return {
    family: spec.family,
    choice,
    modelId: `${prop.object}:${choice}`,
    volume: spec.volume(choice),
  };
}

/** Test/preview helper: every catalogue variant volume id for a family object. */
export function decorVariantVolumesForObject(object: string): Array<{ choice: string; volume: BuiltVolume }> {
  const spec = FAMILY_SPECS[object];
  if (!spec) return [];
  return spec.pool.map((choice) => ({ choice, volume: spec.volume(choice) }));
}

export const VARIANT_FAMILY_OBJECTS = Object.keys(FAMILY_SPECS).sort();
