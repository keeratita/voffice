import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT_BRIDGE, AccountBridge } from "../account-bridge";
import { ACCOUNT_REQUEST_TIMEOUT_MS, AccountComponent } from "./account.component";

async function flushHttpStart(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await Promise.resolve();
}

function fill(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AccountComponent (Angular 22 Signal Forms + httpResource)", () => {
  let fixture: ComponentFixture<AccountComponent>;
  let ctrl: HttpTestingController;
  let bridge: AccountBridge;
  let renames: Array<{ name: string; hue: string; isAdmin: boolean }>;
  let signOuts: number;
  let toasts: Array<[string, string | undefined]>;

  beforeEach(async () => {
    bridge = new AccountBridge();
    renames = [];
    signOuts = 0;
    toasts = [];
    bridge.register({
      rename: (profile) => renames.push(profile),
      signOut: () => {
        signOuts++;
      },
      toast: (message, hue) => toasts.push([message, hue]),
    });
    await TestBed.configureTestingModule({
      imports: [AccountComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: ACCOUNT_BRIDGE, useValue: bridge },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AccountComponent);
    ctrl = TestBed.inject(HttpTestingController);
    await fixture.whenStable();
  });

  afterEach(() => {
    try {
      ctrl.verify();
    } finally {
      TestBed.resetTestingModule();
    }
  });

  async function open(): Promise<HTMLElement> {
    bridge.show({ name: "Maya", hue: "hsl(30,55%,45%)", isAdmin: false });
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  it("opens prefilled from the bridge, clears password fields and closes on button/Escape", async () => {
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector('input[type="password"]')).toBeNull();
    await open();
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(false);
    expect((root.querySelector("#accName") as HTMLInputElement).value).toBe("Maya");
    expect((root.querySelector("#accOldPass") as HTMLInputElement).value).toBe("");
    expect((root.querySelector("#accNewPass") as HTMLInputElement).value).toBe("");

    (root.querySelector("#closeAccount") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(bridge.open()).toBe(false);
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector('input[type="password"]')).toBeNull();

    await open();
    (root.querySelector("#accountModal") as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await fixture.whenStable();
    expect(bridge.open()).toBe(false);
  });

  it("closes on Escape even when focus has fallen outside the dialog", async () => {
    const root = await open();
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await fixture.whenStable();
    expect(bridge.open()).toBe(false);
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("renames through httpResource POST /me/name, fans out the bridge rename and closes", async () => {
    const root = await open();
    fill(root.querySelector("#accName") as HTMLInputElement, "  Maya R.  ");
    await fixture.whenStable();
    (root.querySelector("#saveAccName") as HTMLButtonElement).click();
    await flushHttpStart();
    const req = ctrl.expectOne("/me/name");
    expect(req.request.method).toBe("POST");
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.timeout).toBe(ACCOUNT_REQUEST_TIMEOUT_MS);
    expect(req.request.body).toEqual({ name: "Maya R." });
    req.flush({
      ok: true,
      name: "Maya R.",
      hue: "hsl(30,55%,45%)",
      isAdmin: false,
    });
    await fixture.whenStable();
    expect(renames).toEqual([{ name: "Maya R.", hue: "hsl(30,55%,45%)", isAdmin: false }]);
    expect(bridge.open()).toBe(false);
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("blocks an empty rename with Signal Forms (no HTTP) and shows the legacy copy", async () => {
    const root = await open();
    fill(root.querySelector("#accName") as HTMLInputElement, "   ");
    await fixture.whenStable();
    (root.querySelector("#saveAccName") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.nameForm.name().valid()).toBe(false);
    expect(fixture.componentInstance.nameForm.name().touched()).toBe(true);
    const err = root.querySelector("#accNameErr") as HTMLElement;
    expect(err.classList.contains("is-hidden")).toBe(false);
    expect(err.textContent?.trim()).toBe("A display name is required.");
    ctrl.expectNone("/me/name");
    expect(bridge.open()).toBe(true);
  });

  it("shows the max-length message for an overlong rename and links the error field", async () => {
    const root = await open();
    const nameInput = root.querySelector("#accName") as HTMLInputElement;
    fill(nameInput, "sixteen-characters");
    await fixture.whenStable();
    (root.querySelector("#saveAccName") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.nameForm.name().valid()).toBe(false);
    expect(root.querySelector("#accNameErr")?.textContent?.trim()).toBe("Too long (max 15 glyphs)");
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(nameInput.getAttribute("aria-describedby")).toBe("accNameErr");
    ctrl.expectNone("/me/name");
    expect(bridge.open()).toBe(true);
  });

  it("maps server rename validation errors without closing the modal", async () => {
    const root = await open();
    fill(root.querySelector("#accName") as HTMLInputElement, "Bad<Name");
    await fixture.whenStable();
    (root.querySelector("#saveAccName") as HTMLButtonElement).click();
    await flushHttpStart();
    ctrl
      .expectOne("/me/name")
      .flush(
        { error: "bad_name", message: "name contains characters that aren't allowed" },
        { status: 422, statusText: "Unprocessable Entity" }
      );
    await fixture.whenStable();
    expect(root.querySelector("#accNameErr")?.textContent?.trim()).toBe(
      "name contains characters that aren't allowed"
    );
    expect(renames).toHaveLength(0);
    expect(bridge.open()).toBe(true);
  });

  it("requires both password fields before sending and changes password through httpResource", async () => {
    const root = await open();
    (root.querySelector("#saveAccPass") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#accPassErr")?.textContent?.trim()).toBe(
      "Both passwords are required."
    );
    expect(root.querySelector("#accOldPass")?.getAttribute("aria-invalid")).toBe("true");
    expect(root.querySelector("#accOldPass")?.getAttribute("aria-describedby")).toBe("accPassErr");
    expect(root.querySelector("#accNewPass")?.getAttribute("aria-describedby")).toBe("accPassErr");
    ctrl.expectNone("/me/password");

    fill(root.querySelector("#accOldPass") as HTMLInputElement, "old-pass-123");
    fill(root.querySelector("#accNewPass") as HTMLInputElement, "new-pass-123");
    await fixture.whenStable();
    (root.querySelector("#saveAccPass") as HTMLButtonElement).click();
    await flushHttpStart();
    const req = ctrl.expectOne("/me/password");
    expect(req.request.method).toBe("POST");
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.body).toEqual({
      oldPassword: "old-pass-123",
      newPassword: "new-pass-123",
    });
    req.flush({ ok: true });
    await fixture.whenStable();
    expect(toasts).toEqual([["Password changed", "hsl(30,55%,45%)"]]);
    expect(bridge.open()).toBe(false);
  });

  it("maps bad_password and password validation errors to legacy copy", async () => {
    let root = await open();
    fill(root.querySelector("#accOldPass") as HTMLInputElement, "wrong-pass");
    fill(root.querySelector("#accNewPass") as HTMLInputElement, "new-pass-123");
    await fixture.whenStable();
    (root.querySelector("#saveAccPass") as HTMLButtonElement).click();
    await flushHttpStart();
    ctrl
      .expectOne("/me/password")
      .flush({ error: "bad_password" }, { status: 403, statusText: "Forbidden" });
    await fixture.whenStable();
    expect(root.querySelector("#accPassErr")?.textContent?.trim()).toBe(
      "The current password is wrong."
    );
    expect(bridge.open()).toBe(true);

    fill(root.querySelector("#accOldPass") as HTMLInputElement, "old-pass-123");
    fill(root.querySelector("#accNewPass") as HTMLInputElement, "short");
    await fixture.whenStable();
    (root.querySelector("#saveAccPass") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.passwordForm.newPassword().valid()).toBe(false);
    expect(root.querySelector("#accPassErr")?.textContent?.trim()).toBe(
      "password too short (min 8 chars)"
    );
    ctrl.expectNone("/me/password");
    root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector("#accPassErr")?.classList.contains("is-hidden")).toBe(false);
  });

  it("cancels an in-flight rename when the modal closes and ignores stale completion", async () => {
    const root = await open();
    fill(root.querySelector("#accName") as HTMLInputElement, "Maya R.");
    await fixture.whenStable();
    (root.querySelector("#saveAccName") as HTMLButtonElement).click();
    await flushHttpStart();
    const pending = ctrl.expectOne("/me/name");
    (root.querySelector("#closeAccount") as HTMLButtonElement).click();
    await fixture.whenStable();
    await flushHttpStart();
    expect(pending.cancelled).toBe(true);
    expect(renames).toEqual([]);
    expect(bridge.open()).toBe(false);
    expect(root.querySelector("#accountModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("routes sign-out through the bridge", async () => {
    const root = await open();
    (root.querySelector("#accountSignout") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(signOuts).toBe(1);
    expect(bridge.open()).toBe(false);
  });

  it("has no display-theme picker; Liquid Glass is the sole fixed theme", async () => {
    const root = await open();
    expect(root.querySelector("#appearanceTitle")).toBeNull();
    expect(root.querySelectorAll('input[name="appTheme"]').length).toBe(0);
    expect(root.querySelectorAll(".theme-option").length).toBe(0);
  });

  it("updates email via POST /me/email with re-auth and records pendingEmail", async () => {
    const root = await open();
    expect(root.textContent).toContain("No verified email set");
    (root.querySelector("#saveAccEmail") as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(root.querySelector("#accEmailErr")?.textContent?.trim()).toBe(
      "An email address is required."
    );
    ctrl.expectNone("/me/email");

    fill(root.querySelector("#accEmail") as HTMLInputElement, "Maya@Example.CO");
    fill(root.querySelector("#accEmailPass") as HTMLInputElement, "pw-123456");
    await fixture.whenStable();
    (root.querySelector("#saveAccEmail") as HTMLButtonElement).click();
    await flushHttpStart();
    const req = ctrl.expectOne("/me/email");
    expect(req.request.method).toBe("POST");
    expect(req.request.withCredentials).toBe(true);
    expect(req.request.body).toEqual({
      email: "maya@example.co",
      password: "pw-123456",
    });
    req.flush({
      ok: true,
      pendingEmail: "maya@example.co",
      message: "Check your new email address for a verification link.",
    });
    await fixture.whenStable();
    expect(bridge.profile()?.pendingEmail).toBe("maya@example.co");
    expect(root.querySelector("#accEmailStatus")?.textContent).toContain("verification link");
    expect(root.textContent).toContain("Pending verification: maya@example.co");
    expect(bridge.open()).toBe(true);
  });
});
