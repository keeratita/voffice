// Browser gate for the Theater UX pass: full-viewport chrome auto-hide + reveal,
// one-time hint, pinned-by-default presenter movement, larger preview card,
// Enlarged preview (button/P/Escape/backdrop), preview chat companion, and
// staff End screen share from the avatar profile menu.

import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  loginViaUi,
  signupViaApi,
  startTestServer,
  type TestServer,
} from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function enter(
  browser: Browser,
  baseUrl: string,
  user: string,
  password: string,
  displayName?: string
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  if (displayName) {
    // loginViaUi logs in an existing account; seeded/created accounts keep their
    // server display name. This parameter is kept for API symmetry with signup.
  }
  await loginViaUi(page, baseUrl, user, password, displayName);
  return { page, close: () => context.close() };
}

async function waitScope(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const h = (window as unknown as { __voffice: any }).__voffice;
          return h?.state?.scopeOf?.get?.(h.state.meId ?? "")?.size ?? 0;
        }),
      { timeout: 20_000 }
    )
    .toBeGreaterThanOrEqual(1);
}

async function startShare(page: Page): Promise<void> {
  await expect(page.locator("#dockShareBtn")).toBeVisible();
  await page.click("#dockShareBtn");
  await expect(page.locator("#sharePreview")).toBeVisible({ timeout: 20_000 });
}

async function wakeStage(page: Page): Promise<void> {
  await page.locator("#presenterStage").dispatchEvent("pointermove");
  await page.waitForTimeout(30);
}

function unique(tag: string): string {
  return `${tag}${Math.floor(Math.random() * 900000)}`;
}

const PASSWORD = "Theater-pass-12";

