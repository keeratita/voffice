// WS transport facade: one session-bound WebSocket, Version-1 frames built and
// parsed by `wire.ts`, join-first handshake, non-blocking urgent lane, app-level
// heartbeat stall detection, server-hinted graceful drain jitter, and reconnect
// backoff 1–30s.

import {
  buildClientFrame,
  POSE_BATCH_CAPABILITY,
  POSE_BIN_CAPABILITY,
  ROSTER_SNAPSHOT_CAPABILITY,
  WS_CLOSE_REPLACED,
  WS_CLOSE_RESTART,
  WS_DEFLATE_CAPABILITY,
  WS_DEFLATE_MIN_BYTES,
} from "./wire";
import type {
  ClientFrameKind,
  ClientPayloadMap,
  PodDecorDoc,
  PresenceStatus,
  ServerFrame,
} from "./wire";
import type { ClientState } from "./state";
import { CONNECTION_PAUSED_LABELS, CONNECTION_STATUS_LABELS } from "./connectionMessages";
import { MoveThrottle } from "./world/moveThrottle";
import {
  decodeDeflatePayload,
  decodePoseBinary,
  deflateRawFrame,
  isBinaryDeflateFrame,
  isBinaryPoseFrame,
  parseInboundText,
  probeDeflateSupport,
  type DecodedInbound,
} from "./transport/frameCodec";
import { isUrgentFrameKind, PreJoinQueue, QUEUE_TTL_MS } from "./transport/outboundQueue";

export { QUEUE_TTL_MS };

export type ConnectionPhase = "connecting" | "live" | "reconnecting" | "offline" | "replaced";

export interface ConnectionStatus {
  phase: ConnectionPhase;
  attempt: number;
}

export function connectionStatusLabel(status: ConnectionStatus): string {
  switch (status.phase) {
    case "connecting":
      return CONNECTION_STATUS_LABELS.connecting;
    case "live":
      return CONNECTION_STATUS_LABELS.live;
    case "reconnecting":
      return CONNECTION_STATUS_LABELS.reconnecting(status.attempt);
    case "offline":
      return CONNECTION_STATUS_LABELS.offline;
    case "replaced":
      return CONNECTION_STATUS_LABELS.replaced;
  }
}

export function connectionPausedLabel(status: ConnectionStatus): string | null {
  switch (status.phase) {
    case "live":
      return null;
    case "connecting":
      return CONNECTION_PAUSED_LABELS.connecting;
    case "reconnecting":
      return CONNECTION_PAUSED_LABELS.reconnecting(status.attempt);
    case "offline":
      return CONNECTION_PAUSED_LABELS.offline;
    case "replaced":
      return CONNECTION_PAUSED_LABELS.replaced;
  }
}

export interface WireCallbacks {
  onFrame(f: ServerFrame): void;
  onClose(kind: "normal" | "error" | "auth"): void;
  onStatus?(status: ConnectionStatus): void;
}

const MAX_BACKOFF_MS = 30_000;
const WELCOME_TIMEOUT_MS = 10_000;
const WARN_THROTTLE_MS = 10_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const HEARTBEAT_STALL_MS = 12_000;
const HEARTBEAT_HIDDEN_STALL_MS = 45_000;

export class Connection {
  private ws: WebSocket | null = null;
  private closed = false;
  private backoff = 1_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private joined = false;
  private serverSupportsDeflate = false;
  private readonly deflateSupport = probeDeflateSupport();
  private welcomeTimer: ReturnType<typeof setTimeout> | null = null;
  private hbTimer: ReturnType<typeof setInterval> | null = null;
  private lastInboundAt = 0;
  private lastHbSentAt = 0;
  private drainingDelayRange: { minMs: number; maxMs: number } | null = null;
  private warnAt = new Map<string, number>();
  private decodeQueue: Promise<void> | null = null;
  private sendChain: Promise<void> | null = null;
  private readonly preJoinQueue = new PreJoinQueue();
  private readonly moveThrottle = new MoveThrottle();
  private phase: ConnectionPhase = "connecting";
  private attempt = 0;
  private networkBound = false;
  private cb: WireCallbacks;
  state: ClientState;

  constructor(state: ClientState, cb: WireCallbacks) {
    this.state = state;
    this.cb = cb;
  }

  get status(): ConnectionStatus {
    return { phase: this.phase, attempt: this.attempt };
  }

  isLive(): boolean {
    return this.phase === "live";
  }

