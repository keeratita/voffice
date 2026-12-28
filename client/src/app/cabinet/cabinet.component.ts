import { type HttpResourceRequest, httpResource } from "@angular/common/http";
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  effect,
  Injector,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import {
  FormField,
  form,
  hidden,
  maxLength,
  pattern,
  required,
  submit,
} from "@angular/forms/signals";
import {
  CABINET_BRIDGE,
  type CabinetBan,
  type CabinetPerson,
  type CabinetTab,
} from "../cabinet-bridge";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  httpErrorBody,
  isNetworkHttpError,
  NETWORK_ERROR_COPY,
  observeHttpRequest,
} from "../http-resource";
import { blurFocusWithin, installModalKeyboardFallback, trapModalTabKey } from "../modal-focus";

export interface InviteRow {
  id: string;
  label: string;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  uses: number;
  revokedAt: number | null;
  createdBy: string;
  active: boolean;
  /** `invite` (signup code) or `guest_pass` (scoped guest link). */
  kind?: string;
  allowedRegionIds?: string[];
}

interface MapRegionChoice {
  id: string;
  name: string;
}

interface MapRegionsResponse {
  regions?: Array<{ id?: string; name?: string }>;
}

interface InviteListResponse {
  invites?: InviteRow[];
  error?: string;
  message?: string;
}

interface InviteMintResponse {
  ok?: boolean;
  id?: string;
  token?: string;
  label?: string;
  expiresAt?: number;
  maxUses?: number;
  kind?: string;
  url?: string;
  allowedRegionIds?: string[];
  error?: string;
  message?: string;
}

interface ResetMintResponse {
  ok?: boolean;
  token?: string;
  url?: string;
  expiresAt?: number;
  expiresInSeconds?: number;
  error?: string;
  message?: string;
}

interface InviteUsageEntry {
  username: string;
  usedAt: number;
  masked: string;
}

interface InviteUsageResponse {
  usage?: InviteUsageEntry[];
  error?: string;
  message?: string;
}

interface RevokeResponse {
  ok?: boolean;
  error?: string;
  message?: string;
}

interface InviteModel {
  label: string;
  kind: "invite" | "guest_pass";
  expiryDays: string;
  expiryHours: string;
  maxUses: string;
}

const MANAGE_URL = "/admin/invites";
const DEFAULT_INVITE_MODEL: InviteModel = {
  label: "",
  kind: "invite",
  expiryDays: "7",
  expiryHours: "12",
  maxUses: "1",
};
const CABINET_TAB_ORDER: readonly CabinetTab[] = ["people", "banned", "invites"];
const ENV_INVITE_ID = "env-bootstrap";
const CONTROL_CHARACTERS = /^[^\p{Cc}]*$/u;
const DAYS_RANGE = /^(?:[1-9]|[12][0-9]|30)$/;
const HOURS_RANGE = /^(?:[1-9]|1[0-9]|2[0-4])$/;
const USES_RANGE = /^(?:[1-9][0-9]{0,3}|10000)$/;
export const TIMEOUT_PRESETS = [
  { seconds: 300, label: "5 min" },
  { seconds: 900, label: "15 min" },
  { seconds: 3600, label: "1 hour" },
] as const;
const DEFAULT_TIMEOUT_SECONDS = TIMEOUT_PRESETS[0].seconds;

function inviteErrorCopy(error: unknown, fallback: string): string {
  if (isNetworkHttpError(error)) {
    return NETWORK_ERROR_COPY;
  }
  const body = httpErrorBody<{ error?: string; message?: string }>(error);
  switch (body?.error) {
    case "bad_label":
      return "That label isn't valid — use up to 64 printable characters.";
    case "bad_expiry":
      return "Expiry is out of range — invites use 1–30 days, guest passes 1–24 hours.";
    case "bad_max_uses":
      return "Uses must be 1–10000.";
    case "bad_kind":
      return "Unknown invitation kind.";
    case "bad_allowed_regions":
      return "Pick only valid Regions from the office list.";
    case "forbidden":
      return "Admin action refused";
    case "no_account":
      return "No account with that username.";
    case "not_found":
      return "That invitation is already gone.";
    default:
      return body?.message ?? fallback;
  }
}

