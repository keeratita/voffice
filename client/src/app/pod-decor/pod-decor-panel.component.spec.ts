import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { PodDecorPanelComponent } from "./pod-decor-panel.component";
import { formatVariantLabel, POD_DECOR_BRIDGE, PodDecorBridge } from "./pod-decor-bridge";
import { emptyPodDecorDoc } from "../../podDecor";
import { wallThumb } from "../../runtime/pod-decor-thumbs";

describe("PodDecorPanelComponent", () => {
  async function setup() {
    const bridge = new PodDecorBridge();
    bridge.podLabel.set("pod6");
    bridge.doc.set(emptyPodDecorDoc());
    bridge.statusMessage.set("Saved live");
    const setFloorTheme = vi.fn();
    const toggleRug = vi.fn();
    const setRugPattern = vi.fn();
    const setRugTheme = vi.fn();
    const selectTool = vi.fn();
    const rotateActiveTool = vi.fn();
    const updateSelected = vi.fn();
    const clearSelection = vi.fn();
    const rotateSelected = vi.fn();
    const deleteSelected = vi.fn();
    const undo = vi.fn();
    const redo = vi.fn();
    const resetPod = vi.fn();
    const close = vi.fn();
    bridge.register({
      setFloorTheme,
      toggleRug,
      setRugPattern,
      setRugTheme,
      selectTool,
      rotateActiveTool,
      updateSelected,
      clearSelection,
      rotateSelected,
      deleteSelected,
      undo,
      redo,
      resetPod,
      close,
    });
    await TestBed.configureTestingModule({
      imports: [PodDecorPanelComponent],
      providers: [{ provide: POD_DECOR_BRIDGE, useValue: bridge }],
    }).compileComponents();
    const fixture = TestBed.createComponent(PodDecorPanelComponent);
    const settle = async (): Promise<void> => {
      await fixture.whenStable();
      await Promise.resolve();
      await fixture.whenStable();
    };
    await settle();
    return {
      fixture,
      settle,
      bridge,
      setFloorTheme,
      toggleRug,
      setRugPattern,
      setRugTheme,
      selectTool,
      rotateActiveTool,
      updateSelected,
      clearSelection,
      rotateSelected,
      deleteSelected,
      undo,
      redo,
      resetPod,
      close,
    };
  }

  it("renders Undo, Redo, Reset, and Done header actions with disabled states", async () => {
    const { fixture, settle, bridge, undo, redo, resetPod, close } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const undoBtn = el.querySelector(
      'button[aria-label="Undo decoration change"]'
    ) as HTMLButtonElement;
    const redoBtn = el.querySelector(
      'button[aria-label="Redo decoration change"]'
    ) as HTMLButtonElement;
    const resetBtn = el.querySelector(
      'button[aria-label="Reset pod to default"]'
    ) as HTMLButtonElement;
    const doneBtn = el.querySelector('button[aria-label="Done decorating"]') as HTMLButtonElement;
    expect(undoBtn?.textContent?.trim()).toBe("Undo");
    expect(redoBtn?.textContent?.trim()).toBe("Redo");
    expect(resetBtn?.textContent?.trim()).toBe("Reset");
    expect(doneBtn?.textContent?.trim()).toBe("Done");
    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(true);

    bridge.canUndo.set(true);
    bridge.canRedo.set(true);
    await settle();
    expect(undoBtn.disabled).toBe(false);
    expect(redoBtn.disabled).toBe(false);

    undoBtn.click();
    redoBtn.click();
    resetBtn.click();
    doneBtn.click();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(redo).toHaveBeenCalledTimes(1);
    expect(resetPod).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("shows all four framed print variants on the Wall tab and selects the exact variant", async () => {
    const { fixture, settle, bridge, selectTool } = await setup();
    bridge.setTab("wall");
    await settle();

    const el: HTMLElement = fixture.nativeElement;
    const framedButtons = Array.from(
      el.querySelectorAll('button[data-object="framed_print"]')
    ) as HTMLButtonElement[];
    expect(framedButtons.map((b) => b.getAttribute("data-variant"))).toEqual([
      "blueprint",
      "botanical",
      "arches",
      "still",
    ]);

    const botanical = framedButtons[1];
    botanical.click();
    await settle();
    expect(selectTool).toHaveBeenCalledWith({
      kind: "wall",
      object: "framed_print",
      variant: "botanical",
      accent: undefined,
      facing: undefined,
      support: undefined,
    });
    expect(botanical.classList.contains("active")).toBe(true);
    expect(framedButtons[0].classList.contains("active")).toBe(false);
    expect(framedButtons[2].classList.contains("active")).toBe(false);

    bridge.hasNorthDoor.set(true);
    await settle();
    expect(el.querySelector('button[data-object="whiteboard"]')).toBeNull();
  });

  it("expands variant/accent cards and compact plant composers across Desk, Style, and Furniture tabs", async () => {
    const { fixture, settle, bridge, selectTool } = await setup();
    const el: HTMLElement = fixture.nativeElement;

    bridge.setTab("desk");
    await settle();
    expect(el.querySelectorAll('button[data-object="mug"]').length).toBe(5);
    expect(el.querySelectorAll('button[data-object="flower_vase"]').length).toBe(3);

    // Search filters desk items cleanly.
    const search = el.querySelector(
      'input[aria-label="Filter decoration items"]'
    ) as HTMLInputElement;
    search.value = "mug";
    search.dispatchEvent(new Event("input"));
    await settle();
    expect(el.querySelectorAll('button[data-object="mug"]').length).toBe(5);
    expect(el.querySelectorAll('button[data-object="flower_vase"]').length).toBe(0);
    (el.querySelector('button[aria-label="Clear filter"]') as HTMLButtonElement).click();
    await settle();
    expect(el.querySelectorAll('button[data-object="flower_vase"]').length).toBe(3);

    bridge.setTab("style");
    await settle();
    expect(el.querySelectorAll('button[aria-label^="Pod chair accent — "]').length).toBe(15);
    expect(el.querySelectorAll('button[aria-label^="Base plant style — "]').length).toBe(18);
    expect(el.querySelectorAll('button[aria-label^="Base plant pot — "]').length).toBe(4);

    bridge.setTab("furniture");
    await settle();
    expect(el.querySelectorAll('button[aria-label^="Seating style — "]').length).toBe(15);
    expect(el.querySelectorAll('button[data-object="armchair"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="beanbag"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="round_table"]').length).toBe(1);
    expect(el.querySelectorAll('button[data-object="bookshelf"]').length).toBe(4);
    expect(el.querySelectorAll('button[aria-label^="Small plant style — "]').length).toBe(18);
    expect(el.querySelectorAll('button[aria-label^="Small plant pot — "]').length).toBe(4);

    (el.querySelector('button[aria-label="Seating style — Crimson"]') as HTMLButtonElement).click();
    await settle();
    (el.querySelector('button[data-object="beanbag"]') as HTMLButtonElement).click();
    expect(selectTool).toHaveBeenLastCalledWith({
      kind: "ground",
      object: "beanbag",
      variant: undefined,
      accent: "crimson",
      facing: "south",
      support: undefined,
    });

    (
      el.querySelector('button[aria-label="Small plant style — Fern"]') as HTMLButtonElement
    ).click();
    expect(selectTool).toHaveBeenLastCalledWith({
      kind: "ground",
      object: "plant_small",
      variant: "fern:clay",
    });
  });

  it("shows the placement banner with pre-rotate and cancel actions", async () => {
    const { fixture, settle, bridge, rotateActiveTool, selectTool } = await setup();
    bridge.selectTool({
      kind: "ground",
      object: "armchair",
      accent: "coral",
      facing: "south",
    });
    await settle();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector(".pod-decor-placing-title")?.textContent).toContain("Armchair · Coral");
    const rotateBtn = el.querySelector(
      'button[aria-label="Rotate item before placing"]'
    ) as HTMLButtonElement;
    expect(rotateBtn.textContent).toContain("South");
    rotateBtn.click();
    expect(rotateActiveTool).toHaveBeenCalledTimes(1);
    (el.querySelector('button[aria-label="Cancel placing item"]') as HTMLButtonElement).click();
    expect(selectTool).toHaveBeenLastCalledWith(null);
  });

  it("drags the panel by its header, ignores header buttons, and recenters on double-click", async () => {
    const { fixture, settle } = await setup();
    const el: HTMLElement = fixture.nativeElement;
    const panel = el.querySelector("#podDecorPanel") as HTMLElement;
    const head = el.querySelector(".pod-decor-head") as HTMLElement;
    const resetBtn = el.querySelector(
      'button[aria-label="Reset pod to default"]'
    ) as HTMLButtonElement;

    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      left: 280,
      top: 400,
      width: 600,
      height: 240,
      right: 880,
      bottom: 640,
      x: 280,
      y: 400,
      toJSON: () => ({}),
    });

    // Pointer down on a header button must not start a drag.
    resetBtn.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 1,
        button: 0,
        clientX: 700,
        clientY: 420,
        bubbles: true,
      })
    );
    head.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 100, bubbles: true })
    );
    await settle();
    expect(panel.classList.contains("is-dragged")).toBe(false);

    // Dragging the header moves the panel and clamps within viewport.
    head.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 2,
        button: 0,
        clientX: 320,
        clientY: 420,
        bubbles: true,
      })
    );
    head.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 2, clientX: 120, clientY: 80, bubbles: true })
    );
    await settle();
    expect(panel.classList.contains("is-dragged")).toBe(true);
    expect(panel.classList.contains("is-dragging")).toBe(true);
    expect(panel.style.left).toBe("80px");
    expect(panel.style.top).toBe("60px");

    head.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 2, clientX: 120, clientY: 80, bubbles: true })
    );
    await settle();
    expect(panel.classList.contains("is-dragging")).toBe(false);

    // Double-clicking the header snaps back to default position.
    head.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await settle();
    expect(panel.classList.contains("is-dragged")).toBe(false);
    expect(panel.style.left).toBe("");
    expect(panel.style.top).toBe("");
  });

  it("formats variant labels and degrades safely when images are absent", () => {
    expect(formatVariantLabel("fig:clay")).toBe("Fig · Clay");
    expect(formatVariantLabel("all_hands")).toBe("All hands");
    expect(wallThumb("framed_print", "botanical", null)).toBeNull();
  });

  it("edits a selected placed armchair (color, rotate, remove)", async () => {
    const { fixture, settle, bridge, updateSelected, rotateSelected, deleteSelected } =
      await setup();
    bridge.doc.set({
      ...emptyPodDecorDoc(),
      ground: [{ id: "g1", object: "armchair", accent: "coral", facing: "east", x: 32, y: 100 }],
    });
    bridge.selection.set({ kind: "ground", id: "g1" });
    await settle();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelector(".pod-decor-inspector-title")?.textContent?.trim()).toBe("Armchair");
    const amberBtn = el.querySelector(
      'button[aria-label="Armchair color — Amber"]'
    ) as HTMLButtonElement;
    expect(amberBtn).not.toBeNull();
    amberBtn.click();
    expect(updateSelected).toHaveBeenCalledWith({ accent: "amber" });

    const rotateBtn = el.querySelector(
      'button[aria-label="Rotate selected item"]'
    ) as HTMLButtonElement;
    expect(rotateBtn.textContent).toContain("East");
    rotateBtn.click();
    expect(rotateSelected).toHaveBeenCalledTimes(1);

    const removeBtn = el.querySelector(
      'button[aria-label="Remove selected item"]'
    ) as HTMLButtonElement;
    removeBtn.click();
    expect(deleteSelected).toHaveBeenCalledTimes(1);
  });

  it("edits pre-existing base chair, base plant, base wall art, and base desk prop", async () => {
    const { fixture, settle, bridge, updateSelected } = await setup();
    bridge.baseProps.set({
      chair: { id: "pod6_chair", object: "chair", label: "Pod chair", facing: "north" },
      plant: { id: "pod6_plant", object: "plant_small", label: "Pod plant", variant: "fern:clay" },
      wallArt: { id: "pod6_wall_pinboard", object: "pinboard", label: "Pinboard", variant: "mood" },
      tabletop: [
        { id: "pod6_desk_mug", object: "mug", label: "Mug", variant: "sage", facing: "south" },
      ],
    });

    const el: HTMLElement = fixture.nativeElement;

    // Pre-existing chair: color editable, fixed position (no rotate/move/remove).
    bridge.selection.set({ kind: "baseChair", id: "pod6_chair" });
    await settle();
    expect(el.querySelector('button[aria-label="Rotate selected item"]')).toBeNull();
    expect(el.querySelector('button[aria-label="Nudge left"]')).toBeNull();
    (el.querySelector('button[aria-label="Chair color — Coral"]') as HTMLButtonElement).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ accent: "coral" });

    // Pre-existing plant: 18 plant species + 4 pot glazes + Hide.
    bridge.selection.set({ kind: "basePlant", id: "pod6_plant" });
    await settle();
    expect(el.querySelectorAll('button[aria-label^="Plant style — "]').length).toBe(18);
    expect(el.querySelectorAll('button[aria-label^="Pot color — "]').length).toBe(4);
    expect(el.querySelector('button[aria-label="Hide selected item"]')).not.toBeNull();
    (el.querySelector('button[aria-label="Pot color — Denim"]') as HTMLButtonElement).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: "fern:denim" });

    // Pre-existing wall art: style variants + Hide; clicking active chip is a no-op.
    bridge.selection.set({ kind: "baseWallArt", id: "pod6_wall_pinboard" });
    await settle();
    updateSelected.mockClear();
    (el.querySelector('button[aria-label="Pinboard — Mood"]') as HTMLButtonElement).click();
    expect(updateSelected).not.toHaveBeenCalled();
    (el.querySelector('button[aria-label="Pinboard — Notes"]') as HTMLButtonElement).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: "notes" });

    // Pre-existing desk mug: 5 mug styles + Hide.
    bridge.selection.set({ kind: "baseTabletop", id: "pod6_desk_mug" });
    await settle();
    expect(el.querySelectorAll('button[aria-label^="Mug — "]').length).toBe(5);
    (el.querySelector('button[aria-label="Mug — Amber"]') as HTMLButtonElement).click();
    expect(updateSelected).toHaveBeenLastCalledWith({ variant: "amber" });
  });

  it("routes carpet and rug inspector controls through semantic bridge commands", async () => {
    const { fixture, settle, bridge, setFloorTheme, toggleRug, setRugPattern, setRugTheme } =
      await setup();
    const el: HTMLElement = fixture.nativeElement;

    (el.querySelector('button[aria-label="Carpet theme — Sage"]') as HTMLButtonElement).click();
    expect(setFloorTheme).toHaveBeenCalledWith("sage");

    (el.querySelector('button[aria-label="Area rug — Border"]') as HTMLButtonElement).click();
    expect(toggleRug).toHaveBeenCalledWith("border");

    bridge.doc.set({
      ...emptyPodDecorDoc(),
      rug: { pattern: "border", theme: "coral", x: 24, y: 68, w: 80, h: 52 },
    });
    bridge.selection.set({ kind: "rug", id: "rug" });
    await settle();

    (el.querySelector('button[aria-label="Rug pattern — Weave"]') as HTMLButtonElement).click();
    expect(setRugPattern).toHaveBeenCalledWith("weave");

    (
      el.querySelector(
        '.pod-decor-inspector button[aria-label="Rug color — Sage"]'
      ) as HTMLButtonElement
    ).click();
    expect(setRugTheme).toHaveBeenCalledWith("sage");
  });
});
