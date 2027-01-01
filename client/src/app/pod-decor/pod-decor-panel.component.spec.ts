import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PodDecorPanelComponent } from "./pod-decor-panel.component";
import {
  formatVariantLabel,
  type PodDecorBasePropsMeta,
  POD_DECOR_BRIDGE,
  PodDecorBridge,
} from "./pod-decor-bridge";
import { emptyPodDecorDoc } from "../../podDecor";
import { LIMITS } from "../../wire";
import { wallThumb } from "../../runtime/pod-decor-thumbs";

async function flush(fixture: { whenStable(): Promise<void> }): Promise<void> {
  await fixture.whenStable();
  await Promise.resolve();
  await fixture.whenStable();
}

function mockPhoneMedia(enabled: boolean): () => void {
  const original = window.matchMedia;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mq = {
    matches: enabled,
    media: "(max-width: 720px), (pointer: coarse) and (max-height: 520px)",
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: () => mq,
  });
  return () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });
  };
}

describe("PodDecorPanelComponent", () => {
  const cleanup: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
    localStorage.removeItem("voffice.podDecor.prefs.v1");
  });

  async function setup(options: { phone?: boolean } = {}) {
    if (options.phone) cleanup.push(mockPhoneMedia(true));
    localStorage.removeItem("voffice.podDecor.prefs.v1");
    const bridge = new PodDecorBridge();
    bridge.open.set(true);
    bridge.podLabel.set("pod6");
    bridge.doc.set(emptyPodDecorDoc());
    bridge.statusMessage.set("Saved live");
    const selectItem = vi.fn((sel) => bridge.selection.set(sel));
    const clearSelection = vi.fn(() => bridge.selection.set(null));
    const setTab = vi.fn();
    const setFloorTheme = vi.fn();
    const toggleRug = vi.fn();
    const setRugPattern = vi.fn();
    const setRugTheme = vi.fn();
    const selectTool = vi.fn();
    const startCatalogDrag = vi.fn((tool) => {
      bridge.activeTool.set(tool);
      bridge.selection.set(null);
      bridge.draggingItem.set(true);
      return true;
    });
    const updateCatalogDrag = vi.fn();
    const endCatalogDrag = vi.fn(() => {
      bridge.draggingItem.set(false);
      bridge.activeTool.set(null);
    });
    const cancelCatalogDrag = vi.fn(() => {
      bridge.draggingItem.set(false);
      bridge.activeTool.set(null);
    });
    const updateActiveTool = vi.fn();
    const rotateActiveTool = vi.fn();
    const updateSelected = vi.fn();
    const rotateSelected = vi.fn();
    const nudgeSelected = vi.fn();
    const deleteSelected = vi.fn();
    const placeAnotherFromSelected = vi.fn();
    const restoreSelected = vi.fn();
    const restoreHiddenBaseProp = vi.fn();
    const applyDoc = vi.fn();
    const undo = vi.fn();
    const redo = vi.fn();
    const resetPod = vi.fn();
    const reframeCamera = vi.fn();
    const centerOnSelected = vi.fn();
    const close = vi.fn();
    bridge.register({
      setTab,
      setFloorTheme,
      toggleRug,
      setRugPattern,
      setRugTheme,
      selectTool,
      startCatalogDrag,
      updateCatalogDrag,
      endCatalogDrag,
      cancelCatalogDrag,
      updateActiveTool,
      rotateActiveTool,
      selectItem,
      placeAnotherFromSelected,
      restoreSelected,
      restoreHiddenBaseProp,
      applyDoc,
      updateSelected,
      clearSelection,
      rotateSelected,
      nudgeSelected,
      deleteSelected,
      undo,
      redo,
      resetPod,
      reframeCamera,
      centerOnSelected,
      close,
    });
    await TestBed.configureTestingModule({
      imports: [PodDecorPanelComponent],
      providers: [{ provide: POD_DECOR_BRIDGE, useValue: bridge }],
    }).compileComponents();
    const fixture = TestBed.createComponent(PodDecorPanelComponent);
    cleanup.push(() => fixture.destroy());
    const settle = (): Promise<void> => flush(fixture);
    await settle();
    return {
      fixture,
      settle,
      bridge,
      selectItem,
      clearSelection,
      setTab,
      setFloorTheme,
      toggleRug,
      setRugPattern,
      setRugTheme,
      selectTool,
      startCatalogDrag,
      updateCatalogDrag,
      endCatalogDrag,
      cancelCatalogDrag,
      updateActiveTool,
      rotateActiveTool,
      updateSelected,
      rotateSelected,
      nudgeSelected,
      deleteSelected,
      placeAnotherFromSelected,
      restoreSelected,
      restoreHiddenBaseProp,
      applyDoc,
      undo,
      redo,
      resetPod,
      reframeCamera,
      centerOnSelected,
      close,
    };
  }

  function baseProps(): PodDecorBasePropsMeta {
    return {
      desk: { id: "pod6_desk", object: "desk", label: "Pod desk", facing: "south" },
      chair: { id: "pod6_chair", object: "chair", label: "Pod chair", facing: "north" },
      plant: { id: "pod6_plant", object: "plant_small", label: "Pod plant", variant: "fern:clay" },
      wallArt: { id: "pod6_wall_pinboard", object: "pinboard", label: "Pinboard", variant: "mood" },
      tabletop: [
        { id: "pod6_desk_mug", object: "mug", label: "Mug", variant: "sage", facing: "south" },
      ],
    };
  }

  it("renders the four folio tabs and keeps Reset behind the overflow confirmation", async () => {
    const { fixture, settle, bridge, undo, redo, resetPod, close } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const tabs = Array.from(el.querySelectorAll(".pod-decor-tab")).map((node) =>
      node.textContent?.trim()
    );
    expect(tabs).toEqual(["Room", "Floor", "Wall", "Desk"]);

    const undoBtn = el.querySelector(
      'button[aria-label="Undo decoration change"]'
    ) as HTMLButtonElement;
    const redoBtn = el.querySelector(
      'button[aria-label="Redo decoration change"]'
    ) as HTMLButtonElement;
    const doneBtn = el.querySelector('button[aria-label="Done decorating"]') as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(true);
    expect(el.querySelector('button[aria-label="Reset pod to default"]')).toBeNull();

    bridge.canUndo.set(true);
    bridge.canRedo.set(true);
    await settle();
    expect(undoBtn.disabled).toBe(false);
    expect(redoBtn.disabled).toBe(false);
    undoBtn.click();
    redoBtn.click();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);

    const overflow = el.querySelector(
      'button[aria-label="More decoration actions"]'
    ) as HTMLButtonElement;
    overflow.click();
    await settle();
    const resetItem = el.querySelector(".pd-menu-item") as HTMLButtonElement;
    expect(resetItem.textContent?.trim()).toBe("Reset room…");
    expect(resetItem.disabled).toBe(true);

    bridge.doc.set({
      ...emptyPodDecorDoc(),
      floorTheme: "sage",
      wall: [{ id: "w1", object: "wall_clock", variant: "morning", x: 4, y: 2 }],
    });
    await settle();
    resetItem.click();
    await settle();
    const dialog = el.querySelector(".pd-confirm-card") as HTMLElement;
    expect(dialog).not.toBeNull();
    const items = Array.from(el.querySelectorAll(".pd-confirm-list li")).map((node) =>
      node.textContent?.trim()
    );
    expect(items).toEqual(["Custom carpet theme", "1 wall item"]);
    expect(dialog.textContent).toContain("Undo afterwards");

    const cancel = el.querySelector(".pd-confirm-actions button") as HTMLButtonElement;
    cancel.click();
    await settle();
    expect(el.querySelector(".pd-confirm-card")).toBeNull();
    expect(resetPod).not.toHaveBeenCalled();

    overflow.click();
    await settle();
    (el.querySelector(".pd-menu-item") as HTMLButtonElement).click();
    await settle();
    const confirm = el.querySelector(
      '.pd-confirm-actions button[class*="pd-btn-danger"]'
    ) as HTMLButtonElement;
    confirm.click();
    expect(resetPod).toHaveBeenCalledTimes(1);

    doneBtn.click();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("shows one card per object on the placement tabs and filters with search", async () => {
    const { fixture, settle, bridge, selectTool } = await setup();
    const el: HTMLElement = fixture.nativeElement;

    bridge.setTab("wall");
    await settle();
    expect(el.querySelectorAll('button[data-object="framed_print"]').length).toBe(1);
    expect(el.querySelector('button[data-object="framed_print"]')?.getAttribute("data-kind")).toBe(
      "wall"
    );
    expect(el.querySelector('button[data-object="whiteboard"]')).not.toBeNull();

    const search = el.querySelector('input[aria-label="Filter wall objects"]') as HTMLInputElement;
    search.value = "print";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(el.querySelectorAll('button[data-object="framed_print"]').length).toBe(1);
    expect(el.querySelector('button[data-object="wall_clock"]')).toBeNull();
    (el.querySelector('button[aria-label="Clear filter"]') as HTMLButtonElement).click();
    await settle();

    bridge.setTab("floor");
    await settle();
    expect(el.querySelectorAll('button[data-object="armchair"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="beanbag"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="plant_small"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="plant_large"]').length).toBe(1);
    expect(el.querySelectorAll('button[aria-label^="Seating style"]').length).toBe(0);

    const armchair = el.querySelector('button[data-object="armchair"]') as HTMLButtonElement;
    armchair.click();
    await settle();
    expect(selectTool).toHaveBeenCalledWith({
      kind: "ground",
      object: "armchair",
      variant: undefined,
      accent: "coral",
      facing: "south",
      support: undefined,
    });
    expect(el.querySelector('.pd-catalog-card.is-active [data-object="armchair"]')).not.toBeNull();
    expect(el.textContent).toContain("Placing");

    bridge.setTab("desk");
    await settle();
    expect(el.querySelectorAll('button[data-object="mug"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="flower_vase"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="book_stack"]').length).toBe(1);

    // Theme filter chips scope cards across placement tabs and keep wall cap at 8.
    const xmasChip = Array.from(el.querySelectorAll(".pd-theme-chip")).find(
      (b) => b.textContent?.trim() === "Christmas"
    ) as HTMLButtonElement;
    xmasChip.click();
    await settle();
    expect(el.querySelector('button[data-object="snow_globe"]')).not.toBeNull();
    expect(el.querySelector('button[data-object="mug"]')).toBeNull();

    bridge.setTab("wall");
    await settle();
    expect(el.querySelector(".pd-catalog-head .pd-capacity")?.textContent).toContain("0/8");
    expect(el.querySelector('button[data-object="christmas_wreath"]')).not.toBeNull();
    expect(el.querySelector('button[data-object="framed_print"]')).toBeNull();

    bridge.setTab("floor");
    await settle();
    expect(el.querySelector('button[data-object="christmas_tree"]')).not.toBeNull();
    const allChip = Array.from(el.querySelectorAll(".pd-theme-chip")).find(
      (b) => b.textContent?.trim() === "All"
    ) as HTMLButtonElement;
    allChip.click();
    await settle();
    expect(el.querySelector('button[data-object="armchair"]')).not.toBeNull();
  });

  it("mirrors capacity beside the heading and disables placement at the limit", async () => {
    const { fixture, settle, bridge, selectTool } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.doc.set({
      ...emptyPodDecorDoc(),
      ground: Array.from({ length: LIMITS.podDecorMaxGround }, (_, index) => ({
        id: `g${index}`,
        object: "beanbag",
        accent: "coral",
        facing: "south",
        x: 20,
        y: 120,
      })),
    });
    bridge.setTab("floor");
    await settle();

    const capacity = el.querySelector(".pd-catalog-head .pd-capacity") as HTMLElement;
    expect(capacity.textContent).toContain(
      `${LIMITS.podDecorMaxGround}/${LIMITS.podDecorMaxGround}`
    );
    expect(capacity.classList.contains("is-full")).toBe(true);
    const warning = el.querySelector("#pdCapacityWarning") as HTMLElement;
    expect(warning.textContent).toContain("Floor limit reached");
    const armchair = el.querySelector('button[data-object="armchair"]') as HTMLButtonElement;
    expect(armchair.disabled).toBe(true);
    armchair.click();
    expect(selectTool).not.toHaveBeenCalled();
  });

  it("arms placement in the fixed footer strip with style, color, rotate, validation and sticky", async () => {
    const { fixture, settle, bridge, updateActiveTool, rotateActiveTool, selectTool } =
      await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.setTab("floor");
    await settle();
    (el.querySelector('button[data-object="armchair"]') as HTMLButtonElement).click();
    await settle();
    expect(el.querySelector(".pd-control-slot .pd-place-strip")).not.toBeNull();
    expect(el.querySelector(".pod-decor-body .pod-decor-placing")).toBeNull();

    const amber = el.querySelector(
      '.pd-strip-chip[aria-label="Armchair color — Amber"]'
    ) as HTMLButtonElement;
    amber.click();
    expect(updateActiveTool).toHaveBeenCalledWith({ accent: "amber" });

    const rotate = el.querySelector(
      'button[aria-label="Rotate item before placing"]'
    ) as HTMLButtonElement;
    rotate.click();
    expect(rotateActiveTool).toHaveBeenCalledTimes(1);

    expect(el.querySelector(".pd-preview-status.is-valid")?.textContent).toContain("Place here");
    bridge.previewValid.set(false);
    bridge.previewReason.set("Overlaps seating");
    await settle();
    expect(el.querySelector(".pd-preview-status.is-invalid")?.textContent).toContain(
      "Overlaps seating"
    );
    expect(el.querySelector(".pd-preview-text")?.textContent).toContain("Overlaps seating");

    const sticky = el.querySelector(".pd-sticky input") as HTMLInputElement;
    sticky.click();
    await settle();
    expect(bridge.stickyPlace()).toBe(true);

    (el.querySelector('button[aria-label="Cancel placing item"]') as HTMLButtonElement).click();
    expect(selectTool).toHaveBeenLastCalledWith(null);
  });

  it("edits the selected object in its anchored popover and collapses it to a drag tag", async () => {
    const {
      fixture,
      settle,
      bridge,
      updateSelected,
      rotateSelected,
      deleteSelected,
      placeAnotherFromSelected,
    } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.doc.set({
      ...emptyPodDecorDoc(),
      ground: [{ id: "g1", object: "armchair", accent: "coral", facing: "east", x: 32, y: 100 }],
    });
    bridge.selection.set({ kind: "ground", id: "g1" });
    await settle();

    const popover = el.querySelector("#podDecorPopover") as HTMLElement;
    expect(popover).not.toBeNull();
    expect(el.querySelector(".pod-decor-inspector")).toBeNull();
    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Armchair");
    expect(el.querySelector(".pd-object-statusline .pd-badge")?.textContent?.trim()).toBe("Custom");

    const amber = el.querySelector(
      '#podDecorPopover button[aria-label="Armchair color — Amber"]'
    ) as HTMLButtonElement;
    amber.click();
    expect(updateSelected).toHaveBeenCalledWith({ accent: "amber" });

    const rotate = el.querySelector(
      '#podDecorPopover button[aria-label="Rotate selected item"]'
    ) as HTMLButtonElement;
    expect(rotate.textContent).toContain("East");
    rotate.click();
    expect(rotateSelected).toHaveBeenCalledTimes(1);

    (
      el.querySelector('#podDecorPopover button[aria-label="Nudge left"]') as HTMLButtonElement
    ).click();
    expect(el.querySelector(".pd-preview-status")).toBeNull();

    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Remove selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(deleteSelected).toHaveBeenCalledTimes(1);

    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Place another of selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(placeAnotherFromSelected).toHaveBeenCalledTimes(1);

    bridge.draggingItem.set(true);
    await settle();
    expect(popover.classList.contains("is-dragging")).toBe(true);
    expect(popover.querySelector(".pd-drag-tag")?.textContent).toContain("Armchair");
    expect(popover.querySelector(".pd-object-card")).toBeNull();
    bridge.draggingItem.set(false);
    await settle();
    expect(popover.querySelector(".pd-object-card")).not.toBeNull();
  });

  it("shows the base-item Default badge, promotes styles and exposes Hide/Restore", async () => {
    const {
      fixture,
      settle,
      bridge,
      updateSelected,
      deleteSelected,
      rotateSelected,
      nudgeSelected,
      restoreSelected,
    } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.baseProps.set(baseProps());

    bridge.selection.set({ kind: "basePlant", id: "pod6_plant" });
    await settle();
    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Pod plant");
    expect(el.querySelector(".pd-object-statusline .pd-badge")?.textContent?.trim()).toBe(
      "Default"
    );
    expect(
      el.querySelectorAll('#podDecorPopover button[aria-label^="Plant species — "]').length
    ).toBe(18);
    expect(el.querySelectorAll('#podDecorPopover button[aria-label^="Pot color — "]').length).toBe(
      4
    );
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Pot color — Denim"]'
      ) as HTMLButtonElement
    ).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: "fern:denim" });
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Hide selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(deleteSelected).toHaveBeenCalledTimes(1);

    bridge.doc.set({ ...emptyPodDecorDoc(), hideBaseWallArt: true });
    bridge.selection.set({ kind: "baseWallArt", id: "pod6_wall_pinboard" });
    await settle();
    expect(el.querySelector(".pd-badge[data-status='Hidden']")).not.toBeNull();
    expect(el.querySelector('#podDecorPopover button[aria-label="Pinboard — Notes"]')).toBeNull();
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Restore selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(restoreSelected).toHaveBeenCalledTimes(1);

    bridge.doc.set(emptyPodDecorDoc());
    bridge.selection.set({ kind: "baseChair", id: "pod6_chair" });
    await settle();
    const chairRotate = el.querySelector(
      '#podDecorPopover button[aria-label="Rotate selected item"]'
    ) as HTMLButtonElement;
    expect(chairRotate).not.toBeNull();
    expect(chairRotate.textContent).toContain("North");
    chairRotate.click();
    expect(rotateSelected).toHaveBeenCalledTimes(1);
    const nudgeLeft = el.querySelector(
      '#podDecorPopover button[aria-label="Nudge left"]'
    ) as HTMLButtonElement;
    expect(nudgeLeft).not.toBeNull();
    nudgeLeft.click();
    expect(nudgeSelected).toHaveBeenLastCalledWith(-4, 0);
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Chair color — Coral"]'
      ) as HTMLButtonElement
    ).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ accent: "coral" });
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Hide selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(deleteSelected).toHaveBeenCalledTimes(2);

    bridge.doc.set({ ...emptyPodDecorDoc(), hideBaseChair: true });
    bridge.selection.set({ kind: "baseChair", id: "pod6_chair" });
    await settle();
    expect(el.querySelector(".pd-badge[data-status='Hidden']")).not.toBeNull();
    expect(
      el.querySelector('#podDecorPopover button[aria-label="Rotate selected item"]')
    ).toBeNull();
    (
      el.querySelector(
        '#podDecorPopover button[aria-label="Restore selected item"]'
      ) as HTMLButtonElement
    ).click();
    expect(restoreSelected).toHaveBeenCalledTimes(2);

    bridge.doc.set({ ...emptyPodDecorDoc(), baseDeskPos: { x: 64, y: 140 } });
    bridge.selection.set({ kind: "baseDesk", id: "pod6_desk" });
    await settle();
    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Pod desk");
    expect(el.querySelector(".pd-object-statusline .pd-badge")?.textContent?.trim()).toBe("Custom");
    const deskRotate = el.querySelector(
      '#podDecorPopover button[aria-label="Rotate selected item"]'
    ) as HTMLButtonElement;
    expect(deskRotate).not.toBeNull();
    expect(deskRotate.textContent).toContain("South");
    deskRotate.click();
    expect(rotateSelected).toHaveBeenCalledTimes(2);
    const resetDesk = el.querySelector(
      '#podDecorPopover button[aria-label="Reset position selected item"]'
    ) as HTMLButtonElement;
    expect(resetDesk).not.toBeNull();
    resetDesk.click();
    expect(restoreSelected).toHaveBeenCalledTimes(3);
  });

  it("edits the rug and swaps carpet controls from the Room tab", async () => {
    const { fixture, settle, bridge, setFloorTheme, toggleRug, setRugTheme } = await setup();
    const el: HTMLElement = fixture.nativeElement;

    (el.querySelector('button[aria-label="Carpet theme — Sage"]') as HTMLButtonElement).click();
    expect(setFloorTheme).toHaveBeenCalledWith("sage");
    (el.querySelector('button[aria-label="Area rug — Border"]') as HTMLButtonElement).click();
    expect(toggleRug).toHaveBeenCalledWith("border");

    bridge.doc.set({
      ...emptyPodDecorDoc(),
      rug: { pattern: "border", theme: "coral", x: 24, y: 68, w: 80, h: 52 },
    });
    await settle();
    (el.querySelector('button[aria-label="Rug color — Mint"]') as HTMLButtonElement).click();
    expect(setRugTheme).toHaveBeenCalledWith("mint");

    bridge.selection.set({ kind: "rug", id: "rug" });
    await settle();
    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Area rug");
    (el.querySelector('[aria-label="Rug pattern — Weave"]') as HTMLButtonElement).click();
    expect(setRugTheme).toHaveBeenCalledTimes(1);
  });

  it("offers style finishes on the pod desk editor and resets back to Default", async () => {
    const { fixture, settle, bridge, updateSelected } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.baseProps.set(baseProps());
    bridge.selection.set({ kind: "baseDesk", id: "pod6_desk" });
    await settle();

    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Pod desk");
    const walnut = el.querySelector(
      '#podDecorPopover button[aria-label="Pod desk — Walnut"]'
    ) as HTMLButtonElement;
    expect(walnut).not.toBeNull();
    walnut.click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: "walnut" });

    bridge.doc.set({ ...emptyPodDecorDoc(), baseDeskStyle: "walnut" });
    await settle();
    expect(el.querySelector(".pd-object-statusline .pd-badge")?.textContent?.trim()).toBe("Custom");
    expect(walnut.getAttribute("aria-pressed")).toBe("true");
    const reset = el.querySelector(
      '#podDecorPopover button[aria-label="Reset position selected item"]'
    );
    expect(reset).toBeNull();

    const fallback = el.querySelector(
      '#podDecorPopover button[aria-label="Pod desk — Default"]'
    ) as HTMLButtonElement;
    expect(fallback.getAttribute("aria-pressed")).toBe("false");
    fallback.click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: null });
  });

  it("lets the Room tab switch the area rug off from its Off tile", async () => {
    const { fixture, settle, bridge, toggleRug } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const off = el.querySelector('button[aria-label="Area rug — Off"]') as HTMLButtonElement;
    expect(off.getAttribute("aria-pressed")).toBe("true");

    bridge.doc.set({
      ...emptyPodDecorDoc(),
      rug: { pattern: "herringbone", theme: "sage", x: 24, y: 68, w: 80, h: 52 },
    });
    await settle();
    expect(off.getAttribute("aria-pressed")).toBe("false");
    off.click();
    expect(toggleRug).toHaveBeenCalledWith("herringbone");
  });

  it("moves between folio tabs with arrow, Home and End keys", async () => {
    const { fixture, settle, bridge } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const floorTab = el.querySelector("#podDecorTab-floor") as HTMLButtonElement;
    expect(floorTab.getAttribute("tabindex")).toBe("-1");

    const roomTab = el.querySelector("#podDecorTab-room") as HTMLButtonElement;
    roomTab.focus();
    roomTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(bridge.tab()).toBe("floor");
    expect(floorTab.getAttribute("aria-selected")).toBe("true");
    expect(floorTab.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(floorTab);

    floorTab.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    await settle();
    expect(bridge.tab()).toBe("desk");
    const deskTab = el.querySelector("#podDecorTab-desk") as HTMLButtonElement;
    expect(document.activeElement).toBe(deskTab);

    deskTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await settle();
    expect(bridge.tab()).toBe("room");
    expect(document.activeElement).toBe(roomTab);
  });

  it("lists In this pod by surface, supports row selection, search, hidden restore and starting looks", async () => {
    const { fixture, settle, bridge, selectItem, restoreSelected, applyDoc } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.baseProps.set(baseProps());
    bridge.doc.set({
      ...emptyPodDecorDoc(),
      hideBaseWallArt: true,
      ground: [{ id: "g1", object: "armchair", accent: "coral", facing: "south", x: 32, y: 100 }],
    });
    await settle();

    const groups = Array.from(el.querySelectorAll(".pd-inventory-group-title")).map((node) =>
      node.textContent?.trim()
    );
    expect(groups).toEqual(["Floor", "Wall", "Desk"]);

    const hiddenSection = el.querySelector(".pd-hidden-defaults") as HTMLElement;
    expect(hiddenSection.textContent).toContain("Pinboard");
    const restore = hiddenSection.querySelector(
      'button[aria-label="Restore Pinboard"]'
    ) as HTMLButtonElement;
    restore.click();
    await settle();
    expect(selectItem).toHaveBeenCalledWith({ kind: "baseWallArt", id: "pod6_wall_pinboard" });
    expect(restoreSelected).toHaveBeenCalledTimes(1);

    const row = el.querySelector('button[data-object="ground:g1"]') as HTMLButtonElement;
    row.click();
    await settle();
    expect(selectItem).toHaveBeenCalledWith({ kind: "ground", id: "g1" });
    expect(el.querySelector(".pd-object-title")?.textContent?.trim()).toBe("Armchair");

    const warmStudio = [...el.querySelectorAll<HTMLButtonElement>(".pd-look-card")].find((card) =>
      card.textContent?.includes("Warm Studio")
    );
    expect(warmStudio).toBeTruthy();
    warmStudio!.click();
    expect(applyDoc).toHaveBeenCalledTimes(1);
    const next = applyDoc.mock.calls[0]![0];
    expect(next.floorTheme).toBe("sand");
    expect(next.rug.pattern).toBe("border");
    expect(next.baseChairAccent).toBe("amber");
  });

  it("offers cross-tab search and favourite toggles", async () => {
    const { fixture, settle, bridge } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const roomSearch = el.querySelector(
      'input[aria-label="Search all decoration objects"]'
    ) as HTMLInputElement;
    roomSearch.value = "globe";
    roomSearch.dispatchEvent(new Event("input"));
    await settle();
    const result = el.querySelector(
      '.pd-search-results button[data-object="globe"]'
    ) as HTMLButtonElement;
    expect(result).not.toBeNull();
    expect(
      el.querySelector('.pd-search-results button[data-object="globe"] .pd-surface-tag')
        ?.textContent
    ).toBe("Desk");
    expect(
      el.querySelector('.pd-search-results button[data-object="floor_globe"] .pd-surface-tag')
        ?.textContent
    ).toBe("Floor");

    bridge.setTab("floor");
    await settle();
    const fav = el.querySelector('button[aria-label="Favourite Armchair"]') as HTMLButtonElement;
    fav.click();
    await settle();
    expect(el.querySelector('button[aria-label="Remove Armchair from favourites"]')).not.toBeNull();
    bridge.setTab("room");
    await settle();
    expect(el.textContent).toContain("Favourites");
    expect(el.querySelector('.pd-catalog-grid button[data-object="armchair"]')).not.toBeNull();
  });

  it("collapses to an edge tab and reframes the pod camera", async () => {
    const { fixture, settle, bridge, reframeCamera } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const collapse = el.querySelector(
      'button[aria-label="Hide folio to inspect room"]'
    ) as HTMLButtonElement;
    collapse.click();
    await settle();
    expect(bridge.railCollapsed()).toBe(true);
    expect(reframeCamera).toHaveBeenCalledWith({ right: 0, bottom: 0 });
    const panel = el.querySelector("#podDecorPanel") as HTMLElement;
    expect(panel.classList.contains("is-collapsed")).toBe(true);
    const edgeTab = el.querySelector("#podDecorEdgeTab") as HTMLButtonElement;
    expect(edgeTab).not.toBeNull();
    edgeTab.click();
    await settle();
    expect(bridge.railCollapsed()).toBe(false);
    expect(reframeCamera).toHaveBeenLastCalledWith({ right: 364, bottom: 0 });
  });

  it("uses a bottom sheet on phone widths with peek/half/tall states and the inline editor", async () => {
    const { fixture, settle, bridge } = await setup({ phone: true });
    const el: HTMLElement = fixture.nativeElement;
    const panel = el.querySelector("#podDecorPanel") as HTMLElement;
    expect(panel.classList.contains("is-sheet")).toBe(true);
    expect(panel.classList.contains("is-half")).toBe(true);
    expect(el.querySelector("#podDecorEdgeTab")).toBeNull();

    const handle = el.querySelector(".pd-sheet-handle") as HTMLButtonElement;
    handle.click();
    await settle();
    expect(panel.classList.contains("is-tall")).toBe(true);
    handle.click();
    await settle();
    expect(panel.classList.contains("is-peek")).toBe(true);
    handle.click();
    await settle();
    expect(panel.classList.contains("is-half")).toBe(true);

    bridge.doc.set({
      ...emptyPodDecorDoc(),
      ground: [{ id: "g1", object: "armchair", accent: "coral", facing: "south", x: 32, y: 100 }],
    });
    bridge.selection.set({ kind: "ground", id: "g1" });
    await settle();
    expect(el.querySelector("#podDecorMobileEditor")).not.toBeNull();
    expect(el.querySelector(".pod-decor-tabs")).toBeNull();
    expect(el.querySelector("#podDecorPopover")).toBeNull();

    bridge.draggingItem.set(true);
    await settle();
    expect(panel.classList.contains("is-peek")).toBe(true);
    expect(el.querySelector(".pd-drag-tag-inline")?.textContent).toContain("Armchair");
    bridge.draggingItem.set(false);
    await settle();
    expect(panel.classList.contains("is-half")).toBe(true);
    expect(el.querySelector("#podDecorMobileEditor")).not.toBeNull();
  });

  it("focuses the popover on Enter and returns focus to the originating row on close", async () => {
    const { fixture, settle, bridge } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.baseProps.set(baseProps());
    bridge.doc.set({
      ...emptyPodDecorDoc(),
      ground: [{ id: "g1", object: "armchair", accent: "coral", facing: "south", x: 32, y: 100 }],
    });
    await settle();

    const row = el.querySelector('button[data-object="ground:g1"]') as HTMLButtonElement;
    row.focus();
    row.click();
    await settle();
    expect(bridge.selection()).toEqual({ kind: "ground", id: "g1" });
    expect(el.querySelector("#podDecorPopover")).not.toBeNull();

    bridge.enterPopoverToken.set(1);
    await settle();
    expect(document.activeElement?.id).toBe("podDecorPopover");

    (
      el.querySelector(
        "#podDecorPopover button[aria-label='Close item editor']"
      ) as HTMLButtonElement
    ).click();
    await settle();
    expect(bridge.selection()).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("formats variant labels and degrades safely when images are absent", () => {
    expect(formatVariantLabel("fig:clay")).toBe("Fig · Clay");
    expect(formatVariantLabel("all_hands")).toBe("All hands");
    expect(wallThumb("framed_print", "botanical", null)).toBeNull();
  });

  it("drags a catalog card into the pod with floating preview and suppresses the trailing click", async () => {
    const {
      fixture,
      settle,
      bridge,
      selectTool,
      startCatalogDrag,
      updateCatalogDrag,
      endCatalogDrag,
      cancelCatalogDrag,
    } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    bridge.setTab("floor");
    await settle();
    expect(el.querySelector(".pd-slot-guidance")?.textContent).toContain("Drag a floor card");

    const world = document.createElement("div");
    world.className = "world";
    const canvas = document.createElement("canvas");
    world.appendChild(canvas);
    document.body.appendChild(world);
    cleanup.push(() => world.remove());

    const panel = el.querySelector("#podDecorPanel") as HTMLElement;
    const origElementFromPoint = document.elementFromPoint;
    const mockElementFromPoint = vi.fn((x: number) => (x < 600 ? canvas : panel));
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      writable: true,
      value: mockElementFromPoint,
    });
    cleanup.push(() => {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        writable: true,
        value: origElementFromPoint,
      });
    });

    const firePointer = (
      target: EventTarget,
      type: string,
      opts: { clientX: number; clientY: number; pointerId?: number; pointerType?: string }
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: opts.clientX,
        clientY: opts.clientY,
      });
      Object.defineProperty(ev, "pointerId", { value: opts.pointerId ?? 1 });
      Object.defineProperty(ev, "pointerType", { value: opts.pointerType ?? "mouse" });
      target.dispatchEvent(ev);
    };

    const armchair = el.querySelector('button[data-object="armchair"]') as HTMLButtonElement;
    firePointer(armchair, "pointerdown", { clientX: 800, clientY: 300 });
    firePointer(window, "pointermove", { clientX: 798, clientY: 301 });
    expect(startCatalogDrag).not.toHaveBeenCalled();

    firePointer(window, "pointermove", { clientX: 780, clientY: 300 });
    await settle();
    expect(startCatalogDrag).toHaveBeenCalledWith(
      {
        kind: "ground",
        object: "armchair",
        variant: undefined,
        accent: "coral",
        facing: "south",
        support: undefined,
      },
      false,
      780,
      300
    );
    expect(el.querySelector("#pdCatalogDragPreview")?.textContent).toContain("Drop in pod");
    expect(el.querySelector(".pd-catalog-card.is-dragging-source")).not.toBeNull();

    firePointer(window, "pointermove", { clientX: 280, clientY: 310 });
    await settle();
    expect(updateCatalogDrag).toHaveBeenLastCalledWith(true, 280, 310);
    expect(el.querySelector("#pdCatalogDragPreview.is-valid")?.textContent).toContain("Place here");

    bridge.previewValid.set(false);
    bridge.previewReason.set("Overlaps existing furniture");
    await settle();
    expect(el.querySelector("#pdCatalogDragPreview.is-invalid")?.textContent).toContain(
      "Overlaps existing furniture"
    );

    firePointer(window, "pointerup", { clientX: 280, clientY: 310 });
    armchair.click();
    await settle();
    expect(endCatalogDrag).toHaveBeenCalledWith(true, 280, 310);
    expect(selectTool).not.toHaveBeenCalled();
    expect(el.querySelector("#pdCatalogDragPreview")).toBeNull();

    // Pressing Escape cancels an active catalog drag without closing the panel,
    // and suppresses a trailing click fired when the button is released.
    firePointer(armchair, "pointerdown", { clientX: 800, clientY: 300 });
    firePointer(window, "pointermove", { clientX: 300, clientY: 300 });
    await settle();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    armchair.click();
    await settle();
    expect(cancelCatalogDrag).toHaveBeenCalledTimes(1);
    expect(selectTool).not.toHaveBeenCalled();
    expect(el.querySelector("#pdCatalogDragPreview")).toBeNull();
  });

  it("ignores touch movement as scrolling before the hold threshold and drags after holding", async () => {
    const { fixture, settle, bridge, startCatalogDrag, endCatalogDrag } = await setup({
      phone: true,
    });
    const el: HTMLElement = fixture.nativeElement;
    bridge.setTab("floor");
    await settle();

    const firePointer = (
      target: EventTarget,
      type: string,
      opts: { clientX: number; clientY: number; pointerId?: number; pointerType?: string }
    ) => {
      const ev = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: opts.clientX,
        clientY: opts.clientY,
      });
      Object.defineProperty(ev, "pointerId", { value: opts.pointerId ?? 2 });
      Object.defineProperty(ev, "pointerType", { value: opts.pointerType ?? "touch" });
      target.dispatchEvent(ev);
    };

    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const armchair = el.querySelector('button[data-object="armchair"]') as HTMLButtonElement;
    // Fast vertical swipe cancels hold so scrolling works smoothly.
    firePointer(armchair, "pointerdown", { clientX: 120, clientY: 500 });
    firePointer(window, "pointermove", { clientX: 120, clientY: 480 });
    await wait(260);
    expect(startCatalogDrag).not.toHaveBeenCalled();

    // Holding in place starts drag and collapses the mobile sheet to peek.
    const panel = el.querySelector("#podDecorPanel") as HTMLElement;
    firePointer(armchair, "pointerdown", { clientX: 120, clientY: 500 });
    await wait(260);
    await settle();
    expect(startCatalogDrag).toHaveBeenCalledTimes(1);
    expect(panel.classList.contains("is-peek")).toBe(true);

    firePointer(window, "pointerup", { clientX: 120, clientY: 220 });
    await settle();
    expect(endCatalogDrag).toHaveBeenCalledTimes(1);
    expect(panel.classList.contains("is-half")).toBe(true);
  });
});
