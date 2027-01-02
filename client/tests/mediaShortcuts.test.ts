import { describe, expect, test } from "vitest";
import { matchShortcut, shortcutCopy, shortcutPlatform } from "../src/app/media-shortcuts";

function keyEvent(init: Partial<Parameters<typeof matchShortcut>[0]> = {}) {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    code: "",
    key: "",
    ...init,
  };
}

describe("media shortcuts", () => {
  test("classifies macOS vs other platforms and derives labels/ARIA from one table", () => {
    expect(shortcutPlatform("MacIntel")).toBe("mac");
    expect(shortcutPlatform("macOS")).toBe("mac");
    expect(shortcutPlatform("iPhone")).toBe("mac");
    expect(shortcutPlatform("Win32")).toBe("other");
    expect(shortcutPlatform("Linux x86_64")).toBe("other");

    expect(shortcutCopy("mac").labels).toEqual({
      mic: "Option+M",
      share: "Option+S",
      zoomIn: "Cmd+Plus",
      zoomOut: "Cmd+Minus",
      zoomFit: "Cmd+0",
    });
    expect(shortcutCopy("other").labels).toEqual({
      mic: "Alt+M",
      share: "Alt+S",
      zoomIn: "Alt+Plus",
      zoomOut: "Alt+Minus",
      zoomFit: "Alt+0",
    });
    expect(shortcutCopy("mac").aria).toEqual({
      mic: "Alt+M",
      share: "Alt+S",
      zoomIn: "Meta+=",
      zoomOut: "Meta+-",
      zoomFit: "Meta+0",
    });
    expect(shortcutCopy("other").aria).toEqual({
      mic: "Alt+M",
      share: "Alt+S",
      zoomIn: "Alt+=",
      zoomOut: "Alt+-",
      zoomFit: "Alt+0",
    });
  });

  test("media chords use Alt/Option on every platform and never Meta/Cmd", () => {
    expect(matchShortcut(keyEvent({ code: "KeyM", altKey: true }), "media", "other")).toBe(
      "mic"
    );
    expect(matchShortcut(keyEvent({ code: "KeyS", altKey: true }), "media", "other")).toBe(
      "share"
    );
    expect(matchShortcut(keyEvent({ code: "KeyM", altKey: true }), "media", "mac")).toBe("mic");
    expect(matchShortcut(keyEvent({ code: "KeyS", altKey: true }), "media", "mac")).toBe("share");
    expect(matchShortcut(keyEvent({ code: "KeyM", metaKey: true }), "media", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ code: "KeyM", metaKey: true }), "media", "mac")).toBeNull();
  });

  test("matches physical codes despite transformed Option/Alt key values", () => {
    expect(
      matchShortcut(keyEvent({ code: "KeyM", key: "µ", altKey: true }), "media", "other")
    ).toBe("mic");
    expect(
      matchShortcut(keyEvent({ code: "KeyS", key: "ß", altKey: true }), "media", "other")
    ).toBe("share");
    expect(matchShortcut(keyEvent({ key: "m", altKey: true }), "media", "other")).toBe("mic");
    expect(matchShortcut(keyEvent({ key: "s", altKey: true }), "media", "other")).toBe("share");
    expect(matchShortcut(keyEvent({ key: "M", altKey: true }), "media", "other")).toBe("mic");
    expect(matchShortcut(keyEvent({ key: "S", altKey: true }), "media", "mac")).toBe("share");
    expect(
      matchShortcut(keyEvent({ code: "Semicolon", key: "m", altKey: true }), "media", "other")
    ).toBeNull();
  });

  test("rejects repeats, composing, prevented events, missing modifiers and extra modifiers", () => {
    const base = { code: "KeyM", altKey: true };
    expect(matchShortcut(keyEvent({ ...base, repeat: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, isComposing: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, defaultPrevented: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ code: "KeyM" }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, ctrlKey: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, shiftKey: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, metaKey: true }), "media")).toBeNull();
    expect(matchShortcut(keyEvent({ code: "KeyX", altKey: true }), "media")).toBeNull();
  });

  test("matches platform zoom chords for plus, minus and fit", () => {
    expect(
      matchShortcut(keyEvent({ code: "Equal", key: "=", altKey: true }), "zoom", "other")
    ).toBe("zoomIn");
    expect(
      matchShortcut(
        keyEvent({ code: "Equal", key: "+", altKey: true, shiftKey: true }),
        "zoom",
        "other"
      )
    ).toBe("zoomIn");
    expect(
      matchShortcut(keyEvent({ code: "NumpadAdd", key: "+", altKey: true }), "zoom", "other")
    ).toBe("zoomIn");
    expect(
      matchShortcut(keyEvent({ code: "Minus", key: "-", altKey: true }), "zoom", "other")
    ).toBe("zoomOut");
    expect(
      matchShortcut(keyEvent({ code: "NumpadSubtract", key: "-", altKey: true }), "zoom", "other")
    ).toBe("zoomOut");
    expect(
      matchShortcut(keyEvent({ code: "Digit0", key: "0", altKey: true }), "zoom", "other")
    ).toBe("zoomFit");
    expect(
      matchShortcut(keyEvent({ code: "Numpad0", key: "0", altKey: true }), "zoom", "other")
    ).toBe("zoomFit");

    expect(
      matchShortcut(keyEvent({ code: "Equal", key: "=", metaKey: true }), "zoom", "mac")
    ).toBe("zoomIn");
    expect(
      matchShortcut(keyEvent({ code: "Minus", key: "-", metaKey: true }), "zoom", "mac")
    ).toBe("zoomOut");
    expect(
      matchShortcut(keyEvent({ code: "Digit0", key: "0", metaKey: true }), "zoom", "mac")
    ).toBe("zoomFit");
    expect(
      matchShortcut(keyEvent({ code: "Equal", key: "=", altKey: true }), "zoom", "mac")
    ).toBeNull();
    expect(
      matchShortcut(keyEvent({ code: "Equal", key: "=", metaKey: true }), "zoom", "other")
    ).toBeNull();

    expect(matchShortcut(keyEvent({ key: "+", altKey: true }), "zoom", "other")).toBe("zoomIn");
    expect(
      matchShortcut(
        keyEvent({ code: "BracketRight", key: "+", altKey: true }),
        "zoom",
        "other"
      )
    ).toBe("zoomIn");
    expect(matchShortcut(keyEvent({ key: "-", altKey: true }), "zoom", "other")).toBe("zoomOut");
    expect(matchShortcut(keyEvent({ key: "0", altKey: true }), "zoom", "other")).toBe("zoomFit");
  });

  test("rejects invalid zoom chords and isolates shortcut groups", () => {
    const base = { code: "Equal", key: "=", altKey: true };
    expect(matchShortcut(keyEvent({ ...base, repeat: true }), "zoom", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, isComposing: true }), "zoom", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, defaultPrevented: true }), "zoom", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ ...base, ctrlKey: true }), "zoom", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ code: "Equal", key: "=" }), "zoom", "other")).toBeNull();
    expect(
      matchShortcut(
        keyEvent({ code: "Minus", key: "_", altKey: true, shiftKey: true }),
        "zoom",
        "other"
      )
    ).toBeNull();
    expect(
      matchShortcut(
        keyEvent({ code: "Digit0", key: ")", altKey: true, shiftKey: true }),
        "zoom",
        "other"
      )
    ).toBeNull();
    expect(
      matchShortcut(keyEvent({ code: "KeyX", key: "x", altKey: true }), "zoom", "other")
    ).toBeNull();
    expect(matchShortcut(keyEvent({ code: "KeyM", altKey: true }), "zoom", "other")).toBeNull();
    expect(matchShortcut(keyEvent({ code: "Equal", altKey: true }), "media", "other")).toBeNull();
  });
});
