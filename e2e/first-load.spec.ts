// First-load page browser gate: required-asset progress with no login flash,
// then the cookie-backed sign-in check, handing off either to the office
// (authenticated reload, live connection ready) or the login dialog (guest).

import { expect, type Route, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  holdRoute,
  loginViaUi,
  startTestServer,
  type TestServer,
  waitForVoffice,
} from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

interface Handle {
  state: { meId: string | null };
  conn: { isLive(): boolean };
}

test("first load: assets load behind the lighting page, sign-in is checked, then guests get the login dialog", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const mapHold = await holdRoute(page, "**/maps/office.json");
  const meHold = await holdRoute(page, "**/me");

  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await mapHold.seen;
    const loading = page.locator("#bootLoading");
    await expect(loading).toBeVisible({ timeout: 10_000 });

    // Required assets are loading; the login dialog is NOT rendered.
    await expect(loading).toHaveAttribute("data-phase", "assets");
    expect(await loading.getAttribute("aria-busy")).toBeNull();
    expect(await loading.evaluate((el) => getComputedStyle(el).zIndex)).toBe("90");
    await expect(page.locator("#bootLoadingStatus")).toContainText("Loading the office…");
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#loginForm")).toHaveCount(0);
    await expect(page.locator("#bootLoading .boot-loading-window")).toHaveCount(4);
    await expect(
      page.locator('#bootLoading .boot-loading-stage[data-stage="map"]')
    ).toHaveAttribute("data-state", "pending");
    await expect(
      page.locator('#bootLoading .boot-loading-stage[data-stage="map"]')
    ).toHaveAttribute("aria-label", "Floor plan: loading");
    const initialVisuals = await page.evaluate(() => ({
      windowOpacity: getComputedStyle(
        document.querySelector("#bootLoading .boot-loading-window")!,
        "::after"
      ).opacity,
      doorBackground: getComputedStyle(document.querySelector("#bootLoading .boot-loading-door")!)
        .backgroundColor,
    }));
    expect(initialVisuals).toEqual({
      windowOpacity: "0",
      doorBackground: "rgb(15, 26, 35)",
    });
    // Ordering contract: `/me` must not be requested while required assets are unresolved.
    expect(meHold.count()).toBe(0);

    // Release assets: required stages finish, then `/me` is held in flight.
    mapHold.release();
    await meHold.seen;
    expect(meHold.count()).toBe(1);
    await expect(loading).toHaveAttribute("data-phase", "session", { timeout: 15_000 });
    // Checking sign-in; windows are lit and the login dialog is still hidden.
    await expect(page.locator("#bootLoadingStatus")).toHaveText("Checking your sign-in…");
    await expect(page.locator("#bootLoading .boot-loading-window.lit")).toHaveCount(4);
    await expect(page.locator("#bootLoading .boot-loading-door")).toHaveClass(/checking/);
    await expect(
      page.locator('#bootLoading .boot-loading-stage[data-stage="map"]')
    ).toHaveAttribute("aria-label", "Floor plan: ready");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            getComputedStyle(
              document.querySelector("#bootLoading .boot-loading-window.lit")!,
              "::after"
            ).opacity
        )
      )
      .toBe("1");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            getComputedStyle(document.querySelector("#bootLoading .boot-loading-door")!)
              .backgroundColor
        )
      )
      .toBe("rgb(201, 151, 62)");
    await expect(loading).toBeVisible();
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#loginForm")).toHaveCount(0);

    // No cookie → 401 from `/me` hands off to the login dialog.
    meHold.release();
    await expect(page.locator("#lobby")).toBeVisible({ timeout: 15_000 });
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("aria-hidden", "true");
    await expect(loading).toHaveAttribute("data-phase", "done");
    await expect(page.locator("#loginForm")).toBeVisible();
    await expect(page.locator("#loginUser")).toBeFocused();
    expect(await page.locator("#loginForm").isVisible()).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    mapHold.release();
    meHold.release();
    await context.close();
  }
});

