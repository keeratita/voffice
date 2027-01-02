/**
 * Shared overlay surface selectors and Escape priority ladder. Components keep
 * ownership of their own Escape handlers; this module centralizes the DOM
 * contract so adding/reordering a surface updates one ranked table.
 */

export type EscapeLayer =
  | "modal"
  | "ledgerInline"
  | "sharePopover"
  | "previewOverlay"
  | "presenterStage"
  | "voiceRoster"
  | "officeStatusSurface"
  | "chatLedger";

const ESCAPE_RANK: Record<EscapeLayer, number> = {
  modal: 100,
  ledgerInline: 90,
  sharePopover: 80,
  previewOverlay: 75,
  presenterStage: 70,
  voiceRoster: 60,
  officeStatusSurface: 50,
  chatLedger: 10,
};

const SURFACE_SELECTORS: Record<EscapeLayer, string> = {
  modal:
    "#editorWorkspace, .modal:not(.is-hidden), .mini-share-confirm, .av-menu:not(.is-hidden), #bootFallback:not(.is-hidden)",
  ledgerInline:
    "#chatSearchBar, .note-edit-form, .reaction-picker, #noteDeleteConfirm, #mentionPalette",
  sharePopover: "#shareStartPopover",
  previewOverlay: "#sharePreview.is-enlarged:not(.is-hidden)",
  presenterStage: "#presenterStage:not(.is-hidden):not(.is-minimized)",
  voiceRoster: "#voiceRoster:not(.is-hidden)",
  officeStatusSurface:
    "#podDrawer:not(.is-hidden), #knockPrompts:not(.is-hidden), #onlineRoster:not(.is-hidden)",
  chatLedger: "#chatLedger:not(.is-hidden)",
};

const escapeEntries = (Object.entries(ESCAPE_RANK) as Array<[EscapeLayer, number]>).sort(
  (a, b) => b[1] - a[1]
);

/** Query whether any registered surface at a priority above `layer` is open. */
export function hasOpenLayerAbove(
  layer: EscapeLayer,
  doc: Document | null | undefined = typeof document === "undefined" ? null : document
): boolean {
  if (!doc) return false;
  const threshold = ESCAPE_RANK[layer];
  return escapeEntries.some(
    ([name, rank]) => rank > threshold && !!doc.querySelector(SURFACE_SELECTORS[name])
  );
}

/** True while any modal / avatar / fallback dialog owns the interface. */
export function hasOpenDialog(
  doc: Document | null | undefined = typeof document === "undefined" ? null : document
): boolean {
  return !!doc?.querySelector(SURFACE_SELECTORS.modal);
}

/** Selector set that hides/blocks the virtual D-pad while another surface owns the screen. */
export const DPAD_BLOCKING_OVERLAY_SELECTOR = [
  SURFACE_SELECTORS.modal,
  SURFACE_SELECTORS.chatLedger,
  SURFACE_SELECTORS.presenterStage,
  SURFACE_SELECTORS.previewOverlay,
  SURFACE_SELECTORS.sharePopover,
].join(", ");
