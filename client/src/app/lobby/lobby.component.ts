import { type HttpResourceRequest, httpResource } from "@angular/common/http";
import { afterNextRender, Component, computed, effect, inject, signal } from "@angular/core";
import { FormField, form, maxLength, minLength, required, submit } from "@angular/forms/signals";
import { LOBBY_BRIDGE } from "../lobby-bridge";
import { APP_VERSION } from "../version";
import { LOBBY_ERRORS, LOBBY_STATUS, LOBBY_VALIDATION } from "./lobby-messages";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  httpErrorBody,
  isHttpErrorLike,
  isNetworkHttpError,
  NETWORK_ERROR_COPY,
  observeHttpRequest,
} from "../http-resource";
import {
  clearResetLinkPath,
  clearStoredResetToken,
  isPlausibleResetToken,
  readStoredResetToken,
  resetTokenFromLocation,
  storeResetToken,
} from "../reset-link";

export interface AuthResponse {
  ok?: boolean;
  name?: string;
  hue?: string;
  isAdmin?: boolean;
  isGuest?: boolean;
  username?: string;
  error?: string;
  message?: string;
}

interface LoginModel {
  username: string;
  password: string;
}

interface SignupModel {
  invite: string;
  username: string;
  password: string;
  displayName: string;
}

interface ResetModel {
  password: string;
  confirm: string;
}

interface ForgotModel {
  username: string;
}

export const AUTH_REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS;

interface Mote {
  left: string;
  dx: string;
  duration: string;
  delay: string;
  size: string;
}

function loginValidationMessage(model: LoginModel): string {
  if (!model.username.trim()) return LOBBY_VALIDATION.enterUsernamePeriod;
  if (model.username.length > 15) return LOBBY_VALIDATION.usernameMaxPeriod;
  if (!model.password) return LOBBY_VALIDATION.enterPasswordPeriod;
  if (model.password.length > 128) return LOBBY_VALIDATION.passwordMaxPeriod;
  return LOBBY_VALIDATION.checkLogin;
}

function signupValidationMessage(model: SignupModel): string {
  if (!model.invite.trim()) return LOBBY_VALIDATION.enterInvitePeriod;
  if (!model.username.trim()) return LOBBY_VALIDATION.chooseUsernamePeriod;
  if (model.username.length > 15) return LOBBY_VALIDATION.usernameMaxPeriod;
  if (!model.password) return LOBBY_VALIDATION.choosePasswordPeriod;
  if (model.password.length > 128) return LOBBY_VALIDATION.passwordMaxPeriod;
  if (!model.displayName.trim()) return LOBBY_VALIDATION.chooseDisplayNamePeriod;
  if (model.displayName.length > 15) return LOBBY_VALIDATION.displayNameMaxPeriod;
  return LOBBY_VALIDATION.checkSignup;
}

function resetValidationMessage(model: ResetModel): string {
  if (!model.password) return LOBBY_VALIDATION.chooseNewPasswordPeriod;
  if (model.password.length < 8) return LOBBY_VALIDATION.passwordMin;
  if (model.password.length > 128) return LOBBY_VALIDATION.passwordMaxPeriod;
  if (!model.confirm) return LOBBY_VALIDATION.reenterNewPasswordPeriod;
  if (model.password !== model.confirm) return LOBBY_VALIDATION.passwordsMismatch;
  return LOBBY_VALIDATION.checkReset;
}

function resetErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "reset_token_invalid") {
    return LOBBY_ERRORS.resetTokenInvalid;
  }
  if (body?.error === "bad_password") {
    return body.message ?? LOBBY_ERRORS.badPasswordRange;
  }
  if (body?.error === "too_many_attempts") {
    return LOBBY_ERRORS.tooManyAttempts;
  }
  return body?.message ?? LOBBY_ERRORS.resetFailed;
}

function forgotErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "forgot_password_disabled") {
    return LOBBY_ERRORS.forgotDisabled;
  }
  if (body?.error === "too_many_attempts") {
    return LOBBY_ERRORS.tooManyAttempts;
  }
  return body?.message ?? LOBBY_ERRORS.forgotFailed;
}

