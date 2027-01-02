// No-XSS rule + small DOM helpers (DESIGN "No-XSS rule": every server-derived
// string renders via textContent or esc; never raw innerHTML on it).

import { DOM_ERRORS } from "./connectionMessages";

export function esc(s: unknown): string {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string
  );
}

/// Build a DOM node from a trusted template string — only static markup and
/// esc'd data may go through here.
export function el(html: string): HTMLElement {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstChild as HTMLElement;
}

export function clear(node: HTMLElement): void {
  node.textContent = "";
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(DOM_ERRORS.missingElement(id));
  return node as T;
}

/// True while a DOM input owns the keyboard. Canvas key handling (movement,
/// zoom, future shortcuts) must yield while the user is typing — the one
/// policy that keeps window-level canvas listeners out of the lobby and chat
/// inputs (`isTyping` guard).
export function isTyping(doc: Document | null = typeof document === "undefined" ? null : document): boolean {
  const el = doc?.activeElement;
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      !!(el as HTMLElement).isContentEditable)
  );
}

/** Text selection stays available in the chat ledger, the one-time reset-link
 * value and editable form controls (so composing/copying credentials still
 * works); all other UI and the game world are non-selectable chrome. Mirrors
 * the CSS selection guard. */
export const SELECTION_ALLOWED_SELECTOR =
  "#chatLedger, .ledger, #adminModal .ic, #resetLinkValue, input, textarea, [contenteditable='true'], [contenteditable='']";

/** Onboarding hint dismissal persists for the browser tab session, not the
 * account: a fresh visit (or new tab) gets the walk/tap reminder again. */
export const ONBOARDING_HINT_KEY = "voffice.onboarding-hint";

function sessionStore(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function dismissOnboardingHint(
  doc: Document = document,
  storage: Storage | null = sessionStore()
): void {
  doc.getElementById("hint")?.classList.add("is-hidden");
  try {
    storage?.setItem(ONBOARDING_HINT_KEY, "1");
  } catch {
    // private modes can deny storage; the class still hides the hint
  }
}

export function restoreOnboardingHint(
  doc: Document = document,
  storage: Storage | null = sessionStore()
): void {
  let seen = false;
  try {
    seen = storage?.getItem(ONBOARDING_HINT_KEY) === "1";
  } catch {
    seen = false;
  }
  if (seen) doc.getElementById("hint")?.classList.add("is-hidden");
}

export function selectionAllowedForTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as Partial<Node> & { closest?: (selector: string) => Element | null };
  const element: Element | null =
    typeof node.closest === "function"
      ? (node as Element)
      : node.parentElement && typeof node.parentElement.closest === "function"
        ? node.parentElement
        : null;
  return !!element && element.closest(SELECTION_ALLOWED_SELECTOR) !== null;
}

/** Install the desktop-feel interaction guards: suppress the browser context
 * menu everywhere and block text selection outside the chat ledger/inputs.
 * Returns a disposer (used by tests; the app keeps the guards for its lifetime). */
export function installInteractionGuards(doc: Document = document): () => void {
  const onContextMenu = (event: Event): void => {
    event.preventDefault();
  };
  const onSelectStart = (event: Event): void => {
    if (!selectionAllowedForTarget(event.target)) event.preventDefault();
  };
  doc.addEventListener("contextmenu", onContextMenu, true);
  doc.addEventListener("selectstart", onSelectStart, true);
  return () => {
    doc.removeEventListener("contextmenu", onContextMenu, true);
    doc.removeEventListener("selectstart", onSelectStart, true);
  };
}
