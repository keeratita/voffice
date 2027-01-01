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
  untracked,
  viewChild,
} from "@angular/core";
import {
  PRESENTER_BRIDGE,
  PRESENTER_ZOOM_LEVELS,
  type PresenterZoomLevel,
} from "../presenter-bridge";
import { CHAT_BRIDGE } from "../chat-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { hasOpenLayerAbove } from "../ui-layers";
import { SHELL_LABELS } from "../shell-messages";

type PipVideo = HTMLVideoElement & {
  webkitSetPresentationMode?: (mode: string) => void;
  webkitPresentationMode?: string;
};

const WHEEL_ZOOM_COOLDOWN_MS = 120;
const THEATER_CONTROLS_IDLE_MS = 2600;
const THEATER_HINT_SEEN_KEY = "voffice.presenterTheaterHintSeen";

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
 * Angular remote screen-share presenter stage modeled on Gather.town's
 * Spotlight ↔ Live Mini Tile flow:
 * - Arriving shares open directly in a full-viewport Theater overlay: the
 *   video fills the viewport with `object-fit: contain`, map chrome is hidden,
 *   and presenter controls live on a thin auto-hiding overlay;
 * - Chat opens a complementary overlay drawer above the Theater instead of
 *   narrowing the shared media;
 * - Clicking "Map view" or pressing Escape collapses into a docked live mini
 *   video tile (without detaching `#presenterVideo.srcObject`), and clicking
 *   anywhere on the mini tile or its Expand button restores Theater;
 * - Floating bottom-right zoom controls support Fit + 100/125/150/200%,
 *   Ctrl/Cmd+wheel zoom, and pointer drag-to-pan;
 * - Fullscreen (button or double-click) and viewer-only OS PiP remain intact.
 */
