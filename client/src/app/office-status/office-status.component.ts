import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  Injector,
  inject,
  signal,
} from "@angular/core";
import { connectionStatusLabel } from "../../connection";
import {
  normalizePresenceStatus,
  PRESENCE_STATUSES,
  PRESENCE_TEXT_MAX,
  type PresenceStatus,
  presenceStatusLabel,
  presenceSummary,
  sanitizeStatusText,
} from "../../presence";
import { BOOKING_BRIDGE } from "../booking-bridge";
import { CHAT_BRIDGE } from "../chat-bridge";
import { EDITOR_LAUNCHER_BRIDGE } from "../editor-launcher-bridge";
import {
  filterRosterPeople,
  initialOf as initialOfName,
  mergeRosterPeople,
} from "../people-directory";
import {
  type OnlineUser,
  type PodGuestView,
  type PodKnockRequest,
  STATUS_BRIDGE,
} from "../status-bridge";
import { hasOpenLayerAbove } from "../ui-layers";
import { SHELL_ARIA, SHELL_LABELS } from "../shell-messages";

/**
 * Angular office status chrome: top-centre region signboard with
 * occupancy/claim chip, quiet zone/character cues, and the top-right people
 * pill + expandable directory roster with search and profile cards.
 * HUD publishes snapshots and routes claim/whisper/poke actions via bridges.
 */
