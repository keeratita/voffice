import { describe, expect, test, vi } from "vitest";
import type { EditorCompileOutput } from "../src/editor/compile-protocol";
import { decodeNavCells, EditorCompileRunner, type WorkerLike } from "../src/editor/compileRunner";
import {
  deleteSelectedEntity,
  nudgeSelectedEntity,
  resolveDiagnosticSelection,
  selectionExists,
} from "../src/editor/inspectorState";
import { EditorStore } from "../src/editor/store";
import {
  buildDoorPlacement,
  buildPropPlacement,
  buildWallFromDrag,
  clampRectToMap,
  defaultDragRect,
  findTemplateAnchor,
  hitTestSpec,
  newBlankMapSpec,
  rectForDrag,
  resolveTemplateDefinition,
  zoneAtPoint,
} from "../src/editor/tools";
import type { WorldBakedImages } from "../src/map/stack/worldAssets";

function fakeImages(): WorldBakedImages {
  return {} as WorldBakedImages;
}

function fakeOutput(marker = 1): EditorCompileOutput {
  return {
    mapDoc: { size: { w: 960, h: 640 }, rooms: [] } as unknown as EditorCompileOutput["mapDoc"],
    fixtures: { props: [], seats: [], doors: [] } as unknown as EditorCompileOutput["fixtures"],
    walls: [],
    solids: [],
    nav: null,
    errors: [],
    frame: null,
    audit: null,
    renderError: marker === 0 ? "bad" : null,
  };
}

describe("EditorCompileRunner", () => {
  test("decodes valid base64 nav bytes and returns empty array on malformed input", () => {
    expect([...decodeNavCells(btoa("\x00\x01\x00"))]).toEqual([0, 1, 0]);
    expect([...decodeNavCells("%%%not-base64%%%")]).toEqual([]);
  });

  test("latches synchronous fallback when worker postMessage fails", async () => {
    const syncCompile = vi.fn(() => fakeOutput(1));
    const onSuccess = vi.fn();
    const onFailure = vi.fn();
    const brokenWorker: WorkerLike = {
      onMessage() {},
      onError() {},
      postMessage() {
        throw new Error("blocked");
      },
      terminate: vi.fn(),
    };
    const runner = new EditorCompileRunner({
      getSpec: () => newBlankMapSpec(1),
      getImages: fakeImages,
      createWorker: () => brokenWorker,
      syncCompile,
      onSuccess,
      onFailure,
    });
    await runner.compileNow();
    await runner.compileNow();
    expect(brokenWorker.terminate).toHaveBeenCalledTimes(1);
    expect(syncCompile).toHaveBeenCalledTimes(2);
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
  });

  test("reports compose_timeout when worker does not respond before deadline", async () => {
    const timers: Array<() => void> = [];
    const onFailure = vi.fn();
    const onSuccess = vi.fn();
    const worker: WorkerLike = {
      onMessage() {},
      onError() {},
      postMessage: vi.fn(),
      terminate: vi.fn(),
    };
    const runner = new EditorCompileRunner({
      getSpec: () => newBlankMapSpec(1),
      getImages: fakeImages,
      createWorker: () => worker,
      syncCompile: vi.fn(),
      onSuccess,
      onFailure,
      timeoutMs: 50,
      setTimer: (fn) => {
        timers.push(fn);
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: vi.fn(),
    });
    const run = runner.compileNow();
    timers[0]!();
    await run;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]![1]).toBe("compose_timeout");
  });
});

