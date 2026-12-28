// Map Editor pure gates: custom LayoutSpec v3 compilation +
// pixel invariants, EditorStore undo/redo/snap/duplicate, structured
// diagnostics, MapRepository versioned package seam, and data-driven actors.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { compileLayout, upgradeSpecV2toV3 } from "../src/map/compiler/layout";
import type { LayoutSpecV3 } from "../src/map/compiler/types";
import { validateRoomRules } from "../src/map/geometry";
import { auditPixelBuffer, composeStackMap, type LayoutFixtures } from "../src/map/stack";
import { MapRepository } from "../src/map/repository";
import type { MapDoc } from "../src/map/types";
import { cloneSpec, EditorStore, EDITOR_HISTORY_CAP, snapRoomRect, snapValue } from "../src/editor/store";
import { mapCompilerErrors, normalizeDiagnostics } from "../src/editor/diagnostics";
import { readMapApiJson } from "../src/editor/mapApi";
import { formatEditorExportJson, normalizeEditorSpec } from "../src/editor/spec";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";
import { corgiAnchors } from "../src/runtime/office-corgi";
import { huskyAnchors } from "../src/runtime/office-husky";
import { baristaSpecsFromFixtures, ESPRESSO_BARISTAS } from "../src/map/stack/baristas";
import type { ActorFixture, LayoutFixtures as FixtureShape } from "../src/map/stack/layoutFixtures";
import { buildTemplateBlueprint, EDITOR_TEMPLATES, type TemplateId } from "../src/editor/templates";

const ROOT = path.resolve(__dirname, "../..");
const FIXTURE_PATH = path.join(ROOT, "server/tests/fixtures/map-editor-custom-v3.json");
const CUSTOM_SPEC = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as LayoutSpecV3;

function customPackage() {
  const compiled = compileLayout(CUSTOM_SPEC, { strict: true, profile: "custom" });
  return {
    compiled,
    doc: compiled.mapDoc as MapDoc,
    fixtures: compiled.fixtures as unknown as LayoutFixtures,
  };
}

