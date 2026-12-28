// Hybrid SFU helpers + HybridMediaTransport coordinator tests.
import { describe, expect, test, vi } from "vitest";
import { AudioSinks } from "../src/media/audioSinks";
import { HybridMediaTransport, type HybridMeshTransport } from "../src/media/hybrid";
import type { SfuBackend, SfuBackendOptions } from "../src/media/sfuBackend";
import { VideoPresenter } from "../src/media/videoPresenter";
import { MediaController } from "../src/media";
import type { Connection } from "../src/connection";
import {
  SFU_PUBLISH_SOURCES,
  isUsableSfuGrant,
  screenShareSimulcast,
  sessionIdFromSfuIdentity,
  sfuPublishDefaults,
} from "../src/sfu";
import type { SfuGrantPayload } from "../src/wire";

function grant(overrides: Partial<SfuGrantPayload> = {}): SfuGrantPayload {
  return {
    grantId: "grant_1",
    scopeId: "region:large1",
    room: "voffice-v1:region:large1",
    identity: "p_me#abcd1234",
    url: "wss://sfu.example.test",
    accessToken: "header.payload.signature",
    expiresAt: 2_000_000_000,
    canPublish: true,
    canSubscribe: true,
    canPublishSources: [...SFU_PUBLISH_SOURCES],
    ...overrides,
  };
}

function fakeTrack(kind: string): MediaStreamTrack {
  return {
    kind,
    enabled: true,
    readyState: "live",
    addEventListener: () => {},
    stop: () => {},
  } as unknown as MediaStreamTrack;
}

function fakeStream(tracks: MediaStreamTrack[]): MediaStream {
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
  } as unknown as MediaStream;
}

interface FakeMesh extends HybridMeshTransport {
  micStream: MediaStream | null;
  shareStream: MediaStream | null;
  quality: "data" | "balanced" | "sharp";
  // vi.fn spies

  calls: Record<string, unknown[]>;
}

function fakeMesh(): FakeMesh {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, args: unknown[]) => {
    (calls[name] ??= []).push(args);
  };
  const mesh: FakeMesh = {
    peers: new Map<string, RTCPeerConnection>(),
    calls,
    micStream: null,
    shareStream: null,
    quality: "balanced",
    onScopeJoined: vi.fn(async (joined: string[]) => {
      record("joined", [joined]);
    }),
    onScopeLeft: vi.fn((left: string[]) => record("left", [left])),
    dial: vi.fn(async () => {}),
    onOffer: vi.fn(async () => {}),
    onAnswer: vi.fn(async () => {}),
    onIce: vi.fn(async () => {}),
    teardown: vi.fn((ids: string[]) => record("teardown", [ids])),
    closeAll: vi.fn(() => record("closeAll", [])),
    setMic: vi.fn(async (on: boolean) => {
      record("setMic", [on]);
      if (mesh.micStream) {
        for (const track of mesh.micStream.getAudioTracks()) track.enabled = on;
      }
      return true;
    }),
    setShare: vi.fn(async (on: boolean) => {
      record("setShare", [on]);
      return true;
    }),
    replaceShare: vi.fn(async () => true),
    forceMute: vi.fn(() => record("forceMute", [])),
    remotePeerGone: vi.fn((id: string) => record("remotePeerGone", [id])),
    remoteShareStopped: vi.fn((id: string) => record("remoteShareStopped", [id])),
    setPeerPlayback: vi.fn(() => {}),
    setAudioDevice: vi.fn(async () => true),
    setPreferredAudioDevice: vi.fn(),
    setAudioProcessing: vi.fn(),
    setShareQuality: vi.fn((quality: string) => {
      mesh.quality = quality as "data" | "balanced" | "sharp";
      record("setShareQuality", [quality]);
    }),
    selectPresenter: vi.fn(),
    micLevel: vi.fn(() => 0.25),
    peerLevels: vi.fn(() => new Map<string, number>()),
    restartIce: vi.fn(async () => {}),
    localAudioStream: () => mesh.micStream,
    shareMediaStream: () => mesh.shareStream,
    shareQuality: () => mesh.quality,
  };
  return mesh;
}

