import { describe, expect, it } from "vitest";
import { MotionPreference } from "./office-motion-preference";

function fakeQuery(matches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  let removed = 0;
  const mql = {
    matches,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (listeners.delete(listener)) removed++;
    },
  } as unknown as MediaQueryList;
  return {
    mql,
    listeners,
    removed: () => removed,
    emit(matchesNow: boolean) {
      for (const listener of listeners) {
        listener({ matches: matchesNow } as MediaQueryListEvent);
      }
    },
  };
}

describe("MotionPreference", () => {
  it("reads the initial preference and tracks change events until clear", () => {
    const query = fakeQuery(true);
    const preference = new MotionPreference(() => query.mql);
    expect(preference.reduced).toBe(false);

    preference.init();
    expect(preference.reduced).toBe(true);
    expect(query.listeners.size).toBe(1);

    query.emit(false);
    expect(preference.reduced).toBe(false);

    preference.clear();
    expect(query.removed()).toBe(1);
    expect(query.listeners.size).toBe(0);
  });

  it("replaces a previous subscription on re-init and degrades when matchMedia fails", () => {
    const first = fakeQuery(false);
    let current = first;
    const preference = new MotionPreference(() => current.mql);
    preference.init();
    const second = fakeQuery(true);
    current = second;
    preference.init();
    expect(first.listeners.size).toBe(0);
    expect(preference.reduced).toBe(true);

    const failing = new MotionPreference(() => {
      throw new Error("denied");
    });
    failing.init();
    expect(failing.reduced).toBe(false);
    expect(() => failing.clear()).not.toThrow();
  });
});