function firstErrorMessage(errors: readonly { message?: string }[]): string {
  return errors[0]?.message ?? "Invalid value.";
}

/**
 * Angular standalone Filing Cabinet modal: moderation tabs backed
 * by HUD presence/ban snapshots plus server-driven invitation management
 * (`httpResource` list/mint/revoke/usage + Signal Forms mint form). Owns the
 * modal focus trap, Escape/backdrop dismissal and focus restore to the gear.
 */
@Component({
  selector: "app-cabinet",
  imports: [FormField],
  templateUrl: "./cabinet.component.html",
})
export class CabinetComponent {
  readonly bridge = inject(CABINET_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  readonly visible = this.bridge.open;
  readonly activeTab = this.bridge.activeTab;
  readonly people = this.bridge.people;
  readonly bans = this.bridge.bans;
  readonly keeper = this.bridge.keeper;
  readonly canModerate = this.bridge.canModerate;
  /** Per-person timeout duration selection (seconds; 5m/15m/1h presets). */
  readonly durations = signal<Record<string, number>>({});
  readonly timeoutPresets = TIMEOUT_PRESETS;

  readonly inviteModel = signal<InviteModel>({ ...DEFAULT_INVITE_MODEL });
  readonly inviteForm = form(this.inviteModel, (field) => {
    pattern(field.label, CONTROL_CHARACTERS, {
      message: "Label can't contain control characters.",
    });
    maxLength(field.label, 64, { message: "Label is too long (max 64 characters)." });
    required(field.expiryDays, { message: "Expiry is required." });
    pattern(field.expiryDays, DAYS_RANGE, { message: "Expiry must be 1–30 days." });
    required(field.expiryHours, { message: "Expiry is required." });
    pattern(field.expiryHours, HOURS_RANGE, { message: "Guest-pass expiry must be 1–24 hours." });
    required(field.maxUses, { message: "Uses is required." });
    pattern(field.maxUses, USES_RANGE, { message: "Uses must be 1–10000." });
    // Hidden expiry fields must not block submission of the active kind.
    hidden(field.expiryDays, { when: () => this.inviteModel().kind === "guest_pass" });
    hidden(field.expiryHours, { when: () => this.inviteModel().kind !== "guest_pass" });
  });
  /** Ordered logical Regions for the guest-pass geofence selector. */
  readonly regionChoices = signal<MapRegionChoice[]>([]);
  readonly allowedRegions = signal<string[]>([]);

  readonly labelError = computed(() => this.fieldError("label"));
  readonly expiryError = computed(() =>
    this.fieldError(this.inviteModel().kind === "guest_pass" ? "expiryHours" : "expiryDays")
  );
  readonly maxUsesError = computed(() => this.fieldError("maxUses"));
  readonly guestKind = computed(() => this.inviteModel().kind === "guest_pass");

  private readonly mapRequest = computed<HttpResourceRequest | undefined>(() => {
    if (!this.bridge.open() || this.bridge.activeTab() !== "invites" || !this.guestKind()) {
      return undefined;
    }
    return {
      url: "/maps/office.json",
      method: "GET",
      timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    };
  });
  private readonly mapResource = httpResource<MapRegionsResponse>(() => this.mapRequest());
  readonly mapLoading = computed(() => this.mapResource.isLoading());
  readonly mapError = signal<string | null>(null);
  readonly regionsLoaded = signal(false);
  readonly regionsBlocked = computed(
    () =>
      this.guestKind() && (!this.regionsLoaded() || this.mapLoading() || this.mapError() !== null)
  );

  readonly resetRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly resetResource = httpResource<ResetMintResponse>(() => this.resetRequest());
  readonly resetBusy = computed(() => this.resetResource.isLoading());
  readonly resetTarget = signal<string | null>(null);
  readonly resetLink = signal<string | null>(null);
  readonly resetError = signal<string | null>(null);

  private readonly listRequest = computed<HttpResourceRequest | undefined>(() => {
    if (!this.bridge.open() || this.bridge.activeTab() !== "invites") return undefined;
    return {
      url: MANAGE_URL,
      method: "GET",
      withCredentials: true,
      timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    };
  });
  readonly invitesResource = httpResource<InviteListResponse>(() => this.listRequest());
  readonly invites = signal<InviteRow[]>([]);
  readonly listLoading = computed(() => this.invitesResource.isLoading());
  readonly listError = signal<string | null>(null);

  readonly mintRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly mintResource = httpResource<InviteMintResponse>(() => this.mintRequest());
  readonly mintBusy = computed(() => this.mintResource.isLoading());
  readonly mintError = signal<string | null>(null);
  readonly mintedToken = signal<string | null>(null);
  readonly mintedLabel = signal<string | null>(null);
  readonly mintedKind = signal<string>("invite");
  readonly mintedUrl = signal<string | null>(null);

  readonly revokeRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly revokeResource = httpResource<RevokeResponse>(() => this.revokeRequest());
  readonly revokingId = signal<string | null>(null);

  readonly usageRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly usageResource = httpResource<InviteUsageResponse>(() => this.usageRequest());
  readonly usageLoading = computed(() => this.usageResource.isLoading());
  readonly usageRows = signal<InviteUsageEntry[]>([]);
  readonly usageError = signal<string | null>(null);
  readonly expandedId = signal<string | null>(null);

  private readonly modal = viewChild<ElementRef<HTMLElement>>("modal");
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>("closeButton");
  private wasOpen = false;

  constructor() {
    this.destroyRef.onDestroy(
      installModalKeyboardFallback({
        isOpen: () => this.visible(),
        modal: () => this.modal()?.nativeElement ?? null,
        close: () => this.close(),
      })
    );
    effect(() => {
      const isOpen = this.bridge.open();
      if (isOpen && !this.wasOpen) {
        this.resetInviteTransient();
        afterNextRender(
          () => {
            if (this.bridge.open()) this.closeButton()?.nativeElement.focus();
          },
          { injector: this.injector }
        );
      } else if (!isOpen && this.wasOpen) {
        this.resetInviteTransient();
      }
      this.wasOpen = isOpen;
    });

    effect(() => {
      if (!this.listRequest()) return;
      if (this.invitesResource.isLoading()) return;
      if (this.invitesResource.hasValue()) {
        const body = this.invitesResource.value();
        this.invites.set(Array.isArray(body?.invites) ? body.invites : []);
        this.listError.set(null);
      } else if (this.invitesResource.error()) {
        this.listError.set(
          inviteErrorCopy(this.invitesResource.error(), "Couldn't load invitations — try again.")
        );
      }
    });

    effect(() => {
      if (!this.mapRequest()) return;
      if (this.mapResource.isLoading()) return;
      if (this.mapResource.hasValue()) {
        const regions = Array.isArray(this.mapResource.value()?.regions)
          ? this.mapResource.value()!.regions!
          : [];
        this.regionChoices.set(
          regions
            .filter((r): r is { id: string; name?: string } => typeof r.id === "string" && !!r.id)
            .map((r) => ({ id: r.id, name: r.name || r.id }))
        );
        this.regionsLoaded.set(true);
        this.mapError.set(null);
      } else if (this.mapResource.error()) {
        this.regionChoices.set([]);
        this.regionsLoaded.set(false);
        this.mapError.set("Couldn't load Regions — retry before minting a guest pass.");
      }
    });

    observeHttpRequest(this.mintRequest, this.mintResource, {
      onValue: (body: InviteMintResponse | undefined) => {
        if (body?.ok && body.token && body.id) {
          this.mintedToken.set(body.token);
          this.mintedLabel.set(body.label ?? "");
          this.mintedKind.set(body.kind ?? this.inviteModel().kind);
          this.mintedUrl.set(body.url ?? null);
          this.mintError.set(null);
          this.inviteModel.set({ ...DEFAULT_INVITE_MODEL });
          this.inviteForm().reset();
          this.allowedRegions.set([]);
          this.bridge.toast(
            body.kind === "guest_pass"
              ? "Guest pass minted — copy the link now, it won't be shown again"
              : "Invitation minted — copy it now, it won't be shown again"
          );
          this.invitesResource.reload();
        } else {
          this.mintError.set("The office didn't return an invitation code — try again.");
        }
      },
      onError: (error) => {
        this.mintError.set(inviteErrorCopy(error, "Couldn't mint the invitation."));
      },
    });

    observeHttpRequest(this.revokeRequest, this.revokeResource, {
      onValue: (body: RevokeResponse | undefined) => {
        this.revokingId.set(null);
        if (body?.ok) {
          this.bridge.toast("Invitation revoked");
          this.invitesResource.reload();
        } else {
          this.bridge.toast(body?.message ?? "Couldn't revoke the invitation.");
        }
      },
      onError: (error) => {
        this.revokingId.set(null);
        this.bridge.toast(inviteErrorCopy(error, "Couldn't revoke the invitation."));
      },
    });

    observeHttpRequest(this.resetRequest, this.resetResource, {
      onValue: (body: ResetMintResponse | undefined) => {
        if (body?.ok && body.url) {
          this.resetLink.set(body.url);
          this.resetError.set(null);
          this.bridge.toast("Reset link minted — share it privately with the member");
        } else {
          this.resetError.set(body?.message ?? "Couldn't mint a reset link.");
        }
      },
      onError: (error) => {
        this.resetError.set(inviteErrorCopy(error, "Couldn't mint a reset link — try again."));
      },
    });

    observeHttpRequest(this.usageRequest, this.usageResource, {
      onValue: (body: InviteUsageResponse | undefined) => {
        if (Array.isArray(body?.usage)) {
          this.usageRows.set(body.usage);
          this.usageError.set(null);
        } else {
          this.usageRows.set([]);
          this.usageError.set(body?.message ?? "Couldn't load usage history.");
        }
      },
      onError: (error) => {
        this.usageRows.set([]);
        this.usageError.set(inviteErrorCopy(error, "Couldn't load usage history."));
      },
    });
  }

  private fieldError(name: keyof InviteModel): string | null {
    const state = this.inviteForm[name]();
    return state.touched() && state.invalid() ? firstErrorMessage(state.errors()) : null;
  }

  private resetInviteTransient(): void {
    this.durations.set({});
    this.mintRequest.set(undefined);
    this.revokeRequest.set(undefined);
    this.usageRequest.set(undefined);
    this.mintResource.set(undefined);
    this.revokeResource.set(undefined);
    this.usageResource.set(undefined);
    this.mapResource.set(undefined);
    this.mapError.set(null);
    this.regionsLoaded.set(false);
    this.regionChoices.set([]);
    this.mintedToken.set(null);
    this.mintedLabel.set(null);
    this.mintedKind.set("invite");
    this.mintedUrl.set(null);
    this.mintError.set(null);
    this.listError.set(null);
    this.revokingId.set(null);
    this.expandedId.set(null);
    this.usageRows.set([]);
    this.usageError.set(null);
    this.allowedRegions.set([]);
    this.resetRequest.set(undefined);
    this.resetResource.set(undefined);
    this.resetTarget.set(null);
    this.resetLink.set(null);
    this.resetError.set(null);
    this.inviteModel.set({ ...DEFAULT_INVITE_MODEL });
    this.inviteForm().reset();
  }

  private tabOrder(): readonly CabinetTab[] {
    return this.bridge.keeper()
      ? CABINET_TAB_ORDER
      : CABINET_TAB_ORDER.filter((tab) => tab !== "invites");
  }

  selectTab(tab: CabinetTab): void {
    if (tab === "invites" && !this.bridge.keeper()) return;
    this.bridge.selectTab(tab);
  }

  onTabKeydown(event: KeyboardEvent, tab: CabinetTab): void {
    const order = this.tabOrder();
    const cur = order.indexOf(tab);
    if (cur < 0) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") {
      nextIndex = (cur + order.length - 1) % order.length;
    } else if (event.key === "ArrowRight") {
      nextIndex = (cur + 1) % order.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = order.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = order[nextIndex];
    if (!next) return;
    this.bridge.selectTab(next);
    this.modal()
      ?.nativeElement.querySelectorAll<HTMLButtonElement>(".ctab")
      .item(nextIndex)
      ?.focus();
  }

  close(): void {
    blurFocusWithin("#adminModal");
    this.bridge.close();
    afterNextRender(
      () => {
        if (!this.bridge.open()) document.getElementById("gearBtn")?.focus();
      },
      { injector: this.injector }
    );
  }

  onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      this.close();
      return;
    }
    trapModalTabKey(event, this.modal()?.nativeElement ?? null);
  }

  onKick(person: CabinetPerson): void {
    this.bridge.kick(person);
  }

  onBan(person: CabinetPerson): void {
    this.bridge.ban(person);
  }

  onUnban(ban: CabinetBan): void {
    this.bridge.unban(ban.username);
  }

  durationFor(personId: string): number {
    return this.durations()[personId] ?? DEFAULT_TIMEOUT_SECONDS;
  }

  onDurationChange(personId: string, event: Event): void {
    const raw = Number(
      (event.target as HTMLSelectElement | null)?.value ?? DEFAULT_TIMEOUT_SECONDS
    );
    if (!TIMEOUT_PRESETS.some((preset) => preset.seconds === raw)) return;
    this.durations.update((map) => ({ ...map, [personId]: raw }));
  }

  onMute(person: CabinetPerson): void {
    if (!person.username) return;
    this.bridge.mute(person, !person.muted);
  }

  onTimeout(person: CabinetPerson): void {
    if (!person.username) return;
    this.bridge.timeout(person, this.durationFor(person.id));
  }

  onClearTimeout(person: CabinetPerson): void {
    if (!person.username) return;
    this.bridge.clearTimeout(person);
  }

  onRole(person: CabinetPerson, grant: boolean): void {
    if (!person.username || !this.bridge.keeper()) return;
    this.bridge.setRoleAction(person, grant);
  }

  onSignOut(): void {
    this.bridge.requestSignOut();
  }

  onKindChange(kind: "invite" | "guest_pass"): void {
    this.inviteModel.update((m) => ({ ...m, kind }));
    this.mintError.set(null);
    this.mintedToken.set(null);
    this.mintedUrl.set(null);
    this.mapError.set(null);
    if (kind !== "guest_pass") {
      this.allowedRegions.set([]);
      this.regionsLoaded.set(false);
    }
  }

  reloadRegions(): void {
    if (!this.mapRequest()) return;
    this.mapError.set(null);
    this.mintError.set(null);
    this.regionsLoaded.set(false);
    this.mapResource.reload();
  }

  onRegionsChange(event: Event): void {
    const select = event.target as HTMLSelectElement | null;
    if (!select) return;
    this.allowedRegions.set(
      [...select.selectedOptions].map((option) => option.value).filter(Boolean)
    );
  }

  isRegionAllowed(id: string): boolean {
    return this.allowedRegions().includes(id);
  }

  onMintSubmit(event: Event): void {
    event.preventDefault();
    if (this.guestKind() && this.regionsBlocked()) {
      this.mintError.set("Region list is unavailable — retry before minting a guest pass.");
      return;
    }
    void submit(this.inviteForm, {
      action: async () => {
        const model = this.inviteModel();
        this.mintError.set(null);
        this.mintResource.set(undefined);
        const guest = model.kind === "guest_pass";
        this.mintRequest.set({
          url: MANAGE_URL,
          method: "POST",
          timeout: DEFAULT_REQUEST_TIMEOUT_MS,
          body: guest
            ? {
                label: model.label.trim(),
                kind: "guest_pass",
                expiryHours: Number(model.expiryHours),
                maxUses: Number(model.maxUses),
                allowedRegionIds: this.allowedRegions(),
              }
            : {
                label: model.label.trim(),
                expiryDays: Number(model.expiryDays),
                maxUses: Number(model.maxUses),
              },
          withCredentials: true,
        });
        return undefined;
      },
      onInvalid: () => {
        this.inviteForm().markAsTouched();
        this.mintError.set(null);
        const guest = this.inviteModel().kind === "guest_pass";
        const id = this.inviteForm.label().invalid()
          ? "inviteLabel"
          : guest && this.inviteForm.expiryHours().invalid()
            ? "inviteHours"
            : !guest && this.inviteForm.expiryDays().invalid()
              ? "inviteDays"
              : "inviteUses";
        setTimeout(() => document.getElementById(id)?.focus(), 0);
      },
    });
  }

  onResetLink(person: CabinetPerson): void {
    if (!person.username || !this.bridge.keeper()) return;
    this.resetTarget.set(person.username);
    this.resetLink.set(null);
    this.resetError.set(null);
    this.resetRequest.set(undefined);
    this.resetRequest.set({
      url: `/admin/accounts/${encodeURIComponent(person.username)}/reset-token`,
      method: "POST",
      withCredentials: true,
      timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    });
  }

  copyResetLink(): void {
    const url = this.resetLink();
    if (!url) return;
    const absolute =
      url.startsWith("/") && typeof location !== "undefined" ? `${location.origin}${url}` : url;
    this.copyText(
      absolute,
      "Reset link copied — share it privately",
      "Couldn't copy — select the link and copy manually"
    );
  }

  reloadInvites(): void {
    this.listError.set(null);
    this.invitesResource.reload();
  }

  toggleUsage(id: string): void {
    if (this.expandedId() === id) {
      this.expandedId.set(null);
      this.usageRequest.set(undefined);
      this.usageRows.set([]);
      this.usageError.set(null);
      return;
    }
    this.expandedId.set(id);
    this.requestUsage(id);
  }

  retryUsage(): void {
    const id = this.expandedId();
    if (id) this.requestUsage(id);
  }

  private requestUsage(id: string): void {
    this.usageRows.set([]);
    this.usageError.set(null);
    this.usageResource.set(undefined);
    this.usageRequest.set({
      url: `${MANAGE_URL}/${encodeURIComponent(id)}/usage`,
      method: "GET",
      withCredentials: true,
      timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    });
  }

  revoke(invite: InviteRow): void {
    if (this.revokingId()) return;
    this.revokingId.set(invite.id);
    this.revokeResource.set(undefined);
    this.revokeRequest.set({
      url: `${MANAGE_URL}/${encodeURIComponent(invite.id)}/revoke`,
      method: "POST",
      withCredentials: true,
      timeout: DEFAULT_REQUEST_TIMEOUT_MS,
    });
  }

  copyInvite(): void {
    const value = this.mintedShareValue();
    if (!value) return;
    const okMsg =
      this.mintedKind() === "guest_pass"
        ? "Guest link copied — share it privately"
        : "Invitation copied — share it privately";
    this.copyText(value, okMsg, "Couldn't copy — select the code and copy manually");
  }

  private copyText(value: string, okMsg: string, failMsg: string): void {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      this.bridge.toast(failMsg);
      return;
    }
    void clipboard.writeText(value).then(
      () => this.bridge.toast(okMsg),
      () => this.bridge.toast(failMsg)
    );
  }

  mintedShareValue(): string {
    const token = this.mintedToken();
    if (!token) return "";
    if (this.mintedKind() === "guest_pass" && this.mintedUrl()) {
      return `${typeof location !== "undefined" ? location.origin : ""}${this.mintedUrl()}`;
    }
    return token;
  }

  inviteStatus(invite: InviteRow): string {
    if (invite.revokedAt !== null) return "revoked";
    if (invite.expiresAt !== null && Date.now() >= invite.expiresAt * 1000) return "expired";
    if (invite.maxUses !== null && invite.uses >= invite.maxUses) return "used up";
    return "active";
  }

  inviteMeta(invite: InviteRow): string {
    const uses = `${invite.uses}/${invite.maxUses === null ? "unlimited" : invite.maxUses} used`;
    const expires =
      invite.expiresAt === null ? "never expires" : `expires ${this.formatWhen(invite.expiresAt)}`;
    const kind = invite.kind === "guest_pass" ? "guest pass" : "signup invite";
    const regions =
      invite.kind === "guest_pass"
        ? ` · ${
            invite.allowedRegionIds && invite.allowedRegionIds.length > 0
              ? `regions: ${invite.allowedRegionIds.join(", ")}`
              : "whole office"
          }`
        : "";
    return `${kind} · ${this.inviteStatus(invite)} · ${uses} · ${expires}${regions}`;
  }

  canRevoke(invite: InviteRow): boolean {
    return invite.id !== ENV_INVITE_ID && invite.revokedAt === null;
  }

  formatWhen(seconds: number): string {
    return `${new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
}
