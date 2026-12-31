// Screen-share controller: owns the share/request/media state machine and
// audience publishing; the HUD controller wires bridges and session state.

import { presenterBridge } from "../app/presenter-bridge";
import { selfCardBridge } from "../app/self-card-bridge";
import { PALETTE } from "../colors";
import type { Connection } from "../connection";
import type { Media } from "../media";
import { isShareQualityId, sharePreset, type ShareQualityId } from "../sharePrefs";
import type { ClientState } from "../state";
import { LIMITS } from "../wire";

export interface ShareControllerHost {
  state: ClientState;
  conn: Connection;
  media: Media;
  canTalk(): boolean;
  toast(text: string, hue: string): void;
  syncSelfCard(): void;
  regionNameOf(regionId: string): string;
  regionAt?(x: number, y: number): { id: string } | null;
}

export class ShareController {
  private shareBusy = false;
  private shareAudioNotified = false;
  private grantTimer: ReturnType<typeof setInterval> | null = null;
  private grantWarned = false;

  constructor(private readonly host: ShareControllerHost) {}

  toggleShare(): void {
    if (this.shareBusy) return;
    const st = this.host.state;
    const on = !st.shareLive;
    if (on && (st.meTimedOut || st.meMuted)) {
      this.host.toast(
        st.meTimedOut
          ? "Timed out — screen share is locked"
          : "Server-muted — screen share is locked",
        PALETTE.brass
      );
      return;
    }
    if (on && !this.host.canTalk()) {
      this.host.toast("Screen share is locked — step into a region or near someone", PALETTE.brass);
      return;
    }
    if (on) {
      if (selfCardBridge.shareRequestPending()) {
        this.host.toast("Waiting for the presenter to approve your request", PALETTE.brass);
        return;
      }
      const others = this.otherPresentersInScope();
      if (others.length > 0 && !selfCardBridge.shareRequestApproved()) {
        if (typeof this.host.conn.sendShareRequest === "function") {
          this.host.conn.sendShareRequest("request");
          selfCardBridge.setShareRequestApproved(false);
          selfCardBridge.setShareRequestPending(true);
          this.host.toast("Asked the presenter to let you share", st.meHue);
          return;
        }
      }
    }
    this.shareBusy = true;
    void this.host.media.setShare(on).then((ok) => {
      this.shareBusy = false;
      st.shareLive = ok ? on : false;
      if (ok && on) {
        selfCardBridge.setShareRequestPending(false);
        selfCardBridge.setShareRequestApproved(false);
        selfCardBridge.setShareRequests([]);
        selfCardBridge.setShareStartPopoverOpen(false);
        this.clearGrantState();
      } else if (ok && !on) {
        selfCardBridge.setShareRequestApproved(false);
        selfCardBridge.setShareRequests([]);
        selfCardBridge.setSharePreviewCollapsed(false);
        this.clearGrantState();
      }
      this.host.syncSelfCard();
    });
  }

  /** Active presenters in my current voice scope (excluding me). */
  private otherPresentersInScope(): Array<{ id: string; name: string }> {
    const st = this.host.state;
    if (!st.meId) return [];
    const me = st.participantById(st.meId);
    const degree = st.scopeOf.get(st.meId) ?? new Set<string>();
    const out: Array<{ id: string; name: string }> = [];
    const sfuRegion = this.host.media.sfuActive?.() ? me?.scopeRegion ?? null : null;
    for (const p of st.participants.values()) {
      if (p.id === st.meId || !p.share) continue;
      if (sfuRegion) {
        // SFU cohorts have no mesh scope: peers are everyone in that Region.
        const pos = { x: p.x, y: p.y };
        const otherRegion = this.host.regionAt?.(pos.x, pos.y)?.id ?? null;
        if (otherRegion === sfuRegion) out.push({ id: p.id, name: p.name });
        continue;
      }
      if (degree.has(p.id) || me?.scope.has(p.id)) out.push({ id: p.id, name: p.name });
    }
    return out;
  }

