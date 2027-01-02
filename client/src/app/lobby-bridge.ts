import { InjectionToken, signal } from "@angular/core";

export interface AuthProfile {
  name: string;
  hue: string;
  isAdmin: boolean;
  /** Durable account handle (for @mention recognition/notifications). */
  username?: string;
  /** Lowest-rank guest issued by a scoped guest pass. */
  isGuest?: boolean;
  email?: string | null;
  emailVerified?: boolean;
  pendingEmail?: string | null;
}

/**
 * Bridge between the Angular lobby screen and the imperative boot/runtime.
 * The bridge owns lobby visibility and reset/verification-link hand-off as signals so
 * Angular template bindings stay in sync with sign-out and session restore.
 */
export class LobbyBridge {
  readonly visible = signal(true);
  /** True when `/reset?token=…` started a password-reset flow before URL cleanup. */
  readonly resetRequested = signal(false);
  /** True when `/verify-email?token=…` started a verification flow before URL cleanup. */
  readonly verifyRequested = signal(false);
  private handler: ((profile: AuthProfile) => void) | null = null;
  private pending: AuthProfile | null = null;
  private restoreHandler: ((profile: AuthProfile) => void) | null = null;
  private pendingRestore: AuthProfile | null = null;

  hide(): void {
    this.visible.set(false);
  }

  show(): void {
    this.visible.set(true);
  }

  register(handler: (profile: AuthProfile) => void): void {
    this.handler = handler;
    if (this.pending) {
      const profile = this.pending;
      this.pending = null;
      handler(profile);
    }
  }

  complete(profile: AuthProfile): void {
    this.visible.set(false);
    if (this.handler) {
      this.handler(profile);
    } else {
      this.pending = profile;
    }
  }

  /** Register the cookie-backed session restore path (`GET /me`). */
  registerRestore(handler: (profile: AuthProfile) => void): void {
    this.restoreHandler = handler;
    if (this.pendingRestore) {
      const profile = this.pendingRestore;
      this.pendingRestore = null;
      handler(profile);
    }
  }

  setResetRequest(pending: boolean): void {
    this.resetRequested.set(pending);
  }

  setVerifyRequest(pending: boolean): void {
    this.verifyRequested.set(pending);
  }

  /** Restore an existing session without waiting for a lobby submission. */
  restore(profile: AuthProfile): void {
    this.visible.set(false);
    if (this.restoreHandler) {
      this.restoreHandler(profile);
    } else {
      this.pendingRestore = profile;
    }
  }
}

export const lobbyBridge = new LobbyBridge();

export const LOBBY_BRIDGE = new InjectionToken<LobbyBridge>("VOFFICE_LOBBY_BRIDGE", {
  providedIn: "root",
  factory: () => lobbyBridge,
});
