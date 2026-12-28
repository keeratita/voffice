// Browser coverage: availability/status rides presence, roster/profile
// show it, and Do Not Disturb silences chat/poke alert cues while unread and
// mention highlights still record.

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
  opts: { instrumentAlerts?: boolean } = {}
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (opts.instrumentAlerts) {
    await context.addInitScript(() => {
      const w = window as unknown as {
        Notification?: unknown;
        __notificationState?: { permission: string };
        __notifications?: Array<{ title: string; options?: Record<string, unknown> }>;
        __oscCount?: number;
      };
      const state = { permission: "default" };
      const shown: Array<{ title: string; options?: Record<string, unknown> }> = [];
      class FakeNotification {
        constructor(title: string, options?: Record<string, unknown>) {
          shown.push({ title, options });
        }
        static requestPermission = async () => {
          state.permission = "granted";
          return "granted";
        };
      }
      Object.defineProperty(FakeNotification, "permission", {
        get: () => state.permission,
      });
      w.Notification = FakeNotification;
      w.__notificationState = state;
      w.__notifications = shown;
      w.__oscCount = 0;
      const Ctx = (window as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
      if (Ctx?.prototype) {
        const proto = Ctx.prototype as unknown as {
          createOscillator: (...args: unknown[]) => unknown;
        };
        const orig = proto.createOscillator;
        if (typeof orig === "function") {
          proto.createOscillator = function (this: AudioContext, ...args: unknown[]) {
            w.__oscCount = (w.__oscCount ?? 0) + 1;
            return orig.apply(this, args);
          };
        }
      }
    });
  }
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, errors, close: () => context.close() };
}

const oscCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { __oscCount?: number }).__oscCount ?? 0);
const notificationCount = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __notifications?: unknown[] }).__notifications?.length ?? 0
  );

test("availability status + status text ride presence and DND silences alerts", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const aliceUser = `p2alice${suffix}`;
  const bobUser = `p2bob${suffix}`;
  const aliceName = "P2 Alice";
  const bobName = "P2 Bob";
  const password = "Presence-pass-1";
  expect((await signupViaApi(server.baseUrl, aliceUser, password, aliceName)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, bobUser, password, bobName)).status).toBe(200);

  test.setTimeout(120_000);
  const alice = await enterOffice(browser, aliceUser, password, { instrumentAlerts: true });
  const bob = await enterOffice(browser, bobUser, password);
  try {
    // Alice opts into browser notifications, then leaves the ledger closed.
    await alice.page.click("#chatBubble");
    await expect(alice.page.locator("#chatLedger")).toBeVisible();
    const notifyBtn = alice.page.locator("#chatNotifyToggle");
    await expect(notifyBtn).toBeEnabled();
    await notifyBtn.click();
    await expect(notifyBtn).toHaveAttribute("aria-pressed", "true");
    await alice.page.click("#ledgerClose");
    await expect(alice.page.locator("#chatBubble")).toBeVisible();

    // Set DND + text from her own roster profile card.
    await alice.page.click("#onlineToggle");
    await expect(alice.page.locator("#onlineRoster")).toBeVisible();
    const ownRow = alice.page.locator("#onlineRoster .online-person").first();
    await ownRow.locator(".member-profile-btn").click();
    const form = alice.page.locator("#presenceForm");
    await expect(form).toBeVisible();
    await form.locator('.status-choice[data-status="dnd"]').click();
    await expect(form.locator('.status-choice[data-status="dnd"]')).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await form.locator("#presenceText").fill("Deep focus");
    await form.locator("#presenceSave").click();
    await expect(alice.page.locator("#toasts")).toContainText(
      "Do not disturb · Deep focus — alerts silenced"
    );
    await expect(
      alice.page.locator("#onlineRoster .online-person").filter({ hasText: aliceName }).first()
    ).toContainText("Do not disturb · Deep focus");
    // Close profile then roster (Escape returns focus each layer).
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");
    await expect(alice.page.locator("#onlineToggle")).toHaveAttribute("aria-expanded", "false");

    // Bob sees Alice's availability in the roster search and profile card.
    await bob.page.click("#onlineToggle");
    const roster = bob.page.locator("#onlineRoster");
    await expect(roster).toBeVisible();
    await roster.locator("#rosterSearch").fill(aliceUser);
    const aliceRow = roster.locator(".online-person").first();
    await expect(aliceRow).toContainText(aliceName);
    await expect(aliceRow).toContainText("Do not disturb · Deep focus");
    await aliceRow.locator(".member-profile-btn").click();
    await expect(bob.page.locator("#profileStatus")).toContainText("Do not disturb · Deep focus");

    // Poke is silenced by DND (no toast/chime) on Alice.
    const oscBeforePoke = await oscCount(alice.page);
    await bob.page.locator("#profilePoke").click();
    await alice.page.waitForTimeout(350);
    await expect(alice.page.locator("#toasts")).not.toContainText("poked you");
    expect(await oscCount(alice.page)).toBe(oscBeforePoke);
    await bob.page.locator("#profileClose").click();
    await bob.page.keyboard.press("Escape");

    // Bob mentions Alice in Region (`Here`, both spawn in West Lounge) while she
    // is DND and the ledger is closed: unread ticks, but no toast, sound or
    // browser notification fires.
    await bob.page.click("#chatBubble");
    await expect(bob.page.locator("#chatInput")).toBeFocused();
    await expect(bob.page.locator("#ltab-region")).toHaveAttribute("aria-selected", "true");
    await bob.page.fill("#chatInput", `@${aliceUser} quiet ping`);
    await bob.page.press("#chatInput", "Enter");
    await expect(bob.page.locator("#feed .note.me")).toContainText(`@${aliceUser}`);
    await alice.page.waitForTimeout(350);
    await expect(alice.page.locator("#toasts")).not.toContainText(`${bobName} mentioned you`);
    expect(await notificationCount(alice.page)).toBe(0);
    const oscAfterDndMention = await oscCount(alice.page);
    expect(oscAfterDndMention).toBe(oscBeforePoke);
    await expect(alice.page.locator("#chatCount")).toHaveText("1");
    await expect(alice.page.locator("#chatBubble")).toHaveAttribute(
      "aria-label",
      "Open chat — 1 unread"
    );

    // Back Online: a second mention toasts, plays the chime and notifies.
    await alice.page.click("#onlineToggle");
    await alice.page
      .locator("#onlineRoster .online-person")
      .first()
      .locator(".member-profile-btn")
      .click();
    await alice.page.locator('#presenceForm .status-choice[data-status="online"]').click();
    await alice.page.locator("#presenceText").fill("");
    await alice.page.locator("#presenceSave").click();
    await expect(alice.page.locator("#toasts")).toContainText("Status set: Online");
    await alice.page.keyboard.press("Escape");
    await alice.page.keyboard.press("Escape");

    await bob.page.fill("#chatInput", `@${aliceUser} back online`);
    await bob.page.press("#chatInput", "Enter");
    await expect(alice.page.locator("#toasts")).toContainText(`${bobName} mentioned you`);
    await expect.poll(async () => notificationCount(alice.page)).toBe(1);
    await expect
      .poll(async () => (await oscCount(alice.page)) - oscAfterDndMention)
      .toBeGreaterThanOrEqual(2);
    await expect(alice.page.locator("#chatCount")).toHaveText("2");

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await alice.close();
    await bob.close();
  }
});
