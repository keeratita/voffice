import { describe, expect, test } from "vitest";
import {
  isDoNotDisturb,
  normalizePresenceStatus,
  PRESENCE_STATUSES,
  PRESENCE_TEXT_MAX,
  presenceStatusLabel,
  presenceSummary,
  sanitizeStatusText,
} from "../src/presence";

describe("presence status helpers", () => {
  test("normalizes supported states and defaults unknown/legacy values to online", () => {
    expect(PRESENCE_STATUSES).toEqual(["online", "away", "busy", "dnd"]);
    for (const status of PRESENCE_STATUSES) {
      expect(normalizePresenceStatus(status)).toBe(status);
    }
    expect(normalizePresenceStatus(undefined)).toBe("online");
    expect(normalizePresenceStatus(null)).toBe("online");
    expect(normalizePresenceStatus("invisible")).toBe("online");
    expect(normalizePresenceStatus("DND")).toBe("online");
  });

  test("labels and summaries are human-readable and DND is detectable", () => {
    expect(presenceStatusLabel("online")).toBe("Online");
    expect(presenceStatusLabel("away")).toBe("Away");
    expect(presenceStatusLabel("busy")).toBe("Busy");
    expect(presenceStatusLabel("dnd")).toBe("Do not disturb");
    expect(presenceSummary("busy")).toBe("Busy");
    expect(presenceSummary("busy", "  heads  down ")).toBe("Busy · heads down");
    expect(presenceSummary("dnd", "Deep focus")).toBe("Do not disturb · Deep focus");
    expect(isDoNotDisturb("dnd")).toBe(true);
    expect(isDoNotDisturb("busy")).toBe(false);
    expect(isDoNotDisturb(undefined)).toBe(false);
  });

  test("sanitizes status text: strips controls, collapses spaces, trims, glyph-caps", () => {
    expect(sanitizeStatusText("  lunch   break  ")).toBe("lunch break");
    expect(sanitizeStatusText("a\nb\tc\r\nd")).toBe("a b c d");
    expect(sanitizeStatusText("bad\u0000\u0007text")).toBe("badtext");
    expect(sanitizeStatusText(123)).toBe("");
    const long = "🙂".repeat(60) + "x".repeat(20);
    expect(Array.from(sanitizeStatusText(long))).toHaveLength(PRESENCE_TEXT_MAX);
    expect(Array.from(sanitizeStatusText("y".repeat(80)))).toHaveLength(PRESENCE_TEXT_MAX);
  });
});
