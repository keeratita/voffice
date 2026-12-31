import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { MapDoc } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { podDecorBridge } from "../app/pod-decor/pod-decor-bridge";
import { PodDecorController } from "./pod-decor-controller";
import type { PodDecorGhostState } from "./pod-decor-ghost-state";
import { ClientState } from "../state";
import type { Connection } from "../connection";
import { LIMITS } from "../wire";
import { emptyPodDecorDoc } from "../podDecor";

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
    screenToWorld: (cx, cy) => ({ x: cx, y: cy }),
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

describe("PodDecorController direct manipulation and safety", () => {
  it("drags only past the pointer threshold, previews validation, and reverts invalid drops", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;

    podDecorBridge.selectTool({ kind: "ground", object: "floor_lamp", variant: "linen" });
    expect(controller.handleWorldClick(room.x + 28, room.y + 148)).toBe(true);
    const placed = podDecorBridge.selection();
    expect(placed?.kind).toBe("ground");

    const start = { x: room.x + 28, y: room.y + 148 };
    expect(controller.handlePointerDown(start.x, start.y, 300, 300)).toBe(true);
    expect(controller.handlePointerMove(start.x + 1, start.y + 1, 302, 302)).toBe(true);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(getGhost()?.mode).toBe("idle");
    expect(controller.handlePointerUp(start.x + 1, start.y + 1, 302, 302)).toBe(true);
    expect(podDecorBridge.selection()).toEqual(placed);
    expect(podDecorBridge.doc()?.ground?.[0]).toMatchObject({ x: 28, y: 148 });

    // Dragging over the desk fails validation live and snaps back without committing.
    controller.handlePointerDown(start.x, start.y, 300, 300);
    const invalid = { x: room.x + 64, y: room.y + 54 };
    controller.handlePointerMove(invalid.x, invalid.y, 360, 310);
    expect(podDecorBridge.draggingItem()).toBe(true);
    expect(getGhost()?.mode).toBe("drag");
    expect(getGhost()?.previewValid).toBe(false);
    const reason = podDecorBridge.previewReason();
    expect(reason.length).toBeGreaterThan(0);
    expect(controller.handlePointerUp(invalid.x, invalid.y, 360, 310)).toBe(true);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.selection()).toEqual(placed);
    expect(podDecorBridge.invalidFeedback()?.reason).toBe(reason);
    expect(podDecorBridge.doc()?.ground?.[0]).toMatchObject({ x: 28, y: 148 });

    // A valid drop commits once and moves the item with snapping.
    controller.handlePointerDown(start.x, start.y, 300, 300);
    const valid = { x: room.x + 116, y: room.y + 148 };
    controller.handlePointerMove(valid.x, valid.y, 380, 330);
    expect(getGhost()?.previewValid).toBe(true);
    expect(controller.handlePointerUp(valid.x, valid.y, 380, 330)).toBe(true);
    expect(podDecorBridge.doc()?.ground?.[0]).toMatchObject({ x: 116, y: 148 });
    expect(podDecorBridge.draggingItem()).toBe(false);
    controller.close();
  });

  it("blocks arming a tool at capacity instead of allowing a doomed ghost", () => {
    const { controller } = makeHarness("pod6");
    const full = {
      ...emptyPodDecorDoc(),
      ground: Array.from({ length: LIMITS.podDecorMaxGround }, (_, index) => ({
        id: `g${index}`,
        object: "beanbag",
        accent: "coral",
        facing: "south" as const,
        x: 20,
        y: 120,
      })),
    };
    controller.onServerPodDecor("pod6", 1, full);
    podDecorBridge.selectTool({ kind: "ground", object: "floor_lamp", variant: "linen" });
    expect(podDecorBridge.activeTool()).toBeNull();
    expect(podDecorBridge.invalidFeedback()?.reason).toContain("Floor limit reached");
    controller.close();
  });

  it("records reset as an undoable history step", () => {
    const { controller } = makeHarness("pod6");
    podDecorBridge.setFloorTheme("sage");
    expect(podDecorBridge.doc()?.floorTheme).toBe("sage");
    expect(podDecorBridge.canUndo()).toBe(true);

    controller.resetPod();
    expect(podDecorBridge.doc()?.floorTheme).toBeNull();
    expect(podDecorBridge.doc()?.rug).toBeNull();
    expect(podDecorBridge.canUndo()).toBe(true);
    expect(podDecorBridge.statusMessage()).toContain("Undo available");

    controller.undo();
    expect(podDecorBridge.doc()?.floorTheme).toBe("sage");
    expect(podDecorBridge.canRedo()).toBe(true);
    controller.close();
  });

  it("lets the base chair drag into the pod as a movable custom chair", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const chair = FIXTURES.props.find((p) => p.id === "pod6_chair")!;
    expect(podDecorBridge.doc()?.hideBaseChair).toBe(false);

    expect(controller.handlePointerDown(chair.x, chair.y, 300, 300)).toBe(true);
    const target = { x: room.x + 108, y: room.y + 132 };
    controller.handlePointerMove(target.x, target.y, 390, 350);
    expect(podDecorBridge.draggingItem()).toBe(true);
    expect(getGhost()?.mode).toBe("drag");
    expect(getGhost()?.previewValid).toBe(true);
    expect(controller.handlePointerUp(target.x, target.y, 390, 350)).toBe(true);

    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.doc()?.hideBaseChair).toBe(true);
    const promoted = podDecorBridge.doc()?.ground?.find((item) => item.object === "chair");
    expect(promoted).toMatchObject({
      object: "chair",
      accent: "coral",
      facing: "north",
      x: 108,
      y: 132,
    });
    expect(podDecorBridge.selection()).toEqual({ kind: "ground", id: promoted!.id });
    controller.close();
  });

  it("allows rotating and hiding/restoring the base chair", () => {
    const { controller } = makeHarness("pod6");
    const chair = FIXTURES.props.find((p) => p.id === "pod6_chair")!;
    podDecorBridge.selectItem({ kind: "baseChair", id: chair.id });
    expect(podDecorBridge.selection()).toEqual({ kind: "baseChair", id: chair.id });

    controller.rotateSelected();
    expect(podDecorBridge.doc()?.hideBaseChair).toBe(true);
    const promoted = podDecorBridge.doc()?.ground?.[0];
    expect(promoted).toMatchObject({ object: "chair", accent: "coral", facing: "east" });
    expect(podDecorBridge.selection()).toEqual({ kind: "ground", id: promoted!.id });

    // Hide the custom chair and restore the default chair at its fixture slot.
    controller.deleteSelected();
    controller.onServerPodDecor("pod6", 2, emptyPodDecorDoc());
    podDecorBridge.selectItem({ kind: "baseChair", id: chair.id });
    expect(podDecorBridge.selection()).toEqual({ kind: "baseChair", id: chair.id });
    controller.deleteSelected();
    expect(podDecorBridge.doc()?.hideBaseChair).toBe(true);
    podDecorBridge.selectItem({ kind: "baseChair", id: chair.id });
    controller.restoreSelected();
    expect(podDecorBridge.doc()?.hideBaseChair).toBe(false);
    controller.close();
  });
});

