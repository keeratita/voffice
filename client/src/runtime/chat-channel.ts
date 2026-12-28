// Framework-light chat channel adapter for the office UI controller.
//
// The Angular app-chat owns the ledger; this module keeps the imperative
// send/echo/ack/failure/region routing contract in one cohesive unit.
// Reliability: every outgoing note carries a stable client id and starts
// pending; the server's chat-ack reconciles timestamp + sent (or offline
// queued), and correlated errors flip that note to failed with retry/discard.

import { chatBridge, type DmThreadView, normalizeMemberHandle } from "../app/chat-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import type { Region } from "../map";
import {
  applyReactionState,
  friendlyChatError,
  messageTimestamp,
  newMessageId,
  normalizeMessageId,
  parseAttachmentWire,
  textMentionsUser,
} from "../messages";
import { isDoNotDisturb } from "../presence";
import type { ChatNote, ClientState, DmThreadState } from "../state";
import { LIMITS, REACTION_EMOJIS, type AttachmentWire, type ChatReactionWire } from "../wire";

/** Wire shapes (already loosely decoded by app.ts). */
export interface ChatHistoryWireItem {
  id?: unknown;
  ts?: unknown;
  name?: unknown;
  hue?: unknown;
  text?: unknown;
  username?: unknown;
  edited_ts?: unknown;
  reactions?: unknown;
  attachment?: unknown;
  reply_to?: unknown;
  thread_key?: unknown;
}

export interface ChatHistoryPageInput {
  channel: "everyone" | "region";
  room: string;
  items: ChatHistoryWireItem[];
  hasMore: boolean;
  nextBeforeTs: number;
  nextBeforeSeq: number;
}

export interface DmHistoryPageInput {
  threadKey: string;
  members: string[];
  items: ChatHistoryWireItem[];
  hasMore: boolean;
  nextBeforeTs: number;
  nextBeforeSeq: number;
}

export interface TypingEventInput {
  from: string;
  username: string;
  name: string;
  scope: string;
  threadKey: string;
  typing: boolean;
}

interface HistoryEntry {
  loaded: boolean;
  loading: boolean;
  hasMore: boolean;
  nextTs: number;
  nextSeq: number;
}

export interface ChatAckInput {
  id: string;
  ts: number;
  offline?: boolean;
}

/** Server search-results frame decoded by app.ts. */
export interface ChatSearchResultsInput {
  channel: "everyone" | "region";
  room: string;
  threadKey?: string;
  query: string;
  items: ChatHistoryWireItem[];
  truncated: boolean;
}

/** Reaction broadcast input. */
export interface ChatReactionInput {
  target: string;
  emoji: string;
  add: boolean;
  from: string;
  count: number;
}

export interface ChatEditInput {
  id: string;
  text: string;
  edited_ts?: number;
}

export interface ChatChannelHost {
  state: ClientState;
  conn: Connection;
  toast(text: string, hue: string): void;
  regionAt(x: number, y: number): Region | null;
  /** Play sound / browser notification for mention or whisper alerts. */
  alertChat?(kind: "mention" | "whisper", note: ChatNote): void;
  /** Pop a floating speech bubble above an avatar when ledger is closed. */
  onMapBubble?(note: ChatNote): void;
}

const TYPING_THROTTLE_MS = 3_000;

interface TypingEntry {
  name: string;
  scope: string;
  threadKey: string;
  expiresAt: number;
}

export class ChatChannel {
  private readonly host: ChatChannelHost;
  /** Per-thread/channel history page state (cursor + hasMore/loading). */
  private readonly history = new Map<string, HistoryEntry>();
  /** Active remote typing indicators with 4 s auto-expire. */
  private readonly typingMap = new Map<string, TypingEntry>();
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTypingSentAt = 0;

  constructor(host: ChatChannelHost) {
    this.host = host;
  }

  private historyKey(channel: "everyone" | "region" | "dm", room: string): string {
    if (channel === "dm") return `dm:${room}`;
    return channel === "everyone" ? "everyone" : `region:${room}`;
  }

  canonicalDmKey(a: string, b: string): string {
    const la = a.trim().toLowerCase();
    const lb = b.trim().toLowerCase();
    return la <= lb ? `dm:${la}:${lb}` : `dm:${lb}:${la}`;
  }

  private ensureThread(
    st: ClientState,
    threadKey: string,
    members: string[] = []
  ): DmThreadState {
    let thread = st.dmThreads.get(threadKey);
    if (!thread) {
      thread = {
        threadKey,
        isGroup: threadKey.startsWith("group:"),
        members: [...members],
        lastText: "",
        lastWho: "",
        lastUsername: "",
        lastHue: "",
        lastTs: 0,
        lastHasAttachment: false,
        unread: 0,
        notes: [],
        historyLoaded: false,
        hasMore: false,
        nextBeforeTs: 0,
        nextBeforeSeq: 0,
      };
      st.dmThreads.set(threadKey, thread);
    } else if (members.length > 0 && thread.members.length === 0) {
      thread.members = [...members];
    }
    return thread;
  }

