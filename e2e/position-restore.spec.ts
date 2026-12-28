// Browser regression coverage for RAM-only position restore:
//  - a Character that walked away resumes at that spot after a page reload
//  - the same account also resumes there after an explicit sign-out + login
// (A fresh server forgets the RAM map and spawns at the map spawn again —
// covered by the Rust integration test.)

import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  loginViaUi,
  startTestServer,
  type TestServer,
  signupViaApi,
  waitForVoffice,
} from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

interface Pos {
  id: string | null;
  x: number;
  y: number;
}

async function readPos(page: Page): Promise<Pos> {
  return page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      state: { meId: string | null; meX: number; meY: number };
    };
    return { id: h.state.meId, x: h.state.meX, y: h.state.meY };
  });
}

async function waitForOffice(page: Page): Promise<void> {
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => !document.getElementById("office")!.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect.poll(async () => (await readPos(page)).id ?? "").not.toBe("");
}

test("Character resumes its last position after reload and after relogin", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await waitForOffice(page);

    const before = await readPos(page);
    // Real held key movement so the local sim + server both accept new moves.
    await page.keyboard.down("d");
    await expect
      .poll(async () => (await readPos(page)).x, { timeout: 2500 })
      .toBeGreaterThan(before.x + 16);
    await page.keyboard.up("d");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { characterState(): { moving: boolean } };
          };
          return h.scene.characterState().moving;
        })
      )
      .toBe(false);
    await page.waitForTimeout(150);
    const saved = await readPos(page);
    expect(Math.abs(saved.x - before.x)).toBeGreaterThan(12);

    // Page reload: the session cookie restores /me; the server's RAM cache
    // restores the last accepted coordinate instead of the home spawn.
    await page.reload({ waitUntil: "networkidle" });
    await waitForOffice(page);
    await expect
      .poll(
        async () => {
          const p = await readPos(page);
          return Math.hypot(p.x - saved.x, p.y - saved.y);
        },
        { timeout: 3000 }
      )
      .toBeLessThanOrEqual(6);
    const restoredReload = await readPos(page);
    expect(Math.abs(restoredReload.x - before.x)).toBeGreaterThan(12);

    // Explicit sign-out + login with the same account: still the saved spot.
    await page.click("#accountBtn");
    await expect(page.locator("#accountModal")).toBeVisible();
    await page.click("#accountSignout");
    await expect(page.locator("#lobby")).toBeVisible();
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await waitForOffice(page);
    await expect
      .poll(
        async () => {
          const p = await readPos(page);
          return Math.hypot(p.x - restoredReload.x, p.y - restoredReload.y);
        },
        { timeout: 3000 }
      )
      .toBeLessThanOrEqual(6);
    const restoredLogin = await readPos(page);
    expect(Math.abs(restoredLogin.x - before.x)).toBeGreaterThan(12);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("same-page sign-out + login restores the latest accepted position", async ({ browser }) => {
  const suffix = Math.floor(Math.random() * 900000);
  const user = `relogin${suffix}`;
  const pass = "Relogin-pass-1";
  expect((await signupViaApi(server.baseUrl, user, pass, "Relogin")).status).toBe(200);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, user, pass);
    await waitForOffice(page);
    const before = await readPos(page);
    await page.keyboard.down("d");
    await expect
      .poll(async () => (await readPos(page)).x, { timeout: 2500 })
      .toBeGreaterThan(before.x + 16);
    await page.keyboard.up("d");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { characterState(): { moving: boolean } };
          };
          return h.scene.characterState().moving;
        })
      )
      .toBe(false);
    await page.waitForTimeout(250);
    const saved = await readPos(page);
    expect(Math.abs(saved.x - before.x)).toBeGreaterThan(12);

    // Sign out and log back in through the same Angular lobby WITHOUT reload.
    await page.click("#accountBtn");
    await expect(page.locator("#accountModal")).toBeVisible();
    await page.click("#accountSignout");
    await expect(page.locator("#lobby")).toBeVisible();
    await expect(page.locator("#loginUser")).toBeVisible();
    await page.fill("#loginUser", user);
    await page.fill("#loginPass", pass);
    await page.click('#loginForm button[type="submit"]');
    await waitForOffice(page);
    await expect
      .poll(
        async () => {
          const p = await readPos(page);
          return Math.hypot(p.x - saved.x, p.y - saved.y);
        },
        { timeout: 3000 }
      )
      .toBeLessThanOrEqual(6);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