  hasQueuedFrame(kind: string): boolean {
    return this.preJoinQueue.hasKind(kind);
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

  private startHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();
    this.lastInboundAt = Date.now();
    this.lastHbSentAt = 0;
    this.hbTimer = setInterval(
      () => {
        if (this.closed || this.ws !== ws || !this.joined || ws.readyState !== WebSocket.OPEN) {
          return;
        }
        const now = Date.now();
        const hidden = typeof document !== "undefined" && document.hidden === true;
        const stallMs = hidden ? HEARTBEAT_HIDDEN_STALL_MS : HEARTBEAT_STALL_MS;
        if (this.lastHbSentAt > this.lastInboundAt && now - this.lastHbSentAt >= stallMs) {
          this.warnTransport("hb-stall", "heartbeat timed out; recycling stalled socket");
          try {
            ws.close();
          } catch {
            // already closed
          }
          return;
        }
        if (now - this.lastInboundAt >= HEARTBEAT_INTERVAL_MS - 500) {
          this.lastHbSentAt = now;
          this.safeSend(ws, buildClientFrame("hb", { ts: now, pong: false }));
        }
      },
      Math.min(HEARTBEAT_INTERVAL_MS, 5_000)
    );
  }

  private stopHeartbeat(): void {
    if (this.hbTimer) {
      clearInterval(this.hbTimer);
      this.hbTimer = null;
    }
    this.lastHbSentAt = 0;
  }

