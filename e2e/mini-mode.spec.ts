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

  // 1-click Share switches to the confirmation popover with the Mini mode
  // screen-capture privacy warning while the PiP window is open.
  await page.click("#dockShareBtn");
  await expect(page.locator("#shareStartPopover")).toBeVisible();
  await expect(page.locator("#shareMiniWarning")).toContainText(
    "Mini mode is open and may be visible on your shared screen."
  );
  await page.click("#shareStartCancel");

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
