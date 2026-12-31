import { Component, computed, effect, inject, signal } from "@angular/core";
import { hslToHex } from "../../colors";
import { PRESENTER_BRIDGE } from "../presenter-bridge";
import { SELF_CARD_BRIDGE } from "../self-card-bridge";
import { VOICE_BRIDGE, type VoiceMemberView } from "../voice-bridge";
import { SHELL_LABELS } from "../shell-messages";

const MAX_VISIBLE_CHIPS = 6;
const PERCENT_SCALE = 100;

export interface GroupStripChip {
  readonly id: string;
  readonly name: string;
  readonly hueHex: string;
  readonly isMe: boolean;
  readonly micLive: boolean;
  readonly speaking: boolean;
  readonly presenting: boolean;
  readonly locallyMuted: boolean;
  readonly statusLabel: string;
}

/**
 * live `#groupStrip`: always visible beneath `#regionSign` (and above
 * Focus View `#presenterStage`) whenever the user is in a voice cohort.
 * Chips sort presenter first -> speaking -> unmuted -> muted; clicking any
 * peer chip opens a 1-click Mute/Volume/Whisper/Poke/Profile popover.
 */
@Component({
  selector: "app-group-strip",
  templateUrl: "./group-strip.component.html",
  styleUrl: "./group-strip.component.css",
  host: {
    "(document:keydown.escape)": "onEscape()",
    "(document:pointerdown)": "onDocumentPointerDown($event)",
  },
})
export class GroupStripComponent {
  readonly voice = inject(VOICE_BRIDGE);
  private readonly presenter = inject(PRESENTER_BRIDGE);
  private readonly selfCard = inject(SELF_CARD_BRIDGE);

  readonly selectedPeerId = signal<string | null>(null);
  private returnFocusEl: HTMLElement | null = null;

  readonly visible = computed(
    () => this.voice.officeVisible() && this.voice.active() && this.voice.members().length > 0
  );

