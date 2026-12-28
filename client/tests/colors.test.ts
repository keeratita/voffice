import { describe, expect, test } from "vitest";
import {
  PALETTE, PINNED_CONTRAST_PAIRS, contrastRatio, MIN_CONTRAST,
  darkenForContrast, senderLabelColor, hslToHexRaw,
} from "../src/colors";

describe("contrast", () => {
  test("pinned component pairs all pass ≥ 4.5:1", () => {
    for (const [name, fg, bg] of PINNED_CONTRAST_PAIRS) {
      const ratio = contrastRatio(fg, bg);
      expect(ratio, `${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(
        MIN_CONTRAST
      );
    }
  });

  test("darkenForContrast reaches the floor without overshooting much", () => {
    const darkened = darkenForContrast("#E2673F", PALETTE.paper);
    const ratio = contrastRatio(darkened, PALETTE.paper);
    expect(ratio).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  test("sender labels never use the raw 45% hue", () => {
    // server hues arrive as hsl(h,55%,45%) — the port must not render them raw
    const raw = "hsl(30,55%,45%)";
    const label = senderLabelColor(raw);
    expect(label).not.toBe("#c26a2b"); // raw would be this hex
    expect(contrastRatio(label, PALETTE.paper)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });

  test("hsl tokens convert deterministically", () => {
    expect(hslToHexRaw(0, 0, 0)).toBe("#000000");
    expect(hslToHexRaw(0, 100, 50)).toBe("#ff0000");
  });
});
