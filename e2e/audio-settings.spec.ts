// Audio settings, working preferences and push-to-talk.
// Two fake-media contexts join the West Lounge: the audio dialog exposes the
// mic device picker, PTT mode, output volume, chime toggle and meter; values
// persist to localStorage; Space is ignored while typing but transmits an
// audible fake-mic tone while held (remote WebAudio RMS) and drops to silence
// on release; chime-off suppresses poke chirps while chime-on plays them.
// Per-peer volume/mute in the avatar menu persists too.

import { type Browser, expect, type Page, test } from "@playwright/test";
import { loginViaUi, signupViaApi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

type VofficeHandle = {
  conn: { sendPoke(target: string): void };
  state: {
    meId: string | null;
    micLive: boolean;
    scopeOf: Map<string, Set<string>>;
    participants: Map<string, { id: string; name: string; mic: boolean }>;
  };
  media: { micLevel(): number };
};

async function enterOffice(
  browser: Browser,
  username: string,
  password: string
): Promise<{ page: Page; context: Awaited<ReturnType<Browser["newContext"]>> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w["__chimeStarts"] = 0;
    const Ctx = w["AudioContext"] as (new () => AudioContext) | undefined;
    if (!Ctx) return;
    const original = Ctx.prototype.createOscillator;
    Ctx.prototype.createOscillator = function (this: AudioContext) {
      const osc = original.call(this);
      const start = osc.start.bind(osc);
      osc.start = (...args: Parameters<OscillatorNode["start"]>) => {
        w["__chimeStarts"] = ((w["__chimeStarts"] as number) | 0) + 1;
        return start(...args);
      };
      return osc;
    };
  });
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, context };
}

async function remoteRms(page: Page, durationMs: number): Promise<number> {
  return await page.evaluate(async (duration) => {
    const el = document.querySelector("audio.remote-audio-sink") as HTMLAudioElement | null;
    const stream = el?.srcObject instanceof MediaStream ? el.srcObject : null;
    if (!el || !stream) return 0;
    const Ctx = (window as unknown as Record<string, unknown>)[
      "AudioContext"
    ] as typeof AudioContext;
    const ctx = new Ctx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    await ctx.resume();
    const data = new Float32Array(analyser.fftSize);
    const deadline = performance.now() + duration;
    let max = 0;
    while (performance.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      max = Math.max(max, Math.sqrt(sum / data.length));
    }
    await ctx.close();
    return max;
  }, durationMs);
}

async function pokeByName(from: Page, toName: string): Promise<string> {
  return await from.evaluate((targetName) => {
    const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
    const target = [...h.state.participants.values()].find((p) => p.name === targetName);
    if (!target) return "";
    h.conn.sendPoke(target.id);
    return target.id;
  }, toName);
}

