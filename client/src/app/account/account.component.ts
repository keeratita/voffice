import { type HttpResourceRequest, httpResource } from "@angular/common/http";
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
import {
  FormField,
  form,
  maxLength,
  minLength,
  pattern,
  required,
  submit,
} from "@angular/forms/signals";
import { hslToHex } from "../../colors";
import { ACCOUNT_BRIDGE } from "../account-bridge";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  httpErrorBody,
  isNetworkHttpError,
  NETWORK_ERROR_COPY,
  observeHttpRequest,
} from "../http-resource";
import { blurFocusWithin, installModalKeyboardFallback, trapModalTabKey } from "../modal-focus";
import { ACCOUNT_ERRORS, ACCOUNT_STATUS, ACCOUNT_VALIDATION } from "./account-messages";

export interface RenameResponse {
  ok?: boolean;
  name?: string;
  hue?: string;
  isAdmin?: boolean;
  error?: string;
  message?: string;
}

export interface PasswordResponse {
  ok?: boolean;
  error?: string;
  message?: string;
}

interface NameModel {
  name: string;
}

interface PasswordModel {
  oldPassword: string;
  newPassword: string;
}

export const ACCOUNT_REQUEST_TIMEOUT_MS = DEFAULT_REQUEST_TIMEOUT_MS;

/**
 * Angular standalone Account settings modal: native Signal Forms for
 * display-name and password forms + `httpResource` POSTs to `/me/name` and
 * `/me/password`; preserves the legacy dialog IDs, focus trap, backdrop/Escape
 * dismiss and error copy.
 */
@Component({
  selector: "app-account",
  imports: [FormField],
  templateUrl: "./account.component.html",
})
export class AccountComponent {
  readonly bridge = inject(ACCOUNT_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  readonly visible = this.bridge.open;
  readonly profile = this.bridge.profile;
  readonly hueColor = computed(() => {
    const hue = this.bridge.profile()?.hue;
    return hue ? hslToHex(hue) : null;
  });

  readonly nameModel = signal<NameModel>({ name: "" });
  readonly nameForm = form(this.nameModel, (s) => {
    required(s.name, { message: ACCOUNT_VALIDATION.displayNameRequired });
    pattern(s.name, /\S/, { message: ACCOUNT_VALIDATION.displayNameRequired });
    maxLength(s.name, 15, { message: ACCOUNT_VALIDATION.displayNameTooLong });
  });
  readonly passwordModel = signal<PasswordModel>({ oldPassword: "", newPassword: "" });
  readonly passwordForm = form(this.passwordModel, (s) => {
    required(s.oldPassword, { message: ACCOUNT_VALIDATION.bothPasswordsRequired });
    required(s.newPassword, { message: ACCOUNT_VALIDATION.bothPasswordsRequired });
    maxLength(s.oldPassword, 128, { message: ACCOUNT_VALIDATION.passwordTooLong });
    maxLength(s.newPassword, 128, { message: ACCOUNT_VALIDATION.passwordTooLong });
    minLength(s.newPassword, 8, { message: ACCOUNT_VALIDATION.passwordTooShort });
  });

  readonly nameRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly passwordRequest = signal<HttpResourceRequest | undefined>(undefined);
  readonly nameResource = httpResource<RenameResponse>(() => this.nameRequest());
  readonly passwordResource = httpResource<PasswordResponse>(() => this.passwordRequest());

  readonly nameError = signal<string | null>(null);
  readonly passwordError = signal<string | null>(null);
  readonly nameBusy = computed(
    () => this.nameResource.isLoading() || this.nameRequest() !== undefined
  );
  readonly passwordBusy = computed(
    () => this.passwordResource.isLoading() || this.passwordRequest() !== undefined
  );

  private wasVisible = false;

  constructor() {
    this.destroyRef.onDestroy(
      installModalKeyboardFallback({
        isOpen: () => this.visible(),
        modal: () =>
          typeof document === "undefined" ? null : document.getElementById("accountModal"),
        close: () => this.close(),
      })
    );
    effect(() => {
      const visible = this.visible();
      if (visible && !this.wasVisible) {
        this.resetForms();
        afterNextRender(
          () => {
            if (this.visible()) document.getElementById("closeAccount")?.focus();
          },
          { injector: this.injector }
        );
      } else if (!visible && this.wasVisible) {
        this.cancelPendingRequests();
        blurFocusWithin("#accountModal");
      }
      this.wasVisible = visible;
    });

    observeHttpRequest(this.nameRequest, this.nameResource, {
      onValue: (body: RenameResponse | undefined) => {
        if (body?.ok && body.name) {
          this.nameError.set(null);
          const previous = this.profile();
          this.bridge.rename({
            name: body.name,
            hue: body.hue ?? previous?.hue ?? "",
            isAdmin: body.isAdmin ?? previous?.isAdmin ?? false,
          });
          this.close();
          return;
        }
        this.nameError.set(body?.message ?? ACCOUNT_ERRORS.saveNameFailed);
      },
      onError: (error) => {
        if (isNetworkHttpError(error)) {
          this.nameError.set(NETWORK_ERROR_COPY);
        } else {
          const body = httpErrorBody<RenameResponse>(error);
          this.nameError.set(body?.message ?? ACCOUNT_ERRORS.saveNameFailed);
        }
      },
    });

    observeHttpRequest(this.passwordRequest, this.passwordResource, {
      onValue: (body: PasswordResponse | undefined) => {
        if (body?.ok) {
          this.passwordError.set(null);
          this.bridge.toast(ACCOUNT_STATUS.passwordChanged, this.profile()?.hue);
          this.passwordModel.set({ oldPassword: "", newPassword: "" });
          this.passwordForm().reset();
          this.close();
          return;
        }
        this.passwordError.set(ACCOUNT_ERRORS.changePasswordFailed);
      },
      onError: (error) => {
        if (isNetworkHttpError(error)) {
          this.passwordError.set(NETWORK_ERROR_COPY);
        } else {
          const body = httpErrorBody<PasswordResponse>(error);
          if (body?.error === "bad_password") {
            this.passwordError.set(ACCOUNT_ERRORS.wrongCurrentPassword);
          } else {
            this.passwordError.set(body?.message ?? ACCOUNT_ERRORS.changePasswordFailed);
          }
        }
      },
    });
  }

  private cancelPendingRequests(): void {
    this.nameRequest.set(undefined);
    this.passwordRequest.set(undefined);
    this.nameResource.set(undefined);
    this.passwordResource.set(undefined);
  }

  private resetForms(): void {
    this.nameError.set(null);
    this.passwordError.set(null);
    this.cancelPendingRequests();
    this.nameModel.set({ name: this.profile()?.name ?? "" });
    this.nameForm().reset();
    this.passwordModel.set({ oldPassword: "", newPassword: "" });
    this.passwordForm().reset();
  }

  close(): void {
    blurFocusWithin("#accountModal");
    this.bridge.close();
    afterNextRender(
      () => {
        if (!this.visible()) document.getElementById("accountBtn")?.focus();
      },
      { injector: this.injector }
    );
  }

  onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    trapModalTabKey(event, event.currentTarget as HTMLElement | null);
  }

