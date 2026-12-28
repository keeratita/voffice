// Push-to-talk hold key: Space press/release, typing guard, repeat and
// modifier rejection, blur safety and listener disposal.

import { describe, expect, test, vi } from "vitest";
import { installPushToTalk, shouldStartPushToTalk } from "../src/ptt";

function fakeWindow() {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  return {
    addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    }),
    fire(type: string, event: Event): void {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    count(type: string): number {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function keyEvent(code: string, extras: Partial<KeyboardEvent> = {}) {
  let prevented = false;
  const event = {
    code,
    key: code === "Space" ? " " : code.toLowerCase(),
    repeat: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    preventDefault: () => {
      prevented = true;
    },
    ...extras,
  } as unknown as KeyboardEvent;
  return { event, wasPrevented: () => prevented };
}

function setup(options: { enabled?: boolean; typing?: boolean; active?: unknown } = {}) {
  const win = fakeWindow();
  const pressPushToTalk = vi.fn(async () => {});
  const releasePushToTalk = vi.fn(async () => {});
  const media = {
    preferences: { pttEnabled: options.enabled ?? true },
    pressPushToTalk,
    releasePushToTalk,
  };
  let typing = options.typing ?? false;
  const dispose = installPushToTalk(media, {
    window: win as never,
    document: { activeElement: (options.active ?? null) as Element | null },
    isTyping: () => typing,
  });
  return {
    win,
    media,
    pressPushToTalk,
    releasePushToTalk,
    dispose,
    setTyping: (value: boolean) => {
      typing = value;
    },
  };
}

describe("push-to-talk hold key (V1)", () => {
  test("shouldStartPushToTalk rejects typing, non-Space, repeats, modifiers and IME", () => {
    expect(shouldStartPushToTalk(keyEvent("Space").event, false)).toBe(true);
    expect(shouldStartPushToTalk(keyEvent("KeyV").event, false)).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space", { repeat: true }).event, false)).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space", { ctrlKey: true }).event, false)).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space", { metaKey: true }).event, false)).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space", { altKey: true }).event, false)).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space", { shiftKey: true }).event, false)).toBe(false);
    expect(
      shouldStartPushToTalk(keyEvent("Space", { isComposing: true }).event, false)
    ).toBe(false);
    expect(shouldStartPushToTalk(keyEvent("Space").event, true)).toBe(false);
  });

  test("holding Space presses once and keyup releases; other keys and repeats are ignored", () => {
    const { win, media, pressPushToTalk, releasePushToTalk } = setup();
    const down = keyEvent("Space");
    win.fire("keydown", down.event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(1);
    expect(down.wasPrevented()).toBe(true);
    // Auto-repeat while held does not re-fire.
    win.fire("keydown", keyEvent("Space", { repeat: true }).event);
    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(1);
    // Other keys and keyup do not release the held talk state.
    win.fire("keydown", keyEvent("KeyW").event);
    win.fire("keyup", keyEvent("KeyW").event);
    expect(releasePushToTalk).not.toHaveBeenCalled();
    win.fire("keyup", keyEvent("Space").event);
    expect(releasePushToTalk).toHaveBeenCalledTimes(1);
    // A stray keyup after release does nothing.
    win.fire("keyup", keyEvent("Space").event);
    expect(releasePushToTalk).toHaveBeenCalledTimes(1);
    // Disabled PTT ignores Space entirely (and leaves typing spaces intact).
    media.preferences.pttEnabled = false;
    const disabled = keyEvent("Space");
    win.fire("keydown", disabled.event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(1);
    expect(disabled.wasPrevented()).toBe(false);
  });

  test("Space is ignored while typing or focused in a field/select", () => {
    const typingSetup = setup({ typing: true });
    const typedSpace = keyEvent("Space");
    typingSetup.win.fire("keydown", typedSpace.event);
    expect(typingSetup.pressPushToTalk).not.toHaveBeenCalled();
    expect(typedSpace.wasPrevented()).toBe(false);

    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const active = { tagName, isContentEditable: false };
      const focused = setup({ active });
      const event = keyEvent("Space");
      focused.win.fire("keydown", event.event);
      expect(focused.pressPushToTalk, tagName).not.toHaveBeenCalled();
      expect(event.wasPrevented(), tagName).toBe(false);
    }
    const editable = setup({ active: { tagName: "DIV", isContentEditable: true } });
    editable.win.fire("keydown", keyEvent("Space").event);
    expect(editable.pressPushToTalk).not.toHaveBeenCalled();
  });

  test("winning a fresh hold after escaping an input works", () => {
    const { win, setTyping, pressPushToTalk } = setup({ typing: true });
    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).not.toHaveBeenCalled();
    setTyping(false);
    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(1);
  });

  test("window blur releases a held key and dispose removes listeners / releases", () => {
    const { win, pressPushToTalk, releasePushToTalk, dispose } = setup();
    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(1);
    win.fire("blur", new Event("blur"));
    expect(releasePushToTalk).toHaveBeenCalledTimes(1);
    win.fire("blur", new Event("blur"));
    expect(releasePushToTalk).toHaveBeenCalledTimes(1);

    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(2);
    dispose();
    expect(releasePushToTalk).toHaveBeenCalledTimes(2);
    expect(win.count("keydown")).toBe(0);
    expect(win.count("keyup")).toBe(0);
    expect(win.count("blur")).toBe(0);
    win.fire("keydown", keyEvent("Space").event);
    expect(pressPushToTalk).toHaveBeenCalledTimes(2);
  });
});