test("first load: an authenticated reload checks /me behind the page, opens a live office without a login flash, and signs out straight to the lobby", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await waitForVoffice(page);
  await expect(page.locator("#office")).toBeVisible();

  const meHold = await holdRoute(page, "**/me");
  // Record whether the login dialog was ever visible during the reload.
  await page.addInitScript(() => {
    const w = window as unknown as { __loginDialogEverVisible?: boolean };
    w.__loginDialogEverVisible = false;
    const check = () => {
      const lobby = document.getElementById("lobby");
      const form = document.getElementById("loginForm");
      if (lobby && form && !lobby.classList.contains("is-hidden")) {
        w.__loginDialogEverVisible = true;
      }
    };
    const start = () => {
      check();
      const observer = new MutationObserver(check);
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["class"],
      });
    };
    if (document.body) start();
    else document.addEventListener("DOMContentLoaded", start, { once: true });
  });

  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await meHold.seen;
    expect(meHold.count()).toBe(1);
    const loading = page.locator("#bootLoading");
    await expect(loading).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveAttribute("data-phase", "session", { timeout: 15_000 });
    await expect(page.locator("#bootLoadingStatus")).toHaveText("Checking your sign-in…");
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#loginForm")).toHaveCount(0);

    meHold.release();
    await expect(page.locator("#office")).toBeVisible({ timeout: 15_000 });
    await expect(loading).toBeHidden();
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#meName")).toHaveText(ADMIN_USER);
    // Displaying the office means joining the live space, ready for others.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const h = (window as unknown as { __voffice?: Handle }).__voffice;
            return !!h?.state.meId && h.conn.isLive();
          }),
        { timeout: 15_000 }
      )
      .toBe(true);
    expect(
      await page.evaluate(
        () => (window as unknown as { __loginDialogEverVisible?: boolean }).__loginDialogEverVisible
      )
    ).toBe(false);

    // Restored-session sign-out returns directly to the lobby: no gate replay,
    // no second `/me`, office hidden, login dialog focused.
    await page.click("#accountBtn");
    await expect(page.locator("#accountModal")).toBeVisible();
    await page.click("#accountSignout");
    await expect(page.locator("#lobby")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#loginUser")).toBeFocused();
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("aria-hidden", "true");
    await expect(loading).toHaveAttribute("data-phase", "done");
    expect(meHold.count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    meHold.release();
    await context.close();
  }
});

test("first load: a critical asset failure replaces the loading page with the fallback, skips /me, and Retry recovers", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  let meRequests = 0;
  await page.route("**/me", (route) => {
    meRequests += 1;
    return route.continue();
  });
  const abortMap = (route: Route) => route.abort();
  await page.route("**/maps/office.json", abortMap);
  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await expect(page.locator("#bootFallback")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#bootFallbackRetry")).toBeFocused();
    const loading = page.locator("#bootLoading");
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("data-phase", "done");
    const state = await page.evaluate(() => ({
      loadingHidden: document.getElementById("bootLoading")?.classList.contains("is-hidden"),
      loadingAriaHidden: document.getElementById("bootLoading")?.getAttribute("aria-hidden"),
      loadingPhase: document.getElementById("bootLoading")?.getAttribute("data-phase"),
      loadingBusy: document.getElementById("bootLoading")?.hasAttribute("aria-busy"),
      lobbyHidden: document.getElementById("lobby")?.classList.contains("is-hidden"),
      hasLoginForm: !!document.getElementById("loginForm"),
      reason: document.getElementById("bootFallback")?.getAttribute("data-reason"),
    }));
    expect(state).toEqual({
      loadingHidden: true,
      loadingAriaHidden: "true",
      loadingPhase: "done",
      loadingBusy: false,
      lobbyHidden: true,
      hasLoginForm: false,
      reason: "map",
    });
    expect(meRequests).toBe(0);

    // Remove the simulated failure and activate the focused Retry: the page
    // reloads, boots normally, and hands a guest to the focused login dialog.
    await page.unroute("**/maps/office.json", abortMap);
    await page.locator("#bootFallbackRetry").click();
    await expect(page.locator("#loginUser")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#bootFallback")).toBeHidden();
    await expect(loading).toBeHidden();
    expect(meRequests).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("first load: an unavailable /me check shows the recoverable fallback instead of silently treating the user as logged out", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let failOnce = true;
  await page.route("**/me", (route) => {
    if (failOnce) {
      failOnce = false;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "unavailable" }),
      });
    }
    return route.continue();
  });
  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    const fallback = page.locator("#bootFallback");
    await expect(fallback).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#bootFallbackRetry")).toBeFocused();
    const loading = page.locator("#bootLoading");
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("aria-hidden", "true");
    await expect(loading).toHaveAttribute("data-phase", "done");
    await expect(fallback).toHaveAttribute("data-reason", "session");
    await expect(page.locator("#bootFallbackMessage")).toContainText("couldn't check your sign-in");
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#loginForm")).toHaveCount(0);

    // Retry reloads; `/me` now reaches the real server's 401 and the lobby
    // appears focused without replaying a visible loader on the stale page.
    await page.locator("#bootFallbackRetry").click();
    await expect(page.locator("#loginUser")).toBeVisible({ timeout: 20_000 });
    await expect(fallback).toBeHidden();
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("data-phase", "done");
  } finally {
    await context.close();
  }
});

