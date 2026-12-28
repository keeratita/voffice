// Map library tests: the repository (load/query), the decorator
// factory (registration, fallback, flat overview), and the painter
// styles (StackStyle default map vs FlatStyle schematic overview).

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  StackStyle,
  composeStackMap,
  configureStackStyleContext,
  resetStackStyleContextForTest,
} from "../src/map/stack";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";
import type { LayoutFixtures } from "../src/map/stack/layoutFixtures";
import {
  MapRepository,
  RoomDecoratorFactory,
  PlainRoomDecorator,
  flatRoomFactory,
  FlatStyle,
  MapPainter,
  FlatRoomDecorator,
  paintMap,
} from "../src/map";
import type { MapDoc } from "../src/map";

const HAS_CANVAS_2D = document.createElement("canvas").getContext("2d") !== null;

const DOC: MapDoc = {
  size: { w: 2400, h: 1500 },
  wallThickness: 6,
  bars: [],
  rooms: [
    { id: "pod1", kind: "pod", x: 100, y: 100, w: 128, h: 112, cap: 5, door: "south", doorW: 44 },
    {
      id: "meeting1",
      kind: "meeting",
      x: 300,
      y: 100,
      w: 300,
      h: 200,
      cap: 10,
      door: "south",
      doorW: 60,
    },
    {
      id: "large1",
      kind: "large",
      x: 700,
      y: 100,
      w: 360,
      h: 260,
      cap: 0,
      door: "south",
      doorW: 80,
    },
  ],
};

describe("map repository", () => {
  test("loads, caches, and serves queries", async () => {
    const repo = new MapRepository(
      "data:application/json," + encodeURIComponent(JSON.stringify(DOC))
    );
    const doc = await repo.load();
    expect(doc.rooms.length).toBe(3);
    // cached — a second load returns the same doc
    const again = await repo.load();
    expect(again).toBe(doc);
    expect(repo.rooms().length).toBe(3);
    expect(repo.roomById("pod1")?.kind).toBe("pod");
    expect(repo.roomById("nope")).toBeNull();
    expect(repo.walls().length).toBeGreaterThan(0);
  });

  test("rejects a failed fetch", async () => {
    const repo = new MapRepository("data:application/json," + encodeURIComponent("{not json"));
    await expect(repo.load()).rejects.toThrow();
  });
});

describe("room decorator factory", () => {
  test("registers kinds and falls back to the plain room", () => {
    const f = new RoomDecoratorFactory();
    expect(f.create("pod")).toBeInstanceOf(PlainRoomDecorator);
    expect(f.create("pod").id).toBe("plain");
    f.register("flat", () => new FlatRoomDecorator());
    expect(f.create("flat").id).toBe("flat");
    expect(f.create("unknown-kind").id).toBe("plain");
    expect(f.kinds()).toEqual(["flat"]);
  });

  test("flat factory gives every kind the card look", () => {
    const f = flatRoomFactory();
    // the flat style draws via the "*" layer — every kind gets the card
    expect(f.create("*")).toBeInstanceOf(FlatRoomDecorator);
  });
});

describe("painter styles (bridge)", () => {
  test("flat style draws every room in one layer", () => {
    const layers = new FlatStyle().layers();
    expect(layers).toEqual([{ kind: "*" }]);
  });

  test.skipIf(!HAS_CANVAS_2D)("painter renders flat overview without throwing", () => {
    const flat = new MapPainter(new FlatStyle()).paint(DOC);
    expect(flat.width).toBe(2400);
  });
});

describe("stack composition order & default StackStyle", () => {
  test("composed scene props follow fixture order; StackStyle is the default map style", () => {
    const root = resolve(__dirname, "..", "..");
    const doc = JSON.parse(readFileSync(resolve(root, "maps/office.json"), "utf8")) as MapDoc;
    const fixtures = JSON.parse(
      readFileSync(resolve(root, "maps/layout-fixtures.json"), "utf8")
    ) as LayoutFixtures;
    const images = loadBakedWorldImagesForTest();
    const composed = composeStackMap(doc, fixtures, images, { background: "paperShade" });
    const expectedOrder = fixtures.props.filter((p) => p.surface !== "wall").map((p) => p.id);
    expect(composed.props.map((p) => p.prop.id)).toEqual(expectedOrder);
    expect(composed.scene.list().map((e) => e.id)).toEqual(expectedOrder);
    expect(composed.props.length).toBe(fixtures.props.filter((p) => p.surface !== "wall").length);
    expect(composed.wallFixtures.length).toBe(
      fixtures.props.filter((p) => p.surface === "wall").length
    );
    expect(composed.seats.all.length).toBe(fixtures.seats.length);

    // paintMap requires/uses the configured StackStyle context.
    resetStackStyleContextForTest();
    expect(() => paintMap(doc)).toThrow(/StackStyle context/);
    const style = new StackStyle({ fixtures, images, background: "paperShade" });
    expect(style.layers()).toEqual([{ kind: "*" }]);
    if (HAS_CANVAS_2D) {
      const stackCanvas = new MapPainter(style).paint(doc);
      expect(stackCanvas.width).toBe(3200);
      expect(stackCanvas.height).toBe(1800);
      expect(style.composed?.props.length).toBe(composed.props.length);
      // FlatStyle overview still paints the same native extent.
      const flatCanvas = new MapPainter(new FlatStyle()).paint(doc);
      expect(flatCanvas.width).toBe(3200);
      expect(flatCanvas.height).toBe(1800);
    }
    configureStackStyleContext({ fixtures, images });
    if (HAS_CANVAS_2D) {
      const defaultCanvas = paintMap(doc);
      expect(defaultCanvas.width).toBe(3200);
      expect(defaultCanvas.height).toBe(1800);
    }
    resetStackStyleContextForTest();
  });

  test("FlatStyle overview layer contract stays intact", () => {
    expect(new FlatStyle().layers()).toEqual([{ kind: "*" }]);
  });
});
