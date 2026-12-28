import {
  afterNextRender,
  Component,
  type ElementRef,
  effect,
  Injector,
  inject,
  viewChild,
} from "@angular/core";
import { BOOT_FALLBACK_BRIDGE } from "../boot-fallback-bridge";

/**
 * Angular critical-boot failure fallback (clean full-screen alertdialog).
 * Owns the overlay/message/retry DOM and focuses Retry after it becomes
 * visible, preserving the original shell fallback contract.
 */
@Component({
  selector: "app-boot-fallback",
  templateUrl: "./boot-fallback.component.html",
})
export class BootFallbackComponent {
  readonly bridge = inject(BOOT_FALLBACK_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly retryButton = viewChild<ElementRef<HTMLButtonElement>>("retryButton");
  private wasVisible = false;

  constructor() {
    effect(() => {
      const visible = this.bridge.visible();
      if (visible && !this.wasVisible) {
        afterNextRender(
          () => {
            if (this.bridge.visible()) this.retryButton()?.nativeElement.focus();
          },
          { injector: this.injector }
        );
      }
      this.wasVisible = visible;
    });
  }

  onRetry(): void {
    this.bridge.requestRetry();
  }
}
