// Shared depth-accurate world picking helper extracted from OfficeScene.

import {
  wallFaceDepthForMapPixel,
  type ComposedMap,
} from "../map/stack";
import { pickCharacterDepth, type CharacterCompositor } from "../map/stack/characterCompositor";
import type { OfficeBaristaLayer } from "./office-baristas";
import {
  characterPickId,
  CHAR_H,
  CHAR_W,
  PROP_NAMES,
  type CharacterView,
  type OfficePick,
} from "./office-scene-types";
import { OFFICE_LABELS } from "./officeMessages";

export function pickOfficeEntity(params: {
  composed: ComposedMap | null;
  overviewMode: boolean;
  mapW: number;
  mapH: number;
  wx: number;
  wy: number;
  propsById: Map<string, { object: string; label?: string }>;
  baristas: OfficeBaristaLayer | null;
  baristaDepth: Parameters<OfficeBaristaLayer["pickAt"]>[2] | null;
  compositor: CharacterCompositor | null;
  avatars: Map<string, CharacterView>;
}): OfficePick | null {
  const { composed, overviewMode, mapW, mapH, wx, wy, propsById, baristas, baristaDepth, compositor, avatars } = params;
  if (!composed || overviewMode) return null;
  if (wx < 0 || wy < 0 || wx >= mapW || wy >= mapH) return null;
  const px = Math.floor(wx);
  const py = Math.floor(wy);
  let best: OfficePick | null = null;
  let bestDepth = -Infinity;
  const hit = composed.scene.pickHit(px, py);
  if (hit && hit.entity && hit.entity.id && !String(hit.entity.id).startsWith("__")) {
    const id = hit.entity.id;
    const fx = propsById.get(id);
    const name = fx?.label ?? PROP_NAMES[fx?.object ?? ""] ?? id.replace(/_/g, " ");
    best = { kind: "prop", id, name, depth: hit.depth };
    bestDepth = hit.depth;
  }
  if (baristas && baristaDepth) {
    const bHit = baristas.pickAt(px, py, baristaDepth);
    if (bHit && bHit.depth > bestDepth) {
      bestDepth = bHit.depth;
      best = { kind: "npc", id: bHit.id, name: bHit.name, depth: bHit.depth };
    }
  }
  if (compositor) {
    const wallOcc = composed.wallOcclusion;
    const faceId = wallOcc.faceAt[py * mapW + px];
    for (const view of avatars.values()) {
      if (!view.spec) continue;
      if (
        px < view.spec.left ||
        px >= view.spec.left + CHAR_W ||
        py < view.spec.top ||
        py >= view.spec.top + CHAR_H
      ) {
        continue;
      }
      const cell = compositor.getFrame(view.look, view.spec.localFrame);
      const d = pickCharacterDepth(view.spec, cell, px, py);
      if (d === null) continue;
      if (faceId !== 0) {
        const wallDepth = wallFaceDepthForMapPixel(
          wallOcc.faces[faceId - 1],
          py,
          mapH,
          (sceneY, z) => composed.scene.cameraDepthOf(sceneY, z)
        );
        if (d <= wallDepth) continue;
      }
      if (d > bestDepth) {
        bestDepth = d;
        best = {
          kind: "character",
          id: characterPickId(view.isLocal, view.id),
          name: view.isLocal
            ? OFFICE_LABELS.characterSelfName
            : OFFICE_LABELS.characterPeerName(view.name),
          depth: d,
          participantId: view.id,
          isLocal: view.isLocal,
        };
      }
    }
  }
  return best;
}