function forgotValidationMessage(model: ForgotModel): string {
  if (!model.username.trim()) return LOBBY_VALIDATION.enterUsernamePeriod;
  if (model.username.length > 15) return LOBBY_VALIDATION.usernameMaxPeriod;
  return LOBBY_VALIDATION.checkForgot;
}

function authErrorMessage(kind: "login" | "signup", error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (kind === "login") {
    if (body?.error === "bad_credentials") {
      return LOBBY_ERRORS.badCredentials;
    }
    if (body?.error === "banned") return LOBBY_ERRORS.banned;
    if (body?.error === "too_many_attempts") {
      return LOBBY_ERRORS.tooManySignIns;
    }
    return body?.message ?? LOBBY_ERRORS.loginFailed;
  }
  if (body?.error === "invite_invalid") {
    return LOBBY_ERRORS.inviteInvalid;
  }
  if (body?.error === "username_taken") return LOBBY_ERRORS.usernameTaken;
  return body?.message ?? LOBBY_ERRORS.signupFailed;
}

/**
 * Angular standalone lobby/auth screen: native
 * Signal Forms for login + invitation signup, and `httpResource` POSTs for the
 * reactive auth reads/mutations. IDs/classes/copy match the frozen E2E and
 * legacy smoke contracts until the office HUD components replace them.
 */
@Component({
  selector: "app-lobby",
  imports: [FormField],
  templateUrl: "./lobby.component.html",
})
export class LobbyComponent {
  readonly bridge = inject(LOBBY_BRIDGE);
  readonly appVersion = APP_VERSION;
  readonly visible = this.bridge.visible;
  readonly mode = signal<"login" | "signup" | "reset" | "forgot">("login");
  readonly showLoginPassword = signal(false);
  readonly showSignupPassword = signal(false);
  readonly showResetPass = signal(false);
  readonly showResetConfirm = signal(false);
  readonly resetToken = signal<string | null>(null);
  readonly resetNotice = signal<string | null>(null);
  readonly forgotNotice = signal<string | null>(null);

  readonly forgotModel = signal<ForgotModel>({ username: "" });
  readonly forgotForm = form(this.forgotModel, (s) => {
    required(s.username, { message: LOBBY_VALIDATION.enterUsername });
    maxLength(s.username, 15, { message: LOBBY_VALIDATION.usernameMax });
  });
  readonly forgotRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly forgotResource = httpResource<AuthResponse>(() => this.forgotRequest());
  readonly forgotError = signal<string | null>(null);
  readonly forgotFormError = signal(false);

  readonly loginModel = signal<LoginModel>({ username: "", password: "" });
  readonly loginForm = form(this.loginModel, (s) => {
    required(s.username, { message: LOBBY_VALIDATION.enterUsername });
    maxLength(s.username, 15, { message: LOBBY_VALIDATION.usernameMax });
    required(s.password, { message: LOBBY_VALIDATION.enterPassword });
    maxLength(s.password, 128, { message: LOBBY_VALIDATION.passwordMax });
  });
  readonly signupModel = signal<SignupModel>({
    invite: "",
    username: "",
    password: "",
    displayName: "",
  });
  readonly signupForm = form(this.signupModel, (s) => {
    required(s.invite, { message: LOBBY_VALIDATION.enterInvite });
    required(s.username, { message: LOBBY_VALIDATION.chooseUsername });
    maxLength(s.username, 15, { message: LOBBY_VALIDATION.usernameMax });
    required(s.password, { message: LOBBY_VALIDATION.choosePassword });
    maxLength(s.password, 128, { message: LOBBY_VALIDATION.passwordMax });
    required(s.displayName, { message: LOBBY_VALIDATION.chooseDisplayName });
    maxLength(s.displayName, 15, { message: LOBBY_VALIDATION.displayNameMax });
  });

  readonly loginRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly resetModel = signal<ResetModel>({ password: "", confirm: "" });
  readonly resetForm = form(this.resetModel, (s) => {
    required(s.password, { message: LOBBY_VALIDATION.chooseNewPassword });
    minLength(s.password, 8, { message: LOBBY_VALIDATION.passwordMin });
    maxLength(s.password, 128, { message: LOBBY_VALIDATION.passwordMax });
    required(s.confirm, { message: LOBBY_VALIDATION.reenterNewPassword });
    maxLength(s.confirm, 128, { message: LOBBY_VALIDATION.passwordMax });
  });

