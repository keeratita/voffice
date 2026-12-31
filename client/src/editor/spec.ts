// Pure helper for normalizing editor-fetched/imported layout specs and
// serializing safe export metadata. Kept outside the Angular shell so both
// initial load and JSON import paths share one contract.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import { upgradeSpecV2toV3 } from "../map/compiler/layout";
import type { LayoutSpecV3 } from "../map/compiler/types";
import { EDITOR_LABELS } from "./editor-messages";
import { cloneSpec } from "./store";

export interface EditorSpecMeta {
  mapId: string;
  revision: number;
  name: string;
}

/**
 * Upgrade/complete any Map API v2/v3 spec for the editor: v3 defaults,
 * room doors, empty collections and the canonical property catalog.
 */
export function normalizeEditorSpec(
  rawSpec: Record<string, unknown>,
  meta: EditorSpecMeta
): LayoutSpecV3 {
  let spec: LayoutSpecV3;
  if (rawSpec["schema"] === "voffice-layout/2") {
    spec = upgradeSpecV2toV3(rawSpec, { ...meta, profile: "custom" });
  } else {
    spec = cloneSpec(rawSpec as unknown as LayoutSpecV3);
    spec.schema = "voffice-layout/3";
    spec.version = 3;
    spec.meta = {
      mapId: meta.mapId,
      revision: meta.revision,
      name: meta.name,
      profile: "custom",
      ...(spec.meta ?? {}),
    };
    spec.rooms = (spec.rooms ?? []).map((room) => ({ ...room, doors: room.doors ?? [] }));
    if (!spec.props) spec.props = [];
    if (!spec.floorZones) spec.floorZones = [];
    if (!spec.openRegions) spec.openRegions = [];
    if (!spec.walls) spec.walls = [];
    if (!spec.starts) spec.starts = [];
  }
  if (!spec.propCatalog) {
    spec.propCatalog = cloneSpec(PROP_CATALOG) as unknown as Record<string, unknown>;
  }
  return spec;
}

/** Clone a spec with fresh, safe export metadata (never mutates the store). */
export function exportEditorSpec(spec: LayoutSpecV3, fallbackRevision: number): LayoutSpecV3 {
  const exportSpec = cloneSpec(spec);
  exportSpec.meta = {
    mapId: exportSpec.meta?.mapId ?? "default",
    revision: exportSpec.meta?.revision ?? fallbackRevision,
    name: exportSpec.meta?.name ?? EDITOR_LABELS.defaultMapName,
    profile: "custom",
  };
  return exportSpec;
}

/** Pretty-printed JSON payload for the editor's layout-v3.json export. */
export function formatEditorExportJson(spec: LayoutSpecV3, fallbackRevision: number): string {
  return `${JSON.stringify(exportEditorSpec(spec, fallbackRevision), null, 2)}\n`;
}
