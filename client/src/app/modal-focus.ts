/**
 * Shared modal keyboard helpers for Angular dialogs. Keeps focus eligible
 * checks consistent across Account, Audio, Customizer, Cabinet and Booking
 * without relying on layout measurements (which jsdom and hidden panels lack).
 */

export const MODAL_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** Focusable descendants of `modal` that are actually visible/interactive. */
export function modalFocusables(modal: HTMLElement): HTMLElement[] {
  return [...modal.querySelectorAll<HTMLElement>(MODAL_FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.hasAttribute("disabled") || el.tabIndex < 0) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[hidden], .is-hidden, [inert]")) return false;
    if (el.tagName === "INPUT" && (el as HTMLInputElement).type === "hidden") return false;
    return true;
  });
}

/**
 * Cycle Tab focus within `modal` (both ends, plus Shift+Tab from the modal
 * container). Returns true when the event was handled/prevented.
 */
export function trapModalTabKey(event: KeyboardEvent, modal: HTMLElement | null): boolean {
  if (event.key !== "Tab" || !modal) return false;
  const focusables = modalFocusables(modal);
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!first || !last) return false;
  const active = modal.ownerDocument.activeElement;
  if (!modal.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
    return true;
  }
  if (event.shiftKey && (active === first || active === modal)) {
    event.preventDefault();
    last.focus();
    return true;
  }
  if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/** Blur the active element only when it lives inside `containerSelector`. */
export function blurFocusWithin(containerSelector: string): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest(containerSelector)) active.blur();
}

export interface ModalKeyboardFallbackOptions {
  isOpen(): boolean;
  modal(): HTMLElement | null;
  close(): void;
}

/**
 * Document-level fallback for when focus has left the open dialog (e.g. a
 * focused control became disabled mid-request). Events inside the modal keep
 * flowing to the modal's own keydown handler; escaped focus still gets Escape
 * close and Tab containment.
 */
export function installModalKeyboardFallback(opts: ModalKeyboardFallbackOptions): () => void {
  if (typeof document === "undefined") return () => {};
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!opts.isOpen() || event.defaultPrevented) return;
    const modal = opts.modal();
    if (!modal) return;
    const target = event.target;
    if (target instanceof Node && modal.contains(target)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      opts.close();
    } else if (event.key === "Tab") {
      trapModalTabKey(event, modal);
    }
  };
  document.addEventListener("keydown", onKeyDown);
  return () => document.removeEventListener("keydown", onKeyDown);
}
