import { InjectionToken, signal } from "@angular/core";

/**
 * desk-booking panel state. The panel is a member utility (never a
 * Home-pod claim): active/upcoming reservations come from `/bookings`, create
 * and cancel are server-authoritative SQLite transactions, and `.ics` export
 * links are plain downloads.
 */
export class BookingBridge {
  readonly open = signal(false);
  /** Optional prefill target when opened from a desk/plaque affordance. */
  readonly prefillDesk = signal<string | null>(null);

  requestOpen(deskId?: string): void {
    this.prefillDesk.set(deskId ?? null);
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
    this.prefillDesk.set(null);
  }

  resetSession(): void {
    this.open.set(false);
    this.prefillDesk.set(null);
  }
}

export const bookingBridge = new BookingBridge();

export const BOOKING_BRIDGE = new InjectionToken<BookingBridge>("VOFFICE_BOOKING_BRIDGE", {
  providedIn: "root",
  factory: () => bookingBridge,
});
