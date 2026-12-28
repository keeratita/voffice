#!/usr/bin/env node
// Layout v2 deterministic compiler.
//
//   node scripts/derive_layout.mjs --write   # regenerate map/golden/fixtures/preview
//   node scripts/derive_layout.mjs --check   # verify committed outputs match + invariants
//
// Single source: maps/layout-v2.json (LayoutSpec + prop catalogue).
// Derived outputs:
//   maps/office.json             shared MapDoc (client + Rust server)
//   maps/geometry-golden.json    walls/solids/nav parity fixture
//   maps/layout-fixtures.json    client composition fixtures (floors/props/solids/seats)
//   art/previews/layout-v2-floorplan.{html,png} debug floorplan + pixel-audit frame

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileLayout, prettyJson } from "./lib/layout.mjs";
import { encodePng } from "./lib/png.mjs";
import {
  createRgba,
  fillRect,
  setPixel,
  drawText,
  colorStats,
} from "./lib/raster.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SPEC_PATH = path.join(ROOT, "maps/layout-v2.json");

const OUTPUTS = {
  map: path.join(ROOT, "maps/office.json"),
  golden: path.join(ROOT, "maps/geometry-golden.json"),
  fixtures: path.join(ROOT, "maps/layout-fixtures.json"),
  previewHtml: path.join(ROOT, "art/previews/layout-v2-floorplan.html"),
  previewPng: path.join(ROOT, "art/previews/layout-v2-floorplan.png"),
};

export function loadSpec(specPath = SPEC_PATH) {
  const text = fs.readFileSync(specPath, "utf8");
  return JSON.parse(text);
}

export function deriveArtifacts(specPath = SPEC_PATH) {
  const spec = loadSpec(specPath);
  const compiled = compileLayout(spec);
  const mapJson = prettyJson(compiled.mapDoc);
  const goldenJson = prettyJson(compiled.golden);
  const fixturesJson = prettyJson(compiled.fixtures);
  const previewHtml = renderHtmlPreview(compiled, spec);
  const previewPng = renderPngPreview(compiled);
  return {
    spec,
    compiled,
    texts: {
      map: mapJson,
      golden: goldenJson,
      fixtures: fixturesJson,
      previewHtml,
    },
    buffered: {
      previewPng,
    },
  };
}

// --------------------------------------------------------------------------
// Debug floorplan (PNG) — minimal hard-pixel layout render for the pixel gate
// --------------------------------------------------------------------------
const PLAN_PALETTE = {
  outside: "#232d42",
  officeFloor: "#efe2cb",
  largeFloor: "#e2eee2",
  meetingFloor: "#f4e6e8",
  podFloor: "#f5eadb",
  coffeeFloor: "#ecd4bb",
  rug: "#d9c7a6",
  wall: "#1f2433",
  wallOutline: "#0d1018",
  solid: "#b9c3c9",
  solidEdge: "#5b6873",
  wallProp: "#ca9b5b",
  tabletop: "#ece6da",
  seat: "#b45309",
  stand: "#0f766e",
  starts: "#2563eb",
  spawn: "#7c3aed",
  door: "#d4a017",
  threshold: "#8a5a00",
  label: "#1f2433",
};

function floorColor(floor) {
  if (floor.kind === "rug" || floor.kind === "carpet") {
    if (floor.theme === "sand" || floor.theme === "mint" || floor.theme === "coral") return PLAN_PALETTE.rug;
    return PLAN_PALETTE.rug;
  }
  if (floor.roomId) {
    if (floor.roomId === "coffee") return PLAN_PALETTE.coffeeFloor;
    if (floor.roomId.startsWith("large")) return PLAN_PALETTE.largeFloor;
    if (floor.roomId.startsWith("meeting")) return PLAN_PALETTE.meetingFloor;
    if (floor.roomId.startsWith("pod")) return PLAN_PALETTE.podFloor;
  }
  if (floor.zone === "coffee") return PLAN_PALETTE.coffeeFloor;
  return PLAN_PALETTE.officeFloor;
}

