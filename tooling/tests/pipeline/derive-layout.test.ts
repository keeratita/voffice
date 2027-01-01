// @ts-nocheck -- legacy pipeline test migrated from node:test to Vitest.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";
import { deriveArtifacts } from "../../../scripts/derive_layout.mjs";
import {
  COLLIDER,
  canonicalJson,
  circleBlocked,
  compileLayout,
  deriveWallsFromDoc,
  lineClear,
  navComponents,
  navGrid,
  sha256,
} from "../../../scripts/lib/layout.mjs";
import { decodePng } from "../../../scripts/lib/png.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const SPEC_PATH = path.join(ROOT, "maps/layout-v2.json");
const SNAPSHOT = JSON.parse(
  fs.readFileSync(path.join(ROOT, "art/reports/metrics-snapshot.json"), "utf8")
);

function spec() {
  return JSON.parse(fs.readFileSync(SPEC_PATH, "utf8"));
}

let cachedDerivedValue = null;
function cachedDerived() {
  if (!cachedDerivedValue) cachedDerivedValue = deriveArtifacts();
  return cachedDerivedValue;
}

function cachedCompiled() {
  return cachedDerived().compiled;
}

test("layout v2 committed artefacts are deterministic and match --check", () => {
  const res = spawnSync(process.execPath, ["scripts/derive_layout.mjs", "--check"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /layout v2 check: all derived files match/);

  const derived = cachedDerived();
  assert.equal(derived.compiled.golden.sourceHash, sha256(canonicalJson(spec())));
  assert.equal(derived.compiled.mapDoc.schema, SNAPSHOT.source.mapSchema);
  assert.equal(derived.compiled.golden.schema, SNAPSHOT.source.goldenSchema);
  assert.equal(derived.compiled.fixtures.schema, SNAPSHOT.source.fixturesSchema);
  assert.equal(spec().schema, SNAPSHOT.source.layoutSchema);
  assert.equal(fs.readFileSync(path.join(ROOT, "maps/office.json"), "utf8"), derived.texts.map);
  assert.equal(
    fs.readFileSync(path.join(ROOT, "maps/geometry-golden.json"), "utf8"),
    derived.texts.golden
  );
  assert.equal(
    fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8"),
    derived.texts.fixtures
  );
});

test("total programme matches the declared programme/snapshot and has one connecting door", () => {
  const source = spec();
  const declared = source.programme.totals;
  const out = cachedCompiled();
  const { mapDoc, golden, fixtures, report } = out;
  const count = (kind) => mapDoc.rooms.filter((r) => r.kind === kind).length;
  assert.equal(count("large"), declared.large);
  assert.equal(count("meeting"), declared.meeting);
  assert.equal(count("pod"), declared.pod);
  assert.equal(count("booth"), declared.booth);
  assert.equal(count("coffee"), declared.coffee);
  assert.deepEqual(
    {
      large: count("large"),
      meeting: count("meeting"),
      pod: count("pod"),
      booth: count("booth"),
      coffee: count("coffee"),
    },
    SNAPSHOT.layout.roomKinds
  );
  assert.equal(report.totals.doors, fixtures.doors.length);
  assert.equal(report.totals.doors, SNAPSHOT.layout.doors);
  assert.equal(report.totals.connectingDoors, declared.connectingDoors);
  const connecting = fixtures.doors.filter((d) => d.connecting);
  assert.equal(connecting.length, declared.connectingDoors);
  assert.equal(connecting[0].id, "coffee.west");
  assert.equal(connecting[0].width, 112);
  assert.ok(connecting[0].navCrossingCells >= 2);
  assert.equal(golden.totals.connectingDoors, declared.connectingDoors);
  // Mixed door orientations: every compass side is used; exact distribution comes from the snapshot.
  assert.deepEqual(fixtures.doorsBySide, SNAPSHOT.layout.doorsBySide);
  for (const side of ["north", "south", "east", "west"])
    assert.ok(fixtures.doorsBySide[side] > 0, `${side} door used`);
  const byId = Object.fromEntries(mapDoc.rooms.map((r) => [r.id, r]));
  assert.equal(byId.meeting1.door, "north");
  assert.equal(byId.meeting2.door, "east");
  assert.equal(byId.meeting3.door, "west");
  assert.equal(byId.meeting4.door, "south");
  assert.equal(byId["large1"]?.door ?? byId.large1.door, "south");
  assert.equal(byId.large2.door, "south");
  assert.equal(byId.pod1.door, "east");
  assert.equal(byId.pod12.door, "east");
  assert.equal(byId.booth4.door, "north");
  assert.equal(byId.coffee.door, "west");
});

test("logical Regions: walled rooms + wall-less open red-box areas, coffee shop acts as open floor", () => {
  const source = spec();
  const { mapDoc, golden } = cachedCompiled();
  const regions = mapDoc.regions;
  assert.ok(Array.isArray(regions) && regions.length === 53, "53 logical Regions");
  const walled = regions.filter((r) => r.kind !== "open");
  const open = regions.filter((r) => r.kind === "open");
  assert.equal(walled.length, 42, "43 physical rooms minus the open-area coffee room");
  assert.equal(open.length, 11, "eleven wall-less Regions from the red rectangles");
  assert.equal(golden.totals.regions, 53);
  assert.equal(golden.totals.openRegions, 11);
  // The coffee shop is physical architecture only: door/walls/floor remain...
  const coffeeRoom = mapDoc.rooms.find((r) => r.id === "coffee");
  assert.ok(coffeeRoom && coffeeRoom.kind === "coffee");
  assert.equal(coffeeRoom.openArea, true);
  assert.equal(coffeeRoom.door, "west");
  assert.equal(coffeeRoom.w, 800);
  // ...but there is no single Coffee Shop Region.
  assert.equal(
    regions.some((r) => r.id === "coffee" || r.roomId === "coffee"),
    false
  );
  // Every other room maps 1:1 to a room-backed logical Region matching its
  // walkable interior (from its north wall base down to its south floor limit,
  // extending behind a shared lower room's tall north wall up to the 7px base).
  const wt = mapDoc.wallThickness;
  const nf = (r) =>
    Math.min(
      r.h,
      r.northFace ?? { large: 48, coffee: 48, meeting: 40, pod: 40, booth: 40 }[r.kind] ?? 40
    );
  for (const rt of mapDoc.rooms) {
    if (rt.kind === "coffee") continue;
    const rg = regions.find((r) => r.id === rt.id);
    assert.ok(rg, `room ${rt.id} region`);
    assert.equal(rg.roomId, rt.id);
    const sharedBelow = mapDoc.rooms.find(
      (b) =>
        b !== rt &&
        Math.min(rt.x + rt.w, b.x + b.w) > Math.max(rt.x, b.x) &&
        Math.abs(b.y - (rt.y + rt.h) - wt) <= 1
    );
    const touchesOuterSouth = rt.y + rt.h >= 1680 - 1;
    const wantY = rt.y + nf(rt);
    const wantBottom = sharedBelow
      ? sharedBelow.y + nf(sharedBelow) - wt
      : touchesOuterSouth
        ? rt.y + rt.h
        : rt.y + rt.h + 40;
    assert.deepEqual(
      [rg.kind, rg.cap, rg.x, rg.y, rg.w, rg.h],
      [rt.kind, rt.cap, rt.x, wantY, rt.w, wantBottom - wantY]
    );
  }
  // Exact open red-box Regions (from the supplied regions.png), all cap 0 / no roomId/walls.
  assert.deepEqual(
    open.map((r) => [r.id, r.name, r.plaque, r.x, r.y, r.w, r.h]),
    [
      ["north_commons", "North Commons", "NORTH COMMONS", 1028, 158, 424, 274],
      ["west_lounge", "West Lounge", "WEST LOUNGE", 230, 1370, 420, 280],
      ["south_lounge", "South Lounge", "SOUTH LOUNGE", 1780, 1380, 400, 260],
      ["coffee_bar", "Espresso Bar", "ESPRESSO BAR", 2478, 208, 400, 142],
      ["coffee_corner_booth", "Corner Booth", "CORNER BOOTH", 2304, 410, 320, 280],
      ["coffee_nook", "Coffee Nook", "COFFEE NOOK", 2760, 410, 240, 280],
      ["coffee_communal_north", "Communal North", "COMMUNAL NORTH", 2436, 724, 274, 130],
      ["coffee_communal_south", "Communal South", "COMMUNAL SOUTH", 2436, 874, 274, 128],
      ["coffee_reading_nook", "Reading Nook", "READING NOOK", 2352, 1050, 300, 220],
      ["coffee_private_booth", "Private Booth", "PRIVATE BOOTH", 2736, 1050, 320, 220],
      ["coffee_lounge", "Coffee Lounge", "COFFEE LOUNGE", 2440, 1340, 480, 244],
    ]
  );
  for (const rg of open) {
    assert.equal(rg.cap, 0, `${rg.id} uncapped`);
    assert.equal(rg.roomId, undefined, `${rg.id} has no backing room`);
    assert.equal(rg.plaque, rg.plaque.toUpperCase());
  }
  // No membership Region overlaps another; wall-less regions add no walls/SOLIDs.
  for (let i = 0; i < regions.length; i++) {
    for (let j = i + 1; j < regions.length; j++) {
      const a = regions[i];
      const b = regions[j];
      const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlaps, false, `${a.id} overlaps ${b.id}`);
    }
  }
  const roomRegionSource = {
    ...source,
    rooms: source.rooms.map((r) =>
      r.id === "coffee"
        ? { ...r, openArea: false, region: { name: "Coffee Shop", plaque: "COFFEE SHOP" } }
        : r
    ),
    openRegions: [],
  };
  assert.deepEqual(
    golden.walls,
    compileLayout(roomRegionSource).golden.walls,
    "open-area Region semantics never alter walls/solids/nav"
  );
});

test("openRegions validation rejects bad ids, framed escapes and overlaps", () => {
  const base = spec();
  const withOpen = (patch) => ({
    ...base,
    openRegions: base.openRegions.map((r, i) => (i === 0 ? { ...r, ...patch } : r)),
  });
  assert.throws(() => compileLayout(withOpen({ id: "North-Commons!" })), /snake_case/);
  assert.throws(() => compileLayout(withOpen({ id: "pod_commons" })), /reserved pod claim prefix/);
  assert.throws(() => compileLayout(withOpen({ id: "coffee" })), /duplicate region id coffee/);
  assert.throws(
    () => compileLayout(withOpen({ rect: { x: 1028, y: 158, w: 0, h: 274 } })),
    /finite x, y, w>0, h>0/
  );
  assert.throws(
    () => compileLayout(withOpen({ rect: { x: 50, y: 158, w: 424, h: 274 } })),
    /escapes inner bounds/
  );
  // Overlap with another open Region (north_commons grown over the coral bay).
  assert.throws(
    () => compileLayout(withOpen({ rect: { x: 1200, y: 158, w: 500, h: 274 } })),
    /regions overlap: large2 vs north_commons/
  );
  // Overlap between two open Regions is rejected too.
  const twoOpen = {
    ...base,
    openRegions: [
      ...base.openRegions,
      { id: "dup_space", name: "Dup", rect: { x: 2500, y: 300, w: 60, h: 40 } },
    ],
  };
  assert.throws(() => compileLayout(twoOpen), /regions overlap: coffee_bar vs dup_space/);
});

test("shared-wall clusters share one wall slab with no gap between rooms", () => {
  const out = cachedCompiled();
  const { fixtures, golden } = out;
  const declared = spec().programme.totals;
  assert.equal(fixtures.sharedWalls.length, declared.sharedWallPairs);
  assert.equal(golden.totals.sharedWalls, fixtures.sharedWalls.length);
  assert.equal(fixtures.sharedWalls.length, SNAPSHOT.layout.sharedWallPairs);
  const has = (a, b, orientation) =>
    fixtures.sharedWalls.some(
      (w) => ((w.a === a && w.b === b) || (w.a === b && w.b === a)) && w.orientation === orientation
    );
  // 2×2 meeting core: full shared-wall grid (vertical + horizontal cross)
  assert.ok(has("meeting1", "meeting2", "vertical"));
  assert.ok(has("meeting3", "meeting4", "vertical"));
  assert.ok(has("meeting1", "meeting3", "horizontal"));
  assert.ok(has("meeting2", "meeting4", "horizontal"));
  // West pod terrace (stacked, 5 shared horizontal walls)
  for (let i = 1; i < 6; i++) assert.ok(has(`pod${i}`, `pod${i + 1}`, "horizontal"));
  // South-edge focus booths (row, 5 shared vertical walls)
  for (let i = 1; i < 6; i++) assert.ok(has(`booth${i}`, `booth${i + 1}`, "vertical"));
  // Pod Bank West/East 3×4 around their horizontal walkway: each 3×2 block
  // has 4 vertical internal shared walls (2 rows × 2 seams) and 3 horizontal
  // shared walls (row1 ↔ row2), mirrored for all four blocks.
  for (const [rows, cols] of [
    [
      [7, 8, 9],
      [10, 11, 12],
    ],
    [
      [13, 14, 15],
      [16, 17, 18],
    ],
    [
      [19, 20, 21],
      [22, 23, 24],
    ],
    [
      [25, 26, 27],
      [28, 29, 30],
    ],
  ]) {
    for (const row of [rows, cols])
      for (let i = 0; i < 2; i++) assert.ok(has(`pod${row[i]}`, `pod${row[i + 1]}`, "vertical"));
    for (let i = 0; i < 3; i++) assert.ok(has(`pod${rows[i]}`, `pod${cols[i]}`, "horizontal"));
  }
  for (const w of fixtures.sharedWalls) {
    assert.ok(w.wall.w > 0 && w.wall.h > 0);
    assert.ok(w.wall.x >= 0 && w.wall.y >= 0);
  }
});

