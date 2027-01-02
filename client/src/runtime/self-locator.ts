// Off-screen local Character locator: when the local Character's map anchor is
// outside the visible viewport (overview pan, manual pan in the diorama, wheel
// glide), a two-initial bubble parks on the nearest inset viewport edge and a
// hue-coloured tail rotates toward the Character's actual off-screen position.

import { hslToHex } from "../colors";
import {
  avatarInitials,
  circleColors,
  SELF_PIN_PATH,
  SELF_PIN_VIEWBOX,
} from "../overview";
import { OFFICE_LABELS } from "./officeMessages";

/** Distance in CSS pixels the 38px bubble centre stays inside viewport edges. */
export const SELF_LOCATOR_INSET = 58;
/** Geometry clearance from visible HUD chrome: 19px bubble radius + 9px tail
 * + 3px visual gap → the full bubble and its worst-case tail stay clear. */
export const SELF_LOCATOR_CLEARANCE = 31;

export interface SelfLocatorPlacement {
  x: number;
  y: number;
  /** CSS rotation for the downward-pointing tail: 0 = down, -90 = right. */
  angleDeg: number;
}

/** Screen-space (CSS-pixel) bounding box of a HUD element. */
export interface ScreenBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const OBSTACLE_CACHE_TTL_MS = 250;

/** Visible office HUD chrome the edge locator must never cover. */
const HUD_SELECTORS = [
  ".region-sign",
  ".online-pill",
  ".gear",
  ".zoom-dial",
  "#selfCard",
  "#chatBubble",
  "#hint",
  "#toasts",
  ".ledger",
  ".presenter-stage",
  ".share-preview",
] as const;

/** Measure visible HUD bounding boxes into a reusable array (no allocations
 * after warm-up). Only called while the local Character is actually off-screen. */
export function collectHudObstacles(out: ScreenBox[] = []): ScreenBox[] {
  out.length = 0;
  if (typeof document === "undefined") return out;
  for (const selector of HUD_SELECTORS) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.getClientRects().length === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        out.push({ x: r.left, y: r.top, w: r.width, h: r.height });
      }
    }
  }
  return out;
}

/**
 * Compute the edge-parked bubble placement for an off-screen Character anchor.
 * Returns null while the anchor is inside the viewport (the normal on-screen
 * self pin is responsible then). The bubble is the nearest point to the anchor
 * inside the inset viewport rectangle, and `angleDeg` points its tail toward
 * the real anchor.
 */
export function computeSelfLocator(
  screenX: number,
  screenY: number,
  viewportW: number,
  viewportH: number,
  inset: number = SELF_LOCATOR_INSET,
  obstacles: readonly ScreenBox[] = []
): SelfLocatorPlacement | null {
  if (
    !Number.isFinite(screenX) ||
    !Number.isFinite(screenY) ||
    !Number.isFinite(viewportW) ||
    !Number.isFinite(viewportH) ||
    viewportW <= 0 ||
    viewportH <= 0
  ) {
    return null;
  }
  if (screenX >= 0 && screenX <= viewportW && screenY >= 0 && screenY <= viewportH) {
    return null;
  }
  const safeInset = Math.max(0, Number.isFinite(inset) ? inset : SELF_LOCATOR_INSET);
  const insetX = Math.min(safeInset, viewportW / 2);
  const insetY = Math.min(safeInset, viewportH / 2);
  const minX = insetX;
  const maxX = viewportW - insetX;
  const minY = insetY;
  const maxY = viewportH - insetY;
  const clampX = (x: number) => Math.max(minX, Math.min(maxX, x));
  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  const blocked = (x: number, y: number): boolean => {
    for (const o of obstacles) {
      if (
        x > o.x - SELF_LOCATOR_CLEARANCE &&
        x < o.x + o.w + SELF_LOCATOR_CLEARANCE &&
        y > o.y - SELF_LOCATOR_CLEARANCE &&
        y < o.y + o.h + SELF_LOCATOR_CLEARANCE
      ) {
        return true;
      }
    }
    return false;
  };
  const angleTo = (x: number, y: number): number => {
    const dx = screenX - x;
    const dy = screenY - y;
    // CSS `rotate(θ)` rotates +y (the default downward tail) to (-sin θ, cos θ),
    // so θ = atan2(-dx, dy) aims the tail tip from the bubble toward the anchor.
    return (Math.atan2(-dx, dy) * 180) / Math.PI;
  };

  const rawX = clampX(screenX);
  const rawY = clampY(screenY);
  if (blocked(rawX, rawY)) {
    // Slide along the viewport edges / rows / obstacle boundaries to the
    // nearest unobstructed point instead of covering a HUD card.
    let bestX = Number.NaN;
    let bestY = Number.NaN;
    let bestDist = Number.POSITIVE_INFINITY;
    const consider = (x: number, y: number): void => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const cx = clampX(x);
      const cy = clampY(y);
      if (blocked(cx, cy)) return;
      const dx = screenX - cx;
      const dy = screenY - cy;
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) {
        bestDist = dist;
        bestX = cx;
        bestY = cy;
      }
    };
    const step = 8;
    // Perimeter sweep (top/bottom/left/right = still an edge-parked bubble).
    for (let x = minX; x <= maxX; x += step) {
      consider(x, minY);
      consider(x, maxY);
    }
    consider(maxX, minY);
    consider(maxX, maxY);
    for (let y = minY; y <= maxY; y += step) {
      consider(minX, y);
      consider(maxX, y);
    }
    consider(minX, maxY);
    consider(maxX, maxY);
    // Row/column scans through the natural closest point (lets the bubble
    // move just inside the edge, e.g. below the region sign or beside a card).
    for (let y = minY; y <= maxY; y += step) consider(rawX, y);
    for (let x = minX; x <= maxX; x += step) consider(x, rawY);
    // Boundary lines of each obstacle (and their intersections with the
    // natural raw/screen axes) so narrow free lanes still resolve cleanly.
    for (const o of obstacles) {
      const xl = o.x - SELF_LOCATOR_CLEARANCE;
      const xr = o.x + o.w + SELF_LOCATOR_CLEARANCE;
      const yt = o.y - SELF_LOCATOR_CLEARANCE;
      const yb = o.y + o.h + SELF_LOCATOR_CLEARANCE;
      consider(xl, clampY(screenY));
      consider(xr, clampY(screenY));
      consider(xl, rawY);
      consider(xr, rawY);
      consider(clampX(screenX), yt);
      consider(clampX(screenX), yb);
      consider(rawX, yt);
      consider(rawX, yb);
    }
    if (!Number.isFinite(bestX) || !Number.isFinite(bestY)) return null;
    return { x: bestX, y: bestY, angleDeg: angleTo(bestX, bestY) };
  }
  return { x: rawX, y: rawY, angleDeg: angleTo(rawX, rawY) };
}

