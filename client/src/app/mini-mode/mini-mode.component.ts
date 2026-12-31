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
import { VOICE_BRIDGE } from "../voice-bridge";
import { MINI_MODE_HINTS, MINI_MODE_LABELS, MINI_MODE_STATUS } from "./mini-mode-messages";

/**
 * Mini mode view rendered inside a Document Picture-in-Picture
 * window by MiniModeService (lazy chunk, same injector). Presentation only:
 * reads existing bridges and calls existing handlers. Counts-only chat,
 * sharing-collapse privacy, stage Raise/Cancel/Yield, status/DND and one
 * polite live region (mic changes + new mention).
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
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  private readonly micButton = viewChild<ElementRef<HTMLButtonElement>>("micButton");
  readonly presenceStatuses = PRESENCE_STATUSES;
  readonly pttKeyLabel = PUSH_TO_TALK_KEY_LABEL;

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
    return this.self.micLive() ? MINI_MODE_HINTS.muteMic : MINI_MODE_HINTS.toggleMic;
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

  private liveInit = false;
  private prevMic = false;
  private prevMention = false;

  constructor() {
    afterNextRender(
      () => {
        this.micButton()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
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

  presenceLabel(status: PresenceStatus): string {
    return presenceStatusLabel(status);
  }
}
