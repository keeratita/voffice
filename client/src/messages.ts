// Message metadata helpers: stable client/server ids, compact local HH:MM
// timestamps and friendly chat error copy. Pure + framework-free.

import { LIMITS, REACTION_EMOJIS, type AttachmentWire, type ChatReactionWire } from "./wire";

export type ChatMessageStatus = "pending" | "sent" | "failed";

let seq = 0;

/** Stable, URL-safe message id (≤64 bytes) reused across retries. */
export function newMessageId(prefix = "m"): string {
  seq = (seq + 1) % 1_000_000;
  const rand = Math.floor(Math.random() * 36 ** 6)
    .toString(36)
    .padStart(6, "0");
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}-${rand}`;
}

/** Keep a server id when sane; otherwise mint a local fallback for legacy peers. */
export function normalizeMessageId(raw: unknown, prefix = "m"): string {
  if (typeof raw === "string" && raw.length > 0 && raw.length <= 64) return raw;
  return newMessageId(prefix);
}

export function messageTimestamp(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : Date.now();
}

/** Compact 24-hour local clock time ("14:05") for note metadata. */
export function formatMessageTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function messageIsoTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Wire error message discriminators matched by `friendlyChatError`. */
export const CHAT_ERROR_REASONS = {
  cannotWhisperYourself: "cannot whisper yourself",
  addresseeNotConnected: "addressee not connected",
  authorToken: "author",
  messageNotFound: "message not found",
} as const;

/** User-facing failure copy for correlated chat/whisper rejections. */
export const CHAT_ERRORS = {
  rateLimited: "Slow down — try again in a moment",
  tooLong: "That note is too long",
  notInRegion: "Not sent — step back into the region to retry",
  notOnOpenFloor: "Nearby chat is only for the open floor — use this region's channel",
  noOneNearby: "No one is nearby yet — walk closer or enter a room",
  worldChatDisabled: "World chat is disabled — use Here or Messages",
  cannotWhisperYourself: "That's you — pick someone else",
  addresseeNotReachable: "That person isn't reachable",
  whisperUndeliverable: "Whisper couldn't be delivered",
  notInScope: "Not sent — you left the voice scope",
  timedOut: "Not sent — you're timed out until your timeout ends",
  muted: "Locked — a moderator server-muted your mic and share",
  attachmentUnavailable: "Images are unavailable in this channel",
  attachmentInvalid: "That image couldn't be attached — try another",
  attachmentTooLarge: "That image is too large — pick a smaller one",
  attachmentStorageFull: "Image storage is full — try again later",
  reactionLimit: "That note has all its reactions used",
  authorOnly: "Only the author can change that note",
  noteNotFound: "That note is no longer here",
  badFrame: "That message couldn't be sent",
  notSent: (message: string): string => `Not sent — ${message}`,
  notSentDefault: "Message wasn't sent",
} as const;

/** User-facing failure copy for correlated chat/whisper rejections. */
export function friendlyChatError(code: string, message: string): string {
  if (code === "rate_limited") return CHAT_ERRORS.rateLimited;
  if (code === "too_long") return CHAT_ERRORS.tooLong;
  if (code === "not_in_region") return CHAT_ERRORS.notInRegion;
  if (code === "not_on_open_floor") return CHAT_ERRORS.notOnOpenFloor;
  if (code === "no_one_nearby") return CHAT_ERRORS.noOneNearby;
  if (code === "world_chat_disabled") return CHAT_ERRORS.worldChatDisabled;
  if (code === "undeliverable") {
    if (message === CHAT_ERROR_REASONS.cannotWhisperYourself)
      return CHAT_ERRORS.cannotWhisperYourself;
    if (message === CHAT_ERROR_REASONS.addresseeNotConnected)
      return CHAT_ERRORS.addresseeNotReachable;
    return CHAT_ERRORS.whisperUndeliverable;
  }
  if (code === "not_in_scope") return CHAT_ERRORS.notInScope;
  if (code === "timed_out") return CHAT_ERRORS.timedOut;
  if (code === "muted") return CHAT_ERRORS.muted;
  if (code === "attachment_unavailable") return CHAT_ERRORS.attachmentUnavailable;
  if (code === "attachment_invalid") return CHAT_ERRORS.attachmentInvalid;
  if (code === "attachment_too_large") return CHAT_ERRORS.attachmentTooLarge;
  if (code === "attachment_storage_full") return CHAT_ERRORS.attachmentStorageFull;
  if (code === "reaction_limit") return CHAT_ERRORS.reactionLimit;
  if (code === "forbidden" && message.includes(CHAT_ERROR_REASONS.authorToken))
    return CHAT_ERRORS.authorOnly;
  if (code === "unknown_target" && message === CHAT_ERROR_REASONS.messageNotFound)
    return CHAT_ERRORS.noteNotFound;
  if (code === "bad_frame") return CHAT_ERRORS.badFrame;
  return message ? CHAT_ERRORS.notSent(message) : CHAT_ERRORS.notSentDefault;
}

// --------------------------------------------------------------------------
// Mentions: highlight segments, autocomplete range/insertion, recipient
// matching. Pure helpers shared by the Angular ledger, ChatBridge and tests.

export interface MentionSegment {
  text: string;
  mention: boolean;
}

export interface MentionRange {
  /** Index of the triggering "@". */
  start: number;
  /** Caret position (end of the typed query). */
  end: number;
  /** Text typed after "@" up to the caret. */
  query: string;
}

export interface MentionCandidate {
  username: string;
  name: string;
  online?: boolean;
}

const HANDLE_RE = /@([A-Za-z0-9][A-Za-z0-9._-]{0,14})(?![A-Za-z0-9._-])/g;
const HANDLE_CHAR_RE = /[A-Za-z0-9._-]/;

/** Split note text into plain and @mention segments (safe for interpolation). */
export function parseMentionSegments(text: string): MentionSegment[] {
  if (!text) return [];
  const out: MentionSegment[] = [];
  let last = 0;
  HANDLE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = HANDLE_RE.exec(text)) !== null) {
    const start = m.index;
    const prev = start > 0 ? text[start - 1] ?? "" : "";
    // Not an email/identifier suffix: @"foo@bar.com" is not a mention.
    if (prev && HANDLE_CHAR_RE.test(prev)) continue;
    if (start > last) out.push({ text: text.slice(last, start), mention: false });
    out.push({ text: m[0], mention: true });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false });
  return out.length > 0 ? out : [{ text, mention: false }];
}

/** Rich chat rendering segment: plain text, @mention, or http(s) link. */
export interface RichSegment {
  text: string;
  mention: boolean;
  href?: string;
}

const LINK_RE = /https?:\/\/[^\s<>"'`]+/gi;
const LINK_TRAILING = ".,!?;:\"'’”";

