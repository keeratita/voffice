// Browser regression coverage for automatic room sliding doors:
//  - every walled room doorway carries a hard-alpha sliding-door overlay
//  - approaching Characters open the door (sensor) and leaving closes it
//  - side-wall doors animate vertically as well as corridor-facing doors

import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

type DoorInfo = {
  id: string;
  roomId: string;
  side: string;
  phase: string;
  step: number;
  open: boolean;
  drawnFrames: number;
};

type DoorState = {
  count: number;
  visible: boolean;
  animating: boolean;
  reducedMotion: boolean;
  openCount: number;
  movingCount: number;
  drawnFrames: number;
  doors: DoorInfo[];
};

async function readDoorState(page: Page): Promise<DoorState | null> {
  return page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { doorState: () => DoorState | null };
    };
    return handle.scene.doorState();
  });
}

async function doorById(page: Page, id: string): Promise<DoorInfo | null> {
  const state = await readDoorState(page);
  return state?.doors.find((door) => door.id === id) ?? null;
}

test("room sliding doors open for passing Characters and close after the hold", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect.poll(async () => (await readDoorState(page))?.count ?? 0).toBe(43);
    const initial = await readDoorState(page);
    expect(initial).not.toBeNull();
    expect(initial!.visible).toBe(true);
    expect(initial!.animating).toBe(true);
    expect(initial!.doors.map((d) => d.id)).toEqual(
      expect.arrayContaining([
        "large1.south",
        "meeting1.north",
        "meeting2.east",
        "meeting3.west",
        "pod1.east",
        "coffee.west",
      ])
    );
    const closedStart = await doorById(page, "large1.south");
    expect(closedStart?.phase).toBe("closed");
    expect(closedStart?.step).toBe(0);

    // Character approaches the south wall of Large 1 from the corridor.
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(660, 500, "N");
    });
    await expect
      .poll(async () => (await doorById(page, "large1.south"))?.phase ?? "", { timeout: 2500 })
      .toBe("open");
    const openH = await doorById(page, "large1.south");
    expect(openH?.open).toBe(true);
    expect(openH?.step).toBe(8);
    expect(openH!.drawnFrames).toBeGreaterThan(closedStart!.drawnFrames);

    // Stepping away lets it slide shut automatically.
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(660, 560, "N");
    });
    await expect
      .poll(async () => (await doorById(page, "large1.south"))?.phase ?? "", { timeout: 3000 })
      .toBe("closed");
    const closedH = await doorById(page, "large1.south");
    expect(closedH?.step).toBe(0);
    expect(closedH!.drawnFrames).toBeGreaterThan(openH!.drawnFrames);

    // Side-wall (vertical) pod door slides open for a corridor Character.
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(310, 324, "E");
    });
    await expect
      .poll(async () => (await doorById(page, "pod1.east"))?.phase ?? "", { timeout: 2500 })
      .toBe("open");
    const openV = await doorById(page, "pod1.east");
    expect(openV?.open).toBe(true);
    expect(openV?.drawnFrames).toBeGreaterThan(1);

    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(660, 560, "N");
    });
    await expect
      .poll(async () => (await doorById(page, "pod1.east"))?.phase ?? "", { timeout: 3000 })
      .toBe("closed");

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("reduced motion snaps sliding doors open/closed while keeping the sensor hold", async ({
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
    await expect.poll(async () => (await readDoorState(page))?.reducedMotion ?? false).toBe(true);
    expect(await readDoorState(page)).toMatchObject({ visible: true, animating: false });
    const closed = await doorById(page, "large1.south");
    expect(closed?.phase).toBe("closed");
    expect(closed?.drawnFrames).toBe(1);

    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(660, 500, "N");
    });
    await expect
      .poll(async () => (await doorById(page, "large1.south"))?.phase ?? "", { timeout: 1500 })
      .toBe("open");
    const open = await doorById(page, "large1.south");
    expect(open?.step).toBe(8);
    // One snap frame from closed to open, no intermediate slide uploads.
    expect(open?.drawnFrames).toBe(2);
    expect((await readDoorState(page))?.movingCount).toBe(0);

    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(660, 560, "N");
    });
    await expect
      .poll(async () => (await doorById(page, "large1.south"))?.phase ?? "", { timeout: 2500 })
      .toBe("closed");
    expect((await doorById(page, "large1.south"))?.drawnFrames).toBe(3);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
