// Browser coverage for logical Regions: the coffee shop acts as
// open floor between the wall-less red-box areas, which behave as Regions for
// signs, occupancy, chat channel labels, zone cues and hover plaques.

import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

interface Handle {
  state: { meX: number; meY: number };
  scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
  hud: { regionSign(): void; renderPlaques(): void };
}

async function placeAndSign(page: Page, x: number, y: number): Promise<void> {
  await page.evaluate(
    ({ x, y }) => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as unknown as Handle;
      if (!h.scene.debugPlaceCharacter(x, y, "S")) throw new Error("debugPlaceCharacter failed");
      h.hud.regionSign();
    },
    { x, y }
  );
}

function signState(page: Page) {
  return page.evaluate(() => {
    const occ = document.getElementById("regionOcc");
    return {
      region: document.getElementById("regionName")?.textContent?.trim() ?? "",
      occHidden: occ?.classList.contains("is-hidden") ?? true,
      occText: occ?.textContent?.replace(/\s+/g, "") ?? "",
      occInf: !!occ?.querySelector(".occ-inf"),
      claimHidden: document.getElementById("claimBtn")?.classList.contains("is-hidden") ?? true,
      regionTab:
        document.getElementById("ltab-region")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
      zoneCue: document.getElementById("zoneCue")?.textContent?.trim() ?? "",
    };
  });
}

test("coffee shop acts as open floor; red-box open regions act as Regions without walls", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);

    // Spawn sits in the wall-less West Lounge region (red box around the lobby lounge).
    await expect
      .poll(() => signState(page))
      .toMatchObject({
        region: "West Lounge",
        occHidden: false,
        occText: "1/∞",
        occInf: true,
        claimHidden: true,
        regionTab: "Region · West Lounge",
      });

    // Café circulation between the red boxes is open floor — no Coffee Shop Region.
    await page.waitForFunction(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as unknown as Handle;
      return typeof h?.scene?.debugPlaceCharacter === "function";
    });
    await placeAndSign(page, 2760, 900);
    await expect
      .poll(() => signState(page))
      .toMatchObject({
        region: "Open floor",
        occHidden: true,
        claimHidden: true,
      });

    // Step into a wall-less café region (Espresso Bar red box): sign + uncapped occupancy.
    await placeAndSign(page, 2500, 300);
    await expect
      .poll(() => signState(page))
      .toMatchObject({
        region: "Espresso Bar",
        occHidden: false,
        occText: "1/∞",
        occInf: true,
        claimHidden: true,
        regionTab: "Region · Espresso Bar",
        zoneCue: "Entering Espresso Bar",
      });

    // The open lane for the region cue must clear the live voice group strip
    // beneath the region sign when both are present on region entry.
    const cueLanes = await page.evaluate(() => {
      const strip = document.getElementById("groupStrip")?.getBoundingClientRect();
      const cue = document.getElementById("zoneCue")?.getBoundingClientRect();
      return strip && cue ? { stripBottom: strip.bottom, cueTop: cue.top } : null;
    });
    expect(cueLanes).not.toBeNull();
    expect(cueLanes!.cueTop).toBeGreaterThanOrEqual(cueLanes!.stripBottom);

    // Crossing into an office lounge region triggers its own zone cue.
    await placeAndSign(page, 1040, 170);
    await expect
      .poll(() => signState(page))
      .toMatchObject({
        region: "North Commons",
        occText: "1/∞",
        zoneCue: "Entering North Commons",
      });

    // Leaving to open floor again: cue + hidden occupancy.
    await placeAndSign(page, 1340, 1290);
    await expect
      .poll(() => signState(page))
      .toMatchObject({
        region: "Open floor",
        occHidden: true,
        zoneCue: "Back to Open floor",
      });

    // All 53 Regions are renderable as hover plaques; the coffee room itself is not.
    await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as unknown as Handle;
      h.hud.renderPlaques();
    });
    const openIdsInOrder = [
      "north_commons",
      "west_lounge",
      "south_lounge",
      "coffee_bar",
      "coffee_corner_booth",
      "coffee_nook",
      "coffee_communal_north",
      "coffee_communal_south",
      "coffee_reading_nook",
      "coffee_private_booth",
      "coffee_lounge",
    ];
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const ids = [...document.querySelectorAll("#signs .plaque[data-region]")].map(
            (el) => (el as HTMLElement).dataset["region"] ?? ""
          );
          return {
            count: ids.length,
            hasCoffee: ids.includes("coffee"),
            openIds: ids.filter(
              (id) =>
                id.startsWith("coffee_") ||
                ["north_commons", "west_lounge", "south_lounge"].includes(id)
            ),
          };
        })
      )
      .toEqual({
        count: 53,
        hasCoffee: false,
        openIds: openIdsInOrder,
      });

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
