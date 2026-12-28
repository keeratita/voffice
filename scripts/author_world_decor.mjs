#!/usr/bin/env node
// Original wall-life + board-variant atlas authoring.
//
// Authors logical token grids for the world baked wall-life and board-variant artifacts and writes
// them as checked-in token recipes under `art/masters/world/recipes/`, then
// delegates materialisation to `scripts/world_masters.mjs`.
//
//   node scripts/author_world_decor.mjs --write
//   node scripts/author_world_decor.mjs --check
//
// All artwork here is original vOffice pixel composition using existing
// world-shared tokens only: clock, pinboard, framed prints, wall shelf,
// original word plaques (ESPRESSO / ALL HANDS / FOCUS), plus whiteboard and
// menu-board content moods. No reference pixels/logos/wordmarks are used.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MANIFEST_PATH,
  RECIPE_SCHEMA,
  WORLD_DIR,
  encodeRecipe,
  recipePathFor,
  writeWorldMasters,
} from "./world_masters.mjs";

const prettyJsonForAuthoring = (value) => `${JSON.stringify(value, null, 1)}\n`;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
export const WALL_LIFE_ATLAS = { width: 280, height: 64 };
export const BOARD_VARIANTS_ATLAS = { width: 280, height: 64 };

function blank(w, h) {
  return { width: w, height: h, cells: new Array(w * h).fill(null) };
}
function put(g, x, y, token) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= g.width || y >= g.height) {
    throw new Error(`pixel out of bounds (${x},${y}) in ${g.width}x${g.height}`);
  }
  g.cells[y * g.width + x] = token;
}
function fill(g, x0, y0, x1, y1, token) {
  for (let y = Math.max(0, y0); y <= Math.min(g.height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(g.width - 1, x1); x++) put(g, x, y, token);
  }
}
function clearRect(g, x0, y0, x1, y1) {
  for (let y = Math.max(0, y0); y <= Math.min(g.height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(g.width - 1, x1); x++) put(g, x, y, null);
  }
}
function frame(g, x0, y0, x1, y1, token) {
  fill(g, x0, y0, x1, y0, token);
  fill(g, x0, y1, x1, y1, token);
  fill(g, x0, y0, x0, y1, token);
  fill(g, x1, y0, x1, y1, token);
}
function line(g, x0, y0, x1, y1, token) {
  // Hard-pixel integer line (DDA) for clock hands/connectors.
  let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  while (true) {
    if (x >= 0 && y >= 0 && x < g.width && y < g.height) put(g, x, y, token);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
}
function text3x5(g, x0, y0, text, token, spacing = 1) {
  const glyphs = {
    A: ["010", "101", "111", "101", "101"],
    C: ["111", "100", "100", "100", "111"],
    D: ["110", "101", "101", "101", "110"],
    E: ["111", "100", "110", "100", "111"],
    F: ["111", "100", "110", "100", "100"],
    H: ["101", "101", "111", "101", "101"],
    L: ["100", "100", "100", "100", "111"],
    N: ["101", "111", "111", "111", "101"],
    O: ["111", "101", "101", "101", "111"],
    P: ["111", "101", "111", "100", "100"],
    R: ["110", "101", "110", "101", "101"],
    S: ["111", "100", "111", "001", "111"],
    U: ["101", "101", "101", "101", "111"],
    " ": ["000", "000", "000", "000", "000"],
  };
  let x = x0;
  for (const ch of text) {
    const rows = glyphs[ch];
    if (!rows) throw new Error(`no 3x5 glyph for ${ch}`);
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < 3; gx++) if (rows[gy][gx] === "1") put(g, x + gx, y0 + gy, token);
    }
    x += 3 + spacing;
  }
  return x - spacing - x0;
}

/* ----------------------------- wall pieces -------------------------------- */