test("audio settings persist; PTT is silent until held and ignored while typing; chime toggle and per-peer controls work", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `audioa${suffix}`;
  const userB = `audiob${suffix}`;
  const password = "Audio-pass-12";
  const nameA = "Audio A";
  const nameB = "Audio B";
  expect((await signupViaApi(server.baseUrl, userA, password, nameA)).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, nameB)).status).toBe(200);

  test.setTimeout(120_004);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    const live = (page: Page) =>
      page.evaluate(() => {
        const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
          conn?: { isLive?: () => boolean };
        };
        return h.conn?.isLive?.() === true;
      });
    await expect.poll(() => live(a.page), { timeout: 15000 }).toBe(true);
    await expect.poll(() => live(b.page), { timeout: 15000 }).toBe(true);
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

    // -- audio settings panel --------------------------------------------
    await a.page.click("#audioBtn");
    const modal = a.page.locator("#audioModal");
    await expect(modal).toBeVisible();
    await expect(a.page.locator("#audioTitle")).toHaveText("Audio settings");
    await expect(a.page.locator("#closeAudio")).toBeFocused();

    await expect
      .poll(
        () =>
          a.page.evaluate(
            () => (document.getElementById("audioDevice") as HTMLSelectElement).options.length
          ),
        { timeout: 10000 }
      )
      .toBeGreaterThanOrEqual(2);
    const firstDevice = await a.page.evaluate(() => {
      const sel = document.getElementById("audioDevice") as HTMLSelectElement;
      return [...sel.options].map((o) => o.value).find((v) => v !== "") ?? "";
    });
    expect(firstDevice).not.toBe("");
    await a.page.selectOption("#audioDevice", firstDevice);
    await expect
      .poll(() =>
        a.page.evaluate(() => {
          const raw = localStorage.getItem("voffice.audio-prefs.v1");
          return raw ? JSON.parse(raw).inputDeviceId : null;
        })
      )
      .toBe(firstDevice);

    await a.page.click("#micModePtt");
    await expect(a.page.locator("#micModePtt")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#micModeToggle")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#pttHint")).toHaveClass(/active/);
    await expect(a.page.locator("#pttKey")).toHaveText("Space");

    await a.page.evaluate(() => {
      const input = document.getElementById("audioOutput") as HTMLInputElement;
      input.value = "65";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(a.page.locator("#audioOutputValue")).toHaveText("65%");

    await a.page.uncheck("#audioChime");
    await expect(a.page.locator("#audioChimeState")).toHaveText("Off");
    await expect(a.page.locator("#micMeter")).toHaveAttribute("aria-valuenow", "0");
    await expect(a.page.locator("#micModePtt")).toBeVisible();
    const persisted = await a.page.evaluate(() => {
      const raw = localStorage.getItem("voffice.audio-prefs.v1");
      return raw ? JSON.parse(raw) : null;
    });
    expect(persisted).toMatchObject({
      version: 1,
      pttEnabled: true,
      chimeEnabled: false,
      outputVolume: 0.65,
      inputDeviceId: firstDevice,
    });

    await a.page.click("#audioDone");
    await expect(modal).toBeHidden();
    await expect(a.page.locator("#audioBtn")).toBeFocused();

    // -- chime off suppresses pokes --------------------------------------
    await a.page.evaluate(() => {
      (window as unknown as Record<string, unknown>)["__chimeStarts"] = 0;
    });
    expect(await pokeByName(b.page, nameA)).not.toBe("");
    await expect(a.page.locator("#toasts")).toContainText("poked you");
    expect(
      await a.page.evaluate(
        () => (window as unknown as Record<string, unknown>)["__chimeStarts"] as number
      )
    ).toBe(0);

    // -- PTT ignored while typing in chat --------------------------------
    await a.page.click("#chatBubble");
    await expect(a.page.locator("#chatLedger")).toBeVisible();
    await expect(a.page.locator("#chatInput")).toBeEnabled();
    await a.page.locator("#chatInput").focus();
    const focusInfo = await a.page.evaluate(() => ({
      id: document.activeElement?.id ?? "",
      tag: document.activeElement?.tagName ?? "",
      disabled: (document.getElementById("chatInput") as HTMLInputElement | null)?.disabled,
    }));
    expect(focusInfo).toEqual({ id: "chatInput", tag: "INPUT", disabled: false });
    await a.page.keyboard.down("Space");
    await a.page.keyboard.up("Space");
    await expect(a.page.locator("#chatInput")).toHaveValue(" ");
    expect(
      await a.page.evaluate(
        () =>
          ((window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle).state
            .micLive
      )
    ).toBe(false);

    await a.page.keyboard.press("Escape"); // collapse ledger, focus bubble
    await expect(a.page.locator("#chatLedger")).toBeHidden();
    await a.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

    // -- PTT hold transmits an audible tone; release silences -------------
    await a.page.keyboard.down("Space");
    await expect
      .poll(
        () =>
          a.page.evaluate(
            () =>
              ((window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle).state
                .micLive
          ),
        { timeout: 10000 }
      )
      .toBe(true);
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(
        () =>
          b.page.evaluate(() => {
            const el = document.querySelector("audio.remote-audio-sink") as HTMLAudioElement | null;
            const tracks = (el?.srcObject as MediaStream | null)?.getAudioTracks() ?? [];
            return tracks.length > 0 && tracks.every((t) => !t.muted && t.readyState === "live");
          }),
        { timeout: 20000 }
      )
      .toBe(true);
    await expect
      .poll(() =>
        Promise.all(
          [a.page, b.page].map((p) =>
            p.evaluate(() => {
              const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
                media: { peers?: Map<string, RTCPeerConnection> };
              };
              return [...(h.media.peers?.values() ?? [])].every(
                (pc) => pc.connectionState === "connected" && pc.signalingState === "stable"
              );
            })
          )
        ).then((states) => states.every(Boolean))
      )
      .toBe(true);
    const audibleRms = await remoteRms(b.page, 500);
    expect(audibleRms, "held PTT transmits the fake-mic tone").toBeGreaterThan(0.0005);
    await expect
      .poll(
        () =>
          a.page.evaluate(() =>
            (
              (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle
            ).media.micLevel()
          ),
        { timeout: 5000 }
      )
      .toBeGreaterThan(0);

    await a.page.keyboard.up("Space");
    await expect
      .poll(
        () =>
          a.page.evaluate(
            () =>
              ((window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle).state
                .micLive
          ),
        { timeout: 10000 }
      )
      .toBe(false);
    await a.page.waitForTimeout(300);
    const silentRms = await remoteRms(b.page, 400);
    expect(silentRms, "releasing PTT silences the remote stream").toBeLessThan(0.0005);
    expect(silentRms).toBeLessThan(audibleRms * 0.1);

    // -- re-enable chimes + verify persistence hydration ------------------
    await a.page.click("#audioBtn");
    await expect(modal).toBeVisible();
    await expect(a.page.locator("#micModePtt")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#audioChime")).not.toBeChecked();
    await expect(a.page.locator("#audioDevice")).toHaveValue(firstDevice);
    await expect(a.page.locator("#audioOutputValue")).toHaveText("65%");
    await a.page.check("#audioChime");
    await expect(a.page.locator("#audioChimeState")).toHaveText("On");
    await a.page.click("#audioDone");
    await expect(modal).toBeHidden();

    await a.page.evaluate(() => {
      (window as unknown as Record<string, unknown>)["__chimeStarts"] = 0;
    });
    await pokeByName(b.page, nameA);
    await expect
      .poll(() =>
        a.page.evaluate(
          () => (window as unknown as Record<string, unknown>)["__chimeStarts"] as number
        )
      )
      .toBeGreaterThan(0);
    expect(
      await a.page.evaluate(() => {
        const raw = localStorage.getItem("voffice.audio-prefs.v1");
        return raw ? JSON.parse(raw).chimeEnabled : null;
      })
    ).toBe(true);

    // -- per-peer volume/mute in the avatar menu --------------------------
    const bId = await a.page.evaluate((targetName) => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as VofficeHandle;
      return [...h.state.participants.values()].find((p) => p.name === targetName)?.id ?? "";
    }, nameB);
    expect(bId).not.toBe("");
    await a.page.locator('.avatar-tag[role="button"]').first().focus();
    await a.page.keyboard.press("Enter");
    await expect(a.page.locator("#avMenu")).toBeVisible();
    await expect(a.page.locator("#avPeerVolume")).toBeVisible();
    await expect(a.page.locator("#avPeerVolumeValue")).toHaveText("100%");
    await a.page.evaluate(() => {
      const input = document.getElementById("avPeerVolume") as HTMLInputElement;
      input.value = "40";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(a.page.locator("#avPeerVolumeValue")).toHaveText("40%");
    await a.page.click("#avPeerMute");
    await expect(a.page.locator("#avPeerMute")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#avPeerMute")).toHaveText("Unmute");
    const peerPrefs = await a.page.evaluate(() => {
      const raw = localStorage.getItem("voffice.audio-prefs.v1");
      return raw ? JSON.parse(raw) : null;
    });
    expect(peerPrefs.peerVolumes[bId]).toBeCloseTo(0.4, 5);
    expect(peerPrefs.peerMuted).toContain(bId);
    await a.page.keyboard.press("Escape");
    await expect(a.page.locator("#avMenu")).toBeHidden();
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
