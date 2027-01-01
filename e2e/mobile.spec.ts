import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
  );
}

async function mobilePage(
  browser: Browser,
  width: number,
  height: number
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.waitForSelector("#meName");
  await page.waitForTimeout(300);
  return { context, page };
}

async function measure(page: Page): Promise<{
  innerW: number;
  innerH: number;
  docW: number;
  docH: number;
  bodyW: number;
  boxes: Record<string, Box>;
  smallTargets: Array<{ id: string; cls: string; w: number; h: number }>;
  toolOutsideCard: string[];
  hintText: string;
  touchAction: { world: string; canvas: string | null };
  visibleHintVariant: { keyboard: boolean; touch: boolean };
}> {
  return page.evaluate(() => {
    const rect = (selector: string): Box | null => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el || !el.getClientRects().length) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    };
    const selectors = [
      "#selfCard",
      "#chatBubble",
      "#zoomIn",
      "#zoomFit",
      "#zoomOut",
      "#goToCharacter",
      "#gearBtn",
      ".region-sign",
      ".online-pill",
      "#hint",
      ".toasts",
    ];
    const boxes: Record<string, Box> = {};
    for (const selector of selectors) {
      const box = rect(selector);
      if (box) boxes[selector] = box;
    }
    const card = rect("#selfCard");
    const toolOutsideCard: string[] = [];
    if (card) {
      for (const tool of document.querySelectorAll<HTMLElement>("#selfCard .tool")) {
        const r = tool.getBoundingClientRect();
        if (
          r.left < card.x - 0.5 ||
          r.top < card.y - 0.5 ||
          r.right > card.x + card.w + 0.5 ||
          r.bottom > card.y + card.h + 0.5
        ) {
          toolOutsideCard.push(tool.id || String(tool.className));
        }
      }
    }
    const smallTargets: Array<{ id: string; cls: string; w: number; h: number }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      "button, [role=button], a[href], input"
    )) {
      if (!el.getClientRects().length) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 24 || r.height < 24) {
        smallTargets.push({
          id: el.id,
          cls: typeof el.className === "string" ? el.className : "",
          w: Math.round(r.width * 10) / 10,
          h: Math.round(r.height * 10) / 10,
        });
      }
    }
    const world = document.querySelector<HTMLElement>("#world");
    const canvas = document.querySelector<HTMLCanvasElement>("#world canvas");
    const hintKeyboard = document.querySelector<HTMLElement>(".hint-keyboard");
    const hintTouch = document.querySelector<HTMLElement>(".hint-touch");
    const visible = (el: HTMLElement | null): boolean => !!el && el.getClientRects().length > 0;
    return {
      innerW: innerWidth,
      innerH: innerHeight,
      docW: document.documentElement.scrollWidth,
      docH: document.documentElement.scrollHeight,
      bodyW: document.body.scrollWidth,
      boxes,
      smallTargets,
      toolOutsideCard,
      hintText: document.getElementById("hint")?.innerText ?? "",
      touchAction: {
        world: world ? getComputedStyle(world).touchAction : "",
        canvas: canvas ? getComputedStyle(canvas).touchAction : null,
      },
      visibleHintVariant: {
        keyboard: visible(hintKeyboard),
        touch: visible(hintTouch),
      },
    };
  });
}