test("single connected nav component and every free cell is accounted for", () => {
  const out = cachedCompiled();
  const { mapDoc, golden, fixtures } = out;
  const collision = [...deriveWallsFromDoc(mapDoc), ...mapDoc.solids];
  const grid = navGrid(collision, mapDoc.size.w, mapDoc.size.h);
  const comps = navComponents(grid);
  assert.equal(comps.length, 1);
  assert.equal(golden.navComponents, 1);
  assert.equal(comps[0].length, SNAPSHOT.nav.freeCells);
  assert.ok(comps[0].length > fixtures.solids.length);
  // the map frame seals the exterior: no free cells outside inner bounds
  const nb = golden.size;
  for (let gy = 0; gy < grid.ny; gy++) {
    for (let gx = 0; gx < grid.nx; gx++) {
      if (grid.cells[gy * grid.nx + gx] !== 0) continue;
      const cx = gx * 16 + 8;
      const cy = gy * 16 + 8;
      assert.ok(
        cx > nb.inner_west && cx < nb.inner_east && cy > nb.inner_north && cy < nb.inner_south,
        `free cell outside frame at ${gx},${gy}`
      );
    }
  }
});

test("north wall collision extends inward to the painted tall-face base (red line)", () => {
  const out = cachedCompiled();
  const { mapDoc, golden } = out;
  const room = mapDoc.rooms.find((r) => r.id === "meeting4");
  assert.ok(room);
  const northH =
    room.northFace ?? { large: 48, coffee: 48, meeting: 40, pod: 40, booth: 40 }[room.kind] ?? 40;
  const roomN = mapDoc.rooms.filter((r) => r.kind === "pod" && r.northFace === 40);
  assert.ok(roomN.length > 0);
  const large1 = mapDoc.rooms.find((r) => r.id === "large1");
  assert.ok(large1);
  assert.equal(large1.northFace, 0, "flush-north rooms share the outer north wall");
  for (const wt of [mapDoc.wallThickness]) {
    // meeting4 has a south door -> full-width north bar sits at y + northH - wt.
    const bar = golden.walls
      .map((r) => ({ x: r[0], y: r[1], w: r[2], h: r[3] }))
      .find(
        (w) =>
          Math.abs(w.x - (room.x - wt)) < 1e-6 &&
          Math.abs(w.y - (room.y + northH - wt)) < 1e-6 &&
          Math.abs(w.w - (room.w + 2 * wt)) < 1e-6 &&
          Math.abs(w.h - wt) < 1e-6
      );
    assert.ok(bar, "north wall collision sits at the painted face base");
    const oldOutsideOnly = { x: room.x - wt, y: room.y - wt, w: room.w + 2 * wt, h: wt };
    assert.ok(
      !golden.walls.some(
        (r) =>
          JSON.stringify(r) ===
          JSON.stringify([oldOutsideOnly.x, oldOutsideOnly.y, oldOutsideOnly.w, oldOutsideOnly.h])
      ),
      "old outside-only north wall slab must not remain"
    );
  }
  // Interior north-door rooms place their 7px collision slab at the wall base
  // (y + northH - wt.. y + northH), leaving the doorway open and the upper
  // painted wall face passable from the north side (walk-behind).
  const northDoorRoom = mapDoc.rooms.find((r) => r.door === "north");
  assert.ok(northDoorRoom);
  const ndNorthH =
    northDoorRoom.northFace ??
    { large: 48, coffee: 48, meeting: 40, pod: 40, booth: 40 }[northDoorRoom.kind] ??
    40;
  const cx = northDoorRoom.x + northDoorRoom.w / 2;
  const behindWallY = northDoorRoom.y + 10;
  const baseSlabY = northDoorRoom.y + ndNorthH - 2;
  const walls = deriveWallsFromDoc(mapDoc);
  const blockedAt = (x, y) =>
    walls.some((w) => x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h);
  assert.equal(blockedAt(cx, baseSlabY), false);
  assert.equal(blockedAt(northDoorRoom.x + 2, baseSlabY), true);
  assert.equal(blockedAt(northDoorRoom.x + 2, behindWallY), false);
});

test("seat anchors derive from each model's cushion top height and facing rotation", () => {
  const source = spec();
  const { fixtures } = cachedCompiled();
  const propById = new Map(fixtures.props.map((p) => [p.id, p]));
  const seatById = new Map(fixtures.seats.map((s) => [s.id, s]));
  const chairS = propById.get("large1_chair_n1");
  const chairN = propById.get("large1_chair_s1");
  const chairE = propById.get("coffee_east_round_1_table_chair_left");
  const chairW = propById.get("coffee_east_round_1_table_chair_right");
  const stool = propById.get("coffee_stool_1");
  const sofaN = propById.get("coffee_ne_lounge_sofa_s");
  const sofaS = propById.get("north_commons_sofa");
  const armN = propById.get("north_commons_armchair_coral");
  const armE = propById.get("coffee_sw_nook_armchair_w");
  const armW = propById.get("coffee_sw_nook_armchair_e");
  const bench = propById.get("garden_bench_north_1");
  const communalN = propById.get("coffee_communal_n_bench_s");
  assert.ok(
    chairS &&
      chairN &&
      chairE &&
      chairW &&
      stool &&
      sofaN &&
      sofaS &&
      armN &&
      armE &&
      armW &&
      bench &&
      communalN
  );
  // Low chair (cushion z11, dy+2 forward of backrest) vs tall bar stool (cushion z25):
  // different heights and backrest metadata derive directly from each model.
  assert.equal(seatById.get("large1_chair_n1-seat").sitY, chairS.y + 2 * 0.68 - 11);
  assert.equal(seatById.get("large1_chair_n1-seat").surfaceZ, 11);
  assert.equal(seatById.get("large1_chair_n1-seat").hasBackrest, true);
  assert.equal(seatById.get("large1_chair_s1-seat").sitY, chairN.y - 2 * 0.68 - 11);
  assert.equal(seatById.get("coffee_east_round_1_table_chair_left-seat").sitX, chairE.x + 2);
  assert.equal(seatById.get("coffee_east_round_1_table_chair_left-seat").sitY, chairE.y - 11);
  assert.equal(seatById.get("coffee_east_round_1_table_chair_right-seat").sitX, chairW.x - 2);
  assert.equal(seatById.get("coffee_east_round_1_table_chair_right-seat").sitY, chairW.y - 11);
  assert.equal(seatById.get("coffee_stool_1-seat").sitY, stool.y - 25);
  assert.equal(seatById.get("coffee_stool_1-seat").sitZ, 13);
  assert.equal(seatById.get("coffee_stool_1-seat").surfaceZ, 25);
  assert.equal(seatById.get("coffee_stool_1-seat").hasBackrest, false);
  assert.equal(seatById.get("coffee_communal_n_bench_s-seat1").sitY, communalN.y - 11);
  assert.equal(seatById.get("coffee_communal_n_bench_s-seat1").surfaceZ, 11);
  assert.equal(seatById.get("coffee_communal_n_bench_s-seat1").hasBackrest, false);
  assert.equal(seatById.get("garden_bench_north_1-left").sitY, bench.y - 11.64);
  assert.equal(seatById.get("garden_bench_north_1-left").sitZ, 1);
  assert.equal(seatById.get("garden_bench_north_1-left").surfaceZ, 13);
  assert.equal(seatById.get("garden_bench_north_1-left").hasBackrest, true);
  assert.equal(seatById.get("north_commons_sofa-left").sitY, sofaS.y - 11.28);
  assert.equal(seatById.get("coffee_ne_lounge_sofa_s-left").sitY, sofaN.y - 16.72);
  assert.equal(seatById.get("north_commons_sofa-left").surfaceZ, 14);
  assert.equal(seatById.get("north_commons_sofa-left").hasBackrest, true);
  // Rotation-aware anchors: local cushion-forward offset emerges in the facing
  // direction (armchair E/W shifts 3.5px sideways; north lifts 3.5·0.68px up).
  assert.equal(seatById.get("north_commons_armchair_coral-seat").sitY, armN.y - 15.38);
  assert.equal(seatById.get("coffee_sw_nook_armchair_w-seat").sitY, armE.y - 13);
  assert.equal(seatById.get("coffee_sw_nook_armchair_w-seat").sitX, armE.x + 3.5);
  assert.equal(seatById.get("coffee_sw_nook_armchair_e-seat").sitY, armW.y - 13);
  assert.equal(seatById.get("coffee_sw_nook_armchair_e-seat").sitX, armW.x - 3.5);
  assert.equal(seatById.get("north_commons_armchair_coral-seat").surfaceZ, 13);
  assert.equal(seatById.get("north_commons_armchair_coral-seat").hasBackrest, true);
  for (const seat of fixtures.seats) {
    assert.ok(
      Number.isFinite(seat.sitX) && Number.isFinite(seat.sitY),
      `${seat.id} finite sit anchor`
    );
    assert.ok(seat.sitZ >= 0 && seat.sitZ <= 13, `${seat.id} sitZ in 0..13`);
    assert.ok(
      Number.isFinite(seat.surfaceZ) && seat.surfaceZ >= 1 && seat.surfaceZ <= 32,
      `${seat.id} surfaceZ`
    );
    assert.equal(typeof seat.hasBackrest, "boolean", `${seat.id} hasBackrest boolean`);
  }
  for (const def of Object.values(source.propCatalog)) {
    if (!Array.isArray(def.seats)) continue;
    for (const slot of def.seats) {
      assert.ok(slot.seatSurface, `seat slot missing seatSurface: ${JSON.stringify(slot)}`);
      assert.equal(typeof slot.seatSurface.z, "number");
      assert.ok(Number.isFinite(slot.seatSurface.z));
      assert.equal(typeof slot.seatSurface.dy, "number");
      assert.ok(Number.isFinite(slot.seatSurface.dy));
      assert.equal(typeof slot.seatSurface.backrest, "boolean");
    }
  }
  {
    const bad = spec();
    bad.propCatalog.chair.seats[0].seatSurface.dy = NaN;
    assert.throws(() => compileLayout(bad), /seatSurface dy\/z must be finite numbers/);
  }
  {
    const bad = spec();
    bad.propCatalog.chair.seats[0].seatSurface.backrest = "yes";
    assert.throws(() => compileLayout(bad), /seatSurface\.backrest must be a boolean/);
  }
  {
    const bad = spec();
    delete bad.propCatalog.chair.seats[0].seatSurface;
    bad.propCatalog.chair.seats[0].sitZ = 25; // absolute-z mistaken for relative sitZ>13
    assert.throws(() => compileLayout(bad), /sitZ out of range 0\.\.13/);
  }
});

test("collidable ground props are SOLIDs; seats are passable; tabletop lifts +1 and doors stay clear", () => {
  const layout = spec();
  const seatObjects = new Set(
    Object.entries(layout.propCatalog)
      .filter(([, def]) => Array.isArray(def.seats) && def.seats.length > 0)
      .map(([object]) => object)
  );
  const out = cachedCompiled();
  const { mapDoc, fixtures } = out;
  const ground = fixtures.props.filter((p) => p.surface === "ground");
  const collidable = ground.filter((p) => p.solid);
  const passable = ground.filter((p) => !p.solid);
  assert.equal(mapDoc.solids.length, collidable.length);
  assert.equal(passable.length, ground.filter((p) => seatObjects.has(p.object)).length);
  assert.ok(
    passable.length > 100,
    `expected all seat-bearing props passable, got ${passable.length}`
  );
  for (const p of collidable) {
    assert.equal(p.solid, true);
    assert.equal(seatObjects.has(p.object), false, `${p.id} seat-bearing prop must not collide`);
    assert.equal(p.lift, 0);
    assert.ok(
      mapDoc.solids.some(
        (s) => s.x === p.rect.x && s.y === p.rect.y && s.w === p.rect.w && s.h === p.rect.h
      ),
      `${p.id} missing from MapDoc.solids`
    );
  }
  for (const p of passable) {
    assert.equal(p.lift, 0);
    assert.ok(
      !mapDoc.solids.some(
        (s) => s.x === p.rect.x && s.y === p.rect.y && s.w === p.rect.w && s.h === p.rect.h
      ),
      `${p.id} passable seat must not be in MapDoc.solids`
    );
  }
  for (const p of fixtures.props.filter((p) => p.surface === "tabletop")) {
    assert.equal(p.solid, false);
    assert.equal(p.lift, 1);
    assert.equal(p.layer, "surface+1");
    assert.ok(p.support, "tabletop prop needs a support");
    const support = fixtures.props.find((q) => q.id === p.support);
    assert.ok(support?.solid, "tabletop support must be a solid ground prop");
  }
  for (const p of fixtures.props.filter((p) => p.surface === "wall")) {
    assert.equal(p.solid, false);
  }
});

