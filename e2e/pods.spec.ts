// Browser coverage: private pods:
//  - owner walks into pod6, claims it, and locks it from the region sign chip
//  - the locked doorway rejects an outsider move (pod_locked toast/resync)
//  - the outsider sees a nearby Knock affordance; the owner gets a door prompt
//    and Admit lets the guest in, updating lock/guest state + receipts
//  - unlocking lifts the knock affordance

import { expect, type Page, test } from "@playwright/test";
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

interface Handle {
  state: { meX: number; meY: number; meId: string | null; claims: Map<string, unknown> };
  scene: {
    debugClickFloor(x: number, y: number): boolean;
    characterState(): { moving: boolean };
  };
  conn: { sendMove(x: number, y: number, dir: string, run: boolean, force?: boolean): void };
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
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as { __voffice: Handle }).__voffice;
        return (
          typeof h?.scene?.debugClickFloor === "function" && typeof h?.conn?.sendMove === "function"
        );
      })
    )
    .toBe(true);
}

async function walkTo(page: Page, x: number, y: number): Promise<void> {
  const started = await page.evaluate(
    ({ x, y }) => {
      const h = (window as unknown as { __voffice: Handle }).__voffice;
      return h.scene.debugClickFloor(x, y);
    },
    { x, y }
  );
  expect(started).toBe(true);
  await expect
    .poll(
      async () =>
        page.evaluate(
          ({ x, y }) => {
            const h = (window as unknown as { __voffice: Handle }).__voffice;
            return Math.hypot(h.state.meX - x, h.state.meY - y);
          },
          { x, y }
        ),
      { timeout: 20_000, intervals: [150] }
    )
    .toBeLessThan(12);
  await expect
    .poll(
      async () =>
        page.evaluate(
          () => (window as unknown as { __voffice: Handle }).__voffice.scene.characterState().moving
        ),
      { timeout: 5_000, intervals: [100] }
    )
    .toBe(false);
  // Let the settle move reach the server + its last accepted timestamp age.
  await page.waitForTimeout(450);
}

