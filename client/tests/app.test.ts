// dispatchFrame (app.ts) — the client's single inbound path, driven by the
// wire fixtures. Asserts observable state transitions: welcome enrolls me,
// gone removes, self-presence resyncs, chat notes land, unknown kinds no-op.

import { describe, expect, test, vi, afterEach } from "vitest";
import { chime } from "../src/audio";
import { dispatchFrame } from "../src/app";
import { ClientState } from "../src/state";

vi.mock("../src/audio", () => ({ chime: vi.fn(), unlockAudio: vi.fn() }));
import type { ServerFrame } from "../src/wire";
import type { AppDeps } from "../src/app";
import { overlayBridge } from "../src/app/overlay-bridge";
import { statusBridge } from "../src/app/status-bridge";

afterEach(() => vi.unstubAllGlobals());

const frame = (t: string, payload: Record<string, unknown>): ServerFrame =>
  ({ v: 1, t, ...payload }) as unknown as ServerFrame;

function makeDeps() {
  const state = new ClientState();
  state.meName = "Alex";
  state.meHue = "hsl(30,55%,45%)";
  const calls: string[] = [];
  const notes: unknown[] = [];
  const acks: unknown[] = [];
  const histories: unknown[] = [];
  const errors: unknown[] = [];
  const podKnocks: unknown[] = [];
  const knockResults: unknown[] = [];
  const edits: unknown[] = [];
  const deletes: unknown[] = [];
  const reactions: unknown[] = [];
  const searchResults: unknown[] = [];
  const shareEvents: unknown[] = [];
  const motionArgs: unknown[][] = [];
  const roleRows: unknown[] = [];
  const moderationStates: unknown[] = [];
  const sent: string[] = [];
  const toasts: string[] = [];
  const mediaPreferences = {
    pttEnabled: false,
    chimeEnabled: true,
    inputDeviceId: undefined as string | undefined,
    outputVolume: 1,
    peerVolumes: new Map<string, number>(),
    peerMuted: new Set<string>(),
  };
  const deps = {
    state,
    conn: {
      sendMove: () => {},
      sendChat: () => {},
      sendWhisper: () => {},
      sendPoke: () => {},
      sendStatus: (status: string, text: string) => sent.push(`status:${status}:${text}`),
      sendMediaState: (mic: boolean, share: boolean) => sent.push(`media:${mic}:${share}`),
      sendAvatar: (style: string, hue: string) => sent.push(`avatar:${style}:${hue}`),
      hasQueuedFrame: () => false,
    } as unknown as AppDeps["conn"],
    scene: {
      addAvatar: () => calls.push("addAvatar"),
      removeAvatar: () => calls.push("removeAvatar"),
      updateAvatarMotion: (...args: unknown[]) => {
        calls.push("updateAvatarMotion");
        motionArgs.push(args);
      },
      avatarTag: () => null,
      setPeerMedia: () => {},
      setAvatarStyle: () => {},
      setAvatarHue: () => {},
      mapBounds: () => ({ w: 3200, h: 1800 }),
    } as unknown as AppDeps["scene"],
    hud: {
      onChat: (n: unknown) => {
        calls.push("onChat");
        notes.push(n);
      },
      onChatAck: (ack: unknown) => {
        calls.push("onChatAck");
        acks.push(ack);
      },
      onChatHistory: (page: unknown) => {
        calls.push("onChatHistory");
        histories.push(page);
      },
      onChatEdit: (e: unknown) => {
        calls.push("onChatEdit");
        edits.push(e);
      },
      onChatDelete: (id: unknown) => {
        calls.push("onChatDelete");
        deletes.push(id);
      },
      onReaction: (r: unknown) => {
        calls.push("onReaction");
        reactions.push(r);
      },
      onChatSearchResults: (r: unknown) => {
        calls.push("onChatSearchResults");
        searchResults.push(r);
      },
      onShareEvent: (e: unknown) => {
        calls.push("onShareEvent");
        shareEvents.push(e);
      },
      onRoles: (rows: unknown) => {
        calls.push("onRoles");
        roleRows.push(rows);
      },
      onModerationState: (s: unknown) => {
        calls.push("onModerationState");
        moderationStates.push(s);
      },
      onClaims: () => calls.push("onClaims"),
      onPodKnock: (k: unknown) => podKnocks.push(k),
      onKnockResult: (r: unknown) => knockResults.push(r),
      onBans: () => calls.push("onBans"),
      onError: (e: unknown) => {
        calls.push("onError");
        errors.push(e);
      },
      renderPlaques: () => {},
      renderDots: () => {},
      regionIdAt: () => null,
      syncSelfCard: () => calls.push("syncSelfCard"),
      regionSign: () => {},
      setPeerInCall: () => calls.push("setPeerInCall"),
      clearWhisperTo: () => calls.push("clearWhisperTo"),
      forceMute: () => calls.push("forceMute"),
      resetTransientShareUi: () => calls.push("resetTransientShareUi"),
      toast: (text: string) => {
        calls.push("toast");
        toasts.push(text);
      },
    } as unknown as AppDeps["hud"],
    media: {
      preferences: mediaPreferences,
      onScopeJoined: () => calls.push("onScopeJoined"),
      onScopeLeft: () => calls.push("onScopeLeft"),
      teardown: () => calls.push("teardown"),
      onOffer: () => {},
      onAnswer: () => {},
      onIce: () => {},
      remotePeerGone: (id: string) => calls.push(`remotePeerGone:${id}`),
      remoteShareStopped: (id: string) => calls.push(`remoteShareStopped:${id}`),
      forceMute: () => {},
      setMic: () => {
        calls.push("setMic");
        return Promise.resolve(true);
      },
    } as unknown as AppDeps["media"],
    rooms: [],
  };
  return {
    deps,
    calls,
    notes,
    acks,
    histories,
    errors,
    podKnocks,
    knockResults,
    edits,
    deletes,
    reactions,
    searchResults,
    shareEvents,
    motionArgs,
    roleRows,
    moderationStates,
    sent,
    toasts,
    mediaPreferences,
  };
}

