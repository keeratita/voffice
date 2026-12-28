// Hard-pixel gate tests for the composed StackStyle map and FlatStyle overview.

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MapPainter, FlatStyle } from "../src/map";
import { hardEdgeAudit } from "../src/map/audit";
import {
  auditPixelBuffer,
  composeStackMap,
  StackStyle,
  type LayoutFixtures,
} from "../src/map/stack";
import type { MapDoc } from "../src/map";
import { loadBakedWorldImagesForTest } from "./helpers/bakedWorld";

const HAS_CANVAS_2D = document.createElement("canvas").getContext("2d") !== null;

describe("painted stack map pixel gate", () => {
  const ROOT = resolve(__dirname, "..", "..");
  const doc = JSON.parse(readFileSync(resolve(ROOT, "maps/office.json"), "utf8")) as MapDoc;
  const fixtures = JSON.parse(
    readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
  ) as LayoutFixtures;

  test("composed stack map is opaque/hard-pixel: 0 partial-alpha and ≤256 colours", () => {
    const images = loadBakedWorldImagesForTest();
    const composed = composeStackMap(doc, fixtures, images, { background: "paperShade" });
    const frame = composed.render();
    const audit = auditPixelBuffer(frame);
    expect(audit.width).toBe(3200);
    expect(audit.height).toBe(1800);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.transparent).toBe(0);
    expect(audit.opaque).toBe(3200 * 1800);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
    expect(audit.distinctColors).toBeGreaterThan(100);
  });

  test.skipIf(!HAS_CANVAS_2D)("StackStyle canvas paint passes the same hard-edge audit", () => {
    const images = loadBakedWorldImagesForTest();
    const canvas = new MapPainter(new StackStyle({ fixtures, images })).paint(doc);
    const audit = hardEdgeAudit(canvas);
    expect(audit.partialAlpha).toBe(0);
    expect(audit.opaque).toBe(3200 * 1800);
    expect(audit.distinctColors).toBeLessThanOrEqual(256);
  });

  test.skipIf(!HAS_CANVAS_2D)(
    "FlatStyle overview remains the schematic exception on the new map extent",
    () => {
      const canvas = new MapPainter(new FlatStyle()).paint(doc);
      expect(canvas.width).toBe(3200);
      expect(canvas.height).toBe(1800);
    }
  );
});
