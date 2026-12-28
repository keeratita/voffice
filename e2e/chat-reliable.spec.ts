// Browser gate: optimistic notes reconcile to sent via chat-ack with
// stable ids + displayed timestamps; a server rate-limit rejection marks the
// optimistic note failed (no silent ghost), offers Retry/Discard, and a retry
// after the window reuses the same id and reconciles to sent without duplicates.

import { expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

test("chat ack reconciles pending→sent with metadata; rejected sends fail and retry/discard", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  test.setTimeout(120_000);
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await page.click("#chatBubble");
    await expect(page.locator("#chatLedger")).toBeVisible();
    await expect(page.locator("#chatInput")).toBeFocused();
    // Spawn is inside West Lounge: default active tab is Region (`Here`).
    await expect(page.locator("#ltab-region")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('.ltab[data-tab="everyone"]')).toHaveCount(0);

    // Burst 7 sends: the first 5 pass the 5/10s chat bucket (ack → sent); the
    // 6th and 7th are rejected with correlated errors (failed, not ghosts).
    for (let i = 0; i < 7; i++) {
      await page.fill("#chatInput", `burst ${i}`);
      await page.press("#chatInput", "Enter");
    }
    const notes = page.locator("#feed .note");
    await expect(notes).toHaveCount(7, { timeout: 10000 });
    await expect(page.locator('#feed .note[data-status="sent"]')).toHaveCount(5, {
      timeout: 10000,
    });
    await expect(page.locator('#feed .note[data-status="failed"]')).toHaveCount(2, {
      timeout: 10000,
    });
    const ids = await page
      .locator("#feed .note")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-message-id") ?? ""));
    expect(new Set(ids).size).toBe(7);
    expect(ids.every((id) => id.length > 0 && id.length <= 64)).toBe(true);

    const sentTimes = await page
      .locator('#feed .note[data-status="sent"] .note-time')
      .evaluateAll((rows) => rows.map((r) => r.textContent?.trim() ?? ""));
    expect(sentTimes).toHaveLength(5);
    for (const t of sentTimes) expect(t).toMatch(/^\d{2}:\d{2}$/);
    const datetimes = await page
      .locator('#feed .note[data-status="sent"] .note-time')
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("datetime") ?? ""));
    for (const dt of datetimes) expect(Number.isNaN(Date.parse(dt))).toBe(false);

    const failedNotes = page.locator('#feed .note[data-status="failed"]');
    const failed = failedNotes.first();
    await expect(failed.locator(".note-error")).toContainText("Slow down");
    await expect(failed.locator(".note-retry")).toBeVisible();
    await expect(failed.locator(".note-discard")).toBeVisible();
    const retryId = await failed.getAttribute("data-message-id");
    expect(retryId).toBeTruthy();

    // Roll back the other failed optimistic note (no ghost left behind).
    await failedNotes.nth(1).locator(".note-discard").click();
    await expect(notes).toHaveCount(6);
    await expect(page.locator('#feed .note[data-status="failed"]')).toHaveCount(1);

    // Let the 10s rate-limit window pass, then retry the remaining failure.
    await page.waitForTimeout(10_500);
    const retried = page.locator(`#feed .note[data-message-id="${retryId}"]`);
    await expect(retried).toHaveAttribute("data-status", "failed");
    await retried.locator(".note-retry").click();
    await expect.poll(() => retried.getAttribute("data-status"), { timeout: 10000 }).toBe("sent");
    await expect(retried).toHaveAttribute("data-message-id", retryId ?? "");
    await expect(retried.locator(".note-time")).toHaveText(/^\d{2}:\d{2}$/);
    await expect(retried.locator(".note-retry")).toHaveCount(0);
    await expect(retried.locator(".note-discard")).toHaveCount(0);
    await expect(retried.locator(".note-error")).toHaveCount(0);
    // No duplicate row: 5 initial + 1 retried, zero failed.
    await expect(notes).toHaveCount(6);
    await expect(page.locator('#feed .note[data-status="failed"]')).toHaveCount(0);
    await expect(page.locator('#feed .note[data-status="sent"]')).toHaveCount(6);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