  syncDmInbox(): void {
    const st = this.host.state;
    const selfLower = (st.meUsername || "").trim().toLowerCase();
    const directory = chatBridge.directory();
    const views: DmThreadView[] = [];
    for (const thread of st.dmThreads.values()) {
      const others = thread.members.filter((m) => m.toLowerCase() !== selfLower);
      const labels = others.map((handle) => {
        const dir = directory.find((u) => u.username === handle);
        const live = [...st.participants.values()].find((p) => p.username === handle);
        return {
          handle,
          name: dir?.name ?? live?.name ?? `@${handle}`,
          hue: dir?.hue ?? live?.hue ?? thread.lastHue ?? st.meHue,
          online: !!live || !!dir?.online,
        };
      });
      const title =
        labels.length > 0
          ? labels.map((l) => l.name).join(", ")
          : thread.lastWho || thread.threadKey;
      const hue = labels[0]?.hue ?? (thread.lastHue || st.meHue);
      const online = labels.some((l) => l.online);
      views.push({
        threadKey: thread.threadKey,
        isGroup: thread.isGroup,
        members: [...thread.members],
        title,
        hue,
        online,
        lastText: thread.lastText,
        lastWho: thread.lastWho,
        lastTs: thread.lastTs,
        lastHasAttachment: thread.lastHasAttachment,
        unread: thread.unread,
      });
    }
    views.sort((a, b) => b.lastTs - a.lastTs || a.title.localeCompare(b.title));
    chatBridge.setDmThreads(views);
    let dmUnread = 0;
    for (const t of st.dmThreads.values()) dmUnread += t.unread;
    const cur = chatBridge.tabUnread();
    if (cur.whisper !== dmUnread) {
      chatBridge.tabUnread.set({ ...cur, whisper: dmUnread });
    }
  }

  /** Hydrate server-pushed DM thread inbox summaries. */
  onDmThreads(rawThreads: Array<Record<string, unknown>>): void {
    const st = this.host.state;
    for (const raw of rawThreads) {
      if (!raw || typeof raw.thread_key !== "string" || !raw.thread_key) continue;
      const members = Array.isArray(raw.members)
        ? raw.members.filter((m): m is string => typeof m === "string" && !!m)
        : [];
      const thread = this.ensureThread(st, raw.thread_key, members);
      thread.isGroup = !!raw.is_group || raw.thread_key.startsWith("group:");
      if (members.length > 0) thread.members = members;
      thread.lastText = typeof raw.last_text === "string" ? raw.last_text : thread.lastText;
      thread.lastWho = typeof raw.last_who === "string" ? raw.last_who : thread.lastWho;
      thread.lastUsername =
        typeof raw.last_username === "string" ? raw.last_username : thread.lastUsername;
      thread.lastHue = typeof raw.last_hue === "string" ? raw.last_hue : thread.lastHue;
      thread.lastTs =
        typeof raw.last_ts === "number" && Number.isFinite(raw.last_ts)
          ? Math.max(thread.lastTs, raw.last_ts)
          : thread.lastTs;
      thread.lastHasAttachment = !!raw.last_has_attachment;
    }
    this.syncDmInbox();
  }

  /** Merge one bounded DM thread history page. */
  onDmHistoryPage(page: DmHistoryPageInput): void {
    const st = this.host.state;
    const thread = this.ensureThread(st, page.threadKey, page.members);
    if (page.members.length > 0) thread.members = [...page.members];
    const parsed: ChatNote[] = [];
    for (let i = 0; i < page.items.length; i++) {
      const note = this.parseWireNote(page.items[i]!, "whisper", page.threadKey, st, i);
      if (note) {
        note.threadKey = page.threadKey;
        if (thread.isGroup) {
          note.groupId = page.threadKey.replace(/^group:/, "");
          note.members = [...thread.members];
        }
        parsed.push(note);
      }
    }
    const byId = new Map<string, ChatNote>();
    for (const existing of thread.notes) {
      if (existing.id) byId.set(existing.id, existing);
    }
    for (const item of parsed) {
      const prev = byId.get(item.id);
      if (prev) {
        if (prev.status === "pending") {
          prev.status = "sent";
          prev.ts = item.ts;
        }
        continue;
      }
      thread.notes.push(item);
      byId.set(item.id, item);
    }
    thread.notes.sort((a, b) => a.ts - b.ts);
    if (thread.notes.length > 200) {
      thread.notes = thread.notes.slice(thread.notes.length - 200);
    }
    thread.historyLoaded = true;
    thread.hasMore = !!page.hasMore;
    thread.nextBeforeTs = Number.isFinite(page.nextBeforeTs) ? Math.max(0, page.nextBeforeTs) : 0;
    thread.nextBeforeSeq = Number.isFinite(page.nextBeforeSeq)
      ? Math.max(0, page.nextBeforeSeq)
      : 0;
    this.history.set(this.historyKey("dm", page.threadKey), {
      loaded: true,
      loading: false,
      hasMore: thread.hasMore,
      nextTs: thread.nextBeforeTs,
      nextSeq: thread.nextBeforeSeq,
    });
    const last = thread.notes[thread.notes.length - 1];
    if (last && last.ts >= thread.lastTs) {
      thread.lastText = last.text;
      thread.lastWho = last.who;
      thread.lastHue = last.hue;
      thread.lastTs = last.ts;
      thread.lastHasAttachment = !!last.attachment;
    }
    this.syncDmInbox();
    if (chatBridge.activeTab() === "whisper" && st.activeThreadKey === page.threadKey) {
      this.refresh();
    }
  }