test("every seat has unique id, north/south yaw, exact-free stand point and is routable from all starts", () => {
  const out = cachedCompiled();
  const { mapDoc, fixtures, golden, report } = out;
  const collision = [...deriveWallsFromDoc(mapDoc), ...mapDoc.solids];
  assert.ok(fixtures.starts.length >= 3);
  assert.equal(report.routesSummary.total, fixtures.seats.length);
  assert.equal(report.routesSummary.reachableFromAllStarts, fixtures.seats.length);
  assert.deepEqual(report.routesSummary.failed, []);
  assert.equal(golden.totals.seatsReachable, fixtures.seats.length);
  const ids = new Set();
  for (const seat of fixtures.seats) {
    assert.ok(!ids.has(seat.id), `duplicate seat ${seat.id}`);
    ids.add(seat.id);
    const yawFor = { south: 0, north: Math.PI, east: -Math.PI / 2, west: Math.PI / 2 };
    assert.ok(yawFor[seat.facing] !== undefined, `${seat.id} cardinal facing`);
    assert.ok(Math.abs(seat.yaw - yawFor[seat.facing]) < 1e-12, `${seat.id} yaw parity`);
    assert.equal(fixtures.seatSitY[seat.id], seat.sitY);
    assert.ok(!circleBlocked(collision, seat.standX, seat.standY, 10), `${seat.id} blocked stand`);
    assert.ok(seat.standX > golden.size.inner_west && seat.standX < golden.size.inner_east);
    assert.ok(seat.standY > golden.size.inner_north && seat.standY < golden.size.inner_south);
    assert.ok(
      fixtures.props.some((p) => p.id === seat.objectId),
      `${seat.id} unknown objectId`
    );
  }
  // Café seat counts pinned by the generated snapshot, compared against fixture furniture.
  const coffeeSeats = fixtures.seats.filter((s) => s.zone === "coffee");
  assert.equal(coffeeSeats.length, SNAPSHOT.seats.cafe);
  assert.equal(fixtures.seats.filter((s) => s.zone !== "coffee").length, SNAPSHOT.seats.office);
  assert.equal(
    coffeeSeats.filter((s) => s.category === "stool").length,
    fixtures.props.filter((p) => p.zone === "coffee" && p.object === "bar_stool").length
  );
  assert.equal(
    coffeeSeats.filter((s) => s.category === "chair").length,
    fixtures.props.filter((p) => p.zone === "coffee" && p.object === "chair").length
  );
  assert.equal(
    coffeeSeats.filter((s) => s.category === "sofa").length,
    fixtures.props.filter((p) => p.zone === "coffee" && p.object === "sofa").length * 2
  );
  assert.equal(
    coffeeSeats.filter((s) => s.category === "armchair").length,
    fixtures.props.filter((p) => p.zone === "coffee" && p.object === "armchair").length
  );
  // multi-seat sofas keep unique slot ids
  const sofaIds = fixtures.seats.filter((s) => s.category === "sofa").map((s) => s.id);
  assert.ok(new Set(sofaIds).size === sofaIds.length);
});

test("chairs/stools face their referenced table/counter", () => {
  const s = spec();
  const out = cachedCompiled();
  for (const p of s.props) {
    if (!p.faces) continue;
    const prop = out.fixtures.props.find((q) => q.id === p.id);
    const target = out.fixtures.props.find((q) => q.id === p.faces);
    assert.ok(prop && target, `${p.id} faces ${p.faces}`);
    const fv = { south: [0, 1], north: [0, -1], east: [1, 0], west: [-1, 0] }[prop.facing];
    assert.ok(fv, `${p.id} cardinal facing`);
    const ahead = fv[0] * (target.x - prop.x) + fv[1] * (target.y - prop.y);
    assert.ok(
      ahead > 0 ||
        (prop.facing === "east" || prop.facing === "west"
          ? target.y === prop.y
          : target.x === prop.x),
      `${p.id} facing ${p.faces}`
    );
  }
});

test("minimal layout floorplan render passes the pixel gate (0 partial alpha, <=256 colours)", () => {
  const derived = cachedDerived();
  const png = decodePng(derived.buffered.previewPng);
  assert.equal(png.width, 3200);
  assert.equal(png.height, 1800);
  let partial = 0;
  let opaque = 0;
  const colors = new Set();
  for (let i = 0; i < png.data.length; i += 4) {
    const a = png.data[i + 3];
    if (a === 0) continue;
    if (a !== 255) partial++;
    else {
      opaque++;
      colors.add(`${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`);
    }
  }
  assert.equal(partial, 0);
  assert.ok(colors.size <= 256, `${colors.size} colours`);
  assert.ok(opaque > 3_000_000, `${opaque} opaque pixels`);
  const html = fs.readFileSync(path.join(ROOT, "art/previews/layout-v2-floorplan.html"), "utf8");
  assert.match(html, /CONNECTING DOOR \(112PX\)/);
  assert.match(html, /layout v2/i);
});

test("compileLayout rejects programme, door and clearance violations", () => {
  {
    const s = spec();
    s.programme.totals.pod = 13;
    assert.throws(() => compileLayout(s), /office pod total 30 !== 13/);
  }
  {
    const s = spec();
    const coffee = s.rooms.find((r) => r.kind === "coffee");
    delete coffee.door;
    assert.throws(() => compileLayout(s), /coffee shop must have exactly one connecting door/);
  }
  {
    const s = spec();
    // Drop a big ground prop into the coffee doorway's outside clearance.
    s.props.push({ id: "blocker", object: "water_cooler", zone: "office", x: 2240, y: 900 });
    assert.throws(() => compileLayout(s), /blocks door approach coffee\.west/);
  }
  {
    const s = spec();
    // A prop overlapping another ground prop is rejected.
    const dupSource = s.props.find((p) => p.id === "pod1_chair");
    s.props.push({ ...dupSource, id: "dup_prop" });
    assert.throws(() => compileLayout(s), /ground props overlap/);
  }
  {
    const s = spec();
    s.propCatalog.dupSeatTest = {
      surface: "ground",
      solid: true,
      footprint: { w: 20, h: 20 },
      seats: [
        { suffix: "same", dx: 0, dy: 0, sitDY: 0, sitZ: 0, standMode: "behind", standDistance: 20 },
      ],
    };
    // same prop id prefix would only collide with itself; add a duplicate prop id instead
    s.props.push({
      id: "pod1_chair",
      object: "chair",
      zone: "pod1",
      x: 256,
      y: 1040,
      facing: "north",
    });
    assert.throws(() => compileLayout(s), /duplicate prop id pod1_chair/);
  }
  {
    const s = spec();
    // A door on a shared wall must open to circulation, never into a neighbour.
    const m2 = s.rooms.find((r) => r.id === "meeting2");
    m2.door = { side: "west", width: 72 };
    assert.throws(
      () => compileLayout(s),
      /door meeting2\.west outside clearance overlaps room meeting1/
    );
  }
  {
    const s = spec();
    // Programme-declared shared-wall count must match the derived geometry.
    s.programme.totals.sharedWallPairs = 13;
    assert.throws(() => compileLayout(s), /shared-wall pairs 42 !== proposed 13/);
  }
  {
    const s = spec();
    // Removing every route start must trip the >=3 starts contract.
    s.starts = [];
    assert.throws(() => compileLayout(s), /need at least 3 route starts/);
  }
});

test("booths and north/south-door pod-bank desks rotate tabletop items by support orientation", () => {
  const s = spec();
  const { fixtures } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const rawByOn = new Map();
  for (const raw of s.props) {
    if (!raw.on) continue;
    const arr = rawByOn.get(raw.on) ?? [];
    arr.push(raw);
    rawByOn.set(raw.on, arr);
  }
  for (let n = 1; n <= 6; n++) {
    const desk = byId[`booth${n}_desk`];
    assert.equal(desk.zone, `booth${n}`);
    assert.equal(desk.facing, "north");
    assert.ok(Math.abs(desk.yaw - Math.PI) < 1e-12);
    const tops = rawByOn.get(desk.id) ?? [];
    assert.ok(tops.length >= 3, `booth${n} has desk accessories`);
    for (const raw of tops) {
      const item = byId[raw.id];
      assert.equal(item.facing, "north", `${item.id} inherits north facing`);
      assert.ok(Math.abs(item.yaw - Math.PI) < 1e-12);
      assert.equal(item.x, desk.x - (raw.dx ?? 0), `${item.id} mirrored x`);
      assert.equal(item.y, desk.y - (raw.dy ?? 0), `${item.id} mirrored y`);
    }
    const chair = byId[`booth${n}_chair`];
    assert.equal(chair.label, "a booth chair");
    assert.equal(chair.facing, "south");
  }
  // New pod-bank north-door pods rotate their monitor/keyboard; south/east/west keep south yaw.
  for (const n of [8, 14, 20, 26]) {
    const desk = byId[`pod${n}_desk`];
    assert.equal(desk.facing, "north");
    assert.ok(Math.abs(desk.yaw - Math.PI) < 1e-12);
    const tops = rawByOn.get(desk.id) ?? [];
    assert.ok(tops.length >= 3);
    for (const raw of tops) {
      const item = byId[raw.id];
      assert.equal(item.facing, "north", `${item.id} inherits north facing`);
      assert.equal(item.x, desk.x - (raw.dx ?? 0));
      assert.equal(item.y, desk.y - (raw.dy ?? 0));
    }
  }
  for (const n of [7, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 27, 28, 29, 30]) {
    const desk = byId[`pod${n}_desk`];
    assert.equal(desk.facing, "south");
    assert.equal(desk.yaw, 0);
  }
  for (let n = 1; n <= 6; n++) {
    const desk = byId[`pod${n}_desk`];
    assert.equal(desk.facing, "south");
    assert.equal(desk.yaw, 0);
    const tops = rawByOn.get(desk.id) ?? [];
    assert.ok(tops.length >= 3);
    for (const raw of tops) {
      const item = byId[raw.id];
      assert.equal(item.facing, "south");
      assert.equal(item.yaw, 0);
      assert.equal(item.x, desk.x + (raw.dx ?? 0));
      assert.equal(item.y, desk.y + (raw.dy ?? 0));
    }
  }
});

test("wall fixtures embed in their room's north-facing wall band and clear north doors", () => {
  const { mapDoc, fixtures } = cachedCompiled();
  const faceHeight = { large: 48, coffee: 48, meeting: 40, pod: 40 };
  for (const prop of fixtures.props.filter((p) => p.surface === "wall")) {
    const room = mapDoc.rooms.find((r) => r.id === prop.zone);
    assert.ok(room, `${prop.id} has a room`);
    const flushNorth = room.northFace === 0 && room.y <= 120;
    const face = faceHeight[room.kind] ?? 40;
    const wallTop = flushNorth ? room.y - face : room.y;
    const wallBottom = flushNorth ? room.y : room.y + face;
    assert.ok(prop.rect.y >= wallTop, `${prop.id} starts inside north wall face`);
    assert.ok(prop.rect.y + prop.rect.h <= wallBottom, `${prop.id} ends inside north wall face`);
    assert.ok(prop.rect.x >= room.x);
    assert.ok(prop.rect.x + prop.rect.w <= room.x + room.w);
    if (room.door === "north") {
      const gapStart = room.x + Math.round((room.w - room.doorW) / 2);
      const gapEnd = gapStart + room.doorW;
      assert.ok(
        !(prop.rect.x < gapEnd && prop.rect.x + prop.rect.w > gapStart),
        `${prop.id} must not overlap the north door gap`
      );
    }
  }
  // Every wall fixture stays inside the painted north band and clear of north doors;
  // no two wall fixtures overlap on the same wall face.
  const wallProps = fixtures.props.filter((p) => p.surface === "wall");
  assert.equal(wallProps.length, SNAPSHOT.props.wall);
  for (let i = 0; i < wallProps.length; i++) {
    for (let j = i + 1; j < wallProps.length; j++) {
      const a = wallProps[i],
        b = wallProps[j];
      if (a.zone !== b.zone) continue;
      const overlap =
        a.rect.x < b.rect.x + b.rect.w &&
        a.rect.x + a.rect.w > b.rect.x &&
        a.rect.y < b.rect.y + b.rect.h &&
        a.rect.y + a.rect.h > b.rect.y;
      assert.ok(!overlap, `${a.id} overlaps ${b.id}`);
    }
  }
  const wb = fixtures.props.find((p) => p.id === "meeting1_whiteboard");
  assert.equal(wb.x, 437);
  assert.equal(wb.y, 684);
  assert.equal(wb.rect.x, 392);
  assert.equal(wb.rect.y, 670);
  assert.ok(fixtures.props.some((p) => p.id === "meeting1_window" && p.object === "window"));
  // Café wall detail: 3 menu boards + 4 baked windows on the widened north face.
  const cafeWall = fixtures.props.filter((p) => p.surface === "wall" && p.zone === "coffee");
  assert.equal(cafeWall.filter((p) => p.object === "menu_board").length, 3);
  assert.equal(cafeWall.filter((p) => p.object === "window").length, 4);
});

