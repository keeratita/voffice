import { LIMITS } from "../wire";
import type { ChatNote } from "../state";
import { messageTimestamp, normalizeMessageId, parseAttachmentWire } from "../messages";
import type { FrameHandlerMap } from "./types";

export const chatHandlers: FrameHandlerMap = {
  chat: ({ hud }, f) => {
    if (typeof f.name !== "string" || typeof f.hue !== "string" || typeof f.text !== "string") {
      return;
    }
    const attachment = parseAttachmentWire(f.attachment);
    const username =
      typeof f.username === "string" && f.username.length > 0 && f.username.length <= 64
        ? f.username
        : undefined;
    const note: ChatNote = {
      id: normalizeMessageId(f.id, "chat"),
      ts: messageTimestamp(f.ts),
      status: "sent",
      kind:
        f.kind === "everyone" || f.kind === "nearby" || f.kind === "region" ? f.kind : "everyone",
      me: false,
      who: f.name,
      hue: f.hue,
      text: f.text,
      ...(username ? { username } : {}),
      ...(attachment ? { attachment } : {}),
      ...(f.reply_to ? { replyTo: f.reply_to } : {}),
    };
    hud.onChat(note);
  },
  whisper: ({ hud }, f) => {
    if (
      typeof f.from !== "string" ||
      typeof f.name !== "string" ||
      typeof f.hue !== "string" ||
      typeof f.text !== "string"
    ) {
      return;
    }
    const groupId = f.group_id && f.group_id.length <= 64 ? f.group_id : "";
    const threadKey = f.thread_key && f.thread_key.length <= 64 ? f.thread_key : "";
    const replyTo = f.reply_to && f.reply_to.length <= 64 ? f.reply_to : "";
    const username = f.username && f.username.length <= 64 ? f.username : "";
    const members: string[] = [];
    if (Array.isArray(f.members)) {
      for (const raw of f.members) {
        if (typeof raw !== "string" || raw.length === 0 || raw.length > 64) continue;
        if (members.includes(raw)) continue;
        members.push(raw);
        if (members.length >= LIMITS.dmGroupMax + 1) break;
      }
    }
    const attachment = parseAttachmentWire(f.attachment);
    const note: ChatNote = {
      id: normalizeMessageId(f.id, "whisper"),
      ts: messageTimestamp(f.ts),
      status: "sent",
      kind: "whisper",
      me: false,
      who: f.name,
      hue: f.hue,
      text: f.text,
      from: f.from,
      ...(username ? { username } : {}),
      ...(threadKey ? { threadKey } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(attachment ? { attachment } : {}),
      ...(groupId ? { groupId, members } : members.length ? { members } : {}),
    };
    hud.onChat(note);
  },
  "dm-threads": ({ hud }, f) => {
    if (!Array.isArray(f.threads)) return;
    hud.onDmThreads?.(f.threads);
  },
  "dm-history-page": ({ hud }, f) => {
    if (!f.thread_key || !Array.isArray(f.items)) return;
    hud.onDmHistoryPage?.({
      threadKey: f.thread_key,
      members: Array.isArray(f.members) ? f.members : [],
      items: f.items,
      hasMore: !!f.has_more,
      nextBeforeTs: typeof f.next_before_ts === "number" ? f.next_before_ts : 0,
      nextBeforeSeq: typeof f.next_before_seq === "number" ? f.next_before_seq : 0,
    });
  },
  typing: ({ hud }, f) => {
    if (typeof f.from !== "string" || typeof f.name !== "string" || typeof f.scope !== "string") {
      return;
    }
    hud.onTyping?.({
      from: f.from,
      username: f.username ?? "",
      name: f.name,
      scope: f.scope,
      threadKey: f.thread_key ?? "",
      typing: !!f.typing,
    });
  },
  "chat-ack": ({ hud }, f) => {
    if (!f.id || typeof f.ts !== "number") return;
    hud.onChatAck?.({ id: f.id, ts: f.ts, offline: !!f.offline });
  },
  "history-page": ({ hud }, f) => {
    const channel = f.channel === "everyone" || f.channel === "region" ? f.channel : null;
    if (!channel || !Array.isArray(f.items)) return;
    hud.onChatHistory?.({
      channel,
      room: f.room ?? "",
      items: f.items,
      hasMore: !!f.has_more,
      nextBeforeTs: typeof f.next_before_ts === "number" ? f.next_before_ts : 0,
      nextBeforeSeq: typeof f.next_before_seq === "number" ? f.next_before_seq : 0,
    });
  },
  "chat-edit": ({ hud }, f) => {
    if (!f.id || f.id.length > 64 || typeof f.text !== "string") return;
    hud.onChatEdit?.({
      id: f.id,
      text: f.text,
      edited_ts: typeof f.edited_ts === "number" ? f.edited_ts : 0,
    });
  },
  "chat-delete": ({ hud }, f) => {
    if (!f.id || f.id.length > 64) return;
    hud.onChatDelete?.(f.id);
  },
  reaction: ({ hud }, f) => {
    if (
      !f.target ||
      f.target.length > 64 ||
      typeof f.emoji !== "string" ||
      typeof f.from !== "string" ||
      typeof f.count !== "number" ||
      !Number.isFinite(f.count)
    ) {
      return;
    }
    hud.onReaction?.({
      target: f.target,
      emoji: f.emoji,
      add: !!f.add,
      from: f.from,
      count: Math.max(0, Math.floor(f.count)),
    });
  },
  "chat-search-results": ({ hud }, f) => {
    const channel = f.channel === "everyone" || f.channel === "region" ? f.channel : null;
    if (!channel || !Array.isArray(f.items) || typeof f.query !== "string") return;
    hud.onChatSearchResults?.({
      channel,
      room: f.room ?? "",
      threadKey: f.thread_key ?? "",
      query: f.query,
      items: f.items,
      truncated: !!f.truncated,
    });
  },
};
