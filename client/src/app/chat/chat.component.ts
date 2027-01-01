import {
  afterNextRender,
  Component,
  computed,
  type ElementRef,
  effect,
  Injector,
  inject,
  signal,
  DestroyRef,
  viewChild,
} from "@angular/core";
import { senderLabelColor } from "../../colors";
import {
  applyMention,
  formatMessageTime,
  type MentionRange,
  mentionCandidates,
  mentionQueryAt,
  messageIsoTime,
  parseRichSegments,
  type RichSegment,
} from "../../messages";
import { attachmentUrl as chatAttachmentUrl } from "../../chat-images";
import { isTyping } from "../../dom";
import { REACTION_EMOJIS, type AttachmentWire, type ChatReactionWire } from "../../wire";
import {
  CHAT_BRIDGE,
  type ChatDirectoryUser,
  type ChatNoteView,
  type ChatTab,
  normalizeMemberHandle,
} from "../chat-bridge";
import { initialOf as initialOfName } from "../people-directory";
import { hasOpenDialog, hasOpenLayerAbove } from "../ui-layers";
import { CHAT_ARIA, CHAT_ERRORS, CHAT_LABELS } from "./chat-messages";

const TAB_IDS: Record<ChatTab, string> = {
  everyone: "ltab-everyone",
  nearby: "ltab-nearby",
  region: "ltab-region",
  whisper: "ltab-whisper",
};

interface LabeledNote extends ChatNoteView {
  label: string;
  color: string;
  time: string;
  isoTime: string;
  errorLabel: string;
  richSegments: RichSegment[];
  reactions: ChatReactionWire[];
  editedLabel: string;
  editedTitle: string;
}

/**
 * Angular standalone chat ledger: owns the collapsed bubble/unread
 * badge, roving channel tabs, whisper addressee banner + colleague directory
 * picker, append-only feed and composer. Signal-driven so it renders zoneless;
 * the HUD bridge supplies ClientState snapshots and performs the actual sends.
 */