test("Theater auto-hide/reveal, one-time hint, larger preview with enlarge/chat, and default pin", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const userA = unique("thua");
  const userB = unique("thub");
  expect((await signupViaApi(server.baseUrl, userA, PASSWORD, "Theater A")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, PASSWORD, "Theater B")).status).toBe(200);
  const a = await enter(browser, server.baseUrl, userA, PASSWORD);
  const b = await enter(browser, server.baseUrl, userB, PASSWORD);
  const errors: string[] = [];
  a.page.on("pageerror", (e) => errors.push(`A: ${String(e)}`));
  b.page.on("pageerror", (e) => errors.push(`B: ${String(e)}`));
  try {
    await Promise.all([waitScope(a.page), waitScope(b.page)]);

    // -- Presenter: larger standard preview, default pin, enlarge states ----
    await a.page.click("#dockShareBtn");
    const previewA = a.page.locator("#sharePreview");
    await expect(previewA).toBeVisible({ timeout: 20_000 });
    await expect(a.page.locator("#dockSharePinBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#sharePreviewPin")).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement | null;
          return v?.srcObject instanceof MediaStream && v.videoWidth > 0;
        })
      )
      .toBe(true);

    const previewMetrics = await a.page.evaluate(() => {
      const card = document.getElementById("sharePreview")!;
      const video = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      const cr = card.getBoundingClientRect();
      const vr = video.getBoundingClientRect();
      return {
        vw: innerWidth,
        cardW: cr.width,
        cardH: cr.height,
        videoW: vr.width,
        videoH: vr.height,
        hasVideo: video.srcObject instanceof MediaStream && video.videoWidth > 0,
      };
    });
    expect(previewMetrics.hasVideo).toBe(true);
    const expectedCard = Math.min(560, Math.max(360, previewMetrics.vw * 0.32));
    expect(previewMetrics.cardW).toBeGreaterThanOrEqual(expectedCard - 2);
    expect(previewMetrics.cardW).toBeLessThanOrEqual(560);
    expect(previewMetrics.videoW).toBeGreaterThanOrEqual(previewMetrics.cardW - 32);
    expect(previewMetrics.videoW).toBeGreaterThan(228);

    // Enlarge by button: same video node + stream, body dimming class, overlay size.
    await a.page.evaluate(() => {
      const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      (window as unknown as Record<string, unknown>)["__previewNode"] = v;
      (window as unknown as Record<string, unknown>)["__previewStream"] = v.srcObject;
    });
    await a.page.click("#sharePreviewEnlarge");
    await expect(previewA).toHaveClass(/is-enlarged/);
    await expect(a.page.locator("body")).toHaveClass(/is-share-preview-enlarged/);
    await expect(a.page.locator("#sharePreviewEnlarge")).toHaveAttribute("aria-pressed", "true");
    const enlarged = await a.page.evaluate(() => {
      const card = document.getElementById("sharePreview")!;
      const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      const w = window as unknown as Record<string, unknown>;
      const cr = card.getBoundingClientRect();
      return {
        cardW: cr.width,
        cardH: cr.height,
        vw: innerWidth,
        vh: innerHeight,
        sameNode: v === w["__previewNode"],
        sameStream: v.srcObject === w["__previewStream"],
        scrim: document.querySelector(".share-preview-scrim")?.classList.contains("is-visible"),
      };
    });
    expect(enlarged.sameNode).toBe(true);
    expect(enlarged.sameStream).toBe(true);
    expect(enlarged.scrim).toBe(true);
    expect(enlarged.cardW).toBeGreaterThanOrEqual(enlarged.vw * 0.7);
    expect(enlarged.cardH).toBeLessThanOrEqual(enlarged.vh);

    // P toggles back, Escape and backdrop click both restore the panel.
    await a.page.keyboard.press("p");
    await expect(previewA).not.toHaveClass(/is-enlarged/);
    await expect(a.page.locator("body")).not.toHaveClass(/is-share-preview-enlarged/);
    await a.page.click("#sharePreviewEnlarge");
    await expect(previewA).toHaveClass(/is-enlarged/);
    await a.page.keyboard.press("Escape");
    await expect(previewA).not.toHaveClass(/is-enlarged/);
    await a.page.click("#sharePreviewEnlarge");
    await expect(previewA).toHaveClass(/is-enlarged/);
    // The enlarged overlay is centred over the viewport with a full-screen scrim.
    const centered = await a.page.evaluate(() => {
      const card = document.getElementById("sharePreview")!.getBoundingClientRect();
      const scrim = document.querySelector(".share-preview-scrim")!.getBoundingClientRect();
      return {
        cardLeft: card.left,
        cardRight: card.right,
        cardTop: card.top,
        cardBottom: card.bottom,
        scrimW: scrim.width,
        scrimH: scrim.height,
        vw: innerWidth,
        vh: innerHeight,
      };
    });
    expect(Math.abs(centered.cardLeft + centered.cardRight - centered.vw)).toBeLessThan(2);
    expect(Math.abs(centered.cardTop + centered.cardBottom - centered.vh)).toBeLessThan(2);
    expect(centered.scrimW).toBeGreaterThanOrEqual(centered.vw - 1);
    expect(centered.scrimH).toBeGreaterThanOrEqual(centered.vh - 1);
    await a.page.locator(".share-preview-scrim").click({ position: { x: 5, y: 5 } });
    await expect(previewA).not.toHaveClass(/is-enlarged/);
    const preserved = await a.page.evaluate(() => {
      const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      const w = window as unknown as Record<string, unknown>;
      return {
        sameNode: v === w["__previewNode"],
        sameStream: v.srcObject === w["__previewStream"],
        stillLive: v.srcObject instanceof MediaStream && v.videoWidth > 0,
      };
    });
    expect(preserved).toEqual({ sameNode: true, sameStream: true, stillLive: true });

    // Preview Chat companion toggles the ledger (and its badge updates).
    const previewChat = a.page.locator("#sharePreviewChat");
    await expect(previewChat).toBeVisible();
    await previewChat.click();
    await expect(a.page.locator("#chatLedger")).toBeVisible();
    await expect(previewChat).toHaveAttribute("aria-pressed", "true");
    await previewChat.click();
    await expect(a.page.locator("#chatLedger")).toBeHidden();
    await expect(previewChat).toHaveAttribute("aria-pressed", "false");

    // Unpinning warns that leaving voice scope ends the share.
    await a.page.click("#sharePreviewPin");
    await expect(a.page.locator("#dockSharePinBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#toasts")).toContainText(
      "Movement unpinned — leaving the voice area ends sharing"
    );
    await a.page.click("#sharePreviewPin");
    await expect(a.page.locator("#dockSharePinBtn")).toHaveAttribute("aria-pressed", "true");

    // -- Viewer: Theater arrivals, hint, chrome auto-hide/reveal -----------
    const stageB = b.page.locator("#presenterStage");
    await expect(stageB).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("body")).toHaveClass(/is-presenter-theater/);
    const hint = b.page.locator("#presenterTheaterHint");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Esc for map");
    await hint.click();
    await expect(hint).toHaveCount(0);

    await b.page.evaluate(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await wakeStage(b.page);
    await expect(stageB).not.toHaveClass(/is-chrome-hidden/);
    await b.page.waitForTimeout(2800);
    await expect(stageB).toHaveClass(/is-chrome-hidden/);
    const hiddenChrome = await b.page.evaluate(() => {
      const head = document.querySelector("#presenterStage .presenter-head") as HTMLElement;
      const dock = document.querySelector("#presenterStage .presenter-zoom-dock") as HTMLElement;
      const cs = getComputedStyle(head);
      const ds = getComputedStyle(dock);
      return { headOpacity: cs.opacity, headEvents: cs.pointerEvents, dockOpacity: ds.opacity };
    });
    expect(Number(hiddenChrome.headOpacity)).toBeLessThan(0.05);
    expect(hiddenChrome.headEvents).toBe("none");
    expect(Number(hiddenChrome.dockOpacity)).toBeLessThan(0.05);

    await wakeStage(b.page);
    await expect(stageB).not.toHaveClass(/is-chrome-hidden/);
    await expect(b.page.locator("#presenterChat")).toBeVisible();

    // Restart: the one-time hint stays gone on the next presentation.
    await a.page.click("#dockShareStopBtn");
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(stageB).toHaveClass(/is-hidden/);
    await startShare(a.page);
    await expect(stageB).toBeVisible({ timeout: 20_000 });
    await expect(b.page.locator("#presenterTheaterHint")).toHaveCount(0);
    await a.page.click("#dockShareStopBtn");
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    expect(errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});

