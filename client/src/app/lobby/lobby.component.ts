import { type HttpResourceRequest, httpResource } from "@angular/common/http";
import { afterNextRender, Component, computed, effect, inject, signal } from "@angular/core";
import {
  FormField,
  form,
  maxLength,
  minLength,
  pattern,
  required,
  submit,
} from "@angular/forms/signals";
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
  clearStoredVerificationToken,
  clearVerificationLinkPath,
  isPlausibleResetToken,
  readStoredResetToken,
  readStoredVerificationToken,
  resetTokenFromLocation,
  storeResetToken,
  storeVerificationToken,
  verificationTokenFromLocation,
} from "../reset-link";

export interface AuthResponse {
  ok?: boolean;
  name?: string;
  hue?: string;
  isAdmin?: boolean;
  isGuest?: boolean;
  username?: string;
  email?: string | null;
  emailVerified?: boolean;
  pendingEmail?: string | null;
  verificationRequired?: boolean;
  error?: string;
  message?: string;
}

const SIMPLE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface LoginModel {
  username: string;
  password: string;
}

interface SignupModel {
  invite: string;
  username: string;
  email: string;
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
  const email = model.email.trim();
  if (!email) return LOBBY_VALIDATION.enterEmailPeriod;
  if (email.length > 254) return LOBBY_VALIDATION.emailMaxPeriod;
  if (!SIMPLE_EMAIL_PATTERN.test(email)) return LOBBY_VALIDATION.emailInvalidPeriod;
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

function verifyErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "verification_token_invalid") {
    return LOBBY_ERRORS.verificationTokenInvalid;
  }
  if (body?.error === "email_taken") {
    return body.message ?? LOBBY_ERRORS.emailTaken;
  }
  if (body?.error === "too_many_attempts") {
    return LOBBY_ERRORS.tooManyAttempts;
  }
  return body?.message ?? LOBBY_ERRORS.verifyFailed;
}

function resendErrorMessage(error: unknown): string {
  if (!isHttpErrorLike(error) || isNetworkHttpError(error)) return NETWORK_ERROR_COPY;
  const body = httpErrorBody<AuthResponse>(error);
  if (body?.error === "email_delivery_disabled") {
    return LOBBY_ERRORS.resendDisabled;
  }
  if (body?.error === "too_many_attempts") {
    return LOBBY_ERRORS.tooManyAttempts;
  }
  return body?.message ?? LOBBY_ERRORS.resendFailed;
}

