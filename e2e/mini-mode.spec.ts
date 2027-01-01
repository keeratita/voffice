// Browser smoke: real Document Picture-in-Picture window (Chromium-family
// only; progressive enhancement — other engines skip with an explicit reason per
// research §8). Verifies the lazy Angular component mounts in the PiP
// document with its stylesheet, mic/DND/Return controls work, and the
// pre-share privacy warning appears while Mini mode is open.

import { expect, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  loginViaUi,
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

interface PipSnapshot {
  exists: boolean;
  title: string;
  lang: string;
  theme: string | null;
  colorScheme: string | null;
  region: string | null;
  role: string | null;
  styleTag: string | null;
  unread: string | null;
  micPressed: string | null;
  dndPressed: string | null;
  returnExists: boolean;
  stylesheetHref: string | null;
  rootDisplay: string | null;
  rootBackground: string | null;
  rootFont: string | null;
  rootColor: string | null;
  voiceHeading: string | null;
  voiceChip: string | null;
  selfPresence: string | null;
  memberActions: boolean;
}

async function pipSnapshot(page: import("@playwright/test").Page): Promise<PipSnapshot | null> {
  return page.evaluate(() => {
    const api = (
      window as unknown as {
        documentPictureInPicture?: { window?: Window | null };
      }
    ).documentPictureInPicture;
    const win = api?.window ?? null;
    const doc = win?.document;
    if (!doc) return null;
    const styleEl = doc.querySelector("[data-mini-mode-style]");
    const root = doc.querySelector(".mini-mode-root") as HTMLElement | null;
    const rootStyle = root ? doc.defaultView?.getComputedStyle(root) : null;
    return {
      exists: true,
      title: doc.title,
      lang: doc.documentElement.lang,
      theme: doc.documentElement.dataset["theme"] ?? null,
      colorScheme: doc.defaultView?.getComputedStyle(doc.documentElement).colorScheme ?? null,
      region: doc.querySelector("#miniRegion")?.textContent?.trim() ?? null,
      role: root?.getAttribute("role") ?? null,
      styleTag: styleEl?.tagName?.toLowerCase() ?? null,
      unread: doc.querySelector("#miniUnreadTotal")?.textContent?.trim() ?? null,
      micPressed: doc.querySelector("#miniMicBtn")?.getAttribute("aria-pressed") ?? null,
      dndPressed: doc.querySelector("#miniDnd")?.getAttribute("aria-pressed") ?? null,
      returnExists: !!doc.querySelector("#miniReturn"),
      stylesheetHref:
        styleEl?.tagName?.toLowerCase() === "link" ? styleEl.getAttribute("href") : null,
      rootDisplay: rootStyle?.display ?? null,
      rootBackground: rootStyle?.backgroundColor ?? null,
      rootFont: rootStyle?.fontFamily ?? null,
      rootColor: rootStyle?.color ?? null,
      voiceHeading: doc.querySelector("#miniVoiceHeading")?.textContent?.trim() ?? null,
      voiceChip: doc.querySelector("#miniVoiceChip")?.textContent?.trim() ?? null,
      selfPresence:
        doc.querySelector(".mini-member[data-presence]")?.getAttribute("data-presence") ?? null,
      memberActions: !!doc.querySelector("#miniMemberActions"),
    };
  });
}

interface ShortcutKeys {
  mac: boolean;
  mic: string;
  share: string;
  zoomIn: string;
  zoomOut: string;
  zoomFit: string;
  ariaMic: string;
  ariaShare: string;
  ariaZoomIn: string;
  ariaZoomOut: string;
  ariaZoomFit: string;
}

async function shortcutKeys(page: import("@playwright/test").Page): Promise<ShortcutKeys> {
  return page.evaluate(() => {
    const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
    const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
    const mac = /mac|iphone|ipad|ipod/i.test(platform);
    const modifier = mac ? "Cmd" : "Alt";
    const ariaModifier = mac ? "Meta" : "Alt";
    return {
      mac,
      mic: `${modifier}+M`,
      share: `${modifier}+S`,
      zoomIn: `${modifier}+Plus`,
      zoomOut: `${modifier}+Minus`,
      zoomFit: `${modifier}+0`,
      ariaMic: `${ariaModifier}+M`,
      ariaShare: `${ariaModifier}+S`,
      ariaZoomIn: `${ariaModifier}+=`,
      ariaZoomOut: `${ariaModifier}+-`,
      ariaZoomFit: `${ariaModifier}+0`,
    };
  });
}

async function dispatchPipShortcut(
  page: import("@playwright/test").Page,
  code: "KeyM" | "KeyS",
  key: string
): Promise<void> {
  await page.evaluate(
    ({ code, key }) => {
      const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
        .documentPictureInPicture.window.document;
      const root = doc.querySelector(".mini-mode-root") as HTMLElement | null;
      const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
      const platform = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
      const mac = /mac|iphone|ipad|ipod/i.test(platform);
      root?.dispatchEvent(
        new KeyboardEvent("keydown", {
          code,
          key,
          altKey: !mac,
          metaKey: mac,
          bubbles: true,
          cancelable: true,
        })
      );
    },
    { code, key }
  );
}

test("Mini mode opens a real Document PiP window, drives controls and returns", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto(server.baseUrl);
  await waitForVoffice(page);
  const supported = await page.evaluate(() => {
    const api = (window as unknown as { documentPictureInPicture?: { requestWindow?: unknown } })
      .documentPictureInPicture;
    return window.isSecureContext && typeof api?.requestWindow === "function";
  });
  test.skip(
    !supported,
    "Document Picture-in-Picture is unavailable in this browser (Chromium 116+ only)"
  );
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { meId?: string | null };
        };
        return h?.state?.meId ?? "";
      })
    )
    .not.toBe("");
  await expect(page.locator("#miniModeBtn")).toBeVisible();
  await expect(page.locator("#miniModeBtn")).toHaveAttribute("aria-pressed", "false");

  await page.click("#miniModeBtn");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !!(window as unknown as { documentPictureInPicture?: { window?: unknown } })
            .documentPictureInPicture?.window
      )
    )
    .toBe(true);
  // The isolated PiP document must actually apply the lazy component CSS
  // (Angular's scoped selectors/percent placeholders are stripped by the
  // service); otherwise the window silently renders as unstyled Times text.
  await expect
    .poll(async () => (await pipSnapshot(page))?.rootDisplay, { timeout: 10_000 })
    .toBe("flex");
  await expect
    .poll(async () => (await pipSnapshot(page))?.theme, { timeout: 10_000 })
    .toBe("glass");
  const first = await pipSnapshot(page);
  expect(first).not.toBeNull();
  expect(first!.title).toBe("vOffice mini mode");
  expect(first!.lang).toBe("en");
  expect(first!.role).toBe("region");
  expect(first!.region).toContain("West Lounge");
  expect(first!.styleTag === "link" || first!.styleTag === "style").toBe(true);
  if (first!.styleTag === "link") expect(first!.stylesheetHref).toBeTruthy();
  expect(first!.unread).toContain("Chat: 0 unread");
  expect(first!.returnExists).toBe(true);
  expect(first!.micPressed).toBe("false");
  // Mini mode inherits the sole Liquid Glass theme: dark color-scheme, smoked
  // panel, and the system SF stack instead of the older pixel faces.
  expect(first!.colorScheme).toBe("dark");
  expect(first!.rootBackground).toBe("rgba(22, 25, 32, 0.86)");
  expect(first!.rootFont).toContain("SF Pro Text");
  expect(first!.rootFont).not.toContain("Bitcount");
  expect(first!.rootColor).toBe("rgb(245, 245, 247)");
  expect(first!.voiceHeading).toBe("In voice · West Lounge");
  expect(first!.voiceChip).toBe("In voice");
  expect(first!.selfPresence).toBe("online");
  expect(first!.memberActions).toBe(false);
  expect(await page.locator("#miniModeBtn").getAttribute("aria-pressed")).toBe("true");
  const keys = await shortcutKeys(page);
  const tooltipState = await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    const mic = doc.querySelector("#miniMicBtn");
    const share = doc.querySelector("#miniShareBtn");
    return {
      micTitle: mic?.getAttribute("title") ?? "",
      micShortcut: mic?.getAttribute("aria-keyshortcuts") ?? "",
      shareTitle: share?.getAttribute("title") ?? "",
      shareShortcut: share?.getAttribute("aria-keyshortcuts") ?? "",
    };
  });
  expect(tooltipState).toEqual({
    micTitle: `Unmute microphone — ${keys.mic}`,
    micShortcut: keys.ariaMic,
    shareTitle: `Share your screen — ${keys.share}`,
    shareShortcut: keys.ariaShare,
  });

  // Mic toggles through the existing MediaController (join-muted default ->
  // unmute in West Lounge with the fake device).
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    (doc.querySelector("#miniMicBtn") as HTMLButtonElement).click();
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { micLive?: boolean };
        };
        return h?.state?.micLive ?? false;
      })
    )
    .toBe(true);
  await expect.poll(async () => (await pipSnapshot(page))?.micPressed).toBe("true");
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    (doc.querySelector("#miniMicBtn") as HTMLButtonElement).click();
  });
  await expect.poll(async () => (await pipSnapshot(page))?.micPressed).toBe("false");

  // The platform media shortcut (Cmd+M on macOS, Alt+M elsewhere) toggles the
  // mic from anywhere in the PiP window.
  await dispatchPipShortcut(page, "KeyM", "m");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { micLive?: boolean };
        };
        return h?.state?.micLive ?? false;
      })
    )
    .toBe(true);
  await expect.poll(async () => (await pipSnapshot(page))?.micPressed).toBe("true");
  await dispatchPipShortcut(page, "KeyM", "m");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { micLive?: boolean };
        };
        return h?.state?.micLive ?? true;
      })
    )
    .toBe(false);

  // The platform share chord opens the in-window privacy confirmation; Escape
  // returns focus to the share button without starting capture.
  await dispatchPipShortcut(page, "KeyS", "s");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = (window as unknown as { documentPictureInPicture?: { window?: Window } })
          .documentPictureInPicture?.window?.document;
        return !!doc?.querySelector("#miniShareConfirm");
      })
    )
    .toBe(true);
  const shareConfirm = await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    const dialog = doc.querySelector("#miniShareConfirm");
    return {
      title: doc.querySelector("#miniShareConfirmTitle")?.textContent?.trim() ?? "",
      text: dialog?.textContent ?? "",
      active: doc.activeElement?.id ?? "",
    };
  });
  expect(shareConfirm.title).toBe("Share your screen?");
  expect(shareConfirm.text).toContain(
    "Mini mode is open and may be visible on your shared screen."
  );
  expect(shareConfirm.active).toBe("miniShareConfirmStart");
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    doc
      .querySelector("#miniShareConfirmStart")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = (window as unknown as { documentPictureInPicture?: { window?: Window } })
          .documentPictureInPicture?.window?.document;
        return {
          confirm: !!doc?.querySelector("#miniShareConfirm"),
          active: doc?.activeElement?.id ?? "",
        };
      })
    )
    .toEqual({ confirm: false, active: "miniShareBtn" });

  // DND toggle persists as presence state.
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    (doc.querySelector("#miniDnd") as HTMLButtonElement).click();
  });
  await expect.poll(async () => (await pipSnapshot(page))?.dndPressed).toBe("true");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { meStatus?: string };
        };
        return h?.state?.meStatus ?? "";
      })
    )
    .toBe("dnd");
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    (doc.querySelector("#miniDnd") as HTMLButtonElement).click();
  });
  await expect.poll(async () => (await pipSnapshot(page))?.dndPressed).toBe("false");

  // 1-click Share from the dock still shows the Mini mode privacy warning,
  // starts capture through the existing flow, and lets Alt+S stop it from the
  // PiP window.
  await page.click("#dockShareBtn");
  await expect(page.locator("#shareStartPopover")).toBeVisible();
  await expect(page.locator("#shareMiniWarning")).toContainText(
    "Mini mode is open and may be visible on your shared screen."
  );
  await page.click("#shareStartPrimary");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { shareLive?: boolean };
        };
        return h?.state?.shareLive ?? false;
      })
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = (window as unknown as { documentPictureInPicture?: { window?: Window } })
          .documentPictureInPicture?.window?.document;
        return !!doc?.querySelector("#miniSharing");
      })
    )
    .toBe(true);
  const stopShare = await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    const stop = doc.querySelector("#miniStopShare");
    return {
      title: stop?.getAttribute("title") ?? "",
      shortcut: stop?.getAttribute("aria-keyshortcuts") ?? "",
    };
  });
  expect(stopShare).toEqual({
    title: `Stop sharing your screen — ${keys.share}`,
    shortcut: keys.ariaShare,
  });
  await dispatchPipShortcut(page, "KeyS", "s");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { shareLive?: boolean };
        };
        return h?.state?.shareLive ?? true;
      })
    )
    .toBe(false);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const doc = (window as unknown as { documentPictureInPicture?: { window?: Window } })
          .documentPictureInPicture?.window?.document;
        return !!doc?.querySelector("#miniMicBtn");
      })
    )
    .toBe(true);

  // Return closes the PiP window and focuses back into the main office.
  await page.evaluate(() => {
    const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
      .documentPictureInPicture.window.document;
    (doc.querySelector("#miniReturn") as HTMLButtonElement).click();
  });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !(window as unknown as { documentPictureInPicture?: { window?: unknown } })
            .documentPictureInPicture?.window
      )
    )
    .toBe(true);
  await expect(page.locator("#miniModeBtn")).toHaveAttribute("aria-pressed", "false");
  expect(errors).toEqual([]);
});

