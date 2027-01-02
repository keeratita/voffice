import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  INVITE,
  loginViaUi,
  readMetrics,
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

async function sessionCookies(context: BrowserContext): Promise<string[]> {
  return (await context.cookies(server.baseUrl)).map((c) => c.name);
}
const HUD_SELECTORS = [
  ".region-sign",
  ".online-pill",
  ".gear",
  ".zoom-dial",
  "#selfCard",
  "#chatBubble",
  "#hint",
  "#toasts",
  ".ledger",
  ".presenter-stage",
  ".share-preview",
];

test("sign-in boots the office; account-modal sign-out clears UI, cookie and server WS", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const before = await readMetrics(server.baseUrl);
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  expect(await page.locator("#office").isVisible()).toBe(true);
  expect(
    await page.evaluate(
      () => (window as unknown as Record<string, unknown>)["__voffice"] !== undefined
    )
  ).toBe(true);
  expect(await sessionCookies(context)).toContain("vo_session");

  await page.click("#accountBtn");
  await expect(page.locator("#accountModal")).toBeVisible();
  await page.click("#accountSignout");
  await expect.poll(async () => page.locator("#lobby").isVisible()).toBe(true);
  await expect(page.locator("#accountModal")).toHaveClass(/is-hidden/);
  expect(await sessionCookies(context)).not.toContain("vo_session");
  // Server WS pump exits once the revoked session's participant is dropped.
  await expect
    .poll(async () => (await readMetrics(server.baseUrl))["ws_closes"] ?? 0, { timeout: 5000 })
    .toBeGreaterThan(before["ws_closes"] ?? 0);
  expect(errors).toEqual([]);
  await context.close();
});

