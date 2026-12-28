import { Component, inject } from "@angular/core";
import { BOOT_LOADING_BRIDGE } from "../boot-loading-bridge";

/**
 * Angular first-load page: the office lights come on as the required map,
 * fixture, world-tile and Character assets arrive, then the status switches to
 * the sign-in check before handing off to the office or the login dialog.
 * Owns the overlay DOM; boot/app orchestrate state through BootLoadingBridge.
 */
@Component({
  selector: "app-boot-loading",
  templateUrl: "./boot-loading.component.html",
})
export class BootLoadingComponent {
  readonly bridge = inject(BOOT_LOADING_BRIDGE);
  readonly visible = this.bridge.visible;
  readonly phase = this.bridge.phase;
  readonly stages = this.bridge.stages;
  readonly statusText = this.bridge.statusText;
  readonly meterTransform = this.bridge.meterTransform;
  readonly progressValueText = this.bridge.progressValueText;
  readonly completedCount = this.bridge.completedCount;
  readonly totalStages = this.bridge.totalStages;
}
