// Browser gate: Keeper opens the lazy Map Editor from the rail,
// builds a furnished room/Region, fixes a blocked-door diagnostic, walktests
// the chair, publishes live, and a second connected player receives the
// `map-update`, hot-swaps the world in place (no reload/disconnect) and walks
// into the newly published room.

import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  loginViaUi,
  ROOT,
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

interface EditorHandle {
  getSpec: () => {
    size: { w: number; h: number };
    rooms: Array<{ id: string }>;
    props: Array<{ id: string; x?: number; y?: number; facing?: string }>;
    openRegions?: Array<{ id: string }>;
  };
  getZoom: () => {
    scale: number;
    percent: number;
    fit: boolean;
    label: string;
    width: number;
    height: number;
  };
  getDiagnostics: () => Array<{ code: string; entityId?: string; message: string }>;
  getStatus: () => string;
  getRevision: () => number;
  getWalkStatus: () => string;
  getWalkState: () => { x: number; y: number; seated: string | null; moving: boolean } | null;
  chooseTool: (tool: string) => void;
  pickCatalog: (object: string) => void;
  publish: () => Promise<void>;
  addRoom: (
    room: {
      id: string;
      kind: string;
      x: number;
      y: number;
      w: number;
      h: number;
      cap: number;
      doors?: Array<{ side: string; width: number; offset?: number }>;
      region?: { name: string; plaque: string };
      floor?: { kind: string; theme: string };
    },
    floor?: { kind?: string; theme?: string }
  ) => string;
  addDoor: (roomId: string, door: { side: string; width: number; offset?: number }) => void;
  addProp: (prop: Record<string, unknown>) => void;
  addOpenRegion: (region: {
    id: string;
    name: string;
    plaque: string;
    rect: { x: number; y: number; w: number; h: number };
  }) => void;
  walktestClickSeat: (seatId: string) => boolean;
  selectProp: (id: string) => void;
  getSelected: () => { kind: string; id?: string } | null;
  getOverlayState: () => { collision: boolean; nav: boolean; seats: boolean; regions: boolean };
  getCompiledSeatIds: () => string[];
  getCompiledPropIds: () => string[];
}

async function keeperCookie(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  expect(res.status).toBe(200);
  const raw = res.headers.get("set-cookie");
  expect(raw).toBeTruthy();
  return raw!.split(";")[0]!;
}

async function seedSmallStarterMap(baseUrl: string): Promise<number> {
  const cookie = await keeperCookie(baseUrl);
  const fixture = JSON.parse(
    readFileSync(path.join(ROOT, "server/tests/fixtures/map-editor-custom-v3.json"), "utf8")
  );
  const res = await fetch(`${baseUrl}/admin/maps/default/publish`, {
    method: "PUT",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ spec: fixture }),
  });
  const body = (await res.json()) as { ok?: boolean; mapRev?: number };
  expect(res.status, JSON.stringify(body)).toBe(200);
  expect(body.ok).toBe(true);
  return body.mapRev!;
}

async function waitForOffice(page: Page): Promise<void> {
  await waitForVoffice(page);
  await expect
    .poll(() =>
      page.evaluate(() => !document.getElementById("office")!.classList.contains("is-hidden"))
    )
    .toBe(true);
}

function editorHandleExists(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"];
    return !!ed;
  });
}

async function waitForEditor(page: Page): Promise<void> {
  await page.waitForSelector("#editorWorkspace", { timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const ed = (window as unknown as Record<string, unknown>)[
        "__vofficeEditor"
      ] as EditorHandle | null;
      return !!ed && !!ed.getSpec();
    },
    undefined,
    { timeout: 15_000 }
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ed = (window as unknown as Record<string, unknown>)[
          "__vofficeEditor"
        ] as EditorHandle;
        return ed.getDiagnostics().filter((d) => d.message && !d.code.startsWith("pixel")).length;
      })
    )
    .toBe(0);
}

