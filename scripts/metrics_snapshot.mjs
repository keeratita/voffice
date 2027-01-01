#!/usr/bin/env node
// Generated layout/metrics snapshot + documentation drift guard.
//
// Single authority for current map facts. The compiler remains the source:
// this tool recomputes the snapshot from maps/layout-v2.json + derived
// office/golden/fixtures + the composed preview pixels, compares it with the
// committed snapshot, and renders the generated block into README.md between
// the `current-metrics` markers and a readable page under `art/reports/`.
//
//   node scripts/metrics_snapshot.mjs --check   # fail on snapshot/doc drift
//   node scripts/metrics_snapshot.mjs --update  # regenerate snapshot + doc block
//
// After a deliberate layout or art change, run derive_layout --write, refresh
// preview digests, then run this script with --update.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  compileLayout,
  deriveWallsFromDoc,
  findRoute,
  navGrid,
} from "./lib/layout.mjs";
import { decodePng } from "./lib/png.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
export const SNAPSHOT_PATH = path.join(ROOT, "art/reports/metrics-snapshot.json");
export const PREVIEW_METRICS_PATH = path.join(ROOT, "art/reports/preview-metrics.json");
export const PREVIEW_DIGESTS_PATH = path.join(ROOT, "art/reports/preview-digests.json");
export const GENERATED_DOC_PATH = path.join(ROOT, "art/reports/metrics-snapshot.md");
export const SNAPSHOT_SCHEMA = "voffice-metrics-snapshot/1";
export const DOC_BEGIN = "<!-- current-metrics:begin -->";
export const DOC_END = "<!-- current-metrics:end -->";