interface FakeBackend {
  kind: string;
  state: string;
  room: string | null;
  options: SfuBackendOptions;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  publishMicrophone: ReturnType<typeof vi.fn>;
  publishScreenShare: ReturnType<typeof vi.fn>;
  setShareQuality: ReturnType<typeof vi.fn>;
  setShareAudioMuted: ReturnType<typeof vi.fn>;
  setPeerPlayback: ReturnType<typeof vi.fn>;
  forceMute: ReturnType<typeof vi.fn>;
  remotePeerGone: ReturnType<typeof vi.fn>;
  remoteShareStopped: ReturnType<typeof vi.fn>;
  peerLevels: ReturnType<typeof vi.fn>;
  selectPresenter: ReturnType<typeof vi.fn>;
}

function fakeBackend(options: SfuBackendOptions): FakeBackend {
  const backend = {
    kind: "livekit",
    state: "disconnected",
    room: null,
    options,
    connect: vi.fn(async () => {}),
    disconnect: vi.fn(async () => {}),
    publishMicrophone: vi.fn(async () => {}),
    publishScreenShare: vi.fn(async () => {}),
    setShareQuality: vi.fn(),
    setShareAudioMuted: vi.fn(),
    setPeerPlayback: vi.fn(),
    forceMute: vi.fn(),
    remotePeerGone: vi.fn(),
    remoteShareStopped: vi.fn(),
    peerLevels: vi.fn(() => new Map<string, number>([["r1", 0.5]])),
    selectPresenter: vi.fn(),
  } as unknown as FakeBackend;
  return backend;
}

function buildTransport() {
  const mesh = fakeMesh();
  const presenter = new VideoPresenter({});
  const audioSinks = new AudioSinks({ create: () => ({ srcObject: null, autoplay: true, muted: false }) });
  const errors: Array<[string, string | undefined]> = [];
  let backend: FakeBackend | null = null;
  const factory = vi.fn(async (opts: SfuBackendOptions) => {
    backend = fakeBackend(opts);
    return backend as unknown as SfuBackend;
  });
  const hybrid = new HybridMediaTransport({
    mesh,
    presenter,
    audioSinks,
    playbackFor: () => ({ volume: 0.8, muted: false }),
    events: { onError: (message, code) => errors.push([message, code]) },
    sfuFactory: factory as unknown as (options: SfuBackendOptions) => Promise<SfuBackend>,
  });
  return { hybrid, mesh, presenter, audioSinks, errors, factory, getBackend: () => backend };
}

describe("SFU helpers", () => {
  test("presenter presets map to ordered screen-share simulcast ladders", () => {
    const data = screenShareSimulcast("data");
    const balanced = screenShareSimulcast("balanced");
    const sharp = screenShareSimulcast("sharp");
    expect(data.primary).toEqual({ width: 640, height: 360, frameRate: 12, maxBitrate: 400_000 });
    expect(balanced.primary).toEqual({ width: 1280, height: 720, frameRate: 15, maxBitrate: 1_200_000 });
    expect(sharp.primary).toEqual({ width: 1920, height: 1080, frameRate: 24, maxBitrate: 3_000_000 });
    for (const map of [data, balanced, sharp]) {
      expect(map.audioSimulcast).toBe(false);
      const ladder = [...map.layers, map.primary];
      for (let i = 1; i < ladder.length; i++) {
        expect(ladder[i]!.height).toBeGreaterThan(ladder[i - 1]!.height);
        expect(ladder[i]!.maxBitrate).toBeGreaterThan(ladder[i - 1]!.maxBitrate);
      }
    }
    const defaults = sfuPublishDefaults("sharp");
    expect(defaults.simulcast).toBe(true);
    expect(defaults.screenShareSimulcastLayers).toEqual(sharp.layers);
  });

  test("grant validation rejects camera, insecure URLs, expired/missing tokens", () => {
    expect(isUsableSfuGrant(grant())).toBe(true);
    expect(isUsableSfuGrant(grant({ canPublishSources: ["microphone", "camera"] }))).toBe(false);
    expect(isUsableSfuGrant(grant({ url: "https://sfu.example.test" }))).toBe(false);
    expect(isUsableSfuGrant(grant({ accessToken: "" }))).toBe(false);
    expect(isUsableSfuGrant(grant({ canPublish: true, canPublishSources: [] }))).toBe(false);
    expect(isUsableSfuGrant(grant({ canPublish: false, canSubscribe: false }))).toBe(false);
    expect(isUsableSfuGrant(null)).toBe(false);
    expect(sessionIdFromSfuIdentity("p_me#abcd1234")).toBe("p_me");
    expect(sessionIdFromSfuIdentity("plain")).toBe("plain");
  });
});

