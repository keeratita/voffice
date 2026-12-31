import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  Injector,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import {
  PRESENTER_BRIDGE,
  PRESENTER_ZOOM_LEVELS,
  type PresenterZoomLevel,
} from "../presenter-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { hasOpenLayerAbove } from "../ui-layers";

type PipVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
};

async function exitPip(video: PipVideo | undefined): Promise<void> {
  try {
    if (
      typeof document !== "undefined" &&
      video &&
      document.pictureInPictureElement === video &&
      typeof document.exitPictureInPicture === "function"
    ) {
      await document.exitPictureInPicture();
    } else if (video?.webkitPresentationMode === "picture-in-picture") {
      video.webkitSetPresentationMode?.("inline");
    }
  } catch {
    // Browser already exited PiP.
  }
}

/**
 * Angular remote screen-share presenter panel. Owners:
 * - Angular owns the stage chrome, presenter name, truthful audience hint,
 *   minimize/restore, Fit + zoom ladder (100/125/150/200%), drag-pan, Focus /
 *   Map view toggle, fullscreen and accessibility state;
 * - VideoPresenter keeps `#presenterVideo.srcObject` media-owned and calls
 *   the bridge to show/hide/label/identify the remote presenter;
 * - the HUD publishes live audience + scope signals.
 *
 * Minimizing collapses to a compact restore bar WITHOUT detaching/recreating
 * the `<video>` node or its srcObject, so the stream keeps flowing.
 */
