// Browser gate: protocol seat field propagates local sit/stand transitions
// through presence so peers render the remote Character on the seat pivot and
// facing instead of standing at the network stand point; standing clears it.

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
    meId: string | null;
    meX: number;
    meY: number;
    participants: Map<string, { id: string; username?: string }>;
  };
  scene: {
    debugClickFloor(x: number, y: number): boolean;
    debugClickSeat(seatId: string): boolean;
    characterState(): { seated: string | null; moving: boolean } | null;
    avatarSeatState(id: string): {
      seatId: string | null;
      poseSeatId: string | null;
      x: number;
      y: number;
    } | null;
  };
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
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => !document.getElementById("office")?.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(() => (window as unknown as { __voffice: Handle }).__voffice.state.meId ?? "")
    )
    .not.toBe("");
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
          () =>
            (window as unknown as { __voffice: Handle }).__voffice.scene.characterState()?.moving
        ),
      { timeout: 5_000, intervals: [100] }
    )
    .toBe(false);
  await page.waitForTimeout(450);
}

async function remoteSeat(
  page: Page,
  username: string
): Promise<{ seatId: string | null; poseSeatId: string | null } | null> {
  return page.evaluate((username) => {
    const h = (window as unknown as { __voffice: Handle }).__voffice;
    const me = h.state.meId;
    const target = [...h.state.participants.values()].find(
      (p) => p.id !== me && p.username === username
    );
    if (!target) return null;
    const st = h.scene.avatarSeatState(target.id);
    return st ? { seatId: st.seatId, poseSeatId: st.poseSeatId } : null;
  }, username);
}

test("sitting/standing seat field renders remote Characters seated and clears on stand", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const suffix = Math.floor(Math.random() * 900000);
  const password = "Seated-pass-12";
  const bobUser = `p9bob${suffix}`;
  const bobName = "Seated Bob";
  expect((await signupViaApi(server.baseUrl, bobUser, password, bobName)).status).toBe(200);

  const alice = await enterOffice(browser, ADMIN_USER, ADMIN_PASS);
  const bob = await enterOffice(browser, bobUser, password);
  try {
    // Both walk legally from spawn to adjacent West Lounge sofa stand points.
    await Promise.all([walkTo(alice.page, 418, 1466), walkTo(bob.page, 462, 1466)]);

    // Alice sits: local controller seated + seat move sent to the server.
    expect(
      await alice.page.evaluate(() =>
        (window as unknown as { __voffice: Handle }).__voffice.scene.debugClickSeat(
          "west_lounge_sofa-left"
        )
      )
    ).toBe(true);
    await expect
      .poll(() =>
        alice.page.evaluate(
          () =>
            (window as unknown as { __voffice: Handle }).__voffice.scene.characterState()?.seated
        )
      )
      .toBe("west_lounge_sofa-left");
    // Bob's client receives the seat via presence and renders the remote
    // Character using the seat pivot/facing (poseSeatId participates in render).
    await expect
      .poll(async () => remoteSeat(bob.page, ADMIN_USER), { timeout: 10_000 })
      .toEqual({ seatId: "west_lounge_sofa-left", poseSeatId: "west_lounge_sofa-left" });

    // Bob sits on the neighbouring seat; Alice sees Bob seated too.
    expect(
      await bob.page.evaluate(() =>
        (window as unknown as { __voffice: Handle }).__voffice.scene.debugClickSeat(
          "west_lounge_sofa-right"
        )
      )
    ).toBe(true);
    await expect
      .poll(async () => remoteSeat(alice.page, bobUser), { timeout: 10_000 })
      .toEqual({ seatId: "west_lounge_sofa-right", poseSeatId: "west_lounge_sofa-right" });

    // Alice stands (clicking open floor near the sofa): presence clears seat.
    expect(
      await alice.page.evaluate(() =>
        (window as unknown as { __voffice: Handle }).__voffice.scene.debugClickFloor(440, 1605)
      )
    ).toBe(true);
    await expect
      .poll(() =>
        alice.page.evaluate(
          () =>
            (window as unknown as { __voffice: Handle }).__voffice.scene.characterState()?.seated
        )
      )
      .toBeNull();
    await expect
      .poll(async () => remoteSeat(bob.page, ADMIN_USER), { timeout: 10_000 })
      .toEqual({ seatId: null, poseSeatId: null });
    // Bob remains seated throughout Alice's stand.
    await expect
      .poll(async () => remoteSeat(alice.page, bobUser), { timeout: 10_000 })
      .toEqual({ seatId: "west_lounge_sofa-right", poseSeatId: "west_lounge_sofa-right" });

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await alice.close();
    await bob.close();
  }
});
