import { afterEach, describe, expect, it } from "vitest";
import {
  blurFocusWithin,
  installModalKeyboardFallback,
  modalFocusables,
  trapModalTabKey,
} from "./modal-focus";

function tabEvent(shiftKey = false): KeyboardEvent {
  return new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
}

describe("modal-focus helpers", () => {
  let modal: HTMLElement;

  function buildModal(): HTMLElement {
    modal = document.createElement("div");
    modal.innerHTML = `
      <button id="first">First</button>
      <a id="link" href="#x">Link</a>
      <input id="visible-input" />
      <select id="select"><option>One</option></select>
      <input id="hidden-input" type="hidden" />
      <button id="disabled" disabled>Disabled</button>
      <div class="is-hidden"><button id="in-hidden-class">Hidden</button></div>
      <div hidden><button id="in-hidden-attr">Hidden2</button></div>
      <button id="aria-hidden" aria-hidden="true">Hidden3</button>
      <button id="neg-tab" tabindex="-1">Neg</button>
      <button id="last">Last</button>
    `;
    document.body.appendChild(modal);
    return modal;
  }

  afterEach(() => {
    modal?.remove();
  });

  it("collects only visible, enabled, focusable descendants", () => {
    const root = buildModal();
    const ids = modalFocusables(root).map((el) => el.id);
    expect(ids).toEqual(["first", "link", "visible-input", "select", "last"]);
  });

  it("cycles Tab focus both ways including wrap-around", () => {
    const root = buildModal();
    const first = root.querySelector<HTMLButtonElement>("#first")!;
    const last = root.querySelector<HTMLButtonElement>("#last")!;

    first.focus();
    const back = tabEvent(true);
    expect(trapModalTabKey(back, root)).toBe(true);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    const forward = tabEvent(false);
    expect(trapModalTabKey(forward, root)).toBe(true);
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    const middle = root.querySelector<HTMLInputElement>("#visible-input")!;
    middle.focus();
    const inner = tabEvent(false);
    expect(trapModalTabKey(inner, root)).toBe(false);
    expect(inner.defaultPrevented).toBe(false);

    // Focus outside the dialog is pulled back to the appropriate end.
    const outside = document.createElement("button");
    outside.id = "outside";
    document.body.appendChild(outside);
    try {
      outside.focus();
      expect(document.activeElement).toBe(outside);
      const pulled = tabEvent(false);
      expect(trapModalTabKey(pulled, root)).toBe(true);
      expect(document.activeElement).toBe(first);
    } finally {
      outside.remove();
    }
  });

  it("wraps Shift+Tab from the focused dialog root and ignores dialogs with no focusables", () => {
    const root = buildModal();
    root.tabIndex = -1;
    const last = root.querySelector<HTMLButtonElement>("#last")!;
    root.focus();
    expect(document.activeElement).toBe(root);
    const back = tabEvent(true);
    expect(trapModalTabKey(back, root)).toBe(true);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    const empty = document.createElement("div");
    document.body.appendChild(empty);
    try {
      const forward = tabEvent(false);
      expect(trapModalTabKey(forward, empty)).toBe(false);
      expect(forward.defaultPrevented).toBe(false);
    } finally {
      empty.remove();
    }
  });

  it("installs a document fallback that traps Tab/Escape when focus escapes the dialog", () => {
    const root = buildModal();
    const first = root.querySelector<HTMLButtonElement>("#first")!;
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    let closed = 0;
    const dispose = installModalKeyboardFallback({
      isOpen: () => true,
      modal: () => root,
      close: () => {
        closed++;
      },
    });
    try {
      outside.focus();
      const tab = tabEvent(false);
      document.dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(first);

      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(closed).toBe(1);

      // Events originating inside the modal stay owned by its own keydown handler.
      first.focus();
      const insideEscape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      first.dispatchEvent(insideEscape);
      expect(insideEscape.defaultPrevented).toBe(false);
      expect(closed).toBe(1);

      dispose();
      outside.focus();
      document.dispatchEvent(tabEvent(false));
      expect(closed).toBe(1);
    } finally {
      dispose();
      outside.remove();
    }
  });

  it("ignores non-Tab keys and blur only within the requested container", () => {
    const root = buildModal();
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true });
    expect(trapModalTabKey(escape, root)).toBe(false);

    const first = root.querySelector<HTMLButtonElement>("#first")!;
    first.focus();
    blurFocusWithin("#missing");
    expect(document.activeElement).toBe(first);
    blurFocusWithin("#root-never");
    const outer = document.createElement("div");
    outer.id = "outer";
    outer.appendChild(root);
    document.body.appendChild(outer);
    try {
      blurFocusWithin("#outer");
      expect(document.activeElement).not.toBe(first);
    } finally {
      outer.remove();
    }
  });
});
