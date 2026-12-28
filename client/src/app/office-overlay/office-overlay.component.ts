import { Component, computed, inject } from "@angular/core";
import { OVERLAY_BRIDGE } from "../overlay-bridge";

/**
 * Angular world overlay: the world-anchored plaque layer (`#signs`)
 * and edge zoom dial. The Canvas2D scene projects `.plaque[data-region]`
 * positions each frame; labels/hover/zoom limits and actions flow via
 * OverlayBridge so the runtime stays authoritative.
 */
@Component({
  selector: "app-office-overlay",
  templateUrl: "./office-overlay.component.html",
})
export class OfficeOverlayComponent {
  readonly bridge = inject(OVERLAY_BRIDGE);
  readonly ringShadow = computed(() => {
    const color = this.bridge.voiceRingColor();
    return color ? `inset 0 0 150px ${color}` : null;
  });
  readonly tipLeft = computed(() => {
    const tip = this.bridge.tooltip();
    return tip ? `${tip.left}px` : null;
  });
  readonly tipTop = computed(() => {
    const tip = this.bridge.tooltip();
    return tip ? `${tip.top}px` : null;
  });
}
