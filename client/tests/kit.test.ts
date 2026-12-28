// Core voxel kit tests: catalogue/shape contracts, normals, layout-v2
// footprint parity, chair backrest fix, tabletop +1 lift, unused Character
// volumes, palette cap + hard pixels in a real rendered kitchen-sink scene.

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ALL_KIT_MODELS,
  GROUND_KIT_MODELS,
  KIT,
  SUPPORT_MODEL_IDS,
  TABLETOP_KIT_MODELS,
  TABLETOP_LIFT,
  auditPixelBuffer,
  box,
  cacheFor,
  createPixelBuffer,
  createStackScene,
  fillRect,
  kitByObject,
  lowestOccupiedLayer,
  highestOccupiedLayer,
  model,
  packToken,
  paintWoodFloor,
  scalePixelBuffer,
  tabletopZ,
  turntableSizeFor,
  type BuiltVolume,
  type KitModel,
  type LayoutFixtures,
  type PropFixture,
} from "../src/map/stack";
import { assertPaletteLocked } from "./helpers/paletteAssert";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const ROOT = resolve(__dirname, "..", "..");
const IMAGES = loadBakedWorldImagesForTest(["wood"]);
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

function occupied(vol: BuiltVolume, x: number, y: number, z: number): boolean {
  return vol.occ[z * vol.strideZ + y * vol.w + x] !== 0;
}

