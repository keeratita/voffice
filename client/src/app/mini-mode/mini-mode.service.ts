import {
  ApplicationRef,
  ComponentRef,
  createComponent,
  DestroyRef,
  effect,
  EnvironmentInjector,
  inject,
  Service,
} from "@angular/core";
import type { MiniModeComponent } from "./mini-mode.component";
import {
  MINI_MODE_BRIDGE,
  supportsDocumentPictureInPicture,
  type WindowWithDocumentPip,
} from "./mini-mode-bridge";
import { AUDIO_BRIDGE } from "../audio-bridge";
import { PRESENTER_BRIDGE } from "../presenter-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { STATUS_BRIDGE } from "../status-bridge";
import { TOAST_BRIDGE } from "../toast-bridge";
import { VOICE_BRIDGE } from "../voice-bridge";
import { installPushToTalk, type PushToTalkMedia } from "../../ptt";
import {
  MINI_MODE_ERRORS,
  MINI_MODE_LABELS,
  MINI_MODE_LOGS,
  MINI_MODE_STATUS,
} from "./mini-mode-messages";

const MINI_WIDTH = 320;
const MINI_HEIGHT = 220;
const HEARTBEAT_MS = 120;

function isEditingIn(doc: Document | null | undefined): boolean {
  const active = doc?.activeElement as HTMLElement | null | undefined;
  if (!active) return false;
  if (active.isContentEditable) return true;
  const tag = active.tagName?.toUpperCase() ?? "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "OPTION";
}

/**
 * Prepare the lazily loaded component CSS for the isolated Document PiP page.
 * Angular compiles component styles with emulated-encapsulation attribute
 * selectors and `%COMP%` / `%NS%` placeholders; the PiP document's `<html>`
 * and `<body>` are not Angular-rendered nodes, so those scoped rules would
 * miss `:root` tokens and root styles. Strip the scope attributes/placeholders
 * (the PiP document is dedicated to this one component) and rebase `/fonts/`
 * URLs to an absolute origin, because a Blob stylesheet cannot resolve
 * root-relative fonts against the PiP document's `<base>`.
 */