  connect(): void {
    this.closed = false;
    this.joined = false;
    this.drainingDelayRange = null;
    this.preJoinQueue.clear();
    this.warnAt.clear();
    this.clearWelcomeTimer();
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.bindNetworkEvents();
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
    this.drainingDelayRange = null;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.joined = false;
      this.moveThrottle.reset();
      const capabilities = [POSE_BATCH_CAPABILITY, POSE_BIN_CAPABILITY, ROSTER_SNAPSHOT_CAPABILITY];
      if (this.deflateSupport.decompress) capabilities.push(WS_DEFLATE_CAPABILITY);
      const sent = this.safeSend(
        ws,
        buildClientFrame("join", {
          x: this.state.meX,
          y: this.state.meY,
          dir: "right",
          capabilities,
          ...(this.state.mapRev ? { resume: { mapRev: this.state.mapRev } } : {}),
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
      this.lastInboundAt = Date.now();
      const data: unknown = ev.data;
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        const bytes =
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (isBinaryPoseFrame(bytes)) {
          // Decode synchronously on the idle hot path; chain behind an in-flight
          // deflate frame so `pose-bin` never overtakes a compressed `presence`.
          const run = () => {
            if (this.ws !== ws) return;
            this.handleDecoded(ws, decodePoseBinary(bytes));
          };
          if (this.decodeQueue) this.enqueueDecode(ws, run);
          else run();
          return;
        }
        if (isBinaryDeflateFrame(bytes)) {
          const payload = bytes.subarray(1);
          this.enqueueDecode(ws, async () => {
            const decoded = await decodeDeflatePayload(payload);
            if (this.ws !== ws) return;
            this.handleDecoded(ws, decoded);
          });
          return;
        }
        return;
      }
      const text = String(data);
      if (this.decodeQueue) {
        this.enqueueDecode(ws, () => {
          if (this.ws !== ws) return;
          this.handleDecoded(ws, parseInboundText(text));
        });
        return;
      }
      this.handleDecoded(ws, parseInboundText(text));
    };
    ws.onclose = (ev?: CloseEvent) => {
      if (this.ws !== ws) return;
      this.clearWelcomeTimer();
      this.stopHeartbeat();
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
        this.preJoinQueue.clear();
        this.updateStatus("replaced", 0);
        this.cb.onClose("normal");
        return;
      }
      if (!this.closed) {
        const code = typeof ev?.code === "number" ? ev.code : 1006;
        if (code === WS_CLOSE_RESTART && !this.drainingDelayRange) {
          this.drainingDelayRange = { minMs: 500, maxMs: 5_000 };
        }
        this.warnTransport(`close:${code}`, `WebSocket closed unexpectedly (code ${code})`);
        this.scheduleReconnect();
      }
      this.cb.onClose(this.closed ? "normal" : "error");
    };
    ws.onerror = () => {
      this.warnTransport("ws-error", "WebSocket transport error");
    };
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const nextAttempt = this.attempt + 1;
    if (this.browserOffline()) {
      this.updateStatus("offline", nextAttempt);
      return;
    }
    this.updateStatus("reconnecting", nextAttempt);
    let delay: number;
    if (this.drainingDelayRange) {
      const { minMs, maxMs } = this.drainingDelayRange;
      this.drainingDelayRange = null;
      const span = Math.max(0, maxMs - minMs);
      delay = minMs + Math.random() * span;
    } else {
      const jitter = Math.random() * 0.3 + 0.85;
      delay = Math.min(this.backoff * jitter, MAX_BACKOFF_MS);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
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

  private deliverFrame(f: ServerFrame): void {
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

  private flushQueued(): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.joined) return;
    const ordered = this.preJoinQueue.drainOrdered(Date.now());
    for (let i = 0; i < ordered.length; i++) {
      if (!this.safeSend(ws, ordered[i]!.text)) {
        this.preJoinQueue.restoreFront(ordered.slice(i));
        break;
      }
    }
  }

  private handleDecoded(ws: WebSocket, decoded: DecodedInbound): void {
    if (decoded.kind === "ignore") return;
    if (decoded.kind === "error") {
      this.warnDecode(decoded.reason);
      return;
    }
    const f = decoded.frame;
    if (f.t === "hb") {
      if (!f.pong && this.ws === ws && ws.readyState === WebSocket.OPEN) {
        this.safeSend(ws, buildClientFrame("hb", { ts: f.ts, pong: true }));
      }
      return;
    }
    if (f.t === "draining") {
      const minMs = Math.max(100, Math.min(30_000, f.reconnectMinMs || 500));
      const maxMs = Math.max(minMs, Math.min(60_000, f.reconnectMaxMs || 5_000));
      this.drainingDelayRange = { minMs, maxMs };
      this.deliverFrame(f);
      return;
    }
    let welcomed = false;
    if (f.t === "welcome" && this.ws === ws) {
      this.clearWelcomeTimer();
      this.joined = true;
      this.backoff = 1_000;
      this.serverSupportsDeflate =
        Array.isArray(f.capabilities) && f.capabilities.includes(WS_DEFLATE_CAPABILITY);
      this.startHeartbeat(ws);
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

  private sendClient<K extends ClientFrameKind>(kind: K, payload: ClientPayloadMap[K]): void {
    this.sendRaw(buildClientFrame(kind, payload), kind);
  }

  send(f: object): void {
    const t = (f as { t?: unknown }).t;
    this.sendRaw(JSON.stringify(f), typeof t === "string" ? t : "");
  }

  private sendRaw(text: string, kind: string): void {
    if (this.closed || this.phase === "replaced") return;
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN && this.joined) {
      // Urgent frames (move, hb, WebRTC signaling, media-state) bypass the
      // async deflate sendChain so large compressed payloads never stall them.
      if (isUrgentFrameKind(kind)) {
        this.safeSend(ws, text);
        return;
      }
      const shouldCompress =
        this.serverSupportsDeflate &&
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
      this.preJoinQueue.push(text, kind, Date.now());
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
    if (!this.joined) return;
    const clamped = this.moveThrottle.sample(x, y, Date.now(), force);
    if (!clamped) return;
    this.sendClient("move", {
      x: clamped.x,
      y: clamped.y,
      dir,
      run,
      ...(seat !== undefined ? { seat } : {}),
    });
  }

  /** Explicit auto-travel fallback relocation; bypasses throttle clamping while
   * still passing through the server's destination/bounds/gates checks. */
  sendWarp(x: number, y: number, dir: "right" | "left"): void {
    if (!this.joined) return;
    const rounded = this.moveThrottle.sample(x, y, Date.now(), true);
    if (!rounded) return;
    this.sendClient("move", {
      x: rounded.x,
      y: rounded.y,
      dir,
      run: false,
      warp: true,
    });
  }

  sendChat(
    kind: "everyone" | "nearby" | "region",
    text: string,
    id = "",
    attachment = "",
    replyTo = ""
  ): void {
    this.sendClient("chat", {
      kind,
      text,
      ...(id ? { id } : {}),
      ...(attachment ? { attachment } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
    });
  }

  sendChatEdit(id: string, text: string): void {
    this.sendClient("chat-edit", { id, text });
  }

  sendChatDelete(id: string): void {
    this.sendClient("chat-delete", { id });
  }

  sendStage(action: "raise" | "cancel" | "yield"): void {
    this.sendClient("stage", { action });
  }

  sendShareRequest(action: "request" | "cancel" | "approve" | "deny", target = ""): void {
    this.sendClient("share-request", { action, target });
  }

  sendReaction(target: string, emoji: string, add: boolean): void {
    this.sendClient("reaction", { target, emoji, add });
  }

  sendChatSearch(
    channel: "everyone" | "region",
    query: string,
    options: { room?: string; limit?: number; threadKey?: string } = {}
  ): void {
    this.sendClient("chat-search", {
      channel,
      room: options.room ?? "",
      query,
      limit: options.limit ?? 0,
      ...(options.threadKey ? { thread_key: options.threadKey } : {}),
    });
  }

  sendWhisper(
    target: string,
    text: string,
    id = "",
    opts: { replyTo?: string; attachment?: string } = {}
  ): void {
    this.sendClient("whisper", {
      target,
      text,
      ...(id ? { id } : {}),
      ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
      ...(opts.attachment ? { attachment: opts.attachment } : {}),
    });
  }

  sendWhisperGroup(
    targets: string[],
    text: string,
    id = "",
    groupId = "",
    opts: { replyTo?: string; attachment?: string } = {}
  ): void {
    this.sendClient("whisper", {
      target: "",
      targets,
      group_id: groupId,
      text,
      ...(id ? { id } : {}),
      ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
      ...(opts.attachment ? { attachment: opts.attachment } : {}),
    });
  }

  sendDmThreadsRequest(): void {
    this.sendClient("dm-threads", {});
  }

  sendDmHistoryRequest(
    threadKey: string,
    options: { beforeTs?: number; beforeSeq?: number; limit?: number } = {}
  ): void {
    this.sendClient("dm-history", {
      thread_key: threadKey,
      before_ts: options.beforeTs ?? 0,
      before_seq: options.beforeSeq ?? 0,
      limit: options.limit ?? 0,
    });
  }

  sendTyping(scope: "region" | "nearby" | "dm", typing: boolean, threadKey = ""): void {
    this.sendClient("typing", {
      scope,
      ...(threadKey ? { thread_key: threadKey } : {}),
      typing,
    });
  }

  sendHistoryRequest(
    channel: "everyone" | "region",
    options: { room?: string; beforeTs?: number; beforeSeq?: number; limit?: number } = {}
  ): void {
    this.sendClient("history", {
      channel,
      room: options.room ?? "",
      before_ts: options.beforeTs ?? 0,
      before_seq: options.beforeSeq ?? 0,
      limit: options.limit ?? 0,
    });
  }

  sendPoke(target: string): void {
    this.sendClient("poke", { target });
  }

  sendClaim(region: string): void {
    this.sendClient("claim", { region });
  }

  sendRelease(region: string): void {
    this.sendClient("release", { region });
  }

  sendPodLock(region: string, locked: boolean): void {
    this.sendClient("pod-lock", { region, locked });
  }

  sendKnock(region: string): void {
    this.sendClient("knock", { region });
  }

  sendPodGuest(region: string, target: string, admitted: boolean): void {
    this.sendClient("pod-guest", { region, target, admitted });
  }

  sendPodDecorSet(region: string, expectedRev: number, decor: PodDecorDoc): void {
    this.sendClient("pod-decor-set", { region, expectedRev, decor });
  }

  sendPodDecorReset(region: string, expectedRev?: number): void {
    this.sendClient("pod-decor-reset", {
      region,
      ...(expectedRev !== undefined ? { expectedRev } : {}),
    });
  }

  sendKick(target: string): void {
    this.sendClient("kick", { target });
  }

  sendBan(target: string): void {
    this.sendClient("ban", { target });
  }

  sendUnban(username: string): void {
    this.sendClient("unban", { target: username });
  }

  sendBansRequest(): void {
    this.sendClient("bans", {});
  }

  sendRoleAction(action: "grant" | "revoke", target: string): void {
    this.sendClient("role", { action, target });
  }

  sendModAction(
    action:
      | "mute"
      | "unmute"
      | "timeout"
      | "untimeout"
      | "end_share"
      | "room_timeout"
      | "room_clear",
    target: string,
    opts: { durationS?: number; region?: string } = {}
  ): void {
    this.sendClient("mod-action", {
      action,
      target,
      duration_s: opts.durationS ?? 0,
      region: opts.region ?? "",
    });
  }

  sendRelay(
    kind: "offer" | "answer" | "ice",
    target: string,
    sdp: string,
    candidate: string
  ): void {
    this.sendClient(kind, { target, sdp, candidate });
  }

  sendMediaState(mic: boolean, share: boolean): void {
    this.sendClient("media-state", { mic, share });
  }

  sendStatus(status: PresenceStatus, text: string): void {
    this.sendClient("status", { status, text });
  }

  sendAvatar(style: string, hue: string): void {
    this.sendClient("avatar", { style, hue });
  }

  close(): void {
    this.closed = true;
    this.joined = false;
    this.serverSupportsDeflate = false;
    this.decodeQueue = null;
    this.sendChain = null;
    this.drainingDelayRange = null;
    this.preJoinQueue.clear();
    this.clearWelcomeTimer();
    this.stopHeartbeat();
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