function renderPngPreview(compiled) {
  const { fixtures, golden } = compiled;
  const { w: W, h: H } = fixtures.size;
  const img = createRgba(W, H, PLAN_PALETTE.outside);

  // floors in deterministic fixture order (base zones first, room floors, rugs)
  for (const f of fixtures.floors) {
    const r = f.rect;
    fillRect(img, r.x, r.y, r.w, r.h, floorColor(f));
  }

  // walls (structural): fill rectangles from the golden
  for (const [x, y, w, h] of golden.walls) {
    fillRect(img, x, y, w, h, PLAN_PALETTE.wall);
  }
  // solids from fixtures
  for (const s of fixtures.solids) {
    fillRect(img, s.x, s.y, s.w, s.h, PLAN_PALETTE.solid);
    fillRect(img, s.x, s.y, s.w, 1, PLAN_PALETTE.solidEdge);
    fillRect(img, s.x, s.y, 1, s.h, PLAN_PALETTE.solidEdge);
    fillRect(img, s.x, s.y + s.h - 1, s.w, 1, PLAN_PALETTE.solidEdge);
    fillRect(img, s.x + s.w - 1, s.y, 1, s.h, PLAN_PALETTE.solidEdge);
  }
  for (const p of fixtures.props) {
    if (p.surface === "wall") {
      const r = p.rect;
      fillRect(img, r.x, r.y, r.w, r.h, PLAN_PALETTE.wallProp);
      fillRect(img, r.x, r.y, r.w, 1, PLAN_PALETTE.wallOutline);
    } else if (p.surface === "tabletop") {
      const r = p.rect;
      fillRect(img, r.x, r.y, r.w, r.h, PLAN_PALETTE.tabletop);
    }
  }

  // door thresholds + gap markers
  for (const d of fixtures.doors) {
    const t = d.outside;
    const i = d.inside;
    outlineRect(img, t.x, t.y, t.w, t.h, PLAN_PALETTE.door);
    outlineRect(img, i.x, i.y, i.w, i.h, PLAN_PALETTE.threshold);
    fillRect(img, Math.round(d.threshold.x) - 2, Math.round(d.threshold.y) - 2, 4, 4, PLAN_PALETTE.door);
  }

  // seats: anchor, stand point, facing tick
  for (const s of fixtures.seats) {
    const sx = Math.round(s.sx);
    const sy = Math.round(s.sy);
    const stx = Math.round(s.standX);
    const sty = Math.round(s.standY);
    const steps = Math.max(1, Math.round(Math.hypot(stx - sx, sty - sy) / 4));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      setPixel(img, sx + (stx - sx) * t, sy + (sty - sy) * t, PLAN_PALETTE.seat);
    }
    fillRect(img, sx - 1, sy - 1, 3, 3, PLAN_PALETTE.seat);
    outlineRect(img, stx - 2, sty - 2, 5, 5, PLAN_PALETTE.stand);
  }

  // starts + spawn
  for (const st of fixtures.starts) {
    const c = st.id === fixtures.spawn?.id ? PLAN_PALETTE.spawn : PLAN_PALETTE.starts;
    fillRect(img, Math.round(st.x) - 3, Math.round(st.y) - 3, 7, 7, c);
    fillRect(img, Math.round(st.x) - 1, Math.round(st.y) - 1, 3, 3, PLAN_PALETTE.label);
  }

  // room label text (compact, at floor top-left inside the room)
  const rooms = fixtures.floors.filter((f) => f.roomId);
  const seen = new Set();
  for (const f of rooms) {
    if (seen.has(f.roomId)) continue;
    seen.add(f.roomId);
    const r = f.rect;
    drawText(img, r.x + 8, r.y + 8, f.roomId.toUpperCase(), PLAN_PALETTE.label, 2);
  }
  drawText(img, 16, 16, "VOFFICE LAYOUT V2", PLAN_PALETTE.label, 3);
  drawText(img, 16, 44, "DEBUG FLOORPLAN 1X", PLAN_PALETTE.label, 2);
  drawText(
    img,
    16,
    H - 26,
    `ROOMS ${fixtures.doors.length} DOORS ${fixtures.seats.length} SEATS ${fixtures.solids.length} SOLIDS`,
    PLAN_PALETTE.label,
    2
  );

  // pixel gate assertion on this minimal layout render
  const stats = colorStats(img);
  if (stats.partial !== 0) throw new Error(`layout preview has ${stats.partial} partial-alpha pixels`);
  if (stats.distinctColors > 256) {
    throw new Error(`layout preview uses ${stats.distinctColors} colours (>256)`);
  }
  return encodePng(W, H, img.data);
}

function outlineRect(img, x, y, w, h, col) {
  fillRect(img, x, y, w, 1, col);
  fillRect(img, x, y + h - 1, w, 1, col);
  fillRect(img, x, y, 1, h, col);
  fillRect(img, x + w - 1, y, 1, h, col);
}

// --------------------------------------------------------------------------
// Standalone HTML floorplan debug preview (inline SVG, layer toggles, no net)
// --------------------------------------------------------------------------
function svgRect(r, attrs = "") {
  return `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" ${attrs}/>`;
}

