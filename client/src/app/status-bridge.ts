import { InjectionToken, signal } from "@angular/core";
import type { ConnectionPhase, ConnectionStatus } from "../connection";
import type { PresenceStatus } from "../presence";
import { normalizePresenceStatus, sanitizeStatusText } from "../presence";
import type { OnlineUser } from "./people-directory";
import { SHELL_LABELS } from "./shell-messages";

export type { OnlineUser } from "./people-directory";

export interface StatusHandlers {
  /** Claim/release the current pod (HUD owns claim wire actions + notices). */
  claim(): void;
  cabinet(): void;
  /** Open chat addressed to an online user (optional in DAO-free unit stubs).
   * `username` accompanies a directory-only colleague so the HUD can address
   * them by durable @handle (online or offline). */
  whisper?(id: string, username?: string): void;
  /** Poke a live participant from their profile card. */
  poke?(id: string): void;
  /** Set own availability + status text (HUD broadcasts on presence). */
  setPresence?(status: PresenceStatus, text: string): void;
  /** Owner locks/unlocks their claimed pod. */
  lock?(region: string, locked: boolean): void;
  /** Owner opens live pod decoration mode for their claimed pod. */
  decorate?(region: string): void;
  /** Outsider knocks on a nearby locked pod. */
  knock?(region: string): void;
  /** Owner admits/denies/revokes a guest by durable username. */
  respondKnock?(region: string, username: string, admit: boolean): void;
  /** Keeper (admin) force-unlocks a locked pod near them. */
  keeperUnlock?(region: string): void;
  /** Owner/staff room-times-out an occupant of a claimed pod (5 min). */
  roomTimeout?(region: string, username: string): void;
  /** Reconnect this tab/device after another session took over the avatar. */
  reconnect?(): void;
}

export interface PodKnockRequest {
  region: string;
  podName: string;
  username: string;
  name: string;
  hue: string;
}

export interface PodKnockTarget {
  region: string;
  podName: string;
  ownerName: string;
}

export interface PodKeeperTarget {
  region: string;
  podName: string;
  ownerName: string;
}

export interface PodGuestView {
  region: string;
  podName: string;
  username: string;
  name: string;
  hue: string;
}

/** One current occupant in the local owner's claimed pod. */
export interface PodOccupantView {
  region: string;
  podName: string;
  username: string;
  name: string;
  hue: string;
}

/**
 * Bridge between the Angular office status chrome (region sign, claim chip,
 * zone/character cues, online pill) and the runtime controller.
 * Angular owns the DOM/ARIA/transition classes; the controller publishes presence,
 * region-crossing, claim and cue state signals and routes the claim action.
 */
export class StatusBridge {
  readonly officeVisible = signal(false);
  readonly regionName = signal<string>(SHELL_LABELS.status.openFloor);
  readonly occupancyCount = signal(0);
  /** null hides the chip; 0 renders ∞; positive values cap the room. */
  readonly occupancyCap = signal<number | null>(null);
  readonly claimLabel = signal<string>(SHELL_LABELS.status.claimPod);
  readonly claimHidden = signal(true);
  readonly claimLocked = signal(false);
  /** Lock chip (shown while standing inside your own claimed pod). */
  readonly lockVisible = signal(false);
  readonly lockRegion = signal<string | null>(null);
  readonly lockLocked = signal(false);
  readonly lockLabel = signal<string>(SHELL_LABELS.status.lockPod);
  /** Decorate chip (shown while standing inside your own claimed pod). */
  readonly decorateVisible = signal(false);
  readonly decorateRegion = signal<string | null>(null);
  /** Nearest locked pod the local participant may knock on. */
  readonly knockTarget = signal<PodKnockTarget | null>(null);
  readonly knockPending = signal<string | null>(null);
  /** Incoming knock requests waiting for the pod owner's decision. */
  readonly knockRequests = signal<PodKnockRequest[]>([]);
  /** Keeper-only force-unlock affordance near a locked pod. */
  readonly keeperTarget = signal<PodKeeperTarget | null>(null);
  /** Admitted guests of your own locked pod (owner can remove). */
  readonly podGuests = signal<PodGuestView[]>([]);
  /** Current occupants inside your own claimed pod (owner room-timeout). */
  readonly podOccupants = signal<PodOccupantView[]>([]);
  readonly gearVisible = signal(false);
  /** Keeper-only Map Editor entry (`#editorBtn` / `/editor`). */
  readonly editorVisible = signal(false);
  readonly zoneCueText = signal("");
  readonly zoneCueVisible = signal(false);
  readonly characterCueText = signal("");
  readonly characterCueVisible = signal(false);
  readonly onlineCount = signal(0);
  readonly onlineHues = signal<string[]>([]);
  readonly onlineUsers = signal<OnlineUser[]>([]);
  /** Own availability mirrored from ClientState.meStatus. */
  readonly selfStatus = signal<PresenceStatus>("online");
  readonly selfStatusText = signal("");
  readonly worldStatusText = signal("");
  readonly worldStatusVisible = signal(false);
  /** Transport lifecycle published by Connection.onStatus. */
  readonly connectionPhase = signal<ConnectionPhase>("connecting");
  readonly connectionAttempt = signal(0);