test("belt-and-suspenders: server login accepts 128-char passphrases via API", async () => {
  const username = "longpass" + Math.floor(Math.random() * 90000);
  const longPass = "p".repeat(128);
  const signed = await signupViaApi(server.baseUrl, username, longPass, "Long Pass");
  expect(signed.status).toBe(200);
  const res = await fetch(`${server.baseUrl}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password: longPass }),
  });
  expect(res.status).toBe(200);
});

test("non-admin can sign out; rename fans out to avatar tag and preserves signup hue", async ({
  browser,
}) => {
  const username = "renamer" + Math.floor(Math.random() * 90000);
  const signed = await signupViaApi(server.baseUrl, username, "pw-123456", "Maya R.");
  expect(signed.status).toBe(200);
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, username, "pw-123456");
  const originalHue = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      state: { meHue: string };
    };
    return handle.state.meHue;
  });
  await page.click("#accountBtn");
  await page.fill("#accName", "Maya Renamed");
  await expect(page.locator("#accName")).toHaveValue("Maya Renamed");
  const [renameResponse] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith("/me/name") && response.request().method() === "POST"
    ),
    page.click("#saveAccName"),
  ]);
  expect(renameResponse.status()).toBe(200);
  expect(((await renameResponse.json()) as { name?: string }).name).toBe("Maya Renamed");
  await expect
    .poll(async () => page.locator("#meName").textContent(), { timeout: 5000 })
    .toBe("Maya Renamed");
  const after = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      state: { meName: string; meHue: string; meId: string };
      scene: { avatarTag: (id: string) => HTMLElement | null };
    };
    const tag = handle.scene.avatarTag(handle.state.meId);
    return {
      meName: handle.state.meName,
      meHue: handle.state.meHue,
      tagName: tag?.querySelector(".nm")?.textContent ?? null,
    };
  });
  expect(after.meName).toBe("Maya Renamed");
  expect(after.meHue).toBe(originalHue);
  expect(after.tagName).toBe("Maya Renamed");

  await page.click("#accountBtn");
  await page.click("#accountSignout");
  await expect.poll(async () => page.locator("#lobby").isVisible()).toBe(true);
  await expect(page.locator("#loginUser")).toBeFocused();
  await context.close();
});

test("cabinet keeps the People tab when bans arrive; Invites copy stays disabled without a server-minted code", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.click("#gearBtn");
  await expect(page.locator("#adminModal")).toBeVisible();
  await expect(page.locator("#cabinetBody")).toContainText("no one else is here right now");
  await page.click("#ctabBanned");
  // Immediately switch back to People while the bans response is in flight;
  // the pushed frame must not overwrite the active People tab.
  await page.click("#ctabPeople");
  await page.waitForTimeout(250);
  await expect(page.locator("#cabinetBody")).toContainText("no one else is here right now");
  await expect(page.locator("#cabinetBody")).not.toContainText("nobody is in the drawer yet");
  await expect(page.locator("#ctabPeople")).toHaveAttribute("aria-pressed", "true");

  await page.click("#ctabInvites");
  await expect(page.locator("#cabinetBody .crow .ic")).toHaveText("mint an invite or guest pass");
  await expect(page.locator("#copyInvite")).toBeDisabled();
  await expect(page.locator("#copyInviteAlt")).toBeDisabled();
  await expect(page.locator("#inviteList")).toContainText("environment invite");
  await expect(page.locator("#mintInvite")).toBeEnabled();
  await context.close();
});

test("Angular cabinet mints server invitations, shows usage history and revokes", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.click("#gearBtn");
  await expect(page.locator("#adminModal")).toBeVisible();
  await page.click("#ctabInvites");

  await expect(page.locator("#inviteMintForm")).toBeVisible();
  await expect(page.locator("#inviteDays")).toHaveValue("7");
  await expect(page.locator("#inviteUses")).toHaveValue("1");
  await expect(page.locator("#inviteList")).toContainText("environment invite");

  await page.fill("#inviteDays", "31");
  await page.click("#mintInvite");
  await expect(page.locator("#inviteDaysErr")).toContainText("1–30 days");
  await expect(page.locator("#inviteDays")).toHaveAttribute("aria-invalid", "true");

  await page.fill("#inviteLabel", "e2e tea team");
  await page.fill("#inviteDays", "2");
  await page.fill("#inviteUses", "2");
  await page.click("#mintInvite");
  await expect(page.locator("#cabinetBody .crow .ic")).not.toHaveText(
    "mint an invite or guest pass"
  );
  const token = await page
    .locator("#cabinetBody .crow .ic")
    .evaluate((el) => el.textContent?.trim() ?? "");
  expect(token.length).toBeGreaterThan(10);
  await expect(page.locator("#copyInvite")).toBeEnabled();
  await expect(page.locator("#inviteList")).toContainText("e2e tea team");
  await expect(page.locator("#inviteList")).toContainText("0/2 used");

  const minted = page.locator("#inviteList .invite-item", { hasText: "e2e tea team" });
  const username = "mintguest" + Math.floor(Math.random() * 90000);
  const signup = await fetch(`${server.baseUrl}/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      invite: token,
      username,
      email: `${username}@example.test`,
      password: "pw-123456",
      displayName: "Invite Guest",
    }),
  });
  expect(signup.status).toBe(200);
  await expect(page.locator("#refreshInvites")).toBeEnabled();
  await page.click("#refreshInvites");
  await expect(minted).toContainText("1/2 used");
  await minted.locator(".history").click();
  await expect(minted.locator(".invite-usage")).toContainText(username);
  await expect(minted.locator(".history")).toHaveAttribute("aria-expanded", "true");

  await minted.locator(".revoke").click();
  await expect(minted).toContainText("revoked");
  await expect(minted.locator(".revoke")).toHaveCount(0);
  const revokedSignup = await fetch(`${server.baseUrl}/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      invite: token,
      username: "mintguest2" + Math.floor(Math.random() * 90000),
      email: "mintguest2-" + Math.floor(Math.random() * 90000) + "@example.test",
      password: "pw-123456",
      displayName: "Invite Guest Two",
    }),
  });
  expect(revokedSignup.status).toBe(403);
  await context.close();
});

test("Angular self-card owns profile, customizer open/close focus and object-name toggle", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  const owned = await page.evaluate(() => ({
    inAppRoot: !!document.querySelector("app-root app-self-card #selfCard"),
    inStaticOffice: !!document.querySelector("#office #selfCard"),
    name: document.getElementById("meName")?.textContent,
    role: document.getElementById("meRole")?.textContent,
    icons: document.querySelectorAll("#selfCard .hud-icon").length,
  }));
  expect(owned.inAppRoot).toBe(true);
  expect(owned.inStaticOffice).toBe(false);
  expect(owned.name).toBe(ADMIN_USER);
  expect(owned.role).toBe("you · the keeper");
  expect(owned.icons).toBe(5);

  await page.click("#customizerBtn");
  await expect(page.locator("#customizerModal")).toBeVisible();
  await expect(page.locator("#customizerBtn")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#closeCustomizer")).toBeFocused();
  await expect(page.locator("#charTabList [role=tab]")).toHaveCount(10);
  // The generated Character catalog grows; assert full option rendering
  // structurally instead of freezing a catalog total.
  await expect(page.locator("#characterRows .char-panel")).toHaveCount(10);
  await expect(page.locator("#characterRows .char-panel:visible")).toHaveCount(1);
  const optionCount = await page.locator("#characterRows .opt-btn").count();
  expect(optionCount).toBeGreaterThanOrEqual(84);
  await expect(page.locator("#characterRows .opt-btn canvas")).toHaveCount(optionCount);
  await expect(page.locator("#characterRows .opt-btn .opt-name")).toHaveCount(optionCount);
  await expect(page.locator(".preview-tile canvas")).toHaveCount(4);
  await expect(page.locator("#previewWalk")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#charTabPreset").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#charTabGender")).toBeFocused();
  await expect(page.locator("#charTabGender")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#charPanelGender")).toBeVisible();
  await page.click('#charPanelGender .opt-btn[title="Gender: Masculine"]');
  await expect(
    page.locator('#charPanelGender .opt-btn[title="Gender: Masculine"]')
  ).toHaveAttribute("aria-pressed", "true");
  await page.click("#previewStand");
  await expect(page.locator("#previewStand")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#previewWalk")).toHaveAttribute("aria-pressed", "false");
  await page.click("#charTabPreset");
  await page.click('#charPanelPreset .opt-btn[title="Preset: Rose"]');
  await expect(page.locator('#charPanelPreset .opt-btn[title="Preset: Rose"]')).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await page.click("#saveCustomizer");
  await expect(page.locator("#customizerModal")).toHaveClass(/is-hidden/);
  await expect(page.locator("#customizerBtn")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#customizerBtn")).toBeFocused();
  await page.click("#customizerBtn");
  await expect(page.locator('#charPanelPreset .opt-btn[title="Preset: Rose"]')).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.locator("#closeCustomizer")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#customizerBtn")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#customizerModal")).toHaveClass(/is-hidden/);
  await expect(page.locator("#customizerBtn")).toBeFocused();

  await page.click("#namesBtn");
  await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(
      () =>
        (window as unknown as Record<string, unknown>)["__voffice"] &&
        (
          (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: { objectNamesEnabled(): boolean };
          }
        ).scene.objectNamesEnabled()
    )
  ).toBe(true);
  await page.click("#namesBtn");
  await expect(page.locator("#namesBtn")).toHaveAttribute("aria-pressed", "false");
  await context.close();
});

test("Angular office status owns region sign, online pill, claim gate and live cue regions", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        owned: !!document.querySelector("app-root app-office-status #regionName"),
        staticInOffice: !!document.querySelector("#office #regionName"),
        region: document.getElementById("regionName")?.textContent?.trim(),
        regionLive: document.getElementById("regionName")?.getAttribute("aria-label"),
        occHidden: document.getElementById("regionOcc")?.classList.contains("is-hidden"),
        claimHidden: document.getElementById("claimBtn")?.classList.contains("is-hidden"),
        online: document.getElementById("onlineCount")?.textContent?.trim(),
        dots: document.querySelectorAll("#onlineDots i").length,
        zoneRole: document.getElementById("zoneCue")?.getAttribute("role"),
        zoneLive: document.getElementById("zoneCue")?.getAttribute("aria-live"),
        charRole: document.getElementById("characterCue")?.getAttribute("role"),
        pillHidden: document.querySelector(".online-pill")?.classList.contains("is-hidden"),
        gearOwned: !!document.querySelector("app-root app-office-status #gearBtn"),
        staticGear: !!document.querySelector("#office #gearBtn"),
        statusOwned: !!document.querySelector("app-root app-office-status #worldStatus"),
        worldOwned: !!document.querySelector("app-root app-world-host #world"),
        staticWorld: !!document.querySelector("#office #world"),
        tagsLayerOwned: !!document.querySelector("app-root app-world-host #world .tags-layer"),
      }))
    )
    .toEqual({
      owned: true,
      staticInOffice: false,
      region: "West Lounge",
      regionLive: "West Lounge",
      occHidden: false,
      claimHidden: true,
      online: "1",
      dots: 1,
      zoneRole: "status",
      zoneLive: "polite",
      charRole: "status",
      pillHidden: false,
      gearOwned: true,
      staticGear: false,
      statusOwned: true,
      worldOwned: true,
      staticWorld: false,
      tagsLayerOwned: true,
    });
  await context.close();
});

test("Angular office overlay owns the plaque layer and zoom dial with scene handoff", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () => page.evaluate(() => document.querySelectorAll("#signs .plaque").length))
    .toBeGreaterThan(0);
  const before = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { cameras: { main: { zoom: number } } };
    };
    return {
      ownedSigns: !!document.querySelector("app-root app-office-overlay #signs"),
      staticSigns: !!document.querySelector("#office #signs"),
      plaques: document.querySelectorAll("#signs .plaque").length,
      dialOwned: !!document.querySelector("app-root app-office-overlay .zoom-dial #zoomIn"),
      voiceOwned: !!document.querySelector("app-root app-office-overlay #voiceRing"),
      staticVoice: !!document.querySelector("#office #voiceRing"),
      tipOwned: !!document.querySelector("app-root app-office-overlay #objectTip"),
      staticTip: !!document.querySelector("#office #objectTip"),
      zoom: handle.scene.cameras.main.zoom,
    };
  });
  expect(before.ownedSigns).toBe(true);
  expect(before.staticSigns).toBe(false);
  expect(before.plaques).toBeGreaterThan(0);
  expect(before.dialOwned).toBe(true);
  expect(before.voiceOwned).toBe(true);
  expect(before.staticVoice).toBe(false);
  expect(before.tipOwned).toBe(true);
  expect(before.staticTip).toBe(false);

  await page.click("#zoomIn");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { cameras: { main: { zoom: number } } };
        };
        return handle.scene.cameras.main.zoom;
      })
    )
    .not.toBe(before.zoom);

  // Scene pointer hover resolves the room and reveals its plaque via the
  // Angular overlay bridge (no legacy #world pointermove listener).
  const hover = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        doc: { rooms: Array<{ id: string; x: number; y: number; w: number; h: number }> };
        debugFocus(x: number, y: number, zoom: number): boolean;
        clientPointForWorld(x: number, y: number): { x: number; y: number };
      };
    };
    for (const room of handle.scene.doc.rooms) {
      const wx = room.x + room.w / 2;
      const wy = room.y + room.h / 2;
      // Frame the room centre at 1× diorama detail (the default camera keeps
      // the local Character in view, so room centres can be off-screen).
      if (!handle.scene.debugFocus(wx, wy, 1)) continue;
      const point = handle.scene.clientPointForWorld(wx, wy);
      if (
        point.x < 120 ||
        point.y < 120 ||
        point.x > innerWidth - 120 ||
        point.y > innerHeight - 120
      ) {
        continue;
      }
      if (document.elementFromPoint(point.x, point.y)?.tagName !== "CANVAS") continue;
      return { id: room.id, ...point };
    }
    return null;
  });
  expect(hover, "expected an uncovered room centre on the canvas").not.toBeNull();
  await page.mouse.move(hover!.x, hover!.y);
  await expect(page.locator(`#signs .plaque[data-region="${hover!.id}"]`)).toHaveClass(/show/);
  await page.mouse.move(1, 1);
  await expect(page.locator("#signs .plaque.show")).toHaveCount(0);

  // Sign out → sign in replaces the Angular-owned plaque nodes. The scene
  // must drop its detached DOM cache, re-query the new nodes and position
  // them (a stale cache leaves every plaque untranslated after re-login).
  await page.click("#accountBtn");
  await page.click("#accountSignout");
  await expect(page.locator("#lobby")).toBeVisible();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { debugFocus(x: number, y: number, z: number): boolean };
    };
    handle.scene.debugFocus(1200, 900, 1);
  });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const plaques = [...document.querySelectorAll<HTMLElement>("#signs .plaque")];
        return plaques.some((p) => p.isConnected && p.style.translate.trim() !== "");
      })
    )
    .toBe(true);
  await context.close();
});

