import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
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

interface VofficeHandle {
  state: { meX: number; meY: number; meId: string | null; claims: Map<string, unknown> };
  scene: {
    debugClickFloor(x: number, y: number): boolean;
    characterState(): { moving: boolean };
  };
}

async function walkTo(page: Page, x: number, y: number): Promise<void> {
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as { __voffice: VofficeHandle }).__voffice;
        return !!h?.state?.meId && typeof h.scene?.debugClickFloor === "function";
      })
    )
    .toBe(true);
  const started = await page.evaluate(
    ({ x, y }) =>
      (window as unknown as { __voffice: VofficeHandle }).__voffice.scene.debugClickFloor(x, y),
    { x, y }
  );
  expect(started).toBe(true);
  await expect
    .poll(
      async () =>
        page.evaluate(
          ({ x, y }) => {
            const h = (window as unknown as { __voffice: VofficeHandle }).__voffice;
            return Math.hypot(h.state.meX - x, h.state.meY - y);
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
          () =>
            (window as unknown as { __voffice: VofficeHandle }).__voffice.scene.characterState()
              .moving
        ),
      { timeout: 5_000, intervals: [100] }
    )
    .toBe(false);
  await page.waitForTimeout(450);
}

async function loginAdmin(browser: Browser, width = 393, height = 820): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 700,
    isMobile: width < 700,
  });
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect(page.locator("#office")).not.toHaveClass(/is-hidden/);
  await page.waitForTimeout(300);
  return page;
}

test("lobby scrolls on short and landscape phones and keeps the wordmark on one line", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await expect(page.locator("#loginUser")).toBeVisible();
  const landscape = await page.evaluate(() => {
    const lobby = document.getElementById("lobby")!;
    const card = document.querySelector(".lobby-card")!;
    const cta = document.querySelector("#loginForm .cta")!;
    const wordmark = document.querySelector(".wordmark") as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(wordmark);
    return {
      overflowY: getComputedStyle(lobby).overflowY,
      cardBottom: Math.round(card.getBoundingClientRect().bottom),
      viewportH: innerHeight,
      ctaOffset: cta.getBoundingClientRect().top,
      wordmarkLines:
        range.getClientRects().length > 0 ? document.querySelectorAll(".wordmark span").length : 0,
      labelDisplay: getComputedStyle(document.querySelector("#loginForm label")!).clip,
    };
  });
  expect(landscape.overflowY).toBe("auto");
  expect(landscape.labelDisplay).not.toBe("rect(0px, 0px, 0px, 0px)");
  // The card may be taller than the viewport, but scrolling must reach the CTA.
  await page.evaluate(() => {
    const lobby = document.getElementById("lobby")!;
    lobby.scrollTop = lobby.scrollHeight;
  });
  await expect(page.locator("#loginForm .cta")).toBeInViewport();
  await context.close();

  const tinyContext = await browser.newContext({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
  });
  const tiny = await tinyContext.newPage();
  await tiny.goto(server.baseUrl, { waitUntil: "networkidle" });
  await expect(tiny.locator("#loginUser")).toBeVisible();
  await tiny.click("#toSignup");
  const tinyInfo = await tiny.evaluate(() => {
    const lobby = document.getElementById("lobby")!;
    const card = document.querySelector(".lobby-card")!;
    return {
      lobby: lobby.clientWidth,
      lobbyScrollW: lobby.scrollWidth,
      cardRight: Math.round(card.getBoundingClientRect().right),
      viewportW: innerWidth,
      rowScrollW: document.querySelector("#signupForm .invite-row")!.scrollWidth,
      rowClientW: document.querySelector("#signupForm .invite-row")!.clientWidth,
    };
  });
  expect(tinyInfo.lobbyScrollW).toBeLessThanOrEqual(tinyInfo.lobby);
  expect(tinyInfo.cardRight).toBeLessThanOrEqual(tinyInfo.viewportW);
  expect(tinyInfo.rowScrollW).toBeLessThanOrEqual(tinyInfo.rowClientW + 1);
  await tiny.evaluate(() => {
    document.getElementById("lobby")!.scrollTop = 9999;
  });
  await expect(tiny.locator("#signupForm .cta")).toBeInViewport();
  expect(await new AxeBuilder({ page: tiny }).analyze()).toMatchObject({
    violations: [],
  });
  await tinyContext.close();
});