@Component({
  selector: "app-chat",
  templateUrl: "./chat.component.html",
  styleUrl: "./chat.component.css",
})
export class ChatComponent {
  readonly bridge = inject(CHAT_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  /** Whisper-picker colleague filter (ledger search uses ChatBridge.searchQuery). */
  readonly pickerQuery = signal("");
  /** Messages inbox search filter & `+ New DM` picker toggle. */
  readonly inboxQuery = signal("");
  readonly newDmOpen = signal(false);
  /** Multi-select group mode in the Whispers directory picker. */
  readonly groupMode = signal(false);
  readonly groupSelected = signal<string[]>([]);
  /** Active @mention autocomplete trigger + highlighted suggestion. */
  readonly mentionQuery = signal<MentionRange | null>(null);
  readonly mentionActiveIndex = signal(0);
  /** Inline edit, reaction picker, delete confirm, pinned pill & image state. */
  readonly editingId = signal<string | null>(null);
  readonly editingText = signal("");
  readonly reactionPickerFor = signal<string | null>(null);
  readonly confirmDeleteId = signal<string | null>(null);
  readonly openMenuFor = signal<string | null>(null);
  readonly hiddenNewCount = signal(0);
  readonly reactionEmojis = REACTION_EMOJIS;
  private readonly drafts = new Map<string, string>();
  private feedNearBottom = true;
  private lastFeedContext = "";
  private lastKeys = new Set<number>();
  private readonly doc = typeof document !== "undefined" ? document : null;
  readonly pendingAttachment = signal<{ wire: AttachmentWire; name: string } | null>(null);
  readonly attachmentUploading = signal(false);
  readonly attachmentError = signal<string | null>(null);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private uploadGen = 0;
  private uploadAbort: AbortController | null = null;
  private lastConversationIdentity: string | null = null;
  private quickChatReturnFocus: HTMLElement | null = null;

  readonly ledgerVisible = computed(() => this.bridge.officeVisible() && this.bridge.ledgerOpen());
  readonly bubbleVisible = computed(() => this.bridge.officeVisible() && !this.bridge.ledgerOpen());
  readonly regionLabel = computed(() => {
    const room = this.bridge.roomName();
    return room ? CHAT_LABELS.regionWithRoom(room) : CHAT_LABELS.region;
  });
  /** 2-tab rail — `Here` (Region/Nearby) | `Messages`. */
  readonly visibleTabs = computed<ChatTab[]>(() => {
    const here: ChatTab = this.bridge.roomName() !== null ? "region" : "nearby";
    return this.bridge.guest() ? [here] : [here, "whisper"];
  });
  readonly activeTabElementId = computed(() => TAB_IDS[this.bridge.activeTab()]);
  readonly nearbyEmpty = computed(
    () => this.bridge.activeTab() === "nearby" && this.bridge.nearbyCount() === 0
  );
  readonly inMessagesInbox = computed(
    () => this.bridge.activeTab() === "whisper" && !this.bridge.whisperName() && !this.newDmOpen()
  );
  readonly inThreadView = computed(
    () => this.bridge.activeTab() === "whisper" && !!this.bridge.whisperName()
  );
  readonly sendDisabled = computed(() => this.bridge.sendBlocked() || this.nearbyEmpty());
  readonly quickChatScopeLabel = computed(() => {
    const room = this.bridge.roomName();
    return room ? CHAT_LABELS.quickChatRoom(room) : CHAT_LABELS.quickChatNearby;
  });
  readonly reachStrip = computed(() => {
    const tab = this.bridge.activeTab();
    if (tab === "region") {
      const room = this.bridge.roomName() ?? CHAT_LABELS.region;
      const lock = this.bridge.podLocked() ? CHAT_LABELS.lockedSuffix : "";
      return CHAT_LABELS.reachRegion(room, this.bridge.regionCount(), lock);
    }
    if (tab === "nearby") {
      const count = this.bridge.nearbyCount();
      return count > 0 ? CHAT_LABELS.reachNearby(count) : CHAT_LABELS.reachNearbyEmpty;
    }
    const name = this.bridge.whisperName();
    if (name) return CHAT_LABELS.reachWhisper(name);
    return this.bridge.whisperGroupMembers().length > 0
      ? CHAT_LABELS.reachGroup
      : CHAT_LABELS.reachMessages;
  });
  readonly reachStripWarn = computed(
    () => this.nearbyEmpty() || (this.bridge.activeTab() === "region" && this.bridge.podLocked())
  );
  readonly regionEmpty = computed(
    () => this.bridge.activeTab() === "region" && this.bridge.roomName() === null
  );
  readonly unreadLabel = computed(() => {
    const count = this.bridge.unread();
    return count ? CHAT_LABELS.openChatUnread(count) : CHAT_LABELS.openChat;
  });
  readonly sendBlocked = computed(() => this.bridge.sendBlocked());
  readonly sendPausedReason = computed(() => this.bridge.sendPausedReason() ?? "");
  readonly composerPlaceholder = computed(() => {
    if (this.bridge.moderationBlocked()) return CHAT_LABELS.placeholderTimedOut;
    const phase = this.bridge.connectionPhase();
    if (phase === "connecting") return CHAT_LABELS.placeholderConnecting;
    if (phase === "offline") return CHAT_LABELS.placeholderOffline;
    if (phase === "replaced") return CHAT_LABELS.placeholderReplaced;
    if (phase !== "live") return CHAT_LABELS.placeholderReconnecting;
    const name = this.bridge.whisperName();
    if (this.bridge.activeTab() === "whisper" && this.bridge.whisperGroupMembers().length > 0) {
      return CHAT_LABELS.placeholderGroup(this.bridge.whisperGroupMembers().length);
    }
    return this.bridge.activeTab() === "whisper" && name
      ? CHAT_LABELS.placeholderWhisper(name)
      : CHAT_LABELS.placeholderDefault;
  });
  readonly mentionSuggestions = computed<ChatDirectoryUser[]>(() => {
    if (this.bridge.activeTab() === "whisper") return [];
    const range = this.mentionQuery();
    if (!range) return [];
    return mentionCandidates(this.bridge.directory(), range.query);
  });
  readonly mentionPaletteVisible = computed(
    () =>
      this.bridge.ledgerOpen() &&
      !this.bridge.sendBlocked() &&
      this.mentionQuery() !== null &&
      this.mentionSuggestions().length > 0
  );
  readonly mentionActive = computed(() => {
    const length = this.mentionSuggestions().length;
    if (length === 0) return 0;
    return Math.max(0, Math.min(this.mentionActiveIndex(), length - 1));
  });
  readonly mentionActiveId = computed(() => {
    if (!this.mentionPaletteVisible()) return null;
    const member = this.mentionSuggestions()[this.mentionActive()];
    return member ? `mentionOpt-${member.username}` : null;
  });
  /** Preference controls (chat sound + opt-in browser notifications). */
  readonly soundLabel = computed(() =>
    this.bridge.soundEnabled() ? CHAT_ARIA.soundMute : CHAT_ARIA.soundUnmute
  );
  readonly notificationsAvailable = computed(() => {
    const permission = this.bridge.notifyPermission();
    return permission !== "unsupported" && permission !== "denied";
  });
  readonly notifyLabel = computed(() => {
    const permission = this.bridge.notifyPermission();
    if (permission === "unsupported") return CHAT_ARIA.notifyUnavailable;
    if (permission === "denied") return CHAT_ARIA.notifyDenied;
    return this.bridge.notifyEnabled() ? CHAT_ARIA.notifyTurnOff : CHAT_ARIA.notifyEnable;
  });
  readonly tabAriaLabels = computed<Record<ChatTab, string>>(() => {
    const counts = this.bridge.tabUnread();
    const region = this.regionLabel();
    return {
      everyone: CHAT_ARIA.worldChatDisabled,
      nearby: counts.nearby ? CHAT_ARIA.nearbyUnread(counts.nearby) : CHAT_LABELS.nearby,
      region: counts.region ? CHAT_ARIA.regionUnread(region, counts.region) : region,
      whisper: counts.whisper ? CHAT_ARIA.messagesUnread(counts.whisper) : CHAT_LABELS.messages,
    };
  });
  readonly tabViews = computed(() => {
    const labels = this.tabAriaLabels();
    const unread = this.bridge.tabUnread();
    return this.visibleTabs().map((tab) => ({
      tab,
      id: TAB_IDS[tab],
      label:
        tab === "region"
          ? this.regionLabel()
          : tab === "nearby"
            ? CHAT_LABELS.nearby
            : CHAT_LABELS.messages,
      unread: unread[tab],
      ariaLabel: labels[tab],
    }));
  });

  readonly searchMode = computed(
    () => this.bridge.searchOpen() && this.bridge.searchQuery().trim().length > 0
  );
  readonly searchSummary = computed(() => {
    if (this.bridge.searchLoading()) return CHAT_LABELS.searching;
    const count = this.bridge.searchResults().length;
    const q = this.bridge.searchQuery().trim();
    if (count === 0) return CHAT_LABELS.noMatches(q);
    return this.bridge.searchTruncated()
      ? CHAT_LABELS.newestMatches(count)
      : CHAT_LABELS.matchCount(count);
  });
  /** Images work in `Here` (RAM/1 h ephemeral) AND open `Messages` threads (30d SQLite). */
  readonly attachmentsAvailable = computed(() => {
    const tab = this.bridge.activeTab();
    if (tab === "region" || tab === "nearby") return true;
    return tab === "whisper" && !!this.bridge.whisperName();
  });
  readonly canClickAttach = computed(
    () => this.attachmentsAvailable() && !this.bridge.sendBlocked() && !this.attachmentUploading()
  );
  readonly typingSummary = computed(() => {
    const names = this.bridge.typingUsers();
    if (names.length === 0) return "";
    if (names.length === 1) return CHAT_LABELS.typingOne(names[0]);
    if (names.length === 2) return CHAT_LABELS.typingTwo(names[0], names[1]);
    return CHAT_LABELS.typingMany(names[0], names.length - 1);
  });
  readonly filteredThreads = computed(() => {
    const q = this.inboxQuery().trim().toLowerCase();
    const list = this.bridge.dmThreads();
    if (!q) return list;
    return list.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.lastText.toLowerCase().includes(q) ||
        t.members.some((m) => m.toLowerCase().includes(q))
    );
  });

