// Browser regression coverage for the feature set:
//  - two animated South Street fountains (manual 12-frame loop, reduced-motion freeze)
//  - desktop input guards (context menu disabled; non-chat text selection blocked)

import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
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

async function signIn(page: Page): Promise<void> {
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await waitForVoffice(page);
  await page.waitForSelector("#loginUser");
  await page.fill("#loginUser", ADMIN_USER);
  await page.fill("#loginPass", ADMIN_PASS);
  await page.click('#loginForm button[type="submit"]');
  await page.waitForFunction(() => {
    const office = document.getElementById("office");
    return !!office && !office.classList.contains("is-hidden");
  });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { fountainState: () => { count: number } | null };
        };
        return handle.scene.fountainState()?.count ?? 0;
      })
    )
    .toBe(2);
}

test("both South Street fountains loop and freeze to frame 0 under reduced motion", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await signIn(page);
    type State = {
      count: number;
      frame: number;
      frameCount: number;
      frameMs: number;
      visible: boolean;
      animating: boolean;
      reducedMotion: boolean;
      drawnFrames: number;
    };
    const read = () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { fountainState: () => State | null };
        };
        return handle.scene.fountainState();
      });
    const initial = await read();
    expect(initial).toMatchObject({
      count: 2,
      frameCount: 12,
      frameMs: 110,
      visible: true,
      animating: true,
      reducedMotion: false,
    });
    await expect
      .poll(async () => (await read())?.drawnFrames ?? 0, { timeout: 4000 })
      .toBeGreaterThan(initial!.drawnFrames);
    const moving = await read();
    expect(moving!.frame).toBeGreaterThanOrEqual(0);

    // Debug helper also confirms the two stamps are pickable at their placed
    // coordinates through the composed map's cached prop z-buffer.
    const picks = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { pickAtWorld: (wx: number, wy: number) => { id?: string; name?: string } | null };
      };
      return [handle.scene.pickAtWorld(1033, 1340), handle.scene.pickAtWorld(1363, 1340)];
    });
    expect(picks.map((p) => p?.id)).toEqual([
      "south_street_fountain",
      "south_street_fountain_east",
    ]);
    expect(picks.map((p) => p?.name)).toEqual([
      "the South Street fountain",
      "the South Street fountain",
    ]);

    // Reduced motion snaps the overlays to frame 0 and stops uploading frames.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect
      .poll(async () => await read(), { timeout: 2000 })
      .toMatchObject({ reducedMotion: true, animating: false, frame: 0 });
    const frozen = await read();
    await page.waitForTimeout(380);
    expect((await read())!.drawnFrames).toBe(frozen!.drawnFrames);
    expect((await read())!.frame).toBe(0);

    // Clearing the preference resumes the loop where the clock puts it.
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect
      .poll(async () => await read(), { timeout: 2500 })
      .toMatchObject({ reducedMotion: false, animating: true });
    await expect
      .poll(async () => (await read())!.drawnFrames, { timeout: 2500 })
      .toBeGreaterThan(frozen!.drawnFrames);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("context menu is suppressed and selection is restricted to the chatbox and editable fields", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  try {
    await signIn(page);
    const result = await page.evaluate(() => {
      const fire = (target: Element, type: string) => {
        const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 2 });
        target.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      const hint = document.getElementById("hint")!;
      const selfCard = document.querySelector(".self-card")!;
      const canvas = document.querySelector("#world canvas")!;
      const ledger = document.getElementById("chatLedger")!;
      const feed = document.getElementById("feed")!;
      const input = document.getElementById("chatInput")!;
      const body = document.body;
      return {
        select: {
          body: getComputedStyle(body).userSelect,
          hint: getComputedStyle(hint).userSelect,
          selfCard: getComputedStyle(selfCard).userSelect,
          ledger: getComputedStyle(ledger).userSelect,
          feed: getComputedStyle(feed).userSelect,
          input: getComputedStyle(input).userSelect,
        },
        context: {
          hint: fire(hint, "contextmenu"),
          canvas: fire(canvas, "contextmenu"),
          ledger: fire(ledger, "contextmenu"),
          input: fire(input, "contextmenu"),
        },
        selection: {
          hint: fire(hint, "selectstart"),
          selfCard: fire(selfCard, "selectstart"),
          ledger: fire(ledger, "selectstart"),
          feed: fire(feed, "selectstart"),
          input: fire(input, "selectstart"),
        },
      };
    });
    expect(result.select).toMatchObject({
      body: "none",
      hint: "none",
      selfCard: "none",
      ledger: "text",
      feed: "text",
      input: "text",
    });
    expect(result.context).toEqual({ hint: true, canvas: true, ledger: true, input: true });
    expect(result.selection).toEqual({
      hint: true,
      selfCard: true,
      ledger: false,
      feed: false,
      input: false,
    });
  } finally {
    await context.close();
  }
});
