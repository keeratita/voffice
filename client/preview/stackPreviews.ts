// Visual preview generator (run with Vite's TS runner):
//   cd client && ./node_modules/.bin/vite-node preview/stackPreviews.ts
//
// Produces deterministic hard-pixel PNG previews under `art/previews/`:
//   stack-backdrop-1x.png        full 3200×1800 native map backdrop
//   stack-backdrop-pods-2x.png   west pod terrace + lobby crop at 2×
//   stack-backdrop-meeting-3x.png  shared-wall meeting core crop at 3×
//   stack-kit-1x.png/2x/3x.png   kitchen-sink voxel kit scene incl. lifted
//                                tabletop setups, rendered through the real
//                                stack runtime and nearest-scaled at integer zoom
//   stack-map-*.png composed layout-v2 map: full 1× native
//                                map + room-kind / coffee / connecting-door
//                                crops at 2×/3× integer nearest scaling, plus
//                                density-pass work-bay/office/café-upper crops
//
// Uses the committed baked world PNGs via the same Node decoder the tests
// use. Previews are review artifacts only; nothing here ships to the client.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "../../scripts/lib/png.mjs";
import {
  ALL_KIT_MODELS,
  KIT,
  auditPixelBuffer,
  composeRegionFrame,
  composeStackMap,
  composedCacheStats,
  createPixelBuffer,
  createStackScene,
  cropPixelBuffer,
  paintStackBackdrop,
  paintWoodFloor,
  scalePixelBuffer,
  tabletopZ,
  toRgbaBytes,
  PLANT_SPECIES,
  POT_GLAZES,
  type ComposedMap,
  type KitModel,
  type LayoutFixtures,
  type MapDoc,
  type PixelBuffer,
  type Rect,
  type StackScene,
} from "../src/map/stack";
import { plantVolume } from "../src/map/stack/decorModels";
import { loadBakedWorldImagesForTest } from "../tests/helpers/bakedWorld";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../..");
const PREVIEW_DIR = resolve(REPO, "art/previews");
const IMAGES = loadBakedWorldImagesForTest();

function writeBuffer(name: string, buffer: PixelBuffer): void {
  writeFileSync(
    resolve(PREVIEW_DIR, name),
    encodePng(buffer.width, buffer.height, toRgbaBytes(buffer))
  );
  const audit = auditPixelBuffer(buffer);
  console.log(
    `${name}: ${buffer.width}x${buffer.height} opaque=${audit.opaque} transparent=${audit.transparent} partial=${audit.partialAlpha} colours=${audit.distinctColors}`
  );
}

/* ------------------------------ backdrop ---------------------------------- */