describe("dispatchFrame", () => {
  test("welcome enrolls me and shows the gear for admins", () => {
    const { deps, calls } = makeDeps();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "hsl(30,55%,45%)",
        isAdmin: true,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.meId).toBe("me1");
    expect(deps.state.isAdmin).toBe(true);
    expect(deps.state.participants.has("me1")).toBe(true);
    expect(calls).toContain("addAvatar");
    expect(calls).toContain("resetTransientShareUi");
    expect(statusBridge.gearVisible()).toBe(true);
  });

  test("initial welcome preserves a pre-welcome queued custom look", () => {
    const { deps, sent } = makeDeps();
    deps.state.meHue = "hsl(30,55%,45%)";
    deps.state.meStyle = "c2def";
    (deps.conn as unknown as { hasQueuedFrame(kind: string): boolean }).hasQueuedFrame = (kind) =>
      kind === "avatar";
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "hsl(30,55%,45%)",
        style: "c1abc",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.meStyle).toBe("c2def");
    expect(deps.state.participantById("me1")?.style).toBe("c2def");
    expect(sent).toContain("avatar:c2def:hsl(30,55%,45%)");
  });

  test("reconnect welcome preserves and reasserts a locally customized look", () => {
    const { deps, sent } = makeDeps();
    deps.state.meId = "me1";
    deps.state.meHue = "hsl(30,55%,45%)";
    deps.state.meStyle = "c2def";
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "hsl(30,55%,45%)",
        style: "c1abc",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.meStyle).toBe("c2def");
    expect(deps.state.participantById("me1")?.style).toBe("c2def");
    expect(sent).toContain("avatar:c2def:hsl(30,55%,45%)");
  });

  test("welcome purges the previous session's world (reconnect ghosts)", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "old1";
    deps.state.addParticipant({
      id: "old1",
      name: "Alex",
      hue: "h",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      style: "megaman-x",
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    // a departed participant whose gone frame was lost during the outage
    deps.state.addParticipant({
      id: "ghost",
      name: "Maya",
      hue: "h",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      style: "megaman-x",
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    deps.state.scopeOf.set("old1", new Set(["ghost"]));
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "new1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.meId).toBe("new1");
    expect(deps.state.participants.has("old1")).toBe(false);
    expect(deps.state.participants.has("ghost")).toBe(false);
    expect(deps.state.participants.has("new1")).toBe(true);
    expect(deps.state.scopeOf.size).toBe(1); // only me, empty
    expect(calls.filter((c) => c === "removeAvatar").length).toBe(2);
  });

  test("gone presence removes the participant and clears a stale whisper target", () => {
    const { deps, calls } = makeDeps();
    deps.state.addParticipant({
      id: "p1",
      name: "Maya",
      hue: "h",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      style: "megaman-x",
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    deps.state.whisperTo = "p1";
    dispatchFrame(deps, frame("presence", { id: "p1", gone: true }));
    expect(deps.state.participants.has("p1")).toBe(false);
    expect(deps.state.whisperTo).toBeNull();
    expect(calls).toContain("clearWhisperTo");
  });

  test("self presence re-syncs my position", () => {
    const { deps } = makeDeps();
    deps.state.meId = "me1";
    deps.state.meX = 100;
    deps.state.meY = 100;
    dispatchFrame(
      deps,
      frame("presence", {
        id: "me1",
        name: "Alex",
        x: 500,
        y: 600,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        hue: "h",
      })
    );
    expect(deps.state.meX).toBe(500);
    expect(deps.state.meY).toBe(600);
    // the participant row must follow too — the occupancy chip counts
    // positions from presence and my row otherwise keeps
    // the welcome position, under-counting the room by one
    expect(deps.state.participantById("me1")?.x).toBe(500);
    expect(deps.state.participantById("me1")?.y).toBe(600);
  });

  test("chat notes land with the derived kind and C1 metadata", () => {
    const { deps, calls, notes } = makeDeps();
    dispatchFrame(
      deps,
      frame("chat", {
        kind: "everyone",
        text: "hi",
        name: "Maya",
        hue: "h",
        id: "m-42",
        ts: 1_700_000_000_500,
      })
    );
    expect(calls).toContain("onChat");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      id: "m-42",
      ts: 1_700_000_000_500,
      status: "sent",
      who: "Maya",
      kind: "everyone",
      me: false,
    });
    // Legacy server payload without id/ts gets a stable fallback id + local ts.
    dispatchFrame(deps, frame("chat", { kind: "nearby", text: "old", name: "Sam", hue: "h" }));
    expect((notes[1] as { id: string }).id).toBeTruthy();
    expect((notes[1] as { status: string }).status).toBe("sent");
    expect((notes[1] as { ts: number }).ts).toBeGreaterThan(0);
  });

  test("C3 history-page frames route to the HUD and malformed pages are ignored", () => {
    const { deps, calls, histories } = makeDeps();
    dispatchFrame(
      deps,
      frame("history-page", {
        channel: "everyone",
        room: "",
        items: [
          {
            kind: "everyone",
            text: "recent",
            name: "Maya",
            hue: "h",
            id: "m-1",
            ts: 1_700_000_000_100,
          },
        ],
        has_more: true,
        next_before_ts: 1_700_000_000_000,
        next_before_seq: 41,
      })
    );
    dispatchFrame(
      deps,
      frame("history-page", {
        channel: "region",
        room: "pod3",
        items: [],
        has_more: false,
        next_before_ts: 0,
        next_before_seq: 0,
      })
    );
    expect(histories).toEqual([
      {
        channel: "everyone",
        room: "",
        items: [
          expect.objectContaining({
            kind: "everyone",
            text: "recent",
            name: "Maya",
            id: "m-1",
            ts: 1_700_000_000_100,
          }),
        ],
        hasMore: true,
        nextBeforeTs: 1_700_000_000_000,
        nextBeforeSeq: 41,
      },
      {
        channel: "region",
        room: "pod3",
        items: [],
        hasMore: false,
        nextBeforeTs: 0,
        nextBeforeSeq: 0,
      },
    ]);
    // Wrong/absent channel + missing items array are dropped without throwing.
    dispatchFrame(deps, frame("history-page", { channel: "nearby", items: [] }));
    dispatchFrame(deps, frame("history-page", { channel: "everyone" }));
    expect(histories).toHaveLength(2);
    expect(calls.filter((c) => c === "onChatHistory")).toHaveLength(2);
  });

  test("whisper metadata + chat-ack frames route through the HUD", () => {
    const { deps, notes, acks, errors } = makeDeps();
    dispatchFrame(
      deps,
      frame("whisper", {
        from: "p2",
        name: "Maya",
        hue: "h",
        text: "psst",
        id: "w-7",
        ts: 1_700_000_000_700,
      })
    );
    expect(notes[0]).toMatchObject({
      id: "w-7",
      ts: 1_700_000_000_700,
      status: "sent",
      kind: "whisper",
      from: "p2",
    });
    dispatchFrame(deps, frame("chat-ack", { id: "m-9", ts: 1_700_000_000_900, offline: false }));
    dispatchFrame(deps, frame("chat-ack", { id: "w-9", ts: 1_700_000_000_901, offline: true }));
    expect(acks).toEqual([
      { id: "m-9", ts: 1_700_000_000_900, offline: false },
      { id: "w-9", ts: 1_700_000_000_901, offline: true },
    ]);
    // Malformed acks are ignored without wedging.
    dispatchFrame(deps, frame("chat-ack", { id: "", ts: 1 }));
    dispatchFrame(deps, frame("chat-ack", { id: "bad", ts: "noon" }));
    expect(acks).toHaveLength(2);
    // Correlated error id is preserved for the HUD failure reconciliation.
    dispatchFrame(deps, frame("error", { code: "rate_limited", message: "chat", id: "m-10" }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: "rate_limited", id: "m-10" });
  });

  test("unknown frame kinds never wedge the app", () => {
    const { deps } = makeDeps();
    expect(() => dispatchFrame(deps, frame("bogus-kind", { x: 1 }))).not.toThrow();
  });

  test("group whisper frames carry thread id + bounded member handles", () => {
    const { deps, notes } = makeDeps();
    dispatchFrame(
      deps,
      frame("whisper", {
        from: "p2",
        name: "Maya",
        hue: "hsl(30,55%,45%)",
        text: "hello team",
        id: "w-g1",
        ts: 1_700_000_000_000,
        group_id: "g-1",
        members: ["alice", "maya", "bob"],
      })
    );
    expect(notes[0]).toMatchObject({
      id: "w-g1",
      kind: "whisper",
      text: "hello team",
      from: "p2",
      groupId: "g-1",
      members: ["alice", "maya", "bob"],
    });

    // Malformed/oversized member lists degrade to a legacy single whisper
    // (or bounded group) rather than throwing.
    dispatchFrame(
      deps,
      frame("whisper", {
        from: "p2",
        name: "Maya",
        hue: "h",
        text: "bad group",
        id: "w-g2",
        group_id: "x".repeat(65),
        members: ["alice"],
      })
    );
    expect(notes[1]).not.toHaveProperty("groupId");
    dispatchFrame(
      deps,
      frame("whisper", {
        from: "p2",
        name: "Maya",
        hue: "h",
        text: "bounded",
        id: "w-g3",
        group_id: "g-3",
        members: ["u1", "u2", "u3", "u4", "u5", "u6", "u7", "u8", "u9", "u10", "u11"],
      })
    );
    expect((notes[2] as { members?: string[] }).members).toHaveLength(9);
  });

  test("knock-out/knock-result route and malformed frames are ignored", () => {
    const { deps, podKnocks, knockResults } = makeDeps();
    dispatchFrame(
      deps,
      frame("knock-out", {
        region: "pod1",
        from: "p2",
        username: "bob",
        name: "Bob",
        hue: "hsl(200,55%,45%)",
      })
    );
    dispatchFrame(deps, frame("knock-result", { region: "pod1", accepted: true, by: "Maya" }));
    expect(podKnocks).toEqual([
      { region: "pod1", from: "p2", username: "bob", name: "Bob", hue: "hsl(200,55%,45%)" },
    ]);
    expect(knockResults).toEqual([{ region: "pod1", accepted: true, by: "Maya" }]);
    dispatchFrame(deps, frame("knock-out", { region: "pod1" }));
    dispatchFrame(deps, frame("knock-result", { region: "pod1", accepted: "yes", by: "Maya" }));
    expect(podKnocks).toHaveLength(1);
    expect(knockResults).toHaveLength(1);
  });

  test("scope join marks peers in-call and applies the avatar style", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "p1",
      name: "Maya",
      hue: "h",
      style: "zero",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        x: 0,
        y: 0,
        dir: "right",
        run: false,
        mic: true,
        share: false,
        hue: "h",
        style: "zero",
      })
    );
    expect(deps.state.participantById("p1")?.style).toBe("zero");
    expect(deps.state.participantById("p1")?.mic).toBe(true);
    dispatchFrame(deps, frame("scope", { region: null, joined: ["p1"], left: [], version: 1 }));
    expect(calls).toContain("onScopeJoined");
    expect(calls).toContain("setPeerInCall");
  });

  test("scope leave with no remaining conversation force-mutes", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: true,
      share: false,
      scope: new Set(["p1"]),
      scopeRegion: null,
      scopeVersion: 0,
    });
    deps.state.micLive = true;
    dispatchFrame(deps, frame("scope", { region: null, joined: [], left: ["p1"], version: 2 }));
    expect(calls).toContain("forceMute");
  });

  test("voice ring lights with the first joiner's hue as a valid rgba", () => {
    const { deps } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "p1",
      name: "Maya",
      hue: "hsl(45,55%,45%)",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    dispatchFrame(deps, frame("scope", { region: null, joined: ["p1"], left: [], version: 1 }));
    // the participant hue is hsl — the ring must convert before glowing
    // (a raw hsl fed to hexToGlow produced rgba(NaN,NaN,NaN.5) and the
    // ring never rendered)
    expect(overlayBridge.voiceRingOn()).toBe(true);
    expect(overlayBridge.voiceRingColor()).toMatch(/^rgba\(\d+,\d+,\d+,\.5\)$/);
  });

  test("a joiner whose avatar arrives after the scope frame is marked in-call", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    // scope frame first (server pushes scope before the joiner's presence)
    dispatchFrame(deps, frame("scope", { region: null, joined: ["p1"], left: [], version: 1 }));
    // then the joiner's first presence — the avatar is created here, and
    // the in-call state must be re-applied (the scope handler ran before
    // the avatar existed and no-oped)
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        x: 0,
        y: 0,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        hue: "h",
      })
    );
    expect(calls.filter((c) => c === "setPeerInCall").length).toBe(2);
  });

  test("scope leave force-mute also sends media-state so the server row clears", () => {
    const { deps, sent } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: true,
      share: false,
      scope: new Set(["p1"]),
      scopeRegion: null,
      scopeVersion: 0,
    });
    deps.state.micLive = true;
    dispatchFrame(deps, frame("scope", { region: null, joined: [], left: ["p1"], version: 2 }));
    expect(sent).toContain("media:false:false");
  });

  test("conversation and poke chimes consult media.preferences.chimeEnabled", () => {
    const { deps, mediaPreferences } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    const mocked = vi.mocked(chime);
    mocked.mockClear();
    mediaPreferences.chimeEnabled = false;
    dispatchFrame(deps, frame("scope", { region: null, joined: ["p1"], left: [], version: 1 }));
    dispatchFrame(deps, frame("poke", { name: "Maya", hue: "h" }));
    expect(mocked).not.toHaveBeenCalled();

    mediaPreferences.chimeEnabled = true;
    dispatchFrame(deps, frame("scope", { region: null, joined: ["p2"], left: [], version: 2 }));
    expect(mocked).toHaveBeenCalledWith(true);
    mocked.mockClear();
    dispatchFrame(deps, frame("poke", { name: "Maya", hue: "h" }));
    expect(mocked).toHaveBeenCalledWith(false);
  });

  test("DND silences conversation/poke cues and reconnect re-asserts own status", () => {
    const { deps, mediaPreferences, toasts, sent } = makeDeps();
    deps.state.meStatus = "dnd";
    deps.state.meStatusText = "Heads down";
    mediaPreferences.chimeEnabled = true;
    const mocked = vi.mocked(chime);
    mocked.mockClear();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.participantById("me1")).toMatchObject({
      status: "dnd",
      statusText: "Heads down",
    });
    expect(sent).toContain("status:dnd:Heads down");

    // Self presence resync must not reset the local status row.
    dispatchFrame(
      deps,
      frame("presence", {
        id: "me1",
        name: "Alex",
        hue: "h",
        x: 5,
        y: 6,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        status: "online",
        status_text: "",
      })
    );
    expect(deps.state.participantById("me1")).toMatchObject({
      status: "dnd",
      statusText: "Heads down",
    });

    dispatchFrame(deps, frame("scope", { region: null, joined: ["p1"], left: [], version: 1 }));
    dispatchFrame(deps, frame("poke", { name: "Maya", hue: "h" }));
    expect(mocked).not.toHaveBeenCalled();
    expect(toasts).not.toContain("Maya poked you");

    // Back online: the same cues fire again.
    deps.state.meStatus = "online";
    deps.state.meStatusText = "";
    dispatchFrame(deps, frame("poke", { name: "Maya", hue: "h" }));
    expect(mocked).toHaveBeenCalledWith(false);
    expect(toasts).toContain("Maya poked you");
  });

  test("a full scope frame with no real delta fires no side effects (B11 resync)", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(["p1"]),
      scopeRegion: "pod1",
      scopeVersion: 3,
    });
    deps.state.scopeOf.set("me1", new Set(["p1"]));
    // the resync snapshot lists the same members the client already has —
    // no chime, no mesh re-join, no in-call churn
    dispatchFrame(
      deps,
      frame("scope", { region: "pod1", joined: ["p1"], left: [], version: 4, full: true })
    );
    expect(calls.filter((c) => c === "onScopeJoined")).toHaveLength(0);
    expect(calls.filter((c) => c === "setPeerInCall")).toHaveLength(0);
    expect(deps.state.scopeOf.get("me1")?.has("p1")).toBe(true);
  });

  test("a full scope frame with a real delta fires side effects for the delta only", () => {
    const { deps, calls } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(["p1"]),
      scopeRegion: "pod1",
      scopeVersion: 3,
    });
    deps.state.scopeOf.set("me1", new Set(["p1"]));
    // the resync snapshot: p1 left while stalled, p2 joined — the side
    // effects must fire for p2 (joined) and p1 (left), not the whole list
    dispatchFrame(
      deps,
      frame("scope", { region: "pod1", joined: ["p2"], left: [], version: 4, full: true })
    );
    expect(calls.filter((c) => c === "onScopeJoined")).toHaveLength(1);
    expect(calls.filter((c) => c === "onScopeLeft")).toHaveLength(1);
    expect(deps.state.scopeOf.get("me1")?.has("p1")).toBe(false);
    expect(deps.state.scopeOf.get("me1")?.has("p2")).toBe(true);
  });

  test("welcome replays mic after a reconnect (fresh server row starts muted)", () => {
    const { deps, calls } = makeDeps();
    deps.state.micLive = true;
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(calls).toContain("setMic");
  });

  test("welcome drops a stale share with a toast and a media-state frame", () => {
    const { deps, sent, calls } = makeDeps();
    deps.state.shareLive = true;
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.shareLive).toBe(false);
    expect(sent).toContain("media:false:false");
    expect(calls).toContain("toast");
  });

  test("welcome mic-restore failure clears the live badge and shows the microphone-ended notice", async () => {
    const { deps, sent, toasts } = makeDeps();
    deps.state.micLive = true;
    (deps.media as unknown as { setMic: () => Promise<boolean> }).setMic = () =>
      Promise.resolve(false);
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.state.micLive).toBe(false);
    expect(toasts).toContain("Microphone ended — reconnected");
    expect(sent).toContain("media:false:false");
  });

  test("welcome keeps the mic when restored and clears a dropped share together", async () => {
    const { deps, sent, toasts } = makeDeps();
    deps.state.micLive = true;
    deps.state.shareLive = true;
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(deps.state.micLive).toBe(true);
    expect(deps.state.shareLive).toBe(false);
    expect(toasts).toContain("Screen share ended — reconnected");
    expect(sent).toContain("media:true:false");
  });

  test("an empty room (scopeRegion set, no members) does not keep the ring on", () => {
    const { deps } = makeDeps();
    deps.state.meId = "me1";
    deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "h",
      style: "megaman-x",
      x: 0,
      y: 0,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: "r1",
      scopeVersion: 0,
    });
    dispatchFrame(deps, frame("convo-teardown", { drop: ["p1"] }));
    expect(overlayBridge.voiceRingOn()).toBe(false);
  });

  test("C→S shaped chat/whisper/poke frames lacking sender metadata are ignored", () => {
    const { deps, calls, notes } = makeDeps();
    dispatchFrame(deps, frame("chat", { kind: "everyone", text: "no sender" }));
    dispatchFrame(deps, frame("whisper", { target: "me1", text: "no sender" }));
    dispatchFrame(deps, frame("poke", { target: "me1" }));
    expect(notes).toEqual([]);
    expect(calls).not.toContain("toast");
    expect(calls).not.toContain("onChat");
  });
});