test("bench Siberian Husky sits with a wagging tail and howls on click (animation only)", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { controller: unknown };
        };
        return Boolean(handle.scene.controller);
      })
    )
    .toBe(true);

  await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { debugFocus(x: number, y: number, z: number): boolean };
    };
    handle.scene.debugFocus(482, 606, 1); // frame the first Large 1 bench husky
  });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: {
            huskyState(): {
              count: number;
              visible: boolean;
              animating: boolean;
              idleFrameCount: number;
              huskies: Array<{ id: string; mode: string; frame: number; drawnFrames: number }>;
            } | null;
          };
        };
        const state = handle.scene.huskyState();
        if (!state || state.count !== 1) return null;
        return {
          id: state.huskies[0]!.id,
          visible: state.visible,
          animating: state.animating,
          idleFrameCount: state.idleFrameCount,
          mode: state.huskies[0]!.mode,
        };
      })
    )
    .toEqual({
      id: "bench_husky",
      visible: true,
      animating: true,
      idleFrameCount: 8,
      mode: "idle",
    });

  // Default state is sitting with the tail wagging: idle frames advance.
  const wag = await page.evaluate(async () => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        huskyState(): {
          huskies: Array<{ mode: string; frame: number; drawnFrames: number }>;
        } | null;
      };
    };
    const before = handle.scene.huskyState()!.huskies[0]!.drawnFrames;
    await new Promise<void>((resolve) => setTimeout(resolve, 480));
    const sprite = handle.scene.huskyState()!.huskies[0]!;
    return { before, drawn: sprite.drawnFrames, mode: sprite.mode };
  });
  expect(wag.mode).toBe("idle");
  expect(wag.drawn).toBeGreaterThan(wag.before);

  const point = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { clientPointForWorld(x: number, y: number): { x: number; y: number } };
    };
    const p = handle.scene.clientPointForWorld(482, 594);
    return { ...p, tag: document.elementFromPoint(p.x, p.y)?.tagName ?? "" };
  });
  expect(point.tag).toBe("CANVAS");
  await page.mouse.move(point.x, point.y);
  await expect
    .poll(async () =>
      page.evaluate(() =>
        document.querySelector("#world canvas")?.classList.contains("husky-hover")
      )
    )
    .toBe(true);
  await page.mouse.click(point.x, point.y);

  // Click plays the purely visual howl sequence and surfaces the status cue.
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: {
            huskyState(): { huskies: Array<{ mode: string; frame: number }> } | null;
          };
        };
        return handle.scene.huskyState()?.huskies[0]?.mode ?? null;
      })
    )
    .toBe("howl");
  await expect(page.locator("#characterCue")).toContainText(
    "The husky tilts his head back and howls"
  );

  // The one-shot howl finishes and returns to the sitting tail-wag idle.
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene: {
              huskyState(): { huskies: Array<{ mode: string }> } | null;
            };
          };
          return handle.scene.huskyState()?.huskies[0]?.mode ?? null;
        }),
      { timeout: 4000 }
    )
    .toBe("idle");
  await context.close();
});