function assertPhoneLayout(
  viewport: { width: number; height: number },
  state: Awaited<ReturnType<typeof measure>>
): void {
  const { innerW, innerH, boxes } = state;
  expect(state.docW, `${viewport.width}x${viewport.height} document width`).toBeLessThanOrEqual(
    innerW
  );
  expect(state.bodyW, `${viewport.width}x${viewport.height} body width`).toBeLessThanOrEqual(
    innerW
  );
  expect(state.docH, `${viewport.width}x${viewport.height} document height`).toBeLessThanOrEqual(
    innerH
  );
  for (const [selector, box] of Object.entries(boxes)) {
    expect(box.x, `${selector} left`).toBeGreaterThanOrEqual(0);
    expect(box.y, `${selector} top`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.w, `${selector} right`).toBeLessThanOrEqual(innerW + 0.5);
    expect(box.y + box.h, `${selector} bottom`).toBeLessThanOrEqual(innerH + 0.5);
  }
  const peers = [
    "#selfCard",
    "#chatBubble",
    "#zoomIn",
    "#zoomFit",
    "#zoomOut",
    "#goToCharacter",
    "#gearBtn",
    ".region-sign",
    ".online-pill",
    "#hint",
    ".toasts",
  ].filter((selector) => selector in boxes);
  for (let i = 0; i < peers.length; i++) {
    for (let j = i + 1; j < peers.length; j++) {
      const a = peers[i]!;
      const b = peers[j]!;
      expect(overlaps(boxes[a]!, boxes[b]!), `${a} overlaps ${b}`).toBe(false);
    }
  }
  expect(state.smallTargets, "interactive targets must be >=24x24 CSS px").toEqual([]);
  expect(state.toolOutsideCard, "every self-card tool must stay inside the card").toEqual([]);
  expect(state.touchAction).toEqual({ world: "none", canvas: "none" });
  expect(state.visibleHintVariant).toEqual({ keyboard: false, touch: true });
  expect(state.hintText).toContain("tap the map to walk");
  expect(state.hintText).toContain("pinch to zoom");
}

test("mobile: phone portrait chrome wraps without clipping, overlap or horizontal scroll", async ({
  browser,
}) => {
  for (const viewport of [
    { width: 360, height: 640 },
    { width: 390, height: 844 },
  ]) {
    const { context, page } = await mobilePage(browser, viewport.width, viewport.height);
    const state = await measure(page);
    assertPhoneLayout(viewport, state);
    const card = state.boxes["#selfCard"]!;
    expect(card.w).toBeLessThanOrEqual(viewport.width - 80);
    expect(card.h).toBeGreaterThanOrEqual(70);
    const tools = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#selfCard .tool")].map((tool) => {
        const r = tool.getBoundingClientRect();
        return { id: tool.id, w: r.width, h: r.height, top: r.top };
      })
    );
    expect(tools).toHaveLength(7);
    for (const tool of tools) {
      expect(tool.w).toBeGreaterThanOrEqual(24);
      expect(tool.h).toBeGreaterThanOrEqual(24);
    }
    // 360px width forces the wrapped two-row card; the seven tools still lay
    // out inside the card bounds on one tight rail without a horizontal strip.
    const toolRows = new Set(tools.map((tool) => Math.round(tool.top)));
    expect(toolRows.size).toBe(1);
    await context.close();
  }
});

