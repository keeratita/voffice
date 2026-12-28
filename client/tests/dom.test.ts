import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import {
  ONBOARDING_HINT_KEY,
  SELECTION_ALLOWED_SELECTOR,
  dismissOnboardingHint,
  installInteractionGuards,
  isTyping,
  restoreOnboardingHint,
  selectionAllowedForTarget,
} from "../src/dom";

// the setup.ts stub document exposes a mutable `activeElement`
const doc = document as unknown as { activeElement: Element | null };

describe("isTyping", () => {
  test("false when nothing is focused", () => {
    doc.activeElement = null;
    expect(isTyping()).toBe(false);
  });

  test("true while an input or textarea is focused", () => {
    doc.activeElement = { tagName: "INPUT" } as Element;
    expect(isTyping()).toBe(true);
    doc.activeElement = { tagName: "TEXTAREA" } as Element;
    expect(isTyping()).toBe(true);
  });

  test("true for contentEditable elements", () => {
    doc.activeElement = { tagName: "DIV", isContentEditable: true } as unknown as Element;
    expect(isTyping()).toBe(true);
  });

  test("false for buttons and other controls", () => {
    doc.activeElement = { tagName: "BUTTON" } as Element;
    expect(isTyping()).toBe(false);
  });
});

describe("desktop input guards (context menu + selection)", () => {
  type FakeElement = {
    closest: (selector: string) => FakeElement | null;
    parentElement?: FakeElement | null;
  };
  const allowedElement = (): FakeElement => ({
    closest: () => allowedElement(),
  });
  const deniedElement = (): FakeElement => ({
    closest: () => null,
  });

  test("selection is allowed only in the chat ledger and editable fields", () => {
    const allowed = allowedElement();
    const denied = deniedElement();
    expect(selectionAllowedForTarget(allowed as unknown as EventTarget)).toBe(true);
    expect(selectionAllowedForTarget(denied as unknown as EventTarget)).toBe(false);
    // Text nodes delegate to their parent element.
    expect(selectionAllowedForTarget({ nodeType: 3, parentElement: allowed } as unknown as EventTarget)).toBe(true);
    expect(selectionAllowedForTarget({ nodeType: 3, parentElement: denied } as unknown as EventTarget)).toBe(false);
    expect(selectionAllowedForTarget(null)).toBe(false);
    for (const part of [
      "#chatLedger",
      ".ledger",
      "#adminModal .ic",
      "#resetLinkValue",
      "input",
      "textarea",
      "[contenteditable='true']",
    ]) {
      expect(SELECTION_ALLOWED_SELECTOR).toContain(part);
    }
  });

  test("guards cancel context menus everywhere and outside-chat selection, and dispose cleanly", () => {
    const listeners = new Map<string, Set<(event: FakeEvent) => void>>();
    const fakeDoc = {
      addEventListener(type: string, fn: (event: FakeEvent) => void) {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener(type: string, fn: (event: FakeEvent) => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    type FakeEvent = { target: EventTarget | null; defaultPrevented: boolean; preventDefault(): void };
    const fire = (type: string, target: EventTarget | null) => {
      const ev: FakeEvent = {
        target,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of listeners.get(type) ?? []) fn(ev);
      return ev.defaultPrevented;
    };
    const dispose = installInteractionGuards(fakeDoc as unknown as Document);
    const allowed = allowedElement() as unknown as EventTarget;
    const denied = deniedElement() as unknown as EventTarget;

    // Right-click is suppressed on chrome, chat, and form controls alike.
    expect(fire("contextmenu", denied)).toBe(true);
    expect(fire("contextmenu", allowed)).toBe(true);
    expect(fire("contextmenu", null)).toBe(true);
    // Selection starts are blocked outside the chatbox, allowed inside it and inputs.
    expect(fire("selectstart", denied)).toBe(true);
    expect(fire("selectstart", { nodeType: 3, parentElement: denied } as unknown as EventTarget)).toBe(true);
    expect(fire("selectstart", allowed)).toBe(false);
    expect(fire("selectstart", { nodeType: 3, parentElement: allowed } as unknown as EventTarget)).toBe(false);
    expect(fire("selectstart", null)).toBe(true);

    dispose();
    expect(fire("contextmenu", denied)).toBe(false);
    expect(fire("selectstart", denied)).toBe(false);
  });

  test("stylesheet contract keeps chrome non-selectable while chat and inputs stay copyable", () => {
    const css = readFileSync(resolve(__dirname, "../src/app.css"), "utf8");
    const bodyRule = /html,\s*body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(bodyRule).toMatch(/-webkit-user-select:\s*none/);
    expect(bodyRule).toMatch(/(?<!-webkit-)user-select:\s*none/);
    expect(bodyRule).toMatch(/-webkit-touch-callout:\s*none/);
    expect(css).toMatch(
      /\.ledger,\s*\.ledger \*,\s*#chatLedger,\s*#adminModal \.ic,\s*#resetLinkValue,\s*\ninput,\s*textarea,[^{]*\{[^}]*-webkit-user-select:\s*text;[^}]*user-select:\s*text;/
    );
  });
});

describe("onboarding hint session dismissal", () => {
  const fakeDoc = () => {
    const classes = new Set<string>();
    const hint = { classList: { add: (name: string) => classes.add(name), contains: (name: string) => classes.has(name) } };
    return {
      doc: { getElementById: (id: string) => (id === "hint" ? hint : null) } as unknown as Document,
      has: (name: string) => classes.has(name),
    };
  };
  const fakeStorage = () => {
    const data = new Map<string, string>();
    return {
      storage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
      } as unknown as Storage,
      data,
    };
  };

  test("first interaction hides the hint and stores only a tab-session flag", () => {
    const { doc, has } = fakeDoc();
    const { storage, data } = fakeStorage();
    restoreOnboardingHint(doc, storage);
    expect(has("is-hidden")).toBe(false);
    dismissOnboardingHint(doc, storage);
    expect(has("is-hidden")).toBe(true);
    expect(data.get(ONBOARDING_HINT_KEY)).toBe("1");
  });

  test("restore honors an existing flag and tolerates missing elements/storage errors", () => {
    const { doc, has } = fakeDoc();
    const { storage } = fakeStorage();
    storage.setItem(ONBOARDING_HINT_KEY, "1");
    restoreOnboardingHint(doc, storage);
    expect(has("is-hidden")).toBe(true);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } } as unknown as Storage;
    const empty = { getElementById: () => null } as unknown as Document;
    expect(() => dismissOnboardingHint(empty, broken)).not.toThrow();
    expect(() => restoreOnboardingHint(empty, broken)).not.toThrow();
  });
});