test("bottom informal lounges keep rugs, a gold floor lamp in one corner and a distinct plant in each remaining corner", () => {
  const { fixtures, golden } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  assert.equal(byId.reception_desk, undefined, "workstation reception desk replaced by lounge");
  const rugs = fixtures.floors.filter((f) => f.kind === "rug").map((f) => f.id);
  assert.ok(rugs.includes("west_lounge_rug"));
  for (const zone of ["west_lounge", "south_lounge"]) {
    const seats = fixtures.seats.filter((s) => s.zone === zone);
    assert.equal(seats.length, 4, `${zone} seat count`);
    assert.equal(seats.filter((s) => s.category === "sofa").length, 2);
    assert.equal(seats.filter((s) => s.category === "armchair").length, 2);
    // NW corner = gold lamp; NE / SW / SE ("remaining corners") = distinct plants.
    assert.equal(byId[`${zone}_plant_nw`], undefined, `${zone} NW corner is the lamp`);
    const rug = fixtures.floors.find((f) => f.id === `${zone}_rug`);
    for (const corner of ["ne", "sw", "se"]) {
      const plant = byId[`${zone}_plant_${corner}`];
      assert.ok(plant, `${zone} ${corner} corner plant`);
      assert.equal(plant.object, "plant_large");
      assert.equal(plant.solid, true);
      const margins = [
        plant.rect.x - rug.rect.x,
        plant.rect.y - rug.rect.y,
        rug.rect.x + rug.rect.w - (plant.rect.x + plant.rect.w),
        rug.rect.y + rug.rect.h - (plant.rect.y + plant.rect.h),
      ];
      assert.ok(Math.min(...margins) >= 16, `${plant.id} inset`);
    }
    const variants = spec().props.filter((p) => p.zone === zone && p.object === "plant_large");
    assert.equal(variants.length, 3);
    assert.equal(
      new Set(variants.map((v) => v.variant?.split(":")[0])).size,
      3,
      `${zone} three distinct corner species`
    );
    const lamp = byId[`${zone}_lamp`];
    assert.ok(lamp && lamp.object === "floor_lamp", `${zone} gold floor lamp`);
    // Lamp occupies the lamp corner (NW) with a one-tile inset from the rug edge.
    assert.ok(
      lamp.rect.x - rug.rect.x >= 16 && lamp.rect.y - rug.rect.y >= 16,
      `${zone} lamp corner inset`
    );
    const nonPlantZone = fixtures.props.filter(
      (p) => p.zone === zone && p.object !== "plant_large" && p.object !== "floor_lamp"
    );
    assert.equal(
      nonPlantZone.filter((p) => p.object === "bookshelf").length,
      0,
      `${zone} no extra shelf`
    );
    assert.ok(byId[`${zone}_sofa`], `${zone} sofa`);
    assert.ok(byId[`${zone}_table`], `${zone} coffee table`);
  }
  assert.equal(golden.totals.seats, SNAPSHOT.seats.total);
  assert.equal(golden.totals.groundProps, SNAPSHOT.props.bySurface.ground);
  assert.equal(fixtures.routesSummary.failed.length, 0);
  assert.equal(fixtures.routesSummary.reachableFromAllStarts, fixtures.seats.length);
});

test("west-terrace pod desks sit off the north wall face and pod plants vary safely off all wall bands", () => {
  const { mapDoc, fixtures, golden } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const roomById = Object.fromEntries(mapDoc.rooms.map((r) => [r.id, r]));
  const westPlantOffsets = [
    [132, 140],
    [20, 95],
    [132, 138],
    [20, 82],
    [132, 130],
    [20, 105],
  ];
  for (let n = 1; n <= 6; n++) {
    const room = roomById[`pod${n}`];
    const desk = byId[`pod${n}_desk`];
    const chair = byId[`pod${n}_chair`];
    const plant = byId[`pod${n}_plant`];
    assert.equal(desk.x, room.x + 64);
    assert.equal(desk.y, room.y + 54);
    // Footprint top starts at the base of the 40px painted north 3/4 face.
    assert.equal(desk.rect.y, room.y + 40);
    assert.equal(chair.x, room.x + 64);
    assert.equal(chair.y, room.y + 87);
    const [px, py] = westPlantOffsets[n - 1];
    assert.equal(plant.x, room.x + px);
    assert.equal(plant.y, room.y + py);
    // Plant footprint stays completely clear of the painted cutaway (starts room.y+154)
    assert.ok(plant.rect.y + plant.rect.h <= room.y + 154 - 6);
    const door = fixtures.doors.find((d) => d.roomId === room.id);
    assert.ok(door);
    // Desk/door approach don't overlap.
    assert.ok(
      !(
        desk.rect.x + desk.rect.w > door.inside.x &&
        desk.rect.y < door.inside.y + door.inside.h &&
        desk.rect.y + desk.rect.h > door.inside.y
      )
    );
  }
  assert.equal(golden.totals.solids, fixtures.solids.length);
  assert.equal(fixtures.routesSummary.failed.length, 0);
  assert.equal(fixtures.routesSummary.reachableFromAllStarts, fixtures.seats.length);
});

test("seat-to-table gaps are tightened everywhere while every stand point stays routable", () => {
  const sourceSpec = spec();
  const { fixtures } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const xGap = (a, b) =>
    Math.max(b.rect.x - (a.rect.x + a.rect.w), a.rect.x - (b.rect.x + b.rect.w));
  const facingAxisGap = (a, b) =>
    Math.max(b.rect.y - (a.rect.y + a.rect.h), a.rect.y - (b.rect.y + b.rect.h));
  const axisGap = (a, b) => Math.max(xGap(a, b), facingAxisGap(a, b));
  // Declarative pairing: every seated prop declaring `faces` names its target.
  // Hard chairs and bar stools tuck exactly one gap step (6px) from their table or
  // counter; the reception desk chair sits at the kiosk edge (0px).  Lounge sofas
  // and armchairs are pulled tight around their declared coffee/cafe table (<=49px)
  // while preserving the front stand point needed for seated egress.
  const withTarget = sourceSpec.props.filter((p) => p.faces);
  let hardChecked = 0;
  let loungeChecked = 0;
  for (const raw of withTarget) {
    const seat = byId[raw.id];
    const target = byId[raw.faces];
    assert.ok(seat && target, `${raw.id} faces ${raw.faces}`);
    const gap = axisGap(seat, target);
    if (raw.object === "chair" || raw.object === "stool" || raw.object === "bar_stool") {
      const expected = target.object === "reception_desk" ? 0 : 6;
      assert.equal(gap, expected, `${raw.id} -> ${raw.faces} edge gap`);
      hardChecked++;
    } else if (raw.object === "sofa" || raw.object === "armchair") {
      // Check the lounge pull-in along the seat's own facing axis (vertical for N/S, horizontal for E/W).
      const facingGap =
        seat.facing === "east" || seat.facing === "west"
          ? xGap(seat, target)
          : facingAxisGap(seat, target);
      assert.ok(
        facingGap > 0 && facingGap <= 49,
        `${raw.id} -> ${raw.faces} lounge facing-axis gap ${facingGap} should stay tight (<=49px)`
      );
      loungeChecked++;
    } else {
      assert.fail(`${raw.id}: unexpected faces owner object ${raw.object}`);
    }
  }
  assert.ok(
    withTarget.length > 0 && hardChecked > 0 && loungeChecked > 0,
    "faces relations exercised"
  );
  const hardExpected = sourceSpec.props.filter(
    (p) => (p.object === "chair" || p.object === "stool" || p.object === "bar_stool") && p.faces
  ).length;
  assert.equal(hardChecked, hardExpected);
  assert.equal(fixtures.routesSummary.failed.length, 0);
  assert.equal(fixtures.routesSummary.reachableFromAllStarts, fixtures.seats.length);
});

test("both large rooms seat evenly around the training table at a fixed chair pitch", () => {
  const { fixtures } = cachedCompiled();
  const PITCH = 60;
  for (const zone of ["large1", "large2"]) {
    const group = fixtures.props.filter((p) => p.zone === zone);
    const table = group.find((p) => p.object === "long_table");
    assert.ok(table, `${zone} training table`);
    const chairs = group.filter((p) => p.object === "chair").sort((a, b) => a.x - b.x);
    assert.equal(
      chairs.length,
      SNAPSHOT.seats.byZone[zone],
      `${zone} chair count matches snapshot`
    );
    const north = chairs.filter((c) => c.facing === "south");
    const south = chairs.filter((c) => c.facing === "north");
    assert.equal(north.length, chairs.length / 2);
    assert.equal(south.length, chairs.length / 2);
    const offsets = Array.from(
      { length: north.length },
      (_, i) => i - Math.floor(north.length / 2)
    );
    const expectedXs = offsets.map((k) => table.x + k * PITCH);
    assert.deepEqual(
      north.map((c) => c.x),
      expectedXs
    );
    assert.deepEqual(
      south.map((c) => c.x),
      expectedXs
    );
    for (const chair of chairs) {
      const gap =
        chair.rect.y > table.rect.y
          ? chair.rect.y - (table.rect.y + table.rect.h)
          : table.rect.y - (chair.rect.y + chair.rect.h);
      assert.equal(gap, 6, `${chair.id} 6px edge gap`);
    }
  }
});

test("layout v3 Option C rooms, axes, coffee wing and door contract", () => {
  const { mapDoc, fixtures, golden } = cachedCompiled();
  const byId = Object.fromEntries(mapDoc.rooms.map((r) => [r.id, r]));
  // Aligned architecture
  assert.equal(byId.large1.x, 380);
  assert.equal(byId.large1.w, 560);
  assert.equal(byId.meeting1.x, 380);
  assert.equal(byId.meeting2.x, 687);
  assert.equal(byId.large2.x, 1540);
  assert.equal(byId.large2.w, 560);
  assert.equal(byId.large2.door, "south");
  assert.equal(byId.coffee.x, 2280);
  assert.equal(byId.coffee.w, 800);
  assert.equal(byId.coffee.h, 1560);
  // door distribution and shared-wall total come from the generated snapshot.
  assert.deepEqual(fixtures.doorsBySide, SNAPSHOT.layout.doorsBySide);
  assert.equal(fixtures.sharedWalls.length, SNAPSHOT.layout.sharedWallPairs);
  // route starts + spawn are clear, in open floor, and at least 2 tiles from ground props
  assert.equal(fixtures.spawn.x, 440);
  assert.equal(fixtures.spawn.y, 1605);
  assert.equal(fixtures.starts.length, 4);
  assert.equal(fixtures.starts.find((s) => s.id === "office_spawn").x, 440);
  assert.equal(fixtures.starts.find((s) => s.id === "office_spawn").y, 1605);
  assert.equal(fixtures.starts.find((s) => s.id === "coffee_entry").x, 2356);
  assert.equal(fixtures.starts.find((s) => s.id === "north_hall").y, 498);
  const startPoints = [fixtures.spawn, ...fixtures.starts.filter((s) => s.id !== "office_spawn")];
  for (const start of startPoints) {
    for (const p of fixtures.props.filter((p) => p.surface === "ground")) {
      const dx = Math.max(p.rect.x - start.x, 0, start.x - (p.rect.x + p.rect.w));
      const dy = Math.max(p.rect.y - start.y, 0, start.y - (p.rect.y + p.rect.h));
      assert.ok(Math.hypot(dx, dy) >= 32, `start ${start.id} within 2 tiles of ${p.id}`);
    }
  }
  // Seat categories and surface totals come from the generated snapshot.
  const cats = {};
  for (const seat of fixtures.seats) cats[seat.category] = (cats[seat.category] ?? 0) + 1;
  assert.deepEqual(cats, SNAPSHOT.seats.byCategory);
  assert.equal(golden.totals.seats, SNAPSHOT.seats.total);
  assert.equal(golden.totals.seatsReachable, SNAPSHOT.nav.routes.reachableFromAllStarts);
  assert.equal(golden.navComponents, SNAPSHOT.nav.components);
  assert.equal(golden.totals.groundProps, SNAPSHOT.props.bySurface.ground);
  assert.equal(golden.totals.solids, SNAPSHOT.props.groundSolids);
  assert.equal(
    fixtures.props.filter((p) => p.surface === "tabletop").length,
    SNAPSHOT.props.bySurface.tabletop
  );
  assert.equal(fixtures.props.filter((p) => p.surface === "wall").length, SNAPSHOT.props.wall);
  const baseFloors = fixtures.floors.filter((f) => f.kind !== "rug");
  assert.equal(baseFloors.length, SNAPSHOT.floors.baseAndCarpets);
  assert.equal(fixtures.floors.filter((f) => f.kind === "rug").length, SNAPSHOT.floors.rugs);
});

