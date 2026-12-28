import { computed, InjectionToken, signal } from "@angular/core";

export type CabinetTab = "people" | "banned" | "invites";

export interface CabinetPerson {
  id: string;
  name: string;
  hue: string;
  /** Durable handle (target for role/mute/timeout moderation actions). */
  username?: string;
  muted?: boolean;
  timedOut?: boolean;
  isModerator?: boolean;
}

export interface CabinetBan {
  username: string;
  name: string;
  hue: string;
  bannedAt: number;
}

export interface CabinetHandlers {
  /** Snapshot presence/bans and request fresh server bans on cabinet open. */
  open(): void;
  /** A tab was selected (bans tab requests a fresh snapshot from the server). */
  selectTab(tab: CabinetTab): void;
  kick(person: CabinetPerson): void;
  ban(person: CabinetPerson): void;
  unban(username: string): void;
  /** Moderation depth actions (optional for legacy test stubs). */
  mute?(person: CabinetPerson, muted: boolean): void;
  timeout?(person: CabinetPerson, durationS: number): void;
  clearTimeout?(person: CabinetPerson): void;
  /** Keeper-only co-moderator role grant/revoke. */
  setRole?(person: CabinetPerson, grant: boolean): void;
  signOut(): void;
  toast(message: string, hue?: string): void;
}

/**
 * Bridge between the Angular Filing Cabinet and the runtime controller.
 * Angular owns the modal, tabs, people/banned panes, server-driven invite
 * management (httpResource + Signal Forms) and focus trap; the controller supplies
 * live presence/ban snapshots and routes moderation wire actions.
 */
export class CabinetBridge {
  readonly open = signal(false);
  readonly activeTab = signal<CabinetTab>("people");
  readonly people = signal<CabinetPerson[]>([]);
  readonly bans = signal<CabinetBan[]>([]);
  /** Staff role gates (defaults preserve standalone keeper tests). */
  readonly keeper = signal(true);
  readonly moderator = signal(false);
  readonly canModerate = computed(() => this.keeper() || this.moderator());

  private handlers: Partial<CabinetHandlers> = {};
  private peopleJson = "";
  private bansJson = "";

  register(handlers: Partial<CabinetHandlers>): void {
    this.handlers = handlers;
  }

  show(): void {
    this.activeTab.set("people");
    this.open.set(true);
    this.handlers.open?.();
  }

  close(): void {
    this.open.set(false);
  }

  selectTab(tab: CabinetTab): void {
    this.activeTab.set(tab);
    this.handlers.selectTab?.(tab);
  }

  /** Reflect the signed-in account's moderation authority. */
  setRole(isKeeper: boolean, isModerator: boolean): void {
    this.keeper.set(isKeeper);
    this.moderator.set(!isKeeper && isModerator);
  }

  setPeople(people: CabinetPerson[]): void {
    const json = JSON.stringify(people);
    if (json === this.peopleJson) return;
    this.peopleJson = json;
    this.people.set(people);
  }

  setBans(bans: CabinetBan[]): void {
    const json = JSON.stringify(bans);
    if (json === this.bansJson) return;
    this.bansJson = json;
    this.bans.set(bans);
  }

  kick(person: CabinetPerson): void {
    this.handlers.kick?.(person);
  }

  ban(person: CabinetPerson): void {
    this.handlers.ban?.(person);
  }

  unban(username: string): void {
    this.handlers.unban?.(username);
  }

  mute(person: CabinetPerson, muted: boolean): void {
    this.handlers.mute?.(person, muted);
  }

  timeout(person: CabinetPerson, durationS: number): void {
    this.handlers.timeout?.(person, durationS);
  }

  clearTimeout(person: CabinetPerson): void {
    this.handlers.clearTimeout?.(person);
  }

  setRoleAction(person: CabinetPerson, grant: boolean): void {
    this.handlers.setRole?.(person, grant);
  }

  requestSignOut(): void {
    this.close();
    this.handlers.signOut?.();
  }

  toast(message: string, hue?: string): void {
    this.handlers.toast?.(message, hue);
  }

  /** Drop cabinet UI state on sign-out / before sign-in. */
  resetSession(): void {
    this.open.set(false);
    this.activeTab.set("people");
    this.peopleJson = "";
    this.bansJson = "";
    this.people.set([]);
    this.bans.set([]);
    this.keeper.set(true);
    this.moderator.set(false);
  }
}

export const cabinetBridge = new CabinetBridge();

export const CABINET_BRIDGE = new InjectionToken<CabinetBridge>("VOFFICE_CABINET_BRIDGE", {
  providedIn: "root",
  factory: () => cabinetBridge,
});
