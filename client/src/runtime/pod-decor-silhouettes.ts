// Viewer-local translucent silhouette sprites for pod decor that sits behind a
// painted wall. The overlay owns sprite lifecycle and visibility; callers only
// supply pixel patches and the active logical Region.

import type { PixelBuffer } from "../map/stack";
import { presentPixelBuffer } from "../map/stack";

/** Depth between the map backdrop (0) and Characters (1000+orderY). */
export const POD_SILHOUETTE_DEPTH = 500;

export interface PodDecorSilhouettePatch {
  x: number;
  y: number;
  buffer: PixelBuffer;
}

export interface SilhouetteSprite {
  setPosition(x: number, y: number): unknown;
  setVisible(visible: boolean): unknown;
  destroy(): void;
}

export interface SilhouetteSpriteHost {
  createSprite(opts: {
    canvas: HTMLCanvasElement;
    x: number;
    y: number;
    depth: number;
  }): SilhouetteSprite;
}

export interface PodSilhouettePresentation {
  createCanvas(): HTMLCanvasElement;
  present(canvas: HTMLCanvasElement, buffer: PixelBuffer): void;
}

const DEFAULT_PRESENTATION: PodSilhouettePresentation = {
  createCanvas: () => document.createElement("canvas"),
  present: (canvas, buffer) => presentPixelBuffer(canvas, buffer, 1),
};

interface Entry {
  canvas: HTMLCanvasElement;
  sprite: SilhouetteSprite;
}

/**
 * Owns one sprite per pod Region. Visibility is the conjunction of "not in
 * overview" and "the local user is in this pod's Region".
 */
export class PodDecorSilhouetteLayer {
  private readonly entries = new Map<string, Entry>();
  private activeRegionId: string | null = null;
  private overview = false;

  constructor(
    private readonly host: SilhouetteSpriteHost,
    private readonly presentation: PodSilhouettePresentation = DEFAULT_PRESENTATION
  ) {}

  update(regionId: string, patch: PodDecorSilhouettePatch | null): void {
    const existing = this.entries.get(regionId);
    if (!patch) {
      if (existing) {
        existing.sprite.destroy();
        this.entries.delete(regionId);
      }
      return;
    }
    if (existing) {
      this.presentation.present(existing.canvas, patch.buffer);
      existing.sprite.setPosition(patch.x, patch.y);
      existing.sprite.setVisible(this.isVisible(regionId));
      return;
    }
    const canvas = this.presentation.createCanvas();
    this.presentation.present(canvas, patch.buffer);
    const sprite = this.host.createSprite({
      canvas,
      x: patch.x,
      y: patch.y,
      depth: POD_SILHOUETTE_DEPTH,
    });
    sprite.setVisible(this.isVisible(regionId));
    this.entries.set(regionId, { canvas, sprite });
  }

  /** Switch the viewer's Region; identical consecutive values are ignored. */
  setActiveRegion(regionId: string | null): void {
    if (regionId === this.activeRegionId) return;
    this.activeRegionId = regionId;
    this.applyVisibility();
  }

  setOverview(overview: boolean): void {
    if (overview === this.overview) return;
    this.overview = overview;
    this.applyVisibility();
  }

  /** Drop silhouette sprites while keeping the viewer's active Region. */
  clearSprites(): void {
    for (const entry of this.entries.values()) entry.sprite.destroy();
    this.entries.clear();
  }

  /** Drop every silhouette and reset Region/overview state on teardown. */
  clear(): void {
    this.clearSprites();
    this.activeRegionId = null;
    this.overview = false;
  }

  activeRegion(): string | null {
    return this.activeRegionId;
  }

  isOverview(): boolean {
    return this.overview;
  }

  private isVisible(regionId: string): boolean {
    return !this.overview && this.activeRegionId === regionId;
  }

  private applyVisibility(): void {
    for (const [id, entry] of this.entries) {
      entry.sprite.setVisible(this.isVisible(id));
    }
  }
}
