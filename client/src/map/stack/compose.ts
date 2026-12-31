// Room/world composition over the stack runtime.
//
// Turns the layout-v2 client fixtures into a complete native-pixel composed
// map: baked tile/3/4-wall backdrop + deterministically accented voxel props
// (desk bays, pods, meeting rooms, large rooms, reception/lobby, north commons
// and the coffee shop) + connecting-door threshold cue + floor wayfinding
// decals. Geometry/collision stay in the layout single source: this module
// only maps props to kit volumes and renders them, never mutates SOLIDS/nav.

import type { MapDoc } from "../types";
import { cacheFor } from "./cache";
import {
  ACCENT_KEYS,
  TABLETOP_LIFT,
  accentArmchairVolume,
  accentBenchPlanterVolume,
  accentGardenBenchVolume,
  accentBarStoolVolume,
  accentCommunalBenchVolume,
  accentChairVolume,
  accentSofaVolume,
  kitByObject,
  tabletopZ,
  type AccentKey,
  type KitModel,
} from "./kit";
import type { BuiltVolume } from "./vendor/ply2d";
import { resolveDecorVariant } from "./decorCatalog";
import { paintDecal, paintStackBackdrop, wallOccluderFaces } from "./backdrop";
import { createWallOcclusionMap, type WallOcclusionMap } from "./wallOcclusion";
import { packToken, type StackToken } from "./palette";
import {
  createPixelBuffer,
  cropPixelBuffer,
  fillRect,
  scalePixelBuffer,
  type PixelBuffer,
  type Rect,
} from "./raster";
import { createStackScene, type StackScene } from "./scene";
import { DECAL_CELLS, resolveCarpetTheme } from "./worldAssets";
import { buildSeatRegistry, type SeatRegistry } from "./seats";
import type { DecalId, WorldBakedImages } from "./worldAssets";
import type { DoorFixture, LayoutFixtures, PropFixture } from "./layoutFixtures";
import { MAP_ASSET_ERRORS, MAP_RUNTIME_ERRORS } from "../mapMessages";

export interface ComposedProp {
  prop: PropFixture;
  /** Kit catalogue id used (e.g. `desk`, `meetingTable`) or accent variant id. */
  modelId: string;
  /** Built volume rendered in the scene (shared cache identity when unaccented). */
  volume: BuiltVolume;
  /** Deterministic accent for accentable decoration (chairs/sofas) else null. */
  accent: AccentKey | null;
  /** Stable key the accent was derived from (room id / bay id / prop id). */
  accentSeed: string | null;
  /** Deterministic decor variant choice when the prop object uses a variant family. */
  decorVariant: string | null;
  /** World layer z; tabletop props are lifted above their support. */
  z: number;
  yaw: number;
}

export interface ComposedMapOptions {
  /** Matte behind the map frame; defaults to the paper page tone. */
  background?: StackToken;
  /** Paint baked connecting-door threshold cue + wayfinding decals (default true). */
  wayfinding?: boolean;
  /** Disable deterministic chair/sofa accents (default accents enabled). */
  accents?: boolean;
  /** Boot phase: paint pending lazy floor tiles as palette-locked placeholders. */
  allowPending?: boolean;
}

export interface ComposedMap {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  backdrop: PixelBuffer;
  scene: StackScene;
  /** Non-wall fixture props in deterministic fixture order. */
  props: ComposedProp[];
  /** Wall props baked into the backdrop (whiteboards/screens/menu). */
  wallFixtures: PropFixture[];
  /** Accent map used for accentable props (prop id -> accent). */
  accents: ReadonlyMap<string, AccentKey>;
  seats: SeatRegistry;
  /** Painted camera-facing wall faces for Character depth/pick occlusion. */
  wallOcclusion: WallOcclusionMap;
  render(): PixelBuffer;
}

export interface ComposedCacheStats {
  uniqueVolumes: number;
  bakedDirections: number;
  cacheHits: number;
  cacheMisses: number;
}

/* ----------------------------- accents ------------------------------------ */

