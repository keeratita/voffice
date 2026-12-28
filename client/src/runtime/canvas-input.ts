// Native DOM keyboard, pointer, wheel, pinch and resize controller replacing
// Keyboard/pointer/wheel input host. Never calls preventDefault on movement or zoom
// keys so typing w/a/s/d/+/- into DOM inputs stays unblocked (`isTyping`).

import { isTyping } from "../dom";

export type MovementKey = "W" | "A" | "S" | "D" | "UP" | "LEFT" | "DOWN" | "RIGHT" | "SHIFT";

export interface CanvasPointerEvent {
  x: number;
  y: number;
  button: number;
  isDown: boolean;
  pointerId: number;
  clientX: number;
  clientY: number;
  event: PointerEvent | WheelEvent;
}

export interface CanvasInputCallbacks {
  getCanvasSize(): { width: number; height: number };
  onZoomKey(dir: 1 | -1): void;
  onPointerDown(p: CanvasPointerEvent): void;
  onPointerMove(p: CanvasPointerEvent): void;
  onPointerUp(p: CanvasPointerEvent): void;
  onPointerCancel(): void;
  onPointerLeave(): void;
  onWheel(p: CanvasPointerEvent, deltaY: number): void;
  onTouchStart(e: TouchEvent): void;
  onTouchMove(e: TouchEvent): void;
  onTouchEnd(e: TouchEvent): void;
  onResize(newWidth: number, newHeight: number): void;
}

function mapCodeToKey(e: KeyboardEvent): MovementKey | null {
  switch (e.code) {
    case "KeyW":
      return "W";
    case "KeyA":
      return "A";
    case "KeyS":
      return "S";
    case "KeyD":
      return "D";
    case "ArrowUp":
      return "UP";
    case "ArrowLeft":
      return "LEFT";
    case "ArrowDown":
      return "DOWN";
    case "ArrowRight":
      return "RIGHT";
    case "ShiftLeft":
    case "ShiftRight":
      return "SHIFT";
    default:
      break;
  }
  switch (e.key) {
    case "w":
    case "W":
      return "W";
    case "a":
    case "A":
      return "A";
    case "s":
    case "S":
      return "S";
    case "d":
    case "D":
      return "D";
    case "ArrowUp":
      return "UP";
    case "ArrowLeft":
      return "LEFT";
    case "ArrowDown":
      return "DOWN";
    case "ArrowRight":
      return "RIGHT";
    case "Shift":
      return "SHIFT";
    default:
      return null;
  }
}

export class CanvasInput {
  private readonly pressed = new Set<MovementKey>();
  private readonly callbacks: CanvasInputCallbacks;
  private readonly canvas: HTMLCanvasElement;
  private readonly host: HTMLElement;
  private pointerDown = false;
  private capturedPointerId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private destroyed = false;

  private readonly pointerScratch: CanvasPointerEvent;