/**
 * DOM owner for the off-screen locator bubble. Tracks the last written values
 * so steady frames do not touch styles; hidden until the local anchor leaves
 * the viewport.
 */
export class SelfLocator {
  private readonly container: HTMLElement;
  private readonly el: HTMLDivElement;
  private readonly labelEl: HTMLSpanElement;
  private initials = "";
  private hueHex = "";
  private label = "";
  private visible = false;
  private lastX = Number.NaN;
  private lastY = Number.NaN;
  private lastAngle = Number.NaN;
  private readonly obstacles: ScreenBox[] = [];

  constructor(container: HTMLElement) {
    this.container = container;
    container.classList.remove("self-offscreen");
    const el = document.createElement("div");
    el.className = "self-locator";
    el.setAttribute("role", "img");
    el.style.display = "none";
    const pin = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    pin.setAttribute("class", "self-locator-pin");
    pin.setAttribute("viewBox", SELF_PIN_VIEWBOX);
    pin.setAttribute("aria-hidden", "true");
    const pathEl = document.createElementNS("http://www.w3.org/2000/svg", "path");
    pathEl.setAttribute("d", SELF_PIN_PATH);
    pin.appendChild(pathEl);
    const label = document.createElement("span");
    label.className = "self-locator-label";
    label.setAttribute("aria-hidden", "true");
    el.append(pin, label);
    container.appendChild(el);
    this.el = el;
    this.labelEl = label;
  }

  private setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.el.style.display = visible ? "block" : "none";
    this.container.classList.toggle("self-offscreen", visible);
    this.lastX = Number.NaN;
    this.lastY = Number.NaN;
    this.lastAngle = Number.NaN;
  }

  /** Sync the two-letter initials, hue pin colour and accessible name. */
  setIdentity(name: string, hue: string): void {
    const initials = avatarInitials(name);
    if (initials !== this.initials) {
      this.initials = initials;
      this.labelEl.textContent = initials;
    }
    const hueHex = hslToHex(hue);
    if (hueHex !== this.hueHex) {
      this.hueHex = hueHex;
      const { color, bg } = circleColors(hueHex);
      this.el.style.color = color;
      this.el.style.setProperty("--self-locator-bg", bg);
    }
    const label = OFFICE_LABELS.selfLocatorAria(name);
    if (label !== this.label) {
      this.label = label;
      this.el.setAttribute("aria-label", label);
    }
  }

  private lastObstaclesAt = -OBSTACLE_CACHE_TTL_MS;
  private lastViewportW = 0;
  private lastViewportH = 0;

  /**
   * Place the bubble for an anchor in screen coordinates.
   * Returns true while the anchor is off-screen (bubble visible), false when
   * the Character is in view and the bubble has been hidden.
   */
  update(
    name: string,
    hue: string,
    screenX: number,
    screenY: number,
    viewportW: number,
    viewportH: number
  ): boolean {
    this.setIdentity(name, hue);
    // Skip all HUD DOM measurement on on-screen frames.
    if (!computeSelfLocator(screenX, screenY, viewportW, viewportH)) {
      this.setVisible(false);
      return false;
    }
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (
      viewportW !== this.lastViewportW ||
      viewportH !== this.lastViewportH ||
      now - this.lastObstaclesAt >= OBSTACLE_CACHE_TTL_MS
    ) {
      collectHudObstacles(this.obstacles);
      this.lastViewportW = viewportW;
      this.lastViewportH = viewportH;
      this.lastObstaclesAt = now;
    }
    const placement = computeSelfLocator(
      screenX,
      screenY,
      viewportW,
      viewportH,
      SELF_LOCATOR_INSET,
      this.obstacles
    );
    if (!placement) {
      this.setVisible(false);
      return false;
    }
    this.setVisible(true);
    const x = Math.round(placement.x);
    const y = Math.round(placement.y);
    const angle = Math.round(placement.angleDeg * 10) / 10;
    if (x !== this.lastX || y !== this.lastY) {
      this.lastX = x;
      this.lastY = y;
      this.el.style.left = `${x}px`;
      this.el.style.top = `${y}px`;
    }
    if (angle !== this.lastAngle) {
      this.lastAngle = angle;
      this.el.style.setProperty("--self-locator-angle", `${angle}deg`);
    }
    return true;
  }

  hide(): void {
    this.setVisible(false);
  }

  destroy(): void {
    this.el.remove();
  }
}
