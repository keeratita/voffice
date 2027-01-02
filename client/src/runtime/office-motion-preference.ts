// OS reduced-motion preference cached for the scene update loop. A single
// MediaQueryList listener keeps change events current without querying
// window.matchMedia on every 60 Hz frame, and all listeners are released on
// teardown.

export type ReducedMotionMatcher = (query: string) => MediaQueryList | null;

function defaultMatcher(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(query);
}

export class MotionPreference {
  private value = false;
  private mql: MediaQueryList | null = null;
  private listener: ((event: MediaQueryListEvent) => void) | null = null;

  constructor(private readonly match: ReducedMotionMatcher = defaultMatcher) {}

  get reduced(): boolean {
    return this.value;
  }

  /** Subscribe to OS preference changes; clears any previous subscription. */
  init(): void {
    this.clear();
    this.value = false;
    let mql: MediaQueryList | null;
    try {
      mql = this.match("(prefers-reduced-motion: reduce)");
    } catch {
      return;
    }
    if (!mql) return;
    this.value = mql.matches;
    if (typeof mql.addEventListener !== "function") return;
    const listener = (event: MediaQueryListEvent) => {
      this.value = event.matches;
    };
    try {
      mql.addEventListener("change", listener);
      this.listener = listener;
      this.mql = mql;
    } catch {
      this.value = mql.matches;
    }
  }

  clear(): void {
    if (this.mql && this.listener) {
      try {
        this.mql.removeEventListener("change", this.listener);
      } catch {
        // detached/unsupported MediaQueryList — nothing to clean
      }
    }
    this.mql = null;
    this.listener = null;
  }
}
