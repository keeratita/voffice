// Framework-light chat channel adapter for the office UI controller.
//
// The Angular app-chat owns the ledger; this module keeps the imperative
// send/echo/ack/failure/region routing contract in one cohesive unit.
// Reliability: every outgoing note carries a stable client id and starts
// pending; the server's chat-ack reconciles timestamp + sent (or offline
// queued), and correlated errors flip that note to failed with retry/discard.

import {
  chatBridge,
  type ChatDirectoryUser,
  type ChatTab,
  type DmThreadView,
  normalizeMemberHandle,
} from "../app/chat-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import type { Region } from "../map";
import {
  CHAT_ERRORS,
  applyReactionState,
  friendlyChatError,
  newMessageId,
  parseAttachmentWire,
  textMentionsUser,
} from "../messages";
import { isDoNotDisturb } from "../presence";
import type { ChatNote, ClientState } from "../state";
import {
  LIMITS,
  REACTION_EMOJIS,
  type AttachmentWire,
  type ChatOutPayload,
  type DmThreadWire,
} from "../wire";
import {
  buildDmInboxViews,
  ensureDmThread,
  mergeDmThreadHistory,
  resolvePersonLabel,
  updateDmThreadTail,
} from "./chat-dm-store";
import { TypingTracker, type TypingClock } from "./chat-typing";
import {
  canonicalDmKey as buildCanonicalDmKey,
  parseWireNote,
  parseWireReactions,
  THREAD_NOTE_CAP,
} from "./chat-wire";
import { CHAT_CHANNEL_MESSAGES, OFFICE_ERRORS, OFFICE_NOTIFICATIONS } from "./officeMessages";

export interface ChatHistoryPageInput {
  channel: "everyone" | "region";
  room: string;
  items: ChatOutPayload[];
  hasMore: boolean;
  nextBeforeTs: number;
  nextBeforeSeq: number;
}

export interface DmHistoryPageInput {
  threadKey: string;
  members: string[];
  items: ChatOutPayload[];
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

export interface ChatSearchResultsInput {
  channel: "everyone" | "region";
  room: string;
  threadKey?: string;
  query: string;
  items: ChatOutPayload[];
  truncated: boolean;
}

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

/** Narrow bridge surface consumed by ChatChannel so unit tests can inject a fake. */
export interface ChatBridgePort {
  activeTab(): ChatTab;
  ledgerOpen(): boolean;
  directory(): readonly ChatDirectoryUser[];
  tabUnread(): { everyone: number; nearby: number; region: number; whisper: number };
  setTabUnread(next: { everyone: number; nearby: number; region: number; whisper: number }): void;
  setDmThreads(views: DmThreadView[]): void;
  setTypingUsers(names: string[]): void;
  setHistoryState(hasMore: boolean, loading: boolean): void;
  searchOpen(): boolean;
  searchQuery(): string;
  searchResults(): readonly ChatNote[];
  setSearchResults(notes: ChatNote[], query: string, truncated: boolean): void;
  setSearchLoading(loading: boolean): void;
  patchSearchNote(id: string, patch: Partial<ChatNote>): void;
  removeSearchNote(id: string): void;
  sendBlocked(): boolean;
  moderationBlocked(): boolean;
  moderationReason(): string;
  firstUnreadId(): string | null;
  setFirstUnreadId(id: string | null): void;
  bumpUnread(tab: "everyone" | "nearby" | "region" | "whisper"): void;
  setActiveThreadKey(key: string | null): void;
  setNotes(notes: readonly ChatNote[]): void;
}

const DEFAULT_CHAT_BRIDGE_PORT: ChatBridgePort = {
  activeTab: () => chatBridge.activeTab(),
  ledgerOpen: () => chatBridge.ledgerOpen(),
  directory: () => chatBridge.directory(),
  tabUnread: () => chatBridge.tabUnread(),
  setTabUnread: (next) => chatBridge.tabUnread.set(next),
  setDmThreads: (views) => chatBridge.setDmThreads(views),
  setTypingUsers: (names) => chatBridge.setTypingUsers(names),
  setHistoryState: (hasMore, loading) => chatBridge.setHistoryState(hasMore, loading),
  searchOpen: () => chatBridge.searchOpen(),
  searchQuery: () => chatBridge.searchQuery(),
  searchResults: () => chatBridge.searchResults(),
  setSearchResults: (notes, query, truncated) =>
    chatBridge.setSearchResults(notes, query, truncated),
  setSearchLoading: (loading) => chatBridge.setSearchLoading(loading),
  patchSearchNote: (id, patch) => chatBridge.patchSearchNote(id, patch),
  removeSearchNote: (id) => chatBridge.removeSearchNote(id),
  sendBlocked: () => chatBridge.sendBlocked(),
  moderationBlocked: () => chatBridge.moderationBlocked(),
  moderationReason: () => chatBridge.moderationReason(),
  firstUnreadId: () => chatBridge.firstUnreadId(),
  setFirstUnreadId: (id) => chatBridge.setFirstUnreadId(id),
  bumpUnread: (tab) => chatBridge.bumpUnread(tab),
  setActiveThreadKey: (key) => chatBridge.setActiveThreadKey(key),
  setNotes: (notes) => chatBridge.setNotes([...notes]),
};

function pushThreadNote(thread: { notes: ChatNote[] }, note: ChatNote): void {
  thread.notes.push(note);
  if (thread.notes.length > THREAD_NOTE_CAP) thread.notes.shift();
}

export interface ChatChannelHost {
  state: ClientState;
  conn: Connection;
  toast(text: string, hue: string): void;
  regionAt(x: number, y: number): Region | null;
  alertChat?(kind: "mention" | "whisper", note: ChatNote): void;
  onMapBubble?(note: ChatNote): void;
  bridge?: ChatBridgePort;
  typingClock?: TypingClock;
}

export class ChatChannel {
  private readonly host: ChatChannelHost;
  private readonly bridge: ChatBridgePort;
  private readonly history = new Map<string, HistoryEntry>();
  private readonly typing: TypingTracker;