  readonly signupRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly resetRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly loginResource = httpResource<AuthResponse>(() => this.loginRequest());
  readonly signupResource = httpResource<AuthResponse>(() => this.signupRequest());
  readonly resetResource = httpResource<AuthResponse>(() => this.resetRequest());

  readonly loginError = signal<string | null>(null);
  readonly signupError = signal<string | null>(null);
  readonly resetError = signal<string | null>(null);
  readonly loginFormError = signal(false);
  readonly signupFormError = signal(false);
  readonly resetFormError = signal(false);
  readonly busy = computed(
    () =>
      this.loginResource.isLoading() ||
      this.signupResource.isLoading() ||
      this.resetResource.isLoading() ||
      this.forgotResource.isLoading() ||
      this.loginRequest() !== undefined ||
      this.signupRequest() !== undefined ||
      this.resetRequest() !== undefined ||
      this.forgotRequest() !== undefined
  );

  readonly motes: Mote[] = Array.from({ length: 14 }, (_, i) => {
    const seed = (i * 9301 + 49297) % 233280;
    const frac = (offset: number) => ((seed + offset * 7919) % 1000) / 1000;
    const size = 3 + Math.round(frac(4) * 4);
    return {
      left: `${4 + frac(1) * 92}%`,
      dx: `${Math.round(frac(2) * 160 - 80)}px`,
      duration: `${(8 + frac(3) * 8).toFixed(2)}s`,
      delay: `${(frac(5) * 9).toFixed(2)}s`,
      size: `${size}px`,
    };
  });

  private wasVisible = true;