  /** Receive an ephemeral typing indicator and schedule TTL cleanup. */
  onTyping(ev: TypingEventInput): void {
    const st = this.host.state;
    if (ev.from === st.meId) return;
    if (!ev.typing) {
      this.typingMap.delete(ev.from);
    } else {
      this.typingMap.set(ev.from, {
        name: ev.name,
        scope: ev.scope,
        threadKey: ev.threadKey,
        expiresAt: Date.now() + 4_000,
      });
    }
    this.syncTypingUi();
    this.scheduleTypingSweep();
  }

  private scheduleTypingSweep(): void {
    if (this.typingTimer !== null) return;
    if (this.typingMap.size === 0) return;
    this.typingTimer = setTimeout(() => {
      this.typingTimer = null;
      const now = Date.now();
      for (const [key, entry] of this.typingMap) {
        if (entry.expiresAt <= now) this.typingMap.delete(key);
      }
      this.syncTypingUi();
      if (this.typingMap.size > 0) this.scheduleTypingSweep();
    }, 1_000);
  }

  syncTypingUi(): void {
    const tab = chatBridge.activeTab();
    const activeThread = this.host.state.activeThreadKey ?? "";
    const now = Date.now();
    const names: string[] = [];
    for (const entry of this.typingMap.values()) {
      if (entry.expiresAt <= now) continue;
      if (tab === "region" && entry.scope === "region") names.push(entry.name);
      else if (tab === "nearby" && entry.scope === "nearby") names.push(entry.name);
      else if (tab === "whisper" && entry.scope === "dm" && entry.threadKey === activeThread) {
        names.push(entry.name);
      }
    }
    chatBridge.setTypingUsers(names);
  }

  sendTyping(typing: boolean): void {
    const now = Date.now();
    if (typing && now - this.lastTypingSentAt < TYPING_THROTTLE_MS) return;
    if (this.host.conn.isLive && !this.host.conn.isLive()) return;
    const tab = chatBridge.activeTab();
    if (tab === "region") {
      this.host.conn.sendTyping?.("region", typing);
    } else if (tab === "nearby") {
      this.host.conn.sendTyping?.("nearby", typing);
    } else if (tab === "whisper" && this.host.state.activeThreadKey) {
      this.host.conn.sendTyping?.("dm", typing, this.host.state.activeThreadKey);
    } else {
      return;
    }
    if (typing) this.lastTypingSentAt = now;
  }

  private parseWireReactions(raw: unknown): ChatReactionWire[] {
    if (!Array.isArray(raw)) return [];
    const palette = REACTION_EMOJIS as readonly string[];
    const out: ChatReactionWire[] = [];
    for (const item of raw.slice(0, 12)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const r = item as Record<string, unknown>;
      if (typeof r.emoji !== "string" || !palette.includes(r.emoji)) continue;
      if (out.some((x) => x.emoji === r.emoji)) continue;
      const count =
        typeof r.count === "number" && Number.isFinite(r.count)
          ? Math.max(0, Math.floor(r.count))
          : 0;
      if (count <= 0) continue;
      out.push({ emoji: r.emoji, count, mine: !!r.mine });
    }
    out.sort((a, b) => palette.indexOf(a.emoji) - palette.indexOf(b.emoji));
    return out;
  }

