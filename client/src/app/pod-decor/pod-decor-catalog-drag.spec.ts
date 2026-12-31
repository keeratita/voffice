import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogCard } from "./pod-decor-catalog";
import {
  CATALOG_DRAG_THRESHOLD_PX,
  CATALOG_TOUCH_CANCEL_PX,
  CATALOG_TOUCH_HOLD_MS,
  CatalogDragController,
  type CatalogDragCallbacks,
  type CatalogDragVisualState,
} from "./pod-decor-catalog-drag";

const SAMPLE_CARD: CatalogCard = {
  object: "beanbag",
  label: "Beanbag",
  ariaLabel: "Beanbag",
  tab: "floor",
  kind: "ground",
  theme: "everyday",
  allowsFacing: false,
  supportsTabletop: false,
  isPlant: false,
  thumb: null,
};

function pointerEvent(
  type: string,
  init: Partial<{
    pointerId: number;
    pointerType: string;
    button: number;
    clientX: number;
    clientY: number;
  }> = {}
): PointerEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: init.pointerId ?? 1 },
    pointerType: { value: init.pointerType ?? "mouse" },
    button: { value: init.button ?? 0 },
    clientX: { value: init.clientX ?? 0 },
    clientY: { value: init.clientY ?? 0 },
  });
  return ev;
}

describe("CatalogDragController", () => {
  let visuals: Array<CatalogDragVisualState | null>;
  let onStart: ReturnType<typeof vi.fn<CatalogDragCallbacks["onStart"]>>;
  let onUpdate: ReturnType<typeof vi.fn<CatalogDragCallbacks["onUpdate"]>>;
  let onEnd: ReturnType<typeof vi.fn<CatalogDragCallbacks["onEnd"]>>;
  let onCancel: ReturnType<typeof vi.fn<CatalogDragCallbacks["onCancel"]>>;
  let overWorld: boolean;
  let ctrl: CatalogDragController;

  beforeEach(() => {
    visuals = [];
    overWorld = true;
    onStart = vi.fn<CatalogDragCallbacks["onStart"]>(() => true);
    onUpdate = vi.fn<CatalogDragCallbacks["onUpdate"]>();
    onEnd = vi.fn<CatalogDragCallbacks["onEnd"]>();
    onCancel = vi.fn<CatalogDragCallbacks["onCancel"]>();
    ctrl = new CatalogDragController({
      isOpen: () => true,
      isBlocked: () => false,
      isOverWorld: () => overWorld,
      onStart,
      onUpdate,
      onEnd,
      onCancel,
      onVisualChange: (state) => visuals.push(state),
    });
  });

  afterEach(() => {
    ctrl.destroy();
    vi.useRealTimers();
  });

  it("activates mouse drag past threshold, updates world hover, and suppresses trailing click", () => {
    ctrl.onPointerDown(
      SAMPLE_CARD,
      "ground:beanbag",
      pointerEvent("pointerdown", { clientX: 100, clientY: 100 })
    );
    window.dispatchEvent(
      pointerEvent("pointermove", { clientX: 100 + CATALOG_DRAG_THRESHOLD_PX - 1, clientY: 100 })
    );
    expect(onStart).not.toHaveBeenCalled();

    window.dispatchEvent(
      pointerEvent("pointermove", { clientX: 100 + CATALOG_DRAG_THRESHOLD_PX, clientY: 100 })
    );
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(ctrl.isActive()).toBe(true);
    expect(visuals.at(-1)?.overWorld).toBe(true);

    overWorld = false;
    window.dispatchEvent(pointerEvent("pointermove", { clientX: 400, clientY: 120 }));
    expect(onUpdate).toHaveBeenCalledWith(false, 400, 120);
    expect(visuals.at(-1)?.overWorld).toBe(false);

    window.dispatchEvent(pointerEvent("pointerup", { clientX: 400, clientY: 120 }));
    expect(onEnd).toHaveBeenCalledWith(false, 400, 120);
    expect(ctrl.isActive()).toBe(false);
    expect(ctrl.consumeSuppressedClick()).toBe(true);
    expect(ctrl.consumeSuppressedClick()).toBe(false);
  });

  it("cancels touch hold when finger scrolls past threshold and activates after hold delay", () => {
    vi.useFakeTimers();
    ctrl.onPointerDown(
      SAMPLE_CARD,
      "ground:beanbag",
      pointerEvent("pointerdown", { pointerType: "touch", clientX: 50, clientY: 50 })
    );
    window.dispatchEvent(
      pointerEvent("pointermove", {
        pointerType: "touch",
        clientX: 50,
        clientY: 50 + CATALOG_TOUCH_CANCEL_PX,
      })
    );
    vi.advanceTimersByTime(CATALOG_TOUCH_HOLD_MS);
    expect(onStart).not.toHaveBeenCalled();

    ctrl.onPointerDown(
      SAMPLE_CARD,
      "ground:beanbag",
      pointerEvent("pointerdown", { pointerType: "touch", clientX: 50, clientY: 50 })
    );
    vi.advanceTimersByTime(CATALOG_TOUCH_HOLD_MS);
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(ctrl.isActive()).toBe(true);
  });

  it("cancels cleanly on window blur and suppresses trailing click", () => {
    ctrl.onPointerDown(
      SAMPLE_CARD,
      "ground:beanbag",
      pointerEvent("pointerdown", { clientX: 10, clientY: 10 })
    );
    window.dispatchEvent(pointerEvent("pointermove", { clientX: 40, clientY: 10 }));
    expect(ctrl.isActive()).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(ctrl.isActive()).toBe(false);
    expect(ctrl.consumeSuppressedClick()).toBe(true);
  });
});