test("first load: a stalled /me check is bounded by the 8 s timeout and Retry recovers", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  let stallFirst = true;
  await page.route("**/me", async (route) => {
    if (stallFirst) {
      stallFirst = false;
      await new Promise<void>((resolve) => setTimeout(resolve, 12_000));
    }
    try {
      await route.continue();
    } catch {
      // The request was abandoned when the test navigated/closed.
    }
  });
  try {
    const started = Date.now();
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    const fallback = page.locator("#bootFallback");
    await expect(fallback).toBeVisible({ timeout: 20_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(8000);
    await expect(page.locator("#bootFallbackRetry")).toBeFocused();
    const loading = page.locator("#bootLoading");
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("data-phase", "done");
    await expect(fallback).toHaveAttribute("data-reason", "session");
    await expect(page.locator("#bootFallbackMessage")).toContainText("couldn't check your sign-in");
    await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
    await expect(page.locator("#loginForm")).toHaveCount(0);

    await page.locator("#bootFallbackRetry").click();
    await expect(page.locator("#loginUser")).toBeVisible({ timeout: 20_000 });
    await expect(fallback).toBeHidden();
    await expect(loading).toBeHidden();
    await expect(loading).toHaveAttribute("data-phase", "done");
  } finally {
    await context.close();
  }
});

test("first load: the loader fits phone/short viewports, keeps focus off the lobby, and obeys reduced motion", async ({
  browser,
}) => {
  const scenarios = [
    {
      viewport: { width: 375, height: 667 },
      reduced: true,
      hideBuilding: false,
    },
    {
      viewport: { width: 667, height: 375 },
      reduced: false,
      hideBuilding: true,
    },
  ] as const;
  for (const scenario of scenarios) {
    const context = await browser.newContext({
      viewport: scenario.viewport,
      ...(scenario.reduced ? { reducedMotion: "reduce" as const } : {}),
    });
    const page = await context.newPage();
    const mapHold = await holdRoute(page, "**/maps/office.json");
    const meHold = await holdRoute(page, "**/me");
    try {
      await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
      await mapHold.seen;
      const loading = page.locator("#bootLoading");
      await expect(loading).toBeVisible({ timeout: 10_000 });
      const metrics = await page.evaluate(() => {
        const loader = document.getElementById("bootLoading")!;
        const building = loader.querySelector(".boot-loading-building")!;
        const windowStyle = getComputedStyle(
          loader.querySelector(".boot-loading-window")!,
          "::after"
        );
        const wordmark = getComputedStyle(loader.querySelector(".wordmark span")!);
        const active = document.activeElement as HTMLElement | null;
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          buildingDisplay: getComputedStyle(building).display,
          windowTransition: windowStyle.transitionDuration,
          wordmarkAnimation: wordmark.animationName,
          focusInLobby: !!active?.closest("#lobby"),
          focusInLoader: !!active?.closest("#bootLoading"),
          ariaBusy: loader.hasAttribute("aria-busy"),
        };
      });
      expect(metrics.overflow).toBeLessThanOrEqual(0);
      expect(metrics.focusInLobby).toBe(false);
      expect(metrics.focusInLoader).toBe(false);
      expect(metrics.ariaBusy).toBe(false);
      expect(metrics.buildingDisplay === "none").toBe(scenario.hideBuilding);
      if (scenario.reduced) {
        expect(metrics.windowTransition).toBe("0s");
        expect(metrics.wordmarkAnimation).toBe("none");
      }
      mapHold.release();
      await meHold.seen;
      meHold.release();
      await expect(page.locator("#loginUser")).toBeVisible({ timeout: 15_000 });
    } finally {
      mapHold.release();
      meHold.release();
      await context.close();
    }
  }
});
