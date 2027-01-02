import { Component, computed, DestroyRef, inject } from "@angular/core";
import { matchShortcut, shortcutCopy } from "../media-shortcuts";
import { OVERLAY_BRIDGE } from "../overlay-bridge";
import { shortcutContextAllows } from "../shortcut-guard";

/**
 * Angular world overlay: the world-anchored plaque layer (`#signs`)
 * and edge zoom dial. The Canvas2D scene projects `.plaque[data-region]`
 * positions each frame; labels/hover/zoom limits and actions flow via
 * OverlayBridge so the runtime stays authoritative. Platform zoom chords
 * (Cmd/Alt + Plus/Minus/0) are routed through the same bridge handlers.
 */
@Component({
  selector: "app-office-overlay",
  templateUrl: "./office-overlay.component.html",
  styleUrl: "../tooltip-glass.css",
})
export class OfficeOverlayComponent {
  readonly bridge = inject(OVERLAY_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);

  readonly shortcuts = shortcutCopy();
  readonly zoomAria = this.shortcuts.aria;
  readonly zoomInTooltip = `Zoom in — ${this.shortcuts.labels.zoomIn}`;
  readonly zoomFitTooltip = `Fit to screen — ${this.shortcuts.labels.zoomFit}`;
  readonly zoomOutTooltip = `Zoom out — ${this.shortcuts.labels.zoomOut}`;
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

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    const shortcut = matchShortcut(event, "zoom");
    if (!shortcut) return;
    if (!shortcutContextAllows(this.bridge.officeVisible())) return;
    event.preventDefault();
    if (shortcut === "zoomIn") {
      if (!this.bridge.zoomInDisabled()) this.bridge.requestZoomIn();
      return;
    }
    if (shortcut === "zoomOut") {
      if (!this.bridge.zoomOutDisabled()) this.bridge.requestZoomOut();
      return;
    }
    this.bridge.requestZoomFit();
  };

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKeyDown);
      this.destroyRef.onDestroy(() => {
        window.removeEventListener("keydown", this.onKeyDown);
      });
    }
  }
}
