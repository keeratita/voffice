// Browser regression coverage for the Espresso Bar barista NPCs:
//  - two baristas (one boy, one girl) stand behind coffee_counter
//  hovering visible upper-body pixels shows.barista-hover; clicking triggers
//    the visual greeting wave and polite live-region cue, then returns to idle
//  - hidden in overview mode and respects prefers-reduced-motion

import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

type BaristaInfo = {
  id: string;
  name: string;
  gender: "masc" | "fem";
  x: number;
  y: number;
  mode: "idle" | "greet";
  frame: number;
  drawnFrames: number;
};

type BaristaState = {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  baristas: BaristaInfo[];
};

async function readBaristaState(page: Page): Promise<BaristaState | null> {
  return page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { baristaState: () => BaristaState | null };
    };
    return handle.scene.baristaState();
  });
}

/** The local avatar arrives with the async WS welcome; wait for it before
 * framing the cafe so its spawn recenter cannot override debugFocus. */
async function waitForLocalAvatar(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state: { meId: string | null };
          scene: { avatarScreenPos(id: string): { x: number; y: number } | null };
        };
        return !!handle.state.meId && handle.scene.avatarScreenPos(handle.state.meId) !== null;
      })
    )
    .toBe(true);
}

test("Espresso Bar hosts boy and girl baristas with hover, click greeting, and overview hide", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect.poll(async () => (await readBaristaState(page))?.count ?? 0).toBe(2);
    await waitForLocalAvatar(page);

    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugFocus(x: number, y: number, z: number): boolean };
      };
      handle.scene.debugFocus(2670, 210, 2);
    });

    const initial = await readBaristaState(page);
    expect(initial).not.toBeNull();
    expect(initial!.visible).toBe(true);
    expect(initial!.animating).toBe(true);
    expect(initial!.baristas.map((b) => [b.id, b.gender])).toEqual([
      ["espresso_barista_boy", "masc"],
      ["espresso_barista_girl", "fem"],
    ]);

    // Verify idle pick returns the barista NPC on the unoccluded face area.
    const boyPick = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: {
          pickAtWorld(x: number, y: number): { kind: string; id: string; name: string } | null;
        };
      };
      return handle.scene.pickAtWorld(2642, 182);
    });
    expect(boyPick).toMatchObject({
      kind: "npc",
      id: "espresso_barista_boy",
      name: "a barista",
    });

    // Hover and click the boy barista.
    const boyPoint = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
      };
      const p = handle.scene.clientPointForWorld(2642, 182);
      return { ...p, tag: document.elementFromPoint(p.x, p.y)?.tagName ?? "" };
    });
    expect(boyPoint.tag).toBe("CANVAS");
    await page.mouse.move(boyPoint.x, boyPoint.y);
    await expect
      .poll(async () =>
        page.evaluate(() =>
          document.querySelector("#world canvas")?.classList.contains("barista-hover")
        )
      )
      .toBe(true);
    await page.mouse.click(boyPoint.x, boyPoint.y);

    await expect
      .poll(async () => (await readBaristaState(page))?.baristas[0]?.mode ?? null)
      .toBe("greet");
    await expect(page.locator("#characterCue")).toContainText(
      "The barista waves and pulls a fresh espresso"
    );

    // Click the girl barista while framed.
    const girlPoint = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
      };
      return handle.scene.clientPointForWorld(2698, 182);
    });
    await page.mouse.click(girlPoint.x, girlPoint.y);
    await expect
      .poll(async () => (await readBaristaState(page))?.baristas[1]?.mode ?? null)
      .toBe("greet");
    await expect(page.locator("#characterCue")).toContainText(
      "The barista smiles and steams a warm latte"
    );

    // One-shot greetings return to idle.
    await expect
      .poll(async () => (await readBaristaState(page))?.baristas.map((b) => b.mode) ?? [], {
        timeout: 4000,
      })
      .toEqual(["idle", "idle"]);

    // Overview mode hides the barista overlays.
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { zoomFit(): void };
      };
      handle.scene.zoomFit();
    });
    await expect.poll(async () => (await readBaristaState(page))?.visible ?? true).toBe(false);

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("reduced motion freezes Espresso Bar baristas on idle frame 0 and holds static wave", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(async () => (await readBaristaState(page))?.reducedMotion ?? false)
      .toBe(true);
    await waitForLocalAvatar(page);
    const state = await readBaristaState(page);
    expect(state).toMatchObject({ visible: true, animating: false, count: 2 });
    expect(state!.baristas.every((b) => b.mode === "idle" && b.frame === 0)).toBe(true);

    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugFocus(x: number, y: number, z: number): boolean };
      };
      handle.scene.debugFocus(2670, 210, 2);
    });
    const pt = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
      };
      return handle.scene.clientPointForWorld(2642, 182);
    });
    await page.mouse.click(pt.x, pt.y);
    await expect
      .poll(async () => (await readBaristaState(page))?.baristas[0])
      .toMatchObject({ mode: "greet", frame: 3 });

    await expect
      .poll(async () => (await readBaristaState(page))?.baristas[0]?.mode ?? null, {
        timeout: 3000,
      })
      .toBe("idle");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
