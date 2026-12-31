import { computed, InjectionToken, signal } from "@angular/core";
import { loadChatPreferences, saveChatPreferences } from "../chatPrefs";
import { type ConnectionPhase, type ConnectionStatus, connectionPausedLabel } from "../connection";
import {
  type NotificationState,
  notificationPermission,
  requestNotificationPermission,
} from "../notifications";
import type { ChatMessageStatus, ChatNote } from "../state";
import type { AttachmentWire, ChatReactionWire } from "../wire";
import { CHAT_ERRORS } from "./chat/chat-messages";

export type ChatTab = "everyone" | "nearby" | "region" | "whisper";

/** A colleague from GET /members, used to address whispers while offline. */
export interface ChatDirectoryUser {
  username: string;
  name: string;
  hue: string;
  online: boolean;
}

/** Durable username shape (mirrors server normalize_username: 3–15). */
export const MEMBER_HANDLE = /^[a-z0-9][a-z0-9._-]{2,14}$/;

/** Canonical lowercase username from raw/@handle input, or null if invalid. */
export function normalizeMemberHandle(raw: string): string | null {
  const handle = raw.trim().replace(/^@/, "").toLowerCase();
  return MEMBER_HANDLE.test(handle) ? handle : null;
}

export type ChatDirectoryPhase = "idle" | "loading" | "ready" | "error";
export type WhisperPresence = "online" | "offline";

export interface ChatNoteView {
  /** Stable per-note DOM identity so append-only updates preserve nodes. */
  key: number;
  /** Stable wire/client message id (retries reuse it; dedupe across peers). */
  id: string;
  /** Server epoch-ms timestamp (local send time while pending). */
  ts: number;
  /** Delivery lifecycle: pending → sent/failed (incoming notes are sent). */
  status: ChatMessageStatus;
  error?: string;
  kind: ChatTab;
  me: boolean;
  who: string;
  hue: string;
  text: string;
  to?: string;
  from?: string;
  offline?: boolean;
  /** Inbound note directly @mentions the signed-in user. */
  mentionsMe?: boolean;
  /** Group-whisper thread id + durable member handles. */
  groupId?: string;
  members?: string[];
  /** Durable author handle (history/search own-message checks). */
  username?: string;
  /** Last-edit epoch-ms (absent/0 = never edited). */
  editedTs?: number;
  /** Aggregated reactions (palette order). */
  reactions?: ChatReactionWire[];
  /** Attached image metadata. */
  attachment?: AttachmentWire;
  /** Canonical DM thread key (`dm:a:b` or `group:<id>`). */
  threadKey?: string;
  /** Optional parent message id for quote-replies. */
  replyTo?: string;
}

/** Inbox summary row for the `Messages` tab. */
export interface DmThreadView {
  threadKey: string;
  isGroup: boolean;
  members: string[];
  title: string;
  hue: string;
  online: boolean;
  lastText: string;
  lastWho: string;
  lastTs: number;
  lastHasAttachment: boolean;
  unread: number;
}

export interface ReplyDraft {
  id: string;
  who: string;
  text: string;
}

export interface WhisperGroupMember {
  username: string;
  name: string;
  hue: string;
}

export interface ChatReplyGroup {
  groupId: string;
  members: string[];
}