test("mobile: chat ledger fits beside the dial and above the card with no overlap", async ({
  browser,
}) => {
  for (const viewport of [
    { width: 360, height: 640 },
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    const { context, page } = await mobilePage(browser, viewport.width, viewport.height);
    await page.click("#chatBubble");
    await expect(page.locator("#chatLedger")).toBeVisible();
    const result = await page.evaluate(() => {
      const box = (
        selector: string
      ): { x: number; y: number; w: number; h: number; visible: boolean } | null => {
        const el = document.querySelector<HTMLElement>(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: r.x,
          y: r.y,
          w: r.width,
          h: r.height,
          visible: !!el.getClientRects().length && getComputedStyle(el).display !== "none",
        };
      };
      const ledger = box("#chatLedger")!;
      const others: Record<string, ReturnType<typeof box>> = {};
      for (const selector of [
        "#selfCard",
        "#zoomIn",
        "#zoomFit",
        "#zoomOut",
        "#goToCharacter",
        "#gearBtn",
        ".region-sign",
        ".online-pill",
        "#hint",
        ".toasts",
        "#chatBubble",
      ]) {
        others[selector] = box(selector);
      }
      const overlap = (
        a: { x: number; y: number; w: number; h: number },
        b: { x: number; y: number; w: number; h: number }
      ) =>
        a.x < b.x + b.w - 0.5 &&
        b.x < a.x + a.w - 0.5 &&
        a.y < b.y + b.h - 0.5 &&
        b.y < a.y + a.h - 0.5;
      const overlaps = Object.entries(others)
        .filter(([, other]) => other && other.visible && overlap(ledger, other))
        .map(([selector]) => selector);
      return {
        ledger,
        overlaps,
        docW: document.documentElement.scrollWidth,
        docH: document.documentElement.scrollHeight,
        innerW: innerWidth,
        innerH: innerHeight,
        inputVisible: !!document.getElementById("chatInput")?.getClientRects().length,
      };
    });
    expect(result.docW).toBeLessThanOrEqual(result.innerW);
    expect(result.docH).toBeLessThanOrEqual(result.innerH);
    expect(result.overlaps).toEqual([]);
    expect(result.ledger.x).toBeGreaterThanOrEqual(0);
    expect(result.ledger.y).toBeGreaterThanOrEqual(0);
    expect(result.ledger.x + result.ledger.w).toBeLessThanOrEqual(result.innerW + 0.5);
    expect(result.ledger.y + result.ledger.h).toBeLessThanOrEqual(result.innerH + 0.5);
    expect(result.inputVisible).toBe(true);
    await page.click("#ledgerClose");
    await expect(page.locator("#chatLedger")).toBeHidden();
    await context.close();
  }
});

test("mobile: orientation resize preserves the zoom level and keeps all chrome on-screen", async ({
  browser,
}) => {
  const { context, page } = await mobilePage(browser, 390, 844);
  const portraitZoom = await zoomState(page);
  expect(portraitZoom.zoom).toBeCloseTo(1, 4); // default detail zoom, not fit
  expect(portraitZoom.zoom).not.toBeCloseTo(portraitZoom.fit, 4);
  expect(portraitZoom.overview).toBe(false);
  const portrait = await measure(page);
  assertPhoneLayout({ width: 390, height: 844 }, portrait);

  // Pick a non-default detail level; rotating must keep that level, not refit.
  await page.click("#zoomIn");
  await expect.poll(async () => (await zoomState(page)).zoom).toBeCloseTo(2, 4);
  const chosen = await zoomState(page);

  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(400);
  const landscape = await measure(page);
  assertPhoneLayout({ width: 844, height: 390 }, landscape);
  const landscapeZoom = await zoomState(page);
  expect(landscapeZoom.fit).not.toBeCloseTo(portraitZoom.fit, 4);
  expect(landscapeZoom.zoom).toBeCloseTo(chosen.zoom, 4);
  expect(landscapeZoom.overview).toBe(false);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const back = await measure(page);
  assertPhoneLayout({ width: 390, height: 844 }, back);
  const backZoom = await zoomState(page);
  expect(backZoom.zoom).toBeCloseTo(chosen.zoom, 4);
  expect(backZoom.overview).toBe(false);

  // Overview floor also survives a resize; if the new viewport raises the
  // floor, the preserved zoom reclamps to the new minimum rather than resetting.
  await page.click("#zoomOut"); // 2 → 1
  await page.click("#zoomOut"); // 1 → fit (overview)
  await page.click("#zoomOut"); // fit → overview floor
  await expect.poll(async () => (await zoomState(page)).overview).toBe(true);
  const floorPortrait = await zoomState(page);
  expect(floorPortrait.zoom).toBeCloseTo(floorPortrait.fit * 0.5, 4);
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(400);
  const floorLandscape = await zoomState(page);
  expect(floorLandscape.overview).toBe(true);
  expect(floorLandscape.zoom).toBeCloseTo(
    Math.max(floorPortrait.zoom, floorLandscape.fit * 0.5),
    4
  );
  await context.close();
});

test("mobile: modal overlays fit a phone without horizontal scroll or undersized controls", async ({
  browser,
}) => {
  const { context, page } = await mobilePage(browser, 360, 640);
  const inspectOverlay = async (
    root: string
  ): Promise<{ docW: number; innerW: number; overflow: string[]; small: string[] }> =>
    page.evaluate((overlayRoot) => {
      const modal = document.querySelector<HTMLElement>(overlayRoot)!;
      const m = modal.getBoundingClientRect();
      const overflow: string[] = [];
      for (const el of modal.querySelectorAll<HTMLElement>("*")) {
        if (!el.getClientRects().length) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        // Ignore elements clipped inside intentionally scrollable panes.
        const scroller = el.closest<HTMLElement>(".cabinet-body, .char-panel, .customizer-body");
        if (scroller && scroller.contains(el) && scroller !== el) continue;
        if (r.left < m.left - 0.5 || r.right > m.right + 0.5) {
          overflow.push(el.id || el.className.toString());
        }
      }
      const small: string[] = [];
      for (const el of modal.querySelectorAll<HTMLElement>(
        "button, input, [role=button], [role=tab]"
      )) {
        if (!el.getClientRects().length) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.width < 24 || r.height < 24) {
          small.push(`${el.id || el.tagName}:${r.width.toFixed(0)}x${r.height.toFixed(0)}`);
        }
      }
      return {
        docW: document.documentElement.scrollWidth,
        innerW: innerWidth,
        overflow,
        small,
      };
    }, root);

  await page.click("#accountBtn");
  await expect(page.locator("#accountModal")).toBeVisible();
  expect(await inspectOverlay("#accountModal")).toMatchObject({
    docW: 360,
    innerW: 360,
    overflow: [],
    small: [],
  });
  await page.keyboard.press("Escape");

  await page.click("#gearBtn");
  await expect(page.locator("#adminModal")).toBeVisible();
  expect(await inspectOverlay("#adminModal")).toMatchObject({
    docW: 360,
    innerW: 360,
    overflow: [],
    small: [],
  });
  await page.keyboard.press("Escape");

  await page.click("#customizerBtn");
  await expect(page.locator("#customizerModal")).toBeVisible();
  expect(await inspectOverlay("#customizerModal")).toMatchObject({
    docW: 360,
    innerW: 360,
    overflow: [],
    small: [],
  });
  await page.keyboard.press("Escape");
  await context.close();
});

