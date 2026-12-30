// WS transport: one session-bound WebSocket, Version-1 frames
// built/parsed by `wire.ts`, join-first handshake, reconnect with jittered
// backoff 1–30s.

import {
  BIN_OPCODE_DEFLATE_JSON,
  BIN_OPCODE_POSE_BATCH,
  buildFrame,
  LIMITS,
  parseFrame,
  POSE_BATCH_CAPABILITY,
  POSE_BIN_CAPABILITY,
  WS_CLOSE_REPLACED,
  WS_DEFLATE_CAPABILITY,
  WS_DEFLATE_MIN_BYTES,
} from "./wire";
import type { Frame, PodDecorDoc, PresenceStatus } from "./wire";
import type { ClientState } from "./state";
import { decodePoseBatchBinary, salvagePoseBatchFrame } from "./world/poseBatch";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/** Capability probe must verify `deflate-raw` itself: browsers can expose
 * the stream constructor while rejecting the raw-deflate format, and
 * advertising the wrong capability makes the server compress frames this
 * client would then drop. */
function supportsDeflateRawDecompression(): boolean {
  if (typeof DecompressionStream !== "function") return false;
  try {
    new DecompressionStream("deflate-raw");
    return true;
  } catch {
    return false;
  }
}

function supportsDeflateRawCompression(): boolean {
  if (typeof CompressionStream !== "function") return false;
  try {
    new CompressionStream("deflate-raw");
    return true;
  } catch {
    return false;
  }
}