// Active living docs carry exactly one generated block; drift fails --check.
// Historical evidence blocks stay dated in place (or archived).
export const MANAGED_DOCS = [{ file: "README.md", format: "markdown" }];

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Deterministic core snapshot from repository single sources + preview pixels. */
export function buildDeterministicSnapshot(root = ROOT) {
  const specPath = path.join(root, "maps/layout-v2.json");
  const spec = readJson(specPath);
  const fixtures = readJson(path.join(root, "maps/layout-fixtures.json"));
  const mapDoc = readJson(path.join(root, "maps/office.json"));
  const golden = readJson(path.join(root, "maps/geometry-golden.json"));
  const compiled = compileLayout(spec);
  const report = compiled.report;

  const props = fixtures.props;
  const ground = props.filter((p) => p.surface === "ground");
  const tabletop = props.filter((p) => p.surface === "tabletop");
  const wall = props.filter((p) => p.surface === "wall");
  const byObject = (list) => {
    const out = {};
    for (const p of list) out[p.object] = (out[p.object] ?? 0) + 1;
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  };
  const byZone = {};
  for (const p of props) byZone[p.zone] = (byZone[p.zone] ?? 0) + 1;
  const seats = fixtures.seats;
  const seatCategories = {};
  const seatsByZone = {};
  for (const s of seats) {
    seatCategories[s.category] = (seatCategories[s.category] ?? 0) + 1;
    seatsByZone[s.zone] = (seatsByZone[s.zone] ?? 0) + 1;
  }
  const floorKinds = {};
  for (const f of fixtures.floors) floorKinds[f.kind] = (floorKinds[f.kind] ?? 0) + 1;
  const roomKinds = {};
  for (const r of mapDoc.rooms) roomKinds[r.kind] = (roomKinds[r.kind] ?? 0) + 1;
  const doorsByRoomSide = fixtures.doorsBySide;
  const connectingDoors = fixtures.doors.filter((d) => d.connecting);

  // Verify café bidirectional routes explicitly from the compiled collision.
  // Build the nav grid once rather than rebuilding it on every A* call.
  const collision = [...deriveWallsFromDoc(mapDoc), ...mapDoc.solids];
  const grid = navGrid(collision, fixtures.size.w, fixtures.size.h);
  const spawnStart = fixtures.starts.find((s) => s.id === "office_spawn") ?? fixtures.spawn;
  let cafeBidirectional = 0;
  const cafeSeats = seats.filter((s) => s.zone === "coffee");
  for (const seat of cafeSeats) {
    const target = { x: seat.standX, y: seat.standY };
    const forth = findRoute(collision, fixtures.size.w, fixtures.size.h, spawnStart, target, { grid });
    const back = findRoute(collision, fixtures.size.w, fixtures.size.h, target, spawnStart, { grid });
    if (forth && back) cafeBidirectional++;
  }

  const previewPath = path.join(root, "art/previews/stack-map-1x.png");
  const previewBytes = fs.readFileSync(previewPath);
  const previewPng = decodePng(previewBytes);
  let previewPartial = 0;
  let previewOpaque = 0;
  const previewColors = new Set();
  for (let i = 0; i < previewPng.data.length; i += 4) {
    const a = previewPng.data[i + 3];
    if (a === 0) continue;
    if (a !== 255) previewPartial++;
    else {
      previewOpaque++;
      previewColors.add((previewPng.data[i] << 16) | (previewPng.data[i + 1] << 8) | previewPng.data[i + 2]);
    }
  }
  const digestPath = path.join(root, "art/reports/preview-digests.json");
  const digestBytes = fs_read(digestPath);
  const digest = JSON.parse(digestBytes.toString("utf8"));

  return {
    schema: SNAPSHOT_SCHEMA,
    authority:
      "Recompute with `node scripts/metrics_snapshot.mjs --update`; layout counts come from the compiled single source, preview pixels from art/previews/stack-map-1x.png. Active-doc blocks between current-metrics markers must match.",
    source: {
      layoutFile: "maps/layout-v2.json",
      layoutName: spec.name,
      layoutSchema: spec.schema,
      layoutVersion: spec.version,
      mapSchema: mapDoc.schema,
      fixturesSchema: fixtures.schema,
      goldenSchema: golden.schema,
      sourceHash: fixtures.sourceHash,
    },
    layout: {
      canvas: { w: fixtures.size.w, h: fixtures.size.h },
      rooms: mapDoc.rooms.length,
      roomKinds,
      doors: fixtures.doors.length,
      doorsBySide: doorsByRoomSide,
      connectingDoors: connectingDoors.length,
      connectingDoor: connectingDoors[0]
        ? {
            id: connectingDoors[0].id,
            roomId: connectingDoors[0].roomId,
            width: connectingDoors[0].width,
            gap: connectingDoors[0].gap,
          }
        : null,
      sharedWallPairs: fixtures.sharedWalls.length,
      starts: fixtures.starts.length,
      spawn: { x: mapDoc.spawn?.x ?? compiled.mapDoc.spawn.x, y: mapDoc.spawn?.y ?? compiled.mapDoc.spawn.y },
    },
    regions: (() => {
      const regions = mapDoc.regions ?? [];
      const open = regions.filter((r) => r.kind === "open");
      const openAreaRooms = mapDoc.rooms.filter((r) => r.openArea === true).map((r) => r.id);
      return {
        total: regions.length,
        walled: regions.length - open.length,
        open: open.length,
        openIds: open.map((r) => r.id),
        openAreaRooms,
        coffeeRegionPresent: regions.some((r) => r.id === "coffee" || r.roomId === "coffee"),
      };
    })(),
    floors: {
      total: fixtures.floors.length,
      byKind: floorKinds,
      baseAndCarpets: fixtures.floors.filter((f) => f.kind !== "rug").length,
      rugs: fixtures.floors.filter((f) => f.kind === "rug").length,
    },
    props: {
      total: props.length,
      scene: props.length - wall.length,
      wall: wall.length,
      bySurface: {
        ground: ground.length,
        tabletop: tabletop.length,
        wall: wall.length,
      },
      groundSolids: fixtures.solids.length,
      zoneCounts: Object.fromEntries(Object.entries(byZone).sort(([a], [b]) => a.localeCompare(b))),
      byObject: byObject(props),
      wallByObject: byObject(wall),
      wallFixtures: wall.map((p) => ({
        id: p.id,
        zone: p.zone,
        object: p.object,
        variant: p.variant ?? null,
        rect: p.rect,
      })),
    },
    seats: {
      total: seats.length,
      office: seats.filter((s) => s.zone !== "coffee").length,
      cafe: cafeSeats.length,
      byCategory: seatCategories,
      byZone: Object.fromEntries(Object.entries(seatsByZone).sort(([a], [b]) => a.localeCompare(b))),
      cafeBidirectional,
    },
    nav: {
      components: report.navComponents,
      freeCells: report.navFreeCells,
      routeStarts: fixtures.starts.length,
      routes: {
        total: fixtures.routesSummary.total,
        reachableFromAllStarts: fixtures.routesSummary.reachableFromAllStarts,
        failed: fixtures.routesSummary.failed.length,
      },
    },
    render: {
      previewFile: "art/previews/stack-map-1x.png",
      width: previewPng.width,
      height: previewPng.height,
      opaquePixels: previewOpaque,
      partialAlpha: previewPartial,
      distinctColors: previewColors.size,
    },
    previewDigests: {
      file: "art/reports/preview-digests.json",
      schema: digest.schema,
      count: Object.keys(digest.files ?? {}).length,
      sha256: sha256(digestBytes),
    },
    goldenTotals: golden.totals,
  };
}

