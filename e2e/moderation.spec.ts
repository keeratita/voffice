// Browser gate: keeper grants/revokes co-moderator role; moderator can
// server-mute and timeout a member (locking media + chat) and lift both;
// pod owner sees claimed-pod occupants and Remove 5m ejects the guest with a
// room-timeout notice, keeping the pod entry off-limits.

import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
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

interface Handle {
  state: {
    meX: number;
    meY: number;
    meId: string | null;
    isModerator: boolean;
    meMuted: boolean;
    meTimedOut: boolean;
  };
  scene: {
    debugClickFloor(x: number, y: number): boolean;
    characterState(): { moving: boolean };
  };
}

async function waitForOffice(page: Page): Promise<void> {
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => !document.getElementById("office")!.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __voffice: Handle }).__voffice.state.meId ?? "")
    )
    .not.toBe("");
}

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
  await waitForOffice(page);
  return { page, errors, close: () => context.close() };
}

async function walkTo(page: Page, x: number, y: number): Promise<void> {
  const started = await page.evaluate(
    ({ x, y }) =>
      (window as unknown as { __voffice: Handle }).__voffice.scene.debugClickFloor(x, y),
    { x, y }
  );
  expect(started).toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ x, y }) => {
            const st = (window as unknown as { __voffice: Handle }).__voffice.state;
            return Math.hypot(st.meX - x, st.meY - y);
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
          () => (window as unknown as { __voffice: Handle }).__voffice.scene.characterState().moving
        ),
      { timeout: 5_000, intervals: [100] }
    )
    .toBe(false);
  await page.waitForTimeout(450);
}

const personRow = (page: Page, username: string) =>
  page.locator(`#cabinetBody .person-row[data-username="${username}"]`);

