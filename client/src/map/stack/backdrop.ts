// Tile backdrop kit for the Gather-bright stack map.
//
// Composable hard-pixel painters over PixelBuffer + baked world PNG inputs:
//   floors (wood / terrazzo / themed carpets / rug motifs / pavers),
//   3/4 room walls inside the room perimeter (tall north “back” faces, low
//   south cutaway bands, side strips, cut door gaps on N/S/E/W),
//   outer frame walls inside the frame bars, structural wall slabs (shared
//   walls deduplicated and drawn once), baked wall fixtures (window,
//   whiteboard, presentation screen, menu board), floor decals and backdrop
//   contact shadows for ground props.
//
// Wall facade budget: 3/4 room bands are painted strictly INSIDE room rects
// (public corridors/gap thresholds are never touched), wall-mounted fixtures
// are contained by their room, and structural slabs stay inside the derived
// wall rectangles. Door cut-outs match the centred room `doorW` exactly.

import { innerBounds } from "../geometry";
import type { MapDoc, Room } from "../types";
import {
  DEFAULT_NORTH_FACE_HEIGHT,
  NORTH_FACE_HEIGHTS,
  SIDE_WALL_WIDTH,
  SOUTH_CUTAWAY_HEIGHT,
} from "../../contracts/layout-rules.generated";
import {
  fillTiled,
  blitRegion,
  createPixelBuffer,
  drawRectOutline,
  fillRect,
  recolorPixels,
  setPixel,
  type PixelBuffer,
  type Rect,
} from "./raster";
import {
  packToken,
  type StackToken,
} from "./palette";
import type { FloorZoneFixture, LayoutFixtures, PropFixture } from "./layoutFixtures";
import type { WallOccluderFace } from "./wallOcclusion";
import { MAP_RUNTIME_ERRORS } from "../mapMessages";
import {
  CARPET_TILES,
  DECAL_CELLS,
  RUG_BORDER_PX,
  RUG_MOTIF_CELLS,
  WALL_LIFE_ATLAS,
  BOARD_VARIANTS_ATLAS,
  resolveWallArt,
  WALL_PANEL_BANDS,
  WALL_PANEL_STRIP,
  requireWorldImage,
  resolveCarpetTheme,
  type CarpetTheme,
  type DecalId,
  type RugPattern,
  type WorldBakedImages,
} from "./worldAssets";

type DoorSide = "north" | "south" | "east" | "west";

// Inward 3/4 wall budgets come from the generated layout-rules contract
// (maps/layout-rules.json) so backdrop painting and collision/nav geometry
// cannot drift; only the visual outer-frame cap is painter-local.
export {
  DEFAULT_NORTH_FACE_HEIGHT,
  NORTH_FACE_HEIGHTS,
  SIDE_WALL_WIDTH,
  SOUTH_CUTAWAY_HEIGHT,
};
export const OUTER_TOP_FACE_HEIGHT = 48;

export function northFaceHeight(kind: string, override?: number): number {
  return override ?? NORTH_FACE_HEIGHTS[kind] ?? DEFAULT_NORTH_FACE_HEIGHT;
}

interface ThemeRamp {
  hi: StackToken;
  main: StackToken;
  front: StackToken;
  dark: StackToken;
}

export const RUG_THEME_RAMPS: Record<CarpetTheme, ThemeRamp> = {
  mint: { hi: "mintHi", main: "mint", front: "mintFront", dark: "mintDark" },
  coral: { hi: "coralHi", main: "coral", front: "coralFront", dark: "coralDark" },
  blue: { hi: "blueHi", main: "blue", front: "blueFront", dark: "blueDark" },
  sage: { hi: "sageHi", main: "sage", front: "sageFront", dark: "sageDark" },
  amber: { hi: "amberHi", main: "amber", front: "amberFront", dark: "amberDark" },
  sand: { hi: "sandHi", main: "sand", front: "sandFront", dark: "sandDark" },
};

const RUG_SOURCE_TO_THEME: Array<[StackToken, keyof ThemeRamp]> = [
  ["sandHi", "hi"],
  ["sand", "main"],
  ["sandFront", "front"],
  ["sandDark", "dark"],
  ["coralFront", "dark"],
  ["mintFront", "front"],
];

function roundRect(rect: Rect): Rect {
  const x = Math.round(rect.x);
  const y = Math.round(rect.y);
  return { x, y, w: Math.round(rect.x + rect.w) - x, h: Math.round(rect.y + rect.h) - y };
}

function splitSpan(start: number, length: number, gap?: { start: number; end: number }): Array<[number, number]> {
  if (length <= 0) return [];
  const end = start + length;
  if (!gap) return [[start, length]];
  const g0 = Math.max(start, Math.round(gap.start));
  const g1 = Math.min(end, Math.round(gap.end));
  if (g1 <= g0) return [[start, length]];
  const spans: Array<[number, number]> = [];
  if (g0 > start) spans.push([start, g0 - start]);
  if (g1 < end) spans.push([g1, end - g1]);
  return spans;
}

function centredGap(origin: number, span: number, doorW: number): { start: number; end: number } {
  const width = Math.max(0, Math.min(span, doorW));
  const start = origin + Math.round((span - width) / 2);
  return { start, end: start + width };
}
type BackdropDoor = { side: DoorSide; width: number; offset?: number };

function roomDoorList(room: Room): BackdropDoor[] {
  if (Array.isArray(room.doors) && room.doors.length > 0) {
    return room.doors.map((d) => ({ side: d.side, width: d.width, offset: d.offset ?? 0 }));
  }
  const side = asDoorSide(room.door);
  return side ? [{ side, width: room.doorW, offset: 0 }] : [];
}

/** Gaps for a side in [origin, origin+span] coordinates (absolute starts). */
function roomGaps(room: Room, side: DoorSide, origin: number, span: number) {
  const center = origin + span / 2;
  return roomDoorList(room)
    .filter((d) => d.side === side)
    .map((d) => {
      const width = Math.max(0, Math.min(span, d.width));
      const start = Math.round(center + (d.offset ?? 0) - width / 2);
      return { start, end: start + width };
    });
}

function splitSpanMany(
  start: number,
  length: number,
  gaps: Array<{ start: number; end: number }>
): Array<[number, number]> {
  if (length <= 0) return [];
  let spans: Array<[number, number]> = [[start, start + length]];
  for (const gap of gaps) {
    const g0 = Math.max(start, Math.round(gap.start));
    const g1 = Math.min(start + length, Math.round(gap.end));
    if (g1 <= g0) continue;
    const next: Array<[number, number]> = [];
    for (const [a, b] of spans) {
      if (g1 <= a || g0 >= b) { next.push([a, b]); continue; }
      if (g0 > a) next.push([a, g0]);
      if (g1 < b) next.push([g1, b]);
    }
    spans = next;
  }
  return spans.filter(([a, b]) => b > a).map(([a, b]) => [a, b - a]);
}


