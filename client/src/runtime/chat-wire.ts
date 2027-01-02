// Pure wire decoding and canonical key helpers for ChatChannel.

import {
  messageTimestamp,
  normalizeMessageId,
  parseAttachmentWire,
  textMentionsUser,
} from "../messages";
import type { ChatNote, ClientState } from "../state";
import { REACTION_EMOJIS, type ChatOutPayload, type ChatReactionWire } from "../wire";

export const THREAD_NOTE_CAP = 200;

export function canonicalDmKey(a: string, b: string): string {
  const la = a.trim().toLowerCase();
  const lb = b.trim().toLowerCase();
  return la <= lb ? `dm:${la}:${lb}` : `dm:${lb}:${la}`;
}

export function parseWireReactions(raw?: readonly ChatReactionWire[]): ChatReactionWire[] {
  if (!Array.isArray(raw)) return [];
  const palette = REACTION_EMOJIS as readonly string[];
  const out: ChatReactionWire[] = [];
  for (const r of raw.slice(0, 12)) {
    if (!palette.includes(r.emoji)) continue;
    if (out.some((x) => x.emoji === r.emoji)) continue;
    const count = Number.isFinite(r.count) ? Math.max(0, Math.floor(r.count)) : 0;
    if (count <= 0) continue;
    out.push({ emoji: r.emoji, count, mine: !!r.mine });
  }
  out.sort((a, b) => palette.indexOf(a.emoji) - palette.indexOf(b.emoji));
  return out;
}

export function parseWireNote(
  raw: ChatOutPayload,
  channel: "everyone" | "region" | "whisper",
  room: string,
  st: Pick<ClientState, "meName" | "meUsername">,
  index: number
): ChatNote | null {
  if (
    !raw ||
    typeof raw.name !== "string" ||
    typeof raw.hue !== "string" ||
    typeof raw.text !== "string"
  ) {
    return null;
  }
  const ts = messageTimestamp(raw.ts);
  const id =
    raw.id && raw.id.length <= 64
      ? raw.id
      : normalizeMessageId(`hist-${ts.toString(36)}-${index}`, "h");
  const rawUsername = raw.username && raw.username.length <= 64 ? raw.username : undefined;
  const me =
    rawUsername && st.meUsername ? rawUsername === st.meUsername : raw.name === st.meName;
  const note: ChatNote = {
    id,
    ts,
    status: "sent",
    kind: channel,
    me,
    who: raw.name,
    hue: raw.hue,
    text: raw.text,
  };
  if (rawUsername) note.username = rawUsername;
  if (channel === "region") note.room = room;
  if (channel === "whisper") {
    note.threadKey = raw.thread_key || room;
  }
  if (raw.reply_to && raw.reply_to.length <= 64) {
    note.replyTo = raw.reply_to;
  }
  if (typeof raw.edited_ts === "number" && Number.isFinite(raw.edited_ts) && raw.edited_ts > 0) {
    note.editedTs = raw.edited_ts;
  }
  const attachment = parseAttachmentWire(raw.attachment);
  if (attachment) note.attachment = attachment;
  const reactions = parseWireReactions(raw.reactions);
  if (reactions.length > 0) note.reactions = reactions;
  if (!me) {
    note.mentionsMe = textMentionsUser(note.text, {
      name: st.meName,
      username: st.meUsername,
    });
  }
  return note;
}