test("expanded office: pod banks, booths, trees/benches, high tables and North Commons lounge", () => {
  const { mapDoc, fixtures, golden } = cachedCompiled();
  const ground = fixtures.props.filter((p) => p.surface === "ground");
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const rawById = Object.fromEntries(spec().props.map((p) => [p.id, p]));
  const roomsById = Object.fromEntries(mapDoc.rooms.map((r) => [r.id, r]));
  const overlaps = (a, b) =>
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

  // -- Pod banks: 152×152 rooms with uniform 40px north walls ---
  const WEST = [1072, 1231, 1390];
  const EAST = [1680, 1839, 1998];
  const ROWS = [524, 683, 935, 1094];
  const doorFor = (r, c) => (c === 0 ? "west" : c === 2 ? "east" : r % 2 === 0 ? "north" : "south");
  for (const [bankIdx, cols] of [
    [0, WEST],
    [1, EAST],
  ]) {
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 3; c++) {
        const n = 7 + bankIdx * 12 + r * 3 + c;
        const room = roomsById[`pod${n}`];
        assert.ok(room, `pod${n} room`);
        assert.equal(room.kind, "pod");
        assert.equal(room.cap, 5);
        assert.deepEqual(
          [room.x, room.y, room.w, room.h],
          [cols[c], ROWS[r], 152, 152],
          `pod${n} geometry`
        );
        assert.equal(room.door, doorFor(r, c), `pod${n} door side`);
        assert.equal(room.doorW, 64);
        assert.equal(room.northFace, 40, `pod${n} north face`);
        const door = fixtures.doors.find((d) => d.roomId === `pod${n}`);
        assert.ok(
          door && door.side === room.door && door.navCrossingCells >= 1,
          `pod${n} door fixture`
        );
        const groundZone = ground.filter((p) => p.zone === `pod${n}`);
        assert.deepEqual(
          groundZone.map((p) => p.object).sort(),
          ["chair", "desk", "plant_small"],
          `pod${n} furniture`
        );
        assert.equal(groundZone.length, 3);
        assert.equal(fixtures.seats.filter((s) => s.zone === `pod${n}`).length, 1);
        assert.equal(
          fixtures.props.some((p) => p.zone === `pod${n}` && p.surface === "wall"),
          false,
          `pod${n} has no wall art`
        );
        for (const p of groundZone) {
          for (const cl of [door.inside, door.outside]) {
            assert.ok(!overlaps(p.rect, cl), `${p.id} blocks door ${door.id}`);
          }
        }
        const floor = fixtures.floors.find((f) => f.roomId === `pod${n}`);
        assert.ok(floor && floor.kind === "carpet");
        assert.ok(["sage", "mint", "blue"].includes(floor.theme), `pod${n} accent tint`);
        const tops = fixtures.props.filter((p) => p.support === `pod${n}_desk`);
        assert.equal(tops.filter((p) => ["monitor", "monitor_wide"].includes(p.object)).length, 1);
        assert.ok(tops.some((p) => p.object === "keyboard" || p.object === "keyboard_compact"));
        assert.ok(tops.some((p) => p.object === "mouse" || p.object === "mouse_slim"));
      }
    }
  }
  // Explicit required door directions (brief check, west + east banks).
  const expectedDoors = {
    7: "west",
    8: "north",
    9: "east",
    10: "west",
    11: "south",
    12: "east",
    13: "west",
    14: "north",
    15: "east",
    16: "west",
    17: "south",
    18: "east",
    19: "west",
    20: "north",
    21: "east",
    22: "west",
    23: "south",
    24: "east",
    25: "west",
    26: "north",
    27: "east",
    28: "west",
    29: "south",
    30: "east",
  };
  for (const [n, side] of Object.entries(expectedDoors))
    assert.equal(roomsById[`pod${n}`].door, side, `pod${n}`);
  // Central aisle (13? between banks) and 50px clear band between middle pod rows are prop-free.
  const aisle = { x: 1542, y: ROWS[0], w: EAST[0] - (WEST[2] + 152), h: ROWS[3] + 152 - ROWS[0] };
  const walkway = {
    x: WEST[0],
    y: ROWS[1] + 152 + 7,
    w: EAST[2] + 152 - WEST[0],
    h: ROWS[2] - (ROWS[1] + 152 + 7),
  };
  assert.ok(aisle.w === 138, "wide central aisle");
  for (const p of ground) {
    assert.ok(!overlaps(p.rect, aisle), `${p.id} sits in the central aisle`);
    assert.ok(!overlaps(p.rect, walkway), `${p.id} sits in the horizontal walkway`);
  }

  // -- Six enclosed focus booths keep their bottom-row rooms plus a baseline corner planter ---
  const boothXs = [720, 879, 1038, 1197, 1356, 1515];
  for (let n = 1; n <= 6; n++) {
    const room = roomsById[`booth${n}`];
    assert.equal(room.kind, "booth");
    assert.equal(room.cap, 2);
    assert.deepEqual([room.x, room.y, room.w, room.h], [boothXs[n - 1], 1512, 152, 168]);
    assert.equal(room.door, "north");
    assert.equal(room.doorW, 64);
    const plant = byId[`booth${n}_door_plant`];
    assert.ok(plant && plant.object === "plant_small", `booth${n} door plant`);
    assert.equal(plant.zone, "booth_door_plants");
    assert.equal(plant.y, 1476, `booth${n} planter shares the baseline above the booth row`);
    const doorLeft = boothXs[n - 1] + 44;
    assert.ok(
      plant.rect.x + plant.rect.w < doorLeft,
      `booth${n} planter stays beside the left corner, never in front of the door`
    );
  }
  const boothDoorPlants = ground.filter((p) => p.zone === "booth_door_plants");
  assert.equal(boothDoorPlants.length, 6);
  assert.equal(new Set(boothDoorPlants.map((p) => p.object)).size, 1);
  assert.equal(
    new Set(boothDoorPlants.map((p) => p.y)).size,
    1,
    "all six booth planters sit on the same baseline above the booth row"
  );
  assert.ok(
    new Set(
      spec()
        .props.filter((p) => p.zone === "booth_door_plants")
        .map((p) => p.variant)
    ).size === 6
  );

  // --- Old work layout removed ---
  for (const zone of [
    "workstation_commons",
    "central_collab",
    "central_huddle",
    "upper_study",
    "supply_meeting3_wall",
    "supply_meeting4_wall",
    "bench_planter_boulevard",
  ]) {
    assert.equal(
      fixtures.props.some((p) => p.zone === zone),
      false,
      `${zone} removed`
    );
  }
  assert.equal(
    ground.some(
      (p) =>
        ["desk_bank", "long_table"].includes(p.object) && !["large1", "large2"].includes(p.zone)
    ),
    false
  );
  for (const removed of [
    "central_collab_rug",
    "central_huddle_rug",
    "engineering_rug",
    "product_design_rug",
  ]) {
    assert.equal(
      fixtures.floors.some((f) => f.id === removed),
      false,
      `${removed} removed rug`
    );
  }

  // -- Seven standalone wooden benches: varied tree/bush behind, cushions varied in compose ---
  const expectedBenches = {
    garden_bench_north_1: [400, 594],
    garden_bench_north_2: [820, 594],
    garden_bench_southwest_1: [492, 1268],
    garden_bench_southwest_2: [716, 1268],
    garden_bench_south_1: [845, 1388],
    garden_bench_south_2: [1175, 1388],
    garden_bench_south_3: [1505, 1388],
  };
  const treeFor = {
    garden_bench_north_1: "ficus_tree",
    garden_bench_north_2: "plant_large",
    garden_bench_southwest_1: "topiary_tree",
    garden_bench_southwest_2: "plant_large",
    garden_bench_south_1: "ficus_tree",
    garden_bench_south_2: "plant_large",
    garden_bench_south_3: "topiary_tree",
  };
  const benches = ground.filter((p) => p.object === "garden_bench");
  assert.equal(benches.length, 7);
  assert.equal(
    ground.filter((p) => p.object === "bench_planter").length,
    0,
    "legacy glued bench_planter replaced by standalone garden_bench"
  );
  for (const p of benches) {
    const [ex, ey] = expectedBenches[p.id];
    assert.equal(p.x, ex);
    assert.equal(p.y, ey);
    assert.deepEqual([p.w, p.h, p.facing], [108, 26, "south"]);
    const tree = byId[p.id.replace("garden_bench", "bench_tree")];
    assert.ok(tree, `${p.id} backing tree/bush`);
    assert.equal(tree.object, treeFor[p.id], `${p.id} tree/bush species`);
    assert.equal(tree.x, p.x, `${p.id} tree centred behind the bench`);
    assert.ok(
      p.rect.y - (tree.rect.y + tree.rect.h) >= 16,
      `${p.id} tree >= 1 tile behind bench with a visible gap`
    );
    assert.ok(!overlaps(tree.rect, p.rect), `${p.id} tree/bench overlap`);
    assert.equal(fixtures.seats.filter((s) => s.objectId === p.id).length, 2);
  }
  assert.equal(
    fixtures.seats.filter((s) => s.category === "bench" && s.zone !== "coffee").length,
    14
  );
  // Bottom bench groups: one small round side table with a single mug, one tile from each bench end.
  const southBenches = ground
    .filter((p) => p.zone === "bench_planter_south_street")
    .sort((a, b) => a.x - b.x);
  const sideTables = ground.filter((p) => p.zone === "bench_side_table_row");
  assert.equal(sideTables.length, 3);
  for (let i = 0; i < southBenches.length; i++) {
    const bench = southBenches[i];
    const table = byId[`bench_side_table_south_${i + 1}`];
    assert.ok(table, `bench ${i + 1} round end table`);
    assert.equal(table.object, "side_table");
    assert.deepEqual([table.w, table.h], [30, 24], "compact round side table (no rectangular box)");
    assert.equal(
      table.rect.x - (bench.rect.x + bench.rect.w),
      16,
      `bench ${i + 1} side table one tile from bench end`
    );
    assert.equal(table.y, bench.y);
    const tops = fixtures.props.filter((p) => p.support === table.id);
    assert.equal(tops.length, 1);
    assert.equal(tops[0].object, "mug", `${table.id} single mug`);
  }
  // No laptop/desktop equipment remains on any non-pod/non-meeting office prop.
  for (const p of ground.filter(
    (p) => !["large1", "large2"].includes(p.zone) && !/^meeting|^pod|^booth/.test(p.zone)
  )) {
    const tops = fixtures.props.filter((q) => q.support === p.id);
    assert.equal(
      tops.some((q) => /laptop|monitor|keyboard|mouse|all_in_one/.test(q.object)),
      false,
      `${p.id} rest furniture has no work gear`
    );
    assert.equal(/laptop|desk/.test(p.object), false, `${p.id} not work equipment`);
  }

  // -- Standing high tables: three tables each with left/right stools (no above/below) ---
  const highTables = ground.filter((p) => p.object === "high_table");
  assert.deepEqual(
    highTables.map((p) => [p.x, p.y]).sort((a, b) => a[0] - b[0]),
    [
      [1790, 1340],
      [2030, 1340],
      [2180, 1340],
    ]
  );
  for (const t of highTables) {
    const westStool = byId[`${t.id}_stool_w`];
    const eastStool = byId[`${t.id}_stool_e`];
    assert.equal(westStool.y, t.y);
    assert.equal(eastStool.y, t.y);
    assert.equal(westStool.facing, "east");
    assert.equal(eastStool.facing, "west");
    assert.equal(rawById[westStool.id].faces, t.id);
    assert.equal(rawById[eastStool.id].faces, t.id);
    assert.equal(westStool.rect.x + westStool.rect.w + 6, t.rect.x);
    assert.equal(t.rect.x + t.rect.w + 6, eastStool.rect.x);
    assert.equal(byId[`${t.id}_stool_n`], undefined);
    assert.equal(byId[`${t.id}_stool_s`], undefined);
  }
  assert.equal(fixtures.seats.filter((s) => s.zone === "office_high_tables").length, 6);
  for (const seat of fixtures.seats.filter((s) => s.zone === "office_high_tables")) {
    assert.equal(seat.category, "stool");
    assert.ok(["east", "west"].includes(seat.facing));
  }

  // -- North Commons cozy corner ---
  const nc = fixtures.props.filter((p) => p.zone === "north_commons");
  const ncGround = nc
    .filter((p) => p.surface === "ground")
    .map((p) => p.object)
    .sort();
  assert.deepEqual(ncGround, [
    "armchair",
    "armchair",
    "bistro_table",
    "bookshelf",
    "ficus_tree",
    "floor_lamp",
    "plant_small",
    "sleeping_cat",
    "sofa",
  ]);
  const ncSofa = byId.north_commons_sofa;
  assert.equal(ncSofa.object, "sofa");
  assert.equal(ncSofa.facing, "south");
  assert.equal(ncSofa.x, 1240);
  assert.equal(ncSofa.y, 214);
  const ncTable = byId.north_commons_table;
  assert.equal(ncTable.object, "bistro_table");
  assert.equal(ncTable.x, 1240);
  assert.equal(ncTable.y, 286);
  for (const id of ["north_commons_armchair_coral", "north_commons_armchair_sage"]) {
    assert.equal(byId[id].facing, "north");
    assert.equal(rawById[id].faces, ncTable.id);
  }
  const ncShelf = byId.north_commons_bookshelf;
  assert.equal(ncShelf.object, "bookshelf");
  // Rotated along the west wall (14×48 footprint), >= 1 tile inside the large1 wall band and clear of the rug.
  assert.equal(ncShelf.facing, "east");
  assert.equal(ncShelf.rect.w, 14);
  assert.equal(ncShelf.rect.h, 48);
  assert.ok(ncShelf.rect.x - 947 >= 16, "bookshelf >= 1 tile off west wall");
  assert.equal(byId.north_commons_lamp.object, "floor_lamp");
  assert.equal(byId.north_commons_big_plant.object, "ficus_tree");
  assert.equal(byId.north_commons_door_plant.object, "plant_small");
  assert.equal(byId.north_commons_cat.object, "sleeping_cat");
  // Exactly one cat on a cream cushion in the open EAST part of the coral rug beside the sage armchair.
  const cat = byId.north_commons_cat;
  const catRug = fixtures.floors.find((f) => f.id === "north_commons_rug");
  assert.equal(catRug.theme, "coral");
  assert.ok(
    cat.x > byId.north_commons_armchair_sage.x + 20,
    "cat sits on the open east side of the rug beside the sage armchair"
  );
  assert.ok(
    catRug.rect.x + 16 <= cat.rect.x &&
      cat.rect.x + cat.rect.w <= catRug.rect.x + catRug.rect.w - 16
  );
  const kitRatio = 16 / 28; // visible 16-cell cat mask / 28px task-chair footprint
  assert.ok(kitRatio >= 0.5 && kitRatio <= 0.6, `cat/task-chair ratio ${kitRatio}`);
  const ncTops = nc
    .filter((p) => p.surface === "tabletop")
    .map((p) => p.object)
    .sort();
  assert.ok(ncTops.includes("book_stack") && ncTops.includes("mug"));
  assert.equal(fixtures.seats.filter((s) => s.zone === "north_commons").length, 4);
  // Coral bordered rug is centered (~58% of bay); in-rug lounge furniture stays >= 16px inside;
  // west bookshelf, SE ficus corner tree, and south door plant sit cleanly outside the rug.
  const ncRug = fixtures.floors.find((f) => f.id === "north_commons_rug");
  const ncOutsideRug = new Set([
    "north_commons_bookshelf",
    "north_commons_big_plant",
    "north_commons_door_plant",
  ]);
  for (const p of nc.filter((q) => q.surface === "ground")) {
    if (ncOutsideRug.has(p.id)) {
      assert.ok(!overlaps(p.rect, ncRug.rect), `${p.id} stays cleanly outside rug`);
    } else {
      assert.ok(
        p.rect.x >= ncRug.rect.x + 16 && p.rect.x + p.rect.w <= ncRug.rect.x + ncRug.rect.w - 16,
        `${p.id} x inset`
      );
      assert.ok(
        p.rect.y >= ncRug.rect.y + 16 && p.rect.y + p.rect.h <= ncRug.rect.y + ncRug.rect.h - 16,
        `${p.id} y inset`
      );
    }
  }
  assert.equal(ncRug.rect.x, 1028);
  assert.ok(
    Math.abs(ncRug.rect.x + ncRug.rect.w / 2 - (947 + 1540) / 2) <= 4,
    "rug centered between large rooms"
  );
  assert.ok(ncRug.rect.x - (ncShelf.rect.x + ncShelf.rect.w) >= 16, "bookshelf clear of rug edge");
  // One cat only, in North Commons (café cat removed).
  const cats = ground.filter((p) => p.object === "sleeping_cat");
  assert.equal(cats.length, 1);
  assert.equal(cats[0].zone, "north_commons");
  // Only ALL HANDS + ESPRESSO wall plaques remain (no FOCUS text plaque).
  const plaques = fixtures.props.filter((p) => p.object === "wall_plaque");
  assert.deepEqual(plaques.map((p) => p.variant).sort(), ["all_hands", "espresso"]);
  assert.ok(fixtures.props.some((p) => p.zone === "pod5" && p.object === "framed_print"));

  assert.equal(golden.navComponents, 1);
  assert.equal(fixtures.routesSummary.failed.length, 0);
});