function asDoorSide(value: string): DoorSide | null {
  return value === "north" || value === "south" || value === "east" || value === "west"
    ? value
    : null;
}

// Baked tiles.

export function paintWoodFloor(buffer: PixelBuffer, images: WorldBakedImages, rect: Rect): void {
  const tile = requireWorldImage(images, "wood");
  fillTiled(buffer, tile, roundRect(rect));
}

export function paintTerrazzoFloor(buffer: PixelBuffer, images: WorldBakedImages, rect: Rect): void {
  const tile = requireWorldImage(images, "terrazzo");
  fillTiled(buffer, tile, roundRect(rect));
}

export function paintCarpetFloor(
  buffer: PixelBuffer,
  images: WorldBakedImages,
  rect: Rect,
  theme: string
): void {
  const atlas = requireWorldImage(images, "carpets");
  const resolved = resolveCarpetTheme(theme);
  fillTiled(buffer, atlas, roundRect(rect), { cell: CARPET_TILES[resolved] });
}

/** Palette-locked procedural pavers (floors/terraces; token step only). */
export function paintPaverFloor(buffer: PixelBuffer, rect: Rect, originY = 0): void {
  const r = roundRect(rect);
  if (r.w <= 0 || r.h <= 0) return;
  const paverA = packToken("paverA");
  const paverB = packToken("paverB");
  const paverLine = packToken("paverLine");
  const ink = packToken("ink");
  fillRect(buffer, r.x, r.y, r.w, r.h, paverA);
  for (let ly = 0; ly * 11 < r.h; ly++) {
    const y = r.y + ly * 11;
    if (y >= r.y + r.h) break;
    fillRect(buffer, r.x, y, r.w, 1, paverLine);
    const offset = ly % 2 ? 11 : 0;
    for (let bx = r.x + offset; bx < r.x + r.w + 22; bx += 22) {
      if (bx > r.x && bx < r.x + r.w) {
        fillRect(buffer, bx, y, 1, Math.min(11, r.y + r.h - y), paverLine);
      }
      const accentX = bx + 4 + ((ly + originY) % 2 ? 5 : 0);
      if (accentX + 7 > r.x && accentX < r.x + r.w) {
        const clippedX = Math.max(r.x, accentX);
        fillRect(
          buffer,
          clippedX,
          y + 3,
          Math.min(7, r.x + r.w - clippedX),
          Math.min(2, r.y + r.h - (y + 3)),
          paverB
        );
      }
    }
  }
  drawRectOutline(buffer, r.x, r.y, r.w, r.h, ink);
}

function rugColorMap(theme: string): Map<number, number> {
  const resolved = resolveCarpetTheme(theme);
  const ramp = RUG_THEME_RAMPS[resolved];
  const map = new Map<number, number>();
  for (const [sourceToken, rampKey] of RUG_SOURCE_TO_THEME) {
    map.set(packToken(sourceToken), packToken(ramp[rampKey]));
  }
  return map;
}

function recolorRugAtlas(images: WorldBakedImages, theme: string): PixelBuffer {
  const atlas = requireWorldImage(images, "rugMotifs");
  return recolorPixels(atlas, rugColorMap(theme));
}

function copyStripHorizontal(
  dst: PixelBuffer,
  src: PixelBuffer,
  srcX: number,
  srcY: number,
  stripW: number,
  stripH: number,
  destX0: number,
  destX1: number,
  destY: number
): void {
  for (let x = destX0; x < destX1; x += stripW) {
    const w = Math.min(stripW, destX1 - x);
    blitRegion(dst, src, srcX, srcY, w, stripH, x, destY, { skipTransparent: true });
  }
}

function copyStripVertical(
  dst: PixelBuffer,
  src: PixelBuffer,
  srcX: number,
  srcY: number,
  stripW: number,
  stripH: number,
  destX: number,
  destY0: number,
  destY1: number
): void {
  for (let y = destY0; y < destY1; y += stripH) {
    const h = Math.min(stripH, destY1 - y);
    blitRegion(dst, src, srcX, srcY, stripW, h, destX, y, { skipTransparent: true });
  }
}

/**
 * Themed rug built from the baked rug-motif atlas:
 *  - weave / herringbone: recolor the motif tile to the zone ramp and repeat;
 *  - border: the baked 7px border frame walks the perimeter (corners + edge
 *    strips from the baked border cell), enclosing a baked weave interior.
 * Palette swap uses world-shared tokens only; alpha stays 0/255.
 */
export function paintRug(
  buffer: PixelBuffer,
  images: WorldBakedImages,
  rect: Rect,
  theme: string,
  pattern: RugPattern
): void {
  const r = roundRect(rect);
  if (r.w <= 0 || r.h <= 0) return;
  if (!(pattern in RUG_MOTIF_CELLS)) {
    throw new RangeError(MAP_RUNTIME_ERRORS.unknownRugPattern(pattern));
  }
  const atlas = recolorRugAtlas(images, theme);
  const cell = RUG_MOTIF_CELLS[pattern];
  if (pattern !== "border") {
    fillTiled(buffer, atlas, r, { cell });
    drawRectOutline(buffer, r.x, r.y, r.w, r.h, packToken("ink"));
    return;
  }
  const b = RUG_BORDER_PX;
  if (r.w < 2 * b + 1 || r.h < 2 * b + 1) {
    fillTiled(buffer, atlas, r, { cell });
    return;
  }
  // Baked weave interior inside the baked border frame.
  const interior = { x: r.x + b, y: r.y + b, w: r.w - 2 * b, h: r.h - 2 * b };
  fillTiled(buffer, atlas, interior, { cell: RUG_MOTIF_CELLS.weave });

  const cx1 = cell.x + cell.w - b;
  const cy1 = cell.y + cell.h - b;
  const stripW = cell.w - 2 * b;
  const stripH = cell.h - 2 * b;
  // Corners (direct baked border corner blocks).
  blitRegion(buffer, atlas, cell.x, cell.y, b, b, r.x, r.y);
  blitRegion(buffer, atlas, cx1, cell.y, b, b, r.x + r.w - b, r.y);
  blitRegion(buffer, atlas, cell.x, cy1, b, b, r.x, r.y + r.h - b);
  blitRegion(buffer, atlas, cx1, cy1, b, b, r.x + r.w - b, r.y + r.h - b);
  // Edges between the corners.
  copyStripHorizontal(buffer, atlas, cell.x + b, cell.y, stripW, b, r.x + b, r.x + r.w - b, r.y);
  copyStripHorizontal(buffer, atlas, cell.x + b, cy1, stripW, b, r.x + b, r.x + r.w - b, r.y + r.h - b);
  copyStripVertical(buffer, atlas, cell.x, cell.y + b, b, stripH, r.x, r.y + b, r.y + r.h - b);
  copyStripVertical(buffer, atlas, cx1, cell.y + b, b, stripH, r.x + r.w - b, r.y + b, r.y + r.h - b);
}

