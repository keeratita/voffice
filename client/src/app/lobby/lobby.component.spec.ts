import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AuthProfile, LOBBY_BRIDGE, LobbyBridge } from "../lobby-bridge";
import { AUTH_REQUEST_TIMEOUT_MS, LobbyComponent } from "./lobby.component";
import { readStoredResetToken, readStoredVerificationToken } from "../reset-link";

async function flushHttpStart(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function fill(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("LobbyComponent (Angular 22 standalone + Signal Forms + httpResource)", () => {
  let fixture: ComponentFixture<LobbyComponent>;
  let ctrl: HttpTestingController;
  let bridge: LobbyBridge;
  let handlerCalls: AuthProfile[];

  beforeEach(async () => {
    sessionStorage.clear();
    bridge = new LobbyBridge();
    handlerCalls = [];
    bridge.register((profile) => handlerCalls.push(profile));
    await TestBed.configureTestingModule({
      imports: [LobbyComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: LOBBY_BRIDGE, useValue: bridge },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(LobbyComponent);
    ctrl = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  afterEach(() => {
    try {
      ctrl.verify();
    } finally {
      sessionStorage.clear();
      TestBed.resetTestingModule();
    }
  });

  it("renders the preserved lobby contract and switches login/signup forms", async () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("#lobby")).toBeTruthy();
    expect(root.querySelector("#loginForm")).toBeTruthy();
    expect(root.querySelector("#signupForm")).toBeTruthy();
    expect(root.querySelector("#signupInvite")).toBeTruthy();
    expect(root.querySelector("#signupPass")?.getAttribute("placeholder")).toContain("8–128");
    expect(root.querySelectorAll("#motes span").length).toBe(14);

    (root.querySelector("#toSignup") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#loginForm")?.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector("#signupForm")?.classList.contains("is-hidden")).toBe(false);

    (root.querySelector("#toLogin") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#loginForm")?.classList.contains("is-hidden")).toBe(false);
    expect(root.querySelector("#signupForm")?.classList.contains("is-hidden")).toBe(true);
  });

  it("submits login through httpResource with credentials and enters the office on 200", async () => {
    const root = fixture.nativeElement as HTMLElement;
    const user = root.querySelector("#loginUser") as HTMLInputElement;
    const pass = root.querySelector("#loginPass") as HTMLInputElement;
    fill(user, "  maya  ");
    fill(pass, "degree-of-wonder");
    await fixture.whenStable();

    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await flushHttpStart();
    const req = ctrl.expectOne("/login");
    expect(req.request.method).toBe("POST");
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.timeout).toBe(AUTH_REQUEST_TIMEOUT_MS);
    expect(req.request.body).toEqual({ username: "maya", password: "degree-of-wonder" });
    // While the request is pending the submit guard ignores duplicate submits.
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await Promise.resolve();
    ctrl.expectNone("/login");
    req.flush({
      ok: true,
      name: "Maya",
      hue: "hsl(30,55%,45%)",
      isAdmin: false,
    });
    await fixture.whenStable();
    expect(handlerCalls).toEqual([
      {
        name: "Maya",
        hue: "hsl(30,55%,45%)",
        isAdmin: false,
      },
    ]);
    expect(bridge.visible()).toBe(false);
    // Auth forms unmount after login so password managers never leave an
    // orphaned autofill popup pinned at (0, 0) over the office canvas.
    expect(root.querySelector("#loginForm")).toBeNull();
    expect(root.querySelector("#signupForm")).toBeNull();
    expect(root.querySelector('input[type="password"]')).toBeNull();
  });

  it("empty login submit exposes the alert copy, aria-invalid and describedby with no request", async () => {
    const root = fixture.nativeElement as HTMLElement;
    const user = root.querySelector("#loginUser") as HTMLInputElement;
    const pass = root.querySelector("#loginPass") as HTMLInputElement;
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await fixture.whenStable();
    const err = root.querySelector("#loginErr") as HTMLElement;
    expect(err.classList.contains("is-hidden")).toBe(false);
    expect(err.textContent?.trim()).toBe("Enter your username.");
    expect(root.querySelector("#loginForm")?.classList.contains("error")).toBe(true);
    expect(user.getAttribute("aria-invalid")).toBe("true");
    expect(user.getAttribute("aria-describedby")).toBe("loginErr");
    expect(pass.getAttribute("aria-invalid")).toBe("true");
    expect(pass.getAttribute("aria-describedby")).toBe("loginErr");
    expect(fixture.componentInstance.loginForm.username().touched()).toBe(true);
    expect(fixture.componentInstance.loginForm.username().valid()).toBe(false);
    ctrl.expectNone("/login");
  });

  it("maps 401 bad_credentials to the legacy alert copy and keeps the lobby open", async () => {
    const root = fixture.nativeElement as HTMLElement;
    fill(root.querySelector("#loginUser") as HTMLInputElement, "maya");
    fill(root.querySelector("#loginPass") as HTMLInputElement, "wrong");
    await fixture.whenStable();
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await flushHttpStart();
    ctrl
      .expectOne("/login")
      .flush({ error: "bad_credentials" }, { status: 401, statusText: "Unauthorized" });
    await fixture.whenStable();
    const err = root.querySelector("#loginErr") as HTMLElement;
    expect(err.classList.contains("is-hidden")).toBe(false);
    expect(err.textContent?.trim()).toBe("That username and password don't match — try again.");
    expect(root.querySelector("#loginForm")?.classList.contains("error")).toBe(true);
    expect(handlerCalls).toHaveLength(0);
    expect(bridge.visible()).toBe(true);
  });

  it("signup uses Signal Forms validation (no request when empty) and httpResource for the invite POST", async () => {
    const root = fixture.nativeElement as HTMLElement;
    (root.querySelector("#toSignup") as HTMLButtonElement).click();
    await fixture.whenStable();
    const form = root.querySelector("#signupForm") as HTMLFormElement;
    // Empty submit: Signal Forms invalidates/touches fields and sends no HTTP.
    submit(form);
    await fixture.whenStable();
    expect(form.classList.contains("error")).toBe(true);
    expect(fixture.componentInstance.signupForm.invite().touched()).toBe(true);
    expect(fixture.componentInstance.signupForm.invite().valid()).toBe(false);
    const err = root.querySelector("#signupErr") as HTMLElement;
    expect(err.classList.contains("is-hidden")).toBe(false);
    expect(err.textContent?.trim()).toBe("Enter your invitation code.");
    const invite = root.querySelector("#signupInvite") as HTMLInputElement;
    expect(invite.getAttribute("aria-invalid")).toBe("true");
    expect(invite.getAttribute("aria-describedby")).toBe("signupErr");
    ctrl.expectNone("/signup");

    fill(root.querySelector("#signupInvite") as HTMLInputElement, "  invite-token  ");
    fill(root.querySelector("#signupUser") as HTMLInputElement, "maya");
    fill(root.querySelector("#signupEmail") as HTMLInputElement, "Maya@Example.CO");
    fill(root.querySelector("#signupPass") as HTMLInputElement, "len-8-pw");
    fill(root.querySelector("#signupName") as HTMLInputElement, "Maya R.");
    await fixture.whenStable();
    expect(fixture.componentInstance.signupForm().valid()).toBe(true);
    submit(form);
    await flushHttpStart();
    const req = ctrl.expectOne("/signup");
    expect(req.request.method).toBe("POST");
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.body).toEqual({
      invite: "invite-token",
      username: "maya",
      email: "maya@example.co",
      password: "len-8-pw",
      displayName: "Maya R.",
    });
    req.flush({ error: "username_taken" }, { status: 409, statusText: "Conflict" });
    await fixture.whenStable();
    expect(root.querySelector("#signupErr")?.textContent?.trim()).toBe(
      "That username is taken — try another."
    );
    expect(handlerCalls).toHaveLength(0);

    // Successful signup routes to login with verification notice (never enters office).
    submit(form);
    await flushHttpStart();
    ctrl.expectOne("/signup").flush({
      ok: true,
      verificationRequired: true,
      username: "maya",
      email: "maya@example.co",
      message: "Account created — check your email to verify your address before signing in.",
    });
    await fixture.whenStable();
    expect(handlerCalls).toHaveLength(0);
    expect(fixture.componentInstance.mode()).toBe("login");
    expect(root.querySelector("#loginNotice")?.textContent).toContain("check your email");
    expect(root.querySelector("#resendVerificationBtn")).toBeTruthy();
  });

  it("shows resend verification on 403 email_not_verified and posts to /resend-verification", async () => {
    const root = fixture.nativeElement as HTMLElement;
    fill(root.querySelector("#loginUser") as HTMLInputElement, "maya");
    fill(root.querySelector("#loginPass") as HTMLInputElement, "pw-123456");
    await fixture.whenStable();
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await flushHttpStart();
    ctrl.expectOne("/login").flush(
      {
        error: "email_not_verified",
        message: "Please verify your email address before signing in.",
      },
      { status: 403, statusText: "Forbidden" }
    );
    await fixture.whenStable();
    expect(root.querySelector("#loginErr")?.textContent?.trim()).toBe(
      "Please verify your email address before signing in."
    );
    (root.querySelector("#resendVerificationBtn") as HTMLButtonElement).click();
    await flushHttpStart();
    const resend = ctrl.expectOne("/resend-verification");
    expect(resend.request.method).toBe("POST");
    expect(resend.request.body).toEqual({ identifier: "maya" });
    resend.flush({ ok: true, message: "Verification link sent." });
    await fixture.whenStable();
    expect(root.querySelector("#loginNotice")?.textContent).toContain("Verification link sent.");
  });

  it("renders verify-email mode from /verify-email?token= and only posts on explicit submit", async () => {
    const token = "b".repeat(32);
    history.replaceState(null, "", `/verify-email?token=${token}`);
    try {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [LobbyComponent],
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: LOBBY_BRIDGE, useValue: bridge },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(LobbyComponent);
      ctrl = TestBed.inject(HttpTestingController);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      expect(fixture.componentInstance.mode()).toBe("verify");
      expect(location.pathname).toBe("/");
      expect(location.search).toBe("");
      expect(readStoredVerificationToken()).toBe(token);
      // GET load must never auto-consume the single-use token.
      ctrl.expectNone("/verify-email");

      submit(root.querySelector("#verifyForm") as HTMLFormElement);
      await flushHttpStart();
      const req = ctrl.expectOne("/verify-email");
      expect(req.request.method).toBe("POST");
      expect(req.request.body).toEqual({ token });
      req.flush({ ok: true, message: "Email verified — you can sign in now." });
      await fixture.whenStable();
      expect(fixture.componentInstance.mode()).toBe("login");
      expect(readStoredVerificationToken()).toBeNull();
      expect(bridge.verifyRequested()).toBe(false);
      expect(root.querySelector("#loginNotice")?.textContent).toContain("Email verified");
    } finally {
      history.replaceState(null, "", "/");
      sessionStorage.clear();
    }
  });

  it("renders the password-reset mode from /reset?token= and submits the token + new password", async () => {
    const token = "a".repeat(32);
    history.replaceState(null, "", `/reset?token=${token}`);
    try {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [LobbyComponent],
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: LOBBY_BRIDGE, useValue: bridge },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(LobbyComponent);
      ctrl = TestBed.inject(HttpTestingController);
      await fixture.whenStable();
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector("#resetForm")?.classList.contains("is-hidden")).toBe(false);
      expect(root.querySelector("#loginForm")?.classList.contains("is-hidden")).toBe(true);
      expect(fixture.componentInstance.mode()).toBe("reset");
      // Bearer token is stripped from the URL as soon as the lobby captures it.
      expect(location.pathname).toBe("/");
      expect(location.search).toBe("");

      // Mismatch is caught client-side with no request.
      fill(root.querySelector("#resetPass") as HTMLInputElement, "new-pw-123456");
      fill(root.querySelector("#resetConfirm") as HTMLInputElement, "different-123456");
      await fixture.whenStable();
      submit(root.querySelector("#resetForm") as HTMLFormElement);
      await fixture.whenStable();
      expect(root.querySelector("#resetErr")?.textContent?.trim()).toBe(
        "Those passwords don't match — try again."
      );
      ctrl.expectNone("/reset-password");

      // Short passwords are rejected by the Signal Forms minLength rule.
      fill(root.querySelector("#resetPass") as HTMLInputElement, "short");
      fill(root.querySelector("#resetConfirm") as HTMLInputElement, "short");
      await fixture.whenStable();
      submit(root.querySelector("#resetForm") as HTMLFormElement);
      await fixture.whenStable();
      expect(root.querySelector("#resetErr")?.textContent?.trim()).toBe(
        "Password must be at least 8 characters."
      );
      expect(fixture.componentInstance.resetToken()).toBe(token);
      expect(readStoredResetToken()).toBe(token);
      ctrl.expectNone("/reset-password");

      fill(root.querySelector("#resetPass") as HTMLInputElement, "new-pw-123456");
      fill(root.querySelector("#resetConfirm") as HTMLInputElement, "new-pw-123456");
      await fixture.whenStable();
      submit(root.querySelector("#resetForm") as HTMLFormElement);
      await flushHttpStart();
      const req = ctrl.expectOne("/reset-password");
      expect(req.request.method).toBe("POST");
      expect(req.request.body).toEqual({ token, newPassword: "new-pw-123456" });
      req.flush({ ok: true });
      await fixture.whenStable();
      expect(fixture.componentInstance.mode()).toBe("login");
      expect(root.querySelector("#loginNotice")?.textContent).toContain("Password updated");
      expect(fixture.componentInstance.resetToken()).toBeNull();
      expect(readStoredResetToken()).toBeNull();
      expect(bridge.resetRequested()).toBe(false);
      expect(root.querySelector("#loginNotice")?.textContent).toContain("Password updated");
      bridge.hide();
      await fixture.whenStable();
      bridge.show();
      await fixture.whenStable();
      expect(root.querySelector("#loginNotice")).toBeNull();
    } finally {
      history.replaceState(null, "", "/");
      sessionStorage.clear();
    }
  });

  it("recovers the stripped reset token from sessionStorage after a reload", async () => {
    const token = "c".repeat(32);
    history.replaceState(null, "", `/reset?token=${token}`);
    try {
      TestBed.resetTestingModule();
      const providers = [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: LOBBY_BRIDGE, useValue: bridge },
      ];
      await TestBed.configureTestingModule({
        imports: [LobbyComponent],
        providers,
      }).compileComponents();
      fixture = TestBed.createComponent(LobbyComponent);
      await fixture.whenStable();
      ctrl = TestBed.inject(HttpTestingController);
      expect(location.pathname).toBe("/");
      expect(fixture.componentInstance.resetToken()).toBe(token);
      fixture.destroy();

      // Simulate a page reload while the address bar is already `/`.
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [LobbyComponent],
        providers,
      }).compileComponents();
      fixture = TestBed.createComponent(LobbyComponent);
      await fixture.whenStable();
      ctrl = TestBed.inject(HttpTestingController);
      expect(fixture.componentInstance.mode()).toBe("reset");
      expect(fixture.componentInstance.resetToken()).toBe(token);
      expect(bridge.resetRequested()).toBe(true);
      expect(
        (fixture.nativeElement as HTMLElement)
          .querySelector("#resetForm")
          ?.classList.contains("is-hidden")
      ).toBe(false);
    } finally {
      history.replaceState(null, "", "/");
      sessionStorage.clear();
    }
  });

  it("cancels a pending login when switching auth modes before the response arrives", async () => {
    const root = fixture.nativeElement as HTMLElement;
    fill(root.querySelector("#loginUser") as HTMLInputElement, "maya");
    fill(root.querySelector("#loginPass") as HTMLInputElement, "degree-of-wonder");
    await fixture.whenStable();
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await flushHttpStart();
    const pending = ctrl.expectOne("/login");

    (root.querySelector("#toSignup") as HTMLButtonElement).click();
    await fixture.whenStable();
    await flushHttpStart();
    expect(pending.cancelled).toBe(true);
    expect(handlerCalls).toHaveLength(0);
    expect(root.querySelector("#signupForm")?.classList.contains("is-hidden")).toBe(false);
  });

  it("cancels a pending auth request when the lobby hides for the office", async () => {
    const root = fixture.nativeElement as HTMLElement;
    fill(root.querySelector("#loginUser") as HTMLInputElement, "maya");
    fill(root.querySelector("#loginPass") as HTMLInputElement, "degree-of-wonder");
    await fixture.whenStable();
    submit(root.querySelector("#loginForm") as HTMLFormElement);
    await flushHttpStart();
    const pending = ctrl.expectOne("/login");

    bridge.hide();
    await fixture.whenStable();
    await flushHttpStart();
    expect(pending.cancelled).toBe(true);
    expect(handlerCalls).toHaveLength(0);
    expect(root.querySelector('input[type="password"]')).toBeNull();
  });

  it("hides the lobby through the bridge on success and restores it for sign-out", async () => {
    bridge.hide();
    await fixture.whenStable();
    const root = fixture.nativeElement as HTMLElement;
    const lobby = root.querySelector("#lobby") as HTMLElement;
    expect(lobby.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector('input[type="password"]')).toBeNull();
    expect(root.querySelector('input[autocomplete="username"]')).toBeNull();
    bridge.show();
    await fixture.whenStable();
    expect(lobby.classList.contains("is-hidden")).toBe(false);
    expect(root.querySelector("#loginForm")).toBeTruthy();
    expect(root.querySelector("#loginUser")).toBeTruthy();
  });

  it("offers the optional Tier 2 forgot-password request without enumeration", async () => {
    const root = fixture.nativeElement as HTMLElement;
    const loginUser = root.querySelector("#loginUser") as HTMLInputElement;
    fill(loginUser, "maya");
    await fixture.whenStable();
    (root.querySelector("#toForgot") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#loginForm")?.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector("#forgotForm")?.classList.contains("is-hidden")).toBe(false);
    const user = root.querySelector("#forgotUser") as HTMLInputElement;
    expect(user.value).toBe("maya");
    submit(root.querySelector("#forgotForm") as HTMLFormElement);
    await flushHttpStart();
    const req = ctrl.expectOne("/forgot-password");
    expect(req.request.method).toBe("POST");
    expect(req.request.body).toEqual({ identifier: "maya" });
    req.flush({
      ok: true,
      message: "If that account exists, a reset link is on its way.",
    });
    await fixture.whenStable();
    expect(root.querySelector("#forgotNotice")?.textContent).toContain("If that account exists");
    expect(root.querySelector("#forgotErr")?.classList.contains("is-hidden")).toBe(true);

    // Invalid input is caught client-side; email identifiers are accepted; disabled maps clearly.
    fill(user, "");
    await fixture.whenStable();
    submit(root.querySelector("#forgotForm") as HTMLFormElement);
    await fixture.whenStable();
    expect(root.querySelector("#forgotErr")?.textContent?.trim()).toBe(
      "Enter your username or email address."
    );
    ctrl.expectNone("/forgot-password");
    fill(user, "Maya@Example.CO");
    await fixture.whenStable();
    submit(root.querySelector("#forgotForm") as HTMLFormElement);
    await flushHttpStart();
    const disabled = ctrl.expectOne("/forgot-password");
    expect(disabled.request.body).toEqual({ identifier: "maya@example.co" });
    disabled.flush(
      { error: "forgot_password_disabled" },
      { status: 503, statusText: "Unavailable" }
    );
    await fixture.whenStable();
    expect(root.querySelector("#forgotErr")?.textContent?.trim()).toBe(
      "Self-service reset isn't enabled — ask a keeper for a reset link."
    );
    (root.querySelector("#forgotToLogin") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#loginForm")?.classList.contains("is-hidden")).toBe(false);
    expect(root.querySelector("#forgotForm")?.classList.contains("is-hidden")).toBe(true);
  });
});