export function accentForTheme(theme: string): AccentKey {
  const resolved = resolveCarpetTheme(theme);
  switch (resolved) {
    case "mint":
      return "mint";
    case "coral":
      return "coral";
    case "blue":
      return "blue";
    case "sage":
      return "sage";
    case "amber":
    case "sand":
      return "amber";
  }
}

/** Stable FNV-1a hash accent for non-themed deterministic decorations. */
export function accentForKey(key: string): AccentKey {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.codePointAt(i) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return ACCENT_KEYS[hash % ACCENT_KEYS.length];
}

function zoneTheme(fixtures: LayoutFixtures, zone: string): string | null {
  const themed = fixtures.floors.filter(
    (floor) => floor.zone === zone && (floor.kind === "rug" || floor.kind === "carpet")
  );
  themed.sort((a, b) => a.layer - b.layer);
  return themed.length ? themed[themed.length - 1].theme : null;
}

function workstationBayOf(prop: PropFixture): string | null {
  const match = /^(bay\d+)/.exec(prop.id);
  return match ? match[1] : null;
}

/** Deterministic accent seed + accent for a prop. Chairs follow their room's
 * floor/rug theme (meeting1..4 = coral/mint/blue/amber, pods alternate
 * mint/coral, large1 sage (room carpet) / large2 blue, café amber); workstation chairs follow
 * their bay (Engineering bays 1–2 mint, Product & Design bays 3–4 blue).
 * Coffee lounge sofas alternate coral/blue by north/south placement and the
 * reception sofa stays coral. Same fixture set always yields the same map. */
const BAR_STOOL_ACCENTS: Record<string, AccentKey> = {
  coffee_stool_1: "coral",
  coffee_stool_2: "amber",
  coffee_stool_3: "sage",
  coffee_stool_4: "cream",
  coffee_stool_5: "blue",
  coffee_stool_6: "coral",
  office_high_table_1_stool_w: "coral",
  office_high_table_1_stool_e: "sage",
  office_high_table_2_stool_w: "amber",
  office_high_table_2_stool_e: "blue",
  office_high_table_3_stool_w: "sage",
  office_high_table_3_stool_e: "cream",
};

const BENCH_ACCENTS: Record<string, AccentKey> = {
  bench_planter_north_1: "sage",
  bench_planter_north_2: "amber",
  bench_planter_southwest_1: "coral",
  bench_planter_southwest_2: "cream",
  bench_planter_south_1: "sage",
  bench_planter_south_2: "amber",
  bench_planter_south_3: "coral",
  garden_bench_north_1: "sage",
  garden_bench_north_2: "amber",
  garden_bench_southwest_1: "coral",
  garden_bench_southwest_2: "cream",
  garden_bench_south_1: "sage",
  garden_bench_south_2: "amber",
  garden_bench_south_3: "coral",
};

const COMMUNAL_BENCH_ACCENTS: Record<string, AccentKey> = {
  coffee_communal_n_bench_n: "sage",
  coffee_communal_n_bench_s: "amber",
  coffee_communal_s_bench_n: "coral",
  coffee_communal_s_bench_s: "cream",
};

const CAFE_CHAIR_ACCENTS: Record<string, AccentKey> = {
  coffee_east_round_1_table_chair_left: "sage",
  coffee_east_round_1_table_chair_right: "coral",
  coffee_east_round_2_table_chair_left: "amber",
  coffee_east_round_2_table_chair_right: "blue",
  coffee_east_round_3_table_chair_left: "coral",
  coffee_east_round_3_table_chair_right: "sage",
};