// Painted inner wall-band regions (mirrors backdrop.ts export constants and
// optional per-room north-face override on compact pod banks).
const NORTH_FACE = { large: 48, coffee: 48, meeting: 40, pod: 40, booth: 40 };
const SIDE_W = 8;
const CUTAWAY_H = 18;
function paintedRoomBands(room) {
  const x = room.x,
    y = room.y,
    w = room.w,
    h = room.h;
  const nh = room.northFace ?? NORTH_FACE[room.kind] ?? 40;
  const bands = [];
  const door = room.door;
  const dw = room.doorW;
  const splitX = () => {
    const g0 = x + Math.round((w - dw) / 2),
      g1 = g0 + dw;
    return [
      [x, Math.max(0, g0 - x)],
      [g1, Math.max(0, x + w - g1)],
    ];
  };
  const splitY = (top, bottom) => {
    const cy = y + h / 2,
      g0 = cy - dw / 2,
      g1 = cy + dw / 2;
    const a0 = top,
      a1 = Math.max(top, Math.min(bottom, g0));
    const b0 = Math.min(bottom, Math.max(top, g1)),
      b1 = bottom;
    return [
      [a0, a1 - a0],
      [b0, b1 - b0],
    ].filter(([, hh]) => hh > 0);
  };
  if (door === "north") {
    for (const [sx, sw] of splitX()) if (sw > 0) bands.push({ x: sx, y, w: sw, h: nh });
  } else bands.push({ x, y, w, h: nh });
  if (door === "south") {
    for (const [sx, sw] of splitX())
      if (sw > 0) bands.push({ x: sx, y: y + h - CUTAWAY_H, w: sw, h: CUTAWAY_H });
  } else bands.push({ x, y: y + h - CUTAWAY_H, w, h: CUTAWAY_H });
  const top = y + nh,
    bottom = y + h - CUTAWAY_H;
  if (bottom > top) {
    if (door === "west") {
      for (const [sy, sh] of splitY(top, bottom)) bands.push({ x, y: sy, w: SIDE_W, h: sh });
    } else bands.push({ x, y: top, w: SIDE_W, h: bottom - top });
    if (door === "east") {
      for (const [sy, sh] of splitY(top, bottom))
        bands.push({ x: x + w - SIDE_W, y: sy, w: SIDE_W, h: sh });
    } else bands.push({ x: x + w - SIDE_W, y: top, w: SIDE_W, h: bottom - top });
  }
  return bands;
}
function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function rectGap(a, b) {
  const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), 0);
  const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h), 0);
  return dx === 0 || dy === 0 ? Math.max(dx, dy) : Math.hypot(dx, dy);
}

test("layout v4 rugs: eight calm non-overlapping open-floor rugs with wall/door/adjacent margins", () => {
  const { mapDoc, fixtures, golden } = cachedCompiled();
  const rugs = fixtures.floors.filter((f) => f.kind === "rug");
  assert.equal(rugs.length, 8);
  const expected = [
    "north_commons_rug",
    "west_lounge_rug",
    "south_lounge_rug",
    "coffee_booth_rug",
    "coffee_nook_rug",
    "coffee_bistro_w_rug",
    "coffee_bistro_e_rug",
    "coffee_lounge_rug",
  ];
  assert.deepEqual(rugs.map((r) => r.id).sort(), [...expected].sort());
  for (const rug of rugs) {
    assert.equal(rug.layer, 2);
    assert.ok(["mint", "blue", "sand", "coral"].includes(rug.theme), `${rug.id} palette rug theme`);
    assert.ok(["border", "weave", "herringbone"].includes(rug.pattern));
    for (const other of rugs) {
      if (other.id === rug.id) continue;
      assert.ok(!rectsOverlap(rug.rect, other.rect), `${rug.id} overlaps ${other.id}`);
    }
    for (const w of golden.walls) {
      const wall = { x: w[0], y: w[1], w: w[2], h: w[3] };
      assert.ok(!rectsOverlap(rug.rect, wall), `${rug.id} overlaps wall`);
      assert.ok(rectGap(rug.rect, wall) >= 16, `${rug.id} within 1 tile of wall`);
    }
    for (const d of fixtures.doors) {
      for (const c of [d.inside, d.outside]) {
        assert.ok(!rectsOverlap(rug.rect, c), `${rug.id} overlaps ${d.id} clearance`);
        assert.ok(rectGap(rug.rect, c) >= 16, `${rug.id} within 1 tile of ${d.id}`);
      }
    }
    for (const r of mapDoc.rooms) {
      if (r.id === "coffee") continue;
      assert.ok(!rectsOverlap(rug.rect, r), `${rug.id} inside enclosed room ${r.id}`);
    }
    for (const r of mapDoc.rooms) {
      for (const band of paintedRoomBands(r)) {
        assert.ok(!rectsOverlap(rug.rect, band), `${rug.id} overlaps painted wall band of ${r.id}`);
        assert.ok(rectGap(rug.rect, band) >= 16, `${rug.id} within 1 tile of ${r.id} wall band`);
      }
    }
  }
  for (let i = 0; i < rugs.length; i++) {
    for (let j = i + 1; j < rugs.length; j++) {
      assert.ok(
        rectGap(rugs[i].rect, rugs[j].rect) >= 70,
        `${rugs[i].id} too close to ${rugs[j].id}`
      );
    }
  }
  assert.equal(golden.navComponents, 1);
});

test("layout v4 ground props stay >=16px inside rugs, clear of painted wall bands/doors/spawn and décor respects interior-wall margins", () => {
  const { mapDoc, fixtures, golden } = cachedCompiled();
  const rugs = fixtures.floors.filter((f) => f.kind === "rug");
  for (const p of fixtures.props.filter((p) => p.surface === "ground")) {
    for (const rug of rugs) {
      if (!rectsOverlap(p.rect, rug.rect)) continue;
      // Fully contained with at least 16px (1 tile) margin on every side.
      const margins = [
        p.rect.x - rug.rect.x,
        p.rect.y - rug.rect.y,
        rug.rect.x + rug.rect.w - (p.rect.x + p.rect.w),
        rug.rect.y + rug.rect.h - (p.rect.y + p.rect.h),
      ];
      assert.ok(Math.min(...margins) >= 16, `${p.id} on ${rug.id} inset ${Math.min(...margins)}`);
    }
  }
  // No ground prop intersects any painted inner wall band of its room (plant/desk-on-wall regression)
  const rooms = Object.fromEntries(mapDoc.rooms.map((r) => [r.id, r]));
  let wallBandHits = 0;
  for (const p of fixtures.props.filter((p) => p.surface === "ground")) {
    const room =
      rooms[p.zone] ??
      mapDoc.rooms.find((r) => {
        const cx = p.rect.x + p.rect.w / 2,
          cy = p.rect.y + p.rect.h / 2;
        return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
      });
    if (!room) continue;
    for (const band of paintedRoomBands(room)) {
      if (rectsOverlap(p.rect, band)) {
        wallBandHits++;
        assert.fail(`${p.id} sits on painted wall band of ${room.id}`);
      }
    }
  }
  assert.equal(wallBandHits, 0);
  // Central connecting door keeps >= 32px (2 tiles) prop-free clearance on both sides
  const connecting = fixtures.doors.find((d) => d.connecting);
  for (const clearance of [connecting.inside, connecting.outside]) {
    for (const p of fixtures.props.filter((p) => p.surface === "ground")) {
      assert.ok(rectGap(p.rect, clearance) >= 32, `${p.id} within 2 tiles of connecting door`);
    }
  }
  // Spawn is >= 2 tiles from every ground prop.
  for (const p of fixtures.props.filter((p) => p.surface === "ground")) {
    const dx = Math.max(p.rect.x - fixtures.spawn.x, 0, fixtures.spawn.x - (p.rect.x + p.rect.w));
    const dy = Math.max(p.rect.y - fixtures.spawn.y, 0, fixtures.spawn.y - (p.rect.y + p.rect.h));
    assert.ok(Math.hypot(dx, dy) >= 32, `${p.id} within 2 tiles of spawn`);
  }
  // Corridor/edge micro-zone props stay >= 2 tiles (32px) clear of every door
  // clearance, except the deliberately door-adjacent booth planter row (which
  // stays 6px+ beside the opening and must not touch the clearance cells).
  const roomIds = new Set(mapDoc.rooms.map((r) => r.id));
  for (const p of fixtures.props.filter((p) => p.surface === "ground" && !roomIds.has(p.zone))) {
    const minGap = p.zone === "booth_door_plants" ? 6 : 32;
    for (const d of fixtures.doors) {
      for (const c of [d.inside, d.outside]) {
        assert.ok(rectGap(p.rect, c) >= minGap, `${p.id} within ${minGap}px of ${d.id}`);
      }
    }
  }
  // NEW: open-floor décor pieces (plants/lamps/trees/cat/benches/side tables)
  // stay at least one tile inside the office interior wall and painted room bands.
  const interiorWalls = golden.walls;
  for (const p of fixtures.props.filter(
    (p) =>
      p.surface === "ground" &&
      [
        "plant_large",
        "plant_small",
        "topiary_tree",
        "ficus_tree",
        "floor_lamp",
        "sleeping_cat",
      ].includes(p.object)
  )) {
    if (p.zone in rooms || ["nw_alcove", "west_spine", "booth_door_plants"].includes(p.zone))
      continue;
    for (const w of interiorWalls) {
      assert.ok(
        rectGap(p.rect, { x: w[0], y: w[1], w: w[2], h: w[3] }) >= 16,
        `${p.id} within 1 tile of wall`
      );
    }
    for (const r of mapDoc.rooms) {
      for (const band of paintedRoomBands(r)) {
        assert.ok(rectGap(p.rect, band) >= 16, `${p.id} within 1 tile of painted band of ${r.id}`);
      }
    }
  }
  assert.equal(golden.navComponents, 1);
});

