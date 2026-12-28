import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { probeBundle, probeDataInventory } from "../perf/probes.ts";
import { percentile, summarize } from "../perf/shared.ts";

describe("baseline report helpers", () => {
  test("percentiles round and clamp for small and large samples", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(summarize([5, 1, 9])).toEqual({ count: 3, p50: 5, p95: 9, max: 9 });
  });

  test("bundle probe enumerates raw/gzip bytes, extensions and source maps", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "voffice-bundle-"));
    mkdirSync(path.join(dir, "assets"), { recursive: true });
    writeFileSync(path.join(dir, "main.js"), "export default 42;\n".repeat(40));
    writeFileSync(path.join(dir, "main.js.map"), "{}");
    writeFileSync(path.join(dir, "assets", "pic.png"), Buffer.from([137, 80, 78, 71]));
    const report = probeBundle(dir);
    expect(report.files).toBe(3);
    expect(report.sourceMaps).toEqual(["main.js.map"]);
    expect(report.byExtension[".js"]?.files).toBe(1);
    expect(report.byExtension[".png"]?.files).toBe(1);
    expect(report.gzipBytes).toBeGreaterThan(0);
    expect(report.rawBytes).toBeGreaterThan(report.gzipBytes);
  });

  test("data inventory counts records without leaking values", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "voffice-data-"));
    writeFileSync(
      path.join(dir, "accounts.json"),
      JSON.stringify([
        { username: "maya", passwordHash: "secret-hash", isAdmin: true },
        { username: "lee", passwordHash: "secret-hash2", isAdmin: false },
      ])
    );
    writeFileSync(path.join(dir, "bans.json"), "[]");
    const report = probeDataInventory(dir);
    expect(report.totalAccounts).toBe(2);
    expect(report.totalBans).toBe(0);
    expect(report.totalClaims).toBe(0);
    expect(report.files[0]?.admins).toBe(1);
    expect(report.files[0]?.schemaHint).toBe("isAdmin,passwordHash,username");
    expect(JSON.stringify(report)).not.toContain("maya");
    expect(JSON.stringify(report)).not.toContain("secret-hash");
  });
});
