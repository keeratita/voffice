// HUD decorative chrome delivery.
// Baked HD-master outputs (paper/brass 9-slice frames, ornaments, icons,
// divider, pending-chrome skeleton) are wired as CSS custom properties and
// lazy-applied decoratively. Typography (Bitcount Prop Single / Doto / Chakra Petch), layout/spacing, hit
// targets, focus/hover/pressed/selected states and ARIA stay DOM/CSS.

import panelUrl from "../assets/baked/hud/panel_frame_9slice.png";
import chipUrl from "../assets/baked/hud/chip_frame_9slice.png";
import buttonUrl from "../assets/baked/hud/button_frame_9slice.png";
import dividerUrl from "../assets/baked/hud/divider.png";
import ornamentUrl from "../assets/baked/hud/ornament_corner.png";
import iconsUrl from "../assets/baked/hud/icons_sheet.png";
import skeletonUrl from "../assets/baked/hud/skeleton_frame_9slice.png";
import { MAP_ASSET_ERRORS } from "../map/mapMessages";

export type HudChromeStatus = "pending" | "ready" | "fallback";

export const HUD_CHROME_URLS = {
  panel: panelUrl,
  chip: chipUrl,
  button: buttonUrl,
  divider: dividerUrl,
  ornament: ornamentUrl,
  icons: iconsUrl,
  skeleton: skeletonUrl,
} as const;

export const HUD_ICON_INDEX = {
  mic: 0,
  share: 1,
  run_home: 2,
  customize: 3,
  account: 4,
} as const;

export type HudIconId = keyof typeof HUD_ICON_INDEX;

let cached: Promise<HudChromeStatus> | null = null;

/** Wrap the crisp SVG fallback in the baked-icon slot. When the deferred
 * chrome is ready CSS hides the SVG and paints the baked 24×24 sheet cell;
 * pending/fallback states keep a usable labelled control (never blank). */
export function hudIconHtml(icon: HudIconId, fallbackSvg: string): string {
  return `<span class="hud-icon" data-icon="${icon}" aria-hidden="true">${fallbackSvg}</span>`;
}

function preloadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof Image === "undefined") {
      reject(new Error(MAP_ASSET_ERRORS.imageUnavailable));
      return;
    }
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => reject(new Error(MAP_ASSET_ERRORS.hudChromeFailed(url)));
    img.src = url;
  });
}

export function setHudChromeVars(root: HTMLElement): void {
  const style = root.style;
  if (!style?.setProperty) return;
  for (const [name, url] of Object.entries(HUD_CHROME_URLS)) {
    style.setProperty(`--hud-${name}-url`, `url("${url}")`);
  }
}

/**
 * Apply boot-critical skeleton chrome immediately, preload deferred decorative
 * chrome asynchronously, then switch to ready (or leave the clean DOM/CSS
 * fallback if any decorative asset fails). Never blocks input or controls.
 */
export async function loadHudChrome(root?: HTMLElement): Promise<HudChromeStatus> {
  if (cached) return cached;
  const el = root ?? (typeof document !== "undefined" ? document.documentElement : undefined);
  if (!el || typeof Image === "undefined") return "fallback";
  cached = (async () => {
    el.dataset.chrome = "pending";
    setHudChromeVars(el);
    const deferred = [
      HUD_CHROME_URLS.panel,
      HUD_CHROME_URLS.chip,
      HUD_CHROME_URLS.button,
      HUD_CHROME_URLS.divider,
      HUD_CHROME_URLS.ornament,
      HUD_CHROME_URLS.icons,
    ];
    try {
      await Promise.all(deferred.map(preloadImage));
      el.dataset.chrome = "ready";
      return "ready";
    } catch {
      el.dataset.chrome = "fallback";
      return "fallback";
    }
  })();
  return cached;
}

/** Test hook: clear memoised preload state. */
export function resetHudChromeLoadForTest(): void {
  cached = null;
}
