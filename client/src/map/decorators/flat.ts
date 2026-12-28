// Flat room decorator — the overview's look (Bridge pattern: the same
// painter loop, a different decorator set). Light and schematic:
// rounded region cards, seat dots, pill labels — no walls, no props.

import type { DecoratorContext, MapDecorator } from "./types";
import { regionName } from "../geometry";

export interface FlatCardTheme {
  fill: string;
  line: string;
  dot: string;
  text: string;
  labelFill: string;
}

/** Walled Regions: cool white cards matching the original schematic rooms. */
export const FLAT_ROOM_THEME: FlatCardTheme = {
  fill: "#FBFCFE",
  line: "#D7DCE3",
  dot: "#C6CDD6",
  text: "#5A6472",
  labelFill: "#FFFFFF",
};

/** Wall-less open Regions (lounges, commons, café zones): warm paper cards. */
export const FLAT_OPEN_REGION_THEME: FlatCardTheme = {
  fill: "#F8F3E8",
  line: "#DDD1BC",
  dot: "#D5C8B2",
  text: "#665844",
  labelFill: "#FFFCF6",
};

const RADIUS = 10;
const TAU = 6.2832;

export function drawFlatCard(
  g: CanvasRenderingContext2D,
  rt: { x: number; y: number; w: number; h: number },
  theme: FlatCardTheme = FLAT_ROOM_THEME
): void {
  card(g, rt, theme);
  seats(g, rt, theme);
}

export function drawFlatLabel(
  g: CanvasRenderingContext2D,
  rt: { x: number; y: number; w: number; h: number },
  text: string,
  theme: FlatCardTheme = FLAT_ROOM_THEME
): void {
  g.font = "13px system-ui, -apple-system, sans-serif";
  const h = 16;
  const w = Math.ceil(g.measureText(text).width) + 20;
  const cx = rt.x + rt.w / 2;
  g.beginPath();
  g.roundRect(cx - w / 2, rt.y - h / 2, w, h, h / 2);
  g.fillStyle = theme.labelFill;
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = theme.line;
  g.stroke();
  g.fillStyle = theme.text;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, cx, rt.y);
}

function card(
  g: CanvasRenderingContext2D,
  rt: { x: number; y: number; w: number; h: number },
  theme: FlatCardTheme
): void {
  g.beginPath();
  g.roundRect(rt.x, rt.y, rt.w, rt.h, RADIUS);
  g.fillStyle = theme.fill;
  g.fill();
  g.lineWidth = 1.5;
  g.strokeStyle = theme.line;
  g.stroke();
}

function seats(
  g: CanvasRenderingContext2D,
  rt: { x: number; y: number; w: number; h: number },
  theme: FlatCardTheme
): void {
  const pad = 26;
  g.fillStyle = theme.dot;
  for (let y = rt.y + pad; y <= rt.y + rt.h - pad; y += 40) {
    for (let x = rt.x + pad; x <= rt.x + rt.w - pad; x += 40) {
      g.beginPath();
      g.arc(x, y, 3, 0, TAU);
      g.fill();
    }
  }
}

export class FlatRoomDecorator implements MapDecorator {
  readonly id = "flat";
  draw(ctx: DecoratorContext): void {
    const { g, room: rt } = ctx;
    drawFlatCard(g, rt, FLAT_ROOM_THEME);
    drawFlatLabel(g, rt, regionName(rt), FLAT_ROOM_THEME);
  }
}