export function prepareMiniModeCss(raw: string, origin: string): string {
  const base = origin && origin !== "null" ? origin.replace(/\/+$/, "") : "";
  const css = raw
    .replace(/\[_ng(?:content|host)-[^\]]+\]/g, "")
    .replaceAll("%COMP%", "")
    .replaceAll("%NS%", "");
  if (!base) return css;
  return css.replace(
    /url\((["']?)\/(?!\/)([^"')]+)\1\)/g,
    (_match, quote: string, path: string) => `url(${quote}${base}/${path}${quote})`
  );
}

/**
 * Mini mode lifecycle owner:
 * - opens a Document Picture-in-Picture window from the user gesture (no
 *   popup fallback), keeps it one-at-a-time and closes it on session end,
 *   pagehide, offline and Presenter PiP mutual exclusion;
 * - mounts the lazily imported Angular MiniModeComponent into that window with
 *   the main injector (one realm, one state owner), copies the scoped
 *   mini-mode.css into the PiP document and disposes all listeners/PTT/Media
 *   Session handlers on close;
 * - drives a PiP-window rAF heartbeat so speaking indicators and Angular
 *   change detection stay responsive while the main tab is hidden.
 */
@Service()
export class MiniModeService {
  private readonly bridge = inject(MINI_MODE_BRIDGE);
  private readonly appRef = inject(ApplicationRef);
  private readonly injector = inject(EnvironmentInjector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly audio = inject(AUDIO_BRIDGE);
  private readonly presenter = inject(PRESENTER_BRIDGE);
  private readonly self = inject(SELF_CARD_BRIDGE);
  private readonly status = inject(STATUS_BRIDGE);
  private readonly toast = inject(TOAST_BRIDGE);
  private readonly voice = inject(VOICE_BRIDGE);

  private pipWindow: Window | null = null;
  private hostEl: HTMLElement | null = null;
  private componentRef: ComponentRef<MiniModeComponent> | null = null;
  private disposePtt: (() => void) | null = null;
  private rafId: number | null = null;
  private styleLink: HTMLElement | null = null;
  private styleBlobUrl: string | null = null;
  private opening = false;
  private mediaHandlersCleared = false;
  private openEpoch = 0;

  private readonly onMainPageHide = (): void => {
    this.closeWindow();
  };

  constructor() {
    this.bridge.setSupported(supportsDocumentPictureInPicture());
    this.bridge.register({
      requestOpen: () => {
        void this.openFromGesture();
      },
      requestClose: () => this.closeWindow({ focusOpener: true }),
    });

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", this.onMainPageHide);
    }
    this.destroyRef.onDestroy(() => {
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", this.onMainPageHide);
      }
      this.closeWindow();
    });

    // Auto-close on sign-out, kick, ban, session replacement and pagehide: all
    // of those hide the office (statusBridge.officeVisible => false).
    effect(() => {
      if (!this.status.officeVisible() && (this.pipWindow || this.opening)) {
        this.closeWindow();
      }
    });
    // WebSocket permanently offline / replaced: close rather than leave stale UI.
    effect(() => {
      const phase = this.status.connectionPhase();
      if ((phase === "offline" || phase === "replaced") && (this.pipWindow || this.opening)) {
        this.closeWindow({
          notice:
            phase === "replaced" ? MINI_MODE_STATUS.closedReplaced : MINI_MODE_STATUS.closedOffline,
        });
      }
    });
    // Presenter PiP and Mini mode are mutually exclusive.
    effect(() => {
      if (this.presenter.pipActive() && (this.pipWindow || this.opening)) {
        this.closeWindow({ notice: MINI_MODE_STATUS.closedForPresenter });
      }
    });
  }

  /** Called synchronously from a click so user activation satisfies requestWindow. */
  async openFromGesture(): Promise<void> {
    if (this.pipWindow || this.opening) return;
    if (!supportsDocumentPictureInPicture()) {
      this.bridge.setSupported(false);
      return;
    }
    if (
      !this.status.officeVisible() ||
      this.status.connectionPhase() === "offline" ||
      this.status.connectionPhase() === "replaced"
    ) {
      return;
    }
    this.opening = true;
    const epoch = ++this.openEpoch;
    try {
      if (this.presenter.pipActive()) {
        try {
          await document.exitPictureInPicture?.();
        } catch {
          // browser may already have closed video PiP
        }
        this.presenter.setPipActive(false);
        this.toast.show(MINI_MODE_STATUS.presenterClosedOpening, undefined);
      }
      const api = (window as unknown as WindowWithDocumentPip).documentPictureInPicture;
      if (!api) return;
      let win: Window;
      try {
        win = await api.requestWindow({
          width: MINI_WIDTH,
          height: MINI_HEIGHT,
          // Document PiP cannot disable live user resizing; preferring the
          // initial placement makes every reopen start at the compact footprint.
          preferInitialWindowPlacement: true,
        });
      } catch (err) {
        if (epoch !== this.openEpoch) return;
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        console.warn(MINI_MODE_LOGS.windowRequestRejected, { error: detail });
        this.bridge.setError(MINI_MODE_ERRORS.openRequestFailed);
        this.toast.show(MINI_MODE_ERRORS.openToastFailed, undefined);
        return;
      }
      if (
        epoch !== this.openEpoch ||
        this.pipWindow ||
        !this.status.officeVisible() ||
        this.status.connectionPhase() === "offline" ||
        this.status.connectionPhase() === "replaced" ||
        this.presenter.pipActive()
      ) {
        try {
          win.close();
        } catch {
          // already closed
        }
        return;
      }
      this.pipWindow = win;
      this.bridge.setError(null);
      this.bridge.setOpen(true);
      this.prepareDocument(win);
      win.addEventListener(
        "pagehide",
        () => {
          if (this.pipWindow === win) {
            this.pipWindow = null;
            this.openEpoch++;
            this.opening = false;
            this.cleanupResources(win);
            this.bridge.setOpen(false);
          }
        },
        { once: true }
      );

      let mod: typeof import("./mini-mode.component");
      try {
        mod = await import("./mini-mode.component");
      } catch (err) {
        if (epoch !== this.openEpoch) return;
        console.error(MINI_MODE_LOGS.lazyLoadFailed, err);
        this.closeWindow();
        this.toast.show(MINI_MODE_ERRORS.loadToastFailed, undefined);
        return;
      }
      if (
        this.pipWindow !== win ||
        epoch !== this.openEpoch ||
        !this.status.officeVisible() ||
        this.status.connectionPhase() === "offline" ||
        this.status.connectionPhase() === "replaced" ||
        this.presenter.pipActive()
      ) {
        if (this.pipWindow === win) this.closeWindow();
        return;
      }

      const hostEl = win.document.createElement("app-mini-mode") as HTMLElement;
      hostEl.className = "mini-mode-host";
      win.document.body.appendChild(hostEl);
      this.hostEl = hostEl;
      const ref = createComponent(mod.MiniModeComponent, {
        environmentInjector: this.injector,
        hostElement: hostEl,
      });
      this.componentRef = ref;
      this.appRef.attachView(ref.hostView);
      ref.changeDetectorRef.detectChanges();
      this.applyStyles(win, mod.MiniModeComponent);
      this.installPtt(win);
      this.setupMediaSession();
      this.startHeartbeat(win);
    } finally {
      if (epoch === this.openEpoch) this.opening = false;
    }
  }

  private prepareDocument(win: Window): void {
    const doc = win.document;
    doc.documentElement.lang = "en";
    doc.title = MINI_MODE_LABELS.documentTitle;
    doc.documentElement.dataset["theme"] = "glass";
    const head = doc.head;
    const ensureMeta = (name: string, content: string): void => {
      let meta = doc.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
      if (!meta) {
        meta = doc.createElement("meta");
        meta.name = name;
        head.appendChild(meta);
      }
      meta.content = content;
    };
    const charset = doc.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    head.insertBefore(charset, head.firstChild);
    ensureMeta("color-scheme", "dark");
    ensureMeta("viewport", "width=device-width, initial-scale=1");
    if (typeof location !== "undefined" && !doc.querySelector("base")) {
      const base = doc.createElement("base");
      base.href = location.origin + "/";
      head.appendChild(base);
    }
  }

  /** Append the lazily loaded component CSS to the PiP document as a <link>. */
  private applyStyles(win: Window, component: unknown): void {
    // Prefer the compiled lazy component's own styles array (Angular Ivy
    // attaches styleUrl CSS there even when the renderer targets another
    // document); fall back to any already-injected style node.
    const compiled = (component as { ɵcmp?: { styles?: string[] } }).ɵcmp?.styles ?? [];
    let css = compiled.join("\n");
    if (!css.includes(".mini-mode-root")) {
      css = [document, win.document]
        .flatMap((doc) => [...doc.querySelectorAll("style")])
        .map((el) => el.textContent ?? "")
        .filter((text) => text.includes(".mini-mode-root"))
        .join("\n");
    }
    if (!css) return;
    css = prepareMiniModeCss(css, typeof location !== "undefined" ? location.origin : "");
    const doc = win.document;
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.setAttribute("data-mini-mode-style", "");
    let href = "";
    try {
      const blob = new Blob([css], { type: "text/css" });
      href = URL.createObjectURL(blob);
      this.styleBlobUrl = href;
    } catch {
      // Blob/object URLs unavailable (older/synthetic docs): inline style.
      const style = doc.createElement("style");
      style.setAttribute("data-mini-mode-style", "");
      style.textContent = css;
      doc.head.appendChild(style);
      this.styleLink = style;
      return;
    }
    link.href = href;
    doc.head.appendChild(link);
    this.styleLink = link;
  }

  private installPtt(win: Window): void {
    const audio = this.audio;
    const media: PushToTalkMedia = {
      get preferences() {
        return { pttEnabled: audio.pttEnabled() };
      },
      pressPushToTalk: async () => this.self.requestPttDown(),
      releasePushToTalk: async () => this.self.requestPttUp(),
    };
    this.disposePtt = installPushToTalk(media, {
      window: win as unknown as {
        addEventListener(type: string, listener: EventListener): void;
        removeEventListener(type: string, listener: EventListener): void;
      },
      document: win.document,
      isTyping: () => isEditingIn(win.document),
    });
  }

  private setupMediaSession(): void {
    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms) return;
    this.mediaHandlersCleared = false;
    try {
      const Metadata = (
        globalThis as { MediaMetadata?: new (init: MediaMetadataInit) => MediaMetadata }
      ).MediaMetadata;
      ms.metadata = Metadata
        ? new Metadata({ title: MINI_MODE_LABELS.mediaTitle, artist: MINI_MODE_LABELS.mediaArtist })
        : ({
            title: MINI_MODE_LABELS.mediaTitle,
            artist: MINI_MODE_LABELS.mediaArtist,
          } as MediaMetadata);
    } catch {
      // metadata assignment unsupported
    }
    type ExtraMediaAction = MediaSessionAction | "togglemicrophone" | "hangup";
    const setHandler = (action: ExtraMediaAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action as MediaSessionAction, handler);
      } catch {
        // action unsupported by this browser
      }
    };
    setHandler("togglemicrophone", () => {
      if (this.status.connectionPhase() !== "live") return;
      if (!this.self.canTalk() || this.self.moderated()) return;
      this.self.requestMic();
    });
    setHandler("hangup", () => this.closeWindow({ focusOpener: true }));
  }

  private clearMediaSession(): void {
    if (this.mediaHandlersCleared) return;
    this.mediaHandlersCleared = true;
    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms) return;
    const actions: Array<MediaSessionAction | "togglemicrophone" | "hangup"> = [
      "togglemicrophone",
      "hangup",
    ];
    for (const action of actions) {
      try {
        ms.setActionHandler(action as MediaSessionAction, null);
      } catch {
        // unsupported
      }
    }
    try {
      ms.metadata = null;
    } catch {
      // ignore
    }
  }

  private startHeartbeat(win: Window): void {
    let last = 0;
    const tick = (ts: number): void => {
      if (this.pipWindow !== win) return;
      if (last === 0 || ts - last >= HEARTBEAT_MS) {
        last = ts;
        this.voice.requestSpeakingTick();
        try {
          this.componentRef?.changeDetectorRef.detectChanges();
        } catch {
          // destroyed view during teardown
        }
      }
      try {
        this.rafId = win.requestAnimationFrame(tick);
      } catch {
        this.rafId = null;
      }
    };
    try {
      this.rafId = win.requestAnimationFrame(tick);
    } catch {
      this.rafId = null;
    }
  }

  private closeWindow(opts: { focusOpener?: boolean; notice?: string } = {}): void {
    // Invalidate any in-flight open (requestWindow or lazy import) even while
    // the PiP window does not exist yet.
    this.openEpoch++;
    this.opening = false;
    const win = this.pipWindow;
    if (!win) return;
    this.pipWindow = null;
    this.cleanupResources(win);
    this.bridge.setOpen(false);
    try {
      win.close();
    } catch {
      // already closed
    }
    if (opts.notice) this.toast.show(opts.notice, undefined);
    if (opts.focusOpener && typeof window !== "undefined") {
      try {
        window.focus();
      } catch {
        // focus can be refused; main window still keeps media/state
      }
    }
  }

  private cleanupResources(win: Window | null = this.pipWindow): void {
    if (win && this.rafId !== null && typeof win.cancelAnimationFrame === "function") {
      try {
        win.cancelAnimationFrame(this.rafId);
      } catch {
        // window closing already cancelled the loop
      }
    }
    this.rafId = null;
    const dispose = this.disposePtt;
    this.disposePtt = null;
    try {
      dispose?.();
    } catch {
      // ignore PTT disposal failures while window closes
    }
    this.clearMediaSession();
    if (this.componentRef) {
      try {
        this.appRef.detachView(this.componentRef.hostView);
      } catch {
        // view already detached
      }
      try {
        this.componentRef.destroy();
      } catch {
        // ignore teardown races
      }
      this.componentRef = null;
    }
    if (this.hostEl) {
      try {
        this.hostEl.remove();
      } catch {
        // host document may already be gone
      }
      this.hostEl = null;
    }
    if (this.styleLink) {
      try {
        this.styleLink.remove();
      } catch {
        // ignore
      }
      this.styleLink = null;
    }
    if (this.styleBlobUrl) {
      try {
        URL.revokeObjectURL(this.styleBlobUrl);
      } catch {
        // ignore
      }
      this.styleBlobUrl = null;
    }
  }
}
