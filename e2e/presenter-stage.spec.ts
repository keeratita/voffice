// Browser gate: Gather-style presenter stage usability — 1-click sharing,
// Auto-Spotlight theater view, Fit/zoom ladder, fullscreen entry/Escape exit,
// minimize to live clickable mini video tile preserving the live stream,
// unified bottom presenter bar Switch/Stop controls, and Option B takeover
// request/decline flow.

import { type Browser, expect, type Page, test } from "@playwright/test";
import { loginViaUi, signupViaApi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function enterOffice(
  browser: Browser,
  username: string,
  password: string
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, errors, close: () => context.close() };
}

async function wakeStage(page: Page): Promise<void> {
  await page.locator("#presenterStage").dispatchEvent("pointermove");
  await page.waitForTimeout(20);
}

test("presenter stage Spotlight, live mini tile, zoom, fullscreen, Switch/Stop and takeover decline", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `stagea${suffix}`;
  const userB = `stageb${suffix}`;
  const password = "Stage-pass-12";
  expect((await signupViaApi(server.baseUrl, userA, password, "Voice A")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, "Voice B")).status).toBe(200);

  test.setTimeout(120_000);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    // Both spawn inside West Lounge → server opens the shared voice scope.
    for (const side of [a, b]) {
      await expect
        .poll(
          () =>
            side.page.evaluate(() => {
              const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
                state: { meId?: string | null; scopeOf: Map<string, Set<string>> };
              };
              return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
            }),
          { timeout: 15_000 }
        )
        .toBeGreaterThanOrEqual(1);
    }
    await expect(a.page.locator("#dockShareBtn")).toHaveAttribute("aria-disabled", "false");
    await expect(b.page.locator("#dockShareBtn")).toHaveAttribute("aria-disabled", "false");

    // A starts sharing in 1 click → unified bottom presenter bar + sleek live preview.
    await a.page.click("#dockShareBtn");
    await expect(a.page.locator("#shareStartPopover")).toHaveCount(0);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#presenterPill")).toBeVisible();
    await expect(a.page.locator("#dockShareAudienceBtn")).toContainText("1 watching");
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect(a.page.locator("#sharePreviewAudience")).toContainText(
      "Visible to 1 in West Lounge"
    );
    await expect(a.page.locator("#shareStop")).toBeVisible();
    await expect(a.page.locator("#shareReplace")).toBeVisible();
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement | null;
          return v?.srcObject instanceof MediaStream && v.videoWidth > 0;
        })
      )
      .toBe(true);

    // B auto-opens in Spotlight theater view with presenter name & audience pill.
    const stage = b.page.locator("#presenterStage");
    await expect(stage).toBeVisible({ timeout: 20_000 });
    await expect(stage).toHaveAttribute("aria-hidden", "false");
    await expect(stage).toHaveAttribute("aria-label", "Screen share");
    await expect(stage).toHaveClass(/is-focused/);
    await expect(b.page.locator("body")).toHaveClass(/is-stage-focus/);
    await expect(b.page.locator("#presenterName")).toHaveText("Voice A");
    await expect(b.page.locator("#presenterLabel")).toHaveText("Voice A is sharing their screen");
    await expect(b.page.locator("#presenterAudience")).toContainText(
      "You are watching · West Lounge"
    );
    await expect(stage).toHaveAttribute("data-minimized", "false");
    await expect(stage).toHaveAttribute("data-zoom", "fit");
    await expect(b.page.locator("#presenterFit")).toHaveAttribute("aria-pressed", "true");
    await expect(b.page.locator("#presenterZoomReadout")).toHaveText("Fit");
    await expect(b.page.locator("#presenterZoomIn")).toBeVisible();
    await expect
      .poll(
        () =>
          b.page.evaluate(() => {
            const v = document.getElementById("presenterVideo") as HTMLVideoElement | null;
            return v?.srcObject instanceof MediaStream && v.videoWidth > 0;
          }),
        { timeout: 20_000 }
      )
      .toBe(true);

    // Zoom ladder: Fit → 100% pins intrinsic video pixels → 125% scales them;
    // Fit resets and clears inline sizing.
    await wakeStage(b.page);
    await b.page.click("#presenterZoomIn");
    await expect(stage).toHaveAttribute("data-zoom", "100");
    await expect(b.page.locator("#presenterZoomReadout")).toHaveText("100%");
    await expect(b.page.locator("#presenterFit")).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() =>
        b.page.evaluate(() => {
          const v = document.getElementById("presenterVideo") as HTMLVideoElement;
          return v.style.width === `${v.videoWidth}px` && v.videoWidth > 0;
        })
      )
      .toBe(true);
    await wakeStage(b.page);
    await b.page.click("#presenterZoomIn");
    await expect(stage).toHaveAttribute("data-zoom", "125");
    await expect(b.page.locator("#presenterZoomReadout")).toHaveText("125%");
    await expect
      .poll(() =>
        b.page.evaluate(() => {
          const v = document.getElementById("presenterVideo") as HTMLVideoElement;
          return (
            v.style.width === `${Math.round((v.videoWidth * 125) / 100)}px` && v.videoWidth > 0
          );
        })
      )
      .toBe(true);
    await expect(b.page.locator("#presenterZoomOut")).toBeEnabled();
    await expect(b.page.locator("#presenterZoomIn")).toBeEnabled();
    await wakeStage(b.page);
    await b.page.click("#presenterFit");
    await expect(stage).toHaveAttribute("data-zoom", "fit");
    await expect(b.page.locator("#presenterFit")).toHaveAttribute("aria-pressed", "true");
    await expect(b.page.locator("#presenterZoomOut")).toBeDisabled();
    expect(
      await b.page.evaluate(
        () => (document.getElementById("presenterVideo") as HTMLVideoElement).style.width
      )
    ).toBe("");

    // Fullscreen entry (user gesture), state + Escape exits back to Spotlight.
    await wakeStage(b.page);
    await b.page.click("#presenterFullscreen");
    await expect
      .poll(() => b.page.evaluate(() => document.fullscreenElement?.id ?? null))
      .toBe("presenterStage");
    await expect(stage).toHaveAttribute("data-fullscreen", "true");
    await expect(b.page.locator("#presenterFullscreen")).toHaveAttribute("aria-pressed", "true");
    await expect(b.page.locator("#presenterFullscreen")).toHaveAttribute(
      "aria-label",
      "Exit full screen"
    );
    await b.page.keyboard.press("Escape");
    await expect
      .poll(() => b.page.evaluate(() => document.fullscreenElement?.id ?? null))
      .toBeNull();
    await expect(stage).toHaveAttribute("data-fullscreen", "false");
    await expect(stage).not.toHaveClass(/is-minimized/);
    await expect(stage).toBeVisible();

    // Stash the video node + stream to prove minimize/restore preserves both.
    await b.page.evaluate(() => {
      const v = document.getElementById("presenterVideo") as HTMLVideoElement;
      const w = window as unknown as Record<string, unknown>;
      w["__presenterVideoNode"] = v;
      w["__presenterStream"] = v.srcObject;
    });
    const beforeMinTime = await b.page.evaluate(
      () => (document.getElementById("presenterVideo") as HTMLVideoElement).currentTime
    );

    // Keyboard: focus Map (#presenterMinimize) + Enter → live mini video tile.
    await b.page.locator("#presenterMinimize").focus();
    await b.page.keyboard.press("Enter");
    await expect(stage).toHaveClass(/is-minimized/);
    await expect(stage).toHaveClass(/is-mini-tile/);
    await expect(stage).toHaveAttribute("data-minimized", "true");
    await expect(b.page.locator("#presenterRestore")).toBeVisible();
    await expect(b.page.locator("#presenterRestore")).toBeFocused();
    await expect(b.page.locator("#presenterMinimize")).toHaveCount(0);
    await b.page.waitForTimeout(300);
    const minimized = await b.page.evaluate(() => {
      const v = document.getElementById("presenterVideo") as HTMLVideoElement;
      const w = window as unknown as Record<string, unknown>;
      const rect = v.getBoundingClientRect();
      return {
        sameNode: v === w["__presenterVideoNode"],
        sameStream: v.srcObject === w["__presenterStream"],
        width: v.videoWidth,
        renderedW: rect.width,
        renderedH: rect.height,
        currentTime: v.currentTime,
        paused: v.paused,
        viewportHidden: document.getElementById("presenterViewport")?.getAttribute("aria-hidden"),
      };
    });
    expect(minimized.sameNode).toBe(true);
    expect(minimized.sameStream).toBe(true);
    expect(minimized.width).toBeGreaterThan(0);
    expect(minimized.renderedW).toBeGreaterThan(150);
    expect(minimized.renderedH).toBeGreaterThan(80);
    expect(minimized.paused).toBe(false);
    expect(minimized.currentTime).toBeGreaterThan(beforeMinTime);
    expect(minimized.viewportHidden).toBe("false");

    // Clicking the live mini video tile directly expands straight back to Spotlight.
    await b.page.click("#presenterViewport");
    await expect(stage).not.toHaveClass(/is-minimized/);
    await expect(stage).toHaveClass(/is-focused/);
    await expect(stage).toHaveAttribute("data-minimized", "false");
    await expect(b.page.locator("#presenterMinimize")).toBeFocused();
    const restored = await b.page.evaluate(() => {
      const v = document.getElementById("presenterVideo") as HTMLVideoElement;
      const w = window as unknown as Record<string, unknown>;
      return {
        sameNode: v === w["__presenterVideoNode"],
        sameStream: v.srcObject === w["__presenterStream"],
        width: v.videoWidth,
      };
    });
    expect(restored).toEqual({ sameNode: true, sameStream: true, width: expect.any(Number) });
    expect(restored.width).toBeGreaterThan(0);

    // A's Switch button in the unified presenter bar swaps capture seamlessly.
    await a.page.evaluate(() => {
      const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      (window as unknown as Record<string, unknown>)["__preReplaceStream"] = v.srcObject;
    });
    await a.page.click("#dockShareReplaceBtn");
    await expect(a.page.locator("#toasts")).toContainText("Screen share replaced");
    await expect
      .poll(
        () =>
          a.page.evaluate(() => {
            const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
            const before = (window as unknown as Record<string, unknown>)["__preReplaceStream"];
            return v.srcObject instanceof MediaStream && v.srcObject !== before && v.videoWidth > 0;
          }),
        { timeout: 20_000 }
      )
      .toBe(true);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(
        () =>
          b.page.evaluate(() => {
            const v = document.getElementById("presenterVideo") as HTMLVideoElement;
            return v.srcObject instanceof MediaStream && v.videoWidth > 0 && !v.paused;
          }),
        { timeout: 20_000 }
      )
      .toBe(true);

    // Explicit Stop sharing cleans both the preview, dock bar and remote stage.
    await a.page.click("#dockShareStopBtn");
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#presenterPill")).toHaveCount(0);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(stage).toHaveClass(/is-hidden/);
    await expect(stage).toHaveAttribute("aria-hidden", "true");
    await expect
      .poll(() =>
        b.page.evaluate(
          () => (document.getElementById("presenterVideo") as HTMLVideoElement).srcObject
        )
      )
      .toBeNull();
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { shareLive: boolean };
          };
          return h.state.shareLive;
        })
      )
      .toBe(false);

    // Request-to-present (Option B): B shares in 1 click; A sees B's Spotlight
    // stage and clicking Take over asks B instead of hijacking.
    const stageOnA = a.page.locator("#presenterStage");
    await b.page.click("#dockShareBtn");
    await expect(stageOnA).toBeVisible({ timeout: 20_000 });
    await expect(stageOnA).toHaveAttribute("data-minimized", "false");
    await expect(stageOnA).toHaveAttribute("aria-hidden", "false");
    await expect(a.page.locator("#presenterName")).toHaveText("Voice B");
    await expect(b.page.locator("#sharePreview")).toBeVisible();
    // Theater hides the map dock; Esc returns to the live mini tile before asking to take over.
    await a.page.keyboard.press("Escape");
    await expect(stageOnA).toHaveClass(/is-mini-tile/);
    await a.page.click("#dockShareBtn");
    await expect(a.page.locator("#shareStartPopover")).toBeVisible();
    await expect(a.page.locator("#shareStartPrimary")).toHaveText("Ask to take over");
    await a.page.click("#shareStartPrimary");
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#dockSharePending")).toBeVisible();
    await expect(a.page.locator("#toasts")).toContainText("Asked the presenter to let you share");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { shareLive: boolean };
          };
          return h.state.shareLive;
        })
      )
      .toBe(false);

    // B (presenting) gets A's prompt right above the dock and declines it.
    const promptRow = b.page.locator("#dockShareRequests .dock-banner-row");
    await expect(promptRow).toBeVisible({ timeout: 10_000 });
    await expect(promptRow).toContainText("Voice A");
    await promptRow.getByRole("button", { name: /Decline/ }).click();
    await expect(b.page.locator("#dockShareRequests")).toHaveCount(0);
    await expect(a.page.locator("#toasts")).toContainText("Your screen-share request was declined");
    await expect(a.page.locator("#dockSharePending")).toHaveCount(0);
    await expect(a.page.locator("#dockShareApproved")).toHaveCount(0);
    // The active presenter's stage is untouched on A and B keeps sharing.
    await expect(stageOnA).toBeVisible();
    await expect(b.page.locator("#sharePreview")).toBeVisible();
    await expect(b.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");

    // B stops; A's viewer stage tears down cleanly too.
    await b.page.click("#dockShareStopBtn");
    await expect(b.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(stageOnA).toHaveClass(/is-hidden/);
    await expect
      .poll(() =>
        a.page.evaluate(
          () => (document.getElementById("presenterVideo") as HTMLVideoElement).srcObject
        )
      )
      .toBeNull();
    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});
