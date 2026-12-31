import { InjectionToken, signal } from "@angular/core";
import { SHELL_ERRORS } from "./shell-messages";

export interface BootFallbackHandlers {
  retry(): void;
}

/**
 * Bridge for the critical-boot failure fallback dialog. The boot
 * critical-asset catch path publishes detail/stage/retry; the Angular
 * BootFallbackComponent owns the alertdialog DOM, aria state and retry focus.
 */
export class BootFallbackBridge {
  readonly visible = signal(false);
  readonly message = signal<string>(SHELL_ERRORS.bootAssetFailed);
  readonly reason = signal("");

  private handlers: Partial<BootFallbackHandlers> = {};

  register(handlers: Partial<BootFallbackHandlers>): void {
    this.handlers = handlers;
  }

  show(detail: string, reason: string, retry: () => void): void {
    this.message.set(detail);
    this.reason.set(reason);
    this.handlers = { retry };
    this.visible.set(true);
  }

  requestRetry(): void {
    this.handlers.retry?.();
  }

  /** Test/boot isolation; app reload tears down the page anyway. */
  hide(): void {
    this.visible.set(false);
  }
}

export const bootFallbackBridge = new BootFallbackBridge();

export const BOOT_FALLBACK_BRIDGE = new InjectionToken<BootFallbackBridge>(
  "VOFFICE_BOOT_FALLBACK_BRIDGE",
  {
    providedIn: "root",
    factory: () => bootFallbackBridge,
  }
);
