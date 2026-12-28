// Browser gate: @mention autocomplete + highlighted recipient alert, mention/
// whisper toasts + opt-in browser notifications, per-tab unread counts that
// reset only on view, and the chat sound toggle.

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
      // Count WebAudio oscillators created by chime/chatChime so the chat
      // sound toggle can be observed without capturing actual audio.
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

test("mentions auto-complete + highlight, alerts toast/notify/sound, and per-tab unread resets on view", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const aliceUser = `c2alice${suffix}`;
  const bobUser = `c2bob${suffix}`;
  const aliceName = "C2 Alice";
  const bobName = "C2 Bob";
  const password = "Chat-pass-12";
  expect((await signupViaApi(server.baseUrl, aliceUser, password, aliceName)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, bobUser, password, bobName)).status).toBe(200);

  test.setTimeout(120_000);
  const alice = await enterOffice(browser, aliceUser, password);
  const bob = await enterOffice(browser, bobUser, password, { instrumentAlerts: true });
  try {
    // Bob opts in to browser notifications from the ledger header (fake
    // Notification requests "granted"), then collapses the ledger.
    await bob.page.click("#chatBubble");
    await expect(bob.page.locator("#chatLedger")).toBeVisible();
    const notifyBtn = bob.page.locator("#chatNotifyToggle");
    await expect(notifyBtn).toBeEnabled();
    await expect(notifyBtn).toHaveAttribute("aria-label", "Enable browser notifications");
    await expect(notifyBtn).toHaveAttribute("aria-pressed", "false");
    await notifyBtn.click();
    await expect(notifyBtn).toHaveAttribute("aria-pressed", "true");
    await expect(notifyBtn).toHaveAttribute("aria-label", "Turn off browser notifications");
    expect(
      await bob.page.evaluate(
        () =>
          (window as unknown as { __notificationState: { permission: string } }).__notificationState
            .permission
      )
    ).toBe("granted");
    // Chat sound defaults on; toggle reflects pressed state.
    const soundBtn = bob.page.locator("#chatSoundToggle");
    await expect(soundBtn).toHaveAttribute("aria-pressed", "true");
    await expect(soundBtn).toHaveAttribute("aria-label", "Mute chat notification sound");
    await bob.page.click("#ledgerClose");
    await expect(bob.page.locator("#chatBubble")).toBeVisible();

    // Alice opens the ledger (directory fetch loads colleagues for autocomplete).
    const directoryLoaded = alice.page.waitForResponse(
      (res) => res.url().endsWith("/members") && res.request().method() === "GET"
    );
    await alice.page.click("#chatBubble");
    await directoryLoaded;
    await expect(alice.page.locator("#chatInput")).toBeFocused();
    await expect(alice.page.locator("#ltab-region")).toHaveAttribute("aria-selected", "true");

    const input = alice.page.locator("#chatInput");
    await input.pressSequentially("@Bob");
    const palette = alice.page.locator("#mentionPalette");
    await expect(palette).toBeVisible();
    const option = alice.page.locator(`#mentionOpt-${bobUser}`);
    await expect(option).toBeVisible();
    await expect(option).toContainText(bobName);
    await expect(option).toContainText(`@${bobUser}`);
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveAttribute("aria-expanded", "true");
    await expect(input).toHaveAttribute("aria-activedescendant", `mentionOpt-${bobUser}`);
    await input.press("Enter"); // autocomplete pick (does not send)
    await expect(input).toHaveValue(`@${bobUser} `);
    await expect(palette).toHaveCount(0);
    await expect(input).toHaveAttribute("aria-expanded", "false");
    await alice.page.keyboard.type("check this");
    await input.press("Enter");
    await expect(alice.page.locator("#feed .note.me", { hasText: `@${bobUser}` })).toContainText(
      "check this"
    );

    // Bob (ledger closed): mention toast, captured browser notification and
    // the chat alert tone fire; Everyone unread reaches the bubble.
    await expect(bob.page.locator("#toasts")).toContainText(`${aliceName} mentioned you`);
    await expect
      .poll(async () =>
        bob.page.evaluate(() => {
          const w = window as unknown as {
            __notifications?: Array<{ title: string; options?: Record<string, unknown> }>;
            __oscCount?: number;
          };
          return {
            notifications: w.__notifications ?? [],
            oscCount: w.__oscCount ?? 0,
          };
        })
      )
      .toMatchObject({
        notifications: [
          {
            title: `${aliceName} mentioned you`,
            options: expect.objectContaining({ body: "Open vOffice to read it" }),
          },
        ],
      });
    const afterMentionOsc = await bob.page.evaluate(
      () => (window as unknown as { __oscCount?: number }).__oscCount ?? 0
    );
    expect(afterMentionOsc).toBeGreaterThanOrEqual(2); // mention chime is two notes
    await expect(bob.page.locator("#chatCount")).toHaveText("1");
    await expect(bob.page.locator("#chatBubble")).toHaveAttribute(
      "aria-label",
      "Open chat — 1 unread"
    );

    // Bob opens the ledger: active Everyone clears, the highlighted mention
    // is rendered with.mention inside the note and.mentioned on the note.
    await bob.page.click("#chatBubble");
    await expect(bob.page.locator("#feed .note")).toHaveCount(1);
    const mentionNote = bob.page.locator("#feed .note").first();
    await expect(mentionNote).toHaveClass(/mentioned/);
    await expect(mentionNote.locator(".note-text .mention")).toHaveText(`@${bobUser}`);
    await expect(mentionNote.locator(".note-text")).toContainText("check this");
    await expect(bob.page.locator("#chatBubble")).toHaveClass(/is-hidden/);
    await expect(bob.page.locator("#ltab-region .ltab-badge")).toHaveCount(0);

    // Both spawn inside West Lounge: the contextual Slot 2 is Region, so
    // Nearby is not offered here (4-tab chrome is gone).
    await expect(alice.page.locator("#ltab-nearby")).toHaveCount(0);
    await expect(alice.page.locator("#ltab-region")).toContainText("West Lounge");
    await expect(bob.page.locator("#ltab-nearby")).toHaveCount(0);

    // Sound off: switch Bob to Messages so the second Region mention increments
    // Region unread, still toasts/notifies, and creates no new alert oscillators.
    await bob.page.click("#chatSoundToggle");
    await expect(bob.page.locator("#chatSoundToggle")).toHaveAttribute("aria-pressed", "false");
    await bob.page.click("#ltab-whisper");
    const oscWhileMuted = await bob.page.evaluate(
      () => (window as unknown as { __oscCount?: number }).__oscCount ?? 0
    );

    await alice.page.click("#ltab-region");
    await alice.page.fill("#chatInput", `@${bobUser} region ping`);
    await alice.page.press("#chatInput", "Enter");
    await expect(bob.page.locator("#ltab-region .ltab-badge")).toHaveText("1");
    await expect(bob.page.locator("#ltab-region")).toHaveClass(/has-unread/);
    await expect
      .poll(async () =>
        bob.page.evaluate(
          () => (window as unknown as { __notifications?: unknown[] }).__notifications?.length ?? 0
        )
      )
      .toBe(2);
    await bob.page.waitForTimeout(200);
    expect(
      await bob.page.evaluate(() => (window as unknown as { __oscCount?: number }).__oscCount ?? 0)
    ).toBe(oscWhileMuted); // sound toggle suppressed the mention cue

    // Another Region message (no mention) and a whisper from Alice add only
    // their own tab's unread + the direct whisper alert.
    await alice.page.fill("#chatInput", "region hello");
    await alice.page.press("#chatInput", "Enter");
    await expect(bob.page.locator("#ltab-region .ltab-badge")).toHaveText("2");
    await expect(bob.page.locator("#ltab-region")).toHaveAttribute(
      "aria-label",
      expect.stringContaining("unread")
    );

    await alice.page.click("#ltab-whisper");
    await expect(alice.page.locator("#dmInbox")).toBeVisible();
    await alice.page.click("#newDmBtn");
    await expect(alice.page.locator("#whisperPicker")).toBeVisible();
    const bobRow = alice.page.locator(`.peer-row[data-username="${bobUser}"]`);
    await bobRow.click();
    await expect(alice.page.locator("#whisperToName")).toHaveText(bobName);
    await alice.page.fill("#chatInput", "psst");
    await alice.page.press("#chatInput", "Enter");
    await expect(bob.page.locator("#ltab-whisper .ltab-badge")).toHaveText("1");
    await expect(bob.page.locator("#ltab-whisper")).toHaveClass(/has-unread/);
    await expect(bob.page.locator("#toasts")).toContainText(`${aliceName} whispered you`);
    await expect
      .poll(async () =>
        bob.page.evaluate(() =>
          (
            (window as unknown as { __notifications?: Array<{ title: string }> }).__notifications ??
            []
          ).map((n) => n.title)
        )
      )
      .toContain(`${aliceName} whispered you`);

    // Tab badges summarize unread; viewing each contextual tab resets only
    // that count (Everyone already cleared on open).
    await expect(bob.page.locator("#ltab-region .ltab-badge")).toHaveText("2");
    await expect(bob.page.locator("#ltab-whisper .ltab-badge")).toHaveText("1");
    await bob.page.click("#ltab-region");
    await expect(bob.page.locator("#ltab-region .ltab-badge")).toHaveCount(0);
    await expect(bob.page.locator("#ltab-region")).not.toHaveClass(/has-unread/);
    await expect(bob.page.locator("#ltab-whisper .ltab-badge")).toHaveText("1");
    await bob.page.click("#ltab-whisper");
    await expect(bob.page.locator("#dmInbox")).toBeVisible();
    await bob.page.locator(".dm-thread-row").first().click();
    await expect(bob.page.locator("#ltab-whisper .ltab-badge")).toHaveCount(0);
    await expect(bob.page.locator("#ltab-whisper")).not.toHaveClass(/has-unread/);
    await expect(bob.page.locator("#ltab-whisper")).toHaveAttribute("aria-label", "Messages");

    // Turning browser notifications back off reflects in the opt-in control.
    await bob.page.click("#chatNotifyToggle");
    await expect(bob.page.locator("#chatNotifyToggle")).toHaveAttribute("aria-pressed", "false");
    await expect(bob.page.locator("#chatNotifyToggle")).toHaveAttribute(
      "aria-label",
      "Enable browser notifications"
    );

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await alice.close();
    await bob.close();
  }
});