describe("kit catalogue and layout-v2 footprint parity", () => {
  test("exports the full core furniture/decor set incl. coffee-shop family", () => {
    const required = [
      "desk", "deskTall", "deskBank", "monitor", "monitorWide", "monitorDual", "allInOne",
      "keyboard", "keyboardCompact", "mouse", "mouseSlim", "mug", "paper",
      "laptop", "laptopAir", "chair", "stool", "meetingTable", "longTable", "cafeTable",
      "coffeeTable", "bistroTable", "sofa", "loungeSofa", "armchair", "receptionDesk",
      "counterBar", "coffeeMachine", "pastryCase", "cupStack", "flowerVase",
      "plantLarge", "plantSmall", "floorLamp", "cabinet", "bookshelf",
      "waterCooler", "bin", "loungeBench", "benchPlanter", "gardenBench", "receptionKiosk", "signStand", "stageScreen",
      "vendingMachine", "retroFridge", "lowCoffeeStation", "recyclingStation", "parcelStack",
      "servingTray", "pastryDome", "jarSet", "bottleSet", "fruitBowl", "breadBasket",
      "notebook", "bookStack", "penCup", "cardHolder", "deskBell", "tablet",
      "coffeeCart", "menuEasel", "topiaryTree", "ficusTree", "sleepingCat",
      "barReturn", "communalTable", "communalBench", "highTable", "barStool",
      "cashRegister", "sideTable", "fountain",
    ];
    for (const id of required) {
      expect((KIT as Record<string, KitModel>)[id], id).toBeDefined();
    }
    expect(ALL_KIT_MODELS.length).toBe(required.length);
    expect(GROUND_KIT_MODELS.length + TABLETOP_KIT_MODELS.length).toBe(ALL_KIT_MODELS.length);
    expect(GROUND_KIT_MODELS.length).toBeGreaterThanOrEqual(25);
    expect(TABLETOP_KIT_MODELS.length).toBeGreaterThanOrEqual(9);
    expect(new Set(ALL_KIT_MODELS.map((m) => m.id)).size).toBe(ALL_KIT_MODELS.length);
    expect(new Set(ALL_KIT_MODELS.map((m) => m.object)).size).toBe(ALL_KIT_MODELS.length);
  });

  test("every layout-v2 ground/tabletop prop object is covered by the kit with exact footprint", () => {
    const fixtureObjects = new Map<string, PropFixture>();
    for (const prop of FIXTURES.props) {
      if (prop.surface === "wall") continue;
      if (!fixtureObjects.has(prop.object)) fixtureObjects.set(prop.object, prop);
    }
    const covered = new Set<string>();
    for (const [objectName, prop] of fixtureObjects) {
      const kit = kitByObject(objectName);
      expect(kit, `kit model for layout object ${objectName}`).toBeDefined();
      expect(kit!.surface).toBe(prop.surface);
      expect(kit!.solid).toBe(prop.solid);
      expect(kit!.lift).toBe(prop.lift);
      expect(kit!.footprint).toEqual({ w: prop.w, h: prop.h });
      expect(kit!.volume.w).toBe(prop.w);
      expect(kit!.volume.l).toBe(prop.h);
      covered.add(kit!.id);
    }
    // Exactly the 27 layout-v2 prop objects are covered by kit entries
    // (the remaining kit models are additive hall/coffee/variant pieces);
    // floor_lamp joins the fixture catalogue with the density-pass lounges.
    const layoutCovered = ALL_KIT_MODELS.filter((m) => fixtureObjects.has(m.object));
    expect(layoutCovered.map((m) => m.id).sort()).toEqual([...covered].sort());
    expect(covered.size).toBe(fixtureObjects.size);
    expect(covered.size).toBeGreaterThanOrEqual(27);
    // Every object name resolves uniquely (kitByObject never guesses).
    expect(ALL_KIT_MODELS.filter((m) => kitByObject(m.object) === m).length).toBe(
      ALL_KIT_MODELS.length
    );
  });

  test("every model declares a positive footprint matching its volume plan footprint", () => {
    for (const m of ALL_KIT_MODELS) {
      expect(m.footprint.w, `${m.id} footprint w`).toBeGreaterThan(0);
      expect(m.footprint.h, `${m.id} footprint h`).toBeGreaterThan(0);
      expect(m.footprint.w, `${m.id} w`).toBe(m.volume.w);
      expect(m.footprint.h, `${m.id} l`).toBe(m.volume.l);
      expect(m.volume.h, `${m.id} height vs 56px avatar`).toBeGreaterThan(1);
      expect(m.volume.h, `${m.id} height vs 56px avatar`).toBeLessThanOrEqual(56);
      expect(m.surface === "tabletop" ? m.lift : 0).toBe(m.lift);
      if (m.surface === "tabletop") expect(m.solid).toBe(false);
      else expect(typeof m.solid).toBe("boolean");
    }
  });

  test("Character voxel volumes are absent from the kit", () => {
    for (const m of ALL_KIT_MODELS) {
      expect(m.id).not.toMatch(/hero|character|avatar|person/i);
      expect(m.object).not.toMatch(/hero|character|avatar|person/i);
    }
    const holders = GROUND_KIT_MODELS.filter((m) => m.solid).map((m) => m.footprint);
    expect(holders.length).toBeGreaterThan(0);
    expect(holders.length).toBeLessThan(GROUND_KIT_MODELS.length);
    // No model lookup for a character-like prop.
    expect(kitByObject("hero")).toBeUndefined();
    expect(kitByObject("character")).toBeUndefined();
  });

  test("layout-v2 door and seat stand-point clearances stay free of kit footprints", () => {
    const doorClearances = FIXTURES.doors.flatMap((door) => [door.inside, door.outside]);
    for (const prop of FIXTURES.props) {
      if (prop.surface !== "ground") continue;
      for (const clearance of doorClearances) {
        const overlaps = !(
          clearance.x + clearance.w <= prop.rect.x ||
          prop.rect.x + prop.rect.w <= clearance.x ||
          clearance.y + clearance.h <= prop.rect.y ||
          prop.rect.y + prop.rect.h <= clearance.y
        );
        expect(overlaps, `${prop.id} intrudes a door clearance`).toBe(false);
      }
      for (const seat of FIXTURES.seats) {
        const insideFootprint =
          seat.standX >= prop.rect.x &&
          seat.standX < prop.rect.x + prop.rect.w &&
          seat.standY >= prop.rect.y &&
          seat.standY < prop.rect.y + prop.rect.h;
        expect(insideFootprint, `${prop.id} covers stand point of ${seat.id}`).toBe(false);
      }
    }
  });

  test("refined furniture and computer-library proportions stay coherent", () => {
    // Seating-reference proportions: meeting tables and workstation banks are
    // sized to their seats rather than oversized sheets; computer envelopes are
    // tailored per configuration while plants sit below chair/helf heights.
    expect(KIT.meetingTable.footprint).toEqual({ w: 132, h: 48 });
    expect(KIT.deskBank.footprint).toEqual({ w: 196, h: 48 });
    expect(KIT.longTable.footprint).toEqual({ w: 320, h: 56 });
    expect(KIT.desk.volume.h).toBe(22);
    expect(KIT.plantLarge.volume.h).toBe(36);
    expect(KIT.plantSmall.volume.h).toBe(22);
    const computers: Array<[keyof typeof KIT, string, number, number]> = [
      ["monitor", "monitor", 24, 9],
      ["monitorWide", "monitor_wide", 34, 9],
      ["monitorDual", "monitor_dual", 44, 10],
      ["allInOne", "all_in_one", 28, 9],
      ["laptop", "laptop", 28, 16],
      ["laptopAir", "laptop_air", 28, 15],
      ["keyboard", "keyboard", 26, 7],
      ["keyboardCompact", "keyboard_compact", 22, 6],
      ["mouse", "mouse", 6, 7],
      ["mouseSlim", "mouse_slim", 7, 6],
    ];
    const displaySigs = new Set<string>();
    for (const [key, object, w, h] of computers) {
      const m = KIT[key];
      expect(m.object).toBe(object);
      expect(m.surface).toBe("tabletop");
      expect(m.lift).toBe(1);
      expect(m.footprint).toEqual({ w, h });
      expect(m.volume.w).toBe(w);
      expect(m.volume.l).toBe(h);
      if (key === "monitor" || key === "monitorWide" || key === "monitorDual" || key === "allInOne") {
        let sig = "";
        for (let z = 0; z < m.volume.h; z++) {
          for (let y = 0; y < m.volume.l; y++) {
            for (let x = 0; x < m.volume.w; x++) {
              if (m.volume.occ[z * m.volume.strideZ + y * m.volume.w + x]) sig += `${x},${y},${z};`;
            }
          }
        }
        displaySigs.add(sig);
      }
    }
    expect(displaySigs.size).toBe(4); // compact, widescreen, dual, all-in-one silhouettes
  });

  test("café reference assets: oval pedestal table, cart, easel, topiary, ficus and cat keep hard-pixel envelopes", () => {
    const expected: Array<[keyof typeof KIT, string, number, number, number]> = [
      ["bistroTable", "bistro_table", 64, 30, 14],
      ["coffeeCart", "coffee_cart", 60, 30, 42],
      ["menuEasel", "menu_easel", 18, 16, 32],
      ["topiaryTree", "topiary_tree", 24, 20, 36],
      ["ficusTree", "ficus_tree", 34, 26, 42],
      ["sleepingCat", "sleeping_cat", 28, 18, 4],
    ];
    for (const [key, object, w, h, vh] of expected) {
      const m = KIT[key];
      expect(m.object).toBe(object);
      expect(m.surface).toBe("ground");
      expect(m.solid).toBe(true);
      expect(m.footprint).toEqual({ w, h });
      expect(m.volume.w).toBe(w);
      expect(m.volume.l).toBe(h);
      expect(m.volume.h).toBe(vh);
      expect(highestOccupiedLayer(m.volume)).toBe(vh - 1);
    }
    // Bistro table is a true rounded pedestal silhouette: top-plane corners are
    // cut away while the weight-bearing centre is solid and the pedestal base
    // is narrower than the 64×30 top.
    const bt = KIT.bistroTable.volume;
    expect(occupied(bt, 0, 0, 13)).toBe(false);
    expect(occupied(bt, 63, 29, 13)).toBe(false);
    expect(occupied(bt, 31, 14, 13)).toBe(true);
    expect(occupied(bt, 32, 15, 13)).toBe(true);
    expect(occupied(bt, 31, 14, 0)).toBe(true);
    // Coarse height/colour hierarchy: topiary matches cabinet/bookshelf tier
    // (36), ficus matches floor lamp (42), cart stays below vending (46).
    expect(KIT.topiaryTree.volume.h).toBe(KIT.bookshelf.volume.h);
    expect(KIT.ficusTree.volume.h).toBe(KIT.floorLamp.volume.h);
    expect(KIT.coffeeCart.volume.h).toBeLessThan(KIT.vendingMachine.volume.h);
    // Burning to distinct colour/geometry signatures (no duplicate shapes).
    const shapeSigs = expected.map(([key]) => {
      const v = KIT[key].volume;
      let sig = "";
      for (let i = 0; i < v.occ.length; i++) if (v.occ[i]) sig += `${i},${v.occ[i]};`;
      return sig;
    });
    expect(new Set(shapeSigs).size).toBe(expected.length);
  });

  test("new hall/coffee pieces declare their own advisory footprints", () => {
    const extras: Array<[string, number, number]> = [
      ["deskTall", 84, 34],
      ["loungeSofa", 92, 32],
      ["floorLamp", 18, 16],
      ["bin", 14, 14],
      ["loungeBench", 96, 28],
      ["benchPlanter", 184, 28],
      ["gardenBench", 108, 26],
      ["fountain", 92, 68],
      ["receptionKiosk", 28, 18],
      ["signStand", 18, 8],
      ["stageScreen", 120, 10],
      ["vendingMachine", 30, 18],
      ["retroFridge", 28, 18],
      ["lowCoffeeStation", 44, 18],
      ["recyclingStation", 26, 16],
      ["parcelStack", 20, 16],
      ["bistroTable", 64, 30],
      ["coffeeCart", 60, 30],
      ["menuEasel", 18, 16],
      ["topiaryTree", 24, 20],
      ["ficusTree", 34, 26],
      ["sleepingCat", 28, 18],
      ["barReturn", 40, 136],
      ["communalTable", 240, 48],
      ["communalBench", 228, 16],
      ["highTable", 52, 24],
      ["barStool", 18, 16],
      ["sideTable", 30, 24],
    ];
    const passable = new Set(["loungeSofa", "loungeBench", "benchPlanter", "gardenBench", "communalBench", "barStool"]);
    for (const [id, w, h] of extras) {
      const model = (KIT as Record<string, KitModel>)[id];
      expect(model.footprint, id).toEqual({ w, h });
      expect(model.solid, `${id} solid`).toBe(!passable.has(id));
      expect(model.surface, `${id} surface`).toBe("ground");
    }
    // Round pedestal side table cuts away all four top corners (never a rectangular box).
    const st = KIT.sideTable.volume;
    expect(occupied(st, 0, 0, 13)).toBe(false);
    expect(occupied(st, 29, 0, 13)).toBe(false);
    expect(occupied(st, 0, 23, 13)).toBe(false);
    expect(occupied(st, 29, 23, 13)).toBe(false);
    expect(occupied(st, 15, 12, 13)).toBe(true);
    expect(occupied(st, 15, 12, 0)).toBe(true);
  });
});

