// Keyboard shortcuts for the Home pod decorator session.

import { isTyping } from "../dom";

export interface PodDecorHotkeyActions {
  isOpen(): boolean;
  isDragging(): boolean;
  hasActiveTool(): boolean;
  hasSelection(): boolean;
  cancelDrag(): void;
  cancelTool(): void;
  clearSelection(): void;
  close(): void;
  undo(): void;
  redo(): void;
  rotateActiveTool(): void;
  rotateSelected(): void;
  nudgeSelected(dx: number, dy: number): void;
  deleteSelected(): void;
  openPopover(): void;
}

export function createPodDecorHotkeys(actions: PodDecorHotkeyActions): (ev: KeyboardEvent) => void {
  return (ev: KeyboardEvent): void => {
    if (!actions.isOpen() || isTyping()) return;
    if (
      typeof document !== "undefined" &&
      document.querySelector(".modal:not(.is-hidden), .av-menu:not(.is-hidden)")
    ) {
      return;
    }
    if (ev.key === "Escape") {
      // Unwind inner-to-outer: active drag -> placement tool -> selection -> close editor.
      ev.preventDefault();
      if (actions.isDragging()) {
        actions.cancelDrag();
      } else if (actions.hasActiveTool()) {
        actions.cancelTool();
      } else if (actions.hasSelection()) {
        actions.clearSelection();
      } else {
        actions.close();
      }
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) actions.redo();
      else actions.undo();
      return;
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      actions.redo();
      return;
    }
    if (ev.key.toLowerCase() === "r" && actions.hasActiveTool()) {
      ev.preventDefault();
      actions.rotateActiveTool();
      return;
    }
    if (!actions.hasSelection()) return;
    if (ev.key === "Enter") {
      // Skip when focus is already inside editor controls that handle Enter themselves.
      const activeEl = typeof document !== "undefined" ? document.activeElement : null;
      if (
        !activeEl ||
        !activeEl.closest(
          "#podDecorPanel, #podDecorPopover, #podDecorMobileEditor, #podDecorPinnedEdit"
        )
      ) {
        ev.preventDefault();
        actions.openPopover();
      }
      return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      actions.deleteSelected();
    } else if (ev.key.toLowerCase() === "r") {
      ev.preventDefault();
      actions.rotateSelected();
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      actions.nudgeSelected(-4, 0);
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      actions.nudgeSelected(4, 0);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      actions.nudgeSelected(0, -4);
    } else if (ev.key === "ArrowDown") {
      ev.preventDefault();
      actions.nudgeSelected(0, 4);
    }
  };
}