function fs_read(file) {
  return fs.readFileSync(file);
}

/** Optional volatile/perf summary copied from stackPreviews output. */
export function readPerformance(root = ROOT) {
  const file = path.join(root, "art/reports/preview-metrics.json");
  if (!fs.existsSync(file)) {
    return {
      sourceFile: "art/reports/preview-metrics.json",
      status: "missing",
      note: "Run the preview generator to populate basic timing/cache ranges.",
    };
  }
  const m = readJson(file);
  return {
    sourceFile: "art/reports/preview-metrics.json",
    schema: m.schema,
    measuredAt: m.measuredAt,
    environment: m.environment,
    reportedAs: "informational timing/cache ranges — not exact contract gates",
    composedMap: m.composedMap,
    timingsMs: m.timingsMs,
  };
}

export function buildSnapshot(root = ROOT) {
  const deterministic = buildDeterministicSnapshot(root);
  return { ...deterministic, performance: readPerformance(root) };
}

export function snapshotDeterministicPart(snapshot) {
  const copy = { ...snapshot };
  delete copy.performance;
  return copy;
}

export function renderGeneratedMarkdown(snapshot) {
  const d = snapshotDeterministicPart(snapshot);
  const s = d.seats;
  const p = d.props;
  const n = d.nav;
  const ROOM_KIND_LABELS = { large: "large", meeting: "meeting", pod: "pod", booth: "booth", coffee: "café" };
  const roomKinds = Object.entries(d.layout.roomKinds)
    .map(([k, v]) => `${v} ${ROOM_KIND_LABELS[k] ?? k}${v === 1 ? "" : k === "pod" ? "s" : k === "coffee" ? "s" : "s"}`)
    .join(", ")
    .replace(/1 large s|1 large/g, "1 large room")
    .replace(/2 larges/g, "2 large rooms")
    .replace(/4 meetings/g, "4 meeting rooms")
    .replace(/1 cafés/g, "1 café");
  const cats = Object.entries(s.byCategory)
    .map(([k, v]) => `${v} ${k}${k === "sofa" ? " seats" : ""}`)
    .join(", ");
  const doorSides = `N${d.layout.doorsBySide.north}/S${d.layout.doorsBySide.south}/E${d.layout.doorsBySide.east}/W${d.layout.doorsBySide.west}`;
  const rg = d.regions;
  const regionFact = rg
    ? `**${rg.total} logical regions = ${rg.walled} walled room regions + ${rg.open} wall-less open regions** (${rg.openIds.join(", ")}; coffee shop room acts as open floor, no Coffee Shop region) · `
    : "";
  return [
    DOC_BEGIN,
    "**Current layout metrics** (generated from the single-source layout, golden and fixtures by `node scripts/metrics_snapshot.mjs --update`; do not hand-edit): " +
      `**${d.render.width}×${d.render.height}** reference render (${d.layout.canvas.w}×${d.layout.canvas.h} source lattice) · ${d.layout.rooms} rooms (${roomKinds}) · ${regionFact}` +
      `${d.layout.doors} doors (${doorSides}; ${d.layout.connectingDoors} connecting) · ${d.layout.sharedWallPairs} shared-wall pairs · ` +
      `${d.floors.total} floors (${d.floors.baseAndCarpets} base/room + ${d.floors.rugs} rugs) · ` +
      `**${p.total} props = ${p.scene} scene + ${p.wall} wall** · ${p.groundSolids} ground SOLIDS + ${p.bySurface.ground - p.groundSolids} passable ground props + ${p.bySurface.tabletop} tabletop · ` +
      `**${s.total} seats** (${s.office} office + ${s.cafe} café; ${cats}) · ` +
      `**${n.components} nav component · ${n.freeCells.toLocaleString("en-US")} free nav cells · ${n.routes.reachableFromAllStarts}/${n.routes.total} routes from ${n.routeStarts} starts · ${s.cafeBidirectional}/${s.cafe} café seats bidirectional** · ` +
      `**${d.render.distinctColors} opaque colours / ${d.render.partialAlpha} partial-alpha** · previews pinned in \`art/reports/preview-digests.json\`; timing/cache ranges in \`art/reports/preview-metrics.json\`.`,
    DOC_END,
  ].join("\n");
}