function wallClock(minutesAngle) {
  const g = blank(24, 24);
  const c = 11.5;
  for (let y = 0; y < 24; y++) {
    for (let x = 0; x < 24; x++) {
      const dx = x - c, dy = y - c;
      const r = Math.hypot(dx, dy);
      if (r <= 10.4 && r > 9.0) put(g, x, y, (dx < -1 && dy < -1) ? "brassHi" : "ink");
      else if (r <= 9.0) put(g, x, y, "board");
      else if (r <= 9.8) put(g, x, y, "ink");
    }
  }
  // subtle inner rim shade and paper dial
  for (let y = 2; y < 22; y++) for (let x = 2; x < 22; x++) {
    const r = Math.hypot(x - c, y - c);
    if (r <= 8.1) put(g, x, y, (r > 7.3 && x > 12 && y > 12) ? "boardShade" : "paper");
  }
  for (let y = 1; y < 23; y++) for (let x = 1; x < 23; x++) {
    const r = Math.hypot(x - c, y - c);
    if (r <= 10.4 && r > 9.6) put(g, x, y, "ink");
  }
  // hour ticks every 3h (12/3/6/9) in wallBase/ink, smaller ticks at other hours
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const rt = i % 3 === 0 ? 6.7 : 7.4;
    const tx = Math.round(12 + Math.sin(a) * rt - 0.5);
    const ty = Math.round(12 - Math.cos(a) * rt - 0.5);
    if (tx >= 0 && ty >= 0 && tx < 24 && ty < 24) {
      put(g, tx, ty, i % 3 === 0 ? "ink" : "wallBase");
      if (i % 3 === 0) { put(g, tx + (i === 0 ? 0 : 0), ty + (i === 0 ? 1 : 0), "ink"); }
    }
  }
  // hands: fixed 10:10 or 02:35
  if (minutesAngle === "morning") {
    // 10:10 — hour hand toward 10, minute hand toward 2
    line(g, 12, 12, 8, 9, "ink");
    line(g, 11, 12, 8, 10, "ink");
    line(g, 12, 12, 16, 8, "ink");
    line(g, 11, 11, 6, 8, "brassDark");
    // thin minute hand offset
    line(g, 12, 11, 17, 8, "ink");
  } else {
    // 02:35 — hour toward 2/3, minute toward 7
    line(g, 12, 12, 15, 9, "ink");
    line(g, 12, 13, 16, 9, "ink");
    line(g, 12, 12, 8, 17, "ink");
    line(g, 11, 12, 8, 17, "ink");
    line(g, 12, 12, 6, 19, "coralFront");
  }
  put(g, 11, 11, "brass");
  put(g, 12, 12, "brass");
  return g;
}

function pinboardVariant(kind) {
  const g = blank(40, 26);
  // frame: appear planted 1px inset, espresso outline, turned timber
  frame(g, 0, 0, 39, 25, "ink");
  fill(g, 1, 1, 38, 24, "wood");
  frame(g, 1, 1, 38, 24, "woodFront");
  frame(g, 2, 2, 37, 23, "woodHi");
  fill(g, 3, 3, 36, 22, "sand");
  // corner brass tacks
  for (const [x, y] of [[2, 2], [37, 2], [2, 23], [37, 23]]) put(g, x, y, "brass");
  // slight cork fleck texture (deterministic sparse)
  for (const [x, y] of [[8, 8], [17, 19], [25, 6], [31, 14], [29, 21], [13, 5]]) put(g, x, y, "sandDark");
  if (kind === "notes") {
    const notes = [
      [6, 5, 9, 8, "amberHi", "ink"],
      [18, 4, 10, 8, "mintHi", "sageDark"],
      [31, 7, 5, 9, "coralHi", "coralFront"],
      [8, 15, 9, 7, "paper", "blueFront"],
      [20, 15, 9, 8, "blueHi", "blueFront"],
      [31, 17, 5, 6, "amberHi", "brassDark"],
    ];
    for (const [x, y, w, h, bg, ink] of notes) {
      fill(g, x, y, x + w - 1, y + h - 1, bg);
      put(g, x, y, "ink");
      fill(g, x + 2, y + 2, x + w - 3, y + 2, ink);
      fill(g, x + 2, y + 4, Math.max(x + 2, x + w - 4), y + 4, "ink");
      fill(g, x + 2, y + 6, Math.max(x + 2, x + w - 5), y + 6, "ink");
      put(g, x + Math.floor(w / 2), y, "ink");
    }
    // short string / reminder strip
    fill(g, 18, 22, 32, 22, "board");
    put(g, 18, 22, "ink");
    put(g, 32, 22, "ink");
  } else {
    // studio mood swatches + pinned sketch cards
    const swatches = ["blueHi", "coralHi", "mintHi", "amberHi", "sandHi", "rose"];
    swatches.forEach((tok, i) => {
      fill(g, 5 + i * 5, 6, 8 + i * 5, 10, tok);
      put(g, 6 + i * 5, 5, "ink");
    });
    fill(g, 6, 14, 18, 21, "paper");
    frame(g, 6, 14, 18, 21, "ink");
    fill(g, 9, 17, 15, 17, "woodFront");
    fill(g, 9, 19, 13, 19, "wallShade");
    fill(g, 22, 5, 30, 13, "boardShade");
    frame(g, 22, 5, 30, 13, "paper");
    fill(g, 24, 8, 28, 8, "sage");
    fill(g, 24, 10, 27, 10, "sageDark");
    fill(g, 21, 15, 35, 22, "board");
    frame(g, 21, 15, 35, 22, "ink");
    fill(g, 24, 18, 32, 18, "coralFront");
    fill(g, 24, 20, 31, 20, "blueFront");
    put(g, 24, 16, "ink");
    put(g, 34, 18, "ink");
    // little photo card
    fill(g, 32, 5, 35, 8, "coralHi");
    frame(g, 32, 5, 35, 8, "ink");
  }
  return g;
}

