// Browser regression coverage for the HUD/chat/online polish:
//  - top-left instrument rail alignment and right-side chat rail positioning
//  - expandable online roster (self presence, region, You badge) + Escape
//  - channel-aware chat empty states and Escape collapse with focus restore

import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

test("HUD instrument rail, online roster and chat rail open/close with clear positions", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(() => page.evaluate(() => document.querySelectorAll("#onlineToggle").length))
      .toBe(1);
    // Welcome-driven signals (office visible + admin gear) flush zonelessly;
    // wait for the actual controls before measuring one-shot boxes.
    await expect(page.locator("#gearBtn")).toBeVisible();
    await expect(page.locator("#zoomIn")).toBeVisible();
    await expect(page.locator("#onlineToggle")).toBeVisible();
    await expect(page.locator("#selfCard")).toBeVisible();

    const shell = await page.evaluate(() => {
      const box = (selector: string): { x: number; y: number; w: number; h: number } | null => {
        const el = document.querySelector<HTMLElement>(selector);
        if (!el || !el.getClientRects().length) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      };
      return {
        gear: box("#gearBtn"),
        zoomIn: box("#zoomIn"),
        online: box("#onlineToggle"),
        region: box(".region-sign"),
        selfCard: box("#selfCard"),
        bubble: box("#chatBubble"),
      };
    });
    expect(shell.gear).not.toBeNull();
    expect(shell.zoomIn).not.toBeNull();
    expect(shell.online).not.toBeNull();
    expect(shell.selfCard).not.toBeNull();
    // Gear + horizontal zoom rail share one top-left instrument band.
    expect(Math.abs(shell.zoomIn!.y - shell.gear!.y)).toBeLessThanOrEqual(4);
    expect(shell.zoomIn!.x).toBeGreaterThan(shell.gear!.x + shell.gear!.w);
    // Online trigger hugs the top-right corner; self card stays compact, bottom-left.
    expect(shell.online!.x + shell.online!.w).toBeGreaterThan(1280 - 40);
    expect(shell.online!.y).toBeLessThan(40);
    expect(shell.selfCard!.x).toBeLessThan(40);
    expect(shell.selfCard!.w).toBeLessThan(360);
    expect(shell.selfCard!.y + shell.selfCard!.h).toBeGreaterThan(800 - 40);

    await page.click("#onlineToggle");
    await expect(page.locator("#onlineToggle")).toHaveAttribute("aria-expanded", "true");
    const roster = page.locator("#onlineRoster");
    await expect(roster).toBeVisible();
    await expect(roster).toContainText("In the office");
    await expect(roster).toContainText("West Lounge");
    await expect(roster.locator(".member-you")).toHaveText("You");
    await expect(page.locator("#onlineToggle")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#onlineToggle")).toHaveAttribute("aria-expanded", "false");
    await expect(roster).toBeHidden();

    await page.click("#chatBubble");
    const ledger = page.locator("#chatLedger");
    await expect(ledger).toBeVisible();
    await expect(page.locator("#chatInput")).toBeFocused();
    const ledgerBox = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("#chatLedger")!;
      const online = document.querySelector<HTMLElement>("#onlineToggle")!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, onlineBottom: online.bottom };
    });
    // The chat rail sits below the online crew pill on the same right edge.
    expect(ledgerBox.y).toBeGreaterThanOrEqual(ledgerBox.onlineBottom + 8);
    expect(Math.abs(ledgerBox.x + ledgerBox.w - (1280 - 24))).toBeLessThanOrEqual(1);
    // Spawn is inside West Lounge: Slot 1 is Region (Nearby is not offered
    // inside a room); on open floor it would swap to Nearby.
    await expect(page.locator("#ltab-nearby")).toHaveCount(0);
    await expect(page.locator("#ltab-region")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#feed .feed-empty")).toContainText("This region is quiet");
    await page.click("#ltab-whisper");
    await expect(page.locator("#dmInbox")).toBeVisible();

    // Escape from the composer collapses the ledger and restores bubble focus.
    await page.locator("#chatInput").focus();
    await page.keyboard.press("Escape");
    await expect(ledger).toBeHidden();
    await expect(page.locator("#chatBubble")).toBeVisible();
    await expect(page.locator("#chatBubble")).toBeFocused();

    // Object names gives immediate visible feedback on both toggle directions.
    await page.click("#namesBtn");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#characterCue")).toContainText("Object names on");
    await expect(page.locator("#characterCue")).toHaveClass(/show/);
    const namesBg = await page.evaluate(
      () => getComputedStyle(document.getElementById("namesBtn")!).backgroundColor
    );
    await page.click("#namesBtn");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#characterCue")).toContainText("Object names off");
    const offBg = await page.evaluate(
      () => getComputedStyle(document.getElementById("namesBtn")!).backgroundColor
    );
    expect(namesBg).not.toBe(offBg);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