export function renderGeneratedHtml(snapshot) {
  const d = snapshotDeterministicPart(snapshot);
  const s = d.seats;
  const p = d.props;
  const n = d.nav;
  const span = (text) => `    <span>${text}</span>`;
  return [
    DOC_BEGIN,
    '<div class="facts" data-generated="metrics-snapshot">',
    span(`${d.render.width}×${d.render.height} composed map (${d.layout.canvas.w}×${d.layout.canvas.h} source lattice) · ${d.render.distinctColors} opaque colours / ${d.render.partialAlpha} partial-alpha (≤256 gate)`),
    ...(d.regions
      ? [span(`${d.regions.total} logical regions = ${d.regions.walled} walled rooms + ${d.regions.open} wall-less open areas · coffee shop is open floor (no Coffee Shop Region) · ${d.regions.openIds.join(", ")}`)]
      : []),
    span(`${p.scene} scene props + ${p.wall} wall fixtures = ${p.total} props · ${p.groundSolids} ground SOLIDS · ${p.bySurface.ground - p.groundSolids} passable seated ground props · ${p.bySurface.tabletop} lifted tabletop`),
    span(`${s.total} seats (${s.office} office · ${s.cafe} café: ${Object.entries(s.byCategory).map(([k, v]) => `${v} ${k}`).join(", ")}) · ${d.floors.rugs} rugs · ${d.floors.baseAndCarpets} base/room floors · ${d.layout.starts} starts`),
    span(`${n.components} nav component · ${n.freeCells.toLocaleString("en-US")} free nav cells · ${n.routes.reachableFromAllStarts}/${n.routes.total} routes from ${n.routeStarts} starts · ${s.cafeBidirectional}/${s.cafe} café seats bidirectional`),
    span(`Warm Architect Studio + Espresso Café palette · oak office vs travertine café · 6px hard-seat gaps · ≤49px lounge gaps`),
    span("Integer 2×/3× crops only · nearest-neighbour · previews pinned by art/reports/preview-digests.json"),
    "  </div>",
    DOC_END,
  ].join("\n");
}