/** Floor/rug fixture dispatcher for a layout fixture floor zone. */
export function paintFloorFixture(
  buffer: PixelBuffer,
  images: WorldBakedImages,
  fixture: FloorZoneFixture
): void {
  const rect = roundRect(fixture.rect);
  switch (fixture.kind) {
    case "wood":
      paintWoodFloor(buffer, images, rect);
      return;
    case "terrazzo":
      paintTerrazzoFloor(buffer, images, rect);
      return;
    case "carpet":
      paintCarpetFloor(buffer, images, rect, fixture.theme);
      return;
    case "rug":
      paintRug(buffer, images, rect, fixture.theme, (fixture.pattern ?? "weave") as RugPattern);
      return;
    case "paver":
      paintPaverFloor(buffer, rect);
      return;
    default:
      throw new RangeError(MAP_RUNTIME_ERRORS.unsupportedFloorKind(fixture.kind));
  }
}

// Wall facades.

function blitPanelRow(
  dst: PixelBuffer,
  panel: PixelBuffer,
  destX: number,
  width: number,
  srcRow: number,
  destY: number
): void {
  const tileW = WALL_PANEL_STRIP.w;
  for (let x = 0; x < width; x += tileW) {
    const w = Math.min(tileW, width - x);
    blitRegion(dst, panel, 0, srcRow, w, 1, destX + x, destY, { skipTransparent: true });
  }
}

/** Paint a horizontal 3/4 wall face strip of arbitrary height using the baked
 * 64×32 wall-panel bands: header (outline/highlight/cap/shade) + repeated
 * central face rows + baseboard/contact-shadow footer. */
export function paintTallFaceStrip(
  dst: PixelBuffer,
  images: WorldBakedImages,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0) return;
  const panel = requireWorldImage(images, "wallPanel");
  if (panel.width !== WALL_PANEL_STRIP.w || panel.height !== WALL_PANEL_STRIP.h) {
    throw new RangeError(
      MAP_RUNTIME_ERRORS.bakedWallPanelSize(
        WALL_PANEL_STRIP.w,
        WALL_PANEL_STRIP.h,
        panel.width,
        panel.height
      )
    );
  }
  const xi = Math.round(x);
  const yi = Math.round(y);
  const w = Math.round(width);
  const h = Math.round(height);
  const faceStart = WALL_PANEL_BANDS.face[0];
  const faceEnd = WALL_PANEL_BANDS.face[1];
  const faceRows = faceEnd - faceStart + 1;
  const footerStart = WALL_PANEL_BANDS.base[0];
  const footerH = panel.height - footerStart;
  const headerH = faceStart;
  if (h <= headerH + footerH) {
    // Very short strips fall back to compact cap/base rows from the panel.
    for (let row = 0; row < h; row++) {
      blitPanelRow(dst, panel, xi, w, Math.min(panel.height - 1, row), yi + row);
    }
    return;
  }
  for (let row = 0; row < headerH; row++) {
    blitPanelRow(dst, panel, xi, w, row, yi + row);
  }
  const middleH = h - headerH - footerH;
  for (let row = 0; row < middleH; row++) {
    blitPanelRow(dst, panel, xi, w, faceStart + (row % faceRows), yi + headerH + row);
  }
  for (let row = 0; row < footerH; row++) {
    blitPanelRow(dst, panel, xi, w, footerStart + row, yi + h - footerH + row);
  }
}

/** Raised south-facing wall strip: vertically flipped wall-panel bands so the
 * inner floor edge carries the contact shadow/baseboard while the outer edge
 * gets the same outline/highlight/cap header as the tall north wall. Reuses the
 * baked wall panel tile patterns so every wall has one visual language. */
export function paintSouthFaceStrip(
  dst: PixelBuffer,
  images: WorldBakedImages,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  if (width <= 0 || height <= 0) return;
  const panel = requireWorldImage(images, "wallPanel");
  if (panel.width !== WALL_PANEL_STRIP.w || panel.height !== WALL_PANEL_STRIP.h) {
    throw new RangeError(
      MAP_RUNTIME_ERRORS.bakedWallPanelSize(
        WALL_PANEL_STRIP.w,
        WALL_PANEL_STRIP.h,
        panel.width,
        panel.height
      )
    );
  }
  const xi = Math.round(x);
  const yi = Math.round(y);
  const w = Math.round(width);
  const h = Math.round(height);
  const faceStart = WALL_PANEL_BANDS.face[0];
  const faceEnd = WALL_PANEL_BANDS.face[1];
  const faceRows = faceEnd - faceStart + 1;
  const headerH = faceStart; // 0..5 (outline/highlight/cap/shade)
  const footerH = panel.height - WALL_PANEL_BANDS.base[0]; // 6 (base/shadow rows)
  if (h < headerH + footerH) {
    // Compact short band fallback: mirror the panel row order directly.
    for (let row = 0; row < h; row++) {
      blitPanelRow(dst, panel, xi, w, Math.max(0, panel.height - 1 - row), yi + row);
    }
    return;
  }
  // Inner (top) baseboard + contact shadows: reversed footer rows 31..26.
  for (let row = 0; row < footerH; row++) {
    blitPanelRow(dst, panel, xi, w, panel.height - 1 - row, yi + row);
  }
  // Middle tiled wall face, mirrored vertically.
  const middleH = h - headerH - footerH;
  for (let row = 0; row < middleH; row++) {
    blitPanelRow(dst, panel, xi, w, faceEnd - (row % faceRows), yi + footerH + row);
  }
  // Outer (bottom) outline/highlight/cap header: reversed rows 5..0.
  for (let row = 0; row < headerH; row++) {
    blitPanelRow(dst, panel, xi, w, headerH - 1 - row, yi + h - headerH + row);
  }
}

/** Legacy low cutaway helper retained for API compatibility (flat compact wall
 * band using the shared wall material tokens). New room/frame walls use the
 * baked-panel flipped strip above. */