  constructor(host: ChatChannelHost) {
    this.host = host;
    this.bridge = host.bridge ?? DEFAULT_CHAT_BRIDGE_PORT;
    this.typing = new TypingTracker(() => this.syncTypingUi(), host.typingClock);
  }

  private historyKey(channel: "everyone" | "region" | "dm", room: string): string {
    if (channel === "dm") return `dm:${room}`;
    return channel === "everyone" ? "everyone" : `region:${room}`;
  }

  canonicalDmKey(a: string, b: string): string {
    return buildCanonicalDmKey(a, b);
  }

  private isOwnSentNote(id: string): {
    ok: boolean;
    note?: ChatNote;
    view?: ChatNote;
  } {
    const note = this.host.state.findChatNote(id);
    const view = this.bridge.searchResults().find((n) => n.id === id);
    const ok = note ? note.me && note.status === "sent" : !!view && view.me && view.status === "sent";
    return { ok, note, view };
  }

  syncDmInbox(): void {
    const { views, totalUnread } = buildDmInboxViews(this.host.state, this.bridge.directory());
    this.bridge.setDmThreads(views);
    const cur = this.bridge.tabUnread();
    if (cur.whisper !== totalUnread) {
      this.bridge.setTabUnread({ ...cur, whisper: totalUnread });
    }
  }

  onDmThreads(rawThreads: readonly DmThreadWire[]): void {
    const st = this.host.state;
    for (const raw of rawThreads) {
      if (!raw.thread_key) continue;
      const members = raw.members.filter((m) => !!m);
      const thread = ensureDmThread(st, raw.thread_key, members);
      thread.isGroup = !!raw.is_group || raw.thread_key.startsWith("group:");
      if (members.length > 0) thread.members = members;
      thread.lastText = raw.last_text || thread.lastText;
      thread.lastWho = raw.last_who || thread.lastWho;
      thread.lastUsername = raw.last_username || thread.lastUsername;
      thread.lastHue = raw.last_hue || thread.lastHue;
      thread.lastTs = Number.isFinite(raw.last_ts)
        ? Math.max(thread.lastTs, raw.last_ts)
        : thread.lastTs;
      thread.lastHasAttachment = !!raw.last_has_attachment;
    }
    this.syncDmInbox();
  }

