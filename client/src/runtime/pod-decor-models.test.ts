import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { POD_DECOR_CATALOG } from "../contracts/pod-decor.generated";
import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { POD_EXTRA_ACCENT_RAMPS, POD_EXTRA_PLANT_SPECIES } from "../map/stack/podDecorModels";
import { hasSeasonalWallArt, renderSeasonalWallArt } from "../map/stack/podDecorSeasonalWall";
import { resolveGroundVolume, resolveTabletopVolume } from "./pod-decor-layer";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

describe("expanded pod decor catalog (+10 plants, chairs, desks, styles, furniture)", () => {
  it("exposes 15 accent styles and 18 plant species (72 variants per size)", () => {
    expect(POD_DECOR_CATALOG.accentKeys.length).toBe(15);
    expect(Object.keys(POD_EXTRA_ACCENT_RAMPS).length).toBe(10);
    expect(POD_EXTRA_PLANT_SPECIES.length).toBe(10);
    expect(POD_DECOR_CATALOG.plantVariants.length).toBe(72);
  });

  it("resolves a valid, envelope-exact voxel volume for every catalog object", () => {
    for (const [id, entry] of Object.entries(POD_DECOR_CATALOG.objects)) {
      const prop = PROP_CATALOG[id];
      expect(prop, `${id} in PROP_CATALOG`).toBeDefined();
      const fp = prop!.footprint!;
      if (entry.surface === "wall") continue;
      if (entry.surface === "tabletop") {
        const vol = resolveTabletopVolume(id, entry.defaultVariant, FIXTURES, `t_${id}`, "pod1");
        expect(vol, `${id} tabletop volume`).not.toBeNull();
        expect(vol!.w, `${id} w`).toBe(fp.w);
        expect(vol!.l, `${id} l`).toBe(fp.h);
        expect(vol!.occCount, `${id} occ`).toBeGreaterThan(0);
        expect(vol!.vNorm, `${id} normals`).not.toBeNull();
      } else {
        const vol = resolveGroundVolume(
          id,
          entry.defaultVariant,
          entry.defaultAccent,
          FIXTURES,
          `g_${id}`,
          "pod1"
        );
        expect(vol, `${id} ground volume`).not.toBeNull();
        expect(vol!.w, `${id} w`).toBe(fp.w);
        expect(vol!.l, `${id} l`).toBe(fp.h);
        expect(vol!.occCount, `${id} occ`).toBeGreaterThan(0);
        expect(vol!.vNorm, `${id} normals`).not.toBeNull();
      }
    }
  });

  it("gives every new plant species a distinct top-down silhouette across both sizes", () => {
    for (const object of ["plant_small", "plant_large"] as const) {
      const signatures = new Set<string>();
      for (const sp of POD_EXTRA_PLANT_SPECIES) {
        const vol = resolveGroundVolume(
          object,
          `${sp}:clay`,
          undefined,
          FIXTURES,
          `p_${sp}`,
          "pod1"
        );
        expect(vol, `${object}:${sp}`).not.toBeNull();
        const bits: number[] = [];
        for (let y = 0; y < vol!.l; y++) {
          for (let x = 0; x < vol!.w; x++) {
            let hit = 0;
            for (let z = 0; z < vol!.h; z++) {
              if (vol!.occ[z * vol!.strideZ + y * vol!.w + x]) {
                hit = 1;
                break;
              }
            }
            bits.push(hit);
          }
        }
        signatures.add(bits.join(""));
      }
      expect(signatures.size).toBe(POD_EXTRA_PLANT_SPECIES.length);
    }
  });

  it("applies all 15 accent styles to chair, armchair, and sofa preserving envelopes", () => {
    for (const accent of POD_DECOR_CATALOG.accentKeys) {
      const chair = resolveGroundVolume("chair", undefined, accent, FIXTURES, "c", "pod1")!;
      const armchair = resolveGroundVolume("armchair", undefined, accent, FIXTURES, "a", "pod1")!;
      const sofa = resolveGroundVolume("sofa", undefined, accent, FIXTURES, "s", "pod1")!;
      expect([chair.w, chair.l, chair.h]).toEqual([28, 26, 24]);
      expect([armchair.w, armchair.l, armchair.h]).toEqual([40, 30, 24]);
      expect([sofa.w, sofa.l, sofa.h]).toEqual([92, 32, 27]);
    }
  });

  it("includes all 170 catalog objects, with hard-alpha wall sprites for every procedural wall piece", () => {
    expect(Object.keys(POD_DECOR_CATALOG.objects).length).toBe(170);
    const seasonalWall = Object.entries(POD_DECOR_CATALOG.objects).filter(
      ([id, e]) => e.surface === "wall" && hasSeasonalWallArt(id)
    );
    expect(seasonalWall.length).toBe(23);
    for (const [id, entry] of seasonalWall) {
      const fp = PROP_CATALOG[id]!.footprint!;
      const variants = entry.variants ?? [entry.defaultVariant];
      for (const variant of variants) {
        const buf = renderSeasonalWallArt(id, variant);
        expect(buf, `${id}:${variant ?? ""}`).not.toBeNull();
        expect(buf!.width).toBe(fp.w);
        expect(buf!.height).toBe(fp.h);
        let opaque = 0;
        for (let i = 0; i < buf!.data.length; i++) {
          const a = buf!.data[i]! >>> 24;
          expect(a === 0 || a === 255).toBe(true);
          if (a === 255) opaque++;
        }
        expect(opaque).toBeGreaterThan(0);
      }
    }
  });
});
