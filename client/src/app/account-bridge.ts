import { InjectionToken, signal } from "@angular/core";

export interface AccountProfile {
  name: string;
  hue: string;
  isAdmin: boolean;
  email?: string | null;
  emailVerified?: boolean;
  pendingEmail?: string | null;
}

export interface AccountBridgeHandlers {
  rename(profile: AccountProfile): void;
  emailPending?(pendingEmail: string): void;
  signOut(): void;
  toast(message: string, hue?: string): void;
}

/**
 * Bridge between the Angular account/session settings modal and the runtime
 * office HUD. The modal is owned by Angular; the bridge lets the account gear
 * open it and lets Angular fan out rename/sign-out/toast side effects to the
 * scene/runtime controller.
 */
export class AccountBridge {
  readonly open = signal(false);
  readonly profile = signal<AccountProfile | null>(null);
  private handlers: AccountBridgeHandlers | null = null;

  register(handlers: AccountBridgeHandlers): void {
    this.handlers = handlers;
  }

  show(profile: AccountProfile): void {
    this.profile.set(profile);
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
  }

  rename(profile: AccountProfile): void {
    this.profile.set({ ...this.profile(), ...profile });
    this.handlers?.rename(profile);
  }

  setPendingEmail(pendingEmail: string): void {
    const current = this.profile();
    if (current) this.profile.set({ ...current, pendingEmail });
    this.handlers?.emailPending?.(pendingEmail);
  }

  requestSignOut(): void {
    this.close();
    this.handlers?.signOut();
  }

  toast(message: string, hue?: string): void {
    this.handlers?.toast(message, hue);
  }

  /** Drop modal UI state on sign-out; handlers stay registered for the next session. */
  resetSession(): void {
    this.open.set(false);
    this.profile.set(null);
  }
}

export const accountBridge = new AccountBridge();

export const ACCOUNT_BRIDGE = new InjectionToken<AccountBridge>("VOFFICE_ACCOUNT_BRIDGE", {
  providedIn: "root",
  factory: () => accountBridge,
});
