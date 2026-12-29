// Browser gate:
//  listen-only stage speaker queue: a 12-person Large 1 cohort puts the
//    browser user on the listener bench, raises their hand, promotes them
//    when a raw-WS speaker yields, lets them leave the stage, and dissolves
//    the stage when occupancy drops to 10.
//  - noise-suppression / echo-cancellation settings persist, drive microphone
//    capture constraints, and apply live via track constraints.

import { type Browser, expect, type Page, test } from "@playwright/test";
import { WebSocket } from "ws";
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
  // The listen-only stage path requires SFU policy enabled; the fake sidecar
  // URL only supplies policy/grants for this browser/WS protocol test.
  server = await startTestServer({
    VOFFICE_SFU_ENABLED: "true",
    VOFFICE_SFU_URL: "ws://127.0.0.1:7880",
    VOFFICE_SFU_API_URL: "http://127.0.0.1:7880",
    VOFFICE_SFU_API_KEY: "e2e-key",
    VOFFICE_SFU_API_SECRET: "e2e-secret",
  });
});

test.afterAll(async () => {
  await server.stop();
});

interface RawPeer {
  ws: WebSocket;
  id: string;
  frames: Array<Record<string, unknown>>;
}

async function loginCookie(username: string, password: string): Promise<string> {
  const res = await fetch(`${server.baseUrl}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) throw new Error(`login ${username} failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0] ?? "";
  if (!cookie.startsWith("vo_session=")) throw new Error("missing session cookie");
  return cookie;
}

function joinRawPeer(cookie: string, x: number, y: number): Promise<RawPeer> {
  const wsUrl = `${server.baseUrl.replace(/^http/, "ws")}/ws`;
  const ws = new WebSocket(wsUrl, {
    headers: { Cookie: cookie, Origin: server.baseUrl },
  });
  const peer: RawPeer = { ws, id: "", frames: [] };
  return new Promise<RawPeer>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("raw peer join timed out")), 10_000);
    ws.on("open", () => {
      ws.send(JSON.stringify({ v: 1, t: "join", x, y, dir: "right" }));
    });
    ws.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.on("message", (raw) => {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      peer.frames.push(frame);
      if (frame.t === "welcome" && !peer.id) {
        peer.id = String(frame.id ?? "");
        clearTimeout(timer);
        resolve(peer);
      }
    });
  });
}

function latestStage(peer: RawPeer): Record<string, unknown> | null {
  for (let i = peer.frames.length - 1; i >= 0; i--) {
    const f = peer.frames[i];
    if (f?.t === "stage" && typeof f.region === "string") return f;
  }
  return null;
}

async function openBrowserAt(
  browser: Browser,
  username: string,
  password: string,
  x: number,
  y: number
): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(server.baseUrl, { waitUntil: "networkidle" });
  await waitForVoffice(page);
  await page.evaluate(
    ([px, py]) => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number; spawnX: number; spawnY: number };
      };
      h.state.meX = px;
      h.state.meY = py;
      h.state.spawnX = px;
      h.state.spawnY = py;
    },
    [x, y]
  );
  await page.waitForSelector("#loginUser");
  await page.fill("#loginUser", username);
  await page.fill("#loginPass", password);
  await page.click('#loginForm button[type="submit"]');
  await page.waitForFunction(() => {
    const office = document.getElementById("office");
    return !!office && !office.classList.contains("is-hidden");
  });
  return { page, errors, close: () => context.close() };
}

