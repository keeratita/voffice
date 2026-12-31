import {
  Component,
  ComponentRef,
  DestroyRef,
  EnvironmentInjector,
  effect,
  inject,
  ViewContainerRef,
} from "@angular/core";
import { EditorLauncherBridge, EDITOR_LAUNCHER_BRIDGE } from "../editor-launcher-bridge";
import { STATUS_BRIDGE } from "../status-bridge";
import { TOAST_BRIDGE } from "../toast-bridge";
import { SHELL_ERRORS } from "../shell-messages";

/**
 * Lightweight lazy-shell host: holds zero editor imports until a Keeper clicks
 * `#editorBtn` (or opens `/editor`). The Angular dynamic import creates the
 * `EditorShellComponent` in a lazily loaded JS + CSS chunk so the player's
 * initial bundle and app.css stay untouched.
 */
@Component({
  selector: "app-editor-launcher",
  template: "",
  host: { style: "display: contents" },
})
export class EditorLauncherComponent {
  private readonly hostVcr = inject(ViewContainerRef);
  private readonly injector = inject(EnvironmentInjector);
  private readonly bridge = inject<EditorLauncherBridge>(EDITOR_LAUNCHER_BRIDGE);
  private readonly status = inject(STATUS_BRIDGE);
  private readonly toast = inject(TOAST_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  private ref: ComponentRef<unknown> | null = null;
  private opening = false;
  private openEpoch = 0;
  private seenOpen = 0;
  private seenClose = 0;

  constructor() {
    effect(() => {
      const open = this.bridge.openToken();
      if (open !== this.seenOpen) {
        this.seenOpen = open;
        void this.openEditor("rail");
      }
    });
    effect(() => {
      const close = this.bridge.closeToken();
      if (close !== this.seenClose) {
        this.seenClose = close;
        this.closeEditor();
      }
    });
    effect(() => {
      const shouldAutoOpen =
        typeof location !== "undefined" &&
        (location.pathname.replace(/\/+$/, "") === "/editor" ||
          location.pathname.replace(/\/+$/, "").endsWith("/editor")) &&
        this.status.editorVisible();
      if (shouldAutoOpen && !this.ref && !this.opening) void this.openEditor("route");
    });
    // Privileged editor surface must not outlive the signed-in office/session.
    effect(() => {
      if (!this.status.officeVisible() && (this.ref || this.opening)) {
        this.closeEditor();
      }
    });
    this.destroyRef.onDestroy(() => {
      this.closeEditor();
    });
  }

  private async openEditor(trigger: "rail" | "route"): Promise<void> {
    if (this.ref || this.opening) return;
    this.opening = true;
    const epoch = ++this.openEpoch;
    try {
      const mod = await import("./editor-shell.component");
      if (epoch !== this.openEpoch || this.ref) return;
      const ref = this.hostVcr.createComponent(mod.EditorShellComponent, {
        environmentInjector: this.injector,
      });
      this.ref = ref;
    } catch (err) {
      if (epoch !== this.openEpoch) return;
      console.error(`[editor] lazy load failed (${trigger})`, err);
      this.toast.show(SHELL_ERRORS.openEditorFailed, undefined);
    } finally {
      if (epoch === this.openEpoch) this.opening = false;
    }
  }

  private closeEditor(): void {
    this.openEpoch++;
    this.opening = false;
    this.ref?.destroy();
    this.ref = null;
    if (typeof document !== "undefined") document.getElementById("editorBtn")?.focus();
  }
}