describe("chat polish frames", () => {
  test("chat frame carries attachment metadata + durable username, rejecting bad attachment shapes", () => {
    const { deps, notes } = makeDeps();
    dispatchFrame(
      deps,
      frame("chat", {
        kind: "everyone",
        text: "look",
        id: "m-1",
        ts: 123,
        name: "Maya",
        hue: "hsl(30,55%,45%)",
        username: "maya",
        attachment: { id: "a_1234567890", mime: "image/png", width: 120, height: 80 },
      })
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      id: "m-1",
      ts: 123,
      text: "look",
      username: "maya",
      attachment: { id: "a_1234567890", mime: "image/png", width: 120, height: 80 },
    });
    // Unsupported/unsafe attachment data is dropped rather than rendered.
    dispatchFrame(
      deps,
      frame("chat", {
        kind: "everyone",
        text: "bad",
        id: "m-2",
        ts: 124,
        name: "Maya",
        hue: "h",
        attachment: { id: "../x", mime: "image/svg+xml", width: 9000, height: 9000 },
      })
    );
    expect(notes).toHaveLength(2);
    expect((notes[1] as Record<string, unknown>).attachment).toBeUndefined();
  });

  test("chat-edit/chat-delete/reaction/search-results dispatch typed payloads and ignore malformed", () => {
    const { deps, edits, deletes, reactions, searchResults } = makeDeps();
    dispatchFrame(deps, frame("chat-edit", { id: "m-1", text: "fixed", edited_ts: 200 }));
    dispatchFrame(deps, frame("chat-delete", { id: "m-1" }));
    dispatchFrame(
      deps,
      frame("reaction", {
        target: "m-1",
        emoji: "👍",
        add: true,
        from: "p_2",
        name: "Maya",
        hue: "h",
        count: 2,
      })
    );
    dispatchFrame(
      deps,
      frame("chat-search-results", {
        channel: "region",
        room: "pod1",
        query: "hello",
        truncated: true,
        items: [{ id: "m-old", ts: 100, name: "Maya", hue: "h", text: "hello", username: "maya" }],
      })
    );
    expect(edits).toEqual([{ id: "m-1", text: "fixed", edited_ts: 200 }]);
    expect(deletes).toEqual(["m-1"]);
    expect(reactions).toEqual([{ target: "m-1", emoji: "👍", add: true, from: "p_2", count: 2 }]);
    expect(searchResults).toEqual([
      {
        channel: "region",
        room: "pod1",
        threadKey: "",
        query: "hello",
        truncated: true,
        items: [{ id: "m-old", ts: 100, name: "Maya", hue: "h", text: "hello", username: "maya" }],
      },
    ]);

    // Missing/invalid required fields are ignored (no crash, no dispatch).
    dispatchFrame(deps, frame("chat-edit", { id: "", text: "x" }));
    dispatchFrame(deps, frame("chat-delete", { id: "x".repeat(65) }));
    dispatchFrame(deps, frame("reaction", { target: "m-1", emoji: "👍", from: "p_2" }));
    dispatchFrame(
      deps,
      frame("chat-search-results", { channel: "nearby", query: "hello", items: [] })
    );
    expect(edits).toHaveLength(1);
    expect(deletes).toHaveLength(1);
    expect(reactions).toHaveLength(1);
    expect(searchResults).toHaveLength(1);
  });
});