function framedPrint(kind) {
  const g = blank(20, 28);
  frame(g, 0, 0, 19, 27, "ink");
  frame(g, 1, 1, 18, 26, "brassDark");
  frame(g, 2, 2, 17, 25, "woodFront");
  frame(g, 3, 3, 16, 24, "board");
  fill(g, 4, 4, 15, 23, "paper");
  if (kind === "blueprint") {
    fill(g, 4, 4, 15, 23, "blueHi");
    fill(g, 5, 5, 14, 22, "blue");
    // original mini floor-plan abstraction: wall/room blocks + arterial line
    const rooms = [
      [6, 7, 9, 11], [11, 7, 14, 10], [6, 13, 8, 17],
      [10, 12, 14, 16], [7, 19, 13, 21],
    ];
    for (const [x0, y0, x1, y1] of rooms) {
      frame(g, x0, y0, x1, y1, "paper");
      fill(g, x0 + 1, y0 + 1, x1 - 1, y1 - 1, "blueFront");
    }
    fill(g, 9, 10, 12, 12, "board");
    line(g, 8, 16, 12, 16, "coralHi");
    put(g, 12, 14, "amber");
    put(g, 13, 19, "brass");
    fill(g, 6, 18, 8, 18, "sageHi");
    // scale ticks along bottom
    for (const x of [6, 8, 10, 12, 14]) put(g, x, 23, "ink");
  } else if (kind === "botanical") {
    fill(g, 4, 4, 15, 23, "board");
    // stem + paired leaves in original sage study
    line(g, 10, 22, 10, 7, "sageDark");
    const leaves = [
      [7, 15, 9, 17, "sage"], [11, 12, 13, 14, "sage"],
      [6, 9, 8, 11, "sageHi"], [12, 7, 14, 9, "sage"],
      [8, 18, 11, 20, "sageFront"],
    ];
    for (const [x0, y0, x1, y1, tok] of leaves) fill(g, x0, y0, x1, y1, tok);
    fill(g, 9, 5, 11, 7, "coralHi");
    put(g, 10, 6, "amberHi");
    fill(g, 13, 21, 15, 22, "sageDark");
    put(g, 6, 21, "sageDark");
  } else if (kind === "arches") {
    fill(g, 5, 5, 14, 22, "board");
    // stacked arches with sunset token
    fill(g, 9, 6, 10, 6, "amberHi");
    for (const [x0, w, top, tok] of [[6, 9, 9, "wallShade"], [7, 7, 12, "coralHi"], [8, 5, 15, "blueFront"]]) {
      fill(g, x0, top, x0 + w - 1, 21, tok);
      clearRect(g, x0 + 1, top + 1, x0 + w - 2, 21);
      fill(g, x0, 21, x0 + w - 1, 21, tok);
    }
    fill(g, 5, 22, 14, 23, "woodFront");
    fill(g, 9, 18, 10, 21, "brass");
    put(g, 6, 20, "sage");
    put(g, 13, 20, "sage");
  } else {
    // espresso still-life: cup, saucer, steam curls, beans
    fill(g, 5, 16, 14, 22, "board");
    fill(g, 4, 21, 15, 22, "wood");
    fill(g, 7, 14, 12, 19, "board");
    fill(g, 8, 15, 11, 16, "woodFront");
    fill(g, 8, 16, 11, 16, "woodDark");
    fill(g, 8, 17, 11, 17, "woodFront");
    fill(g, 13, 16, 14, 17, "board");
    fill(g, 13, 15, 13, 19, "boardShade");
    // steam wisps (stair steps)
    for (const [x, y] of [[9, 13], [9, 12], [10, 11], [10, 10], [11, 10], [11, 8], [12, 8]]) put(g, x, y, "boardShade");
    // beans / leaves around base
    for (const [x, y] of [[6, 18], [7, 19], [6, 20], [13, 20], [14, 19]]) put(g, x, y, "woodFront");
    put(g, 9, 20, "sage");
    put(g, 10, 20, "sageHi");
  }
  // mat corner ticks + glint
  put(g, 4, 4, "brassHi");
  put(g, 15, 23, "brassDark");
  return g;
}