async function pinch(
  page: Page,
  start: Array<{ x: number; y: number }>,
  end: Array<{ x: number; y: number }>
): Promise<void> {
  const context = page.context();
  const cdp = await context.newCDPSession(page);
  const points = (list: Array<{ x: number; y: number }>) =>
    list.map((p, i) => ({ x: p.x, y: p.y, id: i + 1 }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: points(start) });
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: points(
        start.map((s, idx) => ({
          x: s.x + ((end[idx]?.x ?? s.x) - s.x) * t,
          y: s.y + ((end[idx]?.y ?? s.y) - s.y) * t,
        }))
      ),
    });
    await page.waitForTimeout(10);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function zoomState(page: Page): Promise<{
  zoom: number;
  fit: number;
  default: number;
  ladder: number[];
  overview: boolean;
  pinching: boolean;
}> {
  return page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        zoomState(): {
          zoom: number;
          fit: number;
          default: number;
          ladder: number[];
          overview: boolean;
          pinching: boolean;
        };
      };
    };
    return handle.scene.zoomState();
  });
}

test("mobile: pinch zoom is touch-action:none, tracks fingers, clamps and snaps to the ladder", async ({
  browser,
}) => {
  const { context, page } = await mobilePage(browser, 360, 640);
  const initial = await zoomState(page);
  expect(initial.default).toBe(1);
  expect(initial.zoom).toBeCloseTo(initial.default, 4); // boots at default 1×, not fit
  expect(initial.overview).toBe(false);
  expect(initial.pinching).toBe(false);
  const sturdyMotion = await page.evaluate(() => ({
    worldTouch: getComputedStyle(document.getElementById("world")!).touchAction,
    canvasTouch: getComputedStyle(document.querySelector("#world canvas")!).touchAction,
  }));
  expect(sturdyMotion).toEqual({ worldTouch: "none", canvasTouch: "none" });

  // Pinch inward from the 1× default to the floor: crossing below default
  // enters overview mode and clamps at the lowest ladder stop (half fit).
  await pinch(
    page,
    [
      { x: 60, y: 300 },
      { x: 300, y: 300 },
    ],
    [
      { x: 179, y: 300 },
      { x: 181, y: 300 },
    ]
  );
  await expect.poll(async () => (await zoomState(page)).pinching).toBe(false);
  await expect
    .poll(async () => {
      const s = await zoomState(page);
      return Math.abs(s.zoom - s.ladder[0]!) < 0.002;
    })
    .toBe(true);
  const overview = await zoomState(page);
  expect(overview.zoom).toBeCloseTo(overview.fit * 0.5, 4);
  expect(overview.ladder[0]).toBeCloseTo(overview.fit * 0.5, 4);
  expect(overview.zoom).toBeLessThan(overview.default);
  expect(overview.overview).toBe(true);

  // Wide outward pinch from the overview floor clamps to the integer 4× max.
  await pinch(
    page,
    [
      { x: 179, y: 300 },
      { x: 181, y: 300 },
    ],
    [
      { x: 35, y: 300 },
      { x: 325, y: 300 },
    ]
  );
  await expect.poll(async () => (await zoomState(page)).pinching).toBe(false);
  await expect.poll(async () => (await zoomState(page)).zoom).toBeCloseTo(4, 3);
  const maxed = await zoomState(page);
  expect(maxed.zoom).toBe(4);
  expect(maxed.ladder[maxed.ladder.length - 1]).toBe(4);
  expect(maxed.overview).toBe(false);
  await context.close();
});