export function accentForProp(
  prop: PropFixture,
  fixtures: LayoutFixtures
): { accent: AccentKey; seed: string } | null {
  // Layout v3 explicit accent overrides all legacy ID/zone heuristics.
  if (prop.accent) return { accent: prop.accent as AccentKey, seed: prop.id };
  if (prop.object === "communal_bench") {
    return { accent: COMMUNAL_BENCH_ACCENTS[prop.id] ?? "mint", seed: prop.id };
  }
  if (prop.object === "bench_planter" || prop.object === "garden_bench") {
    return { accent: BENCH_ACCENTS[prop.id] ?? accentForKey(prop.id), seed: prop.id };
  }
  if (prop.object === "bar_stool") {
    return {
      accent: BAR_STOOL_ACCENTS[prop.id] ?? accentForKey(prop.id),
      seed: prop.id,
    };
  }
  if (prop.object === "chair") {
    if (prop.zone === "workstation_commons") {
      const bay = workstationBayOf(prop);
      if (bay) {
        const numeric = Number(bay.slice(3));
        return numeric <= 2
          ? { accent: "mint", seed: bay }
          : { accent: "blue", seed: bay };
      }
    }
    if (prop.zone === "coffee") {
      const explicit = CAFE_CHAIR_ACCENTS[prop.id];
      return explicit
        ? { accent: explicit, seed: prop.id }
        : { accent: "amber", seed: "coffee" };
    }
    const theme = zoneTheme(fixtures, prop.zone);
    if (theme) {
      return { accent: accentForTheme(theme), seed: `${prop.zone}:${theme}` };
    }
    return { accent: accentForKey(prop.zone), seed: prop.zone };
  }
  if (prop.object === "sofa") {
    if (prop.id === "north_commons_sofa") return { accent: "amber", seed: prop.id };
    if (prop.id === "west_lounge_sofa") return { accent: "sage", seed: prop.id };
    if (prop.id === "south_lounge_sofa") return { accent: "amber", seed: prop.id };
    if (prop.id === "coffee_nw_sofa") return { accent: "amber", seed: prop.id };
    if (prop.zone === "coffee") {
      const accent: AccentKey = prop.id.endsWith("_s") ? "blue" : "coral";
      return { accent, seed: prop.id };
    }
    if (prop.zone === "reception_lounge") {
      return { accent: "coral", seed: "reception_lounge" };
    }
    const theme = zoneTheme(fixtures, prop.zone);
    return theme
      ? { accent: accentForTheme(theme), seed: `${prop.zone}:${theme}` }
      : { accent: accentForKey(prop.id), seed: prop.id };
  }
  if (prop.object === "armchair") {
    // Explicit complementary lounge pair accents (coral + sage) for reading /
    // bottom-lounge vignettes; café pairs use the accent table below.
    if (prop.id === "north_commons_armchair_coral") return { accent: "coral", seed: prop.id };
    if (prop.id === "north_commons_armchair_sage") return { accent: "sage", seed: prop.id };
    if (prop.id === "west_lounge_armchair_w") return { accent: "coral", seed: prop.id };
    if (prop.id === "west_lounge_armchair_e") return { accent: "sage", seed: prop.id };
    if (prop.id === "south_lounge_armchair_w") return { accent: "coral", seed: prop.id };
    if (prop.id === "south_lounge_armchair_e") return { accent: "sage", seed: prop.id };
    // Soft polish: armchairs no longer stay default blue. Café pairs
    // get deterministic id-based accent variety; room lounges follow their rug
    // theme; bare reading pockets fall back to the zone key.
    if (prop.zone === "coffee") {
      // Explicit curated sofa/armchair palette pairings for café vignettes.
      if (prop.id === "coffee_nw_armchair") return { accent: "sage", seed: prop.id };
      if (prop.id === "coffee_sw_nook_armchair_w") return { accent: "coral", seed: prop.id };
      if (prop.id === "coffee_sw_nook_armchair_e") return { accent: "sage", seed: prop.id };
      if (prop.id === "coffee_lounge_armchair") return { accent: "coral", seed: prop.id };
      if (prop.id === "coffee_lounge_armchair_e") return { accent: "sage", seed: prop.id };
      return { accent: accentForKey(prop.id), seed: prop.id };
    }
    const theme = zoneTheme(fixtures, prop.zone);
    return theme
      ? { accent: accentForTheme(theme), seed: `${prop.zone}:${theme}` }
      : { accent: accentForKey(prop.zone), seed: prop.zone };
  }
  return null;
}

