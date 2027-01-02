// One focus/modal visibility policy for window-level shortcut listeners.
// Callers own their keyboard listener and shortcut action routing; this guard
// keeps typing inputs and modal dialogs from being bypassed, including inside
// a Document PiP window's own document.

import { isTyping } from "../dom";
import { hasOpenDialog } from "./ui-layers";

export function shortcutContextAllows(
  visible: boolean,
  doc: Document | null = typeof document === "undefined" ? null : document
): boolean {
  return visible && !isTyping(doc) && !hasOpenDialog(doc);
}