  private handlers: Partial<StatusHandlers> = {};

  register(handlers: Partial<StatusHandlers>): void {
    this.handlers = handlers;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  setRegion(name: string): void {
    this.regionName.set(name);
  }

  setOccupancy(count: number, cap: number | null): void {
    this.occupancyCount.set(count);
    this.occupancyCap.set(cap);
  }

  setClaim(label: string, locked: boolean, hidden = false): void {
    this.claimLabel.set(label);
    this.claimLocked.set(locked);
    this.claimHidden.set(hidden);
  }

  setClaimHidden(hidden: boolean): void {
    this.claimHidden.set(hidden);
  }

  setAuthoredLock(visible: boolean, locked: boolean, label: string, region: string | null): void {
    this.lockVisible.set(visible);
    this.lockLocked.set(locked);
    this.lockLabel.set(label);
    this.lockRegion.set(region);
  }

  setDecorate(visible: boolean, region: string | null): void {
    this.decorateVisible.set(visible);
    this.decorateRegion.set(region);
  }

  requestDecorate(): void {
    const region = this.decorateRegion();
    if (region) this.handlers.decorate?.(region);
  }

  setKnockTarget(target: PodKnockTarget | null): void {
    this.knockTarget.set(target);
  }

  setKnockPending(region: string | null): void {
    this.knockPending.set(region);
  }

  setKeeperTarget(target: PodKeeperTarget | null): void {
    this.keeperTarget.set(target);
  }

  setPodGuests(guests: PodGuestView[]): void {
    this.podGuests.set(guests.map((g) => ({ ...g })));
  }

  setPodOccupants(occupants: PodOccupantView[]): void {
    this.podOccupants.set(occupants.map((o) => ({ ...o })));
  }

  addKnockRequest(request: PodKnockRequest): void {
    this.knockRequests.update((list) => {
      const next = list.filter(
        (r) => !(r.region === request.region && r.username === request.username)
      );
      next.push({ ...request });
      // Bound the client queue (server knock pacing is 5/10s per requester).
      if (next.length > 10) next.splice(0, next.length - 10);
      return next;
    });
  }

  removeKnockRequest(region: string, username: string): void {
    this.knockRequests.update((list) =>
      list.filter((r) => !(r.region === region && r.username === username))
    );
  }

  showZoneCue(text: string): void {
    this.zoneCueText.set(text);
    this.zoneCueVisible.set(true);
  }

  hideZoneCue(): void {
    this.zoneCueVisible.set(false);
  }

  showCharacterCue(text: string): void {
    this.characterCueText.set(text);
    this.characterCueVisible.set(true);
  }

  hideCharacterCue(): void {
    this.characterCueVisible.set(false);
  }

  setOnline(count: number, hues: string[], users: OnlineUser[] = []): void {
    this.onlineCount.set(count);
    this.onlineHues.set(hues);
    this.onlineUsers.set(users);
  }

  setSelfPresence(status: PresenceStatus, text: string): void {
    this.selfStatus.set(normalizePresenceStatus(status));
    this.selfStatusText.set(sanitizeStatusText(text));
  }

  requestSetPresence(status: PresenceStatus, text: string): void {
    this.handlers.setPresence?.(normalizePresenceStatus(status), sanitizeStatusText(text));
  }

  setWorldStatus(text: string, visible: boolean): void {
    this.worldStatusText.set(text);
    this.worldStatusVisible.set(visible);
  }

  setWorldStatusVisible(visible: boolean): void {
    this.worldStatusVisible.set(visible);
  }

  setGearVisible(visible: boolean): void {
    this.gearVisible.set(visible);
  }

  setEditorVisible(visible: boolean): void {
    this.editorVisible.set(visible);
  }

  setConnection(status: ConnectionStatus): void {
    this.connectionPhase.set(status.phase);
    this.connectionAttempt.set(status.attempt);
  }

  requestClaim(): void {
    this.handlers.claim?.();
  }

  requestCabinet(): void {
    this.handlers.cabinet?.();
  }

  /** Open the chat ledger in whisper mode addressed to an online user or
   * directory colleague (the handle disambiguates duplicate display names). */
  requestWhisper(id: string, username?: string): void {
    this.handlers.whisper?.(id, username);
  }

  /** Poke a participant from their profile card. */
  requestPoke(id: string): void {
    this.handlers.poke?.(id);
  }

  requestPodLock(region: string, locked: boolean): void {
    this.handlers.lock?.(region, locked);
  }

  requestKnock(region: string): void {
    this.handlers.knock?.(region);
  }

  requestRespondKnock(region: string, username: string, admit: boolean): void {
    this.handlers.respondKnock?.(region, username, admit);
  }

  requestKeeperUnlock(region: string): void {
    this.handlers.keeperUnlock?.(region);
  }

  requestRoomTimeout(region: string, username: string): void {
    this.handlers.roomTimeout?.(region, username);
  }

  requestReconnect(): void {
    this.handlers.reconnect?.();
  }

  resetSession(): void {
    this.officeVisible.set(false);
    this.regionName.set(SHELL_LABELS.status.openFloor);
    this.occupancyCount.set(0);
    this.occupancyCap.set(null);
    this.claimLabel.set(SHELL_LABELS.status.claimPod);
    this.claimHidden.set(true);
    this.claimLocked.set(false);
    this.lockVisible.set(false);
    this.lockRegion.set(null);
    this.lockLocked.set(false);
    this.lockLabel.set(SHELL_LABELS.status.lockPod);
    this.decorateVisible.set(false);
    this.decorateRegion.set(null);
    this.knockTarget.set(null);
    this.knockPending.set(null);
    this.knockRequests.set([]);
    this.keeperTarget.set(null);
    this.podGuests.set([]);
    this.podOccupants.set([]);
    this.gearVisible.set(false);
    this.editorVisible.set(false);
    this.zoneCueText.set("");
    this.zoneCueVisible.set(false);
    this.characterCueText.set("");
    this.characterCueVisible.set(false);
    this.onlineCount.set(0);
    this.onlineHues.set([]);
    this.onlineUsers.set([]);
    this.selfStatus.set("online");
    this.selfStatusText.set("");
    this.worldStatusText.set("");
    this.worldStatusVisible.set(false);
    this.connectionPhase.set("connecting");
    this.connectionAttempt.set(0);
  }
}

export const statusBridge = new StatusBridge();

export const STATUS_BRIDGE = new InjectionToken<StatusBridge>("VOFFICE_STATUS_BRIDGE", {
  providedIn: "root",
  factory: () => statusBridge,
});
