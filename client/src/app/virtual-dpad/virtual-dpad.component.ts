import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { isTyping } from "../../dom";
import { OVERLAY_BRIDGE } from "../overlay-bridge";
import { DPAD_BLOCKING_OVERLAY_SELECTOR } from "../ui-layers";
import { stickIntent, stickPoint } from "./virtual-stick";

export const VIRTUAL_DPAD_PREF_KEY = "voffice.virtual-dpad.v1";
const DEADZONE_MARGIN_CHECK_MS = 150;
/** Overlays/drawers that own the screen; the pad hides under them or typing. */
const BLOCKING_SELECTORS = DPAD_BLOCKING_OVERLAY_SELECTOR;

function readDpadPref(): boolean {
  try {
    return localStorage.getItem(VIRTUAL_DPAD_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDpadPref(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(VIRTUAL_DPAD_PREF_KEY, "1");
    else localStorage.removeItem(VIRTUAL_DPAD_PREF_KEY);
  } catch {
    // private/blocked storage keeps the in-memory toggle only
  }
}

/**
 * opt-in floating analog thumbstick for `pointer: coarse` devices.
 * Pointer-id isolated with `touch-action:none`; resets input on release,
 * cancel, disable, blur, or when the office is covered by typing/Focus/modals.
 */
@Component({
  selector: "app-virtual-dpad",
  templateUrl: "./virtual-dpad.component.html",
  styleUrl: "./virtual-dpad.component.css",
})
export class VirtualDpadComponent {
  readonly bridge = inject(OVERLAY_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pad = viewChild<ElementRef<HTMLDivElement>>("pad");

  readonly coarse = signal(false);
  readonly enabled = signal(false);
  readonly blocked = signal(false);
  readonly dragging = signal(false);
  readonly run = signal(false);
  readonly knobX = signal(0);
  readonly knobY = signal(0);
  readonly knobTransform = computed(
    () => `translate(${this.knobX().toFixed(1)}px, ${this.knobY().toFixed(1)}px)`
  );

  private activePointer: number | null = null;
  private readonly onWindowBlur = (): void => this.endStick();
  private readonly onFocusChange = (): void => this.refreshBlocked();
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mql = window.matchMedia("(pointer: coarse)");
      this.coarse.set(mql.matches);
      this.enabled.set(mql.matches && readDpadPref());
      const onChange = (event: MediaQueryListEvent): void => {
        this.coarse.set(event.matches);
        if (!event.matches) {
          this.enabled.set(false);
          this.endStick();
        } else {
          this.enabled.set(readDpadPref());
        }
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onChange);
        this.destroyRef.onDestroy(() => mql.removeEventListener("change", onChange));
      }
    }
    if (typeof window !== "undefined") {
      window.addEventListener("blur", this.onWindowBlur);
      document.addEventListener("focusin", this.onFocusChange);
      document.addEventListener("focusout", this.onFocusChange);
    }
    // Poll overlays only on coarse-pointer devices while the office is open;
    // desktop and hidden offices run without a background interval.
    effect((onCleanup) => {
      const active = this.coarse() && this.bridge.officeVisible();
      if (!active) {
        if (this.blocked()) this.blocked.set(false);
        this.pollTimer = null;
        return;
      }
      this.refreshBlocked();
      this.pollTimer = setInterval(() => this.refreshBlocked(), DEADZONE_MARGIN_CHECK_MS);
      const timer = this.pollTimer;
      onCleanup(() => {
        clearInterval(timer);
        if (this.pollTimer === timer) this.pollTimer = null;
      });
    });
    this.refreshBlocked();
    this.destroyRef.onDestroy(() => {
      window.removeEventListener("blur", this.onWindowBlur);
      document.removeEventListener("focusin", this.onFocusChange);
      document.removeEventListener("focusout", this.onFocusChange);
      if (this.pollTimer !== null) clearInterval(this.pollTimer);
      this.pollTimer = null;
      this.endStick();
    });
  }

  toggle(): void {
    this.enabled.update((on) => !on);
    writeDpadPref(this.enabled());
    if (!this.enabled()) this.endStick();
    this.refreshBlocked();
  }

  refreshBlocked(): void {
    if (typeof document === "undefined") return;
    const covered =
      !this.bridge.officeVisible() ||
      isTyping() ||
      document.body.classList.contains("is-stage-focus") ||
      !!document.querySelector(BLOCKING_SELECTORS);
    if (covered !== this.blocked()) {
      this.blocked.set(covered);
      if (covered) this.endStick();
    }
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || this.blocked() || this.activePointer !== null) return;
    const pad = this.pad()?.nativeElement;
    if (!pad) return;
    event.preventDefault();
    event.stopPropagation();
    this.activePointer = event.pointerId;
    this.dragging.set(true);
    try {
      pad.setPointerCapture(event.pointerId);
    } catch {
      // synthetic/unsupported pointer capture still works through bubbling
    }
    this.updateFromPointer(event);
  }

  onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== this.activePointer) return;
    event.preventDefault();
    event.stopPropagation();
    this.updateFromPointer(event);
  }

  onPointerUp(event: PointerEvent): void {
    if (event.pointerId !== this.activePointer) return;
    event.preventDefault();
    this.endStick();
  }

  onPointerCancel(event: PointerEvent): void {
    if (event.pointerId !== this.activePointer) return;
    this.endStick();
  }

  onLostPointerCapture(event: PointerEvent): void {
    if (event.pointerId === this.activePointer) this.endStick();
  }

  private updateFromPointer(event: PointerEvent): void {
    const pad = this.pad()?.nativeElement;
    if (!pad) return;
    const rect = pad.getBoundingClientRect();
    if (rect.width <= 0) return;
    const radius = rect.width / 2;
    const travel = Math.max(24, radius - 20);
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const point = stickPoint(event.clientX - centerX, event.clientY - centerY, travel);
    const intent = stickIntent(point);
    this.knobX.set(point.x * travel);
    this.knobY.set(point.y * travel);
    this.run.set(intent.run);
    this.bridge.requestVirtualMove(intent.dx, intent.dy, intent.run);
  }

  private endStick(): void {
    this.activePointer = null;
    this.dragging.set(false);
    this.run.set(false);
    this.knobX.set(0);
    this.knobY.set(0);
    this.bridge.requestVirtualMove(0, 0, false);
  }
}
