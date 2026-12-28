// Shared Map Editor compile + compose + hard-pixel audit pipeline. Used by the
// lazy Tier-1 Web Worker and the shell's main-thread fallback so both paths
// produce identical output.

import { compileLayout } from "../map/compiler/layout";
import type { LayoutSpecV3 } from "../map/compiler/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { composeStackMap, type ComposedMapOptions } from "../map/stack/compose";
import { auditPixelBuffer } from "../map/stack/raster";
import type { WorldBakedImages } from "../map/stack/worldAssets";
import type { MapDoc } from "../map/types";
import type {
  EditorCompileAudit,
  EditorCompileFrame,
  EditorCompileNav,
  EditorCompileOutput,
} from "./compile-protocol";

export function buildEditorCompileOutput(
  spec: LayoutSpecV3,
  images: WorldBakedImages,
  background: ComposedMapOptions["background"] = "paperShade"
): EditorCompileOutput {
  const compiled = compileLayout(spec, { strict: false, profile: "custom" }) as {
    mapDoc: MapDoc;
    fixtures: LayoutFixtures;
    errors: string[];
    golden: {
      walls: number[][];
      solids: number[][];
      nav: { nx: number; ny: number; cells: string };
    };
  };
  let frame: EditorCompileFrame | null = null;
  let audit: EditorCompileAudit | null = null;
  let renderError: string | null = null;
  try {
    const composed = composeStackMap(compiled.mapDoc, compiled.fixtures, images, { background });
    const rendered = composed.render();
    const report = auditPixelBuffer(rendered);
    frame = {
      width: rendered.width,
      height: rendered.height,
      data: rendered.data instanceof Uint32Array ? rendered.data : new Uint32Array(rendered.data),
    };
    audit = {
      width: report.width,
      height: report.height,
      distinctColors: report.distinctColors,
      partialAlpha: report.partialAlpha,
    };
  } catch (err) {
    renderError = err instanceof Error ? err.message : String(err);
  }
  const nav: EditorCompileNav | null = compiled.golden?.nav
    ? {
        nx: compiled.golden.nav.nx,
        ny: compiled.golden.nav.ny,
        cellsBase64: compiled.golden.nav.cells,
      }
    : null;
  return {
    mapDoc: compiled.mapDoc,
    fixtures: compiled.fixtures,
    errors: compiled.errors ?? [],
    walls: compiled.golden?.walls ?? [],
    solids: compiled.golden?.solids ?? [],
    nav,
    frame,
    audit,
    renderError,
  };
}
