// Private-pod lock/knock/guest controller extracted from
// `office-ui-controller.ts` (module-size ratchet ARCH-01). Imperative status
// bridge state for claimed pods stays here; Angular owns the status chrome.

import { statusBridge } from "../app/status-bridge";
import { chatBridge } from "../app/chat-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import type { Region } from "../map";
import { nearestLockedPod } from "../pods";
import type { ClientState } from "../state";
import { POD_MESSAGES } from "./officeMessages";

export interface PodControllerHost {
  state: ClientState;
  conn: Connection;
  regions: Region[];
  toast(text: string, hue: string): void;
  regionAt(x: number, y: number): Region | null;
  regionNameOf(regionId: string): string;
}

export class PodController {
  private knockPendingTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: PodControllerHost) {}

  podLabel(regionId: string): string {
    return this.host.regionNameOf(regionId);
  }

  setPodLock(region: string, locked: boolean): void {
    if (typeof this.host.conn.sendPodLock !== "function") return;
    this.host.conn.sendPodLock(region, locked);
  }

  clearKnockPending(): void {
    if (this.knockPendingTimer) clearTimeout(this.knockPendingTimer);
    this.knockPendingTimer = null;
    statusBridge.setKnockPending(null);
  }

  knockPod(region: string): void {
    if (typeof this.host.conn.sendKnock !== "function") return;
    this.host.conn.sendKnock(region);
    const podName = this.podLabel(region);
    statusBridge.setKnockPending(region);
    if (this.knockPendingTimer) clearTimeout(this.knockPendingTimer);
    if (typeof setTimeout === "function") {
      this.knockPendingTimer = setTimeout(() => {
        this.knockPendingTimer = null;
        if (statusBridge.knockPending() === region) statusBridge.setKnockPending(null);
      }, 30_000);
    }
    this.host.toast(POD_MESSAGES.knockedWaiting(podName), this.host.state.meHue);
  }

  private guestIdentity(region: string, username: string): { name: string; hue: string } {
    for (const p of this.host.state.participants.values()) {
      if (p.username === username) return { name: p.name, hue: p.hue };
    }
    for (const d of chatBridge.directory()) {
      if (d.username === username) return { name: d.name, hue: d.hue };
    }
    const podName = this.podLabel(region);
    return { name: username, hue: this.host.state.meHue || podName };
  }

  decideKnock(region: string, username: string, admit: boolean): void {
    const request = statusBridge
      .knockRequests()
      .find((r) => r.region === region && r.username === username);
    const identity = request ?? this.guestIdentity(region, username);
    const name = identity.name;
    const podName = request?.podName ?? this.podLabel(region);
    const removingGuest = !admit && !request;
    statusBridge.removeKnockRequest(region, username);
    if (typeof this.host.conn.sendPodGuest !== "function") return;
    this.host.conn.sendPodGuest(region, username, admit);
    this.host.toast(
      admit
        ? POD_MESSAGES.admittedGuest(name, podName)
        : removingGuest
          ? POD_MESSAGES.removedGuest(name, podName)
          : POD_MESSAGES.declinedGuest(name, podName),
      admit ? this.host.state.meHue : PALETTE.brass
    );
  }

  /** Incoming knock notification from an outsider to the pod owner. */
  onPodKnock(knock: {
    region: string;
    from: string;
    username: string;
    name: string;
    hue: string;
  }): void {
    const podName = this.podLabel(knock.region);
    statusBridge.addKnockRequest({
      region: knock.region,
      podName,
      username: knock.username,
      name: knock.name,
      hue: knock.hue,
    });
  }

  /** The owner admitted/declined our knock (or revoked our guest pass). */
  onKnockResult(result: { region: string; accepted: boolean; by: string }): void {
    if (statusBridge.knockPending() === result.region) this.clearKnockPending();
    const podName = this.podLabel(result.region);
    this.host.toast(
      result.accepted
        ? POD_MESSAGES.knockAccepted(result.by, podName)
        : POD_MESSAGES.knockDeclined(result.by, podName),
      result.accepted ? this.host.state.meHue : PALETTE.brass
    );
  }

  /** Recompute knock/keeper affordances from position + claims. */
  refreshAffordances(): void {
    const st = this.host.state;
    const target = nearestLockedPod(this.host.regions, st.claims, st.meX, st.meY, {
      home: st.home,
      username: st.meUsername,
    });
    // While inside your claimed pod, list other occupants with a
    // room-timeout (eject + 5 minute entry block) action.
    const here = this.host.regionAt(st.meX, st.meY);
    if (st.home && here?.id === st.home) {
      const podName = this.podLabel(st.home);
      statusBridge.setPodOccupants(
        [...st.participants.values()]
          .filter(
            (p) => p.id !== st.meId && this.host.regionAt(p.x, p.y)?.id === st.home && !!p.username
          )
          .map((p) => ({
            region: st.home!,
            podName,
            username: p.username!,
            name: p.name,
            hue: p.hue,
          }))
      );
    } else {
      statusBridge.setPodOccupants([]);
    }
    // Owner's admitted-guest list for their own locked pod (home is the
    // personalized claim identity).
    const homeClaim = st.home ? st.claims.get(st.home) : undefined;
    if (st.home && homeClaim?.locked) {
      const podName = this.podLabel(st.home);
      statusBridge.setPodGuests(
        (homeClaim.admitted ?? []).map((username) => ({
          region: st.home!,
          podName,
          username,
          ...this.guestIdentity(st.home!, username),
        }))
      );
    } else {
      statusBridge.setPodGuests([]);
    }
    if (!target) {
      statusBridge.setKnockTarget(null);
      statusBridge.setKeeperTarget(null);
      if (statusBridge.knockPending()) this.clearKnockPending();
      return;
    }
    const podName = this.podLabel(target.regionId);
    statusBridge.setKnockTarget({
      region: target.regionId,
      podName,
      ownerName: target.ownerName,
    });
    statusBridge.setKeeperTarget(
      st.isAdmin ? { region: target.regionId, podName, ownerName: target.ownerName } : null
    );
  }

  /** Clear pending-knock timeout on session reset. */
  resetCaches(): void {
    if (this.knockPendingTimer) clearTimeout(this.knockPendingTimer);
    this.knockPendingTimer = null;
  }
}
