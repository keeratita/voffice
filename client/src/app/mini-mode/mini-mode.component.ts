import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  Injector,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import {
  PRESENCE_STATUSES,
  normalizePresenceStatus,
  presenceStatusLabel,
  presenceSummary,
  type PresenceStatus,
} from "../../presence";
import { connectionStatusLabel } from "../../connection";
import { mediaLockReason, mediaLockTooltip } from "../media-lock";
import { PUSH_TO_TALK_KEY_LABEL } from "../../ptt";
import { AUDIO_BRIDGE } from "../audio-bridge";
import { CHAT_BRIDGE } from "../chat-bridge";
import { MINI_MODE_BRIDGE } from "./mini-mode-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { STATUS_BRIDGE } from "../status-bridge";
import { VOICE_BRIDGE, type VoiceMemberView } from "../voice-bridge";
import { matchShortcut, shortcutCopy } from "../media-shortcuts";
import { shortcutContextAllows } from "../shortcut-guard";
import { miniModeHints, MINI_MODE_LABELS, MINI_MODE_STATUS } from "./mini-mode-messages";

interface MiniRosterMember extends VoiceMemberView {
  presence: PresenceStatus;
  statusDetail: string;
  ariaLabel: string;
  initial: string;
}

/**
 * Mini mode view rendered inside a Document Picture-in-Picture
 * window by MiniModeService (lazy chunk, same injector). Presentation only:
 * reads existing bridges and calls existing handlers. Availability-aware voice
 * roster with inline member actions, counts-only chat, sharing-collapse
 * privacy, stage Raise/Cancel/Yield, status/DND and one polite live region
 * (mic changes, new mention and poked feedback).
 */
@Component({
  selector: "app-mini-mode",
  templateUrl: "./mini-mode.component.html",
  styleUrl: "./mini-mode.css",
})
export class MiniModeComponent {
  readonly mini = inject(MINI_MODE_BRIDGE);
  readonly voice = inject(VOICE_BRIDGE);
  readonly status = inject(STATUS_BRIDGE);
  readonly self = inject(SELF_CARD_BRIDGE);
  readonly chat = inject(CHAT_BRIDGE);
  readonly audio = inject(AUDIO_BRIDGE);
  private readonly host = inject(ElementRef) as ElementRef<HTMLElement>;
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly ownerDocument = this.host.nativeElement.ownerDocument;

  private readonly micButton = viewChild<ElementRef<HTMLButtonElement>>("micButton");
  private readonly shareButton = viewChild<ElementRef<HTMLButtonElement>>("shareButton");
  private readonly shareConfirmPrimary =
    viewChild<ElementRef<HTMLButtonElement>>("shareConfirmPrimary");
  private readonly memberActionFirst =
    viewChild<ElementRef<HTMLButtonElement>>("memberActionFirst");
  readonly presenceStatuses = PRESENCE_STATUSES;
  readonly pttKeyLabel = PUSH_TO_TALK_KEY_LABEL;
  readonly shortcuts = shortcutCopy();
  readonly shortcutAria = this.shortcuts.aria;
  private readonly hints = miniModeHints(this.shortcuts.labels);
  readonly outsideHint = MINI_MODE_STATUS.outsideVoiceHint;
  readonly sharingPrivacy = MINI_MODE_STATUS.sharingPrivacy;