test("mobile: touch taps walk, open the avatar menu and select seats like a mouse", async ({
  browser,
}) => {
  const { context, page } = await mobilePage(browser, 360, 640);
  // Deterministic staging at the authored west-lounge spawn spot.
  await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        debugPlaceCharacter(x: number, y: number, dir: string): boolean;
        clientPointForWorld(x: number, y: number): { x: number; y: number };
      };
      state: { meX: number; meY: number };
    };
    handle.scene.debugPlaceCharacter(440, 1605, "S");
  });
  await page.waitForTimeout(120);
  const before = await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      state: { meX: number; meY: number };
      scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
    };
    return {
      x: h.state.meX,
      y: h.state.meY,
      point: h.scene.clientPointForWorld(h.state.meX + 90, h.state.meY),
    };
  });
  expect(
    await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, before.point)
  ).toBe("CANVAS");
  await page.touchscreen.tap(before.point.x, before.point.y);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const state = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state: { meX: number; meY: number };
        };
        return { x: state.state.meX, y: state.state.meY };
      })
    )
    .toMatchObject({ y: before.y });
  await expect
    .poll(async () =>
      page.evaluate((prevX) => {
        const state = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state: { meX: number; meY: number };
        };
        return state.state.meX - prevX;
      }, before.x)
    )
    .toBeGreaterThan(20);

  // Touch-select a seat: pick a seat whose projected point is uncovered canvas.
  const seat = await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        mapW: number;
        mapH: number;
        clientPointForWorld(x: number, y: number): { x: number; y: number };
        seats: { all: Array<{ id: string; label: string; sx: number; sy: number }> };
      };
    };
    const atlas = h.scene.seats.all;
    for (const candidate of atlas) {
      const point = h.scene.clientPointForWorld(candidate.sx, candidate.sy);
      if (point.x < 8 || point.y < 8 || point.x > innerWidth - 8 || point.y > innerHeight - 8)
        continue;
      if (document.elementFromPoint(point.x, point.y)?.tagName !== "CANVAS") continue;
      if (Math.hypot(candidate.sx - 530, candidate.sy - 1605) < 60) continue;
      return { id: candidate.id, label: candidate.label, point };
    }
    return null;
  });
  expect(seat, "expected an uncovered seat fixture on the phone canvas").not.toBeNull();
  await page.touchscreen.tap(seat!.point.x, seat!.point.y);
  await expect
    .poll(async () =>
      page.evaluate((selected) => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: {
            characterState(): {
              target: { seatId: string | null } | null;
              seatedLabel: string | null;
            };
          };
        };
        const state = h.scene.characterState();
        const reached = state.target?.seatId ?? state.seatedLabel ?? null;
        return reached === selected.id || reached === selected.label;
      }, seat!)
    )
    .toBe(true);
  await context.close();
});