  /** Answer an incoming viewer request to present. */
  respondShareRequest(id: string, approve: boolean): void {
    const req = selfCardBridge.shareRequests().find((r) => r.id === id);
    if (!req) return;
    selfCardBridge.removeShareRequest(id);
    if (typeof this.host.conn.sendShareRequest === "function") {
      this.host.conn.sendShareRequest(approve ? "approve" : "deny", id);
    }
    this.host.toast(
      approve ? `Allowed ${req.name} to present` : `Declined ${req.name}'s request`,
      this.host.state.meHue
    );
  }

  /** Withdraw my own pending request to present. */
  cancelShareRequest(): void {
    if (!selfCardBridge.shareRequestPending()) return;
    selfCardBridge.setShareRequestPending(false);
    if (typeof this.host.conn.sendShareRequest === "function") this.host.conn.sendShareRequest("cancel");
    this.host.toast("Presenter request withdrawn", this.host.state.meHue);
  }

  /** Apply + persist a screen-share quality preset. */
  applyShareQuality(quality: ShareQualityId): void {
    if (!isShareQualityId(quality)) return;
    this.host.media.setShareQuality?.(quality);
    selfCardBridge.setShareQuality(quality);
    const preset = sharePreset(quality);
    this.host.toast(`Screen-share quality: ${preset.label}`, this.host.state.meHue);
  }

  /** Share-request prompt / resolution / hand-over events. */
  onShareEvent(ev: {
    kind: "prompt" | "closed" | "approved" | "denied" | "handed_over";
    requester: string;
    name?: string;
    hue?: string;
  }): void {
    const st = this.host.state;
    if (ev.kind === "prompt") {
      if (!st.shareLive) return;
      const current = selfCardBridge.shareRequests();
      if (current.some((r) => r.id === ev.requester)) return;
      const name = ev.name || "A colleague";
      const hue = ev.hue || st.meHue;
      selfCardBridge.setShareRequests([...current, { id: ev.requester, name, hue }]);
      this.host.toast(`${name} asks to present`, hue);
      return;
    }
    if (ev.kind === "closed") {
      selfCardBridge.removeShareRequest(ev.requester);
      return;
    }
    if (ev.kind === "approved") {
      selfCardBridge.setShareRequestPending(false);
      if (!st.shareLive) {
        selfCardBridge.setShareRequestApproved(true);
        this.startGrantCountdown();
        this.host.toast("Approved to present — click Share to start", st.meHue);
      }
      return;
    }
    if (ev.kind === "denied") {
      selfCardBridge.setShareRequestPending(false);
      selfCardBridge.setShareRequestApproved(false);
      this.clearGrantState();
      this.host.toast("Your screen-share request was declined", PALETTE.brass);
      return;
    }
    // Option B hand-over: the requester started with their grant; the server
    // already stopped us atomically, so release local capture + explain.
    const name = ev.name || "a colleague";
    if (st.shareLive) {
      st.shareLive = false;
      void this.host.media.setShare(false).then(() => {
        st.shareLive = false;
        this.host.syncSelfCard();
      });
    }
    this.resetTransientUi();
    this.host.toast(`Handed screen share over to ${name}`, st.meHue);
    this.host.syncSelfCard();
  }

  private clearGrantTimer(): void {
    if (this.grantTimer) clearInterval(this.grantTimer);
    this.grantTimer = null;
  }

  private clearGrantState(): void {
    this.clearGrantTimer();
    this.grantWarned = false;
    selfCardBridge.setShareGrantExpiresAt(null);
    selfCardBridge.setShareGrantSecondsLeft(null);
  }

