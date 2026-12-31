import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { MapDoc } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { podDecorBridge } from "../app/pod-decor/pod-decor-bridge";
import { PodDecorController, type PodDecorGhostState } from "./pod-decor-controller";
import { ClientState } from "../state";
import type { Connection } from "../connection";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MAP_DOC = JSON.parse(fs.readFileSync(path.join(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

function makeHarness(region = "pod6") {
  const state = new ClientState();
  state.home = region;
  const conn = {
    sendPodDecorSet: vi.fn(),
    sendPodDecorReset: vi.fn(),
  } as unknown as Connection;
  let lastGhost: PodDecorGhostState | null = null;
  const controller = new PodDecorController({
    state,
    conn,
    rooms: () => MAP_DOC.rooms,
    fixtures: () => FIXTURES,
    regionNameOf: (id) => id,
    toast: vi.fn(),
    applyPodDecorVisual: vi.fn(),
    focusPodCamera: vi.fn(),
    setGhostOverlay: (ghost) => {
      lastGhost = ghost;
    },
  });
  controller.open(region);
  return { controller, state, conn, getGhost: () => lastGhost };
}

describe("PodDecorController review regressions", () => {
  it("clears dangling selection after undo and server error rollback of promoted base items", () => {
    const { controller } = makeHarness("pod6");
    const pinboard = FIXTURES.props.find((p) => p.id === "pod6_wall_pinboard")!;
    // Click the exposed band of the pinboard between the ultrawide monitor and the mug.
    const clickX = pinboard.rect.x + 29;
    const clickY = pinboard.rect.y + 2;
    expect(controller.handleWorldClick(clickX, clickY)).toBe(true);
    expect(podDecorBridge.selection()).toEqual({ kind: "baseWallArt", id: "pod6_wall_pinboard" });

    controller.updateSelected({ variant: "notes" });
    const promoted = podDecorBridge.selection();
    expect(promoted?.kind).toBe("wall");

    controller.undo();
    expect(podDecorBridge.selection()).toBeNull();

    // Re-promote a base tabletop mug, then simulate server rejection rollback.
    const mug = FIXTURES.props.find((p) => p.id === "pod6_desk_mug")!;
    const deskH = 22;
    expect(controller.handleWorldClick(mug.x, mug.y - deskH - 3)).toBe(true);
    expect(podDecorBridge.selection()).toEqual({ kind: "baseTabletop", id: "pod6_desk_mug" });
    controller.updateSelected({ variant: "coral" });
    expect(podDecorBridge.selection()?.kind).toBe("tabletop");

    controller.onServerError("conflict", "stale revision");
    expect(podDecorBridge.selection()).toBeNull();
    controller.close();
  });

  it("hit-tests elevated desk props and tall ground furniture where rendered", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const monitor = FIXTURES.props.find((p) => p.id === "pod6_desk_monitor")!;
    const deskH = 22;

    // Clicking the visible monitor shifted upward by desk height hits the monitor.
    expect(controller.handleWorldClick(monitor.x, monitor.y - deskH - 6)).toBe(true);
    expect(podDecorBridge.selection()).toEqual({ kind: "baseTabletop", id: "pod6_desk_monitor" });
    const selRect = getGhost()?.selectedRect;
    expect(selRect).not.toBeNull();
    expect(selRect!.y).toBeLessThan(monitor.y - deskH);

    // Clear selection, then verify clicking the upper shade of a placed floor lamp selects it.
    podDecorBridge.clearSelection();
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    podDecorBridge.selectTool({ kind: "ground", object: "floor_lamp", variant: "linen" });
    expect(controller.handleWorldClick(room.x + 28, room.y + 148)).toBe(true);
    const lampSel = podDecorBridge.selection();
    expect(lampSel?.kind).toBe("ground");

    podDecorBridge.clearSelection();
    expect(controller.handleWorldClick(room.x + 28, room.y + 148 - 32)).toBe(true);
    expect(podDecorBridge.selection()).toEqual(lampSel);
    controller.close();
  });

  it("matches the map's seeded default chair accent for pod6 (coral) and pod1 (mint)", () => {
    const pod6 = makeHarness("pod6");
    expect(podDecorBridge.baseProps()?.chair?.accent).toBe("coral");
    pod6.controller.close();

    const pod1 = makeHarness("pod1");
    expect(podDecorBridge.baseProps()?.chair?.accent).toBe("mint");
    pod1.controller.close();
  });

  it("applies semantic floor, rug, and base-prop commands and refreshes opaque thumb providers", () => {
    const { controller } = makeHarness("pod6");
    const firstThumbs = podDecorBridge.thumbs();
    expect(firstThumbs).not.toBeNull();

    podDecorBridge.setFloorTheme("sage");
    expect(podDecorBridge.doc()?.floorTheme).toBe("sage");

    podDecorBridge.toggleRug("border");
    expect(podDecorBridge.doc()?.rug).toMatchObject({
      pattern: "border",
      theme: "sage",
      x: 24,
      y: 68,
      w: 80,
      h: 52,
    });

    podDecorBridge.setRugPattern("weave");
    expect(podDecorBridge.doc()?.rug?.pattern).toBe("weave");
    podDecorBridge.setRugTheme("coral");
    expect(podDecorBridge.doc()?.rug?.theme).toBe("coral");

    podDecorBridge.toggleHideBaseWallArt();
    expect(podDecorBridge.doc()?.hideBaseWallArt).toBe(true);
    podDecorBridge.toggleHideBasePlant();
    expect(podDecorBridge.doc()?.hideBasePlant).toBe(true);

    controller.onWorldImagesUpdated();
    expect(podDecorBridge.thumbs()).not.toBe(firstThumbs);

    controller.close();
    expect(podDecorBridge.thumbs()).toBeNull();
  });
});