test("Keeper can end a member's active screen share from the profile menu", async ({ browser }) => {
  test.setTimeout(120_000);
  const aliceUser = unique("endsharea");
  expect((await signupViaApi(server.baseUrl, aliceUser, PASSWORD, "Alice Share")).status).toBe(200);
  const keeper = await enter(browser, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  const alice = await enter(browser, server.baseUrl, aliceUser, PASSWORD);
  try {
    await Promise.all([waitScope(keeper.page), waitScope(alice.page)]);
    await alice.page.click("#dockShareBtn");
    await expect(alice.page.locator("#sharePreview")).toBeVisible({ timeout: 20_000 });
    const keeperStage = keeper.page.locator("#presenterStage");
    await expect(keeperStage).toBeVisible({ timeout: 20_000 });
    await expect(keeper.page.locator("#presenterName")).toHaveText("Alice Share");

    // Staff exits Theater to reach the map, opens Alice's avatar menu and ends the share.
    await keeper.page.keyboard.press("Escape");
    await expect(keeperStage).toHaveClass(/is-mini-tile/);
    const remoteTag = keeper.page.locator('.avatar-tag[role="button"]');
    await expect(remoteTag.first()).toBeVisible();
    await remoteTag.first().click();
    await expect(keeper.page.locator("#avMenu")).toBeVisible();
    await expect(keeper.page.locator("#avMenuName")).toHaveText("Alice Share");
    await expect(keeper.page.locator("#endShareBtn")).toBeVisible();
    await keeper.page.click("#endShareBtn");
    await expect(keeper.page.locator("#confirmEndShareBtn")).toBeVisible();
    await keeper.page.click("#confirmEndShareBtn");
    await expect(keeper.page.locator("#avMenu")).toBeHidden();
    await expect(keeper.page.locator("#toasts")).toContainText("Ended Alice Share's screen share");

    await expect(alice.page.locator("#sharePreview")).toHaveClass(/is-hidden/, { timeout: 20_000 });
    await expect(alice.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(alice.page.locator("#toasts")).toContainText("Your screen share was ended by");
    await expect(keeperStage).toHaveClass(/is-hidden/, { timeout: 20_000 });
  } finally {
    await keeper.close();
    await alice.close();
  }
});
