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
): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, username, password);
  expect(errors).toEqual([]);
  return { page, close: () => context.close() };
}

test("shared-spawn region scope unlocks mic; remote audio sinks are attached and audible; share has a real preview", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `voicea${suffix}`;
  const userB = `voiceb${suffix}`;
  const password = "Voice-pass-12";
  expect((await signupViaApi(server.baseUrl, userA, password, "Voice A")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, "Voice B")).status).toBe(200);

  test.setTimeout(120_000);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    // Both join at the office spawn inside the wall-less West Lounge Region;
    // the server region cohort pushes scope membership, unlocking mic/share.
    await expect
      .poll(async () =>
        a.page.evaluate(
          () =>
            !document.getElementById("micBtn")!.hasAttribute("aria-disabled") ||
            document.getElementById("micBtn")!.getAttribute("aria-disabled") === "false"
        )
      )
      .toBe(true);
    await expect
      .poll(async () =>
        b.page.evaluate(
          () => document.getElementById("micBtn")!.getAttribute("aria-disabled") === "false"
        )
      )
      .toBe(true);

    await a.page.click("#micBtn");
    await b.page.click("#micBtn");
    await expect(a.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(b.page.locator("#micBtn")).toHaveAttribute("aria-pressed", "true");

    // MEDIA-1: remote tracks must be attached to real playback elements.
    await expect
      .poll(
        async () =>
          a.page.evaluate(
            () =>
              [...document.querySelectorAll("audio.remote-audio-sink")].filter((el) => {
                const s = (el as HTMLAudioElement).srcObject;
                return s instanceof MediaStream && s.getAudioTracks().length > 0;
              }).length
          ),
        { timeout: 20000 }
      )
      .toBeGreaterThanOrEqual(1);
    await expect
      .poll(
        async () =>
          b.page.evaluate(
            () =>
              [...document.querySelectorAll("audio.remote-audio-sink")].filter((el) => {
                const s = (el as HTMLAudioElement).srcObject;
                return s instanceof MediaStream && s.getAudioTracks().length > 0;
              }).length
          ),
        { timeout: 20000 }
      )
      .toBeGreaterThanOrEqual(1);

    // Wait until the negotiated remote track is actually receiving RTP
    // (ontrack attaches the sink earlier, while the track is still muted).
    await expect
      .poll(
        async () =>
          a.page.evaluate(() => {
            const el = document.querySelector("audio.remote-audio-sink") as HTMLAudioElement | null;
            const tracks = (el?.srcObject as MediaStream | null)?.getAudioTracks() ?? [];
            return tracks.length > 0 && tracks.every((t) => !t.muted && t.readyState === "live");
          }),
        { timeout: 20000 }
      )
      .toBe(true);
    // Audible proof: analyse the remote media element with WebAudio and see
    // non-zero waveform energy (fake mic generates a tone).
    const audioProof = await a.page.evaluate(async () => {
      const el = document.querySelector("audio.remote-audio-sink") as HTMLAudioElement | null;
      const stream = el?.srcObject instanceof MediaStream ? el.srcObject : null;
      if (!el || !stream) return { rms: 0, playing: false };
      // Analyse the remote MediaStream that feeds the playback sink; the
      // media-element output itself isn't observable in headless Chrome.
      const Ctx = (window as unknown as { AudioContext: typeof AudioContext }).AudioContext;
      const ctx = new Ctx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      await ctx.resume();
      const data = new Float32Array(analyser.fftSize);
      let max = 0;
      const t0 = el.currentTime;
      for (let i = 0; i < 45; i++) {
        await new Promise((r) => setTimeout(r, 40));
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += v * v;
        max = Math.max(max, Math.sqrt(sum / data.length));
      }
      const playing = !el.paused && el.currentTime > t0 && el.readyState >= 2;
      await ctx.close();
      return { rms: max, playing };
    });
    expect(audioProof.playing, "remote audio element is actively playing its stream").toBe(true);
    expect(
      audioProof.rms,
      "remote audio waveform RMS should be audible (> 0.0005)"
    ).toBeGreaterThan(0.0005);

    // Let the audio negotiation settle to stable before starting a share
    // renegotiation (a racing renewal offer can otherwise collide with it).
    await expect
      .poll(async () => {
        const states = await Promise.all(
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
        );
        return states.every(Boolean);
      })
      .toBe(true);

    // Screen share: local muted preview + remote presenter panel with a live
    // decoded video track.
    const started = await a.page.evaluate(async () => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        media: { setShare(on: boolean): Promise<boolean> };
      };
      return await handle.media.setShare(true);
    });
    expect(started).toBe(true);
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect
      .poll(async () =>
        a.page.evaluate(() => {
          const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement | null;
          return v?.srcObject instanceof MediaStream && v.videoWidth > 0;
        })
      )
      .toBe(true);
    await expect
      .poll(
        async () =>
          b.page.evaluate(() => {
            const stage = document.getElementById("presenterStage");
            const v = document.getElementById("presenterVideo") as HTMLVideoElement | null;
            return (
              !!stage &&
              !stage.classList.contains("is-hidden") &&
              v?.srcObject instanceof MediaStream &&
              (v.srcObject as MediaStream).getVideoTracks().length > 0
            );
          }),
        { timeout: 20000 }
      )
      .toBe(true);
    expect(
      await b.page.evaluate(() => ({
        owned: !!document.querySelector("app-root app-presenter-stage #presenterStage"),
        staticInOffice: !!document.querySelector("#office #presenterStage"),
        videoOwned: !!document.querySelector("app-root app-presenter-stage #presenterVideo"),
      }))
    ).toEqual({ owned: true, staticInOffice: false, videoOwned: true });
    await expect
      .poll(async () =>
        b.page.evaluate(
          () => (document.getElementById("presenterVideo") as HTMLVideoElement).videoWidth > 0
        )
      )
      .toBe(true);

    // Stop share → both surfaces clean up and detach srcObject.
    await a.page.evaluate(async () => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        media: { setShare(on: boolean): Promise<boolean> };
      };
      await handle.media.setShare(false);
    });
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect
      .poll(async () =>
        b.page.evaluate(() =>
          document.getElementById("presenterStage")!.classList.contains("is-hidden")
        )
      )
      .toBe(true);
    expect(
      await b.page.evaluate(
        () => (document.getElementById("presenterVideo") as HTMLVideoElement).srcObject
      )
    ).toBeNull();

    // The diorama avatar tag is a focusable DOM-button proxy; Enter
    // opens the shared avatar menu, Escape closes and restores focus to it.
    const peerTag = a.page.locator('.avatar-tag[role="button"]').first();
    await peerTag.focus();
    await a.page.keyboard.press("Enter");
    await expect(a.page.locator("#avMenu")).toBeVisible();
    expect(
      await a.page.evaluate(() => ({
        inMenu: document.getElementById("avMenu")!.contains(document.activeElement),
        angularOwned: !!document.querySelector("app-root app-avatar-menu #avMenu"),
      }))
    ).toEqual({ inMenu: true, angularOwned: true });
    await a.page.keyboard.press("Escape");
    await expect(a.page.locator("#avMenu")).toHaveClass(/is-hidden/);
    expect(
      await a.page.evaluate(
        () =>
          document.activeElement?.getAttribute("role") === "button" &&
          document.activeElement?.classList.contains("avatar-tag")
      )
    ).toBe(true);

    // Whisper from the Angular menu hands off to the chat ledger whisper tab.
    await peerTag.focus();
    await a.page.keyboard.press("Enter");
    await expect(a.page.locator("#avMenu")).toBeVisible();
    await a.page.click("#whisperBtn");
    await expect(a.page.locator("#avMenu")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#chatLedger")).toBeVisible();
    await expect(a.page.locator("#ltab-whisper")).toHaveAttribute("aria-selected", "true");
    await expect(a.page.locator("#whisperTo")).toBeVisible();
    await expect(a.page.locator("#whisperToName")).toHaveText("Voice B");
  } finally {
    await a.close();
    await b.close();
  }
});