export interface ChatHandlers {
  /** Refresh the feed after the ledger was opened (the HUD reads ClientState). */
  open(): void;
  /** Refresh the feed after a tab change. */
  selectTab(tab: ChatTab): void;
  /** Deliver a trimmed composer message on the active channel (optional image + reply). */
  send(text: string, attachment?: AttachmentWire, replyTo?: string): void;
  /** Edit an own sent note. */
  editMessage?(id: string, text: string): void;
  /** Delete an own sent note. */
  deleteMessage?(id: string): void;
  /** Toggle a palette reaction on a note. */
  reaction?(id: string, emoji: string, add: boolean): void;
  /** Request retained-history search for the active channel/thread. */
  search?(query: string): void;
  /** Validate/upload a picked image (DM or ephemeral Here). */
  uploadAttachment?(
    file: File,
    scope?: "dm" | "ephemeral",
    signal?: AbortSignal
  ): Promise<AttachmentWire>;
  /** Clear the active whisper addressee. */
  clearWhisper(): void;
  /** Refresh the colleague directory (GET /members handled by the HUD). */
  refreshDirectory?(): void;
  /** Address a whisper to a durable member username (online or offline). */
  whisperMember?(username: string): void;
  /** Start a directory-selected group DM with durable recipient handles. */
  whisperGroup?(usernames: string[]): void;
  /** Reply to an incoming whisper identified by its wire sender id/handle. */
  replyWhisper?(from: string | undefined, who: string, group?: ChatReplyGroup): void;
  /** Open an isolated DM / Group DM thread from the inbox. */
  selectThread?(threadKey: string): void;
  /** Close the isolated thread and return to the inbox list. */
  backToInbox?(): void;
  /** Refresh the persisted DM thread list from the server. */
  refreshDmThreads?(): void;
  /** Emit throttled typing cue for the active channel/thread. */
  typing?(typing: boolean): void;
  /** Send a `/` quick-chat message straight to `Here` (`Region`/`Nearby`). */
  sendQuickChat?(text: string): void;
  /** Retry a failed own note with its stable id (pending again). */
  retryMessage?(id: string): void;
  /** Roll back / remove a failed own note from the feed. */
  discardMessage?(id: string): void;
  /** Request the next older bounded-history page for the active DM thread. */
  loadOlderHistory?(): void;
}

/**
 * Bridge between the Angular chat ledger and the runtime chat controller.
 * Angular owns the ledger/bubble DOM, roving tabs, focus,
 * unread badge and append-only feed rendering; the HUD stays the authority for
 * ClientState chat history, connection sends and notices and feeds snapshots
 * into these signals.
 */
export class ChatBridge {
  readonly officeVisible = signal(false);
  /** Lowest-rank guest — Here only, no persistent Messages DMs. */
  readonly guest = signal(false);
  readonly ledgerOpen = signal(false);
  /** World Chat (`everyone`) is no longer used; default to `Here`. */
  readonly activeTab = signal<ChatTab>("nearby");
  /** Unread counts per channel; reset when that channel is viewed. */
  readonly tabUnread = signal<Record<ChatTab, number>>({
    everyone: 0,
    nearby: 0,
    region: 0,
    whisper: 0,
  });
  readonly unread = computed(() => {
    const counts = this.tabUnread();
    return counts.nearby + counts.region + counts.whisper;
  });
  readonly whisperUnread = computed(() => this.tabUnread().whisper > 0);
  /** Counts-only `@mention` flag while the ledger is closed. */
  readonly mentionUnread = signal(false);
  /** `Messages` thread inbox summaries + active isolated thread key. */
  readonly dmThreads = signal<DmThreadView[]>([]);
  readonly activeThreadKey = signal<string | null>(null);
  /** Active quote-reply draft, typing indicators, unread divider & `/` bar. */
  readonly replyingTo = signal<ReplyDraft | null>(null);
  readonly typingUsers = signal<string[]>([]);
  readonly firstUnreadId = signal<string | null>(null);
  readonly quickChatOpen = signal(false);
  readonly whisperName = signal<string | null>(null);
  /** Presence snapshot for the active whisper addressee when known. */
  readonly whisperStatus = signal<WhisperPresence | null>(null);
  /** Durable @handle of the active whisper addressee when known. */
  readonly whisperHandle = signal<string | null>(null);
  /** Active group-whisper recipients (empty for single/picker mode). */
  readonly whisperGroupMembers = signal<WhisperGroupMember[]>([]);
  readonly whisperGroupId = signal<string | null>(null);
  /** Colleague directory powering the Whispers recipient picker. */
  readonly directory = signal<ChatDirectoryUser[]>([]);
  readonly directoryPhase = signal<ChatDirectoryPhase>("idle");
  /** Current room's display name/id, or null on the open floor. */
  readonly roomName = signal<string | null>(null);
  readonly roomId = signal<string | null>(null);
  /** Contextual rail reach counts + current pod lock state. */
  readonly nearbyCount = signal(0);
  readonly regionCount = signal(0);
  readonly everyoneCount = signal(0);
  readonly podLocked = signal(false);
  readonly notes = signal<ChatNoteView[]>([]);
  /** Incremented when the runtime HUD (e.g. startWhisper) asks for composer focus. */
  readonly composerFocusTick = signal(0);
  /** Transport lifecycle published by the HUD (default live so standalone
   * component tests and pre-connect previews keep the composer usable). */
  readonly connectionPhase = signal<ConnectionPhase>("live");
  readonly connectionAttempt = signal(0);
  /** Own communications timeout pauses composer sends even while live. */
  readonly moderationBlocked = signal(false);
  readonly moderationReason = signal("");
  /** Sending is paused until the server's welcome lands on a socket (or while timed out). */
  readonly sendBlocked = computed(
    () => this.connectionPhase() !== "live" || this.moderationBlocked()
  );
  /** Detailed reason for the paused composer strip/accessibility copy. */
  readonly sendPausedReason = computed(() =>
    this.moderationBlocked()
      ? this.moderationReason() || CHAT_ERRORS.timedOutChatLocked
      : connectionPausedLabel({
          phase: this.connectionPhase(),
          attempt: this.connectionAttempt(),
        })
  );
  /** Pagination state for the active viewed channel. */
  readonly historyHasMore = signal(false);
  readonly historyLoading = signal(false);
  /** Ledger search state: query, results, loading/truncated. */
  readonly searchOpen = signal(false);
  readonly searchQuery = signal("");
  readonly searchResults = signal<ChatNoteView[]>([]);
  readonly searchLoading = signal(false);
  readonly searchTruncated = signal(false);
  /** Local chat prefs: alert sound + opt-in browser notifications. */
  private readonly initialPrefs = loadChatPreferences();
  readonly soundEnabled = signal(this.initialPrefs.soundEnabled);
  readonly notifyPermission = signal<NotificationState>(notificationPermission());
  readonly notifyEnabled = signal(
    this.initialPrefs.notifyEnabled && notificationPermission() === "granted"
  );