export function renderGeneratedDocPage(snapshot) {
  const d = snapshotDeterministicPart(snapshot);
  const perf = snapshot.performance ?? {};
  const countsRows = Object.entries(d.props.byObject)
    .map(([k, v]) => `| \`${k}\` | ${v} |`)
    .join("\n");
  return `# Current metrics snapshot (generated)

> **Generated file — do not hand-edit.** Regenerate with \`node scripts/metrics_snapshot.mjs --update\`.
> Authority: \`art/reports/metrics-snapshot.json\`; layout source \`maps/layout-v2.json\` (${d.source.layoutName}, source hash \`${d.source.sourceHash}\`).

${renderGeneratedMarkdown(snapshot)}

## Layout and navigation

- Canvas: ${d.layout.canvas.w}×${d.layout.canvas.h}; rooms ${JSON.stringify(d.layout.roomKinds)}; doors ${JSON.stringify(d.layout.doorsBySide)} (${d.layout.connectingDoors} connecting); shared-wall pairs ${d.layout.sharedWallPairs}.
- Regions: ${d.regions ? `${d.regions.total} logical regions = ${d.regions.walled} walled room regions + ${d.regions.open} wall-less open regions (${d.regions.openIds.join(", ")}); open-area rooms ${JSON.stringify(d.regions.openAreaRooms)}; Coffee Shop region present ${d.regions.coffeeRegionPresent}` : "n/a"}.
- Floors: ${d.floors.total} total (${JSON.stringify(d.floors.byKind)}); rugs ${d.floors.rugs}, base/room ${d.floors.baseAndCarpets}.
- Routes: ${d.nav.routes.reachableFromAllStarts}/${d.nav.routes.total} from ${d.nav.routeStarts} starts; ${d.seats.cafeBidirectional}/${d.seats.cafe} café bidirectional; ${d.nav.components} nav component; ${d.nav.freeCells} free cells.
- Source provenance: map ${d.source.mapSchema}, fixtures ${d.source.fixturesSchema}, golden ${d.source.goldenSchema}; layout ${d.source.layoutSchema} v${d.source.layoutVersion}.

## Composed preview facts

- \`${d.render.previewFile}\`: ${d.render.width}×${d.render.height}, ${d.render.distinctColors} opaque colours, ${d.render.partialAlpha} partial-alpha, ${d.render.opaquePixels} opaque pixels.
- Preview digest baseline: ${d.previewDigests.count} composed PNGs in \`${d.previewDigests.file}\` (\`${d.previewDigests.schema}\`, sha256 \`${d.previewDigests.sha256}\`).

## Prop counts by object

| Object | Count |
|---|---:|
${countsRows}

## Performance (informational)

- Source: \`${perf.sourceFile ?? "art/reports/preview-metrics.json"}\`${perf.measuredAt ? ` measured ${perf.measuredAt} (${perf.environment?.node ?? "node"} on ${perf.environment?.platform ?? "?"})` : ""}.
- Reported as ranges only; see \`${perf.sourceFile ?? "art/reports/preview-metrics.json"}\` for cold/warm samples, cache counts and map audit. These are not exact contract gates.
`;
}

export function applyDocBlocks(root = ROOT, snapshot = buildSnapshot(root)) {
  const mdBlock = renderGeneratedMarkdown(snapshot);
  const htmlBlock = renderGeneratedHtml(snapshot);
  const failures = [];
  const seen = new Set();
  const blockRe = new RegExp(`${DOC_BEGIN}[\\s\\S]*?${DOC_END}`, "g");
  for (const entry of MANAGED_DOCS) {
    const file = path.join(root, entry.file);
    let text = fs.readFileSync(file, "utf8");
    const matches = [...text.matchAll(blockRe)];
    if (matches.length !== 1) {
      failures.push(`${entry.file}: expected exactly 1 current-metrics block, found ${matches.length}`);
      continue;
    }
    const block = entry.format === "html" ? htmlBlock : mdBlock;
    text = text.replace(blockRe, block);
    fs.writeFileSync(file, text);
    seen.add(entry.file);
  }
  const docPage = renderGeneratedDocPage(snapshot);
  fs.mkdirSync(path.dirname(GENERATED_DOC_PATH), { recursive: true });
  fs.writeFileSync(GENERATED_DOC_PATH, docPage);
  return { failures, updated: [...seen], docPage: path.relative(root, GENERATED_DOC_PATH) };
}