  constructor(host: HTMLElement, canvas: HTMLCanvasElement, callbacks: CanvasInputCallbacks) {
    this.host = host;
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.pointerScratch = {
      x: 0,
      y: 0,
      button: 0,
      isDown: false,
      pointerId: 0,
      clientX: 0,
      clientY: 0,
      event: undefined as unknown as PointerEvent,
    };
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("blur", this.handleBlur);
    document.addEventListener("visibilitychange", this.handleVisibility);
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerUp);
    canvas.addEventListener("pointercancel", this.handlePointerCancel);
    canvas.addEventListener("pointerleave", this.handlePointerLeave);
    canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    canvas.addEventListener("touchstart", this.handleTouchStart, { passive: false });
    canvas.addEventListener("touchmove", this.handleTouchMove, { passive: false });
    canvas.addEventListener("touchend", this.handleTouchEnd, { passive: false });
    canvas.addEventListener("touchcancel", this.handleTouchEnd, { passive: false });
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const w = Math.max(1, Math.round(entry.contentRect.width));
        const h = Math.max(1, Math.round(entry.contentRect.height));
        this.callbacks.onResize(w, h);
      });
      this.resizeObserver.observe(host);
    } else {
      window.addEventListener("resize", this.handleWindowResize);
    }
  }

  isDown(key: MovementKey): boolean {
    return this.pressed.has(key);
  }

  capturePointer(pointerId: number): void {
    if (typeof this.canvas.setPointerCapture !== "function") return;
    try {
      this.canvas.setPointerCapture(pointerId);
      this.capturedPointerId = pointerId;
    } catch {
      // Synthetic/already-released pointer events may reject capture.
    }
  }

  releasePointer(): void {
    if (this.capturedPointerId === null) return;
    const id = this.capturedPointerId;
    this.capturedPointerId = null;
    if (typeof this.canvas.releasePointerCapture !== "function") return;
    try {
      this.canvas.releasePointerCapture(id);
    } catch {
      // Ignore already-released pointer.
    }
  }

  private fillPointer(e: PointerEvent | WheelEvent, isDown: boolean, button: number): CanvasPointerEvent {
    const rect = this.canvas.getBoundingClientRect();
    const { width, height } = this.callbacks.getCanvasSize();
    const rw = rect.width > 0 ? rect.width : width;
    const rh = rect.height > 0 ? rect.height : height;
    const out = this.pointerScratch;
    out.x = (e.clientX - rect.left) * (width / rw);
    out.y = (e.clientY - rect.top) * (height / rh);
    out.button = button;
    out.isDown = isDown;
    out.pointerId = e instanceof PointerEvent ? e.pointerId : 0;
    out.clientX = e.clientX;
    out.clientY = e.clientY;
    out.event = e;
    return out;
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const mapped = mapCodeToKey(e);
    if (mapped) this.pressed.add(mapped);
    if (isTyping() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
      this.callbacks.onZoomKey(1);
    } else if (e.key === "-" || e.code === "NumpadSubtract") {
      this.callbacks.onZoomKey(-1);
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    const mapped = mapCodeToKey(e);
    if (mapped) this.pressed.delete(mapped);
  };

  private readonly handleBlur = (): void => {
    this.pressed.clear();
  };

  private readonly handleVisibility = (): void => {
    if (document.hidden) this.pressed.clear();
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.pointerDown = true;
    this.callbacks.onPointerDown(this.fillPointer(e, true, e.button));
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    this.callbacks.onPointerMove(this.fillPointer(e, this.pointerDown, e.button));
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    this.pointerDown = false;
    this.releasePointer();
    this.callbacks.onPointerUp(this.fillPointer(e, false, e.button));
  };

  private readonly handlePointerCancel = (): void => {
    this.pointerDown = false;
    this.releasePointer();
    this.callbacks.onPointerCancel();
  };

  private readonly handlePointerLeave = (): void => {
    this.callbacks.onPointerLeave();
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (!isTyping()) e.preventDefault();
    this.callbacks.onWheel(this.fillPointer(e, this.pointerDown, 0), e.deltaY);
  };

  private readonly handleTouchStart = (e: TouchEvent): void => {
    this.callbacks.onTouchStart(e);
  };

  private readonly handleTouchMove = (e: TouchEvent): void => {
    this.callbacks.onTouchMove(e);
  };

  private readonly handleTouchEnd = (e: TouchEvent): void => {
    this.callbacks.onTouchEnd(e);
  };

  private readonly handleWindowResize = (): void => {
    const rect = this.host.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight));
    this.callbacks.onResize(w, h);
  };

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.releasePointer();
    this.pressed.clear();
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("blur", this.handleBlur);
    document.removeEventListener("visibilitychange", this.handleVisibility);
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    this.canvas.removeEventListener("pointercancel", this.handlePointerCancel);
    this.canvas.removeEventListener("pointerleave", this.handlePointerLeave);
    this.canvas.removeEventListener("wheel", this.handleWheel);
    this.canvas.removeEventListener("touchstart", this.handleTouchStart);
    this.canvas.removeEventListener("touchmove", this.handleTouchMove);
    this.canvas.removeEventListener("touchend", this.handleTouchEnd);
    this.canvas.removeEventListener("touchcancel", this.handleTouchEnd);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    } else {
      window.removeEventListener("resize", this.handleWindowResize);
    }
  }
}