test("mobile: tapping a diorama avatar opens the Angular avatar menu inside the phone viewport", async ({
  browser,
}) => {
  const { context, page } = await mobilePage(browser, 360, 640);
  await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      state: {
        meId: string;
        participants: Map<string, unknown>;
      };
      scene: {
        addAvatar(
          id: string,
          name: string,
          hue: string,
          x: number,
          y: number,
          styleKey: string
        ): void;
      };
      hud: { openAvMenu(id: string): void };
    };
    h.state.participants.set("mob-mate", {
      id: "mob-mate",
      name: "Maya",
      hue: "hsl(200,55%,45%)",
      style: "megaman-x",
      x: 520,
      y: 1605,
      dir: "left",
      run: false,
      mic: false,
      share: false,
      scope: new Set<string>(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    h.scene.addAvatar("mob-mate", "Maya", "hsl(200,55%,45%)", 520, 1605, "megaman-x");
  });
  await page.waitForTimeout(200);
  const target = await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        pickAtWorld(wx: number, wy: number): { kind?: string; participantId?: string } | null;
        clientPointForWorld(wx: number, wy: number): { x: number; y: number };
      };
    };
    const hits: Array<{ x: number; y: number }> = [];
    for (let y = 1540; y <= 1610; y += 1) {
      for (let x = 488; x <= 552; x += 1) {
        const pick = h.scene.pickAtWorld(x, y);
        if (pick?.kind === "character" && pick.participantId === "mob-mate") hits.push({ x, y });
      }
    }
    if (!hits.length) return null;
    const cx = hits.reduce((sum, hit) => sum + hit.x, 0) / hits.length;
    const cy = hits.reduce((sum, hit) => sum + hit.y, 0) / hits.length;
    const interior = hits
      .map((hit) => ({ hit, d: (hit.x - cx) ** 2 + (hit.y - cy) ** 2 }))
      .sort((a, b) => a.d - b.d)
      .map((entry) => entry.hit);
    for (const hit of interior) {
      const point = h.scene.clientPointForWorld(hit.x, hit.y);
      if (document.elementFromPoint(point.x, point.y)?.tagName === "CANVAS") return point;
    }
    return null;
  });
  expect(target, "expected an uncovered remote avatar sprite on the canvas").not.toBeNull();
  await page.touchscreen.tap(target!.x, target!.y);
  await expect(page.locator("#avMenu")).toBeVisible();
  await expect(page.locator("#avMenuName")).toHaveText("Maya");
  const menu = await page.locator("#avMenu").boundingBox();
  expect(menu).not.toBeNull();
  expect(menu!.x).toBeGreaterThanOrEqual(0);
  expect(menu!.y).toBeGreaterThanOrEqual(0);
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(360 + 0.5);
  expect(menu!.y + menu!.height).toBeLessThanOrEqual(640 + 0.5);
  await page.keyboard.press("Escape");
  await expect(page.locator("#avMenu")).toBeHidden();
  await context.close();
});