test("Keeper creates, walktests and publishes a custom room live to a connected player", async ({
  browser,
}) => {
  const starterRev = await seedSmallStarterMap(server.baseUrl);
  expect(starterRev).toBeGreaterThanOrEqual(2);

  // Connected second player registers before the Keeper publishes.
  await signupViaApi(server.baseUrl, "walker-one", "pw-123456", "Walker One");

  const keeperContext = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const walkerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const keeper = await keeperContext.newPage();
  const walker = await walkerContext.newPage();
  const keeperErrors: string[] = [];
  const walkerErrors: string[] = [];
  keeper.on("pageerror", (e) => keeperErrors.push(String(e)));
  walker.on("pageerror", (e) => walkerErrors.push(String(e)));
  try {
    await loginViaUi(keeper, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await waitForOffice(keeper);

    await loginViaUi(walker, server.baseUrl, "walker-one", "pw-123456");
    await waitForOffice(walker);

    // Non-keepers don't get the rail entry; keepers do.
    await expect(walker.locator("#editorBtn")).toHaveClass(/is-hidden/);
    await expect(keeper.locator("#editorBtn")).not.toHaveClass(/is-hidden/);

    // Editor is lazy: no workspace mounted or editor debug handle before open.
    expect(await keeper.locator("#editorWorkspace").count()).toBe(0);
    expect(await editorHandleExists(keeper)).toBe(false);

    await keeper.click("#editorBtn");
    // Polish: the lazy workspace opens behind the drafting-table
    // loader, which reports progress and is replaced by the ready editor.
    await expect(keeper.locator("#editorLoading")).toBeVisible();
    await expect(keeper.locator("#editorLoadingStatus")).toContainText(
      /Checking|Unrolling|Loading|Composing|ready/i
    );
    await waitForEditor(keeper);
    await expect(keeper.locator("#editorLoading")).toHaveCount(0);
    expect(await editorHandleExists(keeper)).toBe(true);
    await expect(keeper.locator("#editorBaseCanvas")).toBeVisible();
    await expect(keeper.locator("#editorOverlayCanvas")).toBeVisible();
    for (const id of [
      "#editorUndo",
      "#editorRedo",
      "#editorNewMap",
      "#editorValidate",
      "#editorPublish",
      "#editorExport",
      "#editorImport",
      "#editorTestWalk",
      "#editorPropSearch",
    ]) {
      await expect(keeper.locator(id)).toBeAttached();
    }
    await expect(keeper.locator(".editor-template")).toHaveCount(4);
    for (const id of [
      "#editorZoomOut",
      "#editorZoomPercent",
      "#editorZoomIn",
      "#editorZoomFit",
      "#editorZoom100",
    ]) {
      await expect(keeper.locator(id)).toBeVisible();
    }

    // Zoom & pan: starts fitted, 100% is pixel-accurate, buttons/wheel/keyboard
    // change scale, and Space-drag pans a zoomed map without touching tools.
    const scrollLoc = keeper.locator("#editorCanvasScroll");
    const overlayLoc = keeper.locator("#editorOverlayCanvas");
    const readZoom = () =>
      keeper.evaluate(() => {
        const ed = (window as unknown as Record<string, unknown>)[
          "__vofficeEditor"
        ] as EditorHandle;
        return ed.getZoom();
      });
    const initialZoom = await readZoom();
    expect(initialZoom.fit).toBe(true);
    await expect(keeper.locator("#editorZoomPercent")).toContainText("Fit");
    const mapSize = await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle;
      return ed.getSpec().size;
    });
    const viewportBox = (await scrollLoc.boundingBox())!;
    await expect
      .poll(async () => {
        const b = await overlayLoc.boundingBox();
        return b && b.width <= viewportBox.width && b.height <= viewportBox.height;
      })
      .toBe(true);

    // 100% renders one CSS px per map unit.
    await keeper.click("#editorZoom100");
    await expect.poll(async () => (await readZoom()).percent).toBe(100);
    await expect(keeper.locator("#editorZoomPercent")).toHaveText("100%");
    await expect
      .poll(async () => {
        const b = await overlayLoc.boundingBox();
        return b ? Math.abs(b.width - mapSize.w) : 9999;
      })
      .toBeLessThanOrEqual(2);

    // Step zoom in until the canvas overflows the viewport, updating readout.
    const pct100 = (await readZoom()).percent;
    await keeper.click("#editorZoomIn");
    await expect.poll(async () => (await readZoom()).percent).toBeGreaterThan(pct100);
    await expect(keeper.locator("#editorZoomFit")).toHaveAttribute("aria-pressed", "false");
    for (let i = 0; i < 4; i++) await keeper.click("#editorZoomIn");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const el = document.getElementById("editorCanvasScroll")!;
          return el.scrollWidth > el.clientWidth + 4;
        })
      )
      .toBe(true);

    // Space-drag pans the zoomed viewport (from a point inside the visible map).
    const sb = (await scrollLoc.boundingBox())!;
    const ob = (await overlayLoc.boundingBox())!;
    const ix0 = Math.max(sb.x, ob.x) + 24;
    const iy0 = Math.max(sb.y, ob.y) + 24;
    const ix1 = Math.min(sb.x + sb.width, ob.x + ob.width) - 24;
    const iy1 = Math.min(sb.y + sb.height, ob.y + ob.height) - 24;
    const startX = (ix0 + ix1) / 2;
    const startY = (iy0 + iy1) / 2;
    await keeper.mouse.move(startX, startY);
    await keeper.keyboard.down("Space");
    await expect(overlayLoc).toHaveClass(/pan-ready/);
    const scrollBefore = await keeper.evaluate(() => {
      const el = document.getElementById("editorCanvasScroll")!;
      return { left: el.scrollLeft, top: el.scrollTop };
    });
    await keeper.mouse.down();
    await expect(overlayLoc).toHaveClass(/panning/);
    await keeper.mouse.move(startX - 120, startY - 80, { steps: 6 });
    await keeper.mouse.up();
    await keeper.keyboard.up("Space");
    await expect(overlayLoc).not.toHaveClass(/panning/);
    await expect
      .poll(() =>
        keeper.evaluate(({ left, top }) => {
          const el = document.getElementById("editorCanvasScroll")!;
          return Math.abs(el.scrollLeft - left) + Math.abs(el.scrollTop - top);
        }, scrollBefore)
      )
      .toBeGreaterThan(0);

    // Ctrl/Cmd+wheel zooms around the pointer.
    const beforeWheel = (await readZoom()).percent;
    await keeper.evaluate(() => {
      const el = document.getElementById("editorCanvasScroll")!;
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: -120,
          ctrlKey: true,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await expect.poll(async () => (await readZoom()).percent).toBeGreaterThan(beforeWheel);

    // Portable pan toggle is available for mouse/touch users without Space.
    await keeper.click("#editorPanToggle");
    await expect(keeper.locator("#editorPanToggle")).toHaveAttribute("aria-pressed", "true");
    await expect(overlayLoc).toHaveClass(/pan-ready/);
    await keeper.click("#editorPanToggle");
    await expect(keeper.locator("#editorPanToggle")).toHaveAttribute("aria-pressed", "false");

    // Keyboard: 0 fits, 1 selects 100%.
    await keeper.keyboard.press("0");
    await expect.poll(async () => (await readZoom()).fit).toBe(true);
    await expect(keeper.locator("#editorZoomFit")).toHaveAttribute("aria-pressed", "true");
    await keeper.keyboard.press("1");
    await expect.poll(async () => (await readZoom()).percent).toBe(100);
    await keeper.click("#editorZoomFit");
    await expect.poll(async () => (await readZoom()).fit).toBe(true);

    // Walker pins an in-page marker so we can prove MapUpdate swaps the world
    // in place rather than reloading/reconnecting the tab.
    await walker.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const h = w["__voffice"] as { conn: unknown; doc: { rooms: Array<{ id: string }> } };
      w["__e2eConn"] = h.conn;
      w["__e2eMarker"] = "still-here";
      w["__e2eStarterRooms"] = h.doc.rooms.map((r) => r.id);
    });

    // Start from a blank 960×640 map (removes the starter rooms).
    await keeper.click("#editorNewMap");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getSpec().rooms.map((r) => r.id);
        })
      )
      .toEqual(["studio"]);
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getDiagnostics().filter((d) => d.message && !d.code.startsWith("pixel")).length;
        })
      )
      .toBe(0);

    // Keyboard parity: Ctrl/Cmd+Z undoes the blank-map replacement, redo
    // restores it, proving the author can recover from an accidental reset.
    await keeper.keyboard.press("Control+z");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getSpec().rooms.length;
        })
      )
      .toBe(2);
    await keeper.keyboard.press("Control+Shift+z");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getSpec().rooms.map((r) => r.id);
        })
      )
      .toEqual(["studio"]);
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getDiagnostics().filter((d) => !d.code.startsWith("pixel")).length;
        })
      )
      .toBe(0);

    // Place a new pod room + south door + open Region via the editor's public
    // store surface (same mutations the pointer tools dispatch).
    await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle;
      ed.addRoom(
        {
          id: "maker_pod",
          kind: "pod",
          x: 480,
          y: 128,
          w: 152,
          h: 144,
          cap: 5,
          doors: [],
          region: { name: "Maker Pod", plaque: "MAKER POD" },
          floor: { kind: "wood", theme: "sand" },
        },
        { kind: "wood", theme: "sand" }
      );
      ed.addDoor("maker_pod", { side: "south", width: 64, offset: 0 });
      ed.addOpenRegion({
        id: "maker_garden",
        name: "Maker Garden",
        plaque: "MAKER GARDEN",
        rect: { x: 720, y: 380, w: 160, h: 144 },
      });
      // Intentional blocked-door mistake: solid desk in the doorway approach.
      ed.addProp({
        id: "door_blocker",
        object: "desk",
        zone: "maker_pod",
        x: 556,
        y: 230,
      });
    });

    // Diagnostics panel populates, is clickable, and focuses the blocker.
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getDiagnostics().some((d) => d.code === "prop_blocks_door");
        })
      )
      .toBe(true);
    const blockerDiag = keeper.locator(
      '#editorDiagnostics .editor-diag[data-code="prop_blocks_door"]'
    );
    await expect(blockerDiag).toHaveCount(1);
    await blockerDiag.click();
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getSelected();
        })
      )
      .toEqual({ kind: "prop", id: "door_blocker" });
    await keeper.click("#editorDeleteProp");

    // Clear the diagnostic, then furnish: desk + tabletop laptop + chair,
    // and change the chair facing through the accessible inspector select.
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getDiagnostics().length;
        })
      )
      .toBe(0);
    await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle;
      ed.addProp({ id: "maker_desk", object: "desk", zone: "maker_pod", x: 536, y: 170 });
      ed.addProp({
        id: "maker_chair",
        object: "chair",
        zone: "maker_pod",
        x: 556,
        y: 204,
        facing: "south",
      });
      ed.addProp({
        id: "maker_laptop",
        object: "laptop",
        zone: "maker_pod",
        on: "maker_desk",
        dx: 0,
        dy: -8,
      });
      ed.selectProp("maker_chair");
    });
    await keeper.selectOption("#editorPropFacing", "north");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getSpec().props.find((p) => p.id === "maker_chair")?.facing;
        })
      )
      .toBe("north");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return { count: ed.getDiagnostics().length, status: ed.getStatus() };
        })
      )
      .toMatchObject({ count: 0 });
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getStatus();
        })
      )
      .toContain("Map valid");

    await expect
      .poll(
        () =>
          keeper.evaluate(() => {
            const ed = (window as unknown as Record<string, unknown>)[
              "__vofficeEditor"
            ] as EditorHandle;
            return {
              props: ed
                .getCompiledPropIds()
                .filter((id) => ["maker_desk", "maker_chair", "maker_laptop"].includes(id)),
              seats: ed.getCompiledSeatIds(),
              issues: ed.getDiagnostics().length,
            };
          }),
        { timeout: 5_000 }
      )
      .toMatchObject({
        props: ["maker_desk", "maker_chair", "maker_laptop"],
        seats: expect.arrayContaining(["maker_chair-seat"]),
        issues: 0,
      });

    // Toggle nav inspection overlay (curated diagnostics parity).
    await keeper.locator(".editor-overlays label:has-text('Nav cells') input").check();
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getOverlayState().nav;
        })
      )
      .toBe(true);
    await expect(
      keeper.locator(".editor-overlays label:has-text('Nav cells') input")
    ).toBeChecked();
    const navCells = await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)[
        "__vofficeEditor"
      ] as EditorHandle & { getNavCellCount: () => number };
      return ed.getNavCellCount();
    });
    expect(navCells).toBeGreaterThan(0);

    // Local Walktest: starts at spawn, walks through the new door and sits.
    await keeper.click("#editorTestWalk");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getWalkState() !== null;
        })
      )
      .toBe(true);
    expect(
      await keeper.evaluate(() =>
        (window as unknown as Record<string, unknown>)["__vofficeEditor"]
          ? (
              (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle
            ).walktestClickSeat("maker_chair-seat")
          : false
      )
    ).toBe(true);
    await expect
      .poll(
        () =>
          keeper.evaluate(() => {
            const ed = (window as unknown as Record<string, unknown>)[
              "__vofficeEditor"
            ] as EditorHandle;
            return ed.getWalkState()?.seated ?? null;
          }),
        { timeout: 6_000 }
      )
      .toBe("maker_chair-seat");
    await keeper.click("#editorTestWalk");

    // Authoritative Validate button round-trips to the Rust compiler.
    await keeper.click("#editorValidate");
    await expect
      .poll(() =>
        keeper.evaluate(() => {
          const ed = (window as unknown as Record<string, unknown>)[
            "__vofficeEditor"
          ] as EditorHandle;
          return ed.getStatus();
        })
      )
      .toContain("Server validation passed");

    // Publish from the editor UI; server validates/audits + persists rev 3.
    const revisionBefore = await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle;
      return ed.getRevision();
    });
    await keeper.click("#editorPublish");
    await expect
      .poll(
        () =>
          keeper.evaluate(() => {
            const ed = (window as unknown as Record<string, unknown>)[
              "__vofficeEditor"
            ] as EditorHandle;
            return ed.getStatus();
          }),
        { timeout: 10_000 }
      )
      .toContain("Published revision");
    const revisionAfter = await keeper.evaluate(() => {
      const ed = (window as unknown as Record<string, unknown>)["__vofficeEditor"] as EditorHandle;
      return ed.getRevision();
    });
    expect(revisionAfter).toBe(revisionBefore + 1);

    // Active HTTP aliases reflect the new revision immediately.
    const live = await fetch(`${server.baseUrl}/maps/layout-fixtures.json`);
    expect(live.status).toBe(200);
    expect(live.headers.get("cache-control")).toBe("no-cache");
    expect(live.headers.get("x-map-rev")).toBe(String(revisionAfter));
    const liveFixtures = (await live.json()) as {
      props: Array<{ id: string }>;
      seats: Array<{ id: string }>;
    };
    expect(liveFixtures.props.some((p) => p.id === "maker_chair")).toBe(true);
    expect(liveFixtures.seats.some((s) => s.id === "maker_chair-seat")).toBe(true);

    // Walker receives MapUpdate and swaps doc/fixtures/scene in place.
    await expect
      .poll(
        () =>
          walker.evaluate(() => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
              doc: { rooms: Array<{ id: string }>; regions?: Array<{ id: string }> };
              fixtures: { props: Array<{ id: string }> };
            };
            return {
              rooms: h.doc.rooms.map((r) => r.id),
              openRegions: (h.doc.regions ?? []).map((r) => r.id),
              hasChair: h.fixtures.props.some((p) => p.id === "maker_chair"),
            };
          }),
        { timeout: 10_000 }
      )
      .toMatchObject({ hasChair: true });
    await expect
      .poll(() =>
        walker.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            doc: { rooms: Array<{ id: string }>; regions?: Array<{ id: string }> };
            scene: {
              currentRooms: () => Array<{ id: string }>;
              debugSeatPoint: (id: string) => unknown;
            };
            state: { mapId: string; mapRev: number };
          };
          return {
            hasRoom: h.doc.rooms.some((r) => r.id === "maker_pod"),
            sceneHasRoom: h.scene.currentRooms().some((r) => r.id === "maker_pod"),
            hasRegion: (h.doc.regions ?? []).some((r) => r.id === "maker_garden"),
            hasSeat: !!h.scene.debugSeatPoint("maker_chair-seat"),
            mapRev: h.state.mapRev,
          };
        })
      )
      .toEqual({
        hasRoom: true,
        sceneHasRoom: true,
        hasRegion: true,
        hasSeat: true,
        mapRev: revisionAfter,
      });
    const walkerStillSame = await walker.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const h = w["__voffice"] as { conn: unknown };
      return {
        marker: w["__e2eMarker"],
        sameConn: w["__e2eConn"] === h.conn,
        nowRooms: (h as unknown as { doc: { rooms: Array<{ id: string }> } }).doc.rooms.map(
          (r) => r.id
        ),
      };
    });
    expect(walkerStillSame.marker).toBe("still-here");
    expect(walkerStillSame.sameConn).toBe(true);
    expect(walkerStillSame.nowRooms).toContain("maker_pod");

    // Walker clicks inside the new room: existing controller + new Nav paths
    // through the freshly published door; server confirms the new Region.
    const startedWalk = await walker.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugClickFloor: (x: number, y: number) => boolean };
      };
      return h.scene.debugClickFloor(585, 245);
    });
    expect(startedWalk).toBe(true);
    await expect
      .poll(
        () =>
          walker.evaluate(() => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
              scene: { characterState: () => { x: number; y: number } | null };
            };
            const c = h.scene.characterState();
            return !!c && c.x > 480 && c.x < 632 && c.y > 128 && c.y < 272;
          }),
        { timeout: 8_000 }
      )
      .toBe(true);
    await expect
      .poll(() =>
        walker.evaluate(() => {
          const label = document.getElementById("regionName")?.textContent?.trim() ?? "";
          return label.toLowerCase();
        })
      )
      .toContain("maker pod");

    expect(walkerErrors).toEqual([]);
    expect(keeperErrors).toEqual([]);
  } finally {
    await keeperContext.close();
    await walkerContext.close();
  }
});
