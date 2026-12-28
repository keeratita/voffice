import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".angular") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.(ts|js|mjs)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

describe("architecture boundaries", () => {
  test("client, tooling and e2e code never imports RxJS, legacy forms or Zone.js", () => {
    const sources = [
      ...walk(path.join(ROOT, "client/src")),
      ...walk(path.join(ROOT, "client/tests")),
      ...walk(path.join(ROOT, "tooling/src")),
      ...walk(path.join(ROOT, "tooling/tests")),
      ...walk(path.join(ROOT, "e2e")),
    ].filter((file) => file !== path.join(ROOT, "tooling/tests/architecture.test.ts"));

    const rules: Array<[string, RegExp]> = [
      ["rxjs import", /\bfrom\s+["']rxjs(?:\/[^"']*)?["']|\brequire\(\s*["']rxjs(?:\/[^"']*)?["']/],
      ["Observable type", /\bObservable\b/],
      ["subscribe()", /\.subscribe\s*\(/],
      ["legacy forms API", /\b(?:ReactiveFormsModule|FormControl|FormGroup|FormBuilder)\b/],
      ["Zone.js import", /\b(?:import|require\().*["']zone\.js["']|from\s+["']zone\.js["']/],
      [
        "Phaser import",
        /\bfrom\s+["']phaser["']|\bimport\(\s*["']phaser["']\s*\)|\brequire\(\s*["']phaser["']\s*\)/,
      ],
    ];
    const offenders: string[] = [];
    for (const file of sources) {
      const rel = path.relative(ROOT, file);
      const text = readFileSync(file, "utf8");
      for (const [label, re] of rules) {
        if (re.test(text)) offenders.push(`${rel}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("Angular TestBed specs stay zoneless-friendly (no explicit detectChanges)", () => {
    const specs: string[] = [];
    const collect = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".angular") {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collect(full);
        else if (entry.name.endsWith(".spec.ts")) specs.push(full);
      }
    };
    collect(path.join(ROOT, "client/src"));
    expect(specs.length).toBeGreaterThanOrEqual(5);
    const offenders = specs.filter((file) => readFileSync(file, "utf8").includes("detectChanges("));
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });

  test("the Angular shell boots zoneless with provideZonelessChangeDetection", () => {
    const config = readFileSync(path.join(ROOT, "client/src/app/app.config.ts"), "utf8");
    expect(config).toMatch(/provideZonelessChangeDetection\s*\(/);
    const html = readFileSync(path.join(ROOT, "client/index.html"), "utf8");
    expect(html).not.toMatch(/zone\.js/);
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "client/package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["zone.js"]).toBeUndefined();
    expect(pkg.devDependencies?.["zone.js"]).toBeUndefined();
    expect(pkg.dependencies?.["rxjs"]).toBeUndefined();
    expect(pkg.devDependencies?.["rxjs"]).toBeUndefined();
  });

  test("client/src/world runtime modules stay framework-free and tested", () => {
    const worldDir = path.join(ROOT, "client/src/world");
    const files = walk(worldDir);
    const tests = files.filter((file) => file.endsWith(".test.ts"));
    const runtime = files.filter((file) => !file.endsWith(".test.ts"));
    expect(tests.length).toBeGreaterThanOrEqual(4);
    expect(runtime.length).toBeGreaterThanOrEqual(4);
    const forbidden: Array<[string, RegExp]> = [
      ["Angular import", /from\s+["']@angular\//],
      ["Phaser import", /from\s+["']phaser["']/],
      [
        "screen/office chrome import",
        /from\s+["']\.\.?\/(?:app|office|hud|overview|main|media|connection|state|wire)(?:\/|\.ts|["'])/,
      ],
      ["Angular/view chrome seam", /\b(?:signal|computed|effect|inject|Component)\b/],
    ];
    const offenders: string[] = [];
    for (const file of runtime) {
      const rel = path.relative(ROOT, file);
      const text = readFileSync(file, "utf8");
      for (const [label, re] of forbidden) {
        if (re.test(text)) offenders.push(`${rel}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
    // Every required hot-path module has a companion framework-free test file
    // co-located under client/src/world/**/*.test.ts.
    for (const name of [
      "characterViews",
      "overlayTransforms",
      "remoteInterpolation",
      "hoverPick",
    ]) {
      expect(existsSync(path.join(worldDir, `${name}.ts`))).toBe(true);
      expect(existsSync(path.join(worldDir, `${name}.test.ts`))).toBe(true);
    }
  });

  test("legacy HUD/scene paths are deleted and DOM ownership stays with Angular", () => {
    expect(existsSync(path.join(ROOT, "client/src/hud.ts"))).toBe(false);
    expect(existsSync(path.join(ROOT, "client/src/office.ts"))).toBe(false);
    const hudSrc = readFileSync(
      path.join(ROOT, "client/src/runtime/office-ui-controller.ts"),
      "utf8"
    );
    const sceneSrc = readFileSync(path.join(ROOT, "client/src/runtime/office-scene.ts"), "utf8");
    const sources = [
      ...walk(path.join(ROOT, "client/src")),
      ...walk(path.join(ROOT, "client/tests")),
      ...walk(path.join(ROOT, "e2e")),
    ];
    const oldImports = sources.filter((file) =>
      /from\s+["'](?:[^"']*\/)?(?:hud|office)(?:\.ts)?["']/.test(readFileSync(file, "utf8"))
    );
    expect(oldImports.map((f) => path.relative(ROOT, f))).toEqual([]);
    const customizerSrc = readFileSync(
      path.join(ROOT, "client/src/app/customizer/customizer.component.ts"),
      "utf8"
    );
    // The Angular self-card owns namesBtn ARIA/inner SVG; the scene only owns
    // the boolean object-name hover state.
    expect(sceneSrc).not.toContain("namesBtn");
    expect(sceneSrc).not.toContain("namesButton");
    expect(sceneSrc).not.toContain("wireObjectNames");
    // The Angular customizer owns aria-expanded and focus restoration via the
    // signal bridge; HUD only publishes cross-component state.
    expect(hudSrc).not.toContain('setAttribute("aria-expanded"');
    expect(hudSrc).not.toContain('getElementById("customizerBtn")');
    expect(hudSrc).toContain("selfCardBridge.setCustomizerExpanded(expanded)");
    expect(customizerSrc).toContain('document.getElementById("customizerBtn")?.focus()');
    // Room plaque hover comes from the scene's pointer projection hook, not a
    // legacy HUD listener attached directly to #world; Angular owns lobby DOM.
    expect(hudSrc).not.toContain('getElementById("world")');
    expect(hudSrc).not.toContain('byId("lobby")');
    expect(hudSrc).toContain("hoverPlaque(");
    expect(sceneSrc).toContain("this.hud.hoverRegion?.(region)");
  });

  test("module-size ratchet: production modules stay below the 2,200-line ceiling", () => {
    // `client/src/wire.ts` is generated by `emit-contract` from
    // `server/contract/src/lib.rs`; its size tracks the protocol
    // surface and is checked by `contract:check`, not hand-edited here.
    const generatedWire = path.join(ROOT, "client/src/wire.ts");
    const clientFiles = walk(path.join(ROOT, "client/src")).filter(
      (file) =>
        file.endsWith(".ts") &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".spec.ts") &&
        !file.includes(`${path.sep}contracts${path.sep}`) &&
        file !== generatedWire
    );
    const serverFiles: string[] = [];
    const serverWalk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) serverWalk(full);
        else if (entry.name.endsWith(".rs")) serverFiles.push(full);
      }
    };
    serverWalk(path.join(ROOT, "server/src"));
    const oversized = [...clientFiles, ...serverFiles]
      .map((file) => ({
        file: path.relative(ROOT, file),
        lines: readFileSync(file, "utf8").split("\n").length - 1,
      }))
      .filter((entry) => entry.lines > 2200);
    expect(oversized).toEqual([]);
  });

  test("the client uses native Signal Forms and httpResource directly", () => {
    const appSources = walk(path.join(ROOT, "client/src/app")).map((f) => readFileSync(f, "utf8"));
    expect(appSources.some((s) => /from\s+["']@angular\/forms\/signals["']/.test(s))).toBe(true);
    const session = readFileSync(
      path.join(ROOT, "client/src/app/services/session.service.ts"),
      "utf8"
    );
    expect(session).toMatch(/httpResource/);
  });

  test("client follows Angular 22 defaults (implicit OnPush, default fetch HttpClient, @Service)", () => {
    const files = walk(path.join(ROOT, "client/src/app"));
    const offenders: string[] = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file);
      const text = readFileSync(file, "utf8");
      if (/changeDetection:\s*ChangeDetectionStrategy\.OnPush/.test(text)) {
        offenders.push(`${rel}: explicit OnPush`);
      }
      if (/\bwithFetch\b/.test(text)) offenders.push(`${rel}: deprecated withFetch`);
      if (/@Injectable\s*\(/.test(text)) offenders.push(`${rel}: legacy @Injectable service`);
    }
    expect(offenders).toEqual([]);
    const config = readFileSync(path.join(ROOT, "client/src/app/app.config.ts"), "utf8");
    expect(config).toMatch(/provideHttpClient\(\)/);
    expect(config).toMatch(/provideZonelessChangeDetection\(\)/);
    const session = readFileSync(
      path.join(ROOT, "client/src/app/services/session.service.ts"),
      "utf8"
    );
    expect(session).toMatch(/@Service\(\)/);
  });

  test("active bundles avoid source maps", () => {
    const dist = path.join(ROOT, "client/dist");
    if (!statSync(dist).isDirectory()) return;
    // A built dist must never contain source maps; the checked-in placeholder
    // has no assets directory at all.
    const assets = path.join(dist, "assets");
    let hasMaps = false;
    try {
      hasMaps = walk(assets).some((file) => file.endsWith(".map"));
    } catch {
      hasMaps = false;
    }
    expect(hasMaps).toBe(false);
  });
});
