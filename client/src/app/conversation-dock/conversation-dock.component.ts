import { Component, computed, DestroyRef, effect, inject, signal } from "@angular/core";
import {
  PRESENCE_STATUSES,
  PRESENCE_TEXT_MAX,
  type PresenceStatus,
  presenceStatusLabel,
  sanitizeStatusText,
} from "../../presence";
import { mediaLockReason, mediaLockTooltip, type MediaLockReason } from "../media-lock";
import { SHARE_QUALITY_PRESETS, sharePreset, type ShareQualityId } from "../../sharePrefs";
import { BOOKING_BRIDGE } from "../booking-bridge";
import { CHAT_BRIDGE } from "../chat-bridge";
import { MINI_MODE_BRIDGE } from "../mini-mode/mini-mode-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { STATUS_BRIDGE } from "../status-bridge";
import { VOICE_BRIDGE } from "../voice-bridge";
import { matchShortcut, shortcutCopy } from "../media-shortcuts";
import { shortcutContextAllows } from "../shortcut-guard";
import { buildDockAria, DOCK_LABELS } from "./conversation-dock-messages";

type DockPopoverKind = "mic" | "share" | "status" | "presenterQuality" | "presenterAudience";

/**
 * Centered Bottom Conversation Dock: separates live call and presence actions
 * (`Mic ▾` with Alt/Option+M shortcut, 1-click `Share ▾` with Alt/Option+S shortcut
 * and quality caret, 1-click `Status ▾`, `Group`, `Chat`) from personal
 * utilities, plus a unified
 * Gather-style floating Presenter Bar and non-hidden hand-over/approval banners
 * above the dock.
 */
@Component({
  selector: "app-conversation-dock",
  templateUrl: "./conversation-dock.component.html",
  styleUrls: ["./conversation-dock.component.css", "../tooltip-glass.css"],
})
export class ConversationDockComponent {
  readonly self = inject(SELF_CARD_BRIDGE);
  readonly voice = inject(VOICE_BRIDGE);
  readonly status = inject(STATUS_BRIDGE);
  readonly chat = inject(CHAT_BRIDGE);
  readonly booking = inject(BOOKING_BRIDGE);
  readonly mini = inject(MINI_MODE_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);

  readonly presenceStatuses = PRESENCE_STATUSES;
  readonly statusTextMax = PRESENCE_TEXT_MAX;
  readonly qualityPresets = SHARE_QUALITY_PRESETS;
  readonly statusLabel = presenceStatusLabel;
  readonly shortcuts = shortcutCopy();
  readonly mediaShortcuts = this.shortcuts.labels;
  readonly shortcutAria = this.shortcuts.aria;
  private readonly dockAria = buildDockAria(this.shortcuts.labels);

  readonly openPopover = signal<DockPopoverKind | null>(null);
  readonly draftStatusText = signal("");