  onDmHistoryPage(page: DmHistoryPageInput): void {
    const st = this.host.state;
    const thread = ensureDmThread(st, page.threadKey, page.members);
    if (page.members.length > 0) thread.members = [...page.members];
    const parsed: ChatNote[] = [];
    for (let i = 0; i < page.items.length; i++) {
      const note = parseWireNote(page.items[i]!, "whisper", page.threadKey, st, i);
      if (note) {
        note.threadKey = page.threadKey;
        if (thread.isGroup) {
          note.groupId = page.threadKey.replace(/^group:/, "");
          note.members = [...thread.members];
        }
        parsed.push(note);
      }
    }
    mergeDmThreadHistory(thread, parsed);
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
    if (last) {
      updateDmThreadTail(
        thread,
        {
          text: last.text,
          who: last.who,
          hue: last.hue,
          ts: last.ts,
          hasAttachment: !!last.attachment,
        },
        { onlyIfNewer: true, keepUsername: true }
      );
    }
    this.syncDmInbox();
    if (this.bridge.activeTab() === "whisper" && st.activeThreadKey === page.threadKey) {
      this.refresh();
    }
  }

  onTyping(ev: TypingEventInput): void {
    if (ev.from === this.host.state.meId) return;
    this.typing.record(ev.from, ev.name, ev.scope, ev.threadKey, ev.typing);
  }

  syncTypingUi(): void {
    const tab = this.bridge.activeTab();
    const activeThread = this.host.state.activeThreadKey ?? "";
    this.bridge.setTypingUsers(this.typing.activeNamesFor(tab, activeThread));
  }

  sendTyping(typing: boolean): void {
    if (!this.typing.canSend(typing)) return;
    if (this.host.conn.isLive && !this.host.conn.isLive()) return;
    const tab = this.bridge.activeTab();
    if (tab === "region") {
      this.host.conn.sendTyping?.("region", typing);
    } else if (tab === "nearby") {
      this.host.conn.sendTyping?.("nearby", typing);
    } else if (tab === "whisper" && this.host.state.activeThreadKey) {
      this.host.conn.sendTyping?.("dm", typing, this.host.state.activeThreadKey);
    } else {
      return;
    }
    if (typing) this.typing.markSent();
  }

  resetHistory(): void {
    this.history.clear();
    this.typing.reset();
    this.bridge.setTypingUsers([]);
    this.bridge.setHistoryState(false, false);
  }

  onHistoryPage(page: ChatHistoryPageInput): void {
    const st = this.host.state;
    const channel = page.channel;
    if (channel !== "everyone" && channel !== "region") return;
    const room = channel === "region" ? (page.room ?? "") : "";
    if (channel === "region" && !room) return;
    const notes: ChatNote[] = [];
    for (const raw of page.items ?? []) {
      const note = parseWireNote(raw, channel, room, st, notes.length);
      if (note) notes.push(note);
    }
    if (channel === "region") {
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
    const active = this.bridge.activeTab();
    const here = this.host.regionAt(st.meX, st.meY)?.id ?? "";
    if (
      (channel === "everyone" && active === "everyone") ||
      (channel === "region" && active === "region" && here === room)
    ) {
      this.refresh();
    } else {
      this.syncHistoryUi();
    }
  }

  onSearchResults(page: ChatSearchResultsInput): void {
    if (!this.bridge.searchOpen()) return;
    const st = this.host.state;
    const q = this.bridge.searchQuery().trim();
    if (!q || page.query !== q) return;
    const threadKey = page.threadKey ?? "";
    if (!threadKey || this.bridge.activeTab() !== "whisper" || st.activeThreadKey !== threadKey) {
      return;
    }
    const notes: ChatNote[] = [];
    for (const raw of page.items ?? []) {
      const note = parseWireNote(raw, "whisper", threadKey, st, notes.length);
      if (note) notes.push(note);
    }
    this.bridge.setSearchResults(notes, page.query, !!page.truncated);
  }

  search(query: string): void {
    const q = query.trim();
    if (!q) {
      this.bridge.setSearchResults([], "", false);
      return;
    }
    const st = this.host.state;
    const tab = this.bridge.activeTab();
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
      this.bridge.setSearchResults(hits, q, false);
      return;
    }
    if (tab === "whisper" && st.activeThreadKey) {
      if (q.length > LIMITS.searchQueryMax || this.bridge.sendBlocked()) {
        this.bridge.setSearchResults([], q, false);
        return;
      }
      this.bridge.setSearchLoading(true);
      this.host.conn.sendChatSearch("everyone", q, { threadKey: st.activeThreadKey });
      return;
    }
    this.bridge.setSearchResults([], q, false);
  }