test("listen-only stage: raise hand, queue, speaker yield promotion, leave stage and dissolve", async ({
  browser,
}) => {
  const suffix = Math.floor(Math.random() * 900000);
  const password = "Stage-pass-12";
  const browserUser = `stageu${suffix}`;
  const browserName = "Stage Browser";
  expect((await signupViaApi(server.baseUrl, browserUser, password, browserName)).status).toBe(200);

  // Public signup is throttled to 10 per source IP per 10s: one raw peer
  // reuses the seeded baseline admin account, the rest are fresh signups.
  const rawAccounts: Array<{ username: string; password: string }> = [
    { username: ADMIN_USER, password: ADMIN_PASS },
  ];
  for (let i = 0; i < 9; i++) {
    const username = `stagep${suffix}_${i}`;
    const displayName = `Stage Peer ${i + 1}`;
    expect((await signupViaApi(server.baseUrl, username, password, displayName)).status).toBe(200);
    rawAccounts.push({ username, password });
  }

  test.setTimeout(120_000);
  const peers: RawPeer[] = [];
  let browserSession: Awaited<ReturnType<typeof openBrowserAt>> | null = null;
  try {
    // 10 raw participants occupy free spots across Large 1 (no stage yet: ≤10).
    for (let i = 0; i < rawAccounts.length; i++) {
      const cookie = await loginCookie(rawAccounts[i]!.username, rawAccounts[i]!.password);
      peers.push(await joinRawPeer(cookie, 412 + i * 40, 188));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));

    // The browser user is the 11th occupant: >10 promotes Large 1 to stage.
    browserSession = await openBrowserAt(browser, browserUser, password, 860, 200);
    const page = browserSession.page;
    await expect
      .poll(() => latestStage(peers[0]!), { timeout: 10_000 })
      .toMatchObject({ t: "stage", region: "large1", active: true, max_speakers: 3 });
    const initial = latestStage(peers[0]!);
    const speakers = (initial?.speakers as string[] | undefined) ?? [];
    expect(speakers).toHaveLength(3);
    const speakerPeer = peers.find((p) => speakers.includes(p.id));
    expect(speakerPeer).toBeTruthy();
    const browserIdEarly = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meId: string | null };
      };
      return h.state.meId ?? "";
    });
    expect(browserIdEarly).not.toBe("");
    expect(speakers).not.toContain(browserIdEarly);

    // Browser user (12th arrival) starts as a listen-only listener.
    await expect(page.locator("#voiceLabel")).toHaveText("Listening to stage", {
      timeout: 15_000,
    });
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#toasts")).toContainText("is listen-only");
    await page.click("#voiceToggle");
    const roster = page.locator("#voiceRoster");
    await expect(roster).toBeVisible();
    await expect(roster.locator(".voice-roster-title")).toHaveText("Listen-only stage · large1");
    await expect(roster.locator(".voice-roster-count")).toHaveText("3 on stage · 8 listening");
    await expect(roster.locator("#voiceStage")).toBeVisible();
    await expect(roster.locator(".stage-speaker")).toHaveCount(3);
    await expect(roster.locator(".stage-speaker").first()).toContainText("Speaker");
    await expect(roster.locator("#voiceStageQueueEmpty")).toContainText(
      "No one is waiting to speak."
    );
    await expect(page.locator("#micBtn")).toHaveAttribute(
      "aria-label",
      "Microphone locked on listen-only stage"
    );
    await expect(page.locator("#shareBtn")).toHaveAttribute("aria-disabled", "true");

    const meId = await page.evaluate(() => {
      const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meId: string | null };
      };
      return h.state.meId ?? "";
    });
    expect(meId).not.toBe("");

    // Raise hand: queue shows the browser user at #1 and the server broadcasts it.
    await page.click("#raiseHandBtn");
    await expect(page.locator("#voiceStageQueueStatus")).toContainText(
      "You're #1 in line for the stage."
    );
    await expect(page.locator(".voice-stage-queue-item.is-me")).toContainText(browserName);
    await expect(page.locator("#cancelHandBtn")).toBeVisible();
    await expect(page.locator("#raiseHandBtn")).toHaveCount(0);
    await expect
      .poll(() => latestStage(peers[0]!).queue as string[] | undefined, { timeout: 10_000 })
      .toContain(meId);

    // A current stage speaker yields → the queued listener is promoted.
    speakerPeer!.ws.send(JSON.stringify({ v: 1, t: "stage", action: "yield" }));
    await expect(page.locator("#voiceLabel")).toHaveText("On stage", { timeout: 10_000 });
    await expect(page.locator("#yieldStageBtn")).toBeVisible();
    await expect(page.locator("#raiseHandBtn")).toHaveCount(0);
    await expect(page.locator(".stage-speaker.is-me")).toContainText(browserName);
    await expect(page.locator(".stage-speaker.is-me")).toContainText("Speaker");
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-disabled", "false");
    await expect(page.locator("#voiceStageSpeakers")).toBeVisible();

    // The promoted speaker can leave the stage; another listener takes the seat.
    await page.click("#yieldStageBtn");
    await expect(page.locator("#voiceLabel")).toHaveText("Listening to stage", { timeout: 10_000 });
    await expect(page.locator("#raiseHandBtn")).toBeVisible();
    await expect(page.locator("#yieldStageBtn")).toHaveCount(0);
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-disabled", "true");

    // Dropping occupancy from 11 to 10 dissolves the stage back to active voice.
    peers[9]!.ws.close();
    await expect(page.locator("#voiceStage")).toHaveCount(0, { timeout: 10_000 });
    await expect(roster.locator(".voice-roster-title")).toHaveText("In voice · large1");
    await expect(page.locator("#voiceLabel")).toContainText("In voice", { timeout: 10_000 });
    await expect(page.locator("#micBtn")).toHaveAttribute("aria-disabled", "false");
    await expect(page.locator("#raiseHandBtn")).toHaveCount(0);

    expect(browserSession.errors).toEqual([]);
  } finally {
    for (const peer of peers) {
      try {
        peer.ws.close();
      } catch {
        // already closed
      }
    }
    if (browserSession) await browserSession.close();
  }
});

