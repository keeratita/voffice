// Speaking indicator model: threshold + short hold so normal syllable gaps
// don't flicker the avatar/roster "Speaking" marker. Pure and time-injected
// for deterministic tests.

export const SPEAKING_THRESHOLD = 0.08;
export const SPEAKING_HOLD_MS = 400;

export interface SpeakingUpdate {
  speaking: ReadonlySet<string>;
  changed: boolean;
}

export class SpeakingTracker {
  private lastLoudAt = new Map<string, number>();
  private current = new Set<string>();

  /** `levels` is the current 0..1 voice-scope level map keyed by participant id. */
  update(levels: ReadonlyMap<string, number>, now: number): SpeakingUpdate {
    if (levels.size === 0 && this.lastLoudAt.size === 0) {
      return { speaking: this.current, changed: false };
    }
    for (const [id, level] of levels) {
      if (Number.isFinite(level) && level >= SPEAKING_THRESHOLD) {
        this.lastLoudAt.set(id, now);
      }
    }
    const next = new Set<string>();
    for (const [id, at] of [...this.lastLoudAt]) {
      if (!levels.has(id)) {
        this.lastLoudAt.delete(id);
        continue;
      }
      if (now >= at && now - at <= SPEAKING_HOLD_MS) {
        next.add(id);
      } else {
        this.lastLoudAt.delete(id);
      }
    }
    const changed =
      next.size !== this.current.size || [...next].some((id) => !this.current.has(id));
    this.current = next;
    return { speaking: next, changed };
  }

  speakingIds(): ReadonlySet<string> {
    return this.current;
  }

  reset(): void {
    this.lastLoudAt.clear();
    this.current = new Set();
  }
}
