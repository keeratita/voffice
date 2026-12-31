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
import { MINI_MODE_BRIDGE } from "../mini-mode/mini-mode-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { VOICE_BRIDGE } from "../voice-bridge";
import { SHARE_QUALITY_PRESETS, type ShareQualityId } from "../../sharePrefs";
import { mediaLockReason, mediaLockTooltip } from "../media-lock";
import { hasOpenLayerAbove } from "../ui-layers";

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
})
export class SelfCardComponent {
  readonly bridge = inject(SELF_CARD_BRIDGE);
  readonly mini = inject(MINI_MODE_BRIDGE);
  readonly voice = inject(VOICE_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  readonly shareQualityPresets = SHARE_QUALITY_PRESETS;

  private readonly shareButton = viewChild<ElementRef<HTMLButtonElement>>("shareButton");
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
    if (stage) return `${stage.speakers.length} on stage · ${stage.listeningCount} listening`;
    return this.voice.active() ? `${this.voice.otherCount() + 1} in voice` : "inactive";
  });
  readonly voiceToggleLabel = computed(() => {
    const label = this.voice.label();
    if (this.stage()) return `${label} — open speaker queue and roster`;
    return this.voice.active()
      ? `${label} — open voice roster`
      : `${label} — walk into a region or near someone to use voice`;
  });
  readonly voiceRosterHeading = computed(() => {
    if (!this.voice.active()) return "Voice";
    const space = this.voice.space();
    if (this.stage()) return `Listen-only stage${space ? ` · ${space}` : ""}`;
    return space ? `In voice · ${space}` : "In voice";
  });

  readonly dotColor = computed(() => {
    const hue = this.bridge.hue();
    return hue ? hslToHex(hue) : null;
  });
  readonly roleLabel = computed(() => {
    if (this.bridge.isAdmin()) return "you · the keeper";
    if (this.bridge.isModerator()) return "you · moderator";
    if (this.bridge.isGuest()) return "you · guest";
    return "you";
  });
  readonly moderationNote = computed(() => {
    if (this.bridge.moderationTimedOut() && this.bridge.moderationMuted()) {
      return "Timed out · server-muted — chat, mic and screen share are locked";
    }
    if (this.bridge.moderationTimedOut()) {
      return "Timed out — chat, mic and screen share are locked until it ends";
    }
    if (this.bridge.moderationMuted()) {
      return "Server-muted — a moderator locked your mic and screen share";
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
    if (reason === "stage_listener") return "Microphone locked on listen-only stage";
    if (reason === "timed_out") return "Microphone locked — timed out";
    if (reason === "server_muted") return "Microphone locked — server-muted";
    if (reason === "not_in_scope") return "Microphone locked — step into a region or near someone";
    return this.bridge.micLive() ? "Mute microphone" : "Unmute microphone";
  });
  readonly micTooltip = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason);
    return this.bridge.micLive()
      ? "Mute microphone — stop broadcasting"
      : "Toggle microphone — unlocks inside a region or a floor group";
  });
  readonly shareGrantClock = computed(() => {
    const seconds = this.bridge.shareGrantSecondsLeft();
    if (seconds === null) return "";
    const safe = Math.max(0, seconds);
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  });
  readonly shareHolderName = computed(() => this.bridge.activePresenterName() || "the presenter");
  readonly shareLabel = computed(() => {
    const reason = this.lockReason();
    if (reason === "stage_listener") return "Screen share locked on listen-only stage";
    if (reason === "timed_out") return "Screen share locked — timed out";
    if (reason === "server_muted") return "Screen share locked — server-muted";
    if (reason === "not_in_scope")
      return "Screen share locked — step into a region or near someone";
    if (this.bridge.shareLive()) return "Stop sharing your screen";
    if (this.bridge.shareRequestPending()) {
      return `Waiting for ${this.shareHolderName()} — cancel request`;
    }
    if (this.bridge.shareRequestApproved()) {
      const clock = this.shareGrantClock();
      return clock
        ? `Your turn — click to start sharing (${clock})`
        : "Your turn — click to start sharing";
    }
    if (this.bridge.activePresenterName()) {
      return `Ask ${this.shareHolderName()} to take over`;
    }
    return "Share your screen";
  });
  readonly shareTooltip = computed(() => {
    const reason = this.lockReason();
    if (reason) return mediaLockTooltip(reason, "share");
    if (this.bridge.shareLive()) return "Stop sharing your screen";
    if (this.bridge.shareRequestPending()) {
      return `Waiting for ${this.shareHolderName()} — click to cancel your request`;
    }
    if (this.bridge.shareRequestApproved()) {
      return "Your turn — click to start sharing before the grant expires";
    }
    if (this.bridge.activePresenterName()) {
      return `Ask ${this.shareHolderName()} to take over`;
    }
    return "Share your screen";
  });
  readonly primaryShareLabel = computed(() =>
    this.bridge.activePresenterName() ? "Ask to take over" : "Start sharing"
  );
  readonly preShareAudienceLabel = computed(() => {
    const count = this.bridge.shareAudiencePreviewCount();
    if (count === null) return "";
    const scope = this.bridge.shareAudiencePreviewScope() || "this area";
    return `Will be visible to ${count} in ${scope}`;
  });
  readonly shareAudienceLabel = computed(() => {
    const detail = this.bridge.shareAudienceDetail();
    if (detail) return detail;
    const count = this.bridge.shareAudienceCount();
    if (count === null) return "";
    const scope = this.bridge.shareAudienceScope() || "this area";
    return `Visible to ${count} in ${scope}`;
  });
  readonly watchingLabel = computed(() => `${this.bridge.shareAudienceCount() ?? 0} watching`);
  readonly requestCount = computed(() => this.bridge.shareRequests().length);
  readonly requestBadge = computed(() => {
    const n = this.requestCount();
    return n > 0 ? `${n} request${n === 1 ? "" : "s"}` : "";
  });
  readonly shareAudioLabel = computed(() => {
    if (!this.bridge.shareHasAudio()) return "No shared audio";
    return this.bridge.shareAudioMuted() ? "Unmute screen audio" : "Mute screen audio";
  });
  readonly homeLocked = computed(() => !this.bridge.hasHome());
  readonly homeLabel = computed(() =>
    this.bridge.hasHome() ? `Run home to ${this.bridge.homeLabel()}` : "Run home — no pod claimed"
  );
  readonly homeTooltip = computed(() =>
    this.bridge.hasHome()
      ? `Run home to ${this.bridge.homeLabel() || "your pod"}`
      : "Run home to your pod — claim a pod first"
  );
  readonly namesLabel = computed(() =>
    this.bridge.namesPressed() ? "Hide object names" : "Show object names"
  );
  readonly namesTitle = computed(() =>
    this.bridge.namesPressed() ? "Object names: on" : "Object names: off"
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
    if (event.key !== "Escape") return;
    if (event.defaultPrevented || event.isComposing) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const doc = typeof document === "undefined" ? null : document;
    // Higher-priority surfaces belong to the ledger/presenter components.
    if (hasOpenLayerAbove("sharePopover", doc)) return;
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
    });
    effect(() => {
      if (!this.bridge.officeVisible()) {
        this.voiceRosterOpen.set(false);
        this.bridge.setShareStartPopoverOpen(false);
      }
    });
    // Auto-collapse the preview on phones when a share begins; reset when it
    // ends so the next share starts in a predictable state.
    effect(() => {
      const live = this.bridge.shareLive();
      const started = live && !this.prevShareLive;
      this.prevShareLive = live;
      if (!live) return;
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
