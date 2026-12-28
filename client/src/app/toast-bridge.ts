import { InjectionToken, signal } from "@angular/core";
import { PALETTE } from "../colors";

export interface ToastItem {
  id: number;
  text: string;
  color: string;
  /** Exit transition stage before removal. */
  out: boolean;
}

export interface ToastTimings {
  holdMs?: number;
  exitMs?: number;
}

const DEFAULT_HOLD_MS = 2700;
const DEFAULT_EXIT_MS = 320;

/**
 * Angular-owned toast queue: HUD/features post notices here; the
 * standalone ToastsComponent renders `#toasts >.toast >.stamp + span` with
 * the legacy 2700ms hold + 320ms fade-out lifecycle. Kept outside the office
 * DOM with an office-visible gate so lobby/sign-out behavior stays equivalent.
 */
export class ToastBridge {
  readonly officeVisible = signal(false);
  readonly toasts = signal<ToastItem[]>([]);

  private readonly holdMs: number;
  private readonly exitMs: number;
  private nextId = 1;
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  constructor(timings: ToastTimings = {}) {
    this.holdMs = timings.holdMs ?? DEFAULT_HOLD_MS;
    this.exitMs = timings.exitMs ?? DEFAULT_EXIT_MS;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  show(text: string, hue?: string): void {
    const id = this.nextId++;
    const item: ToastItem = {
      id,
      text,
      color: hue || PALETTE.brass,
      out: false,
    };
    this.toasts.update((list) => [...list, item]);
    const hold = setTimeout(() => {
      this.markOut(id);
    }, this.holdMs);
    this.timers.set(id, hold);
  }

  /** Show a notice unless an identical one is already visible or exiting. */
  showIfAbsent(text: string, hue?: string): boolean {
    if (this.toasts().some((toast) => toast.text === text)) return false;
    this.show(text, hue);
    return true;
  }

  private markOut(id: number): void {
    this.toasts.update((list) =>
      list.map((toast) => (toast.id === id ? { ...toast, out: true } : toast))
    );
    const exit = setTimeout(() => {
      this.toasts.update((list) => list.filter((toast) => toast.id !== id));
      this.timers.delete(id);
    }, this.exitMs);
    this.timers.set(id, exit);
  }

  /** Clear queue + timers (boot / test isolation), preserving the default hidden gate. */
  resetSession(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.toasts.set([]);
    this.officeVisible.set(false);
  }
}

export const toastBridge = new ToastBridge();

export const TOAST_BRIDGE = new InjectionToken<ToastBridge>("VOFFICE_TOAST_BRIDGE", {
  providedIn: "root",
  factory: () => toastBridge,
});