  loadOlder(): void {
    const tab = this.bridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab !== "whisper" || !threadKey) return;
    if (this.bridge.sendBlocked()) return;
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

  private ensureHistoryLoaded(): void {
    const tab = this.bridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab !== "whisper" || !threadKey) return;
    if (this.bridge.sendBlocked()) return;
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
    const tab = this.bridge.activeTab();
    const threadKey = this.host.state.activeThreadKey;
    if (tab === "whisper" && threadKey) {
      const entry = this.history.get(this.historyKey("dm", threadKey));
      if (entry) {
        hasMore = entry.hasMore;
        loading = entry.loading;
      }
    }
    this.bridge.setHistoryState(hasMore, loading);
  }

  onChat(note: ChatNote): void {
    const st = this.host.state;
    if (!note.id) note.id = newMessageId(note.kind === "whisper" ? "w" : "m");
    if (!Number.isFinite(note.ts) || note.ts <= 0) note.ts = Date.now();
    if (!note.status) note.status = "sent";
    if (note.kind === "region" && !note.room) {
      note.room = this.host.regionAt(st.meX, st.meY)?.id ?? "";
    }
    if (note.attachment) {
      const att = parseAttachmentWire(note.attachment);
      if (att) note.attachment = att;
      else delete note.attachment;
    }
    if (note.reactions) {
      const reactions = parseWireReactions(note.reactions);
      if (reactions.length) note.reactions = reactions;
      else delete note.reactions;
    }
    const existing = st.findChatNote(note.id);
    if (existing) {
      if (existing.status === "pending") {
        existing.status = "sent";
        existing.ts = note.ts;
        this.refresh();
      }
      return;
    }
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
        const thread = ensureDmThread(st, threadKey, note.members ?? []);
        if (!thread.notes.some((n) => n.id === note.id)) {
          pushThreadNote(thread, note);
        }
        updateDmThreadTail(thread, {
          text: note.text,
          who: note.who,
          username: note.username,
          hue: note.hue,
          ts: note.ts,
          hasAttachment: !!note.attachment,
        });
        const viewingThread =
          this.bridge.ledgerOpen() &&
          this.bridge.activeTab() === "whisper" &&
          st.activeThreadKey === threadKey;
        if (!viewingThread && !note.me) {
          thread.unread += 1;
          if (!this.bridge.firstUnreadId()) this.bridge.setFirstUnreadId(note.id);
        }
        this.syncDmInbox();
      }
    }
    const tabOf =
      note.kind === "everyone" || note.kind === "nearby" || note.kind === "region"
        ? note.kind
        : "whisper";
    const viewing =
      this.bridge.ledgerOpen() &&
      this.bridge.activeTab() === tabOf &&
      (tabOf !== "whisper" || (!!note.threadKey && st.activeThreadKey === note.threadKey));
    if (viewing) {
      this.refresh();
    } else if (tabOf !== "whisper") {
      if (!this.bridge.firstUnreadId()) this.bridge.setFirstUnreadId(note.id);
      this.bridge.bumpUnread(tabOf);
    }
    if (
      !note.me &&
      (note.kind === "nearby" || note.kind === "region") &&
      !this.bridge.ledgerOpen()
    ) {
      this.host.onMapBubble?.(note);
    }
    const alertsAllowed = !isDoNotDisturb(st.meStatus);
    if (note.kind === "whisper") {
      if (!viewing && alertsAllowed) {
        this.host.toast(
          note.groupId
            ? OFFICE_NOTIFICATIONS.groupWhisper(note.who)
            : OFFICE_NOTIFICATIONS.whisperedYou(note.who),
          note.hue
        );
        this.host.alertChat?.("whisper", note);
      }
    } else if (note.mentionsMe && alertsAllowed) {
      this.host.toast(OFFICE_NOTIFICATIONS.mentionedYou(note.who), note.hue);
      this.host.alertChat?.("mention", note);
    }
  }

  onAck(ack: ChatAckInput): boolean {
    const st = this.host.state;
    const note = st.findChatNote(ack.id);
    if (!note || !note.me || !Number.isFinite(ack.ts)) return false;
    if (note.status === "sent" && note.ts === ack.ts) return false;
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
            ? CHAT_CHANNEL_MESSAGES.groupWhisperSentOffline
            : CHAT_CHANNEL_MESSAGES.groupWhisperSent,
          st.meHue
        );
      } else {
        const whom = note.to ?? CHAT_CHANNEL_MESSAGES.themFallback;
        this.host.toast(
          ack.offline
            ? CHAT_CHANNEL_MESSAGES.whisperLeftOffline(whom)
            : CHAT_CHANNEL_MESSAGES.whisperDelivered(whom),
          st.meHue
        );
      }
    }
    return true;
  }

  onError(code: string, message: string): void {
    if (message.includes("search") || (code === "not_in_region" && this.bridge.searchOpen())) {
      this.bridge.setSearchLoading(false);
    }
  }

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
    this.bridge.patchSearchNote(edit.id, { text: edit.text, editedTs });
  }

  onDelete(id: string): void {
    const removed = this.host.state.removeChatNote(id);
    this.bridge.removeSearchNote(id);
    if (removed) this.refresh();
  }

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
    const searchView = this.bridge.searchResults().find((n) => n.id === input.target);
    if (searchView) {
      this.bridge.patchSearchNote(input.target, {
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

  editMessage(id: string, text: string): boolean {
    const v = text.trim();
    const { ok, note, view } = this.isOwnSentNote(id);
    if (!ok) return false;
    const hasAttachment = !!(note?.attachment ?? view?.attachment);
    if (!v && !hasAttachment) {
      this.host.toast(CHAT_CHANNEL_MESSAGES.editNeedsText, PALETTE.brass);
      return false;
    }
    if (typeof this.host.conn.sendChatEdit !== "function") return false;
    this.host.conn.sendChatEdit(id, v);
    return true;
  }

  deleteMessage(id: string): boolean {
    if (!this.isOwnSentNote(id).ok) return false;
    if (typeof this.host.conn.sendChatDelete !== "function") return false;
    this.host.conn.sendChatDelete(id);
    return true;
  }

  toggleReaction(id: string, emoji: string, add?: boolean): boolean {
    const palette = REACTION_EMOJIS as readonly string[];
    if (!palette.includes(emoji)) return false;
    let nextAdd = add;
    if (nextAdd === undefined) {
      const note = this.host.state.findChatNote(id);
      const view = this.bridge.searchResults().find((n) => n.id === id);
      const reactions = note?.reactions ?? view?.reactions ?? [];
      nextAdd = !reactions.some((r) => r.emoji === emoji && r.mine);
    }
    if (typeof this.host.conn.sendReaction !== "function") return false;
    this.host.conn.sendReaction(id, emoji, !!nextAdd);
    return true;
  }

  onFailed(id: string, code: string, message: string): string | null {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status === "sent") return null;
    note.status = "failed";
    note.error = friendlyChatError(code, message);
    this.refresh();
    return note.error;
  }

  retry(id: string): boolean {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status !== "failed") return false;
    if (this.bridge.moderationBlocked()) {
      note.error = CHAT_ERRORS.timedOut;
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

  discard(id: string): boolean {
    const st = this.host.state;
    const note = st.findChatNote(id);
    if (!note || !note.me || note.status === "sent") return false;
    const removed = st.removeChatNote(id);
    if (removed) this.refresh();
    return removed;
  }

  refresh(): void {
    const st = this.host.state;
    const tab = this.bridge.activeTab();
    if (tab === "region") {
      const here = this.host.regionAt(st.meX, st.meY);
      this.bridge.setNotes(here ? st.regionNotes(here.id) : []);
    } else if (tab === "whisper") {
      const threadKey = st.activeThreadKey;
      if (threadKey) {
        const thread = ensureDmThread(st, threadKey);
        if (this.bridge.ledgerOpen() && thread.unread > 0) {
          thread.unread = 0;
          this.syncDmInbox();
        }
        this.bridge.setNotes(thread.notes);
      } else {
        this.bridge.setNotes([]);
      }
    } else {
      this.bridge.setNotes(st.chat[tab]);
    }
    this.syncTypingUi();
    this.ensureHistoryLoaded();
    this.syncHistoryUi();
  }

  send(text: string, attachment?: AttachmentWire, replyTo = "", scopeOverride?: ChatTab): void {
    const v = text.trim();
    const att = attachment ? parseAttachmentWire(attachment) : undefined;
    if (attachment && !att) {
      this.host.toast(CHAT_CHANNEL_MESSAGES.invalidAttachment, PALETTE.brass);
      return;
    }
    if (!v && !att) return;
    if (this.bridge.moderationBlocked()) {
      this.host.toast(
        this.bridge.moderationReason() || OFFICE_ERRORS.chatTimedOutLocked,
        PALETTE.brass
      );
      return;
    }
    if (this.host.conn.isLive && !this.host.conn.isLive()) {
      this.host.toast(CHAT_CHANNEL_MESSAGES.pausedDisconnected, PALETTE.brass);
      return;
    }
    const st = this.host.state;
    const tab = scopeOverride ?? this.bridge.activeTab();
    if (tab === "everyone") {
      this.host.toast(CHAT_ERRORS.worldChatDisabled, PALETTE.brass);
      return;
    }
    if (tab === "nearby") {
      const peers = st.meId ? (st.scopeOf.get(st.meId)?.size ?? 0) : 0;
      if (peers === 0) {
        this.host.toast(CHAT_ERRORS.noOneNearby, PALETTE.brass);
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
        this.host.toast(CHAT_CHANNEL_MESSAGES.openFloorNoChannel, PALETTE.brass);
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
        this.bridge.setActiveThreadKey(threadKey);
        const names = groupTargets.map(
          (handle) =>
            resolvePersonLabel(handle, this.bridge.directory(), st.participants.values(), st.meHue)
              .name
        );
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
        const thread = ensureDmThread(st, threadKey, members);
        thread.isGroup = true;
        thread.members = members;
        pushThreadNote(thread, note);
        updateDmThreadTail(
          thread,
          { text: v, who: st.meName, hue: st.meHue, ts, hasAttachment: !!att },
          { keepUsername: true }
        );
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
      const member = raw ? this.bridge.directory().find((u) => u.username === raw) : undefined;
      const handle =
        peer?.username ?? member?.username ?? (raw && !peer ? normalizeMemberHandle(raw) : null);
      const target = peer?.id ?? handle;
      const toName = peer?.name ?? member?.name ?? (handle ? `@${handle}` : null);
      if (!target || !toName) {
        this.host.toast(CHAT_CHANNEL_MESSAGES.chooseColleagueFirst, PALETTE.brass);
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
        this.bridge.setActiveThreadKey(threadKey);
        const thread = ensureDmThread(st, threadKey, members);
        pushThreadNote(thread, note);
        updateDmThreadTail(
          thread,
          { text: v, who: st.meName, hue: st.meHue, ts, hasAttachment: !!att },
          { keepUsername: true }
        );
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
