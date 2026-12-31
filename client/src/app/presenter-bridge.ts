import { InjectionToken, signal } from "@angular/core";
import { SHELL_LABELS } from "./shell-messages";

export interface PresenterInfo {
  peerId: string;
  name: string;
}

/** Fit + integer percentage zoom ladder + drag-pan. */
export type PresenterZoomLevel = "fit" | 100 | 125 | 150 | 200;
export const PRESENTER_ZOOM_LEVELS: readonly PresenterZoomLevel[] = ["fit", 100, 125, 150, 200];

/**
 * Bridge for the remote screen-share presenter stage. VideoPresenter
 * drives show/hide/label/info through this bridge; Angular owns the stage
 * controls, `<video>` and metadata DOM while `presenterVideo.srcObject` stays
 * media-owned. The HUD publishes the live audience count + scope label.
 */
export interface PresenterBridgeHandlers {
  /** Switch the displayed remote presenter stream. */
  selectPresenter(peerId: string): void;
}

export class PresenterBridge {
  readonly visible = signal(false);
  readonly label = signal<string>(SHELL_LABELS.presenter.defaultLabel);
  readonly presenterId = signal<string | null>(null);
  readonly presenterName = signal("");
  /** All active remote presenters in this scope (switcher). */
  readonly presenters = signal<PresenterInfo[]>([]);
  readonly audienceCount = signal<number | null>(null);
  readonly audienceScope = signal("");
  /** Names of scope members who can watch the active presenter. */
  readonly viewers = signal<string[]>([]);
  readonly minimized = signal(false);
  readonly zoomLevel = signal<PresenterZoomLevel>("fit");
  /** Focus View lays out stage + docked ledger as non-overlapping lanes. */
  readonly focusMode = signal(false);
  readonly fullscreen = signal(false);
  /** Truthful stage-audience detail (speakers vs chat-only listeners). */
  readonly audienceDetail = signal<string | null>(null);
  /** Viewer-side video PiP is active for the remote presenter. */
  readonly pipActive = signal(false);

  private handlers: Partial<PresenterBridgeHandlers> = {};

  register(handlers: Partial<PresenterBridgeHandlers>): void {
    this.handlers = handlers;
  }

  requestSelectPresenter(peerId: string): void {
    this.handlers.selectPresenter?.(peerId);
  }

  show(): void {
    this.visible.set(true);
    if (!this.minimized()) {
      this.focusMode.set(true);
    }
  }

  hide(): void {
    this.visible.set(false);
    this.minimized.set(false);
    this.zoomLevel.set("fit");
    this.focusMode.set(false);
    this.fullscreen.set(false);
    this.audienceDetail.set(null);
    this.pipActive.set(false);
  }

  setLabel(text: string): void {
    this.label.set(text);
  }

  setPresenter(info: PresenterInfo | null): void {
    const previous = this.presenterId();
    this.presenterId.set(info?.peerId ?? null);
    this.presenterName.set(info?.name ?? "");
    // Hand-over keeps an active PiP window/stage collapsed; otherwise a new
    // presenter opens directly in Spotlight fit view.
    if ((info?.peerId ?? null) !== previous && !this.pipActive()) {
      this.minimized.set(false);
      this.zoomLevel.set("fit");
      if (info) this.focusMode.set(true);
    }
  }

  setPipActive(active: boolean): void {
    this.pipActive.set(active);
  }

  setAudience(
    count: number | null,
    scope: string,
    viewers: readonly string[] = [],
    detail: string | null = null
  ): void {
    this.audienceCount.set(count);
    this.audienceScope.set(scope);
    this.viewers.set([...viewers]);
    this.audienceDetail.set(detail);
  }

  /** Publish the ordered active remote-presenter roster. */
  setPresenters(list: readonly PresenterInfo[]): void {
    this.presenters.set(list.map((p) => ({ peerId: p.peerId, name: p.name })));
  }

  setMinimized(minimized: boolean): void {
    this.minimized.set(minimized);
  }

  setZoomLevel(level: PresenterZoomLevel): void {
    this.zoomLevel.set(level);
  }

  setFocusMode(focused: boolean): void {
    this.focusMode.set(focused);
  }

  setFullscreen(fullscreen: boolean): void {
    this.fullscreen.set(fullscreen);
  }

  /** Drop all presenter-stage UI state on sign-out / session teardown. */
  resetSession(): void {
    this.visible.set(false);
    this.label.set(SHELL_LABELS.presenter.defaultLabel);
    this.presenterId.set(null);
    this.presenterName.set("");
    this.presenters.set([]);
    this.audienceCount.set(null);
    this.audienceScope.set("");
    this.viewers.set([]);
    this.minimized.set(false);
    this.zoomLevel.set("fit");
    this.focusMode.set(false);
    this.fullscreen.set(false);
    this.audienceDetail.set(null);
    this.pipActive.set(false);
  }
}

export const presenterBridge = new PresenterBridge();

export const PRESENTER_BRIDGE = new InjectionToken<PresenterBridge>("VOFFICE_PRESENTER_BRIDGE", {
  providedIn: "root",
  factory: () => presenterBridge,
});