test("noise suppression and echo cancellation settings persist, constrain capture and apply live", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w["__gumAudioCalls"] = [];
    w["__applyConstraintsCalls"] = [];
    const md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === "function") {
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = (constraints?: MediaStreamConstraints) => {
        (w["__gumAudioCalls"] as unknown[]).push(constraints?.audio ?? null);
        return orig(constraints);
      };
    }
    const proto = window.MediaStreamTrack?.prototype;
    if (proto && typeof proto.applyConstraints === "function") {
      const orig = proto.applyConstraints;
      proto.applyConstraints = function (constraints?: MediaTrackConstraints) {
        (w["__applyConstraintsCalls"] as unknown[]).push(constraints ?? null);
        return orig.call(this, constraints);
      };
    }
  });
  try {
    // Reuse the seeded admin account (the shared test server's signup IP
    // throttle is already spent by the 10-account stage test above).
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const h = (window as unknown as Record<string, unknown>)["__voffice"] as {
            conn: { isLive?: () => boolean };
          };
          return h.conn.isLive?.() === true;
        })
      )
      .toBe(true);

    await page.click("#audioBtn");
    const modal = page.locator("#audioModal");
    await expect(modal).toBeVisible();
    await expect(page.locator("#audioNoiseSuppression")).toBeChecked();
    await expect(page.locator("#audioEchoCancellation")).toBeChecked();
    await expect(page.locator("#audioNoiseState")).toHaveText("On");
    await expect(page.locator("#audioEchoState")).toHaveText("On");

    await page.uncheck("#audioNoiseSuppression");
    await expect(page.locator("#audioNoiseState")).toHaveText("Off");
    await page.uncheck("#audioEchoCancellation");
    await expect(page.locator("#audioEchoState")).toHaveText("Off");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const raw = localStorage.getItem("voffice.audio-prefs.v1");
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
          return parsed ? { noise: parsed.noiseSuppression, echo: parsed.echoCancellation } : null;
        })
      )
      .toEqual({ noise: false, echo: false });
    await page.click("#audioDone");
    await expect(modal).toBeHidden();

    // Acquiring the mic uses the persisted processing constraints.
    await page.click("#micBtn");
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              (
                (window as unknown as Record<string, unknown>)["__voffice"] as {
                  state: { micLive: boolean };
                }
              ).state.micLive
          ),
        { timeout: 15_000 }
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const calls = (window as unknown as Record<string, unknown>)["__gumAudioCalls"] as Array<
            Record<string, unknown>
          >;
          return calls.at(-1) ?? null;
        })
      )
      .toMatchObject({ echoCancellation: false, noiseSuppression: false });

    // Turning them back on while live invokes applyConstraints.
    await page.click("#audioBtn");
    await expect(modal).toBeVisible();
    await page.check("#audioNoiseSuppression");
    await expect(page.locator("#audioNoiseState")).toHaveText("On");
    await page.check("#audioEchoCancellation");
    await expect(page.locator("#audioEchoState")).toHaveText("On");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const calls = (window as unknown as Record<string, unknown>)[
            "__applyConstraintsCalls"
          ] as Array<Record<string, unknown>>;
          return calls.at(-1) ?? null;
        })
      )
      .toMatchObject({ echoCancellation: true, noiseSuppression: true });
    await page.click("#audioDone");
    await expect(modal).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
