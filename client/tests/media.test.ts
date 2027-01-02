// Media (media.ts) — the WebRTC mesh boundary, driven with stubbed
// RTCPeerConnection + mediaDevices (the FakeWS pattern from connection.test).
// Asserts: setMic adds tracks + reports state, forceMute stops tracks,
// teardown closes peers, onScopeJoined dials only new peers, onAnswer with
// no pending PC is ignored, onIce swallows garbage.

import { describe, expect, test, vi, beforeEach } from "vitest";
import { Media } from "../src/media";
import type { Connection } from "../src/connection";

class FakeTrack {
  kind: string;
  enabled = true;
  stopped = false;
  readyState = "live";
  constraintsCalls: MediaTrackConstraints[] = [];
  private listeners = new Map<string, Array<() => void>>();
  constructor(kind: string) {
    this.kind = kind;
  }
  stop(): void {
    this.stopped = true;
    this.readyState = "ended";
  }
  async applyConstraints(constraints: MediaTrackConstraints): Promise<void> {
    this.constraintsCalls.push(constraints);
  }
  addEventListener(type: string, cb: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }
  emit(type: string): void {
    for (const cb of this.listeners.get(type) ?? []) cb();
  }
}

class FakeStream {
  tracks: FakeTrack[] = [];
  constructor(kinds: string[]) {
    this.tracks = kinds.map((k) => new FakeTrack(k));
  }
  getTracks(): FakeTrack[] {
    return this.tracks;
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((t) => t.kind === "video");
  }
  removeTrack(t: FakeTrack): void {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
}

class FakePC {
  static instances: FakePC[] = [];
  config: { iceServers?: unknown[] } | undefined;
  senders: Array<{ track: FakeTrack | null; replaceTrack: (t: FakeTrack | null) => Promise<void> }> = [];
  closed = false;
  remoteDescription: unknown = null;
  signalingState = "stable";
  connectionState = "connected";
  localDesc: unknown = null;
  localDescs: unknown[] = [];
  transceivers: string[] = [];
  iceCandidates: unknown[] = [];
  failOffer = 0; // >0: createOffer throws that many times before succeeding
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  constructor(config?: { iceServers?: unknown[] }) {
    this.config = config;
    FakePC.instances.push(this);
  }
  addTrack(t: FakeTrack): void {
    const sender = {
      track: t as FakeTrack | null,
      replaceTrack: async (next: FakeTrack | null) => {
        sender.track = next;
      },
    };
    this.senders.push(sender);
  }
  getSenders(): Array<{ track: FakeTrack | null; replaceTrack: (t: FakeTrack | null) => Promise<void> }> {
    return this.senders;
  }
  addTransceiver(kind: unknown): void {
    if (typeof kind === "string") this.transceivers.push(kind);
  }
  async createOffer(): Promise<{ sdp: string }> {
    if (this.failOffer > 0) {
      this.failOffer--;
      throw new Error("createOffer failed");
    }
    return { sdp: "offer-sdp" };
  }
  async createAnswer(): Promise<{ sdp: string }> {
    return { sdp: "answer-sdp" };
  }
  async setLocalDescription(d: unknown): Promise<void> {
    this.localDesc = d;
    this.localDescs.push(d);
  }
  async setRemoteDescription(d: unknown): Promise<void> {
    this.remoteDescription = d;
  }
  async addIceCandidate(c: unknown): Promise<void> {
    this.iceCandidates.push(c);
  }
  close(): void {
    this.closed = true;
  }
}

beforeEach(() => {
  FakePC.instances = [];
  (globalThis as Record<string, unknown>).RTCPeerConnection = FakePC;
  (globalThis as Record<string, unknown>).RTCSessionDescription = class {
    type: string;
    sdp: string;
    constructor(d: { type: string; sdp: string }) {
      this.type = d.type;
      this.sdp = d.sdp;
    }
  };
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
      getDisplayMedia: vi.fn(async () => new FakeStream(["video"])),
    },
  });
});

