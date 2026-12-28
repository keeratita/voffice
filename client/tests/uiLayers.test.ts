import { describe, expect, test } from "vitest";
import {
  DPAD_BLOCKING_OVERLAY_SELECTOR,
  hasOpenDialog,
  hasOpenLayerAbove,
} from "../src/app/ui-layers";

function fakeDoc(openSelectors: string[]): Document {
  return {
    querySelector(selector: string) {
      return openSelectors.some((open) => selector.includes(open)) ? ({} as Element) : null;
    },
  } as unknown as Document;
}

describe("overlay layer priority table", () => {
  test("dialogs/ledger inline/share surfaces outrank presenter/stage", () => {
    expect(hasOpenLayerAbove("presenterStage", fakeDoc([".modal:not(.is-hidden)"]))).toBe(true);
    expect(hasOpenLayerAbove("presenterStage", fakeDoc(["#shareStartPopover"]))).toBe(true);
    expect(hasOpenLayerAbove("presenterStage", fakeDoc(["#voiceRoster:not(.is-hidden)"]))).toBe(false);
    expect(hasOpenLayerAbove("sharePopover", fakeDoc(["#shareStartPopover"]))).toBe(false);
    expect(hasOpenLayerAbove("officeStatusSurface", fakeDoc(["#chatSearchBar"]))).toBe(true);
    expect(hasOpenLayerAbove("chatLedger", fakeDoc(["#onlineRoster:not(.is-hidden)"]))).toBe(true);
  });

  test("dialog detector uses the modal layer and D-pad selector includes general modals", () => {
    expect(hasOpenDialog(fakeDoc([".modal:not(.is-hidden)"]))).toBe(true);
    expect(hasOpenDialog(fakeDoc([]))).toBe(false);
    expect(hasOpenDialog(null)).toBe(false);
    expect(hasOpenDialog(fakeDoc(["#editorWorkspace"]))).toBe(true);
    expect(DPAD_BLOCKING_OVERLAY_SELECTOR).toContain(".modal:not(.is-hidden)");
    expect(DPAD_BLOCKING_OVERLAY_SELECTOR).toContain("#editorWorkspace");
    expect(DPAD_BLOCKING_OVERLAY_SELECTOR).not.toContain("#cabinetModal");
    expect(DPAD_BLOCKING_OVERLAY_SELECTOR).toContain("#chatLedger:not(.is-hidden)");
    expect(DPAD_BLOCKING_OVERLAY_SELECTOR).toContain("#presenterStage:not(.is-hidden):not(.is-minimized)");
  });
});
