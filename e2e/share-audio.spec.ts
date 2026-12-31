// Browser gate: optional tab/system audio capture is sent over WebRTC on a
// dedicated audio m-line, audible to the remote viewer without local echo,
// locally mutable, cleaned up when the capture audio track ends (video keeps
// sharing), and freed on Stop sharing.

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
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await loginViaUi(page, server.baseUrl, username, password);
  return { page, errors, close: () => context.close() };
}

/** Measure peak RMS of the remote peer's audio sink over ~1s via WebAudio. */
async function remoteRms(page: Page): Promise<{ rms: number; tracks: number; playing: boolean }> {
  return page.evaluate(async () => {
    const el = document.querySelector("audio.remote-audio-sink") as HTMLAudioElement | null;
    const stream = el?.srcObject instanceof MediaStream ? el.srcObject : null;
    if (!el || !stream) return { rms: 0, tracks: 0, playing: false };
    const audioTracks = stream.getAudioTracks();
    const tracks = audioTracks.length;
    if (!tracks) return { rms: 0, tracks: 0, playing: false };
    const Ctx = (window as unknown as { AudioContext: typeof AudioContext }).AudioContext;
    const ctx = new Ctx();
    // A remote peer stream merges the mic m-line and the screen-share audio
    // m-line into one MediaStream. Per the Web Audio spec,
    // createMediaStreamSource(multiTrackStream) analyses only the FIRST
    // audio track, which is the silent/join-muted mic track here — feed each
    // audio track through its own source node into the shared analyser so the
    // measurement covers the actual merged remote audio.
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    for (const track of audioTracks) {
      const node = ctx.createMediaStreamSource(new MediaStream([track]));
      node.connect(analyser);
    }
    analyser.connect(ctx.destination);
    await ctx.resume();
    const data = new Float32Array(analyser.fftSize);
    let max = 0;
    const t0 = el.currentTime;
    for (let i = 0; i < 32; i++) {
      await new Promise((r) => setTimeout(r, 40));
      analyser.getFloatTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      max = Math.max(max, Math.sqrt(sum / data.length));
    }
    const playing = !el.paused && el.currentTime > t0 && el.readyState >= 2;
    await ctx.close();
    return { rms: max, tracks, playing };
  });
}