test("overview pans, shows every logical Region, pins my initials and recenters on my Character", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { controller: unknown };
        };
        return Boolean(handle.scene.controller);
      })
    )
    .toBe(true);

  await page.click("#zoomOut"); // 1× default → fit stop (overview)
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { zoomState(): { overview: boolean } };
        };
        return handle.scene.zoomState().overview;
      })
    )
    .toBe(true);
  await page.waitForTimeout(350); // let the entry-centering glide settle

  const overview = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        zoomState(): { zoom: number; fit: number; overview: boolean };
        mapTextureKey: string;
        avatarScreenPos(id: string): { x: number; y: number } | null;
        cameras: { main: { scrollX: number; scrollY: number } };
      };
      state: { meId: string; meName: string; meX: number; meY: number };
    };
    const labels = [...document.querySelectorAll<HTMLElement>(".ov-region-label")].map((el) => ({
      text: el.textContent ?? "",
      open: el.classList.contains("open"),
      visible: el.getClientRects().length > 0,
    }));
    const pin = document.querySelector<HTMLElement>(".ov-circle.is-self");
    const pinPath = pin?.querySelector<SVGPathElement>(".ov-pin path") ?? null;
    const pinStyle = pinPath ? getComputedStyle(pinPath) : null;
    const z = handle.scene.zoomState();
    return {
      zoom: z.zoom,
      fit: z.fit,
      texture: handle.scene.mapTextureKey,
      labels,
      openLabels: labels.filter((l) => l.open).length,
      visibleLabels: labels.filter((l) => l.visible).length,
      pinText: pin?.textContent ?? null,
      pinRole: pin?.getAttribute("role") ?? null,
      pinPointerEvents: pin ? getComputedStyle(pin).pointerEvents : null,
      pinPaths: pin?.querySelectorAll(".ov-pin path").length ?? 0,
      pinPathClosed: (pinPath?.getAttribute("d") ?? "").trim().endsWith(" Z"),
      pinStrokeWidth: pinStyle ? Number.parseFloat(pinStyle.strokeWidth) : 0,
      pinStroke: pinStyle?.stroke ?? "none",
      pinFill: pinStyle?.fill ?? "none",
      expectedInitials: Array.from(handle.state.meName.trim()).slice(0, 2).join("").toUpperCase(),
      me: { x: handle.state.meX, y: handle.state.meY },
      scroll: {
        x: handle.scene.cameras.main.scrollX,
        y: handle.scene.cameras.main.scrollY,
      },
    };
  });
  expect(overview.zoom).toBeCloseTo(overview.fit, 4);
  expect(overview.texture).toBe("office-map-overview");
  expect(overview.labels.length).toBe(53); // 42 walled + 11 wall-less open Regions
  expect(overview.visibleLabels).toBe(53);
  expect(overview.openLabels).toBe(11);
  const texts = overview.labels.map((l) => l.text);
  expect(texts).toContain("Pod 7");
  expect(texts).toContain("Meeting 2");
  expect(texts).toContain("North Commons");
  expect(texts).toContain("Espresso Bar");
  expect(texts).toContain("Communal North");
  expect(overview.pinText).toBe(overview.expectedInitials); // two-character self pin
  expect(overview.pinText?.length).toBeLessThanOrEqual(2);
  expect(overview.pinRole).toBe("img");
  expect(overview.pinPointerEvents).toBe("none");
  expect(overview.pinPaths).toBe(1);
  expect(overview.pinPathClosed).toBe(true);
  expect(overview.pinStrokeWidth).toBeGreaterThan(0);
  expect(overview.pinStroke).not.toBe("none");
  expect(overview.pinFill).not.toBe("none");

  // Drag-pan the map in overview: the view moves, stays panned and never walks.
  expect(await page.evaluate(() => document.elementFromPoint(900, 300)?.tagName)).toBe("CANVAS");
  await page.mouse.move(900, 300);
  await page.mouse.down();
  await page.mouse.move(300, 300, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: {
            avatarScreenPos(id: string): { x: number; y: number } | null;
          };
          state: { meId: string };
        };
        return handle.scene.avatarScreenPos(handle.state.meId)?.x ?? 0;
      })
    )
    .toBeLessThan(-20);
  await page.waitForTimeout(250);
  const panned = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        zoomState(): { overview: boolean; zoom: number };
        cameras: { main: { scrollX: number } };
      };
      state: { meX: number; meY: number };
    };
    const z = handle.scene.zoomState();
    return {
      overview: z.overview,
      zoom: z.zoom,
      scrollX: handle.scene.cameras.main.scrollX,
      me: { x: handle.state.meX, y: handle.state.meY },
    };
  });
  expect(panned.overview).toBe(true);
  expect(panned.zoom).toBeCloseTo(overview.zoom, 4);
  expect(panned.scrollX).toBeGreaterThan(overview.scroll.x + 500);
  expect(panned.me).toEqual(overview.me); // dragging in overview doesn't click-walk

  // Panned far off-screen: the stationary overview pin is replaced by the
  // edge-parked two-initial locator bubble whose tail points at the Character.
  const locator = await page.evaluate((hudSelectors) => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        avatarScreenPos(id: string): { x: number; y: number } | null;
      };
      state: { meId: string };
    };
    const el = document.querySelector<HTMLElement>(".self-locator");
    const target = handle.scene.avatarScreenPos(handle.state.meId);
    if (!el || !target) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const angle = Number.parseFloat(el.style.getPropertyValue("--self-locator-angle"));
    const rad = (angle * Math.PI) / 180;
    const arrow = { x: -Math.sin(rad), y: Math.cos(rad) };
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = target.x - cx;
    const dy = target.y - cy;
    const pin = document.querySelector<HTMLElement>(".ov-circle.is-self");
    const hudOverlaps: string[] = [];
    for (const selector of hudSelectors) {
      for (const hud of document.querySelectorAll<HTMLElement>(selector)) {
        if (hud.getClientRects().length === 0) continue;
        const r = hud.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (
          rect.left < r.right - 0.5 &&
          r.left < rect.right - 0.5 &&
          rect.top < r.bottom - 0.5 &&
          r.top < rect.bottom - 0.5
        ) {
          hudOverlaps.push(selector);
        }
      }
    }
    return {
      visible: style.display !== "none" && el.getClientRects().length > 0,
      text: el.textContent,
      role: el.getAttribute("role"),
      pointerEvents: style.pointerEvents,
      inside:
        rect.left >= 0 &&
        rect.top >= 0 &&
        rect.right <= innerWidth + 0.5 &&
        rect.bottom <= innerHeight + 0.5,
      tailDot: (arrow.x * dx + arrow.y * dy) / Math.hypot(dx, dy),
      pinDisplay: pin ? getComputedStyle(pin).display : null,
      hudOverlaps,
    };
  }, HUD_SELECTORS);
  expect(locator).not.toBeNull();
  expect(locator!.visible).toBe(true);
  expect(locator!.text).toBe(overview.expectedInitials);
  expect(locator!.text?.length).toBeLessThanOrEqual(2);
  expect(locator!.role).toBe("img");
  expect(locator!.pointerEvents).toBe("none");
  expect(locator!.inside).toBe(true);
  expect(locator!.tailDot).toBeGreaterThan(0.99);
  expect(locator!.pinDisplay).toBe("none");
  expect(locator!.hudOverlaps).toEqual([]);

  // “Go to my Character” recenters on the local Character, keeping the zoom.
  await page.click("#goToCharacter");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { avatarScreenPos(id: string): { x: number; y: number } | null };
          state: { meId: string };
        };
        const pos = handle.scene.avatarScreenPos(handle.state.meId);
        if (!pos) return Number.POSITIVE_INFINITY;
        return Math.hypot(pos.x - innerWidth / 2, pos.y - innerHeight / 2);
      })
    )
    .toBeLessThan(2);
  const located = await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { zoomState(): { overview: boolean; zoom: number } };
    };
    const z = handle.scene.zoomState();
    return { overview: z.overview, zoom: z.zoom };
  });
  expect(located.overview).toBe(true);
  expect(located.zoom).toBeCloseTo(overview.zoom, 4);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const loc = document.querySelector<HTMLElement>(".self-locator");
        const pin = document.querySelector<HTMLElement>(".ov-circle.is-self");
        return {
          locator: loc ? getComputedStyle(loc).display : "missing",
          pin: pin ? getComputedStyle(pin).display !== "none" : false,
        };
      })
    )
    .toEqual({ locator: "none", pin: true });

  // debugFocus in overview must stay pinned to the requested point (the
  // mode-entry center glide target must not pull the camera away).
  const focus = await page.evaluate(async () => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: {
        debugFocus(x: number, y: number, z: number): boolean;
        zoomState(): { fit: number };
        clientPointForWorld(x: number, y: number): { x: number; y: number };
        game: { canvas: HTMLCanvasElement };
      };
    };
    const scene = handle.scene;
    const wx = 700;
    const wy = 500;
    scene.debugFocus(wx, wy, scene.zoomState().fit);
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    const p = scene.clientPointForWorld(wx, wy);
    const rect = scene.game.canvas.getBoundingClientRect();
    return {
      dx: p.x - (rect.left + rect.width / 2),
      dy: p.y - (rect.top + rect.height / 2),
    };
  });
  expect(Math.abs(focus.dx)).toBeLessThanOrEqual(2);
  expect(Math.abs(focus.dy)).toBeLessThanOrEqual(2);
  await context.close();
});