  private startGrantCountdown(): void {
    this.clearGrantTimer();
    const expiresAt = Date.now() + LIMITS.shareGrantTtlMs;
    selfCardBridge.setShareGrantExpiresAt(expiresAt);
    this.grantWarned = false;
    const tick = () => {
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) {
        this.clearGrantTimer();
        selfCardBridge.setShareGrantExpiresAt(null);
        selfCardBridge.setShareGrantSecondsLeft(null);
        if (selfCardBridge.shareRequestApproved()) {
          selfCardBridge.setShareRequestApproved(false);
          this.host.toast("Your turn to present expired — ask again", PALETTE.brass);
        }
        return;
      }
      selfCardBridge.setShareGrantSecondsLeft(Math.ceil(remaining / 1000));
      if (!this.grantWarned && remaining <= 20_000) {
        this.grantWarned = true;
        this.host.toast("20 seconds left to start sharing", this.host.state.meHue);
      }
    };
    tick();
    if (typeof setInterval === "function") {
      this.grantTimer = setInterval(tick, 1000);
    }
  }

  /** Swap the local screen-share source without ending the share. */
  replaceShare(): void {
    const st = this.host.state;
    if (!st.shareLive) {
      this.toggleShare();
      return;
    }
    if (this.shareBusy) return;
    this.shareBusy = true;
    void this.host.media.replaceShare().then((ok) => {
      this.shareBusy = false;
      if (!ok) return; // MediaController surfaced the replacement error toast
      this.host.toast("Screen share replaced", st.meHue);
      this.host.syncSelfCard();
    });
  }

  /** Mute/unmute captured tab/system audio on the active screen share. */
  toggleShareAudio(): void {
    const st = this.host.state;
    if (!st.shareLive) return;
    const next = !selfCardBridge.shareAudioMuted();
    const ok = this.host.media.setShareAudioMuted?.(next) ?? false;
    if (!ok) {
      this.host.toast("No screen audio is being shared", PALETTE.brass);
      return;
    }
    selfCardBridge.setShareAudio(selfCardBridge.shareHasAudio(), next);
  }

  /** Reflect capture-audio availability/mute from MeshTransport, and
   * explain no-audio/unexpected-end transitions to the sharer. */
  onShareAudio(available: boolean, muted: boolean): void {
    const wasAvailable = selfCardBridge.shareHasAudio();
    selfCardBridge.setShareAudio(available, available && muted);
    if (!this.host.state.shareLive) return;
    if (available) {
      this.shareAudioNotified = false;
      return;
    }
    if (wasAvailable) {
      this.host.toast("Screen audio ended — video is still sharing", this.host.state.meHue);
      return;
    }
    if (!this.shareAudioNotified) {
      this.shareAudioNotified = true;
      this.host.toast("Sharing video only — no tab or system audio was included", this.host.state.meHue);
    }
  }

  /** Reset per-session busy/notice flags. */
  resetCaches(): void {
    this.shareBusy = false;
    this.shareAudioNotified = false;
    this.clearGrantState();
  }

  /** Clear transient share-request UI so stale requests never survive a
   * welcome/forceMute/signOut boundary. */
  resetTransientUi(): void {
    this.clearGrantState();
    selfCardBridge.setShareRequests([]);
    selfCardBridge.setShareRequestApproved(false);
    selfCardBridge.setShareRequestPending(false);
    selfCardBridge.setShareStartPopoverOpen(false);
    selfCardBridge.setSharePreviewCollapsed(false);
    selfCardBridge.setSharePinMovement(false);
    selfCardBridge.setActivePresenterName(null);
  }

  /** Called from syncSelfCard when the local share is not live. */
  handleShareInactive(): void {
    if (selfCardBridge.shareHasAudio() || selfCardBridge.shareAudioMuted()) {
      selfCardBridge.setShareAudio(false, false);
    }
    if (selfCardBridge.sharePreviewCollapsed()) selfCardBridge.setSharePreviewCollapsed(false);
    if (selfCardBridge.sharePinMovement()) selfCardBridge.setSharePinMovement(false);
    this.shareAudioNotified = false;
  }

  /** Conflict/full error path from `onError`. */
  handlePresenterRefusal(code: string): void {
    this.rollbackShare();
    if (code === "presenter_limit") {
      const msg =
        LIMITS.presenterMax === 1
          ? "Only one person can present at once — someone needs to stop sharing"
          : `Up to ${LIMITS.presenterMax} people can present at once — someone needs to stop sharing`;
      this.host.toast(msg, PALETTE.brass);
    } else {
      const holder =
        this.otherPresentersInScope()[0]?.name || presenterBridge.presenterName();
      selfCardBridge.setShareRequestPending(false);
      this.host.toast(
        holder
          ? `${holder} is already presenting — request to present to be added`
          : "Someone else is already presenting — request to present to be added",
        PALETTE.brass
      );
    }
  }

  updateAudience(): void {
    this.refreshPresenterAudience();
  }

  private refreshPresenterAudience(): void {
    const st = this.host.state;
    const meId = st.meId;
    const ids: string[] = [];
    if (meId) {
      ids.push(meId);
      for (const id of st.scopeOf.get(meId) ?? []) {
        if (id !== meId) ids.push(id);
      }
    }
    const present = ids.filter((id) => id === meId || st.participants.has(id));
    const me = meId ? st.participantById(meId) : undefined;
    const regionId = me?.scopeRegion ?? null;
    let scope = "Nearby";
    if (regionId) scope = this.host.regionNameOf(regionId);
    const presenters = this.otherPresentersInScope();
    const activePresenter =
      presenters[0]?.name ||
      (presenterBridge.visible() && presenterBridge.presenterName()
        ? presenterBridge.presenterName()
        : null);
    selfCardBridge.setActivePresenterName(activePresenter);
    const localViewerIds = meId ? present.filter((id) => id !== meId) : [];
    const names = localViewerIds
      .map((id) => st.participantById(id)?.name ?? "")
      .filter((name) => name.length > 0);
    // Pre-share audience anticipation uses the same scope calculation.
    selfCardBridge.setShareAudiencePreview(names.length, scope);
    // Large-room stage truth: with the hybrid SFU active, >10 listeners
    // receive the stage stream through LiveKit; on the mesh-only path they
    // remain chat-only (zero WebRTC peers).
    const stage = st.stage && st.stage.active && st.stage.region === regionId ? st.stage : null;
    const sfu = this.host.media.sfuActive?.() ?? false;
    let listeningCount = 0;
    if (stage) {
      let occupants = 0;
      for (const p of st.participants.values()) {
        const pos = p.id === meId ? { x: st.meX, y: st.meY } : p;
        const here = this.host.regionAt?.(pos.x, pos.y);
        if (here?.id === stage.region) occupants++;
      }
      listeningCount = Math.max(0, occupants - stage.speakers.length);
    }
    const stageDetail = (count: number, listening: number): string | null => {
      if (!stage) return null;
      if (listening <= 0) return `Visible to ${count} speakers on stage`;
      return sfu
        ? `Visible to ${count} on stage · ${listening} listening via SFU`
        : `Visible to ${count} on stage · ${listening} listening (chat only)`;
    };
    // Local sharer preview: everyone else in the same voice scope who can see it.
    if (st.shareLive && meId) {
      const localDetail = stageDetail(localViewerIds.length, listeningCount);
      selfCardBridge.setShareAudience(localViewerIds.length, scope, names, localDetail);
    } else {
      selfCardBridge.setShareAudience(null, "", [], null);
    }
    // Remote presenter stage: all scope viewers except the active presenter.
    const presenterId = presenterBridge.presenterId();
    if (!presenterBridge.visible() || !presenterId) {
      presenterBridge.setAudience(null, "", [], null);
      return;
    }
    const viewers = new Set(present.filter((id) => id !== presenterId));
    const viewerNames = [...viewers]
      .map((id) => st.participantById(id)?.name ?? "")
      .filter((name) => name.length > 0);
    const remoteDetail = stage ? stageDetail(viewers.size, listeningCount) : null;
    presenterBridge.setAudience(viewers.size, scope, viewerNames, remoteDetail);
  }

  private rollbackShare(): void {
    if (!this.host.state.shareLive) return;
    this.host.state.shareLive = false;
    void this.host.media.setShare(false).then(() => {
      this.host.state.shareLive = false;
      this.host.syncSelfCard();
    });
    this.host.syncSelfCard();
  }
}