  private parseWireNote(
    raw: ChatHistoryWireItem,
    channel: "everyone" | "region" | "whisper",
    room: string,
    st: ClientState,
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
      typeof raw.id === "string" && raw.id.length > 0 && raw.id.length <= 64
        ? raw.id
        : normalizeMessageId(`hist-${ts.toString(36)}-${index}`, "h");
    const rawUsername =
      typeof raw.username === "string" && raw.username.length > 0 && raw.username.length <= 64
        ? raw.username
        : undefined;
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
      note.threadKey =
        typeof raw.thread_key === "string" && raw.thread_key ? raw.thread_key : room;
    }
    if (typeof raw.reply_to === "string" && raw.reply_to.length > 0 && raw.reply_to.length <= 64) {
      note.replyTo = raw.reply_to;
    }
    if (typeof raw.edited_ts === "number" && Number.isFinite(raw.edited_ts) && raw.edited_ts > 0) {
      note.editedTs = raw.edited_ts;
    }
    const attachment = parseAttachmentWire(raw.attachment);
    if (attachment) note.attachment = attachment;
    const reactions = this.parseWireReactions(raw.reactions);
    if (reactions.length > 0) note.reactions = reactions;
    if (!me) {
      note.mentionsMe = textMentionsUser(note.text, {
        name: st.meName,
        username: st.meUsername,
      });
    }
    return note;
  }

  /** Clear pending/loaded history requests on disconnect/sign-out. */
  resetHistory(): void {
    this.history.clear();
    this.typingMap.clear();
    if (this.typingTimer !== null) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    chatBridge.setTypingUsers([]);
    chatBridge.setHistoryState(false, false);
  }

  /** Merge a server history page into state (no unread bump/toasts). */
  onHistoryPage(page: ChatHistoryPageInput): void {
    const st = this.host.state;
    const channel = page.channel;
    if (channel !== "everyone" && channel !== "region") return;
    const room = channel === "region" ? (page.room ?? "") : "";
    if (channel === "region" && !room) return;
    const notes: ChatNote[] = [];
    for (const raw of page.items ?? []) {
      const note = this.parseWireNote(raw, channel, room, st, notes.length);
      if (note) notes.push(note);
    }
    if (channel === "region") {
      // Ephemeral RAM session page is authoritative (even when empty):
      // replace the room's notes while preserving own pending notes.
      st.replaceRegionChat(room, notes);
    } else if (notes.length) {
      st.mergeChatHistory("everyone", undefined, notes);
    }
    this.history.set(this.historyKey(channel, room), {
      loaded: true,
      loading: false,
      hasMore: !!page.hasMore,
      nextTs: Number.isFinite(page.nextBeforeTs) ? Math.max(0, page.nextBeforeTs) : 0,
      nextSeq: Number.isFinite(page.nextBeforeSeq) ? Math.max(0, page.nextBeforeSeq) : 0,
    });
    const active = chatBridge.activeTab();
    const here = this.host.regionAt(st.meX, st.meY)?.id ?? "";
    if (
      (channel === "everyone" && active === "everyone") ||
      (channel === "region" && active === "region" && here === room)
    ) {
      this.refresh(); // re-sync feed + history UI (entry is loaded already)
    } else {
      this.syncHistoryUi();
    }
  }

  /** Merge a bounded server search-results page when it still matches. */
  onSearchResults(page: ChatSearchResultsInput): void {
    if (!chatBridge.searchOpen()) return;
    const st = this.host.state;
    const q = chatBridge.searchQuery().trim();
    if (!q || page.query !== q) return;
    const threadKey = page.threadKey ?? "";
    if (!threadKey || chatBridge.activeTab() !== "whisper" || st.activeThreadKey !== threadKey) {
      return;
    }
    const notes: ChatNote[] = [];
    for (const raw of page.items ?? []) {
      const note = this.parseWireNote(raw, "whisper", threadKey, st, notes.length);
      if (note) notes.push(note);
    }
    chatBridge.setSearchResults(notes, page.query, !!page.truncated);
  }

  /** Search active `Here` session locally or active DM thread server-side. */
  search(query: string): void {
    const q = query.trim();
    if (!q) {
      chatBridge.setSearchResults([], "", false);
      return;
    }
    const st = this.host.state;
    const tab = chatBridge.activeTab();
    if (tab === "nearby" || tab === "region") {
      let list: ChatNote[];
      if (tab === "nearby") list = st.chat.nearby;
      else {
        const here = this.host.regionAt(st.meX, st.meY);
        list = here ? st.regionNotes(here.id) : [];
      }
      const needle = q.toLowerCase();
      const hits = list
        .filter(
          (n) => n.text.toLowerCase().includes(needle) || n.who.toLowerCase().includes(needle)
        )
        .reverse();
      chatBridge.setSearchResults(hits, q, false);
      return;
    }
    if (tab === "whisper" && st.activeThreadKey) {
      if (q.length > LIMITS.searchQueryMax || chatBridge.sendBlocked()) {
        chatBridge.setSearchResults([], q, false);
        return;
      }
      chatBridge.setSearchLoading(true);
      this.host.conn.sendChatSearch("everyone", q, { threadKey: st.activeThreadKey });
      return;
    }
    // Inbox search is handled client-side in ChatComponent.
    chatBridge.setSearchResults([], q, false);
  }

  /** Request the next older page for the currently open DM thread. */
  loadOlder(): void {
    const tab = chatBridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab !== "whisper" || !threadKey) return;
    if (chatBridge.sendBlocked()) return;
    const key = this.historyKey("dm", threadKey);
    const entry = this.history.get(key);
    if (!entry || !entry.loaded || entry.loading || !entry.hasMore) return;
    entry.loading = true;
    this.syncHistoryUi();
    if (typeof this.host.conn.sendDmHistoryRequest !== "function") {
      entry.loading = false;
      this.syncHistoryUi();
      return;
    }
    this.host.conn.sendDmHistoryRequest(threadKey, {
      beforeTs: entry.nextTs,
      beforeSeq: entry.nextSeq,
      limit: 20,
    });
  }

  /** Lazily fetch the newest history page when an isolated DM thread opens. */
  private ensureHistoryLoaded(): void {
    const tab = chatBridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab !== "whisper" || !threadKey) return;
    if (chatBridge.sendBlocked()) return;
    const key = this.historyKey("dm", threadKey);
    if (this.history.has(key)) return;
    this.history.set(key, {
      loaded: false,
      loading: true,
      hasMore: false,
      nextTs: 0,
      nextSeq: 0,
    });
    if (typeof this.host.conn.sendDmHistoryRequest !== "function") {
      this.history.delete(key);
      return;
    }
    this.host.conn.sendDmHistoryRequest(threadKey, { limit: 20 });
  }

  private syncHistoryUi(): void {
    let hasMore = false;
    let loading = false;
    const tab = chatBridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab === "whisper" && threadKey) {
      const entry = this.history.get(this.historyKey("dm", threadKey));
      if (entry) {
        hasMore = entry.hasMore;
        loading = entry.loading;
      }
    }
    chatBridge.setHistoryState(hasMore, loading);
  }

  /** Route an inbound note to the ledger or bump unread/toast signals. */
  onChat(note: ChatNote): void {
    const st = this.host.state;
    if (!note.id) note.id = newMessageId(note.kind === "whisper" ? "w" : "m");
    if (!Number.isFinite(note.ts) || note.ts <= 0) note.ts = Date.now();
    if (!note.status) note.status = "sent";
    if (note.kind === "region") {
      note.room = this.host.regionAt(st.meX, st.meY)?.id ?? "";
    }
    if (note.attachment) {
      const att = parseAttachmentWire(note.attachment);
      if (att) note.attachment = att;
      else delete note.attachment;
    }
    if (note.reactions) {
      const reactions = this.parseWireReactions(note.reactions);
      if (reactions.length) note.reactions = reactions;
      else delete note.reactions;
    }
    // Server/client dedupe: a message id already in the ledger is not
    // appended twice (retries/echoes reconcile the existing note instead).
    const existing = st.findChatNote(note.id);
    if (existing) {
      if (existing.status === "pending") {
        existing.status = "sent";
        existing.ts = note.ts;
        this.refresh();
      }
      return;
    }
    // @mention detection against this account's display name and
    // durable username (server usernames are unique, display names are not).
    if (note.kind !== "whisper" && !note.me) {
      note.mentionsMe = textMentionsUser(note.text, {
        name: st.meName,
        username: st.meUsername,
      });
    }
    st.pushChat(note);
    if (note.kind === "whisper") {
      const threadKey =
        note.threadKey ||
        (note.groupId
          ? `group:${note.groupId}`
          : note.username && st.meUsername
            ? this.canonicalDmKey(st.meUsername, note.username)
            : "");
      if (threadKey) {
        note.threadKey = threadKey;
        const thread = this.ensureThread(st, threadKey, note.members ?? []);
        if (!thread.notes.some((n) => n.id === note.id)) {
          thread.notes.push(note);
          if (thread.notes.length > 200) thread.notes.shift();
        }
        thread.lastText = note.text;
        thread.lastWho = note.who;
        thread.lastUsername = note.username ?? "";
        thread.lastHue = note.hue;
        thread.lastTs = Math.max(thread.lastTs, note.ts);
        thread.lastHasAttachment = !!note.attachment;
        const viewingThread =
          chatBridge.ledgerOpen() &&
          chatBridge.activeTab() === "whisper" &&
          st.activeThreadKey === threadKey;
        if (!viewingThread && !note.me) {
          thread.unread += 1;
          if (!chatBridge.firstUnreadId()) chatBridge.setFirstUnreadId(note.id);
        }
        this.syncDmInbox();
      }
    }
    const tabOf =
      note.kind === "everyone" || note.kind === "nearby" || note.kind === "region"
        ? note.kind
        : "whisper";
    const viewing =
      chatBridge.ledgerOpen() &&
      chatBridge.activeTab() === tabOf &&
      (tabOf !== "whisper" || (!!note.threadKey && st.activeThreadKey === note.threadKey));
    if (viewing) {
      this.refresh();
    } else if (tabOf !== "whisper") {
      if (!chatBridge.firstUnreadId()) chatBridge.setFirstUnreadId(note.id);
      chatBridge.bumpUnread(tabOf);
    }
    // Pop a floating map speech bubble for incoming Here messages
    // while the ledger is collapsed.
    if (
      !note.me &&
      (note.kind === "nearby" || note.kind === "region") &&
      !chatBridge.ledgerOpen()
    ) {
      this.host.onMapBubble?.(note);
    }
    //  DND silences alert cues (toast + sound + browser notification)
    // while the note still lands, bumps unread, and keeps mention highlights.
    const alertsAllowed = !isDoNotDisturb(st.meStatus);
    if (note.kind === "whisper") {
      if (!viewing && alertsAllowed) {
        this.host.toast(
          note.groupId ? `${note.who} sent a group whisper` : `${note.who} whispered you`,
          note.hue
        );
        this.host.alertChat?.("whisper", note);
      }
    } else if (note.mentionsMe && alertsAllowed) {
      // Mention alerts are explicit even if the channel is on screen, and
      // drive the optional chat sound + browser notification.
      this.host.toast(`${note.who} mentioned you`, note.hue);
      this.host.alertChat?.("mention", note);
    }
  }

  /** Server acknowledgement: reconcile timestamp + sent/queued status. */
  onAck(ack: ChatAckInput): boolean {
    const st = this.host.state;
    const note = st.findChatNote(ack.id);
    if (!note || !note.me || !Number.isFinite(ack.ts)) return false;
    if (note.status === "sent" && note.ts === ack.ts) return false; // duplicate ack
    const wasPending = note.status !== "sent";
    note.status = "sent";
    note.ts = ack.ts;
    delete note.error;
    note.offline = !!ack.offline;
    this.refresh();
    if (note.kind === "whisper" && wasPending) {
      if (note.groupId) {
        this.host.toast(
          ack.offline
            ? "Group whisper sent — offline members get it when they return"
            : "Group whisper sent",
          st.meHue
        );
      } else {
        const whom = note.to ?? "them";
        this.host.toast(
          ack.offline
            ? `Whisper left for ${whom} — delivered when they return`
            : `Whisper slipped under ${whom}'s door`,
          st.meHue
        );
      }
    }
    return true;
  }

  /** Clear a pending search spinner when the server rejects a search. */
  onError(code: string, message: string): void {
    if (
      message.includes("search") ||
      (code === "not_in_region" && chatBridge.searchOpen())
    ) {
      chatBridge.setSearchLoading(false);
    }
  }

  /** Apply a broadcast edit to loaded/search notes (mentions rerender). */
  onEdit(edit: ChatEditInput): void {
    const st = this.host.state;
    const editedTs =
      typeof edit.edited_ts === "number" && Number.isFinite(edit.edited_ts) && edit.edited_ts > 0
        ? edit.edited_ts
        : Date.now();
    const note = st.findChatNote(edit.id);
    if (note) {
      note.text = edit.text;
      note.editedTs = editedTs;
      if (!note.me) {
        note.mentionsMe = textMentionsUser(note.text, {
          name: st.meName,
          username: st.meUsername,
        });
      }
      this.refresh();
    }
    chatBridge.patchSearchNote(edit.id, { text: edit.text, editedTs });
  }

  /** Apply a broadcast delete (loaded ledger + search results). */
  onDelete(id: string): void {
    const removed = this.host.state.removeChatNote(id);
    chatBridge.removeSearchNote(id);
    if (removed) this.refresh();
  }

  /** Fold an authoritative reaction broadcast into loaded/search notes. */
  onReaction(input: ChatReactionInput): void {
    if (!(REACTION_EMOJIS as readonly string[]).includes(input.emoji)) return;
    const st = this.host.state;
    const fromMe = !!st.meId && input.from === st.meId;
    const note = st.findChatNote(input.target);
    if (note) {
      note.reactions = applyReactionState(
        note.reactions,
        input.emoji,
        input.add,
        fromMe,
        input.count
      );
      this.refresh();
    }
    const searchView = chatBridge.searchResults().find((n) => n.id === input.target);
    if (searchView) {
      chatBridge.patchSearchNote(input.target, {
        reactions: applyReactionState(
          searchView.reactions,
          input.emoji,
          input.add,
          fromMe,
          input.count
        ),
      });
    }
  }

  /** Send an edit for an own sent public note (broadcast reconciles). */
  editMessage(id: string, text: string): boolean {
    const st = this.host.state;
    const v = text.trim();
    const note = st.findChatNote(id);
    const view = chatBridge.searchResults().find((n) => n.id === id);
    const isOwnSent = note
      ? note.me && note.status === "sent"
      : !!view && view.me && view.status === "sent";
    if (!isOwnSent) return false;
    const hasAttachment = !!(note?.attachment ?? view?.attachment);
    if (!v && !hasAttachment) {
      this.host.toast(
        "A note needs some text — add a caption before saving",
        PALETTE.brass
      );
      return false;
    }
    if (typeof this.host.conn.sendChatEdit !== "function") return false;
    this.host.conn.sendChatEdit(id, v);
    return true;
  }

  /** Send a delete for an own sent note. */
  deleteMessage(id: string): boolean {
    const st = this.host.state;
    const note = st.findChatNote(id);
    const view = chatBridge.searchResults().find((n) => n.id === id);
    const isOwnSent = note
      ? note.me && note.status === "sent"
      : !!view && view.me && view.status === "sent";
    if (!isOwnSent) return false;
    if (typeof this.host.conn.sendChatDelete !== "function") return false;
    this.host.conn.sendChatDelete(id);
    return true;
  }

  /** Toggle a palette reaction (`add` omitted = derive from current mine). */
  toggleReaction(id: string, emoji: string, add?: boolean): boolean {
    const palette = REACTION_EMOJIS as readonly string[];
    if (!palette.includes(emoji)) return false;
    let nextAdd = add;
    if (nextAdd === undefined) {
      const note = this.host.state.findChatNote(id);
      const view = chatBridge.searchResults().find((n) => n.id === id);
      const reactions = note?.reactions ?? view?.reactions ?? [];
      nextAdd = !reactions.some((r) => r.emoji === emoji && r.mine);
    }
    if (typeof this.host.conn.sendReaction !== "function") return false;
    this.host.conn.sendReaction(id, emoji, !!nextAdd);
    return true;
  }

  /** Correlated rejection: mark the optimistic note failed (keeps it visible). */
  onFailed(id: string, code: string, message: string): string | null {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status === "sent") return null;
    note.status = "failed";
    note.error = friendlyChatError(code, message);
    this.refresh();
    return note.error;
  }

  /** Retry a failed own note with the same stable id (server dedupes). */
  retry(id: string): boolean {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status !== "failed") return false;
    if (chatBridge.moderationBlocked()) {
      note.error = "Not sent — you're timed out until your timeout ends";
      this.refresh();
      return false;
    }
    if (note.kind === "region") {
      const here = this.host.regionAt(st.meX, st.meY);
      if (!here || here.id !== note.room) {
        note.error = friendlyChatError("not_in_region", "");
        this.refresh();
        return false;
      }
    }
    const isGroupWhisper =
      note.kind === "whisper" && !!note.groupId && (note.wireTargets?.length ?? 0) > 0;
    if (note.kind === "whisper" && !isGroupWhisper && !note.wireTarget) return false;
    note.status = "pending";
    delete note.error;
    note.ts = Date.now();
    this.refresh();
    if (isGroupWhisper) {
      this.host.conn.sendWhisperGroup(
        note.wireTargets ?? [],
        note.text,
        note.id,
        note.groupId ?? "",
        { replyTo: note.replyTo, attachment: note.attachment?.id }
      );
    } else if (note.kind === "whisper") {
      this.host.conn.sendWhisper(note.wireTarget ?? "", note.text, note.id, {
        replyTo: note.replyTo,
        attachment: note.attachment?.id,
      });
    } else {
      this.host.conn.sendChat(
        note.kind,
        note.text,
        note.id,
        note.attachment?.id ?? "",
        note.replyTo ?? ""
      );
    }
    return true;
  }

  /** Roll back a failed/interrupted note (optimistic ghost cleanup). */
  discard(id: string): boolean {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status === "sent") return false;
    const removed = st.removeChatNote(id);
    if (removed) this.refresh();
    return removed;
  }

  /** Refresh the active ledger tab from state (region derives from position;
   * `Messages` shows only the active isolated thread), ensure history loads,
   * and sync typing + pagination UI. */
  refresh(): void {
    const st = this.host.state;
    const tab = chatBridge.activeTab();
    if (tab === "region") {
      const here = this.host.regionAt(st.meX, st.meY);
      chatBridge.setNotes(here ? st.regionNotes(here.id) : []);
    } else if (tab === "whisper") {
      const threadKey = st.activeThreadKey;
      if (threadKey) {
        const thread = this.ensureThread(st, threadKey);
        if (chatBridge.ledgerOpen() && thread.unread > 0) {
          thread.unread = 0;
          this.syncDmInbox();
        }
        chatBridge.setNotes(thread.notes);
      } else {
        chatBridge.setNotes([]);
      }
    } else {
      chatBridge.setNotes(st.chat[tab]);
    }
    this.syncTypingUi();
    this.ensureHistoryLoaded();
    this.syncHistoryUi();
  }

  /** Send to the active channel/thread with a stable id, optional image and replyTo. */
  send(text: string, attachment?: AttachmentWire, replyTo = ""): void {
    const v = text.trim();
    const att = attachment ? parseAttachmentWire(attachment) : undefined;
    if (attachment && !att) {
      this.host.toast("That image attachment is invalid", PALETTE.brass);
      return;
    }
    if (!v && !att) return;
    if (chatBridge.moderationBlocked()) {
      this.host.toast(
        chatBridge.moderationReason() || "Timed out — chat is locked until your timeout ends",
        PALETTE.brass
      );
      return;
    }
    if (this.host.conn.isLive && !this.host.conn.isLive()) {
      this.host.toast("Chat paused while disconnected — your note wasn't sent", PALETTE.brass);
      return;
    }
    const st = this.host.state;
    const tab = chatBridge.activeTab();
    if (tab === "everyone") {
      this.host.toast("World chat is disabled — use Here or Messages", PALETTE.brass);
      return;
    }
    if (tab === "nearby") {
      const peers = st.meId ? st.scopeOf.get(st.meId)?.size ?? 0 : 0;
      if (peers === 0) {
        this.host.toast("No one is nearby yet — walk closer or enter a room", PALETTE.brass);
        return;
      }
    }
    const cleanReply = replyTo.trim().slice(0, 64);
    const id = newMessageId(tab === "whisper" ? "w" : "m");
    const ts = Date.now();
    const base = {
      id,
      ts,
      status: "pending" as const,
      me: true,
      who: st.meName,
      username: st.meUsername || undefined,
      hue: st.meHue,
      ...(att ? { attachment: { ...att } } : {}),
      ...(cleanReply ? { replyTo: cleanReply } : {}),
    };
    if (tab === "region") {
      const here = this.host.regionAt(st.meX, st.meY);
      if (!here) {
        this.host.toast("The open floor has no channel — walk into a region", PALETTE.brass);
        return;
      }
      const note: ChatNote = { ...base, kind: "region", text: v, room: here.id };
      st.pushChat(note);
      this.refresh();
      this.host.onMapBubble?.(note);
      this.host.conn.sendChat("region", v, id, att?.id ?? "", cleanReply);
    } else if (tab === "whisper") {
      const groupTargets = st.whisperTargets;
      if (groupTargets.length > 0) {
        const groupId = st.whisperGroupId ?? newMessageId("g");
        st.whisperGroupId = groupId;
        const threadKey = `group:${groupId}`;
        st.activeThreadKey = threadKey;
        chatBridge.setActiveThreadKey(threadKey);
        const names = groupTargets.map((handle) => {
          const member = chatBridge.directory().find((u) => u.username === handle);
          const peer = [...st.participants.values()].find((p) => p.username === handle);
          return member?.name ?? peer?.name ?? `@${handle}`;
        });
        const members = st.meUsername
          ? [...new Set([st.meUsername.toLowerCase(), ...groupTargets])].sort()
          : [...groupTargets];
        const note: ChatNote = {
          ...base,
          kind: "whisper",
          text: v,
          to: names.join(", "),
          wireTargets: [...groupTargets],
          groupId,
          members,
          threadKey,
        };
        st.pushChat(note);
        const thread = this.ensureThread(st, threadKey, members);
        thread.isGroup = true;
        thread.members = members;
        thread.notes.push(note);
        thread.lastText = v;
        thread.lastWho = st.meName;
        thread.lastHue = st.meHue;
        thread.lastTs = ts;
        thread.lastHasAttachment = !!att;
        this.syncDmInbox();
        this.refresh();
        this.host.conn.sendWhisperGroup(groupTargets, v, id, groupId, {
          replyTo: cleanReply,
          attachment: att?.id,
        });
        return;
      }
      const raw = st.whisperTo;
      const peer = raw ? st.participantById(raw) : undefined;
      const member = raw ? chatBridge.directory().find((u) => u.username === raw) : undefined;
      const handle =
        peer?.username ?? member?.username ?? (raw && !peer ? normalizeMemberHandle(raw) : null);
      const target = peer?.id ?? handle;
      const toName = peer?.name ?? member?.name ?? (handle ? `@${handle}` : null);
      if (!target || !toName) {
        this.host.toast("Choose a colleague first in Messages", PALETTE.brass);
        return;
      }
      const threadKey =
        handle && st.meUsername
          ? this.canonicalDmKey(st.meUsername, handle)
          : st.activeThreadKey || "";
      const members =
        handle && st.meUsername ? [st.meUsername.toLowerCase(), handle.toLowerCase()].sort() : [];
      const note: ChatNote = {
        ...base,
        kind: "whisper",
        text: v,
        to: toName,
        wireTarget: target,
        ...(threadKey ? { threadKey } : {}),
        ...(members.length ? { members } : {}),
      };
      st.pushChat(note);
      if (threadKey) {
        st.activeThreadKey = threadKey;
        chatBridge.setActiveThreadKey(threadKey);
        const thread = this.ensureThread(st, threadKey, members);
        thread.notes.push(note);
        thread.lastText = v;
        thread.lastWho = st.meName;
        thread.lastHue = st.meHue;
        thread.lastTs = ts;
        thread.lastHasAttachment = !!att;
        this.syncDmInbox();
      }
      this.refresh();
      this.host.conn.sendWhisper(target, v, id, {
        replyTo: cleanReply,
        attachment: att?.id,
      });
    } else {
      const note: ChatNote = { ...base, kind: tab, text: v };
      st.pushChat(note);
      this.refresh();
      this.host.onMapBubble?.(note);
      this.host.conn.sendChat(tab, v, id, att?.id ?? "", cleanReply);
    }
  }
}