test("share tab/system audio is audible remotely, muteable locally, and cleaned up on track end/stop", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const userA = `sharea${suffix}`;
  const userB = `shareb${suffix}`;
  const password = "Share-pass-12";
  expect((await signupViaApi(server.baseUrl, userA, password, "Share A")).status).toBe(200);
  expect((await signupViaApi(server.baseUrl, userB, password, "Share B")).status).toBe(200);

  test.setTimeout(120_000);
  const a = await enterOffice(browser, userA, password);
  const b = await enterOffice(browser, userB, password);
  try {
    for (const side of [a, b]) {
      await expect
        .poll(
          () =>
            side.page.evaluate(() => {
              const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
                state: { meId?: string | null; scopeOf: Map<string, Set<string>> };
              };
              return h.state.scopeOf.get(h.state.meId ?? "")?.size ?? 0;
            }),
          { timeout: 15_000 }
        )
        .toBeGreaterThanOrEqual(1);
    }
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-disabled", "false");

    // Simulate a browser whose display capture returns optional audio: wrap
    // getDisplayMedia to attach a synthesized 660Hz tone stream track whenever
    // the caller requests audio. Underlying fake desktop video is unchanged.
    await a.page.evaluate(() => {
      const md = navigator.mediaDevices;
      const realGet = md.getDisplayMedia.bind(md);
      const w = window as unknown as { __shareTone?: { ctx: AudioContext; osc: OscillatorNode } };
      md.getDisplayMedia = (async (constraints?: DisplayMediaStreamOptions) => {
        const askedAudio = !!constraints?.audio;
        const stream = await realGet({
          ...(constraints ?? {}),
          audio: false,
        } as DisplayMediaStreamOptions);
        if (askedAudio) {
          const Ctx = (window as unknown as { AudioContext: typeof AudioContext }).AudioContext;
          const ctx = new Ctx();
          await ctx.resume();
          const osc = ctx.createOscillator();
          osc.type = "sine";
          osc.frequency.value = 660;
          const gain = ctx.createGain();
          gain.gain.value = 0.35;
          const dest = ctx.createMediaStreamDestination();
          osc.connect(gain);
          gain.connect(dest);
          osc.start();
          w.__shareTone = { ctx, osc };
          stream.addTrack(dest.stream.getAudioTracks()[0]);
        }
        return stream;
      }) as typeof md.getDisplayMedia;
    });

    await a.page.click("#dockShareBtn");
    await expect(a.page.locator("#sharePreview")).toBeVisible();
    await expect(a.page.locator("#dockShareAudioBtn")).toBeEnabled();
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute(
      "aria-label",
      "Mute screen audio"
    );

    // No local echo: the sharer's preview is muted, the captured share stream
    // is never assigned to a playback element, and the sharer's own output
    // stays silent while the remote hears the tone.
    expect(
      await a.page.evaluate(() => {
        const preview = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
        const local = preview.srcObject as MediaStream | null;
        const audios = [...document.querySelectorAll("audio")];
        return {
          previewMuted: preview.muted,
          localAttachedToAudio: audios.some((el) => (el as HTMLAudioElement).srcObject === local),
        };
      })
    ).toEqual({ previewMuted: true, localAttachedToAudio: false });

    // Remote side sees the presenter + starts hearing the share-audio tone.
    await expect(b.page.locator("#presenterStage")).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => (await remoteRms(b.page)).rms, { timeout: 25_000 })
      .toBeGreaterThan(0.02);
    const loud = await remoteRms(b.page);
    expect(loud.tracks).toBeGreaterThanOrEqual(1);
    expect(loud.playing).toBe(true);
    const localLeak = await remoteRms(a.page);
    expect(localLeak.rms).toBeLessThan(0.02);

    // Mute locally: remote tone drops to near-silence, UI reflects mute state.
    await a.page.click("#dockShareAudioBtn");
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute(
      "aria-label",
      "Unmute screen audio"
    );
    await a.page.waitForTimeout(500);
    await expect
      .poll(async () => (await remoteRms(b.page)).rms, { timeout: 15_000 })
      .toBeLessThan(0.015);

    // Unmute: remote hears the tone again without renegotiating or toggling share.
    await a.page.click("#dockShareAudioBtn");
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute("aria-pressed", "false");
    await a.page.waitForTimeout(400);
    await expect
      .poll(async () => (await remoteRms(b.page)).rms, { timeout: 15_000 })
      .toBeGreaterThan(0.02);
    await expect(b.page.locator("#presenterStage")).toBeVisible();

    // Native end of the share-audio track: sender detaches it, video keeps
    // sharing, UI drops to "No audio" with an explanatory notice, and
    // the remote hears silence while the screen video continues.
    await a.page.evaluate(() => {
      const v = document.getElementById("sharePreviewVideo") as HTMLVideoElement;
      const stream = v.srcObject as MediaStream | null;
      const track = stream?.getAudioTracks()[0];
      track?.dispatchEvent(new Event("ended"));
    });
    await expect(a.page.locator("#dockShareAudioBtn")).toBeDisabled();
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute(
      "aria-label",
      "No shared audio"
    );
    await expect(a.page.locator("#dockShareAudioBtn")).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("#toasts")).toContainText(
      "Screen audio ended — video is still sharing"
    );
    await expect(b.page.locator("#presenterStage")).toBeVisible();
    await expect
      .poll(() =>
        b.page.evaluate(() => {
          const v = document.getElementById("presenterVideo") as HTMLVideoElement | null;
          return v?.srcObject instanceof MediaStream && v.videoWidth > 0;
        })
      )
      .toBe(true);
    await a.page.waitForTimeout(500);
    await expect
      .poll(async () => (await remoteRms(b.page)).rms, { timeout: 15_000 })
      .toBeLessThan(0.012);

    // Stop sharing after audio loss tears down the still-active video cleanly.
    await a.page.click("#shareStop");
    await expect(a.page.locator("#sharePreview")).toHaveClass(/is-hidden/);
    await expect(a.page.locator("#shareBtn")).toHaveAttribute("aria-pressed", "false");
    await a.page.evaluate(() => {
      const w = window as unknown as { __shareTone?: { ctx: AudioContext; osc: OscillatorNode } };
      w.__shareTone?.osc.stop();
      void w.__shareTone?.ctx.close();
    });
    await expect(b.page.locator("#presenterStage")).toHaveClass(/is-hidden/);
    await expect
      .poll(() =>
        b.page.evaluate(
          () => (document.getElementById("presenterVideo") as HTMLVideoElement).srcObject
        )
      )
      .toBeNull();
    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
  } finally {
    await a.close();
    await b.close();
  }
});