function forgotValidationMessage(model: ForgotModel): string {
  const value = model.username.trim();
  if (!value) return LOBBY_VALIDATION.enterIdentifierPeriod;
  if (value.length > 254) return LOBBY_VALIDATION.emailMaxPeriod;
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
    if (body?.error === "email_not_verified") {
      return body.message ?? LOBBY_ERRORS.emailNotVerified;
    }
    if (body?.error === "too_many_attempts") {
      return LOBBY_ERRORS.tooManySignIns;
    }
    return body?.message ?? LOBBY_ERRORS.loginFailed;
  }
  if (body?.error === "invite_invalid") {
    return LOBBY_ERRORS.inviteInvalid;
  }
  if (body?.error === "bad_email") return body.message ?? LOBBY_ERRORS.badEmail;
  if (body?.error === "email_taken") return body.message ?? LOBBY_ERRORS.emailTaken;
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
  readonly mode = signal<"login" | "signup" | "reset" | "forgot" | "verify">("login");
  readonly showLoginPassword = signal(false);
  readonly showSignupPassword = signal(false);
  readonly showResetPass = signal(false);
  readonly showResetConfirm = signal(false);
  readonly resetToken = signal<string | null>(null);
  readonly verifyToken = signal<string | null>(null);
  readonly unverifiedIdentifier = signal<string | null>(null);
  readonly resetNotice = signal<string | null>(null);
  readonly forgotNotice = signal<string | null>(null);

  readonly forgotModel = signal<ForgotModel>({ username: "" });
  readonly forgotForm = form(this.forgotModel, (s) => {
    required(s.username, { message: LOBBY_VALIDATION.enterIdentifier });
    maxLength(s.username, 254, { message: LOBBY_VALIDATION.emailMax });
  });
  readonly forgotRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly forgotResource = httpResource<AuthResponse>(() => this.forgotRequest());
  readonly forgotError = signal<string | null>(null);
  readonly forgotFormError = signal(false);

  readonly verifyRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly verifyResource = httpResource<AuthResponse>(() => this.verifyRequest());
  readonly verifyError = signal<string | null>(null);
  readonly verifyFormError = signal(false);

  readonly resendRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly resendResource = httpResource<AuthResponse>(() => this.resendRequest());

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
    email: "",
    password: "",
    displayName: "",
  });
  readonly signupForm = form(this.signupModel, (s) => {
    required(s.invite, { message: LOBBY_VALIDATION.enterInvite });
    required(s.username, { message: LOBBY_VALIDATION.chooseUsername });
    maxLength(s.username, 15, { message: LOBBY_VALIDATION.usernameMax });
    required(s.email, { message: LOBBY_VALIDATION.enterEmail });
    maxLength(s.email, 254, { message: LOBBY_VALIDATION.emailMax });
    pattern(s.email, SIMPLE_EMAIL_PATTERN, { message: LOBBY_VALIDATION.emailInvalid });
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
      this.verifyResource.isLoading() ||
      this.resendResource.isLoading() ||
      this.loginRequest() !== undefined ||
      this.signupRequest() !== undefined ||
      this.resetRequest() !== undefined ||
      this.forgotRequest() !== undefined ||
      this.verifyRequest() !== undefined ||
      this.resendRequest() !== undefined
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
    const locationVerifyToken = verificationTokenFromLocation();
    const verifyToken = locationVerifyToken ?? readStoredVerificationToken();
    if (token) {
      this.resetToken.set(token);
      this.mode.set("reset");
      this.bridge.setResetRequest(true);
      // Strip the bearer token from the address bar/history immediately, but
      // keep it in tab-scoped storage so reload/boot recovery can resume.
      if (locationToken) storeResetToken(token);
      clearResetLinkPath();
    } else if (verifyToken) {
      this.verifyToken.set(verifyToken);
      this.mode.set("verify");
      this.bridge.setVerifyRequest(true);
      if (locationVerifyToken) storeVerificationToken(verifyToken);
      clearVerificationLinkPath();
    }
    afterNextRender(() => {
      if (!this.visible()) return;
      const target =
        this.mode() === "reset"
          ? "resetPass"
          : this.mode() === "forgot"
            ? "forgotUser"
            : this.mode() === "verify"
              ? "verifySubmit"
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
              : this.mode() === "verify"
                ? "verifySubmit"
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
          this.unverifiedIdentifier.set(null);
          this.blurLobbyFocus();
          this.bridge.complete({
            name: body.name,
            hue: body.hue,
            isAdmin: !!body.isAdmin,
            username: body.username,
            ...(body.isGuest !== undefined ? { isGuest: body.isGuest } : {}),
            ...(body.email !== undefined ? { email: body.email } : {}),
            ...(body.emailVerified !== undefined ? { emailVerified: body.emailVerified } : {}),
            ...(body.pendingEmail !== undefined ? { pendingEmail: body.pendingEmail } : {}),
          });
          return;
        }
        this.showError("login", LOBBY_ERRORS.loginFailed);
      },
      onError: (error) => {
        if (httpErrorBody<AuthResponse>(error)?.error === "email_not_verified") {
          this.unverifiedIdentifier.set(this.loginModel().username.trim());
        }
        this.showError("login", authErrorMessage("login", error));
      },
    });

    observeHttpRequest(this.signupRequest, this.signupResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok && body.verificationRequired) {
          const username = this.signupModel().username.trim();
          this.signupError.set(null);
          this.signupFormError.set(false);
          this.signupModel.set({
            invite: "",
            username: "",
            email: "",
            password: "",
            displayName: "",
          });
          this.signupForm().reset();
          this.loginModel.set({ username, password: "" });
          this.unverifiedIdentifier.set(username);
          this.resetNotice.set(body.message ?? LOBBY_STATUS.verificationSent);
          this.mode.set("login");
          this.focusById("loginPass");
          return;
        }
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

    observeHttpRequest(this.verifyRequest, this.verifyResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok) {
          this.verifyToken.set(null);
          clearStoredVerificationToken();
          clearVerificationLinkPath();
          this.bridge.setVerifyRequest(false);
          this.verifyError.set(null);
          this.verifyFormError.set(false);
          this.unverifiedIdentifier.set(null);
          this.resetNotice.set(body.message ?? LOBBY_STATUS.emailVerified);
          this.mode.set("login");
          this.focusById("loginUser");
          return;
        }
        this.verifyError.set(LOBBY_ERRORS.verifyFailed);
        this.verifyFormError.set(true);
      },
      onError: (error) => {
        if (httpErrorBody<AuthResponse>(error)?.error === "verification_token_invalid") {
          clearStoredVerificationToken();
        }
        this.verifyError.set(verifyErrorMessage(error));
        this.verifyFormError.set(true);
      },
    });

    observeHttpRequest(this.resendRequest, this.resendResource, {
      onValue: (body: AuthResponse | undefined) => {
        if (body?.ok) {
          this.loginError.set(null);
          this.loginFormError.set(false);
          this.resetNotice.set(body.message ?? LOBBY_STATUS.verificationResent);
          return;
        }
        this.showError("login", LOBBY_ERRORS.resendFailed);
      },
      onError: (error) => {
        this.showError("login", resendErrorMessage(error));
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
    this.verifyError.set(null);
    this.loginFormError.set(false);
    this.signupFormError.set(false);
    this.resetFormError.set(false);
    this.forgotFormError.set(false);
    this.verifyFormError.set(false);
    this.resetNotice.set(null);
  }

  private cancelPendingRequests(): void {
    this.loginRequest.set(undefined);
    this.signupRequest.set(undefined);
    this.resetRequest.set(undefined);
    this.forgotRequest.set(undefined);
    this.verifyRequest.set(undefined);
    this.resendRequest.set(undefined);
    this.loginResource.set(undefined);
    this.signupResource.set(undefined);
    this.resetResource.set(undefined);
    this.forgotResource.set(undefined);
    this.verifyResource.set(undefined);
    this.resendResource.set(undefined);
  }

  showLogin(): void {
    this.mode.set("login");
    this.showLoginPassword.set(false);
    this.showSignupPassword.set(false);
    this.showResetPass.set(false);
    this.showResetConfirm.set(false);
    clearStoredResetToken();
    clearStoredVerificationToken();
    this.resetToken.set(null);
    this.verifyToken.set(null);
    this.bridge.setResetRequest(false);
    this.bridge.setVerifyRequest(false);
    this.cancelPendingRequests();
    this.clearFeedback();
    this.forgotNotice.set(null);
    this.focusById("loginUser");
  }

  showForgot(): void {
    this.mode.set("forgot");
    clearStoredResetToken();
    clearStoredVerificationToken();
    this.bridge.setVerifyRequest(false);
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
    clearStoredVerificationToken();
    this.cancelPendingRequests();
    this.clearFeedback();
    this.forgotNotice.set(null);
    this.unverifiedIdentifier.set(null);
    this.bridge.setResetRequest(false);
    this.bridge.setVerifyRequest(false);
    this.focusById("signupInvite");
  }

  onResendVerification(): void {
    if (this.busy()) return;
    const identifier = (this.unverifiedIdentifier() ?? this.loginModel().username).trim();
    if (!identifier) {
      this.showError("login", LOBBY_VALIDATION.enterIdentifierPeriod);
      this.focusById("loginUser");
      return;
    }
    this.loginError.set(null);
    this.loginFormError.set(false);
    this.resendRequest.set({
      url: "/resend-verification",
      method: "POST",
      body: { identifier: identifier.toLowerCase() },
      timeout: AUTH_REQUEST_TIMEOUT_MS,
    });
  }

  onVerifySubmit(event: Event): void {
    event.preventDefault();
    if (this.busy()) return;
    const token = this.verifyToken();
    this.verifyError.set(null);
    this.verifyFormError.set(false);
    if (!isPlausibleResetToken(token)) {
      this.verifyError.set(LOBBY_ERRORS.verificationTokenInvalid);
      this.verifyFormError.set(true);
      return;
    }
    this.verifyRequest.set({
      url: "/verify-email",
      method: "POST",
      body: { token },
      timeout: AUTH_REQUEST_TIMEOUT_MS,
    });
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
            email: model.email.trim().toLowerCase(),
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
            : !model.email.trim() || !SIMPLE_EMAIL_PATTERN.test(model.email.trim())
              ? "signupEmail"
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
          body: { identifier: model.username.trim().toLowerCase() },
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
    this.signupModel.set({ invite: "", username: "", email: "", password: "", displayName: "" });
    this.signupForm().reset();
    this.resetModel.set({ password: "", confirm: "" });
    this.resetForm().reset();
    this.forgotModel.set({ username: "" });
    this.forgotForm().reset();
    this.loginError.set(null);
    this.signupError.set(null);
    this.resetError.set(null);
    this.forgotError.set(null);
    this.verifyError.set(null);
    this.unverifiedIdentifier.set(null);
    this.forgotNotice.set(null);
    this.resetNotice.set(null);
    this.loginFormError.set(false);
    this.signupFormError.set(false);
    this.resetFormError.set(false);
    this.forgotFormError.set(false);
    this.verifyFormError.set(false);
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