function wallShelf(kind) {
  const g = blank(44, 14);
  // timber ledge with highlight/dark under-edge + brass brackets
  fill(g, 7, 10, 36, 11, "wood");
  fill(g, 7, 10, 36, 10, "woodHi");
  fill(g, 7, 11, 36, 11, "woodFront");
  fill(g, 8, 12, 10, 12, "brass");
  fill(g, 33, 12, 35, 12, "brass");
  put(g, 8, 13, "ink");
  put(g, 35, 13, "ink");
  if (kind === "jars") {
    // jars with contents and lids
    for (const [x, w, h, fillTok, lid] of [
      [11, 5, 8, "amber", "woodFront"],
      [17, 4, 6, "paper", "brassDark"],
      [22, 5, 7, "coralFront", "woodFront"],
    ]) {
      fill(g, x, 10 - h, x + w - 1, 9, "glassA");
      fill(g, x + 1, 11 - h, x + w - 2, 8, fillTok);
      fill(g, x, 10 - h, x, 9, "glassHi");
      fill(g, x, 9 - h, x + w - 1, 9 - h, lid);
      put(g, x + 1, 9 - h, "brassHi");
    }
    // stacked cups + tiny succulent
    fill(g, 29, 8, 32, 9, "board");
    fill(g, 29, 6, 32, 7, "paper");
    fill(g, 30, 4, 31, 5, "coralHi");
    fill(g, 13, 5, 16, 9, "coralFront");
    fill(g, 14, 4, 15, 4, "coralHi");
    fill(g, 13, 3, 16, 3, "sage");
    fill(g, 14, 2, 15, 2, "sageHi");
    fill(g, 12, 3, 12, 4, "sage");
    fill(g, 17, 3, 17, 4, "sage");
  } else {
    // vine pot + bottle/cup silhouettes
    fill(g, 10, 4, 15, 9, "coralFront");
    fill(g, 10, 4, 15, 4, "coralHi");
    fill(g, 11, 3, 14, 3, "sage");
    fill(g, 12, 2, 13, 2, "sageHi");
    // trailing vine over the ledge end
    for (const [x, y, t] of [[9, 6, "sage"], [8, 7, "sageHi"], [7, 7, "sage"], [6, 8, "sageHi"], [6, 9, "sage"], [5, 9, "sage"], [5, 10, "sageDark"], [5, 11, "sage"], [4, 11, "sageHi"], [4, 12, "sage"]]) {
      put(g, x, y, t);
    }
    // bottle cluster
    fill(g, 21, 5, 22, 9, "glassA");
    fill(g, 21, 7, 22, 9, "amber");
    fill(g, 21, 4, 22, 4, "woodFront");
    fill(g, 25, 6, 26, 9, "glassB");
    fill(g, 25, 8, 26, 9, "rose");
    fill(g, 25, 5, 26, 5, "brassDark");
    fill(g, 29, 6, 32, 9, "board");
    fill(g, 29, 4, 32, 5, "paper");
    fill(g, 30, 4, 31, 4, "sage");
  }
  return g;
}

function wallPlaque(label, field, accent) {
  const g = blank(44, 20);
  frame(g, 0, 0, 43, 19, "ink");
  fill(g, 1, 1, 42, 18, "brassDark");
  fill(g, 2, 2, 41, 17, field);
  frame(g, 2, 2, 41, 17, "ink");
  // inner highlight / rivets
  fill(g, 3, 3, 40, 3, "boardShade");
  for (const [x, y] of [[3, 4], [40, 4], [3, 16], [40, 16]]) put(g, x, y, "brassHi");
  // rounded-ish corner nibbles
  for (const [x, y] of [[0, 0], [43, 0], [0, 19], [43, 19]]) put(g, x, y, null);
  const widths = { ESPRESSO: 31, "ALL HANDS": 38, FOCUS: 19 };
  const x = Math.floor((44 - (widths[label] ?? 31)) / 2);
  text3x5(g, x, 6, label, label === "ESPRESSO" ? "paper" : "milk");
  // accent underline
  const ulW = widths[label] ?? 31;
  fill(g, x + 1, 13, Math.min(41, x + ulW - 2), 13, accent);
  fill(g, x + 1, 14, Math.min(41, x + ulW - 3), 14, "brassDark");
  return g;
}

