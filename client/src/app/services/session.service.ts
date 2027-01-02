import { httpResource } from "@angular/common/http";
import { computed, Service, signal } from "@angular/core";

export interface SessionProfile {
  ok: boolean;
  username: string;
  name: string;
  hue: string;
  isAdmin: boolean;
  isGuest?: boolean;
  email?: string | null;
  emailVerified?: boolean;
  pendingEmail?: string | null;
}

/** Bound the first-load `/me` check so a stalled request cannot strand `#bootLoading`. */
export const SESSION_RESTORE_TIMEOUT_MS = 8000;

/**
 * Session restore read model: `httpResource` derives the
 * profile signal from the session cookie via `GET /me`, with loading/error/
 * 401 states exposed directly. UI consumers never subscribe to observables.
 */
@Service()
export class SessionService {
  private readonly url = signal<string | undefined>(undefined);
  readonly profile = httpResource<SessionProfile>(() => {
    const url = this.url();
    return url ? { url, timeout: SESSION_RESTORE_TIMEOUT_MS } : undefined;
  });
  readonly active = signal(false);

  /** Trigger/refresh the cookie-backed `/me` request. */
  restore(): void {
    this.url.set("/me");
    this.active.set(true);
  }

  /** Forget the local restore state after sign-out; the resource is skipped. */
  clear(): void {
    this.url.set(undefined);
    this.active.set(false);
  }

  /** True when the last restore has a usable signed-in profile. */
  readonly isAuthenticated = computed(() => {
    const profile = this.profile.hasValue() ? this.profile.value() : null;
    return !!profile?.ok;
  });

  /**
   * First-load gate: true once `/me` reached a definitive HTTP result
   * (resolved profile, 401/no cookie, or a failed check — see `unavailable`).
   * Remains false while the request is in flight (or before `restore`).
   */
  readonly settled = computed(() => {
    if (!this.active()) return false;
    const status = this.profile.status();
    return status === "resolved" || status === "error" || status === "local";
  });

  /**
   * A settled `/me` check that failed transiently (timeout, offline/transport
   * error, 5xx/other non-401 error). This is distinct from an unauthenticated
   * 401 and must route to a recoverable fallback rather than showing login.
   */
  readonly unavailable = computed(() => {
    if (!this.active() || this.profile.status() !== "error") return false;
    return this.profile.statusCode() !== 401;
  });

  /**
   * Safe, bounded diagnostic for an unavailable `/me` restore. Null when the
   * check did not fail transiently; never includes profile/cookie/body data.
   */
  readonly failureSummary = computed<{ status: number; error: string } | null>(() => {
    if (!this.unavailable()) return null;
    const status = this.profile.statusCode() ?? 0;
    const err = this.profile.error();
    let error = "Error";
    if (err instanceof Error && err.name) error = err.name;
    else if (err && typeof err === "object" && "name" in err) {
      const name = (err as { name?: unknown }).name;
      if (typeof name === "string" && name) error = name;
    }
    return { status, error };
  });
}
