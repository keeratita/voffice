import {
  Component,
  type ComponentRef,
  DestroyRef,
  EnvironmentInjector,
  effect,
  inject,
  ViewContainerRef,
} from "@angular/core";
import { POD_DECOR_BRIDGE } from "./pod-decor-bridge";
import { STATUS_BRIDGE } from "../status-bridge";
import { TOAST_BRIDGE } from "../toast-bridge";
import { SHELL_ERRORS } from "../shell-messages";

/**
 * Lightweight lazy-shell host: imports `PodDecorPanelComponent` only when the
 * pod owner opens Decorate mode, keeping the player's initial JS/CSS budgets intact.
 */
@Component({
  selector: "app-pod-decor-launcher",
  template: "",
  host: { style: "display: contents" },
})
export class PodDecorLauncherComponent {
  private readonly hostVcr = inject(ViewContainerRef);
  private readonly injector = inject(EnvironmentInjector);
  private readonly bridge = inject(POD_DECOR_BRIDGE);
  private readonly status = inject(STATUS_BRIDGE);
  private readonly toast = inject(TOAST_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  private ref: ComponentRef<unknown> | null = null;
  private loading = false;
  private destroyed = false;
  private openEpoch = 0;

  constructor() {
    effect(() => {
      const open = this.bridge.open() && this.status.officeVisible();
      if (open) {
        void this.ensurePanel();
      } else {
        this.openEpoch++;
        if (this.ref) {
          this.ref.destroy();
          this.ref = null;
        }
      }
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.openEpoch++;
      this.ref?.destroy();
      this.ref = null;
    });
  }

  private async ensurePanel(): Promise<void> {
    if (this.ref || this.loading || this.destroyed) return;
    const epoch = ++this.openEpoch;
    this.loading = true;
    try {
      const mod = await import("./pod-decor-panel.component");
      if (
        this.destroyed ||
        epoch !== this.openEpoch ||
        !this.bridge.open() ||
        !this.status.officeVisible() ||
        this.ref
      ) {
        return;
      }
      this.ref = this.hostVcr.createComponent(mod.PodDecorPanelComponent, {
        environmentInjector: this.injector,
      });
    } catch {
      if (!this.destroyed && epoch === this.openEpoch) {
        this.toast.show(SHELL_ERRORS.openPodDecorFailed, undefined);
        this.bridge.requestClose();
      }
    } finally {
      this.loading = false;
    }
  }
}