  onSaveName(): void {
    if (this.nameBusy()) return;
    void submit(this.nameForm, {
      action: async () => {
        const name = this.nameModel().name.trim();
        this.nameError.set(null);
        this.nameRequest.set({
          url: "/me/name",
          method: "POST",
          body: { name },
          withCredentials: true,
          timeout: ACCOUNT_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.nameForm().markAsTouched();
        this.nameError.set(
          this.nameForm.name().errors()[0]?.message ?? ACCOUNT_VALIDATION.displayNameRequired
        );
        setTimeout(() => document.getElementById("accName")?.focus(), 0);
      },
    });
  }

  onSavePassword(): void {
    if (this.passwordBusy()) return;
    void submit(this.passwordForm, {
      action: async () => {
        const { oldPassword, newPassword } = this.passwordModel();
        this.passwordError.set(null);
        this.passwordRequest.set({
          url: "/me/password",
          method: "POST",
          body: { oldPassword, newPassword },
          withCredentials: true,
          timeout: ACCOUNT_REQUEST_TIMEOUT_MS,
        });
        return undefined;
      },
      onInvalid: () => {
        this.passwordForm().markAsTouched();
        const errors = [
          ...this.passwordForm.oldPassword().errors(),
          ...this.passwordForm.newPassword().errors(),
        ];
        this.passwordError.set(errors[0]?.message ?? ACCOUNT_ERRORS.changePasswordFailed);
        const id = this.passwordForm.oldPassword().invalid() ? "accOldPass" : "accNewPass";
        setTimeout(() => document.getElementById(id)?.focus(), 0);
      },
    });
  }

  onSignOut(): void {
    this.bridge.requestSignOut();
  }
}