test("co-moderator role, mute/timeout lifecycle and room-level timed removal", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const suffix = Math.floor(Math.random() * 900000);
  const password = "Moderation-pass-1";
  const ownerUser = `p8own${suffix}`;
  const guestUser = `p8gst${suffix}`;
  const modUser = `p8mod${suffix}`;
  const ownerName = "Owner P8";
  const guestName = "Guest P8";
  const modName = "Mod P8";
  for (const [user, name] of [
    [ownerUser, ownerName],
    [guestUser, guestName],
    [modUser, modName],
  ] as const) {
    expect((await signupViaApi(server.baseUrl, user, password, name)).status).toBe(200);
  }

  const keeper = await enterOffice(browser, ADMIN_USER, ADMIN_PASS);
  const owner = await enterOffice(browser, ownerUser, password);
  const guest = await enterOffice(browser, guestUser, password);
  const moderator = await enterOffice(browser, modUser, password);
  try {
    for (const page of [owner, guest, moderator].map((x) => x.page)) {
      await expect(page.locator("#gearBtn")).toBeHidden();
    }
    await expect(keeper.page.locator("#gearBtn")).toBeVisible();

    // -- keeper grants moderator role through the Filing Cabinet ---------
    await keeper.page.click("#gearBtn");
    const modRow = personRow(keeper.page, modUser);
    await expect(modRow).toBeVisible({ timeout: 10_000 });
    const roleBtn = modRow.locator(".mod-role");
    await expect(roleBtn).toHaveAttribute("aria-label", `Make ${modName} a moderator`);
    await roleBtn.click();
    await expect(keeper.page.locator("#toasts")).toContainText(`${modName} is now a moderator`);
    await expect(modRow.locator(".role-tag")).toHaveText("moderator");
    await keeper.page.click("#cabinetClose");

    // Moderator receives the live role: gear appears + self-card role label.
    await expect(moderator.page.locator("#gearBtn")).toBeVisible({ timeout: 10_000 });
    await expect(moderator.page.locator("#meRole")).toHaveText("you · moderator");
    await expect(modRow.locator(".mod-role")).toHaveAttribute(
      "aria-label",
      `Remove ${modName}'s moderator role`
    );

    // -- moderator Filings: People/Banned only, no invites ----------------
    await moderator.page.click("#gearBtn");
    await expect(moderator.page.locator("#ctabInvites")).toHaveCount(0);
    const guestRow = personRow(moderator.page, guestUser);
    await expect(guestRow).toBeVisible({ timeout: 10_000 });

    // -- server-mute: media locks on guest + self-card note --------------
    await guestRow.locator(".mod-mute").click();
    await expect(moderator.page.locator("#toasts")).toContainText(`Muted ${guestName}`);
    await expect(guest.page.locator("#moderationNote")).toBeVisible({ timeout: 10_000 });
    await expect(guest.page.locator("#moderationNote")).toContainText("Server-muted");
    await expect(guest.page.locator("#micBtn")).toHaveAttribute(
      "aria-label",
      "Microphone locked — server-muted"
    );
    await expect(guest.page.locator("#micBtn")).toHaveAttribute("aria-disabled", "true");
    await expect(guest.page.locator("#shareBtn")).toHaveAttribute("aria-disabled", "true");
    // Clicking toward the mic keeps it locked with the moderation toast.
    await guest.page.locator("#micBtn").dispatchEvent("click");
    await expect(guest.page.locator("#toasts")).toContainText(
      "Server-muted — microphone is locked"
    );
    // Row reflects live sanction from the presence broadcast.
    await expect(guestRow.locator(".sanction-tag")).toHaveText("muted");
    await expect(guestRow.locator(".mod-mute")).toHaveText("Unmute");

    // -- timeout: chat + media lock, timeout warp clears and chat returns --
    await guestRow.locator(".mod-duration").selectOption("300");
    await guestRow.locator(".mod-timeout").click();
    await expect(moderator.page.locator("#toasts")).toContainText(
      `${guestName} timed out for 5 minutes`
    );
    await expect(guest.page.locator("#moderationNote")).toContainText("Timed out", {
      timeout: 10_000,
    });
    await expect(guest.page.locator("#moderationNote")).toContainText("server-muted");
    await guest.page.click("#chatBubble");
    await expect(guest.page.locator("#chatLedger")).toBeVisible();
    await expect(guest.page.locator("#chatPaused")).toBeVisible();
    await expect(guest.page.locator("#chatPaused")).toContainText("Timed out");
    await expect(guest.page.locator("#chatInput")).toBeDisabled();
    await expect(guestRow.locator(".sanction-tag")).toHaveText(["muted", "timed out"]);
    await expect(guestRow.locator(".mod-untimeout")).toBeVisible();

    // Clear timeout → server pushes 0 timeout; mute remains; chat unlocks.
    await guestRow.locator(".mod-untimeout").click();
    await expect(moderator.page.locator("#toasts")).toContainText(`${guestName}'s timeout cleared`);
    await expect(guest.page.locator("#toasts")).toContainText("Your timeout has ended");
    await expect(guest.page.locator("#chatPaused")).toBeHidden({ timeout: 10_000 });
    await expect(guest.page.locator("#chatInput")).toBeEnabled();
    await expect(guest.page.locator("#moderationNote")).toContainText("Server-muted");
    await expect(guestRow.locator(".mod-untimeout")).toHaveCount(0);

    // Unmute → note disappears, mic re-enables.
    await guestRow.locator(".mod-mute").click();
    await expect(moderator.page.locator("#toasts")).toContainText(`Unmuted ${guestName}`);
    await expect(guest.page.locator("#moderationNote")).toHaveCount(0, { timeout: 10_000 });
    await expect(guest.page.locator("#micBtn")).toHaveAttribute("aria-disabled", "false");
    await guest.page.click("#ledgerClose"); // close ledger before walking
    await expect(guest.page.locator("#chatBubble")).toBeVisible();

    // -- keeper revokes role; moderator loses gear live -------------------
    await keeper.page.click("#gearBtn");
    await expect(modRow).toBeVisible({ timeout: 10_000 });
    await modRow.locator(".mod-role").click();
    await expect(keeper.page.locator("#toasts")).toContainText(
      `${modName} is no longer a moderator`
    );
    await expect(moderator.page.locator("#gearBtn")).toBeHidden({ timeout: 10_000 });
    await expect(moderator.page.locator("#toasts")).toContainText("Moderator role removed");
    await expect(moderator.page.locator("#meRole")).toHaveText("you");

    // -- room-level moderation: pod owner removes an occupant for 5m ------
    await Promise.all([walkTo(owner.page, 230, 1245), walkTo(guest.page, 230, 1245)]);
    const regionSign = owner.page.locator("#regionName");
    await expect
      .poll(async () => ((await regionSign.textContent())?.trim() ?? "").toLowerCase(), {
        timeout: 10_000,
      })
      .toContain("pod6");
    const podLabel = (await regionSign.textContent())?.trim() ?? "";
    await owner.page.locator("#claimBtn").click();
    await expect(regionSign).toContainText("yours");
    // Pod occupant moderation lives in the collapsed Pod · N
    // drawer (never stamped into #knockPrompts over the presenter stage).
    await expect(owner.page.locator("#knockPrompts")).toBeHidden();
    await expect(owner.page.locator("#podDrawerBtn")).toBeVisible({ timeout: 10_000 });
    await owner.page.locator("#podDrawerBtn").click();
    const podOccupants = owner.page.locator("#podOccupants");
    await expect(podOccupants).toBeVisible({ timeout: 10_000 });
    await expect(podOccupants).toContainText(guestName);
    await expect(podOccupants).toContainText(`@${guestUser}`);
    const remove = podOccupants.locator(
      `.pod-occupant-row[data-username="${guestUser}"] .remove-occupant`
    );
    await expect(remove).toHaveAttribute(
      "aria-label",
      `Remove ${guestName} from ${podLabel} for 5 minutes`
    );
    await remove.click();
    await expect(owner.page.locator("#toasts")).toContainText(
      `Removed ${guestName} from ${podLabel} for 5 minutes`
    );
    await expect(podOccupants).toBeHidden({ timeout: 10_000 });
    await expect(guest.page.locator("#toasts")).toContainText(
      "That pod is temporarily off-limits — try again later",
      { timeout: 10_000 }
    );
    // Guest was ejected outside the pod (owner's occupancy returns to 1/5; the
    // guest's region sign no longer reports the pod).
    await expect
      .poll(
        async () => (await owner.page.locator("#regionOcc").textContent())?.replace(/\s+/g, ""),
        {
          timeout: 10_000,
        }
      )
      .toBe("1/5");
    await expect
      .poll(async () => (await guest.page.locator("#regionName").textContent())?.trim() ?? "", {
        timeout: 10_000,
      })
      .not.toContain(podLabel);

    expect(keeper.errors).toEqual([]);
    expect(owner.errors).toEqual([]);
    expect(guest.errors).toEqual([]);
    expect(moderator.errors).toEqual([]);
  } finally {
    await keeper.close();
    await owner.close();
    await guest.close();
    await moderator.close();
  }
});