  readonly live = computed(() => this.status.connectionPhase() === "live");
  readonly sharing = computed(() => this.self.shareLive());
  readonly stage = computed(() => {
    const stage = this.voice.stage();
    return stage && stage.active ? stage : null;
  });
  readonly outside = computed(() => !this.voice.active());
  readonly isStageSpeaker = computed(() => this.voice.ownRole() === "speaker");
  readonly isStageListener = computed(
    () => this.voice.ownRole() === "listener" || this.voice.listenOnly()
  );
  readonly queued = computed(() => this.stage()?.queue.some((p) => p.isMe) ?? false);
  readonly queuePosition = computed(() => {
    const index = this.stage()?.queue.findIndex((p) => p.isMe) ?? -1;
    return index >= 0 ? index + 1 : 0;
  });
  readonly micLockReason = computed(() =>
    mediaLockReason({
      live: this.live(),
      stageListener: !!(this.stage() && this.isStageListener()),
      timedOut: this.self.moderationTimedOut(),
      muted: this.self.moderationMuted(),
      canTalk: this.self.canTalk(),
    })
  );
  readonly micLocked = computed(() => this.micLockReason() !== null);
  readonly micActionLabel = computed(() => {
    switch (this.micLockReason()) {
      case "offline":
        return MINI_MODE_LABELS.mic.offline;
      case "stage_listener":
      case "not_in_scope":
        return MINI_MODE_LABELS.mic.locked;
      case "timed_out":
        return MINI_MODE_LABELS.mic.timedOut;
      case "server_muted":
        return MINI_MODE_LABELS.mic.serverMuted;
      case null:
        return this.self.micLive() ? MINI_MODE_LABELS.mic.mute : MINI_MODE_LABELS.mic.unmute;
    }
  });
  readonly micTooltip = computed(() => {
    const reason = this.micLockReason();
    if (reason) return mediaLockTooltip(reason);
    return this.self.micLive() ? this.hints.muteMic : this.hints.toggleMic;
  });
  readonly shareConfirmOpen = signal(false);
  readonly shareConfirmTitle = computed(() => {
    const presenter = this.self.activePresenterName();
    return presenter
      ? MINI_MODE_LABELS.share.confirmTakeOverTitle(presenter)
      : MINI_MODE_LABELS.share.confirmStartTitle;
  });
  readonly shareConfirmAction = computed(() =>
    this.self.activePresenterName()
      ? MINI_MODE_LABELS.share.confirmTakeOver
      : MINI_MODE_LABELS.share.confirmStart
  );
  readonly shareConfirmCancelLabel = MINI_MODE_LABELS.share.cancel;
  readonly shareConfirmWarning = this.hints.shareConfirm;
  readonly confirmStartTooltip = this.hints.confirmStart;
  readonly confirmCancelTooltip = this.hints.confirmCancel;
  readonly stopShareTooltip = this.hints.shareStop;
  readonly raiseHandTooltip = this.hints.raiseHand;
  readonly cancelHandTooltip = this.hints.cancelHand;
  readonly yieldStageTooltip = this.hints.yieldStage;
  readonly availabilityTooltip = computed(() => {
    if (!this.live()) return this.hints.availabilityPaused;
    return this.hints.availability(presenceStatusLabel(this.statusValue()));
  });
  readonly chatTooltip = computed(() => {
    const total = this.chatUnread();
    if (total === 0) return this.hints.chatEmpty;
    const parts: string[] = [];
    if (this.hereUnread() > 0) parts.push(`Here ${this.hereUnread()}`);
    if (this.messagesUnread() > 0) parts.push(`Messages ${this.messagesUnread()}`);
    if (this.mentionFlag()) parts.push("@mention");
    return this.hints.chatSummary(total, parts.join(", "));
  });
  readonly shareButtonLabel = computed(() => {
    if (this.self.shareRequestPending()) return MINI_MODE_LABELS.share.pending;
    const reason = this.micLockReason();
    if (reason) return mediaLockTooltip(reason, "share");
    if (this.self.shareRequestApproved()) return MINI_MODE_LABELS.share.start;
    const presenter = this.self.activePresenterName();
    return presenter ? MINI_MODE_LABELS.share.takeOver(presenter) : MINI_MODE_LABELS.share.start;
  });
  readonly shareButtonTooltip = computed(() => {
    if (this.self.shareRequestPending()) return this.hints.sharePending;
    const reason = this.micLockReason();
    if (reason) return mediaLockTooltip(reason, "share");
    if (this.self.shareRequestApproved()) return this.hints.shareReady;
    const presenter = this.self.activePresenterName();
    return presenter ? this.hints.shareTakeOver(presenter) : this.hints.shareStart;
  });
  readonly pttEnabled = computed(() => this.audio.pttEnabled());
  readonly regionLabel = computed(() => this.status.regionName() || MINI_MODE_LABELS.openFloor);
  readonly occupancyText = computed(() => {
    return MINI_MODE_STATUS.occupancy(this.status.occupancyCount(), this.status.occupancyCap());
  });
  readonly connectionText = computed(() => {
    const phase = this.status.connectionPhase();
    if (phase === "live") return "";
    if (phase === "offline") return MINI_MODE_STATUS.offlinePaused;
    if (phase === "replaced") return MINI_MODE_STATUS.replacedPaused;
    const label = connectionStatusLabel({ phase, attempt: this.status.connectionAttempt() });
    return label;
  });
  readonly statusValue = computed(() => this.status.selfStatus());
  readonly statusNote = computed(() =>
    presenceSummary(this.status.selfStatus(), this.status.selfStatusText())
  );
  readonly dndOn = computed(() => this.status.selfStatus() === "dnd");
  readonly voiceHeading = computed(() => {
    if (this.outside()) return MINI_MODE_STATUS.outsideVoice;
    if (this.stage()) return MINI_MODE_STATUS.listenOnlyStage(this.voice.space());
    return this.voice.space()
      ? MINI_MODE_STATUS.inVoiceSpace(this.voice.space())
      : MINI_MODE_STATUS.inVoice;
  });
  readonly voiceChip = computed<{ label: string; tone: "live" | "stage" | "muted" }>(() => {
    if (this.outside()) return { label: MINI_MODE_LABELS.voiceChip.muted, tone: "muted" };
    if (this.stage()) {
      return {
        label: this.isStageSpeaker()
          ? MINI_MODE_LABELS.voiceChip.onStage
          : MINI_MODE_LABELS.voiceChip.stage,
        tone: "stage",
      };
    }
    return { label: MINI_MODE_LABELS.voiceChip.live, tone: "live" };
  });
  readonly chatUnread = computed(() => this.chat.unread());
  readonly mentionFlag = computed(() => this.chat.mentionUnread());
  readonly messagesUnread = computed(() => this.chat.tabUnread().whisper);
  readonly hereUnread = computed(() => {
    const counts = this.chat.tabUnread();
    return counts.region + counts.nearby;
  });
  readonly watchingText = computed(() => {
    const count = this.self.shareAudienceCount();
    const detail = this.self.shareAudienceDetail();
    if (detail) return MINI_MODE_STATUS.sharingDetail(detail);
    return MINI_MODE_STATUS.sharingWatching(count ?? 0);
  });
  readonly liveAnnouncement = signal("");
  readonly selectedMemberId = signal<string | null>(null);
  readonly roster = computed<MiniRosterMember[]>(() => {
    const online = new Map(this.status.onlineUsers().map((user) => [user.id, user]));
    const ownStatus = this.status.selfStatus();
    const ownStatusText = this.status.selfStatusText();
    return this.voice.members().map((member) => {
      const peer = online.get(member.id);
      const presence = normalizePresenceStatus(member.isMe ? ownStatus : peer?.status);
      const statusText = member.isMe ? ownStatusText : (peer?.statusText ?? "");
      const statusDetail = presenceSummary(presence, statusText);
      return {
        ...member,
        presence,
        statusDetail,
        initial: this.initialOf(member.name),
        ariaLabel: `${member.name}${member.isMe ? " (you)" : ""}, ${statusDetail}, ${
          member.micLive ? "mic on" : "muted"
        }${member.speaking ? ", speaking" : ""}`,
      };
    });
  });
  readonly selectedMember = computed<MiniRosterMember | null>(() => {
    const id = this.selectedMemberId();
    return id ? (this.roster().find((member) => member.id === id) ?? null) : null;
  });
  readonly selectedPeerMuted = computed(() => {
    const member = this.selectedMember();
    return !!member && this.voice.peerMutedIds().has(member.id);
  });

