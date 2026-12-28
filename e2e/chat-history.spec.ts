// World chat (`Everyone`) is not supported; bounded SQLite history
// restores `Messages` DM threads across reload while `Here` (`Region`) stays
// ephemeral RAM-only session chat (never SQLite; wiped at 0 occupants / reload).

import { type Browser, expect, type Page, test } from "@playwright/test";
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

test("reload restores Messages DM history while Region session chat stays ephemeral RAM-only", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const user = `hist${suffix}`;
  const peer = `hpeer${suffix}`;
  const password = "Hist-pass-12";
  expect((await signupViaApi(server.baseUrl, user, password, "Hist User")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, peer, password, "Hist Peer")).status).toBe(200);

  test.setTimeout(90_000);
  const account = await enterOffice(browser, user, password);
  try {
    const page = account.page;
    await page.click("#chatBubble");
    await expect(page.locator("#chatLedger")).toBeVisible();
    await expect(page.locator("#chatInput")).toBeFocused();
    await expect(page.locator('.ltab[data-tab="everyone"]')).toHaveCount(0);
    await expect(page.locator("#ltab-nearby")).toHaveCount(0);

    // One ephemeral Region note (spawn is West Lounge).
    await expect(page.locator("#ltab-region")).toContainText("West Lounge");
    await expect(page.locator("#chatReachStrip")).toContainText("clears when empty");
    await page.fill("#chatInput", "region history");
    await page.press("#chatInput", "Enter");
    await expect(page.locator("#feed .note").last()).toContainText("region history");
    await expect(page.locator('#feed .note[data-status="sent"]')).toHaveCount(1);
    await expect(page.locator("#loadOlderHistory")).toHaveCount(0);

    // Two durable DM notes in `Messages`.
    await page.click("#ltab-whisper");
    await expect(page.locator("#dmInbox")).toBeVisible();
    await page.click("#newDmBtn");
    await page.locator(`.peer-row[data-username="${peer}"]`).click();
    for (const text of ["history one", "history two"]) {
      await page.fill("#chatInput", text);
      await page.press("#chatInput", "Enter");
    }
    await expect(page.locator('#feed .note[data-status="sent"]')).toHaveCount(2);

    // Reload: session cookie restores the office; SQLite `dm-threads`/`dm-history`
    // rebuilds the DM thread while the Region RAM session was wiped on disconnect.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForVoffice(page);
    await page.waitForFunction(() => {
      const office = document.getElementById("office");
      return !!office && !office.classList.contains("is-hidden");
    });
    await page.click("#chatBubble");
    await expect(page.locator("#chatInput")).toBeFocused();
    await expect(page.locator("#ltab-region")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#feed .note")).toHaveCount(0, { timeout: 10_000 });
    await expect(page.locator("#feed")).not.toContainText("region history");
    await expect(page.locator(".feed-empty")).toContainText("This region is quiet");

    await page.click("#ltab-whisper");
    await expect(page.locator("#dmInbox")).toBeVisible();
    await page.locator(".dm-thread-row").first().click();
    const dmNotes = page.locator("#feed .note");
    await expect(dmNotes).toHaveCount(2, { timeout: 10_000 });
    await expect(dmNotes.nth(0)).toContainText("history one");
    await expect(dmNotes.nth(1)).toContainText("history two");
    for (const i of [0, 1]) {
      const row = dmNotes.nth(i);
      await expect(row).toHaveClass(/me/);
      await expect(row).toHaveAttribute("data-status", "sent");
      const id = await row.getAttribute("data-message-id");
      expect(id && id.length > 0 && id.length <= 64).toBe(true);
      await expect(row.locator(".note-time")).toHaveText(/^\d{2}:\d{2}$/);
    }
    await expect(page.locator("#loadOlderHistory")).toHaveCount(0);
    expect(account.errors).toEqual([]);
  } finally {
    await account.close();
  }
});
