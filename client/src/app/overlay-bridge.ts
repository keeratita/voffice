import { InjectionToken, signal } from "@angular/core";

export interface OverlayPlaque {
  id: string;
  /** Authored region plaque base label (uppercase). */
  base: string;
  /** Current label including claimed-pod owner + occupancy. */
  label: string;
  small: boolean;
}

export interface OverlayTooltip {
  name: string;
  id: string;
  left: number;
  top: number;
}

export interface OverlayHandlers {
  zoomIn(): void;
  zoomOut(): void;
  zoomFit(): void;
  goToCharacter(): void;
  virtualMove(dx: number, dy: number, run: boolean): void;
}

/**
 * Bridge between the Angular world overlay (world-space plaque layer + zoom
 * dial) and the runtime scene. The HUD publishes plaque labels/hover; the
 * Canvas2D scene positions `.plaque[data-region]` nodes every frame; zoom
 * clicks/limit state round-trip through the scene camera.
 */
export class OverlayBridge {
  readonly officeVisible = signal(false);
  readonly plaques = signal<OverlayPlaque[]>([]);
  readonly hoverRegion = signal<string | null>(null);
  readonly zoomInDisabled = signal(false);
  readonly zoomOutDisabled = signal(false);
  readonly voiceRingOn = signal(false);
  /** Resolved rgba glow colour (hexToGlow(hslToHex(hue))), null = CSS fallback. */
  readonly voiceRingColor = signal<string | null>(null);
  readonly tooltip = signal<OverlayTooltip | null>(null);

  private handlers: Partial<OverlayHandlers> = {};

  register(handlers: Partial<OverlayHandlers>): void {
    this.handlers = handlers;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  setPlaques(plaques: OverlayPlaque[]): void {
    this.plaques.set(plaques);
  }

  setHoverRegion(regionId: string | null): void {
    this.hoverRegion.set(regionId);
  }

  setZoomDisabled(kind: "in" | "out", disabled: boolean): void {
    if (kind === "in") this.zoomInDisabled.set(disabled);
    else this.zoomOutDisabled.set(disabled);
  }

  setTooltip(tooltip: OverlayTooltip | null): void {
    this.tooltip.set(tooltip);
  }

  /** Voice ring toggles with a resolved glow colour; omit to keep last hue. */
  setVoiceRing(on: boolean, glowColor?: string): void {
    this.voiceRingOn.set(on);
    if (glowColor) this.voiceRingColor.set(glowColor);
  }

  requestZoomIn(): void {
    this.handlers.zoomIn?.();
  }

  requestZoomOut(): void {
    this.handlers.zoomOut?.();
  }

  requestZoomFit(): void {
    this.handlers.zoomFit?.();
  }

  requestGoToCharacter(): void {
    this.handlers.goToCharacter?.();
  }

  requestVirtualMove(dx: number, dy: number, run: boolean): void {
    this.handlers.virtualMove?.(dx, dy, run);
  }

  resetSession(): void {
    this.officeVisible.set(false);
    this.plaques.set([]);
    this.hoverRegion.set(null);
    this.zoomInDisabled.set(false);
    this.zoomOutDisabled.set(false);
    this.voiceRingOn.set(false);
    this.voiceRingColor.set(null);
    this.tooltip.set(null);
  }
}

export const overlayBridge = new OverlayBridge();

export const OVERLAY_BRIDGE = new InjectionToken<OverlayBridge>("VOFFICE_OVERLAY_BRIDGE", {
  providedIn: "root",
  factory: () => overlayBridge,
});