function trimLinkTail(raw: string): string {
  let end = raw.length;
  while (end > 0 && LINK_TRAILING.includes(raw[end - 1] ?? "")) end--;
  while (end > 0) {
    const last = raw[end - 1];
    if (last !== ")" && last !== "]") break;
    const opener = last === ")" ? "(" : "[";
    const slice = raw.slice(0, end);
    const opens = slice.split(opener).length - 1;
    const closes = slice.split(last).length - 1;
    if (closes > opens) end--;
    else break;
  }
  return raw.slice(0, end);
}

/**
 * Split note text into plain, @mention and http(s)-link segments in order.
 * Only http/https URLs become links (never `javascript:` or `data:`), mentions
 * inside a URL are not double-highlighted, and every original character is preserved.
 */
export function parseRichSegments(text: string): RichSegment[] {
  if (!text) return [];
  const links: Array<{ start: number; end: number; href: string }> = [];
  LINK_RE.lastIndex = 0;
  let lm: RegExpExecArray | null;
  while ((lm = LINK_RE.exec(text)) !== null) {
    const trimmed = trimLinkTail(lm[0]);
    if (trimmed.length <= "https://".length) continue;
    if (!/^https?:\/\/[^/?#]+/i.test(trimmed)) continue;
    links.push({ start: lm.index, end: lm.index + trimmed.length, href: trimmed });
  }
  const mentions: Array<{ start: number; end: number }> = [];
  HANDLE_RE.lastIndex = 0;
  let mm: RegExpExecArray | null;
  while ((mm = HANDLE_RE.exec(text)) !== null) {
    const start = mm.index;
    const prev = start > 0 ? text[start - 1] ?? "" : "";
    if (prev && HANDLE_CHAR_RE.test(prev)) continue;
    const end = start + mm[0].length;
    if (links.some((l) => start < l.end && end > l.start)) continue;
    mentions.push({ start, end });
  }
  type Range = { start: number; end: number; mention: boolean; href?: string };
  const ranges: Range[] = [
    ...links.map((l) => ({ start: l.start, end: l.end, mention: false, href: l.href })),
    ...mentions.map((m) => ({ start: m.start, end: m.end, mention: true })),
  ].sort((a, b) => a.start - b.start || Number(a.mention) - Number(b.mention));
  const out: RichSegment[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.start < at) continue; // defensively skip overlaps
    if (range.start > at) out.push({ text: text.slice(at, range.start), mention: false });
    if (range.href) out.push({ text: text.slice(range.start, range.end), mention: false, href: range.href });
    else out.push({ text: text.slice(range.start, range.end), mention: true });
    at = range.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mention: false });
  return out.length > 0 ? out : [{ text, mention: false }];
}

