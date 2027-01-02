import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  Injector,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { hslToHex } from "../../colors";
import { CHAT_BRIDGE } from "../chat-bridge";
import { MINI_MODE_BRIDGE } from "../mini-mode/mini-mode-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { VOICE_BRIDGE } from "../voice-bridge";
import { SHARE_QUALITY_PRESETS, type ShareQualityId } from "../../sharePrefs";
import { isTyping } from "../../dom";
import { shortcutCopy } from "../media-shortcuts";
import { mediaLockReason, mediaLockTooltip } from "../media-lock";
import { hasOpenDialog, hasOpenLayerAbove } from "../ui-layers";
import { SELF_CARD_ARIA, SELF_CARD_LABELS, selfCardTooltips } from "./self-card-messages";

/**
 * Angular standalone self-card: owns the
 * bottom-left identity, media/share/home, customizer, object-name and account
 * controls with signal-derived labels, tooltips, locked/live classes and ARIA
 * state, plus the pre-share popover, 1-to-1 hand-over copy/countdown,
 * collapsible preview and optional movement-pin guard. The HUD bridge
 * publishes live state and performs actions against Media/scene/WS.
 */
@Component({
  selector: "app-self-card",
  templateUrl: "./self-card.component.html",
  styleUrls: ["./self-card.component.css", "../tooltip-glass.css"],
})
export class SelfCardComponent {
  readonly bridge = inject(SELF_CARD_BRIDGE);
  readonly chat = inject(CHAT_BRIDGE);
  readonly mini = inject(MINI_MODE_BRIDGE);
  readonly voice = inject(VOICE_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  readonly shareQualityPresets = SHARE_QUALITY_PRESETS;
  readonly shortcuts = shortcutCopy();
  readonly shortcutAria = this.shortcuts.aria;
  private readonly tooltips = selfCardTooltips(this.shortcuts.labels);

  private readonly shareButton = viewChild<ElementRef<HTMLButtonElement>>("shareButton");
  private readonly previewEnlargeButton =
    viewChild<ElementRef<HTMLButtonElement>>("previewEnlargeButton");
  private readonly previewChatButton =
    viewChild<ElementRef<HTMLButtonElement>>("previewChatButton");
  private prevShareLive = false;
  private wasSharePopoverVisible = false;
  private shareTriggerId: "shareBtn" | "dockShareBtn" = "shareBtn";
  private isCompactViewport(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return (
      window.matchMedia("(max-width: 720px)").matches ||
      window.matchMedia("(pointer: coarse) and (max-height: 520px)").matches
    );
  }

  readonly voiceRosterOpen = signal(false);
  private readonly coarsePointer = signal(false);
  /** Document PiP Mini mode is desktop-only; mobile chrome keeps its 7-tool rail. */
  readonly miniModeVisible = computed(() => this.mini.supported() && !this.coarsePointer());
  readonly voiceRosterVisible = computed(
    () => this.bridge.officeVisible() && this.voiceRosterOpen()
  );
  readonly sharePreviewVisible = computed(
    () => this.bridge.shareLive() && this.bridge.sharePreviewLive()
  );
  readonly previewEnlarged = computed(
    () =>
      this.bridge.shareLive() &&
      this.bridge.sharePreviewLive() &&
      this.bridge.sharePreviewEnlarged() &&
      !this.bridge.sharePreviewCollapsed()
  );
  readonly previewChatLabel = computed(() => {
    if (this.chat.ledgerOpen()) return SELF_CARD_ARIA.previewChatClose;
    const unread = this.chat.unread();
    return unread > 0 ? SELF_CARD_ARIA.previewChatUnread(unread) : SELF_CARD_ARIA.previewChatOpen;
  });
  readonly previewChatBadge = computed(() => {
    const unread = this.chat.unread();
    return unread > 0 ? (unread > 9 ? "9+" : String(unread)) : "";
  });
  readonly previewChatText = SELF_CARD_LABELS.previewChat;
  readonly shareStartPopoverVisible = computed(
    () =>
      this.bridge.officeVisible() && this.bridge.shareStartPopoverOpen() && !this.bridge.shareLive()
  );
  readonly voiceSelfSpeaking = computed(() =>
    this.voice.members().some((member) => member.isMe && member.speaking)
  );
  /** Active listen-only stage for this Region, when one exists. */
  readonly stage = computed(() => {
    const stage = this.voice.stage();
    return stage && stage.active ? stage : null;
  });
  readonly isStageSpeaker = computed(() => this.voice.ownRole() === "speaker");
  readonly isStageListener = computed(
    () => this.voice.ownRole() === "listener" || this.voice.listenOnly()
  );
  readonly stageQueued = computed(() => this.stage()?.queue.some((p) => p.isMe) ?? false);
  readonly stageQueuePosition = computed(() => {
    const index = this.stage()?.queue.findIndex((p) => p.isMe) ?? -1;
    return index >= 0 ? index + 1 : 0;
  });
  readonly voiceCountLabel = computed(() => {
    const stage = this.stage();
    if (stage)
      return SELF_CARD_LABELS.voice.stageCount(stage.speakers.length, stage.listeningCount);
    return this.voice.active()
      ? SELF_CARD_LABELS.voice.inVoiceCount(this.voice.otherCount() + 1)
      : SELF_CARD_LABELS.voice.inactive;
  });
  readonly voiceToggleLabel = computed(() => {
    const label = this.voice.label();
    if (this.stage()) return SELF_CARD_ARIA.voiceStageToggle(label);
    return this.voice.active()
      ? SELF_CARD_ARIA.voiceActiveToggle(label)
      : SELF_CARD_ARIA.voiceIdleToggle(label);
  });
  readonly voiceRosterHeading = computed(() => {
    if (!this.voice.active()) return SELF_CARD_LABELS.voice.headingDefault;
    const space = this.voice.space();
    if (this.stage()) return SELF_CARD_LABELS.voice.stageHeading(space);
    return SELF_CARD_LABELS.voice.inVoiceHeading(space);
  });

  readonly dotColor = computed(() => {
    const hue = this.bridge.hue();
    return hue ? hslToHex(hue) : null;
  });
  readonly roleLabel = computed(() => {
    if (this.bridge.isAdmin()) return SELF_CARD_LABELS.role.keeper;
    if (this.bridge.isModerator()) return SELF_CARD_LABELS.role.moderator;
    if (this.bridge.isGuest()) return SELF_CARD_LABELS.role.guest;
    return SELF_CARD_LABELS.role.you;
  });
  readonly moderationNote = computed(() => {
    if (this.bridge.moderationTimedOut() && this.bridge.moderationMuted()) {
      return SELF_CARD_LABELS.moderation.timedOutAndMuted;
    }
    if (this.bridge.moderationTimedOut()) {
      return SELF_CARD_LABELS.moderation.timedOut;
    }
    if (this.bridge.moderationMuted()) {
      return SELF_CARD_LABELS.moderation.serverMuted;
    }
    return "";
  });
  readonly lockReason = computed(() =>
    mediaLockReason({
      stageListener: !!(this.stage() && this.isStageListener()),
      timedOut: this.bridge.moderationTimedOut(),
      muted: this.bridge.moderationMuted(),
      canTalk: this.bridge.canTalk(),
    })
  );
  readonly micLocked = computed(() => this.lockReason() !== null);
  readonly micLabel = computed(() => {
    const reason = this.lockReason();
    if (reason === "stage_listener") return SELF_CARD_ARIA.micStageListener;
    if (reason === "timed_out") return SELF_CARD_ARIA.micTimedOut;
    if (reason === "server_muted") return SELF_CARD_ARIA.micServerMuted;
    if (reason === "not_in_scope") return SELF_CARD_ARIA.micNotInScope;
    return this.bridge.micLive() ? SELF_CARD_ARIA.micMute : SELF_CARD_ARIA.micUnmute;
  });
  readonly micTooltip = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason);
    return this.bridge.micLive() ? this.tooltips.micMute : this.tooltips.micUnmute;
  });
  readonly shareGrantClock = computed(() => {
    const seconds = this.bridge.shareGrantSecondsLeft();
    if (seconds === null) return "";
    const safe = Math.max(0, seconds);
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  });
  readonly shareHolderName = computed(
    () => this.bridge.activePresenterName() || SELF_CARD_LABELS.presenterFallback
  );
  readonly shareLabel = computed(() => {
    const reason = this.lockReason();
    if (reason === "stage_listener") return SELF_CARD_ARIA.shareStageListener;
    if (reason === "timed_out") return SELF_CARD_ARIA.shareTimedOut;
    if (reason === "server_muted") return SELF_CARD_ARIA.shareServerMuted;
    if (reason === "not_in_scope") return SELF_CARD_ARIA.shareNotInScope;
    if (this.bridge.shareLive()) return SELF_CARD_ARIA.shareStop;
    if (this.bridge.shareRequestPending()) {
      return SELF_CARD_ARIA.shareWaitingCancel(this.shareHolderName());
    }
    if (this.bridge.shareRequestApproved()) {
      const clock = this.shareGrantClock();
      return clock ? SELF_CARD_ARIA.shareTurnClock(clock) : SELF_CARD_ARIA.shareTurn;
    }
    if (this.bridge.activePresenterName()) {
      return SELF_CARD_ARIA.shareAskTakeOver(this.shareHolderName());
    }
    return SELF_CARD_ARIA.shareDefault;
  });
  readonly shareTooltip = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason, "share");
    if (this.bridge.shareLive()) return this.tooltips.shareStop;
    if (this.bridge.shareRequestPending()) {
      return this.tooltips.shareWaitingCancel(this.shareHolderName());
    }
    if (this.bridge.shareRequestApproved()) {
      return this.tooltips.shareTurn;
    }
    if (this.bridge.activePresenterName()) {
      return this.tooltips.shareAskTakeOver(this.shareHolderName());
    }
    return this.tooltips.shareDefault;
  });
  readonly primaryShareLabel = computed(() =>
    this.bridge.activePresenterName()
      ? SELF_CARD_LABELS.primaryShareTakeOver
      : SELF_CARD_LABELS.primaryShareStart
  );
  readonly preShareAudienceLabel = computed(() => {
    const count = this.bridge.shareAudiencePreviewCount();
    if (count === null) return "";
    const scope = this.bridge.shareAudiencePreviewScope() || SELF_CARD_LABELS.areaFallback;
    return SELF_CARD_LABELS.preShareAudience(count, scope);
  });
  readonly shareAudienceLabel = computed(() => {
    const detail = this.bridge.shareAudienceDetail();
    if (detail) return detail;
    const count = this.bridge.shareAudienceCount();
    if (count === null) return "";
    const scope = this.bridge.shareAudienceScope() || SELF_CARD_LABELS.areaFallback;
    return SELF_CARD_LABELS.shareAudience(count, scope);
  });
  readonly watchingLabel = computed(() =>
    SELF_CARD_LABELS.watching(this.bridge.shareAudienceCount() ?? 0)
  );
  readonly requestCount = computed(() => this.bridge.shareRequests().length);
  readonly requestBadge = computed(() => {
    const n = this.requestCount();
    return n > 0 ? SELF_CARD_LABELS.requestBadge(n) : "";
  });
  readonly shareAudioLabel = computed(() => {
    if (!this.bridge.shareHasAudio()) return SELF_CARD_ARIA.shareAudioNone;
    return this.bridge.shareAudioMuted()
      ? SELF_CARD_ARIA.shareAudioUnmute
      : SELF_CARD_ARIA.shareAudioMute;
  });
  readonly homeLocked = computed(() => !this.bridge.hasHome());
  readonly homeLabel = computed(() =>
    this.bridge.hasHome()
      ? SELF_CARD_ARIA.homeRun(this.bridge.homeLabel())
      : SELF_CARD_ARIA.homeUnclaimed
  );
  readonly homeTooltip = computed(() =>
    this.bridge.hasHome()
      ? this.tooltips.homeRun(this.bridge.homeLabel() || SELF_CARD_LABELS.podFallback)
      : this.tooltips.homeUnclaimed
  );
  readonly namesLabel = computed(() =>
    this.bridge.namesPressed() ? SELF_CARD_ARIA.namesHide : SELF_CARD_ARIA.namesShow
  );
  readonly namesTitle = computed(() =>
    this.bridge.namesPressed() ? SELF_CARD_LABELS.namesOnTitle : SELF_CARD_LABELS.namesOffTitle
  );

  private readonly onPointerDown = (event: Event): void => {
    const target = event.target;
    if (this.bridge.shareStartPopoverOpen()) {
      if (target instanceof Element && target.closest("#shareStartPopover, #shareBtn")) {
        // keep
      } else {
        this.bridge.setShareStartPopoverOpen(false);
      }
    }
    if (!this.voiceRosterOpen()) return;
    if (target instanceof Element && target.closest("#voiceToggle, #voiceRoster")) return;
    this.voiceRosterOpen.set(false);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const doc = typeof document === "undefined" ? null : document;
    if (event.key === "p" || event.key === "P") {
      if (event.repeat || isTyping()) return;
      if (!this.sharePreviewVisible() || this.bridge.sharePreviewCollapsed()) return;
      if (hasOpenDialog(doc) || hasOpenLayerAbove("sharePopover", doc)) return;
      event.preventDefault();
      this.toggleEnlargedPreview();
      return;
    }
    if (event.key !== "Escape") return;
    // Higher-priority surfaces belong to the ledger/presenter components.
    if (hasOpenLayerAbove("sharePopover", doc)) return;
    if (this.bridge.sharePreviewEnlarged()) {
      event.preventDefault();
      this.closeEnlargedPreview(true);
      return;
    }
    if (this.bridge.shareStartPopoverOpen()) {
      event.preventDefault();
      this.closeSharePopover(true);
      return;
    }
    // Presenter stage fullscreen/focus/minimize unwinds before the roster.
    if (hasOpenLayerAbove("voiceRoster", doc)) return;
    if (!this.voiceRosterOpen()) return;
    event.preventDefault();
    const focusInRoster =
      doc !== null &&
      doc.activeElement instanceof Element &&
      doc.activeElement.closest("#voiceRoster") !== null;
    this.voiceRosterOpen.set(false);
    if (focusInRoster) doc?.getElementById("voiceToggle")?.focus();
  };

  constructor() {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mql = window.matchMedia("(pointer: coarse)");
      this.coarsePointer.set(mql.matches);
      const onChange = (event: MediaQueryListEvent): void => {
        this.coarsePointer.set(event.matches);
      };
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onChange);
        this.destroyRef.onDestroy(() => mql.removeEventListener("change", onChange));
      }
    }
    if (typeof document !== "undefined") {
      document.addEventListener("pointerdown", this.onPointerDown, true);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKeyDown);
    }
    this.destroyRef.onDestroy(() => {
      if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", this.onPointerDown, true);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", this.onKeyDown);
      }
      if (typeof document !== "undefined") {
        document.body.classList.remove("is-share-preview-enlarged");
      }
    });
    effect(() => {
      if (!this.bridge.officeVisible()) {
        this.voiceRosterOpen.set(false);
        this.bridge.setShareStartPopoverOpen(false);
        this.bridge.setSharePreviewEnlarged(false);
      }
    });
    if (typeof document !== "undefined") {
      const doc = document;
      effect(() => {
        const enlarged = this.previewEnlarged();
        doc.body.classList.toggle("is-share-preview-enlarged", enlarged);
      });
    }
    // Auto-collapse the preview on phones when a share begins; reset when it
    // ends so the next share starts in a predictable state.
    effect(() => {
      const live = this.bridge.shareLive();
      const started = live && !this.prevShareLive;
      this.prevShareLive = live;
      if (!live) {
        this.bridge.setSharePreviewEnlarged(false);
        return;
      }
      if (started && this.isCompactViewport()) {
        this.bridge.setSharePreviewCollapsed(true);
      }
    });
    effect(() => {
      const open = this.shareStartPopoverVisible();
      if (open && !this.wasSharePopoverVisible) {
        const activeId =
          typeof document !== "undefined" && document.activeElement instanceof HTMLElement
            ? document.activeElement.id
            : "";
        this.shareTriggerId = activeId === "dockShareBtn" ? "dockShareBtn" : "shareBtn";
        afterNextRender(
          () => {
            if (this.shareStartPopoverVisible()) {
              document.getElementById("shareStartPrimary")?.focus();
            }
          },
          { injector: this.injector }
        );
      } else if (!open && this.wasSharePopoverVisible) {
        const active = typeof document === "undefined" ? null : document.activeElement;
        if (active instanceof Element && active.closest("#shareStartPopover")) {
          const trigger = this.sharePopoverTrigger();
          afterNextRender(
            () => {
              if (!this.shareStartPopoverVisible()) trigger?.focus();
            },
            { injector: this.injector }
          );
        }
      }
      this.wasSharePopoverVisible = open;
    });
  }

  private sharePopoverTrigger(): HTMLElement | null {
    if (typeof document === "undefined") return null;
    return (
      document.getElementById(this.shareTriggerId) ??
      this.shareButton()?.nativeElement ??
      document.getElementById("dockShareBtn")
    );
  }

  onShareButtonClick(): void {
    if (this.bridge.shareLive()) {
      this.bridge.requestShare();
      return;
    }
    if (this.bridge.shareRequestPending()) {
      this.bridge.requestCancelShareRequest();
      return;
    }
    if (this.bridge.shareRequestApproved()) {
      this.bridge.setShareStartPopoverOpen(false);
      this.bridge.requestShare();
      return;
    }
    if (this.bridge.shareStartPopoverOpen()) {
      this.closeSharePopover(false);
      return;
    }
    // 1-click immediate share when idle; open confirmation popover only when
    // asking another presenter to hand over or when Mini mode is open.
    if (this.bridge.activePresenterName() || this.mini.open()) {
      this.voiceRosterOpen.set(false);
      this.shareTriggerId = "shareBtn";
      this.bridge.setShareStartPopoverOpen(true);
      return;
    }
    this.voiceRosterOpen.set(false);
    this.bridge.requestShare();
  }

  closeSharePopover(focusButton = false): void {
    this.bridge.setShareStartPopoverOpen(false);
    if (focusButton) {
      this.sharePopoverTrigger()?.focus();
    }
  }

  onStartShareFromPopover(): void {
    this.bridge.setShareStartPopoverOpen(false);
    this.bridge.requestShare();
  }

  onSharePopoverKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (hasOpenLayerAbove("sharePopover")) return;
    event.preventDefault();
    this.closeSharePopover(true);
  }

  collapsePreview(): void {
    if (!this.bridge.shareLive()) return;
    this.bridge.setSharePreviewEnlarged(false);
    this.bridge.setSharePreviewCollapsed(true);
    afterNextRender(
      () => {
        if (this.bridge.shareLive() && this.bridge.sharePreviewCollapsed()) {
          const target = this.isCompactViewport()
            ? document.getElementById("sharePreviewExpand")
            : (document.getElementById("dockSharePreviewBtn") ??
              document.getElementById("sharePreviewExpand"));
          target?.focus();
        }
      },
      { injector: this.injector }
    );
  }

  expandPreview(): void {
    this.bridge.setSharePreviewEnlarged(false);
    this.bridge.setSharePreviewCollapsed(false);
    afterNextRender(
      () => {
        if (this.bridge.shareLive() && !this.bridge.sharePreviewCollapsed()) {
          document.getElementById("sharePreviewCollapse")?.focus();
        }
      },
      { injector: this.injector }
    );
  }

  onPreviewFrameDoubleClick(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest("button, a, input, select, textarea")) return;
    this.toggleEnlargedPreview();
  }

  toggleEnlargedPreview(): void {
    if (!this.sharePreviewVisible() || this.bridge.sharePreviewCollapsed()) return;
    const next = !this.bridge.sharePreviewEnlarged();
    this.bridge.setSharePreviewEnlarged(next);
    if (next) this.voiceRosterOpen.set(false);
    afterNextRender(
      () => {
        if (this.previewEnlarged() === next && this.sharePreviewVisible()) {
          this.previewEnlargeButton()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  closeEnlargedPreview(restoreFocus = false): void {
    if (!this.bridge.sharePreviewEnlarged()) return;
    this.bridge.setSharePreviewEnlarged(false);
    if (restoreFocus) {
      afterNextRender(
        () => {
          if (this.sharePreviewVisible() && !this.bridge.sharePreviewEnlarged()) {
            this.previewEnlargeButton()?.nativeElement.focus();
          }
        },
        { injector: this.injector }
      );
    }
  }

  togglePreviewChat(): void {
    if (!this.sharePreviewVisible()) return;
    if (this.chat.ledgerOpen()) {
      this.chat.closeLedger();
      afterNextRender(
        () => {
          if (this.sharePreviewVisible() && !this.chat.ledgerOpen()) {
            this.previewChatButton()?.nativeElement.focus();
          }
        },
        { injector: this.injector }
      );
      return;
    }
    this.chat.openLedger();
    this.chat.requestDirectoryRefresh();
    this.chat.requestComposerFocus();
  }

  onToggleSharePin(): void {
    this.bridge.requestSetSharePinMovement(!this.bridge.sharePinMovement());
  }

  toggleVoiceRoster(): void {
    if (!this.bridge.officeVisible()) return;
    const opening = !this.voiceRosterOpen();
    if (opening && this.bridge.shareStartPopoverOpen()) {
      this.bridge.setShareStartPopoverOpen(false);
    }
    if (opening && this.bridge.shareLive() && this.isCompactViewport()) {
      this.bridge.setSharePreviewCollapsed(true);
    }
    this.voiceRosterOpen.set(opening);
    afterNextRender(
      () => {
        if (!this.bridge.officeVisible()) return;
        if (this.voiceRosterOpen()) {
          const roster = document.getElementById("voiceRoster");
          if (!roster) return;
          const firstAction = roster.querySelector<HTMLElement>(
            "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
          );
          (firstAction ?? roster).focus();
        } else {
          document.getElementById("voiceToggle")?.focus();
        }
      },
      { injector: this.injector }
    );
  }

  // -- listen-only stage controls ----
  raiseHand(): void {
    this.voice.requestStageAction("raise");
  }

  cancelHand(): void {
    this.voice.requestStageAction("cancel");
  }

  yieldStage(): void {
    this.voice.requestStageAction("yield");
  }

  // -- screen-share presets + permission requests ----
  onShareQuality(quality: ShareQualityId): void {
    this.bridge.requestShareQuality(quality);
  }

  onRespondShareRequest(id: string, approve: boolean): void {
    this.bridge.requestRespondShareRequest(id, approve);
  }

  onCancelShareRequest(): void {
    this.bridge.requestCancelShareRequest();
  }
}
