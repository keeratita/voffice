import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from "@angular/core";
import { BOOKING_BRIDGE } from "../booking-bridge";
import {
  fetchWithTimeout,
  isAbortError,
  NETWORK_ERROR_COPY,
  readJsonResponse,
} from "../http-resource";
import { installModalKeyboardFallback, trapModalTabKey } from "../modal-focus";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";

export interface BookingView {
  id: string;
  targetKind: string;
  targetId: string;
  username: string;
  ownerName: string;
  startTs: number;
  endTs: number;
  status: string;
  active: boolean;
}

interface DeskChoice {
  id: string;
  label: string;
}

interface BookingListResponse {
  bookings?: BookingView[];
  error?: string;
  message?: string;
}

interface CreateBookingResponse {
  ok?: boolean;
  booking?: BookingView;
  error?: string;
  message?: string;
}

interface FixturesPayload {
  props?: Array<{ id?: string; object?: string; zone?: string }>;
}

const DURATIONS = [
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "8 hours" },
] as const;

function logBookingFailure(operation: string, err: unknown): void {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.warn(`[booking] ${operation} failed`, { error: detail });
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local datetime-local input value rounded up to the next quarter hour. */
export function defaultBookingStart(now: Date = new Date()): string {
  const rounded = new Date(now.getTime());
  rounded.setSeconds(0, 0);
  const mins = rounded.getMinutes();
  const nextQuarter = Math.ceil((mins + 0.0001) / 15) * 15;
  rounded.setMinutes(nextQuarter);
  return `${rounded.getFullYear()}-${pad2(rounded.getMonth() + 1)}-${pad2(rounded.getDate())}T${pad2(rounded.getHours())}:${pad2(rounded.getMinutes())}`;
}

export function bookingTimes(
  startInput: string,
  durationMinutes: number
): { startTs: number; endTs: number } | null {
  if (!startInput) return null;
  const start = new Date(startInput);
  if (Number.isNaN(start.getTime())) return null;
  const startTs = Math.floor(start.getTime() / 1000);
  return { startTs, endTs: startTs + durationMinutes * 60 };
}

function deskLabel(zone: string | undefined, id: string): string {
  const raw = (zone || id).replace(/_desk$/, "");
  const pod = raw.match(/^pod(\d+)$/);
  if (pod) return `Pod ${pod[1]} desk`;
  const booth = raw.match(/^booth(\d+)$/);
  if (booth) return `Booth ${booth[1]} desk`;
  const large = raw.match(/^large(\d+)$/);
  if (large) return `Large room ${large[1]} desk`;
  return raw.replace(/[_-]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function formatWhen(ts: number): string {
  try {
    return new Date(ts * 1000).toLocaleString([], {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(ts * 1000).toISOString().slice(0, 16).replace("T", " ");
  }
}

function errorCopy(error?: string, fallback?: string): string {
  switch (error) {
    case "booking_conflict":
      return "That desk or your calendar already has a booking in this slot.";
    case "booking_in_past":
      return "Pick a start time in the future.";
    case "bad_duration":
      return "Choose a slot between 15 minutes and 12 hours.";
    case "beyond_horizon":
      return "Bookings can be up to 90 days ahead.";
    case "bad_target":
      return "Pick a desk from the office list.";
    case "forbidden":
      return "That action isn't allowed for your account.";
    case "not_found":
      return "That booking was already cancelled.";
    case "unavailable":
      return "Bookings are temporarily unavailable — try again.";
    default:
      return fallback ?? error ?? "Couldn't complete the booking request.";
  }
}

/**
 * scheduled desk-booking modal: slot picker, active/upcoming plaques,
 * cancel and `.ics` export. Never touches Home pod claims or collision.
 */
@Component({
  selector: "app-booking",
  templateUrl: "./booking.component.html",
  styleUrl: "./booking.component.css",
})
export class BookingComponent {
  readonly bridge = inject(BOOKING_BRIDGE);
  readonly self = inject(SELF_CARD_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly modal = viewChild<ElementRef<HTMLElement>>("modal");
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>("closeButton");

  readonly durations = DURATIONS;
  readonly visible = computed(() => this.bridge.open() && this.self.officeVisible());
  readonly desks = signal<DeskChoice[]>([]);
  readonly deskId = signal("");
  readonly startInput = signal(defaultBookingStart());
  readonly durationMinutes = signal(60);
  readonly bookings = signal<BookingView[]>([]);
  readonly loading = signal(false);
  readonly desksLoading = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly status = signal<string | null>(null);
  readonly cancellingId = signal<string | null>(null);

  private wasVisible = false;
  private opener: HTMLElement | null = null;
  private openCycle = 0;
  private bookingsSeq = 0;
  private desksSeq = 0;
  private desksController: AbortController | null = null;
  private bookingsController: AbortController | null = null;

  constructor() {
    this.destroyRef.onDestroy(
      installModalKeyboardFallback({
        isOpen: () => this.visible(),
        modal: () => this.modal()?.nativeElement ?? null,
        close: () => this.close(),
      })
    );
    this.destroyRef.onDestroy(() => this.cancelPendingLoads());

    effect(() => {
      const nowVisible = this.visible();
      if (nowVisible && !this.wasVisible) {
        this.openCycle++;
        this.cancelPendingLoads();
        this.opener =
          document.activeElement instanceof HTMLElement && document.activeElement !== document.body
            ? document.activeElement
            : null;
        this.error.set(null);
        this.status.set(null);
        this.startInput.set(defaultBookingStart());
        this.busy.set(false);
        this.cancellingId.set(null);
        afterNextRender(
          () => {
            if (this.visible()) this.closeButton()?.nativeElement.focus();
          },
          { injector: this.injector }
        );
        void this.loadDesks();
        void this.loadBookings();
      } else if (!nowVisible && this.wasVisible) {
        this.openCycle++;
        this.cancelPendingLoads();
        const opener = this.opener;
        this.opener = null;
        this.error.set(null);
        this.status.set(null);
        afterNextRender(
          () => {
            if (this.visible()) return;
            if (opener?.isConnected) opener.focus();
            else document.getElementById("dockStatusBtn")?.focus();
          },
          { injector: this.injector }
        );
      }
      this.wasVisible = nowVisible;
    });
  }

  private cancelPendingLoads(): void {
    this.desksSeq++;
    this.bookingsSeq++;
    this.desksController?.abort();
    this.desksController = null;
    this.bookingsController?.abort();
    this.bookingsController = null;
    this.loading.set(false);
    this.desksLoading.set(false);
  }

  close(): void {
    this.error.set(null);
    this.status.set(null);
    this.bridge.close();
  }

  onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  onModalKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    trapModalTabKey(event, this.modal()?.nativeElement ?? null);
  }

  private applyDeskPrefill(): void {
    const choices = this.desks();
    if (choices.length === 0) return;
    const prefill = this.bridge.prefillDesk();
    if (prefill && choices.some((choice) => choice.id === prefill)) {
      this.deskId.set(prefill);
      return;
    }
    if (!choices.some((choice) => choice.id === this.deskId())) {
      this.deskId.set(choices[0]?.id ?? "");
    }
  }

  private async loadDesks(): Promise<void> {
    const cycle = this.openCycle;
    const seq = ++this.desksSeq;
    this.desksController?.abort();
    const controller = new AbortController();
    this.desksController = controller;
    this.desksLoading.set(true);
    try {
      const fixtures = await fetchWithTimeout(
        "/maps/layout-fixtures.json",
        {},
        { outerSignal: controller.signal },
        async (res: Response) => {
          if (!res.ok) throw new Error(`fixtures ${res.status}`);
          return (await res.json()) as FixturesPayload;
        }
      );
      const choices: DeskChoice[] = [];
      const seen = new Set<string>();
      for (const prop of fixtures.props ?? []) {
        if (prop.object !== "desk" || typeof prop.id !== "string" || seen.has(prop.id)) continue;
        seen.add(prop.id);
        choices.push({ id: prop.id, label: deskLabel(prop.zone, prop.id) });
      }
      choices.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
      if (cycle !== this.openCycle || seq !== this.desksSeq || !this.visible()) return;
      this.desks.set(choices);
      this.applyDeskPrefill();
    } catch (err) {
      if (cycle !== this.openCycle || seq !== this.desksSeq || !this.visible()) return;
      logBookingFailure("loadDesks", err);
      this.error.set("Couldn't load desks — check your connection and try again.");
    } finally {
      if (this.desksController === controller) this.desksController = null;
      if (seq === this.desksSeq) this.desksLoading.set(false);
    }
  }

  private async loadBookings(): Promise<void> {
    const cycle = this.openCycle;
    const seq = ++this.bookingsSeq;
    this.bookingsController?.abort();
    const controller = new AbortController();
    this.bookingsController = controller;
    this.loading.set(true);
    try {
      const resp = await fetchWithTimeout(
        "/bookings",
        { credentials: "same-origin" },
        { outerSignal: controller.signal },
        readJsonResponse<BookingListResponse>
      );
      if (cycle !== this.openCycle || seq !== this.bookingsSeq || !this.visible()) return;
      if (!resp.ok) {
        this.error.set(errorCopy(resp.body.error, "Couldn't load bookings — try again."));
        return;
      }
      this.bookings.set(Array.isArray(resp.body.bookings) ? resp.body.bookings : []);
    } catch (err) {
      if (cycle !== this.openCycle || seq !== this.bookingsSeq || !this.visible()) return;
      logBookingFailure("loadBookings", err);
      this.error.set("Couldn't load bookings — check your connection and try again.");
    } finally {
      if (this.bookingsController === controller) this.bookingsController = null;
      if (seq === this.bookingsSeq) this.loading.set(false);
    }
  }

  refresh(): void {
    this.error.set(null);
    void this.loadDesks();
    void this.loadBookings();
  }

  onDeskChange(event: Event): void {
    this.deskId.set((event.target as HTMLSelectElement | null)?.value ?? "");
  }

  onStartChange(event: Event): void {
    this.startInput.set((event.target as HTMLInputElement | null)?.value ?? "");
  }

  onDurationChange(event: Event): void {
    const value = Number((event.target as HTMLSelectElement | null)?.value ?? 60);
    if (DURATIONS.some((d) => d.minutes === value)) this.durationMinutes.set(value);
  }

  async reserve(): Promise<void> {
    if (this.busy()) return;
    this.error.set(null);
    this.status.set(null);
    const cyclic = this.openCycle;
    const targetId = this.deskId();
    if (!targetId) {
      this.error.set("Pick a desk to reserve.");
      return;
    }
    const times = bookingTimes(this.startInput(), this.durationMinutes());
    if (!times) {
      this.error.set("Choose a valid start time.");
      return;
    }
    this.busy.set(true);
    try {
      const resp = await fetchWithTimeout(
        "/bookings",
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            targetKind: "desk",
            targetId,
            startTs: times.startTs,
            endTs: times.endTs,
          }),
        },
        {},
        readJsonResponse<CreateBookingResponse>
      );
      if (cyclic !== this.openCycle || !this.visible()) return;
      if (!resp.ok || !resp.body.ok) {
        this.error.set(errorCopy(resp.body.error, resp.body.message));
        return;
      }
      this.status.set(
        `Reserved ${this.deskDisplayName(targetId)} · ${formatWhen(times.startTs)} – ${formatWhen(times.endTs)}`
      );
      await this.loadBookings();
    } catch (err) {
      if (cyclic !== this.openCycle || !this.visible()) return;
      logBookingFailure("reserve", err);
      this.error.set(
        isAbortError(err) ? "The office didn't answer in time — try again." : NETWORK_ERROR_COPY
      );
    } finally {
      if (cyclic === this.openCycle) this.busy.set(false);
    }
  }

  async cancel(booking: BookingView): Promise<void> {
    if (this.cancellingId()) return;
    this.error.set(null);
    this.status.set(null);
    const cyclic = this.openCycle;
    this.cancellingId.set(booking.id);
    try {
      const resp = await fetchWithTimeout(
        `/bookings/${encodeURIComponent(booking.id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        },
        {},
        readJsonResponse<{ error?: string; message?: string }>
      );
      if (cyclic !== this.openCycle || !this.visible()) return;
      if (!resp.ok) {
        this.error.set(errorCopy(resp.body.error, resp.body.message));
        return;
      }
      this.status.set(
        `Cancelled ${this.deskDisplayName(booking.targetId)} · ${formatWhen(booking.startTs)}`
      );
      await this.loadBookings();
    } catch (err) {
      if (cyclic !== this.openCycle || !this.visible()) return;
      logBookingFailure("cancel", err);
      this.error.set(
        isAbortError(err) ? "The office didn't answer in time — try again." : NETWORK_ERROR_COPY
      );
    } finally {
      if (cyclic === this.openCycle) this.cancellingId.set(null);
    }
  }

  isOwn(booking: BookingView): boolean {
    const username = this.self.username();
    return (!!username && booking.username === username) || this.self.isAdmin();
  }

  canCancel(booking: BookingView): boolean {
    return booking.status === "confirmed" && this.isOwn(booking);
  }

  deskDisplayName(id: string): string {
    return this.desks().find((d) => d.id === id)?.label ?? id;
  }

  when(ts: number): string {
    return formatWhen(ts);
  }

  bookingStatus(booking: BookingView): string {
    const now = Math.floor(Date.now() / 1000);
    if (booking.startTs <= now && booking.endTs > now) return "now";
    return booking.startTs > now ? "upcoming" : "ended";
  }

  icsHref(id: string): string {
    return `/bookings/${encodeURIComponent(id)}.ics`;
  }
}