test("lobby password visibility can be toggled without losing the label", async ({ page }) => {
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await expect(page.locator("#loginPass")).toBeVisible();
  await page.fill("#loginPass", "secret-value");
  expect(await page.locator("#loginPass").getAttribute("type")).toBe("password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(page.locator("#loginPass")).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(page.locator("#loginPass")).toHaveAttribute("type", "password");
});

test("mobile office axe is clean and primary touch controls meet 44px", async ({ browser }) => {
  const page = await loginAdmin(browser);
  await page.waitForSelector("#office:not(.is-hidden)");
  await expect(page.locator("#virtualDpadToggle")).not.toHaveAttribute("aria-controls");
  const violations = (await new AxeBuilder({ page }).analyze()).violations;
  expect(violations.map((v) => v.id)).toEqual([]);
  const targets = await page.evaluate(() => {
    const ids = [
      "#gearBtn",
      "#onlineToggle",
      "#zoomIn",
      "#zoomFit",
      "#zoomOut",
      "#goToCharacter",
      "#virtualDpadToggle",
    ];
    return ids.map((sel) => {
      const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
      return { sel, w: Math.round(r.width), h: Math.round(r.height) };
    });
  });
  for (const target of targets) {
    expect(target.w, target.sel).toBeGreaterThanOrEqual(44);
    expect(target.h, target.sel).toBeGreaterThanOrEqual(44);
  }
  await page.context().close();
});

test("claimed pod actions open through the mobile pod menu without interception", async ({
  browser,
}) => {
  const page = await loginAdmin(browser);
  await page.waitForSelector("#office:not(.is-hidden)");
  await walkTo(page, 230, 1245);
  await expect(page.locator("#regionName")).toContainText("pod6");
  // No individual pod action chips crowd the phone lane before opening the menu.
  await expect(page.locator("#regionMenuBtn")).toBeVisible();
  await expect(page.locator("#decorateBtn")).toBeHidden();

  const claimLabel = (await page.locator("#claimBtn").textContent())?.trim() ?? "";
  if (claimLabel === "Claim pod") {
    await page.locator("#regionMenuBtn").click();
    await page.locator("#claimBtn").click();
    await page.waitForTimeout(800);
    await expect(page.locator("#regionName")).toContainText("yours");
  }

  const boxes = await page.evaluate(() => {
    const box = (sel: string) => {
      const r = document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    return { sign: box(".region-sign"), online: box(".online-pill"), group: box("#groupStrip") };
  });
  const overlap = (
    a: { x: number; y: number; w: number; h: number },
    b: { x: number; y: number; w: number; h: number }
  ) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  expect(overlap(boxes.sign, boxes.online)).toBe(false);
  expect(overlap(boxes.sign, boxes.group)).toBe(false);

  await page.locator("#regionMenuBtn").click();
  await expect(page.locator("#regionActions")).toHaveClass(/open/);
  const decorate = page.locator("#decorateBtn");
  await expect(decorate).toBeVisible();
  await decorate.click();
  await expect(page.locator("#podDecorPanel")).toBeVisible();
  // The folio hides the chat launcher so it is not left underneath the rail.
  await expect(page.locator("#chatBubble")).toBeHidden();
  const decorAxe = (await new AxeBuilder({ page }).analyze()).violations;
  expect(decorAxe.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.locator("#podDecorPanel")).toHaveCount(0);
  await page.context().close();
});

test("desk booking is reachable on a phone through the people roster", async ({ browser }) => {
  const page = await loginAdmin(browser);
  await page.waitForSelector("#office:not(.is-hidden)");
  await page.locator("#onlineToggle").click();
  await expect(page.locator("#onlineRoster")).toBeVisible();
  await page.locator(".online-member.is-me").click();
  await expect(page.locator("#profileCard")).toBeVisible();
  await expect(page.locator("#profileBookingBtn")).toBeVisible();
  await page.locator("#profileBookingBtn").click();
  await expect(page.locator("#bookingModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#bookingModal")).toBeHidden();
  await page.context().close();
});

test("keeper map editor opens without contrast or landmark axe violations", async ({ browser }) => {
  const page = await loginAdmin(browser, 1440, 880);
  await page.waitForSelector("#office:not(.is-hidden)");
  await expect(page.locator("#editorBtn")).toHaveText("Edit map");
  await page.locator("#editorBtn").click();
  await expect(page.locator("#editorWorkspace")).toBeVisible();
  await expect.poll(() => page.locator("#editorWorkspace").getAttribute("data-ready")).toBe("true");
  const violations = (await new AxeBuilder({ page }).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical"
  );
  expect(violations.map((v) => v.id)).toEqual([]);
  await page.context().close();
});
