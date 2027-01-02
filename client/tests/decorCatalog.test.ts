// decor catalogue foundations: plant matrix, new pantry &
// tabletop models, variant families/envelopes, deterministic assignment and
// baked wall-art atlas cell locks.

import { describe, expect, test } from "vitest";
import {
  BOOKSHELF_STYLES,
  CABINET_STYLES,
  KIT,
  LAMP_STYLES,
  MUG_FINISHES,
  PAPER_STYLES,
  PLANT_SPECIES,
  PLANT_VARIANTS,
  POT_GLAZES,
  VASE_FLORALS,
  WALL_ART_CELLS,
  BOARD_VARIANT_CELLS,
  WALL_LIFE_CELLS,
  WALL_LIFE_ATLAS,
  BOARD_VARIANTS_ATLAS,
  auditPixelBuffer,
  createPixelBuffer,
  createStackScene,
  fillRect,
  packToken,
  decorVariantAssignments,
  decorVariantVolumesForObject,
  kitByObject,
  resolveDecorVariant,
  resolveWallArt,
  variantFamilyForObject,
} from "../src/map/stack";
import { PLANT_LIMITS, plantVolume } from "../src/map/stack/decorModels";
import * as decorModels from "../src/map/stack/decorModels";
import {
  resolveExpandedGroundVolume,
  resolveExpandedTabletopVolume,
} from "../src/map/stack/podDecorExpandedModels";
import { PLY2D } from "../src/map/stack/vendor/ply2d";
import { POD_DECOR_CATALOG } from "../src/contracts/pod-decor.generated";
import { readBakedWorldMetaForTest } from "./helpers/bakedWorld";
import type { LayoutFixtures, PropFixture } from "../src/map/stack/layoutFixtures";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..");
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

const EXPECTED_PLANT_COUNT = PLANT_SPECIES.length * POT_GLAZES.length; // 8×4 matrix per size

describe("botanical library — plant matrix", () => {
  test("eight distinct silhouettes × four pot glazes across both fixed envelopes", () => {
    expect(PLANT_SPECIES).toEqual([
      "fig", "snake", "fern", "vine", "rosette", "column", "bloom", "herb",
    ]);
    expect(POT_GLAZES).toEqual(["clay", "blush", "denim", "celadon"]);
    expect(PLANT_VARIANTS.length).toBe(EXPECTED_PLANT_COUNT);
    expect(new Set(PLANT_VARIANTS).size).toBe(EXPECTED_PLANT_COUNT);

    for (const large of [false, true]) {
      const lim = large ? PLANT_LIMITS.large : PLANT_LIMITS.small;
      const base = large ? KIT.plantLarge : KIT.plantSmall;
      const silhouetteSignatures = new Set<string>();
      for (const species of PLANT_SPECIES) {
        const volumeSig: string[] = [];
        for (const glaze of POT_GLAZES) {
          const vol = plantVolume(species, glaze, large);
          expect(vol.w).toBe(lim.w);
          expect(vol.l).toBe(lim.l);
          expect(vol.h).toBe(lim.h);
          expect(vol.w).toBe(base.footprint.w);
          expect(vol.l).toBe(base.footprint.h);
          expect(vol.occCount).toBeGreaterThan(0);
          // XY silhouette signature (any occupied z per column)
          const bits: number[] = [];
          for (let y = 0; y < vol.l; y++) {
            for (let x = 0; x < vol.w; x++) {
              let hit = 0;
              for (let z = 0; z < vol.h; z++) {
                if (vol.occ[z * vol.strideZ + y * vol.w + x]) { hit = 1; break; }
              }
              bits.push(hit);
            }
          }
          volumeSig.push(bits.join(""));
        }
        // All four pot glazes reuse the species silhouette then recolor it.
        expect(new Set(volumeSig).size, `${species} silhouette invariant across glazes`).toBe(1);
        silhouetteSignatures.add(volumeSig[0]);
      }
      // Eight visibly distinct top-down silhouettes per size, not colour-only swaps.
      expect(silhouetteSignatures.size).toBe(PLANT_SPECIES.length);
    }
  });

  test("all variant family volumes preserve base object envelope and non-empty normals", () => {
    const families = [
      ["plant_small", PLANT_VARIANTS],
      ["plant_large", PLANT_VARIANTS],
      ["bookshelf", BOOKSHELF_STYLES],
      ["cabinet", CABINET_STYLES],
      ["floor_lamp", LAMP_STYLES],
      ["mug", MUG_FINISHES],
      ["paper", PAPER_STYLES],
      ["flower_vase", VASE_FLORALS],
      ["coffee_machine", ["steam", "brew"]],
      ["pastry_case", ["croissant", "berry"]],
      ["bin", ["waste", "recycle", "compost"]],
    ] as const;
    for (const [object, pool] of families) {
      const spec = variantFamilyForObject(object);
      expect(spec, object).not.toBeNull();
      expect(spec!.pool).toEqual(pool);
      const volumes = decorVariantVolumesForObject(object);
      expect(volumes.map((v) => v.choice)).toEqual([...pool]);
      const base = kitByObject(object);
      expect(base, `${object} base kit`).toBeDefined();
      for (const { choice, volume } of volumes) {
        expect(volume.w, `${object}:${choice} w`).toBe(base!.footprint.w);
        expect(volume.l, `${object}:${choice} l`).toBe(base!.footprint.h);
        expect(volume.h, `${object}:${choice} h`).toBeGreaterThan(1);
        expect(volume.h, `${object}:${choice} h`).toBeLessThanOrEqual(56);
        expect(volume.occCount, `${object}:${choice} occupied`).toBeGreaterThan(0);
        expect(volume.vNorm, `${object}:${choice} normals`).not.toBeNull();
      }
    }
  });
});