test("mobile: virtual D-pad is opt-in on coarse pointers, drives walk then auto-run, and auto-hides", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect.poll(() => page.evaluate(() => !!window["__voffice"])).toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const h = window["__voffice"] as { state: { meId: string | null } };
          return h.state.meId ?? "";
        })
      )
      .not.toBe("");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);

    const toggle = page.locator("#virtualDpadToggle");
    const pad = page.locator("#virtualDpad");
    await expect(toggle).toBeVisible();
    await expect(pad).toHaveCount(0);

    await toggle.click();
    await expect(pad).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => localStorage.getItem("voffice.virtual-dpad.v1"))).toBe("1");
    expect(
      await page.evaluate(
        () => getComputedStyle(document.getElementById("virtualDpad")!).touchAction
      )
    ).toBe("none");
    const padBox = await pad.boundingBox();
    expect(padBox!.width).toBeGreaterThanOrEqual(96);

    const state = () =>
      page.evaluate(() => {
        const h = window["__voffice"] as {
          state: { meX: number; meY: number; meRun: boolean };
        };
        return { x: h.state.meX, y: h.state.meY, run: h.state.meRun };
      });
    const start = await state();
    const centerX = padBox!.x + padBox!.width / 2;
    const centerY = padBox!.y + padBox!.height / 2;
    const travel = padBox!.width / 2 - 20;
    await page.evaluate(
      ({ cx, cy, travel }) => {
        const el = document.getElementById("virtualDpad")!;
        const fire = (type: string, dx: number, dy: number, buttons: number) =>
          el.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 7,
              button: 0,
              buttons,
              pointerType: "touch",
              clientX: cx + dx,
              clientY: cy + dy,
              bubbles: true,
              cancelable: true,
            })
          );
        fire("pointerdown", travel * 0.5, 0, 1);
      },
      { cx: centerX, cy: centerY, travel }
    );
    await expect
      .poll(async () => (await state()).x, { timeout: 3000 })
      .toBeGreaterThan(start.x + 4);
    expect(await pad.evaluate((el) => el.classList.contains("is-dragging"))).toBe(true);

    // Push into the >80% outer ring: auto-run engages without a Shift key.
    await page.evaluate(
      ({ cx, cy, travel }) => {
        const el = document.getElementById("virtualDpad")!;
        el.dispatchEvent(
          new PointerEvent("pointermove", {
            pointerId: 7,
            buttons: 1,
            pointerType: "touch",
            clientX: cx + travel * 0.95,
            clientY: cy,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      { cx: centerX, cy: centerY, travel }
    );
    await expect.poll(async () => (await state()).run, { timeout: 2000 }).toBe(true);
    await expect(pad).toHaveClass(/is-running/);

    await page.evaluate(() => {
      const el = document.getElementById("virtualDpad")!;
      el.dispatchEvent(
        new PointerEvent("pointerup", {
          pointerId: 7,
          pointerType: "touch",
          clientX: 0,
          clientY: 0,
          bubbles: true,
          cancelable: true,
        })
      );
    });
    await expect(pad).not.toHaveClass(/is-dragging/);
    await expect.poll(async () => (await state()).run, { timeout: 1500 }).toBe(false);
    const afterRelease = await state();
    await page.waitForTimeout(250);
    const settled = await state();
    expect(Math.abs(settled.x - afterRelease.x)).toBeLessThan(2);

    // Auto-hide under a modal drawer (account dialog) and reset movement.
    await page.click("#accountBtn");
    await expect(page.locator("#accountModal")).toBeVisible();
    await expect(pad).toHaveClass(/is-hidden/, { timeout: 1500 });
    await expect(toggle).toHaveClass(/is-hidden/);
    await page.keyboard.press("Escape");
    await expect(page.locator("#accountModal")).toBeHidden();
    await expect(pad).toBeVisible({ timeout: 1500 });
    await expect(toggle).toBeVisible();

    // Opt out again: hidden preference persists off.
    await toggle.click();
    await expect(pad).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("voffice.virtual-dpad.v1"))).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("mobile: mic and screen share permission paths run from phone taps", async ({ browser }) => {
  const { context, page } = await mobilePage(browser, 390, 844);
  try {
    const response = await page.request.get(server.baseUrl);
    expect(response.headers()["permissions-policy"]).toBe(
      "camera=(), microphone=(self), display-capture=(self)"
    );
    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("micBtn")?.getAttribute("aria-disabled"))
      )
      .toBe("false");

    await page.locator("#micBtn").tap();
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    await page.locator("#micBtn").tap();
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-pressed", "false");

    // Idle sharing starts on one tap; the confirmation popover is reserved
    // for takeover requests and when Mini mode is open.
    await page.locator("#shareBtn").tap();
    await expect(page.locator("#shareStartPopover")).toHaveCount(0);
    await expect(page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "true", {
      timeout: 20_000,
    });
    await expect(page.locator("#sharePreview")).toBeVisible();
    await expect(page.locator("#sharePreviewCollapsedBar")).toBeVisible();
    await page.locator("#shareStopCollapsed").tap();
    await expect(page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false", {
      timeout: 10_000,
    });
  } finally {
    await context.close();
  }
});

test("mobile: unsupported display capture explains browser support while mic works", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await context.addInitScript(() => {
    if (navigator.mediaDevices) {
      Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
        value: undefined,
        configurable: true,
      });
    }
  });
  const page = await context.newPage();
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(() =>
        page.evaluate(() => document.getElementById("micBtn")?.getAttribute("aria-disabled"))
      )
      .toBe("false");

    await page.locator("#shareBtn").tap();
    await expect(page.locator("#shareStartPopover")).toHaveCount(0);
    await expect(page.locator("#toasts")).toContainText(
      "Screen sharing isn't available in this browser"
    );
    await expect(page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");

    await page.locator("#micBtn").tap();
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
  } finally {
    await context.close();
  }
});