/* -------------------------------- boards --------------------------------- */

function whiteboardVariant(kind) {
  const g = blank(90, 28);
  frame(g, 0, 0, 89, 27, "ink");
  frame(g, 1, 1, 88, 26, "metal");
  fill(g, 2, 2, 87, 25, "board");
  frame(g, 2, 2, 87, 25, "boardShade");
  fill(g, 3, 3, 60, 3, "paper");
  fill(g, 3, 4, 54, 4, "boardShade");
  if (kind === "plan") {
    // three-column plan with check boxes and sticky flags
    const cols = [[7, 26], [33, 54], [61, 80]];
    const notes = [["paper", "blueFront"], ["mintHi", "sageDark"], ["amberHi", "brassDark"]];
    cols.forEach(([x0, x1], i) => {
      fill(g, x0, 7, x1, 7, "ink");
      fill(g, x0 + 1, 9, x1 - 1, 12, notes[i][0]);
      fill(g, x0 + 2, 10, x1 - 3, 10, notes[i][1]);
      fill(g, x0 + 1, 15, x1 - 1, 18, "paper");
      fill(g, x0 + 2, 16, x1 - 3, 16, "blueFront");
      fill(g, x0 + 1, 21, x1 - 1, 23, notes[i][0]);
      fill(g, x0 + 2, 22, x1 - 4, 22, notes[i][1]);
    });
    fill(g, 27, 9, 27, 12, "coralFront");
    fill(g, 55, 15, 55, 18, "coralFront");
  } else if (kind === "flow") {
    // linked boxes flow with connector arrows
    const boxes = [[6, 8, 24, 15, "mintHi"], [36, 7, 56, 14, "paper"], [65, 10, 82, 17, "amberHi"], [26, 19, 46, 24, "blueHi"]];
    for (const [x0, y0, x1, y1, bg] of boxes) {
      fill(g, x0, y0, x1, y1, bg);
      frame(g, x0, y0, x1, y1, "ink");
      fill(g, x0 + 3, y0 + 3, x1 - 4, y0 + 3, "ink");
      fill(g, x0 + 3, y0 + 5, x1 - 6, y0 + 5, "wallShade");
    }
    line(g, 25, 11, 34, 11, "ink");
    line(g, 57, 10, 63, 13, "ink");
    line(g, 71, 18, 44, 21, "ink");
    fill(g, 32, 10, 33, 11, "coral");
    fill(g, 62, 11, 63, 12, "coral");
    fill(g, 54, 20, 55, 21, "brass");
  } else {
    // affinity notes / sketched circle
    const notes = [
      [6, 8, "amberHi"], [12, 9, "mintHi"], [18, 7, "coralHi"], [24, 10, "blueHi"],
      [6, 16, "paper"], [12, 17, "paper"], [18, 15, "mintHi"], [24, 17, "amberHi"],
      [56, 8, "coralHi"], [63, 10, "paper"], [70, 8, "amberHi"], [76, 12, "mintHi"],
      [57, 18, "blueHi"], [64, 19, "paper"], [72, 17, "coralHi"],
    ];
    for (let i = 0; i < notes.length; i++) {
      const [x, y, bg] = notes[i];
      fill(g, x, y, x + 4, y + 4, bg);
      put(g, x, y, "ink");
      put(g, x + 1, y + 2, "ink");
      put(g, x + 2, y + 2, "wallShade");
      if (i % 3 === 0) put(g, x + 2, y, "coral");
    }
    // quick circle sketch + arrow
    const cx = 44, cy = 10;
    for (let a = 0; a < 15; a++) put(g, Math.round(cx + Math.cos(a * 0.42) * 6), Math.round(cy + Math.sin(a * 0.42) * 4), "blueFront");
    line(g, 40, 20, 47, 20, "ink");
    line(g, 47, 20, 45, 18, "ink");
    line(g, 47, 20, 45, 22, "ink");
    fill(g, 70, 5, 76, 5, "sageDark");
  }
  // eraser tray silhouette
  fill(g, 6, 25, 23, 25, "metalDark");
  put(g, 8, 25, "coralFront");
  put(g, 11, 25, "blueFront");
  return g;
}

