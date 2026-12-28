// Browser parity coverage: click-to-walk, lazy loading and pointer behavior
// (`scripts/smoke_{pixel,interaction,m5,moderation,claim,audio,mapwalk,pan}.mjs`).
// Deterministic pixel/sitting/depth/oracle invariants live in the Node Vitest
// suites; this spec covers the browser-only loading/pointer seams.

import { expect, type Page, type Route, test } from "@playwright/test";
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

async function signInFromLoadedLobby(page: Page): Promise<void> {
  await waitForVoffice(page);
  await page.waitForSelector("#loginUser");
  await page.fill("#loginUser", ADMIN_USER);
  await page.fill("#loginPass", ADMIN_PASS);
  await page.click('#loginForm button[type="submit"]');
  await page.waitForFunction(() => {
    const office = document.getElementById("office");
    return !!office && !office.classList.contains("is-hidden");
  });
}

test("legacy parity: held lazy world assets keep the map interactive, then repaint ready", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));

  const lazyAsset =
    /\/assets\/(?:floor_carpets|floor_terrazzo|rug_motifs|fixture_|board_variants|decals_signage|prop_material_patterns)-.*\.png$/;
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const held: Route[] = [];
  await page.route("**/assets/*.png", async (route) => {
    if (lazyAsset.test(new URL(route.request().url()).pathname)) {
      held.push(route);
      await gate;
    }
    await route.continue().catch(() => {});
  });
  try {
    // domcontentloaded avoids waiting on held lazy asset responses; the lobby
    // becomes interactive independently of office images.
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await signInFromLoadedLobby(page);
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          data: document.getElementById("world")?.dataset["world"],
          busy: document.getElementById("world")?.getAttribute("aria-busy"),
          status: document.getElementById("worldStatus")?.textContent ?? "",
        }))
      )
      .toMatchObject({ data: "pending", busy: "true" });
    expect(held.length).toBeGreaterThan(0);

    // Movement stays interactive while contextual/deferred overlays are pending.
    const before = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number };
      };
      return handle.state.meX;
    });
    await page.keyboard.down("d");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return handle.state.meX;
        })
      )
      .toBeGreaterThan(before + 5);
    await page.keyboard.up("d");

    // Releasing lazy tiles completes the non-blocking repaint and clears busy.
    releaseGate();
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          data: document.getElementById("world")?.dataset["world"],
          busy: document.getElementById("world")?.getAttribute("aria-busy"),
        }))
      )
      .toEqual({ data: "ready", busy: "false" });
    expect(errors).toEqual([]);
  } finally {
    releaseGate();
    await context.close();
  }
});

test("legacy parity: real pointer click walks the local character on the composed map", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await signInFromLoadedLobby(page);
    await page.waitForSelector("#world canvas");
    await page.waitForTimeout(250);
    // Debug place at the authored server spawn coordinate (no server desync).
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(440, 1605, "S");
    });
    await page.waitForTimeout(100);
    const before = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number };
        scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
      };
      return {
        x: handle.state.meX,
        y: handle.state.meY,
        target: handle.scene.clientPointForWorld(handle.state.meX + 90, handle.state.meY),
      };
    });
    expect(
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, before.target)
    ).toBe("CANVAS");
    await page.mouse.click(before.target.x, before.target.y);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return handle.state.meX;
        })
      )
      .toBeGreaterThan(before.x + 20);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