  constructor() {
    const locationToken = resetTokenFromLocation();
    const token = locationToken ?? readStoredResetToken();
    if (token) {
      this.resetToken.set(token);
      this.mode.set("reset");
      this.bridge.setResetRequest(true);
      // Strip the bearer token from the address bar/history immediately, but
      // keep it in tab-scoped storage so reload/boot recovery can resume.
      if (locationToken) storeResetToken(token);
      clearResetLinkPath();
    }
    afterNextRender(() => {
      if (!this.visible()) return;
      const target =
        this.mode() === "reset"
          ? "resetPass"
          : this.mode() === "forgot"
            ? "forgotUser"
            : "loginUser";
      document.getElementById(target)?.focus();
    });

    // Keep imperative focus/reveal behavior when sign-out restores the lobby;
    // when hiding after login/restore, blur and clear forms before @if tears
    // them down so password managers dismiss any open inline autofill popup.
    effect(() => {
      const visible = this.visible();
      if (visible && !this.wasVisible) {
        const target =
          this.mode() === "reset"
            ? "resetPass"
            : this.mode() === "forgot"
              ? "forgotUser"
              : "loginUser";
        this.focusById(target);
      } else if (!visible && this.wasVisible) {
        this.blurLobbyFocus();
        this.clearAuthForms();
      }
      this.wasVisible = visible;
    });

    observeHttpRequest(this.loginRequest, this.loginResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok && body.name && body.hue) {
          this.loginError.set(null);
          this.loginFormError.set(false);
          this.blurLobbyFocus();
          this.bridge.complete({
            name: body.name,
            hue: body.hue,
            isAdmin: !!body.isAdmin,
            username: body.username,
            ...(body.isGuest !== undefined ? { isGuest: body.isGuest } : {}),
          });
          return;
        }
        this.showError("login", LOBBY_ERRORS.loginFailed);
      },
      onError: (error) => {
        this.showError("login", authErrorMessage("login", error));
      },
    });

    observeHttpRequest(this.signupRequest, this.signupResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok && body.name && body.hue) {
          this.signupError.set(null);
          this.signupFormError.set(false);
          this.blurLobbyFocus();
          this.bridge.complete({
            name: body.name,
            hue: body.hue,
            isAdmin: !!body.isAdmin,
            username: body.username,
            ...(body.isGuest !== undefined ? { isGuest: body.isGuest } : {}),
          });
          return;
        }
        this.showError("signup", LOBBY_ERRORS.signupFailed);
      },
      onError: (error) => {
        this.showError("signup", authErrorMessage("signup", error));
      },
    });

    observeHttpRequest(this.resetRequest, this.resetResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok) {
          const hadToken = !!this.resetToken();
          this.resetToken.set(null);
          clearStoredResetToken();
          this.resetError.set(null);
          this.resetFormError.set(false);
          this.resetModel.set({ password: "", confirm: "" });
          this.resetForm().reset();
          this.resetNotice.set(LOBBY_STATUS.passwordUpdated);
          if (hadToken) {
            clearResetLinkPath();
            this.bridge.setResetRequest(false);
          }
          this.mode.set("login");
          this.focusById("loginUser");
          return;
        }
        this.resetError.set(LOBBY_ERRORS.resetFailed);
        this.resetFormError.set(true);
      },
      onError: (error) => {
        if (httpErrorBody<AuthResponse>(error)?.error === "reset_token_invalid") {
          clearStoredResetToken();
        }
        this.resetError.set(resetErrorMessage(error));
        this.resetFormError.set(true);
      },
    });

    observeHttpRequest(this.forgotRequest, this.forgotResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok) {
          this.forgotError.set(null);
          this.forgotFormError.set(false);
          this.forgotNotice.set(body.message ?? LOBBY_STATUS.forgotSent);
        } else {
          this.forgotError.set(LOBBY_ERRORS.forgotFailed);
          this.forgotFormError.set(true);
        }
      },
      onError: (error) => {
        this.forgotError.set(forgotErrorMessage(error));
        this.forgotFormError.set(true);
      },
    });
  }

  private focusById(id: string): void {
    setTimeout(() => document.getElementById(id)?.focus(), 0);
  }

  togglePasswordVisibility(field: "loginPass" | "signupPass" | "resetPass" | "resetConfirm"): void {
    const target =
      field === "loginPass"
        ? this.showLoginPassword
        : field === "signupPass"
          ? this.showSignupPassword
          : field === "resetPass"
            ? this.showResetPass
            : this.showResetConfirm;
    target.update((shown) => !shown);
  }

  private clearFeedback(): void {
    this.loginError.set(null);
    this.signupError.set(null);
    this.resetError.set(null);
    this.forgotError.set(null);
    this.loginFormError.set(false);
    this.signupFormError.set(false);
    this.resetFormError.set(false);
    this.forgotFormError.set(false);
    this.resetNotice.set(null);
  }

  private cancelPendingRequests(): void {
    this.loginRequest.set(undefined);
    this.signupRequest.set(undefined);
    this.resetRequest.set(undefined);
    this.forgotRequest.set(undefined);
    this.loginResource.set(undefined);
    this.signupResource.set(undefined);
    this.resetResource.set(undefined);
    this.forgotResource.set(undefined);
  }

  showLogin(): void {
    this.mode.set("login");
    this.showLoginPassword.set(false);
    this.showSignupPassword.set(false);
    this.showResetPass.set(false);
    this.showResetConfirm.set(false);
    clearStoredResetToken();
    this.resetToken.set(null);
    this.bridge.setResetRequest(false);
    this.cancelPendingRequests();
    this.clearFeedback();
    this.forgotNotice.set(null);
    this.focusById("loginUser");
  }

  showForgot(): void {
    this.mode.set("forgot");
    clearStoredResetToken();
    this.cancelPendingRequests();
    this.clearFeedback();
    this.forgotNotice.set(null);
    this.forgotModel.set({ username: this.loginModel().username.trim() });
    this.focusById("forgotUser");
  }

  showSignup(): void {
    this.mode.set("signup");
    this.showLoginPassword.set(false);
    this.showSignupPassword.set(false);
    this.showResetPass.set(false);
    this.showResetConfirm.set(false);
    clearStoredResetToken();
    this.cancelPendingRequests();
    this.clearFeedback();
    this.forgotNotice.set(null);
    this.bridge.setResetRequest(false);
    this.focusById("signupInvite");
  }

  onLoginSubmit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    void submit(this.loginForm, {
      action: async () => {
        const model = this.loginModel();
        this.loginError.set(null);
        this.loginFormError.set(false);
        this.loginRequest.set({
          url: "/login",
          method: "POST",
          body: { username: model.username.trim(), password: model.password },
          withCredentials: true,
          timeout: AUTH_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.loginForm().markAsTouched();
        this.loginFormError.set(true);
        const model = this.loginModel();
        this.loginError.set(loginValidationMessage(model));
        const id = !model.username.trim() ? "loginUser" : !model.password ? "loginPass" : null;
        if (id) this.focusById(id);
      },
    });
  }

  onSignupSubmit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    void submit(this.signupForm, {
      action: async () => {
        const model = this.signupModel();
        this.signupError.set(null);
        this.signupFormError.set(false);
        this.signupRequest.set({
          url: "/signup",
          method: "POST",
          body: {
            invite: model.invite.trim(),
            username: model.username.trim(),
            password: model.password,
            displayName: model.displayName.trim(),
          },
          withCredentials: true,
          timeout: AUTH_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.signupForm().markAsTouched();
        this.signupFormError.set(true);
        const model = this.signupModel();
        this.signupError.set(signupValidationMessage(model));
        const id = !model.invite.trim()
          ? "signupInvite"
          : !model.username.trim()
            ? "signupUser"
            : !model.password
              ? "signupPass"
              : !model.displayName.trim()
                ? "signupName"
                : null;
        if (id) this.focusById(id);
      },
    });
  }

  onResetSubmit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    void submit(this.resetForm, {
      action: async () => {
        const token = this.resetToken();
        const model = this.resetModel();
        this.resetError.set(null);
        this.resetFormError.set(false);
        if (!isPlausibleResetToken(token)) {
          this.resetError.set(LOBBY_ERRORS.resetTokenInvalid);
          this.resetFormError.set(true);
          return undefined;
        }
        if (model.password !== model.confirm) {
          this.resetError.set(LOBBY_VALIDATION.passwordsMismatch);
          this.resetFormError.set(true);
          return undefined;
        }
        this.resetRequest.set({
          url: "/reset-password",
          method: "POST",
          body: { token, newPassword: model.password },
          timeout: AUTH_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.resetForm().markAsTouched();
        this.resetFormError.set(true);
        const model = this.resetModel();
        this.resetError.set(resetValidationMessage(model));
        const id = !model.password
          ? "resetPass"
          : model.password.length < 8 || model.password.length > 128
            ? "resetPass"
            : !model.confirm
              ? "resetConfirm"
              : model.password !== model.confirm
                ? "resetConfirm"
                : null;
        if (id) this.focusById(id);
      },
    });
  }

  onForgotSubmit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    void submit(this.forgotForm, {
      action: async () => {
        const model = this.forgotModel();
        this.forgotError.set(null);
        this.forgotFormError.set(false);
        this.forgotNotice.set(null);
        this.forgotRequest.set({
          url: "/forgot-password",
          method: "POST",
          body: { username: model.username.trim().toLowerCase() },
          timeout: AUTH_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.forgotForm().markAsTouched();
        this.forgotFormError.set(true);
        this.forgotError.set(forgotValidationMessage(this.forgotModel()));
        setTimeout(() => document.getElementById("forgotUser")?.focus(), 0);
      },
    });
  }

  private blurLobbyFocus(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest("#lobby")) {
      active.blur();
    }
  }

  private clearAuthForms(): void {
    this.cancelPendingRequests();
    this.loginModel.set({ username: "", password: "" });
    this.loginForm().reset();
    this.signupModel.set({ invite: "", username: "", password: "", displayName: "" });
    this.signupForm().reset();
    this.resetModel.set({ password: "", confirm: "" });
    this.resetForm().reset();
    this.forgotModel.set({ username: "" });
    this.forgotForm().reset();
    this.loginError.set(null);
    this.signupError.set(null);
    this.resetError.set(null);
    this.forgotError.set(null);
    this.forgotNotice.set(null);
    this.resetNotice.set(null);
    this.loginFormError.set(false);
    this.signupFormError.set(false);
    this.resetFormError.set(false);
    this.forgotFormError.set(false);
  }

  private showError(kind: "login" | "signup", message: string): void {
    if (kind === "login") {
      this.loginError.set(message);
      this.loginFormError.set(true);
    } else {
      this.signupError.set(message);
      this.signupFormError.set(true);
    }
  }
}
