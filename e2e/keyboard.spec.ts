import { type Browser, type BrowserContext, expect, type Page, test } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function openOffice(
  browser: Browser
): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.waitForSelector("#meName");
  await page.waitForSelector("#world canvas");
  await page.waitForTimeout(250);
  return { context, page, errors };
}

test("keyboard-only: walk and Shift run move the character with real held keys", async ({
  browser,
}) => {
  const { context, page, errors } = await openOffice(browser);
  try {
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      };
      handle.scene.debugPlaceCharacter(440, 1605, "S");
    });
    await page.waitForTimeout(100);
    const before = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number };
      };
      return { x: h.state.meX, y: h.state.meY };
    });

    // WASD walk with a real held key.
    await page.keyboard.down("d");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
            scene: { characterState(): { moving: boolean; dir: string } };
          };
          return { x: h.state.meX, moving: h.scene.characterState().moving };
        })
      )
      .toMatchObject({ moving: true });
    // Keep the key held until enough real movement accumulated (frame-rate
    // independent), then release and assert the settled position.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return h.state.meX;
        })
      )
      .toBeGreaterThan(before.x + 12);
    await page.keyboard.up("d");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return h.state.meX;
        })
      )
      .toBeGreaterThan(before.x + 10);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { characterState(): { moving: boolean } };
          };
          return h.scene.characterState().moving;
        })
      )
      .toBe(false);

    // SHIFT + key runs (speed-only change, still a walk motion) and the
    // state flag reflects it while held.
    const beforeRun = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number };
      };
      return h.state.meX;
    });
    await page.keyboard.down("Shift");
    await page.keyboard.down("d");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meRun: boolean; meX: number };
          };
          return { run: h.state.meRun, x: h.state.meX };
        })
      )
      .toMatchObject({ run: true });
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return h.state.meX;
        })
      )
      .toBeGreaterThan(beforeRun + 10);
    await page.keyboard.up("d");
    await page.keyboard.up("Shift");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            state: { meX: number };
          };
          return h.state.meX;
        })
      )
      .toBeGreaterThan(beforeRun + 8);

    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("keyboard-only: walk-into-seat auto-sit and stand cues announce politely", async ({
  browser,
}) => {
  const { context, page, errors } = await openOffice(browser);
  try {
    // Walk to the west-lounge armchair using only real keyboard movement:
    // left along the lounge then up to the stand point (358,1522), release ->
    // proximity auto-sit with a polite live-region announcement.
    await page.waitForTimeout(100);
    await page.keyboard.down("ArrowLeft");
    await page.waitForFunction(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { characterState(): { x: number; y: number } };
      };
      const state = handle.scene.characterState();
      return state.x <= 360 && Math.abs(state.y - 1605) < 3;
    });
    await page.keyboard.up("ArrowLeft");
    await page.keyboard.down("ArrowUp");
    await page.waitForFunction(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { characterState(): { x: number; y: number } };
      };
      const state = handle.scene.characterState();
      return state.y <= 1524 && Math.abs(state.x - 358) < 4;
    });
    await page.keyboard.up("ArrowUp");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { characterState(): { seatedLabel: string | null } };
          };
          return handle.scene.characterState().seatedLabel;
        })
      )
      .toBe("the armchair");
    const cue = await page.evaluate(() => {
      const el = document.getElementById("characterCue") as HTMLElement;
      return {
        role: el.getAttribute("role"),
        live: el.getAttribute("aria-live"),
        atomic: el.getAttribute("aria-atomic"),
        text: el.textContent?.trim(),
        shown: el.classList.contains("show"),
      };
    });
    expect(cue).toMatchObject({
      role: "status",
      live: "polite",
      atomic: "true",
      text: "Sitting on the armchair",
      shown: true,
    });
    // Standing up via movement keys also announces politely.
    await page.keyboard.down("ArrowLeft");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { characterState(): { seatedLabel: string | null } };
          };
          return handle.scene.characterState().seatedLabel;
        })
      )
      .toBeNull();
    await page.keyboard.up("ArrowLeft");
    await expect
      .poll(async () => page.locator("#characterCue").textContent())
      .toContain("Standing up");
    expect(errors).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("keyboard-only: avatar proxy roving menu Poke/Whisper, Esc close and focus restoration", async ({
  browser,
}) => {
  const { context, page, errors } = await openOffice(browser);
  try {
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { participants: Map<string, unknown> };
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
        conn: { sendPoke(id: string): void; sendWhisper(id: string, text: string): void };
      };
      handle.state.participants.set("mob-mate", {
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
      handle.scene.addAvatar("mob-mate", "Maya", "hsl(200,55%,45%)", 520, 1605, "megaman-x");
      const w = window as unknown as Record<string, unknown>;
      w["__poke"] = null;
      w["__whisper"] = null;
      handle.conn.sendPoke = (id: string) => {
        w["__poke"] = id;
      };
      handle.conn.sendWhisper = (id: string, text: string) => {
        w["__whisper"] = { id, text };
      };
    });
    await page.waitForTimeout(150);
    const proxy = page.locator('.avatar-tag[role="button"]').first();
    await expect(proxy).toHaveCount(1);
    await expect(proxy).toHaveAttribute("aria-label", "Maya — open avatar menu");
    expect(await proxy.getAttribute("tabindex")).toBe("0");
    await proxy.focus();
    await expect(proxy).toBeFocused();

    // Enter opens the menu, focuses Poke; Enter Poke routes then restores focus.
    await page.keyboard.press("Enter");
    await expect(page.locator("#avMenu")).toBeVisible();
    await expect(page.locator("#avMenu")).toHaveAttribute("role", "dialog");
    await expect(page.locator("#avMenu")).toHaveAttribute("aria-label", "Avatar actions");
    await expect(page.locator("#pokeBtn")).toBeFocused();
    await expect(page.locator("#avMenuName")).toHaveText("Maya");
    expect(
      await page.evaluate(() => !!document.querySelector("app-root app-avatar-menu #avMenu"))
    ).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator("#avMenu")).toBeHidden();
    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>)["__poke"])
    ).toBe("mob-mate");
    await expect(proxy).toBeFocused();

    // Space opens again; Tab moves within menu to Whisper; Enter hands off to
    // the whisper ledger/composer.
    await page.keyboard.press(" ");
    await expect(page.locator("#avMenu")).toBeVisible();
    await expect(page.locator("#pokeBtn")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.locator("#whisperBtn")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#avMenu")).toBeHidden();
    await expect(page.locator("#chatLedger")).toBeVisible();
    await expect(page.locator("#ltab-whisper")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#whisperToName")).toHaveText("Maya");
    await expect(page.locator("#chatInput")).toBeFocused();
    await page.keyboard.type("psst via keyboard");
    await page.keyboard.press("Enter");
    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>)["__whisper"])
    ).toEqual({ id: "mob-mate", text: "psst via keyboard" });
    await expect(page.locator("#feed")).toContainText("psst via keyboard");

    // Close ledger via keyboard, reopen menu via proxy, Escape restores focus.
    await page.locator("#ledgerClose").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#chatLedger")).toBeHidden();
    await proxy.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#avMenu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("#avMenu")).toBeHidden();
    await expect(proxy).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("keyboard-only: self-card tooltip focus, names toggle, account/customizer Esc focus restore", async ({
  browser,
}) => {
  const { context, page, errors } = await openOffice(browser);
  try {
    // The spawn is inside the wall-less West Lounge region, where media is
    // unlocked; move to open floor first so the locked-state tooltip can be
    // exercised.
    await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: {
          meId: string | null;
          participants: Map<string, { scopeRegion: string | null }>;
        };
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
        hud: { regionSign(): void };
      };
      h.scene.debugPlaceCharacter(1340, 1290, "S");
      // Debug placement skips the server echo that would clear scopeRegion;
      // mirror what a real walk onto the open floor does.
      const me = h.state.meId ? h.state.participants.get(h.state.meId) : null;
      if (me) me.scopeRegion = null;
      h.hud.regionSign();
    });
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          region: document.getElementById("regionName")?.textContent?.trim(),
          shareLocked: document.getElementById("shareBtn")?.getAttribute("aria-disabled"),
        }))
      )
      .toEqual({ region: "Open floor", shareLocked: "true" });

    // Keyboard-focus tooltip + focus ring + locked aria-disabled reason.
    await page.locator("#micBtn").focus();
    await page.keyboard.press("Tab");
    await expect(page.locator("#shareBtn")).toBeFocused();
    await page.waitForTimeout(180);
    const tooltip = await page.evaluate(() => {
      const btn = document.getElementById("shareBtn") as HTMLElement;
      const pseudo = getComputedStyle(btn, "::before");
      const cs = getComputedStyle(btn);
      return {
        focusVisible: btn.matches(":focus-visible"),
        content: pseudo.content,
        visibility: pseudo.visibility,
        opacity: Number(pseudo.opacity),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        disabled: btn.getAttribute("aria-disabled"),
        tooltipAttr: btn.dataset["tooltip"],
      };
    });
    expect(tooltip.focusVisible).toBe(true);
    expect(tooltip.visibility).toBe("visible");
    expect(tooltip.opacity).toBeGreaterThanOrEqual(0.95);
    expect(tooltip.content.toLowerCase()).toContain("locked");
    expect(tooltip.tooltipAttr.toLowerCase()).toContain("locked");
    expect(tooltip.disabled).toBe("true");
    expect(tooltip.outlineStyle).toBe("solid");
    expect(tooltip.outlineWidth).toBe("2px");

    // Names toggle is Angular-owned ARIA (no legacy innerHTML/attribute writes).
    await page.locator("#namesBtn").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-label", "Hide object names");
    await expect(page.locator("#namesBtn")).toHaveAttribute("title", "Object names: on");
    expect(
      await page.evaluate(() =>
        (
          (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { objectNamesEnabled(): boolean };
          }
        ).scene.objectNamesEnabled()
      )
    ).toBe(true);
    await page.keyboard.press("Enter");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(page.locator("#namesBtn")).toHaveAttribute("aria-label", "Show object names");

    // Account opens by keyboard, traps Tab, Escape restores accountBtn focus.
    await page.locator("#accountBtn").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#accountModal")).toBeVisible();
    await expect(page.locator("#closeAccount")).toBeFocused();
    let escaped = false;
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => !!document.activeElement?.closest("#accountModal"));
      if (!inside) escaped = true;
    }
    expect(escaped).toBe(false);
    await page.keyboard.press("Escape");
    await expect(page.locator("#accountModal")).toBeHidden();
    await expect(page.locator("#accountBtn")).toBeFocused();

    // Customizer opens by keyboard, Escape closes and restores its trigger.
    await page.locator("#customizerBtn").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#customizerModal")).toBeVisible();
    await expect(page.locator("#customizerBtn")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#closeCustomizer")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("#customizerModal")).toBeHidden();
    await expect(page.locator("#customizerBtn")).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("#customizerBtn")).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("keyboard-only: chat bubble Enter, composer typing guard, send and collapse", async ({
  browser,
}) => {
  const { context, page, errors } = await openOffice(browser);
  try {
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
        hud?: { regionSign(): void };
      };
      handle.scene.debugPlaceCharacter(1340, 1290, "S");
      handle.hud?.regionSign();
    });
    await expect(page.locator("#regionName")).toHaveText("Open floor");
    await page.waitForTimeout(60);
    const before = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number };
      };
      return { x: h.state.meX, y: h.state.meY };
    });
    await page.locator("#chatBubble").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#chatLedger")).toBeVisible();
    await expect(page.locator("#chatInput")).toBeFocused();
    // Held 'w' types into the composer and must not walk the character.
    await page.keyboard.down("w");
    await page.waitForTimeout(250);
    await page.keyboard.up("w");
    const during = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number };
      };
      return { x: h.state.meX, y: h.state.meY };
    });
    expect(during).toEqual(before);

    // Contextual rail has 2 slots on the open floor: Nearby (`Here`) → Messages.
    await expect(page.locator("#ltab-region")).toHaveCount(0);
    await expect(page.locator('.ltab[data-tab="everyone"]')).toHaveCount(0);
    await page.locator('.ltab[data-tab="nearby"]').focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("#ltab-whisper")).toBeFocused();
    await expect(page.locator("#ltab-whisper")).toHaveAttribute("aria-selected", "true");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("ltab-whisper");
    await page.keyboard.press("ArrowLeft");
    await expect(page.locator("#ltab-nearby")).toBeFocused();

    await page.locator('.ltab[data-tab="nearby"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('.ltab[data-tab="nearby"]')).toHaveAttribute("aria-selected", "true");
    await page.locator("#chatInput").focus();
    await page.keyboard.type("keyboard-only note");
    await page.keyboard.press("Enter");
    // Solo on open floor keeps Nearby draft disabled for send; feed still stays aria-live polite.
    const feedAnnouncements = await page.evaluate(() => {
      const feed = document.getElementById("feed") as HTMLElement;
      const toasts = document.getElementById("toasts") as HTMLElement;
      return {
        feedRole: feed.getAttribute("role"),
        feedLive: feed.getAttribute("aria-live"),
        feedNotes: feed.children.length,
        toastLive: toasts.getAttribute("aria-live"),
      };
    });
    expect(feedAnnouncements.feedRole).toBe("tabpanel");
    expect(feedAnnouncements.feedLive).toBe("polite");
    expect(feedAnnouncements.toastLive).toBe("assertive");

    await page.locator("#ledgerClose").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#chatLedger")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