  /** Friendly empty-feed copy (the open-floor region notice uses `.note`). */
  readonly emptyCopy = computed<{ who: string; text: string } | null>(() => {
    if (this.bridge.notes().length > 0) return null;
    const tab = this.bridge.activeTab();
    if (tab === "everyone") {
      return { who: CHAT_LABELS.empty.officeWideWho, text: CHAT_LABELS.empty.officeWideText };
    }
    if (tab === "nearby") {
      return { who: CHAT_LABELS.empty.nearbyWho, text: CHAT_LABELS.empty.nearbyText };
    }
    if (tab === "region") {
      const room = this.bridge.roomName();
      return room ? { who: room, text: CHAT_LABELS.empty.regionText } : null;
    }
    if (this.bridge.whisperGroupMembers().length > 0) {
      return { who: CHAT_LABELS.empty.groupWho, text: CHAT_LABELS.empty.groupText };
    }
    const target = this.bridge.whisperName();
    return target
      ? { who: CHAT_LABELS.empty.privateWho, text: CHAT_LABELS.empty.privateWithTarget(target) }
      : {
          who: CHAT_LABELS.empty.privateWho,
          text: CHAT_LABELS.empty.privateEmpty,
        };
  });
  readonly replySnippets = computed<ReadonlyMap<string, string>>(() => {
    const snippets = new Map<string, string>();
    for (const note of this.bridge.notes()) {
      if (!snippets.has(note.id)) {
        snippets.set(
          note.id,
          CHAT_LABELS.replySnippet(note.who, note.text || CHAT_LABELS.imagePlaceholder)
        );
      }
    }
    return snippets;
  });
  readonly labeledNotes = computed<LabeledNote[]>(() =>
    this.bridge.notes().map((note) => this.decorateNote(note))
  );
  readonly visibleNotes = computed<LabeledNote[]>(() =>
    this.searchMode()
      ? this.bridge.searchResults().map((note) => this.decorateNote(note))
      : this.labeledNotes()
  );

  private decorateNote(note: ChatNoteView): LabeledNote {
    const editedTs = note.editedTs && note.editedTs > 0 ? note.editedTs : 0;
    return {
      ...note,
      label: note.me ? (note.to ? CHAT_LABELS.youTo(note.to) : CHAT_LABELS.you) : note.who,
      color: note.me ? "var(--brass-deep)" : senderLabelColor(note.hue),
      time: formatMessageTime(note.ts),
      isoTime: messageIsoTime(note.ts),
      errorLabel: note.error ?? CHAT_ERRORS.notSent,
      richSegments: parseRichSegments(note.text),
      reactions: (note.reactions ?? []).map((r) => ({ ...r })),
      editedLabel: editedTs ? CHAT_LABELS.edited : "",
      editedTitle: editedTs ? CHAT_LABELS.editedAt(formatMessageTime(editedTs)) : "",
    };
  }

