import { computed, InjectionToken, signal } from "@angular/core";
import type { ShareQualityId } from "../sharePrefs";
import { SELF_CARD_LABELS } from "./self-card/self-card-messages";

/** Incoming request from a scope viewer asking to present. */
export interface ShareRequestPromptView {
  id: string;
  name: string;
  hue: string;
}

export interface SelfCardHandlers {
  mic(): void;
  share(): void;
  home(): void;
  customizer(): void;
  account(): void;
  names(): void;
  /** Open the audio settings dialog. */
  audio(): void;
  /** Replace the active screen-share source without stopping the share. */
  replaceShare(): void;
  /** Mute/unmute captured tab/system audio on the active share. */
  toggleShareAudio(): void;
  /** Apply/persist a screen-share quality preset. */
  setShareQuality?(quality: ShareQualityId): void;
  /** Answer an incoming request to present. */
  respondShareRequest?(id: string, approve: boolean): void;
  /** Withdraw my pending request to present. */
  cancelShareRequest?(): void;
  /** Optional movement pin while sharing inside a Region. */
  setSharePinMovement?(pinned: boolean): void;
  /** Hold/release push-to-talk from the Mini mode PiP window. */
  pttDown?(): void;
  pttUp?(): void;
}

/**
 * Bridge between the Angular self-card and the runtime HUD/scene. Angular
 * owns the card/button DOM, state classes, ARIA and tooltips; the runtime
 * controller publishes profile/media/claim/name signals and performs the
 * scene/media/account actions.
 */
export class SelfCardBridge {
  readonly officeVisible = signal(false);
  readonly name = signal<string>(SELF_CARD_LABELS.role.you);
  /** Durable account handle for own-content checks (bookings, etc.). */
  readonly username = signal("");
  readonly hue = signal("");
  readonly isAdmin = signal(false);
  /** Co-moderator role + own server-mute/timeout state. */
  readonly isModerator = signal(false);
  /** Lowest-rank guest pass badge. */
  readonly isGuest = signal(false);
  readonly moderationMuted = signal(false);
  readonly moderationTimedOut = signal(false);
  readonly moderated = computed(() => this.moderationMuted() || this.moderationTimedOut());
  readonly canTalk = signal(false);
  readonly micLive = signal(false);
  readonly shareLive = signal(false);
  /** True while a local share stream is attached to #sharePreview (cleared on
   * transient transport teardown without dropping share intent). */
  readonly sharePreviewLive = signal(true);
  readonly hasHome = signal(false);
  readonly homeLabel = signal("");
  readonly namesPressed = signal(false);
  readonly customizerExpanded = signal(false);
  readonly audioExpanded = signal(false);
  readonly shareAudienceCount = signal<number | null>(null);
  readonly shareAudienceScope = signal("");
  readonly shareAudienceNames = signal<string[]>([]);
  readonly shareHasAudio = signal(false);
  readonly shareAudioMuted = signal(false);
  /** Selected quality preset, pending outbound request state and
   * incoming prompts from viewers asking to present. */
  readonly shareQuality = signal<ShareQualityId>("balanced");
  readonly shareRequests = signal<ShareRequestPromptView[]>([]);
  readonly shareRequestPending = signal(false);
  readonly shareRequestApproved = signal(false);
  /** Grant countdown (absolute expiry + ticking seconds left). */
  readonly shareGrantExpiresAt = signal<number | null>(null);
  readonly shareGrantSecondsLeft = signal<number | null>(null);
  /** Pre-share popover, collapsible preview and accidental-exit guard state. */
  readonly shareStartPopoverOpen = signal(false);
  readonly sharePreviewCollapsed = signal(false);
  /** Local preview overlay mode; keeps the same video node and live stream. */
  readonly sharePreviewEnlarged = signal(false);
  readonly sharePinMovement = signal(false);
  /** Name of another scope presenter (for Ask to take over / Waiting copy). */
  readonly activePresenterName = signal<string | null>(null);
  /** Anticipated audience while deciding to start sharing (pre-share). */
  readonly shareAudiencePreviewCount = signal<number | null>(null);
  readonly shareAudiencePreviewScope = signal("");
  /** Truthful stage-audience detail (speaker WebRTC vs chat-only listeners). */
  readonly shareAudienceDetail = signal<string | null>(null);

