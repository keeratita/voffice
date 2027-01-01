// Pipeline hardening tests (typed Vitest): CLI flag validation,
// idempotent temp-copy remap, atomic-if-changed generated outputs, stale
// pruning, and verify:pipeline failure aggregation.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { __internals } from "../../scripts/bake_art.mjs";
import {
  checkWorldMasters,
  MANIFEST_PATH,
  RECIPES_DIR,
  runCli as runWorldMastersCli,
} from "../../scripts/world_masters.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function directoryDigest(dir: string): string {
  const entries: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(png|json)$/.test(entry.name)) {
        entries.push(`${path.relative(dir, full)}:${fs.readFileSync(full).toString("base64")}`);
      }
    }
  };
  walk(dir);
  return entries.join("\n");
}

function tempWorld(): { dir: string; manifestPath: string; recipesDir: string } {
  const dir = tmpDir("voffice-world-masters-");
  const manifestPath = path.join(dir, "manifest.json");
  const recipesDir = path.join(dir, "recipes");
  fs.copyFileSync(MANIFEST_PATH, manifestPath);
  fs.cpSync(RECIPES_DIR, recipesDir, { recursive: true });
  return { dir, manifestPath, recipesDir };
}

function silentIo() {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    errors,
    io: {
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
    },
  };
}