describe("pure-TS custom map compiler (G-M0/G-M1)", () => {
  test("compiles a 2-room multi-door custom map with partition, open Region and actors", () => {
    const { compiled, doc, fixtures } = customPackage();
    expect(compiled.errors).toEqual([]);
    expect(doc.schema).toBe("voffice-map/3");
    expect(doc.profile).toBe("custom");
    expect(doc.rooms.map((r) => r.id)).toEqual(["studio", "pod_alpha"]);
    const studio = doc.rooms.find((r) => r.id === "studio")!;
    expect(studio.doors!.map((d) => d.side)).toEqual(["south", "east"]);
    expect(doc.rooms.find((r) => r.id === "pod_alpha")?.doors).toHaveLength(1);
    expect((doc.bars ?? []).length).toBe(0);
    expect(doc.wallSegments?.map((s) => s.id)).toEqual(["partition_1"]);
    expect(validateRoomRules(doc, "custom")).toEqual([]);
    expect(compiled.golden.totals.rooms).toBe(2);
    expect(compiled.golden.totals.doors).toBe(3);
    expect(compiled.golden.totals.seats).toBe(4);
    expect(compiled.golden.totals.actors).toBe(2);
    expect(compiled.golden.totals.wallSegments).toBe(1);
    expect(compiled.golden.navComponents).toBe(1);
    expect(fixtures.schema).toBe("voffice-layout-fixtures/3");
    expect(fixtures.seats.map((s) => s.id)).toEqual([
      "studio_chair-seat",
      "pod_chair-seat",
      "lounge_sofa-left",
      "lounge_sofa-right",
    ]);
    expect(fixtures.actors?.map((a) => [a.id, a.actorKind, a.object])).toEqual([
      ["lounge_barista", "barista", "barista_boy"],
      ["lounge_corgi", "corgi", "spawn_corgi"],
    ]);
    expect(fixtures.wallSegments).toEqual([
      { id: "partition_1", x: 220, y: 16, w: 64, h: 7, northFace: 40 },
    ]);
    // open Region is carried into the logical-region document + fixtures doors.
    expect(doc.regions!.find((r) => r.id === "annex_lounge")).toMatchObject({
      kind: "open",
      name: "Annex Lounge",
    });
    expect(fixtures.props.find((p) => p.id === "lounge_sofa")?.accent).toBe("coral");
    expect(fixtures.doors).toHaveLength(3);
  });

  test("composes the custom map with ≤256 opaque colours and 0 partial-alpha", () => {
    const { doc, fixtures } = customPackage();
    const images = loadBakedWorldImagesForTest();
    const frame = composeStackMap(doc, fixtures, images, { background: "paperShade" }).render();
    const audit = auditPixelBuffer(frame);
    expect(audit.width).toBe(560);
    expect(audit.height).toBe(340);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    // Both seats remain clickable/reachable in the route summary.
    expect(fixtures.routesSummary.failed).toEqual([]);
    expect(fixtures.routesSummary.reachableFromAllStarts).toBe(fixtures.routesSummary.total);
  });

  test("rejects invalid custom edits fail-closed (blocked door, unknown object, disconnected nav)", () => {
    const blocked = cloneSpec(CUSTOM_SPEC);
    blocked.props.push({ id: "door_blocker", object: "desk", zone: "pod_alpha", x: 412, y: 170 });
    expect(() => compileLayout(blocked, { strict: true, profile: "custom" })).toThrow(
      /overlap|blocks door|ground props/i
    );

    const unknown = cloneSpec(CUSTOM_SPEC);
    unknown.props[0]!.object = "cheat_wall_opener";
    expect(() => compileLayout(unknown, { strict: true, profile: "custom" })).toThrow(
      /unknown object/
    );

    const disconnected = cloneSpec(CUSTOM_SPEC);
    // Full-height partition + frame spans cut the nav region.
    disconnected.walls = [{ id: "cut_1", x: 260, y: 0, w: 7, h: 340, northFace: 40 }];
    disconnected.size.w = 560;
    disconnected.bars = [
      { x: 0, y: 0, w: 560, h: 7 },
      { x: 0, y: 333, w: 560, h: 7 },
    ];
    expect(() => compileLayout(disconnected, { strict: true, profile: "custom" })).toThrow(
      /connected|door|start/i
    );

    const badSchema = { ...cloneSpec(CUSTOM_SPEC), schema: "bogus" };
    expect(() => compileLayout(badSchema, { strict: true, profile: "custom" })).toThrow(
      /schema/
    );
  });

  test("upgradeSpecV2toV3 upgrades single-door room shape without touching source", () => {
    const legacy = {
      schema: "voffice-layout/2",
      version: 2,
      size: { w: 240, h: 160 },
      rooms: [{ id: "pod1", kind: "pod", x: 16, y: 16, w: 128, h: 112, cap: 5, door: { side: "south", width: 48 }, doorW: 48 }],
      props: [],
      spawn: { id: "office_spawn", x: 120, y: 120, zone: "office" },
      programme: { totals: {} },
      propCatalog: {},
    };
    const upgraded = upgradeSpecV2toV3(legacy, { mapId: "default", revision: 4, name: "Legacy" });
    expect(upgraded.schema).toBe("voffice-layout/3");
    expect(upgraded.version).toBe(3);
    expect(upgraded.meta).toMatchObject({ mapId: "default", revision: 4, profile: "custom" });
    expect(upgraded.rooms[0].doors).toEqual([{ side: "south", width: 48 }]);
    expect(upgraded.rooms[0].door).toBeUndefined();
    expect(legacy.rooms[0]).toHaveProperty("door");
  });

  test("upgraded committed office spec compiles green with all seats reachable", () => {
    const raw = JSON.parse(
      readFileSync(path.join(ROOT, "maps/layout-v2.json"), "utf8")
    ) as Record<string, unknown>;
    const spec = upgradeSpecV2toV3(raw, {
      mapId: "default",
      revision: 1,
      name: "vOffice Office",
      profile: "custom",
    });
    const compiled = compileLayout(spec, { strict: false, profile: "custom" });
    expect(compiled.errors).toEqual([]);
    expect(compiled.report.totals).toMatchObject({
      rooms: 43,
      seats: 149,
      seatsReachable: 149,
    });
  });
});

