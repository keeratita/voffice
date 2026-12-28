import { type HttpResourceRequest, httpResource } from "@angular/common/http";
import { afterNextRender, Component, computed, effect, inject, signal } from "@angular/core";
import { FormField, form, maxLength, minLength, required, submit } from "@angular/forms/signals";
import { LOBBY_BRIDGE } from "../lobby-bridge";
import { APP_VERSION } from "../version";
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
  if (!model.username.trim()) return "Enter your username.";
  if (model.username.length > 15) return "Username must be 15 characters or fewer.";
  if (!model.password) return "Enter your password.";
  if (model.password.length > 128) return "Password must be 128 characters or fewer.";
  return "Check your username and password — then try again.";
}

function signupValidationMessage(model: SignupModel): string {
  if (!model.invite.trim()) return "Enter your invitation code.";
  if (!model.username.trim()) return "Choose a username.";
  if (model.username.length > 15) return "Username must be 15 characters or fewer.";
  if (!model.password) return "Choose a password.";
  if (model.password.length > 128) return "Password must be 128 characters or fewer.";
  if (!model.displayName.trim()) return "Choose a display name.";
  if (model.displayName.length > 15) return "Display name must be 15 characters or fewer.";
  return "Check these details — then try again.";
}

function resetValidationMessage(model: ResetModel): string {
  if (!model.password) return "Choose a new password.";
  if (model.password.length < 8) return "Password must be at least 8 characters.";
  if (model.password.length > 128) return "Password must be 128 characters or fewer.";
  if (!model.confirm) return "Re-enter the new password.";
  if (model.password !== model.confirm) return "Those passwords don't match — try again.";
  return "Check the new password — then try again.";
}

function resetErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "reset_token_invalid") {
    return "This reset link is invalid or has expired — ask a keeper for a new one.";
  }
  if (body?.error === "bad_password") {
    return body.message ?? "Password must be 8–128 characters.";
  }
  if (body?.error === "too_many_attempts") {
    return "Too many attempts — wait a moment and try again.";
  }
  return body?.message ?? "Couldn't reset the password — try again.";
}

function forgotErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "forgot_password_disabled") {
    return "Self-service reset isn't enabled — ask a keeper for a reset link.";
  }
  if (body?.error === "too_many_attempts") {
    return "Too many attempts — wait a moment and try again.";
  }
  return body?.message ?? "Couldn't request a password reset — try again.";
}

function forgotValidationMessage(model: ForgotModel): string {
  if (!model.username.trim()) return "Enter your username.";
  if (model.username.length > 15) return "Username must be 15 characters or fewer.";
  return "Check your username — then try again.";
}

function authErrorMessage(kind: "login" | "signup", error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (kind === "login") {
    if (body?.error === "bad_credentials") {
      return "That username and password don't match — try again.";
    }
    if (body?.error === "banned") return "This account is banned here — ask the keeper.";
    if (body?.error === "too_many_attempts") {
      return "Too many sign-in attempts — wait a moment and try again.";
    }
    return body?.message ?? "Sign-in failed — try again.";
  }
  if (body?.error === "invite_invalid") {
    return "That invitation code doesn't open this office — check it and try again.";
  }
  if (body?.error === "username_taken") return "That username is taken — try another.";
  return body?.message ?? "Couldn't create the account — try again.";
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
  readonly resetToken = signal<string | null>(null);
  readonly resetNotice = signal<string | null>(null);
  readonly forgotNotice = signal<string | null>(null);

  readonly forgotModel = signal<ForgotModel>({ username: "" });
  readonly forgotForm = form(this.forgotModel, (s) => {
    required(s.username, { message: "Enter your username" });
    maxLength(s.username, 15, { message: "Username must be 15 characters or fewer" });
  });
  readonly forgotRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly forgotResource = httpResource<AuthResponse>(() => this.forgotRequest());
  readonly forgotError = signal<string | null>(null);
  readonly forgotFormError = signal(false);

  readonly loginModel = signal<LoginModel>({ username: "", password: "" });
  readonly loginForm = form(this.loginModel, (s) => {
    required(s.username, { message: "Enter your username" });
    maxLength(s.username, 15, { message: "Username must be 15 characters or fewer" });
    required(s.password, { message: "Enter your password" });
    maxLength(s.password, 128, { message: "Password must be 128 characters or fewer" });
  });
  readonly signupModel = signal<SignupModel>({
    invite: "",
    username: "",
    password: "",
    displayName: "",
  });
  readonly signupForm = form(this.signupModel, (s) => {
    required(s.invite, { message: "Enter your invitation code" });
    required(s.username, { message: "Choose a username" });
    maxLength(s.username, 15, { message: "Username must be 15 characters or fewer" });
    required(s.password, { message: "Choose a password" });
    maxLength(s.password, 128, { message: "Password must be 128 characters or fewer" });
    required(s.displayName, { message: "Choose a display name" });
    maxLength(s.displayName, 15, { message: "Display name must be 15 characters or fewer" });
  });

  readonly loginRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly resetModel = signal<ResetModel>({ password: "", confirm: "" });
  readonly resetForm = form(this.resetModel, (s) => {
    required(s.password, { message: "Choose a new password" });
    minLength(s.password, 8, { message: "Password must be at least 8 characters." });
    maxLength(s.password, 128, { message: "Password must be 128 characters or fewer" });
    required(s.confirm, { message: "Re-enter the new password" });
    maxLength(s.confirm, 128, { message: "Password must be 128 characters or fewer" });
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
        this.showError("login", "Sign-in failed — try again.");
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
        this.showError("signup", "Couldn't create the account — try again.");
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
          this.resetNotice.set("Password updated — sign in with your new password.");
          if (hadToken) {
            clearResetLinkPath();
            this.bridge.setResetRequest(false);
          }
          this.mode.set("login");
          this.focusById("loginUser");
          return;
        }
        this.resetError.set("Couldn't reset the password — try again.");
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
          this.forgotNotice.set(
            body.message ?? "If that account exists, a reset link is on its way."
          );
        } else {
          this.forgotError.set("Couldn't request a password reset — try again.");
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
          this.resetError.set(
            "This reset link is invalid or has expired — ask a keeper for a new one."
          );
          this.resetFormError.set(true);
          return undefined;
        }
        if (model.password !== model.confirm) {
          this.resetError.set("Those passwords don't match — try again.");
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
