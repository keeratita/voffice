// @ts-nocheck -- legacy pipeline test migrated from node:test to Vitest.
// Regression-hardening tests: metrics/doc drift, token-indexed world
// master authoring/remap, and committed preview digest baseline.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "bun:test";
import { authorWorldDecor } from "../../../scripts/author_world_decor.mjs";
import {
  buildSnapshot,
  checkMetricsSnapshot,
  MANAGED_DOCS,
  renderGeneratedMarkdown,
  SNAPSHOT_PATH,
} from "../../../scripts/metrics_snapshot.mjs";
import {
  BASELINE_PATH,
  checkPreviewDigests,
  PREVIEW_DIR,
  sha256Hex,
} from "../../../scripts/preview_digests.mjs";
import {
  applyRemap,
  checkWorldMasters,
  decodeRecipe,
  encodeRecipe,
  MANIFEST_PATH,
  RECIPES_DIR,
  runCli as runWorldMastersCli,
  WORLD_DIR,
  WorldMasterError,
} from "../../../scripts/world_masters.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");

function tmpFileCopy(source, suffix = ".json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voffice-task22-"));
  const file = path.join(dir, path.basename(source, path.extname(source)) + suffix);
  fs.copyFileSync(source, file);
  return { dir, file };
}

function dirDigest(dir) {
  const h = crypto.createHash("sha256");
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    h.update(name);
    h.update(fs.readFileSync(path.join(dir, name)));
  }
  return h.digest("hex");
}

/* ------------------------ metrics snapshot drift ------------------------- */

test("metrics snapshot and generated active-doc blocks pass on clean state", () => {
  const res = checkMetricsSnapshot();
  assert.deepEqual(res.failures, []);
  assert.ok(res.stored.schema === "voffice-metrics-snapshot/1");
  assert.ok(res.current.source.layoutSchema === "voffice-layout/2");
  assert.ok(res.current.source.mapSchema === "voffice-map/2");
  assert.ok(res.current.source.fixturesSchema === "voffice-layout-fixtures/2");
  assert.ok(res.current.source.goldenSchema === "voffice-geometry-golden/2");
  assert.match(res.current.source.layoutName, /Option C/);
  assert.ok(!res.current.source.layoutName.includes("Option B"));
  assert.ok(res.current.performance, "snapshot carries informational perf block");
  assert.ok(res.current.performance.timingsMs?.mapRender?.warm?.range?.length === 2);
  assert.equal(res.current.seats.cafeBidirectional, res.current.seats.cafe);
  assert.equal(res.current.nav.routes.failed, 0);
  // Every managed doc carries exactly one generated marker block.
  for (const entry of MANAGED_DOCS) {
    const text = fs.readFileSync(path.join(ROOT, entry.file), "utf8");
    assert.equal(
      (text.match(/<!-- current-metrics:begin -->/g) ?? []).length,
      1,
      `${entry.file} has one generated block`
    );
  }
});

test("metrics snapshot drift fails on an intentional count mutation", () => {
  const { file } = tmpFileCopy(SNAPSHOT_PATH);
  const snap = JSON.parse(fs.readFileSync(file, "utf8"));
  snap.props.total += 1;
  fs.writeFileSync(file, `${JSON.stringify(snap, null, 2)}\n`);
  const res = checkMetricsSnapshot({ snapshotPath: file });
  assert.ok(
    res.failures.some((f) => /snapshot drift|snapshot\.props drifted/.test(f)),
    res.failures.join("\n")
  );
});

test("generated metrics block changes when layout facts change (escape hatch check)", () => {
  const snap = buildSnapshot();
  const before = renderGeneratedMarkdown(snap);
  const mutated = structuredClone(snap);
  mutated.props.total += 10;
  const after = renderGeneratedMarkdown(mutated);
  assert.notEqual(before, after);
  assert.match(after, new RegExp(String(mutated.props.total)));
});

/* ----------------------- world master authoring -------------------------- */

test("committed world masters pass token-recipe check and exact token colours", () => {
  const res = checkWorldMasters();
  assert.deepEqual(res.failures, []);
  assert.ok(res.records.length >= 18);
  assert.ok(res.records.length === res.manifest.authoring.layerRecipes);
  for (const rec of res.records) {
    const grid = decodeRecipe(rec.recipe);
    for (const token of grid.cells) {
      if (token !== null) assert.ok(token in res.tokens, `recipe token ${token}`);
    }
  }
});

test("palette-token value drift makes world-master --check fail", () => {
  const { file } = tmpFileCopy(MANIFEST_PATH);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.paletteGroups["world-shared"].tokens.ink[0] = 99;
  fs.writeFileSync(file, JSON.stringify(manifest));
  const res = checkWorldMasters({ manifestPath: file, worldDir: WORLD_DIR });
  assert.ok(
    res.failures.some((f) => /bytes drift from token recipe/.test(f)),
    res.failures.join("\n")
  );
});

