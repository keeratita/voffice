import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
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

interface SeriousViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: Array<{ target: string; summary: string }>;
}

async function seriousViolations(page: Page): Promise<SeriousViolation[]> {
  // Let finite entrance transitions (modal cardIn, tooltip/toast fades) land
  // before axe samples computed colours; opacity mid-animation otherwise
  // produces false contrast readings against the backdrop.
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return typeof timing?.iterations === "number" && Number.isFinite(timing.iterations);
    });
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: node.target.join(" "),
        summary: node.failureSummary ?? "",
      })),
    }));
}

async function openOffice(browser: Browser): Promise<{
  page: Page;
  close: () => Promise<void>;
}> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.waitForSelector("#office:not(.is-hidden)");
  return { page, close: () => context.close() };
}

test("axe: lobby login, validation error and signup forms have zero serious/critical violations", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#loginUser");
  expect(await seriousViolations(page)).toEqual([]);

  await page.click('#loginForm button[type="submit"]');
  await expect(page.locator("#loginErr")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  await page.click("#toSignup");
  await expect(page.locator("#signupForm")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await context.close();
});

test("axe: office world chrome and self-card have zero serious/critical violations", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await waitForVoffice(page);
  await expect(page.locator("#meName")).toHaveText(ADMIN_USER);
  expect(await seriousViolations(page)).toEqual([]);
  await context.close();
});

test("axe: account, cabinet and customizer overlays have zero serious/critical violations", async ({
  browser,
}) => {
  const { page, close } = await openOffice(browser);
  await page.click("#accountBtn");
  await expect(page.locator("#accountModal")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  await page.click("#gearBtn");
  await expect(page.locator("#adminModal")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  await page.click("#customizerBtn");
  await expect(page.locator("#customizerModal")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await close();
});

test("axe: chat ledger (region, nearby, whisper tabs) has zero serious/critical violations", async ({
  browser,
}) => {
  const { page, close } = await openOffice(browser);
  await page.click("#chatBubble");
  await expect(page.locator("#chatLedger")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.click("#ltab-region");
  expect(await seriousViolations(page)).toEqual([]);
  await page.click("#ltab-whisper");
  expect(await seriousViolations(page)).toEqual([]);
  await close();
});

test("axe: world object tooltip triggered by real pointer hover is clean and exposed as a tooltip", async ({
  browser,
}) => {
  const { page, close } = await openOffice(browser);
  await page.click("#namesBtn");
  await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "true");
  const point = await page.evaluate(() => {
    const scene = (
      (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: {
          mapW: number;
          mapH: number;
          pickAtWorld(wx: number, wy: number): { kind?: string; id?: string } | null;
          clientPointForWorld(wx: number, wy: number): { x: number; y: number };
        };
      }
    ).scene;
    for (let y = 40; y < scene.mapH; y += 12) {
      for (let x = 40; x < scene.mapW; x += 12) {
        const pick = scene.pickAtWorld(x, y);
        if (pick?.kind !== "prop" || !pick.id) continue;
        const point = scene.clientPointForWorld(x, y);
        // The default 1× camera frames the local Character, not the whole
        // map: only pick a prop that is actually on-screen and uncovered.
        if (point.x < 8 || point.y < 8 || point.x > innerWidth - 8 || point.y > innerHeight - 8) {
          continue;
        }
        if (document.elementFromPoint(point.x, point.y)?.tagName !== "CANVAS") continue;
        return { ...point, id: pick.id };
      }
    }
    return null;
  });
  expect(point, "expected at least one hoverable map prop").not.toBeNull();
  await page.mouse.move(point!.x, point!.y);
  await expect(page.locator("#objectTip")).toBeVisible();
  await expect(page.locator("#objectTip")).toHaveAttribute("role", "tooltip");
  await expect(page.locator("#objectTip")).toContainText(point!.id);
  expect(await seriousViolations(page)).toEqual([]);
  await close();
});

test("axe: critical-boot fallback alertdialog has zero serious/critical violations", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await page.route("**/assets/character_sheet-*.png", (route) => route.abort());
  await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#bootFallback")).toBeVisible({ timeout: 10000 });
  expect(await seriousViolations(page)).toEqual([]);
  await context.close();
});

test("axe: first-load page (asset progress and sign-in check) has zero serious/critical violations", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  const assetHold = await holdRoute(page, "**/maps/office.json");
  const meHold = await holdRoute(page, "**/me");
  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await assetHold.seen;
    await expect(page.locator("#bootLoading")).toBeVisible();
    await expect(page.locator("#bootLoading")).toHaveAttribute("data-phase", "assets");
    expect(await seriousViolations(page)).toEqual([]);
    expect(meHold.count()).toBe(0);

    assetHold.release();
    await meHold.seen;
    await expect(page.locator("#bootLoading")).toHaveAttribute("data-phase", "session");
    expect(await seriousViolations(page)).toEqual([]);

    meHold.release();
    await page.waitForSelector("#loginUser");
    await expect(page.locator("#bootLoading")).toBeHidden();
  } finally {
    assetHold.release();
    meHold.release();
    await context.close();
  }
});

test("prefers-reduced-motion keeps transitions and animations instant", async ({ browser }) => {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page: Page = await context.newPage();
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#loginUser");
  const lobby = await page.evaluate(() => ({
    motionSmall: getComputedStyle(document.documentElement)
      .getPropertyValue("--motion-small")
      .trim(),
    wordmark: getComputedStyle(document.querySelector(".wordmark span")!).animationName,
    ctaTransition: getComputedStyle(document.querySelector("#loginForm .cta")!).transitionDuration,
  }));
  expect(lobby.motionSmall).toBe("0ms");
  expect(lobby.wordmark).toBe("none");
  expect(lobby.ctaTransition).toBe("0s");

  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await waitForVoffice(page);
  await expect(page.locator("#selfCard")).toBeVisible();
  const office = await page.evaluate(() => ({
    selfCard: getComputedStyle(document.getElementById("selfCard")!).animationName,
    selfCardTransition: getComputedStyle(document.getElementById("selfCard")!).transitionDuration,
    customizerTransition: getComputedStyle(document.getElementById("customizerModal")!)
      .transitionDuration,
  }));
  expect(office).toEqual({
    selfCard: "none",
    selfCardTransition: "0s",
    customizerTransition: "0s",
  });
  await context.close();
});

test("all rendered interactive controls meet the 24x24 CSS px target floor", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#loginUser");
  const smallOnLobby = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("button, input, [role=button], a[href]")]
      .filter((el) => el.getClientRects().length > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.className.toString(), w: r.width, h: r.height };
      })
      .filter((r) => r.w < 24 - 0.01 || r.h < 24 - 0.01)
  );
  expect(smallOnLobby).toEqual([]);
  await context.close();
});