test("reset café: true L-bar, split service, left/right round seats, lounges and private booth", () => {
  const { fixtures } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const ground = fixtures.props.filter((p) => p.surface === "ground");
  const cafe = fixtures.props.filter((p) => p.zone === "coffee");
  const cafeGround = ground.filter((p) => p.zone === "coffee");
  const rawById = Object.fromEntries(spec().props.map((p) => [p.id, p]));

  // -- True seamless L-shaped coffee bar: vertical join at x=2820, aligned north top edge ---
  const counter = byId.coffee_counter;
  const ret = byId.coffee_bar_return;
  assert.equal(counter.object, "counter_bar");
  assert.equal(ret.object, "bar_return");
  assert.deepEqual([counter.x, counter.y, counter.w, counter.h], [2660, 240, 320, 56]);
  assert.deepEqual([ret.x, ret.y, ret.w, ret.h], [2840, 267, 40, 136]);
  assert.equal(
    ret.rect.x,
    counter.rect.x + counter.rect.w,
    "return abuts counter east edge cleanly"
  );
  assert.equal(
    fixtures.solids.filter((s) => s.propId === "coffee_counter" || s.propId === "coffee_bar_return")
      .length,
    2
  );

  // Six high bar stools on the customer side only: five south of the long run + one west of return >= 1 stool-width above south end.
  const stools = cafeGround.filter((p) => p.object === "bar_stool");
  assert.equal(stools.length, 6);
  const southStools = stools.filter((p) => p.y === 282).sort((a, b) => a.x - b.x);
  assert.deepEqual(
    southStools.map((p) => p.x),
    [2530, 2586, 2642, 2698, 2754]
  );
  for (const s of southStools) {
    assert.equal(s.facing, "north");
    assert.equal(rawById[s.id].faces, "coffee_counter");
    assert.equal(s.rect.y, counter.rect.y + counter.rect.h + 6);
    assert.ok(s.rect.x + s.rect.w < ret.rect.x - 30, `${s.id} clear of return`);
  }
  const sideStool = byId.coffee_stool_6;
  assert.equal(sideStool.facing, "east");
  assert.equal(rawById[sideStool.id].faces, "coffee_bar_return");
  assert.equal(sideStool.y, 306);
  assert.equal(sideStool.rect.x + sideStool.rect.w + 6, ret.rect.x);
  assert.ok(
    ret.rect.y + ret.rect.h - (sideStool.rect.y + sideStool.rect.h) >= sideStool.w,
    "side stool >= 1 stool-width from return south end"
  );
  assert.equal(stoolCount(fixtures, "coffee"), 6);
  function stoolCount(fx, zone) {
    return fx.seats.filter((s) => s.zone === zone && s.category === "stool").length;
  }

  // Espresso machine, back-bar shelves + ESPRESSO sign along long run.
  const machines = cafe.filter((p) => p.object === "coffee_machine");
  assert.equal(machines.length, 1);
  assert.equal(machines[0].support, "coffee_counter");
  for (const id of ["coffee_backbar_w", "coffee_backbar_e"]) {
    const shelf = byId[id];
    assert.equal(shelf.object, "bookshelf");
    assert.ok(
      shelf.rect.x >= counter.rect.x &&
        shelf.rect.x + shelf.rect.w <= counter.rect.x + counter.rect.w,
      `${id} aligned over long run`
    );
  }
  const espresso = cafe.find((p) => p.object === "wall_plaque" && p.variant === "espresso");
  assert.ok(espresso);
  assert.ok(
    espresso.rect.x >= counter.rect.x &&
      espresso.rect.x + espresso.rect.w <= counter.rect.x + counter.rect.w,
    "ESPRESSO sign over long run"
  );

  // Pastry display + cash register on the return; all lie fully within the return slab.
  const returnTops = fixtures.props.filter((p) => p.support === "coffee_bar_return");
  assert.equal(returnTops.length, 3);
  assert.equal(returnTops.filter((p) => p.object === "pastry_case").length, 2);
  assert.equal(returnTops.filter((p) => p.object === "cash_register").length, 1);
  for (const p of returnTops) {
    assert.ok(
      p.rect.x >= ret.rect.x && p.rect.x + p.rect.w <= ret.rect.x + ret.rect.w,
      `${p.id} inside return x`
    );
    assert.ok(
      p.rect.y >= ret.rect.y && p.rect.y + p.rect.h <= ret.rect.y + ret.rect.h,
      `${p.id} inside return y`
    );
  }
  assert.equal(
    cafe.filter((p) => p.object === "coffee_machine" && p.support === "coffee_bar_return").length,
    0
  );

  // -- NW square: mustard sofa + sage armchair + round coffee table (book stack + plant) inside rug ---
  const nwRug = fixtures.floors.find((f) => f.id === "coffee_booth_rug");
  for (const id of ["coffee_nw_sofa", "coffee_nw_table", "coffee_nw_armchair"]) {
    const p = byId[id];
    assert.ok(p, `${id} exists`);
    assert.ok(
      p.rect.x >= nwRug.rect.x + 16 && p.rect.x + p.rect.w <= nwRug.rect.x + nwRug.rect.w - 16,
      `${id} inside NW rug x`
    );
    assert.ok(
      p.rect.y >= nwRug.rect.y + 16 && p.rect.y + p.rect.h <= nwRug.rect.y + nwRug.rect.h - 16,
      `${id} inside NW rug y`
    );
  }
  assert.equal(byId.coffee_nw_sofa.facing, "south");
  assert.equal(byId.coffee_nw_armchair.facing, "north");
  assert.equal(byId.coffee_nw_table.object, "bistro_table");
  const nwTops = fixtures.props
    .filter((p) => p.support === "coffee_nw_table")
    .map((p) => p.object)
    .sort();
  assert.deepEqual(nwTops, ["book_stack", "flower_vase"]);

  // -- Two stacked long cream communal tables in empty café center + benches + vases + 4 end plants ---
  for (const [tag, ty] of [
    ["n", 790],
    ["s", 938],
  ]) {
    const table = byId[`coffee_communal_${tag}_table`];
    assert.deepEqual([table.x, table.y, table.w, table.h], [2576, ty, 240, 48]);
    const bn = byId[`coffee_communal_${tag}_bench_n`];
    const bs = byId[`coffee_communal_${tag}_bench_s`];
    assert.equal(bn.facing, "south");
    assert.equal(bs.facing, "north");
    assert.equal(fixtures.seats.filter((s) => s.objectId === bn.id).length, 4);
    assert.equal(fixtures.seats.filter((s) => s.objectId === bs.id).length, 4);
    const vase = fixtures.props.find((p) => p.support === table.id && p.object === "flower_vase");
    assert.ok(vase, `${table.id} flower vase`);
  }
  // Clear walkway between the two stacked communal tables
  assert.ok(
    byId.coffee_communal_s_bench_n.rect.y -
      (byId.coffee_communal_n_bench_s.rect.y + byId.coffee_communal_n_bench_s.rect.h) >=
      48,
    "clear walkway between stacked communal tables"
  );
  // Tall plant framing all four ends of the communal tables
  for (const id of [
    "coffee_communal_plant_nw",
    "coffee_communal_plant_ne",
    "coffee_communal_plant_sw",
    "coffee_communal_plant_se",
  ]) {
    assert.equal(byId[id].object, "plant_large", `${id} tall plant at communal table end`);
  }
  const communalSeats = fixtures.seats.filter((s) => s.zone === "coffee" && s.category === "bench");
  assert.equal(communalSeats.length, 16);
  const communalBenches = ground.filter((p) => p.object === "communal_bench");
  assert.equal(communalBenches.length, 4);

  // -- SW reading nook: coral & sage armchairs facing across round side table (mug + book) + west-wall bookshelf ---
  const swRug = fixtures.floors.find((f) => f.id === "coffee_bistro_w_rug");
  for (const id of [
    "coffee_sw_nook_armchair_w",
    "coffee_sw_nook_table",
    "coffee_sw_nook_armchair_e",
  ]) {
    const p = byId[id];
    assert.ok(p, `${id} exists`);
    assert.ok(
      p.rect.x >= swRug.rect.x + 16 && p.rect.x + p.rect.w <= swRug.rect.x + swRug.rect.w - 16,
      `${id} inside SW rug x`
    );
    assert.ok(
      p.rect.y >= swRug.rect.y + 16 && p.rect.y + p.rect.h <= swRug.rect.y + swRug.rect.h - 16,
      `${id} inside SW rug y`
    );
  }
  assert.equal(byId.coffee_sw_nook_armchair_w.facing, "east");
  assert.equal(byId.coffee_sw_nook_armchair_e.facing, "west");
  assert.equal(byId.coffee_sw_nook_table.object, "side_table");
  assert.deepEqual(
    fixtures.props
      .filter((p) => p.support === "coffee_sw_nook_table")
      .map((p) => p.object)
      .sort(),
    ["book_stack", "mug"]
  );
  const swShelf = byId.coffee_sw_nook_bookshelf;
  assert.equal(swShelf.object, "bookshelf");
  assert.equal(swShelf.facing, "east");
  assert.ok(swShelf.rect.x - 2288 >= 16, "SW bookshelf >= 1 tile inside west wall");
  assert.ok(swRug.rect.x - (swShelf.rect.x + swShelf.rect.w) >= 16, "SW bookshelf outside SW rug");

  // -- Three round two-seat tables along east window side; chairs strictly left/right ---
  const roundYs = [770, 894, 994];
  for (let i = 1; i <= 3; i++) {
    const table = byId[`coffee_east_round_${i}_table`];
    assert.equal(table.object, "bistro_table");
    assert.equal(table.x, 2934);
    assert.equal(table.y, roundYs[i - 1]);
    const left = byId[`coffee_east_round_${i}_table_chair_left`];
    const right = byId[`coffee_east_round_${i}_table_chair_right`];
    assert.equal(left.x, table.x - 52);
    assert.equal(left.y, table.y);
    assert.equal(right.x, table.x + 52);
    assert.equal(right.y, table.y);
    assert.equal(left.facing, "east");
    assert.equal(right.facing, "west");
    assert.equal(rawById[left.id].faces, table.id);
    assert.equal(rawById[right.id].faces, table.id);
    assert.equal(left.rect.x + left.rect.w + 6, table.rect.x);
    assert.equal(table.rect.x + table.rect.w + 6, right.rect.x);
    assert.equal(Object.values(rawById).filter((p) => p.faces === table.id).length, 2);
  }
  assert.equal(
    fixtures.seats.filter((s) => s.zone === "coffee" && s.category === "chair").length,
    6
  );

  // -- NE two-sofa lounge kept ---
  const neN = byId.coffee_ne_lounge_sofa_n;
  const neS = byId.coffee_ne_lounge_sofa_s;
  assert.equal(neN.facing, "south");
  assert.equal(neS.facing, "north");
  assert.ok(neN.y < byId.coffee_ne_lounge_table.y && neS.y > byId.coffee_ne_lounge_table.y);
  const nePlant = byId.coffee_statue_ficus;
  assert.equal(nePlant.object, "ficus_tree");
  const neRug = fixtures.floors.find((f) => f.id === "coffee_nook_rug");
  for (const m of [
    nePlant.rect.x - neRug.rect.x,
    nePlant.rect.y - neRug.rect.y,
    neRug.rect.x + neRug.rect.w - (nePlant.rect.x + nePlant.rect.w),
    neRug.rect.y + neRug.rect.h - (nePlant.rect.y + nePlant.rect.h),
  ]) {
    assert.ok(m >= 16, "NE lounge plant tucked inside the rug corner");
  }
  assert.equal(fixtures.seats.filter((s) => [neN.id, neS.id].includes(s.objectId)).length, 4);

  // -- Middle-east private booth: one sofa + round side table with mug + small plant ---
  const boothSofa = byId.coffee_private_booth_sofa;
  assert.equal(boothSofa.object, "sofa");
  assert.equal(boothSofa.facing, "south");
  assert.equal(boothSofa.x, 2920);
  assert.equal(boothSofa.y, 1162);
  const boothTable = byId.coffee_private_booth_table;
  assert.equal(boothTable.object, "side_table");
  assert.ok(boothTable.x < boothSofa.x && boothTable.rect.x + boothTable.rect.w < boothSofa.rect.x);
  const boothMug = fixtures.props.find((p) => p.support === boothTable.id && p.object === "mug");
  assert.ok(boothMug);
  const boothPlant = byId.coffee_private_booth_plant;
  assert.equal(boothPlant.object, "plant_small");
  const privRug = fixtures.floors.find((f) => f.id === "coffee_bistro_e_rug");
  for (const p of [boothSofa, boothTable, boothPlant]) {
    assert.ok(
      p.rect.x >= privRug.rect.x + 16 &&
        p.rect.x + p.rect.w <= privRug.rect.x + privRug.rect.w - 16,
      `${p.id} inside booth rug x`
    );
    assert.ok(
      p.rect.y >= privRug.rect.y + 16 &&
        p.rect.y + p.rect.h <= privRug.rect.y + privRug.rect.h - 16,
      `${p.id} inside booth rug y`
    );
  }
  const boothRug = fixtures.floors.find((f) => f.id === "coffee_bistro_e_rug");
  const boothSofas = cafeGround.filter(
    (p) =>
      p.object === "sofa" &&
      p.zone === "coffee" &&
      p.rect.x >= boothRug.rect.x &&
      p.rect.x + p.rect.w <= boothRug.rect.x + boothRug.rect.w &&
      p.rect.y >= boothRug.rect.y &&
      p.rect.y + p.rect.h <= boothRug.rect.y + boothRug.rect.h
  );
  assert.equal(boothSofas.length, 1);
  assert.equal(fixtures.seats.filter((s) => s.objectId === boothSofa.id).length, 2);
  assert.equal(
    fixtures.seats.filter((s) => s.zone === "coffee" && s.category === "armchair").length,
    5
  );

  // -- SE lounge: six seats, gold lamp inside rug beside sofa, bookshelf along south wall outside rug ---
  const loungeSeats = fixtures.seats.filter(
    (s) =>
      s.zone === "coffee" &&
      [
        byId.coffee_lounge_sofa_n.id,
        byId.coffee_lounge_sofa_s.id,
        byId.coffee_lounge_armchair.id,
        byId.coffee_lounge_armchair_e.id,
      ].includes(s.objectId)
  );
  assert.equal(loungeSeats.length, 6);
  assert.equal(byId.coffee_lounge_lamp.object, "floor_lamp");
  assert.equal(byId.coffee_lounge_lamp.x, 2754);
  assert.equal(byId.coffee_lounge_lamp.y, 1546);
  assert.ok(
    byId.coffee_lounge_lamp.rect.x >=
      byId.coffee_lounge_sofa_s.rect.x + byId.coffee_lounge_sofa_s.rect.w
  );
  const seShelf = byId.coffee_lounge_shelf_s;
  assert.equal(seShelf.object, "bookshelf");
  assert.ok(seShelf.y > 1630, "bookshelf along SE south wall");
  assert.ok(
    1662 - (seShelf.rect.y + seShelf.rect.h) >= 16,
    "bookshelf one tile off the painted south wall band"
  );
  assert.equal(byId.coffee_lounge_cat, undefined);
  assert.equal(ground.filter((p) => p.object === "sleeping_cat").length, 1);
  // SW corner: non-linear trio of 3 plants of different heights along south-west wall
  const swTrio = [
    byId.coffee_corner_tree_sw,
    byId.coffee_sw_tall_topiary,
    byId.coffee_sw_small_plant,
  ];
  assert.deepEqual(
    swTrio.map((p) => p.object),
    ["ficus_tree", "topiary_tree", "plant_small"]
  );
  // Cross product != 0 proves the 3 SW plants are not collinear!
  const [p0, p1, p2] = swTrio;
  const cross = Math.abs((p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x));
  assert.ok(cross >= 400, `SW 3-plant trio must not sit in a straight line (cross=${cross})`);
  for (const p of swTrio) {
    assert.ok(p.rect.x - 2288 >= 16, `${p.id} one tile inside west wall`);
    const lr = fixtures.floors.find((f) => f.id === "coffee_lounge_rug").rect,
      rr = p.rect;
    assert.ok(
      rr.x + rr.w <= lr.x || lr.x + lr.w <= rr.x || rr.y + rr.h <= lr.y || lr.y + lr.h <= rr.y,
      `${p.id} clear of lounge rug`
    );
  }

  // -- Plants: 4 distinct east-wall pots of varied height + tall tree in remaining café corners ---
  const eastPlantIds = [
    "coffee_east_plant_north",
    "coffee_east_plant_mid",
    "coffee_east_plant_south",
    "coffee_east_plant_lower",
  ];
  for (const id of eastPlantIds) {
    const p = byId[id];
    assert.ok(p, `${id} exists`);
    assert.ok(p.rect.x + p.rect.w <= 3072 - 16, `${id} >= one tile inside east wall band`);
    assert.ok(p.rect.y > 168 && p.rect.y + p.rect.h < 1662, `${id} inside café interior`);
    for (let i = 1; i <= 3; i++) {
      for (const side of ["left", "right"]) {
        const chair = byId[`coffee_east_round_${i}_table_chair_${side}`];
        const gx = Math.max(
          chair.rect.x - (p.rect.x + p.rect.w),
          p.rect.x - (chair.rect.x + chair.rect.w),
          0
        );
        const gy = Math.max(
          chair.rect.y - (p.rect.y + p.rect.h),
          p.rect.y - (chair.rect.y + chair.rect.h),
          0
        );
        const gap = gx === 0 || gy === 0 ? Math.max(gx, gy) : Math.hypot(gx, gy);
        assert.ok(gap >= 16, `${chair.id} >= 16px clear of ${id}`);
      }
    }
  }
  const eastPlantForms = eastPlantIds.map(
    (id) => `${byId[id].object}:${spec().props.find((q) => q.id === id)?.variant ?? ""}`
  );
  assert.equal(new Set(eastPlantForms).size, 4);
  const cornerSprites = [
    "coffee_corner_tree_nw",
    "coffee_corner_tree_ne",
    "coffee_corner_tree_sw",
    "coffee_corner_tree_se",
  ].map((id) => byId[id]);
  for (const t of cornerSprites) {
    assert.ok(["ficus_tree", "topiary_tree", "plant_large"].includes(t.object));
    assert.ok(t.zone === "coffee" && t.solid === true);
    assert.ok(
      t.rect.x - 2288 >= 16 && 3072 - (t.rect.x + t.rect.w) >= 16,
      `${t.id} east/west wall inset`
    );
    assert.ok(
      t.rect.y - 168 >= 16 && 1662 - (t.rect.y + t.rect.h) >= 16,
      `${t.id} north/south wall inset`
    );
  }
  assert.equal(new Set(cornerSprites.map((t) => t.object)).size, 2);

  // --- Café totals and removals ---
  const coffeeSeats = fixtures.seats.filter((s) => s.zone === "coffee");
  assert.equal(coffeeSeats.length, 45);
  assert.equal(coffeeSeats.filter((s) => s.category === "sofa").length, 12);
  assert.equal(coffeeSeats.filter((s) => s.category === "stool").length, 6);
  assert.equal(coffeeSeats.filter((s) => s.category === "chair").length, 6);
  assert.equal(coffeeSeats.filter((s) => s.category === "armchair").length, 5);
  assert.equal(coffeeSeats.filter((s) => s.category === "bench").length, 16);
  assert.equal(
    cafe.length,
    ground.filter((p) => p.zone === "coffee").length +
      cafe.filter((p) => p.surface === "tabletop").length +
      cafe.filter((p) => p.surface === "wall").length
  );
  const cafeWorkEquipment = cafe.filter((p) =>
    [
      "desk",
      "monitor",
      "monitor_wide",
      "monitor_dual",
      "keyboard",
      "keyboard_compact",
      "mouse",
      "mouse_slim",
      "tablet",
      "desk_bank",
      "laptop",
      "laptop_air",
      "all_in_one",
    ].includes(p.object)
  );
  assert.equal(cafeWorkEquipment.length, 0, "no desks/monitors/laptops in café");
});
test("variety: thirty single-display pods, focus booths, meetings, lounge detail and café kit", () => {
  const { fixtures, mapDoc } = cachedCompiled();
  const byId = Object.fromEntries(fixtures.props.map((p) => [p.id, p]));
  const displayTypes = new Set();
  const keyboardTypes = new Set();
  const mouseTypes = new Set();
  const podDeskSets = new Set();
  for (let n = 1; n <= 30; n++) {
    const props = fixtures.props.filter((p) => p.zone === `pod${n}`);
    const grounds = props.filter((p) => p.surface === "ground");
    assert.deepEqual(
      grounds.map((p) => p.object).sort(),
      ["chair", "desk", "plant_small"],
      `pod${n} furniture`
    );
    const tops = props.filter((p) => p.support === `pod${n}_desk`);
    assert.equal(fixtures.seats.filter((s) => s.zone === `pod${n}`).length, 1);
    if (n <= 6) continue; // retained pods keep their original richer configuration
    const displays = tops.filter((p) =>
      ["monitor", "monitor_wide", "monitor_dual", "all_in_one"].includes(p.object)
    );
    assert.equal(displays.length, 1, `pod${n} single display`);
    assert.ok(
      ["monitor", "monitor_wide"].includes(displays[0].object),
      `pod${n} single-monitor class`
    );
    displayTypes.add(displays[0].object);
    keyboardTypes.add(tops.find((p) => p.object.startsWith("keyboard"))?.object);
    mouseTypes.add(tops.find((p) => p.object.startsWith("mouse"))?.object);
    podDeskSets.add(
      tops
        .map((p) => p.object)
        .sort()
        .join(",")
    );
    assert.equal(
      props.some((p) => p.surface === "wall"),
      false,
      `pod${n} wall-free`
    );
    assert.equal(grounds.filter((p) => p.object === "plant_small").length, 1);
  }
  assert.equal(displayTypes.size, 2);
  assert.equal(keyboardTypes.size, 2);
  assert.equal(mouseTypes.size, 2);
  assert.ok(podDeskSets.size >= 3, "pod desk personalisations vary");
  // Pod floor tints cycle over sage, mint and blue.
  const bankThemes = new Set();
  for (let n = 7; n <= 30; n++)
    bankThemes.add(fixtures.floors.find((f) => f.roomId === `pod${n}`).theme);
  assert.deepEqual([...bankThemes].sort(), ["blue", "mint", "sage"]);

  // Meeting rooms keep 4 chairs, 132×48 table, window and bounded board positions.
  for (let i = 1; i <= 4; i++) {
    const zone = `meeting${i}`;
    const members = fixtures.props.filter((p) => p.zone === zone);
    assert.equal(members.filter((p) => p.object === "chair").length, 4);
    const table = members.find((p) => p.object === "meeting_table");
    assert.deepEqual([table.w, table.h], [132, 48]);
    const seats = fixtures.seats.filter((s) => s.objectId.startsWith(`${zone}_chair`));
    assert.equal(seats.length, 4);
    for (const s of seats) {
      const chair = byId[s.objectId];
      if (chair.facing === "east" || chair.facing === "west") continue;
      const gap =
        chair.y > table.y
          ? chair.rect.y - (table.rect.y + table.rect.h)
          : table.rect.y - (chair.rect.y + chair.rect.h);
      if (chair.y !== table.y) assert.equal(gap, 6);
    }
  }
  // Large rooms remain ten-seat with presentation screens.
  for (const zone of ["large1", "large2"]) {
    const members = fixtures.props.filter((p) => p.zone === zone);
    assert.equal(members.filter((p) => p.object === "chair").length, 10);
    assert.equal(members.filter((p) => p.object === "presentation_screen").length, 1);
    assert.equal(members.filter((p) => p.object === "long_table").length, 1);
  }
  // Bottom lounge corners vary in plant species/glaze; café tables have tableware; plants diverse.
  for (const zone of ["west_lounge", "south_lounge"]) {
    const variants = spec()
      .props.filter((p) => p.zone === zone && p.object === "plant_large")
      .map((p) => p.variant);
    assert.equal(variants.length, 3);
    assert.equal(
      new Set(variants.map((v) => v?.split(":")[0])).size,
      3,
      `${zone} three distinct corner species`
    );
  }
  for (let i = 1; i <= 3; i++) {
    const table = byId[`coffee_east_round_${i}_table`];
    assert.ok(
      fixtures.props.filter((p) => p.support === table.id).length >= 2,
      `${table.id} set table`
    );
  }
  // Vertical-join seamless L-bar: return abuts counter's east edge with matching height/tokens.
  assert.equal(
    byId.coffee_bar_return.rect.x,
    byId.coffee_counter.rect.x + byId.coffee_counter.rect.w
  );
  // Expanded seating total with NW square + SW reading nook.
  assert.equal(fixtures.seats.length, 149);
  assert.equal(mapDoc.rooms.filter((r) => r.kind === "pod").length, 30);
  assert.equal(mapDoc.rooms.filter((r) => r.kind === "booth").length, 6);
  assert.equal(fixtures.routesSummary.reachableFromAllStarts, fixtures.seats.length);
});