describe("furnished cluster templates (M3)", () => {
  test.each(EDITOR_TEMPLATES.map((t) => [t.id, t.label]))(
    "%s (%s) compiles with furnished props, tabletop accessories and reachable seats",
    (templateId) => {
      const blueprint = buildTemplateBlueprint(templateId as TemplateId, "cluster_1", 288, 160);
      const base = cloneSpec(CUSTOM_SPEC);
      base.bars = [];
      base.size = { w: 960, h: 640 };
      base.spawn = { id: "office_spawn", label: "Office floor spawn", x: 800, y: 480, zone: "office" };
      base.rooms = [blueprint.room];
      base.openRegions = [];
      base.walls = [];
      base.floorZones = [blueprint.floor];
      base.props = blueprint.props;
      const compiled = compileLayout(base, { strict: true, profile: "custom" });
      expect(compiled.errors).toEqual([]);
      expect(compiled.golden.navComponents).toBe(1);
      const expectedProps = templateId === "pod" || templateId === "booth" ? 4 : 7;
      expect(blueprint.props).toHaveLength(expectedProps);
      expect(blueprint.props.some((p) => p.on)).toBe(true);
      expect(blueprint.props.some((p) => typeof p.facing === "string")).toBe(true);
      expect(compiled.fixtures.routesSummary.failed).toEqual([]);
      expect(compiled.fixtures.routesSummary.total).toBeGreaterThanOrEqual(
        templateId === "meeting" ? 4 : templateId === "cafe" ? 2 : 1
      );
      const images = loadBakedWorldImagesForTest();
      const frame = composeStackMap(
        compiled.mapDoc as unknown as MapDoc,
        compiled.fixtures as unknown as LayoutFixtures,
        images
      ).render();
      const audit = auditPixelBuffer(frame);
      expect(audit.partialAlpha).toBe(0);
      expect(audit.distinctColors).toBeLessThanOrEqual(256);
    }
  );
});

describe("Map Editor API response guard", () => {
  test("valid JSON passes through; HTML fallback yields an actionable dev-server error", async () => {
    await expect(
      readMapApiJson(new Response(JSON.stringify({ mapId: "default" }), { status: 200 }))
    ).resolves.toEqual({ mapId: "default" });
    await expect(
      readMapApiJson(new Response("<!doctype html><html><body><app-root></app-root></body></html>", { status: 200 }))
    ).rejects.toThrow(/HTML instead of JSON.*dev proxy.*restart/i);
    await expect(readMapApiJson(new Response("not-json", { status: 200 }))).rejects.toThrow(
      /invalid JSON/i
    );
  });
});