test("off-screen self locator shows a two-initial edge bubble pointing at my Character in the diorama", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { controller: unknown };
        };
        return Boolean(handle.scene.controller);
      })
    )
    .toBe(true);
  await page.evaluate(() => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { debugFocus(x: number, y: number, z: number): boolean };
    };
    handle.scene.debugFocus(2800, 900, 1); // far from the West Lounge spawn
  });
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".self-locator");
        return el
          ? el.getClientRects().length > 0 && getComputedStyle(el).display !== "none"
          : false;
      })
    )
    .toBe(true);
  const detail = await page.evaluate((hudSelectors) => {
    const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { avatarScreenPos(id: string): { x: number; y: number } | null };
      state: { meId: string; meName: string };
    };
    const el = document.querySelector<HTMLElement>(".self-locator")!;
    const target = handle.scene.avatarScreenPos(handle.state.meId)!;
    const rect = el.getBoundingClientRect();
    const angle = Number.parseFloat(el.style.getPropertyValue("--self-locator-angle"));
    const rad = (angle * Math.PI) / 180;
    const arrow = { x: -Math.sin(rad), y: Math.cos(rad) };
    const dx = target.x - (rect.left + rect.width / 2);
    const dy = target.y - (rect.top + rect.height / 2);
    const hudOverlaps: string[] = [];
    for (const selector of hudSelectors) {
      for (const hud of document.querySelectorAll<HTMLElement>(selector)) {
        if (hud.getClientRects().length === 0) continue;
        const r = hud.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (
          rect.left < r.right - 0.5 &&
          r.left < rect.right - 0.5 &&
          rect.top < r.bottom - 0.5 &&
          r.top < rect.bottom - 0.5
        ) {
          hudOverlaps.push(selector);
        }
      }
    }
    return {
      text: el.textContent,
      expected: Array.from(handle.state.meName.trim()).slice(0, 2).join("").toUpperCase(),
      inside:
        rect.left >= 0 &&
        rect.top >= 0 &&
        rect.right <= innerWidth + 0.5 &&
        rect.bottom <= innerHeight + 0.5,
      tailDot: (arrow.x * dx + arrow.y * dy) / Math.hypot(dx, dy),
      hudOverlaps,
    };
  }, HUD_SELECTORS);
  expect(detail.text).toBe(detail.expected);
  expect(detail.inside).toBe(true);
  expect(detail.tailDot).toBeGreaterThan(0.99);
  expect(detail.hudOverlaps).toEqual([]);

  await page.click("#goToCharacter");
  await expect
    .poll(async () =>
      page.evaluate(() => {
        const loc = document.querySelector<HTMLElement>(".self-locator");
        return loc ? getComputedStyle(loc).display : "missing";
      })
    )
    .toBe("none");
  await context.close();
});

