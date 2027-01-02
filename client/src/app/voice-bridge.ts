import { InjectionToken, signal } from "@angular/core";
import type { VoiceRole } from "../state";
import { SHELL_LABELS } from "./shell-messages";

export interface VoiceMemberView {
  id: string;
  name: string;
  hue: string;
  isMe: boolean;
  micLive: boolean;
  speaking: boolean;
}

export interface VoiceStagePerson {
  id: string;
  name: string;
  hue: string;
  isMe: boolean;
  micLive: boolean;
  speaking: boolean;
}

export interface VoiceStageView {
  active: boolean;
  region: string;
  speakers: VoiceStagePerson[];
  queue: VoiceStagePerson[];
  maxSpeakers: number;
  listeningCount: number;
}

export type VoiceStageAction = "raise" | "cancel" | "yield";

export interface VoiceSnapshot {
  active: boolean;
  label: string;
  space: string;
  otherCount: number;
  members: VoiceMemberView[];
  speakingIds: string[];
  /** Role/listen-only + active stage (optional for legacy snapshots). */
  ownRole?: VoiceRole;
  listenOnly?: boolean;
  stage?: VoiceStageView | null;
}

export interface VoiceBridgeHandlers {
  stageAction(action: VoiceStageAction): void;
  setPeerMuted?(id: string, muted: boolean): void;
  setPeerVolume?(id: string, volume: number): void;
  whisperPeer?(id: string): void;
  pokePeer?(id: string): void;
  openProfile?(id: string): void;
  /** Drive the speaking-level poll from the visible PiP window's rAF
   * so hidden main-tab timer throttling cannot delay speaking indicators. */
  speakingTick?(): void;
}

/**
 * Voice-scope bridge for listen-only stage and `#groupStrip`:
 * the HUD publishes the current voice cohort, speaking state, role, stage
 * speakers/queue and local peer playback state; Angular renders the voice
 * roster, `#groupStrip` chips, peer popover and stage controls.
 */
export class VoiceBridge {
  readonly officeVisible = signal(false);
  readonly active = signal(false);
  readonly label = signal<string>(SHELL_LABELS.voice.outsideArea);
  readonly space = signal("");
  readonly otherCount = signal(0);
  readonly members = signal<VoiceMemberView[]>([]);
  readonly speakingIds = signal<string[]>([]);
  readonly ownRole = signal<VoiceRole>("active");
  readonly listenOnly = signal(false);
  readonly stage = signal<VoiceStageView | null>(null);
  readonly peerMutedIds = signal<ReadonlySet<string>>(new Set());
  readonly peerVolumes = signal<ReadonlyMap<string, number>>(new Map());

  private handlers: Partial<VoiceBridgeHandlers> = {};

  register(handlers: Partial<VoiceBridgeHandlers>): void {
    this.handlers = handlers;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  setSnapshot(snapshot: VoiceSnapshot): void {
    this.active.set(snapshot.active);
    this.label.set(snapshot.label);
    this.space.set(snapshot.space);
    this.otherCount.set(snapshot.otherCount);
    this.members.set(snapshot.members);
    this.speakingIds.set(snapshot.speakingIds);
    this.ownRole.set(snapshot.ownRole ?? "active");
    this.listenOnly.set(snapshot.listenOnly ?? false);
    this.stage.set(snapshot.stage ?? null);
  }

  setPeerPlayback(id: string, volume: number, muted: boolean): void {
    const clamped = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1;
    this.peerVolumes.update((prev) => {
      if (clamped === 1) {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      }
      if (prev.get(id) === clamped) return prev;
      const next = new Map(prev);
      next.set(id, clamped);
      return next;
    });
    this.peerMutedIds.update((prev) => {
      if (prev.has(id) === muted) return prev;
      const next = new Set(prev);
      if (muted) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  removePeer(id: string): void {
    this.peerVolumes.update((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    this.peerMutedIds.update((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  requestStageAction(action: VoiceStageAction): void {
    this.handlers.stageAction?.(action);
  }

  requestSpeakingTick(): void {
    this.handlers.speakingTick?.();
  }

  requestSetPeerMuted(id: string, muted: boolean): void {
    this.handlers.setPeerMuted?.(id, muted);
  }

  requestSetPeerVolume(id: string, volume: number): void {
    this.handlers.setPeerVolume?.(id, Math.max(0, Math.min(1, volume)));
  }

  requestWhisperPeer(id: string): void {
    this.handlers.whisperPeer?.(id);
  }

  requestPokePeer(id: string): void {
    this.handlers.pokePeer?.(id);
  }

  requestOpenProfile(id: string): void {
    this.handlers.openProfile?.(id);
  }

  resetSession(): void {
    this.officeVisible.set(false);
    this.active.set(false);
    this.label.set(SHELL_LABELS.voice.outsideArea);
    this.space.set("");
    this.otherCount.set(0);
    this.members.set([]);
    this.speakingIds.set([]);
    this.ownRole.set("active");
    this.listenOnly.set(false);
    this.stage.set(null);
    this.peerMutedIds.set(new Set());
    this.peerVolumes.set(new Map());
  }
}

export const voiceBridge = new VoiceBridge();

export const VOICE_BRIDGE = new InjectionToken<VoiceBridge>("VOFFICE_VOICE_BRIDGE", {
  providedIn: "root",
  factory: () => voiceBridge,
});