describe("EditorStore + diagnostics (G-M1)", () => {
  test("snap helpers implement 16px/4px/7px magnetic shared-wall snap", () => {
    expect(snapValue(17)).toBe(16);
    expect(snapValue(19, true)).toBe(20);
    expect(snapValue(-9)).toBe(-16);
    const others = [{ id: "a", kind: "pod", x: 100, y: 100, w: 120, h: 80, cap: 5, doors: [] }];
    // 7px wall thickness: placing flush below at y+h+7 snaps exactly.
    expect(snapRoomRect({ x: 104, y: 179, w: 120, h: 80 }, others)).toEqual({
      x: 100,
      y: 187,
      w: 128,
      h: 80,
    });
    // fine (Alt) bypasses magnetic snap and rounds to 4px.
    expect(snapRoomRect({ x: 104, y: 179, w: 120, h: 80 }, others, true)).toEqual({
      x: 104,
      y: 180,
      w: 120,
      h: 80,
    });
  });

  test("immutable undo/redo history caps at 100 and clears redo on new edit", () => {
    const base = customPackage().compiled.fixtures; // only to ensure compiler loaded
    void base;
    const spec = compileLayout(CUSTOM_SPEC, { strict: false, profile: "custom" }).errors
      ? cloneSpec(CUSTOM_SPEC)
      : cloneSpec(CUSTOM_SPEC);
    const store = new EditorStore(spec);
    const notifications: number[] = [];
    const off = store.onChange(() => notifications.push(1));
    for (let i = 0; i < EDITOR_HISTORY_CAP + 5; i++) {
      store.updateProp("studio_desk", { x: 88 + i, y: 80 });
    }
    expect(store.historyLabels.length).toBe(EDITOR_HISTORY_CAP);
    expect(notifications.length).toBe(EDITOR_HISTORY_CAP + 5);
    off();
    // undo all retained steps; extra undo no-ops
    let undone = 0;
    while (store.undo()) undone++;
    expect(undone).toBe(EDITOR_HISTORY_CAP);
    expect(store.undo()).toBe(false);
    expect(store.canRedo).toBe(true);
    expect(store.redo()).toBe(true);
    expect(store.canRedo).toBe(true);
    expect(store.redo()).toBe(true);
    store.updateProp("studio_desk", { x: 99 });
    expect(store.canRedo).toBe(false);
    expect(store.redo()).toBe(false);
    // previous snapshots are immutable copies, not aliases of the live spec.
    const before = cloneSpec(store.spec);
    store.batch("Edit two props", (draft) => {
      draft.props[0]!.x = 111;
      draft.props[1]!.x = 222;
    });
    expect(before.props[0]!.x).not.toBe(store.spec.props[0]!.x);
    expect(store.undo()).toBe(true);
    expect(store.spec.props[0]!.x).toBe(before.props[0]!.x);
  });

  test("mutation helpers keep floor zones, prop rotation, tabletop binds and duplicates coherent", () => {
    const store = new EditorStore(cloneSpec(CUSTOM_SPEC));
    store.updateRoom("pod_alpha", { x: 342, y: 50 });
    expect(store.spec.floorZones?.find((f) => f.roomId === "pod_alpha")?.rect).toEqual({
      x: 342,
      y: 50,
      w: 152,
      h: 142,
    });
    store.rotateProp("pod_chair", "cw");
    expect(store.spec.props.find((p) => p.id === "pod_chair")?.facing).toBe("east");
    store.rotateProp("pod_chair", "cw");
    store.rotateProp("pod_chair", "cw");
    expect(store.spec.props.find((p) => p.id === "pod_chair")?.facing).toBe("west");
    store.rotateProp("pod_chair", "ccw");
    expect(store.spec.props.find((p) => p.id === "pod_chair")?.facing).toBe("south");

    // Tabletop support prop with relative offsets moves around its support.
    store.addProp({ id: "pod_laptop", object: "laptop", zone: "pod_alpha", on: "pod_desk", dx: 6, dy: -4 });
    store.moveProp("pod_laptop", 400, 100);
    const laptop = store.spec.props.find((p) => p.id === "pod_laptop")!;
    expect(laptop.dx).toBe(8);
    expect(laptop.dy).toBe(10);
    expect(laptop.x).toBeUndefined();

    // Duplicate room clones doors, floor zone and contained props with new ids
    // and preserves relative prop offsets.
    const beforeCount = store.spec.props.length;
    const dupRoom = store.duplicateRoom("studio");
    expect(dupRoom).toMatch(/^room_\d+$/);
    const clonedRoom = store.spec.rooms.find((r) => r.id === dupRoom)!;
    expect(clonedRoom.region?.name).toContain("copy");
    expect(clonedRoom.doors).toHaveLength(2);
    const clonedZone = store.spec.floorZones?.find((f) => f.roomId === dupRoom);
    expect(clonedZone).toMatchObject({ zone: dupRoom, roomId: dupRoom });
    expect(store.spec.props.length).toBe(beforeCount + 2);
    const clonedDesk = store.spec.props.find((p) => p.zone === dupRoom && p.object === "desk")!;
    const clonedChair = store.spec.props.find((p) => p.zone === dupRoom && p.object === "chair")!;
    expect(clonedDesk.x! - clonedRoom.x).toBe(88 - 48);
    expect(clonedChair.x! - clonedRoom.x).toBe(108 - 48);

    const dupProp = store.duplicateProp("lounge_sofa");
    const copied = store.spec.props.find((p) => p.id === dupProp)!;
    expect(copied.x).toBe(88 + 16);
    expect(copied.y).toBe(266 + 16);
    expect(copied.accent).toBe("coral");

    // floor painting hits the zone at a point and ignores misses.
    expect(store.paintFloorAt(60, 60, { kind: "terrazzo", theme: "mint" })).toBe(true);
    expect(store.spec.floorZones?.find((f) => f.roomId === "studio")?.theme).toBe("mint");
    expect(store.paintFloorAt(540, 330, { kind: "wood", theme: "sand" })).toBe(false);
    expect(store.setSpawn).toBeTypeOf("function");
    store.setSpawn(260, 160);
    expect(store.spec.spawn).toMatchObject({ id: "office_spawn", x: 260, y: 160 });
  });

  test("compiler errors map to clickable structured diagnostics with focus rects", () => {
    const { fixtures } = customPackage();
    const errors = [
      "prop pebble blocks door approach studio.east",
      "door pod_alpha.south has no navigable gap (0 cells; need 1)",
      "nav grid must be one connected walkable component, found 2",
      "ground props overlap: studio_desk vs pod_desk",
      "prop chair1 faces desk1, but desk1 is not in its facing half-plane",
    ];
    const diags = mapCompilerErrors(errors, CUSTOM_SPEC, fixtures);
    expect(diags).toHaveLength(5);
    expect(diags[0]).toMatchObject({ code: "prop_blocks_door", entityId: "pebble", severity: "error" });
    expect(diags[1]).toMatchObject({ code: "door_blocked", entityId: "pod_alpha.south" });
    expect(diags[1]!.focusRect).toBeDefined();
    expect(diags[2]).toMatchObject({ code: "nav_disconnected" });
    expect(diags[3]).toMatchObject({ code: "ground_props_overlap", entityId: "studio_desk" });
    expect(diags[4]).toMatchObject({ code: "prop_facing", entityId: "chair1" });
    expect(normalizeDiagnostics([{ severity: "warning", message: "x", focusRect: null }])).toEqual([
      { severity: "warning", code: "diagnostic", message: "x" },
    ]);
  });
});