export function paintCutawayWallRun(dst: PixelBuffer, x: number, y: number, width: number): void {
  const w = Math.round(width);
  if (w <= 0) return;
  const xi = Math.round(x);
  const yi = Math.round(y);
  const h = SOUTH_CUTAWAY_HEIGHT;
  fillRect(dst, xi, yi, w, h, packToken("ink"));
  if (w > 4) {
    fillRect(dst, xi + 2, yi + 2, w - 4, h - 4, packToken("wallFace"));
    fillRect(dst, xi + 2, yi + 2, w - 4, 3, packToken("wallCap"));
    fillRect(dst, xi + 2, yi + h - 5, w - 4, 3, packToken("wallBase"));
  }
}

/** Thick raised side wall band (SIDE_WALL_WIDTH cols) with the same outer cap,
 * face masonry courses, inner shadow and baseboard language as the baked wall
 * panel; every pixel stays inside its wall strip. */
export function paintSideWallBand(
  dst: PixelBuffer,
  x: number,
  y: number,
  height: number,
  side: "west" | "east"
): void {
  const xi = Math.round(x);
  const yi = Math.round(y);
  const h = Math.round(height);
  if (h <= 0) return;
  // Indexed by distance from the outer room edge toward the interior face.
  const bandTokens: StackToken[] = [
    "ink", "wallHighlight", "wallCap", "wallShade",
    "wallFace", "wallFace", "wallShadow", "wallBase",
  ];
  for (let row = 0; row < h; row++) {
    const gy = yi + row;
    for (let c = 0; c < SIDE_WALL_WIDTH; c++) {
      const dist = side === "west" ? c : SIDE_WALL_WIDTH - 1 - c;
      let tok = bandTokens[Math.min(dist, bandTokens.length - 1)];
      if (dist === 2) {
        // Cream cap blocks with subtle block seams every 10px.
        if (gy % 10 === 0) tok = "wallShade";
        else if (gy % 10 === 1) tok = "wallHighlight";
      } else if (dist === 4 || dist === 5) {
        // Staggered masonry/tile courses across the inner wall face.
        const course = gy % 12;
        const alternate = Math.floor(gy / 12) % 2 === 0;
        if (course === 0) tok = "wallShade";
        else if (((alternate ? 4 : 5) === dist) && course >= 6) tok = "wallShadow";
        else tok = "wallFace";
      }
      fillRect(dst, xi + c, gy, 1, 1, packToken(tok));
    }
  }
}

/** Rooms whose south wall should be omitted because either another room's tall
 * north wall shares that horizontal wall or the room sits flush against the
 * outer south frame wall (which paints one continuous tall wall panel). */
export function omittedSouthWallRooms(doc: MapDoc): Set<string> {
  const wt = doc.wallThickness;
  const out = new Set<string>();
  const hasOuterBars = !!doc.bars && doc.bars.length > 0;
  const outerSouthY = hasOuterBars ? innerBounds(doc).maxY : Number.POSITIVE_INFINITY;
  for (const a of doc.rooms) {
    const aSouth = Math.round(a.y + a.h);
    if (hasOuterBars && Number.isFinite(outerSouthY) && aSouth >= outerSouthY - 1) {
      out.add(a.id);
      continue;
    }
    for (const b of doc.rooms) {
      if (a === b) continue;
      const xOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      if (xOverlap > 0 && Math.abs(b.y - (a.y + a.h) - wt) <= 1) {
        out.add(a.id);
        break;
      }
    }
  }
  return out;
}

/** Paint the 3/4 walls of one room, cutting all four door gaps from centred
 * `doorW`. North walls and side strips stay inside the room rect; non-shared
 * south walls paint outward directly below the 7px south cap (`y + h + wt..
 * y + h + wt + 40`, matching how a shared lower room's north wall sits below
 * its upper neighbour) so every room of the same type keeps identical visible
 * floor size and corner props never sit on top of the south wall. */
export function paintRoomWalls(
  buffer: PixelBuffer,
  room: Room,
  images: WorldBakedImages,
  opts: { omitSouth?: boolean; wallThickness?: number } = {}
): void {
  const x = Math.round(room.x);
  const y = Math.round(room.y);
  const w = Math.round(room.w);
  const h = Math.round(room.h);
  if (w <= 0 || h <= 0) return;
  const side = asDoorSide(room.door);
  const northH = Math.min(h, northFaceHeight(room.kind, room.northFace));
  const omitSouth = !!opts.omitSouth;
  const wt = Math.max(0, Math.round(opts.wallThickness ?? 7));
  const southH = omitSouth ? 0 : SOUTH_CUTAWAY_HEIGHT;
  const southY = y + h + wt;

  const multi = Array.isArray(room.doors) && room.doors.length > 0;
  // North tall back wall.
  for (const [sx, sw] of multi
    ? splitSpanMany(x, w, roomGaps(room, "north", x, w))
    : splitSpan(x, w, side === "north" ? centredGap(x, w, room.doorW) : undefined)) {
    paintTallFaceStrip(buffer, images, sx, y, sw, northH);
  }

  // Non-shared exterior south wall: reuse the upright 40px tall wall-panel
  // asset directly below the 7px south cap with exact centred door gap cut.
  if (!omitSouth && southH > 0) {
    for (const [sx, sw] of multi
      ? splitSpanMany(x, w, roomGaps(room, "south", x, w))
      : splitSpan(x, w, side === "south" ? centredGap(x, w, room.doorW) : undefined)) {
      paintTallFaceStrip(buffer, images, sx, southY, sw, southH);
    }
  }

  // East/west side strips run from the north wall base all the way to the
  // room's south floor boundary `y + h`.
  const sideTop = y + northH;
  const sideBottom = y + h;
  const sideH = sideBottom - sideTop;
  if (sideH > 0) {
    const westGaps = multi
      ? roomGaps(room, "west", y, h).map((g) => clipGapToRange(g, sideTop, sideH))
      : side === "west"
        ? [clipGapToRange(centredGap(y, h, room.doorW), sideTop, sideH)]
        : [];
    const eastGaps = multi
      ? roomGaps(room, "east", y, h).map((g) => clipGapToRange(g, sideTop, sideH))
      : side === "east"
        ? [clipGapToRange(centredGap(y, h, room.doorW), sideTop, sideH)]
        : [];
    for (const [sy, sh] of splitSpanMany(sideTop, sideH, westGaps)) {
      paintSideWallBand(buffer, x, sy, sh, "west");
    }
    for (const [sy, sh] of splitSpanMany(sideTop, sideH, eastGaps)) {
      paintSideWallBand(buffer, x + w - SIDE_WALL_WIDTH, sy, sh, "east");
    }
  }
}

function clipGapToRange(
  gap: { start: number; end: number },
  rangeStart: number,
  rangeLength: number
): { start: number; end: number } {
  return {
    start: Math.max(rangeStart, gap.start),
    end: Math.min(rangeStart + rangeLength, gap.end),
  };
}

