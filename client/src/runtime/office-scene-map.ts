// Map-package composition helpers extracted from OfficeScene.

import {
  composeStackMap,
  configureStackStyleContext,
  type ComposedMap,
  type LayoutFixtures,
  type WorldBakedImages,
} from "../map/stack";
import { LAZY_WORLD_KEYS } from "../art/officeAssets";
import type { MapDoc } from "../map/types";

export function hasPendingWorldTiles(images: WorldBakedImages): boolean {
  return LAZY_WORLD_KEYS.some((key) => !images[key]);
}

export function composeOfficeStackMap(
  doc: MapDoc,
  fixtures: LayoutFixtures,
  images: WorldBakedImages
): ComposedMap {
  const allowPending = hasPendingWorldTiles(images);
  const composed = composeStackMap(doc, fixtures, images, {
    background: "paperShade",
    allowPending,
  });
  configureStackStyleContext({
    fixtures,
    images,
    allowPending,
  });
  return composed;
}