/* --------------------------- wayfinding art ------------------------------- */

/** Baked 32×32 floor decal placements (centre coordinates). Kept clear of
 * furniture SOLIDS; the threshold arch sits on the connecting-door cue mat.
 * Hand-picked from the layout-v2 corridors/spawn approach. */
export interface WayfindingDecal {
  id: DecalId;
  x: number;
  y: number;
  purpose: string;
}

// Zero floor arrows, hazard signs, or floor markers anywhere on the map.
// Only the structural brass/amber threshold mat marks the east café doorway.
export const WAYFINDING_DECALS: readonly WayfindingDecal[] = [] as const;

export interface DoorCueGeometry {
  door: DoorFixture;
  /** Inbound floor mat spanning the wall gap (painted in amber/brass/coral). */
  mat: Rect;
  /** Brass/ink jamb plates framing the gap on its north and south ends. */
  jambs: Rect[];
}

/** Geometry exposed for tests/preview callouts: cue is backdrop-only floor
 * art (non-colliding); the 112px opening stays fully walkable. */
export function connectingDoorCue(door: DoorFixture): DoorCueGeometry {
  const x0 = Math.round(door.gap.x0);
  const x1 = Math.round(door.gap.x1);
  const y0 = Math.round(door.gap.y0);
  const y1 = Math.round(door.gap.y1);
  const matW = 18;
  const mat: Rect = { x: x0 - 4, y: y0, w: matW, h: y1 - y0 };
  const postX = x0 - 3;
  const postW = x1 - x0 + 6;
  return {
    door,
    mat,
    jambs: [
      { x: postX, y: y0 - 5, w: postW, h: 5 },
      { x: postX, y: y1, w: postW, h: 5 },
    ],
  };
}

/** Paint the single connecting-door cue (warm threshold mat, brass jamb
 * plates and a bracketed arch mark) plus baked floor wayfinding decals.
 * Backdrop-only, hard-pixel and palette-locked; nothing collides. */
export function paintWayfindingAndDoorCue(
  buffer: PixelBuffer,
  fixtures: LayoutFixtures,
  images: WorldBakedImages
): void {
  const doors = fixtures.doors.filter((d) => d.connecting);
  // Layout v3 allows N connecting doors; each tagged door gets its own cue.
  for (const door of doors) {
    const cue = connectingDoorCue(door);
    const m = cue.mat;
    const ink = packToken("ink");
    const brass = packToken("brass");
    const brassHi = packToken("brassHi");
    const amber = packToken("amber");
    const coral = packToken("coralFront");
    // 18px welcome threshold mat spanning the wall gap (flat floor art, not a wall).
    fillRect(buffer, m.x, m.y, m.w, m.h, ink);
    fillRect(buffer, m.x + 1, m.y + 1, m.w - 2, m.h - 2, amber);
    fillRect(buffer, m.x + 1, m.y + 1, 2, m.h - 2, brass);
    fillRect(buffer, m.x + m.w - 3, m.y + 1, 2, m.h - 2, brass);
    for (let sy = m.y + 6; sy < m.y + m.h - 4; sy += 12) {
      fillRect(buffer, m.x + 4, sy, m.w - 8, 3, coral);
    }
    // Brass jamb plates with ink outline + highlight frame the opening ends.
    for (const jamb of cue.jambs) {
      fillRect(buffer, jamb.x, jamb.y, jamb.w, jamb.h, ink);
      fillRect(buffer, jamb.x + 1, jamb.y + 1, jamb.w - 2, jamb.h - 2, brass);
      fillRect(buffer, jamb.x + 2, jamb.y + 1, jamb.w - 4, 1, brassHi);
    }
    // 3px ink ticks extending the mat border into both floor sides.
    const tick = 4;
    fillRect(buffer, m.x - tick, m.y - 1, tick, 2, ink);
    fillRect(buffer, m.x - tick, m.y + m.h - 1, tick, 2, ink);
    fillRect(buffer, m.x + m.w, m.y - 1, tick, 2, ink);
    fillRect(buffer, m.x + m.w, m.y + m.h - 1, tick, 2, ink);
  }

  if (!images.signage) return; // deferred-decorative asset not loaded yet
  for (const decal of WAYFINDING_DECALS) {
    if (!(decal.id in DECAL_CELLS)) continue;
    paintDecal(buffer, images, decal.id, decal.x, decal.y, { centre: true });
  }
}