  private liveInit = false;
  private prevMic = false;
  private prevMention = false;

  private readonly onShortcutKeyDown = (event: KeyboardEvent): void => {
    const shortcut = matchShortcut(event, "media");
    if (!shortcut) return;
    if (!shortcutContextAllows(true, this.ownerDocument)) return;
    event.preventDefault();
    event.stopPropagation();
    if (shortcut === "mic") this.toggleMicShortcut();
    else this.toggleShareShortcut();
  };

  constructor() {
    const view = (this.ownerDocument?.defaultView ?? null) as Window | null;
    if (view) {
      view.addEventListener("keydown", this.onShortcutKeyDown);
      this.destroyRef.onDestroy(() => {
        view.removeEventListener("keydown", this.onShortcutKeyDown);
      });
    }
    afterNextRender(
      () => {
        this.micButton()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
    effect(() => {
      const selectedId = this.selectedMemberId();
      if (
        selectedId !== null &&
        (this.sharing() || !this.roster().some((member) => member.id === selectedId))
      ) {
        this.selectedMemberId.set(null);
      }
    });
    effect(() => {
      if (
        this.shareConfirmOpen() &&
        (this.sharing() || !this.live() || this.self.shareRequestPending())
      ) {
        this.shareConfirmOpen.set(false);
      }
    });
    effect(() => {
      const mic = this.self.micLive();
      const mention = this.chat.mentionUnread();
      if (this.liveInit) {
        if (mic !== this.prevMic) {
          this.liveAnnouncement.set(mic ? MINI_MODE_STATUS.micOn : MINI_MODE_STATUS.micMuted);
        }
        if (mention && !this.prevMention) {
          this.liveAnnouncement.set(MINI_MODE_STATUS.newMention);
        }
      }
      this.prevMic = mic;
      this.prevMention = mention;
      this.liveInit = true;
    });
    this.destroyRef.onDestroy(() => {
      this.liveAnnouncement.set("");
    });
  }

  onMicClick(): void {
    if (this.micLocked()) return;
    this.self.requestMic();
  }

  toggleMicShortcut(): void {
    if (this.micLocked()) return;
    this.self.requestMic();
  }

  onShareClick(): void {
    if (!this.live()) return;
    if (this.self.shareRequestPending()) {
      this.self.requestCancelShareRequest();
      return;
    }
    if (this.micLocked()) return;
    this.openShareConfirm();
  }

  toggleShareShortcut(): void {
    if (!this.live()) return;
    if (this.sharing()) {
      this.stopSharing();
      return;
    }
    if (this.self.shareRequestPending()) {
      this.self.requestCancelShareRequest();
      return;
    }
    if (this.micLocked()) return;
    this.openShareConfirm();
  }

  openShareConfirm(): void {
    if (!this.live() || this.micLocked() || this.self.shareRequestPending()) return;
    this.closeMemberActions(false);
    this.shareConfirmOpen.set(true);
    afterNextRender(
      () => {
        if (this.shareConfirmOpen()) this.shareConfirmPrimary()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }

  cancelShareConfirm(restoreFocus = true): void {
    if (!this.shareConfirmOpen()) return;
    this.shareConfirmOpen.set(false);
    if (!restoreFocus) return;
    afterNextRender(
      () => {
        if (this.shareConfirmOpen()) return;
        const button = this.shareButton()?.nativeElement;
        if (button && !button.disabled) button.focus();
      },
      { injector: this.injector }
    );
  }

  confirmShare(): void {
    if (!this.live() || this.micLocked()) {
      this.cancelShareConfirm(false);
      return;
    }
    this.shareConfirmOpen.set(false);
    this.self.requestShare();
  }

  onStatusChange(event: Event): void {
    if (!this.live()) return;
    const select = event.target as HTMLSelectElement | null;
    const status = normalizePresenceStatus(select?.value as PresenceStatus);
    this.status.requestSetPresence(status, this.status.selfStatusText());
  }

  toggleDnd(): void {
    if (!this.live()) return;
    const next: PresenceStatus = this.dndOn() ? "online" : "dnd";
    this.status.requestSetPresence(next, this.status.selfStatusText());
  }

  raiseHand(): void {
    if (!this.live()) return;
    this.voice.requestStageAction("raise");
  }

  cancelHand(): void {
    if (!this.live()) return;
    this.voice.requestStageAction("cancel");
  }

  yieldStage(): void {
    if (!this.live()) return;
    this.voice.requestStageAction("yield");
  }

  stopSharing(): void {
    this.self.requestShare();
  }

  returnToMain(): void {
    this.mini.requestClose();
  }

  onMemberClick(member: MiniRosterMember): void {
    if (member.isMe) return;
    if (this.selectedMemberId() === member.id) {
      this.closeMemberActions(true);
      return;
    }
    this.selectedMemberId.set(member.id);
    const memberId = member.id;
    afterNextRender(
      () => {
        const first = this.memberActionFirst()?.nativeElement;
        if (first && !first.disabled && this.selectedMemberId() === memberId) first.focus();
      },
      { injector: this.injector }
    );
  }

  onEscape(event: Event): void {
    if (this.shareConfirmOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.cancelShareConfirm(true);
      return;
    }
    if (!this.selectedMemberId()) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeMemberActions(true);
  }

  closeMemberActions(restoreFocus = false): void {
    const memberId = this.selectedMemberId();
    if (!memberId) return;
    this.selectedMemberId.set(null);
    if (!restoreFocus) return;
    afterNextRender(
      () => {
        const cards = this.host.nativeElement.querySelectorAll<HTMLButtonElement>(
          ".mini-member[data-member-id]"
        );
        for (const card of cards) {
          if (card.dataset["memberId"] === memberId) {
            card.focus();
            break;
          }
        }
      },
      { injector: this.injector }
    );
  }

  pokeSelected(): void {
    const member = this.selectedMember();
    if (!member) return;
    this.voice.requestPokePeer(member.id);
    this.liveAnnouncement.set(MINI_MODE_STATUS.poked(member.name));
    this.closeMemberActions(true);
  }

  whisperSelected(): void {
    const member = this.selectedMember();
    if (!member) return;
    this.voice.requestWhisperPeer(member.id);
    this.selectedMemberId.set(null);
    this.mini.requestClose();
  }

  toggleSelectedPeerMuted(): void {
    const member = this.selectedMember();
    if (!member) return;
    this.voice.requestSetPeerMuted(member.id, !this.voice.peerMutedIds().has(member.id));
  }

  memberActionsLabel(name: string): string {
    return MINI_MODE_LABELS.memberActions(name);
  }

  pokeMemberLabel(name: string): string {
    return MINI_MODE_LABELS.pokeMember(name);
  }

  whisperMemberLabel(name: string): string {
    return MINI_MODE_LABELS.whisperMember(name);
  }

  muteMemberLabel(name: string): string {
    return MINI_MODE_LABELS.muteForMe(name, this.selectedPeerMuted());
  }

  closeMemberActionsLabel(name: string): string {
    return MINI_MODE_LABELS.closeMemberActions(name);
  }

  initialOf(name: string): string {
    return Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  }

  presenceLabel(status: PresenceStatus): string {
    return presenceStatusLabel(status);
  }
}
