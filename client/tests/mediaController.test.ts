// MediaController/MeshTransport: state machine, voice policy
// locks, PTT, device/preferences ports and ≤10 mesh cap, driven with fake
// transports/PCs and no browser stack.
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  MediaController,
  type MediaEvents,
  MeshTransport,
} from "../src/media";
import type { SfuBackend } from "../src/media/sfuBackend";
import { AUDIO_PREFS_KEY } from "../src/audioPrefs";
import { SFU_PUBLISH_SOURCES } from "../src/sfu";
import type { Connection } from "../src/connection";

function fakeConn(meId = "aaa") {
  const sent: string[] = [];
  const conn = {
    state: { meId, scopeOf: new Map<string, Set<string>>(), participants: new Map() },
    sendRelay: (kind: string, target: string, sdp: string, candidate: string) =>
      sent.push(`${kind}:${target}:${sdp}:${candidate}`),
  } as unknown as Connection;
  return { conn, sent };
}

class FakeTransport {
  peers = new Map<string, RTCPeerConnection>();
  micCalls: boolean[] = [];
  shareCalls: boolean[] = [];
  playback: Array<[string, number, boolean]> = [];
  deviceCalls: Array<string | undefined> = [];
  iceRestarts: string[] = [];
  audioProcessing: Array<[boolean, boolean]> = [];
  shareQualityCalls: string[] = [];
  selectedPresenters: string[] = [];
  joined: string[][] = [];
  left: string[][] = [];
  micResult = true;
  deviceResult = true;
  async dial(): Promise<void> {}
  async onScopeJoined(joined: string[]): Promise<void> {
    this.joined.push(joined);
  }
  onScopeLeft(left: string[]): void {
    this.left.push(left);
  }
  async onOffer(): Promise<void> {}
  async onAnswer(): Promise<void> {}
  async onIce(): Promise<void> {}
  teardown(): void {}
  closeAll(): void {}
  async setMic(on: boolean): Promise<boolean> {
    this.micCalls.push(on);
    return this.micResult;
  }
  async setShare(on: boolean): Promise<boolean> {
    this.shareCalls.push(on);
    return true;
  }
  replaceCalls = 0;
  replaceResult = true;
  async replaceShare(): Promise<boolean> {
    this.replaceCalls++;
    return this.replaceResult;
  }
  shareAudioAvail = true;
  shareAudioMutedFlag = false;
  shareAudioSet: boolean[] = [];
  shareAudioAvailable(): boolean {
    return this.shareAudioAvail;
  }
  shareAudioMuted(): boolean {
    return this.shareAudioMutedFlag;
  }
  setShareAudioMuted(muted: boolean): boolean {
    if (!this.shareAudioAvail) return false;
    this.shareAudioSet.push(muted);
    this.shareAudioMutedFlag = muted;
    return true;
  }
  forceMute(): void {}
  remotePeerGone(): void {}
  remoteShareStopped(): void {}
  setPeerPlayback(peerId: string, volume: number, muted: boolean): void {
    this.playback.push([peerId, volume, muted]);
  }
  preferredDevices: Array<string | undefined> = [];
  level = 0;
  peerLevelsMap = new Map<string, number>();
  setPreferredAudioDevice(deviceId: string | undefined): void {
    this.preferredDevices.push(deviceId);
  }
  setAudioProcessing(noiseSuppression: boolean, echoCancellation: boolean): void {
    this.audioProcessing.push([noiseSuppression, echoCancellation]);
  }
  setShareQuality(quality: string): void {
    this.shareQualityCalls.push(quality);
  }
  selectPresenter(peerId: string): void {
    this.selectedPresenters.push(peerId);
  }
  micLevel(): number {
    return this.level;
  }
  peerLevels(): Map<string, number> {
    return this.peerLevelsMap;
  }
  async setAudioDevice(deviceId: string | undefined): Promise<boolean> {
    this.deviceCalls.push(deviceId);
    if (this.deviceResult) this.preferredDevices.push(deviceId);
    return this.deviceResult;
  }
  async restartIce(peerId: string): Promise<void> {
    this.iceRestarts.push(peerId);
  }
}

function controller(transport = new FakeTransport()) {
  const { conn } = fakeConn();
  const events: MediaEvents = { onError: vi.fn(), onState: vi.fn() };
  const mic = vi.fn();
  const share = vi.fn();
  const ctl = new MediaController(conn, events, mic, share, {}, transport as never);
  return { ctl, transport, events, mic, share };
}