function menuBoardVariant(kind) {
  const g = blank(60, 30);
  frame(g, 0, 0, 59, 29, "ink");
  frame(g, 1, 1, 58, 28, "wood");
  frame(g, 2, 2, 57, 27, "brassDark");
  fill(g, 3, 3, 56, 26, "woodDark");
  // chalk header ribbon
  fill(g, 4, 4, 55, 6, kind === "brew" ? "woodFront" : "woodFront");
  fill(g, 6, 5, 26, 5, "paper");
  fill(g, 44, 5, 52, 5, "amberHi");
  if (kind === "brew") {
    // cup pictogram left + three short roster rows with price dots
    fill(g, 8, 10, 12, 14, "board");
    fill(g, 13, 11, 14, 12, "board");
    fill(g, 9, 15, 13, 15, "brass");
    fill(g, 9, 10, 11, 11, "woodFront");
    fill(g, 8, 16, 14, 16, "wallShade");
    const rows = [[20, 9, 44, "amberHi"], [20, 12, 40, "paper"], [20, 15, 46, "mintHi"], [20, 18, 42, "paper"], [20, 22, 38, "coralHi"]];
    for (const [x0, y, x1, tok] of rows) {
      fill(g, x0, y, x1, y, tok);
      fill(g, 49, y, 51, y, "amber");
      put(g, 44, y, "brass");
    }
    // bean dots
    for (const [x, y] of [[8, 21], [11, 19], [12, 23]]) put(g, x, y, "wood");
    // sparkle stars
    put(g, 45, 9, "paper"); put(g, 47, 10, "paper");
  } else {
    // pastry boxes + croissant ovals + ribbons
    fill(g, 7, 10, 18, 21, "board");
    frame(g, 7, 10, 18, 21, "wood");
    fill(g, 10, 13, 14, 15, "amber");
    fill(g, 9, 12, 9, 14, "amberHi");
    fill(g, 15, 13, 15, 14, "amberHi");
    fill(g, 6, 22, 19, 22, "wood");
    fill(g, 25, 10, 38, 15, "paper");
    fill(g, 26, 11, 36, 11, "coralFront");
    fill(g, 26, 13, 33, 13, "wallShade");
    fill(g, 25, 18, 38, 23, "mintHi");
    fill(g, 26, 20, 35, 20, "sageDark");
    fill(g, 45, 11, 51, 21, "woodFront");
    fill(g, 46, 13, 50, 13, "amberHi");
    fill(g, 46, 17, 50, 17, "paper");
    fill(g, 46, 20, 50, 20, "amber");
    for (const [x, y] of [[43, 9], [48, 9], [53, 10], [44, 19], [52, 23]]) put(g, x, y, "amberHi");
  }
  return g;
}

/* ----------------------------- atlas pack -------------------------------- */

