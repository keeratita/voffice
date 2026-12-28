// Canonical plaque-label lookup shared by the office UI controller.

import type { Region } from "../map";
import { regionName } from "../map";

interface PlaqueTarget {
  id: string;
  name?: string;
  kind?: string;
  plaque?: string;
}

/** Canonical plaque text from logical Region metadata (`regions[id].plaque`,
 * or legacy `roomId` binding), falling back to the derived region name so
 * older fixtures still label regions. Wall-less open regions carry their own
 * plaque just like walled rooms. */
export function plaqueBaseLabel(target: PlaqueTarget, regions: readonly Region[] = []): string {
  const entry =
    regions.find((r) => r.id === target.id) ?? regions.find((r) => r.roomId === target.id);
  const plaque = (entry?.plaque ?? target.plaque)?.trim();
  if (plaque) return plaque;
  const fallback =
    target.kind !== undefined
      ? regionName({ id: target.id, kind: target.kind, name: target.name })
      : (target.name ?? target.id);
  return fallback.toUpperCase();
}
