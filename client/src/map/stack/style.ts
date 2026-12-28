// StackStyle: the active Gather-bright map style. Replaces the
// programmable map style interface while keeping the MapPainter/MapStyle
// bridge: `MapPainter(new StackStyle(ctx)).paint(doc)` calls the style's
// whole-map hook, which composes the stack layout from the shared
// fixtures + baked world outputs and presents the native PixelBuffer as a
// Canvas2D texture. FlatStyle stays the schematic overview exception.

import type { MapDoc } from "../types";
import type { MapLayer, MapStyle } from "../painter";
import { RoomDecoratorFactory } from "../decorators";
import type { StackToken } from "./palette";
import type { LayoutFixtures } from "./layoutFixtures";
import type { WorldBakedImages } from "./worldAssets";
import { composeStackMap, type ComposedMap, type ComposedMapOptions } from "./compose";
import { pixelBufferToCanvas } from "./scene";

export interface StackStyleOptions extends ComposedMapOptions {
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  /** Optional pre-built composed map (keeps live scene/prop cache intact). */
  composed?: ComposedMap;
}

export interface StackMapContext {
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  allowPending?: boolean;
  background?: StackToken;
  wayfinding?: boolean;
  accents?: boolean;
}

let configuredContext: StackMapContext | null = null;

/**
 * Register the boot/active StackStyle context for the default `paintMap(doc)`
 * convenience entry point (called by main once critical assets are loaded and
 * optionally refreshed with the complete world image set).
 */
export function configureStackStyleContext(ctx: StackMapContext | null): void {
  configuredContext = ctx;
}

export function getStackStyleContext(): StackMapContext | null {
  return configuredContext;
}

/** Test hook: clear the module-level context. */
export function resetStackStyleContextForTest(): void {
  configuredContext = null;
}

export class StackStyle implements MapStyle {
  private readonly opts: StackStyleOptions;
  private lastComposed: ComposedMap | null = null;

  constructor(opts: StackStyleOptions) {
    this.opts = opts;
  }

  rooms(): RoomDecoratorFactory {
    // Whole-map paint is handled by `paint`; the decorator loop is legacy.
    return new RoomDecoratorFactory();
  }

  layers(): MapLayer[] {
    return [{ kind: "*" }];
  }

  drawWorld(): void {
    // no-op: `paint` composes the stack scene directly
  }

  drawForeground(): void {
    // no-op: stack composition owns backdrop + cached prop depth sorting
  }

  /** Whole-map bridge hook: compose via the stack runtime and present 1×. */
  paint(doc: MapDoc): HTMLCanvasElement {
    const composed =
      this.opts.composed ??
      composeStackMap(doc, this.opts.fixtures, this.opts.images, {
        background: this.opts.background,
        wayfinding: this.opts.wayfinding,
        accents: this.opts.accents,
        allowPending: this.opts.allowPending,
      });
    this.lastComposed = composed;
    return pixelBufferToCanvas(composed.render());
  }

  /** The composed map produced by the last `paint` call (diagnostics). */
  get composed(): ComposedMap | null {
    return this.lastComposed;
  }
}

/** Build the default StackStyle from the configured context. */
export function defaultStackStyle(): StackStyle {
  if (!configuredContext) {
    throw new Error(
      "StackStyle context is not configured — load maps/layout-fixtures.json + baked world images before painting"
    );
  }
  return new StackStyle(configuredContext);
}