  private handlers: Partial<SelfCardHandlers> = {};

  register(handlers: Partial<SelfCardHandlers>): void {
    this.handlers = handlers;
  }

  setOfficeVisible(visible: boolean): void {
    this.officeVisible.set(visible);
  }

  setUsername(username: string): void {
    this.username.set(username || "");
  }

  setProfile(
    name: string,
    hue: string,
    isAdmin: boolean,
    isModerator = false,
    isGuest = false
  ): void {
    this.name.set(name || SELF_CARD_LABELS.role.you);
    this.hue.set(hue);
    this.isAdmin.set(isAdmin);
    this.isModerator.set(!isAdmin && isModerator);
    this.isGuest.set(isGuest && !isAdmin);
  }

  /** Reflect server mute / timeout restrictions on the self-card. */
  setModeration(muted: boolean, timedOut: boolean): void {
    this.moderationMuted.set(muted);
    this.moderationTimedOut.set(timedOut);
  }

  setMediaState(canTalk: boolean, micLive: boolean, shareLive: boolean): void {
    this.canTalk.set(canTalk);
    this.micLive.set(micLive);
    this.shareLive.set(shareLive);
  }

  setSharePreviewLive(live: boolean): void {
    this.sharePreviewLive.set(live);
  }

  setHome(hasHome: boolean, homeLabel: string): void {
    this.hasHome.set(hasHome);
    this.homeLabel.set(homeLabel);
  }

  setNamesPressed(pressed: boolean): void {
    this.namesPressed.set(pressed);
  }

  setCustomizerExpanded(expanded: boolean): void {
    this.customizerExpanded.set(expanded);
  }

  setAudioExpanded(expanded: boolean): void {
    this.audioExpanded.set(expanded);
  }

  /** Who can currently see the local share + scope name + names.
   * Optional `detail` replaces the numeric copy for large-room stage truth. */
  setShareAudience(
    count: number | null,
    scope: string,
    names: readonly string[] = [],
    detail: string | null = null
  ): void {
    this.shareAudienceCount.set(count);
    this.shareAudienceScope.set(scope);
    this.shareAudienceNames.set([...names]);
    this.shareAudienceDetail.set(detail);
  }

  setShareAudiencePreview(count: number | null, scope: string): void {
    this.shareAudiencePreviewCount.set(count);
    this.shareAudiencePreviewScope.set(scope);
  }

  setActivePresenterName(name: string | null): void {
    this.activePresenterName.set(name);
  }

  setShareGrantExpiresAt(at: number | null): void {
    this.shareGrantExpiresAt.set(at);
  }

  setShareGrantSecondsLeft(seconds: number | null): void {
    this.shareGrantSecondsLeft.set(seconds);
  }

  setShareStartPopoverOpen(open: boolean): void {
    this.shareStartPopoverOpen.set(open);
  }

  setSharePreviewCollapsed(collapsed: boolean): void {
    this.sharePreviewCollapsed.set(collapsed);
    if (collapsed) this.sharePreviewEnlarged.set(false);
  }

  setSharePreviewEnlarged(enlarged: boolean): void {
    this.sharePreviewEnlarged.set(this.shareLive() && !this.sharePreviewCollapsed() && enlarged);
  }

  setSharePinMovement(pinned: boolean): void {
    this.sharePinMovement.set(pinned);
  }

  requestSetSharePinMovement(pinned: boolean): void {
    this.handlers.setSharePinMovement?.(pinned);
  }

