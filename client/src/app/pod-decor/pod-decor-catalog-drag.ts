// Pointer/touch hold-to-drag state machine for catalog cards in the Home pod
// decorator panel. Owns global drag listeners, mouse threshold vs touch hold
// detection, trailing-click suppression, and cleanup outside Angular view code.

import type { CatalogCard } from "./pod-decor-catalog";

export const CATALOG_DRAG_THRESHOLD_PX = 6;
export const CATALOG_TOUCH_HOLD_MS = 220;
export const CATALOG_TOUCH_CANCEL_PX = 8;
export const CATALOG_SUPPRESS_CLICK_MS = 300;

export interface CatalogDragVisualState {
  readonly card: CatalogCard;
  readonly cardKey: string;
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly overWorld: boolean;
}

interface CatalogDragSession {
  pointerId: number;
  pointerType: string;
  card: CatalogCard;
  cardKey: string;
  originEl: HTMLElement | null;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  overWorld: boolean;
  holdTimer: ReturnType<typeof setTimeout> | null;
}

export interface CatalogDragCallbacks {
  isOpen(): boolean;
  isBlocked(card: CatalogCard): boolean;
  isOverWorld(clientX: number, clientY: number): boolean;
  onStart(
    card: CatalogCard,
    originEl: HTMLElement | null,
    overWorld: boolean,
    clientX: number,
    clientY: number
  ): boolean;
  onUpdate(overWorld: boolean, clientX: number, clientY: number): void;
  onEnd(overWorld: boolean, clientX: number, clientY: number): void;
  onCancel(): void;
  onVisualChange(state: CatalogDragVisualState | null): void;
}

export class CatalogDragController {
  private session: CatalogDragSession | null = null;
  private suppressClickUntil = 0;

  private readonly onPointerMove = (event: PointerEvent): void => {
    const session = this.session;
    if (!session || event.pointerId !== session.pointerId) return;
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    if (!session.active) {
      const dist = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
      if (session.pointerType === "touch") {
        // Cancel touch hold once the finger moves beyond slop so vertical sheet scrolling wins.
        if (dist >= CATALOG_TOUCH_CANCEL_PX) this.clear(false);
        return;
      }
      if (dist < CATALOG_DRAG_THRESHOLD_PX) return;
      this.activate();
      return;
    }
    event.preventDefault();
    const overWorld = this.callbacks.isOverWorld(event.clientX, event.clientY);
    session.overWorld = overWorld;
    this.callbacks.onUpdate(overWorld, event.clientX, event.clientY);
    this.callbacks.onVisualChange({
      card: session.card,
      cardKey: session.cardKey,
      pointerType: session.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
      overWorld,
    });
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const session = this.session;
    if (!session || event.pointerId !== session.pointerId) return;
    const wasActive = session.active;
    const overWorld = wasActive ? this.callbacks.isOverWorld(event.clientX, event.clientY) : false;
    this.clear(false);
    if (!wasActive) return;
    this.suppressClickUntil = Date.now() + CATALOG_SUPPRESS_CLICK_MS;
    this.callbacks.onEnd(overWorld, event.clientX, event.clientY);
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    const session = this.session;
    if (!session || event.pointerId !== session.pointerId) return;
    this.clear(true);
  };

  // Release active drag listeners on blur because pointerup never fires off-window.
  private readonly onWindowBlur = (): void => {
    if (!this.session) return;
    this.clear(true);
  };

  private readonly onTouchMove = (event: TouchEvent): void => {
    if (!this.session?.active) return;
    event.preventDefault();
  };

  constructor(private readonly callbacks: CatalogDragCallbacks) {}

  isActive(): boolean {
    return !!this.session?.active;
  }

  onPointerDown(card: CatalogCard, key: string, event: PointerEvent): void {
    if (event.button > 0 || this.callbacks.isBlocked(card) || !this.callbacks.isOpen()) return;
    if (this.session) return;
    this.suppressClickUntil = 0;
    const pointerType = event.pointerType || "mouse";
    const session: CatalogDragSession = {
      pointerId: event.pointerId,
      pointerType,
      card,
      cardKey: key,
      originEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      overWorld: false,
      holdTimer: null,
    };
    this.session = session;
    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", this.onPointerMove);
      window.addEventListener("pointerup", this.onPointerUp);
      window.addEventListener("pointercancel", this.onPointerCancel);
      window.addEventListener("blur", this.onWindowBlur);
    }
    if (pointerType === "touch") {
      session.holdTimer = setTimeout(() => this.activate(), CATALOG_TOUCH_HOLD_MS);
    }
  }

  /** Consume the trailing synthetic click emitted immediately after a drag ends or cancels. */
  consumeSuppressedClick(): boolean {
    const suppressed = Date.now() < this.suppressClickUntil;
    this.suppressClickUntil = 0;
    return suppressed;
  }

  cancel(notify = true): void {
    this.clear(notify);
  }

  destroy(): void {
    this.clear(true);
  }

  private activate(): void {
    const session = this.session;
    if (!session || session.active) return;
    if (session.holdTimer !== null) {
      clearTimeout(session.holdTimer);
      session.holdTimer = null;
    }
    const overWorld = this.callbacks.isOverWorld(session.clientX, session.clientY);
    if (
      !this.callbacks.onStart(
        session.card,
        session.originEl,
        overWorld,
        session.clientX,
        session.clientY
      )
    ) {
      this.clear(false);
      return;
    }
    session.active = true;
    session.overWorld = overWorld;
    if (session.pointerType === "touch" && typeof window !== "undefined") {
      window.addEventListener("touchmove", this.onTouchMove, { passive: false });
    }
    this.callbacks.onVisualChange({
      card: session.card,
      cardKey: session.cardKey,
      pointerType: session.pointerType,
      clientX: session.clientX,
      clientY: session.clientY,
      overWorld,
    });
  }

  private clear(notifyCancel: boolean): void {
    const session = this.session;
    if (!session) return;
    const wasActive = session.active;
    if (session.holdTimer !== null) {
      clearTimeout(session.holdTimer);
      session.holdTimer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pointermove", this.onPointerMove);
      window.removeEventListener("pointerup", this.onPointerUp);
      window.removeEventListener("pointercancel", this.onPointerCancel);
      window.removeEventListener("blur", this.onWindowBlur);
      window.removeEventListener("touchmove", this.onTouchMove);
    }
    this.session = null;
    this.callbacks.onVisualChange(null);
    if (notifyCancel && wasActive) {
      // Suppress the synthetic click that can follow an Escape-cancelled drag.
      this.suppressClickUntil = Date.now() + CATALOG_SUPPRESS_CLICK_MS;
      this.callbacks.onCancel();
    }
  }
}
