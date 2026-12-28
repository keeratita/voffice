// Browser coverage: group DMs:
//  - directory picker Group mode multi-selects 2+ colleagues (Bob + offline Cara)
//  - one group whisper fans out to the online recipient and queues for offline
//  - the recipient replies to the whole thread (shared group id/members)
//  - the offline member receives both queued group copies on next sign-in

import { type Browser, expect, type Page, test } from "@playwright/test";
import { loginViaUi, signupViaApi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function openOffice(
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

async function openLedgerLoadingDirectory(page: Page): Promise<void> {
  const directoryLoaded = page.waitForResponse(
    (res) => res.url().endsWith("/members") && res.request().method() === "GET"
  );
  await page.click("#chatBubble");
  await directoryLoaded;
  await expect(page.locator("#chatLedger")).toBeVisible();
}

test("directory-started group whisper fans out, replies in-thread, and queues offline members", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const aliceUser = `galice${suffix}`;
  const bobUser = `gbob${suffix}`;
  const caraUser = `gcara${suffix}`;
  const aliceName = "Group Alice";
  const bobName = "Group Bob";
  const caraName = "Group Cara";
  const password = "Group-pass-12";
  for (const [username, name] of [
    [aliceUser, aliceName],
    [bobUser, bobName],
    [caraUser, caraName],
  ] as const) {
    expect((await signupViaApi(server.baseUrl, username, password, name)).status).toBe(200);
  }

  test.setTimeout(120_000);
  const alice = await openOffice(browser, aliceUser, password);
  const bob = await openOffice(browser, bobUser, password);
  try {
    // Alice starts a directory-started group with Bob + offline Cara.
    await openLedgerLoadingDirectory(alice.page);
    await alice.page.click("#ltab-whisper");
    await expect(alice.page.locator("#dmInbox")).toBeVisible();
    await alice.page.click("#newDmBtn");
    await expect(alice.page.locator("#whisperPicker")).toBeVisible();
    const groupToggle = alice.page.locator("#groupWhisperToggle");
    await expect(groupToggle).toHaveAttribute("aria-pressed", "false");
    await groupToggle.click();
    await expect(groupToggle).toHaveAttribute("aria-pressed", "true");
    const tray = alice.page.locator("#whisperGroupTray");
    await expect(tray).toBeVisible();
    const start = alice.page.locator("#startGroupWhisper");
    await expect(start).toBeDisabled();
    expect((await start.textContent())?.trim()).toBe("Start group (0)");

    const bobRow = alice.page.locator(`.peer-row[data-username="${bobUser}"]`);
    const caraRow = alice.page.locator(`.peer-row[data-username="${caraUser}"]`);
    await expect(bobRow).toBeVisible();
    await expect(caraRow).toBeVisible();
    await bobRow.click();
    await expect(bobRow).toHaveClass(/selected/);
    await expect(bobRow).toHaveAttribute("aria-pressed", "true");
    await expect(bobRow).toHaveAttribute(
      "aria-label",
      `Remove ${bobName} (@${bobUser}) from group whisper`
    );
    await caraRow.click();
    await expect(caraRow).toHaveClass(/selected/);
    const chips = tray.locator(".group-chip");
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toContainText(bobName);
    await expect(chips.nth(1)).toContainText(caraName);
    await expect(start).toBeEnabled();
    expect((await start.textContent())?.trim()).toBe("Start group (2)");

    await start.click();
    await expect(alice.page.locator("#whisperPicker")).toBeHidden();
    const banner = alice.page.locator("#whisperTo");
    await expect(banner).toBeVisible();
    await expect(banner.locator(".whisper-kicker")).toHaveText("Group");
    const recipientChips = banner.locator(".whisper-group-chip");
    await expect(recipientChips).toHaveCount(2);
    await expect(recipientChips.nth(0)).toHaveAttribute("data-username", bobUser);
    await expect(recipientChips.nth(1)).toHaveAttribute("data-username", caraUser);
    await expect(alice.page.locator("#whisperToStatus")).toHaveText("2 people");
    expect((await alice.page.locator("#chatInput").getAttribute("placeholder")) ?? "").toContain(
      "Message group (2)"
    );
    await expect(alice.page.locator("#chatInput")).toBeFocused();

    await alice.page.fill("#chatInput", "Team huddle at 3");
    await alice.page.press("#chatInput", "Enter");
    const aliceOwn = alice.page.locator("#feed .note.me.whisper").last();
    await expect(aliceOwn).toContainText(`You → ${bobName}, ${caraName}`);
    await expect(aliceOwn).toContainText("Team huddle at 3");
    await expect(aliceOwn.locator(".note-group-tag")).toHaveText("Group");
    await expect(alice.page.locator("#toasts")).toContainText(
      "Group whisper sent — offline members get it when they return"
    );

    // Bob (online target) receives the group copy and replies to the whole thread.
    await expect(bob.page.locator("#chatCount")).toHaveText("1");
    await expect(bob.page.locator("#chatBubble")).toHaveAttribute(
      "aria-label",
      "Open chat — 1 unread"
    );
    await openLedgerLoadingDirectory(bob.page);
    await bob.page.click("#ltab-whisper");
    await expect(bob.page.locator("#dmInbox")).toBeVisible();
    await bob.page.locator('.dm-thread-row[data-thread^="group:"]').first().click();
    const bobIncoming = bob.page.locator("#feed .note.whisper").last();
    await expect(bobIncoming).toContainText("Team huddle at 3");
    await expect(bobIncoming.locator(".who")).toHaveText(aliceName);
    await expect(bobIncoming.locator(".note-group-tag")).toHaveText("Group");
    await expect(bobIncoming.locator(".note-reply-btn")).toBeAttached();
    await expect(bob.page.locator("#whisperPicker")).toHaveCount(0);
    await expect(bob.page.locator("#whisperToGroup .whisper-group-chip")).toHaveCount(2);
    await expect(bob.page.locator("#whisperToGroup .whisper-group-chip").nth(0)).toHaveAttribute(
      "data-username",
      aliceUser
    );
    await expect(bob.page.locator("#whisperToGroup .whisper-group-chip").nth(1)).toHaveAttribute(
      "data-username",
      caraUser
    );
    await expect(bob.page.locator("#chatInput")).toBeFocused();
    await bob.page.fill("#chatInput", "Count me in");
    await bob.page.press("#chatInput", "Enter");
    await expect(bob.page.locator("#feed .note.me.whisper").last()).toContainText("Count me in");
    await expect(
      bob.page.locator("#feed .note.me.whisper").last().locator(".note-group-tag")
    ).toHaveText("Group");

    // Alice (viewing Whispers) gets Bob's reply appended in the same thread.
    const aliceReply = alice.page.locator("#feed .note.whisper", { hasText: "Count me in" });
    await expect(aliceReply).toBeVisible();
    await expect(aliceReply.locator(".who")).toHaveText(bobName);
    await expect(aliceReply.locator(".note-group-tag")).toHaveText("Group");

    // Offline Cara signs in later: both queued group copies arrive with metadata.
    const cara = await openOffice(browser, caraUser, password);
    try {
      await expect(cara.page.locator("#chatCount")).toHaveText("2");
      await openLedgerLoadingDirectory(cara.page);
      await cara.page.click("#ltab-whisper");
      await expect(cara.page.locator("#dmInbox")).toBeVisible();
      await cara.page.locator('.dm-thread-row[data-thread^="group:"]').first().click();
      const caraNotes = cara.page.locator("#feed .note.whisper");
      await expect(caraNotes).toHaveCount(2);
      await expect(cara.page.locator("#feed")).toContainText("Team huddle at 3");
      await expect(cara.page.locator("#feed")).toContainText("Count me in");
      await expect(caraNotes.locator(".note-group-tag")).toHaveCount(2);
    } finally {
      await cara.close();
    }

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await alice.close();
    await bob.close();
  }
});