describe("Pipeline hardening", () => {
  test("world_masters rejects conflicting/unknown flags without touching recipes", () => {
    const before = directoryDigest(RECIPES_DIR);
    for (const argv of [
      ["--write", "--dry-run"],
      ["--dry-run"],
      ["--remap"],
      ["--remap", "--write"],
      ["--bogus"],
      ["--check", "--remap", "floorA=floorB"],
    ]) {
      const { io, errors } = silentIo();
      const code = runWorldMastersCli(argv, io);
      expect(code, `argv=${argv.join(" ")}`).toBe(1);
      expect(errors.join("\n")).not.toBe("");
    }
    expect(directoryDigest(RECIPES_DIR)).toBe(before);
  });

  test("world_masters --remap --write applies once on a temp copy and re-runs idempotently", () => {
    const world = tempWorld();
    const { manifestPath, recipesDir, dir } = world;
    const silent = silentIo();
    const code = runWorldMastersCli(["--remap", "floorA=floorB", "--write"], silent.io, {
      manifestPath,
      recipesDir,
    });
    expect(code, silent.errors.join("\n")).toBe(0);
    expect(silent.logs.join("\n")).toMatch(/remapped \d+ layer\(s\)/);
    expect(silent.logs.join("\n")).not.toContain("would remap");
    const afterFirst = directoryDigest(dir);
    // Temp outputs are complete and pass the token-recipe check.
    const check = checkWorldMasters({ manifestPath, recipesDir });
    expect(check.failures).toEqual([]);

    const second = silentIo();
    const code2 = runWorldMastersCli(["--remap", "floorA=floorB", "--write"], second.io, {
      manifestPath,
      recipesDir,
    });
    expect(code2, second.errors.join("\n")).toBe(0);
    expect(second.logs.join("\n")).toContain("remapped 0 layer(s)");
    expect(directoryDigest(dir)).toBe(afterFirst);

    // Dry-run on the already-remapped copy still neither writes nor errors.
    const dry = silentIo();
    const codeDry = runWorldMastersCli(["--remap", "floorA=floorB", "--dry-run"], dry.io, {
      manifestPath,
      recipesDir,
    });
    expect(codeDry, dry.errors.join("\n")).toBe(0);
    expect(dry.logs.join("\n")).toContain("would remap 0 layer(s)");
    expect(directoryDigest(dir)).toBe(afterFirst);
  });

  test("writeRuntimeOutputs/writePreviews write-if-changed, prune stale generated files, keep unrelated files", () => {
    const outDir = tmpDir("voffice-runtime-out-");
    const previewDir = tmpDir("voffice-preview-out-");
    const results = [
      {
        publish: true,
        art: { runtime: { image: "demo/a.png", meta: "demo/a.json" } },
        pngBytes: Buffer.from([137, 80, 78, 71, 1, 2, 3]),
        metaText: '{"artifact":"demo.a"}\n',
      },
    ];
    const manifest = {
      schema: "voffice-delivery-manifest/1",
      deliveryClasses: ["boot-critical"],
      artifacts: [{ id: "demo.a", deliveryClass: "boot-critical" }],
      byClass: { "boot-critical": ["demo.a"] },
    };
    // Pre-existing stale generated files and unrelated files.
    fs.mkdirSync(path.join(outDir, "stale-dir"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "stale.png"), "stale");
    fs.writeFileSync(path.join(outDir, "stale-dir", "gone.json"), "{}");
    fs.writeFileSync(path.join(outDir, "README.txt"), "keep me");
    fs.writeFileSync(path.join(outDir, "notes.dat"), "also keep");
    const previews = new Map<string, Buffer>([
      ["preview_a-1x.png", Buffer.from([1, 2, 3, 4])],
      ["preview_a-2x.png", Buffer.from([5, 6, 7, 8])],
    ]);
    fs.writeFileSync(path.join(previewDir, "unrelated-preview.png"), "keep preview");
    fs.writeFileSync(path.join(previewDir, "notes.txt"), "keep txt");

    const runtimeWrites = __internals.writeRuntimeOutputs(results, manifest, outDir, {
      write: true,
    });
    const previewWrites = __internals.writePreviews(previews, previewDir, { write: true });
    expect(runtimeWrites.length).toBe(3); // image + meta + manifest
    expect(previewWrites.length).toBe(2);
    expect(fs.existsSync(path.join(outDir, "stale.png"))).toBe(false);
    expect(fs.existsSync(path.join(outDir, "stale-dir", "gone.json"))).toBe(false);
    expect(fs.readFileSync(path.join(outDir, "README.txt"), "utf8")).toBe("keep me");
    expect(fs.readFileSync(path.join(outDir, "notes.dat"), "utf8")).toBe("also keep");
    expect(fs.existsSync(path.join(previewDir, "unrelated-preview.png"))).toBe(true);
    expect(fs.existsSync(path.join(previewDir, "notes.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(outDir, "demo/a.png"))).toEqual(results[0]!.pngBytes);
    expect(fs.readFileSync(path.join(outDir, "demo/a.json"), "utf8")).toBe(results[0]!.metaText);

    // Same bytes -> second pass writes nothing (mtimes unchanged, no temp files).
    const mtimes = [
      path.join(outDir, "demo/a.png"),
      path.join(outDir, "demo/a.json"),
      path.join(outDir, "manifest.json"),
      path.join(previewDir, "preview_a-1x.png"),
    ].map((file) => fs.statSync(file).mtimeMs);
    const waitStart = Date.now();
    while (Date.now() - waitStart < 15) {
      // ensure a 15ms clock separation so any rewrite changes mtime numeric value
    }
    __internals.writeRuntimeOutputs(results, manifest, outDir, { write: true });
    __internals.writePreviews(previews, previewDir, { write: true });
    expect(
      [
        path.join(outDir, "demo/a.png"),
        path.join(outDir, "demo/a.json"),
        path.join(outDir, "manifest.json"),
        path.join(previewDir, "preview_a-1x.png"),
      ].map((file) => fs.statSync(file).mtimeMs)
    ).toEqual(mtimes);
    const tempLeftovers = [
      ...fs.readdirSync(outDir, { recursive: true }),
      ...fs.readdirSync(previewDir, { recursive: true }),
    ].filter((name) => String(name).includes(".tmp-"));
    expect(tempLeftovers).toEqual([]);

    // Changed bytes update atomically and do not disturb unrelated files.
    const changed = [{ ...results[0]!, pngBytes: Buffer.from([9, 9, 9, 9]) }];
    __internals.writeRuntimeOutputs(changed, manifest, outDir, { write: true });
    expect(fs.readFileSync(path.join(outDir, "demo/a.png"))).toEqual(changed[0]!.pngBytes);
    expect(fs.statSync(path.join(outDir, "README.txt")).mtimeMs).toBeGreaterThan(0);
  });

  test("partial-family runtime writes keep manifest-listed artifacts from other families", () => {
    const outDir = tmpDir("voffice-runtime-family-");
    fs.mkdirSync(path.join(outDir, "world"), { recursive: true });
    fs.mkdirSync(path.join(outDir, "character"), { recursive: true });
    fs.writeFileSync(path.join(outDir, "character", "keep.png"), "character-png");
    fs.writeFileSync(path.join(outDir, "character", "keep.json"), "{}");
    fs.writeFileSync(path.join(outDir, "world", "stale.png"), "stale");
    const manifest = {
      schema: "voffice-delivery-manifest/1",
      deliveryClasses: ["boot-critical"],
      artifacts: [
        { id: "world.new", image: "world/new.png", meta: "world/new.json" },
        { id: "character.keep", image: "character/keep.png", meta: "character/keep.json" },
      ],
      byClass: { "boot-critical": ["world.new", "character.keep"] },
    };
    const results = [
      {
        publish: true,
        art: { runtime: { image: "world/new.png", meta: "world/new.json" } },
        pngBytes: Buffer.from([1, 2, 3]),
        metaText: "{}\n",
      },
    ];
    __internals.writeRuntimeOutputs(results, manifest, outDir, { write: true });
    expect(fs.readFileSync(path.join(outDir, "character", "keep.png"), "utf8")).toBe(
      "character-png"
    );
    expect(fs.existsSync(path.join(outDir, "character", "keep.json"))).toBe(true);
    expect(fs.readFileSync(path.join(outDir, "world", "new.png"))).toEqual(Buffer.from([1, 2, 3]));
    expect(fs.existsSync(path.join(outDir, "world", "stale.png"))).toBe(false);
  });

  test("writeAtomicIfChanged preserves existing content when a write fails mid-commit", () => {
    const dir = tmpDir("voffice-atomic-failure-");
    const file = path.join(dir, "target.bin");
    fs.writeFileSync(file, "original");
    const originalMode = fs.statSync(dir).mode;
    try {
      fs.chmodSync(dir, 0o555);
      expect(() => __internals.writeAtomicIfChanged(file, Buffer.from("replacement"))).toThrow();
    } finally {
      fs.chmodSync(dir, originalMode);
    }
    expect(fs.readFileSync(file, "utf8")).toBe("original");
    expect(fs.readdirSync(dir).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  test("verify:pipeline aggregates failures: injected failing stage exits non-zero and stops", () => {
    const result = spawnSync(
      process.execPath,
      ["tooling/src/verify-pipeline.ts", "--inject-failing-stage"],
      { cwd: ROOT, encoding: "utf8" }
    );
    expect(result.status).toBe(1);
    const combined = `${result.stdout}\n${result.stderr}`;
    expect(combined).toContain("injected failing stage");
    expect(combined).toContain("FAIL");
    // Stages after the injected failure must not run.
    expect(combined).not.toContain("baked art drift");
  });

  test("verify:pipeline --skip-covered-by-tooling omits only checks run in test:tooling", async () => {
    const { cliChecks } = await import("../src/verify-pipeline.ts");
    const full = cliChecks([]);
    const ci = cliChecks(["--skip-covered-by-tooling"]);
    expect(full.some((c) => c.label === "character masters drift")).toBe(true);
    expect(full.some((c) => c.label === "baked art drift + pixel gates")).toBe(true);
    expect(ci.some((c) => c.label === "character masters drift")).toBe(false);
    expect(ci.some((c) => c.label === "baked art drift + pixel gates")).toBe(false);
    expect(full.length - ci.length).toBe(2);
    expect(ci.some((c) => c.label === "independent Rust geometry audit")).toBe(true);
    expect(ci.some((c) => c.label === "metrics snapshot + doc drift")).toBe(true);
  });

  test("author_character_masters --check matches committed masters and generated catalog", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/author_character_masters.mjs", "--check"],
      {
        cwd: ROOT,
        encoding: "utf8",
      }
    );
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain("author_character_masters check OK");
    expect(result.stdout).toContain("catalog.generated.ts");
  });
});
