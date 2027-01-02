// MEDIA-1: real remote audio playback sinks + screen-share presenter surfaces.
// Pure Node tests use injected lightweight element hosts (no canvas/DOM).

import { describe, expect, test, vi } from "vitest";
import { AudioSinks, streamForTrack, type AudioElementLike } from "../src/media/audioSinks";
import { VideoPresenter, type VideoElementLike } from "../src/media/videoPresenter";
import { Media } from "../src/media";
import type { Connection } from "../src/connection";

function fakeAudioHost() {
  const elements: AudioElementLike[] = [];
  const host = {
    create: () => {
      const el = {
        srcObject: null as unknown,
        autoplay: false,
        muted: false,
        playsInline: false,
        play: vi.fn(async () => {}),
        remove: vi.fn(),
        setAttribute: vi.fn(),
        className: "",
      } satisfies AudioElementLike;
      elements.push(el);
      return el;
    },
    mount: vi.fn(),
    unmount: vi.fn(),
  };
  return { host, elements };
}

describe("AudioSinks", () => {
  test("creates one autoplaying sink per peer and attaches the remote stream", () => {
    const { host, elements } = fakeAudioHost();
    const sinks = new AudioSinks(host);
    const stream = { id: "remote-1" };
    sinks.attach("p1", stream);
    expect(sinks.count()).toBe(1);
    expect(elements).toHaveLength(1);
    const el = elements[0]!;
    expect(el.autoplay).toBe(true);
    expect(el.muted).toBe(false);
    expect(el.playsInline).toBe(true);
    expect(el.srcObject).toBe(stream);
    expect(el.play).toHaveBeenCalled();
    expect(host.mount).toHaveBeenCalledWith(el);
    expect(el.setAttribute).toHaveBeenCalledWith("aria-hidden", "true");
  });

  test("duplicate ontrack does not duplicate an element; new stream replaces srcObject", () => {
    const { host, elements } = fakeAudioHost();
    const sinks = new AudioSinks(host);
    const s1 = { id: "a" };
    const s2 = { id: "b" };
    sinks.attach("p1", s1);
    sinks.attach("p1", s1);
    expect(elements).toHaveLength(1);
    sinks.attach("p1", s2);
    expect(elements).toHaveLength(1);
    expect(elements[0]!.srcObject).toBe(s2);
  });

  test("remove detaches srcObject and removes the element", () => {
    const { host, elements } = fakeAudioHost();
    const sinks = new AudioSinks(host);
    sinks.attach("p1", { id: 1 });
    sinks.remove("p1");
    expect(sinks.count()).toBe(0);
    expect(elements[0]!.srcObject).toBeNull();
    expect(elements[0]!.remove).toHaveBeenCalled();
    expect(host.unmount).toHaveBeenCalled();
  });

  test("closeAll cleans every peer and ignores later attachments until reset", () => {
    const { host, elements } = fakeAudioHost();
    const sinks = new AudioSinks(host);
    sinks.attach("p1", { id: 1 });
    sinks.attach("p2", { id: 2 });
    sinks.closeAll();
    expect(sinks.count()).toBe(0);
    expect(elements.every((el) => el.srcObject === null)).toBe(true);
    sinks.attach("p3", { id: 3 });
    expect(sinks.count()).toBe(0);
    sinks.reset();
    sinks.attach("p4", { id: 4 });
    expect(sinks.count()).toBe(1);
  });

  test("aborted play rejection after remove does not re-arm global gesture listeners", async () => {
    let rejectPlay!: (err: unknown) => void;
    const listeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, cb: () => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      },
      removeEventListener: (type: string, cb: () => void) => {
        listeners.get(type)?.delete(cb);
      },
    });
    try {
      const host = {
        create: () =>
          ({
            srcObject: null,
            autoplay: false,
            muted: false,
            play: () =>
              new Promise<void>((_, reject) => {
                rejectPlay = reject;
              }),
          }) satisfies AudioElementLike,
      };
      const sinks = new AudioSinks(host);
      sinks.attach("p1", { id: "s1" });
      sinks.remove("p1");
      rejectPlay(new Error("AbortError"));
      await Promise.resolve();
      await Promise.resolve();
      expect(listeners.get("pointerdown")?.size ?? 0).toBe(0);
      expect(listeners.get("keydown")?.size ?? 0).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("streamForTrack prefers event.streams and falls back to a synthetic stream when MediaStream exists", () => {
    const tracks: unknown[] = [];
    const stream = { id: "s" };
    expect(streamForTrack({ streams: [stream], track: tracks })).toBe(stream);
    class FakeMediaStream {
      constructor(args: unknown[]) {
        tracks.push(...args);
      }
    }
    vi.stubGlobal("MediaStream", FakeMediaStream);
    const out = streamForTrack({ streams: [], track: { kind: "audio" } });
    expect(out instanceof FakeMediaStream).toBe(true);
    expect(tracks).toHaveLength(1);
  });
});