test("Angular toast queue owns the office live region and welcome notice", async ({ browser }) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        owned: !!document.querySelector("app-root app-toasts #toasts"),
        staticInOffice: !!document.querySelector("#office #toasts"),
        live: document.getElementById("toasts")?.getAttribute("aria-live"),
        text: [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent).join("|"),
      }))
    )
    .toEqual(expect.objectContaining({ owned: true, staticInOffice: false, live: "assertive" }));
  await expect
    .poll(async () =>
      page.evaluate(() =>
        [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent).join("|")
      )
    )
    .toContain("Welcome back");
  await context.close();
});

test("Angular boot fallback owns the critical-asset failure alertdialog", async ({ browser }) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await page.route("**/assets/character_sheet-*.json", (route) => route.abort());
  await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#bootFallback")).toBeVisible({ timeout: 10000 });
  const failure = await page.evaluate(() => {
    const el = document.getElementById("bootFallback") as HTMLElement;
    return {
      owned: !!document.querySelector("app-root app-boot-fallback #bootFallback"),
      role: el.getAttribute("role"),
      modal: el.getAttribute("aria-modal"),
      ariaHidden: el.getAttribute("aria-hidden"),
      reason: el.dataset.reason,
      message: document.getElementById("bootFallbackMessage")?.textContent ?? "",
      active: document.activeElement?.id,
      title: document.getElementById("bootFallbackTitle")?.textContent,
    };
  });
  expect(failure).toEqual({
    owned: true,
    role: "alertdialog",
    modal: "true",
    ariaHidden: "false",
    reason: "character-atlas",
    message: "A required asset failed to load.",
    active: "bootFallbackRetry",
    title: "The office couldn't open",
  });
  await expect(page.locator("#bootFallbackRetry")).toBeFocused();
  await context.close();
});

test("a page reload restores the session from GET /me without showing the lobby", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect(page.locator("#office")).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  await waitForVoffice(page);
  await expect
    .poll(async () =>
      page.evaluate(() => !document.getElementById("office")!.classList.contains("is-hidden"))
    )
    .toBe(true);
  await expect(page.locator("#lobby")).toHaveClass(/is-hidden/);
  await expect(page.locator("#meName")).toHaveText("baseline-admin");
  await context.close();
});

test("chat tab arrows keep focus in the tablist and rove aria-selected", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.click("#chatBubble");
  await expect(page.locator("#chatLedger")).toBeVisible();
  const firstTab = page.locator("#ltab-region");
  await firstTab.focus();
  await page.keyboard.press("ArrowRight");
  // Angular renders signal-driven selected/roving state on its next zoneless
  // flush, so poll for exact DOM parity instead of assuming sync mutation.
  await expect
    .poll(async () =>
      page.evaluate(() => ({
        focused: document.activeElement?.getAttribute("data-tab"),
        inputFocused: document.activeElement?.id === "chatInput",
        selected: [...document.querySelectorAll(".ltab")]
          .filter((t) => t.getAttribute("aria-selected") === "true")
          .map((t) => t.getAttribute("data-tab")),
        tabindexes: [...document.querySelectorAll(".ltab")].map((t) => (t as HTMLElement).tabIndex),
      }))
    )
    .toEqual({
      // Spawn is inside West Lounge: the contextual 2-slot rail is
      // Region · West Lounge (`Here`) | Messages (Nearby on open floor).
      focused: "whisper",
      inputFocused: false,
      selected: ["whisper"],
      tabindexes: [-1, 0],
    });
  await page.keyboard.press("ArrowLeft");
  await expect
    .poll(async () => page.evaluate(() => document.activeElement?.getAttribute("data-tab")))
    .toBe("region");
  await page.keyboard.press("End");
  await expect
    .poll(async () => page.evaluate(() => document.activeElement?.getAttribute("data-tab")))
    .toBe("whisper");
  await context.close();
});