export function buildArtCells() {
  const wallCells = [
    { id: "wall_clock:morning", object: "wall_clock", variant: "morning", x: 0, y: 0, grid: wallClock("morning") },
    { id: "wall_clock:afternoon", object: "wall_clock", variant: "afternoon", x: 26, y: 0, grid: wallClock("afternoon") },
    { id: "pinboard:notes", object: "pinboard", variant: "notes", x: 54, y: 0, grid: pinboardVariant("notes") },
    { id: "pinboard:mood", object: "pinboard", variant: "mood", x: 96, y: 0, grid: pinboardVariant("mood") },
    { id: "wall_plaque:espresso", object: "wall_plaque", variant: "espresso", x: 140, y: 0, grid: wallPlaque("ESPRESSO", "woodFront", "amber") },
    { id: "wall_plaque:all_hands", object: "wall_plaque", variant: "all_hands", x: 186, y: 0, grid: wallPlaque("ALL HANDS", "sageDark", "sageHi") },
    { id: "wall_plaque:focus", object: "wall_plaque", variant: "focus", x: 232, y: 0, grid: wallPlaque("FOCUS", "blueDark", "blueHi") },
    { id: "framed_print:blueprint", object: "framed_print", variant: "blueprint", x: 0, y: 31, grid: framedPrint("blueprint") },
    { id: "framed_print:botanical", object: "framed_print", variant: "botanical", x: 22, y: 31, grid: framedPrint("botanical") },
    { id: "framed_print:arches", object: "framed_print", variant: "arches", x: 44, y: 31, grid: framedPrint("arches") },
    { id: "framed_print:still", object: "framed_print", variant: "still", x: 66, y: 31, grid: framedPrint("still") },
    { id: "wall_shelf:jars", object: "wall_shelf", variant: "jars", x: 92, y: 34, grid: wallShelf("jars") },
    { id: "wall_shelf:vine", object: "wall_shelf", variant: "vine", x: 138, y: 34, grid: wallShelf("vine") },
  ];
  const boardCells = [
    { id: "whiteboard:plan", object: "whiteboard", variant: "plan", x: 0, y: 0, grid: whiteboardVariant("plan") },
    { id: "whiteboard:flow", object: "whiteboard", variant: "flow", x: 94, y: 0, grid: whiteboardVariant("flow") },
    { id: "whiteboard:notes", object: "whiteboard", variant: "notes", x: 188, y: 0, grid: whiteboardVariant("notes") },
    { id: "menu_board:brew", object: "menu_board", variant: "brew", x: 0, y: 32, grid: menuBoardVariant("brew") },
    { id: "menu_board:pastry", object: "menu_board", variant: "pastry", x: 64, y: 32, grid: menuBoardVariant("pastry") },
  ];
  for (const c of wallCells) {
    if (c.grid.width !== c.grid.width || c.x + c.grid.width > WALL_LIFE_ATLAS.width || c.y + c.grid.height > WALL_LIFE_ATLAS.height) {
      throw new Error(`wall cell ${c.id} out of atlas bounds`);
    }
  }
  for (const c of boardCells) {
    if (c.x + c.grid.width > BOARD_VARIANTS_ATLAS.width || c.y + c.grid.height > BOARD_VARIANTS_ATLAS.height) {
      throw new Error(`board cell ${c.id} out of atlas bounds`);
    }
  }
  return { wallCells, boardCells };
}

function pasteInto(atlas, cell) {
  for (let y = 0; y < cell.grid.height; y++) {
    for (let x = 0; x < cell.grid.width; x++) {
      const token = cell.grid.cells[y * cell.grid.width + x];
      if (token !== null) {
        const ix = cell.x + x, iy = cell.y + y;
        if (ix >= atlas.width || iy >= atlas.height) throw new Error(`paste out of bounds ${cell.id}`);
        atlas.cells[iy * atlas.width + ix] = token;
      }
    }
  }
}

export function buildAtlases() {
  const { wallCells, boardCells } = buildArtCells();
  const wallAtlas = blank(WALL_LIFE_ATLAS.width, WALL_LIFE_ATLAS.height);
  const boardAtlas = blank(BOARD_VARIANTS_ATLAS.width, BOARD_VARIANTS_ATLAS.height);
  for (const c of wallCells) pasteInto(wallAtlas, c);
  for (const c of boardCells) pasteInto(boardAtlas, c);
  return { wallCells, boardCells, wallAtlas, boardAtlas };
}

function artifactRecord(meta, atlas, cells) {
  return {
    id: meta.id,
    name: meta.name,
    owner: meta.owner,
    deliveryClass: "contextual-lazy",
    dependencies: [],
    runtime: meta.runtime,
    output: { kind: "tile", width: atlas.width, height: atlas.height },
    layers: [
      {
        id: "base",
        file: meta.masterFile,
        paletteGroup: "world-shared",
        role: meta.role,
      },
    ],
    outline: { mode: "none" },
    gate: { maxColors: 256, hardAlpha: true },
    metadata: {
      role: "wall-fixture-atlas",
      note: meta.note,
      atlas: { width: atlas.width, height: atlas.height },
      cells: cells.map((c) => ({
        id: c.id,
        object: c.object,
        variant: c.variant,
        x: c.x,
        y: c.y,
        w: c.grid.width,
        h: c.grid.height,
      })),
    },
  };
}