const makeMedia = (meId = "aaa") => {
  const sent: string[] = [];
  const conn = {
    // me < "p1"/"p2" → the smaller side dials under the arbitration rule
    state: { meId, scopeOf: new Map<string, Set<string>>() },
    sendRelay: (kind: string, target: string, sdp: string, candidate: string) =>
      sent.push(`${kind}:${target}:${sdp}:${candidate}`),
  } as unknown as Connection;
  const events = { onError: vi.fn(), onShareAudio: vi.fn() };
  const mic = vi.fn();
  const share = vi.fn();
  const media = new Media(conn, events, mic, share);
  return { media, sent, events, mic, share };
};

const micStream = async (): Promise<FakeStream> =>
  (await (navigator.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>).mock.results[0]
    .value) as FakeStream;

describe("media", () => {
  test("setMic(true) grabs the mic and reports state; setMic(false) mutes tracks", async () => {
    const { media, mic } = makeMedia();
    expect(await media.setMic(true)).toBe(true);
    expect(mic).toHaveBeenCalledWith(true);
    expect(await media.setMic(false)).toBe(true);
    expect(mic).toHaveBeenCalledWith(false);
    expect((await micStream()).getAudioTracks()[0].enabled).toBe(false);
  });

  test("unmute after mute re-enables the same track without re-adding it", async () => {
    const { media, mic } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setMic(true);
    const pc = FakePC.instances[0];
    const sendersBefore = pc.getSenders().length;
    await media.setMic(false);
    await media.setMic(true);
    expect(mic).toHaveBeenLastCalledWith(true);
    expect(pc.getSenders().length).toBe(sendersBefore);
    expect((await micStream()).getAudioTracks()[0].enabled).toBe(true);
  });

  test("setMic failure reports an error and returns false", async () => {
    const { media, events } = makeMedia();
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => { throw new Error("denied"); }) },
    });
    expect(await media.setMic(true)).toBe(false);
    expect(events.onError).toHaveBeenCalled();
  });

  test("forceMute stops the share and disables audio tracks", async () => {
    const { media, share } = makeMedia();
    await media.setMic(true);
    await media.setShare(true);
    media.forceMute();
    expect(share).toHaveBeenCalledWith(false);
    expect((await micStream()).getAudioTracks()[0].enabled).toBe(false);
  });

  test("teardown closes the peer connections", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    media.teardown(["p1"]);
    expect(pc.closed).toBe(true);
  });

  test("onScopeJoined dials only new peers", async () => {
    const { media, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.onScopeJoined(["p1", "p2"]);
    const offers = sent.filter((s) => s.startsWith("offer:"));
    expect(offers).toHaveLength(2);
    expect(offers.some((s) => s.includes("p1"))).toBe(true);
    expect(offers.some((s) => s.includes("p2"))).toBe(true);
  });

  test("onScopeJoined: the LARGER side never dials (single-dial arbitration)", async () => {
    const { media, sent } = makeMedia("zzz");
    await media.onScopeJoined(["aaa"]);
    expect(sent.filter((s) => s.startsWith("offer:"))).toHaveLength(0);
  });

  test("onScopeJoined: no dial before welcome (meId empty)", async () => {
    const { media, sent } = makeMedia("");
    await media.onScopeJoined(["p1"]);
    expect(sent.filter((s) => s.startsWith("offer:"))).toHaveLength(0);
  });

  test("onAnswer applies only to our own pending offer (have-local-offer)", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.signalingState = "have-local-offer"; // we dialed; the offer is out
    await media.onAnswer({ from: "p1", target: "aaa", sdp: "answer-sdp" });
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "answer-sdp" });
  });

  test("onAnswer with no from resolves via the outstanding offer (old-server relay)", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.signalingState = "have-local-offer";
    await media.onAnswer({ target: "aaa", sdp: "answer-sdp" });
    expect(pc.remoteDescription).toEqual({ type: "answer", sdp: "answer-sdp" });
  });

  test("onOffer rolls back a have-local-offer peer (glare) before answering", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.signalingState = "have-local-offer";
    await media.onOffer({ from: "p1", target: "aaa", sdp: "offer-sdp" });
    expect(pc.localDescs).toContainEqual({ type: "rollback" });
    expect(pc.remoteDescription).toEqual({ type: "offer", sdp: "offer-sdp" });
    expect(pc.transceivers).toContain("audio"); // answerer's m-lines match
  });

  test("onOffer as FIRST contact (larger side) still adds the audio m-line", async () => {
    const { media } = makeMedia("zzz");
    await media.onScopeJoined(["aaa"]); // larger side: no dial
    expect(FakePC.instances).toHaveLength(0);
    await media.onOffer({ from: "aaa", target: "zzz", sdp: "offer-sdp" });
    const pc = FakePC.instances[0];
    // the answerer's transceiver set must match the offer's m-lines —
    // without ensureAudio in onOffer, a later renegotiate would add a
    // duplicate audio m-line (Chrome rejects m-line order)
    expect(pc.transceivers).toContain("audio");
    expect(pc.remoteDescription).toEqual({ type: "offer", sdp: "offer-sdp" });
  });

  test("renegotiate retries a failed offer (bounded) instead of dropping it", async () => {
    const { media, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.failOffer = 1; // first renewal attempt throws, then succeeds
    await media.setMic(true); // fires negotiationneeded → renegotiate
    pc.onnegotiationneeded?.();
    await new Promise((r) => setTimeout(r, 0)); // let the retry drain run
    const offers = sent.filter((s) => s.startsWith("offer:"));
    // the initial dial offer + the retried renewal
    expect(offers.length).toBeGreaterThanOrEqual(2);
  });

  test("renegotiate gives up after the retry cap (no infinite loop)", async () => {
    const { media, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.failOffer = 99; // every renewal attempt throws
    await media.setMic(true);
    pc.onnegotiationneeded?.();
    await new Promise((r) => setTimeout(r, 0));
    const offers = sent.filter((s) => s.startsWith("offer:"));
    // initial dial + at most 3 renewal attempts (1 + 2 retries)
    expect(offers.length).toBeLessThanOrEqual(4);
  });

  test("onIce with no from attaches to the pending peer (old-server relay)", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    pc.signalingState = "have-local-offer";
    await media.onIce({ target: "aaa", candidate: '{"candidate":"cand"}' });
    expect(pc.iceCandidates).toContainEqual({ candidate: "cand" });
  });

  test("onAnswer with no pending peer is ignored", async () => {
    const { media } = makeMedia();
    await expect(media.onAnswer({ from: "ghost", target: "p1", sdp: "x" })).resolves.toBeUndefined();
  });

  test("onIce swallows garbage candidates", async () => {
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await expect(media.onIce({ from: "p1", target: "p1", candidate: "not-json" })).resolves.toBeUndefined();
  });

  test("an ICE failure re-dials the peer with backoff while still in scope", async () => {
    vi.useFakeTimers();
    const { media, sent } = makeMedia();
    const scopeOf = new Map<string, Set<string>>();
    scopeOf.set("aaa", new Set(["p1"]));
    (media as unknown as { conn: { state: { scopeOf: Map<string, Set<string>> } } }).conn.state.scopeOf = scopeOf;
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    const offersBefore = sent.filter((s) => s.startsWith("offer:")).length;
    (pc as unknown as { iceConnectionState: string }).iceConnectionState = "failed";
    pc.oniceconnectionstatechange?.();
    expect(pc.closed).toBe(true); // the failed pc is torn down
    await vi.advanceTimersByTimeAsync(1000); // backoff 1s
    const offers = sent.filter((s) => s.startsWith("offer:"));
    expect(offers.length).toBe(offersBefore + 1); // re-dialed on a fresh pc
    expect(FakePC.instances.length).toBe(2);
  });

  test("an ICE failure does not re-dial a peer that left scope", async () => {
    vi.useFakeTimers();
    const { media, sent } = makeMedia();
    const scopeOf = new Map<string, Set<string>>();
    scopeOf.set("aaa", new Set()); // the peer left while the mesh was down
    (media as unknown as { conn: { state: { scopeOf: Map<string, Set<string>> } } }).conn.state.scopeOf = scopeOf;
    await media.onScopeJoined(["p1"]);
    const pc = FakePC.instances[0];
    const offersBefore = sent.filter((s) => s.startsWith("offer:")).length;
    (pc as unknown as { iceConnectionState: string }).iceConnectionState = "failed";
    pc.oniceconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(5000); // past all backoff steps
    const offers = sent.filter((s) => s.startsWith("offer:"));
    expect(offers.length).toBe(offersBefore); // no stray re-dial
  });

  test("an ICE failure gives up after the backoff cap (no infinite re-dials)", async () => {
    vi.useFakeTimers();
    const { media, sent } = makeMedia();
    const scopeOf = new Map<string, Set<string>>();
    scopeOf.set("aaa", new Set(["p1"]));
    (media as unknown as { conn: { state: { scopeOf: Map<string, Set<string>> } } }).conn.state.scopeOf = scopeOf;
    await media.onScopeJoined(["p1"]);
    const offersBefore = sent.filter((s) => s.startsWith("offer:")).length;
    // 4 failures → 4 re-dials (1s, 2s, 4s, 8s), then give up
    for (let i = 0; i < 5; i++) {
      const pc = FakePC.instances[FakePC.instances.length - 1];
      (pc as unknown as { iceConnectionState: string }).iceConnectionState = "failed";
      pc.oniceconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(9000);
    }
    const offers = sent.filter((s) => s.startsWith("offer:"));
    expect(offers.length).toBe(offersBefore + 4); // capped at 4 re-dials
  });

  test("S1 replaceShare swaps live peer senders to a new capture without renegotiation", async () => {
    const { media, share, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setShare(true);
    const pc = FakePC.instances[0]!;
    const getDisplay = navigator.mediaDevices.getDisplayMedia as ReturnType<typeof vi.fn>;
    const firstStream = (await getDisplay.mock.results[0]!.value) as FakeStream;
    const oldTrack = firstStream.getVideoTracks()[0]!;
    const sentBefore = sent.length;
    const changedBefore = share.mock.calls.length;

    expect(await media.replaceShare()).toBe(true);
    const secondStream = (await getDisplay.mock.results[1]!.value) as FakeStream;
    const newTrack = secondStream.getVideoTracks()[0]!;
    expect(oldTrack.stopped).toBe(true);
    expect(newTrack.stopped).toBe(false);
    expect(pc.getSenders().some((s) => s.track === newTrack)).toBe(true);
    expect(pc.getSenders().some((s) => s.track === oldTrack)).toBe(false);
    expect(sent).toHaveLength(sentBefore); // replaceTrack does not renegotiate
    expect(share.mock.calls.length).toBe(changedBefore); // share remains live, no extra change callback

    // Native end of the replacement capture stops the share cleanly.
    newTrack.emit("ended");
    await Promise.resolve();
    await Promise.resolve();
    expect(share).toHaveBeenCalledWith(false);
  });

  test("S1 replaceShare keeps the old capture intact when a peer sender cannot swap", async () => {
    const { media, share } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setShare(true);
    const pc = FakePC.instances[0]!;
    const getDisplay = navigator.mediaDevices.getDisplayMedia as ReturnType<typeof vi.fn>;
    const firstStream = (await getDisplay.mock.results[0]!.value) as FakeStream;
    const oldTrack = firstStream.getVideoTracks()[0]!;
    const sender = pc.getSenders().find((s) => s.track === oldTrack)!;
    sender.replaceTrack = async () => {
      throw new Error("swap failed");
    };

    expect(await media.replaceShare()).toBe(false);
    expect(oldTrack.stopped).toBe(false);
    const secondStream = (await getDisplay.mock.results[1]!.value) as FakeStream;
    expect(secondStream.getVideoTracks()[0]!.stopped).toBe(true);
    expect(share).not.toHaveBeenCalledWith(false);
    // Original share still live on the sender.
    expect(pc.getSenders().some((s) => s.track === oldTrack)).toBe(true);
  });

  test("S2 share captures optional tab/system audio on a dedicated peer m-line and muting silences it", async () => {
    const getDisplay = vi.fn(async () => new FakeStream(["video", "audio"]));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events, share, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    const offersBefore = sent.filter((s) => s.startsWith("offer:")).length;
    expect(await media.setShare(true)).toBe(true);
    expect(getDisplay).toHaveBeenCalledWith(expect.objectContaining({ audio: true }));
    const stream = (await getDisplay.mock.results[0]!.value) as FakeStream;
    const video = stream.getVideoTracks()[0]!;
    const audio = stream.getAudioTracks()[0]!;
    expect(audio.enabled).toBe(true);
    expect(events.onShareAudio).toHaveBeenCalledWith(true, false);
    expect(media.shareAudioAvailable()).toBe(true);
    expect(media.shareAudioMuted()).toBe(false);
    const pc = FakePC.instances[0]!;
    expect(pc.getSenders().some((s) => s.track === video)).toBe(true);
    expect(pc.getSenders().some((s) => s.track === audio)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.filter((s) => s.startsWith("offer:")).length).toBeGreaterThan(offersBefore);
    expect(share).toHaveBeenCalledWith(true);

    expect(media.setShareAudioMuted(true)).toBe(true);
    expect(audio.enabled).toBe(false);
    expect(media.shareAudioMuted()).toBe(true);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(true, true);
    expect(media.setShareAudioMuted(false)).toBe(true);
    expect(audio.enabled).toBe(true);
    expect(media.shareAudioMuted()).toBe(false);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(true, false);

    expect(await media.setShare(false)).toBe(true);
    expect(audio.stopped).toBe(true);
    expect(video.stopped).toBe(true);
    expect(media.shareAudioAvailable()).toBe(false);
    expect(media.setShareAudioMuted(true)).toBe(false);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(false, false);
  });

  test("S2 falls back to video-only when display audio is unsupported and reports no audio", async () => {
    const getDisplay = vi.fn(async (constraints: { audio?: boolean; video?: unknown }) => {
      if (constraints.audio) {
        throw Object.assign(new Error("display audio unsupported"), { name: "NotSupportedError" });
      }
      return new FakeStream(["video"]);
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events } = makeMedia();
    await media.onScopeJoined(["p1"]);
    expect(await media.setShare(true)).toBe(true);
    expect(getDisplay).toHaveBeenCalledTimes(2);
    expect(getDisplay.mock.calls[0]![0]).toMatchObject({ audio: true });
    expect(getDisplay.mock.calls[1]![0]).toMatchObject({ audio: false });
    expect(events.onShareAudio).toHaveBeenCalledWith(false, false);
    expect(media.shareAudioAvailable()).toBe(false);
    expect(media.setShareAudioMuted(true)).toBe(false);
    expect(await media.setShare(false)).toBe(true);
  });

  test("S2 browser returning a video-only stream starts share gracefully without audio", async () => {
    const { media, events } = makeMedia();
    await media.onScopeJoined(["p1"]);
    expect(await media.setShare(true)).toBe(true);
    expect(events.onShareAudio).toHaveBeenCalledWith(false, false);
    expect(media.shareAudioAvailable()).toBe(false);
    expect(await media.setShare(false)).toBe(true);
  });

  test("S2 user cancellation does not retry video-only, but S2 audio constraint errors do", async () => {
    const getDisplay = vi.fn(async () => {
      throw Object.assign(new Error("picker dismissed"), { name: "NotAllowedError" });
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    expect(await media.setShare(true)).toBe(false);
    expect(getDisplay).toHaveBeenCalledTimes(1);

    const audioErr = vi.fn(async () => {
      throw Object.assign(new Error("This browser cannot capture audio"), { name: "TypeError" });
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: audioErr,
      },
    });
    const b = makeMedia();
    await b.media.onScopeJoined(["p1"]);
    expect(await b.media.setShare(true)).toBe(false); // fallback video-only retries also threw
    expect(audioErr).toHaveBeenCalledTimes(3);
  });

  test("S2 display capture falls back to unconstrained video when mobile rejects display constraints", async () => {
    const getDisplay = vi.fn(async (options: DisplayMediaStreamOptions) => {
      if (options.audio) {
        throw Object.assign(new Error("display audio unsupported"), {
          name: "OverconstrainedError",
        });
      }
      if (options.video && typeof options.video === "object") {
        throw Object.assign(new Error("display constraints unsupported"), {
          name: "OverconstrainedError",
        });
      }
      return new FakeStream(["video"]);
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events } = makeMedia();
    await media.onScopeJoined(["p1"]);
    expect(await media.setShare(true)).toBe(true);
    expect(getDisplay).toHaveBeenCalledTimes(3);
    expect(getDisplay.mock.calls[0]?.[0]).toMatchObject({ audio: true });
    expect(getDisplay.mock.calls[1]?.[0]).toMatchObject({ audio: false });
    expect(getDisplay.mock.calls[2]?.[0]).toEqual({ video: true, audio: false });
    expect(events.onShareAudio).toHaveBeenCalledWith(false, false);
    expect(await media.setShare(false)).toBe(true);
  });

  test("S2 ended share-audio track detaches its sender and reports no audio; video keeps sharing", async () => {
    const getDisplay = vi.fn(async () => new FakeStream(["video", "audio"]));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events, share } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setShare(true);
    const stream = (await getDisplay.mock.results[0]!.value) as FakeStream;
    const video = stream.getVideoTracks()[0]!;
    const audio = stream.getAudioTracks()[0]!;
    const pc = FakePC.instances[0]!;
    const audioSender = pc.getSenders().find((s) => s.track === audio)!;
    audio.readyState = "ended";
    audio.emit("ended");
    await Promise.resolve();
    await Promise.resolve();
    expect(audioSender.track).toBeNull();
    expect(media.shareAudioAvailable()).toBe(false);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(false, false);
    expect(video.stopped).toBe(false);
    expect(pc.getSenders().some((s) => s.track === video)).toBe(true);
    expect(share).toHaveBeenLastCalledWith(true); // whole share still live
    expect(await media.setShare(false)).toBe(true);
    expect(video.stopped).toBe(true);
  });

  test("S2 replaceShare swaps video + audio senders, preserves mute, and handles audio appearing/disappearing", async () => {
    const getDisplay = vi
      .fn()
      .mockResolvedValueOnce(new FakeStream(["video", "audio"]))
      .mockResolvedValueOnce(new FakeStream(["video", "audio"]))
      .mockResolvedValueOnce(new FakeStream(["video"]));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setShare(true);
    const first = await getDisplay.mock.results[0]!.value as FakeStream;
    expect(await media.setShareAudioMuted(true)).toBe(true);
    const offersBeforeReplace = sent.filter((s) => s.startsWith("offer:")).length;
    expect(await media.replaceShare()).toBe(true);
    const second = await getDisplay.mock.results[1]!.value as FakeStream;
    const oldVideo = first.getVideoTracks()[0]!;
    const oldAudio = first.getAudioTracks()[0]!;
    const newVideo = second.getVideoTracks()[0]!;
    const newAudio = second.getAudioTracks()[0]!;
    const pc = FakePC.instances[0]!;
    expect(oldVideo.stopped).toBe(true);
    expect(oldAudio.stopped).toBe(true);
    expect(pc.getSenders().some((s) => s.track === newVideo)).toBe(true);
    expect(pc.getSenders().some((s) => s.track === newAudio)).toBe(true);
    expect(pc.getSenders().some((s) => s.track === oldVideo || s.track === oldAudio)).toBe(false);
    expect(newAudio.enabled).toBe(false); // mute intent carried across replace
    expect(media.shareAudioMuted()).toBe(true);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(true, true);
    expect(sent.filter((s) => s.startsWith("offer:")).length).toBe(offersBeforeReplace); // same kinds in place

    // Third capture has no audio: old audio sender is detached, UI reports no audio.
    const audioSender = pc.getSenders().find((s) => s.track === newAudio)!;
    expect(await media.replaceShare()).toBe(true);
    const third = await getDisplay.mock.results[2]!.value as FakeStream;
    expect(audioSender.track).toBeNull();
    expect(newAudio.stopped).toBe(true);
    expect(pc.getSenders().some((s) => s.track === third.getVideoTracks()[0])).toBe(true);
    expect(media.shareAudioAvailable()).toBe(false);
    expect(media.shareAudioMuted()).toBe(false);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(false, false);
    expect(await media.setShare(false)).toBe(true);
  });

  test("S2 replaceShare adds a new share-audio sender when the replacement capture first includes audio", async () => {
    const getDisplay = vi
      .fn()
      .mockResolvedValueOnce(new FakeStream(["video"]))
      .mockResolvedValueOnce(new FakeStream(["video", "audio"]));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media, events, sent } = makeMedia();
    await media.onScopeJoined(["p1"]);
    await media.setShare(true);
    expect(media.shareAudioAvailable()).toBe(false);
    const offersBefore = sent.filter((s) => s.startsWith("offer:")).length;
    expect(await media.replaceShare()).toBe(true);
    const second = await getDisplay.mock.results[1]!.value as FakeStream;
    const audio = second.getAudioTracks()[0]!;
    const pc = FakePC.instances[0]!;
    expect(pc.getSenders().some((s) => s.track === audio)).toBe(true);
    expect(media.shareAudioAvailable()).toBe(true);
    expect(audio.enabled).toBe(true);
    expect(events.onShareAudio).toHaveBeenLastCalledWith(true, false);
    await Promise.resolve();
    await Promise.resolve();
    expect(sent.filter((s) => s.startsWith("offer:")).length).toBeGreaterThan(offersBefore);
    expect(await media.setShare(false)).toBe(true);
  });

  test("fetches server ICE/TURN config before dialing and falls back on failure", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        iceServers: [
          { urls: ["stun:stun.example.test:3478"] },
          { urls: ["turn:turn.example.test:3478?transport=udp"], username: "exp:u", credential: "c" },
        ],
        ttlSeconds: 3600,
        turnEnabled: true,
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { media } = makeMedia();
    await media.onScopeJoined(["p1"]);
    expect(fetchMock).toHaveBeenCalledWith("/rtc/config", {
      credentials: "include",
      signal: expect.any(AbortSignal),
    });
    expect(FakePC.instances[0]?.config?.iceServers).toEqual([
      { urls: ["stun:stun.example.test:3478"] },
      { urls: ["turn:turn.example.test:3478?transport=udp"], username: "exp:u", credential: "c" },
    ]);
  });
  test("input processing constrains capture, live tracks and device switches", async () => {
    const gum = vi.fn(async (_constraints: MediaStreamConstraints) => new FakeStream(["audio"]));
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: gum, getDisplayMedia: vi.fn(async () => new FakeStream(["video"])) },
    });
    const { media } = makeMedia();
    media.setNoiseSuppression(false);
    media.setEchoCancellation(true);
    expect(await media.setMic(true)).toBe(true);
    expect(gum.mock.calls.at(-1)?.[0]).toEqual({
      audio: { echoCancellation: true, noiseSuppression: false },
      video: false,
    });
    const stream = (await gum.mock.results[0]!.value) as FakeStream;
    const track = stream.getAudioTracks()[0]!;
    expect(track.constraintsCalls).toEqual([]);
    // Live toggles call track.applyConstraints with the new pair.
    media.setEchoCancellation(false);
    expect(track.constraintsCalls.at(-1)).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
    });
    // Switching devices keeps the processing constraints alongside deviceId.
    expect(await media.selectInputDevice("mic2")).toBe(true);
    expect(gum.mock.calls.at(-1)?.[0]).toEqual({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        deviceId: { exact: "mic2" },
      },
      video: false,
    });
  });
  test("share quality presets constrain capture and apply live to video tracks", async () => {
    const getDisplay = vi.fn(async (_options: DisplayMediaStreamOptions) => new FakeStream(["video"]));
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => new FakeStream(["audio"])),
        getDisplayMedia: getDisplay,
      },
    });
    const { media } = makeMedia();
    media.setShareQuality("sharp");
    await media.onScopeJoined(["p1"]);
    expect(await media.setShare(true)).toBe(true);
    expect(getDisplay.mock.calls[0]?.[0]).toMatchObject({
      audio: true,
      video: {
        width: { max: 1920 },
        height: { max: 1080 },
        frameRate: { max: 24 },
      },
    });
    const stream = (await getDisplay.mock.results[0]!.value) as FakeStream;
    const track = stream.getVideoTracks()[0]!;
    // Changing preset mid-share applies track constraints best-effort.
    media.setShareQuality("data");
    expect(track.constraintsCalls.at(-1)).toEqual({
      width: { max: 640 },
      height: { max: 360 },
      frameRate: { max: 12 },
    });
    // Replacement capture uses the newly selected preset.
    expect(await media.replaceShare()).toBe(true);
    expect(getDisplay.mock.calls[1]?.[0]).toMatchObject({
      video: {
        width: { max: 640 },
        height: { max: 360 },
        frameRate: { max: 12 },
      },
    });
    expect(media.selectPresenter("p9")).toBe(true); // no known remote: safe no-op
    await media.setShare(false);
  });
});