  readonly visible = computed(() => this.self.officeVisible());
  private readonly stageListener = computed(() => {
    const stage = this.voice.stage();
    return (
      !!stage && stage.active && (this.voice.ownRole() === "listener" || this.voice.listenOnly())
    );
  });
  readonly lockReason = computed<MediaLockReason>(() =>
    mediaLockReason({
      stageListener: this.stageListener(),
      timedOut: this.self.moderationTimedOut(),
      muted: this.self.moderationMuted(),
      canTalk: this.self.canTalk(),
    })
  );
  readonly micLocked = computed(() => this.lockReason() !== null);
  readonly micStateLabel = computed(() => {
    if (this.micLocked()) return DOCK_LABELS.micLocked;
    return this.self.micLive() ? DOCK_LABELS.micMute : DOCK_LABELS.micMuted;
  });
  readonly micAria = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason);
    return this.self.micLive() ? this.dockAria.micMute : this.dockAria.micUnmute;
  });
  readonly shareHolderName = computed(
    () => this.self.activePresenterName() || DOCK_LABELS.presenterFallback
  );
  readonly shareGrantClock = computed(() => {
    const seconds = this.self.shareGrantSecondsLeft();
    if (seconds === null) return "";
    const safe = Math.max(0, seconds);
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  });
  readonly shareAria = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason, "share");
    if (this.self.shareLive()) return this.dockAria.shareStop;
    if (this.self.shareRequestPending()) {
      return this.dockAria.shareCancelRequest(this.shareHolderName());
    }
    if (this.self.shareRequestApproved()) {
      const clock = this.shareGrantClock();
      return clock ? this.dockAria.shareStartNowClock(clock) : this.dockAria.shareStartNow;
    }
    const presenter = this.self.activePresenterName();
    if (presenter) {
      return this.dockAria.shareTakeOver(presenter);
    }
    return this.dockAria.shareDefault;
  });
  readonly shareBtnLabel = computed(() => {
    if (this.self.shareLive()) return DOCK_LABELS.shareSharing;
    if (this.self.shareRequestApproved()) return DOCK_LABELS.shareStart;
    if (this.self.shareRequestPending()) return DOCK_LABELS.shareWaiting;
    if (this.self.activePresenterName()) return DOCK_LABELS.shareTakeOver;
    return DOCK_LABELS.shareDefault;
  });
  readonly currentQualityPreset = computed(() => sharePreset(this.self.shareQuality()));
  readonly currentQualityShort = computed(() => `${this.currentQualityPreset().height}p`);
  readonly shareAudioLabel = computed(() => {
    if (!this.self.shareHasAudio()) return DOCK_LABELS.shareAudioNone;
    return this.self.shareAudioMuted() ? DOCK_LABELS.shareAudioMuted : DOCK_LABELS.shareAudioOn;
  });
  readonly shareAudioAria = computed(() => {
    if (!this.self.shareHasAudio()) return this.dockAria.shareAudioNone;
    return this.self.shareAudioMuted()
      ? this.dockAria.shareAudioUnmute
      : this.dockAria.shareAudioMute;
  });
  readonly shareAudienceSummary = computed(() => {
    const detail = this.self.shareAudienceDetail();
    if (detail) return detail;
    const count = this.self.shareAudienceCount();
    if (count === null) return "";
    const scope = this.self.shareAudienceScope() || DOCK_LABELS.areaFallback;
    return DOCK_LABELS.visibleTo(count, scope);
  });
  readonly hasShareAudienceDetail = computed(
    () => this.self.shareAudienceNames().length > 0 || this.shareAudienceSummary().length > 0
  );
  readonly currentStatusLabel = computed(() => presenceStatusLabel(this.status.selfStatus()));
  readonly statusTooltip = computed(() => this.dockAria.status(this.currentStatusLabel()));
  readonly groupCount = computed(() => (this.voice.active() ? this.voice.otherCount() + 1 : 0));
  readonly groupTooltip = computed(() => this.dockAria.group(this.groupCount()));
  readonly micCaretTooltip = this.dockAria.micOptions;
  readonly shareCaretTooltip = this.dockAria.shareQuality;
  readonly watchingCount = computed(() => this.self.shareAudienceCount() ?? 0);
  readonly chatUnread = computed(() => this.chat.unread());
  readonly chatTooltip = computed(() => {
    if (this.chat.ledgerOpen()) return this.dockAria.dockChatClose;
    const unread = this.chatUnread();
    return unread > 0 ? this.dockAria.dockChatUnread(unread) : this.dockAria.dockChatOpen;
  });
  readonly presenterChatLabel = computed(() => {
    if (this.chat.ledgerOpen()) return this.dockAria.chatClose;
    const unread = this.chat.unread();
    return unread > 0 ? this.dockAria.chatUnread(unread) : this.dockAria.chatOpen;
  });
  readonly presenterChatBadge = computed(() => {
    const unread = this.chat.unread();
    return unread > 0 ? (unread > 9 ? "9+" : String(unread)) : "";
  });

  private readonly onWindowKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.key === "Escape" && this.openPopover() !== null) {
      event.preventDefault();
      this.closePopover(true);
      return;
    }
    // Media shortcuts use Alt/Option on all platforms when not typing,
    // repeating, or under a modal.
    const shortcut = matchShortcut(event, "media");
    if (!shortcut) return;
    if (!shortcutContextAllows(this.visible())) return;
    event.preventDefault();
    if (shortcut === "mic") {
      if (!this.micLocked()) this.self.requestMic();
      return;
    }
    this.onShareShortcut();
  };

  private readonly onDocPointerDown = (event: Event): void => {
    if (this.openPopover() === null) return;
    const target = event.target;
    if (target instanceof Element && target.closest("#dockStack")) return;
    this.openPopover.set(null);
  };

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onWindowKeyDown);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("pointerdown", this.onDocPointerDown, true);
    }
    this.destroyRef.onDestroy(() => {
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", this.onWindowKeyDown);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", this.onDocPointerDown, true);
      }
    });
    effect(() => {
      if (!this.visible()) this.openPopover.set(null);
    });
    effect(() => {
      const pop = this.openPopover();
      if (!this.self.shareLive() && (pop === "presenterQuality" || pop === "presenterAudience")) {
        this.openPopover.set(null);
      }
    });
  }

  private popoverTriggerId(kind: DockPopoverKind): string {
    switch (kind) {
      case "mic":
        return "dockMicCaret";
      case "share":
        return "dockShareCaret";
      case "status":
        return "dockStatusBtn";
      case "presenterQuality":
        return "dockShareQualityBtn";
      case "presenterAudience":
        return "dockShareAudienceBtn";
    }
  }

  private closePopover(restoreFocus: boolean): void {
    const kind = this.openPopover();
    if (kind === null) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusInside = active instanceof Element && !!active.closest(".dock-popover");
    this.openPopover.set(null);
    if (restoreFocus && focusInside) {
      document.getElementById(this.popoverTriggerId(kind))?.focus();
    }
  }

  togglePopover(kind: DockPopoverKind): void {
    if (this.openPopover() === kind) {
      this.closePopover(false);
      return;
    }
    if (kind === "status") this.draftStatusText.set(this.status.selfStatusText());
    this.openPopover.set(kind);
  }

  private onShareShortcut(): void {
    if (this.self.shareLive() || this.self.shareRequestPending()) {
      this.onShareClick();
      return;
    }
    if (this.self.shareStartPopoverOpen()) {
      this.self.setShareStartPopoverOpen(false);
      return;
    }
    if (this.micLocked()) return;
    this.onShareClick();
  }

  onShareClick(): void {
    this.closePopover(false);
    if (this.self.shareLive()) {
      this.self.requestShare();
      return;
    }
    if (this.self.shareRequestPending()) {
      this.self.requestCancelShareRequest();
      return;
    }
    if (this.self.shareRequestApproved()) {
      this.self.requestShare();
      return;
    }
    // 1-click start with persisted preset; confirmation popover on takeover
    // and while Mini mode is open so the screen-capture privacy warning shows.
    if (this.self.activePresenterName() || this.mini.open()) {
      this.self.setShareStartPopoverOpen(true);
      return;
    }
    this.self.requestShare();
  }

  openMiniMode(): void {
    this.closePopover(false);
    this.mini.requestOpen();
  }

  onSelectQuality(quality: ShareQualityId): void {
    this.self.requestShareQuality(quality);
    this.closePopover(true);
  }

  openBooking(): void {
    this.closePopover(false);
    this.booking.requestOpen();
  }

  onPickStatus(status: PresenceStatus): void {
    this.status.requestSetPresence(status, sanitizeStatusText(this.draftStatusText()));
    this.closePopover(true);
  }

  onStatusTextInput(event: Event): void {
    this.draftStatusText.set((event.target as HTMLInputElement | null)?.value ?? "");
  }

  onSaveStatusText(event: Event): void {
    event.preventDefault();
    this.status.requestSetPresence(
      this.status.selfStatus(),
      sanitizeStatusText(this.draftStatusText())
    );
    this.closePopover(true);
  }

  onToggleChat(): void {
    this.closePopover(false);
    if (this.chat.ledgerOpen()) this.chat.closeLedger();
    else {
      this.chat.openLedger();
      this.chat.requestComposerFocus();
    }
  }

  onToggleGroup(): void {
    this.closePopover(false);
    if (typeof document !== "undefined") {
      const strip = document.getElementById("groupStrip");
      if (strip) strip.scrollIntoView({ block: "nearest", inline: "nearest" });
      document.getElementById("voiceToggle")?.click();
    }
  }

  onTogglePin(): void {
    this.self.requestSetSharePinMovement(!this.self.sharePinMovement());
  }

  onTogglePreview(): void {
    this.self.setSharePreviewCollapsed(!this.self.sharePreviewCollapsed());
  }
}
