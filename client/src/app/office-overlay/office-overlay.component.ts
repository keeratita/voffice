import { Component, computed, DestroyRef, inject } from "@angular/core";
import { isTyping } from "../../dom";
import { matchZoomShortcut, zoomShortcutAriaLabels, zoomShortcutLabels } from "../media-shortcuts";
import { OVERLAY_BRIDGE } from "../overlay-bridge";
import { hasOpenDialog } from "../ui-layers";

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
  styleUrl: "./office-overlay.component.css",
})
export class OfficeOverlayComponent {
  readonly bridge = inject(OVERLAY_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);

  private readonly zoomLabels = zoomShortcutLabels();
  readonly zoomAria = zoomShortcutAriaLabels();
  readonly zoomInTooltip = `Zoom in — ${this.zoomLabels.in}`;
  readonly zoomFitTooltip = `Fit to screen — ${this.zoomLabels.fit}`;
  readonly zoomOutTooltip = `Zoom out — ${this.zoomLabels.out}`;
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
    const shortcut = matchZoomShortcut(event);
    if (!shortcut) return;
    if (
      !this.bridge.officeVisible() ||
      isTyping() ||
      hasOpenDialog(typeof document === "undefined" ? null : document)
    ) {
      return;
    }
    event.preventDefault();
    if (shortcut === "in") {
      if (!this.bridge.zoomInDisabled()) this.bridge.requestZoomIn();
      return;
    }
    if (shortcut === "out") {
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