describe("MapRepository live package seam + data-driven actors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("loadPackage fetches, validates and caches immutable map/fixtures pairs", async () => {
    const { doc, fixtures } = customPackage();
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      const body = target.endsWith("/office.json") ? doc : fixtures;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const repo = new MapRepository("/maps/office.json");
    const pkg = await repo.loadPackage({
      mapId: "default",
      mapRev: 2,
      mapRef: "/maps/default/2/office.json",
      fixturesRef: "/maps/default/2/fixtures.json",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(pkg.doc.rooms).toHaveLength(2);
    expect(pkg.fixtures.actors?.[1]?.id).toBe("lounge_corgi");
    expect(repo.get()).toEqual(doc);
    expect(repo.fixturesSnapshot()).toEqual(fixtures);
    expect(repo.revision()).toEqual({ mapId: "default", mapRev: 2 });
    expect(repo.rooms()).toHaveLength(2);
    expect(repo.collision().length).toBeGreaterThan(0);

    // Size mismatch and invalid rule sets fail closed without clobbering cache.
    const badFixtures = { ...fixtures, size: { w: 1, h: 1 } };
    vi.stubGlobal("fetch", async (url: string | URL | Request) =>
      new Response(JSON.stringify(String(url).endsWith("/office.json") ? doc : badFixtures), {
        status: 200,
      })
    );
    await expect(
      repo.loadPackage({
        mapId: "default",
        mapRev: 3,
        mapRef: "/maps/default/3/office.json",
        fixturesRef: "/maps/default/3/fixtures.json",
      })
    ).rejects.toThrow(/size mismatch/);
    expect(repo.revision()).toEqual({ mapId: "default", mapRev: 2 });

    vi.stubGlobal("fetch", async () => new Response("nope", { status: 404 }));
    const fresh = new MapRepository("/maps/office.json");
    await expect(
      fresh.loadPackage({
        mapId: "default",
        mapRev: 1,
        mapRef: "/maps/default/1/office.json",
        fixturesRef: "/maps/default/1/fixtures.json",
      })
    ).rejects.toThrow(/map update load failed/);
  });

  test("v2 fixtures without actors keep legacy companions; v3 empty actors hide them", () => {
    const { fixtures } = customPackage();
    const legacy = { ...fixtures, actors: undefined } as unknown as LayoutFixtures;
    expect(corgiAnchors(legacy).map((a) => a.id)).toEqual(["spawn_corgi"]);
    expect(huskyAnchors(legacy).map((a) => a.id)).toEqual(["bench_husky"]);
    expect(baristaSpecsFromFixtures(legacy)).toBe(ESPRESSO_BARISTAS);

    expect(corgiAnchors(fixtures).map((a) => [a.id, a.x, a.y])).toEqual([
      ["lounge_corgi", 60, 305],
    ]);
    expect(huskyAnchors(fixtures)).toEqual([]);
    const baristas = baristaSpecsFromFixtures(fixtures);
    expect(baristas.map((b) => [b.id, b.x, b.y, b.gender])).toEqual([
      ["lounge_barista", 180, 270, "masc"],
    ]);

    const empty = { ...fixtures, actors: [] } as LayoutFixtures;
    expect(corgiAnchors(empty)).toEqual([]);
    expect(huskyAnchors(empty)).toEqual([]);
    expect(baristaSpecsFromFixtures(empty)).toEqual([]);

    const huskyActor: ActorFixture = {
      id: "garden_husky",
      object: "bench_husky",
      actorKind: "husky",
      name: "Siberian Husky",
      zone: "garden",
      x: 200,
      y: 90,
      facing: "south",
    };
    const withHusky = { ...fixtures, actors: [huskyActor] } as unknown as FixtureShape;
    const anchors = huskyAnchors(withHusky as unknown as LayoutFixtures);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({ id: "garden_husky", x: 200, y: 90 });
  });
});