export function checkMetricsSnapshot({
  root = ROOT,
  snapshotPath = path.join(root, "art/reports/metrics-snapshot.json"),
  managedDocs = MANAGED_DOCS,
} = {}) {
  const failures = [];
  if (!fs.existsSync(snapshotPath)) {
    return { failures: [`missing snapshot ${path.relative(root, snapshotPath)} (run node scripts/metrics_snapshot.mjs --update)`] };
  }
  const stored = readJson(snapshotPath);
  if (stored.schema !== SNAPSHOT_SCHEMA) failures.push(`snapshot schema ${stored.schema} != ${SNAPSHOT_SCHEMA}`);
  let current;
  try {
    current = buildSnapshot(root);
  } catch (err) {
    return { failures: [`cannot rebuild snapshot: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const a = snapshotDeterministicPart(stored);
  const b = snapshotDeterministicPart(current);
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  if (ja !== jb) {
    failures.push("snapshot drift: art/reports/metrics-snapshot.json differs from recomputed layout/golden/fixtures/preview facts (run node scripts/metrics_snapshot.mjs --update)");
    // concise field diff
    for (const key of Object.keys(b)) {
      if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
        failures.push(`  - snapshot.${key} drifted`);
      }
    }
  }
  if (!stored.performance || typeof stored.performance !== "object") {
    failures.push("snapshot missing performance block (even if informational)");
  }
  const md = renderGeneratedMarkdown(current);
  const html = renderGeneratedHtml(current);
  const blockRe = new RegExp(`${DOC_BEGIN}[\\s\\S]*?${DOC_END}`, "g");
  for (const entry of managedDocs) {
    const file = path.join(root, entry.file);
    if (!fs.existsSync(file)) {
      failures.push(`${entry.file}: managed doc missing`);
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    const matches = [...text.matchAll(blockRe)];
    if (matches.length !== 1) {
      failures.push(`${entry.file}: expected exactly 1 current-metrics block, found ${matches.length}`);
      continue;
    }
    const expected = entry.format === "html" ? html : md;
    if (matches[0][0] !== expected) {
      failures.push(`${entry.file}: current-metrics block drift (run node scripts/metrics_snapshot.mjs --update)`);
    }
  }
  const docPageExpected = renderGeneratedDocPage(current);
  if (!fs.existsSync(GENERATED_DOC_PATH)) failures.push(`missing generated doc ${path.relative(root, GENERATED_DOC_PATH)}`);
  else if (fs.readFileSync(GENERATED_DOC_PATH, "utf8") !== docPageExpected) {
    failures.push(`${path.relative(root, GENERATED_DOC_PATH)} drift (run node scripts/metrics_snapshot.mjs --update)`);
  }
  return { failures, stored, current };
}

export function updateAll(root = ROOT) {
  const snapshot = buildSnapshot(root);
  fs.mkdirSync(path.dirname(SNAPSHOT_PATH), { recursive: true });
  fs.writeFileSync(path.join(root, "art/reports/metrics-snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`);
  const res = applyDocBlocks(root, snapshot);
  return { snapshot, ...res };
}

export function runCli(argv, io = { log: console.log, error: console.error }) {
  const update = argv.includes("--update");
  const check = argv.includes("--check") || !update;
  try {
    if (update) {
      const res = updateAll();
      if (res.failures.length) {
        io.error("metrics snapshot update FAILED:\n  - " + res.failures.join("\n  - "));
        return 1;
      }
      io.log(
        `metrics snapshot updated: ${Object.keys(res.snapshot.props.byObject).length} prop objects · blocks synced in ${res.updated.length} docs · ${res.docPage}`
      );
      return 0;
    }
    if (check) {
      const { failures, current } = checkMetricsSnapshot();
      if (failures.length) {
        io.error("metrics snapshot check FAILED:\n  - " + failures.join("\n  - "));
        return 1;
      }
      io.log(
        "metrics snapshot check OK: snapshot + README block match; current " +
          `${current.props.total} props / ${current.seats.total} seats`
      );
      return 0;
    }
    return 0;
  } catch (err) {
    io.error(String(err instanceof Error ? err.stack || err.message : err));
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
