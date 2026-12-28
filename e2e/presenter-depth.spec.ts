// Browser coverage: quality presets, 1-to-1 hand-over
// (single presenter, no switcher), audience names and capture constraints.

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

test("quality presets, 1-to-1 Option B hand-over and single-presenter viewer stage", async ({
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

    // -- quality presets (pre-share popover → live preview) ---------------
    await a.page.click("#shareBtn");
    await expect(a.page.locator("#shareStartPopover")).toBeVisible({ timeout: 10_000 });
    await expect(a.page.locator("#shareStartAudience")).toContainText("West Lounge");
    await expect(a.page.locator("#shareStartPrimary")).toHaveText("Start sharing");
    await a.page.click("#shareStartPrimary");
    const previewA = a.page.locator("#sharePreview");
    await expect(previewA).toBeVisible({ timeout: 20_000 });
    await expect(a.page.locator("#shareQuality")).toBeVisible();
    const qualityButtons = a.page.locator("#shareQuality .share-quality-btn");
    await expect(qualityButtons).toHaveCount(3);
    await expect(a.page.locator("#shareQuality-balanced")).toHaveAttribute("aria-pressed", "true");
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
    // Local preview names the two scope peers who can see the share.
    await expect(a.page.locator("#shareAudienceNames")).toBeVisible();
    await expect(a.page.locator("#shareAudienceNames")).toContainText(bName);
    await expect(a.page.locator("#shareAudienceNames")).toContainText(cName);

    // Switch to Sharp while live: persisted + applied via track constraints.
    await a.page.click("#shareQuality-sharp");
    await expect(a.page.locator("#shareQuality-sharp")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#shareQuality-balanced")).toHaveAttribute("aria-pressed", "false");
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

    // -- viewer lists + first remote stage (no multi-presenter chrome) -----
    const stageOnB = b.page.locator("#presenterStage");
    const stageOnC = c.page.locator("#presenterStage");
    await expect(stageOnB).toBeVisible({ timeout: 20_000 });
    await expect(stageOnC).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("#presenterName")).toHaveText(aName);
    await expect(b.page.locator("#presenterViewers")).toBeVisible();
    await expect(b.page.locator("#presenterViewers")).toContainText(cName);
    await expect(b.page.locator("#presenterViewers")).toContainText(bName);
    await expect(c.page.locator("#presenterViewers")).toContainText(cName);
    await expect(c.page.locator("#presenterSwitcher")).toHaveCount(0);
    await expect(c.page.locator(".presenter-tab")).toHaveCount(0);

    // -- B asks to take over: pre-share popover CTA -> pending ------------
    await b.page.click("#shareBtn");
    await expect(b.page.locator("#shareStartPopover")).toBeVisible();
    await expect(b.page.locator("#shareStartPrimary")).toHaveText("Ask to take over");
    await b.page.click("#shareStartPrimary");
    await expect(b.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(b.page.locator("#shareRequestPending")).toBeVisible();
    await expect(b.page.locator("#shareRequestPending")).toContainText("Waiting for");
    await expect(b.page.locator("#toasts")).toContainText("Asked the presenter to let you share");

    // -- A sees "wants to present" + Hand over/Decline; approval keeps A live
    const promptRow = a.page.locator("#shareRequests .share-request-row");
    await expect(promptRow).toBeVisible({ timeout: 10_000 });
    await expect(promptRow).toContainText(`${bName} wants to present`);
    await expect(a.page.locator("#shareRequests")).toHaveAttribute(
      "aria-label",
      "People asking to present"
    );
    await expect(promptRow.locator(".share-approve")).toHaveText("Hand over");
    await expect(promptRow.locator(".share-deny")).toHaveText("Decline");
    await promptRow.locator(".share-approve").click();
    await expect(promptRow).toHaveCount(0);
    await expect(a.page.locator("#toasts")).toContainText(`Allowed ${bName} to present`);
    // Option B: the approving presenter stays live while B's grant is pending.
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(stageOnC).toBeVisible();

    // Approval prompts B (no auto capture); B's Share button shows countdown
    // and clicking it starts capture immediately with browser user gesture.
    await expect(b.page.locator("#shareRequestApproved")).toBeVisible({ timeout: 10_000 });
    await expect(b.page.locator("#shareRequestApproved")).toContainText("Approved to present");
    await expect(b.page.locator("#toasts")).toContainText(
      "Approved to present — click Share to start"
    );
    await expect(b.page.locator("#shareBtn")).toHaveAttribute(
      "aria-label",
      /Your turn — click to start sharing/
    );
    await b.page.click("#shareBtn");
    await expect(b.page.locator("#sharePreview")).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("#shareRequestApproved")).toHaveCount(0);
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
    await expect(c.page.locator("#presenterViewers")).toContainText(aName);
    await expect(c.page.locator("#presenterViewers")).toContainText(cName);
    // B is now the sole presenter: its remote stage of A tears down and its
    // local preview names the scope peers (A and C) who can watch.
    await expect(stageOnB).toHaveClass(/is-hidden/, { timeout: 20_000 });
    await expect(b.page.locator("#shareAudienceNames")).toContainText(aName);
    await expect(b.page.locator("#shareAudienceNames")).toContainText(cName);

    // B stops: every viewer stage tears down cleanly and no one is presenting.
    await b.page.click("#shareStop");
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