/** Fold an authoritative reaction broadcast into a note's reaction list.
 * `count` is server-authoritative; `fromMe` flips this viewer's `mine` flag. */
export function applyReactionState(
  current: readonly ChatReactionWire[] | undefined,
  emoji: string,
  add: boolean,
  fromMe: boolean,
  count: number
): ChatReactionWire[] {
  let list = (current ?? []).map((r) => ({ ...r }));
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const entry = list.find((r) => r.emoji === emoji);
  if (add) {
    if (entry) {
      entry.count = safeCount;
      if (fromMe) entry.mine = true;
    } else if (safeCount > 0) {
      list.push({ emoji, count: safeCount, mine: fromMe });
    }
  } else if (entry) {
    if (fromMe) entry.mine = false;
    entry.count = safeCount;
    if (entry.count === 0) list = list.filter((r) => r !== entry);
  }
  const palette = REACTION_EMOJIS as readonly string[];
  list.sort((a, b) => palette.indexOf(a.emoji) - palette.indexOf(b.emoji));
  return list;
}

/** Validate/parse a wire attachment object (safe to render). */
export function parseAttachmentWire(raw: unknown): AttachmentWire | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(o.id)) return undefined;
  if (o.mime !== "image/png" && o.mime !== "image/jpeg" && o.mime !== "image/webp") {
    return undefined;
  }
  if (
    typeof o.width !== "number" ||
    typeof o.height !== "number" ||
    !Number.isInteger(o.width) ||
    !Number.isInteger(o.height) ||
    o.width < 1 ||
    o.height < 1 ||
    o.width > LIMITS.attachmentMaxEdge ||
    o.height > LIMITS.attachmentMaxEdge
  ) {
    return undefined;
  }
  return { id: o.id, mime: o.mime, width: o.width, height: o.height };
}

/** Active "@query" token at the caret, or null (requires a boundary before @). */
export function mentionQueryAt(text: string, caret: number): MentionRange | null {
  const end = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, end);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0) {
    const prev = before[at - 1] ?? "";
    if (prev && HANDLE_CHAR_RE.test(prev)) return null;
  }
  const query = before.slice(at + 1);
  if (query.length > 15 || (query.length > 0 && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(query))) {
    return null;
  }
  return { start: at, end, query };
}

/** Replace the active @query token with `@username ` and return the new caret. */
export function applyMention(
  text: string,
  range: MentionRange,
  username: string
): { value: string; caret: number } {
  const token = `@${username}`;
  const suffix = text.slice(range.end);
  const spacer = suffix.length === 0 || !/^\s/.test(suffix) ? " " : "";
  const value = `${text.slice(0, range.start)}${token}${spacer}${suffix}`;
  return { value, caret: range.start + token.length + spacer.length };
}

/** Filter/sort directory users for the mention autocomplete (online first). */
export function mentionCandidates<T extends MentionCandidate>(
  people: readonly T[],
  query: string,
  maxResults = 6
): T[] {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  const ranked = people
    .filter(
      (p) =>
        !q ||
        p.username.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q)
    )
    .sort((a, b) => {
      const an = a.name.toLowerCase();
      const bn = b.name.toLowerCase();
      const au = a.username.toLowerCase();
      const bu = b.username.toLowerCase();
      const aStarts = q && (an.startsWith(q) || au.startsWith(q)) ? 0 : 1;
      const bStarts = q && (bn.startsWith(q) || bu.startsWith(q)) ? 0 : 1;
      return (
        Number(!!b.online) - Number(!!a.online) ||
        aStarts - bStarts ||
        a.name.localeCompare(b.name) ||
        a.username.localeCompare(b.username)
      );
    });
  return ranked.slice(0, Math.max(0, maxResults));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `text` directly mentions the given display name or username. */
export function textMentionsUser(
  text: string,
  identity: { name?: string | null; username?: string | null }
): boolean {
  if (!text || !text.includes("@")) return false;
  const username = (identity.username ?? "").trim();
  if (username) {
    const re = new RegExp(
      `(?:^|[^A-Za-z0-9._-])@${escapeRegExp(username)}(?![A-Za-z0-9._-])`,
      "i"
    );
    if (re.test(text)) return true;
  }
  const name = (identity.name ?? "").trim();
  if (!name) return false;
  const boundary = name.includes(" ") ? "(?=$|[\\s.,!?;:])" : "(?![A-Za-z0-9._-])";
  const re = new RegExp(`(?:^|[^A-Za-z0-9._-])@${escapeRegExp(name)}${boundary}`, "i");
  return re.test(text);
}
