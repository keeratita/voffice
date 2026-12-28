import { ApplicationRef } from "@angular/core";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOKING_BRIDGE, BookingBridge } from "../booking-bridge";
import { SELF_CARD_BRIDGE, SelfCardBridge } from "../self-card-bridge";
import { bookingTimes, BookingComponent, defaultBookingStart } from "./booking.component";

describe("BookingComponent (scheduled desk booking)", () => {
  let fixture: ComponentFixture<BookingComponent>;
  let booking: BookingBridge;
  let self: SelfCardBridge;
  let calls: Array<{ url: string; method: string; body?: unknown }>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let bookings: Array<Record<string, unknown>>;
  let postStatus: number;
  let postBody: Record<string, unknown>;
  let deleteStatus: number;
  let holdUrl: string | null;
  let holdMethod: string;
  let holdGate: Promise<void> | null;
  let releaseHold: (() => void) | null;
  let heldSignal: AbortSignal | undefined;

  function holdNext(url: string, method = "GET"): void {
    holdUrl = url;
    holdMethod = method;
    holdGate = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    heldSignal = undefined;
  }

  async function settle(): Promise<void> {
    TestBed.inject(ApplicationRef).tick();
    await fixture.whenStable();
  }

  async function waitUntil(check: () => boolean, timeout = 1000): Promise<void> {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > timeout) throw new Error("waitUntil timed out");
      await new Promise((resolve) => setTimeout(resolve, 5));
      await settle();
    }
  }

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function q(selector: string): HTMLElement {
    const el = root().querySelector(selector) as HTMLElement | null;
    if (!el) throw new Error(`missing ${selector}`);
    return el;
  }

  beforeEach(async () => {
    booking = new BookingBridge();
    self = new SelfCardBridge();
    self.setOfficeVisible(true);
    self.setProfile("Mia", "hsl(30,55%,45%)", false);
    self.setUsername("mia");
    calls = [];
    const nowSec = Math.floor(Date.now() / 1000);
    bookings = [
      {
        id: "b_own",
        targetKind: "desk",
        targetId: "pod1_desk",
        username: "mia",
        ownerName: "Mia",
        startTs: nowSec - 60,
        endTs: nowSec + 3_600,
        status: "confirmed",
        active: true,
      },
      {
        id: "b_other",
        targetKind: "desk",
        targetId: "pod2_desk",
        username: "lee",
        ownerName: "Lee",
        startTs: nowSec + 7_200,
        endTs: nowSec + 10_800,
        status: "confirmed",
        active: true,
      },
    ];
    postStatus = 200;
    postBody = {
      ok: true,
      booking: {
        id: "b_new",
        targetKind: "desk",
        targetId: "pod1_desk",
        username: "mia",
        ownerName: "Mia",
        startTs: 1_800_100_000,
        endTs: 1_800_103_600,
        status: "confirmed",
        active: false,
      },
    };
    deleteStatus = 200;
    holdUrl = null;
    holdMethod = "GET";
    holdGate = null;
    releaseHold = null;
    heldSignal = undefined;
    fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (holdUrl === url && holdMethod === method) {
        heldSignal = init?.signal ?? undefined;
        const gate = holdGate!;
        const signal = init?.signal;
        await new Promise<void>((resolve, reject) => {
          const abort = () => reject(new DOMException("Aborted", "AbortError"));
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener("abort", abort, { once: true });
          gate.then(resolve, reject);
        });
      }
      if (url === "/maps/layout-fixtures.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            props: [
              { id: "pod1_desk", object: "desk", zone: "pod1" },
              { id: "pod2_desk", object: "desk", zone: "pod2" },
              { id: "booth1_chair", object: "chair", zone: "booth1" },
            ],
          }),
        } as unknown as Response;
      }
      if (url === "/bookings" && method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ bookings }),
        } as unknown as Response;
      }
      if (url === "/bookings" && method === "POST") {
        if (postStatus === 200) {
          const created = postBody.booking as Record<string, unknown>;
          bookings = [...bookings, created];
        }
        return {
          ok: postStatus === 200,
          status: postStatus,
          json: async () => postBody,
        } as unknown as Response;
      }
      if (url.startsWith("/bookings/") && method === "DELETE") {
        return {
          ok: deleteStatus === 200,
          status: deleteStatus,
          json: async () =>
            deleteStatus === 200
              ? { ok: true }
              : { error: "not_found", message: "already cancelled" },
        } as unknown as Response;
      }
      throw new Error(`unexpected fetch ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    await TestBed.configureTestingModule({
      imports: [BookingComponent],
      providers: [
        { provide: BOOKING_BRIDGE, useValue: booking },
        { provide: SELF_CARD_BRIDGE, useValue: self },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BookingComponent);
    await settle();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fixturedestroy();
    TestBed.resetTestingModule();
  });

  function fixturedestroy(): void {
    try {
      fixture.destroy();
    } catch {
      // already destroyed
    }
  }

  it("is hidden until opened and loads desks + active/upcoming bookings with own/admin controls", async () => {
    expect(root().querySelector("#bookingModal")?.classList.contains("is-hidden")).toBe(true);
    booking.requestOpen("pod2_desk");
    await waitUntil(() => !!root().querySelector("#bookingDesk option"));
    expect(root().querySelector("#bookingModal")?.classList.contains("is-hidden")).toBe(false);
    const deskSelect = q("#bookingDesk") as HTMLSelectElement;
    expect([...deskSelect.options].map((o) => o.value)).toEqual(["pod1_desk", "pod2_desk"]);
    expect([...deskSelect.options].map((o) => o.textContent?.trim())).toEqual([
      "Pod 1 desk",
      "Pod 2 desk",
    ]);
    // Prefilled desk from context wins over first option.
    expect(deskSelect.value).toBe("pod2_desk");
    expect(defaultBookingStart().slice(0, 2)).toMatch(/^\d{2}$/);

    await waitUntil(() => root().querySelectorAll(".booking-row").length === 2);
    const rows = [...root().querySelectorAll<HTMLElement>(".booking-row")];
    expect(rows[0]!.dataset["bookingId"]).toBe("b_own");
    expect(rows[0]!.dataset["status"]).toBe("now");
    expect(rows[0]!.classList.contains("is-own")).toBe(true);
    expect(rows[0]!.textContent).toContain("Pod 1 desk");
    expect(rows[0]!.textContent).toContain("now");
    expect(rows[0]!.querySelector(".booking-cancel")).toBeTruthy();
    expect(rows[0]!.querySelector("a.ics")?.getAttribute("href")).toBe("/bookings/b_own.ics");
    expect(rows[0]!.querySelector("a.ics")?.getAttribute("aria-label")).toContain("slot at ");
    expect(rows[0]!.querySelector(".booking-cancel")?.getAttribute("aria-label")).toContain(
      "booking at "
    );
    expect(rows[1]!.classList.contains("is-own")).toBe(false);
    expect(rows[1]!.dataset["status"]).toBe("upcoming");
    expect(rows[1]!.textContent).toContain("upcoming");
    expect(rows[1]!.querySelector(".booking-cancel")).toBeNull();
    expect(rows[1]!.textContent).toContain("Lee");
    // Escape pressed on a focused control inside the dialog closes it.
    const closeEscape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    (q("#closeBooking") as HTMLButtonElement).dispatchEvent(closeEscape);
    await settle();
    expect(closeEscape.defaultPrevented).toBe(true);
    expect(booking.open()).toBe(false);
    expect(root().querySelector("#bookingModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("reserves a slot with epoch bounds and surfaces conflict errors", async () => {
    booking.requestOpen();
    await waitUntil(() => root().querySelector("#bookingDesk option") !== null);
    await waitUntil(() => root().querySelectorAll(".booking-row").length === 2);
    (q("#bookingDesk") as HTMLSelectElement).value = "pod2_desk";
    q("#bookingDesk").dispatchEvent(new Event("change"));
    const start = q("#bookingStart") as HTMLInputElement;
    start.value = "2030-05-01T10:00";
    start.dispatchEvent(new Event("change"));
    const duration = q("#bookingDuration") as HTMLSelectElement;
    duration.value = "120";
    duration.dispatchEvent(new Event("change"));
    await settle();
    (q("#bookingSubmit") as HTMLButtonElement).click();
    await waitUntil(() => calls.some((c) => c.url === "/bookings" && c.method === "POST"));
    const post = calls.find((c) => c.url === "/bookings" && c.method === "POST")!;
    expect(post.body).toEqual({
      targetKind: "desk",
      targetId: "pod2_desk",
      startTs: Math.floor(new Date("2030-05-01T10:00").getTime() / 1000),
      endTs: Math.floor(new Date("2030-05-01T10:00").getTime() / 1000) + 7200,
    });
    await waitUntil(() => !!root().querySelector("#bookingStatus"));
    expect(q("#bookingStatus").textContent).toContain("Reserved Pod 2 desk");
    await waitUntil(() => root().querySelectorAll(".booking-row").length === 3);

    // Conflict returns typed copy and keeps the form editable.
    postStatus = 409;
    postBody = {
      error: "booking_conflict",
      message: "That desk or your calendar already has a booking in this slot.",
    };
    (q("#bookingSubmit") as HTMLButtonElement).click();
    await waitUntil(() => !!root().querySelector("#bookingError"));
    expect(q("#bookingError").textContent).toContain("already has a booking in this slot");
  });

  it("cancels an own booking (DELETE) and rejects stale/foreign cancel", async () => {
    booking.requestOpen();
    await waitUntil(() => root().querySelectorAll(".booking-row").length === 2);
    const cancelBtn = root().querySelector(".booking-cancel") as HTMLButtonElement;
    cancelBtn.click();
    await waitUntil(() => calls.some((c) => c.method === "DELETE"));
    const del = calls.find((c) => c.method === "DELETE")!;
    expect(del.url).toBe("/bookings/b_own");
    await waitUntil(
      () =>
        !!root().querySelector("#bookingStatus") &&
        q("#bookingStatus").textContent?.includes("Cancelled")
    );
    expect(q("#bookingStatus").textContent).toContain("Pod 1 desk");
    expect(q("#bookingStatus").textContent).not.toContain("pod1_desk");

    // Keeper sees cancel on foreign bookings too (server enforces rank);
    // a stale/foreign refusal surfaces typed copy.
    self.setProfile("Mia", "hsl(30,55%,45%)", true);
    await settle();
    expect(root().querySelectorAll(".booking-cancel").length).toBe(2);
    deleteStatus = 404;
    const foreignCancel = root().querySelectorAll<HTMLButtonElement>(".booking-cancel")[1]!;
    foreignCancel.click();
    await waitUntil(() => !!root().querySelector("#bookingError"));
    expect(q("#bookingError").textContent).toContain("already cancelled");
  });
  it("traps Tab focus in the modal and restores the opener or dock fallback on close", async () => {
    const trigger = document.createElement("button");
    trigger.id = "bookingOpener";
    const dockTrigger = document.createElement("button");
    dockTrigger.id = "dockStatusBtn";
    document.body.appendChild(trigger);
    document.body.appendChild(dockTrigger);
    try {
      trigger.focus();
      booking.requestOpen();
      await settle();
      await waitUntil(() => root().querySelector("#bookingDesk option") !== null);
      const closeBtn = q("#closeBooking") as HTMLButtonElement;
      expect(document.activeElement).toBe(closeBtn);

      const lastIcs = [...root().querySelectorAll<HTMLAnchorElement>(".booking-row a.ics")].at(-1)!;
      closeBtn.focus();
      const back = new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      closeBtn.dispatchEvent(back);
      expect(back.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(lastIcs);

      lastIcs.focus();
      const forward = new KeyboardEvent("keydown", {
        key: "Tab",
        bubbles: true,
        cancelable: true,
      });
      lastIcs.dispatchEvent(forward);
      expect(forward.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(closeBtn);

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await waitUntil(() => !booking.open() && document.activeElement === trigger);
      expect(document.activeElement).toBe(trigger);

      // If the invoking control disappeared, focus falls back to the dock status trigger.
      trigger.focus();
      booking.requestOpen();
      await settle();
      await waitUntil(() => root().querySelector("#bookingDesk option") !== null);
      trigger.remove();
      (root().querySelector("#bookingModal") as HTMLElement).dispatchEvent(
        new MouseEvent("click", { bubbles: true })
      );
      await waitUntil(() => !booking.open() && document.activeElement === dockTrigger);
      expect(document.activeElement).toBe(dockTrigger);
    } finally {
      trigger.remove();
      dockTrigger.remove();
    }
  });

  it("applies a fresh desk prefill on every reopen", async () => {
    booking.requestOpen("pod1_desk");
    await settle();
    await waitUntil(() => (q("#bookingDesk") as HTMLSelectElement).value === "pod1_desk");
    (q("#closeBooking") as HTMLButtonElement).click();
    await settle();
    expect(booking.open()).toBe(false);

    booking.requestOpen("pod2_desk");
    await settle();
    await waitUntil(() => (q("#bookingDesk") as HTMLSelectElement).value === "pod2_desk");
    (q("#closeBooking") as HTMLButtonElement).click();
    await settle();

    booking.requestOpen("pod1_desk");
    await settle();
    await waitUntil(() => (q("#bookingDesk") as HTMLSelectElement).value === "pod1_desk");
  });

  it("classifies ended bookings from timestamps", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    bookings = [
      {
        id: "b_ended",
        targetKind: "desk",
        targetId: "pod2_desk",
        username: "lee",
        ownerName: "Lee",
        startTs: nowSec - 7_200,
        endTs: nowSec - 3_600,
        status: "confirmed",
        active: false,
      },
    ];
    booking.requestOpen();
    await settle();
    await waitUntil(() => root().querySelectorAll(".booking-row").length === 1);
    const row = root().querySelector(".booking-row") as HTMLElement;
    expect(row.dataset["status"]).toBe("ended");
    expect(row.textContent).toContain("ended");
    expect(row.querySelector(".booking-cancel")).toBeNull();
  });

  it("aborts an in-flight bookings load on close and ignores stale results after reopen", async () => {
    holdNext("/bookings", "GET");
    booking.requestOpen();
    await settle();
    await waitUntil(() => root().querySelector("#bookingDesk option") !== null);
    await waitUntil(() => heldSignal !== undefined);
    const firstSignal = heldSignal!;
    expect(firstSignal.aborted).toBe(false);

    (q("#closeBooking") as HTMLButtonElement).click();
    await settle();
    await waitUntil(() => firstSignal.aborted);
    expect(booking.open()).toBe(false);

    // Fresh reopen serves a new list; the stale held response is aborted.
    holdUrl = null;
    bookings = [
      {
        id: "b_fresh",
        targetKind: "desk",
        targetId: "pod1_desk",
        username: "lee",
        ownerName: "Lee",
        startTs: Math.floor(Date.now() / 1000) + 3_600,
        endTs: Math.floor(Date.now() / 1000) + 7_200,
        status: "confirmed",
        active: true,
      },
    ];
    booking.requestOpen();
    await settle();
    await waitUntil(() => root().querySelectorAll(".booking-row").length === 1);
    releaseHold?.();
    await settle();
    const rows = [...root().querySelectorAll<HTMLElement>(".booking-row")];
    expect(rows.map((r) => r.dataset["bookingId"])).toEqual(["b_fresh"]);
  });

  it("bounds a stalled reservation, aborts it at the timeout and resets busy", async () => {
    booking.requestOpen();
    await settle();
    await waitUntil(() => root().querySelector("#bookingDesk option") !== null);
    holdNext("/bookings", "POST");
    const appRef = TestBed.inject(ApplicationRef);
    vi.useFakeTimers();
    try {
      (q("#bookingSubmit") as HTMLButtonElement).click();
      expect(fixture.componentInstance.busy()).toBe(true);
      const pendingCall = calls.find((c) => c.url === "/bookings" && c.method === "POST");
      expect(pendingCall).toBeTruthy();
      const signal = heldSignal!;
      expect(signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(15_060);
      expect(signal.aborted).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
      appRef.tick();
      expect(fixture.componentInstance.busy()).toBe(false);
      expect(root().querySelector("#bookingSubmit")?.hasAttribute("disabled")).toBe(false);
      expect(q("#bookingError").textContent).toContain("didn't answer in time");
    } finally {
      vi.useRealTimers();
      releaseHold?.();
    }
  });

  it("rounds start defaults strictly up past quarter boundaries and validates time inputs", () => {
    expect(defaultBookingStart(new Date(2026, 4, 1, 10, 14, 59))).toBe("2026-05-01T10:15");
    expect(defaultBookingStart(new Date(2026, 4, 1, 10, 15, 0))).toBe("2026-05-01T10:30");
    expect(defaultBookingStart(new Date(2026, 4, 1, 23, 59, 0))).toBe("2026-05-02T00:00");
    expect(bookingTimes("", 60)).toBeNull();
    expect(bookingTimes("not-a-date", 60)).toBeNull();
    const startTs = Math.floor(new Date("2026-05-01T10:00").getTime() / 1000);
    expect(bookingTimes("2026-05-01T10:00", 120)).toEqual({
      startTs,
      endTs: startTs + 7200,
    });
  });
});
