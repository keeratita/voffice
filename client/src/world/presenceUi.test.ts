import { describe, expect, test } from "vitest";
import { presenceUiChanged, presenceUiSnapshot } from "./presenceUi";

describe("presence UI refresh gating", () => {
  const base = {
    name: "Maya",
    username: "maya",
    hue: "hsl(40,55%,45%)",
    status: "online",
    statusText: "",
    mic: false,
    share: false,
  };

  test("in-place movement in the same Region does not rebuild HUD state", () => {
    const prev = presenceUiSnapshot(base, "large1");
    const next = presenceUiSnapshot(base, "large1");
    expect(presenceUiChanged(prev, next)).toBe(false);
  });

  test("Region crossings, metadata and media transitions refresh HUD state", () => {
    const prev = presenceUiSnapshot(base, "large1");
    expect(presenceUiChanged(prev, presenceUiSnapshot(base, "open-floor"))).toBe(true);
    expect(
      presenceUiChanged(prev, presenceUiSnapshot({ ...base, name: "Renamed" }, "large1"))
    ).toBe(true);
    expect(
      presenceUiChanged(prev, presenceUiSnapshot({ ...base, hue: "hsl(90,55%,45%)" }, "large1"))
    ).toBe(true);
    expect(presenceUiChanged(prev, presenceUiSnapshot({ ...base, mic: true }, "large1"))).toBe(
      true
    );
    expect(presenceUiChanged(prev, presenceUiSnapshot({ ...base, share: true }, "large1"))).toBe(
      true
    );
    expect(
      presenceUiChanged(
        prev,
        presenceUiSnapshot({ ...base, status: "dnd", statusText: "Focus" }, "large1")
      )
    ).toBe(true);
    expect(presenceUiChanged(prev, presenceUiSnapshot({ ...base, muted: true }, "large1"))).toBe(
      true
    );
    expect(presenceUiChanged(prev, presenceUiSnapshot({ ...base, timedOut: true }, "large1"))).toBe(
      true
    );
    expect(presenceUiChanged(prev, presenceUiSnapshot({ ...base, guest: true }, "large1"))).toBe(
      true
    );
  });

  test("a newly joined participant always refreshes HUD state", () => {
    expect(presenceUiChanged(null, presenceUiSnapshot(base, null))).toBe(true);
  });
});