beforeEach(() => {
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [], getAudioTracks: () => [] })),
      getDisplayMedia: vi.fn(async () => ({ getTracks: () => [] })),
    },
  });
});

describe("MediaController", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  test("mic state transitions and typed permission failure", async () => {
    const { ctl, transport, mic, events } = controller();
    expect(ctl.mediaState).toBe("idle");
    expect(await ctl.setMic(true)).toBe(true);
    expect(ctl.mediaState).toBe("active");
    expect(mic).toHaveBeenCalledWith(true);
    expect(await ctl.setMic(false)).toBe(true);
    expect(ctl.mediaState).toBe("muted");
    transport.micResult = false;
    expect(await ctl.setMic(true)).toBe(false);
    expect(ctl.mediaState).toBe("error");
    expect(events.onError).toHaveBeenCalledWith(
      "Microphone unavailable — check your browser permissions",
      "permission_denied"
    );
  });

  test("insecure mobile HTTP pages explain the HTTPS requirement without invoking capture", async () => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      isSecureContext: false,
    });
    const { ctl, transport, events, mic, share } = controller();
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls).toEqual([]);
    expect(mic).toHaveBeenLastCalledWith(false);
    expect(ctl.mediaState).toBe("error");
    expect(events.onError).toHaveBeenLastCalledWith(
      "Microphone needs HTTPS — open vOffice over https:// to enable voice",
      "insecure_context"
    );
    expect(await ctl.setShare(true)).toBe(false);
    expect(transport.shareCalls).toEqual([]);
    expect(share).toHaveBeenLastCalledWith(false);
    expect(events.onError).toHaveBeenLastCalledWith(
      "Screen share needs HTTPS — open vOffice over https:// to present",
      "insecure_context"
    );
  });

  test("missing display capture reports unsupported on mobile browsers while mic stays usable", async () => {
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn() },
    });
    const { ctl, transport, events, share } = controller();
    expect(await ctl.setShare(true)).toBe(false);
    expect(transport.shareCalls).toEqual([]);
    expect(share).toHaveBeenLastCalledWith(false);
    expect(events.onError).toHaveBeenLastCalledWith(
      "Screen sharing isn't available in this browser — try Safari 27+ on iOS or a desktop browser",
      "unsupported"
    );
    expect(await ctl.setMic(true)).toBe(true);
    expect(transport.micCalls).toEqual([true]);
  });

  test("missing microphone capture reports unsupported without calling the transport", async () => {
    vi.stubGlobal("navigator", { mediaDevices: {} });
    const { ctl, transport, events, mic } = controller();
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls).toEqual([]);
    expect(mic).toHaveBeenLastCalledWith(false);
    expect(ctl.mediaState).toBe("error");
    expect(events.onError).toHaveBeenLastCalledWith(
      "Microphone capture isn't available in this browser",
      "unsupported"
    );
  });

  test("listen-only stage and outside-scope lock block mic/share with typed errors", async () => {
    const { ctl, transport, events, mic, share } = controller();
    ctl.applyVoicePolicy("listener", true);
    expect(ctl.mediaState).toBe("listen-only");
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls).toEqual([]);
    expect(mic).toHaveBeenLastCalledWith(false);
    expect(events.onError).toHaveBeenCalledWith(
      "Listen-only stage — microphone is off",
      "listen_only"
    );
    expect(await ctl.setShare(true)).toBe(false);
    expect(transport.shareCalls).toEqual([]);

    ctl.applyVoicePolicy("active", false, true);
    expect(ctl.mediaState).toBe("outside");
    expect(await ctl.setMic(true)).toBe(false);
    expect(events.onError).toHaveBeenCalledWith(
      "Step into a voice area to unmute",
      "outside_voice"
    );
    // Demotion also stops an already-live local share.
    ctl.applyVoicePolicy("active", false);
    expect(await ctl.setShare(true)).toBe(true);
    expect(transport.shareCalls.at(-1)).toBe(true);
    ctl.applyVoicePolicy("listener", true);
    await Promise.resolve();
    await Promise.resolve();
    expect(transport.shareCalls.at(-1)).toBe(false);
    expect(share).toHaveBeenLastCalledWith(false);
    expect(ctl.sharing).toBe(false);

    ctl.applyVoicePolicy("active", false);
    expect(await ctl.setShare(true)).toBe(true);
    ctl.applyVoicePolicy("active", false, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(transport.shareCalls.at(-1)).toBe(false);
    expect(share).toHaveBeenLastCalledWith(false);
    expect(ctl.sharing).toBe(false);

    // policy becomes active again → mic allowed
    ctl.applyVoicePolicy("active", false);
    expect(await ctl.setMic(true)).toBe(true);
  });

  test("S1 replaceShare delegates to transport without re-firing share state, and reports failure", async () => {
    const { ctl, transport, events, share } = controller();
    expect(await ctl.setShare(true)).toBe(true);
    expect(share).toHaveBeenCalledTimes(1);
    expect(await ctl.replaceShare()).toBe(true);
    expect(transport.replaceCalls).toBe(1);
    expect(transport.shareCalls).toEqual([true]);
    expect(share).toHaveBeenCalledTimes(1);
    expect(events.onError).not.toHaveBeenCalled();

    transport.replaceResult = false;
    expect(await ctl.replaceShare()).toBe(false);
    expect(transport.replaceCalls).toBe(2);
    expect(events.onError).toHaveBeenLastCalledWith("Couldn't replace the shared screen — try again");

    // Idle: Replace starts a normal share.
    const fresh = controller();
    expect(await fresh.ctl.replaceShare()).toBe(true);
    expect(fresh.transport.shareCalls).toEqual([true]);
    expect(fresh.transport.replaceCalls).toBe(0);
  });

  test("S2 share-audio availability/mute delegate through the transport only while sharing", async () => {
    const { ctl, transport } = controller();
    expect(ctl.shareAudioAvailable()).toBe(false);
    expect(ctl.setShareAudioMuted(true)).toBe(false);
    expect(transport.shareAudioSet).toEqual([]);

    expect(await ctl.setShare(true)).toBe(true);
    expect(ctl.shareAudioAvailable()).toBe(true);
    expect(ctl.shareAudioMuted()).toBe(false);
    expect(ctl.setShareAudioMuted(true)).toBe(true);
    expect(transport.shareAudioSet).toEqual([true]);
    expect(ctl.shareAudioMuted()).toBe(true);
    expect(ctl.setShareAudioMuted(false)).toBe(true);
    expect(ctl.shareAudioMuted()).toBe(false);

    transport.shareAudioAvail = false;
    expect(ctl.shareAudioAvailable()).toBe(false);
    expect(ctl.setShareAudioMuted(true)).toBe(false);
    expect(transport.shareAudioSet).toEqual([true, false]);

    await ctl.setShare(false);
    expect(ctl.shareAudioAvailable()).toBe(false);
  });

  test("PTT hold/release gates mic and window blur releases safely", async () => {
    const { ctl, transport } = controller();
    expect(await ctl.setMic(true)).toBe(true);
    ctl.setPushToTalk(true);
    expect(transport.micCalls.at(-1)).toBe(false);
    await ctl.pressPushToTalk();
    expect(transport.micCalls.at(-1)).toBe(true);
    expect(ctl.mediaState).toBe("active");
    await ctl.releasePushToTalk();
    expect(transport.micCalls.at(-1)).toBe(false);
    expect(ctl.mediaState).toBe("muted");
    // not-held PTT blocks an attempted mic activation
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls.at(-1)).toBe(false);
    ctl.setPushToTalk(false);
    expect(await ctl.setMic(true)).toBe(true);
  });

  test("per-peer volume/mute and output volume multiply and delegate", () => {
    const { ctl, transport } = controller();
    ctl.setPeerVolume("p1", 0.5);
    ctl.setPeerMuted("p1", true);
    expect(transport.playback.at(-1)).toEqual(["p1", 0.5, true]);
    ctl.setOutputVolume(0.5);
    expect(transport.playback.at(-1)).toEqual(["p1", 0.25, true]);
    ctl.setPeerMuted("p1", false);
    ctl.setPeerVolume("p1", 2);
    expect(transport.playback.at(-1)).toEqual(["p1", 0.5, false]);
    ctl.setOutputVolume(1);
    expect(transport.playback.at(-1)).toEqual(["p1", 1, false]);
    ctl.setChimeEnabled(false);
    expect(ctl.preferences.chimeEnabled).toBe(false);
  });

  test("device listing, selection and failure surface typed results", async () => {
    const { ctl, transport, events } = controller();
    vi.stubGlobal("navigator", {
      mediaDevices: {
        enumerateDevices: vi.fn(async () => [
          { kind: "audioinput", deviceId: "mic1", label: "Built-in", groupId: "g" },
          { kind: "audiooutput", deviceId: "spk1", label: "Speakers", groupId: "g" },
        ]),
      },
    });
    const devices = await ctl.listAudioDevices();
    expect(devices.map((d) => d.deviceId)).toEqual(["mic1"]);
    expect(await ctl.selectInputDevice("mic1")).toBe(true);
    expect(ctl.preferences.inputDeviceId).toBe("mic1");
    expect(transport.deviceCalls).toEqual(["mic1"]);
    transport.deviceResult = false;
    expect(await ctl.selectInputDevice("bad")).toBe(false);
    expect(ctl.mediaState).toBe("error");

    vi.stubGlobal("navigator", {
      mediaDevices: { enumerateDevices: vi.fn(async () => { throw new Error("denied"); }) },
    });
    expect(await ctl.listAudioDevices()).toEqual([]);
    expect(events.onError).toHaveBeenCalledWith(
      "Couldn't list microphones",
      "device_unavailable"
    );
  });

  test("transient closeAll(true) resets stale policy locks so welcome can restore mic", async () => {
    const { ctl, transport, mic } = controller();
    ctl.applyVoicePolicy("listener", true);
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls).toEqual([]);
    ctl.closeAll(true);
    // policy flags cleared for the fresh scope that follows welcome
    expect(await ctl.setMic(true)).toBe(true);
    expect(transport.micCalls.at(-1)).toBe(true);

    ctl.applyVoicePolicy("active", false, true); // outside lock
    ctl.closeAll(true);
    expect(await ctl.setMic(true)).toBe(true);

    // The host keeps desired intent across the transient close; the
    // controller itself clears live flags but does not fire false callbacks.
    mic.mockClear();
    ctl.closeAll(true);
    expect(mic).not.toHaveBeenCalled();
    expect(ctl.mediaState).toBe("idle");
  });

  test("PTT hold resets on transient close while the PTT preference stays safe", async () => {
    const { ctl, transport, mic } = controller();
    ctl.setPushToTalk(true);
    await ctl.pressPushToTalk();
    expect(transport.micCalls.at(-1)).toBe(true);
    expect(ctl.mediaState).toBe("active");
    ctl.closeAll(true);
    expect(ctl.mediaState).toBe("idle");
    expect(mic).not.toHaveBeenCalledWith(false); // host intent preserved
    // Preference remains enabled: an unheld mic does not auto-arm.
    const callsBefore = transport.micCalls.length;
    expect(await ctl.setMic(true)).toBe(false);
    expect(transport.micCalls.length).toBe(callsBefore);
    // Pressing the held PTT again recovers live mic.
    await ctl.pressPushToTalk();
    expect(transport.micCalls.at(-1)).toBe(true);
    expect(ctl.mediaState).toBe("active");
  });

  test("microphone level clamps transport RMS and is zero while mic is off", async () => {
    const { ctl, transport } = controller();
    transport.level = 0.9;
    expect(ctl.micLevel()).toBe(0);
    expect(await ctl.setMic(true)).toBe(true);
    expect(ctl.micLevel()).toBeCloseTo(0.9);
    transport.level = 2;
    expect(ctl.micLevel()).toBe(1);
    transport.level = -1;
    expect(ctl.micLevel()).toBe(0);
    expect(await ctl.setMic(false)).toBe(true);
    transport.level = 0.5;
    expect(ctl.micLevel()).toBe(0);
  });

  test("peerLevels forwards and clamps remote speaking levels", () => {
    const { ctl, transport } = controller();
    transport.peerLevelsMap.set("p1", 0.4);
    transport.peerLevelsMap.set("p2", 2);
    transport.peerLevelsMap.set("p3", -1);
    transport.peerLevelsMap.set("p4", Number.NaN);
    expect([...ctl.peerLevels()]).toEqual([
      ["p1", 0.4],
      ["p2", 1],
      ["p3", 0],
    ]);
  });

  test("preferences persist to storage and hydrate a fresh controller (incl. preferred device)", async () => {
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    vi.stubGlobal("localStorage", fakeStorage);
    try {
      const a = controller();
      a.ctl.setChimeEnabled(false);
      a.ctl.setPushToTalk(true);
      a.ctl.setOutputVolume(0.4);
      a.ctl.setPeerVolume("p9", 0.3);
      a.ctl.setPeerMuted("p9", true);
      expect(await a.ctl.selectInputDevice("mic9")).toBe(true);
      expect(a.transport.preferredDevices.at(-1)).toBe("mic9");
      const storedRaw = mem.get(AUDIO_PREFS_KEY);
      expect(storedRaw).toBeTruthy();
      expect(JSON.parse(storedRaw ?? "{}")).toMatchObject({
        version: 1,
        pttEnabled: true,
        chimeEnabled: false,
        inputDeviceId: "mic9",
        outputVolume: 0.4,
        peerVolumes: { p9: 0.3 },
        peerMuted: ["p9"],
      });

      const b = controller();
      expect(b.ctl.preferences.pttEnabled).toBe(true);
      expect(b.ctl.preferences.chimeEnabled).toBe(false);
      expect(b.ctl.preferences.inputDeviceId).toBe("mic9");
      expect(b.ctl.preferences.outputVolume).toBe(0.4);
      expect(b.ctl.preferences.peerVolumes.get("p9")).toBe(0.3);
      expect(b.ctl.preferences.peerMuted.has("p9")).toBe(true);
      // Hydrated device preference is handed to the transport at construction.
      expect(b.transport.preferredDevices).toEqual(["mic9"]);

      // Selecting system default clears and persists the omission.
      expect(await b.ctl.selectInputDevice(undefined)).toBe(true);
      expect(b.ctl.preferences.inputDeviceId).toBeUndefined();
      expect(JSON.parse(mem.get(AUDIO_PREFS_KEY) ?? "{}")).not.toHaveProperty(
        "inputDeviceId"
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("failed preference writes/reads degrade to defaults", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    try {
      const { ctl, transport } = controller();
      expect(ctl.preferences.chimeEnabled).toBe(true);
      ctl.setChimeEnabled(false);
      expect(ctl.preferences.chimeEnabled).toBe(false);
      expect(transport.micCalls).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("scope delegation and ICE restart go through the transport seam", async () => {
    const { ctl, transport } = controller();
    await ctl.onScopeJoined(["p1", "p2"]);
    expect(transport.joined).toEqual([["p1", "p2"]]);
    expect(ctl.mediaState).toBe("muted");
    ctl.onScopeLeft(["p1"]);
    expect(transport.left).toEqual([["p1"]]);
    await ctl.restartIce("p2");
    expect(transport.iceRestarts).toEqual(["p2"]);
  });

  test("MeshTransport caps growth at 10 peers and raises a typed scope_full", async () => {
    class PC {
      static count = 0;
      signalingState = "stable";
      connectionState = "connected";
      iceConnectionState = "new";
      senders: unknown[] = [];
      transceivers: unknown[] = [];
      constructor() {
        PC.count++;
      }
      addTransceiver() {
        return { sender: { replaceTrack: async () => {} } };
      }
      createOffer = async () => ({ type: "offer", sdp: "sdp" });
      setLocalDescription = async () => {};
      setRemoteDescription = async () => {};
      createAnswer = async () => ({ type: "answer", sdp: "sdp" });
      addIceCandidate = async () => {};
      getSenders() {
        return this.senders;
      }
      getTransceivers() {
        return this.transceivers;
      }
      close() {}
    }
    vi.stubGlobal("RTCPeerConnection", PC);
    vi.stubGlobal("RTCSessionDescription", class {
      constructor(public d: unknown) {}
    });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no http"); }));
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: vi.fn(async () => ({ getTracks: () => [], getAudioTracks: () => [] })) },
    });
    const { conn } = fakeConn();
    const errors: Array<[string, string | undefined]> = [];
    const transport = new MeshTransport(conn, {
      onError: (m, code) => errors.push([m, code]),
    });
    await transport.onScopeJoined(["p01", "p02", "p03", "p04", "p05", "p06", "p07", "p08", "p09", "p10", "p11"]);
    expect(PC.count).toBe(10);
    expect(transport.peers.size).toBe(10);
    expect(errors.some(([, code]) => code === "scope_full")).toBe(true);
  });
});

describe("MediaController input processing", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  test("toggles noise suppression / echo cancellation, applies through the transport and persists", () => {
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    vi.stubGlobal("localStorage", fakeStorage);
    try {
      const a = controller();
      // Construction hands the default-on prefs to the transport.
      expect(a.transport.audioProcessing[0]).toEqual([true, true]);
      a.ctl.setNoiseSuppression(false);
      expect(a.ctl.preferences.noiseSuppression).toBe(false);
      expect(a.transport.audioProcessing.at(-1)).toEqual([false, true]);
      a.ctl.setEchoCancellation(false);
      expect(a.ctl.preferences.echoCancellation).toBe(false);
      expect(a.transport.audioProcessing.at(-1)).toEqual([false, false]);
      const raw = mem.get(AUDIO_PREFS_KEY);
      expect(raw).toBeTruthy();
      expect(JSON.parse(raw ?? "{}")).toMatchObject({
        noiseSuppression: false,
        echoCancellation: false,
      });

      // Hydration applies stored prefs at construction.
      const b = controller();
      expect(b.ctl.preferences.noiseSuppression).toBe(false);
      expect(b.ctl.preferences.echoCancellation).toBe(false);
      expect(b.transport.audioProcessing.at(-1)).toEqual([false, false]);
      b.ctl.setNoiseSuppression(true);
      expect(b.transport.audioProcessing.at(-1)).toEqual([true, false]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("MediaController share quality + presenter selection", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
  });

  test("quality preset persists, hydrates and drives transport; presenter selection delegates", () => {
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    });
    try {
      const a = controller();
      // Constructor hands the default balanced preset to the transport.
      expect(a.transport.shareQualityCalls[0]).toBe("balanced");
      a.ctl.setShareQuality("sharp");
      expect(a.ctl.preferences.shareQuality).toBe("sharp");
      expect(a.transport.shareQualityCalls.at(-1)).toBe("sharp");
      expect(JSON.parse(mem.get("voffice.share-prefs.v1") ?? "{}")).toEqual({
        version: 1,
        quality: "sharp",
      });
      // invalid quality is ignored
      a.ctl.setShareQuality("ultra" as never);
      expect(a.ctl.preferences.shareQuality).toBe("sharp");

      const b = controller();
      expect(b.ctl.preferences.shareQuality).toBe("sharp");
      expect(b.transport.shareQualityCalls[0]).toBe("sharp");
      b.ctl.setShareQuality("data");
      expect(b.transport.shareQualityCalls.at(-1)).toBe("data");

      expect(a.ctl.selectPresenter("p2")).toBe(true);
      expect(a.transport.selectedPresenters).toEqual(["p2"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("MediaController + LocalMediaCapture + HybridMediaTransport wiring", () => {
  function makeLiveTrack(kind: "audio" | "video") {
    const listeners = new Map<string, Array<() => void>>();
    const track = {
      kind,
      enabled: true,
      readyState: "live",
      stopped: false,
      stop() {
        this.stopped = true;
        this.readyState = "ended";
      },
      addEventListener(type: string, cb: () => void) {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      },
      emit(type: string) {
        for (const cb of listeners.get(type) ?? []) cb();
      },
    };
    return track;
  }

  function makeLiveStream(tracks: Array<ReturnType<typeof makeLiveTrack>>): MediaStream {
    return {
      getTracks: () => tracks,
      getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
      getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    } as unknown as MediaStream;
  }

  test("default hybrid wiring emits onMicChanged and onShareChanged once per toggle and syncs native share end", async () => {
    const micTrack = makeLiveTrack("audio");
    const shareVideo = makeLiveTrack("video");
    const shareAudio = makeLiveTrack("audio");
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => makeLiveStream([micTrack])),
        getDisplayMedia: vi.fn(async () => makeLiveStream([shareVideo, shareAudio])),
      },
    });
    try {
      const { conn } = fakeConn();
      const mic = vi.fn();
      const share = vi.fn();
      const ctl = new MediaController(conn, { onError: vi.fn() }, mic, share);

      expect(await ctl.setMic(true)).toBe(true);
      expect(mic).toHaveBeenCalledTimes(1);
      expect(mic).toHaveBeenLastCalledWith(true);

      expect(await ctl.setMic(false)).toBe(true);
      expect(mic).toHaveBeenCalledTimes(2);
      expect(mic).toHaveBeenLastCalledWith(false);

      expect(await ctl.setShare(true)).toBe(true);
      expect(ctl.sharing).toBe(true);
      expect(share).toHaveBeenCalledTimes(1);
      expect(share).toHaveBeenLastCalledWith(true);

      // Native browser "Stop sharing" updates controller state and reports once.
      shareVideo.readyState = "ended";
      shareVideo.emit("ended");
      await new Promise((r) => setTimeout(r, 0));
      expect(ctl.sharing).toBe(false);
      expect(share).toHaveBeenCalledTimes(2);
      expect(share).toHaveBeenLastCalledWith(false);
      expect(shareAudio.stopped).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("native browser Stop sharing unpublishes from active SFU backend and clears controller state once", async () => {
    const shareVideo = makeLiveTrack("video");
    const shareStream = makeLiveStream([shareVideo]);
    vi.stubGlobal("window", {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("navigator", {
      mediaDevices: {
        getUserMedia: vi.fn(async () => makeLiveStream([makeLiveTrack("audio")])),
        getDisplayMedia: vi.fn(async () => shareStream),
      },
    });
    try {
      const { conn } = fakeConn();
      const events: MediaEvents = { onError: vi.fn(), onShareAudio: vi.fn() };
      const mic = vi.fn();
      const share = vi.fn();
      const publishScreenShare = vi.fn(async () => {});
      const backend = {
        kind: "livekit",
        state: "connected",
        room: "voffice-v1:region:large1",
        connect: vi.fn(async () => {}),
        disconnect: vi.fn(async () => {}),
        publishMicrophone: vi.fn(async () => {}),
        publishScreenShare,
        setShareQuality: vi.fn(),
        setShareAudioMuted: vi.fn(),
        setPeerPlayback: vi.fn(),
        forceMute: vi.fn(),
        remotePeerGone: vi.fn(),
        remoteShareStopped: vi.fn(),
        peerLevels: vi.fn(() => new Map<string, number>()),
        selectPresenter: vi.fn(),
      } as unknown as SfuBackend;
      const ctl = new MediaController(conn, events, mic, share, {
        sfuFactory: async () => backend,
      });
      await ctl.applySfuGrant({
        grantId: "g1",
        scopeId: "region:large1",
        room: "voffice-v1:region:large1",
        identity: "aaa#12345678",
        url: "wss://sfu.example.test",
        accessToken: "header.payload.signature",
        expiresAt: 2_000_000_000,
        canPublish: true,
        canSubscribe: true,
        canPublishSources: [...SFU_PUBLISH_SOURCES],
      });

      expect(await ctl.setShare(true)).toBe(true);
      expect(ctl.sharing).toBe(true);
      expect(share).toHaveBeenCalledTimes(1);
      expect(publishScreenShare).toHaveBeenLastCalledWith(shareStream, {
        muted: false,
        quality: "balanced",
      });

      // Native browser "Stop sharing" while on SFU unpublishes and reports share=false once.
      shareVideo.readyState = "ended";
      shareVideo.emit("ended");
      await new Promise((r) => setTimeout(r, 0));
      expect(ctl.sharing).toBe(false);
      expect(share).toHaveBeenCalledTimes(2);
      expect(share).toHaveBeenLastCalledWith(false);
      expect(publishScreenShare).toHaveBeenLastCalledWith(null, {
        muted: false,
        quality: "balanced",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("repeated setPushToTalk(true) replaces blur listener and remotePeerGone evicts peer prefs", () => {
    const blurListeners = new Set<() => void>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, cb: () => void) => {
        if (type === "blur") blurListeners.add(cb);
      },
      removeEventListener: (type: string, cb: () => void) => {
        if (type === "blur") blurListeners.delete(cb);
      },
    });
    try {
      const { ctl } = controller();
      ctl.setPushToTalk(true);
      ctl.setPushToTalk(true);
      expect(blurListeners.size).toBe(1);
      ctl.setPeerVolume("p-gone", 0.4);
      ctl.setPeerMuted("p-gone", true);
      expect(ctl.preferences.peerVolumes.has("p-gone")).toBe(true);
      expect(ctl.preferences.peerMuted.has("p-gone")).toBe(true);
      ctl.remotePeerGone("p-gone");
      expect(ctl.preferences.peerVolumes.has("p-gone")).toBe(false);
      expect(ctl.preferences.peerMuted.has("p-gone")).toBe(false);
      ctl.closeAll();
      expect(blurListeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