describe("stage + listen-only scope frames", () => {
  function scopedDeps() {
    const made = makeDeps();
    made.deps.state.meId = "me1";
    made.deps.state.addParticipant({
      id: "me1",
      name: "Alex",
      hue: "hsl(30,55%,45%)",
      style: "megaman-x",
      x: 150,
      y: 150,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      scope: new Set(),
      scopeRegion: null,
      scopeVersion: 0,
    });
    return made;
  }

  test("scope role/listen_only drives own voice state and syncs the self card", () => {
    const { deps, calls } = scopedDeps();
    dispatchFrame(
      deps,
      frame("scope", {
        region: "large1",
        joined: [],
        left: [],
        version: 1,
        listen_only: true,
        role: "listener",
      })
    );
    expect(deps.state.meListenOnly).toBe(true);
    expect(deps.state.meVoiceRole).toBe("listener");
    expect(deps.state.participantById("me1")?.scopeRegion).toBe("large1");
    expect(calls.filter((c) => c === "syncSelfCard").length).toBeGreaterThan(0);

    dispatchFrame(
      deps,
      frame("scope", {
        region: "large1",
        joined: ["p1", "p2"],
        left: [],
        version: 2,
        listen_only: false,
        role: "speaker",
      })
    );
    expect(deps.state.meListenOnly).toBe(false);
    expect(deps.state.meVoiceRole).toBe("speaker");
    dispatchFrame(
      deps,
      frame("scope", { region: null, joined: [], left: ["p1", "p2"], version: 3 })
    );
    expect(deps.state.meVoiceRole).toBe("active");
    expect(deps.state.meListenOnly).toBe(false);
  });

  test("stage snapshots decode, dedupe ids, clamp limits, clear on inactive, ignore malformed", () => {
    const { deps, calls } = scopedDeps();
    dispatchFrame(
      deps,
      frame("stage", {
        region: "large1",
        active: true,
        speakers: ["p1", "p2", "p1", 7],
        queue: ["p3", "p4"],
        max_speakers: 999,
      })
    );
    expect(deps.state.stage).toEqual({
      region: "large1",
      active: true,
      speakers: ["p1", "p2"],
      queue: ["p3", "p4"],
      maxSpeakers: 32,
    });
    expect(calls.filter((c) => c === "syncSelfCard").length).toBeGreaterThan(0);

    // Malformed region leaves the snapshot untouched.
    dispatchFrame(deps, frame("stage", { active: true, region: "" }));
    expect(deps.state.stage?.region).toBe("large1");

    // Stage dissolving clears the snapshot and re-syncs.
    dispatchFrame(deps, frame("stage", { region: "large1", active: false }));
    expect(deps.state.stage).toBeNull();

    // Moving out of the stage Region also drops stale stage state on scope.
    dispatchFrame(
      deps,
      frame("stage", {
        region: "large1",
        active: true,
        speakers: ["p1"],
        queue: [],
        max_speakers: 3,
      })
    );
    dispatchFrame(deps, frame("scope", { region: "pod2", joined: [], left: [], version: 4 }));
    expect(deps.state.stage).toBeNull();

    // Missing optional arrays fall back to empty defaults + default cap 3.
    dispatchFrame(deps, frame("stage", { region: "large1", active: true }));
    expect(deps.state.stage).toEqual({
      region: "large1",
      active: true,
      speakers: [],
      queue: [],
      maxSpeakers: 3,
    });
  });
});