test("Main office tooltips and shortcuts use the platform media chord", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  await page.goto(server.baseUrl);
  await waitForVoffice(page);
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  const keys = await shortcutKeys(page);

  await expect
    .poll(() => page.locator("#micBtn").getAttribute("data-tooltip"))
    .toBe(`Unmute microphone — ${keys.mic}`);
  await expect(page.locator("#micBtn")).toHaveAttribute("aria-keyshortcuts", keys.ariaMic);
  await expect(page.locator("#shareBtn")).toHaveAttribute(
    "data-tooltip",
    `Share your screen — ${keys.share}`
  );
  await expect(page.locator("#shareBtn")).toHaveAttribute("aria-keyshortcuts", keys.ariaShare);
  await expect(page.locator("#dockMicBtn")).toHaveAttribute("aria-keyshortcuts", keys.ariaMic);
  await expect(page.locator("#dockShareBtn")).toHaveAttribute("aria-keyshortcuts", keys.ariaShare);
  await expect(page.locator("#dockMicBtn")).toHaveAttribute(
    "title",
    `Muted — press to unmute microphone (${keys.mic})`
  );
  await expect(page.locator("#dockMicCaret")).toHaveAttribute(
    "data-tooltip",
    "Microphone and audio options"
  );
  await expect(page.locator("#dockShareCaret")).toHaveAttribute(
    "data-tooltip",
    "Screen share quality"
  );
  await expect(page.locator("#dockStatusBtn")).toHaveAttribute(
    "data-tooltip",
    "Status: Online — set availability and note"
  );
  await expect(page.locator("#dockChatBtn")).toHaveAttribute("data-tooltip", "Open chat");
  await expect(page.locator("#zoomIn")).toHaveAttribute("data-tooltip", `Zoom in — ${keys.zoomIn}`);
  await expect(page.locator("#zoomOut")).toHaveAttribute(
    "data-tooltip",
    `Zoom out — ${keys.zoomOut}`
  );
  await expect(page.locator("#zoomFit")).toHaveAttribute(
    "data-tooltip",
    `Fit to screen — ${keys.zoomFit}`
  );
  await expect(page.locator("#zoomIn")).toHaveAttribute("aria-keyshortcuts", keys.ariaZoomIn);
  await expect(page.locator("#zoomOut")).toHaveAttribute("aria-keyshortcuts", keys.ariaZoomOut);
  await expect(page.locator("#zoomFit")).toHaveAttribute("aria-keyshortcuts", keys.ariaZoomFit);

  // Every custom tooltip bubble carries a mitered glass diamond caret aimed at
  // the hovered control (self-card above, dock above, zoom dial below), and the
  // self-card caret must clear the legacy 9-slice border-image on .tool::after.
  await page.hover("#micBtn");
  const selfCardTip = await page.evaluate(() => {
    const button = document.getElementById("micBtn")!;
    const bubble = getComputedStyle(button, "::before");
    const caret = getComputedStyle(button, "::after");
    return {
      bubble: bubble.visibility,
      caret: caret.visibility,
      width: caret.width,
      height: caret.height,
      borderRightWidth: caret.borderRightWidth,
      borderBottomWidth: caret.borderBottomWidth,
      borderImageSource: caret.borderImageSource,
      backgroundColor: caret.backgroundColor,
    };
  });
  expect(selfCardTip).toEqual({
    bubble: "visible",
    caret: "visible",
    width: "8px",
    height: "8px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderImageSource: "none",
    backgroundColor: "rgb(20, 22, 30)",
  });

  await page.hover("#dockMicCaret");
  const dockCaretTip = await page.evaluate(() => {
    const button = document.getElementById("dockMicCaret")!;
    const bubble = getComputedStyle(button, "::after");
    const caret = getComputedStyle(button, "::before");
    return {
      bubble: bubble.visibility,
      caret: caret.visibility,
      width: caret.width,
      height: caret.height,
      borderRightWidth: caret.borderRightWidth,
      borderBottomWidth: caret.borderBottomWidth,
      backgroundColor: caret.backgroundColor,
    };
  });
  expect(dockCaretTip).toEqual({
    bubble: "visible",
    caret: "visible",
    width: "8px",
    height: "8px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    backgroundColor: "rgb(20, 22, 30)",
  });

  await page.hover("#dockStatusBtn");
  const dockTip = await page.evaluate(() => {
    const button = document.getElementById("dockStatusBtn")!;
    const bubble = getComputedStyle(button, "::after");
    const caret = getComputedStyle(button, "::before");
    return { bubble: bubble.visibility, caret: caret.visibility };
  });
  expect(dockTip).toEqual({ bubble: "visible", caret: "visible" });

  await page.hover("#zoomIn");
  const zoomTip = await page.evaluate(() => {
    const button = document.getElementById("zoomIn")!;
    const bubble = getComputedStyle(button, "::before");
    const caret = getComputedStyle(button, "::after");
    return {
      bubble: bubble.visibility,
      bubbleImage: bubble.backgroundImage,
      caret: caret.visibility,
      width: caret.width,
      height: caret.height,
      borderLeftWidth: caret.borderLeftWidth,
      borderTopWidth: caret.borderTopWidth,
      backgroundColor: caret.backgroundColor,
    };
  });
  expect(zoomTip).toEqual({
    bubble: "visible",
    bubbleImage: "none",
    caret: "visible",
    width: "8px",
    height: "8px",
    borderLeftWidth: "1px",
    borderTopWidth: "1px",
    backgroundColor: "rgb(20, 22, 30)",
  });
  await page.mouse.move(640, 360);

  // Clear any residual login-input focus so the office-level guards permit the
  // trusted keyboard chords.
  await page.locator("#selfCard").click({ position: { x: 4, y: 4 } });

  const micChord = keys.mac ? "Meta+m" : "Alt+m";
  await page.keyboard.press(micChord);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { micLive?: boolean };
        };
        return h?.state?.micLive ?? false;
      })
    )
    .toBe(true);
  await expect
    .poll(() => page.locator("#micBtn").getAttribute("data-tooltip"))
    .toBe(`Mute microphone — ${keys.mic}`);
  await page.keyboard.press(micChord);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { micLive?: boolean };
        };
        return h?.state?.micLive ?? true;
      })
    )
    .toBe(false);

  const shareChord = keys.mac ? "Meta+s" : "Alt+s";
  await page.keyboard.press(shareChord);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { shareLive?: boolean };
        };
        return h?.state?.shareLive ?? false;
      })
    )
    .toBe(true);
  await expect
    .poll(() => page.locator("#shareBtn").getAttribute("data-tooltip"))
    .toBe(`Stop sharing your screen — ${keys.share}`);
  await page.keyboard.press(shareChord);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          state?: { shareLive?: boolean };
        };
        return h?.state?.shareLive ?? true;
      })
    )
    .toBe(false);

  const zoomState = () =>
    page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { zoomState(): { zoom: number; fit: number; ladder: number[] } };
      };
      return h.scene.zoomState();
    });
  const initialZoom = await zoomState();
  const zoomInChord = keys.mac ? "Meta+Equal" : "Alt+Equal";
  await page.keyboard.press(zoomInChord);
  await expect.poll(async () => (await zoomState()).zoom).toBeGreaterThan(initialZoom.zoom);
  const zoomedIn = await zoomState();
  await page.keyboard.press(keys.mac ? "Meta+Minus" : "Alt+Minus");
  await expect.poll(async () => (await zoomState()).zoom).toBeLessThan(zoomedIn.zoom);
  await page.keyboard.press(keys.mac ? "Meta+Digit0" : "Alt+Digit0");
  await expect
    .poll(async () => {
      const z = await zoomState();
      return Math.abs(z.zoom - z.fit);
    })
    .toBeLessThan(0.001);
  expect(errors).toEqual([]);
});

