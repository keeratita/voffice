import { InjectionToken, signal } from "@angular/core";

export interface AvatarMenuAnchor {
  x: number;
  y: number;
}

export interface AvatarMenuTarget {
  id: string;
  name: string;
  hue: string;
  anchor: AvatarMenuAnchor | null;
  /** Whether this participant currently has an active screen share. */
  sharing?: boolean;
  /** Staff may stop an active share from the profile menu. */
  canEndShare?: boolean;
}

export interface AvatarMenuHandlers {
  poke(): void;
  whisper(): void;
  close(): void;
  /** Per-peer playback controls: volume 0..1 and independent mute. */
  volume?(volume: number): void;
  mute?(muted: boolean): void;
  /** Staff moderation: end this participant's active screen share. */
  endShare?(): void;
}

/**
 * Bridge between the Angular avatar action menu and the runtime HUD/scene.
 * The runtime records the menu target and screen anchor; Angular
 * renders/positions/focuses the menu and routes Poke/Whisper actions back.
 */
export class AvatarMenuBridge {
  readonly open = signal(false);
  readonly target = signal<AvatarMenuTarget | null>(null);
  readonly peerVolume = signal(1);
  readonly peerMuted = signal(false);

  private handlers: Partial<AvatarMenuHandlers> = {};

  register(handlers: Partial<AvatarMenuHandlers>): void {
    this.handlers = handlers;
  }

  show(target: AvatarMenuTarget): void {
    this.target.set(target);
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
    this.target.set(null);
  }

  setPeerPlayback(volume: number, muted: boolean): void {
    this.peerVolume.set(Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1);
    this.peerMuted.set(muted);
  }

  requestPoke(): void {
    this.handlers.poke?.();
  }

  requestWhisper(): void {
    this.handlers.whisper?.();
  }

  requestClose(): void {
    if (!this.open()) return;
    this.handlers.close?.();
  }

  requestPeerVolume(volume: number): void {
    this.handlers.volume?.(Math.max(0, Math.min(1, volume)));
  }

  requestPeerMute(muted: boolean): void {
    this.handlers.mute?.(muted);
  }

  requestEndShare(): void {
    this.handlers.endShare?.();
  }

  resetSession(): void {
    this.open.set(false);
    this.target.set(null);
    this.peerVolume.set(1);
    this.peerMuted.set(false);
  }
}

export const avatarMenuBridge = new AvatarMenuBridge();

export const AVATAR_MENU_BRIDGE = new InjectionToken<AvatarMenuBridge>(
  "VOFFICE_AVATAR_MENU_BRIDGE",
  {
    providedIn: "root",
    factory: () => avatarMenuBridge,
  }
);