describe("share-request events", () => {
  test("share-event decodes prompt/closed/approved/denied/handed_over and ignores malformed frames", () => {
    const { deps, shareEvents } = makeDeps();
    for (const ev of [
      { kind: "prompt", requester: "p_2", name: "Maya", hue: "hsl(30,55%,45%)" },
      { kind: "closed", requester: "p_2" },
      { kind: "approved", requester: "p_2" },
      { kind: "denied", requester: "p_2", name: "ignored?", hue: "h" },
      { kind: "handed_over", requester: "p_3", name: "Lee", hue: "hsl(140,55%,45%)" },
    ]) {
      dispatchFrame(deps, frame("share-event", ev));
    }
    expect(shareEvents).toEqual([
      { kind: "prompt", requester: "p_2", name: "Maya", hue: "hsl(30,55%,45%)" },
      { kind: "closed", requester: "p_2", name: "", hue: "" },
      { kind: "approved", requester: "p_2", name: "", hue: "" },
      { kind: "denied", requester: "p_2", name: "ignored?", hue: "h" },
      { kind: "handed_over", requester: "p_3", name: "Lee", hue: "hsl(140,55%,45%)" },
    ]);
    // Invalid kind / missing or oversized requester are ignored.
    dispatchFrame(deps, frame("share-event", { kind: "bogus", requester: "p_2" }));
    dispatchFrame(deps, frame("share-event", { kind: "prompt" }));
    dispatchFrame(deps, frame("share-event", { kind: "prompt", requester: "x".repeat(65) }));
    expect(shareEvents).toHaveLength(5);
  });
});

