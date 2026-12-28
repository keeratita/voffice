// Lightweight singleton connecting the Keeper rail button / `/editor` path to
// the lazy EditorLauncherComponent without pulling any editor code into the
// player's initial bundle.

import { InjectionToken, signal } from "@angular/core";

export class EditorLauncherBridge {
  readonly openToken = signal(0);
  readonly closeToken = signal(0);

  open(): void {
    this.openToken.update((n) => n + 1);
  }

  close(): void {
    this.closeToken.update((n) => n + 1);
  }

  /** Session teardown: dismiss any mounted editor (launcher consumes closeToken). */
  resetSession(): void {
    this.close();
  }
}

export const editorLauncherBridge = new EditorLauncherBridge();

export const EDITOR_LAUNCHER_BRIDGE = new InjectionToken<EditorLauncherBridge>(
  "VOFFICE_EDITOR_LAUNCHER_BRIDGE",
  { providedIn: "root", factory: () => editorLauncherBridge }
);