describe("PodDecorController catalog drag-to-pod", () => {
  it("highlights the target surface over the panel, previews in-world, rotates, and places on drop", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const tool = {
      kind: "ground" as const,
      object: "armchair",
      accent: "coral",
      facing: "south" as const,
    };

    expect(podDecorBridge.startCatalogDrag(tool, false, 900, 300)).toBe(true);
    expect(podDecorBridge.draggingItem()).toBe(true);
    expect(podDecorBridge.activeTool()).toEqual(tool);
    expect(getGhost()?.mode).toBe("place");
    expect(getGhost()?.activeSurface).toBe("floor");
    expect(getGhost()?.previewRect).toBeNull();
    expect(podDecorBridge.previewValid()).toBe(true);

    // Move over an occupied desk spot inside the pod.
    podDecorBridge.updateCatalogDrag(true, room.x + 64, room.y + 54);
    expect(getGhost()?.previewRect).not.toBeNull();
    expect(getGhost()?.previewValid).toBe(false);
    expect(podDecorBridge.previewReason().length).toBeGreaterThan(0);

    // Rotate mid-drag with R, then move to an open floor spot and release.
    controller.rotateActiveTool();
    expect(podDecorBridge.activeTool()?.facing).toBe("west");

    podDecorBridge.updateCatalogDrag(true, room.x + 104, room.y + 140);
    expect(getGhost()?.previewValid).toBe(true);

    podDecorBridge.endCatalogDrag(true, room.x + 104, room.y + 140);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.activeTool()).toBeNull();
    const placed = podDecorBridge.doc()?.ground?.[0];
    expect(placed).toMatchObject({
      object: "armchair",
      accent: "coral",
      facing: "west",
      x: 104,
      y: 140,
    });
    expect(podDecorBridge.selection()).toEqual({ kind: "ground", id: placed!.id });
    expect(podDecorBridge.recentObjects()[0]).toMatchObject({ kind: "ground", object: "armchair" });
    controller.close();
  });

  it("cancels cleanly when dropped outside the world or aborted with Escape", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const tool = { kind: "ground" as const, object: "floor_lamp", variant: "linen" };

    expect(podDecorBridge.startCatalogDrag(tool, true, room.x + 104, room.y + 140)).toBe(true);
    expect(getGhost()?.previewRect).not.toBeNull();
    podDecorBridge.updateCatalogDrag(false, 950, 320);
    expect(getGhost()?.previewRect).toBeNull();
    podDecorBridge.endCatalogDrag(false, 950, 320);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.activeTool()).toBeNull();
    expect(podDecorBridge.doc()?.ground ?? []).toHaveLength(0);
    expect(podDecorBridge.invalidFeedback()).toBeNull();

    expect(podDecorBridge.startCatalogDrag(tool, true, room.x + 104, room.y + 140)).toBe(true);
    controller.handlePointerCancel();
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.activeTool()).toBeNull();
    expect(controller.isOpen()).toBe(true);
    controller.close();
  });

  it("rejects invalid drops without placing and blocks starting a drag at capacity", () => {
    const { controller } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const tool = { kind: "ground" as const, object: "floor_lamp", variant: "linen" };

    expect(podDecorBridge.startCatalogDrag(tool, true, room.x + 64, room.y + 54)).toBe(true);
    podDecorBridge.endCatalogDrag(true, room.x + 64, room.y + 54);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.activeTool()).toBeNull();
    expect(podDecorBridge.doc()?.ground ?? []).toHaveLength(0);
    expect(podDecorBridge.invalidFeedback()).not.toBeNull();

    const full = {
      ...emptyPodDecorDoc(),
      ground: Array.from({ length: LIMITS.podDecorMaxGround }, (_, index) => ({
        id: `g${index}`,
        object: "beanbag",
        accent: "coral",
        facing: "south" as const,
        x: 20,
        y: 120,
      })),
    };
    controller.onServerPodDecor("pod6", 1, full);
    expect(podDecorBridge.startCatalogDrag(tool, false, 900, 300)).toBe(false);
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.invalidFeedback()?.reason).toContain("Floor limit reached");
    controller.close();
  });

  it("supports dragging wall and desk objects from the panel into the pod", () => {
    const { controller } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const wallTool = { kind: "wall" as const, object: "wall_clock", variant: "morning" };
    expect(podDecorBridge.startCatalogDrag(wallTool, true, room.x + 28, room.y + 18)).toBe(true);
    podDecorBridge.endCatalogDrag(true, room.x + 28, room.y + 18);
    expect(podDecorBridge.doc()?.wall?.length).toBe(1);
    expect(podDecorBridge.selection()?.kind).toBe("wall");

    const desk = FIXTURES.props.find((p) => p.id === "pod6_desk")!;
    const deskTool = { kind: "tabletop" as const, object: "book_stack", support: desk.id };
    expect(podDecorBridge.startCatalogDrag(deskTool, true, desk.x + 16, desk.y - 22)).toBe(true);
    podDecorBridge.endCatalogDrag(true, desk.x + 16, desk.y - 22);
    expect(podDecorBridge.doc()?.tabletop?.length).toBe(1);
    expect(podDecorBridge.selection()?.kind).toBe("tabletop");
    controller.close();
  });
});

