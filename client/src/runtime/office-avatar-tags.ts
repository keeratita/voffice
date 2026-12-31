// Avatar tag / plaque / off-screen-locator DOM projection helpers extracted
// from `office-scene.ts` (module-size ratchet ARCH-01). All functions write to
// caller-owned reusable placement/scratch objects so the per-frame Scene
// update path allocates nothing after warm-up.

import type { Region } from "../map";
import { hslToHex, hexToGlow } from "../colors";
import type { OverlayTransformPool } from "../world/overlayTransforms";
import { CHAR_W, ICON_MIC, ICON_MIC_OFF, TAG_GAP, type CharacterView } from "./office-scene-types";
import type { SelfLocator } from "./self-locator";
import type { ClientState } from "../state";
import { OFFICE_LABELS } from "./officeMessages";

export interface OverlayViewport {
  width: number;
  height: number;
  margin: number;
}
export interface OverlayPlacement {
  x: number;
  y: number;
  viewport: OverlayViewport;
}
export interface ScreenScratch {
  x: number;
  y: number;
}
export interface OverlayCoordinateSource {
  worldToScreen(wx: number, wy: number, out?: { x: number; y: number }): { x: number; y: number };
}

export function syncAvatarTag(
  view: CharacterView,
  name: string,
  hue: string,
  isLocal: boolean
): void {
  const dot = view.tag.querySelector(".dot") as HTMLElement;
  const hueHex = hslToHex(hue);
  dot.style.background = hueHex;
  (view.tag.querySelector(".nm") as HTMLElement).textContent = name;
  view.tag.classList.toggle("you", isLocal);
  view.tag.setAttribute(
    "aria-label",
    isLocal ? OFFICE_LABELS.avatarSelfAria(name) : OFFICE_LABELS.avatarPeerAria(name)
  );
}

export function setAvatarHueView(view: CharacterView, hue: string): void {
  const hueHex = hslToHex(hue);
  view.tag.style.setProperty("--hue", hueHex);
  view.tag.style.setProperty("--glow", hexToGlow(hueHex));
  const dot = view.tag.querySelector(".dot") as HTMLElement | null;
  if (dot) dot.style.background = hueHex;
}

export function setPeerMediaView(view: CharacterView, mic: boolean, share: boolean): void {
  view.mic = mic;
  view.share = share;
  view.micBadge.innerHTML = mic ? ICON_MIC : ICON_MIC_OFF;
  view.micBadge.classList.toggle("live", mic);
  view.micBadge.classList.toggle("off", !mic);
  view.micBadge.setAttribute("aria-label", mic ? OFFICE_LABELS.micOn : OFFICE_LABELS.micOff);
  view.shareBadge.classList.toggle("live", share);
  view.shareBadge.classList.toggle("off", !share);
  view.shareBadge.setAttribute(
    "aria-label",
    share ? OFFICE_LABELS.sharingScreen : OFFICE_LABELS.notSharingScreen
  );
  view.tag.classList.toggle("mic-on", mic);
  view.tag.classList.toggle("sharing", share);
}

export function setPeerSpeakingView(view: CharacterView, speaking: boolean): void {
  view.tag.classList.toggle("speaking", speaking);
  view.tag.dataset.speaking = speaking ? "true" : "false";
  if (!view.isLocal) {
    if (speaking) view.tag.setAttribute("title", OFFICE_LABELS.speakingTitle(view.name));
    else view.tag.removeAttribute("title");
  }
}

export function setAvatarNameView(view: CharacterView, name: string): void {
  view.name = name;
  const nm = view.tag.querySelector(".nm") as HTMLElement | null;
  if (nm) nm.textContent = name;
  view.tag.setAttribute(
    "aria-label",
    view.isLocal ? OFFICE_LABELS.avatarSelfAria(name) : OFFICE_LABELS.avatarPeerAria(name)
  );
}

export function setPeerInCallView(view: CharacterView, inCall: boolean, viaRegion: boolean): void {
  view.tag.classList.toggle("in-call", inCall);
  view.tag.classList.toggle("via-region", viaRegion);
}

export function updateSelfLocatorOverlay(
  locator: SelfLocator | null,
  state: ClientState,
  coords: OverlayCoordinateSource,
  scratch: ScreenScratch,
  scaleWidth: number,
  scaleHeight: number
): void {
  if (!locator) return;
  if (!state.meId) {
    locator.hide();
    return;
  }
  const s = coords.worldToScreen(state.meX, state.meY, scratch);
  locator.update(state.meName, state.meHue, s.x, s.y, scaleWidth, scaleHeight);
}

export function updateAvatarTagOverlays(
  overviewMode: boolean,
  scaleWidth: number,
  scaleHeight: number,
  avatars: Map<string, CharacterView>,
  pool: OverlayTransformPool,
  viewport: OverlayViewport,
  scratch: ScreenScratch,
  tagPlacement: OverlayPlacement,
  coords: OverlayCoordinateSource
): void {
  if (overviewMode) return; // hidden tags layer; no transform churn
  viewport.width = scaleWidth;
  viewport.height = scaleHeight;
  for (const view of avatars.values()) {
    const spec = view.spec;
    const head = coords.worldToScreen(spec.left + CHAR_W / 2, spec.top, scratch);
    tagPlacement.x = head.x;
    tagPlacement.y = head.y - TAG_GAP;
    pool.update(`tag:${view.id}`, view.tag, tagPlacement);
  }
}

export function updateRegionPlaques(
  plaques: HTMLElement[] | null,
  regionsById: Map<string, Region>,
  pool: OverlayTransformPool,
  viewport: OverlayViewport,
  placement: OverlayPlacement,
  scratch: ScreenScratch,
  scaleWidth: number,
  scaleHeight: number,
  coords: OverlayCoordinateSource
): HTMLElement[] | null {
  // Angular owns the plaque nodes and replaces them on session reset; a
  // detached cache must be re-queried and its pool keys pruned or every
  // plaque after re-login would stay positioned on detached elements.
  if (!plaques || plaques.length === 0 || plaques.some((p) => p.isConnected === false)) {
    plaques = [...document.querySelectorAll<HTMLElement>("#signs .plaque")];
    const present = new Set<string>();
    for (const p of plaques) present.add(p.dataset.region ?? "");
    for (const regionId of regionsById.keys()) {
      if (!present.has(regionId)) pool.remove(`plaque:${regionId}`);
    }
  }
  if (plaques.length === 0) return plaques;
  viewport.width = scaleWidth;
  viewport.height = scaleHeight;
  for (const p of plaques) {
    const region = p.dataset.region ?? "";
    const r = regionsById.get(region);
    if (!r) continue;
    const s = coords.worldToScreen(r.x + r.w / 2, r.y - 12, scratch);
    placement.x = s.x;
    placement.y = s.y;
    pool.update(`plaque:${region}`, p, placement);
  }
  return plaques;
}