describe("volume engineering contracts", () => {
  test("every volume built with normals and palette tokens is non-empty and valid", () => {
    for (const m of ALL_KIT_MODELS) {
      const vol = m.volume;
      expect(vol.occCount, `${m.id} occupied voxels`).toBeGreaterThan(0);
      expect(vol.vNorm, `${m.id} normals`).not.toBeNull();
      expect(vol.vNorm!.length, `${m.id} normal array`).toBeGreaterThanOrEqual(vol.occCount * 3);
      expect(vol.occ.length).toBe(vol.w * vol.l * vol.h);
      expect(highestOccupiedLayer(vol)).toBeGreaterThanOrEqual(0);
    }
    // Palette calls reject unknown tokens at build time.
    expect(() => model(2, 2, 2, (b) => box(b, 0, 0, 0, 1, 1, 1, "notAToken" as never))).toThrow(
      /unknown stack palette token/
    );
  });

  test("support surfaces reach the top layer so tabletop items lift exactly +1 layer", () => {
    const supports = SUPPORT_MODEL_IDS.map((id) => (KIT as Record<string, KitModel>)[id]);
    expect(supports.length).toBe(13);
    for (const support of supports) {
      expect(highestOccupiedLayer(support.volume), `${support.id} top layer`).toBe(
        support.volume.h - 1
      );
      expect(tabletopZ(support)).toBe(support.volume.h);
      expect(tabletopZ(support) - (support.volume.h - 1)).toBe(TABLETOP_LIFT);
      expect(tabletopZ(support.volume)).toBe(support.volume.h);
    }
    for (const item of TABLETOP_KIT_MODELS) {
      expect(lowestOccupiedLayer(item.volume), `${item.id} bottom layer`).toBe(0);
    }
    expect(() => tabletopZ(0)).toThrow(/positive integer/);
    expect(() => tabletopZ(1.5)).toThrow(/positive integer/);
  });

  test("office chair backrest is a thin 2-voxel slab on the rear side", () => {
    const chair = KIT.chair.volume;
    // Centre column x=13: backrest (upper layers) occupies only y=3..4.
    for (const z of [14, 16, 20, 22, 23]) {
      expect(occupied(chair, 13, 3, z), `y=3 z=${z}`).toBe(true);
      expect(occupied(chair, 13, 4, z), `y=4 z=${z}`).toBe(true);
      for (const y of [2, 5, 6, 7, 8, 10]) {
        expect(occupied(chair, 13, y, z), `thin backrest y=${y} z=${z}`).toBe(false);
      }
    }
    // Seat cushion exists lower down.
    expect(occupied(chair, 13, 12, 10)).toBe(true);
    expect(chair.h).toBe(24);
  });

  test("models never include a floor-shadow volume or shadow token", () => {
    const kitSource = readFileSync(resolve(__dirname, "../src/map/stack/kit.ts"), "utf8");
    expect(kitSource).not.toMatch(/packToken\(\s*["']shadow/);
    expect(kitSource).not.toMatch(/["']shadow(Hi|Dark)?["']\s*,?\s*(true|false)?\s*\)/);
    for (const m of ALL_KIT_MODELS) {
      expect(m.id).not.toBe("shadow");
      expect(m.object).not.toBe("shadow");
      expect(m.volume.occCount).toBeGreaterThan(0);
    }
  });

  test("all model bakes at yaw 0 fit their auto cache bounds", () => {
    for (const m of ALL_KIT_MODELS) {
      const cache = cacheFor(m.volume);
      const size = turntableSizeFor(m.volume);
      const anchor = size >> 1;
      const sprite = cache.get(0);
      expect(sprite.runCount, `${m.id} runs`).toBeGreaterThan(0);
      expect(sprite.minDx, `${m.id} left clip`).toBeGreaterThan(-anchor);
      expect(sprite.maxDx, `${m.id} right clip`).toBeLessThan(size - anchor);
      expect(sprite.minDy, `${m.id} top clip`).toBeGreaterThan(-anchor);
      expect(sprite.maxDy, `${m.id} bottom clip`).toBeLessThan(size - anchor);
    }
  });
});

describe("kitchen-sink scene render", () => {
  const W = 1320;
  const H = 820;

  function buildKitchenSink(): { scene: ReturnType<typeof createStackScene>; backdrop: ReturnType<typeof createPixelBuffer> } {
    const backdrop = createPixelBuffer(W, H, 0);
    paintWoodFloor(backdrop, IMAGES, { x: 0, y: 0, w: W, h: H });
    const scene = createStackScene(W, H, { shadows: false });
    const placed = new Set<string>();

    const place = (key: keyof typeof KIT, x: number, y: number, z = 0) => {
      const m = KIT[key];
      scene.place(m.id, m.volume, x, y, { z });
      placed.add(m.id);
      return m;
    };
    const placeOn = (
      support: KitModel,
      itemKey: keyof typeof KIT,
      dx: number,
      dy: number
    ) => {
      const item = KIT[itemKey];
      scene.place(item.id, item.volume, supportX + dx, supportY + dy, {
        z: tabletopZ(support),
      });
      placed.add(item.id);
    };
    let supportX = 0;
    let supportY = 0;

    // Row 1 — bar counter with baked tabletop items, training table, desk bank.
    const counter = place("counterBar", 210, 88);
    supportX = 210;
    supportY = 88;
    placeOn(counter, "coffeeMachine", -120, -8);
    placeOn(counter, "pastryCase", -45, -4);
    placeOn(counter, "cupStack", 35, -6);
    placeOn(counter, "flowerVase", 105, 2);
    place("longTable", 560, 92);
    place("deskBank", 930, 92);

    // Row 2 — lounge / reception / meeting / café cluster.
    place("receptionDesk", 110, 230);
    place("meetingTable", 270, 230);
    const cafe = place("cafeTable", 430, 230);
    placeOn(cafe, "laptop", -22, -2);
    place("coffeeTable", 540, 230);
    place("sofa", 650, 230);
    place("loungeSofa", 760, 230);
    place("armchair", 850, 230);
    place("loungeBench", 1000, 230);
    place("benchPlanter", 1165, 230);

    // Row 3 — pod desk with topped desktop, then the rest of the catalogue.
    const desk = place("desk", 100, 365);
    supportX = 100;
    supportY = 365;
    placeOn(desk, "monitor", 0, -5);
    placeOn(desk, "keyboard", 0, 3);
    placeOn(desk, "mug", 23, -3);
    placeOn(desk, "paper", -21, 0);

    let cursorX = 160;
    const rest: Array<keyof typeof KIT> = [
      "deskTall", "chair", "stool", "plantLarge", "plantSmall", "floorLamp",
      "bookshelf", "cabinet", "waterCooler", "receptionKiosk", "bin", "signStand",
      "stageScreen",
    ];
    for (const key of rest) {
      const m = KIT[key];
      const cx = cursorX + m.footprint.w / 2;
      place(key, cx, 365);
      cursorX += m.footprint.w + 22;
    }
    expect(cursorX).toBeLessThan(W);
    let gx = 24;
    let gy = 478;
    let rowDepth = 0;
    for (const model of ALL_KIT_MODELS) {
      if (placed.has(model.id)) continue;
      if (gx + model.footprint.w > W - 24) {
        gx = 24;
        gy += rowDepth + 34;
        rowDepth = 0;
      }
      scene.place(model.id, model.volume, gx + model.footprint.w / 2, gy + model.footprint.h / 2, { z: 0 });
      placed.add(model.id);
      gx += model.footprint.w + 22;
      rowDepth = Math.max(rowDepth, model.footprint.h);
    }
    expect(placed.size).toBe(ALL_KIT_MODELS.length);
    return { scene, backdrop };
  }

  test("every kit model renders as hard-pixel 3D with outlines, dips below 256 colours", () => {
    const { scene, backdrop } = buildKitchenSink();
    const frame = scene.renderFrame(backdrop);
    const audit = auditPixelBuffer(frame);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.opaque).toBe(W * H);
    expect(audit.distinctColors).toBeGreaterThan(24);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    // Rendered prop pixels include baked outline ink from the 16-dir cache.
    let propPixels = 0;
    for (const px of frame.data) {
      if (px !== packToken("floorA") && px !== packToken("wood") && px !== packToken("woodHi")) {
        propPixels++;
      }
    }
    expect(propPixels).toBeGreaterThan(8_000);
    assertPaletteLocked(backdrop, new Set(framesAllowed()));
  });

  test("kitchen-sink render is deterministic across identical scenes", () => {
    const a = buildKitchenSink().scene.renderFrame(buildKitchenSink().backdrop);
    const { scene, backdrop } = buildKitchenSink();
    const b = scene.renderFrame(backdrop);
    const c = scene.renderFrame(backdrop);
    expect(Buffer.compare(Buffer.from(a.data.buffer), Buffer.from(b.data.buffer))).toBe(0);
    expect(Buffer.compare(Buffer.from(b.data.buffer), Buffer.from(c.data.buffer))).toBe(0);
  });

  test("tabletop items are lifted one full voxel layer above their support", () => {
    const Wt = 140;
    const Ht = 100;
    const backdrop = createPixelBuffer(Wt, Ht, 0);
    fillRect(backdrop, 0, 0, Wt, Ht, packToken("floorA"));
    const sceneA = createStackScene(Wt, Ht);
    sceneA.place("desk", KIT.desk.volume, 70, 60, { z: 0 });
    const sittingAtDeskZ = tabletopZ(KIT.desk);
    expect(sittingAtDeskZ).toBe(KIT.desk.volume.h);
    sceneA.place("monitor", KIT.monitor.volume, 70, 55, { z: sittingAtDeskZ });
    const entity = sceneA.get("monitor")!;
    expect(entity.z).toBe(22);
    expect(entity.z - (KIT.desk.volume.h - 1)).toBe(1);

    // Shadows disabled on scene objects: no floor-shadow sprite flag.
    expect(entity.shadow).toBe(false);
    expect(sceneA.get("desk")!.shadow).toBe(false);
  });

  test("integer preview scaling of the kitchen sink preserves hard pixels", () => {
    const { scene, backdrop } = buildKitchenSink();
    const frame = scene.renderFrame(backdrop);
    // Crop one representative desk cluster then scale 2x/3x via nearest.
    const small = createPixelBuffer(220, 120, 0);
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 220; x++) {
        small.data[y * 220 + x] = frame.data[(y + 300) * W + (x + 20)];
      }
    }
    const x2 = scalePixelBuffer(small, 2);
    const x3 = scalePixelBuffer(small, 3);
    expect(x2.width).toBe(440);
    expect(x3.width).toBe(660);
    expect(auditPixelBuffer(x2).partialAlpha).toBe(0);
    expect(auditPixelBuffer(x3).partialAlpha).toBe(0);
    expect(auditPixelBuffer(x3).distinctColors).toBeLessThanOrEqual(256);
  });
});

function framesAllowed(): number[] {
  const allowed = new Set<number>();
  for (const image of Object.values(IMAGES)) {
    if (!image) continue;
    for (const px of image.data) if (px >>> 24) allowed.add(px);
  }
  return [...allowed];
}