describe("moderation frames", () => {
  test("welcome carries the moderator role for gear visibility", () => {
    const { deps, calls } = makeDeps();
    statusBridge.resetSession();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        isModerator: true,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    expect(deps.state.isModerator).toBe(true);
    expect(deps.state.isAdmin).toBe(false);
    expect(statusBridge.gearVisible()).toBe(true);
    expect(calls).toContain("addAvatar");
  });

  test("roles decodes bounded rows and ignores malformed snapshots", () => {
    const { deps, roleRows } = makeDeps();
    dispatchFrame(
      deps,
      frame("roles", {
        rows: [
          { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)" },
          { username: "bob", name: "Bob" },
          { username: "", name: "Bad" },
          { username: "maya", name: "Duplicate" },
          { username: "x".repeat(65) },
          "not-an-object",
        ],
      })
    );
    expect(roleRows).toHaveLength(1);
    expect(roleRows[0]).toEqual([
      { username: "maya", name: "Maya", hue: "hsl(30,55%,45%)" },
      { username: "bob", name: "Bob", hue: "" },
    ]);
    dispatchFrame(deps, frame("roles", { rows: "nope" }));
    expect(roleRows).toHaveLength(1);
  });

  test("moderation decodes own restrictions and preserves zero/non-positive defaults", () => {
    const { deps, moderationStates } = makeDeps();
    dispatchFrame(
      deps,
      frame("moderation", {
        muted: true,
        timeoutMs: 120_045.8,
        roomTimeouts: [
          { region: "pod1", timeoutMs: 300_000 },
          { region: "pod1", timeoutMs: 99 },
          { region: "", timeoutMs: 100 },
          { region: "pod2", timeoutMs: 0 },
          { region: "pod3", timeoutMs: "nope" },
        ],
      })
    );
    expect(moderationStates[0]).toEqual({
      muted: true,
      timeoutMs: 120_045,
      roomTimeouts: [{ region: "pod1", timeoutMs: 300_000 }],
    });
    dispatchFrame(
      deps,
      frame("moderation", {
        muted: false,
        timeoutMs: -5,
        roomTimeouts: [],
      })
    );
    expect(moderationStates[1]).toEqual({ muted: false, timeoutMs: 0, roomTimeouts: [] });
    dispatchFrame(deps, frame("moderation", { muted: "yes" }));
    expect(moderationStates[2]).toEqual({ muted: false, timeoutMs: 0, roomTimeouts: [] });
  });

  test("presence carries muted/timed_out onto peer rows (legacy omitted = false)", () => {
    const { deps } = makeDeps();
    deps.state.meId = "me1";
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        hue: "h",
        x: 10,
        y: 10,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        username: "maya",
        muted: true,
        timed_out: true,
      })
    );
    expect(deps.state.participantById("p1")).toMatchObject({
      username: "maya",
      muted: true,
      timedOut: true,
    });
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        hue: "h",
        x: 10,
        y: 10,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        username: "maya",
      })
    );
    expect(deps.state.participantById("p1")).toMatchObject({ muted: false, timedOut: false });
  });
});