function fakeVideoSurface() {
  const localVideo = {
    srcObject: null as unknown,
    muted: false,
    autoplay: false,
    playsInline: false,
    play: vi.fn(async () => {}),
  } satisfies VideoElementLike;
  const presenterVideo = {
    srcObject: null as unknown,
    muted: false,
    autoplay: false,
    playsInline: false,
    play: vi.fn(async () => {}),
  } satisfies VideoElementLike;
  const calls: string[] = [];
  const infos: Array<{ peerId: string; name: string } | null> = [];
  const lists: Array<{
    list: Array<{ peerId: string; name: string }>;
    current: string | null;
  }> = [];
  const label = { text: "", setText(t: string) { this.text = t; } };
  const host = {
    localContainer: () => ({
      show: () => calls.push("local:show"),
      hide: () => calls.push("local:hide"),
    }),
    localVideo: () => localVideo,
    presenterContainer: () => ({
      show: () => calls.push("remote:show"),
      hide: () => calls.push("remote:hide"),
    }),
    presenterVideo: () => presenterVideo,
    presenterLabel: () => label,
    presenterInfo: (info: { peerId: string; name: string } | null) => infos.push(info),
    presenterList: (
      list: Array<{ peerId: string; name: string }>,
      current: string | null
    ) => lists.push({ list: list.map((p) => ({ ...p })), current }),
  };
  return { host, localVideo, presenterVideo, label, calls, infos, lists };
}

describe("VideoPresenter", () => {
  test("local share preview attaches muted stream and shows/hides the preview", () => {
    const { host, localVideo, calls } = fakeVideoSurface();
    const visibility: boolean[] = [];
    const presenter = new VideoPresenter({
      ...host,
      localVisibility: (visible) => visibility.push(visible),
    });
    const stream = { id: "local" };
    presenter.showLocal(stream);
    expect(localVideo.srcObject).toBe(stream);
    expect(localVideo.muted).toBe(true);
    expect(localVideo.play).toHaveBeenCalled();
    expect(calls).toContain("local:show");
    expect(visibility).toEqual([true]);
    expect(presenter.hasLocal()).toBe(true);
    presenter.hideLocal();
    expect(localVideo.srcObject).toBeNull();
    expect(calls).toContain("local:hide");
    expect(visibility).toEqual([true, false]);
    expect(presenter.hasLocal()).toBe(false);

    // clear (transient transport teardown) also clears local visibility.
    presenter.showLocal(stream);
    presenter.clear();
    expect(visibility).toEqual([true, false, true, false]);
    expect(localVideo.srcObject).toBeNull();
  });

  test("remote presenter shows stream, mutes panel and labels the sharer", () => {
    const { host, presenterVideo, label, calls } = fakeVideoSurface();
    const presenter = new VideoPresenter(host);
    const stream = { id: "remote" };
    presenter.showRemote("p1", "Maya R.", stream);
    expect(presenter.current()).toBe("p1");
    expect(presenter.remoteCount()).toBe(1);
    expect(presenterVideo.srcObject).toBe(stream);
    expect(presenterVideo.muted).toBe(true);
    expect(label.text).toBe("Maya R. is sharing their screen");
    expect(calls).toContain("remote:show");
  });

  test("reports remote presenter identity to the stage bridge on show/remove and clears it", () => {
    const { host, infos } = fakeVideoSurface();
    const presenter = new VideoPresenter(host);
    presenter.showRemote("p1", "Maya R.", { id: "s1" });
    expect(infos.at(-1)).toEqual({ peerId: "p1", name: "Maya R." });
    presenter.showRemote("p2", "Lee", { id: "s2" });
    expect(infos.at(-1)).toEqual({ peerId: "p2", name: "Lee" });
    presenter.removeRemote("p2");
    expect(infos.at(-1)).toEqual({ peerId: "p1", name: "Maya R." });
    presenter.removeRemote("p1");
    expect(infos.at(-1)).toBeNull();
    presenter.showRemote("p3", "Sam", { id: "s3" });
    presenter.clear();
    expect(infos.at(-1)).toBeNull();
  });

  test("stopping a one presenter share clears srcObject and hides the panel", () => {
    const { host, presenterVideo, calls } = fakeVideoSurface();
    const presenter = new VideoPresenter(host);
    presenter.showRemote("p1", "Maya", { id: 1 });
    presenter.removeRemote("p1");
    expect(presenter.remoteCount()).toBe(0);
    expect(presenter.current()).toBeNull();
    expect(presenterVideo.srcObject).toBeNull();
    expect(calls).toContain("remote:hide");
  });

  test("a second presenter switches panels and removing the current falls back to the other", () => {
    const { host, presenterVideo } = fakeVideoSurface();
    const presenter = new VideoPresenter(host);
    presenter.showRemote("p1", "Maya", { id: 1 });
    presenter.showRemote("p2", "Lee", { id: 2 });
    expect(presenter.current()).toBe("p2");
    expect(presenterVideo.srcObject).toEqual({ id: 2 });
    presenter.removeRemote("p2");
    expect(presenter.current()).toBe("p1");
    expect(presenterVideo.srcObject).toEqual({ id: 1 });
    presenter.clear();
    expect(presenter.remoteCount()).toBe(0);
    expect(presenterVideo.srcObject).toBeNull();
  });
});