const doc = JSON.parse(
  readFileSync(resolve(REPO, "maps/office.json"), "utf8")
) as MapDoc;
const fixtures = JSON.parse(
  readFileSync(resolve(REPO, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

function backdropTimed(): { buffer: PixelBuffer; ms: number } {
  const t0 = performance.now();
  const buffer = createPixelBuffer(doc.size.w, doc.size.h, 0);
  paintStackBackdrop(buffer, doc, fixtures, IMAGES, { background: "paperShade" });
  return { buffer, ms: performance.now() - t0 };
}

const firstBackdrop = backdropTimed();
const warmTimes: number[] = [];
for (let i = 0; i < 5; i++) warmTimes.push(backdropTimed().ms);
warmTimes.sort((a, b) => a - b);
const warmBackdropSorted = [...warmTimes];
console.log(
  `backdrop paint ms: cold=${firstBackdrop.ms.toFixed(1)} warm-median=${warmTimes[2].toFixed(1)} (${warmTimes.map((n) => n.toFixed(1)).join(",")})`
);
const backdrop = firstBackdrop.buffer;
writeBuffer("stack-backdrop-1x.png", backdrop);

// West pod terrace + reception lobby crop at 2×.
const podsCrop = cropPixelBuffer(backdrop, { x: 90, y: 980, w: 780, h: 620 });
writeBuffer("stack-backdrop-pods-2x.png", scalePixelBuffer(podsCrop, 2));

// Shared-wall 2×2 meeting core with whiteboards/rugs/wall faces at 3×.
const coreCrop = cropPixelBuffer(backdrop, { x: 430, y: 620, w: 720, h: 540 });
writeBuffer("stack-backdrop-meeting-3x.png", scalePixelBuffer(coreCrop, 3));

/* ----------------------------- kitchen sink ------------------------------- */

const KW = 1320;
const KH = 820;

function buildKitchenSink(): { scene: StackScene; backdrop: PixelBuffer } {
  const kitBackdrop = createPixelBuffer(KW, KH, 0);
  paintWoodFloor(kitBackdrop, IMAGES, { x: 0, y: 0, w: KW, h: KH });
  const scene = createStackScene(KW, KH, { shadows: false });
  const placed = new Set<string>();

  const place = (key: keyof typeof KIT, x: number, y: number, z = 0): KitModel => {
    const m = KIT[key];
    scene.place(m.id, m.volume, x, y, { z });
    placed.add(m.id);
    return m;
  };
  const placeOn = (
    support: KitModel,
    supportX: number,
    supportY: number,
    itemKey: keyof typeof KIT,
    dx: number,
    dy: number
  ): void => {
    const item = KIT[itemKey];
    scene.place(item.id, item.volume, supportX + dx, supportY + dy, {
      z: tabletopZ(support),
      liftBottomOutline: true,
    });
    placed.add(item.id);
  };

  // Top row — coffee shop counter with toppings, training table and desk bank.
  const counter = place("counterBar", 210, 90);
  placeOn(counter, 210, 90, "coffeeMachine", -120, -8);
  placeOn(counter, 210, 90, "pastryCase", -45, -4);
  placeOn(counter, 210, 90, "cupStack", 35, -6);
  placeOn(counter, 210, 90, "flowerVase", 105, 2);
  place("longTable", 560, 92);
  place("deskBank", 930, 92);

  // Middle row — reception / meeting / café / lounge cluster.
  place("receptionDesk", 110, 232);
  place("meetingTable", 270, 232);
  const cafe = place("cafeTable", 430, 232);
  placeOn(cafe, 430, 232, "laptop", -22, -2);
  place("coffeeTable", 540, 232);
  place("sofa", 650, 232);
  place("loungeSofa", 760, 232);
  place("armchair", 850, 232);
  place("loungeBench", 1000, 232);

  // Bottom row — pod desk with lifted desktop + remaining core/decor pieces.
  const desk = place("desk", 100, 365);
  placeOn(desk, 100, 365, "monitor", 0, -5);
  placeOn(desk, 100, 365, "keyboard", 0, 3);
  placeOn(desk, 100, 365, "mug", 23, -3);
  placeOn(desk, 100, 365, "paper", -21, 0);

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
  // Deferred decor catalogue — grid of any models not manually staged above.
  let gx = 24;
  let gy = 478;
  let rowDepth = 0;
  for (const model of ALL_KIT_MODELS) {
    if (placed.has(model.id)) continue;
    if (gx + model.footprint.w > KW - 24) {
      gx = 24;
      gy += rowDepth + 34;
      rowDepth = 0;
    }
    scene.place(model.id, model.volume, gx + model.footprint.w / 2, gy + model.footprint.h / 2, { z: 0 });
    placed.add(model.id);
    gx += model.footprint.w + 22;
    rowDepth = Math.max(rowDepth, model.footprint.h);
  }
  if (placed.size !== ALL_KIT_MODELS.length) {
    throw new Error(`kitchen sink placed ${placed.size}/${ALL_KIT_MODELS.length} models`);
  }
  return { scene, backdrop: kitBackdrop };
}

const kitchen = buildKitchenSink();
const t0 = performance.now();
const kitFrame = kitchen.scene.renderFrame(kitchen.backdrop);
const firstRenderMs = performance.now() - t0;
const t1 = performance.now();
kitchen.scene.renderFrame(kitchen.backdrop);
const warmRenderMs = performance.now() - t1;
console.log(
  `kit scene render ms: cold=${firstRenderMs.toFixed(1)} warm=${warmRenderMs.toFixed(1)}`
);
writeBuffer("stack-kit-1x.png", kitFrame);
writeBuffer("stack-kit-2x.png", scalePixelBuffer(kitFrame, 2));
writeBuffer("stack-kit-3x.png", scalePixelBuffer(kitFrame, 3));

/* --------------------- decor contact sheet ---------------------- */

{
  const DW = 1180;
  const DH = 820;
  const decorBackdrop = createPixelBuffer(DW, DH, 0);
  paintWoodFloor(decorBackdrop, IMAGES, { x: 0, y: 0, w: DW, h: DH });
  const decorScene = createStackScene(DW, DH, { shadows: false });
  // Small botanical matrix: 8 species columns × 4 pot glazes rows.
  for (let r = 0; r < POT_GLAZES.length; r++) {
    for (let c = 0; c < PLANT_SPECIES.length; c++) {
      const v = plantVolume(PLANT_SPECIES[c], POT_GLAZES[r], false);
      decorScene.place(`small:${PLANT_SPECIES[c]}:${POT_GLAZES[r]}`, v, 60 + c * 58, 64 + r * 46, { z: 0 });
    }
  }
  // Large botanical matrix on the right (8 species × 4 glazes).
  for (let r = 0; r < POT_GLAZES.length; r++) {
    for (let c = 0; c < PLANT_SPECIES.length; c++) {
      const v = plantVolume(PLANT_SPECIES[c], POT_GLAZES[r], true);
      decorScene.place(`large:${PLANT_SPECIES[c]}:${POT_GLAZES[r]}`, v, 540 + c * 74, 270 + r * 66, { z: 0 });
    }
  }
  // New pantry / tabletop catalogue line-up along the bottom.
  let nx = 48;
  const newModels = ALL_KIT_MODELS.filter((m) =>
    [
      "vending_machine", "retro_fridge", "low_coffee_station", "recycling_station", "parcel_stack",
      "serving_tray", "pastry_dome", "jar_set", "bottle_set", "fruit_bowl", "bread_basket",
      "notebook", "book_stack", "pen_cup", "card_holder", "desk_bell", "tablet",
      "bistro_table", "coffee_cart", "menu_easel", "topiary_tree", "ficus_tree", "sleeping_cat",
      "garden_bench", "bar_return", "communal_table", "communal_bench", "high_table", "bar_stool", "side_table", "cash_register",
    ].includes(m.object)
  );
  let ny = 650;
  for (const m of newModels) {
    if (nx + m.footprint.w > DW - 48) {
      nx = 48;
      ny += 92;
    }
    const cx = nx + m.footprint.w / 2;
    decorScene.place(m.id, m.volume, cx, ny, { z: 0 });
    nx += m.footprint.w + 18;
  }
  const decorFrame = decorScene.renderFrame(decorBackdrop);
  writeBuffer("stack-decor-1x.png", decorFrame);
  writeBuffer("stack-decor-2x.png", scalePixelBuffer(decorFrame, 2));
}

console.log("stack previews written to art/previews/");

/* ------------------------ composed map ----------------------------- */

const composeRuns: number[] = [];
const composeMaps: ComposedMap[] = [];
for (let i = 0; i < 3; i++) {
  const t = performance.now();
  const candidate = composeStackMap(doc, fixtures, IMAGES);
  composeRuns.push(performance.now() - t);
  composeMaps.push(candidate);
}
const map = composeMaps[0];
const comp = composeRuns[0];
const sortedCompose = [...composeRuns].sort((a, b) => a - b);
const composeMedian = sortedCompose[Math.floor(sortedCompose.length / 2)];
console.log(
  `compose layout-v2 map: median=${composeMedian.toFixed(1)} ms range=${sortedCompose[0].toFixed(1)}–${sortedCompose[sortedCompose.length - 1].toFixed(1)} ms · scene props=${map.props.length} wallFixtures=${map.wallFixtures.length} seats=${map.seats.all.length} accents=${map.accents.size}`
);
const tMap = performance.now();
const mapFrame = map.render();
const mapRenderMs = performance.now() - tMap;
const mapWarmRuns: number[] = [];
for (let i = 0; i < 5; i++) {
  const tw = performance.now();
  map.render();
  mapWarmRuns.push(performance.now() - tw);
}
const sortedWarmMap = [...mapWarmRuns].sort((a, b) => a - b);
const mapWarmMs = sortedWarmMap[Math.floor(sortedWarmMap.length / 2)];
const mapAudit = auditPixelBuffer(mapFrame);
const mapCacheStats = composedCacheStats(map);
console.log(
  `composed map render ms: cold=${mapRenderMs.toFixed(1)} warm-median=${mapWarmMs.toFixed(1)} · props=${map.props.length} · walls=${map.wallFixtures.length} · seats=${map.seats.all.length} · accents=${map.accents.size} · audit opaque=${mapAudit.opaque} partial=${mapAudit.partialAlpha} colours=${mapAudit.distinctColors}`
);
console.log("composed cache stats (after dress warm):", mapCacheStats);
/** Flatten to the reference 2576×1449 canvas by nearest sampling from the
 * 3200×1800 proportional art grid (all pixels stay hard opaque palette
 * values; no blending/anti-aliasing). */
function referenceFrame(src: PixelBuffer, width: number, height: number): PixelBuffer {
  const out = createPixelBuffer(width, height, 0);
  const rx = src.width / width;
  const ry = src.height / height;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y + 0.5) * ry));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x + 0.5) * rx));
      out.data[y * width + x] = src.data[sy * src.width + sx];
    }
  }
  return out;
}

