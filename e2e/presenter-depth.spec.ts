// Browser coverage: live quality presets from unified presenter bar,
// 1-to-1 Option B hand-over (single presenter, no switcher), audience
// popovers and capture constraints.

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
  password: string,
  captureMedia = false
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  if (captureMedia) {
    await page.addInitScript(() => {
      const w = window as unknown as Record<string, unknown>;
      w["__displayCalls"] = [];
      w["__trackApplyCalls"] = [];
      const md = navigator.mediaDevices;
      if (md && typeof md.getDisplayMedia === "function") {
        const orig = md.getDisplayMedia.bind(md);
        md.getDisplayMedia = (constraints?: DisplayMediaStreamOptions) => {
          (w["__displayCalls"] as unknown[]).push(constraints ?? null);
          return orig(constraints);
        };
      }
      const proto = window.MediaStreamTrack?.prototype;
      if (proto && typeof proto.applyConstraints === "function") {
        const orig = proto.applyConstraints;
        proto.applyConstraints = function (constraints?: MediaTrackConstraints) {
          (w["__trackApplyCalls"] as unknown[]).push(constraints ?? null);
          return orig.call(this, constraints);
        };
      }
    });
  }
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, errors, close: () => context.close() };
}

async function waitForScope(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { scopeOf: Map<string, Set<string>>; meId: string | null };
          };
          return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
        }),
      { timeout: 15_000 }
    )
    .toBeGreaterThanOrEqual(2);
}

async function wakeStage(page: Page): Promise<void> {
  await page.locator("#presenterStage").dispatchEvent("pointermove");
  await page.waitForTimeout(20);
}