class FakeTrack {
  kind: string;
  readyState = "live";
  private listeners = new Map<string, Array<() => void>>();
  constructor(kind: string) {
    this.kind = kind;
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
  tracks: FakeTrack[];
  constructor(kinds: string[]) {
    this.tracks = kinds.map((k) => new FakeTrack(k));
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
  removeTrack(track: FakeTrack): void {
    this.tracks = this.tracks.filter((t) => t !== track);
  }
}

class FakeOntrackPC {
  static instances: FakeOntrackPC[] = [];
  onicecandidate: ((e: unknown) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  ontrack: ((e: unknown) => void) | null = null;
  signalingState = "stable";
  connectionState = "connected";
  senders: unknown[] = [];
  closed = false;
  constructor() {
    FakeOntrackPC.instances.push(this);
  }
  addTransceiver(): void {}
  addTrack(t: FakeTrack): void {
    this.senders.push({ track: t });
  }
  getSenders() {
    return this.senders as Array<{ track: FakeTrack | null }>;
  }
  async createOffer() {
    return { sdp: "offer" };
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {}
  close(): void {
    this.closed = true;
  }
}

describe("Media ontrack wiring (MEDIA-1)", () => {
  test("remote audio attaches to AudioSinks and remote video to VideoPresenter; teardown cleans both", async () => {
    vi.stubGlobal("RTCPeerConnection", FakeOntrackPC);
    const { host, elements } = fakeAudioHost();
    const audioSinks = new AudioSinks(host);
    const video = fakeVideoSurface();
    const presenter = new VideoPresenter(video.host);
    const conn = {
      state: {
        meId: "aaa",
        participants: new Map([["p1", { name: "Maya" }]]),
        scopeOf: new Map<string, Set<string>>(),
      },
      sendRelay: vi.fn(),
    } as unknown as Connection;
    const media = new Media(conn, { onError: vi.fn() }, vi.fn(), vi.fn(), {
      audioSinks,
      presenter,
    });
    await media.onScopeJoined(["p1"]);
    const pc = FakeOntrackPC.instances[0]!;
    const stream = new FakeStream(["audio", "video"]);
    pc.ontrack?.({ track: stream.tracks[0], streams: [stream] });
    pc.ontrack?.({ track: stream.tracks[1], streams: [stream] });
    expect(audioSinks.has("p1")).toBe(true);
    expect(elements[0]?.srcObject).toBe(stream);
    expect(presenter.current()).toBe("p1");
    expect(video.presenterVideo.srcObject).toBe(stream);
    expect(video.label.text).toContain("Maya");
    media.teardown(["p1"]);
    expect(audioSinks.has("p1")).toBe(false);
    expect(elements[0]?.srcObject).toBeNull();
    expect(presenter.remoteCount()).toBe(0);
    expect(video.presenterVideo.srcObject).toBeNull();
    expect(pc.closed).toBe(true);
  });

  test("S2 merges a peer's mic + screen-share audio tracks into one sink and detaches ended tracks", async () => {
    FakeOntrackPC.instances = [];
    class FakeMediaStream {
      tracks: FakeTrack[];
      constructor(tracks: FakeTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks.filter((t) => t.kind === "audio");
      }
    }
    vi.stubGlobal("RTCPeerConnection", FakeOntrackPC);
    vi.stubGlobal("MediaStream", FakeMediaStream);
    try {
      const { host, elements } = fakeAudioHost();
      const audioSinks = new AudioSinks(host);
      const conn = {
        state: {
          meId: "aaa",
          participants: new Map([["p1", { name: "Maya" }]]),
          scopeOf: new Map<string, Set<string>>(),
        },
        sendRelay: vi.fn(),
      } as unknown as Connection;
      const media = new Media(conn, { onError: vi.fn() }, vi.fn(), vi.fn(), {
        audioSinks,
        presenter: fakePresenter(),
      });
      await media.onScopeJoined(["p1"]);
      const pc = FakeOntrackPC.instances[0]!;
      const mic = new FakeStream(["audio"]);
      const share = new FakeStream(["audio", "video"]);
      pc.ontrack?.({ track: mic.tracks[0], streams: [mic] });
      expect(audioSinks.has("p1")).toBe(true);
      expect(elements[0]?.srcObject).toBe(mic);
      pc.ontrack?.({ track: share.tracks[0], streams: [share] });
      expect(elements).toHaveLength(1); // one sink per peer, even with two audio tracks
      const merged = elements[0]?.srcObject as FakeMediaStream;
      expect(merged).toBeInstanceOf(FakeMediaStream);
      expect(merged.getAudioTracks()).toHaveLength(2);

      // Share audio ends first: sink falls back to the mic-only source stream.
      share.tracks[0]!.readyState = "ended";
      share.tracks[0]!.emit("ended");
      expect(elements[0]?.srcObject).toBe(mic);

      // Mic ends too: the peer's sink is removed cleanly.
      mic.tracks[0]!.readyState = "ended";
      mic.tracks[0]!.emit("ended");
      expect(audioSinks.has("p1")).toBe(false);
      expect(elements[0]?.srcObject).toBeNull();
      media.teardown(["p1"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("saved per-peer volume/mute multiply output volume on a late remote audio track", async () => {
    FakeOntrackPC.instances = [];
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    });
    try {
      mem.set(
        "voffice.audio-prefs.v1",
        JSON.stringify({
          version: 1,
          pttEnabled: false,
          chimeEnabled: true,
          outputVolume: 0.8,
          peerVolumes: { p1: 0.5 },
          peerMuted: ["p1"],
        })
      );
      vi.stubGlobal("RTCPeerConnection", FakeOntrackPC);
      const { host, elements } = fakeAudioHost();
      const audioSinks = new AudioSinks(host);
      const conn = {
        state: {
          meId: "aaa",
          participants: new Map([["p1", { name: "Maya" }]]),
          scopeOf: new Map<string, Set<string>>(),
        },
        sendRelay: vi.fn(),
      } as unknown as Connection;
      const media = new Media(conn, { onError: vi.fn() }, vi.fn(), vi.fn(), {
        audioSinks,
        presenter: fakePresenter(),
      });
      await media.onScopeJoined(["p1"]);
      const pc = FakeOntrackPC.instances[0]!;
      const stream = new FakeStream(["audio"]);
      pc.ontrack?.({ track: stream.tracks[0], streams: [stream] });
      expect(audioSinks.has("p1")).toBe(true);
      const el = elements[0]!;
      expect(el.volume).toBeCloseTo(0.4, 6);
      expect(el.muted).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

function fakePresenter() {
  return new VideoPresenter(fakeVideoSurface().host);
}

describe("VideoPresenter multi-presenter list + selection", () => {
  test("publishes ordered presenter list, switches streams with select and cleans removals", () => {
    const { host, presenterVideo, infos, lists } = fakeVideoSurface();
    const presenter = new VideoPresenter(host);
    presenter.showRemote("p1", "Maya", { id: 1 });
    expect(lists.at(-1)).toEqual({
      list: [{ peerId: "p1", name: "Maya" }],
      current: "p1",
    });
    presenter.showRemote("p2", "Lee", { id: 2 });
    expect(lists.at(-1)).toEqual({
      list: [
        { peerId: "p1", name: "Maya" },
        { peerId: "p2", name: "Lee" },
      ],
      current: "p2",
    });
    expect(presenterVideo.srcObject).toEqual({ id: 2 });

    expect(presenter.select("p1")).toBe(true);
    expect(presenter.current()).toBe("p1");
    expect(presenterVideo.srcObject).toEqual({ id: 1 });
    expect(infos.at(-1)).toEqual({ peerId: "p1", name: "Maya" });
    expect(lists.at(-1)?.list[1]).toEqual({ peerId: "p2", name: "Lee" });
    expect(lists.at(-1)?.current).toBe("p1");
    expect(presenter.select("missing")).toBe(false);

    presenter.removeRemote("p2");
    expect(lists.at(-1)).toEqual({
      list: [{ peerId: "p1", name: "Maya" }],
      current: "p1",
    });
    presenter.removeRemote("p1");
    expect(presenter.current()).toBeNull();
    expect(presenterVideo.srcObject).toBeNull();
    expect(lists.at(-1)).toEqual({ list: [], current: null });
  });
});
