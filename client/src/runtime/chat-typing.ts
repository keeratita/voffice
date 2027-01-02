// Framework-free ephemeral typing indicator tracker with injectable clock/timers.

export const TYPING_THROTTLE_MS = 3_000;
export const TYPING_TTL_MS = 4_000;
export const TYPING_SWEEP_MS = 1_000;

interface TypingEntry {
  name: string;
  scope: string;
  threadKey: string;
  expiresAt: number;
}

export interface TypingClock {
  now(): number;
  setTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimer(timer: ReturnType<typeof setTimeout>): void;
}

const DEFAULT_CLOCK: TypingClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (timer) => clearTimeout(timer),
};

export class TypingTracker {
  private readonly entries = new Map<string, TypingEntry>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSentAt = 0;

  constructor(
    private readonly onChange: () => void,
    private readonly clock: TypingClock = DEFAULT_CLOCK
  ) {}

  record(from: string, name: string, scope: string, threadKey: string, typing: boolean): void {
    if (!typing) {
      if (!this.entries.delete(from)) return;
    } else {
      this.entries.set(from, {
        name,
        scope,
        threadKey,
        expiresAt: this.clock.now() + TYPING_TTL_MS,
      });
    }
    this.onChange();
    this.scheduleSweep();
  }

  activeNamesFor(tab: string, activeThread: string): string[] {
    const now = this.clock.now();
    const names: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.expiresAt <= now) continue;
      if (tab === "region" && entry.scope === "region") names.push(entry.name);
      else if (tab === "nearby" && entry.scope === "nearby") names.push(entry.name);
      else if (tab === "whisper" && entry.scope === "dm" && entry.threadKey === activeThread) {
        names.push(entry.name);
      }
    }
    return names;
  }

  canSend(typing: boolean): boolean {
    if (!typing) return true;
    return this.clock.now() - this.lastSentAt >= TYPING_THROTTLE_MS;
  }

  markSent(): void {
    this.lastSentAt = this.clock.now();
  }

  reset(): void {
    this.entries.clear();
    if (this.timer !== null) {
      this.clock.clearTimer(this.timer);
      this.timer = null;
    }
  }

  private scheduleSweep(): void {
    if (this.timer !== null || this.entries.size === 0) return;
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      const now = this.clock.now();
      for (const [key, entry] of this.entries) {
        if (entry.expiresAt <= now) this.entries.delete(key);
      }
      this.onChange();
      if (this.entries.size > 0) this.scheduleSweep();
    }, TYPING_SWEEP_MS);
  }
}
