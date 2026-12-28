// Approved composed-preview digest baseline guard.
// A visual change to the composed map/previews fails here until it is reviewed
// and deliberately accepted via: node scripts/preview_digests.mjs --update

import { describe, expect, test } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..");
const PREVIEW_DIR = path.join(ROOT, "art/previews");
const BASELINE_PATH = path.join(ROOT, "art/reports/preview-digests.json");
const UPDATE_COMMAND = "node scripts/preview_digests.mjs --update";

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

describe("composed preview digest baseline", () => {
  test("every composed-map and decor preview matches the reviewed SHA-256 baseline", () => {
    const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
    expect(baseline.schema).toBe("voffice-preview-digests/1");
    expect(baseline.updateCommand).toBe(UPDATE_COMMAND);
    const files = Object.keys(baseline.files).sort();
    const current = fs
      .readdirSync(PREVIEW_DIR)
      .filter((name) => /^stack-(map|decor)-.*\.png$/.test(name))
      .sort();
    expect(current, `preview set changed — review crops, then run: ${UPDATE_COMMAND}`).toEqual(files);
    expect(files).toContain("stack-map-1x.png");
    expect(files).toContain("stack-decor-1x.png");
    expect(files).toContain("stack-decor-2x.png");
    expect(files.length).toBeGreaterThanOrEqual(23);
    for (const name of files) {
      const entry = baseline.files[name];
      const file = path.join(PREVIEW_DIR, name);
      expect(sha256(file), `${name} drifted — review at integer zoom, then run: ${UPDATE_COMMAND}`).toBe(
        entry.sha256
      );
      expect(fs.statSync(file).size, `${name} size drift`).toBe(entry.bytes);
    }
  });
});