/** Deduplicated painted perimeter wall caps (outer frame bars excluded; rooms
 * that meet at a shared wall contribute the same 7px cap rect only once). Also
 * includes the 7px vertical framing pillars flanking outward 40px south walls
 * so exterior south walls match the crisp frame of north room faces. */
export function structuralWallRects(doc: MapDoc): Rect[] {
  const wt = doc.wallThickness;
  const barKeys = new Set((doc.bars ?? []).map(rectKey));
  const omitSouth = omittedSouthWallRooms(doc);
  const seen = new Set<string>();
  const out: Rect[] = [];
  const push = (x: number, y: number, w: number, h: number) => {
    if (w <= 0 || h <= 0) return;
    const r = { x, y, w, h };
    const key = rectKey(r);
    if (barKeys.has(key) || seen.has(key)) return;
    seen.add(key);
    out.push(r);
  };
  for (const rt of doc.rooms) {
    const { x, y, w, h } = rt;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const d = rt.doorW / 2;
    if (Array.isArray(rt.doors) && rt.doors.length > 0) {
      for (const [gx, gw] of splitSpanMany(x - wt, w + 2 * wt, roomGaps(rt, "north", x, w))) {
        push(gx, y - wt, gw, wt);
      }
      for (const [gx, gw] of splitSpanMany(x - wt, w + 2 * wt, roomGaps(rt, "south", x, w))) {
        push(gx, y + h, gw, wt);
      }
      for (const [gy, gh] of splitSpanMany(y, h, roomGaps(rt, "west", y, h))) {
        push(x - wt, gy, wt, gh);
      }
      for (const [gy, gh] of splitSpanMany(y, h, roomGaps(rt, "east", y, h))) {
        push(x + w, gy, wt, gh);
      }
      for (const [sy, sh] of splitSpanMany(y + northFaceHeight(rt.kind, rt.northFace), h - northFaceHeight(rt.kind, rt.northFace), roomGaps(rt, "west", y, h))) {
        push(x - wt, sy, wt, sh);
      }
      for (const [sy, sh] of splitSpanMany(y + northFaceHeight(rt.kind, rt.northFace), h - northFaceHeight(rt.kind, rt.northFace), roomGaps(rt, "east", y, h))) {
        push(x + w, sy, wt, sh);
      }
    } else {
      if (rt.door === "north") {
        push(x - wt, y - wt, cx - d - (x - wt), wt);
        push(cx + d, y - wt, x + w + wt - (cx + d), wt);
      } else {
        push(x - wt, y - wt, w + 2 * wt, wt);
      }
      if (rt.door === "south") {
        push(x - wt, y + h, cx - d - (x - wt), wt);
        push(cx + d, y + h, x + w + wt - (cx + d), wt);
      } else {
        push(x - wt, y + h, w + 2 * wt, wt);
      }
      if (rt.door === "west") {
        push(x - wt, y, wt, cy - d - y);
        push(x - wt, cy + d, wt, y + h - (cy + d));
      } else {
        push(x - wt, y, wt, h);
      }
      if (rt.door === "east") {
        push(x + w, y, wt, cy - d - y);
        push(x + w, cy + d, wt, y + h - (cy + d));
      } else {
        push(x + w, y, wt, h);
      }
    }
    if (!omitSouth.has(rt.id)) {
      // Side framing pillars beside the outward 40px south wall face.
      push(x - wt, y + h + wt, wt, SOUTH_CUTAWAY_HEIGHT);
      push(x + w, y + h + wt, wt, SOUTH_CUTAWAY_HEIGHT);
    }
  }
  for (const seg of doc.wallSegments ?? []) {
    push(seg.x, seg.y, seg.w, seg.h);
  }
  return out;
}