  setShareQuality(quality: ShareQualityId): void {
    this.shareQuality.set(quality);
  }

  setShareRequests(requests: readonly ShareRequestPromptView[]): void {
    this.shareRequests.set(requests.map((r) => ({ ...r })));
  }

  removeShareRequest(id: string): void {
    this.shareRequests.update((list) => list.filter((r) => r.id !== id));
  }

  setShareRequestPending(pending: boolean): void {
    this.shareRequestPending.set(pending);
  }

  setShareRequestApproved(approved: boolean): void {
    this.shareRequestApproved.set(approved);
  }

  /** Publish captured share-audio availability + local mute state. */
  setShareAudio(hasAudio: boolean, muted: boolean): void {
    this.shareHasAudio.set(hasAudio);
    this.shareAudioMuted.set(hasAudio && muted);
  }

  requestMic(): void {
    this.handlers.mic?.();
  }

  requestShare(): void {
    this.handlers.share?.();
  }

  requestHome(): void {
    this.handlers.home?.();
  }

  requestCustomizer(): void {
    this.handlers.customizer?.();
  }

  requestAccount(): void {
    this.handlers.account?.();
  }

  requestNames(): void {
    this.handlers.names?.();
  }

  requestAudio(): void {
    this.handlers.audio?.();
  }

  requestReplaceShare(): void {
    this.handlers.replaceShare?.();
  }

  requestToggleShareAudio(): void {
    this.handlers.toggleShareAudio?.();
  }

  requestShareQuality(quality: ShareQualityId): void {
    this.handlers.setShareQuality?.(quality);
  }

  requestRespondShareRequest(id: string, approve: boolean): void {
    this.handlers.respondShareRequest?.(id, approve);
  }

  requestCancelShareRequest(): void {
    this.handlers.cancelShareRequest?.();
  }

  /** PiP-window push-to-talk proxies through the existing PTT policy. */
  requestPttDown(): void {
    this.handlers.pttDown?.();
  }

  requestPttUp(): void {
    this.handlers.pttUp?.();
  }

  /** Drop card UI state on sign-out / before sign-in. */
  resetSession(): void {
    this.officeVisible.set(false);
    this.name.set(SELF_CARD_LABELS.role.you);
    this.username.set("");
    this.hue.set("");
    this.isAdmin.set(false);
    this.isModerator.set(false);
    this.isGuest.set(false);
    this.moderationMuted.set(false);
    this.moderationTimedOut.set(false);
    this.canTalk.set(false);
    this.micLive.set(false);
    this.shareLive.set(false);
    this.sharePreviewLive.set(true);
    this.hasHome.set(false);
    this.homeLabel.set("");
    this.namesPressed.set(false);
    this.customizerExpanded.set(false);
    this.audioExpanded.set(false);
    this.shareAudienceCount.set(null);
    this.shareAudienceScope.set("");
    this.shareAudienceNames.set([]);
    this.shareHasAudio.set(false);
    this.shareAudioMuted.set(false);
    this.shareQuality.set("balanced");
    this.shareRequests.set([]);
    this.shareRequestPending.set(false);
    this.shareRequestApproved.set(false);
    this.shareGrantExpiresAt.set(null);
    this.shareGrantSecondsLeft.set(null);
    this.shareStartPopoverOpen.set(false);
    this.sharePreviewCollapsed.set(false);
    this.sharePreviewEnlarged.set(false);
    this.sharePinMovement.set(false);
    this.activePresenterName.set(null);
    this.shareAudiencePreviewCount.set(null);
    this.shareAudiencePreviewScope.set("");
    this.shareAudienceDetail.set(null);
  }
}

export const selfCardBridge = new SelfCardBridge();

export const SELF_CARD_BRIDGE = new InjectionToken<SelfCardBridge>("VOFFICE_SELF_CARD_BRIDGE", {
  providedIn: "root",
  factory: () => selfCardBridge,
});