  readonly sortedMembers = computed<GroupStripChip[]>(() => {
    const presenterId = this.presenter.presenterId();
    const selfSharing = this.selfCard.shareLive();
    const mutedIds = this.voice.peerMutedIds();
    const mapped = this.voice.members().map((m: VoiceMemberView): GroupStripChip => {
      const presenting = m.isMe ? selfSharing : presenterId !== null && presenterId === m.id;
      const locallyMuted = !m.isMe && mutedIds.has(m.id);
      const parts: string[] = [];
      if (presenting) parts.push(SHELL_LABELS.groupStrip.presenting);
      if (m.speaking) parts.push(SHELL_LABELS.groupStrip.speaking);
      else if (m.micLive) parts.push(SHELL_LABELS.groupStrip.micOn);
      else parts.push(SHELL_LABELS.groupStrip.muted);
      if (locallyMuted) parts.push(SHELL_LABELS.groupStrip.mutedForYou);
      return {
        id: m.id,
        name: m.name,
        hueHex: hslToHex(m.hue),
        isMe: m.isMe,
        micLive: m.micLive,
        speaking: m.speaking,
        presenting,
        locallyMuted,
        statusLabel: SHELL_LABELS.groupStrip.statusLabel(m.name, m.isMe, parts),
      };
    });
    mapped.sort((a, b) => {
      if (a.presenting !== b.presenting) return a.presenting ? -1 : 1;
      if (a.speaking !== b.speaking) return a.speaking ? -1 : 1;
      if (a.micLive !== b.micLive) return a.micLive ? -1 : 1;
      if (a.isMe !== b.isMe) return a.isMe ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
    return mapped;
  });

  readonly visibleChips = computed(() => this.sortedMembers().slice(0, MAX_VISIBLE_CHIPS));
  readonly overflowCount = computed(() =>
    Math.max(0, this.sortedMembers().length - MAX_VISIBLE_CHIPS)
  );

  readonly selectedChip = computed(() => {
    const id = this.selectedPeerId();
    if (!id) return null;
    return this.sortedMembers().find((c) => c.id === id && !c.isMe) ?? null;
  });

  readonly canExpandSelectedScreen = computed(() => {
    const chip = this.selectedChip();
    return !!chip && chip.presenting && this.presenter.visible() && this.presenter.minimized();
  });

  viewSelectedScreen(): void {
    const chip = this.selectedChip();
    if (!chip || !chip.presenting) return;
    this.presenter.setFocusMode(true);
    this.presenter.setMinimized(false);
    this.closePopover(false);
  }

  readonly selectedVolumePercent = computed(() => {
    const id = this.selectedPeerId();
    if (!id) return PERCENT_SCALE;
    const raw = this.voice.peerVolumes().get(id) ?? 1;
    return Math.round(raw * PERCENT_SCALE);
  });

  readonly stageSummary = computed(() => {
    const st = this.voice.stage();
    if (!st || !st.active) return null;
    const inQueue = st.queue.some((q) => q.isMe);
    const onStage = st.speakers.some((s) => s.isMe);
    return {
      text: SHELL_LABELS.groupStrip.stageSummary(st.speakers.length, st.listeningCount),
      action: onStage ? "yield" : inQueue ? "cancel" : "raise",
      actionLabel: onStage
        ? SHELL_LABELS.groupStrip.stepDown
        : inQueue
          ? SHELL_LABELS.groupStrip.lowerHand
          : SHELL_LABELS.groupStrip.raiseHand,
    } as const;
  });

  constructor() {
    effect((onCleanup) => {
      const open = this.visible();
      if (typeof document !== "undefined") {
        document.body.classList.toggle("is-group-strip-open", open);
      }
      if (!open) {
        this.selectedPeerId.set(null);
        this.returnFocusEl = null;
      }
      onCleanup(() => {
        if (typeof document !== "undefined") {
          document.body.classList.remove("is-group-strip-open");
        }
      });
    });

    effect(() => {
      const id = this.selectedPeerId();
      if (id && !this.voice.members().some((m) => m.id === id && !m.isMe)) {
        this.selectedPeerId.set(null);
      }
    });
  }

  onChipClick(chip: GroupStripChip, event: MouseEvent): void {
    if (chip.isMe) return;
    if (this.selectedPeerId() === chip.id) {
      this.closePopover(false);
      return;
    }
    const target = event.currentTarget;
    this.returnFocusEl = target instanceof HTMLElement ? target : null;
    this.selectedPeerId.set(chip.id);
  }

  toggleMuteSelected(): void {
    const chip = this.selectedChip();
    if (!chip) return;
    this.voice.requestSetPeerMuted(chip.id, !chip.locallyMuted);
  }

  onVolumeInput(event: Event): void {
    const chip = this.selectedChip();
    if (!chip) return;
    const el = event.target as HTMLInputElement;
    const pct = Number(el.value);
    if (Number.isFinite(pct)) {
      this.voice.requestSetPeerVolume(chip.id, Math.max(0, Math.min(1, pct / PERCENT_SCALE)));
    }
  }

  whisperSelected(): void {
    const chip = this.selectedChip();
    if (!chip) return;
    this.closePopover(false);
    this.voice.requestWhisperPeer(chip.id);
  }

  pokeSelected(): void {
    const chip = this.selectedChip();
    if (!chip) return;
    this.closePopover(true);
    this.voice.requestPokePeer(chip.id);
  }

  profileSelected(): void {
    const chip = this.selectedChip();
    if (!chip) return;
    this.closePopover(false);
    this.voice.requestOpenProfile(chip.id);
  }

  onStageAction(): void {
    const summary = this.stageSummary();
    if (!summary) return;
    this.voice.requestStageAction(summary.action);
  }

  onEscape(): void {
    if (this.selectedPeerId()) this.closePopover(true);
  }

  onDocumentPointerDown(event: PointerEvent): void {
    if (!this.selectedPeerId()) return;
    const target = event.target;
    if (target instanceof Element && target.closest("#groupStrip")) return;
    this.closePopover(false);
  }

  closePopover(restoreFocus: boolean): void {
    this.selectedPeerId.set(null);
    const el = this.returnFocusEl;
    this.returnFocusEl = null;
    if (restoreFocus && el && el.isConnected) el.focus();
  }
}
