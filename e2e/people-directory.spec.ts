// Browser coverage: searchable people directory roster + profile cards.
//  - live presence rows expose durable @handles and Regions
//  - directory-only colleagues appear as out of office and remain whisperable
//  - profile cards route online Whisper + live Poke and close cleanly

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

async function openPage(
  browser: import("@playwright/test").Browser,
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

test("roster search + profile cards start online and offline whispers and poke live peers", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const bobUser = `p1bob${suffix}`;
  const zoeUser = `p1zoe${suffix}`;
  const password = "People-pass-9";
  expect((await signupViaApi(server.baseUrl, bobUser, password, "Bob Builder")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, zoeUser, password, "Zoe Offline")).status).toBe(200);

  const admin = await openPage(browser, ADMIN_USER, ADMIN_PASS);
  const bob = await openPage(browser, bobUser, password);
  try {
    await admin.page.click("#onlineToggle");
    const roster = admin.page.locator("#onlineRoster");
    await expect(roster).toBeVisible();
    await expect(roster.locator("#rosterSearch")).toBeVisible();

    // Give the initial /members fetch a chance to populate directory rows.
    const search = roster.locator("#rosterSearch");
    await search.fill(bobUser);
    await expect.poll(async () => roster.locator(".online-person").count()).toBe(1);
    const bobRow = roster.locator(".online-person").first();
    await expect(bobRow).toContainText("Bob Builder");
    await expect(bobRow).toContainText(`@${bobUser}`);
    await expect(bobRow).toContainText("West Lounge");
    await expect(bobRow.locator(".online-member")).toHaveAttribute(
      "aria-label",
      `Whisper to Bob Builder (@${bobUser})`
    );

    // Profile card for a present peer exposes live Poke + Whisper.
    await bobRow.locator(".member-profile-btn").click();
    const card = admin.page.locator("#profileCard");
    await expect(card).toBeVisible();
    await expect(card.locator("#profileHandle")).toHaveText(`@${bobUser}`);
    await expect(card.locator("#profileWhere")).toContainText("West Lounge");
    await card.locator("#profilePoke").click();
    await expect(bob.page.locator("#toasts")).toContainText(`${ADMIN_USER} poked you`);

    await card.locator("#profileWhisper").click();
    await expect(admin.page.locator("#chatLedger")).toBeVisible();
    await expect(admin.page.locator("#whisperToName")).toHaveText("Bob Builder");
    await expect(admin.page.locator("#whisperToHandle")).toHaveText(`@${bobUser}`);
    await admin.page.fill("#chatInput", "Hi Bob, found you in the roster");
    await admin.page.press("#chatInput", "Enter");
    await expect(admin.page.locator("#feed .note.me.whisper")).toContainText(
      "Hi Bob, found you in the roster"
    );
    await expect(bob.page.locator("#chatCount")).toHaveText("1");
    await bob.page.click("#chatBubble");
    await expect(bob.page.locator("#ltab-whisper")).toHaveClass(/has-unread/);
    await bob.page.click("#ltab-whisper");
    await expect(bob.page.locator("#dmInbox")).toBeVisible();
    await bob.page.locator(".dm-thread-row").first().click();
    await expect(bob.page.locator("#feed .note.whisper")).toContainText(
      "Hi Bob, found you in the roster"
    );

    // Offline directory colleague: search, profile card (no Poke), whisper by
    // durable handle opens the pinned strip.
    await admin.page.click("#ledgerClose");
    await admin.page.click("#onlineToggle");
    await roster.locator("#rosterSearch").fill(zoeUser);
    await expect.poll(async () => roster.locator(".online-person").count()).toBe(1);
    const zoeRow = roster.locator(".online-person").first();
    await expect(zoeRow).toContainText("Zoe Offline");
    await expect(zoeRow).toContainText("Out of office");
    await expect(zoeRow.locator(".online-member")).toHaveAttribute(
      "aria-label",
      `Whisper to Zoe Offline (@${zoeUser}), out of office`
    );

    await zoeRow.locator(".member-profile-btn").click();
    await expect(card).toBeVisible();
    await expect(card.locator("#profileHandle")).toHaveText(`@${zoeUser}`);
    await expect(card.locator("#profileWhere")).toHaveText("Out of office");
    await expect(card.locator("#profilePoke")).toHaveCount(0);
    await card.locator("#profileWhisper").click();
    await expect(admin.page.locator("#whisperToName")).toHaveText("Zoe Offline");
    await expect(admin.page.locator("#whisperToHandle")).toHaveText(`@${zoeUser}`);
    await expect(admin.page.locator("#whisperToStatus")).toContainText("offline");
    await expect(admin.page.locator("#toasts")).toContainText(
      "Now whispering to Zoe Offline — offline, notes wait for them"
    );

    expect(admin.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await admin.close();
    await bob.close();
  }
});