describe("new pantry / utility / tabletop catalogue models", () => {
  test("new objects use explicit footprints, surfaces, solidity and lift", () => {
    const expected: Array<[string, string, "ground" | "tabletop", boolean, number, number]> = [
      ["vendingMachine", "vending_machine", "ground", true, 30, 18],
      ["retroFridge", "retro_fridge", "ground", true, 28, 18],
      ["lowCoffeeStation", "low_coffee_station", "ground", true, 44, 18],
      ["recyclingStation", "recycling_station", "ground", true, 26, 16],
      ["parcelStack", "parcel_stack", "ground", true, 20, 16],
      ["servingTray", "serving_tray", "tabletop", false, 24, 14],
      ["pastryDome", "pastry_dome", "tabletop", false, 18, 14],
      ["jarSet", "jar_set", "tabletop", false, 18, 10],
      ["bottleSet", "bottle_set", "tabletop", false, 10, 8],
      ["fruitBowl", "fruit_bowl", "tabletop", false, 14, 12],
      ["breadBasket", "bread_basket", "tabletop", false, 14, 12],
      ["notebook", "notebook", "tabletop", false, 14, 12],
      ["bookStack", "book_stack", "tabletop", false, 14, 12],
      ["penCup", "pen_cup", "tabletop", false, 8, 8],
      ["cardHolder", "card_holder", "tabletop", false, 10, 8],
      ["deskBell", "desk_bell", "tabletop", false, 8, 8],
      ["tablet", "tablet", "tabletop", false, 22, 14],
      ["bistroTable", "bistro_table", "ground", true, 64, 30],
      ["coffeeCart", "coffee_cart", "ground", true, 60, 30],
      ["menuEasel", "menu_easel", "ground", true, 18, 16],
      ["topiaryTree", "topiary_tree", "ground", true, 24, 20],
      ["ficusTree", "ficus_tree", "ground", true, 34, 26],
      ["sleepingCat", "sleeping_cat", "ground", true, 28, 18],
      ["barReturn", "bar_return", "ground", true, 40, 136],
      ["cashRegister", "cash_register", "tabletop", false, 14, 10],
      ["sideTable", "side_table", "ground", true, 30, 24],
      ["gardenBench", "garden_bench", "ground", false, 108, 26],
      ["communalTable", "communal_table", "ground", true, 240, 48],
      ["communalBench", "communal_bench", "ground", false, 228, 16],
      ["highTable", "high_table", "ground", true, 52, 24],
      ["barStool", "bar_stool", "ground", false, 18, 16],
      ["monitorWide", "monitor_wide", "tabletop", false, 34, 9],
      ["monitorDual", "monitor_dual", "tabletop", false, 44, 10],
      ["allInOne", "all_in_one", "tabletop", false, 28, 9],
      ["laptopAir", "laptop_air", "tabletop", false, 28, 15],
      ["keyboardCompact", "keyboard_compact", "tabletop", false, 22, 6],
      ["mouse", "mouse", "tabletop", false, 6, 7],
      ["mouseSlim", "mouse_slim", "tabletop", false, 7, 6],
    ];
    for (const [id, object, surface, solid, w, h] of expected) {
      const model = (KIT as Record<string, typeof KIT.mug>)[id];
      expect(model, id).toBeDefined();
      expect(model.object).toBe(object);
      expect(model.surface).toBe(surface);
      expect(model.solid).toBe(solid);
      expect(model.footprint).toEqual({ w, h });
      expect(model.volume.w).toBe(w);
      expect(model.volume.l).toBe(h);
      expect(model.volume.occCount).toBeGreaterThan(0);
      expect(model.volume.h).toBeLessThanOrEqual(56);
      expect(model.lift).toBe(surface === "tabletop" ? 1 : 0);
      expect(kitByObject(object)?.id).toBe(id);
    }
  });
});