/* ------------------------------ composition ------------------------------- */

function requiredModel(objectName: string): KitModel {
  const model = kitByObject(objectName);
  if (!model) throw new Error(MAP_RUNTIME_ERRORS.noKitModel(objectName));
  return model;
}

function accentVariant(
  prop: PropFixture,
  fixtures: LayoutFixtures,
  accentsEnabled: boolean
): {
  volume: BuiltVolume;
  modelId: string;
  accent: AccentKey | null;
  seed: string | null;
  decorVariant: string | null;
} {
  if (accentsEnabled) {
    const choice = accentForProp(prop, fixtures);
    if (choice) {
      if (prop.object === "garden_bench") {
        return {
          volume: accentGardenBenchVolume(choice.accent),
          modelId: `gardenBench:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "bench_planter") {
        return {
          volume: accentBenchPlanterVolume(choice.accent),
          modelId: `benchPlanter:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "communal_bench") {
        return {
          volume: accentCommunalBenchVolume(choice.accent),
          modelId: `communalBench:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "bar_stool") {
        return {
          volume: accentBarStoolVolume(choice.accent),
          modelId: `barStool:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "chair") {
        return {
          volume: accentChairVolume(choice.accent),
          modelId: `chair:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "sofa") {
        return {
          volume: accentSofaVolume(choice.accent),
          modelId: `sofa:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
      if (prop.object === "armchair") {
        return {
          volume: accentArmchairVolume(choice.accent),
          modelId: `armchair:${choice.accent}`,
          accent: choice.accent,
          seed: choice.seed,
          decorVariant: null,
        };
      }
    }
  }
  // Decor variant families (plants, furniture contents, soft clutter): same
  // envelope/footprint/SOLID semantics as the base object; decoration only.
  const decor = resolveDecorVariant(prop, fixtures);
  if (decor) {
    return {
      volume: decor.volume,
      modelId: decor.modelId,
      accent: null,
      seed: null,
      decorVariant: decor.choice,
    };
  }
  const model = requiredModel(prop.object);
  return { volume: model.volume, modelId: model.id, accent: null, seed: null, decorVariant: null };
}

/**
 * Compose the full native 3200×1800 layout-v2 map: baked backdrop layers,
 * connecting-door cue + wayfinding decals, and every non-wall fixture prop as
 * a depth-sorted voxel volume in deterministic fixture order. Accent
 * variants reuse identical footprints/heights (decoration only). Tabletop
 * props sit at `tabletopZ(support)` — one full voxel layer above the support.
 */
export function composeStackMap(
  doc: MapDoc,
  fixtures: LayoutFixtures,
  images: WorldBakedImages,
  opts: ComposedMapOptions = {}
): ComposedMap {
  if (doc.size.w !== fixtures.size.w || doc.size.h !== fixtures.size.h) {
    throw new RangeError(
      MAP_ASSET_ERRORS.fixturesMapSizeMismatch(
        fixtures.size.w,
        fixtures.size.h,
        doc.size.w,
        doc.size.h
      )
    );
  }
  const backdrop = createPixelBuffer(doc.size.w, doc.size.h, 0);
  paintStackBackdrop(backdrop, doc, fixtures, images, {
    background: opts.background ?? "paperShade",
    allowPending: opts.allowPending === true,
  });
  if (opts.wayfinding !== false) {
    paintWayfindingAndDoorCue(backdrop, fixtures, images);
  }

  const scene = createStackScene(doc.size.w, doc.size.h, { shadows: false });
  const props: ComposedProp[] = [];
  const wallFixtures: PropFixture[] = [];
  const propById = new Map(fixtures.props.map((p) => [p.id, p]));
  const accents = new Map<string, AccentKey>();
  const volumeByProp = new Map<string, BuiltVolume>();

  // Resolve props in fixture order; supports may precede or follow their
  // tabletop dependants, so support volume lookup uses the shared kit model
  // height (supports are not accented so height is invariant).
  const supportHeight = (prop: PropFixture): number => {
    if (!prop.support) return 0;
    const support = propById.get(prop.support);
    if (!support) throw new Error(MAP_RUNTIME_ERRORS.unknownPropSupport(prop.id, prop.support));
    const chosen = volumeByProp.get(support.id) ?? accentVariant(support, fixtures, opts.accents !== false).volume;
    return chosen.h;
  };

  for (const prop of fixtures.props) {
    if (prop.surface === "wall") {
      wallFixtures.push(prop);
      continue;
    }
    const chosen = accentVariant(prop, fixtures, opts.accents !== false);
    volumeByProp.set(prop.id, chosen.volume);
    if (chosen.accent) accents.set(prop.id, chosen.accent);

    let z = 0;
    if (prop.surface === "tabletop") {
      if (prop.lift !== TABLETOP_LIFT) {
        throw new Error(
          MAP_RUNTIME_ERRORS.tabletopLiftMismatch(prop.id, TABLETOP_LIFT, prop.lift)
        );
      }
      // supportHeight returns the support volume height (top layer + 1), which
      // tabletopZ keeps as the +1-layer placement z.
      z = tabletopZ(supportHeight(prop));
    } else if (prop.lift !== 0) {
      throw new Error(MAP_RUNTIME_ERRORS.groundLiftUnexpected(prop.id, prop.lift));
    }
    scene.place(prop.id, chosen.volume, prop.x, prop.y, {
      z,
      yaw: prop.yaw,
      radius: 8,
      liftBottomOutline: prop.surface === "tabletop",
    });
    props.push({
      prop,
      modelId: chosen.modelId,
      volume: chosen.volume,
      accent: chosen.accent,
      accentSeed: chosen.seed,
      decorVariant: chosen.decorVariant,
      z,
      yaw: prop.yaw,
    });
  }

  const seats = buildSeatRegistry(fixtures);
  const wallOcclusion = createWallOcclusionMap(
    doc.size.w,
    doc.size.h,
    wallOccluderFaces(doc)
  );
  const composed: ComposedMap = {
    doc,
    fixtures,
    backdrop,
    scene,
    props,
    wallFixtures,
    accents,
    seats,
    wallOcclusion,
    render: () => scene.renderFrame(backdrop),
  };
  return composed;
}

/** Compose cache telemetry: unique volumes, lazily baked yaw directions and
 * cumulative hit/miss counters for cache diagnostics. */
export function composedCacheStats(map: ComposedMap): ComposedCacheStats {
  const volumes = new Set<BuiltVolume>();
  for (const p of map.props) volumes.add(p.volume);
  let bakedDirections = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  const uniqueCaches = new Set<ReturnType<typeof cacheFor>>();
  for (const vol of volumes) {
    const cache = cacheFor(vol);
    if (uniqueCaches.has(cache)) continue;
    uniqueCaches.add(cache);
    const stats = cache.stats();
    bakedDirections += stats.misses;
    cacheHits += stats.hits;
    cacheMisses += stats.misses;
  }
  return {
    uniqueVolumes: volumes.size,
    bakedDirections,
    cacheHits,
    cacheMisses,
  };
}

/** Crop a composed frame to a native rect (1× pixels) and optionally integer-scale. */
export function composeRegionFrame(
  map: ComposedMap,
  rect: Rect,
  scale = 1
): PixelBuffer {
  const frame = map.render();
  const cropped = cropPixelBuffer(frame, rect);
  return scale === 1 ? cropped : scalePixelBuffer(cropped, scale);
}

/** Sum a quick deterministic fingerprint of the accent map, useful for tests. */
export function accentFingerprint(map: ComposedMap): string {
  return [...map.accents.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, accent]) => `${id}:${accent}`)
    .join("|");
}
