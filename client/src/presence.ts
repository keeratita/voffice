// Presence status + DND helpers. Pure and framework-free so the wire,
// state, roster, self-card and tests share one normalization/label contract.

import { LIMITS, type PresenceStatus } from "./wire";

export type { PresenceStatus } from "./wire";

export const PRESENCE_STATUSES: readonly PresenceStatus[] = ["online", "away", "busy", "dnd"];
export const PRESENCE_TEXT_MAX = LIMITS.statusTextMax;

const STATUS_LABELS: Record<PresenceStatus, string> = {
  online: "Online",
  away: "Away",
  busy: "Busy",
  dnd: "Do not disturb",
};

/** Coerce any raw/legacy value to a supported availability state. */
export function normalizePresenceStatus(raw: unknown): PresenceStatus {
  return raw === "away" || raw === "busy" || raw === "dnd" || raw === "online" ? raw : "online";
}

/**
 * Bound + clean short status text: strip control characters, collapse
 * whitespace runs, trim, and cap at the shared 64-glyph limit. Matches the
 * server's trim/glyph/control-character validation so UI input never sends a
 * rejectable value.
 */
export function sanitizeStatusText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "")
    .replace(/[\t\r\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, PRESENCE_TEXT_MAX).join("").trim();
}

export function presenceStatusLabel(status: unknown): string {
  return STATUS_LABELS[normalizePresenceStatus(status)];
}

/** Compact display summary: `Away · Lunch`, or just `Online` without text. */
export function presenceSummary(status: unknown, text?: unknown): string {
  const label = presenceStatusLabel(status);
  const clean = sanitizeStatusText(text);
  return clean ? `${label} · ${clean}` : label;
}

/** DND silences alert cues (sound, browser notifications, alert toasts, poke/chime). */
export function isDoNotDisturb(status: unknown): boolean {
  return normalizePresenceStatus(status) === "dnd";
}