describe("plant matrix render gate", () => {
  test("the full 8×4 small-plant matrix renders hard-pixel, deterministic and palette-safe", () => {
    const W = 460;
    const H = 200;
    const backdrop = createPixelBuffer(W, H, 0);
    fillRect(backdrop, 0, 0, W, H, packToken("floorA"));
    const scene = createStackScene(W, H, { shadows: false });
    POT_GLAZES.forEach((glaze, r) => {
      PLANT_SPECIES.forEach((species, c) => {
        scene.place(`${species}:${glaze}`, plantVolume(species, glaze, false), 28 + c * 56, 40 + r * 46, {
          z: 0,
        });
      });
    });
    const frame = scene.renderFrame(backdrop);
    const audit = auditPixelBuffer(frame);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.distinctColors).toBeGreaterThan(20);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    expect(scene.list().length).toBe(32);
  });
});

describe("deterministic variant resolver", () => {
  test("assignments are stable, valid for every fixture prop, and strong anti-repeat", () => {
    const a = decorVariantAssignments(FIXTURES);
    const b = decorVariantAssignments(FIXTURES);
    expect(a).toBe(b);
    const clone = JSON.parse(JSON.stringify(FIXTURES)) as LayoutFixtures;
    const c = decorVariantAssignments(clone);
    expect([...c.entries()].sort()).toEqual([...a.entries()].sort());

    // Every family prop gets a pool member; zero-collision explicit values are honoured.
    for (const prop of FIXTURES.props) {
      const spec = variantFamilyForObject(prop.object);
      if (!spec) continue;
      const choice = a.get(prop.id);
      expect(choice, prop.id).toBeDefined();
      expect(spec.pool).toContain(choice);
      const resolved = resolveDecorVariant(prop, FIXTURES)!;
      expect(resolved.family).toBe(spec.family);
      expect(resolved.choice).toBe(choice);
      expect(resolved.modelId).toBe(`${prop.object}:${choice}`);
      const quarterTurn = prop.object === "bookshelf" && Math.abs(Math.sin(prop.yaw)) > 0.5;
      expect(resolved.volume.w).toBe(quarterTurn ? prop.h : prop.w);
      expect(resolved.volume.l).toBe(quarterTurn ? prop.w : prop.h);
    }

    // No two plants in the same room share an exact species+glaze combination.
    const plants = FIXTURES.props.filter((p) => p.surface === "ground" && p.object.startsWith("plant_"));
    for (const zone of new Set(plants.map((p) => p.zone))) {
      for (const object of ["plant_small", "plant_large"]) {
        const choices = plants
          .filter((p) => p.zone === zone && p.object === object)
          .map((p) => a.get(p.id)!);
        expect(new Set(choices).size, `${zone} ${object} distinct variants`).toBe(choices.length);
      }
    }
    // Adjacent west/south pod plants avoid identical silhouettes.
    for (const terrace of [1, 7]) {
      for (let n = terrace; n < terrace + 5; n++) {
        const ca = a.get(`pod${n}_plant`)!;
        const cb = a.get(`pod${n + 1}_plant`)!;
        expect(ca.split(":")[0], `pod${n}/${n + 1} adjacent silhouette`).not.toBe(cb.split(":")[0]);
      }
    }
    // Neighbouring offices differ: samples across families actually vary globally.
    for (const object of ["mug", "paper", "flower_vase", "bookshelf"]) {
      const pool = new Set(FIXTURES.props.filter((p) => p.object === object).map((p) => a.get(p.id)!));
      expect(pool.size, `${object} realised variety`).toBeGreaterThanOrEqual(2);
    }
  });

  test("explicit overrides win and invalid variants fail loudly", () => {
    const fixtures = JSON.parse(JSON.stringify(FIXTURES)) as LayoutFixtures;
    const target = fixtures.props.find((p) => p.id === "pod1_plant")!;
    target.variant = "herb:celadon";
    const resolved = resolveDecorVariant(target, fixtures)!;
    expect(resolved.choice).toBe("herb:celadon");
    expect(Buffer.compare(Buffer.from(resolved.volume.occ), Buffer.from(plantVolume("herb", "celadon", false).occ))).toBe(0);

    const bad = JSON.parse(JSON.stringify(FIXTURES)) as LayoutFixtures;
    bad.props.find((p) => p.id === "pod2_plant")!.variant = "unicorn:rainbow";
    expect(() => decorVariantAssignments(bad)).toThrow(/not in \[/);
    expect(() => resolveDecorVariant({ ...target, id: "synthetic_mug_test", object: "mug", variant: "loud" } as PropFixture, fixtures)).toThrow(/not in \[/);
    // non-family object resolves to null
    expect(resolveDecorVariant(FIXTURES.props.find((p) => p.id === "pod1_desk")!, FIXTURES)).toBeNull();
  });
});

describe("wall-life and board content atlases", () => {
  test("baked atlas metadata locks worldAssets cell tables", () => {
    const wallMeta = readBakedWorldMetaForTest("wallLife");
    const boardMeta = readBakedWorldMetaForTest("boardVariants");
    expect(wallMeta.atlas).toEqual(WALL_LIFE_ATLAS);
    expect(boardMeta.atlas).toEqual(BOARD_VARIANTS_ATLAS);
    const wallCells = (wallMeta.cells as Array<Record<string, unknown>>).map((c) => ({
      id: c.id, object: c.object, variant: c.variant, cell: { x: c.x, y: c.y, w: c.w, h: c.h },
    }));
    expect(wallCells).toEqual(WALL_LIFE_CELLS.map((c) => ({ ...c, cell: { ...c.cell } })));
    const boardCells = (boardMeta.cells as Array<Record<string, unknown>>).map((c) => ({
      id: c.id, object: c.object, variant: c.variant, cell: { x: c.x, y: c.y, w: c.w, h: c.h },
    }));
    expect(boardCells).toEqual(BOARD_VARIANT_CELLS.map((c) => ({ ...c, cell: { ...c.cell } })));
    // no overlap between cells, every cell inside its atlas
    for (const [cells, atlas] of [[WALL_LIFE_CELLS, WALL_LIFE_ATLAS], [BOARD_VARIANT_CELLS, BOARD_VARIANTS_ATLAS]] as const) {
      for (const c of cells) {
        expect(c.cell.x + c.cell.w).toBeLessThanOrEqual(atlas.width);
        expect(c.cell.y + c.cell.h).toBeLessThanOrEqual(atlas.height);
      }
      for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i].cell, b = cells[j].cell;
        const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlap, `${cells[i].id} vs ${cells[j].id}`).toBe(false);
      }
    }
    // Four+ wall-art fixture families plus original plaques; classic fallback stays classic.
    const objects = new Set(WALL_ART_CELLS.map((c) => c.object));
    expect(objects.size).toBeGreaterThanOrEqual(5);
    expect(resolveWallArt("wall_clock", "morning")).toEqual({ image: "wallLife", cell: { x: 0, y: 0, w: 24, h: 24 } });
    expect(resolveWallArt("wall_clock")).toEqual({ image: "wallLife", cell: { x: 0, y: 0, w: 24, h: 24 } });
    expect(resolveWallArt("framed_print", "still")?.cell).toEqual({ x: 66, y: 31, w: 20, h: 28 });
    expect(resolveWallArt("wall_plaque", "espresso")?.image).toBe("wallLife");
    expect(resolveWallArt("whiteboard", "flow")).toEqual({ image: "boardVariants", cell: { x: 94, y: 0, w: 90, h: 28 } });
    expect(resolveWallArt("whiteboard")).toEqual({ image: "whiteboard" });
    expect(resolveWallArt("menu_board", "pastry")).toEqual({ image: "boardVariants", cell: { x: 64, y: 32, w: 60, h: 30 } });
    expect(resolveWallArt("menu_board")).toEqual({ image: "menuBoard" });
    expect(resolveWallArt("window")).toEqual({ image: "window" });
    expect(resolveWallArt("unknown_object")).toBeNull();
  });

  test("voxel models stay within their declared volume bounds without fillBox clamping", () => {
    const origCreateVolume = PLY2D.createVolume;
    const oob: string[] = [];
    let label = "";
    PLY2D.createVolume = function (w: number, l: number, h: number) {
      const vol = origCreateVolume.call(this, w, l, h);
      const origFillBox = vol.fillBox.bind(vol);
      vol.fillBox = (x0, y0, z0, x1, y1, z1, ...rest) => {
        const loX = Math.min(x0, x1);
        const hiX = Math.max(x0, x1);
        const loY = Math.min(y0, y1);
        const hiY = Math.max(y0, y1);
        const loZ = Math.min(z0, z1);
        const hiZ = Math.max(z0, z1);
        if (loX < 0 || loY < 0 || loZ < 0 || hiX >= w || hiY >= l || hiZ >= h) {
          oob.push(`${label}: (${w},${l},${h}) box(${x0},${y0},${z0},${x1},${y1},${z1})`);
        }
        return origFillBox(x0, y0, z0, x1, y1, z1, ...rest);
      };
      return vol;
    };
    try {
      for (const [id, def] of Object.entries(POD_DECOR_CATALOG.objects)) {
        label = id;
        if (def.surface === "ground") {
          resolveExpandedGroundVolume(id);
        } else if (def.surface === "tabletop") {
          resolveExpandedTabletopVolume(id);
        }
      }
      label = "parcelStackVolume";
      decorModels.parcelStackVolume();
    } finally {
      PLY2D.createVolume = origCreateVolume;
    }
    expect(oob).toEqual([]);
  });
});