test("the Angular shell stays zoneless and serves the workspace-booted lobby", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await waitForVoffice(page);
  await page.waitForSelector("#loginUser");
  const shell = await page.evaluate(() => ({
    appRoot: !!document.querySelector("app-root"),
    lobbyInsideAppRoot: !!document.querySelector("app-root #lobby #loginForm"),
    zonePresent: "__zone_symbol__setTimeout" in window,
    lobbyVisible: !document.getElementById("lobby")!.classList.contains("is-hidden"),
    hasInvite: !!document.getElementById("signupInvite"),
  }));
  expect(shell.appRoot).toBe(true);
  expect(shell.lobbyInsideAppRoot).toBe(true);
  expect(shell.zonePresent).toBe(false);
  expect(shell.lobbyVisible).toBe(true);
  expect(shell.hasInvite).toBe(true);
  expect(INVITE).toBeTruthy();
  await context.close();
});

test("Angular lobby owns login errors and login/signup switching", async ({ browser }) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector("#loginUser");
  await page.fill("#loginUser", ADMIN_USER);
  await page.fill("#loginPass", "definitely-wrong-pass");
  await page.click('#loginForm button[type="submit"]');
  await expect(page.locator("#loginErr")).toBeVisible();
  await expect(page.locator("#loginErr")).toHaveText(
    "That username and password don't match — try again."
  );
  await expect(page.locator("#loginForm")).toHaveClass(/error/);
  await expect(page.locator("#office")).toBeHidden();
  await page.click("#toSignup");
  await expect(page.locator("#signupForm")).toBeVisible();
  await expect(page.locator("#loginForm")).toBeHidden();
  await expect(page.locator("#signupInvite")).toBeFocused();
  await page.click("#toLogin");
  await expect(page.locator("#loginForm")).toBeVisible();
  await expect(page.locator("#loginPass")).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test("Angular account modal owns Signal Forms validation, wrong-current-password copy and Escape focus restore", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await page.click("#accountBtn");
  await expect(page.locator("#accountModal")).toBeVisible();
  await expect(page.locator("#accName")).toHaveValue(ADMIN_USER);
  await page.fill("#accName", "   ");
  await page.click("#saveAccName");
  await expect(page.locator("#accNameErr")).toBeVisible();
  await expect(page.locator("#accNameErr")).toHaveText("A display name is required.");
  await expect(page.locator("#accountModal")).toBeVisible();
  await page.fill("#accOldPass", "not-the-admin-pass");
  await page.fill("#accNewPass", "new-valid-pass-123");
  await page.click("#saveAccPass");
  await expect(page.locator("#accPassErr")).toBeVisible();
  await expect(page.locator("#accPassErr")).toHaveText("The current password is wrong.");
  await expect(page.locator("#accountModal")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#accountModal")).toHaveClass(/is-hidden/);
  await expect(page.locator("#accountBtn")).toBeFocused();
  await context.close();
});

test("Angular chat ledger owns contextual tabs, open-floor Nearby and composer send", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  const ownership = await page.evaluate(() => ({
    ledgerInAppRoot: !!document.querySelector("app-root app-chat #chatLedger"),
    ledgerStillInOffice: !!document.querySelector("#office #chatLedger"),
    bubbleVisible: !document.getElementById("chatBubble")?.classList.contains("is-hidden"),
  }));
  expect(ownership.ledgerInAppRoot).toBe(true);
  expect(ownership.ledgerStillInOffice).toBe(false);
  expect(ownership.bubbleVisible).toBe(true);

  await page.click("#chatBubble");
  await expect(page.locator("#chatLedger")).toBeVisible();
  await expect(page.locator("#chatInput")).toBeFocused();

  // The lobby spawn sits inside the wall-less West Lounge region: Slot 2 is
  // Region there. Stepping onto the open floor swaps Slot 2 to Nearby (three
  // contextual tabs, never four).
  await expect(page.locator("#ltab-region")).toBeVisible();
  await expect(page.locator("#ltab-nearby")).toHaveCount(0);
  await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      hud: { regionSign(): void };
    };
    h.scene.debugPlaceCharacter(1340, 1290, "S");
    h.hud.regionSign();
  });
  await expect(page.locator("#regionName")).toHaveText("Open floor");
  await expect(page.locator("#ltab-region")).toHaveCount(0);
  await page.click("#ltab-nearby");
  await expect(page.locator("#ltab-nearby")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#feed .feed-empty")).toContainText("No one has spoken nearby yet");
  await expect(page.locator("#chatInput")).toBeFocused();

  // Move back into West Lounge and send a Region (`Here`) note.
  await page.evaluate(() => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
      scene: { debugPlaceCharacter(x: number, y: number, dir: string): boolean };
      hud: { regionSign(): void };
    };
    h.scene.debugPlaceCharacter(400, 740, "S");
    h.hud.regionSign();
  });
  await expect(page.locator("#ltab-region")).toBeVisible();
  await page.click("#ltab-region");
  await page.fill("#chatInput", "  hello from the Angular ledger  ");
  await page.press("#chatInput", "Enter");
  await expect(page.locator("#feed .note")).toHaveCount(1);
  await expect(page.locator("#feed .note .who")).toHaveText("You");
  await expect(page.locator("#feed .note")).toContainText("hello from the Angular ledger");
  await expect(page.locator("#feed .note")).toHaveClass(/me/);
  await expect(page.locator("#chatInput")).toHaveValue("");

  await page.click("#ledgerClose");
  await expect(page.locator("#chatLedger")).toBeHidden();
  await expect(page.locator("#chatBubble")).toBeVisible();
  await expect(page.locator("#chatBubble")).toBeFocused();
  await context.close();
});

test("onboarding hint hides after first walk and remembers for the tab session", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page: Page = await context.newPage();
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect(page.locator("#office")).not.toHaveClass(/is-hidden/);
    await expect(page.locator("#hint")).toBeVisible();
    await page.keyboard.down("ArrowRight");
    await page.waitForTimeout(150);
    await page.keyboard.up("ArrowRight");
    await expect(page.locator("#hint")).toHaveClass(/is-hidden/);
    expect(await page.evaluate(() => sessionStorage.getItem("voffice.onboarding-hint"))).toBe("1");
  } finally {
    await context.close();
  }
});

