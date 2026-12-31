// Centralized user-facing error, status, and label copy for the scheduled
// desk-booking modal. Pure and framework-free; zero Angular imports.

export const BOOKING_LABELS = {
  durations: {
    min30: "30 min",
    hour1: "1 hour",
    hours2: "2 hours",
    hours4: "4 hours",
    hours8: "8 hours",
  },
  podDesk: (n: string): string => `Pod ${n} desk`,
  boothDesk: (n: string): string => `Booth ${n} desk`,
  largeRoomDesk: (n: string): string => `Large room ${n} desk`,
} as const;

export const BOOKING_ERRORS = {
  conflict: "That desk or your calendar already has a booking in this slot.",
  inPast: "Pick a start time in the future.",
  badDuration: "Choose a slot between 15 minutes and 12 hours.",
  beyondHorizon: "Bookings can be up to 90 days ahead.",
  badTarget: "Pick a desk from the office list.",
  forbidden: "That action isn't allowed for your account.",
  notFound: "That booking was already cancelled.",
  unavailable: "Bookings are temporarily unavailable — try again.",
  fallback: "Couldn't complete the booking request.",
  loadDesksFailed: "Couldn't load desks — check your connection and try again.",
  loadBookingsRetry: "Couldn't load bookings — try again.",
  loadBookingsFailed: "Couldn't load bookings — check your connection and try again.",
  pickDesk: "Pick a desk to reserve.",
  invalidStart: "Choose a valid start time.",
  timeout: "The office didn't answer in time — try again.",
} as const;

export const BOOKING_STATUS = {
  reserved: (desk: string, start: string, end: string): string =>
    `Reserved ${desk} · ${start} – ${end}`,
  cancelled: (desk: string, start: string): string => `Cancelled ${desk} · ${start}`,
} as const;