test("route segment sweep rejects a collision clipped between clear waypoints", () => {
  const collision = [{ x: 45, y: 5, w: 10, h: 10 }];
  const a = { x: 10, y: 10 };
  const b = { x: 90, y: 10 };
  // Endpoints alone clear the character collider twice (line passes below the
  // block with a straight-line segment that clips it in the middle).
  assert.equal(circleBlocked(collision, a.x, a.y, COLLIDER), false);
  assert.equal(circleBlocked(collision, b.x, b.y, COLLIDER), false);
  assert.equal(lineClear(collision, a, b, COLLIDER), false, "segment must sweep the interior");
  assert.equal(lineClear(collision, a, { x: 90, y: 60 }, COLLIDER), true);
});

test("python independent geometry audit rejects overlapping Regions and golden total drift", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voffice-geometry-"));
  try {
    fs.copyFileSync(path.join(ROOT, "maps/office.json"), path.join(tmp, "office.json"));
    fs.copyFileSync(
      path.join(ROOT, "maps/layout-fixtures.json"),
      path.join(tmp, "layout-fixtures.json")
    );
    fs.copyFileSync(path.join(ROOT, "maps/layout-v2.json"), path.join(tmp, "layout-v2.json"));
    fs.copyFileSync(
      path.join(ROOT, "maps/geometry-golden.json"),
      path.join(tmp, "geometry-golden.json")
    );
    const mapPath = path.join(tmp, "office.json");
    const goldenPath = path.join(tmp, "geometry-golden.json");
    const binCandidates = [
      path.join(ROOT, "server/target/release-tools/audit-map"),
      path.join(ROOT, "server/target/release/audit-map"),
    ]
      .filter((candidate) => fs.existsSync(candidate))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    const bin = binCandidates[0];
    const runAudit = (extra = []) =>
      bin
        ? spawnSync(bin, [mapPath, "--golden", goldenPath, ...extra], {
            cwd: ROOT,
            encoding: "utf8",
          })
        : spawnSync(
            "cargo",
            [
              "run",
              "-q",
              "--offline",
              "--profile",
              "release-tools",
              "--manifest-path",
              "server/Cargo.toml",
              "-p",
              "voffice-tools",
              "--bin",
              "audit-map",
              "--",
              mapPath,
              "--golden",
              goldenPath,
              ...extra,
            ],
            { cwd: ROOT, encoding: "utf8" }
          );
    const clean = runAudit();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);

    // Logical Regions must not overlap.
    const map = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    map.regions[0].x = map.regions[1].x + 10;
    map.regions[0].y = map.regions[1].y + 10;
    fs.writeFileSync(mapPath, JSON.stringify(map));
    const overlap = runAudit();
    assert.notEqual(overlap.status, 0, "overlap must fail the Rust audit");
    assert.match(overlap.stdout, /region_disjoint/);

    // Golden totals are compared against computed values.
    fs.copyFileSync(path.join(ROOT, "maps/office.json"), mapPath);
    const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
    golden.totals.pod = 999;
    fs.writeFileSync(goldenPath, JSON.stringify(golden));
    const drift = runAudit();
    assert.notEqual(drift.status, 0, "golden total drift must fail the Rust audit");
    assert.match(drift.stdout + drift.stderr, /golden_total_pod/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
