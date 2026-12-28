import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";

const ROOT = path.resolve(import.meta.dirname, "../..");

function markdownFiles(): string[] {
  const files = [
    "README.md",
    "CONTEXT.md",
    "CREDITS.md",
    "ops/README.md",
    "art/masters/README.md",
    "assets/fonts/README.md",
  ].map((f) => path.join(ROOT, f));
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".md")) files.push(full);
    }
  };
  walk(path.join(ROOT, "docs"));
  return files;
}

describe("documentation hygiene", () => {
  test("relative Markdown links resolve", () => {
    const missing: string[] = [];
    for (const file of markdownFiles()) {
      if (!existsSync(file)) continue;
      const text = readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      // Ignore fenced code blocks so shell commands/placeholders don't count.
      const stripped = text.replace(/```[\s\S]*?```/g, "");
      for (const match of stripped.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
        const target = match[1] ?? "";
        if (!target || /^(?:https?:|mailto:|#)/.test(target)) continue;
        const clean = target.split("#")[0];
        if (!clean) continue;
        const resolved = path.resolve(path.dirname(file), clean);
        if (!existsSync(resolved)) missing.push(`${rel} → ${target}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test("README carries the generated layout metrics block", () => {
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8");
    const begin = readme.indexOf("<!-- current-metrics:begin -->");
    const end = readme.indexOf("<!-- current-metrics:end -->");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(begin);
    expect(readme.slice(begin, end)).toContain("Current layout metrics");
    expect(existsSync(path.join(ROOT, "art/reports/metrics-snapshot.json"))).toBe(true);
  });

  test("repository declares its noncommercial license", () => {
    const license = readFileSync(path.join(ROOT, "LICENSE"), "utf8");
    expect(license).toContain("PolyForm Noncommercial License 1.0.0");
    expect(license).not.toContain("Commercial use is permitted");
  });
});