describe("remote seated state frames", () => {
  test("remote presence carries seat to the participant row and scene motion call", () => {
    const { deps, motionArgs } = makeDeps();
    deps.state.meId = "me1";
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        hue: "h",
        x: 540,
        y: 218,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        seat: "large1_chair_n1-seat",
      })
    );
    expect(deps.state.participantById("p1")?.seat).toBe("large1_chair_n1-seat");
    expect(motionArgs.at(-1)?.[6]).toBe("large1_chair_n1-seat");

    // Standing clears the participant seat and tells the scene to stand.
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        hue: "h",
        x: 540,
        y: 218,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        seat: "",
      })
    );
    expect(deps.state.participantById("p1")?.seat).toBeUndefined();
    expect(motionArgs.at(-1)?.[6]).toBeNull();

    // Oversized seat ids are sanitized away defensively.
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        name: "Maya",
        hue: "h",
        x: 540,
        y: 218,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        seat: "s".repeat(65),
      })
    );
    expect(deps.state.participantById("p1")?.seat).toBeUndefined();
    expect(motionArgs.at(-1)?.[6]).toBeNull();
  });

  test("pose-batch applies walking poses and refreshes HUD only across a Region boundary", () => {
    const { deps, calls, motionArgs } = makeDeps();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    const hud = deps.hud as unknown as {
      regionIdAt: (x: number, y: number) => string | null;
      renderDots: () => void;
      renderPlaques: () => void;
      regionSign: () => void;
    };
    hud.regionIdAt = (x) => (x >= 200 ? "large1" : null);
    hud.renderDots = () => calls.push("renderDots");
    hud.renderPlaques = () => calls.push("renderPlaques");
    hud.regionSign = () => calls.push("regionSign");
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        uid: 7,
        name: "Maya",
        hue: "h",
        x: 100,
        y: 400,
        dir: "right",
        run: false,
        mic: false,
        share: false,
      })
    );
    calls.length = 0;
    dispatchFrame(
      deps,
      frame("pose-batch", {
        poses: [{ u: 7, x: 150.5, y: 400, d: -1 }],
      })
    );
    expect(deps.state.participantByUid(7)).toMatchObject({
      x: 150.5,
      y: 400,
      dir: "left",
      run: false,
    });
    expect(motionArgs.at(-1)?.[0]).toBe("p1");
    expect(calls).not.toContain("renderDots");
    expect(calls).not.toContain("regionSign");
    dispatchFrame(
      deps,
      frame("pose-batch", {
        poses: [{ u: 7, x: 250, y: 400, d: 1, r: true }],
      })
    );
    expect(deps.state.participantByUid(7)).toMatchObject({ x: 250, dir: "right", run: true });
    expect(calls).toContain("renderDots");
    expect(calls).toContain("renderPlaques");
    expect(calls).toContain("regionSign");
    // Identical pose values are a no-op: no scene motion or HUD rebuild.
    calls.length = 0;
    const motions = motionArgs.length;
    dispatchFrame(
      deps,
      frame("pose-batch", {
        poses: [{ u: 7, x: 250, y: 400, d: 1, r: true }],
      })
    );
    expect(motionArgs.length).toBe(motions);
    expect(calls).toEqual([]);
  });

  test("pose-batch tolerates corrupt, out-of-map, duplicate and unknown entries", () => {
    const { deps, motionArgs } = makeDeps();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    dispatchFrame(
      deps,
      frame("presence", {
        id: "p1",
        uid: 7,
        name: "Maya",
        hue: "h",
        x: 100,
        y: 400,
        dir: "right",
        run: false,
        mic: false,
        share: false,
      })
    );
    const motionsBefore = motionArgs.length;
    // No valid entries survive: unknown alias, wrong direction, negative map
    // bounds and non-finite values all leave the last-known pose untouched.
    dispatchFrame(
      deps,
      frame("pose-batch", {
        poses: [
          { u: 999, x: 300, y: 400, d: 1 },
          { u: 7, x: 120, y: 400, d: 9 },
          { u: 7, x: -20, y: 400, d: 1 },
          { u: 7, x: Number.POSITIVE_INFINITY, y: 400, d: 1 },
        ],
      })
    );
    expect(deps.state.participantByUid(7)).toMatchObject({ x: 100, y: 400, dir: "right" });
    expect(motionArgs.length).toBe(motionsBefore);
    // Duplicate uids collapse to the latest valid pose; one scene update runs.
    dispatchFrame(
      deps,
      frame("pose-batch", {
        poses: [
          { u: 7, x: 150, y: 405, d: 1 },
          { u: 7, x: 220, y: 410, d: -1, r: true },
          { u: 7, x: 40000, y: 410, d: 1 },
        ],
      })
    );
    // The last entry is finite but off-map for the 3200x1800 fixture, so the
    // final sanitised/on-map pose stays at the last accepted valid entry.
    expect(deps.state.participantByUid(7)).toMatchObject({
      x: 220,
      y: 410,
      dir: "left",
      run: true,
    });
  });

  test("self presence resync passes authoritative seat (or null) to the local scene", () => {
    const { deps, motionArgs } = makeDeps();
    dispatchFrame(
      deps,
      frame("welcome", {
        id: "me1",
        name: "Alex",
        hue: "h",
        isAdmin: false,
        mapRef: "/maps/office.json",
        claims: [],
      })
    );
    dispatchFrame(
      deps,
      frame("presence", {
        id: "me1",
        name: "Alex",
        hue: "h",
        x: 184,
        y: 352,
        dir: "right",
        run: false,
        mic: false,
        share: false,
        seat: "pod1_chair-seat",
      })
    );
    expect(deps.state.participantById("me1")?.seat).toBe("pod1_chair-seat");
    expect(motionArgs.at(-1)?.[0]).toBe("me1");
    expect(motionArgs.at(-1)?.[6]).toBe("pod1_chair-seat");
    dispatchFrame(
      deps,
      frame("presence", {
        id: "me1",
        name: "Alex",
        hue: "h",
        x: 184,
        y: 352,
        dir: "right",
        run: false,
        mic: false,
        share: false,
      })
    );
    expect(motionArgs.at(-1)?.[6]).toBeNull();
  });
});