describe("PodDecorController movable base desk", () => {
  it("selects, drags, keeps tabletop hit-testing aligned, and resets the default pod desk", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const desk = FIXTURES.props.find((p) => p.id === "pod6_desk")!;
    const monitor = FIXTURES.props.find((p) => p.id === "pod6_desk_monitor")!;
    const origLocalX = desk.x - room.x;
    const origLocalY = desk.y - room.y;

    // Click exposed front/drawer area of the desk below the keyboard.
    const grabX = desk.x - 24;
    const grabY = desk.y + 10;
    expect(controller.handlePointerDown(grabX, grabY, 300, 300)).toBe(true);

    // Drag south to an open floor slot inside pod6 (y=140 snaps relative to y=54 -> y=142).
    const dropX = grabX;
    const dropY = room.y + 140 + (grabY - desk.y);
    controller.handlePointerMove(dropX, dropY, 300, 386);
    expect(podDecorBridge.draggingItem()).toBe(true);
    expect(getGhost()?.previewValid).toBe(true);
    expect(controller.handlePointerUp(dropX, dropY, 300, 386)).toBe(true);

    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.selection()).toEqual({ kind: "baseDesk", id: desk.id });
    expect(podDecorBridge.doc()?.baseDeskPos).toEqual({ x: origLocalX, y: 142 });

    // Monitor hit-testing follows the moved desk (dy = 142 - 54 = +88).
    const deskDy = 142 - origLocalY;
    expect(controller.handleWorldClick(monitor.x, monitor.y + deskDy - 22 - 6)).toBe(true);
    expect(podDecorBridge.selection()).toEqual({ kind: "baseTabletop", id: monitor.id });

    // Selecting the desk again and calling restoreSelected returns it to default.
    podDecorBridge.selectItem({ kind: "baseDesk", id: desk.id });
    controller.restoreSelected();
    expect(podDecorBridge.doc()?.baseDeskPos).toBeNull();

    // Non-4px origin (y=54) stays flush against the north wall when sliding horizontally
    // and returns cleanly to null when nudged back.
    controller.nudgeSelected(4, 0);
    expect(podDecorBridge.doc()?.baseDeskPos).toEqual({ x: origLocalX + 4, y: origLocalY });
    controller.nudgeSelected(-4, 0);
    expect(podDecorBridge.doc()?.baseDeskPos).toBeNull();

    // Rotating the desk at its wall-aligned default slides it to a clear slot
    // and Reset returns it to the authored center and facing.
    controller.rotateSelected();
    expect(podDecorBridge.doc()?.baseDeskFacing).toBe("west");
    expect(podDecorBridge.doc()?.baseDeskPos).not.toBeNull();
    controller.restoreSelected();
    expect(podDecorBridge.doc()?.baseDeskFacing).toBeNull();
    expect(podDecorBridge.doc()?.baseDeskPos).toBeNull();
    controller.close();
  });

  it("applies and clears a pod desk finish through selection updates", () => {
    const { controller } = makeHarness("pod6");
    const desk = FIXTURES.props.find((p) => p.id === "pod6_desk")!;
    podDecorBridge.selectItem({ kind: "baseDesk", id: desk.id });
    podDecorBridge.updateSelected({ variant: "walnut" });
    expect(podDecorBridge.doc()?.baseDeskStyle).toBe("walnut");

    podDecorBridge.updateSelected({ variant: null });
    expect(podDecorBridge.doc()?.baseDeskStyle).toBeNull();
    controller.close();
  });

  it("isolates catalog drags from canvas hover/click and clears draggingItem if server removes the dragged item", () => {
    const { controller, getGhost } = makeHarness("pod6");
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const tool = { kind: "ground" as const, object: "floor_lamp", variant: "linen" };

    expect(podDecorBridge.startCatalogDrag(tool, false, 900, 300)).toBe(true);
    expect(getGhost()?.previewRect).toBeNull();
    // Canvas hover while pointer is off-world must not overwrite previewRect.
    expect(controller.handlePointerMove(room.x + 104, room.y + 140, 200, 200)).toBe(true);
    expect(getGhost()?.previewRect).toBeNull();
    // Stray click during catalog drag must not commit early.
    expect(controller.handleWorldClick(room.x + 104, room.y + 140)).toBe(true);
    expect(podDecorBridge.doc()?.ground ?? []).toHaveLength(0);
    expect(podDecorBridge.draggingItem()).toBe(true);
    podDecorBridge.cancelCatalogDrag();
    expect(podDecorBridge.draggingItem()).toBe(false);

    // Place a floor lamp, begin dragging it, then remove it via server sync.
    podDecorBridge.selectTool(tool);
    expect(controller.handleWorldClick(room.x + 28, room.y + 148)).toBe(true);
    expect(controller.handlePointerDown(room.x + 28, room.y + 148, 300, 300)).toBe(true);
    controller.handlePointerMove(room.x + 60, room.y + 148, 340, 300);
    expect(podDecorBridge.draggingItem()).toBe(true);
    controller.onServerPodDecor("pod6", 2, emptyPodDecorDoc());
    expect(podDecorBridge.draggingItem()).toBe(false);
    expect(podDecorBridge.selection()).toBeNull();
    controller.close();
  });
});
