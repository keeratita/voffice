// Reconnect/offline status and media recovery.
// Drops the live WebSocket from the page: the HUD must show the reconnecting
// chip with attempt count, pause/disable the chat composer, and restore the
// previously live mic when `welcome` lands while the fresh scope still allows
// it, dropping a stale share with a notice. A browser offline/online blip must
// park the retry as offline and recover to live when the network returns.

import { type Browser, expect, type Page, test } from "@playwright/test";
import { loginViaUi, signupViaApi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function enterOffice(
  browser: Browser,
  username: string,
  password: string
): Promise<{ page: Page; context: Awaited<ReturnType<Browser["newContext"]>> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, context };
}

type VofficeHandle = {
  conn: { status: { phase: string; attempt: number }; ws?: WebSocket; isLive(): boolean };
  state: {
    meId: string | null;
    micLive: boolean;
    shareLive: boolean;
    scopeOf: Map<string, Set<string>>;
    participants: Map<string, { id: string; name: string; mic: boolean }>;
  };
  media: { setShare(on: boolean): Promise<boolean> };
};

test("socket drop/offline surfaces status, pauses chat and restores live mic/share intent", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `recona${suffix}`;
  const userB = `reconb${suffix}`;
  const password = "Reconnect-pass-12";
  const nameA = "Reconnect A";
  const nameB = "Reconnect B";
  expect((await signupViaApi(server.baseUrl, userA, password, nameA)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, nameB)).status).toBe(200);

  test.setTimeout(120_010);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    const phaseOf = (page: Page) =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
        return h.conn.status.phase;
      });
    const handle = (page: Page) =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
        return {
          phase: h.conn.status.phase,
          attempt: h.conn.status.attempt,
          micLive: h.state.micLive,
          shareLive: h.state.shareLive,
          cs: document.getElementById("connectionStatus")?.className ?? "",
          csText: document.getElementById("connectionStatus")?.textContent?.trim() ?? "",
          inputDisabled: (document.getElementById("chatInput") as HTMLInputElement | null)
            ?.disabled,
          sendDisabled: (document.getElementById("sendBtn") as HTMLButtonElement | null)?.disabled,
          pausedText: document.getElementById("chatPaused")?.textContent?.trim() ?? "",
          pausedHidden:
            document.getElementById("chatPaused")?.classList.contains("is-hidden") ?? true,
        };
      });

    // Both sessions must reach live (only a server welcome counts) before we
    // exercise the drop.
    await expect.poll(() => phaseOf(a.page), { timeout: 15000 }).toBe("live");
    await expect.poll(() => phaseOf(b.page), { timeout: 15000 }).toBe("live");
    await expect(a.page.locator("#connectionStatus")).toHaveAttribute("data-phase", "live");
    await expect(a.page.locator("#connectionStatus")).toHaveClass(/is-hidden/);

    // Shared-spawn West Lounge scope unlocks voice; wait for our scope
    // membership so the reconnect's fresh scope still allows the mic.
    await expect
      .poll(
        () =>
          a.page.evaluate(() => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
            return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
          }),
        { timeout: 15000 }
      )
      .toBeGreaterThanOrEqual(1);
    await expect(a.page.locator("#micBtn")).toBeEnabled();
    await a.page.click("#micBtn");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
          return h.state.micLive;
        })
      )
      .toBe(true);

    // Open the chat ledger and confirm the live composer is usable.
    await a.page.click("#chatBubble");
    await expect(a.page.locator("#chatLedger")).toBeVisible();
    await expect(a.page.locator("#chatInput")).toBeEnabled();
    await expect(a.page.locator("#sendBtn")).toBeEnabled();
    await expect(a.page.locator("#chatPaused")).toBeHidden();

    // Start a local screen share (fake desktop capture is enabled in the
    // Playwright launch args) so reconnect has a stale share to drop.
    const started = await a.page.evaluate(async () => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
      return await h.media.setShare(true);
    });
    expect(started).toBe(true);
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
          return h.state.shareLive;
        })
      )
      .toBe(true);

    // -- socket drop -------------------------------------------------------
    const dropped = await a.page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
      const ws = h.conn.ws;
      if (!ws) return false;
      ws.close(); // Connection.closed stays false → treated as an unexpected drop
      return true;
    });
    expect(dropped).toBe(true);

    await expect(a.page.locator("#connectionStatus")).toHaveAttribute("data-phase", "reconnecting");
    await expect(a.page.locator("#connectionStatus")).toContainText(/Reconnecting \(\d+\)/);
    await expect(a.page.locator("#connectionStatus")).toBeVisible();
    await expect(a.page.locator("#chatInput")).toBeDisabled();
    await expect(a.page.locator("#sendBtn")).toBeDisabled();
    await expect(a.page.locator("#chatPaused")).toBeVisible();
    await expect(a.page.locator("#chatPaused")).toContainText(/Reconnecting \(\d+\) — chat paused/);
    const down = await handle(a.page);
    expect(down.inputDisabled).toBe(true);
    expect(down.sendDisabled).toBe(true);
    expect(down.pausedHidden).toBe(false);

    // -- recovered live ----------------------------------------------------
    await expect.poll(() => phaseOf(a.page), { timeout: 20000 }).toBe("live");
    await expect(a.page.locator("#connectionStatus")).toHaveAttribute("data-phase", "live");
    await expect(a.page.locator("#connectionStatus")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#chatInput")).toBeEnabled();
    await expect(a.page.locator("#sendBtn")).toBeEnabled();
    await expect(a.page.locator("#chatPaused")).toBeHidden();

    // Live mic intent survives the drop and replays on welcome; the stale
    // share is dropped with a notice and server sync.
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true", {
      timeout: 15000,
    });
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
          return h.state.micLive;
        })
      )
      .toBe(true);
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#toasts")).toContainText("Screen share ended — reconnected");
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
          return h.state.shareLive;
        })
      )
      .toBe(false);

    // The restored live mic reaches the server's presence and peers see it.
    await expect
      .poll(
        () =>
          b.page.evaluate((peerName) => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
            return (
              [...h.state.participants.values()].find((p) => p.name === peerName)?.mic ?? false
            );
          }, nameA),
        { timeout: 20000 }
      )
      .toBe(true);

    // Chat sending works again once live.
    await a.page.fill("#chatInput", "back online");
    await a.page.press("#chatInput", "Enter");
    await expect(a.page.locator("#feed")).toContainText("back online");
    await expect(a.page.locator("#chatInput")).toHaveValue("");

    // -- browser offline / online blip -------------------------------------
    await a.context.setOffline(true);
    await expect(a.page.locator("#connectionStatus")).toHaveAttribute("data-phase", "offline", {
      timeout: 5000,
    });
    await expect(a.page.locator("#connectionStatus")).toContainText("Offline");
    await expect(a.page.locator("#chatInput")).toBeDisabled();
    await expect(a.page.locator("#chatPaused")).toContainText(/Offline — chat paused/);
    const offline = await handle(a.page);
    expect(offline.phase).toBe("offline");

    await a.context.setOffline(false);
    await expect.poll(() => phaseOf(a.page), { timeout: 20000 }).toBe("live");
    await expect(a.page.locator("#connectionStatus")).toHaveAttribute("data-phase", "live");
    await expect(a.page.locator("#chatInput")).toBeEnabled();
    await expect(a.page.locator("#chatPaused")).toBeHidden();
    // Voice intent still recovers after the offline reconnect.
    await expect
      .poll(
        () =>
          a.page.evaluate(() => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
            return h.state.micLive;
          }),
        { timeout: 15000 }
      )
      .toBe(true);
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    expect(nameB).toBeTruthy();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
