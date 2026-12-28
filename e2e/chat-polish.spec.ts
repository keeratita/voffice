// Browser gate: reactions, safe linkification, edit/delete, retained
// search, and image attachment upload/serving across two live clients, plus
// reload persistence from SQLite (text/edited marker, reactions, image, search).

import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  loginViaUi,
  signupViaApi,
  startTestServer,
  type TestServer,
  waitForVoffice,
} from "./server.ts";

let server: TestServer;

// 1×1 transparent PNG (valid signature + IHDR; browser decodes and server sniffs).
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function openOffice(
  browser: Browser,
  username: string,
  password: string
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, errors, close: () => context.close() };
}

async function openDmWith(page: Page, username: string): Promise<void> {
  await page.click("#chatBubble");
  await expect(page.locator("#chatLedger")).toBeVisible();
  // The header tool icons are stroke-only SVGs; they must inherit currentColor
  // (not the default `stroke: none`) or the search/sound/notify glyphs vanish.
  const headerIcons = await page.evaluate(() =>
    [...document.querySelectorAll<SVGElement>("#chatLedger .ledger-tools button svg")].map(
      (svg) => {
        const rect = svg.getBoundingClientRect();
        return {
          parent: svg.closest("button")?.id ?? "",
          stroke: getComputedStyle(svg).stroke,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      }
    )
  );
  expect(headerIcons).toHaveLength(4);
  expect(headerIcons.every((icon) => icon.parent && icon.width >= 14 && icon.height >= 14)).toBe(
    true
  );
  expect(headerIcons.every((icon) => icon.stroke !== "none" && icon.stroke !== "")).toBe(true);
  await page.click("#ltab-whisper");
  const existing = page.locator(`.dm-thread-row[data-thread*="${username}"]`);
  if ((await existing.count()) > 0) {
    await existing.first().click();
    return;
  }
  await page.click("#newDmBtn");
  await expect(page.locator("#whisperPicker")).toBeVisible();
  await page.locator(`.peer-row[data-username="${username}"]`).click();
}

test("chat polish: reactions, links, edit/delete, search, image upload and reload persistence", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const aliceUser = `palice${suffix}`;
  const bobUser = `pbob${suffix}`;
  const aliceName = "Polish Alice";
  const bobName = "Polish Bob";
  const password = "Polish-pass-12";
  for (const [username, name] of [
    [aliceUser, aliceName],
    [bobUser, bobName],
  ] as const) {
    expect((await signupViaApi(server.baseUrl, username, password, name)).status).toBe(200);
  }

  test.setTimeout(120_000);
  const alice = await openOffice(browser, aliceUser, password);
  const bob = await openOffice(browser, bobUser, password);
  try {
    await openDmWith(alice.page, bobUser);
    await openDmWith(bob.page, aliceUser);

    // Linkified message arrives at Bob; reply reaction broadcasts back.
    await alice.page.fill("#chatInput", "read https://example.com/a?x=1 now");
    await alice.page.press("#chatInput", "Enter");
    const aliceFirst = alice.page.locator("#feed .note.me", { hasText: "example.com" }).last();
    await expect(aliceFirst).toBeVisible();
    const aliceLink = aliceFirst.locator(".note-link");
    await expect(aliceLink).toHaveAttribute("href", "https://example.com/a?x=1");
    await expect(aliceLink).toHaveAttribute("target", "_blank");
    await expect(aliceLink).toHaveAttribute("rel", /noopener/);

    const bobFirst = bob.page.locator("#feed .note", { hasText: "example.com" }).last();
    await expect(bobFirst).toBeVisible();
    await expect(bobFirst.locator(".note-link")).toHaveAttribute(
      "href",
      "https://example.com/a?x=1"
    );
    await expect(bobFirst.locator(".who")).toHaveText(aliceName);
    const messageId = await bobFirst.getAttribute("data-message-id");
    expect(messageId && messageId.length <= 64).toBe(true);

    // Bob opens the reaction picker and reacts 👍; both clients converge.
    await bobFirst.locator(".reaction-add").click();
    const picker = bobFirst.locator(".reaction-picker");
    await expect(picker).toBeVisible();
    await expect(picker.locator(".reaction-choice")).toHaveCount(5);
    await picker.locator(".reaction-choice", { hasText: "👍" }).click();
    await expect(picker).toHaveCount(0);
    const bobPill = bobFirst.locator(".reaction-pill", { hasText: "👍" });
    await expect(bobPill).toBeVisible();
    await expect(bobPill).toHaveClass(/mine/);
    await expect(bobPill).toContainText("1");
    const alicePill = aliceFirst.locator(".reaction-pill", { hasText: "👍" });
    await expect(alicePill).toBeVisible();
    await expect(alicePill).toContainText("1");
    await expect(alicePill).not.toHaveClass(/mine/);

    // Alice edits her note inline; Bob sees the edited text + edited tag.
    await aliceFirst.hover();
    await aliceFirst.locator(".note-edit-btn").click();
    const editInput = alice.page.locator("#noteEditInput");
    await expect(editInput).toBeVisible();
    await expect(editInput).toBeFocused();
    await editInput.fill("read https://example.com/a?x=1 revised");
    await alice.page.locator(".note-edit-save").click();
    await expect(alice.page.locator("#noteEditInput")).toHaveCount(0);
    await expect(aliceFirst).toContainText("revised");
    await expect(aliceFirst.locator(".note-edited")).toHaveText("edited");
    await expect(bobFirst).toContainText("revised");
    await expect(bobFirst.locator(".note-edited")).toHaveText("edited");
    await expect(bobFirst.locator(".note-link")).toHaveAttribute(
      "href",
      "https://example.com/a?x=1"
    );

    // Alice attaches a real raster PNG and sends it with a caption.
    const uploadDone = alice.page.waitForResponse(
      (res) => res.url().endsWith("/attachments") && res.request().method() === "POST"
    );
    await alice.page.locator("#chatImageInput").setInputFiles({
      name: "pixel.png",
      mimeType: "image/png",
      buffer: Buffer.from(ONE_PIXEL_PNG, "base64"),
    });
    const uploadResp = await uploadDone;
    expect(uploadResp.status()).toBe(200);
    const uploaded: Record<string, unknown> = await uploadResp.json();
    const uploadedId = String(uploaded["id"]);
    expect(uploadedId.length).toBeGreaterThan(10);
    expect(uploaded["mime"]).toBe("image/png");
    const chip = alice.page.locator("#chatAttachment");
    await expect(chip).toBeVisible();
    await expect(chip.locator(".composer-attachment-thumb")).toHaveAttribute(
      "src",
      `/attachments/${uploadedId}`
    );
    await alice.page.fill("#chatInput", "pixel pic");
    await alice.page.press("#chatInput", "Enter");
    await expect(alice.page.locator("#chatAttachment")).toHaveCount(0);

    const aliceImgNote = alice.page.locator("#feed .note.me", { hasText: "pixel pic" }).last();
    await expect(aliceImgNote).toBeVisible();
    const aliceImg = aliceImgNote.locator(".note-image");
    await expect(aliceImg).toHaveAttribute("src", `/attachments/${uploadedId}`);
    await expect(aliceImg).toHaveAttribute("width", "1");
    await expect(aliceImg).toHaveAttribute("height", "1");
    await expect(aliceImgNote.locator(".note-image-link")).toHaveAttribute(
      "href",
      `/attachments/${uploadedId}`
    );

    const bobImgNote = bob.page.locator("#feed .note", { hasText: "pixel pic" }).last();
    await expect(bobImgNote).toBeVisible();
    const bobImg = bobImgNote.locator(".note-image");
    await expect(bobImg).toHaveAttribute("src", `/attachments/${uploadedId}`);
    // Image bytes actually load in the recipient browser through auth cookies.
    await bob.page.waitForFunction((id: string) => {
      const img = document.querySelector(
        `#feed .note .note-image[src="/attachments/${id}"]`
      ) as HTMLImageElement | null;
      return !!img && img.complete && img.naturalWidth > 0;
    }, uploadedId);

    // Search retained Everyone history (edit + reaction metadata included).
    await alice.page.click("#chatSearchToggle");
    const searchInput = alice.page.locator("#chatSearchInput");
    await expect(searchInput).toBeFocused();
    await searchInput.fill("revised");
    await searchInput.press("Enter");
    const hit = alice.page.locator("#feed .note.search-hit");
    await expect(hit).toHaveCount(1);
    await expect(hit).toContainText("revised");
    await expect(hit.locator(".note-edited")).toHaveText("edited");
    await expect(hit.locator(".reaction-pill", { hasText: "👍" })).toContainText("1");
    await expect(alice.page.locator("#chatSearchStatus")).toContainText("match");
    // Search an attachment caption and keep the image rendered on the hit.
    await searchInput.fill("pixel pic");
    await searchInput.press("Enter");
    await expect(hit).toHaveCount(1);
    await expect(hit.locator(".note-image")).toHaveAttribute("src", `/attachments/${uploadedId}`);
    await alice.page.click("#chatSearchClose");
    await expect(alice.page.locator("#chatSearchBar")).toHaveCount(0);
    await expect(alice.page.locator("#feed .note", { hasText: "revised" })).toBeVisible();

    // Delete another own note; both clients drop it and history purges it.
    await alice.page.fill("#chatInput", "delete me");
    await alice.page.press("#chatInput", "Enter");
    const toDelete = alice.page.locator("#feed .note.me", { hasText: "delete me" }).last();
    await expect(toDelete).toBeVisible();
    await expect(bob.page.locator("#feed .note", { hasText: "delete me" })).toBeVisible();
    await toDelete.hover();
    await toDelete.locator(".note-delete-btn").click();
    await expect(toDelete.locator(".note-delete-confirm")).toBeVisible();
    await expect(alice.page.locator("#feed .note", { hasText: "delete me" })).toHaveCount(1);
    await toDelete.locator(".note-delete-confirm-btn").click();
    await expect(alice.page.locator("#feed .note", { hasText: "delete me" })).toHaveCount(0);
    await expect(bob.page.locator("#feed .note", { hasText: "delete me" })).toHaveCount(0);

    // Reload Alice: SQLite history restores edited text, reaction, image, and
    // search still finds retained messages.
    await alice.page.reload({ waitUntil: "domcontentloaded" });
    await waitForVoffice(alice.page);
    await alice.page.waitForFunction(() => {
      const office = document.getElementById("office");
      return !!office && !office.classList.contains("is-hidden");
    });
    await openDmWith(alice.page, bobUser);
    const reloadedEdit = alice.page.locator("#feed .note", { hasText: "revised" }).first();
    await expect(reloadedEdit).toBeVisible({ timeout: 10_000 });
    await expect(reloadedEdit).toHaveClass(/me/);
    await expect(reloadedEdit.locator(".note-edited")).toHaveText("edited");
    await expect(reloadedEdit.locator(".reaction-pill", { hasText: "👍" })).toContainText("1");
    const reloadedImg = alice.page.locator("#feed .note", { hasText: "pixel pic" }).first();
    await expect(reloadedImg).toBeVisible();
    await expect(reloadedImg.locator(".note-image")).toHaveAttribute(
      "src",
      `/attachments/${uploadedId}`
    );
    await expect(alice.page.locator("#feed .note", { hasText: "delete me" })).toHaveCount(0);

    await alice.page.click("#chatSearchToggle");
    await alice.page.locator("#chatSearchInput").fill("revised");
    await alice.page.locator("#chatSearchInput").press("Enter");
    await expect(alice.page.locator("#feed .note.search-hit")).toHaveCount(1);

    expect(alice.errors).toEqual([]);
    expect(bob.errors).toEqual([]);
  } finally {
    await alice.close();
    await bob.close();
  }
});
