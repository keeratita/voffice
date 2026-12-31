// MapPainter — the map rendering bridge: walks a MapDoc through a
// MapStyle (`StackStyle` for live composed world rendering, `FlatStyle`
// for the zoomed-out overview schematic). Pure canvas.

import type { MapDoc } from "./types";
import { RoomDecoratorFactory } from "./decorators";
import { StackStyle, getStackStyleContext, type StackMapContext } from "./stack/style";
import { MAP_RUNTIME_ERRORS } from "./mapMessages";

/** Fallback canvas extent when a test MapDoc omits explicit size. */
export const W = 2400;
export const H = 1500;

/** One draw layer (`kind: "*"` draws every room kind). */
export interface MapLayer {
  kind: string;
}

/** The render style — implementor side of the MapPainter bridge. */
export interface MapStyle {
  /** Room decorators by kind. */
  rooms(): RoomDecoratorFactory;
  /** The draw layers, in order. `kind: "*"` draws every room kind. */
  layers(): MapLayer[];
  /** Draw the world behind the layers. */
  drawWorld(g: CanvasRenderingContext2D, doc: MapDoc): void;
  /** Draw the world in front of the layers. */
  drawForeground(g: CanvasRenderingContext2D, doc: MapDoc): void;
  /** Whole-map hook for styles that bypass the decorator loop (StackStyle, FlatStyle). */
  paint?(doc: MapDoc): HTMLCanvasElement;
}

/** Renders a MapDoc to a full-size canvas through a MapStyle. */
export class MapPainter {
  constructor(private style: MapStyle) {}

  paint(doc: MapDoc): HTMLCanvasElement {
    if (this.style.paint) return this.style.paint(doc);
    const canvas = document.createElement("canvas");
    canvas.width = doc.size?.w ?? W;
    canvas.height = doc.size?.h ?? H;
    const g = canvas.getContext("2d")!;
    g.imageSmoothingEnabled = false;

    this.style.drawWorld(g, doc);

    const byKind = new Map<string, MapDoc["rooms"]>();
    for (const rt of doc.rooms) {
      const list = byKind.get(rt.kind) ?? [];
      list.push(rt);
      byKind.set(rt.kind, list);
    }
    const factory = this.style.rooms();
    for (const layer of this.style.layers()) {
      const decorator = factory.create(layer.kind);
      if (layer.kind === "*") {
        for (const rooms of byKind.values()) {
          for (const room of rooms) {
            decorator.draw({ g, room, wt: doc.wallThickness });
          }
        }
        continue;
      }
      for (const room of byKind.get(layer.kind) ?? []) {
        decorator.draw({ g, room, wt: doc.wallThickness });
      }
    }

    this.style.drawForeground(g, doc);
    return canvas;
  }
}

/**
 * Render the map with the default Gather-bright StackStyle.
 *
 * `context` supplies the derived layout fixtures + baked world images; when
 * omitted, the module-level context registered by `configureStackStyleContext`
 * (main boot) is used.
 */
export function paintMap(doc: MapDoc, context?: StackMapContext): HTMLCanvasElement {
  const ctx = context ?? getStackStyleContext();
  if (!ctx) {
    throw new Error(MAP_RUNTIME_ERRORS.paintMapRequiresContext);
  }
  return new MapPainter(new StackStyle(ctx)).paint(doc);
}

/** Default StackStyle painter convenience (delegates to `paintMap`). */
export const mapPainter = {
  paint(doc: MapDoc, context?: StackMapContext): HTMLCanvasElement {
    return paintMap(doc, context);
  },
};