test("Mini mode member actions route Poke, Mute and Whisper from a PiP roster card", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  const suffix = Math.floor(Math.random() * 900000);
  const bobUser = `minibob${suffix}`;
  const bobPass = "pw-123456";
  expect((await signupViaApi(server.baseUrl, bobUser, bobPass, "Bob Builder")).status).toBe(200);

  await page.goto(server.baseUrl);
  await waitForVoffice(page);
  await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
  const bobContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const bobPage = await bobContext.newPage();
  try {
    await loginViaUi(bobPage, server.baseUrl, bobUser, bobPass);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
              state: { scopeOf: Map<string, Set<string>>; meId: string | null };
            };
            return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
          }),
        { timeout: 20_000 }
      )
      .toBeGreaterThanOrEqual(1);
    await expect(page.locator("#miniModeBtn")).toBeVisible();
    await page.click("#miniModeBtn");
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            !!(window as unknown as { documentPictureInPicture?: { window?: unknown } })
              .documentPictureInPicture?.window
        )
      )
      .toBe(true);
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture?: { window?: Window } })
            .documentPictureInPicture?.window?.document;
          return doc?.querySelectorAll<HTMLButtonElement>(".mini-member").length ?? 0;
        })
      )
      .toBeGreaterThanOrEqual(2);

    const selectBob = async (): Promise<string> => {
      return page.evaluate(() => {
        const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
          .documentPictureInPicture.window.document;
        const card = [...doc.querySelectorAll<HTMLButtonElement>(".mini-member")].find(
          (el) => !el.hasAttribute("aria-disabled")
        );
        if (!card) return "";
        card.click();
        return card.dataset["memberId"] ?? "";
      });
    };
    const bobId = await selectBob();
    expect(bobId).not.toBe("");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return doc.querySelector("#miniMemberActions")?.getAttribute("aria-label") ?? "";
        })
      )
      .toContain("Bob Builder");

    await page.evaluate(() => {
      const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
        .documentPictureInPicture.window.document;
      (doc.querySelector("#miniMemberMute") as HTMLButtonElement).click();
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return doc.querySelector("#miniMemberMute")?.getAttribute("aria-pressed") ?? null;
        })
      )
      .toBe("true");

    await page.evaluate(() => {
      const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
        .documentPictureInPicture.window.document;
      (doc.querySelector("#miniMemberPoke") as HTMLButtonElement).click();
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return {
            actions: !!doc.querySelector("#miniMemberActions"),
            live: doc.querySelector("#miniLive")?.textContent?.trim() ?? "",
          };
        })
      )
      .toEqual({ actions: false, live: "Poked Bob Builder" });

    await selectBob();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return !!doc.querySelector("#miniMemberActions");
        })
      )
      .toBe(true);
    await page.evaluate(() => {
      const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
        .documentPictureInPicture.window.document;
      doc
        .querySelector("#miniMemberPoke")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        );
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return !!doc.querySelector("#miniMemberActions");
        })
      )
      .toBe(false);

    await selectBob();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
            .documentPictureInPicture.window.document;
          return !!doc.querySelector("#miniMemberActions");
        })
      )
      .toBe(true);
    await page.evaluate(() => {
      const doc = (window as unknown as { documentPictureInPicture: { window: Window } })
        .documentPictureInPicture.window.document;
      (doc.querySelector("#miniMemberWhisper") as HTMLButtonElement).click();
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            !(window as unknown as { documentPictureInPicture?: { window?: unknown } })
              .documentPictureInPicture?.window
        )
      )
      .toBe(true);
    await expect(page.locator("#chatLedger")).toBeVisible();
    await expect(page.locator("#whisperToName")).toHaveText("Bob Builder");
    expect(errors).toEqual([]);
  } finally {
    await bobContext.close();
  }
});