const referenceMapFrame = referenceFrame(mapFrame, 2576, 1449);
const referenceAudit = auditPixelBuffer(referenceMapFrame);
console.log(
  `reference frame 2576×1449 audit: opaque=${referenceAudit.opaque} transparent=${referenceAudit.transparent} partial=${referenceAudit.partialAlpha} colours=${referenceAudit.distinctColors}`
);
writeBuffer("stack-map-1x.png", referenceMapFrame);

/** Crop native frame region, nearest-scale integer k, write preview. */
function previewRegion(name: string, rect: Rect, scale: number): void {
  const cropped = cropPixelBuffer(mapFrame, rect);
  const out = scale === 1 ? cropped : scalePixelBuffer(cropped, scale);
  writeBuffer(name, out);
}

// West terrace pods 1–6 + close-up, and the south-edge focus booths with door plants.
previewRegion("stack-map-pods-2x.png", { x: 104, y: 228, w: 240, h: 370 }, 2);
previewRegion("stack-map-pod-3x.png", { x: 104, y: 230, w: 205, h: 195 }, 3);
previewRegion("stack-map-booth-3x.png", { x: 704, y: 1460, w: 235, h: 226 }, 3);
// Meeting core and both large rooms.
previewRegion("stack-map-meeting-2x.png", { x: 358, y: 636, w: 330, h: 282 }, 2);
previewRegion("stack-map-meetings-core-2x.png", { x: 358, y: 632, w: 650, h: 514 }, 2);
previewRegion("stack-map-large-2x.png", { x: 375, y: 104, w: 610, h: 388 }, 2);
// Office commons: west lounge, North Commons, approach, both pod banks, court, high tables, lounges/street.
previewRegion("stack-map-lobby-2x.png", { x: 200, y: 1320, w: 480, h: 360 }, 2);
previewRegion("stack-map-north-commons-2x.png", { x: 930, y: 128, w: 605, h: 350 }, 2);
previewRegion("stack-map-office-approach-2x.png", { x: 1490, y: 424, w: 760, h: 360 }, 2);
previewRegion("stack-map-pod-bank-west-2x.png", { x: 1040, y: 525, w: 535, h: 720 }, 2);
previewRegion("stack-map-pod-bank-east-2x.png", { x: 1648, y: 525, w: 535, h: 720 }, 2);
previewRegion("stack-map-office-central-2x.png", { x: 1392, y: 650, w: 640, h: 360 }, 2);
previewRegion("stack-map-office-high-tables-2x.png", { x: 1740, y: 1246, w: 500, h: 330 }, 2);
previewRegion("stack-map-office-south-lounge-2x.png", { x: 1740, y: 1320, w: 520, h: 355 }, 2);
previewRegion("stack-map-office-south-street-2x.png", { x: 380, y: 1180, w: 1350, h: 400 }, 2);
// Café wing: L bar, NW/NE lounges, SW reading nook/booth, SE lounge/SW trio, door + central communal + east tables.
previewRegion("stack-map-coffee-counter-3x.png", { x: 2280, y: 125, w: 792, h: 380 }, 3);
previewRegion("stack-map-coffee-upper-2x.png", { x: 2290, y: 390, w: 775, h: 320 }, 2);
previewRegion("stack-map-coffee-communal-2x.png", { x: 2270, y: 1020, w: 800, h: 300 }, 2);
previewRegion("stack-map-coffee-lounge-2x.png", { x: 2260, y: 1310, w: 820, h: 370 }, 2);
previewRegion("stack-map-door-2x.png", { x: 2230, y: 690, w: 860, h: 350 }, 2);
// Basic performance/cache/snapshot telemetry (informational; Timings are ranges,
// never exact contract values). Written for `scripts/metrics_snapshot.mjs` docs.
const round1 = (n: number) => Math.round(n * 10) / 10;
const rangeOf = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    runs: values.map(round1),
    median: round1(sorted[Math.floor(sorted.length / 2)]),
    range: [round1(sorted[0]), round1(sorted[sorted.length - 1])],
  };
};
const previewMetrics = {
  schema: "voffice-preview-metrics/1",
  measuredAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform },
  note:
    "Informational local timing ranges (first-run cold + repeated warm samples), not exact contract gates. Re-measured by `cd client && ./node_modules/.bin/vite-node preview/stackPreviews.ts`.",
  composedMap: {
    width: mapFrame.width,
    height: mapFrame.height,
    opaquePixels: mapAudit.opaque,
    transparentPixels: mapAudit.transparent,
    partialAlpha: mapAudit.partialAlpha,
    distinctColors: mapAudit.distinctColors,
    sceneProps: map.props.length,
    wallFixtures: map.wallFixtures.length,
    seats: map.seats.all.length,
    accents: map.accents.size,
    cacheStats: mapCacheStats,
  },
  timingsMs: {
    backdropPaint: {
      cold: round1(firstBackdrop.ms),
      warm: { runs: warmBackdropSorted.map(round1), median: round1(warmBackdropSorted[2]), range: [round1(warmBackdropSorted[0]), round1(warmBackdropSorted[4])] },
    },
    kitRender: { cold: round1(firstRenderMs), warm: round1(warmRenderMs) },
    compose: rangeOf(composeRuns),
    mapRender: { cold: round1(mapRenderMs), warm: rangeOf(mapWarmRuns) },
  },
};
writeFileSync(
  resolve(REPO, "art/reports/preview-metrics.json"),
  `${JSON.stringify(previewMetrics, null, 2)}\n`
);
// Reusable helper kept referenced for reports/demos.
void composeRegionFrame;
console.log("composed map previews written");
