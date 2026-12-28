// Browser regression for the chat ledger redesign + offline PM flow:
//  - Whispers tab opens a searchable colleague directory (online + offline)
//  - an offline colleague can be addressed by clicking, with @handle presence
//  - the queued whisper arrives when the recipient next signs in (RAM inbox)
//  - the incoming note's Reply action re-addresses the now-offline sender

import { expect, type Page, test } from "@playwright/test";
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

async function signOutUi(page: Page): Promise<void> {
  await page.click("#accountBtn");
  await expect(page.locator("#accountModal")).toBeVisible();
  await page.click("#accountSignout");
  await expect(page.locator("#lobby")).toBeVisible();
}

test("Whispers addresses an offline colleague from the directory and their reply comes back", async ({
  browser,
}) => {
  const mateUser = "offlinemate";
  const matePass = "pw-123456";
  const signed = await signupViaApi(server.baseUrl, mateUser, matePass, "Offline Mate");
  expect(signed.status).toBe(200);
  const errors: string[] = [];

  // 1. Admin opens Whispers, finds the offline colleague, and sends a note.
  const admin = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const adminPage = await admin.newPage();
  adminPage.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(adminPage, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await adminPage.click("#chatBubble");
    await expect(adminPage.locator("#chatLedger")).toBeVisible();
    await expect(adminPage.locator(".ledger-title")).toHaveText("Chat");
    await adminPage.click("#ltab-whisper");
    await expect(adminPage.locator("#dmInbox")).toBeVisible();
    await adminPage.click("#newDmBtn");
    await expect(adminPage.locator("#whisperPicker")).toBeVisible();
    const mateRow = adminPage.locator(`.peer-row[data-username="${mateUser}"]`);
    await expect(mateRow).toBeVisible();
    await expect(mateRow).toContainText("Offline Mate");
    await expect(mateRow).toContainText("@offlinemate");
    await expect(mateRow).toContainText("Offline");

    await adminPage.fill("#whisperSearch", "offlinemate");
    await expect(adminPage.locator("#whisperPeers .peer-row")).toHaveCount(1);
    await adminPage.locator(`.peer-row[data-username="${mateUser}"]`).click();
    await expect(adminPage.locator("#whisperPicker")).toHaveCount(0);
    await expect(adminPage.locator("#whisperTo")).toBeVisible();
    await expect(adminPage.locator("#whisperToName")).toHaveText("Offline Mate");
    await expect(adminPage.locator("#whisperToHandle")).toHaveText("@offlinemate");
    await expect(adminPage.locator("#whisperToStatus")).toContainText("offline");
    await expect(adminPage.locator("#chatInput")).toBeFocused();

    await adminPage.fill("#chatInput", "See you tomorrow morning");
    await adminPage.press("#chatInput", "Enter");
    const mine = adminPage.locator("#feed .note.me.whisper");
    await expect(mine).toContainText("You → Offline Mate");
    await expect(mine).toContainText("See you tomorrow morning");
    await expect(adminPage.locator("#toasts")).toContainText(
      "Whisper left for Offline Mate — delivered when they return"
    );
    await signOutUi(adminPage);
    await admin.close();

    // 2. Offline Mate signs in; the queued RAM whisper is delivered on join.
    const mate = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const matePage = await mate.newPage();
    matePage.on("pageerror", (e) => errors.push(String(e)));
    try {
      await loginViaUi(matePage, server.baseUrl, mateUser, matePass);
      await expect(matePage.locator("#chatCount")).toHaveText("1");
      await expect(matePage.locator("#chatBubble")).toHaveAttribute(
        "aria-label",
        "Open chat — 1 unread"
      );
      await matePage.click("#chatBubble");
      await expect(matePage.locator("#chatInput")).toBeFocused();
      await expect(matePage.locator("#ltab-whisper")).toHaveClass(/has-unread/);
      await matePage.click("#ltab-whisper");
      await expect(matePage.locator("#dmInbox")).toBeVisible();
      await matePage.locator(".dm-thread-row").first().click();
      const incoming = matePage.locator("#feed .note.whisper");
      await expect(incoming).toContainText("See you tomorrow morning");
      await expect(incoming.locator(".who")).toHaveText("baseline-admin");
      await expect(incoming.locator(".note-reply-btn")).toBeAttached();

      // In the isolated thread view, the composer is already pinned to the
      // now-offline admin by their durable handle.
      await expect(matePage.locator("#whisperPicker")).toHaveCount(0);
      await expect(matePage.locator("#whisperToName")).toHaveText("baseline-admin");
      await expect(matePage.locator("#whisperToStatus")).toContainText("offline");
      await expect(matePage.locator("#chatInput")).toBeFocused();
      await matePage.fill("#chatInput", "Thanks — got it!");
      await matePage.press("#chatInput", "Enter");
      await expect(matePage.locator("#feed .note.me.whisper").last()).toContainText(
        "Thanks — got it!"
      );
      await signOutUi(matePage);
    } finally {
      await mate.close();
    }

    // 3. Admin signs back in and receives the reply queued in RAM.
    const adminAgain = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page2 = await adminAgain.newPage();
    page2.on("pageerror", (e) => errors.push(String(e)));
    try {
      await loginViaUi(page2, server.baseUrl, ADMIN_USER, ADMIN_PASS);
      await expect(page2.locator("#chatCount")).toHaveText("1");
      await page2.click("#chatBubble");
      await page2.click("#ltab-whisper");
      await expect(page2.locator("#dmInbox")).toBeVisible();
      await page2.locator(".dm-thread-row").first().click();
      const reply = page2.locator("#feed .note.whisper:not(.me)");
      await expect(reply).toContainText("Thanks — got it!");
      await expect(reply.locator(".who")).toHaveText("Offline Mate");
    } finally {
      await adminAgain.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await admin.close().catch(() => {});
  }
});

test("mobile: Whispers picker fits the phone ledger and shows offline colleagues", async ({
  browser,
}) => {
  const signed = await signupViaApi(server.baseUrl, "pocketpal", "pw-123456", "Pocket Pal");
  expect(signed.status).toBe(200);
  const context = await browser.newContext({
    viewport: { width: 360, height: 640 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await page.click("#chatBubble");
    await expect(page.locator("#chatLedger")).toBeVisible();
    await page.click("#ltab-whisper");
    await expect(page.locator("#dmInbox")).toBeVisible();
    await page.click("#newDmBtn");
    await expect(page.locator("#whisperPicker")).toBeVisible();
    const pal = page.locator('.peer-row[data-username="pocketpal"]');
    await expect(pal).toBeVisible();
    const layout = await page.evaluate(() => {
      const ledger = document.getElementById("chatLedger")!.getBoundingClientRect();
      const input = document.getElementById("whisperSearch")!.getBoundingClientRect();
      const row = document.querySelector<HTMLElement>(".peer-row")!.getBoundingClientRect();
      return {
        docW: document.documentElement.scrollWidth,
        innerW: innerWidth,
        ledger: { x: ledger.x, y: ledger.y, right: ledger.right, bottom: ledger.bottom },
        input: { w: input.width, h: input.height },
        row: { w: row.width, h: row.height },
        searchVisible: document.getElementById("whisperSearch")!.getClientRects().length > 0,
      };
    });
    expect(layout.docW).toBeLessThanOrEqual(layout.innerW);
    expect(layout.ledger.x).toBeGreaterThanOrEqual(0);
    expect(layout.ledger.right).toBeLessThanOrEqual(layout.innerW + 0.5);
    expect(layout.ledger.bottom).toBeLessThanOrEqual(640 + 0.5);
    expect(layout.searchVisible).toBe(true);
    expect(layout.input.h).toBeGreaterThanOrEqual(24);
    expect(layout.row.h).toBeGreaterThanOrEqual(24);
    await pal.click();
    await expect(page.locator("#whisperToName")).toHaveText("Pocket Pal");
    const composerBox = await page.evaluate(() => {
      const send = document.getElementById("sendBtn")!.getBoundingClientRect();
      const composer = document.getElementById("chatInput")!.getBoundingClientRect();
      return {
        send: { w: send.width, h: send.height },
        composer: { w: composer.width, h: composer.height },
        inputVisible: document.getElementById("chatInput")!.getClientRects().length > 0,
      };
    });
    expect(composerBox.inputVisible).toBe(true);
    expect(composerBox.composer.h).toBeGreaterThanOrEqual(24);
    expect(composerBox.send.w).toBeGreaterThanOrEqual(24);
    expect(composerBox.send.h).toBeGreaterThanOrEqual(24);
    await page.fill("#chatInput", "Hello from the phone");
    await page.press("#chatInput", "Enter");
    await expect(page.locator("#feed .note.me.whisper")).toContainText("Hello from the phone");
  } finally {
    await context.close();
  }
});
