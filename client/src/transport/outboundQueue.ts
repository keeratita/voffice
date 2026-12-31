// Outbound WebSocket queue and lane classifier: keeps urgent gameplay and
// signaling frames (`move`, `hb`, `offer`/`answer`/`ice`, `media-state`, `join`)
// off the async raw-deflate promise chain so large compressed payloads never
// introduce head-of-line blocking.

export const QUEUE_TTL_MS = 5_000;
export const MAX_QUEUED_FRAMES = 200;

export interface QueuedFrame {
  text: string;
  kind: string;
  queuedAt: number;
}

export function isIdempotentStateKind(kind: string): boolean {
  return kind === "avatar" || kind === "status";
}

/** Urgent frames independent of chat/SDP ordering bypass async deflate queuing. */
export function isUrgentFrameKind(kind: string): boolean {
  return kind === "join" || kind === "move" || kind === "hb";
}

export class PreJoinQueue {
  private items: QueuedFrame[] = [];

  clear(): void {
    this.items = [];
  }

  hasKind(kind: string): boolean {
    return this.items.some((queued) => queued.kind === kind);
  }

  push(text: string, kind: string, now = Date.now()): void {
    const idempotentState = isIdempotentStateKind(kind);
    if (idempotentState) {
      this.items = this.items.filter((queued) => queued.kind !== kind);
      if (this.items.length >= MAX_QUEUED_FRAMES) {
        const evict = this.items.findIndex((queued) => !isIdempotentStateKind(queued.kind));
        if (evict >= 0) this.items.splice(evict, 1);
      }
    }
    if (this.items.length < MAX_QUEUED_FRAMES) {
      this.items.push({ text, kind, queuedAt: now });
    }
  }

  drainOrdered(now = Date.now()): QueuedFrame[] {
    const pending = this.items.splice(0);
    const ordered = [
      ...pending.filter((queued) => isIdempotentStateKind(queued.kind)),
      ...pending.filter((queued) => !isIdempotentStateKind(queued.kind)),
    ];
    return ordered.filter(
      (queued) => isIdempotentStateKind(queued.kind) || now - queued.queuedAt < QUEUE_TTL_MS
    );
  }

  restoreFront(items: QueuedFrame[]): void {
    this.items.unshift(...items);
  }
}
