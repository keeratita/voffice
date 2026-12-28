import { InjectionToken, signal } from "@angular/core";
import type { CharacterLook } from "../map/character/catalog";
import type { CharacterCompositor } from "../map/stack/characterCompositor";
import type { CustomizerMode, CustomizerTab } from "./customizer/customizer-model";

export interface CustomizerHandlers {
  /** Persist a validated look (HUD state/scene/WS + saved notice). */
  saveLook(look: CharacterLook): void;
  /** Surface the legacy invalid-look notice without closing the dialog. */
  invalidLook(): void;
  /** Reflect dialog open/close on the self-card trigger + restore focus. */
  expanded(expanded: boolean): void;
}

/**
 * Bridge between the Angular customizer dialog and the runtime controller.
 * Angular owns the modal DOM, catalog option
 * cards, preview/thumbnail painting, focus trap, tabs and keyboard flow; the
 * HUD supplies the compositor/current style and persists validated looks.
 */
export class CustomizerBridge {
  readonly visible = signal(false);
  readonly closing = signal(false);
  /** Incremented on every open request so reopening mid-close restarts. */
  readonly openNonce = signal(0);
  readonly mode = signal<CustomizerMode>("walk");
  readonly activeTab = signal<CustomizerTab>("preset");
  readonly baseStyle = signal("");
  readonly compositor = signal<CharacterCompositor | null>(null);

  private handlers: Partial<CustomizerHandlers> = {};

  register(handlers: Partial<CustomizerHandlers>): void {
    this.handlers = handlers;
  }

  setCompositor(compositor: CharacterCompositor | null): void {
    this.compositor.set(compositor);
  }

  show(style: string): void {
    this.baseStyle.set(style);
    this.closing.set(false);
    this.mode.set("walk");
    this.activeTab.set("preset");
    this.visible.set(true);
    this.openNonce.update((n) => n + 1);
    this.handlers.expanded?.(true);
  }

  startClosing(): void {
    if (!this.visible() || this.closing()) return;
    this.closing.set(true);
    this.handlers.expanded?.(false);
  }

  hide(): void {
    this.closing.set(false);
    this.visible.set(false);
  }

  setMode(mode: CustomizerMode): void {
    this.mode.set(mode);
  }

  selectTab(tab: CustomizerTab): void {
    this.activeTab.set(tab);
  }

  requestSave(look: CharacterLook): void {
    this.handlers.saveLook?.(look);
  }

  requestInvalidLook(): void {
    this.handlers.invalidLook?.();
  }

  resetSession(): void {
    this.closing.set(false);
    this.visible.set(false);
    this.mode.set("walk");
    this.activeTab.set("preset");
  }
}

export const customizerBridge = new CustomizerBridge();

export const CUSTOMIZER_BRIDGE = new InjectionToken<CustomizerBridge>("VOFFICE_CUSTOMIZER_BRIDGE", {
  providedIn: "root",
  factory: () => customizerBridge,
});
