// Overlay layout gate: screen-share + group-chat overlays must not
// overlap, overflow horizontally, drop controls below 24×24, or leave stale
// Escape stack order across desktop/portrait/landscape viewports.

import { type BrowserContextOptions, expect, type Page, test } from "@playwright/test";
import {
  loginViaUi,
  signupViaApi,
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
  state: {
    meX: number;
    meY: number;
    meId: string | null;
    scopeOf: Map<string, Set<string>>;
    shareLive: boolean;
  };
  scene: {
    debugClickFloor(x: number, y: number): boolean;
    characterState(): { moving: boolean };
  };
}

const DESKTOP_1280: BrowserContextOptions = { viewport: { width: 1280, height: 720 } };
const DESKTOP_1024: BrowserContextOptions = { viewport: { width: 1024, height: 768 } };
const PORTRAIT: BrowserContextOptions = {
  viewport: { width: 375, height: 812 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
};
const LANDSCAPE: BrowserContextOptions = {
  viewport: { width: 844, height: 390 },
  hasTouch: true,
  isMobile: true,
  deviceScaleFactor: 1,
};

async function enter(
  page: Page,
  user: string,
  password: string,
  displayName: string
): Promise<void> {
  await loginViaUi(page, server.baseUrl, user, password, displayName);
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => !document.getElementById("office")!.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as { __voffice: Handle }).__voffice;
        return h?.state?.meId ?? "";
      })
    )
    .not.toBe("");
}

async function waitScope(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const h = (window as unknown as { __voffice: Handle }).__voffice;
          return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
        }),
      { timeout: 20_000 }
    )
    .toBeGreaterThanOrEqual(1);
}

async function startShare(page: Page): Promise<void> {
  await expect(page.locator("#shareBtn")).toHaveAttribute("aria-disabled", "false");
  await page.click("#shareBtn");
  await expect(page.locator("#sharePreview")).not.toHaveClass(/is-hidden/);
}

async function stopShare(page: Page): Promise<void> {
  if (await page.locator("#shareBtn").evaluate((el) => el.classList.contains("live"))) {
    await page.click("#shareBtn");
  }
  await expect(page.locator("#sharePreview")).toHaveClass(/is-hidden/);
}

async function expectNoOverlap(page: Page, selA: string, selB: string): Promise<void> {
  const overlap = await page.evaluate(
    ([a, b]) => {
      const ea = document.querySelector(a);
      const eb = document.querySelector(b);
      if (!ea || !eb) return { missing: !ea ? a : b, area: 0 };
      const ra = ea.getBoundingClientRect();
      const rb = eb.getBoundingClientRect();
      const w = Math.max(0, Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left));
      const h = Math.max(0, Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top));
      return { missing: null, area: w * h, ra: ra.toJSON(), rb: rb.toJSON() };
    },
    [selA, selB]
  );
  expect(overlap.missing, `missing element: ${overlap.missing}`).toBeNull();
  expect(overlap.area, `${selA} overlaps ${selB}: ${JSON.stringify(overlap)}`).toBe(0);
}

async function viewportIntegrity(page: Page, label: string): Promise<void> {
  const result = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        "#presenterStage button, #presenterStage [role='button'], #sharePreview button, #sharePreview a, #chatLedger button, #chatLedger input:not(.chat-image-input), #chatLedger a, #chatLedger [role='tab'], .region-sign button"
      ),
    ];
    const undersized: Array<{ id: string; cls: string; w: number; h: number }> = [];
    const clipped: Array<{ id: string; cls: string; text: string; sw: number; cw: number }> = [];
    for (const el of controls) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      if (el.closest("[aria-hidden='true']")) continue;
      if (el.disabled && el.closest("#shareRequests, .composer-paused")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.width < 24 - 0.01 || rect.height < 24 - 0.01) {
        undersized.push({
          id: el.id,
          cls: el.className,
          w: Math.round(rect.width * 100) / 100,
          h: Math.round(rect.height * 100) / 100,
        });
      }
      const label = (el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (label && el.scrollWidth > el.clientWidth + 1) {
        clipped.push({
          id: el.id,
          cls: el.className,
          text: label,
          sw: el.scrollWidth,
          cw: el.clientWidth,
        });
      }
    }
    return { overflow, undersized, clipped };
  });
  expect(result.overflow, `${label}: horizontal overflow ${result.overflow}px`).toBeLessThanOrEqual(
    0
  );
  expect(result.undersized, `${label}: controls below 24×24 CSS px`).toEqual([]);
  expect(result.clipped, `${label}: button/control text clipped horizontally`).toEqual([]);
}