  /** Show the colleague picker while creating a new DM from Messages. */
  readonly whisperPickerVisible = computed(
    () => this.bridge.activeTab() === "whisper" && !this.bridge.whisperName() && this.newDmOpen()
  );
  readonly normalizedQuery = computed(() =>
    this.pickerQuery().trim().replace(/^@/, "").toLowerCase()
  );
  readonly filteredMembers = computed<ChatDirectoryUser[]>(() => {
    const q = this.normalizedQuery();
    const list = this.bridge.directory();
    const filtered = q
      ? list.filter((m) => m.name.toLowerCase().includes(q) || m.username.toLowerCase().includes(q))
      : [...list];
    return filtered.sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        a.name.localeCompare(b.name) ||
        a.username.localeCompare(b.username)
    );
  });
  /** A valid @handle typed by hand that is not in the loaded directory. */
  readonly manualHandle = computed<string | null>(() => {
    const handle = normalizeMemberHandle(this.pickerQuery());
    if (!handle) return null;
    return this.bridge.directory().some((m) => m.username === handle) ? null : handle;
  });
  readonly selectedGroupMembers = computed<ChatDirectoryUser[]>(() => {
    const directory = this.bridge.directory();
    return this.groupSelected().map((username) => {
      const found = directory.find((m) => m.username === username);
      if (found) return found;
      return {
        username,
        name: `@${username}`,
        hue: "hsl(30,55%,45%)",
        online: false,
      };
    });
  });
  readonly groupStartDisabled = computed(() => this.selectedGroupMembers().length < 2);
  readonly whisperIsGroup = computed(() => this.bridge.whisperGroupMembers().length > 0);

  private readonly feed = viewChild<ElementRef<HTMLDivElement>>("feed");
  private readonly chatInput = viewChild<ElementRef<HTMLInputElement>>("chatInput");
  private readonly whisperSearch = viewChild<ElementRef<HTMLInputElement>>("whisperSearch");
  private readonly bubble = viewChild<ElementRef<HTMLButtonElement>>("chatBubble");
  private readonly tablist = viewChild<ElementRef<HTMLDivElement>>("tablist");
  private readonly editInput = viewChild<ElementRef<HTMLInputElement>>("editInput");
  private readonly chatSearchInput = viewChild<ElementRef<HTMLInputElement>>("chatSearchInput");
  private readonly chatImageInput = viewChild<ElementRef<HTMLInputElement>>("chatImageInput");
  private readonly quickChatInput = viewChild<ElementRef<HTMLInputElement>>("quickChatInput");

  private draftKeyFor(tab = this.bridge.activeTab()): string | null {
    if (tab === "region") {
      return `region:${this.bridge.roomId() ?? this.bridge.roomName() ?? ""}`;
    }
    if (tab === "everyone" || tab === "nearby") return tab;
    return null;
  }

  private readonly onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (
        !isTyping() &&
        this.bridge.officeVisible() &&
        !this.bridge.quickChatOpen() &&
        !hasOpenDialog(this.doc) &&
        !this.doc?.body.classList.contains("is-presenter-theater")
      ) {
        event.preventDefault();
        this.quickChatReturnFocus =
          this.doc?.activeElement instanceof HTMLElement ? this.doc.activeElement : null;
        this.bridge.openQuickChat();
        afterNextRender(() => this.quickChatInput()?.nativeElement.focus(), {
          injector: this.injector,
        });
        return;
      }
    }
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (this.bridge.quickChatOpen()) {
      event.preventDefault();
      this.closeQuickChat();
      return;
    }
    if (!this.bridge.ledgerOpen()) return;
    if (hasOpenLayerAbove("chatLedger", this.doc)) return;
    event.preventDefault();
    this.onClose();
  };

  constructor() {
    // Explicit root class for non-overlapping `#presenterStage` /
    // `#chatLedger` lanes (avoid:has for jsdom parity).
    effect(() => {
      const open = this.bridge.officeVisible() && this.bridge.ledgerOpen();
      this.doc?.body.classList.toggle("is-chat-open", open);
    });
    if (typeof window !== "undefined") window.addEventListener("keydown", this.onWindowKeyDown);
    this.destroyRef.onDestroy(() => {
      this.doc?.body.classList.remove("is-chat-open");
      if (typeof window !== "undefined")
        window.removeEventListener("keydown", this.onWindowKeyDown);
      this.cancelSearchTimer();
    });

    // Composers opened from legacy paths (startWhisper, bubble click) must
    // focus after the ledger becomes display:block.
    effect(() => {
      const tick = this.bridge.composerFocusTick();
      if (!tick) return;
      afterNextRender(
        () => {
          if (this.ledgerVisible()) this.chatInput()?.nativeElement.focus();
        },
        { injector: this.injector }
      );
    });

    // Contextual 2-tab rail: crossing a doorway swaps only `Here`
    // (Nearby ⇄ Region) and never hijacks `Messages`.
    effect(() => {
      const room = this.bridge.roomName();
      const tab = this.bridge.activeTab();
      const ledgerOpen = this.ledgerVisible();
      const opts = { markRead: ledgerOpen, refresh: ledgerOpen };
      if (tab === "everyone") {
        this.bridge.selectTab(room !== null ? "region" : "nearby", opts);
      } else if (room !== null && tab === "nearby") {
        this.bridge.selectTab("region", opts);
      } else if (room === null && tab === "region") {
        this.bridge.selectTab("nearby", opts);
      }
    });

    // Load the per-channel/per-thread draft whenever the active slot changes,
    // and clear conversation-scoped transients on external (runtime) switches.
    effect(() => {
      const tab = this.bridge.activeTab();
      const roomId = this.bridge.roomId();
      const roomName = this.bridge.roomName();
      const threadKey = this.bridge.activeThreadKey();
      const whisperName = this.bridge.whisperName();
      const ledgerOpen = this.bridge.ledgerOpen();
      const identity = [tab, roomId ?? "", roomName ?? "", threadKey ?? "", whisperName ?? ""].join(
        ":"
      );
      if (this.lastConversationIdentity !== null && this.lastConversationIdentity !== identity) {
        this.resetTabTransients();
      }
      this.lastConversationIdentity = identity;
      if (!ledgerOpen) return;
      const key = this.draftKeyFor(tab);
      afterNextRender(
        () => {
          const input = this.chatInput()?.nativeElement;
          if (!input) return;
          input.value = key !== null ? (this.drafts.get(key) ?? "") : "";
        },
        { injector: this.injector }
      );
    });

    // Smart auto-scroll: snap to bottom only when the reader is near the
    // bottom, on tab/room switches, or when the newest note is own; otherwise
    // count unseen arrivals and show the jump pill.
    effect(() => {
      const open = this.bridge.ledgerOpen();
      const tab = this.bridge.activeTab();
      const room = this.bridge.roomId();
      const notes = this.bridge.notes();
      const searching = this.searchMode();
      this.bridge.searchResults();
      if (!open) return;
      const context = `${tab}:${room ?? ""}`;
      const contextChanged = context !== this.lastFeedContext;
      if (contextChanged) {
        this.lastFeedContext = context;
        this.feedNearBottom = true;
        this.hiddenNewCount.set(0);
      }
      const currentKeys = new Set(notes.map((note) => note.key));
      const addedKeys = [...currentKeys].filter((key) => !this.lastKeys.has(key));
      const newest = notes[notes.length - 1];
      if (!searching) {
        if (!contextChanged && addedKeys.length > 0) {
          if (newest?.me) {
            this.hiddenNewCount.set(0);
          } else if (!this.feedNearBottom) {
            this.hiddenNewCount.update((count) => count + addedKeys.length);
          }
        }
      }
      this.lastKeys = currentKeys;
      const snapToBottom =
        contextChanged || (!searching && (newest?.me ?? false)) || this.feedNearBottom;
      afterNextRender(
        () => {
          const feed = this.feed()?.nativeElement;
          if (!feed) return;
          if (searching) {
            feed.scrollTop = 0;
            return;
          }
          if (snapToBottom) {
            feed.scrollTop = feed.scrollHeight;
            this.feedNearBottom = true;
            this.hiddenNewCount.set(0);
          }
        },
        { injector: this.injector }
      );
    });

    // Leaving the office (sign-out/reset) clears transient edit, search,
    // reaction-picker, delete-confirm, drafts and pending-image state.
    effect(() => {
      if (this.bridge.officeVisible()) return;
      this.resetTabTransients();
      this.drafts.clear();
      this.hiddenNewCount.set(0);
      this.feedNearBottom = true;
      this.lastFeedContext = "";
      this.lastKeys = new Set();
      this.bridge.closeQuickChat();
      this.quickChatReturnFocus = null;
    });

    // Opened directly into Whispers (avatar menu, online roster) or after an
    // addressee steps out: make sure the picker fetches the directory once.
    effect(() => {
      if (!this.ledgerVisible()) return;
      if (this.bridge.activeTab() !== "whisper") return;
      if (this.bridge.whisperName()) return;
      if (this.bridge.directoryPhase() !== "idle") return;
      this.bridge.requestDirectoryRefresh();
    });
  }

  private resetNoteTransients(): void {
    this.closeMentions();
    this.cancelEdit();
    this.reactionPickerFor.set(null);
    this.confirmDeleteId.set(null);
    this.openMenuFor.set(null);
    this.cancelSearchTimer();
    this.bridge.closeSearch();
  }

  private resetPicker(): void {
    this.newDmOpen.set(false);
    this.groupMode.set(false);
    this.groupSelected.set([]);
    this.pickerQuery.set("");
  }

  private clearAttachmentUpload(): void {
    this.uploadGen++;
    this.uploadAbort?.abort();
    this.uploadAbort = null;
    this.pendingAttachment.set(null);
    this.attachmentError.set(null);
    this.attachmentUploading.set(false);
  }

  private resetTabTransients(): void {
    this.resetNoteTransients();
    this.resetPicker();
    this.bridge.setReplyingTo(null);
    this.clearAttachmentUpload();
  }

  private restoreQuickChatFocus(returnFocus: HTMLElement | null): void {
    if (!returnFocus) return;
    afterNextRender(
      () => {
        if (this.bridge.quickChatOpen()) return;
        if (returnFocus.isConnected && returnFocus !== document.body) returnFocus.focus();
        else if (this.bridge.officeVisible()) this.bubble()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }

  private closeQuickChat(): void {
    const returnFocus = this.quickChatReturnFocus;
    this.quickChatReturnFocus = null;
    this.bridge.closeQuickChat();
    this.restoreQuickChatFocus(returnFocus);
  }

  private focusInboxOnRender(): void {
    afterNextRender(
      () => {
        if (!this.ledgerVisible() || !this.inMessagesInbox()) return;
        this.doc?.getElementById("dmInboxSearch")?.focus();
      },
      { injector: this.injector }
    );
  }

  onBubbleClick(): void {
    this.bridge.openLedger();
    this.bridge.requestDirectoryRefresh();
    this.bridge.requestComposerFocus();
  }

  onClose(): void {
    this.resetNoteTransients();
    this.resetPicker();
    this.bridge.closeLedger();
    afterNextRender(
      () => {
        if (!this.bridge.officeVisible()) return;
        if (this.doc?.body.classList.contains("is-presenter-theater")) {
          this.doc.getElementById("presenterChat")?.focus();
        } else {
          this.bubble()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  onTabClick(tab: ChatTab): void {
    if (tab === this.bridge.activeTab()) {
      if (tab === "whisper") {
        this.bridge.requestDirectoryRefresh();
        this.bridge.requestDmThreadsRefresh();
        return;
      }
      this.chatInput()?.nativeElement.focus();
      return;
    }
    this.resetTabTransients();
    this.bridge.selectTab(tab);
    if (tab === "whisper") {
      this.bridge.requestDirectoryRefresh();
      this.bridge.requestDmThreadsRefresh();
      return;
    }
    this.chatInput()?.nativeElement.focus();
  }

  onTabKeydown(event: KeyboardEvent, tab: ChatTab): void {
    const tabs = this.visibleTabs();
    const cur = tabs.indexOf(tab);
    if (cur < 0) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") {
      nextIndex = (cur + tabs.length - 1) % tabs.length;
    } else if (event.key === "ArrowRight") {
      nextIndex = (cur + 1) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = tabs[nextIndex];
    if (!next || next === tab) return;
    this.resetTabTransients();
    this.bridge.selectTab(next);
    if (next === "whisper") {
      this.bridge.requestDirectoryRefresh();
      this.bridge.requestDmThreadsRefresh();
    }
    this.tablist()
      ?.nativeElement.querySelector<HTMLButtonElement>(`.ltab[data-tab="${next}"]`)
      ?.focus();
  }

  onLedgerKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
    if (this.confirmDeleteId()) {
      event.preventDefault();
      this.onCancelDelete();
      return;
    }
    if (this.editingId()) {
      event.preventDefault();
      this.cancelEdit();
      this.focusComposer();
      return;
    }
    if (this.reactionPickerFor()) {
      event.preventDefault();
      this.reactionPickerFor.set(null);
      return;
    }
    if (this.bridge.searchOpen()) {
      event.preventDefault();
      this.onCloseSearch();
      return;
    }
    // Lower-priority ledger collapse: leave Escape to higher surfaces first
    // (modal/share/presenter/roster/pod/knock) without consuming the key.
    if (hasOpenLayerAbove("chatLedger", this.doc)) return;
    event.preventDefault();
    this.onClose();
  }

  private focusComposer(): void {
    afterNextRender(
      () => {
        if (this.ledgerVisible()) this.chatInput()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }

  onComposerKeydown(event: KeyboardEvent): void {
    // IME candidate-confirm Enter carries isComposing (or keyCode 229 on
    // older engines); never send a half-composed Thai/CJK message.
    if (event.isComposing || event.keyCode === 229) return;
    if (this.mentionPaletteVisible()) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        this.moveMention(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const pick = this.mentionSuggestions()[this.mentionActive()];
        if (pick) this.onPickMention(pick);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.closeMentions();
        return;
      }
    }
    if (event.key === "Enter") this.onSend();
  }

  onComposerInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (!input) return;
    const key = this.draftKeyFor();
    if (key !== null) this.drafts.set(key, input.value);
    if (input.value.trim().length > 0) this.bridge.notifyTyping(true);
    if (this.bridge.activeTab() === "whisper") {
      this.closeMentions();
      return;
    }
    const caret = input.selectionStart ?? input.value.length;
    const range = mentionQueryAt(input.value, caret);
    if (!range) {
      this.closeMentions();
      return;
    }
    const prev = this.mentionQuery();
    if (!prev || prev.start !== range.start || prev.query !== range.query) {
      this.mentionActiveIndex.set(0);
    }
    this.mentionQuery.set(range);
    if (this.bridge.directoryPhase() === "idle") this.bridge.requestDirectoryRefresh();
  }

  onComposerBlur(): void {
    this.closeMentions();
  }

  closeMentions(): void {
    this.mentionQuery.set(null);
    this.mentionActiveIndex.set(0);
  }

  moveMention(delta: number): void {
    const length = this.mentionSuggestions().length;
    if (length === 0) return;
    this.mentionActiveIndex.update((index) => (index + delta + length) % length);
  }

  onPickMention(member: ChatDirectoryUser): void {
    const input = this.chatInput()?.nativeElement;
    const range = this.mentionQuery();
    if (!input || !range) return;
    const next = applyMention(input.value, range, member.username);
    input.value = next.value;
    input.setSelectionRange(next.caret, next.caret);
    input.focus();
    this.closeMentions();
  }

  mentionAria(member: ChatDirectoryUser): string {
    return CHAT_ARIA.mention(
      member.name,
      member.username,
      member.online ? CHAT_LABELS.presenceOnline : CHAT_LABELS.presenceOffline
    );
  }

  onSend(): void {
    if (this.bridge.sendBlocked() || this.nearbyEmpty() || this.attachmentUploading()) return;
    const input = this.chatInput()?.nativeElement;
    const pending = this.pendingAttachment();
    const text = (input?.value ?? "").trim();
    if (!text && !pending) return;
    if (!input && !pending) return;
    if (pending && !this.attachmentsAvailable()) return;
    const key = this.draftKeyFor();
    if (key !== null) this.drafts.delete(key);
    const replyTo = this.bridge.replyingTo()?.id ?? "";
    this.bridge.sendMessage(text, pending?.wire, replyTo || undefined);
    this.bridge.setReplyingTo(null);
    if (input) input.value = "";
    this.pendingAttachment.set(null);
    this.attachmentError.set(null);
    this.closeMentions();
  }

  onFeedScroll(): void {
    const feed = this.feed()?.nativeElement;
    if (!feed) return;
    this.feedNearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64;
    if (this.feedNearBottom) this.hiddenNewCount.set(0);
  }

  onJumpToNew(): void {
    const feed = this.feed()?.nativeElement;
    if (!feed) return;
    feed.scrollTop = feed.scrollHeight;
    this.feedNearBottom = true;
    this.hiddenNewCount.set(0);
  }

  // Ledger search.
  onToggleSearch(): void {
    if (this.bridge.searchOpen()) {
      this.onCloseSearch();
      return;
    }
    this.cancelEdit();
    this.reactionPickerFor.set(null);
    this.cancelSearchTimer();
    this.bridge.openSearch();
    afterNextRender(
      () => {
        if (this.bridge.searchOpen()) this.chatSearchInput()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }

  onCloseSearch(): void {
    this.cancelSearchTimer();
    this.bridge.closeSearch();
    this.chatInput()?.nativeElement.focus();
  }

  private cancelSearchTimer(): void {
    if (this.searchTimer !== null) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  onLedgerSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement | null)?.value ?? "";
    this.bridge.setSearchQuery(value);
    this.cancelSearchTimer();
    if (!value.trim()) {
      this.bridge.setSearchResults([], "", false);
      this.bridge.setSearchLoading(false);
      return;
    }
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      if (this.bridge.searchOpen() && this.bridge.searchQuery() === value) {
        this.bridge.requestSearch(value);
      }
    }, 220);
  }

  onLedgerSearchSubmit(): void {
    this.cancelSearchTimer();
    const q = this.bridge.searchQuery().trim();
    if (!q) {
      this.bridge.setSearchResults([], "", false);
      return;
    }
    this.bridge.requestSearch(this.bridge.searchQuery());
  }

  onLedgerSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      this.onLedgerSearchSubmit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.onCloseSearch();
    }
  }

  // Note edit / delete / reactions.
  beginEdit(note: LabeledNote): void {
    if (!note.me || note.status !== "sent") return;
    this.reactionPickerFor.set(null);
    this.confirmDeleteId.set(null);
    this.editingId.set(note.id);
    this.editingText.set(note.text);
    afterNextRender(
      () => {
        const el = this.editInput()?.nativeElement;
        if (el && this.editingId() === note.id) {
          el.focus();
          const end = el.value.length;
          el.setSelectionRange(end, end);
        }
      },
      { injector: this.injector }
    );
  }

  onEditInput(event: Event): void {
    this.editingText.set((event.target as HTMLInputElement | null)?.value ?? "");
  }

  onEditKeydown(event: KeyboardEvent, _note: LabeledNote): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.cancelEdit();
      this.chatInput()?.nativeElement.focus();
    }
  }

  cancelEdit(): void {
    this.editingId.set(null);
    this.editingText.set("");
  }

  cancelEditAndFocus(): void {
    this.cancelEdit();
    this.focusComposer();
  }

  onSaveEdit(note: LabeledNote, event?: Event): void {
    event?.preventDefault();
    if (this.editingId() !== note.id) return;
    const value = this.editingText().trim();
    if (!value && !note.attachment) return;
    this.cancelEdit();
    this.bridge.requestEditMessage(note.id, value);
    this.focusComposer();
  }

  onDeleteNote(note: LabeledNote): void {
    if (!note.me || note.status !== "sent") return;
    if (this.editingId() === note.id) this.cancelEdit();
    if (this.reactionPickerFor() === note.id) this.reactionPickerFor.set(null);
    this.confirmDeleteId.set(note.id);
    afterNextRender(
      () => {
        const feed = this.feed()?.nativeElement;
        feed
          ?.querySelector<HTMLButtonElement>(
            `[data-confirm-id="${note.id}"] .note-delete-cancel-btn`
          )
          ?.focus();
      },
      { injector: this.injector }
    );
  }

  onConfirmDelete(note: LabeledNote): void {
    if (this.confirmDeleteId() !== note.id) return;
    this.confirmDeleteId.set(null);
    this.bridge.requestDeleteMessage(note.id);
    this.focusComposer();
  }

  private focusNoteControl(id: string, selector: string): void {
    afterNextRender(
      () => {
        const feed = this.feed()?.nativeElement;
        if (!feed) return;
        const row = [...feed.querySelectorAll<HTMLElement>(".note")].find(
          (el) => el.dataset["messageId"] === id
        );
        row?.querySelector<HTMLElement>(selector)?.focus();
      },
      { injector: this.injector }
    );
  }

  onCancelDelete(): void {
    const id = this.confirmDeleteId();
    if (!id) return;
    this.confirmDeleteId.set(null);
    this.focusNoteControl(id, ".note-delete-btn");
  }

  reactionIsMine(note: LabeledNote, emoji: string): boolean {
    return note.reactions.some((r) => r.emoji === emoji && r.mine);
  }

  reactionPillAria(reaction: ChatReactionWire): string {
    return CHAT_ARIA.reactionPill(reaction.emoji, reaction.count, reaction.mine);
  }

  reactionChoiceAria(note: LabeledNote, emoji: string): string {
    return this.reactionIsMine(note, emoji)
      ? CHAT_ARIA.reactionRemove(emoji)
      : CHAT_ARIA.reactionAdd(emoji);
  }

  onToggleReactionPicker(id: string): void {
    this.confirmDeleteId.set(null);
    const closing = this.reactionPickerFor() === id;
    this.reactionPickerFor.update((cur) => (cur === id ? null : id));
    if (closing) this.focusNoteControl(id, ".reaction-add");
  }

  onToggleReaction(note: LabeledNote, emoji: string, add: boolean): void {
    if (note.status !== "sent") return;
    this.bridge.requestReaction(note.id, emoji, add);
    this.reactionPickerFor.set(null);
    this.focusNoteControl(note.id, ".reaction-add");
  }

  // Messages inbox, quote-reply, hover menu and `/` quick chat.
  onOpenNewDm(): void {
    this.newDmOpen.set(true);
    this.bridge.requestDirectoryRefresh();
    afterNextRender(() => this.whisperSearch()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  onCloseNewDm(): void {
    this.resetPicker();
    afterNextRender(
      () => {
        if (this.ledgerVisible() && this.inMessagesInbox()) {
          this.doc?.getElementById("newDmBtn")?.focus();
        }
      },
      { injector: this.injector }
    );
  }

  onInboxSearchInput(event: Event): void {
    this.inboxQuery.set((event.target as HTMLInputElement | null)?.value ?? "");
  }

  onSelectThread(threadKey: string): void {
    this.resetTabTransients();
    this.bridge.selectThread(threadKey);
  }

  onBackToInbox(): void {
    this.resetTabTransients();
    this.bridge.backToInbox();
    this.bridge.requestDmThreadsRefresh();
    this.focusInboxOnRender();
  }

  onQuoteReply(note: LabeledNote): void {
    this.openMenuFor.set(null);
    this.bridge.setReplyingTo({
      id: note.id,
      who: note.who,
      text: note.text || (note.attachment ? CHAT_LABELS.imagePlaceholder : ""),
    });
    this.chatInput()?.nativeElement.focus();
  }

  onCancelReply(): void {
    this.bridge.setReplyingTo(null);
  }

  replySnippet(replyId: string | undefined): string {
    if (!replyId) return "";
    return this.replySnippets().get(replyId) ?? CHAT_LABELS.earlierMessage;
  }

  onToggleNoteMenu(id: string): void {
    this.openMenuFor.update((cur) => (cur === id ? null : id));
  }

  formatThreadTime(ts: number): string {
    return ts > 0 ? formatMessageTime(ts) : "";
  }

  onQuickChatKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeQuickChat();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const input = this.quickChatInput()?.nativeElement;
      const text = (input?.value ?? "").trim();
      if (text) {
        const returnFocus = this.quickChatReturnFocus;
        this.quickChatReturnFocus = null;
        this.bridge.sendQuickChat(text);
        this.restoreQuickChatFocus(returnFocus);
      } else {
        this.closeQuickChat();
      }
      if (input) input.value = "";
    }
  }

  // Image attachments.
  attachmentUrl(id: string): string {
    return chatAttachmentUrl(id);
  }

  onAttachClick(): void {
    if (!this.canClickAttach()) return;
    this.attachmentError.set(null);
    this.chatImageInput()?.nativeElement.click();
  }

  async onAttachmentPicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (input) input.value = ""; // allow picking the same file again
    if (!file) return;
    const gen = ++this.uploadGen;
    this.uploadAbort?.abort();
    const controller = new AbortController();
    this.uploadAbort = controller;
    const tab = this.bridge.activeTab();
    const threadKey = this.bridge.activeThreadKey();
    const scope = tab === "whisper" ? "dm" : "ephemeral";
    this.attachmentError.set(null);
    this.attachmentUploading.set(true);
    try {
      const wire = await this.bridge.uploadAttachment(file, scope, controller.signal);
      if (
        gen !== this.uploadGen ||
        !this.bridge.officeVisible() ||
        this.bridge.activeTab() !== tab ||
        this.bridge.activeThreadKey() !== threadKey
      ) {
        return;
      }
      this.pendingAttachment.set({ wire, name: file.name || CHAT_LABELS.imageNameFallback });
    } catch (err) {
      if (
        gen !== this.uploadGen ||
        !this.bridge.officeVisible() ||
        this.bridge.activeTab() !== tab ||
        this.bridge.activeThreadKey() !== threadKey
      ) {
        return;
      }
      const message = err instanceof Error && err.message ? err.message : CHAT_ERRORS.uploadFailed;
      this.attachmentError.set(message);
    } finally {
      if (this.uploadAbort === controller) this.uploadAbort = null;
      if (gen === this.uploadGen) this.attachmentUploading.set(false);
    }
  }

  onRemoveAttachment(): void {
    if (this.attachmentUploading()) return;
    this.pendingAttachment.set(null);
    this.attachmentError.set(null);
    this.chatInput()?.nativeElement.focus();
  }

  onToggleSound(): void {
    this.bridge.toggleSound();
  }

  onToggleNotify(): void {
    void this.bridge.toggleBrowserNotifications();
  }

  onClearWhisper(): void {
    this.resetTabTransients();
    this.bridge.backToInbox();
    this.bridge.requestDmThreadsRefresh();
    this.focusInboxOnRender();
  }

  // Whisper recipient picker.
  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.pickerQuery.set(target?.value ?? "");
  }

  onSearchKeydown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter") return;
    event.preventDefault();
    const q = this.normalizedQuery();
    if (!q) return;
    const exact = this.filteredMembers().find((m) => m.username === q);
    const peers = this.filteredMembers();
    const only = peers.length === 1 ? peers[0] : undefined;
    if (this.groupMode()) {
      if (exact) {
        this.onToggleGroupMember(exact);
        this.pickerQuery.set("");
        return;
      }
      if (only) {
        this.onToggleGroupMember(only);
        this.pickerQuery.set("");
        return;
      }
      const handle = this.manualHandle();
      if (handle) this.onPickHandle(handle);
      return;
    }
    if (exact) {
      this.onPickMember(exact);
      return;
    }
    if (only) {
      this.onPickMember(only);
      return;
    }
    const handle = this.manualHandle();
    if (handle) this.onPickHandle(handle);
  }

  onToggleGroupMode(): void {
    const next = !this.groupMode();
    this.groupMode.set(next);
    if (!next) this.groupSelected.set([]);
  }

  toggleGroupUsername(username: string): void {
    this.groupSelected.update((list) =>
      list.includes(username) ? list.filter((u) => u !== username) : [...list, username]
    );
  }

  onToggleGroupMember(member: ChatDirectoryUser): void {
    this.toggleGroupUsername(member.username);
  }

  onRemoveGroupMember(username: string): void {
    this.groupSelected.update((list) => list.filter((u) => u !== username));
  }

  onStartGroupWhisper(): void {
    const targets = this.groupSelected();
    if (targets.length < 2) return;
    this.groupMode.set(false);
    this.groupSelected.set([]);
    this.pickerQuery.set("");
    this.bridge.requestWhisperGroup([...targets]);
  }

  onClearSearch(): void {
    this.pickerQuery.set("");
    this.whisperSearch()?.nativeElement.focus();
  }

  onPickMember(member: ChatDirectoryUser): void {
    this.pickerQuery.set("");
    this.groupMode.set(false);
    this.groupSelected.set([]);
    this.bridge.requestWhisperMember(member.username);
  }

  onReply(note: LabeledNote): void {
    this.bridge.requestReplyWhisper(
      note.from,
      note.who,
      note.groupId ? { groupId: note.groupId, members: note.members ?? [] } : undefined
    );
  }

  onLoadOlder(): void {
    this.bridge.requestLoadOlderHistory();
  }

  onRetryNote(note: LabeledNote): void {
    this.bridge.requestRetryMessage(note.id);
  }

  onDiscardNote(note: LabeledNote): void {
    this.bridge.requestDiscardMessage(note.id);
  }

  onPickHandle(handle: string): void {
    this.pickerQuery.set("");
    if (this.groupMode()) {
      this.toggleGroupUsername(handle);
      this.whisperSearch()?.nativeElement.focus();
      return;
    }
    this.bridge.requestWhisperMember(handle);
  }

  onRetryDirectory(): void {
    this.bridge.requestDirectoryRefresh();
  }

  initialOf(name: string): string {
    return initialOfName(name);
  }

  memberAria(member: ChatDirectoryUser): string {
    return CHAT_ARIA.whisperToMember(
      member.name,
      member.username,
      member.online ? CHAT_LABELS.presenceOnline : CHAT_LABELS.presenceOffline
    );
  }

  groupMemberAria(member: ChatDirectoryUser): string {
    const selected = this.groupSelected().includes(member.username);
    return CHAT_ARIA.groupMemberToggle(selected, member.name, member.username);
  }
}
