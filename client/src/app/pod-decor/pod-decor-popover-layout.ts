// Pure geometry layout helper for the anchored desktop Object popover.
// Keeps the popover beside the selected object's visual bounds without covering
// the selection, flips away from screen edges and the right-hand Room folio
// rail, and falls back to a pinned edge affordance when the object scrolls
// off-screen.

export type PopoverNotchSide = "left" | "right" | "top" | "bottom" | "none";
export type PinnedEdge = "left" | "right" | "top" | "bottom";

export interface ScreenBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

export interface PopoverAnchoredPlacement {
  mode: "anchored";
  left: number;
  top: number;
  notchSide: PopoverNotchSide;
  notchOffsetPx: number;
}

export interface PopoverPinnedPlacement {
  mode: "pinned";
  edge: PinnedEdge;
  left: number;
  top: number;
}

export type PopoverPlacement = PopoverAnchoredPlacement | PopoverPinnedPlacement;

const VIEW_PAD = 12;
const TOP_SAFE = 66;
const ANCHOR_GAP = 14;
const RAIL_GAP = 12;

function clamp(val: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function rectsOverlapArea(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number
): number {
  const ox = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx));
  const oy = Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
  return ox * oy;
}

/**
 * Compute where the Object popover (or offscreen pinned affordance) should sit.
 * Pass `anchor = null` when inspecting a hidden default from `In this pod` so
 * the popover docks neatly beside the folio rail.
 */