@Component({
  selector: "app-presenter-stage",
  templateUrl: "./presenter-stage.component.html",
})
export class PresenterStageComponent {
  readonly bridge = inject(PRESENTER_BRIDGE);
  private readonly self = inject(SELF_CARD_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  readonly zoomLevels = PRESENTER_ZOOM_LEVELS;

  private readonly stage = viewChild<ElementRef<HTMLElement>>("stage");
  private readonly viewport = viewChild<ElementRef<HTMLElement>>("viewport");
  private readonly restoreButton = viewChild<ElementRef<HTMLButtonElement>>("restoreButton");
  private readonly minimizeButton = viewChild<ElementRef<HTMLButtonElement>>("minimizeButton");
  private readonly focusToggle = viewChild<ElementRef<HTMLButtonElement>>("focusToggle");
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>("presenterVideo");

  readonly minimized = this.bridge.minimized;
  readonly zoomLevel = this.bridge.zoomLevel;
  readonly focusMode = this.bridge.focusMode;
  readonly fullscreen = this.bridge.fullscreen;
  readonly dragging = signal(false);
  readonly fullscreenSupported = signal(
    typeof document !== "undefined" &&
      typeof document.documentElement?.requestFullscreen === "function"
  );
  /** Standard HTMLVideoElement PiP or Safari presentation-mode fallback. */
  readonly pipSupported = signal(false);
  readonly pipActive = this.bridge.pipActive;

  readonly presenterName = computed(() => this.bridge.presenterName() || "Someone");
  readonly viewers = this.bridge.viewers;
  readonly audienceHint = computed(() => {
    const detail = this.bridge.audienceDetail();
    if (detail) return detail;
    const count = this.bridge.audienceCount();
    if (count === null) return "";
    const scope = this.bridge.audienceScope() || "this area";
    return `Visible to ${count} in ${scope}`;
  });
  readonly fullscreenLabel = computed(() =>
    this.fullscreen() ? "Exit full screen" : "Enter full screen"
  );
  readonly focusLabel = computed(() => (this.focusMode() ? "Map view" : "Focus"));
  readonly zoomReadout = computed(() => {
    const z = this.zoomLevel();
    return z === "fit" ? "Fit" : `${z}%`;
  });
  readonly zoomStepIndex = computed(() => this.zoomLevels.indexOf(this.zoomLevel()));
  readonly canZoomOut = computed(() => this.zoomStepIndex() > 0);
  readonly canZoomIn = computed(() => this.zoomStepIndex() < this.zoomLevels.length - 1);
  readonly zoomPercent = computed(() => {
    const z = this.zoomLevel();
    return typeof z === "number" ? z : null;
  });
  readonly isZoomed = computed(() => this.zoomPercent() !== null);
  readonly canDragPan = computed(() => (this.zoomPercent() ?? 0) > 100);

  /** Intrinsic pixels read from the stream for the zoom ladder. */
  readonly videoWidth = signal(0);
  readonly videoHeight = signal(0);
  readonly scaledWidth = computed(() => {
    const pct = this.zoomPercent();
    return pct !== null && this.videoWidth() > 0
      ? Math.round((this.videoWidth() * pct) / 100)
      : null;
  });
  readonly scaledHeight = computed(() => {
    const pct = this.zoomPercent();
    return pct !== null && this.videoHeight() > 0
      ? Math.round((this.videoHeight() * pct) / 100)
      : null;
  });
  readonly videoWidthStyle = computed(() => {
    const w = this.scaledWidth();
    if (w !== null) return `${w}px`;
    const pct = this.zoomPercent();
    return pct !== null && this.videoWidth() === 0 ? `${pct}%` : null;
  });

  private drag: {
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null = null;

  private readonly onFullscreenChange = (): void => {
    const doc = typeof document !== "undefined" ? document : null;
    const stage = this.stage()?.nativeElement ?? null;
    this.bridge.setFullscreen(!!doc && !!stage && doc.fullscreenElement === stage);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!this.bridge.visible()) return;
    const doc = typeof document !== "undefined" ? document : null;
    const stage = this.stage()?.nativeElement ?? null;
    if (!doc || !stage) return;
    // Higher-priority surfaces: dialogs, ledger inline overlays + share
    // popover. Everything else (including roster/pod) unwinds after
    // fullscreen → Focus view → minimize.
    if (hasOpenLayerAbove("presenterStage", doc)) return;
    if (this.bridge.fullscreen() || doc.fullscreenElement === stage) {
      event.preventDefault();
      void this.toggleFullscreen();
      return;
    }
    if (this.bridge.focusMode()) {
      event.preventDefault();
      this.bridge.setFocusMode(false);
      this.focusToggle()?.nativeElement.focus();
      return;
    }
    if (this.bridge.minimized()) return;
    event.preventDefault();
    this.minimize();
  };

  constructor() {
    if (typeof document !== "undefined") {
      document.addEventListener("fullscreenchange", this.onFullscreenChange);
      const doc = document;
      // Explicit root class (no :has) lets CSS lay out non-overlapping lanes.
      effect(() => {
        const active = this.bridge.visible() && this.bridge.focusMode() && !this.minimized();
        doc.body.classList.toggle("is-stage-focus", active);
        doc.body.classList.toggle("is-presenter-open", this.bridge.visible() && !this.minimized());
      });
      // Presenter stop/scope-leave hides the stage; close any active video PiP.
      effect(() => {
        if (!this.bridge.visible()) void this.ensurePipStopped();
      });
      // Starting our own screen share exits viewer PiP (never a local
      // preview PiP; this keeps the floating viewer from stacking two shares).
      effect(() => {
        if (this.self.shareLive() && this.bridge.pipActive()) void this.ensurePipStopped();
      });
    }
    afterNextRender(() => this.pipSupported.set(this.detectPipSupport()), {
      injector: this.injector,
    });
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKeyDown);
    }
    this.destroyRef.onDestroy(() => {
      if (typeof document !== "undefined") {
        document.removeEventListener("fullscreenchange", this.onFullscreenChange);
        document.body.classList.remove("is-stage-focus", "is-presenter-open");
        const stage = this.stage()?.nativeElement ?? null;
        if (stage && document.fullscreenElement === stage) void document.exitFullscreen?.();
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", this.onKeyDown);
      }
    });
  }

  onVideoDoubleClick(): void {
    if (this.minimized() || !this.fullscreenSupported()) return;
    void this.toggleFullscreen();
  }

  onVideoMetadata(event: Event): void {
    const video = event.target as HTMLVideoElement | null;
    if (!video) return;
    if (video.videoWidth > 0) this.videoWidth.set(video.videoWidth);
    if (video.videoHeight > 0) this.videoHeight.set(video.videoHeight);
  }

  minimize(): void {
    if (!this.bridge.visible()) return;
    if (this.bridge.fullscreen()) void this.toggleFullscreen();
    this.bridge.setMinimized(true);
    afterNextRender(
      () => {
        if (this.bridge.visible() && this.bridge.minimized()) {
          this.restoreButton()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  restore(): void {
    if (!this.bridge.visible() || !this.bridge.minimized()) return;
    this.bridge.setMinimized(false);
    afterNextRender(
      () => {
        if (this.bridge.visible() && !this.bridge.minimized()) {
          this.minimizeButton()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  private detectPipSupport(): boolean {
    if (typeof document === "undefined") return false;
    const probe = document.createElement("video") as HTMLVideoElement & {
      requestPictureInPicture?: () => Promise<unknown>;
      webkitSetPresentationMode?: (mode: string) => void;
    };
    const standard =
      !!document.pictureInPictureEnabled && typeof probe.requestPictureInPicture === "function";
    return standard || typeof probe.webkitSetPresentationMode === "function";
  }

  async popOut(): Promise<void> {
    const video = this.video()?.nativeElement as PipVideo | undefined;
    if (!video || !this.bridge.visible() || this.minimized()) return;
    try {
      if (
        typeof document !== "undefined" &&
        !!document.pictureInPictureEnabled &&
        typeof video.requestPictureInPicture === "function"
      ) {
        await video.requestPictureInPicture();
      } else if (typeof video.webkitSetPresentationMode === "function") {
        video.webkitSetPresentationMode("picture-in-picture");
      } else {
        return;
      }
      if (!this.bridge.visible()) {
        await exitPip(video);
        this.syncPipState(false);
        return;
      }
      this.syncPipState(true);
    } catch {
      this.syncPipState(false);
    }
  }

  onEnterPip(): void {
    if (this.bridge.visible()) this.syncPipState(true);
  }

  onLeavePip(): void {
    this.syncPipState(false);
  }

  onWebkitPresentationChange(): void {
    const video = this.video()?.nativeElement as
      (HTMLVideoElement & { webkitPresentationMode?: string }) | undefined;
    if (!video) return;
    this.syncPipState(video.webkitPresentationMode === "picture-in-picture");
  }

  async returnFromPip(): Promise<void> {
    const video = this.video()?.nativeElement as PipVideo | undefined;
    await exitPip(video);
    this.syncPipState(false);
  }

  private syncPipState(active: boolean): void {
    if (active && !this.bridge.visible()) {
      void this.ensurePipStopped();
      return;
    }
    this.bridge.setPipActive(active);
    if (active) {
      this.bridge.setMinimized(true);
      return;
    }
    if (this.bridge.visible()) {
      this.bridge.setMinimized(false);
      afterNextRender(
        () => {
          if (this.bridge.visible() && !this.bridge.minimized()) {
            this.minimizeButton()?.nativeElement.focus();
          }
        },
        { injector: this.injector }
      );
    }
  }

  private async ensurePipStopped(): Promise<void> {
    const video = this.video()?.nativeElement as PipVideo | undefined;
    await exitPip(video);
    this.bridge.setPipActive(false);
  }

  async onRestoreClick(): Promise<void> {
    if (this.pipActive()) await this.returnFromPip();
    else this.restore();
  }

  setZoomLevel(level: PresenterZoomLevel): void {
    this.bridge.setZoomLevel(level);
    if (level === "fit" || level === 100) {
      const viewport = this.viewport()?.nativeElement;
      if (viewport) {
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      }
    }
  }

  zoomBy(direction: -1 | 1): void {
    const index = this.zoomStepIndex();
    const next = this.zoomLevels[index + direction];
    if (next !== undefined) this.setZoomLevel(next);
  }

  toggleFocusMode(): void {
    if (!this.bridge.visible() || this.bridge.minimized()) return;
    this.bridge.setFocusMode(!this.bridge.focusMode());
  }

  onViewportPointerDown(event: PointerEvent): void {
    if (!this.canDragPan() || event.button > 0) return;
    const el = this.viewport()?.nativeElement;
    if (!el) return;
    this.drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: el.scrollLeft,
      scrollTop: el.scrollTop,
    };
    this.dragging.set(true);
    if (typeof el.setPointerCapture === "function") {
      try {
        el.setPointerCapture(event.pointerId);
      } catch {
        // synthetic events may lack an active pointer; drag still tracks moves
      }
    }
    event.preventDefault();
  }

  onViewportPointerMove(event: PointerEvent): void {
    const drag = this.drag;
    const el = this.viewport()?.nativeElement;
    if (!drag || !el || event.pointerId !== drag.pointerId) return;
    el.scrollLeft = drag.scrollLeft - (event.clientX - drag.startX);
    el.scrollTop = drag.scrollTop - (event.clientY - drag.startY);
  }

  onViewportPointerUp(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.drag = null;
    this.dragging.set(false);
    const el = this.viewport()?.nativeElement;
    if (el && typeof el.releasePointerCapture === "function") {
      try {
        el.releasePointerCapture(event.pointerId);
      } catch {
        // ignore synthetic pointer capture release failures
      }
    }
  }

  async toggleFullscreen(): Promise<void> {
    const stage = this.stage()?.nativeElement;
    if (!stage) return;
    const doc = stage.ownerDocument;
    if (this.bridge.fullscreen() || doc.fullscreenElement === stage) {
      try {
        await doc.exitFullscreen?.();
      } catch {
        // Browser already exited or refused; fall through to signal sync.
      }
      this.bridge.setFullscreen(false);
      return;
    }
    if (typeof stage.requestFullscreen !== "function") {
      this.bridge.setFullscreen(false);
      return;
    }
    try {
      await stage.requestFullscreen();
      this.bridge.setFullscreen(doc.fullscreenElement === stage);
    } catch {
      this.bridge.setFullscreen(false);
    }
  }
}
