import { computed, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./app";
import { BOOT_FALLBACK_BRIDGE, BootFallbackBridge } from "./boot-fallback-bridge";
import { BOOT_LOADING_BRIDGE, BootLoadingBridge } from "./boot-loading-bridge";
import { type BootResult, VOFFICE_BOOT } from "./boot-token";
import { type AuthProfile, LOBBY_BRIDGE, LobbyBridge } from "./lobby-bridge";
import { readStoredResetToken, storeResetToken } from "./reset-link";
import { type SessionProfile, SessionService } from "./services/session.service";

async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("App shell (zoneless TestBed spike + first-load gate)", () => {
  const boot = vi.fn<() => Promise<BootResult | void>>();
  const restore = vi.fn();
  const clear = vi.fn();
  const failureSummary = vi.fn<() => { status: number; error: string } | null>(() => null);
  const profile = signal<SessionProfile | null>(null);
  const settled = signal(false);
  const unavailable = signal(false);
  let bridge: LobbyBridge;
  let loading: BootLoadingBridge;
  let fallback: BootFallbackBridge;

  beforeEach(async () => {
    sessionStorage.clear();
    boot.mockReset();
    boot.mockResolvedValue({ ok: true });
    restore.mockClear();
    clear.mockClear();
    failureSummary.mockReset();
    failureSummary.mockReturnValue(null);
    clear.mockImplementation(() => {
      profile.set(null);
      settled.set(false);
      unavailable.set(false);
    });
    profile.set(null);
    settled.set(false);
    unavailable.set(false);
    bridge = new LobbyBridge();
    loading = new BootLoadingBridge();
    fallback = new BootFallbackBridge();
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [
        { provide: VOFFICE_BOOT, useValue: boot },
        { provide: LOBBY_BRIDGE, useValue: bridge },
        { provide: BOOT_LOADING_BRIDGE, useValue: loading },
        { provide: BOOT_FALLBACK_BRIDGE, useValue: fallback },
        {
          provide: SessionService,
          useValue: {
            restore,
            clear,
            failureSummary,
            settled,
            unavailable,
            isAuthenticated: computed(() => profile()?.ok === true),
            profile: { value: () => profile() ?? undefined },
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    fallback.hide();
    sessionStorage.clear();
    TestBed.resetTestingModule();
  });

  it("hides the lobby while loading, then reveals the login dialog when the session check is unauthenticated", async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    const root = fixture.nativeElement as HTMLElement;
    expect(fixture.componentInstance).toBeTruthy();
    expect(boot).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    // While `/me` is in flight the loader stays on top and no login form exists.
    expect(loading.visible()).toBe(true);
    expect(loading.phase()).toBe("session");
    expect(bridge.visible()).toBe(false);
    expect(root.querySelector("#bootLoading")).toBeTruthy();
    expect(root.querySelector("#loginForm")).toBeNull();
    expect(root.querySelector("#bootLoading")?.hasAttribute("aria-busy")).toBe(false);
    expect(root.querySelector("#bootLoadingStatus")?.textContent).toContain(
      "Checking your sign-in"
    );

    // No cookie / 401 → the loader hands off to the login dialog.
    settled.set(true);
    await fixture.whenStable();
    await flush();
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(true);
    expect(root.querySelector("#bootLoading")?.classList.contains("is-hidden")).toBe(true);
    expect(root.querySelector("#loginForm")).toBeTruthy();
    expect(root.querySelector("#loginUser")).toBeTruthy();
  });

  it("routes a restored session profile through the lobby restore handler and shows the office path", async () => {
    const restored: AuthProfile[] = [];
    bridge.registerRestore((p) => restored.push(p));
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(restored).toEqual([]);
    expect(bridge.visible()).toBe(false);
    expect(loading.visible()).toBe(true);

    settled.set(true);
    profile.set({
      ok: true,
      username: "maya",
      name: "Maya R.",
      hue: "hsl(30,55%,45%)",
      isAdmin: true,
    });
    await fixture.whenStable();
    await flush();
    expect(restored).toEqual([
      { name: "Maya R.", hue: "hsl(30,55%,45%)", isAdmin: true, username: "maya" },
    ]);
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(false);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeNull();
  });

  it("routes an unavailable /me check to the fallback alertdialog, not the login dialog", async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(loading.phase()).toBe("session");

    settled.set(true);
    unavailable.set(true);
    await fixture.whenStable();
    await flush();
    const root = fixture.nativeElement as HTMLElement;
    expect(fallback.visible()).toBe(true);
    expect(fallback.reason()).toBe("session");
    expect(fallback.message()).toContain("couldn't check your sign-in");
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(false);
    expect(root.querySelector("#loginForm")).toBeNull();
  });

  it("emits one bounded diagnostic when the /me check is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    failureSummary.mockReturnValue({ status: 503, error: "HttpErrorResponse" });
    try {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      await flush();
      settled.set(true);
      unavailable.set(true);
      await fixture.whenStable();
      await flush();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[boot] session check unavailable", {
        status: 503,
        error: "HttpErrorResponse",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("opens the reset lobby from /reset?token= without restoring the session and strips the token URL", async () => {
    const token = "a".repeat(32);
    history.replaceState(null, "", `/reset?token=${token}`);
    try {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      await flush();
      const root = fixture.nativeElement as HTMLElement;
      expect(restore).not.toHaveBeenCalled();
      expect(bridge.visible()).toBe(true);
      expect(bridge.resetRequested()).toBe(true);
      expect(loading.visible()).toBe(false);
      expect(root.querySelector("#resetForm")?.classList.contains("is-hidden")).toBe(false);
      expect(location.pathname).toBe("/");
      expect(location.search).toBe("");
      expect(readStoredResetToken()).toBe(token);
    } finally {
      history.replaceState(null, "", "/");
      sessionStorage.clear();
    }
  });

  it("reopens the reset form from sessionStorage after a reload with a stripped URL", async () => {
    const token = "d".repeat(32);
    storeResetToken(token);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(restore).not.toHaveBeenCalled();
    expect(bridge.visible()).toBe(true);
    expect(bridge.resetRequested()).toBe(true);
    expect(
      (fixture.nativeElement as HTMLElement)
        .querySelector("#resetForm")
        ?.classList.contains("is-hidden")
    ).toBe(false);
  });

  it("routes critical boot failure results to the fallback and never calls /me", async () => {
    boot.mockResolvedValueOnce({
      ok: false,
      detail: "A required asset failed to load.",
      stage: "map",
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(fallback.visible()).toBe(true);
    expect(fallback.message()).toBe("A required asset failed to load.");
    expect(fallback.reason()).toBe("map");
    expect(restore).not.toHaveBeenCalled();
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(false);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeNull();
  });

  it("routes an unexpected downstream boot rejection to the fallback rather than a dead lobby", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    boot.mockRejectedValueOnce(new Error("assembly failed"));
    try {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      await flush();
      const root = fixture.nativeElement as HTMLElement;
      expect(fallback.visible()).toBe(true);
      expect(fallback.reason()).toBe("unknown");
      expect(fallback.message()).toContain("Something went wrong while opening the office");
      expect(restore).not.toHaveBeenCalled();
      expect(loading.visible()).toBe(false);
      expect(loading.phase()).toBe("done");
      expect(bridge.visible()).toBe(false);
      expect(root.querySelector("#loginForm")).toBeNull();
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("stops the loader and keeps the lobby hidden if the fallback appears while /me is pending", async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(loading.phase()).toBe("session");

    fallback.show("Forced fallback", "unknown", () => {});
    await fixture.whenStable();
    await flush();
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(false);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeNull();
  });

  it("accepts a legacy void-returning boot provider as success", async () => {
    boot.mockResolvedValueOnce(undefined);
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(loading.phase()).toBe("session");
    expect(restore).toHaveBeenCalledTimes(1);
    expect(fallback.visible()).toBe(false);
    settled.set(true);
    await fixture.whenStable();
    await flush();
    expect(bridge.visible()).toBe(true);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeTruthy();
  });

  it("honors a legacy void-returning provider that shows fallback as a side effect", async () => {
    boot.mockImplementationOnce(async () => {
      fallback.show("Legacy asset failure", "map", () => {});
    });
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    expect(fallback.visible()).toBe(true);
    expect(fallback.reason()).toBe("map");
    expect(restore).not.toHaveBeenCalled();
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(false);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeNull();
  });

  it("routes a throwing office restore handler to the fallback after stopping the loader", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    bridge.registerRestore(() => {
      throw new Error("enter office boom");
    });
    try {
      const fixture = TestBed.createComponent(App);
      await fixture.whenStable();
      await flush();
      settled.set(true);
      profile.set({
        ok: true,
        username: "maya",
        name: "Maya R.",
        hue: "hsl(30,55%,45%)",
        isAdmin: false,
      });
      await fixture.whenStable();
      await flush();
      expect(loading.visible()).toBe(false);
      expect(loading.phase()).toBe("done");
      expect(fallback.visible()).toBe(true);
      expect(fallback.reason()).toBe("unknown");
      expect(bridge.visible()).toBe(false);
      expect(consoleError).toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("clears the session read-model on sign-out without reopening the loader", async () => {
    const restored: AuthProfile[] = [];
    bridge.registerRestore((p) => restored.push(p));
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    await flush();
    settled.set(true);
    profile.set({
      ok: true,
      username: "maya",
      name: "Maya R.",
      hue: "hsl(30,55%,45%)",
      isAdmin: false,
    });
    await fixture.whenStable();
    await flush();
    expect(restored).toHaveLength(1);
    expect(clear).not.toHaveBeenCalled();
    expect(loading.visible()).toBe(false);

    bridge.show(); // HUD sign-out path
    await fixture.whenStable();
    await flush();
    expect(clear).toHaveBeenCalledTimes(1);
    expect(loading.visible()).toBe(false);
    expect(loading.phase()).toBe("done");
    expect(bridge.visible()).toBe(true);
    expect(fixture.nativeElement.querySelector("#loginForm")).toBeTruthy();
    expect(restored).toHaveLength(1);
    expect(restore).toHaveBeenCalledTimes(1);
  });
});