function roundCentipx(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

type DeflateTransform = CompressionStream | DecompressionStream;

/** Run one raw-deflate transform while draining its readable concurrently so
 * TransformStream backpressure cannot deadlock larger frames. Returns null on
 * stream failure, empty output, or exceeding `maxBytes`. */
async function runDeflateTransform(
  makeStream: () => DeflateTransform,
  input: Uint8Array<ArrayBuffer>,
  maxBytes?: number
): Promise<Uint8Array | null> {
  let failed = false;
  try {
    const stream = makeStream();
    const writer = stream.writable.getWriter();
    const writePromise = writer
      .write(input)
      .then(() => writer.close())
      .catch(() => {
        failed = true;
      });
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        failed = true;
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    await writePromise;
    if (failed || total === 0) return null;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

/** Inflate a raw-deflate UTF-8 JSON envelope while enforcing a hard output cap
 * so malformed or adversarial payloads cannot expand past `maxBytes`. */
async function inflateRawBounded(payload: Uint8Array, maxBytes: number): Promise<string | null> {
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  const merged = await runDeflateTransform(
    () => new DecompressionStream("deflate-raw"),
    copy,
    maxBytes
  );
  if (!merged) return null;
  try {
    return utf8Decoder.decode(merged);
  } catch {
    return null;
  }
}

/** Deflate an outbound JSON frame into `[0x02][raw-deflate]` if it strictly
 * shrinks; returns `null` otherwise so callers send plain UTF-8 text. */
async function deflateRawFrame(text: string): Promise<ArrayBuffer | null> {
  const raw = utf8Encoder.encode(text);
  if (raw.byteLength < WS_DEFLATE_MIN_BYTES) return null;
  const compressed = await runDeflateTransform(() => new CompressionStream("deflate-raw"), raw);
  if (!compressed || compressed.byteLength + 1 >= raw.byteLength) return null;
  const out = new Uint8Array(compressed.byteLength + 1);
  out[0] = BIN_OPCODE_DEFLATE_JSON;
  out.set(compressed, 1);
  return out.buffer;
}

/** Transport lifecycle surfaced to the HUD: connecting until the server's
 * `welcome` lands, then live; a dropped socket retries with an incrementing
 * attempt counter, parks as offline while the browser reports no network, or
 * parks as replaced when another tab/device takes over the account's avatar. */
export type ConnectionPhase = "connecting" | "live" | "reconnecting" | "offline" | "replaced";

export interface ConnectionStatus {
  phase: ConnectionPhase;
  /** Reconnect attempt number (0 while connecting, live, or replaced). */
  attempt: number;
}

/** Short, human-readable status copy shared by HUD chrome and tests. */
export function connectionStatusLabel(status: ConnectionStatus): string {
  switch (status.phase) {
    case "connecting":
      return "Connecting…";
    case "live":
      return "Live";
    case "reconnecting":
      return `Reconnecting (${Math.max(1, status.attempt)})…`;
    case "offline":
      return "Offline";
    case "replaced":
      return "Open elsewhere";
  }
}

/** Composer pause explanation while the transport is not live. */
export function connectionPausedLabel(status: ConnectionStatus): string | null {
  switch (status.phase) {
    case "live":
      return null;
    case "connecting":
      return "Connecting — chat starts once you're live";
    case "reconnecting":
      return `Reconnecting (${Math.max(1, status.attempt)}) — chat paused`;
    case "offline":
      return "Offline — chat paused until you reconnect";
    case "replaced":
      return "Open in another tab or device — click Use here to reconnect";
  }
}

export interface WireCallbacks {
  onFrame(f: Frame): void;
  onClose(kind: "normal" | "error" | "auth"): void;
  /** Optional status stream (initial connect, live on welcome, retries, offline). */
  onStatus?(status: ConnectionStatus): void;
}

const MAX_BACKOFF_MS = 30_000;
/** A socket that never acknowledges the join with a welcome is recycled. */
const WELCOME_TIMEOUT_MS = 10_000;
/** Frames queued before welcome are dropped on flush once older than this,
 * except latest-wins desired-state frames (`avatar`, `status`). Positions never
 * queue (`sendMove` drops pre-join). */
export const QUEUE_TTL_MS = 5_000;
// Leaves headroom below the server's 240-frame/s inbound burst for the join
// frame and immediate desired-state reassertion on the same handshake.
const MAX_QUEUED_FRAMES = 200;
const WARN_THROTTLE_MS = 10_000;

function isIdempotentStateKind(kind: string): boolean {
  return kind === "avatar" || kind === "status";
}

interface QueuedFrame {
  text: string;
  kind: string;
  queuedAt: number;
}
const MOVE_MIN_INTERVAL_MS = 33; // ≤30 moves/s — the server
// coalesces excess, but at >60fps the client's local simulation would run
// ahead of the server's accepted position until the teleport tolerance
// trips and the server resyncs (rubber-banding; the run-home jog broke
// exactly this way at 120fps). The client throttles its own moves so the
// server's position always keeps up.
/// The fastest legitimate move speed (run, 400 u/s) — the clamp below
/// bounds every sent move to this × the time since the last send, so the
/// server's speed check (400 × 1.2 tolerance) can never trip.
const MAX_MOVE_SPEED = 400;

export class Connection {
  private ws: WebSocket | null = null;
  private closed = false;
  private backoff = 1_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** True only after the server's `welcome` confirms the join. */
  private joined = false;
  private serverSupportsDeflate = false;
  private readonly deflateSupport = {
    compress: supportsDeflateRawCompression(),
    decompress: supportsDeflateRawDecompression(),
  };
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  private warnAt = new Map<string, number>();
  private decodeQueue: Promise<void> | null = null;
  private sendChain: Promise<void> | null = null;
  private sendQueue: QueuedFrame[] = [];
  private lastMoveAt = 0;
  private lastSentX: number | null = null;
  private lastSentY: number | null = null;
  private phase: ConnectionPhase = "connecting";
  private attempt = 0;
  private networkBound = false;
  private cb: WireCallbacks;
  state: ClientState;

  constructor(state: ClientState, cb: WireCallbacks) {
    this.state = state;
    this.cb = cb;
  }

  /** Current transport status (plain snapshot so callers can't mutate it). */
  get status(): ConnectionStatus {
    return { phase: this.phase, attempt: this.attempt };
  }

  /** True only after the server's `welcome` frame landed on this socket. */
  isLive(): boolean {
    return this.phase === "live";
  }

  /** Whether a pre-welcome desired-state frame is still queued for replay. */
  hasQueuedFrame(kind: string): boolean {
    return this.sendQueue.some((queued) => queued.kind === kind);
  }

  private updateStatus(phase: ConnectionPhase, attempt = this.attempt, force = false): void {
    if (!force && this.phase === phase && this.attempt === attempt) return;
    this.phase = phase;
    this.attempt = attempt;
    this.cb.onStatus?.({ phase, attempt });
  }

  private browserOffline(): boolean {
    return typeof navigator !== "undefined" && navigator.onLine === false;
  }

  private readonly onBrowserOffline = (): void => {
    if (this.closed || this.phase === "replaced") return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.updateStatus("offline");
  };

  private readonly onBrowserOnline = (): void => {
    if (this.closed) return;
    if (this.ws) {
      // Socket survived a brief offlineblip: restore live if it is still
      // joined, otherwise keep reporting the pending reconnect.
      if (this.ws.readyState === WebSocket.OPEN && this.joined) {
        this.updateStatus("live", 0);
      } else if (this.phase === "offline") {
        this.updateStatus("reconnecting", Math.max(this.attempt, 1));
      }
      return;
    }
    if (this.phase !== "offline") return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.updateStatus("reconnecting", Math.max(this.attempt, 1));
    this.open();
  };

  private bindNetworkEvents(): void {
    if (this.networkBound) return;
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    window.addEventListener("offline", this.onBrowserOffline);
    window.addEventListener("online", this.onBrowserOnline);
    this.networkBound = true;
  }

  private unbindNetworkEvents(): void {
    if (!this.networkBound) return;
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("offline", this.onBrowserOffline);
      window.removeEventListener("online", this.onBrowserOnline);
    }
    this.networkBound = false;
  }

  connect(): void {
    this.closed = false;
    this.joined = false;
    this.sendQueue = [];
    this.warnAt.clear();
    this.clearWelcomeTimer();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.bindNetworkEvents();
    // Drop any orphaned socket from a previous session before opening anew.
    const old = this.ws;
    this.ws = null;
    try {
      old?.close();
    } catch {
      // already closed
    }
    this.backoff = 1_000;
    this.attempt = 0;
    this.updateStatus("connecting", 0, true);
    this.open();
  }

  private open(): void {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/ws`;
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    this.ws = ws;
    this.serverSupportsDeflate = false;
    this.decodeQueue = null;
    this.sendChain = null;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      // The socket is open, but the room is live only after `welcome` lands.
      // Keep backoff/attempt values and the pre-join queue intact until then
      // so a refused join escalates retries and loses no queued frames.
      this.joined = false;
      // the join re-anchors the server's position — the move clamp must
      // start fresh (the first move after reconnect is measured from the
      // join position, not the pre-drop last sent)
      this.lastSentX = null;
      this.lastSentY = null;
      // Capability-gated protocol features: older servers ignore the extra
      // join field; older clients omit it and keep receiving legacy presence.
      const capabilities = [POSE_BATCH_CAPABILITY, POSE_BIN_CAPABILITY];
      if (this.deflateSupport.decompress) capabilities.push(WS_DEFLATE_CAPABILITY);
      const sent = this.safeSend(
        ws,
        JSON.stringify({
          v: 1,
          t: "join",
          x: this.state.meX,
          y: this.state.meY,
          dir: "right",
          capabilities,
        })
      );
      if (!sent) {
        try {
          ws.close();
        } catch {
          // already closed
        }
        return;
      }
      this.clearWelcomeTimer();
      this.welcomeTimer = setTimeout(() => {
        this.welcomeTimer = null;
        if (this.ws !== ws || this.joined) return;
        this.warnTransport("welcome-timeout", "timed out waiting for join welcome");
        try {
          ws.close();
        } catch {
          // already closed
        }
      }, WELCOME_TIMEOUT_MS);
    };
    ws.onmessage = (ev: MessageEvent) => {
      if (this.ws !== ws) return;
      const data: unknown = ev.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const bytes =
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const opcode = bytes[0];
        if (opcode === BIN_OPCODE_POSE_BATCH) {
          const run = () => {
            if (this.ws !== ws) return;
            const poses = decodePoseBatchBinary(bytes, BIN_OPCODE_POSE_BATCH);
            if (poses) this.deliverFrame({ v: 1, t: "pose-batch", poses } as Frame);
            else this.warnDecode("pose-bin");
          };
          if (this.decodeQueue) this.enqueueDecode(ws, run);
          else run();
          return;
        }
        if (opcode === BIN_OPCODE_DEFLATE_JSON) {
          // Copy synchronously in case the runtime reuses the backing view.
          const payload = bytes.slice(1);
          this.enqueueDecode(ws, async () => {
            const text = await inflateRawBounded(payload, LIMITS.maxFrameBytes);
            if (this.ws !== ws) return;
            if (text === null) {
              this.warnDecode("ws-deflate");
              return;
            }
            this.dispatchText(text);
          });
          return;
        }
        return;
      }
      const text = String(data);
      if (this.decodeQueue) {
        this.enqueueDecode(ws, () => {
          if (this.ws !== ws) return;
          this.dispatchText(text);
        });
        return;
      }
      this.dispatchText(text);
    };
    ws.onclose = (ev?: CloseEvent) => {
      // A stale socket from a previous session must never touch the new one.
      if (this.ws !== ws) return;
      this.clearWelcomeTimer();
      this.ws = null;
      this.joined = false;
      this.serverSupportsDeflate = false;
      this.decodeQueue = null;
      this.sendChain = null;
      if (!this.closed && ev?.code === WS_CLOSE_REPLACED) {
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.sendQueue = [];
        this.updateStatus("replaced", 0);
        // Treat takeover replacement like a normal close so media stops
        // cleanly and does not silently re-arm on manual reconnect.
        this.cb.onClose("normal");
        return;
      }
      if (!this.closed) {
        const code = typeof ev?.code === "number" ? ev.code : 1006;
        this.warnTransport(`close:${code}`, `WebSocket closed unexpectedly (code ${code})`);
        this.scheduleReconnect();
      }
      this.cb.onClose(this.closed ? "normal" : "error");
    };
    ws.onerror = () => {
      // onclose follows; keep one payload-free diagnostic per throttle window.
      this.warnTransport("ws-error", "WebSocket transport error");
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const nextAttempt = this.attempt + 1;
    if (this.browserOffline()) {
      // Park until the browser fires `online`; retrying offline burns timers.
      this.updateStatus("offline", nextAttempt);
      return;
    }
    this.updateStatus("reconnecting", nextAttempt);
    const jitter = Math.random() * 0.3 + 0.85; // ±15%
    const delay = Math.min(this.backoff * jitter, MAX_BACKOFF_MS);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed || this.ws) return;
      if (this.browserOffline()) {
        this.updateStatus("offline");
        return;
      }
      this.open();
    }, delay);
  }

  private clearWelcomeTimer(): void {
    if (this.welcomeTimer) {
      clearTimeout(this.welcomeTimer);
      this.welcomeTimer = null;
    }
  }

  /** Throttled per-reason, payload-free transport diagnostics. */
  private warnTransport(key: string, message: string): void {
    const now = Date.now();
    const previous = this.warnAt.get(key);
    if (previous !== undefined && now - previous < WARN_THROTTLE_MS) return;
    this.warnAt.set(key, now);
    if (typeof console !== "undefined") {
      console.warn(`[ws] ${message}`);
    }
  }

  private warnDecode(reason: string): void {
    this.warnTransport(`decode:${reason}`, `dropped malformed WebSocket frame (${reason})`);
  }

  private deliverFrame(f: Frame): void {
    try {
      this.cb.onFrame(f);
    } catch (error) {
      const name = error instanceof Error ? error.name : typeof error;
      this.warnTransport("frame-handler", `frame handler failed (${f.t}/${name})`);
    }
  }

  private safeSend(ws: WebSocket, data: string | ArrayBuffer): boolean {
    try {
      ws.send(data);
      return true;
    } catch {
      this.warnTransport("send", "WebSocket send failed");
      return false;
    }
  }

  /** Flush queued pre-join frames only once the server has confirmed the
   * join with a welcome; stale frames expire except latest desired-state
   * frames (`avatar`/`status`) which are replayed once. */
  private flushQueued(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.joined) return;
    const now = Date.now();
    const pending = this.sendQueue.splice(0);
    // Replay latest desired state first so it cannot trail a burst of chat
    // frames; the bounded queue keeps the whole flush under the server budget.
    const ordered = [
      ...pending.filter((queued) => isIdempotentStateKind(queued.kind)),
      ...pending.filter((queued) => !isIdempotentStateKind(queued.kind)),
    ];
    for (let i = 0; i < ordered.length; i++) {
      const queued = ordered[i]!;
      if (!isIdempotentStateKind(queued.kind) && now - queued.queuedAt >= QUEUE_TTL_MS) {
        continue;
      }
      if (!this.safeSend(ws, queued.text)) {
        // Keep unsent frames for the next handshake if the socket is dying.
        this.sendQueue.unshift(...ordered.slice(i));
        break;
      }
    }
  }

  private dispatchText(text: string): void {
    let f: Frame;
    try {
      f = parseFrame(text);
    } catch {
      // Ephemeral pose batches degrade per-entry instead of dropping a
      // whole tick when one alias/coordinate is malformed.
      const poses = salvagePoseBatchFrame(text);
      if (poses) this.deliverFrame({ v: 1, t: "pose-batch", poses } as Frame);
      else this.warnDecode("frame-parse");
      // Other garbage/unknown-version frames never wedge the client.
      return;
    }
    let welcomed = false;
    // The join handshake completes only when the server welcomes us —
    // socket open alone does not mean the room is live.
    if (f.t === "welcome" && this.ws) {
      this.clearWelcomeTimer();
      this.joined = true;
      this.backoff = 1_000;
      this.serverSupportsDeflate =
        Array.isArray(f.capabilities) && f.capabilities.includes(WS_DEFLATE_CAPABILITY);
      this.updateStatus("live", 0);
      welcomed = true;
    }
    this.deliverFrame(f);
    if (welcomed) this.flushQueued();
  }

  private enqueueDecode(ws: WebSocket, task: () => void | Promise<void>): void {
    const prev = this.decodeQueue ?? Promise.resolve();
    const next = prev.then(task).catch(() => this.warnDecode("decode"));
    this.decodeQueue = next;
    void next.finally(() => {
      if (this.ws === ws && this.decodeQueue === next) this.decodeQueue = null;
    });
  }

  send(f: object): void {
    const t = (f as { t?: unknown }).t;
    this.sendRaw(JSON.stringify(f), typeof t === "string" ? t : "");
  }

  private sendRaw(text: string, kind: string): void {
    if (this.closed || this.phase === "replaced") return;
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN && this.joined) {
      const shouldCompress =
        this.serverSupportsDeflate &&
        kind !== "join" &&
        kind !== "move" &&
        text.length >= WS_DEFLATE_MIN_BYTES &&
        this.deflateSupport.compress;
      if (shouldCompress || this.sendChain) {
        const prev = this.sendChain ?? Promise.resolve();
        const next = prev
          .then(async () => {
            if (this.closed || this.ws !== ws || ws.readyState !== WebSocket.OPEN || !this.joined) {
              return;
            }
            if (shouldCompress) {
              const compressed = await deflateRawFrame(text);
              if (
                this.closed ||
                this.ws !== ws ||
                ws.readyState !== WebSocket.OPEN ||
                !this.joined
              ) {
                return;
              }
              this.safeSend(ws, compressed ?? text);
              return;
            }
            this.safeSend(ws, text);
          })
          .catch(() => this.warnTransport("send-chain", "WebSocket send failed"));
        this.sendChain = next;
        void next.finally(() => {
          if (this.ws === ws && this.sendChain === next) this.sendChain = null;
        });
        return;
      }
      this.safeSend(ws, text);
    } else if (!this.joined) {
      // Queued until the welcome handshake completes; Connection.close clears
      // this so an intentional sign-out cannot leak frames into a later login.
      // Entries timestamp themselves so stale non-idempotent frames expire on
      // flush (QUEUE_TTL_MS) rather than flooding the fresh session. Latest
      // desired-state frames keep only their newest value and never expire.
      const idempotentState = isIdempotentStateKind(kind);
      if (idempotentState) {
        this.sendQueue = this.sendQueue.filter((queued) => queued.kind !== kind);
        if (this.sendQueue.length >= MAX_QUEUED_FRAMES) {
          const evict = this.sendQueue.findIndex((queued) => !isIdempotentStateKind(queued.kind));
          if (evict >= 0) this.sendQueue.splice(evict, 1);
        }
      }
      if (this.sendQueue.length < MAX_QUEUED_FRAMES) {
        this.sendQueue.push({ text, kind, queuedAt: Date.now() });
      }
    }
  }

  sendMove(
    x: number,
    y: number,
    dir: "right" | "left",
    run: boolean,
    force = false,
    seat?: string
  ): void {
    // pre-join moves are dropped, not queued: the join frame carries the
    // position, and a queued burst would be rate-limited by the server
    // (30/s) while the local sim ran ahead — the reconnect rubber-band
    if (!this.joined) return;
    const now = Date.now();
    if (!force && now - this.lastMoveAt < MOVE_MIN_INTERVAL_MS) return;
    // Under load a stutter frame's advance used to ride the next
    // send, so one move could exceed the server's speed cap (400 × 1.2)
    // and get rejected — the resync snapped the avatar back and the
    // occupancy chips read stale. Clamp the SENT position to at most
    // run speed × time since the last send; the local position
    // (rendering) is unaffected and the settle move (force) sends the
    // real position — its step is bounded by the same clamp, so it
    // always passes.
    let sx = x;
    let sy = y;
    const lx = this.lastSentX;
    const ly = this.lastSentY;
    if (!force && lx !== null && ly !== null) {
      const dx = x - lx;
      const dy = y - ly;
      const d = Math.hypot(dx, dy);
      const maxStep = MAX_MOVE_SPEED * ((now - this.lastMoveAt) / 1000);
      if (d > maxStep) {
        sx = lx + (dx / d) * maxStep;
        sy = ly + (dy / d) * maxStep;
      }
    }
    sx = roundCentipx(sx);
    sy = roundCentipx(sy);
    this.lastMoveAt = now;
    this.lastSentX = sx;
    this.lastSentY = sy;
    const payload: Record<string, unknown> = { x: sx, y: sy, dir, run };
    // Seat is included only on explicit sit/stand frames (a missing
    // field is treated by the server as standing for legacy clients).
    if (seat !== undefined) payload.seat = seat;
    this.sendRaw(buildFrame("move", payload), "move");
  }

  sendChat(
    kind: "everyone" | "nearby" | "region",
    text: string,
    id = "",
    attachment = "",
    replyTo = ""
  ): void {
    const payload: Record<string, unknown> = { kind, text };
    if (id) payload.id = id;
    if (attachment) payload.attachment = attachment;
    if (replyTo) payload.reply_to = replyTo;
    this.sendRaw(buildFrame("chat", payload), "chat");
  }

  /** Edit an own sent note (server broadcasts the edited copy). */
  sendChatEdit(id: string, text: string): void {
    this.sendRaw(buildFrame("chat-edit", { id, text }), "chat-edit");
  }

  /** Delete an own sent note (server broadcasts + purges retention). */
  sendChatDelete(id: string): void {
    this.sendRaw(buildFrame("chat-delete", { id }), "chat-delete");
  }

  /** Raise hand for / cancel / yield the listen-only stage. */
  sendStage(action: "raise" | "cancel" | "yield"): void {
    this.sendRaw(buildFrame("stage", { action }), "stage");
  }

  /** Request-to-present / cancel / approve / deny a share request. */
  sendShareRequest(action: "request" | "cancel" | "approve" | "deny", target = ""): void {
    this.sendRaw(buildFrame("share-request", { action, target }), "share-request");
  }

  /** Toggle an allowed emoji reaction on a public note. */
  sendReaction(target: string, emoji: string, add: boolean): void {
    this.sendRaw(buildFrame("reaction", { target, emoji, add }), "reaction");
  }

  /** Search retained DM thread history. */
  sendChatSearch(
    channel: "everyone" | "region",
    query: string,
    options: { room?: string; limit?: number; threadKey?: string } = {}
  ): void {
    this.sendRaw(
      buildFrame("chat-search", {
        channel,
        room: options.room ?? "",
        query,
        limit: options.limit ?? 0,
        ...(options.threadKey ? { thread_key: options.threadKey } : {}),
      }),
      "chat-search"
    );
  }

  sendWhisper(
    target: string,
    text: string,
    id = "",
    opts: { replyTo?: string; attachment?: string } = {}
  ): void {
    const payload: Record<string, unknown> = { target, text };
    if (id) payload.id = id;
    if (opts.replyTo) payload.reply_to = opts.replyTo;
    if (opts.attachment) payload.attachment = opts.attachment;
    this.sendRaw(buildFrame("whisper", payload), "whisper");
  }

  /** Fan out one group DM to explicit durable handles in a thread. */
  sendWhisperGroup(
    targets: string[],
    text: string,
    id = "",
    groupId = "",
    opts: { replyTo?: string; attachment?: string } = {}
  ): void {
    const payload: Record<string, unknown> = {
      target: "",
      targets,
      group_id: groupId,
      text,
      ...(id ? { id } : {}),
      ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
      ...(opts.attachment ? { attachment: opts.attachment } : {}),
    };
    this.sendRaw(buildFrame("whisper", payload), "whisper");
  }

  /** Request the signed-in account's persisted DM inbox summary. */
  sendDmThreadsRequest(): void {
    this.sendRaw(buildFrame("dm-threads", {}), "dm-threads");
  }

  /** Request one bounded history page for a DM / Group DM thread. */
  sendDmHistoryRequest(
    threadKey: string,
    options: { beforeTs?: number; beforeSeq?: number; limit?: number } = {}
  ): void {
    this.sendRaw(
      buildFrame("dm-history", {
        thread_key: threadKey,
        before_ts: options.beforeTs ?? 0,
        before_seq: options.beforeSeq ?? 0,
        limit: options.limit ?? 0,
      }),
      "dm-history"
    );
  }

  /** Ephemeral throttled typing cue inside Here or a DM thread. */
  sendTyping(scope: "region" | "nearby" | "dm", typing: boolean, threadKey = ""): void {
    this.sendRaw(
      buildFrame("typing", {
        scope,
        ...(threadKey ? { thread_key: threadKey } : {}),
        typing,
      }),
      "typing"
    );
  }

  /** Request a bounded chat history page (Everyone or current Region). */
  sendHistoryRequest(
    channel: "everyone" | "region",
    options: { room?: string; beforeTs?: number; beforeSeq?: number; limit?: number } = {}
  ): void {
    this.sendRaw(
      buildFrame("history", {
        channel,
        room: options.room ?? "",
        before_ts: options.beforeTs ?? 0,
        before_seq: options.beforeSeq ?? 0,
        limit: options.limit ?? 0,
      }),
      "history"
    );
  }

  sendPoke(target: string): void {
    this.sendRaw(buildFrame("poke", { target }), "poke");
  }

  sendClaim(region: string): void {
    this.sendRaw(buildFrame("claim", { region }), "claim");
  }

  sendRelease(region: string): void {
    this.sendRaw(buildFrame("release", { region }), "release");
  }

  /** Lock/unlock a claimed pod (owner, or keeper unlock). */
  sendPodLock(region: string, locked: boolean): void {
    this.sendRaw(buildFrame("pod-lock", { region, locked }), "pod-lock");
  }

  /** Knock on a nearby locked pod. */
  sendKnock(region: string): void {
    this.sendRaw(buildFrame("knock", { region }), "knock");
  }

  /** Owner admits/denies/revokes a guest by durable username. */
  sendPodGuest(region: string, target: string, admitted: boolean): void {
    this.sendRaw(buildFrame("pod-guest", { region, target, admitted }), "pod-guest");
  }

  /** Live-commit a room-relative decoration overlay for the owned Home pod. */
  sendPodDecorSet(region: string, expectedRev: number, decor: PodDecorDoc): void {
    this.sendRaw(
      buildFrame("pod-decor-set", { region, expectedRev, decor }),
      "pod-decor-set"
    );
  }

  /** Owner resets their Home pod decoration overlay back to default. */
  sendPodDecorReset(region: string, expectedRev?: number): void {
    this.sendRaw(
      buildFrame("pod-decor-reset", {
        region,
        ...(expectedRev !== undefined ? { expectedRev } : {}),
      }),
      "pod-decor-reset"
    );
  }

  sendKick(target: string): void {
    this.sendRaw(buildFrame("kick", { target }), "kick");
  }

  sendBan(target: string): void {
    this.sendRaw(buildFrame("ban", { target }), "ban");
  }

  sendUnban(username: string): void {
    this.sendRaw(buildFrame("unban", { target: username }), "unban");
  }

  sendBansRequest(): void {
    this.sendRaw(buildFrame("bans", {}), "bans");
  }

  /** Keeper grants/revokes a durable co-moderator role. */
  sendRoleAction(action: "grant" | "revoke", target: string): void {
    this.sendRaw(buildFrame("role", { action, target }), "role");
  }

  /** Staff mute/timeout or host/staff room timeout moderation action. */
  sendModAction(
    action: "mute" | "unmute" | "timeout" | "untimeout" | "room_timeout" | "room_clear",
    target: string,
    opts: { durationS?: number; region?: string } = {}
  ): void {
    this.sendRaw(
      buildFrame("mod-action", {
        action,
        target,
        duration_s: opts.durationS ?? 0,
        region: opts.region ?? "",
      }),
      "mod-action"
    );
  }

  sendRelay(
    kind: "offer" | "answer" | "ice",
    target: string,
    sdp: string,
    candidate: string
  ): void {
    this.sendRaw(buildFrame(kind, { target, sdp, candidate }), kind);
  }

  /** Our mic/share state rides presence so peers see it. */
  sendMediaState(mic: boolean, share: boolean): void {
    this.sendRaw(buildFrame("media-state", { mic, share }), "media-state");
  }

  /** Publish own availability + short status text via presence. */
  sendStatus(status: PresenceStatus, text: string): void {
    this.sendRaw(buildFrame("status", { status, text }), "status");
  }

  /** Avatar customization: style + hue ride
   * presence so peers render the new look. */
  sendAvatar(style: string, hue: string): void {
    this.sendRaw(buildFrame("avatar", { style, hue }), "avatar");
  }

  close(): void {
    this.closed = true;
    this.joined = false;
    this.serverSupportsDeflate = false;
    this.decodeQueue = null;
    this.sendChain = null;
    this.sendQueue = [];
    this.clearWelcomeTimer();
    this.unbindNetworkEvents();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.attempt = 0;
    this.phase = "connecting";
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      // already closed
    }
  }
}