async function walkTo(page: Page, x: number, y: number): Promise<void> {
  const started = await page.evaluate(
    ({ x, y }) =>
      (window as unknown as { __voffice: Handle }).__voffice.scene.debugClickFloor(x, y),
    { x, y }
  );
  expect(started).toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ x, y }) => {
            const st = (window as unknown as { __voffice: Handle }).__voffice.state;
            return Math.hypot(st.meX - x, st.meY - y);
          },
          { x, y }
        ),
      { timeout: 20_000, intervals: [150] }
    )
    .toBeLessThan(12);
  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __voffice: Handle }).__voffice.scene.characterState().moving
        ),
      { timeout: 5_000, intervals: [100] }
    )
    .toBe(false);
  await page.waitForTimeout(450);
}

function unique(tag: string): string {
  return `${tag}${Math.floor(Math.random() * 900000)}`;
}

const PASSWORD = "Layout-pass-12";

for (const [label, ctxOpts] of [
  ["1280x720", DESKTOP_1280],
  ["1024x768", DESKTOP_1024],
  ["375x812 portrait", PORTRAIT],
  ["844x390 landscape", LANDSCAPE],
] as const) {
  test(`zero-overlap lanes, focus view and targets at ${label}`, async ({ browser }) => {
    test.setTimeout(180_000);
    const userA = unique("lxpa");
    const userB = unique("lxpb");
    expect((await signupViaApi(server.baseUrl, userA, PASSWORD, "Layout A")).status).toBe(200);
    expect((await signupViaApi(server.baseUrl, userB, PASSWORD, "Layout B")).status).toBe(200);

    const ctxA = await browser.newContext(ctxOpts);
    const ctxB = await browser.newContext(ctxOpts);
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const errors: string[] = [];
    pageA.on("pageerror", (e) => errors.push(`A: ${String(e)}`));
    pageB.on("pageerror", (e) => errors.push(`B: ${String(e)}`));
    try {
      await enter(pageA, userA, PASSWORD, "Layout A");
      await enter(pageB, userB, PASSWORD, "Layout B");
      await Promise.all([waitScope(pageA), waitScope(pageB)]);
      if (label === "1280x720") {
        // Remote nameplates accept direct clicks (same menu as the sprite).
        const remoteTag = pageB.locator('.avatar-tag[role="button"]').first();
        await expect(remoteTag).toBeVisible();
        await remoteTag.click();
        await expect(pageB.locator("#avMenu")).toBeVisible();
        await pageB.keyboard.press("Escape");
        await expect(pageB.locator("#avMenu")).toBeHidden();
      }

      // -- Scenario 1 & 2: Auto-Spotlight + open chat ledger + live mini tile
      await startShare(pageA);
      const stageB = pageB.locator("#presenterStage");
      await expect(stageB).toBeVisible({ timeout: 25_000 });
      await expect(pageB.locator("#presenterName")).toHaveText("Layout A");
      await expectToBeExpanded(pageB);
      // Open the ledger via the bubble.
      await pageB.click("#chatBubble");
      await expect(pageB.locator("#chatLedger")).toBeVisible();
      await expectNoOverlap(pageB, "#presenterStage", "#chatLedger");
      await viewportIntegrity(pageB, `${label} viewer remote-share`);

      const isDesktop = label === "1280x720" || label === "1024x768";
      if (isDesktop) {
        await expect(pageB.locator("#presenterStage")).toHaveClass(/is-focused/);
        await expect(pageB.locator("body")).toHaveClass(/is-stage-focus/);
        await expectNoOverlap(pageB, "#presenterStage", "#chatLedger");
        await expectNoOverlap(pageB, "#presenterStage", "#selfCard");
        await expectNoOverlap(pageB, "#presenterStage", ".region-sign");
        await expectNoOverlap(pageB, "#presenterStage", "#groupStrip");
        const widths = await pageB.evaluate(() => ({
          stage: document.getElementById("presenterStage")!.getBoundingClientRect().width,
          vw: window.innerWidth,
        }));
        expect(widths.stage).toBeGreaterThanOrEqual(widths.vw * 0.5);

        // One Escape collapses Spotlight straight into the live mini video tile.
        await pageB.keyboard.press("Escape");
        await expect(pageB.locator("body")).not.toHaveClass(/is-stage-focus/);
        await expect(pageB.locator("#presenterStage")).toHaveClass(/is-mini-tile/);
        await expectNoOverlap(pageB, "#presenterStage", "#chatLedger");
        await expectNoOverlap(pageB, "#presenterStage", "#selfCard");
        await expectNoOverlap(pageB, "#presenterStage", ".region-sign");
        await expectNoOverlap(pageB, "#presenterStage", "#groupStrip");
        await expectNoOverlap(pageB, "#presenterStage", ".zoom-dial");
        await viewportIntegrity(pageB, `${label} viewer live-mini-tile`);
      }

      // -- Scenario 4: local share + voice roster ------------------------
      await stopShare(pageA);
      await expect(stageB).toHaveClass(/is-hidden/);
      await pageB.click("#ledgerClose");
      await startShare(pageA);
      await expect(pageA.locator("#sharePreview")).toBeVisible();
      await pageA.click("#chatBubble");
      await pageA.click("#voiceToggle");
      await expect(pageA.locator("#voiceRoster")).toBeVisible();
      const collapsed = await pageA
        .locator("#sharePreview")
        .evaluate((el) => el.classList.contains("is-collapsed"));
      if (isDesktop) {
        expect(collapsed).toBe(false);
        await expect(pageA.locator("#voiceRoster")).toHaveClass(/beside-share/);
        await expectNoOverlap(pageA, "#sharePreview", "#voiceRoster");
      } else {
        expect(collapsed).toBe(true);
        await expectNoOverlap(pageA, "#sharePreview", "#voiceRoster");
        await expect(pageA.locator("#sharePreviewCollapsedBar")).toBeVisible();
      }
      await viewportIntegrity(pageA, `${label} local-share + roster`);
      await stopShare(pageA);
      expect(errors).toEqual([]);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
}

async function expectToBeExpanded(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.locator("#presenterStage").evaluate((el) => !el.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect(page.locator("#presenterStage")).not.toHaveClass(/is-minimized/);
}

test("claimed pod owner + peer + remote share: drawer replaces knock banner and never overlaps stage", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const ownerUser = unique("lpdown");
  const guestUser = unique("lpdgst");
  expect((await signupViaApi(server.baseUrl, ownerUser, PASSWORD, "Pod Owner")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, guestUser, PASSWORD, "Pod Guest")).status).toBe(200);
  const ctxOwner = await browser.newContext(DESKTOP_1280);
  const ctxGuest = await browser.newContext(DESKTOP_1280);
  const owner = await ctxOwner.newPage();
  const guest = await ctxGuest.newPage();
  try {
    await enter(owner, ownerUser, PASSWORD, "Pod Owner");
    await enter(guest, guestUser, PASSWORD, "Pod Guest");
    await Promise.all([waitScope(owner), waitScope(guest)]);
    await Promise.all([walkTo(owner, 230, 1245), walkTo(guest, 230, 1245)]);
    await expect
      .poll(async () => (await owner.locator("#regionName").textContent())?.trim() ?? "")
      .toContain("pod6");
    await expect(owner.locator("#regionOcc")).toHaveText(/2\s*\/\s*5/);
    await owner.locator("#claimBtn").click();
    await expect(owner.locator("#regionName")).toContainText("yours");

    await startShare(guest);
    const stage = owner.locator("#presenterStage");
    await expect(stage).toBeVisible({ timeout: 25_000 });
    // Drawer chip exists for the one peer inside but stays collapsed; knocks
    // section is hidden (no stamped banner over the stage).
    const drawerBtn = owner.locator("#podDrawerBtn");
    await expect(drawerBtn).toBeVisible();
    await expect(drawerBtn).toContainText("Pod · 1");
    await expect(drawerBtn).toHaveAttribute("aria-expanded", "false");
    await expect(owner.locator("#podDrawer")).toBeHidden();
    await expect(owner.locator("#knockPrompts")).toBeHidden();
    await expectNoOverlap(owner, ".region-sign", "#presenterStage");
    await viewportIntegrity(owner, "pod owner with remote share");
    await stopShare(guest);
  } finally {
    await ctxOwner.close();
    await ctxGuest.close();
  }
});

test("Escape unwinds delete confirm → search → popover → fullscreen → Focus → minimize → roster → ledger (default + reduced motion)", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    const userC = unique("lpesc");
    const userB = unique("lpesc");
    expect((await signupViaApi(server.baseUrl, userC, PASSWORD, "Escape Sharer")).status).toBe(200);
    expect((await signupViaApi(server.baseUrl, userB, PASSWORD, "Escape Viewer")).status).toBe(200);
    const ctxC = await browser.newContext({ ...DESKTOP_1280, reducedMotion });
    const ctxB = await browser.newContext({ ...DESKTOP_1280, reducedMotion });
    const pageC = await ctxC.newPage();
    const pageB = await ctxB.newPage();
    try {
      await enter(pageC, userC, PASSWORD, "Escape Sharer");
      await enter(pageB, userB, PASSWORD, "Escape Viewer");
      await Promise.all([waitScope(pageC), waitScope(pageB)]);
      await startShare(pageC);
      await expect(pageB.locator("#presenterStage")).toBeVisible({ timeout: 25_000 });
      await expect(pageB.locator("#presenterStage")).not.toHaveClass(/is-minimized/);

      // Own sent note + inline delete confirm (highest tier).
      await pageB.click("#chatBubble");
      await expect(pageB.locator("#chatLedger")).toBeVisible();
      await pageB.fill("#chatInput", "escape test note");
      await pageB.press("#chatInput", "Enter");
      const own = pageB.locator("#feed .note.me");
      await expect(own).toHaveCount(1);
      await own.locator(".note-delete-btn").click();
      await expect(own.locator(".note-delete-confirm")).toBeVisible();
      await pageB.keyboard.press("Escape");
      await expect(own.locator(".note-delete-confirm")).toHaveCount(0);
      await expect(pageB.locator("#chatLedger")).toBeVisible();
      await expect(pageB.locator("#presenterStage")).not.toHaveClass(/is-minimized/);

      // Search bar next.
      await pageB.click("#chatSearchToggle");
      await expect(pageB.locator("#chatSearchBar")).toBeVisible();
      await expect(pageB.locator("#chatSearchInput")).toBeFocused();
      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("#chatSearchBar")).toHaveCount(0);
      await expect(pageB.locator("#chatLedger")).toBeVisible();
      await expect(pageB.locator("#presenterStage")).not.toHaveClass(/is-minimized/);

      // Share start popover (Ask to take over while C presents) next.
      await pageB.click("#shareBtn");
      await expect(pageB.locator("#shareStartPopover")).toBeVisible();
      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("#shareStartPopover")).toHaveCount(0);
      await expect(pageB.locator("#presenterStage")).toBeVisible();
      await expect(pageB.locator("#presenterStage")).not.toHaveClass(/is-minimized/);

      // Fullscreen → exits without minimizing (stays in Spotlight).
      await pageB.click("#presenterFullscreen");
      await expect
        .poll(() => pageB.evaluate(() => document.fullscreenElement?.id ?? null))
        .toBe("presenterStage");
      await pageB.keyboard.press("Escape");
      await expect
        .poll(() => pageB.evaluate(() => document.fullscreenElement?.id ?? null))
        .toBeNull();
      await expect(pageB.locator("#presenterStage")).not.toHaveClass(/is-minimized/);
      await expect(pageB.locator("body")).toHaveClass(/is-stage-focus/);

      // Next Escape collapses Spotlight straight to the live mini tile (ledger stays open).
      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("#presenterStage")).toHaveClass(/is-minimized/);
      await expect(pageB.locator("#presenterStage")).toHaveClass(/is-mini-tile/);
      await expect(pageB.locator("body")).not.toHaveClass(/is-stage-focus/);
      await expect(pageB.locator("#chatLedger")).toBeVisible();

      // Voice roster closes before ledger.
      await pageB.click("#voiceToggle");
      await expect(pageB.locator("#voiceRoster")).toBeVisible();
      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("#voiceRoster")).toBeHidden();
      await expect(pageB.locator("#chatLedger")).toBeVisible();

      // Finally collapse ledger and restore focus to chat bubble.
      await pageB.keyboard.press("Escape");
      await expect(pageB.locator("#chatLedger")).toBeHidden();
      await expect(pageB.locator("#chatBubble")).toBeFocused();
      await stopShare(pageC);
    } finally {
      await ctxC.close();
      await ctxB.close();
    }
  }
});
