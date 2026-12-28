// OverviewPainter — the zoomed-out schematic floor plan (Bridge
// pattern): the same painter loop as the dusk diorama, a different
// decorator set (flat region cards). Light and flat — rounded region
// cards, dotted floor rhythm, and fixed-size DOM labels in OverviewLayer —
// instead of the dusk diorama. Pure canvas.

import type { MapDoc } from "./types";
import { docRegions } from "./geometry";
import { flatRoomFactory } from "./decorators";
import {
  FLAT_OPEN_REGION_THEME,
  FLAT_ROOM_THEME,
  drawFlatCard,
} from "./decorators/flat";
import { MapPainter, type MapStyle, W, H } from "./painter";

const BG = "#EEF1F4";

/** The flat style — no world layers: every logical Region (walled rooms and
 * wall-less open areas) gets a schematic card. Remains the overview
 * exception on the live 3200×1800 map. */
export class FlatStyle implements MapStyle {
  private factory = flatRoomFactory();

  rooms() {
    return this.factory;
  }

  layers() {
    return [{ kind: "*" }];
  }

  drawWorld(g: CanvasRenderingContext2D, doc?: MapDoc): void {
    g.fillStyle = BG;
    g.fillRect(0, 0, doc?.size?.w ?? W, doc?.size?.h ?? H);
  }

  drawForeground(): void {
    // nothing in front of the cards
  }

  /** Whole-map paint over the map's logical Regions (the compiled Regions
   * include wall-less open areas and exclude the open-area coffee room).
   * Region name pills are fixed-screen DOM labels owned by OverviewLayer so
   * they stay readable at every overview zoom. */
  paint(doc: MapDoc): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = doc.size?.w ?? W;
    canvas.height = doc.size?.h ?? H;
    const g = canvas.getContext("2d")!;
    g.imageSmoothingEnabled = false;
    this.drawWorld(g, doc);
    for (const region of docRegions(doc)) {
      const theme = region.kind === "open" ? FLAT_OPEN_REGION_THEME : FLAT_ROOM_THEME;
      drawFlatCard(g, region, theme);
    }
    return canvas;
  }
}

/** The overview painter (flat schematic). */
export const overviewPainter = new MapPainter(new FlatStyle());

/** Render the overview with the flat style (convenience function). */
export function paintOverview(doc: MapDoc): HTMLCanvasElement {
  return overviewPainter.paint(doc);
}