  private handlers: Partial<ChatHandlers> = {};
  private readonly noteKeys = new WeakMap<ChatNote, number>();
  private readonly searchKeys = new Map<string, number>();
  private nextNoteKey = 1;

  register(handlers: Partial<ChatHandlers>): void {
    this.handlers = handlers;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  setGuest(guest: boolean): void {
    this.guest.set(guest);
    if (guest) {
      this.whisperName.set(null);
      this.whisperGroupMembers.set([]);
      this.whisperGroupId.set(null);
      this.whisperStatus.set(null);
      this.whisperHandle.set(null);
      this.activeThreadKey.set(null);
      if (this.activeTab() === "whisper") {
        this.activeTab.set(this.roomName() !== null ? "region" : "nearby");
      }
    }
  }

  private viewFor(note: ChatNote, key: number): ChatNoteView {
    return {
      key,
      id: note.id,
      ts: note.ts,
      status: note.status,
      error: note.error,
      kind: note.kind,
      me: note.me,
      who: note.who,
      hue: note.hue,
      text: note.text,
      to: note.to,
      from: note.from,
      offline: note.offline,
      mentionsMe: note.mentionsMe,
      groupId: note.groupId,
      members: note.members,
      username: note.username,
      editedTs: note.editedTs,
      reactions: note.reactions ? note.reactions.map((r) => ({ ...r })) : undefined,
      attachment: note.attachment ? { ...note.attachment } : undefined,
      threadKey: note.threadKey,
      replyTo: note.replyTo,
    };
  }

  setNotes(notes: readonly ChatNote[]): void {
    this.notes.set(notes.map((note) => this.viewFor(note, this.keyFor(note))));
  }

  private searchKeyFor(id: string): number {
    let key = this.searchKeys.get(id);
    if (key === undefined) {
      key = this.nextNoteKey++;
      this.searchKeys.set(id, key);
      if (this.searchKeys.size > 500) {
        // histories are bounded to ≤30 hits; recycle old ids opportunistically
        const first = this.searchKeys.keys().next().value;
        if (first !== undefined) this.searchKeys.delete(first);
      }
    }
    return key;
  }

  /** Publish server/local search results for the echoed query. */
  setSearchResults(notes: readonly ChatNote[], query: string, truncated: boolean): void {
    this.searchResults.set(notes.map((note) => this.viewFor(note, this.searchKeyFor(note.id))));
    this.searchQuery.set(query);
    this.searchTruncated.set(truncated);
    this.searchLoading.set(false);
  }

  setSearchLoading(loading: boolean): void {
    this.searchLoading.set(loading);
  }

  patchSearchNote(id: string, patch: Partial<ChatNoteView>): void {
    this.searchResults.update((list) =>
      list.map((note) => (note.id === id ? { ...note, ...patch } : note))
    );
  }

  removeSearchNote(id: string): void {
    this.searchResults.update((list) => list.filter((note) => note.id !== id));
  }

  openSearch(): void {
    this.searchOpen.set(true);
    this.searchQuery.set("");
    this.searchResults.set([]);
    this.searchTruncated.set(false);
    this.searchLoading.set(false);
  }

  closeSearch(): void {
    this.searchOpen.set(false);
    this.searchQuery.set("");
    this.searchResults.set([]);
    this.searchTruncated.set(false);
    this.searchLoading.set(false);
  }

  setSearchQuery(query: string): void {
    this.searchQuery.set(query);
  }

  setWhisper(
    name: string | null,
    opts?: { status?: WhisperPresence | null; username?: string | null }
  ): void {
    this.whisperGroupMembers.set([]);
    this.whisperGroupId.set(null);
    this.whisperName.set(name);
    if (name === null) {
      this.whisperStatus.set(null);
      this.whisperHandle.set(null);
      return;
    }
    this.whisperStatus.set(opts?.status ?? null);
    this.whisperHandle.set(opts?.username ?? null);
  }

  /** Show the active group conversation (durable members + thread id). */
  setWhisperGroup(members: readonly WhisperGroupMember[], groupId: string | null): void {
    const cleaned = members
      .map((member) => ({
        username: member.username,
        name: member.name,
        hue: member.hue,
      }))
      .filter((member) => member.username);
    this.whisperGroupMembers.set(cleaned);
    this.whisperGroupId.set(groupId);
    this.whisperStatus.set(null);
    this.whisperHandle.set(null);
    this.whisperName.set(cleaned.length > 0 ? cleaned.map((m) => m.name).join(", ") : null);
  }

  setDirectory(users: readonly ChatDirectoryUser[]): void {
    this.directory.set(users.map((u) => ({ ...u })));
    this.directoryPhase.set("ready");
  }

  setDirectoryLoading(): void {
    this.directoryPhase.set("loading");
  }

  setDirectoryError(): void {
    this.directoryPhase.set("error");
  }

  setRoomName(name: string | null, roomId: string | null = null): void {
    this.roomName.set(name);
    this.roomId.set(roomId);
  }

  setReachCounts(counts: {
    everyone?: number;
    nearby?: number;
    region?: number;
    podLocked?: boolean;
  }): void {
    if (counts.everyone !== undefined) this.everyoneCount.set(counts.everyone);
    if (counts.nearby !== undefined) this.nearbyCount.set(counts.nearby);
    if (counts.region !== undefined) this.regionCount.set(counts.region);
    if (counts.podLocked !== undefined) this.podLocked.set(counts.podLocked);
  }

  setConnection(status: ConnectionStatus): void {
    this.connectionPhase.set(status.phase);
    this.connectionAttempt.set(status.attempt);
  }

  /** Lock/unlock the composer while the account is timed out. */
  setModerationBlocked(blocked: boolean, reason = ""): void {
    this.moderationBlocked.set(blocked);
    this.moderationReason.set(blocked ? reason : "");
  }

  markMentionUnread(): void {
    if (!this.ledgerOpen()) this.mentionUnread.set(true);
  }

  /** UI open command: show ledger, clear the active tab's unread, refresh feed. */
  openLedger(): void {
    this.ledgerOpen.set(true);
    this.mentionUnread.set(false);
    this.clearTabUnread(this.activeTab());
    this.handlers.open?.();
  }

  closeLedger(): void {
    this.ledgerOpen.set(false);
  }

  /**
   * UI tab command: active tab + clear its unread count + refresh feed.
   * Contextual doorway swaps pass `{ markRead: false, refresh: false }` while
   * the ledger is closed so walking never discards unread messages.
   */
  selectTab(tab: ChatTab, opts: { markRead?: boolean; refresh?: boolean } = {}): void {
    if (this.guest() && tab === "whisper") return;
    this.activeTab.set(tab);
    if (opts.markRead !== false) this.clearTabUnread(tab);
    if (opts.refresh !== false) {
      this.closeSearch();
      this.handlers.selectTab?.(tab);
    }
  }

  sendMessage(text: string, attachment?: AttachmentWire, replyTo?: string): void {
    this.handlers.send?.(text, attachment, replyTo);
  }

  setDmThreads(threads: readonly DmThreadView[]): void {
    this.dmThreads.set(threads.map((t) => ({ ...t, members: [...t.members] })));
  }

  setActiveThreadKey(threadKey: string | null): void {
    this.activeThreadKey.set(threadKey);
  }

  selectThread(threadKey: string): void {
    this.activeThreadKey.set(threadKey);
    this.replyingTo.set(null);
    this.handlers.selectThread?.(threadKey);
  }

  backToInbox(): void {
    this.activeThreadKey.set(null);
    this.replyingTo.set(null);
    this.handlers.backToInbox?.();
  }

  requestDmThreadsRefresh(): void {
    this.handlers.refreshDmThreads?.();
  }

  setReplyingTo(draft: ReplyDraft | null): void {
    this.replyingTo.set(draft);
  }

  setTypingUsers(names: readonly string[]): void {
    this.typingUsers.set([...names]);
  }

  setFirstUnreadId(id: string | null): void {
    this.firstUnreadId.set(id);
  }

  openQuickChat(): void {
    this.quickChatOpen.set(true);
  }

  closeQuickChat(): void {
    this.quickChatOpen.set(false);
  }

  sendQuickChat(text: string): void {
    this.quickChatOpen.set(false);
    this.handlers.sendQuickChat?.(text);
  }

  notifyTyping(typing: boolean): void {
    this.handlers.typing?.(typing);
  }

  requestEditMessage(id: string, text: string): void {
    this.handlers.editMessage?.(id, text);
  }

  requestDeleteMessage(id: string): void {
    this.handlers.deleteMessage?.(id);
  }

  requestReaction(id: string, emoji: string, add: boolean): void {
    this.handlers.reaction?.(id, emoji, add);
  }

  requestSearch(query: string): void {
    this.handlers.search?.(query);
  }

  async uploadAttachment(
    file: File,
    scope: "dm" | "ephemeral" = "dm",
    signal?: AbortSignal
  ): Promise<AttachmentWire> {
    if (!this.handlers.uploadAttachment) {
      throw new Error(CHAT_ERRORS.uploadUnavailable);
    }
    return this.handlers.uploadAttachment(file, scope, signal);
  }

  requestClearWhisper(): void {
    this.handlers.clearWhisper?.();
  }

  requestDirectoryRefresh(): void {
    this.handlers.refreshDirectory?.();
  }

  requestWhisperMember(username: string): void {
    this.handlers.whisperMember?.(username);
  }

  requestWhisperGroup(usernames: string[]): void {
    this.handlers.whisperGroup?.([...usernames]);
  }

  requestReplyWhisper(from: string | undefined, who: string, group?: ChatReplyGroup): void {
    this.handlers.replyWhisper?.(from, who, group);
  }

  requestRetryMessage(id: string): void {
    this.handlers.retryMessage?.(id);
  }

  requestDiscardMessage(id: string): void {
    this.handlers.discardMessage?.(id);
  }

  requestLoadOlderHistory(): void {
    this.handlers.loadOlderHistory?.();
  }

  setHistoryState(hasMore: boolean, loading: boolean): void {
    this.historyHasMore.set(hasMore);
    this.historyLoading.set(loading);
  }

  bumpUnread(tab: ChatTab = "nearby"): void {
    this.tabUnread.update((counts) => ({ ...counts, [tab]: counts[tab] + 1 }));
  }

  markWhisperUnread(): void {
    this.bumpUnread("whisper");
  }

  clearTabUnread(tab: ChatTab): void {
    const counts = this.tabUnread();
    if (counts[tab] === 0) return;
    this.tabUnread.set({ ...counts, [tab]: 0 });
  }

  /** Toggle/persist the local chat alert sound preference. */
  setSoundEnabled(enabled: boolean): void {
    this.soundEnabled.set(enabled);
    this.persistChatPrefs();
  }

  toggleSound(): boolean {
    const next = !this.soundEnabled();
    this.setSoundEnabled(next);
    return next;
  }

  /** Opt in/out of browser notifications (requests permission on enable). */
  async toggleBrowserNotifications(): Promise<boolean> {
    const current = notificationPermission();
    this.notifyPermission.set(current);
    if (current === "unsupported") {
      this.notifyEnabled.set(false);
      return false;
    }
    if (this.notifyEnabled()) {
      this.notifyEnabled.set(false);
      this.persistChatPrefs();
      return false;
    }
    if (current === "denied") {
      this.notifyEnabled.set(false);
      this.persistChatPrefs();
      return false;
    }
    let state: NotificationState = current;
    if (state === "default") {
      state = await requestNotificationPermission();
      this.notifyPermission.set(state);
    }
    const enabled = state === "granted";
    this.notifyEnabled.set(enabled);
    this.persistChatPrefs();
    return enabled;
  }

  private persistChatPrefs(): void {
    saveChatPreferences({
      soundEnabled: this.soundEnabled(),
      notifyEnabled: this.notifyEnabled(),
    });
  }

  requestComposerFocus(): void {
    this.composerFocusTick.update((n) => n + 1);
  }

  /** Drop all live chat UI state on sign-out / before sign-in. */
  resetSession(): void {
    this.officeVisible.set(false);
    this.guest.set(false);
    this.ledgerOpen.set(false);
    this.activeTab.set("nearby");
    this.tabUnread.set({ everyone: 0, nearby: 0, region: 0, whisper: 0 });
    this.mentionUnread.set(false);
    this.dmThreads.set([]);
    this.activeThreadKey.set(null);
    this.replyingTo.set(null);
    this.typingUsers.set([]);
    this.firstUnreadId.set(null);
    this.quickChatOpen.set(false);
    this.whisperName.set(null);
    this.whisperStatus.set(null);
    this.whisperHandle.set(null);
    this.whisperGroupMembers.set([]);
    this.whisperGroupId.set(null);
    this.roomName.set(null);
    this.roomId.set(null);
    this.nearbyCount.set(0);
    this.regionCount.set(0);
    this.everyoneCount.set(0);
    this.podLocked.set(false);
    this.notes.set([]);
    this.directory.set([]);
    this.directoryPhase.set("idle");
    this.connectionPhase.set("live");
    this.connectionAttempt.set(0);
    this.moderationBlocked.set(false);
    this.moderationReason.set("");
    this.historyHasMore.set(false);
    this.historyLoading.set(false);
    this.searchOpen.set(false);
    this.searchQuery.set("");
    this.searchResults.set([]);
    this.searchLoading.set(false);
    this.searchTruncated.set(false);
    this.searchKeys.clear();
  }

  private keyFor(note: ChatNote): number {
    let key = this.noteKeys.get(note);
    if (key === undefined) {
      key = this.nextNoteKey++;
      this.noteKeys.set(note, key);
    }
    return key;
  }
}

export const chatBridge = new ChatBridge();

export const CHAT_BRIDGE = new InjectionToken<ChatBridge>("VOFFICE_CHAT_BRIDGE", {
  providedIn: "root",
  factory: () => chatBridge,
});