describe("Map Editor spec normalization + export helpers", () => {
  const rawV3 = {
    schema: "voffice-layout/3",
    version: 3,
    size: { w: 960, h: 640 },
    wallThickness: 7,
    rooms: [{ id: "studio", kind: "open_room", x: 96, y: 96, w: 256, h: 192, cap: 0 }],
    props: [{ id: "d1", object: "desk", zone: "studio", x: 160, y: 140 }],
  } as Record<string, unknown>;

  test("normalizes v3 imports without mutating raw input and completes defaults", () => {
    const spec = normalizeEditorSpec(rawV3, { mapId: "m1", revision: 3, name: "Imported" });
    expect(spec.schema).toBe("voffice-layout/3");
    expect(spec.version).toBe(3);
    expect(spec.meta).toMatchObject({ mapId: "m1", revision: 3, name: "Imported", profile: "custom" });
    expect(spec.rooms[0]!.doors).toEqual([]);
    expect(spec.floorZones).toEqual([]);
    expect(spec.openRegions).toEqual([]);
    expect(spec.walls).toEqual([]);
    expect(spec.starts).toEqual([]);
    expect(spec.propCatalog).toBeTruthy();
    expect(rawV3.rooms as Array<Record<string, unknown>>).toEqual([
      { id: "studio", kind: "open_room", x: 96, y: 96, w: 256, h: 192, cap: 0 },
    ]);
    expect(rawV3.floorZones).toBeUndefined();
  });

  test("normalizes legacy v2 imports through the shared upgrade path", () => {
    const legacy = {
      schema: "voffice-layout/2",
      version: 2,
      size: { w: 240, h: 160 },
      rooms: [
        {
          id: "pod1",
          kind: "pod",
          x: 16,
          y: 16,
          w: 128,
          h: 112,
          cap: 5,
          door: { side: "south", width: 48 },
          doorW: 48,
        },
      ],
      props: [],
      spawn: { id: "office_spawn", x: 120, y: 120, zone: "office" },
      programme: { totals: {} },
      propCatalog: {},
    } as Record<string, unknown>;
    const spec = normalizeEditorSpec(legacy, { mapId: "legacy", revision: 5, name: "Old" });
    expect(spec.schema).toBe("voffice-layout/3");
    expect(spec.rooms[0]!.doors).toEqual([{ side: "south", width: 48 }]);
    expect(spec.meta).toMatchObject({ mapId: "legacy", revision: 5, profile: "custom" });
    expect(legacy.rooms as Array<{ door?: unknown }>).toEqual([
      expect.objectContaining({ door: { side: "south", width: 48 } }),
    ]);
  });

  test("exports cloned metadata with safe fallbacks and pretty newline", () => {
    const input: LayoutSpecV3 = {
      ...cloneSpec(CUSTOM_SPEC),
      meta: { mapId: "orig", revision: 7, name: "Original", profile: "custom" },
    };
    const raw = formatEditorExportJson(input, 99);
    expect(raw.endsWith("\n")).toBe(true);
    const parsed = JSON.parse(raw) as LayoutSpecV3;
    expect(parsed.meta).toEqual({
      mapId: "orig",
      revision: 7,
      name: "Original",
      profile: "custom",
    });
    // Exported metadata never mutates the in-memory store spec.
    expect(input.meta).toEqual({
      mapId: "orig",
      revision: 7,
      name: "Original",
      profile: "custom",
    });

    const metaLess = { ...cloneSpec(CUSTOM_SPEC) } as LayoutSpecV3;
    delete metaLess.meta;
    const fallback = JSON.parse(formatEditorExportJson(metaLess, 12)) as LayoutSpecV3;
    expect(fallback.meta).toEqual({
      mapId: "default",
      revision: 12,
      name: "vOffice Map",
      profile: "custom",
    });
  });
});