test("avatar name tag stays aligned to head at clamped map edges and badges are legible", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1508, height: 866 } });
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
            scene?: { avatars?: Map<string, unknown> };
          };
          return handle.scene?.avatars?.size ?? 0;
        })
      )
      .toBeGreaterThan(0);

    const badgeState = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meId: string };
        scene: {
          avatars: Map<string, { tag: HTMLElement }>;
          setPeerSpeaking: (id: string, speaking: boolean) => void;
        };
      };
      const view = handle.scene.avatars.get(handle.state.meId);
      if (!view) return null;
      const badges = view.tag.querySelector(".badges") as HTMLElement;
      handle.scene.setPeerSpeaking(handle.state.meId, true);
      const speaking = getComputedStyle(view.tag);
      const result = {
        idleBadges: getComputedStyle(badges).display,
        border: speaking.borderColor,
        shadow: speaking.boxShadow,
        zIndex: speaking.zIndex,
      };
      handle.scene.setPeerSpeaking(handle.state.meId, false);
      return result;
    });
    expect(badgeState?.idleBadges).toBe("none");
    expect(badgeState?.border).toBe("rgba(48, 209, 88, 0.5)");
    expect(badgeState?.shadow).toContain("rgba(48, 209, 88, 0.34)");
    expect(badgeState?.shadow).toContain("rgba(48, 209, 88, 0.4)");
    expect(badgeState?.zIndex).toBe("4");

    for (const spot of [
      { label: "lounge_corner", wx: 260, wy: 1520, zoom: 1 },
      { label: "center_corridor", wx: 1400, wy: 1000, zoom: 1 },
      { label: "top_right", wx: 2950, wy: 260, zoom: 1 },
      { label: "lounge_zoom2", wx: 260, wy: 1520, zoom: 2 },
    ]) {
      const result = await page.evaluate(async ({ wx, wy, zoom }) => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state: { meId: string };
          scene: {
            following: boolean;
            cameras: {
              main: {
                zoom: number;
                zoomX: number;
                zoomY: number;
                width: number;
                height: number;
                originX: number;
                originY: number;
                roundPixels: boolean;
                useBounds: boolean;
                scrollX: number;
                scrollY: number;
                clampX: (x: number) => number;
                clampY: (y: number) => number;
              };
            };
            avatars: Map<string, { spec: { left: number; top: number }; tag: HTMLElement }>;
            setPeerInCall: (id: string, inCall: boolean, viaRegion: boolean) => void;
            debugPlaceCharacter: (x: number, y: number, dir?: string) => boolean;
            debugFocus: (x: number, y: number, z: number) => boolean;
          };
        };
        const scene = handle.scene;
        scene.setPeerInCall(handle.state.meId, true, false);
        scene.debugPlaceCharacter(wx, wy, "E");
        scene.debugFocus(wx, wy, zoom);
        scene.following = true;
        for (let i = 0; i < 12; i++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        const cam = scene.cameras.main;
        const view = scene.avatars.get(handle.state.meId);
        if (!view) throw new Error("missing local avatar view");
        const round = cam.roundPixels && Number.isInteger(cam.zoomX) && Number.isInteger(cam.zoomY);
        const ox = round ? Math.floor(cam.width * cam.originX) : cam.width * cam.originX;
        const oy = round ? Math.floor(cam.height * cam.originY) : cam.height * cam.originY;
        const cx = cam.useBounds ? cam.clampX(cam.scrollX) : cam.scrollX;
        const cy = cam.useBounds ? cam.clampY(cam.scrollY) : cam.scrollY;
        const headX = (view.spec.left + 16 - cx) * cam.zoom + ox * (1 - cam.zoom);
        const headY = (view.spec.top - cy) * cam.zoom + oy * (1 - cam.zoom);
        const tagRect = view.tag.getBoundingClientRect();
        const badge = view.tag.querySelector(".badge") as HTMLElement;
        const badgeRect = badge.getBoundingClientRect();
        const svgRect = (badge.querySelector("svg") as SVGElement).getBoundingClientRect();
        return {
          dx: tagRect.left + tagRect.width / 2 - headX,
          dy: tagRect.bottom - (headY - 8),
          badgeW: badgeRect.width,
          badgeH: badgeRect.height,
          svgW: svgRect.width,
          svgH: svgRect.height,
        };
      }, spot);
      expect(Math.abs(result.dx), `${spot.label} dx`).toBeLessThanOrEqual(1);
      expect(Math.abs(result.dy), `${spot.label} dy`).toBeLessThanOrEqual(1);
      expect(result.badgeW, `${spot.label} badge width`).toBeGreaterThanOrEqual(20);
      expect(result.badgeH, `${spot.label} badge height`).toBeGreaterThanOrEqual(20);
      expect(result.svgW, `${spot.label} badge svg width`).toBeGreaterThanOrEqual(13);
      expect(result.svgH, `${spot.label} badge svg height`).toBeGreaterThanOrEqual(13);
    }
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

test("world scene teardown removes Phaser canvas, avatar overlays, overview and listeners cleanly", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page: Page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          canvas: document.querySelectorAll("#world canvas").length,
          tags: document.querySelectorAll(".avatar-tag").length,
          rings: document.querySelectorAll(".connect-ring").length,
          overview: !!document.querySelector(".ov-layer"),
        }))
      )
      .toMatchObject({ canvas: 1, tags: 1, rings: 0, overview: true });
    await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { game: { destroy(removeCanvas?: boolean): void } };
      };
      handle.scene.game.destroy(true);
    });
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          hostStillMounted: !!document.querySelector("app-root app-world-host #world"),
          canvas: document.querySelectorAll("#world canvas").length,
          tags: document.querySelectorAll(".avatar-tag").length,
          rings: document.querySelectorAll(".connect-ring").length,
          overview: !!document.querySelector(".ov-layer"),
        }))
      )
      .toEqual({
        hostStillMounted: true,
        canvas: 0,
        tags: 0,
        rings: 0,
        overview: false,
      });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
