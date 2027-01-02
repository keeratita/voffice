// Screen-share presenter surface: remote viewers get a real
// `<video>` panel and the local sharer gets a muted preview of their own
// stream instead of the old static "your screen" label.

import { MEDIA_LABELS } from "../mediaMessages";

export interface VideoElementLike {
  srcObject: unknown;
  muted: boolean;
  autoplay: boolean;
  playsInline?: boolean;
  play?: () => Promise<void>;
}

export interface VideoSurfaceHost {
  localContainer?: () => { show(): void; hide(): void } | null;
  /** Optional hide/show notification for signal-driven preview containers. */
  localVisibility?: (visible: boolean) => void;
  localVideo?: () => VideoElementLike | null;
  presenterContainer?: () => { show(): void; hide(): void } | null;
  presenterVideo?: () => VideoElementLike | null;
  presenterLabel?: () => { setText(text: string): void } | null;
  /** Reports the remote presenter identity (or null when none). */
  presenterInfo?: (info: { peerId: string; name: string } | null) => void;
  /** Full active remote presenter list + currently displayed id. */
  presenterList?: (list: Array<{ peerId: string; name: string }>, currentId: string | null) => void;
}

export class VideoPresenter {
  private readonly host: VideoSurfaceHost;
  private readonly remote = new Map<string, { stream: unknown; name: string }>();
  private localStream: unknown = null;
  private currentRemote: string | null = null;
  private readonly pendingPlay = new Set<VideoElementLike>();
  private retryHandler: (() => void) | null = null;

  constructor(host: VideoSurfaceHost = browserVideoSurfaceHost()) {
    this.host = host;
  }

  private tryPlay(video: VideoElementLike): void {
    if (typeof video.play !== "function") return;
    const expectedStream = video.srcObject;
    void video.play().then(
      () => {
        this.pendingPlay.delete(video);
      },
      () => {
        // Autoplay rejected: retry on the next user gesture rather than
        // leaving the sharer/viewer panel stuck forever. Skip aborted plays
        // once the element has been cleared or replaced.
        if (video.srcObject && video.srcObject === expectedStream) {
          this.pendingPlay.add(video);
          this.armGestureRetry();
        }
      }
    );
  }

  private armGestureRetry(): void {
    if (this.retryHandler || typeof window === "undefined" || !window.addEventListener) return;
    this.retryHandler = () => {
      this.clearGestureRetry();
      for (const video of [...this.pendingPlay]) {
        if (!video.srcObject) {
          this.pendingPlay.delete(video);
          continue;
        }
        this.tryPlay(video);
      }
      if (this.pendingPlay.size) this.armGestureRetry();
    };
    window.addEventListener("pointerdown", this.retryHandler, true);
    window.addEventListener("keydown", this.retryHandler, true);
  }

  private clearGestureRetry(): void {
    if (!this.retryHandler) return;
    if (typeof window !== "undefined" && window.removeEventListener) {
      window.removeEventListener("pointerdown", this.retryHandler, true);
      window.removeEventListener("keydown", this.retryHandler, true);
    }
    this.retryHandler = null;
  }

  /** Local share preview — always muted (the sharer hears remote peers via audio sinks). */
  showLocal(stream: unknown): void {
    this.localStream = stream;
    const video = this.host.localVideo?.() ?? null;
    const container = this.host.localContainer?.() ?? null;
    if (video && stream) {
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.srcObject = stream;
      this.tryPlay(video);
    }
    container?.show();
    this.host.localVisibility?.(!!stream);
  }

  hideLocal(): void {
    this.localStream = null;
    const video = this.host.localVideo?.() ?? null;
    if (video) {
      this.pendingPlay.delete(video);
      if (this.pendingPlay.size === 0) this.clearGestureRetry();
      video.srcObject = null;
    }
    this.host.localContainer?.()?.hide();
    this.host.localVisibility?.(false);
  }

  private notifyList(): void {
    this.host.presenterList?.(
      [...this.remote.entries()].map(([peerId, entry]) => ({ peerId, name: entry.name })),
      this.currentRemote
    );
  }

  /** Choose which known remote presenter is displayed. */
  select(peerId: string): boolean {
    if (!this.remote.has(peerId)) return false;
    this.renderRemote(peerId);
    return true;
  }

  /** A remote scope peer started sending video. */
  showRemote(peerId: string, name: string, stream: unknown): void {
    if (!peerId || !stream) return;
    this.remote.set(peerId, { stream, name });
    this.renderRemote(peerId);
  }

  private renderRemote(peerId: string): void {
    const entry = this.remote.get(peerId);
    if (!entry) return;
    const video = this.host.presenterVideo?.() ?? null;
    const container = this.host.presenterContainer?.() ?? null;
    if (video) {
      video.muted = true; // remote audio belongs to the peer's audio sink
      video.autoplay = true;
      video.playsInline = true;
      video.srcObject = entry.stream;
      this.tryPlay(video);
    }
    this.host.presenterLabel?.()?.setText(MEDIA_LABELS.sharingScreen(entry.name));
    this.host.presenterInfo?.({ peerId, name: entry.name });
    container?.show();
    this.currentRemote = peerId;
    this.notifyList();
  }

  /** Remove a peer's presenter (share stop/scope-leave/teardown). Falls back to another active presenter if any. */
  removeRemote(peerId: string): void {
    const existed = this.remote.delete(peerId);
    if (!existed) return;
    if (this.currentRemote !== peerId) {
      this.notifyList();
      return;
    }
    this.currentRemote = null;
    const next = this.remote.entries().next();
    if (!next.done) {
      this.renderRemote(next.value[0]);
      return;
    }
    const video = this.host.presenterVideo?.() ?? null;
    if (video) {
      this.pendingPlay.delete(video);
      if (this.pendingPlay.size === 0) this.clearGestureRetry();
      video.srcObject = null;
    }
    this.host.presenterInfo?.(null);
    this.host.presenterContainer?.()?.hide();
    this.notifyList();
  }

  remoteCount(): number {
    return this.remote.size;
  }

  current(): string | null {
    return this.currentRemote;
  }

  hasLocal(): boolean {
    return this.localStream !== null;
  }

  clear(): void {
    this.clearGestureRetry();
    this.pendingPlay.clear();
    this.hideLocal();
    this.remote.clear();
    this.currentRemote = null;
    const video = this.host.presenterVideo?.() ?? null;
    if (video) video.srcObject = null;
    this.host.presenterInfo?.(null);
    this.host.presenterContainer?.()?.hide();
    this.notifyList();
  }
}

export function browserVideoSurfaceHost(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): VideoSurfaceHost {
  if (!doc) return {};
  const showHide = (id: string) => () => {
    const el = doc.getElementById(id);
    if (!el) return null;
    return {
      show: () => {
        el.classList.remove("is-hidden");
        el.setAttribute("aria-hidden", "false");
      },
      hide: () => {
        el.classList.add("is-hidden");
        el.setAttribute("aria-hidden", "true");
      },
    };
  };
  return {
    // #sharePreview visibility is owned by the Angular SelfCard signal binding;
    // only the media-owned <video> srcObject is managed imperatively here.
    localVideo: () => doc.getElementById("sharePreviewVideo") as unknown as VideoElementLike | null,
    presenterContainer: showHide("presenterStage"),
    presenterVideo: () =>
      doc.getElementById("presenterVideo") as unknown as VideoElementLike | null,
    presenterLabel: () => {
      const el = doc.getElementById("presenterLabel");
      return el
        ? {
            setText: (text: string) => {
              el.textContent = text;
            },
          }
        : null;
    },
  };
}