test("quality presets, 1-to-1 Option B hand-over and single-presenter Spotlight stage", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const password = "Present-pass-12";
  const aUser = `presa${suffix}`;
  const bUser = `presb${suffix}`;
  const cUser = `presc${suffix}`;
  const aName = "Share A";
  const bName = "Share B";
  const cName = "Share C";
  for (const [user, name] of [
    [aUser, aName],
    [bUser, bName],
    [cUser, cName],
  ] as const) {
    expect((await signupViaApi(server.baseUrl, user, password, name)).status).toBe(200);
  }

  test.setTimeout(180_000);
  const a = await enterOffice(browser, aUser, password, true);
  const b = await enterOffice(browser, bUser, password);
  const c = await enterOffice(browser, cUser, password);
  try {
    await waitForScope(a.page);
    await waitForScope(b.page);
    await waitForScope(c.page);

    // -- 1-click start → live quality switcher in unified presenter bar ----
    await a.page.click("#dockShareBtn");
    const previewA = a.page.locator("#sharePreview");
    await expect(previewA).toBeVisible({ timeout: 20_000 });
    await expect(a.page.locator("#presenterPill")).toBeVisible();
    await expect(a.page.locator("#dockShareQualityBtn")).toContainText("720p");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const calls = (window as unknown as Record<string, unknown>)["__displayCalls"] as Array<{
            video?: Record<string, unknown>;
          }>;
          return calls[0]?.video ?? null;
        })
      )
      .toMatchObject({ frameRate: { max: 15 }, height: { max: 720 }, width: { max: 1280 } });

    // Local presenter bar audience popover names the two scope peers watching.
    await a.page.click("#dockShareAudienceBtn");
    await expect(a.page.locator("#dockShareAudiencePopover")).toBeVisible();
    await expect(a.page.locator("#dockShareAudiencePopover")).toContainText(bName);
    await expect(a.page.locator("#dockShareAudiencePopover")).toContainText(cName);
    await a.page.click("#dockShareAudienceBtn");

    // Switch to Sharp while live via presenter bar popover: persisted + applied.
    await a.page.click("#dockShareQualityBtn");
    await expect(a.page.locator("#dockPresenterQualityPopover")).toBeVisible();
    await expect(a.page.locator("#dockLiveQuality-balanced")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await a.page.click("#dockLiveQuality-sharp");
    await expect(a.page.locator("#dockShareQualityBtn")).toContainText("1080p");
    await expect(a.page.locator("#toasts")).toContainText("Screen-share quality: Sharp");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const raw = localStorage.getItem("voffice.share-prefs.v1");
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
          return parsed?.quality ?? null;
        })
      )
      .toBe("sharp");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const calls = (window as unknown as Record<string, unknown>)[
            "__trackApplyCalls"
          ] as Array<Record<string, unknown>>;
          return calls.at(-1) ?? null;
        })
      )
      .toMatchObject({
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { max: 24 },
      });

    // -- viewer popover + first remote Spotlight stage (no multi-presenter chrome)
    const stageOnB = b.page.locator("#presenterStage");
    const stageOnC = c.page.locator("#presenterStage");
    await expect(stageOnB).toBeVisible({ timeout: 20_000 });
    await expect(stageOnC).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("#presenterName")).toHaveText(aName);
    await wakeStage(b.page);
    await b.page.click("#presenterAudience");
    await expect(b.page.locator("#presenterViewers")).toBeVisible();
    await expect(b.page.locator("#presenterViewers")).toContainText(cName);
    await expect(b.page.locator("#presenterViewers")).toContainText(bName);
    await b.page.keyboard.press("Escape");
    await expect(b.page.locator("#presenterViewers")).toHaveCount(0);
    await expect(c.page.locator("#presenterSwitcher")).toHaveCount(0);
    await expect(c.page.locator(".presenter-tab")).toHaveCount(0);

    // -- B asks to take over: leave Theater to the live mini tile, then dock CTA --
    await b.page.keyboard.press("Escape");
    await expect(stageOnB).toHaveClass(/is-mini-tile/);
    await b.page.click("#dockShareBtn");
    await expect(b.page.locator("#shareStartPopover")).toBeVisible();
    await expect(b.page.locator("#shareStartPrimary")).toHaveText("Ask to take over");
    await b.page.click("#shareStartPrimary");
    await expect(b.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(b.page.locator("#dockSharePending")).toBeVisible();
    await expect(b.page.locator("#dockSharePending")).toContainText("Waiting for");
    await expect(b.page.locator("#toasts")).toContainText("Asked the presenter to let you share");

    // -- A sees "wants to present" + Hand over/Decline above the dock; approval keeps A live
    const promptRow = a.page.locator("#dockShareRequests .dock-banner-row");
    await expect(promptRow).toBeVisible({ timeout: 10_000 });
    await expect(promptRow).toContainText(`${bName} wants to present`);
    await promptRow.locator(".primary").click();
    await expect(promptRow).toHaveCount(0);
    await expect(a.page.locator("#toasts")).toContainText(`Allowed ${bName} to present`);
    // Option B: the approving presenter stays live while B's grant is pending.
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(stageOnC).toBeVisible();

    // Approval banner prompts B (no auto capture); clicking Start sharing
    // starts capture immediately with browser user gesture.
    await expect(b.page.locator("#dockShareApproved")).toBeVisible({ timeout: 10_000 });
    await expect(b.page.locator("#dockShareApproved")).toContainText("Your turn to share");
    await expect(b.page.locator("#toasts")).toContainText(
      "Approved to present — click Share to start"
    );
    await expect(b.page.locator("#shareBtn")).toHaveAttribute(
      "aria-label",
      /Your turn — click to start sharing/
    );
    await b.page.locator("#dockShareApproved .primary").click();
    await expect(b.page.locator("#sharePreview")).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("#dockShareApproved")).toHaveCount(0);
    await expect(b.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");

    // Option B atomic swap-on-start: A is stopped by HandedOver, B is now the
    // sole presenter, and no multi-presenter switcher exists anywhere.
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/, { timeout: 20_000 });
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#toasts")).toContainText(`Handed screen share over to ${bName}`);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute(
      "aria-label",
      `Ask ${bName} to take over`
    );
    await expect(c.page.locator("#presenterName")).toHaveText(bName, { timeout: 20_000 });
    await expect(stageOnC).toBeVisible();
    await expect(c.page.locator("#presenterSwitcher")).toHaveCount(0);
    await wakeStage(c.page);
    await c.page.click("#presenterAudience");
    await expect(c.page.locator("#presenterViewers")).toContainText(aName);
    await expect(c.page.locator("#presenterViewers")).toContainText(cName);
    await c.page.keyboard.press("Escape");

    // B is now the sole presenter: its remote stage of A tears down and its
    // local audience popover names A and C.
    await expect(stageOnB).toHaveClass(/is-hidden/, { timeout: 20_000 });
    await b.page.click("#dockShareAudienceBtn");
    await expect(b.page.locator("#dockShareAudiencePopover")).toContainText(aName);
    await expect(b.page.locator("#dockShareAudiencePopover")).toContainText(cName);

    // B stops: every viewer stage tears down cleanly and no one is presenting.
    await b.page.click("#dockShareStopBtn");
    await expect(b.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(stageOnC).toHaveClass(/is-hidden/, { timeout: 20_000 });
    await expect(stageOnB).toHaveClass(/is-hidden/);
    await expect
      .poll(() =>
        c.page.evaluate(
          () => (document.getElementById("presenterVideo") as HTMLVideoElement).srcObject
        )
      )
      .toBeNull();
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-label", "Share your screen");

    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
    expect(c.errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
    await c.close();
  }
});
