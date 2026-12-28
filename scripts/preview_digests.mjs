#!/usr/bin/env node
// Composed-preview digest baseline.
//
// Every composed-map PNG under `art/previews/stack-map-*.png` is pinned by
// SHA-256. A deliberate visual change requires:
//   1. re-run the preview generator: cd client && ./node_modules/.bin/vite-node preview/stackPreviews.ts
//   2. review the changed images/crops at integer zoom
//   3. update this baseline: node scripts/preview_digests.mjs --update
//   4. commit previews + baseline together.
//
//   node scripts/preview_digests.mjs          # check (default)
//   node scripts/preview_digests.mjs --check
//   node scripts/preview_digests.mjs --update
//
// The client test `client/tests/previewDigests.test.ts` runs the same check so
// unwanted composition drift fails the normal test suite.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { decodePng } from "./lib/png.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
export const PREVIEW_DIR = path.join(ROOT, "art/previews");
export const BASELINE_PATH = path.join(ROOT, "art/reports/preview-digests.json");
export const BASELINE_SCHEMA = "voffice-preview-digests/1";
export const UPDATE_COMMAND = "node scripts/preview_digests.mjs --update";

// Reviewed priority crops are guaranteed members; any new stack-map file also
// requires an explicit baseline update after review.
export const PRIORITY_PREVIEWS = [
  "stack-map-1x.png",
  "stack-map-pods-2x.png",
  "stack-map-pod-3x.png",
  "stack-map-booth-3x.png",
  "stack-map-pod-bank-west-2x.png",
  "stack-map-pod-bank-east-2x.png",
  "stack-map-meeting-2x.png",
  "stack-map-meetings-core-2x.png",
  "stack-map-large-2x.png",
  "stack-map-lobby-2x.png",
  "stack-map-north-commons-2x.png",
  "stack-map-office-approach-2x.png",
  "stack-map-office-central-2x.png",
  "stack-map-office-high-tables-2x.png",
  "stack-map-office-south-lounge-2x.png",
  "stack-map-office-south-street-2x.png",
  "stack-map-coffee-counter-3x.png",
  "stack-map-coffee-upper-2x.png",
  "stack-map-coffee-communal-2x.png",
  "stack-map-coffee-lounge-2x.png",
  "stack-map-door-2x.png",
  "stack-decor-1x.png",
  "stack-decor-2x.png",
];

export function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function listComposedPreviews(previewDir = PREVIEW_DIR) {
  return fs
    .readdirSync(previewDir)
    .filter((name) => /^stack-(map|decor)-.*\.png$/.test(name))
    .sort();
}

export function digestEntry(fullPath) {
  const bytes = fs.readFileSync(fullPath);
  const png = decodePng(bytes);
  return {
    sha256: sha256Hex(bytes),
    bytes: bytes.length,
    width: png.width,
    height: png.height,
  };
}

export function currentPreviewDigests(previewDir = PREVIEW_DIR) {
  const files = {};
  for (const name of listComposedPreviews(previewDir)) {
    files[name] = digestEntry(path.join(previewDir, name));
  }
  return files;
}

export function buildBaseline(previewDir = PREVIEW_DIR) {
  return {
    schema: BASELINE_SCHEMA,
    note:
      "SHA-256 of every reviewed composed-map/decor preview (`art/previews/stack-(map|decor)-*.png`). " +
      `Deliberate update after visual review: ${UPDATE_COMMAND}.`,
    previewDir: "art/previews",
    glob: "stack-(map|decor)-*.png",
    updateCommand: UPDATE_COMMAND,
    files: currentPreviewDigests(previewDir),
  };
}

export function checkPreviewDigests({
  baselinePath = BASELINE_PATH,
  previewDir = PREVIEW_DIR,
} = {}) {
  const failures = [];
  if (!fs.existsSync(baselinePath)) {
    return { failures: [`missing baseline ${path.relative(ROOT, baselinePath)} (run ${UPDATE_COMMAND})`] };
  }
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  if (baseline.schema !== BASELINE_SCHEMA) {
    failures.push(`baseline schema ${baseline.schema} != ${BASELINE_SCHEMA}`);
  }
  const baselineFiles = baseline.files ?? {};
  for (const priority of PRIORITY_PREVIEWS) {
    if (!(priority in baselineFiles)) failures.push(`baseline missing priority crop ${priority}`);
  }
  const current = currentPreviewDigests(previewDir);
  const currentNames = new Set(Object.keys(current));
  const baselineNames = new Set(Object.keys(baselineFiles));
  for (const name of [...baselineNames].sort()) {
    if (!currentNames.has(name)) {
      failures.push(`missing preview ${name} (expected by baseline)`);
      continue;
    }
    const a = baselineFiles[name];
    const b = current[name];
    if (a.sha256 !== b.sha256 || a.bytes !== b.bytes || a.width !== b.width || a.height !== b.height) {
      failures.push(
        `preview drift: ${name} (baseline ${String(a.sha256).slice(0, 12)}… ${a.width}x${a.height}/${a.bytes}B; ` +
          `current ${b.sha256.slice(0, 12)}… ${b.width}x${b.height}/${b.bytes}B)`
      );
    }
  }
  for (const name of [...currentNames].sort()) {
    if (!baselineNames.has(name)) {
      failures.push(`new unreviewed preview ${name} (not in baseline)`);
    }
  }
  return { failures, baseline, current };
}

export function updatePreviewDigests({
  baselinePath = BASELINE_PATH,
  previewDir = PREVIEW_DIR,
} = {}) {
  const baseline = buildBaseline(previewDir);
  fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
  fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}

export function runCli(argv, io = { log: console.log, error: console.error }) {
  const update = argv.includes("--update");
  try {
    if (update) {
      const baseline = updatePreviewDigests();
      io.log(`preview digest baseline updated: ${Object.keys(baseline.files).length} composed previews`);
      return 0;
    }
    const { failures } = checkPreviewDigests();
    if (failures.length) {
      io.error(
        `preview digest check FAILED (${failures.length}):\n  - ${failures.join("\n  - ")}\n` +
          `Review the changed crops at integer zoom, then run: ${UPDATE_COMMAND}`
      );
      return 1;
    }
    io.log(`preview digest check OK: ${PRIORITY_PREVIEWS.length}+ composed previews match baseline SHA-256`);
    return 0;
  } catch (err) {
    io.error(String(err instanceof Error ? err.stack || err.message : err));
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runCli(process.argv.slice(2));
}