test("locked pod blocks an outsider, knock prompts reach the owner, and admit opens entry", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const ownerUser = `p3owner${suffix}`;
  const guestUser = `p3guest${suffix}`;
  const ownerName = "Olive Owner";
  const guestName = "Victor Guest";
  const password = "Pod-lock-pass-1";
  expect((await signupViaApi(server.baseUrl, ownerUser, password, ownerName)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, guestUser, password, guestName)).status).toBe(200);

  const ownerCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const owner = await ownerCtx.newPage();
  const guest = await guestCtx.newPage();
  const errors: string[] = [];
  owner.on("pageerror", (e) => errors.push(String(e)));
  guest.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(owner, server.baseUrl, ownerUser, password);
    await loginViaUi(guest, server.baseUrl, guestUser, password);
    await Promise.all([waitForOffice(owner), waitForOffice(guest)]);

    // Owner walks into pod6 (interior point); guest walks to the east corridor
    // beside pod6's door.
    await Promise.all([walkTo(owner, 230, 1245), walkTo(guest, 300, 1199)]);

    // No door wait: the owner's pod chip appears inside the pod.
    const regionSign = owner.locator("#regionName");
    const podLabel = (await regionSign.textContent())?.trim() ?? "";
    expect(podLabel.toLowerCase()).toContain("pod6");
    const claimBtn = owner.locator("#claimBtn");
    await expect(claimBtn).toBeVisible();
    await expect(claimBtn).toHaveText("Claim pod");
    await claimBtn.click();
    await expect(regionSign).toContainText("yours");
    const lockBtn = owner.locator("#lockBtn");
    await expect(lockBtn).toBeVisible();
    await expect(lockBtn).toHaveText("Lock pod");
    await expect(lockBtn).toHaveAttribute("aria-pressed", "false");

    // Lock: state flips to Unlock pod; both claim + toast confirm.
    await lockBtn.click();
    await expect(lockBtn).toHaveAttribute("aria-pressed", "true");
    await expect(lockBtn).toHaveText("Unlock pod");
    await expect(owner.locator("#toasts")).toContainText(
      `${podLabel} locked — outsiders must knock`
    );

    // Guest now sees the knock affordance near the locked pod.
    const knockBtn = guest.locator("#knockBtn");
    await expect(knockBtn).toBeVisible();
    await expect(knockBtn).toHaveText(new RegExp(`Knock on ${podLabel}`, "i"));
    await expect(knockBtn).toHaveAttribute(
      "aria-label",
      new RegExp(`Knock on ${podLabel} — owned by ${ownerName}`, "i")
    );

    // Server-side locked doorway gate: a direct forced move into the pod is
    // refused with pod_locked (no local controller movement involved).
    await guest.evaluate(() => {
      const h = (window as unknown as { __voffice: Handle }).__voffice;
      h.conn.sendMove(230, 1245, "right", false, true);
    });
    await expect(guest.locator("#toasts")).toContainText(
      "That pod is locked — knock to ask its owner"
    );
    // Position stays outside the pod after the authoritative resync.
    const guestPos = await guest.evaluate(() => {
      const st = (window as unknown as { __voffice: Handle }).__voffice.state;
      return { x: st.meX, y: st.meY };
    });
    expect(Math.hypot(guestPos.x - 300, guestPos.y - 1199)).toBeLessThan(10);

    // Knock → guest pending state + owner door prompt with Admit/Decline.
    await knockBtn.click();
    await expect(guest.locator("#toasts")).toContainText(
      "Knocked on " + podLabel + " — waiting for the owner"
    );
    await expect(knockBtn).toBeDisabled();
    const prompts = owner.locator("#knockPrompts");
    await expect(prompts).toBeVisible();
    await expect(prompts).toContainText(guestName);
    await expect(prompts).toContainText(`wants into ${podLabel}`);
    await expect(prompts.locator(".knock-action.admit")).toBeVisible();
    await expect(prompts.locator(".knock-action.deny")).toBeVisible();

    // Admit: owner toast + door prompt clears; the admitted guest now lives
    // in the compact Pod · N drawer (opened on click) instead of #knockPrompts.
    await prompts.locator(".knock-action.admit").click();
    await expect(owner.locator("#toasts")).toContainText(`Admitted ${guestName} to ${podLabel}`);
    await expect(prompts).toBeHidden();
    const drawerBtn = owner.locator("#podDrawerBtn");
    await expect(drawerBtn).toBeVisible();
    await expect(drawerBtn).toContainText("Pod · 1");
    await expect(drawerBtn).toHaveAttribute("aria-expanded", "false");
    await expect(owner.locator("#podDrawer")).toBeHidden();
    await drawerBtn.click();
    const drawer = owner.locator("#podDrawer");
    await expect(drawer).toBeVisible();
    await expect(drawerBtn).toHaveAttribute("aria-expanded", "true");
    await expect(drawer.locator(".pod-guests-title")).toHaveText("Allowed inside " + podLabel);
    const guestRow = drawer.locator(`.pod-guest-row[data-username="${guestUser}"]`);
    await expect(guestRow).toContainText(`@${guestUser}`);
    await expect(guestRow.locator(".remove-guest")).toBeVisible();
    await expect(guest.locator("#toasts")).toContainText(
      `${ownerName} let you into ${podLabel} — head in`
    );
    await expect(knockBtn).toBeHidden();
    const admitted = await guest.evaluate(() => {
      const claims = (window as unknown as { __voffice: Handle }).__voffice.state.claims;
      return (claims.get("pod6") as { admitted?: string[] } | undefined)?.admitted ?? [];
    });
    expect(admitted).toContain(guestUser);

    // The admitted guest can now walk through the door into the pod; both
    // clients see the 2/5 occupancy before the owner revokes access.
    await walkTo(guest, 230, 1245);
    await expect
      .poll(async () => (await owner.locator("#regionOcc").textContent())?.replace(/\s+/g, ""), {
        timeout: 5000,
      })
      .toBe("2/5");

    // Remove the guest: server revokes + ejects them to the corridor, owner
    // drawer list clears/hides, and occupancy returns to the owner alone.
    await guestRow.locator(".remove-guest").click();
    await expect(owner.locator("#toasts")).toContainText(`Removed ${guestName} from ${podLabel}`);
    await expect(prompts).toBeHidden();
    await expect(owner.locator("#podDrawer")).toBeHidden();
    await expect(owner.locator("#podDrawerBtn")).toBeHidden();
    await expect(guest.locator("#toasts")).toContainText("You were removed from the locked pod");
    await expect
      .poll(async () => (await owner.locator("#regionOcc").textContent())?.replace(/\s+/g, ""), {
        timeout: 5000,
      })
      .toBe("1/5");
    const afterRemove = await guest.evaluate(() => {
      const claims = (window as unknown as { __voffice: Handle }).__voffice.state.claims;
      return (claims.get("pod6") as { admitted?: string[] } | undefined)?.admitted ?? [];
    });
    expect(afterRemove).toEqual([]);

    // Unlock: chip returns to Lock pod and the office toast confirms.
    await lockBtn.click();
    await expect(lockBtn).toHaveAttribute("aria-pressed", "false");
    await expect(lockBtn).toHaveText("Lock pod");
    await expect(owner.locator("#toasts")).toContainText(
      `${podLabel} unlocked — open to the office`
    );

    expect(errors).toEqual([]);
  } finally {
    await ownerCtx.close();
    await guestCtx.close();
  }
});