test("remap is a one-to-one named-token operation and never touches files on dry run", () => {
  const before = dirDigest(RECIPES_DIR);
  const res = applyRemap("floorA=floorB", { write: false });
  assert.ok(res.remapped > 0, "floorA appears in world recipes");
  assert.ok(res.updates.every((u) => u.changed.length > 0));
  assert.equal(dirDigest(RECIPES_DIR), before);
  assert.throws(
    () => applyRemap("floorA=not_a_real_token", { write: false }),
    /not a world-shared token|is not a world-shared token/
  );
});

test("--remap without --write is a dry run and never writes or discards the remap (PIPE-1)", () => {
  const before = dirDigest(RECIPES_DIR);
  const logs = [];
  const errors = [];
  const code = runWorldMastersCli(["--remap", "floorA=floorB"], {
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  });
  assert.equal(code, 0, errors.join("\n"));
  assert.match(logs.join("\n"), /would remap/);
  assert.ok(
    logs.join("\n").includes("floorA=floorB") || /would remap \d+ layer/.test(logs.join("\n"))
  );
  assert.equal(dirDigest(RECIPES_DIR), before, "dry remap must not modify recipes");
  const bad = runWorldMastersCli(["--check", "--remap", "floorA=floorB"], {
    log: () => {},
    error: () => {},
  });
  assert.equal(bad, 1, "--check cannot silently combine with --remap");
});

test("world decor authoring files pass --check (PIPE-5)", () => {
  const res = authorWorldDecor({ check: true });
  assert.equal(res.checkOk, true);
  assert.ok(res.wallCells > 0 && res.boardCells > 0);
});

test("recipe codec validates dimensions/unknown legend/token references", () => {
  const grid = {
    width: 2,
    height: 2,
    cells: ["floorA", null, "ink", "floorA"],
  };
  const recipe = encodeRecipe(
    { artifact: "demo", layer: "base", output: "backdrop/demo@4x.png" },
    grid
  );
  assert.equal(recipe.schema, "voffice-token-grid/1");
  assert.deepEqual(decodeRecipe(recipe).cells, grid.cells);
  const bad = { ...recipe, rows: [...recipe.rows.slice(0, 1), "...."] };
  assert.throws(() => decodeRecipe(bad), /length/);
  const badLegend = { ...recipe, rows: ["..", ".."] };
  assert.doesNotThrow(() => decodeRecipe(badLegend));
  assert.throws(() => decodeRecipe({ ...recipe, rows: ["ZZ", "ZZ"] }), /unknown legend char/);
  assert.throws(
    () =>
      encodeRecipe(
        { artifact: "x", layer: "y", output: "z" },
        { width: 2, height: 2, cells: ["a"] }
      ),
    WorldMasterError
  );
});

/* -------------------------- preview digests ----------------------------- */

test("preview digest baseline passes on clean state", () => {
  const res = checkPreviewDigests();
  assert.deepEqual(res.failures, []);
  assert.ok(Object.keys(res.baseline.files).length >= 21);
  assert.equal(res.baseline.schema, "voffice-preview-digests/1");
  assert.match(res.baseline.updateCommand, /preview_digests\.mjs --update/);
});

test("preview digest check fails when a baseline digest is mutated or a preview goes missing", () => {
  const { file } = tmpFileCopy(BASELINE_PATH);
  const baseline = JSON.parse(fs.readFileSync(file, "utf8"));
  const victim = "stack-map-pod-3x.png";
  baseline.files[victim].sha256 = sha256Hex(Buffer.from("intentional-drift"));
  fs.writeFileSync(file, JSON.stringify(baseline));
  const res = checkPreviewDigests({ baselinePath: file, previewDir: PREVIEW_DIR });
  assert.ok(
    res.failures.some((f) => f.includes(`preview drift: ${victim}`)),
    res.failures.join("\n")
  );

  const { file: baseline2 } = tmpFileCopy(BASELINE_PATH);
  const b2 = JSON.parse(fs.readFileSync(baseline2, "utf8"));
  delete b2.files["stack-map-1x.png"];
  fs.writeFileSync(baseline2, JSON.stringify(b2));
  const res2 = checkPreviewDigests({ baselinePath: baseline2, previewDir: PREVIEW_DIR });
  assert.ok(res2.failures.some((f) => /baseline missing priority crop stack-map-1x\.png/.test(f)));
  const previewMissing = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "voffice-preview-empty-"))
  );
  const res3 = checkPreviewDigests({ baselinePath: BASELINE_PATH, previewDir: previewMissing });
  assert.ok(res3.failures.some((f) => /missing preview stack-map-1x\.png/.test(f)));
});
