import { describe, expect, test } from "vitest";
import {
  MEDIA_SHORTCUTS,
  matchMediaShortcut,
  matchZoomShortcut,
  mediaShortcutAriaLabels,
  mediaShortcutLabel,
  mediaShortcutLabels,
  shortcutPlatform,
  zoomShortcutAriaLabels,
  zoomShortcutLabels,
} from "../src/app/media-shortcuts";

function keyEvent(init: Partial<Parameters<typeof matchMediaShortcut>[0]> = {}) {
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
  test("classifies macOS vs other platforms and labels chords per platform", () => {
    expect(shortcutPlatform("MacIntel")).toBe("mac");
    expect(shortcutPlatform("macOS")).toBe("mac");
    expect(shortcutPlatform("iPhone")).toBe("mac");
    expect(shortcutPlatform("Win32")).toBe("other");
    expect(shortcutPlatform("Linux x86_64")).toBe("other");
    expect(mediaShortcutLabels("mac")).toEqual({ mic: "Cmd+M", share: "Cmd+S" });
    expect(mediaShortcutLabels("other")).toEqual({ mic: "Alt+M", share: "Alt+S" });
    expect(mediaShortcutLabel("mic", "mac")).toBe("Cmd+M");
    expect(mediaShortcutLabel("share", "other")).toBe("Alt+S");
    expect(mediaShortcutAriaLabels("mac")).toEqual({ mic: "Meta+M", share: "Meta+S" });
    expect(mediaShortcutAriaLabels("other")).toEqual({ mic: "Alt+M", share: "Alt+S" });
  });

  test("Windows/Linux require Alt; macOS requires Cmd and ignores Alt", () => {
    expect(matchMediaShortcut(keyEvent({ code: "KeyM", altKey: true }), "other")).toBe("mic");
    expect(matchMediaShortcut(keyEvent({ code: "KeyS", altKey: true }), "other")).toBe("share");
    expect(matchMediaShortcut(keyEvent({ code: "KeyM", metaKey: true }), "other")).toBeNull();

    expect(matchMediaShortcut(keyEvent({ code: "KeyM", metaKey: true }), "mac")).toBe("mic");
    expect(matchMediaShortcut(keyEvent({ code: "KeyS", metaKey: true }), "mac")).toBe("share");
    expect(matchMediaShortcut(keyEvent({ code: "KeyM", altKey: true }), "mac")).toBeNull();
  });

  test("matches physical codes despite transformed Option/Alt key values", () => {
    expect(
      matchMediaShortcut(
        keyEvent({ code: MEDIA_SHORTCUTS.mic.code, key: "µ", altKey: true }),
        "other"
      )
    ).toBe("mic");
    expect(
      matchMediaShortcut(keyEvent({ code: "KeyS", key: "ß", altKey: true }), "other")
    ).toBe("share");
    expect(matchMediaShortcut(keyEvent({ key: "m", altKey: true }), "other")).toBe("mic");
    expect(matchMediaShortcut(keyEvent({ key: "s", altKey: true }), "other")).toBe("share");
  });

  test("rejects repeats, composing, prevented events, missing modifiers and extra modifiers", () => {
    const base = { code: "KeyM", altKey: true };
    expect(matchMediaShortcut(keyEvent({ ...base, repeat: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ ...base, isComposing: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ ...base, defaultPrevented: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ code: "KeyM" }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ ...base, ctrlKey: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ ...base, shiftKey: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ ...base, metaKey: true }), "other")).toBeNull();
    expect(matchMediaShortcut(keyEvent({ code: "KeyX", altKey: true }), "other")).toBeNull();
  });

  test("labels zoom chords and ARIA forms per platform", () => {
    expect(zoomShortcutLabels("mac")).toEqual({
      in: "Cmd+Plus",
      out: "Cmd+Minus",
      fit: "Cmd+0",
    });
    expect(zoomShortcutLabels("other")).toEqual({
      in: "Alt+Plus",
      out: "Alt+Minus",
      fit: "Alt+0",
    });
    expect(zoomShortcutAriaLabels("mac")).toEqual({
      in: "Meta+=",
      out: "Meta+-",
      fit: "Meta+0",
    });
    expect(zoomShortcutAriaLabels("other")).toEqual({
      in: "Alt+=",
      out: "Alt+-",
      fit: "Alt+0",
    });
  });

  test("matches platform zoom chords for plus, minus and fit", () => {
    expect(matchZoomShortcut(keyEvent({ code: "Equal", key: "=", altKey: true }), "other")).toBe(
      "in"
    );
    expect(
      matchZoomShortcut(
        keyEvent({ code: "Equal", key: "+", altKey: true, shiftKey: true }),
        "other"
      )
    ).toBe("in");
    expect(
      matchZoomShortcut(keyEvent({ code: "NumpadAdd", key: "+", altKey: true }), "other")
    ).toBe("in");
    expect(matchZoomShortcut(keyEvent({ code: "Minus", key: "-", altKey: true }), "other")).toBe(
      "out"
    );
    expect(
      matchZoomShortcut(keyEvent({ code: "NumpadSubtract", key: "-", altKey: true }), "other")
    ).toBe("out");
    expect(matchZoomShortcut(keyEvent({ code: "Digit0", key: "0", altKey: true }), "other")).toBe(
      "fit"
    );
    expect(matchZoomShortcut(keyEvent({ code: "Numpad0", key: "0", altKey: true }), "other")).toBe(
      "fit"
    );

    expect(matchZoomShortcut(keyEvent({ code: "Equal", key: "=", metaKey: true }), "mac")).toBe(
      "in"
    );
    expect(matchZoomShortcut(keyEvent({ code: "Minus", key: "-", metaKey: true }), "mac")).toBe(
      "out"
    );
    expect(matchZoomShortcut(keyEvent({ code: "Digit0", key: "0", metaKey: true }), "mac")).toBe(
      "fit"
    );
    expect(matchZoomShortcut(keyEvent({ code: "Equal", key: "=", altKey: true }), "mac")).toBeNull();
    expect(matchZoomShortcut(keyEvent({ code: "Equal", key: "=", metaKey: true }), "other")).toBeNull();

    expect(matchZoomShortcut(keyEvent({ key: "+", altKey: true }), "other")).toBe("in");
    expect(matchZoomShortcut(keyEvent({ key: "-", altKey: true }), "other")).toBe("out");
    expect(matchZoomShortcut(keyEvent({ key: "0", altKey: true }), "other")).toBe("fit");
  });

  test("rejects invalid zoom chords", () => {
    const base = { code: "Equal", key: "=", altKey: true };
    expect(matchZoomShortcut(keyEvent({ ...base, repeat: true }), "other")).toBeNull();
    expect(matchZoomShortcut(keyEvent({ ...base, isComposing: true }), "other")).toBeNull();
    expect(matchZoomShortcut(keyEvent({ ...base, defaultPrevented: true }), "other")).toBeNull();
    expect(matchZoomShortcut(keyEvent({ ...base, ctrlKey: true }), "other")).toBeNull();
    expect(matchZoomShortcut(keyEvent({ code: "Equal", key: "=" }), "other")).toBeNull();
    expect(
      matchZoomShortcut(keyEvent({ code: "Minus", key: "_", altKey: true, shiftKey: true }), "other")
    ).toBeNull();
    expect(
      matchZoomShortcut(keyEvent({ code: "Digit0", key: ")", altKey: true, shiftKey: true }), "other")
    ).toBeNull();
    expect(matchZoomShortcut(keyEvent({ code: "KeyX", key: "x", altKey: true }), "other")).toBeNull();
  });
});