describe("Map Editor tools & inspectorState", () => {
  test("clamps rects, builds walls, and finds non-overlapping template anchors", () => {
    const spec = newBlankMapSpec(1);
    expect(clampRectToMap({ x: -20, y: 600, w: 200, h: 100 }, 960, 640)).toEqual({
      x: 0,
      y: 540,
      w: 200,
      h: 100,
    });
    expect(defaultDragRect("region", { x: 100, y: 100 }, 240, 160)).toEqual({
      x: 96,
      y: 96,
      w: 160,
      h: 112,
    });
    expect(buildWallFromDrag("w1", { x: 10, y: 10 }, { x: 100, y: 14 }, true, false)).toMatchObject({
      id: "w1",
      h: 7,
      northFace: 40,
    });
    const def = resolveTemplateDefinition("pod");
    const anchored = findTemplateAnchor(spec, { x: 170, y: 160 }, { w: def.w, h: def.h });
    const studio = spec.rooms[0]!;
    const overlaps =
      anchored.x < studio.x + studio.w + 7 &&
      anchored.x + def.w + 7 > studio.x &&
      anchored.y < studio.y + studio.h + 7 &&
      anchored.y + def.h + 7 > studio.y;
    expect(overlaps).toBe(false);
  });

  test("places props/doors, resolves zones, hit-tests rooms, and dispatches selection ops", () => {
    const spec = newBlankMapSpec(1);
    expect(zoneAtPoint(spec, { x: 150, y: 150 })).toBe("studio");
    expect(zoneAtPoint(spec, { x: 700, y: 500 })).toBe("office");
    expect(hitTestSpec(spec, null, { x: 150, y: 150 })).toEqual({ kind: "room", id: "studio" });
    const propRes = buildPropPlacement(spec, {
      id: "desk_2",
      object: "desk",
      point: { x: 400, y: 400 },
      fine: false,
      facing: "east",
      accent: "blue",
      variant: "",
    });
    expect(propRes.ok).toBe(true);
    expect(buildDoorPlacement(spec, { x: 160, y: 160 }, "south", 64)).toMatchObject({
      roomId: "studio",
      index: 1,
    });
    expect(
      rectForDrag("room", { x: 400, y: 400 }, { x: 500, y: 480 }, true, spec, null)
    ).toMatchObject({ x: 400, y: 400 });

    const store = new EditorStore(spec);
    expect(selectionExists(store.spec, { kind: "room", id: "studio" })).toBe(true);
    expect(resolveDiagnosticSelection(store.spec, "studio_desk")).toEqual({
      kind: "prop",
      id: "studio_desk",
    });
    nudgeSelectedEntity(store, { kind: "room", id: "studio" }, 16, 0);
    expect(store.spec.rooms[0]!.x).toBe(112);
    store.setMetaRevision(7);
    expect(store.spec.meta?.revision).toBe(7);
    deleteSelectedEntity(store, { kind: "prop", id: "studio_desk" });
    expect(selectionExists(store.spec, { kind: "prop", id: "studio_desk" })).toBe(false);
  });

  test("hitTestSpec selects the matching door index when multiple doors share a side", () => {
    const spec = newBlankMapSpec(1);
    spec.rooms.push({
      id: "hall",
      kind: "meeting",
      x: 100,
      y: 100,
      w: 300,
      h: 160,
      cap: 6,
      doors: [
        { side: "south", width: 48, offset: -80 },
        { side: "south", width: 48, offset: 80 },
      ],
    });
    const fixtures = {
      props: [],
      actors: [],
      doors: [
        {
          id: "hall.south.1",
          roomId: "hall",
          side: "south",
          gap: { x0: 146, y0: 260, x1: 194, y1: 268 },
        },
        {
          id: "hall.south.2",
          roomId: "hall",
          side: "south",
          gap: { x0: 306, y0: 260, x1: 354, y1: 268 },
        },
      ],
    } as unknown as Parameters<typeof hitTestSpec>[1];
    expect(hitTestSpec(spec, fixtures, { x: 170, y: 264 })).toEqual({
      kind: "door",
      roomId: "hall",
      index: 0,
    });
    expect(hitTestSpec(spec, fixtures, { x: 330, y: 264 })).toEqual({
      kind: "door",
      roomId: "hall",
      index: 1,
    });
  });
});
