// Voice-scope UX: join-muted default notice, "In voice with N" roster
// with names + mic badges, speaking indicators on the roster and avatar tags,
// and clear outside-scope copy when walking out of the voice area.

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
  password: string
): Promise<{ page: Page; context: Awaited<ReturnType<Browser["newContext"]>> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, context };
}

type VofficeHandle = {
  conn: { isLive(): boolean };
  state: {
    meId: string | null;
    meX: number;
    meY: number;
    micLive: boolean;
    scopeOf: Map<string, Set<string>>;
    participants: Map<string, { id: string; name: string; mic: boolean }>;
  };
};

test("join-muted voice roster, mic badges, speaking indicators and outside-scope copy", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `uxa${suffix}`;
  const userB = `uxb${suffix}`;
  const password = "Voice-ux-pass-12";
  const nameA = "Voice A";
  const nameB = "Voice B";
  expect((await signupViaApi(server.baseUrl, userA, password, nameA)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, nameB)).status).toBe(200);

  test.setTimeout(120_006);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    const live = (page: Page) =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
        return h.conn.isLive();
      });
    const scopeSize = (page: Page) =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
        return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
      });
    await expect.poll(() => live(a.page), { timeout: 15000 }).toBe(true);
    await expect.poll(() => live(b.page), { timeout: 15000 }).toBe(true);
    await expect.poll(() => scopeSize(a.page), { timeout: 15000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => scopeSize(b.page), { timeout: 15000 }).toBeGreaterThanOrEqual(1);

    // -- join-muted default ----------------------------------------------
    await expect(a.page.locator("#voiceToggle")).toBeVisible();
    await expect(a.page.locator("#voiceLabel")).toHaveText("In voice with 1");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-label", "Unmute microphone");
    expect(
      await a.page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
        return h.state.micLive;
      })
    ).toBe(false);
    await expect(a.page.locator("#toasts")).toContainText("West Lounge voice");
    await expect(a.page.locator("#toasts")).toContainText("mic starts muted");
    await expect(b.page.locator("#toasts")).toContainText("mic starts muted");
    // Server presence for the joiner also starts muted from the peer's view.
    await expect
      .poll(() =>
        b.page.evaluate((peerName) => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
          return [...h.state.participants.values()].find((p) => p.name === peerName)?.mic ?? true;
        }, nameA)
      )
      .toBe(false);

    // -- voice roster with names + mic badges -----------------------------
    await a.page.click("#voiceToggle");
    const rosterA = a.page.locator("#voiceRoster");
    await expect(rosterA).toBeVisible();
    await expect(a.page.locator("#voiceToggle")).toHaveAttribute("aria-expanded", "true");
    await expect(rosterA.locator(".voice-roster-title")).toHaveText("In voice · West Lounge");
    await expect(rosterA.locator(".voice-roster-count")).toHaveText("2 in voice");
    await expect(rosterA.locator(".voice-member")).toHaveCount(2);
    const selfRowA = rosterA.locator(".voice-member.is-me");
    await expect(selfRowA).toContainText("Voice A");
    await expect(selfRowA).toContainText("You");
    await expect(selfRowA).toContainText("Muted");
    await expect(selfRowA).toHaveAttribute("data-mic", "off");
    const peerRowA = rosterA.locator(".voice-member.is-peer, .voice-member:not(.is-me)");
    await expect(peerRowA).toContainText("Voice B");
    await expect(peerRowA).toContainText("Muted");
    await expect(peerRowA).toHaveAttribute("data-mic", "off");

    await b.page.click("#voiceToggle");
    const rosterB = b.page.locator("#voiceRoster");
    await expect(rosterB).toBeVisible();
    await expect(rosterB.locator(".voice-member")).toHaveCount(2);

    // Enable A's mic: local roster syncs immediately, B sees the presence badge.
    await a.page.click("#micBtn");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(selfRowA).toHaveAttribute("data-mic", "on");
    await expect(selfRowA).toContainText("Mic on");
    await expect
      .poll(
        async () => {
          const rows = await rosterB.locator(".voice-member").all();
          for (const row of rows) {
            if ((await row.textContent())?.includes(nameA)) {
              return {
                mic: await row.getAttribute("data-mic"),
                text: (await row.textContent()) ?? "",
              };
            }
          }
          return null;
        },
        { timeout: 15000 }
      )
      .toMatchObject({ mic: "on" });
    await expect
      .poll(
        async () => {
          const rows = await rosterB.locator(".voice-member").all();
          for (const row of rows) {
            if ((await row.textContent())?.includes(nameA)) {
              return ((await row.textContent()) ?? "").includes("Mic on");
            }
          }
          return false;
        },
        { timeout: 15000 }
      )
      .toBe(true);

    // -- speaking indicator on roster + avatar (fake-mic tone) ------------
    await expect
      .poll(
        () =>
          a.page
            .locator(".voice-member.is-me")
            .getAttribute("data-speaking")
            .then((v) => v === "true"),
        { timeout: 10000 }
      )
      .toBe(true);
    await expect
      .poll(
        () =>
          b.page.evaluate((peerName) => {
            const rows = [...document.querySelectorAll<HTMLElement>(".voice-member")];
            const row = rows.find((el) => el.textContent?.includes(peerName));
            const tags = [...document.querySelectorAll<HTMLElement>(".avatar-tag.speaking")];
            const tag = tags.find((el) => el.textContent?.includes(peerName));
            return {
              rowSpeaking: row?.dataset.speaking === "true",
              rowHasLabel: !!row?.querySelector(".voice-speaking"),
              avatarSpeaking: !!tag && tag.dataset.speaking === "true",
              avatarTitle: tag?.getAttribute("title") ?? "",
            };
          }, nameA),
        { timeout: 20000 }
      )
      .toEqual({
        rowSpeaking: true,
        rowHasLabel: true,
        avatarSpeaking: true,
        avatarTitle: `${nameA} is speaking`,
      });

    // Mute A: mic badge returns to Muted and speaking clears after the hold.
    await a.page.click("#micBtn");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(selfRowA).toHaveAttribute("data-mic", "off");
    await expect(selfRowA).toContainText("Muted");
    await expect
      .poll(
        () =>
          b.page.evaluate((peerName) => {
            const rows = [...document.querySelectorAll<HTMLElement>(".voice-member")];
            const row = rows.find((el) => el.textContent?.includes(peerName));
            const tags = [...document.querySelectorAll<HTMLElement>(".avatar-tag")];
            const tag = tags.find((el) => el.textContent?.includes(peerName));
            return {
              rowSpeaking: row?.dataset.speaking === "true",
              rowMuted: row?.dataset.mic === "off",
              avatarSpeaking: tag?.classList.contains("speaking") ?? true,
            };
          }, nameA),
        { timeout: 10000 }
      )
      .toEqual({ rowSpeaking: false, rowMuted: true, avatarSpeaking: false });

    // -- outside-scope copy after walking out of West Lounge --------------
    // Sidestep the bench north of the spawn (y 1485..1515) then walk out of
    // the wall-less lounge's open north edge into Open floor.
    await a.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await a.page.keyboard.down("d");
    try {
      await expect
        .poll(
          () =>
            a.page.evaluate(() => {
              const h = (window as unknown as Record<string, unknown>)[
                "__voffice"
              ] as VofficeHandle;
              return h.state.meX;
            }),
          { timeout: 5000 }
        )
        .toBeGreaterThan(490);
    } finally {
      await a.page.keyboard.up("d");
    }
    await a.page.keyboard.down("w");
    try {
      await expect
        .poll(
          () =>
            a.page.evaluate(() => {
              const h = (window as unknown as Record<string, unknown>)[
                "__voffice"
              ] as VofficeHandle;
              return h.state.meY;
            }),
          { timeout: 8000 }
        )
        .toBeLessThan(1360);
    } finally {
      await a.page.keyboard.up("w");
    }
    await expect(a.page.locator("#voiceLabel")).toHaveText("Outside voice area", {
      timeout: 10000,
    });
    await expect(a.page.locator("#voiceToggle")).toHaveClass(/outside/);
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-disabled", "true");
    // Clicking the mic button dismissed the earlier roster popover; reopen it
    // to read the outside-scope explanation.
    await expect(a.page.locator("#voiceToggle")).toHaveAttribute("aria-expanded", "false");
    await a.page.click("#voiceToggle");
    await expect(a.page.locator("#voiceRoster")).toBeVisible();
    await expect(a.page.locator("#voiceOutsideCopy")).toBeVisible();
    await expect(a.page.locator("#voiceOutsideCopy")).toContainText(
      "Outside voice area — walk into a region or near someone to use voice, mic and screen share."
    );
    // B is alone in the region now: pill drops the "with 1" count and roster prunes A.
    await expect(b.page.locator("#voiceLabel")).toHaveText("In voice", { timeout: 10000 });
    await expect(b.page.locator("#voiceRoster .voice-member")).toHaveCount(1);
    await expect(b.page.locator("#voiceRoster")).not.toContainText(nameA);
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