test("keeper sees the current banned count on first cabinet open without selecting Banned", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const password = "Moderation-ban-1";
  const victimUser = `p8ban${suffix}`;
  const victimName = "Ban Target";
  expect((await signupViaApi(server.baseUrl, victimUser, password, victimName)).status).toBe(200);
  const keeper = await enterOffice(browser, ADMIN_USER, ADMIN_PASS);
  const victim = await enterOffice(browser, victimUser, password);
  try {
    // Open the cabinet while another member is online and ban that account.
    await keeper.page.click("#gearBtn");
    await expect(keeper.page.locator("#adminModal")).toBeVisible();
    const row = personRow(keeper.page, victimUser);
    await expect(row).toBeVisible({ timeout: 10_000 });
    const bannedCount = keeper.page.locator("#ctabBanned .ctab-count");
    await expect(bannedCount).toHaveText("0");
    await row.locator(".cbtn.ban").click();
    await expect(keeper.page.locator("#toasts")).toContainText(`${victimName} filed away`);
    await expect(bannedCount).toHaveText("1");
    await keeper.page.click("#cabinetClose");

    // A fresh session starts with an empty client ban cache: opening the
    // cabinet must still request bans eagerly so the Banned tab badge is
    // correct before that tab is activated.
    await keeper.page.reload({ waitUntil: "domcontentloaded" });
    await waitForOffice(keeper.page);
    await expect(keeper.page.locator("#gearBtn")).toBeVisible();
    await keeper.page.click("#gearBtn");
    await expect(keeper.page.locator("#adminModal")).toBeVisible();
    await expect(keeper.page.locator("#ctabPeople")).toHaveAttribute("aria-pressed", "true");
    await expect(keeper.page.locator("#ctabBanned .ctab-count")).toHaveText("1");

    // Activating Banned still shows the server row (no duplicate fetch bug).
    await keeper.page.click("#ctabBanned");
    await expect(keeper.page.locator("#cabinetBody")).toContainText(`@${victimUser}`);
    expect(keeper.errors).toEqual([]);
  } finally {
    await keeper.close();
    await victim.close();
  }
});