export function computePopoverLayout(params: {
  anchor: ScreenBox | null;
  popoverWidth: number;
  popoverHeight: number;
  viewport: ViewportBounds;
  railWidth: number;
}): PopoverPlacement {
  const { anchor, popoverWidth, popoverHeight, viewport, railWidth } = params;
  const safeLeft = VIEW_PAD;
  const safeTop = Math.min(
    TOP_SAFE,
    Math.max(VIEW_PAD, viewport.height - popoverHeight - VIEW_PAD)
  );
  const safeRight = Math.max(
    safeLeft + popoverWidth,
    viewport.width - (railWidth > 0 ? railWidth + RAIL_GAP : VIEW_PAD)
  );
  const safeBottom = Math.max(safeTop + popoverHeight, viewport.height - VIEW_PAD);
  const usableRightEdge = viewport.width - (railWidth > 0 ? railWidth + RAIL_GAP : 0);

  // Hidden item (no visual rect in pod): dock neatly against the left side of the folio rail.
  if (!anchor) {
    const left = clamp(safeRight - popoverWidth, safeLeft, safeRight - popoverWidth);
    const top = clamp(
      Math.round((safeTop + safeBottom - popoverHeight) / 2),
      safeTop,
      safeBottom - popoverHeight
    );
    return {
      mode: "anchored",
      left,
      top,
      notchSide: railWidth > 0 ? "right" : "none",
      notchOffsetPx: Math.round(popoverHeight / 2),
    };
  }

  const aRight = anchor.left + anchor.width;
  const aBottom = anchor.top + anchor.height;
  const aCx = anchor.left + anchor.width / 2;
  const aCy = anchor.top + anchor.height / 2;

  // Off-screen check: if selection lies completely outside the unobstructed canvas,
  // switch to a pinned "Edit <Item>" affordance at the nearest edge.
  const offLeft = aRight < 0;
  const offRight = anchor.left > usableRightEdge;
  const offTop = aBottom < 0;
  const offBottom = anchor.top > viewport.height;

  if (offLeft || offRight || offTop || offBottom) {
    const pillW = 148;
    const pillH = 38;
    const dLeft = offLeft ? -aRight : Infinity;
    const dRight = offRight ? anchor.left - usableRightEdge : Infinity;
    const dTop = offTop ? -aBottom : Infinity;
    const dBottom = offBottom ? anchor.top - viewport.height : Infinity;
    const minDist = Math.min(dLeft, dRight, dTop, dBottom);

    if (minDist === dLeft) {
      return {
        mode: "pinned",
        edge: "left",
        left: VIEW_PAD,
        top: clamp(Math.round(aCy - pillH / 2), safeTop, safeBottom - pillH),
      };
    }
    if (minDist === dRight) {
      return {
        mode: "pinned",
        edge: "right",
        left: Math.max(VIEW_PAD, usableRightEdge - pillW - VIEW_PAD),
        top: clamp(Math.round(aCy - pillH / 2), safeTop, safeBottom - pillH),
      };
    }
    if (minDist === dTop) {
      return {
        mode: "pinned",
        edge: "top",
        left: clamp(Math.round(aCx - pillW / 2), safeLeft, usableRightEdge - pillW - VIEW_PAD),
        top: safeTop,
      };
    }
    return {
      mode: "pinned",
      edge: "bottom",
      left: clamp(Math.round(aCx - pillW / 2), safeLeft, usableRightEdge - pillW - VIEW_PAD),
      top: Math.max(safeTop, viewport.height - pillH - VIEW_PAD),
    };
  }

  interface Candidate {
    side: PopoverNotchSide;
    left: number;
    top: number;
    rawFits: boolean;
    overlapArea: number;
  }

  const maxLeft = safeRight - popoverWidth;
  const maxTop = safeBottom - popoverHeight;
  const railBoxLeft = railWidth > 0 ? viewport.width - railWidth : Infinity;

  const tryCandidate = (
    side: "left" | "right" | "top" | "bottom",
    rawX: number,
    rawY: number
  ): Candidate => {
    const rawFits =
      rawX >= safeLeft &&
      rawX + popoverWidth <= safeRight &&
      rawY >= safeTop &&
      rawY + popoverHeight <= safeBottom;
    const left = clamp(Math.round(rawX), safeLeft, maxLeft);
    const top = clamp(Math.round(rawY), safeTop, maxTop);
    const anchorOverlap = rectsOverlapArea(
      left,
      top,
      popoverWidth,
      popoverHeight,
      anchor.left - 4,
      anchor.top - 4,
      anchor.width + 8,
      anchor.height + 8
    );
    const railOverlap =
      railWidth > 0
        ? rectsOverlapArea(
            left,
            top,
            popoverWidth,
            popoverHeight,
            railBoxLeft,
            0,
            railWidth,
            viewport.height
          )
        : 0;
    return {
      side,
      left,
      top,
      rawFits,
      overlapArea: anchorOverlap + railOverlap * 4,
    };
  };

  // Prefer right -> left -> bottom -> top so specimen labels read naturally beside items.
  const candidates: Candidate[] = [
    tryCandidate("left", aRight + ANCHOR_GAP, aCy - popoverHeight / 2),
    tryCandidate("right", anchor.left - popoverWidth - ANCHOR_GAP, aCy - popoverHeight / 2),
    tryCandidate("top", aCx - popoverWidth / 2, aBottom + ANCHOR_GAP),
    tryCandidate("bottom", aCx - popoverWidth / 2, anchor.top - popoverHeight - ANCHOR_GAP),
  ];

  // Pick first candidate that fits cleanly with zero overlap; otherwise pick minimum overlap.
  const best =
    candidates.find((c) => c.rawFits && c.overlapArea === 0) ??
    candidates.find((c) => c.overlapArea === 0) ??
    candidates.slice().sort((a, b) => a.overlapArea - b.overlapArea)[0]!;

  const notchOffsetPx =
    best.side === "left" || best.side === "right"
      ? clamp(Math.round(aCy - best.top), 18, popoverHeight - 18)
      : clamp(Math.round(aCx - best.left), 18, popoverWidth - 18);

  return {
    mode: "anchored",
    left: best.left,
    top: best.top,
    notchSide: best.overlapArea > 0 ? "none" : best.side,
    notchOffsetPx,
  };
}