function floorStyle(fixtures, floor) {
  if (floor.kind === "rug" || floor.kind === "carpet") {
    return { fill: floor.kind === "rug" ? "#cbb998" : "#d7cfbf", opacity: 1 };
  }
  if (floor.roomId === "coffee") return { fill: "#e7cfb4" };
  if (floor.roomId?.startsWith("large")) return { fill: "#dcebdc" };
  if (floor.roomId?.startsWith("meeting")) return { fill: "#f3e1e5" };
  if (floor.roomId?.startsWith("pod")) return { fill: "#f4ead9" };
  return { fill: "#efe3ce" };
}

function renderHtmlPreview(compiled, spec) {
  const { fixtures, golden, report } = compiled;
  const { w: W, h: H } = fixtures.size;
  const floorsSvg = fixtures.floors
    .map((f) => {
      const st = floorStyle(fixtures, f);
      return svgRect(f.rect, `fill="${st.fill}" stroke="#0000" data-zone="${escapeAttr(f.zone)}"`);
    })
    .join("\n");
  const wallsSvg = golden.walls
    .map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#1f2433"/>`)
    .join("\n");
  const solidsSvg = fixtures.solids
    .map(
      (s) =>
        `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="#c2ccd2" stroke="#5b6873" stroke-width="1" data-prop="${escapeAttr(s.propId)}"/>`
    )
    .join("\n");
  const wallPropsSvg = fixtures.props
    .filter((p) => p.surface === "wall")
    .map((p) => `<rect x="${p.rect.x}" y="${p.rect.y}" width="${p.rect.w}" height="${p.rect.h}" fill="#ca9b5b" stroke="#754c24"/>`)
    .join("\n");
  const topPropsSvg = fixtures.props
    .filter((p) => p.surface === "tabletop")
    .map((p) => `<circle cx="${p.x}" cy="${p.y}" r="2" fill="#6b5f4a"/>`)
    .join("\n");
  const doorsSvg = fixtures.doors
    .map(
      (d) =>
        `<g data-door="${escapeAttr(d.id)}"><rect x="${d.outside.x}" y="${d.outside.y}" width="${d.outside.w}" height="${d.outside.h}" fill="none" stroke="${d.connecting ? "#b45309" : "#d4a017"}" stroke-width="${d.connecting ? 3 : 1.5}" stroke-dasharray="4 3"/><circle cx="${d.threshold.x}" cy="${d.threshold.y}" r="4" fill="${d.connecting ? "#b45309" : "#d4a017"}"/>${d.connecting ? `<text x="${d.threshold.x - 95}" y="${d.threshold.y - 12}" font-size="12" fill="#7c2d12" font-family="monospace">CONNECTING DOOR (112PX)</text>` : ""}</g>`
    )
    .join("\n");
  const seatsSvg = fixtures.seats
    .map(
      (s) =>
        `<g data-seat="${escapeAttr(s.id)}"><line x1="${s.sx}" y1="${s.sy}" x2="${s.standX}" y2="${s.standY}" stroke="#b45309" stroke-width="1"/><circle cx="${s.sx}" cy="${s.sy}" r="3.5" fill="#b45309"><title>${escapeXml(s.id)} — ${escapeXml(s.label)} (${escapeXml(s.category)})</title></circle><circle cx="${s.standX}" cy="${s.standY}" r="4" fill="none" stroke="#0f766e" stroke-width="1.5"/></g>`
    )
    .join("\n");
  const startsSvg = fixtures.starts
    .map(
      (s) =>
        `<g><rect x="${s.x - 4}" y="${s.y - 4}" width="8" height="8" fill="${s.id === fixtures.spawn?.id ? "#7c3aed" : "#2563eb"}"/><text x="${s.x + 8}" y="${s.y + 4}" font-size="11" fill="#1f2937" font-family="monospace">${escapeXml(s.id)}</text></g>`
    )
    .join("\n");
  const roomLabelsSvg = [...new Set(fixtures.floors.filter((f) => f.roomId).map((f) => f.roomId))]
    .map((rid) => {
      const r = fixtures.floors.find((f) => f.roomId === rid).rect;
      return `<text x="${r.x + 10}" y="${r.y + 24}" font-size="16" font-weight="bold" fill="#1f2433" font-family="monospace">${escapeXml(rid.toUpperCase())}<tspan x="${r.x + 10}" dy="16" font-size="10" font-weight="normal">${r.w}x${r.h}</tspan></text>`;
    })
    .join("\n");

  const seatByCategory = {};
  for (const s of fixtures.seats) seatByCategory[s.category] = (seatByCategory[s.category] ?? 0) + 1;
  const seatByZoneGroup = {};
  for (const s of fixtures.seats) {
    const group = seatGroupOf(s.zone);
    seatByZoneGroup[group] = (seatByZoneGroup[group] ?? 0) + 1;
  }
  const totals = spec.programme.totals;
  const summary = `
    <table>
      <tr><th>Layout totals (layout-v2 current build)</th><th>Count</th></tr>
      <tr><td>Large rooms</td><td>${totals.large}</td></tr>
      <tr><td>Small meeting rooms</td><td>${totals.meeting}</td></tr>
      <tr><td>Office pods</td><td>${totals.pod}</td></tr>
      <tr><td>Workstation bays</td><td>${totals.workstationBays} (${totals.workstationSeats} seats)</td></tr>
      <tr><td>Coffee shops</td><td>${totals.coffee}</td></tr>
      <tr><td>Connecting office↔coffee doors</td><td>${totals.connectingDoors}</td></tr>
      <tr><td>Seats</td><td>${fixtures.seats.length}</td></tr>
      <tr><td>Ground furniture SOLIDS</td><td>${fixtures.solids.length}</td></tr>
      <tr><td>Nav components</td><td>${report.navComponents}</td></tr>
      <tr><td>Seats reachable from all starts</td><td>${report.routesSummary.reachableFromAllStarts}/${report.routesSummary.total}</td></tr>
    </table>
    <p class="meta">sourceHash: <code>${golden.sourceHash.slice(0, 16)}…</code> · seats by category: ${Object.entries(seatByCategory)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")} · seats by zone: ${Object.entries(seatByZoneGroup)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ")}</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>vOffice layout v2 — debug floorplan</title>
<style>
  body { margin: 0; background: #f5f0e6; color: #1f2433; font-family: ui-monospace, Menlo, Consolas, monospace; }
  header { padding: 16px 24px; display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-start; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .controls label { display: block; font-size: 12px; margin: 3px 0; cursor: pointer; }
  .summary { font-size: 12px; }
  table { border-collapse: collapse; margin-bottom: 8px; }
  td, th { border: 1px solid #b6a88e; padding: 3px 8px; text-align: left; }
  .meta { max-width: 760px; color: #4b463b; }
  .viewport { overflow: auto; height: calc(100vh - 190px); border-top: 1px solid #b6a88e; }
  svg { display: block; image-rendering: pixelated; shape-rendering: crispEdges; }
  .off { display: none; }
  .legend { display: flex; gap: 14px; font-size: 12px; flex-wrap: wrap; margin: 6px 0; }
  .legend span::before { content: "■"; margin-right: 4px; }
</style>
</head>
<body>
<header>
  <div>
    <h1>vOffice layout v2 — debug floorplan</h1>
    <div class="legend">
      <span style="color:#1f2433">walls</span>
      <span style="color:#c2ccd2">ground SOLIDS</span>
      <span style="color:#b45309">seats (click anchor → stand point)</span>
      <span style="color:#0f766e">stand points</span>
      <span style="color:#2563eb">route starts</span>
      <span style="color:#b45309">connecting door</span>
    </div>
    <div class="controls">
      <label><input type="checkbox" data-layer="floors" checked/> floors / rugs</label>
      <label><input type="checkbox" data-layer="walls" checked/> walls</label>
      <label><input type="checkbox" data-layer="solids" checked/> SOLIDS</label>
      <label><input type="checkbox" data-layer="top" checked/> tabletop props (+1)</label>
      <label><input type="checkbox" data-layer="seats" checked/> seats + stand points</label>
      <label><input type="checkbox" data-layer="starts" checked/> starts</label>
      <label><input type="checkbox" data-layer="labels" checked/> room labels</label>
      <label><input type="checkbox" data-layer="doors" checked/> doors / thresholds</label>
    </div>
  </div>
  <div class="summary">${summary}</div>
</header>
<div class="viewport">
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="vOffice layout v2 floorplan">
  <rect width="${W}" height="${H}" fill="#232d42"/>
  <g data-layer="floors" data-shape="floors">${floorsSvg}</g>
  <g data-layer="walls" data-shape="walls">${wallsSvg}</g>
  <g data-layer="solids" data-shape="solids">${solidsSvg}</g>
  <g data-layer="top" data-shape="top">${topPropsSvg}</g>
  <g data-layer="doors" data-shape="doors">${doorsSvg}</g>
  <g data-layer="seats" data-shape="seats">${seatsSvg}</g>
  <g data-layer="starts" data-shape="starts">${startsSvg}</g>
  <g data-layer="labels" data-shape="labels">${roomLabelsSvg}</g>
  <g data-layer="labels" data-shape="wallprops">${wallPropsSvg}</g>
</svg>
</div>
<script>
  for (const box of document.querySelectorAll("input[data-layer]")) {
    const layer = box.dataset.layer;
    box.addEventListener("change", () => {
      for (const el of document.querySelectorAll('[data-layer="' + layer + '"]')) {
        el.classList.toggle("off", !box.checked);
      }
    });
  }
</script>
</body>
</html>
`;
}

function escapeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function escapeAttr(s) {
  return escapeXml(s);
}

// --------------------------------------------------------------------------
// CLI
// --------------------------------------------------------------------------
function runCli(argv) {
  const args = new Set(argv.slice(2));
  const write = args.has("--write");
  const check = args.has("--check");
  if (!write && !check) {
    console.error("usage: node scripts/derive_layout.mjs --write | --check");
    process.exit(2);
  }
  const derived = deriveArtifacts();
  const report = derived.compiled.report;
  console.log(
    `layout v2: rooms=${report.totals.rooms} (large ${report.totals.large}, meeting ${report.totals.meeting}, pod ${report.totals.pod}, booth ${report.totals.booth}, coffee ${report.totals.coffee}) ` +
      `props=${derived.compiled.fixtures.props.length} solids=${report.totals.solids} seats=${report.totals.seats} ` +
      `doors=${report.totals.doors} connectingDoors=${report.totals.connectingDoors}`
  );
  console.log(
    `nav: components=${report.navComponents} freeCells=${report.navFreeCells}; ` +
      `seats reachable from all ${report.starts.length} starts: ${report.routesSummary.reachableFromAllStarts}/${report.routesSummary.total}`
  );
  console.log(
    `doors: ${report.doors.map((d) => `${d.id}(${d.width}px/${d.navCrossingCells} cells${d.connecting ? ", connecting" : ""})`).join(" ")}`
  );
  for (const [k, v] of Object.entries(seatByZone(derived.compiled.fixtures.seats))) {
    console.log(`  seats ${k}: ${v}`);
  }

  const targets = [
    ["maps/office.json", derived.texts.map],
    ["maps/geometry-golden.json", derived.texts.golden],
    ["maps/layout-fixtures.json", derived.texts.fixtures],
    ["art/previews/layout-v2-floorplan.html", derived.texts.previewHtml],
  ];

  if (write) {
    for (const [rel, text] of targets) {
      const file = path.join(ROOT, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      console.log(`wrote ${rel} (${Buffer.byteLength(text)} bytes)`);
    }
    const pngFile = OUTPUTS.previewPng;
    fs.mkdirSync(path.dirname(pngFile), { recursive: true });
    fs.writeFileSync(pngFile, derived.buffered.previewPng);
    console.log(`wrote art/previews/layout-v2-floorplan.png (${derived.buffered.previewPng.length} bytes)`);
    return;
  }

  const drift = [];
  for (const [rel, expected] of targets) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) {
      drift.push(`${rel}: missing`);
      continue;
    }
    const actual = fs.readFileSync(file, "utf8");
    if (actual !== expected) drift.push(`${rel}: drifted from single-source derivation`);
  }
  if (!fs.existsSync(OUTPUTS.previewPng)) {
    drift.push("art/previews/layout-v2-floorplan.png: missing");
  } else if (!fs.readFileSync(OUTPUTS.previewPng).equals(derived.buffered.previewPng)) {
    drift.push("art/previews/layout-v2-floorplan.png: drifted from single-source derivation");
  }
  if (drift.length) {
    console.error("layout v2 check FAILED:");
    for (const d of drift) console.error(`  - ${d}`);
    process.exit(1);
  }
  console.log("layout v2 check: all derived files match the single-source layout.");
}

function seatGroupOf(zone) {
  if (zone === "coffee") return "coffee";
  if (zone.startsWith("pod")) return "pods";
  if (zone.startsWith("meeting")) return "small meetings";
  if (zone.startsWith("large")) return "large rooms";
  if (zone.startsWith("workstation")) return "workstation bays";
  if (zone === "central_collab" || zone === "central_huddle") return "office commons";
  if (zone.startsWith("bench_planter")) return "garden benches";
  if (zone === "north_commons" || zone === "south_lounge") return "office lounges";
  if (zone === "reception_lounge") return "reception lounge";
  return "other";
}

function seatByZone(seats) {
  const out = {};
  for (const s of seats) {
    const group = seatGroupOf(s.zone);
    out[group] = (out[group] ?? 0) + 1;
  }
  return out;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) runCli(process.argv);

export { renderHtmlPreview, renderPngPreview, PLAN_PALETTE };
