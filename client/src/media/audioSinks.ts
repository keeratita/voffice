// Remote audio playback sinks: WebRTC negotiates audio tracks but
// they must be attached to an actual playback element or the room is silent.
// One autoplaying sink per remote peer, cleaned up on teardown/scope-leave/
// closeAll/sign-out.

export interface AudioElementLike {
  srcObject: unknown;
  autoplay: boolean;
  muted: boolean;
  volume?: number;
  playsInline?: boolean;
  play?: () => Promise<void>;
  remove?: () => void;
  setAttribute?: (name: string, value: string) => void;
  className?: string;
}

export interface AudioHost {
  create(): AudioElementLike;
  mount?(el: AudioElementLike): void;
  unmount?(el: AudioElementLike): void;
  /** Test/overrides hook invoked after srcObject is assigned. */
  start?(el: AudioElementLike): void;
}

interface SinkEntry {
  el: AudioElementLike;
  stream: unknown;
}

export class AudioSinks {
  private readonly host: AudioHost;
  private readonly sinks = new Map<string, SinkEntry>();
  /** Sinks whose autoplay `play` was rejected; retried on the next gesture. */
  private readonly pendingPlay = new Set<AudioElementLike>();
  private retryHandler: (() => void) | null = null;
  private disposed = false;

  constructor(host: AudioHost = browserAudioHost()) {
    this.host = host;
  }

  /** Attach (or replace) a peer's remote audio stream. */
  attach(peerId: string, stream: unknown): void {
    if (!peerId || !stream || this.disposed) return;
    const existing = this.sinks.get(peerId);
    if (existing) {
      if (existing.stream === stream) return;
      existing.stream = stream;
      existing.el.srcObject = stream;
      this.start(peerId, existing.el);
      return;
    }
    const el = this.host.create();
    el.autoplay = true;
    el.muted = false;
    el.volume = 1;
    el.playsInline = true;
    el.className = "remote-audio-sink";
    el.setAttribute?.("aria-hidden", "true");
    el.srcObject = stream;
    this.host.mount?.(el);
    this.sinks.set(peerId, { el, stream });
    this.start(peerId, el);
  }

  private tryPlay(peerId: string, el: AudioElementLike): void {
    if (typeof el.play !== "function" || this.disposed) return;
    void el.play().then(
      () => {
        this.pendingPlay.delete(el);
      },
      () => {
        // Autoplay policy rejected the first attempt: keep the element
        // attached and retry on the next user gesture instead of staying
        // silent for the rest of the call forever. Ignore aborted plays for
        // sinks that were already detached or replaced.
        if (!this.disposed && this.sinks.get(peerId)?.el === el && el.srcObject != null) {
          this.pendingPlay.add(el);
          this.armGestureRetry();
        }
      }
    );
  }

  private armGestureRetry(): void {
    if (this.retryHandler || typeof window === "undefined" || !window.addEventListener) return;
    this.retryHandler = () => {
      this.clearGestureRetry();
      for (const [peerId, entry] of this.sinks) {
        if (this.pendingPlay.has(entry.el)) this.tryPlay(peerId, entry.el);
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

  private start(peerId: string, el: AudioElementLike): void {
    if (this.host.start) {
      this.host.start(el);
      return;
    }
    this.tryPlay(peerId, el);
  }

  /** Per-peer playback volume (0..1) while keeping the element's muted
   * state independent. Missing peer is remembered by the caller. */
  setVolume(peerId: string, volume: number): void {
    const entry = this.sinks.get(peerId);
    if (!entry) return;
    entry.el.volume = Math.max(0, Math.min(1, volume));
  }

  setMuted(peerId: string, muted: boolean): void {
    const entry = this.sinks.get(peerId);
    if (!entry) return;
    entry.el.muted = muted;
  }

  has(peerId: string): boolean {
    return this.sinks.has(peerId);
  }

  count(): number {
    return this.sinks.size;
  }

  /** Detach one peer (teardown, scope left, kick/ban). */
  remove(peerId: string): void {
    const entry = this.sinks.get(peerId);
    if (!entry) return;
    this.sinks.delete(peerId);
    this.pendingPlay.delete(entry.el);
    if (this.pendingPlay.size === 0) this.clearGestureRetry();
    entry.el.srcObject = null;
    this.host.unmount?.(entry.el);
    entry.el.remove?.();
  }

  /** Detach every peer and stop accepting new attachments. */
  closeAll(): void {
    this.clearGestureRetry();
    for (const peerId of [...this.sinks.keys()]) this.remove(peerId);
    this.pendingPlay.clear();
    this.disposed = true;
  }

  reset(): void {
    this.disposed = false;
  }
}

export interface AudioHostWithStreamFactory extends AudioHost {
  makeStream?: (track: unknown) => unknown;
}

export function streamForTrack(event: { streams?: readonly unknown[]; track: unknown }): unknown {
  if (event.streams && event.streams.length > 0) {
    const stream = event.streams[0];
    if (stream) return stream;
  }
  const MediaStreamCtor = (globalThis as { MediaStream?: new (tracks: unknown[]) => unknown })
    .MediaStream;
  if (typeof MediaStreamCtor === "function") return new MediaStreamCtor([event.track]);
  return null;
}

/** Browser host: mounts hidden audio elements on document.body. */
export function browserAudioHost(): AudioHost {
  const doc = typeof document !== "undefined" ? document : undefined;
  if (!doc) {
    return {
      create: () => ({ srcObject: null, autoplay: true, muted: false }),
    };
  }
  return {
    create: () => doc.createElement("audio") as unknown as AudioElementLike,
    mount: (el) => {
      const node = el as unknown as HTMLElement;
      node.style.display = "none";
      doc.body.appendChild(node);
    },
    unmount: (el) => {
      const node = el as unknown as HTMLElement;
      node.parentNode?.removeChild(node);
    },
  };
}