@Component({
  selector: "app-presenter-stage",
  templateUrl: "./presenter-stage.component.html",
  styleUrl: "./presenter-stage.component.css",
})
export class PresenterStageComponent {
  readonly bridge = inject(PRESENTER_BRIDGE);
  readonly chat = inject(CHAT_BRIDGE);
  private readonly self = inject(SELF_CARD_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  readonly zoomLevels = PRESENTER_ZOOM_LEVELS;

  private readonly stage = viewChild<ElementRef<HTMLElement>>("stage");
  private readonly viewport = viewChild<ElementRef<HTMLElement>>("viewport");
  private readonly restoreButton = viewChild<ElementRef<HTMLButtonElement>>("restoreButton");
  private readonly minimizeButton = viewChild<ElementRef<HTMLButtonElement>>("minimizeButton");
  private readonly audienceButton = viewChild<ElementRef<HTMLButtonElement>>("audienceButton");
  private readonly chatButton = viewChild<ElementRef<HTMLButtonElement>>("chatButton");
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>("presenterVideo");

  readonly minimized = this.bridge.minimized;
  readonly zoomLevel = this.bridge.zoomLevel;
  readonly focusMode = this.bridge.focusMode;
  readonly fullscreen = this.bridge.fullscreen;
  readonly dragging = signal(false);
  readonly viewersOpen = signal(false);
  /** Thin overlay chrome stays visible until idle; focus/pointer pauses hiding. */
  readonly controlsVisible = signal(true);
  readonly theaterHintVisible = signal(false);
  readonly portraitPhone = signal(false);
  readonly fullscreenSupported = signal(
    typeof document !== "undefined" &&
      typeof document.documentElement?.requestFullscreen === "function"
  );
  /** Standard HTMLVideoElement PiP or Safari presentation-mode fallback. */
  readonly pipSupported = signal(false);
  readonly pipActive = this.bridge.pipActive;

  /** Immersive stage: remote share is open and not reduced to the mini tile. */
  readonly theaterMode = computed(
    () => this.bridge.visible() && this.bridge.focusMode() && !this.minimized()
  );
  readonly theaterChrome = computed(() => this.theaterMode() && !this.fullscreen());
  readonly chromeHidden = computed(
    () => this.theaterChrome() && !this.controlsVisible() && !this.viewersOpen() && !this.dragging()
  );

  readonly presenterName = computed(
    () => this.bridge.presenterName() || SHELL_LABELS.presenter.someoneFallback
  );
  readonly viewers = this.bridge.viewers;
  readonly hasViewerList = computed(() => this.viewers().length > 0);
  readonly audienceHint = computed(() => {
    const detail = this.bridge.audienceDetail();
    if (detail) return detail;
    const count = this.bridge.audienceCount();
    if (count === null) return "";
    const scope = this.bridge.audienceScope() || SHELL_LABELS.presenter.areaFallback;
    return SHELL_LABELS.presenter.viewerWatching(count, scope);
  });
  readonly audienceBadge = computed(() => {
    const detail = this.bridge.audienceDetail();
    if (detail) return detail;
    const count = this.bridge.audienceCount();
    if (count === null) return "";
    const scope = this.bridge.audienceScope() || SHELL_LABELS.presenter.areaFallback;
    return SHELL_LABELS.presenter.viewerWatching(count, scope);
  });
  readonly chatLabel = computed(() => {
    if (this.chat.ledgerOpen()) return SHELL_LABELS.presenter.chatClose;
    const unread = this.chat.unread();
    return unread > 0 ? SHELL_LABELS.presenter.chatUnread(unread) : SHELL_LABELS.presenter.chatOpen;
  });
  readonly chatBadge = computed(() => {
    const unread = this.chat.unread();
    return unread > 0 ? (unread > 9 ? "9+" : String(unread)) : "";
  });
  readonly theaterHint = computed(() =>
    this.portraitPhone()
      ? SHELL_LABELS.presenter.theaterHintPortrait
      : SHELL_LABELS.presenter.theaterHint
  );
  readonly fullscreenLabel = computed(() =>
    this.fullscreen()
      ? SHELL_LABELS.presenter.exitFullscreen
      : SHELL_LABELS.presenter.enterFullscreen
  );
  readonly zoomReadout = computed(() => {
    const z = this.zoomLevel();
    return z === "fit" ? SHELL_LABELS.presenter.zoomFit : `${z}%`;
  });
  readonly zoomStepIndex = computed(() => this.zoomLevels.indexOf(this.zoomLevel()));
  readonly canZoomOut = computed(() => this.zoomStepIndex() > 0);
  readonly canZoomIn = computed(() => this.zoomStepIndex() < this.zoomLevels.length - 1);
  readonly zoomPercent = computed(() => {
    const z = this.zoomLevel();
    return typeof z === "number" ? z : null;
  });
  readonly isZoomed = computed(() => !this.minimized() && this.zoomPercent() !== null);
  readonly canDragPan = computed(() => !this.minimized() && (this.zoomPercent() ?? 0) > 100);
  /** Live mini tile stays visible on the map unless video is popped into OS PiP. */
  readonly liveMiniTile = computed(() => this.minimized() && !this.pipActive());
  readonly viewportHidden = computed(() => this.minimized() && this.pipActive());

  /** Intrinsic pixels read from the stream for the zoom ladder. */
  readonly videoWidth = signal(0);
  readonly videoHeight = signal(0);
  readonly scaledWidth = computed(() => {
    if (this.minimized()) return null;
    const pct = this.zoomPercent();
    return pct !== null && this.videoWidth() > 0
      ? Math.round((this.videoWidth() * pct) / 100)
      : null;
  });
  readonly scaledHeight = computed(() => {
    if (this.minimized()) return null;
    const pct = this.zoomPercent();
    return pct !== null && this.videoHeight() > 0
      ? Math.round((this.videoHeight() * pct) / 100)
      : null;
  });
  readonly videoWidthStyle = computed(() => {
    if (this.minimized()) return null;
    const w = this.scaledWidth();
    if (w !== null) return `${w}px`;
    const pct = this.zoomPercent();
    return pct !== null && this.videoWidth() === 0 ? `${pct}%` : null;
  });

  private lastWheelZoomAt = 0;
  private controlsTimer: ReturnType<typeof setTimeout> | null = null;
  private hintTimer: ReturnType<typeof setTimeout> | null = null;
  private hintShownForStage = false;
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

  private readonly onDocumentPointerDown = (event: Event): void => {
    if (!this.viewersOpen()) return;
    const target = event.target;
    if (target instanceof Element && target.closest("#presenterAudience, #presenterViewers")) {
      return;
    }
    this.viewersOpen.set(false);
    this.scheduleControlsHide();
  };

  private clearControlsTimer(): void {
    if (this.controlsTimer !== null) clearTimeout(this.controlsTimer);
    this.controlsTimer = null;
  }

  private clearHintTimer(): void {
    if (this.hintTimer !== null) clearTimeout(this.hintTimer);
    this.hintTimer = null;
  }

  private scheduleControlsHide(): void {
    this.clearControlsTimer();
    const active = untracked(() => this.theaterChrome() && this.controlsVisible());
    if (typeof setTimeout !== "function" || !active) {
      return;
    }
    this.controlsTimer = setTimeout(() => {
      this.controlsTimer = null;
      if (
        !this.bridge.visible() ||
        !this.theaterChrome() ||
        this.viewersOpen() ||
        this.dragging()
      ) {
        return;
      }
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (
        active instanceof Element &&
        active.closest(
          "#presenterStage .presenter-head, #presenterStage .presenter-zoom-dock, #presenterViewers, #chatLedger"
        )
      ) {
        return;
      }
      this.controlsVisible.set(false);
    }, THEATER_CONTROLS_IDLE_MS);
  }

  /** Reveal overlay controls and restart the idle fade timer. */
  revealControls(): void {
    if (!this.theaterChrome()) return;
    this.controlsVisible.set(true);
    this.scheduleControlsHide();
  }

  onStagePointerActivity(): void {
    this.revealControls();
  }

  onStageFocusIn(): void {
    if (!this.theaterChrome()) return;
    this.controlsVisible.set(true);
    this.clearControlsTimer();
  }

  onStageFocusOut(): void {
    this.scheduleControlsHide();
  }

  dismissTheaterHint(): void {
    this.clearHintTimer();
    this.theaterHintVisible.set(false);
    this.scheduleControlsHide();
  }

  private hintAlreadySeen(): boolean {
    try {
      return (
        typeof localStorage !== "undefined" && localStorage.getItem(THEATER_HINT_SEEN_KEY) === "1"
      );
    } catch {
      return true;
    }
  }

  private markHintSeen(): void {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(THEATER_HINT_SEEN_KEY, "1");
      }
    } catch {
      // Storage unavailable (private mode/jsdom) — show the hint for this mount only.
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.bridge.visible() || event.defaultPrevented || event.isComposing) return;
    if (this.theaterChrome()) this.revealControls();
    if (event.key !== "Escape") return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const doc = typeof document !== "undefined" ? document : null;
    const stage = this.stage()?.nativeElement ?? null;
    if (!doc || !stage) return;
    // Higher-priority surfaces: dialogs, ledger inline overlays and share
    // popover. In Theater, the chat drawer closes before the stage collapses.
    if (hasOpenLayerAbove("presenterStage", doc)) return;
    if (this.viewersOpen()) {
      event.preventDefault();
      this.closeViewers(true);
      return;
    }
    if (this.theaterMode() && this.chat.ledgerOpen()) {
      event.preventDefault();
      this.closeTheaterChat(true);
      return;
    }
    if (this.bridge.fullscreen() || doc.fullscreenElement === stage) {
      event.preventDefault();
      void this.toggleFullscreen();
      return;
    }
    if (this.bridge.minimized()) return;
    event.preventDefault();
    this.minimize();
  };

  constructor() {
    if (typeof document !== "undefined") {
      document.addEventListener("fullscreenchange", this.onFullscreenChange);
      document.addEventListener("pointerdown", this.onDocumentPointerDown, true);
      const doc = document;
      // Explicit root classes (no :has) drive the immersive Theater layout and
      // hide map chrome from both layout and the accessibility tree.
      effect(() => {
        const open = this.bridge.visible() && !this.minimized();
        const focused = open && this.bridge.focusMode();
        const theater = this.theaterMode();
        doc.body.classList.toggle("is-stage-focus", focused);
        doc.body.classList.toggle("is-presenter-open", open);
        doc.body.classList.toggle("is-presenter-theater", theater);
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
    effect(() => {
      if (!this.bridge.visible() || this.minimized() || this.viewers().length === 0) {
        this.viewersOpen.set(false);
      }
    });
    // Arm/hide the thin Theater chrome as the stage enters, leaves or focuses.
    effect(() => {
      if (this.theaterChrome()) {
        this.controlsVisible.set(true);
        this.scheduleControlsHide();
      } else {
        this.clearControlsTimer();
        this.controlsVisible.set(true);
      }
    });
    effect(() => {
      if (this.viewersOpen() || this.dragging()) this.clearControlsTimer();
    });
    // One-time Keyboard/chat hint per browser; never repeats on subsequent shares.
    effect(() => {
      const theater = this.theaterChrome();
      if (theater && !this.hintShownForStage) {
        this.hintShownForStage = true;
        if (!this.hintAlreadySeen()) {
          this.markHintSeen();
          this.theaterHintVisible.set(true);
          this.clearHintTimer();
          this.hintTimer = setTimeout(() => {
            this.hintTimer = null;
            this.theaterHintVisible.set(false);
          }, 8000);
        }
      } else if (!theater) {
        this.hintShownForStage = false;
        this.clearHintTimer();
        this.theaterHintVisible.set(false);
      }
    });
    afterNextRender(() => this.pipSupported.set(this.detectPipSupport()), {
      injector: this.injector,
    });
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKeyDown);
    }
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const portrait = window.matchMedia("(orientation: portrait) and (max-width: 720px)");
      this.portraitPhone.set(portrait.matches);
      const onPortraitChange = (event: MediaQueryListEvent): void => {
        this.portraitPhone.set(event.matches);
      };
      if (typeof portrait.addEventListener === "function") {
        portrait.addEventListener("change", onPortraitChange);
        this.destroyRef.onDestroy(() => portrait.removeEventListener("change", onPortraitChange));
      }
    }
    this.destroyRef.onDestroy(() => {
      this.clearControlsTimer();
      this.clearHintTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("fullscreenchange", this.onFullscreenChange);
        document.removeEventListener("pointerdown", this.onDocumentPointerDown, true);
        document.body.classList.remove(
          "is-stage-focus",
          "is-presenter-open",
          "is-presenter-theater"
        );
        const stage = this.stage()?.nativeElement ?? null;
        if (stage && document.fullscreenElement === stage) void document.exitFullscreen?.();
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", this.onKeyDown);
      }
    });
  }

  toggleViewers(): void {
    if (!this.hasViewerList() || this.minimized()) return;
    this.viewersOpen.update((open) => !open);
    this.revealControls();
  }

  closeViewers(restoreFocus = false): void {
    if (!this.viewersOpen()) return;
    this.viewersOpen.set(false);
    if (restoreFocus) {
      this.audienceButton()?.nativeElement.focus();
    }
    this.scheduleControlsHide();
  }

  /** Open/close the complementary Chat drawer above the Theater (defaults to Here). */
  toggleChat(): void {
    if (!this.bridge.visible() || this.minimized()) return;
    if (this.chat.ledgerOpen()) {
      this.closeTheaterChat(true);
      return;
    }
    // Open the ephemeral audience feed first while presenting; viewers can
    // still switch to Messages/Whispers from the drawer tabs.
    this.chat.selectTab(this.chat.roomName() !== null ? "region" : "nearby", {
      markRead: true,
      refresh: true,
    });
    this.chat.openLedger();
    this.chat.requestDirectoryRefresh();
    this.chat.requestComposerFocus();
    this.revealControls();
  }

  private closeTheaterChat(restoreFocus: boolean): void {
    if (!this.chat.ledgerOpen()) return;
    this.chat.closeLedger();
    if (restoreFocus) {
      afterNextRender(
        () => {
          if (this.bridge.visible() && !this.bridge.minimized() && !this.chat.ledgerOpen()) {
            this.chatButton()?.nativeElement.focus();
          }
        },
        { injector: this.injector }
      );
    }
    this.scheduleControlsHide();
  }

  onViewportClick(): void {
    if (this.liveMiniTile()) {
      this.restore();
    }
  }

  onVideoDoubleClick(): void {
    if (this.minimized() || !this.fullscreenSupported()) return;
    void this.toggleFullscreen();
  }

  onViewportWheel(event: WheelEvent): void {
    if (this.minimized() || (!event.ctrlKey && !event.metaKey) || event.deltaY === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const now = Date.now();
    if (now - this.lastWheelZoomAt < WHEEL_ZOOM_COOLDOWN_MS) return;
    this.lastWheelZoomAt = now;
    this.zoomBy(event.deltaY < 0 ? 1 : -1);
  }

  onVideoMetadata(event: Event): void {
    const video = event.target as HTMLVideoElement | null;
    if (!video) return;
    if (video.videoWidth > 0) this.videoWidth.set(video.videoWidth);
    if (video.videoHeight > 0) this.videoHeight.set(video.videoHeight);
  }

  minimize(): void {
    if (!this.bridge.visible()) return;
    this.viewersOpen.set(false);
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
    this.bridge.setFocusMode(true);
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
    this.viewersOpen.set(false);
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
      this.bridge.setFocusMode(true);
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