describe("HybridMediaTransport", () => {
  test("valid grant activates the SFU backend with mesh-owned local media", async () => {
    const { hybrid, mesh, factory, getBackend } = buildTransport();
    const micTrack = fakeTrack("audio");
    mesh.micStream = fakeStream([micTrack]);
    mesh.shareStream = fakeStream([fakeTrack("video"), fakeTrack("audio")]);
    const peer = {} as RTCPeerConnection;
    mesh.peers.set("p2", peer);

    await hybrid.applySfuGrant(grant());
    const backend = getBackend()!;
    expect(factory).toHaveBeenCalledTimes(1);
    expect(hybrid.sfuActive()).toBe(true);
    expect(hybrid.sfuGrantSummary()).toEqual({
      room: "voffice-v1:region:large1",
      scopeId: "region:large1",
      expiresAt: 2_000_000_000,
      canPublish: true,
    });
    // In-flight mesh connections for the old path are torn down.
    expect(mesh.calls["teardown"]?.[0]).toEqual([["p2"]]);
    expect(backend.connect).toHaveBeenCalledWith(
      grant(),
      {
        micStream: mesh.micStream,
        micEnabled: true,
        shareStream: mesh.shareStream,
        shareAudioMuted: false,
        quality: "balanced",
      }
    );
    // Mesh join/offer traffic is ignored while SFU is active.
    await hybrid.onScopeJoined(["p3"]);
    expect(mesh.calls["joined"]).toBeUndefined();
    expect(hybrid.peers).toBe(mesh.peers);
  });

  test("camera-granting or malformed grants are rejected without leaving mesh", async () => {
    const { hybrid, factory, errors } = buildTransport();
    await hybrid.applySfuGrant(grant({ canPublishSources: ["microphone", "camera"] }));
    expect(factory).not.toHaveBeenCalled();
    expect(hybrid.sfuActive()).toBe(false);
    expect(errors.some(([msg]) => msg.includes("rejected"))).toBe(true);

    await hybrid.applySfuGrant(grant({ url: "javascript:alert(1)" }));
    expect(factory).not.toHaveBeenCalled();
    expect(hybrid.sfuActive()).toBe(false);
  });

  test("mic, share, quality and audio-mute delegate to both mesh and SFU", async () => {
    const { hybrid, mesh, getBackend } = buildTransport();
    const micTrack = fakeTrack("audio");
    const mic = fakeStream([micTrack]);
    mesh.micStream = mic;
    await hybrid.applySfuGrant(grant());
    const backend = getBackend()!;
    backend.publishMicrophone.mockClear();
    backend.publishScreenShare.mockClear();

    expect(await hybrid.setMic(true)).toBe(true);
    expect(backend.publishMicrophone).toHaveBeenLastCalledWith(mic, true);
    expect(micTrack.enabled).toBe(true);
    expect(await hybrid.setMic(false)).toBe(true);
    expect(backend.publishMicrophone).toHaveBeenLastCalledWith(mic, false);

    const share = fakeStream([fakeTrack("video")]);
    mesh.shareStream = share;
    expect(await hybrid.setShare(true)).toBe(true);
    expect(mesh.calls["setShare"]).toEqual([[true]]);
    expect(backend.publishScreenShare).toHaveBeenLastCalledWith(share, {
      muted: false,
      quality: "balanced",
    });
    await hybrid.setShare(false);
    expect(backend.publishScreenShare).toHaveBeenLastCalledWith(null, {
      muted: false,
      quality: "balanced",
    });

    hybrid.setShareQuality?.("sharp");
    expect(mesh.calls["setShareQuality"]).toEqual([["sharp"]]);
    expect(backend.setShareQuality).toHaveBeenCalledWith("sharp");
    mesh.shareStream = share;
    await hybrid.replaceShare();
    expect(mesh.calls["replaceShare"]).toBeUndefined(); // mesh replace handled via fake fn not recorded
    expect(backend.publishScreenShare).toHaveBeenCalledWith(share, { muted: false, quality: "sharp" });
    mesh.shareAudioMuted = () => true;
    expect(hybrid.shareAudioMuted()).toBe(true);
    hybrid.setShareAudioMuted?.(true);
    expect(backend.setShareAudioMuted).toHaveBeenCalledWith(true);
  });

  test("clear/close/disconnect return to mesh and merge levels", async () => {
    const { hybrid, mesh, getBackend, presenter, audioSinks } = buildTransport();
    await hybrid.applySfuGrant(grant());
    const backend = getBackend()!;
    (mesh.peerLevels as unknown as { mockReturnValue: (v: Map<string, number>) => void }).mockReturnValue(
      new Map([["pm", 0.2]])
    );
    expect(hybrid.micLevel()).toBe(0.25);
    expect(hybrid.peerLevels()).toEqual(
      new Map([
        ["pm", 0.2],
        ["r1", 0.5],
      ])
    );

    hybrid.setPeerPlayback("p9", 0.4, true);
    expect(backend.setPeerPlayback).toHaveBeenCalledWith("p9", 0.4, true);
    hybrid.remotePeerGone("p9");
    expect(backend.remotePeerGone).toHaveBeenCalledWith("p9");
    hybrid.remoteShareStopped("p9");
    expect(backend.remoteShareStopped).toHaveBeenCalledWith("p9");
    hybrid.selectPresenter?.("p9");
    expect(backend.selectPresenter).toHaveBeenCalledWith("p9");

    // The backend's unintentional disconnect callback (Room Service kick or
    // duplicate identity) drops back to the peer-mesh path.
    const options = (backend as unknown as { options: SfuBackendOptions }).options;
    options.onDisconnected?.("PARTICIPANT_REMOVED");
    expect(hybrid.sfuActive()).toBe(false);
    expect(hybrid.sfuGrantSummary()).toBeNull();

    await hybrid.applySfuGrant(grant({ grantId: "grant_2", identity: "p_me#ef567890" }));
    const second = getBackend()!;
    hybrid.clearSfuGrant("other-room");
    expect(second.disconnect).not.toHaveBeenCalled();
    hybrid.clearSfuGrant("voffice-v1:region:large1");
    expect(second.disconnect).toHaveBeenCalledTimes(1);
    expect(hybrid.sfuActive()).toBe(false);

    await hybrid.applySfuGrant(grant());
    const third = getBackend()!;
    hybrid.closeAll();
    expect(third.disconnect).toHaveBeenCalledTimes(1);
    expect(mesh.calls["closeAll"]).toBeDefined();
    expect(presenter).toBeInstanceOf(VideoPresenter);
    expect(audioSinks).toBeInstanceOf(AudioSinks);
  });

  test("MediaController default transport is HybridMediaTransport and exposes SFU delegates", async () => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const conn = {
      state: { meId: "me", scopeOf: new Map(), participants: new Map() },
      sendRelay: vi.fn(),
    } as unknown as Connection;
    const ctl = new MediaController(conn, { onError: vi.fn() }, () => {}, () => {});
    const hybrid = ctl.transport as HybridMediaTransport;
    expect(hybrid).toBeInstanceOf(HybridMediaTransport);
    expect(typeof ctl.applySfuGrant).toBe("function");
    expect(typeof ctl.clearSfuGrant).toBe("function");
    ctl.clearSfuGrant();
  });
});