@Component({
  selector: "app-office-status",
  templateUrl: "./office-status.component.html",
  styleUrl: "./office-status.component.css",
})
export class OfficeStatusComponent {
  readonly bridge = inject(STATUS_BRIDGE);
  readonly chat = inject(CHAT_BRIDGE);
  readonly booking = inject(BOOKING_BRIDGE);
  private readonly launcher = inject(EDITOR_LAUNCHER_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  readonly presenceStatuses = PRESENCE_STATUSES;
  readonly statusTextMax = PRESENCE_TEXT_MAX;
  readonly statusLabel = presenceStatusLabel;

  readonly rosterOpen = signal(false);
  readonly podDrawerOpen = signal(false);
  readonly regionMenuOpen = signal(false);
  readonly searchQuery = signal("");
  /** Selected profile card row id (empty = no card open). */
  readonly profileId = signal<string | null>(null);
  /** Own-status editor drafts (synced when the self profile opens). */
  readonly draftStatus = signal<PresenceStatus>("online");
  readonly draftText = signal("");

  readonly occupancy = computed(() => {
    const cap = this.bridge.occupancyCap();
    if (cap === null) return null;
    return {
      count: this.bridge.occupancyCount(),
      cap,
      unlimited: cap === 0,
    };
  });

  readonly connectionLabel = computed(() =>
    connectionStatusLabel({
      phase: this.bridge.connectionPhase(),
      attempt: this.bridge.connectionAttempt(),
    })
  );
  readonly connectionVisible = computed(
    () => this.bridge.officeVisible() && this.bridge.connectionPhase() !== "live"
  );
  readonly connectionReplaced = computed(() => this.bridge.connectionPhase() === "replaced");
  readonly knockLabel = computed(() => {
    const target = this.bridge.knockTarget();
    if (!target) return SHELL_LABELS.status.knock;
    return this.bridge.knockPending() === target.region
      ? SHELL_LABELS.status.knockWaiting(target.ownerName)
      : SHELL_LABELS.status.knockOn(target.podName);
  });
  readonly knockBusy = computed(() => {
    const target = this.bridge.knockTarget();
    return !!target && this.bridge.knockPending() === target.region;
  });
  readonly knockAria = computed(() => {
    const target = this.bridge.knockTarget();
    return target
      ? SHELL_ARIA.knockOnPod(target.podName, target.ownerName)
      : SHELL_ARIA.knockFallback;
  });
  readonly keeperUnlockAria = computed(() => {
    const target = this.bridge.keeperTarget();
    return target
      ? SHELL_ARIA.keeperUnlockPod(target.podName, target.ownerName)
      : SHELL_ARIA.keeperUnlockFallback;
  });
  readonly knockPanelVisible = computed(() => this.bridge.knockRequests().length > 0);
  readonly knockHeadCount = computed(() =>
    SHELL_LABELS.status.knockHeadCount(this.bridge.knockRequests().length)
  );
  /** Claimed-pod guests/occupants live behind a compact drawer, never in
   * #knockPrompts, so pod moderation never stamps over #presenterStage. */
  readonly podDrawerCount = computed(
    () => this.bridge.podGuests().length + this.bridge.podOccupants().length
  );
  readonly podDrawerVisible = computed(
    () => this.bridge.officeVisible() && this.podDrawerOpen() && this.podDrawerCount() > 0
  );
  readonly podDrawerLabel = computed(() => SHELL_LABELS.status.podDrawer(this.podDrawerCount()));
  /** Narrow screens fold the pod chips shown in the region sign into a menu. */
  readonly regionActionsAvailable = computed(
    () =>
      !this.bridge.claimHidden() ||
      this.bridge.lockVisible() ||
      this.bridge.decorateVisible() ||
      this.podDrawerCount() > 0 ||
      !!this.bridge.knockTarget() ||
      !!this.bridge.keeperTarget()
  );

  /** Live office presence merged with the durable colleague directory. */
  readonly people = computed(() =>
    mergeRosterPeople(this.bridge.onlineUsers(), this.chat.directory())
  );
  readonly filteredPeople = computed(() => filterRosterPeople(this.people(), this.searchQuery()));
  readonly profile = computed<OnlineUser | null>(() => {
    const id = this.profileId();
    if (!id) return null;
    return this.people().find((person) => person.id === id) ?? null;
  });

  private profileTrigger: HTMLElement | null = null;

  private readonly onPointerDown = (event: Event): void => {
    const target = event.target;
    if (this.regionMenuOpen()) {
      if (!(target instanceof Element && target.closest("#regionMenuBtn, #regionActions"))) {
        this.closeRegionMenu();
      }
    }
    if (this.podDrawerOpen()) {
      if (!(target instanceof Element && target.closest("#podDrawerBtn, #podDrawer"))) {
        this.podDrawerOpen.set(false);
      }
    }
    if (!this.rosterOpen()) return;
    if (target instanceof Element && target.closest("#onlineToggle, #onlineRoster")) return;
    this.closeRoster();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (event.defaultPrevented || event.isComposing) return;
    const doc = typeof document === "undefined" ? null : document;
    // Higher-priority overlays above roster/pod/knock: dialogs, ledger
    // overlays, share popover, presenter stage, and voice roster.
    if (hasOpenLayerAbove("officeStatusSurface", doc)) return;
    if (this.regionMenuOpen()) {
      event.preventDefault();
      this.closeRegionMenu(true);
      return;
    }
    if (this.podDrawerOpen()) {
      event.preventDefault();
      this.podDrawerOpen.set(false);
      doc?.getElementById("podDrawerBtn")?.focus();
      return;
    }
    if (this.profileId()) {
      event.preventDefault();
      this.closeProfile(true);
      return;
    }
    if (this.searchQuery()) {
      event.preventDefault();
      this.clearSearch();
      return;
    }
    if (!this.rosterOpen()) return;
    event.preventDefault();
    const focusInRoster =
      typeof document !== "undefined" &&
      document.activeElement instanceof Element &&
      document.activeElement.closest("#onlineRoster") !== null;
    this.rosterOpen.set(false);
    this.profileId.set(null);
    this.searchQuery.set("");
    if (focusInRoster) document.getElementById("onlineToggle")?.focus();
  };

  constructor() {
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
        this.rosterOpen.set(false);
        this.podDrawerOpen.set(false);
        this.regionMenuOpen.set(false);
        this.profileId.set(null);
        this.searchQuery.set("");
      }
      if (!this.regionActionsAvailable()) this.regionMenuOpen.set(false);
      if (this.podDrawerCount() === 0) this.podDrawerOpen.set(false);
    });
    // A profile card lives while its person is listed; close it if they leave
    // the office and vanish from both presence and the directory.
    effect(() => {
      if (this.profileId() && this.chat.directoryPhase() !== "loading" && !this.profile()) {
        this.profileId.set(null);
      }
    });
  }

  initialOf(name: string): string {
    return initialOfName(name);
  }

  whisperAria(user: OnlineUser): string {
    const handle = user.username ? ` (@${user.username})` : "";
    const out = user.online === false ? SHELL_ARIA.whisperOutOfOfficeSuffix : "";
    return SHELL_ARIA.whisperTo(user.name, handle, out);
  }

  togglePodDrawer(): void {
    if (!this.bridge.officeVisible() || this.podDrawerCount() === 0) return;
    const next = !this.podDrawerOpen();
    this.podDrawerOpen.set(next);
    if (next && this.rosterOpen()) this.closeRoster();
  }

  toggleRegionMenu(): void {
    if (!this.bridge.officeVisible() || !this.regionActionsAvailable()) return;
    this.regionMenuOpen.update((open) => !open);
  }

  closeRegionMenu(returnFocus = false): void {
    if (!this.regionMenuOpen()) return;
    this.regionMenuOpen.set(false);
    if (returnFocus) document.getElementById("regionMenuBtn")?.focus();
  }

  onClaimClick(): void {
    this.closeRegionMenu();
    this.bridge.requestClaim();
  }

  onLockClick(): void {
    this.closeRegionMenu();
    this.onTogglePodLock();
  }

  onDecorateClick(): void {
    this.closeRegionMenu();
    this.bridge.requestDecorate();
  }

  onPodDrawerClick(): void {
    const wasOpen = this.podDrawerVisible();
    this.closeRegionMenu();
    if (wasOpen) this.togglePodDrawer();
    else {
      this.podDrawerOpen.set(true);
      if (this.rosterOpen()) this.closeRoster();
    }
  }

  onKnockClick(): void {
    this.closeRegionMenu();
    this.onKnock();
  }

  onKeeperUnlockClick(): void {
    this.closeRegionMenu();
    this.onKeeperUnlock();
  }

  openBooking(): void {
    this.booking.requestOpen();
  }

  toggleRoster(): void {
    if (!this.bridge.officeVisible()) return;
    if (this.rosterOpen()) {
      this.closeRoster();
      return;
    }
    if (this.podDrawerOpen()) this.podDrawerOpen.set(false);
    this.closeRegionMenu();
    this.rosterOpen.set(true);
    this.profileId.set(null);
    this.searchQuery.set("");
    if (this.chat.directoryPhase() === "idle") {
      this.chat.requestDirectoryRefresh();
    }
  }

  closeRoster(returnFocus = false): void {
    this.rosterOpen.set(false);
    this.profileId.set(null);
    this.searchQuery.set("");
    this.profileTrigger = null;
    if (returnFocus) document.getElementById("onlineToggle")?.focus();
  }

  onRetryDirectory(): void {
    this.chat.requestDirectoryRefresh();
  }

  openEditor(): void {
    if (!this.bridge.editorVisible()) return;
    this.launcher.open();
  }

  onTogglePodLock(): void {
    const region = this.bridge.lockRegion();
    if (!region) return;
    this.bridge.requestPodLock(region, !this.bridge.lockLocked());
  }

  onKnock(): void {
    const target = this.bridge.knockTarget();
    if (!target || this.bridge.knockPending() === target.region) return;
    this.bridge.requestKnock(target.region);
  }

  onKeeperUnlock(): void {
    const target = this.bridge.keeperTarget();
    if (!target) return;
    this.bridge.requestKeeperUnlock(target.region);
  }

  onRespondKnock(request: PodKnockRequest, admit: boolean): void {
    this.bridge.requestRespondKnock(request.region, request.username, admit);
  }

  knockTrack(request: PodKnockRequest): string {
    return `${request.region}:${request.username}`;
  }

  guestTrack(guest: PodGuestView): string {
    return `${guest.region}:${guest.username}`;
  }

  onRemoveGuest(guest: PodGuestView): void {
    this.bridge.requestRespondKnock(guest.region, guest.username, false);
  }

  occupantTrack(occupant: { region: string; username: string }): string {
    return `${occupant.region}:${occupant.username}`;
  }

  onRemoveOccupant(occupant: { region: string; username: string; name: string }): void {
    if (!occupant.username) return;
    this.bridge.requestRoomTimeout(occupant.region, occupant.username);
  }

  moderationText(user: OnlineUser): string {
    const parts: string[] = [];
    if (user.muted) parts.push(SHELL_LABELS.status.muted);
    if (user.timedOut) parts.push(SHELL_LABELS.status.timedOut);
    return parts.join(" · ");
  }

  onSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.searchQuery.set(target?.value ?? "");
  }

  clearSearch(): void {
    this.searchQuery.set("");
    const input = document.getElementById("rosterSearch");
    if (input instanceof HTMLInputElement) input.focus();
  }

  openProfile(event: Event, user: OnlineUser): void {
    const target = event.currentTarget;
    this.profileTrigger = target instanceof HTMLElement ? target : null;
    if (user.isMe) {
      this.draftStatus.set(this.bridge.selfStatus());
      this.draftText.set(this.bridge.selfStatusText());
    }
    this.profileId.set(user.id);
    afterNextRender(
      () => {
        if (this.profile()) document.getElementById("profileClose")?.focus();
      },
      { injector: this.injector }
    );
  }

  presenceStatusOf(user: OnlineUser): PresenceStatus {
    return normalizePresenceStatus(user.status);
  }

  presenceText(user: OnlineUser): string {
    return presenceSummary(user.status ?? "online", user.statusText ?? "");
  }

  onSelectDraftStatus(status: PresenceStatus): void {
    this.draftStatus.set(normalizePresenceStatus(status));
  }

  onDraftTextInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.draftText.set(target?.value ?? "");
  }

  draftTextLength(): number {
    return Array.from(this.draftText()).length;
  }

  onSavePresence(event: Event): void {
    event.preventDefault();
    const status = normalizePresenceStatus(this.draftStatus());
    const text = sanitizeStatusText(this.draftText());
    this.draftStatus.set(status);
    this.draftText.set(text);
    this.bridge.requestSetPresence(status, text);
  }

  closeProfile(restoreFocus = false): void {
    this.profileId.set(null);
    const trigger = this.profileTrigger;
    this.profileTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }

  onWhisper(user: OnlineUser): void {
    if (user.isMe) return;
    this.bridge.requestWhisper(user.id, user.username);
    this.closeRoster();
  }

  onProfileWhisper(user: OnlineUser): void {
    this.closeProfile();
    this.onWhisper(user);
  }

  onProfilePoke(user: OnlineUser): void {
    if (user.isMe || !user.present) return;
    this.bridge.requestPoke(user.id);
  }

  onReconnect(): void {
    this.bridge.requestReconnect();
  }
}
