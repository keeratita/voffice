import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { BUNDLE_BUDGETS } from "../perf/budgets.ts";
import { probeBundle } from "../perf/probes.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CLIENT = path.join(ROOT, "client");
const DIST = path.join(CLIENT, "dist");
const BAKED_DIR = path.join(CLIENT, "src/assets/baked");
const MANIFEST_PATH = path.join(BAKED_DIR, "manifest.json");

interface ManifestArtifact {
  id: string;
  family: string;
  deliveryClass: string;
  dependencies: string[];
  image: string;
  meta: string;
  bytes: number;
  metaBytes: number;
  sha256: string;
  metaSha256: string;
  width: number;
  height: number;
}

interface Manifest {
  schema: string;
  deliveryClasses: string[];
  artifacts: ManifestArtifact[];
  byClass: Record<string, string[]>;
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as Manifest;
const INDEX_HTML = path.join(DIST, "index.html");
const indexHtml = existsSync(INDEX_HTML) ? readFileSync(INDEX_HTML, "utf8") : "";
const BUILT =
  indexHtml.length > 0 &&
  !indexHtml.includes("Rust-embed placeholder") &&
  existsSync(path.join(DIST, "assets"));
const HASHED_FILE = /-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

describe("production bundle + baked asset budgets", () => {
  test("production Angular config locks the initial budget, hashing and no source maps", () => {
    const angular = JSON.parse(readFileSync(path.join(CLIENT, "angular.json"), "utf8")) as {
      projects: Record<
        string,
        {
          architect: {
            build: {
              configurations: {
                production: {
                  sourceMap: boolean;
                  outputHashing: string;
                  optimization: boolean;
                  budgets: Array<{ type: string; maximumWarning: string; maximumError: string }>;
                };
              };
            };
          };
        }
      >;
    };
    const production =
      angular.projects["voffice-client"]!.architect.build.configurations.production;
    expect(production.sourceMap).toBe(false);
    expect(production.outputHashing).toBe("all");
    expect(production.optimization).toBe(true);
    const initial = production.budgets.find((budget) => budget.type === "initial");
    expect(initial).toBeDefined();
    expect(initial!.maximumWarning).toBe("2.3mb");
    expect(initial!.maximumError).toBe("3mb");
    expect(BUNDLE_BUDGETS.maxInitialRawBytes).toBeLessThanOrEqual(2.3 * 1024 * 1024);
  });

  test("baked delivery classes/bytes are complete, on-disk matched and within budget", () => {
    expect(manifest.schema).toBe("voffice-delivery-manifest/1");
    expect(manifest.deliveryClasses).toEqual([
      "boot-critical",
      "contextual-lazy",
      "deferred-decorative",
    ]);
    expect(manifest.artifacts.length).toBeGreaterThan(0);
    const ids = new Set<string>(manifest.artifacts.map((artifact) => artifact.id));
    expect(ids.size).toBe(manifest.artifacts.length);
    const classBytes: Record<string, { count: number; imageBytes: number; metaBytes: number }> = {};
    const byClassExpected: Record<string, string[]> = {};
    for (const cls of manifest.deliveryClasses) {
      classBytes[cls] = { count: 0, imageBytes: 0, metaBytes: 0 };
      byClassExpected[cls] = [];
    }
    let totalImage = 0;
    let totalMeta = 0;
    for (const artifact of manifest.artifacts) {
      expect(manifest.deliveryClasses).toContain(artifact.deliveryClass);
      const bucket = classBytes[artifact.deliveryClass]!;
      bucket.count++;
      bucket.imageBytes += artifact.bytes;
      bucket.metaBytes += artifact.metaBytes;
      byClassExpected[artifact.deliveryClass]!.push(artifact.id);
      totalImage += artifact.bytes;
      totalMeta += artifact.metaBytes;
      // Manifest metadata must describe the files actually checked in.
      const imagePath = path.join(BAKED_DIR, artifact.image);
      const metaPath = path.join(BAKED_DIR, artifact.meta);
      expect(existsSync(imagePath), `missing baked image ${artifact.image}`).toBe(true);
      expect(existsSync(metaPath), `missing baked meta ${artifact.meta}`).toBe(true);
      expect(statSync(imagePath).size, `image bytes drift ${artifact.image}`).toBe(artifact.bytes);
      expect(statSync(metaPath).size, `meta bytes drift ${artifact.meta}`).toBe(artifact.metaBytes);
      expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(artifact.metaSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(artifact.width).toBeGreaterThan(0);
      expect(artifact.height).toBeGreaterThan(0);
      // Dependencies (if any) reference known artifact ids in the same manifest.
      for (const dep of artifact.dependencies) {
        expect(ids.has(dep), `artifact ${artifact.id} has unknown dependency ${dep}`).toBe(true);
      }
    }
    // byClass mirrors artifact assignments exactly (authoritative grouping).
    for (const cls of manifest.deliveryClasses) {
      expect(classBytes[cls]!.count).toBeGreaterThanOrEqual(0);
      expect([...(manifest.byClass[cls] ?? [])].sort()).toEqual(byClassExpected[cls]!.sort());
    }
    expect(Object.keys(classBytes).every((cls) => classBytes[cls]!.count > 0)).toBe(true);
    expect(totalImage).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxBakedImageBytes);
    expect(totalMeta).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxBakedMetaBytes);
    // Delivery classes accounting equals the sum of artifacts.
    const countedImage = Object.values(classBytes).reduce((sum, b) => sum + b.imageBytes, 0);
    const countedMeta = Object.values(classBytes).reduce((sum, b) => sum + b.metaBytes, 0);
    expect(countedImage).toBe(totalImage);
    expect(countedMeta).toBe(totalMeta);
  });

  test("production dist stays within gzip/raw budgets with hashed immutable assets and no maps", () => {
    if (!BUILT) {
      // Fast/local verify may run before any production build. The server build
      // script creates an ignored placeholder when `client/dist` is absent; the
      // full verify bundle stage re-runs this suite right after `bun run build`.
      if (indexHtml) expect(indexHtml).toContain("Rust-embed placeholder");
      return;
    }
    const bundle = probeBundle(DIST);
    expect(bundle.sourceMaps).toEqual([]);
    // Budgets measure only files the initial document loads (entry + static
    // ESM imports). Dynamically imported chunks — lazy OfficeScene (Canvas2D)
    // and the Map Editor — are excluded from initial budgets but still must
    // carry content hashes for immutable caching.
    const js = bundle.initialByExtension[".js"];
    const css = bundle.initialByExtension[".css"];
    const html = bundle.initialByExtension[".html"];
    expect(js).toBeDefined();
    expect(css).toBeDefined();
    expect(html).toBeDefined();
    expect(js!.files).toBeGreaterThanOrEqual(1);
    expect(css!.files).toBe(1);
    expect(html!.files).toBe(1);
    expect(js!.gzipBytes).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxJsGzipBytes);
    expect(css!.gzipBytes).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxCssGzipBytes);
    expect(html!.gzipBytes).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxHtmlGzipBytes);
    const initialRaw = js!.rawBytes + css!.rawBytes + html!.rawBytes;
    expect(initialRaw).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxInitialRawBytes);
    // Both lazily loaded surfaces (Canvas2D OfficeScene runtime, Map Editor
    // shell + compose worker) must live outside the initial graph. Initial
    // JS/CSS must carry zero editor-only code or styles.
    const lazyJs = bundle.lazyFiles.filter((file) => file.endsWith(".js"));
    expect(lazyJs.length).toBeGreaterThanOrEqual(3);
    const readInitial = bundle.initialFiles.map((rel) =>
      readFileSync(path.join(DIST, rel), "utf8")
    );
    for (const content of readInitial) {
      expect(content).not.toContain("Map Editor is keeper-only.");
      expect(content).not.toContain("editorBaseCanvas");
      expect(content).not.toContain("editor-root");
    }
    const lazyContent = bundle.lazyFiles
      .filter((rel) => /\.(?:js|css)$/.test(rel))
      .map((rel) => readFileSync(path.join(DIST, rel), "utf8"))
      .join("\n");
    expect(lazyContent).toContain("Map Editor is keeper-only.");
    expect(lazyContent).toContain("editor-root");
    expect(bundle.initialFiles.filter((file) => file.endsWith(".js"))).not.toContain(lazyJs[0]);
    // Built index references the hashed initial JS/CSS entrypoints, never
    // source paths. Additional statically imported shared chunks are hashed.
    const initialJs = bundle.initialFiles.filter((file) => file.endsWith(".js"));
    const jsEntry = initialJs.find((file) => indexHtml.includes(path.basename(file)));
    const cssFile = bundle.initialFiles.find((file) => file.endsWith(".css"));
    expect(jsEntry).toBeDefined();
    expect(cssFile).toBeDefined();
    expect(jsEntry!).toMatch(HASHED_FILE);
    expect(cssFile!).toMatch(HASHED_FILE);
    expect(indexHtml).toContain(path.basename(cssFile!));
    expect(indexHtml).toContain(path.basename(jsEntry!));
    expect(indexHtml).not.toContain("sourceMappingURL");
    // Every non-index dist file uses an Angular content hash for immutable
    // Caddy caching; baked images are present and counted within the image budget.
    const nonIndex = bundle.fileList.filter((file) => file.path !== "index.html");
    for (const file of nonIndex) {
      expect(file.path, `unhashed dist file ${file.path}`).toMatch(HASHED_FILE);
    }
    const pngs = bundle.fileList.filter((file) => file.path.endsWith(".png"));
    const pngRaw = pngs.reduce((sum, file) => sum + file.bytes, 0);
    expect(pngRaw).toBeLessThanOrEqual(BUNDLE_BUDGETS.maxBakedImageBytes);
    const assetsDir = path.join(DIST, "assets");
    const assetNames = readdirSync(assetsDir).filter((name) => name.endsWith(".png"));
    expect(assetNames.length).toBe(manifest.artifacts.length);
    for (const artifact of manifest.artifacts) {
      const stem = path.posix.basename(artifact.image).replace(/\.[^.]+$/, "");
      const found = assetNames.find((name) => name.startsWith(`${stem}-`));
      expect(found, `dist is missing baked asset ${stem}`).toBeTruthy();
      expect(found!).toMatch(HASHED_FILE);
    }
    // The Character runtime index is now a real hashed fetch, not JSON compiled
    // into the initial JS bundle.
    const characterMeta = manifest.artifacts.find((artifact) => artifact.id === "character.atlas")!;
    const jsonAssets = bundle.fileList.filter((file) => file.path.endsWith(".json"));
    expect(jsonAssets).toHaveLength(1);
    const indexAsset = jsonAssets[0]!;
    expect(indexAsset.path).toMatch(HASHED_FILE);
    expect(path.basename(indexAsset.path)).toMatch(/^character_sheet-.+\.json$/);
    expect(indexAsset.bytes).toBe(characterMeta.metaBytes);
    expect(
      readFileSync(path.join(DIST, indexAsset.path)).equals(
        readFileSync(path.join(BAKED_DIR, characterMeta.meta))
      )
    ).toBe(true);
    const initialJsText = bundle.initialFiles
      .filter((file) => file.endsWith(".js"))
      .map((file) => readFileSync(path.join(DIST, file), "utf8"))
      .join("\n");
    expect(initialJsText).not.toMatch(/"frameMap"\s*:\s*\[/);
    expect(initialJsText).not.toMatch(/\bframeMap\s*:\s*\[\d/);
  });
});