function rectKey(r: { x: number; y: number; w: number; h: number }): string {
  return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.w)},${Math.round(r.h)}`;
}

export function paintStructuralSlabs(buffer: PixelBuffer, doc: MapDoc): void {
  const ink = packToken("ink");
  const shade = packToken("wallShade");
  for (const wall of structuralWallRects(doc)) {
    const r = roundRect(wall);
    if (r.w <= 0 || r.h <= 0) continue;
    if (r.w >= 3 && r.h >= 3) {
      fillRect(buffer, r.x, r.y, r.w, r.h, ink);
      fillRect(buffer, r.x + 1, r.y + 1, r.w - 2, r.h - 2, shade);
    } else {
      fillRect(buffer, r.x, r.y, r.w, r.h, ink);
    }
  }
}

/** Outer frame 3/4 walls inside the outer frame bars (never cast onto the
 * inner walkable floor or corridors). */
export function paintOuterFrameWalls(
  buffer: PixelBuffer,
  doc: MapDoc,
  images: WorldBakedImages
): void {
  if (!doc.bars || doc.bars.length === 0) return;
  const inner = innerBounds(doc);
  if (!Number.isFinite(inner.minX) || !Number.isFinite(inner.maxX)) return;
  const width = inner.maxX - inner.minX;
  const height = inner.maxY - inner.minY;
  if (width <= 0 || height <= 0) return;
  // Tall top/back face sits in the top frame band, ending at the floor edge.
  const topH = Math.min(OUTER_TOP_FACE_HEIGHT, inner.minY);
  const topY = inner.minY - topH;
  if (topH > 0) {
    paintTallFaceStrip(buffer, images, inner.minX, topY, width, topH);
  }
  // Continuous tall upright south frame wall inside the southern frame bar.
  paintTallFaceStrip(buffer, images, inner.minX, inner.maxY, width, SOUTH_CUTAWAY_HEIGHT);
  // Single structural outer west/east rails running full height from the north
  // wall header through the south wall footer, closing all four corners and
  // matching interior room caps without doubling flush room side bands.
  const wt = Math.max(1, Math.round(doc.wallThickness));
  const railH = inner.maxY + SOUTH_CUTAWAY_HEIGHT - topY;
  const ink = packToken("ink");
  const shade = packToken("wallShade");
  for (const rx of [inner.minX - wt, inner.maxX]) {
    if (wt >= 3 && railH >= 3) {
      fillRect(buffer, rx, topY, wt, railH, ink);
      fillRect(buffer, rx + 1, topY + 1, wt - 2, railH - 2, shade);
    } else {
      fillRect(buffer, rx, topY, wt, railH, ink);
    }
  }
}

// Fixtures, decals and shadows.

/** Draw a baked wall fixture inside its fixture rect, clamped to its room
 * (or an explicit clip rect when mounted on the shared outer north wall). */
export function paintWallFixture(
  buffer: PixelBuffer,
  images: WorldBakedImages,
  prop: PropFixture,
  room?: Room,
  clipOverride?: Rect
): boolean {
  const resolved = resolveWallArt(prop.object, prop.variant);
  if (!resolved) return false;
  const image = images[resolved.image];
  if (!image) return false; // contextual-lazy asset not loaded yet: skip cleanly
  const r = roundRect(prop.rect);
  const clip = clipOverride ?? (room ? clipToRoom(room) : undefined);
  if (resolved.cell) {
    const c = resolved.cell;
    if (c.x + c.w > image.width || c.y + c.h > image.height) {
      throw new RangeError(
        MAP_RUNTIME_ERRORS.wallArtOutOfBounds(prop.object, prop.variant ?? "?")
      );
    }
    if (resolved.image === "wallLife" && (image.width !== WALL_LIFE_ATLAS.width || image.height !== WALL_LIFE_ATLAS.height)) {
      throw new RangeError(
        MAP_RUNTIME_ERRORS.wallLifeAtlasSize(WALL_LIFE_ATLAS.width, WALL_LIFE_ATLAS.height)
      );
    }
    if (resolved.image === "boardVariants" && (image.width !== BOARD_VARIANTS_ATLAS.width || image.height !== BOARD_VARIANTS_ATLAS.height)) {
      throw new RangeError(
        MAP_RUNTIME_ERRORS.boardVariantsAtlasSize(
          BOARD_VARIANTS_ATLAS.width,
          BOARD_VARIANTS_ATLAS.height
        )
      );
    }
    if (c.w !== prop.rect.w || c.h !== prop.rect.h) {
      throw new RangeError(
        MAP_RUNTIME_ERRORS.wallArtSizeMismatch(
          prop.object,
          prop.variant ?? "?",
          c.w,
          c.h,
          prop.id,
          prop.rect.w,
          prop.rect.h
        )
      );
    }
    blitRegion(buffer, image, c.x, c.y, c.w, c.h, r.x, r.y, {
      skipTransparent: true,
      clip,
    });
    return true;
  }
  blitRegion(buffer, image, 0, 0, image.width, image.height, r.x, r.y, {
    skipTransparent: true,
    clip,
  });
  return true;
}

function clipToRoom(room: Room): Rect {
  const x = Math.round(room.x);
  const y = Math.round(room.y);
  return { x, y, w: Math.round(room.x + room.w) - x, h: Math.round(room.y + room.h) - y };
}

/** Stamp a 32×32 floor decal cell from the baked signage sheet. */
export function paintDecal(
  buffer: PixelBuffer,
  images: WorldBakedImages,
  id: DecalId,
  x: number,
  y: number,
  opts: { centre?: boolean } = {}
): void {
  const sheet = requireWorldImage(images, "signage");
  const cell = DECAL_CELLS[id];
  if (!cell) throw new RangeError(MAP_RUNTIME_ERRORS.unknownDecalId(id));
  const dx = opts.centre ? Math.round(x - cell.w / 2) : Math.round(x);
  const dy = opts.centre ? Math.round(y - cell.h / 2) : Math.round(y);
  blitRegion(buffer, sheet, cell.x, cell.y, cell.w, cell.h, dx, dy, { skipTransparent: true });
}

/** Backdrop-only ground contact shadow: a hard-pixel checker-dithered ellipse
 * in the shared `shadow` token, shifted a pixel down-right for the top-left
 * light. Dithering keeps the contact tone gentle on themed carpets/rugs while
 * remaining 0/255 alpha palette-locked; props never carry shadow sprites. */
export function paintGroundContactShadow(buffer: PixelBuffer, prop: PropFixture): void {
  // Every ground prop (including now passable/non-colliding seats) keeps its
  // baked contact shadow; tabletop/wall fixtures do not.
  if (prop.surface !== "ground") return;
  const r = roundRect(prop.rect);
  if (r.w <= 0 || r.h <= 0) return;
  const cx = Math.round(r.x + r.w / 2) + 1;
  const cy = Math.round(r.y + r.h / 2) + 1;
  const rx = Math.max(1, Math.round(r.w / 2)) + 1;
  const ry = Math.max(1, Math.round(r.h / 2)) + 1;
  const shadow = packToken("shadow");
  for (let dy = -ry; dy <= ry; dy++) {
    const ratio = 1 - (dy * dy) / (ry * ry + 0.2);
    const half = Math.round(rx * Math.sqrt(Math.max(0, ratio)));
    if (half <= 0) continue;
    for (let dx = -half; dx <= half; dx++) {
      if (((dx + dy) & 1) === 0) {
        setPixel(buffer, cx + dx, cy + dy, shadow);
      }
    }
  }
}

// High-level map.

export interface PaintStackBackdropOptions {
  /** Optional opaque page matte behind the map; omit for transparent margins. */
  background?: StackToken;
  contactShadows?: boolean;
  /**
   * Critical-first loading: boot-critical images only contain the wood
   * floor + wall panel. With `allowPending: true`, floors whose baked tile is
   * still lazy-pending render as a palette-locked pixel-art placeholder
   * instead of throwing; a later full repaint swaps in the real tiles.
   */
  allowPending?: boolean;
}

/** True when every baked image needed by a floor fixture is loaded. */
export function floorFixtureImagesReady(
  fixture: FloorZoneFixture,
  images: WorldBakedImages
): boolean {
  switch (fixture.kind) {
    case "wood":
      return !!images.wood;
    case "terrazzo":
      return !!images.terrazzo;
    case "carpet":
      return !!images.carpets;
    case "rug":
      return !!images.rugMotifs;
    case "paver":
      return true;
    default:
      return false;
  }
}

/**
 * Designed pixel-art skeleton placeholder for a lazy-pending floor fixture:
 * a hard 8px checker of paper/board tokens framed by wallShade, palette-locked
 * and opaque so the first playable frame stays crisp and intentional.
 */
export function paintPendingFloorPlaceholder(buffer: PixelBuffer, rect: Rect): void {
  const r = roundRect(rect);
  if (r.w <= 0 || r.h <= 0) return;
  const a = packToken("paperShade");
  const b = packToken("board");
  const edge = packToken("wallShade");
  for (let y = 0; y < r.h; y++) {
    for (let x = 0; x < r.w; x++) {
      const checker = (((x >> 3) + (y >> 3)) & 1) === 0;
      setPixel(buffer, r.x + x, r.y + y, checker ? a : b);
    }
  }
  drawRectOutline(buffer, r.x, r.y, r.w, r.h, edge);
}

export function findRoomForProp(doc: MapDoc, prop: PropFixture): Room | undefined {
  const cx = prop.rect.x + prop.rect.w / 2;
  const cy = prop.rect.y + prop.rect.h / 2;
  const contained = doc.rooms.find(
    (r) => cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h
  );
  if (contained) return contained;
  return doc.rooms.find((r) => r.id === prop.zone);
}

/**
 * Paint the complete map backdrop: layer-sorted floor/rug fixtures,
 * ground contact shadows, deduplicated structural slabs, outer frame walls,
 * inward 3/4 room facades with exact door cuts, and baked wall fixtures.
 * Decals and connecting-door landmarks stay independently composable.
 */
/** Extend each room's carpet across the doorway opening of an outward 40px
 * south wall (`y + h.. y + h + wt + SOUTH_CUTAWAY_HEIGHT`), matching how
 * north doorways carry carpet through their wall face and aligning the visual
 * threshold with the room's logical Region boundary. Uses world-space tiling
 * via `paintCarpetFloor` so the diagonal weave stays seamless across `y + h`. */
function paintSouthDoorThresholds(
  buffer: PixelBuffer,
  doc: MapDoc,
  fixtures: LayoutFixtures,
  images: WorldBakedImages,
  omitSouthRooms: Set<string>,
  opts: PaintStackBackdropOptions
): void {
  const wallT = Math.max(0, Math.round(doc.wallThickness));
  const thresholdH = wallT + SOUTH_CUTAWAY_HEIGHT;
  if (thresholdH <= 0) return;
  const carpetByRoom = new Map<string, FloorZoneFixture>();
  for (const floor of fixtures.floors) {
    if (floor.kind !== "carpet") continue;
    if (floor.roomId) carpetByRoom.set(floor.roomId, floor);
    else if (!carpetByRoom.has(floor.zone)) carpetByRoom.set(floor.zone, floor);
  }
  for (const room of doc.rooms) {
    if (asDoorSide(room.door) !== "south") continue;
    if (omitSouthRooms.has(room.id)) continue;
    const carpet = carpetByRoom.get(room.id);
    if (!carpet) continue;
    const x = Math.round(room.x);
    const y = Math.round(room.y);
    const w = Math.round(room.w);
    const h = Math.round(room.h);
    const gap = centredGap(x, w, room.doorW);
    if (!gap || gap.end <= gap.start) continue;
    const rect: Rect = { x: gap.start, y: y + h, w: gap.end - gap.start, h: thresholdH };
    if (opts.allowPending && !floorFixtureImagesReady(carpet, images)) {
      paintPendingFloorPlaceholder(buffer, rect);
    } else {
      paintCarpetFloor(buffer, images, rect, carpet.theme);
    }
  }
}

/** Paint layout-v3 free-standing partition walls (horizontal tall face + base
 * slab, or vertical wall band). Hard-pixel, palette-locked, door gaps cut. */
function paintWallSegments(
  buffer: PixelBuffer,
  doc: MapDoc,
  images: WorldBakedImages
): void {
  for (const seg of doc.wallSegments ?? []) {
    const x = Math.round(seg.x);
    const y = Math.round(seg.y);
    const w = Math.round(seg.w);
    const h = Math.round(seg.h);
    if (w <= 0 || h <= 0) continue;
    if (w >= h) {
      const faceH = Math.max(1, Math.min(h, seg.northFace ?? h));
      const gaps = (seg.doors ?? []).map((d) => ({
        start: x + w / 2 + d.offset - d.width / 2,
        end: x + w / 2 + d.offset + d.width / 2,
      }));
      for (const [sx, sw] of splitSpanMany(x, w, gaps)) {
        paintTallFaceStrip(buffer, images, sx, y, sw, faceH);
      }
    } else {
      const ink = packToken("ink");
      const shade = packToken("wallShade");
      const face = packToken("wallFace");
      const gaps = (seg.doors ?? []).map((d) => ({
        start: y + h / 2 + d.offset - d.width / 2,
        end: y + h / 2 + d.offset + d.width / 2,
      }));
      for (const [sy, sh] of splitSpanMany(y, h, gaps)) {
        fillRect(buffer, x, sy, Math.min(w, 1), sh, ink);
        fillRect(buffer, x + Math.min(w, 1), sy, Math.max(0, w - 2), sh, shade);
        if (w > 2) fillRect(buffer, x + w - Math.min(w, 1), sy, Math.min(w, 1), sh, ink);
        if (w > 1) fillRect(buffer, x + Math.min(w, 1), sy, Math.max(0, w - 2), sh, face);
      }
    }
  }
}

/** Continue a room's interior side-wall band across non-connecting E/W door
 * openings so the doorway carries the same inner bevel strip as the adjacent
 * wall while the structural slab holds the slim sliding door. Connecting doors
 * (such as the café entrance) are skipped so their threshold mat remains clear.
 * Subtle `wallShade` edge seams mark the doorway bounds. */
export function paintSideDoorThresholds(
  buffer: PixelBuffer,
  doc: MapDoc,
  fixtures: LayoutFixtures,
  opts: { onlyRoomId?: string; originX?: number; originY?: number } = {}
): void {
  const ox = Math.round(opts.originX ?? 0);
  const oy = Math.round(opts.originY ?? 0);
  const shade = packToken("wallShade");
  for (const door of fixtures.doors) {
    if (door.connecting) continue;
    if (door.side !== "west" && door.side !== "east") continue;
    if (opts.onlyRoomId && door.roomId !== opts.onlyRoomId) continue;
    const room = doc.rooms.find((r) => r.id === door.roomId);
    if (!room) continue;
    const y0 = Math.round(door.gap.y0) - oy;
    const y1 = Math.round(door.gap.y1) - oy;
    const h = y1 - y0;
    if (h <= 0) continue;
    const x =
      door.side === "west"
        ? Math.round(room.x) - ox
        : Math.round(room.x + room.w) - SIDE_WALL_WIDTH - ox;
    paintSideWallBand(buffer, x, y0, h, door.side);
    for (let c = 1; c < SIDE_WALL_WIDTH - 1; c++) {
      const px = door.side === "west" ? x + c : x + SIDE_WALL_WIDTH - 1 - c;
      setPixel(buffer, px, y0, shade);
      setPixel(buffer, px, y1 - 1, shade);
    }
  }
}

export function paintStackBackdrop(
  buffer: PixelBuffer,
  doc: MapDoc,
  fixtures: LayoutFixtures,
  images: WorldBakedImages,
  opts: PaintStackBackdropOptions = {}
): PixelBuffer {
  if (buffer.width !== doc.size.w || buffer.height !== doc.size.h) {
    throw new RangeError(
      MAP_RUNTIME_ERRORS.backdropSizeMismatch(buffer.width, buffer.height, doc.size.w, doc.size.h)
    );
  }
  if (opts.background) {
    fillRect(buffer, 0, 0, buffer.width, buffer.height, packToken(opts.background));
  }
  const floors = fixtures.floors
    .map((floor, index) => ({ floor, index }))
    .sort((a, b) => a.floor.layer - b.floor.layer || a.index - b.index);
  for (const { floor } of floors) {
    if (opts.allowPending && !floorFixtureImagesReady(floor, images)) {
      paintPendingFloorPlaceholder(buffer, floor.rect);
    } else {
      paintFloorFixture(buffer, images, floor);
    }
  }

  const omitSouthRooms = omittedSouthWallRooms(doc);
  paintSouthDoorThresholds(buffer, doc, fixtures, images, omitSouthRooms, opts);

  if (opts.contactShadows !== false) {
    for (const prop of fixtures.props) paintGroundContactShadow(buffer, prop);
  }

  paintStructuralSlabs(buffer, doc);
  paintOuterFrameWalls(buffer, doc, images);
  for (const room of doc.rooms) {
    paintRoomWalls(buffer, room, images, {
      omitSouth: omitSouthRooms.has(room.id),
      wallThickness: doc.wallThickness,
    });
  }
  paintSideDoorThresholds(buffer, doc, fixtures);
  paintWallSegments(buffer, doc, images);

  const inner = doc.bars && doc.bars.length > 0 ? innerBounds(doc) : null;
  const outerTopH =
    inner && Number.isFinite(inner.minY) ? Math.min(OUTER_TOP_FACE_HEIGHT, inner.minY) : 0;
  for (const prop of fixtures.props) {
    if (prop.surface !== "wall") continue;
    const room = findRoomForProp(doc, prop);
    const flushNorth =
      !!room && !!inner && outerTopH > 0 && room.y <= inner.minY + 0.5;
    const clip = flushNorth
      ? {
          x: Math.round(room.x),
          y: Math.round(room.y) - outerTopH,
          w: Math.round(room.x + room.w) - Math.round(room.x),
          h: Math.round(room.y + room.h) - Math.round(room.y) + outerTopH,
        }
      : undefined;
    paintWallFixture(buffer, images, prop, room, clip);
  }
  return buffer;
}

/** Convenience helper returning a fresh transparent buffer sized to a MapDoc. */
export function createBackdropBufferFor(doc: MapDoc, fill = 0): PixelBuffer {
  return createPixelBuffer(doc.size.w, doc.size.h, fill);
}


/**
 * Painted wall faces that Characters can stand behind: outer top face, tall
 * north room faces and low south room cutaways, with the exact same door-gap
 * spans as `paintRoomWalls`/`paintOuterFrameWalls`. `baseY` is the wall's
 * ground line (bottom edge); the wall plane extends upward h screen pixels.
 * Side strips are intentionally omitted: Characters walk either clear of
 * them in corridors or in front of them inside rooms, so the backdrop paint
 * already reads correctly.
 */
export function wallOccluderFaces(doc: MapDoc): WallOccluderFace[] {
  const faces: WallOccluderFace[] = [];
  if (doc.bars && doc.bars.length > 0) {
    const inner = innerBounds(doc);
    if (Number.isFinite(inner.minX) && Number.isFinite(inner.maxX)) {
      const width = inner.maxX - inner.minX;
      const topH = Math.min(OUTER_TOP_FACE_HEIGHT, inner.minY);
      if (width > 0 && topH > 0) {
        faces.push({
          x: inner.minX,
          y: inner.minY - topH,
          w: width,
          h: topH,
          baseY: inner.minY,
          kind: "outer-top",
        });
      }
    }
  }
  const wallT = Math.max(0, Math.round(doc.wallThickness));
  const omitSouthRooms = omittedSouthWallRooms(doc);
  const inner = doc.bars && doc.bars.length > 0 ? innerBounds(doc) : null;
  const innerNorth = inner && Number.isFinite(inner.minY) ? inner.minY : Number.NaN;
  for (const room of doc.rooms) {
    const x = Math.round(room.x);
    const y = Math.round(room.y);
    const w = Math.round(room.w);
    const h = Math.round(room.h);
    if (w <= 0 || h <= 0) continue;
    const side = asDoorSide(room.door);
    const northH = Math.min(h, northFaceHeight(room.kind, room.northFace));
    const northGap = side === "north" ? centredGap(x, w, room.doorW) : undefined;
    const multiNorth = Array.isArray(room.doors) && room.doors.length > 0;
    // Include the painted structural wall cap/outline above the north face
    // (y - wallT.. y, painted full room width + wallT corners) and the
    // matching corner/wall columns. Otherwise a Character behind the wall
    // still drew its face over the top structural rail.
    const fullX = x - wallT;
    const fullW = w + 2 * wallT;
    if (northH > 0) {
      // Rooms flush with the outer north frame share rows y-wallT..y with the
      // outer-top face (baseY=inner.minY). Omitting the cap rows here keeps
      // their shallower outer depth instead of overwriting it with this
      // room's deeper base line.
      const flushNorth = Number.isFinite(innerNorth) && y <= innerNorth + 0.5;
      const faceY = flushNorth ? y : y - wallT;
      const faceH = flushNorth ? northH : northH + wallT;
      const northSpans = multiNorth
        ? // Split full padded width with room-door gaps (legacy anchors stay
          // byte-identical for v2 rooms).
          splitSpanMany(x, w, roomGaps(room, "north", x, w)).map(([sx, sw]) => [sx, sw] as [number, number])
        : splitSpan(fullX, fullW, northGap);
      for (const [sx, sw] of northSpans) {
        if (sw > 0) {
          faces.push({
            x: sx,
            y: faceY,
            w: sw,
            h: faceH,
            baseY: y + northH,
            kind: "room-north",
            roomId: room.id,
          });
        }
      }
    }
    const southH = omitSouthRooms.has(room.id) ? 0 : SOUTH_CUTAWAY_HEIGHT;
    const southGap = side === "south" ? centredGap(x, w, room.doorW) : undefined;
    if (southH > 0) {
      for (const [sx, sw] of multiNorth
        ? splitSpanMany(x, w, roomGaps(room, "south", x, w))
        : splitSpan(fullX, fullW, southGap)) {
        if (sw > 0) {
          faces.push({
            x: sx,
            y: y + h,
            w: sw,
            h: southH + wallT,
            baseY: y + h + wallT + southH,
            kind: "room-south",
            roomId: room.id,
          });
        }
      }
    }
  }
  for (const seg of doc.wallSegments ?? []) {
    const x = Math.round(seg.x);
    const y = Math.round(seg.y);
    const w = Math.round(seg.w);
    const h = Math.round(seg.h);
    if (w < h || w <= 0) continue;
    const faceH = Math.max(1, Math.min(h, seg.northFace ?? h));
    faces.push({
      x,
      y: y - faceH,
      w,
      h: faceH,
      baseY: y,
      kind: "room-north",
      roomId: seg.id,
    });
  }
  return faces;
}
