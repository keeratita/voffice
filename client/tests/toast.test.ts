// Angular-owned toast queue lifecycle: order, stamp colour fallback, 2700ms
// hold, 320ms exit fade removal and timer cleanup on session reset.

import { describe, expect, test, vi } from "vitest";
import { PALETTE } from "../src/colors";
import { ToastBridge } from "../src/app/toast-bridge";

describe("toast queue bridge lifecycle", () => {
  test("holds a toast, marks it out and removes it with exit timing", () => {
    vi.useFakeTimers();
    const queue = new ToastBridge();
    queue.show("First notice", "#E2673F");
    expect(queue.toasts()).toEqual([
      { id: 1, text: "First notice", color: "#E2673F", out: false },
    ]);

    vi.advanceTimersByTime(1000);
    queue.show("Second notice");
    expect(queue.toasts().length).toBe(2);
    expect(queue.toasts()[1]?.color).toBe(PALETTE.brass);

    vi.advanceTimersByTime(1699);
    expect(queue.toasts().map((t) => t.out)).toEqual([false, false]);
    vi.advanceTimersByTime(1);
    expect(queue.toasts().map((t) => t.out)).toEqual([true, false]);

    vi.advanceTimersByTime(319);
    expect(queue.toasts().map((t) => t.text)).toEqual(["First notice", "Second notice"]);
    vi.advanceTimersByTime(1);
    expect(queue.toasts().map((t) => t.text)).toEqual(["Second notice"]);

    // Second toast holds 2700ms from t=1000 (due t=3700), then exits 320ms.
    vi.advanceTimersByTime(679); // t=3699
    expect(queue.toasts()[0]?.out).toBe(false);
    vi.advanceTimersByTime(1); // t=3700
    expect(queue.toasts()[0]?.out).toBe(true);
    vi.advanceTimersByTime(319); // t=4019
    expect(queue.toasts().map((t) => t.text)).toEqual(["Second notice"]);
    vi.advanceTimersByTime(1); // t=4020
    expect(queue.toasts()).toEqual([]);
    vi.useRealTimers();
  });

  test("showIfAbsent keeps one copy while a notice is active or exiting", () => {
    vi.useFakeTimers();
    const queue = new ToastBridge();
    expect(queue.showIfAbsent("move rejected")).toBe(true);
    expect(queue.showIfAbsent("move rejected")).toBe(false);
    expect(queue.toasts().map((t) => t.text)).toEqual(["move rejected"]);

    // While the first toast fades out, a burst must not stack a second copy.
    vi.advanceTimersByTime(2700);
    expect(queue.toasts()[0]?.out).toBe(true);
    expect(queue.showIfAbsent("move rejected")).toBe(false);
    expect(queue.toasts()).toHaveLength(1);

    // Once it leaves, the next notice may appear again.
    vi.advanceTimersByTime(320);
    expect(queue.toasts()).toEqual([]);
    expect(queue.showIfAbsent("move rejected")).toBe(true);
    expect(queue.toasts()).toHaveLength(1);
    queue.resetSession();
    vi.useRealTimers();
  });

  test("resetSession clears queued toasts and timers without late mutation", () => {
    vi.useFakeTimers();
    const queue = new ToastBridge();
    queue.setOfficeVisible(true);
    queue.show("Keep me?", "#C9973E");
    queue.resetSession();
    expect(queue.toasts()).toEqual([]);
    expect(queue.officeVisible()).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(queue.toasts()).toEqual([]);
    vi.useRealTimers();
  });
});
