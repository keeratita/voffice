import type { PresenceStatus } from "../presence";
import { normalizePresenceStatus, presenceSummary, sanitizeStatusText } from "../presence";
import type { ChatDirectoryUser } from "./chat-bridge";
import { SHELL_LABELS } from "./shell-messages";

/** One row of the office people directory / roster. */
export interface OnlineUser {
  /** Session id for someone present, or `member:<handle>` for a directory-only colleague. */
  id: string;
  /** Durable @handle when known (presence username / GET /members). */
  username?: string;
  name: string;
  hue: string;
  isMe: boolean;
  /** Logical Region or "Open floor" while present; directory copy text otherwise. */
  where: string;
  /** False for a /members colleague who is not currently in the office. */
  online?: boolean;
  /** True only when this row is backed by a live office presence record. */
  present?: boolean;
  /** Availability state + short note (legacy presence = online/empty). */
  status?: PresenceStatus;
  statusText?: string;
  /** Moderation flags on live presence rows. */
  muted?: boolean;
  timedOut?: boolean;
  /** Guest-pass visitor badge. */
  guest?: boolean;
}

function normHandle(value: string | undefined): string {
  return (value ?? "").trim().replace(/^@/, "").toLowerCase();
}

/**
 * Merge the live presence roster (authoritative for who is physically in the
 * office) with the authenticated colleague directory (durable handles and
 * offline accounts). Live rows first, then directory-only colleagues, each
 * section sorted A–Z; self always pins to the top.
 */
export function mergeRosterPeople(
  online: readonly OnlineUser[],
  directory: readonly ChatDirectoryUser[]
): OnlineUser[] {
  const dirByHandle = new Map<string, ChatDirectoryUser>();
  for (const member of directory) {
    const handle = normHandle(member.username);
    if (handle) dirByHandle.set(handle, member);
  }

  const consumed = new Set<string>();
  const merged: OnlineUser[] = [];
  for (const person of online) {
    let handle = normHandle(person.username);
    if (!handle) {
      // Legacy presence without a handle: only borrow a directory identity
      // when the display name is unambiguous.
      const byName = directory.filter((m) => m.name.toLowerCase() === person.name.toLowerCase());
      if (byName.length === 1) handle = normHandle(byName[0]!.username);
    }
    if (handle) consumed.add(handle);
    merged.push({
      ...person,
      username: handle || undefined,
      online: true,
      present: true,
      status: normalizePresenceStatus(person.status),
      statusText: sanitizeStatusText(person.statusText),
    });
  }

  for (const member of directory) {
    const handle = normHandle(member.username);
    if (!handle || consumed.has(handle)) continue;
    consumed.add(handle);
    merged.push({
      id: `member:${handle}`,
      username: handle,
      name: member.name,
      hue: member.hue,
      isMe: false,
      where: member.online ? SHELL_LABELS.people.inOffice : SHELL_LABELS.people.outOfOffice,
      online: member.online,
      present: false,
    });
  }

  const rank = (person: OnlineUser): number =>
    person.isMe ? 0 : person.present || person.online ? 1 : 2;
  return merged.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      a.name.localeCompare(b.name) ||
      (a.username ?? "").localeCompare(b.username ?? "")
  );
}

/** Case-insensitive name / @handle / place / presence filter for the roster. */
export function filterRosterPeople<T extends OnlineUser>(
  people: readonly T[],
  rawQuery: string
): T[] {
  const q = normHandle(rawQuery.trim().replace(/^@/, ""));
  if (!q) return [...people];
  return people.filter((person) =>
    [
      person.name,
      person.username ?? "",
      person.where,
      presenceSummary(person.status, person.statusText),
    ].some((field) => field.toLowerCase().includes(q))
  );
}

/** Stable DOM key for profile cards and track expressions. */
export function rosterKey(person: OnlineUser): string {
  return person.id;
}

/** First Unicode code point of a display name, uppercased, or "?". */
export function initialOf(name: string): string {
  return (Array.from(name.trim())[0] ?? "?").toUpperCase();
}