export function authorWorldDecor({ write = false, check = false } = {}) {
  const { wallCells, boardCells, wallAtlas, boardAtlas } = buildAtlases();
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const wallArtifact = artifactRecord(
    {
      id: "world.fixture.wall_life",
      name: "World wall-life decor atlas — clock, pinboard, framed print, wall shelf, plaque (13 cells)",
      owner: "Client stack backdrop wall fixtures (world masters).",
      runtime: { image: "world/fixture_wall_life.png", meta: "world/fixture_wall_life.json" },
      masterFile: "backdrop/fixture_wall_life_base@4x.png",
      role: "wall-life",
      note: "Wall decor cells: wall_clock morning/afternoon, pinboard notes/mood, framed_print blueprint/botanical/arches/still, wall_shelf jars/vine, wall_plaque espresso/all_hands/focus. Projected inside 40/48px north wall faces by the layout/composer; never overlaps other fixtures.",
    },
    wallAtlas,
    wallCells
  );
  const boardArtifact = artifactRecord(
    {
      id: "world.board_variants",
      name: "World board content variants — whiteboard plan/flow/notes + menu_board brew/pastry (5 cells)",
      owner: "Client stack backdrop wall fixtures (world masters).",
      runtime: { image: "world/board_variants.png", meta: "world/board_variants.json" },
      masterFile: "backdrop/board_variants_base@4x.png",
      role: "board-content-variants",
      note: "Original whiteboard content moods (90×28 cells; plan/flow/notes) and café menu moods (60×30 cells; brew/pastry). Existing classic whiteboard/menu artifacts remain the default/fallback.",
    },
    boardAtlas,
    boardCells
  );
  const byId = new Map(manifest.artifacts.map((a, i) => [a.id, i]));
  for (const rec of [wallArtifact, boardArtifact]) {
    if (byId.has(rec.id)) manifest.artifacts[byId.get(rec.id)] = rec;
    else manifest.artifacts.push(rec);
  }
  const expectedRecipes = [
    [wallAtlas, wallArtifact],
    [boardAtlas, boardArtifact],
  ].map(([atlas, rec]) => {
    const recipe = encodeRecipe(
      { artifact: rec.id, layer: "base", output: rec.layers[0].file },
      atlas
    );
    if (recipe.schema !== RECIPE_SCHEMA) throw new Error("recipe schema mismatch");
    return { rec, text: prettyJsonForAuthoring(recipe) };
  });
  if (check) {
    const diffs = [];
    if (!fs.existsSync(MANIFEST_PATH)) diffs.push("manifest.json missing");
    else if (fs.readFileSync(MANIFEST_PATH, "utf8") !== prettyJsonForAuthoring(manifest)) {
      diffs.push("manifest.json drifted");
    }
    for (const { rec, text } of expectedRecipes) {
      const file = recipePathFor(rec.layers[0].file);
      if (!fs.existsSync(file)) diffs.push(`missing recipe ${path.basename(file)}`);
      else if (fs.readFileSync(file, "utf8") !== text) diffs.push(`recipe drifted: ${path.basename(file)}`);
    }
    if (diffs.length) {
      throw new Error(`author_world_decor check FAILED:\n  - ${diffs.join("\n  - ")}`);
    }
    return { manifest, wallCells: wallCells.length, boardCells: boardCells.length, checkOk: true };
  }
  // Stored explicitly because recipes are also updated below by writeWorldMasters.
  if (write) {
    fs.mkdirSync(path.join(WORLD_DIR, "recipes"), { recursive: true });
    for (const { rec, text } of expectedRecipes) {
      fs.writeFileSync(recipePathFor(rec.layers[0].file), text);
    }
    // Persist updated manifest first so collectLayerRecipes sees the new layer declarations.
    fs.writeFileSync(MANIFEST_PATH, prettyJsonForAuthoring(manifest));
    const res = writeWorldMasters();
    return { ...res, wallCells: wallCells.length, boardCells: boardCells.length };
  }
  return { manifest, wallCells: wallCells.length, boardCells: boardCells.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes("--write");
  const check = process.argv.includes("--check") || !write;
  try {
    const res = authorWorldDecor({ write, check: check && !write });
    if (write) {
      console.log(
        `authored world decor: ${res.wallCells} wall cells + ${res.boardCells} board cells; ${res.written ?? 0} master PNG(s) rewritten`
      );
    } else if (check) {
      console.log(
        `author_world_decor check OK: ${res.wallCells} wall cells + ${res.boardCells} board cells`
      );
    } else {
      console.log(
        `authored world decor (dry): ${res.wallCells} wall cells + ${res.boardCells} board cells`
      );
    }
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    process.exitCode = 1;
  }
}
