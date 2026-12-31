import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

function readJson<T>(rel: string): T {
  return JSON.parse(readFileSync(path.join(ROOT, rel), "utf8")) as T;
}

describe("toolchain pins and workspace skeleton", () => {
  test("Bun + Rust pins agree across packageManager, lockfile and workspace (no Node or Phaser)", () => {
    const root = readJson<{
      engines?: { node?: string };
      packageManager?: string;
      workspaces?: string[];
    }>("package.json");
    expect(existsSync(path.join(ROOT, ".nvmrc"))).toBe(false);
    expect(root.engines?.node).toBeUndefined();
    expect(root.packageManager).toBe("bun@1.5.0");
    expect(root.workspaces).toEqual(["client", "tooling"]);
    expect(existsSync(path.join(ROOT, "bun.lock"))).toBe(true);
    expect(existsSync(path.join(ROOT, "package-lock.json"))).toBe(false);
    expect(existsSync(path.join(ROOT, "client/bun.lock"))).toBe(false);
    expect(existsSync(path.join(ROOT, "client/package-lock.json"))).toBe(false);
    expect(existsSync(path.join(ROOT, "client/bunfig.toml"))).toBe(true);
    expect(existsSync(path.join(ROOT, "Makefile"))).toBe(false);
    const client = readJson<{ dependencies?: Record<string, string> }>("client/package.json");
    expect(client.dependencies?.["phaser"]).toBeUndefined();
    expect(existsSync(path.join(ROOT, "scripts/geometry.py"))).toBe(false);
    expect(existsSync(path.join(ROOT, "scripts/generated_rules.py"))).toBe(false);
    expect(existsSync(path.join(ROOT, "ops/package_release.py"))).toBe(false);
  });

  test("Rust toolchain pin matches the compiled rustc", () => {
    const toml = readFileSync(path.join(ROOT, "rust-toolchain.toml"), "utf8");
    expect(toml).toContain('channel = "1.97.1"');
    expect(toml).toContain("clippy");
    expect(toml).toContain("rustfmt");
    const version = execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim();
    expect(version.startsWith("rustc 1.97.1")).toBe(true);
  });

  test("Angular 22 CLI + zoneless/Signal Forms/httpResource toolchain is pinned coherently", () => {
    const client = readJson<{
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }>("client/package.json");
    for (const dep of [
      "@angular/common",
      "@angular/compiler",
      "@angular/core",
      "@angular/forms",
      "@angular/platform-browser",
    ]) {
      expect(client.dependencies?.[dep]).toBe("22.3.4");
    }
    expect(client.devDependencies?.["@angular/cli"]).toBe("22.3.2");
    expect(client.devDependencies?.["@angular/build"]).toBe("22.3.2");
    expect(client.devDependencies?.["@angular/compiler-cli"]).toBe("22.3.4");
    expect(client.devDependencies?.["typescript"]).toBe("~6.0.3");
    expect(client.devDependencies?.["vitest"]).toBe("^5.1.2");
    expect(client.devDependencies?.["vite"]).toBeUndefined();
    expect(client.dependencies?.["@angular/router"]).toBeUndefined();
    expect(client.dependencies?.["@angular/material"]).toBeUndefined();
    expect(client.dependencies?.["zone.js"]).toBeUndefined();
    expect(existsSync(path.join(ROOT, "client/vite.config.ts"))).toBe(false);
  });

  test("Angular builder uses the application builder, Vitest unit-test builder and no production source maps", () => {
    const angular = readJson<{
      projects: Record<
        string,
        {
          architect: Record<
            string,
            {
              builder: string;
              options?: Record<string, unknown>;
              configurations?: Record<string, Record<string, unknown>>;
            }
          >;
        }
      >;
    }>("client/angular.json");
    const project = angular.projects["voffice-client"];
    expect(project?.architect["build"]?.builder).toBe("@angular/build:application");
    expect(project?.architect["test"]?.builder).toBe("@angular/build:unit-test");
    expect(project?.architect["test"]?.options?.["runner"]).toBe("vitest");
    const prod = project?.architect["build"]?.configurations?.["production"];
    expect(prod?.["sourceMap"]).toBe(false);
    expect(prod?.["outputHashing"]).toBe("all");
    const options = project?.architect["build"]?.options;
    expect(options?.["loader"]).toBeTruthy();
  });

  test("no machine-specific Playwright browser cache paths remain in scripts/tooling/e2e", () => {
    const roots = ["scripts", "tooling", "e2e"];
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (rel !== "scripts/legacy") scan(rel);
        } else if (/\.(mjs|ts)$/.test(entry.name)) {
          const text = readFileSync(path.join(ROOT, rel), "utf8");
          if (/Library\/Caches\/ms-playwright\/chromium-\d+/.test(text)) offenders.push(rel);
        }
      }
    };
    for (const dir of roots) if (existsSync(path.join(ROOT, dir))) scan(dir);
    expect(offenders).toEqual([]);
  });

  test("tooling project is strict Bun TypeScript with erasable syntax", () => {
    const tsconfig = readJson<{ compilerOptions?: Record<string, unknown> }>(
      "tooling/tsconfig.json"
    );
    expect(tsconfig.compilerOptions?.["erasableSyntaxOnly"]).toBe(true);
    expect(tsconfig.compilerOptions?.["strict"]).toBe(true);
    expect(tsconfig.compilerOptions?.["allowImportingTsExtensions"]).toBe(true);
  });

  test("client build output is untracked and ignored", () => {
    const tracked = execFileSync("git", ["ls-files", "client/dist"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter(Boolean);
    expect(tracked).toEqual([]);
    for (const file of ["client/dist/index.html", "client/dist/main-ABCDEFGH.js"]) {
      const ignored = spawnSync("git", ["check-ignore", "-q", file], { cwd: ROOT });
      expect(ignored.status, `${file} should be gitignored`).toBe(0);
    }
  });
});
