// Connection transport (connection.ts): join-first handshake, pre-join send
// queue (bounded), flush on welcome, reconnect with backoff, close semantics.
// The queue is the path that lobby-typing drift used to ride — held movement
// keys before join queued moves that flushed as a burst on join.

import { deflateRawSync, inflateRawSync } from "node:zlib";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import {
  Connection,
  type ConnectionStatus,
  connectionPausedLabel,
  connectionStatusLabel,
  QUEUE_TTL_MS,
} from "../src/connection";
import { ClientState } from "../src/state";
import {
  BIN_OPCODE_DEFLATE_JSON,
  BIN_OPCODE_POSE_BATCH,
  LIMITS,
  WS_CLOSE_REPLACED,
  type Frame,
} from "../src/wire";

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 0; // CONNECTING
  binaryType = "blob";
  sent: Array<string | ArrayBuffer> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string | ArrayBuffer | Uint8Array }) => void) | null = null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = FakeWS.OPEN;
    this.onclose?.();
  }
}

const origWS = globalThis.WebSocket;
const origLocation = globalThis.location;

beforeEach(() => {
  FakeWS.instances = [];
  (globalThis as Record<string, unknown>).WebSocket = FakeWS;
  (globalThis as Record<string, unknown>).location = { protocol: "http:", host: "test" };
});

afterEach(() => {
  (globalThis as Record<string, unknown>).WebSocket = origWS;
  (globalThis as Record<string, unknown>).location = origLocation;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const makeConn = () => new Connection(new ClientState(), { onFrame: () => {}, onClose: () => {} });

const WELCOME = {
  v: 1,
  t: "welcome",
  id: "me1",
  name: "Alex",
  hue: "hsl(30,55%,45%)",
  isAdmin: false,
  mapRef: "/maps/office.json",
  claims: [],
};

const deliver = (ws: FakeWS, frame: object): void => {
  ws.onmessage?.({ data: JSON.stringify(frame) });
};

const openSocket = (): FakeWS => {
  const ws = FakeWS.instances[0];
  ws.readyState = FakeWS.OPEN;
  ws.onopen!();
  return ws;
};

const welcomeSocket = (): FakeWS => {
  const ws = openSocket();
  deliver(ws, WELCOME);
  return ws;
};

describe("pre-join send queue", () => {
  test("frames sent before join are queued, not dropped", () => {
    const conn = makeConn();
    conn.connect();
    conn.sendMove(1, 2, "right", false); // pre-join moves are dropped — the join frame carries the position
    conn.sendChat("everyone", "hi");
    const ws = FakeWS.instances[0];
    expect(ws.sent).toEqual([]);
    openSocket();
    // Socket open sends the join frame first, but queued frames wait for the
    // server's welcome confirmation.
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toContain('"t":"join"');
    const joinFrame = JSON.parse(String(ws.sent[0])) as { capabilities?: string[] };
    expect(joinFrame.capabilities).toContain("pose-batch");
    expect(joinFrame.capabilities).toContain("pose-bin");
    if (typeof DecompressionStream === "function") {
      expect(joinFrame.capabilities).toContain("ws-deflate");
    }
    expect(ws.binaryType).toBe("arraybuffer");
    deliver(ws, WELCOME);
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[1]).toContain('"t":"chat"');
  });

  test("does not advertise ws-deflate when the deflate-raw format is unsupported", () => {
    class UnsupportedDecompression {
      constructor() {
        throw new TypeError("unsupported compression format");
      }
    }
    vi.stubGlobal("DecompressionStream", UnsupportedDecompression);
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    const joinFrame = JSON.parse(String(ws.sent[0])) as { capabilities?: string[] };
    expect(joinFrame.capabilities).not.toContain("ws-deflate");
    conn.close();
  });

  test("queue is bounded below the server burst budget and reserves desired state", () => {
    const conn = makeConn();
    conn.connect();
    for (let i = 0; i < 300; i++) conn.sendChat("everyone", `m${i}`);
    conn.sendAvatar("c2def", "hsl(10,55%,45%)");
    const ws = openSocket();
    expect(ws.sent).toHaveLength(1); // join only until welcome
    deliver(ws, WELCOME);
    expect(ws.sent).toHaveLength(201); // join + 200 queued
    const frames = ws.sent.map(
      (raw) => JSON.parse(String(raw)) as { t: string; style?: string; text?: string }
    );
    expect(frames[1]).toMatchObject({ t: "avatar", style: "c2def" });
    expect(frames[2]).toMatchObject({ t: "chat" });
    conn.close();
  });

  test("frames after join go straight out", () => {
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(5, 5, "left", true);
    expect(ws.sent).toHaveLength(1);
    expect(ws.sent[0]).toContain('"t":"move"');
  });
});

describe("pose-batch degraded decoding", () => {
  test("salvages valid poses when another entry violates the strict schema", () => {
    const frames: Frame[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: () => {},
    });
    conn.connect();
    const ws = openSocket();
    ws.onmessage?.({
      data: JSON.stringify({
        v: 1,
        t: "pose-batch",
        poses: [
          { u: 3, x: 10.5, y: 20, d: 1 },
          { u: "corrupt", x: 1, y: 2, d: 1 },
          { u: 1, x: 5, y: 6, d: -1, r: true },
        ],
      }),
    });
    expect(frames).toHaveLength(1);
    expect(frames[0]!.t).toBe("pose-batch");
    if (frames[0]!.t === "pose-batch") {
      expect(frames[0]!.poses).toEqual([
        { u: 3, x: 10.5, y: 20, d: 1 },
        { u: 1, x: 5, y: 6, d: -1, r: true },
      ]);
    }
  });

  test("ignores unusable pose batches instead of wedging the transport", () => {
    const frames: Frame[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: () => {},
    });
    conn.connect();
    const ws = openSocket();
    for (const payload of [
      { v: 2, t: "pose-batch", poses: [{ u: 1, x: 1, y: 1, d: 1 }] },
      { v: 1, t: "pose-batch", poses: [{ u: 1, x: "bad", y: 1, d: 1 }] },
      { v: 1, t: "pose-batch", poses: "not-an-array" },
      { v: 1, t: "pose-batch", other: true },
    ]) {
      ws.onmessage?.({ data: JSON.stringify(payload) });
    }
    expect(frames).toEqual([]);
  });
});

describe("move throttle (≤30/s)", () => {
  test("moves within 33ms are coalesced, later moves pass", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(1, 1, "right", false);
    vi.advanceTimersByTime(10);
    conn.sendMove(2, 2, "right", false); // 10ms later — dropped
    vi.advanceTimersByTime(30);
    conn.sendMove(3, 3, "right", false); // 40ms later — passes
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[0]).toContain('"x":1');
    expect(ws.sent[1]).toContain('"x":3');
  });

  test("sendMediaState frames the mic/share toggles", () => {
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMediaState(true, false);
    expect(ws.sent[0]).toContain('"t":"media-state"');
    expect(ws.sent[0]).toContain('"mic":true');
    expect(ws.sent[0]).toContain('"share":false');
  });

  test("the settled move (run=false) is forced through the throttle", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(1, 1, "right", true);
    vi.advanceTimersByTime(10);
    conn.sendMove(1, 1, "right", false, true); // forced
    expect(ws.sent).toHaveLength(2);
    expect(ws.sent[1]).toContain('"run":false');
  });

  test("sendWarp bypasses throttle clamping and flags the move as an auto-travel warp", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(100, 100, "right", false); // anchor
    conn.sendWarp(240, 150, "left");
    expect(ws.sent).toHaveLength(2);
    const sent = JSON.parse(String(ws.sent[1])) as {
      t: string;
      x: number;
      y: number;
      dir: string;
      run: boolean;
      warp?: boolean;
    };
    expect(sent).toMatchObject({
      t: "move",
      x: 240,
      y: 150,
      dir: "left",
      run: false,
      warp: true,
    });
    // The warp position becomes the new throttle anchor.
    vi.advanceTimersByTime(33);
    conn.sendMove(246, 150, "left", false);
    const next = JSON.parse(String(ws.sent[2])) as { x: number };
    expect(next.x).toBe(246);
  });

  test("a move larger than the speed cap is clamped (B12)", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(100, 100, "right", false); // anchor
    vi.advanceTimersByTime(33);
    // 100 units in 33ms would be ~3000 u/s — the server's speed check
    // (400 × 1.2) would reject it and resync the avatar back
    conn.sendMove(200, 100, "right", false);
    const sent = JSON.parse(String(ws.sent[1])) as { x: number; y: number };
    expect(sent.x).toBeCloseTo(100 + 400 * 0.033, 1); // clamped to 400 u/s × dt
    expect(sent.y).toBe(100);
  });

  test("the settled move is not clamped — it sends the real position", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(100, 100, "right", false);
    vi.advanceTimersByTime(33);
    conn.sendMove(110, 100, "right", false, true); // forced — real position
    const sent = JSON.parse(String(ws.sent[1])) as { x: number; y: number };
    expect(sent.x).toBe(110);
  });

  test("a move within the speed cap passes through unclamped", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(100, 100, "right", false);
    vi.advanceTimersByTime(33);
    conn.sendMove(110, 100, "right", false); // 10 units in 33ms — well under 400 u/s
    const sent = JSON.parse(String(ws.sent[1])) as { x: number; y: number };
    expect(sent.x).toBe(110);
  });

  test("the first move after join is not clamped (no anchor yet)", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(500, 500, "right", false); // any distance — no lastSent anchor
    const sent = JSON.parse(String(ws.sent[0])) as { x: number; y: number };
    expect(sent.x).toBe(500);
    expect(sent.y).toBe(500);
  });

  test("a diagonal move is clamped along its direction", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = welcomeSocket();
    ws.sent.length = 0;
    conn.sendMove(100, 100, "right", false);
    vi.advanceTimersByTime(33);
    conn.sendMove(200, 200, "right", false); // 141 units in 33ms — clamped
    const sent = JSON.parse(String(ws.sent[1])) as { x: number; y: number };
    const maxStep = 400 * 0.033;
    const step = Math.hypot(sent.x - 100, sent.y - 100);
    expect(step).toBeCloseTo(maxStep, 1);
    // the clamp keeps the direction: x and y advance equally
    expect(sent.x - 100).toBeCloseTo(sent.y - 100, 1);
  });

  test("reconnect resets the clamp anchor (join re-anchors the position)", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws1 = welcomeSocket();
    ws1.sent.length = 0;
    conn.sendMove(100, 100, "right", false);
    vi.advanceTimersByTime(33);
    conn.sendMove(200, 100, "right", false); // clamped to ~113
    const clamped = JSON.parse(String(ws1.sent[1])) as { x: number };
    expect(clamped.x).toBeLessThan(200);
    // drop and reconnect
    ws1.onclose!();
    vi.advanceTimersByTime(2000);
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    deliver(ws2, WELCOME);
    ws2.sent.length = 0;
    // after the reconnect the anchor is fresh — a large move passes
    conn.sendMove(500, 100, "right", false);
    const sent = JSON.parse(String(ws2.sent[0])) as { x: number };
    expect(sent.x).toBe(500);
  });
});

describe("reconnect", () => {
  test("a dropped socket schedules a reconnect that re-joins", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws1 = FakeWS.instances[0];
    ws1.readyState = FakeWS.OPEN;
    ws1.onopen!();
    ws1.onclose!(); // unexpected drop → reconnect
    expect(FakeWS.instances).toHaveLength(1);
    vi.advanceTimersByTime(2000); // backoff 1s ± jitter
    expect(FakeWS.instances).toHaveLength(2);
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    expect(ws2.sent[0]).toContain('"t":"join"');
  });

  test("close() stops reconnects and closes the socket", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = FakeWS.instances[0];
    const closed = vi.fn();
    ws.onclose = closed;
    conn.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1); // no reconnect
    expect(closed).toHaveBeenCalled();
  });

  test("replaced close code stops auto-reconnect, ignores network events, and allows manual takeover", () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });
    const fire = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };

    const statuses: ConnectionStatus[] = [];
    const closeKinds: Array<"normal" | "error" | "auth"> = [];
    const conn = new Connection(new ClientState(), {
      onFrame: () => {},
      onClose: (kind) => closeKinds.push(kind),
      onStatus: (status) => statuses.push(status),
    });

    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });

    ws1.onclose!({ code: WS_CLOSE_REPLACED, reason: "replaced" });
    expect(conn.status).toEqual({ phase: "replaced", attempt: 0 });
    expect(statuses.at(-1)).toEqual({ phase: "replaced", attempt: 0 });
    expect(closeKinds).toEqual(["normal"]);

    conn.sendChat("everyone", "must not queue while replaced");
    fire("offline");
    fire("online");
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1); // no auto-reconnect loop
    expect(conn.status).toEqual({ phase: "replaced", attempt: 0 });

    // Explicit user takeover opens a fresh socket and drops stale frames.
    conn.connect();
    expect(FakeWS.instances).toHaveLength(2);
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    expect(ws2.sent).toHaveLength(1);
    expect(ws2.sent[0]).toContain('"t":"join"');
    deliver(ws2, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });
    conn.close();
  });
});

describe("connection status (V4)", () => {
  const statusConn = () => {
    const statuses: ConnectionStatus[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: () => {},
      onClose: () => {},
      onStatus: (status) => statuses.push(status),
    });
    return { conn, statuses };
  };

  test("connecting until server welcome; drop reports reconnecting with attempt count", () => {
    vi.useFakeTimers();
    const { conn, statuses } = statusConn();
    expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });
    expect(conn.isLive()).toBe(false);

    conn.connect();
    expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });
    expect(statuses).toEqual([{ phase: "connecting", attempt: 0 }]);

    const ws1 = openSocket();
    // Socket open alone is not live; the join has not been acknowledged.
    expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });

    deliver(ws1, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });
    expect(conn.isLive()).toBe(true);
    expect(statuses.at(-1)).toEqual({ phase: "live", attempt: 0 });

    ws1.onclose!(); // unexpected drop → first reconnect attempt
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 1 });
    expect(conn.isLive()).toBe(false);
    expect(statuses.at(-1)).toEqual({ phase: "reconnecting", attempt: 1 });

    vi.advanceTimersByTime(2000);
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    expect(conn.status.phase).toBe("reconnecting"); // still awaiting welcome

    ws2.onclose!(); // dropped before welcome → next attempt number
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 2 });
    expect(statuses.at(-1)).toEqual({ phase: "reconnecting", attempt: 2 });

    vi.advanceTimersByTime(5000);
    const ws3 = FakeWS.instances[2];
    ws3.readyState = FakeWS.OPEN;
    ws3.onopen!();
    deliver(ws3, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });
    conn.close();
  });

  test("browser offline parks retries and online resumes immediately", () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<() => void>>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
    });
    let online = true;
    vi.stubGlobal("navigator", {
      get onLine() {
        return online;
      },
    });
    const fire = (type: string) => {
      for (const fn of listeners.get(type) ?? []) fn();
    };
    const { conn, statuses } = statusConn();
    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });

    online = false;
    fire("offline");
    expect(conn.status.phase).toBe("offline");
    expect(statuses.at(-1)?.phase).toBe("offline");

    ws1.onclose!();
    expect(conn.status).toEqual({ phase: "offline", attempt: 1 });
    vi.advanceTimersByTime(60_000);
    expect(FakeWS.instances).toHaveLength(1); // no retries while offline

    online = true;
    fire("online");
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 1 });
    expect(FakeWS.instances).toHaveLength(2); // immediate retry on online
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    deliver(ws2, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });

    conn.close();
    expect(listeners.get("offline")?.size ?? 0).toBe(0);
    expect(listeners.get("online")?.size ?? 0).toBe(0);
  });

  test("queued avatar/status keep their latest value across the TTL", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    conn.sendAvatar("c1abc", "hsl(10,55%,45%)");
    conn.sendAvatar("c2def", "hsl(10,55%,45%)");
    conn.sendStatus("dnd", "Heads down");
    conn.sendStatus("away", "Back soon");
    vi.advanceTimersByTime(QUEUE_TTL_MS + 1);
    deliver(ws, WELCOME);
    const frames = ws.sent.map(
      (raw) => JSON.parse(String(raw)) as { t: string; style?: string; status?: string }
    );
    expect(frames.map((f) => f.t)).toEqual(["join", "avatar", "status"]);
    expect(frames[1]).toMatchObject({ style: "c2def", hue: "hsl(10,55%,45%)" });
    expect(frames[2]).toMatchObject({ status: "away", text: "Back soon" });
    conn.close();
  });

  test("stale queued non-position frames expire on reconnect; fresh frames and join flush", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, WELCOME);
    ws1.sent.length = 0;

    ws1.onclose!(); // socket down → joined=false, reconnect scheduled
    conn.sendChat("everyone", "stale while down");
    conn.sendRelay("offer", "p1", "sdp", "");
    // Wait past the TTL (the reconnect timer fires, but the new socket has
    // not opened/joined yet, so calls below queue against it).
    vi.advanceTimersByTime(QUEUE_TTL_MS + 1);
    conn.sendChat("everyone", "fresh on reconnect");

    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    deliver(ws2, WELCOME);
    const sent = ws2.sent.map((raw) => JSON.parse(String(raw)) as { t: string; text?: string });
    expect(sent.map((f) => f.t)).toEqual(["join", "chat"]);
    expect(sent[1]?.text).toBe("fresh on reconnect");
  });

  test("C3 sendHistoryRequest builds a fully-shaped history frame (and defaults)", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendHistoryRequest("region", {
      room: "pod3",
      beforeTs: 1_700_000_000_000,
      beforeSeq: 41,
      limit: 20,
    });
    conn.sendHistoryRequest("everyone");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames[0]).toEqual({
      v: 1,
      t: "history",
      channel: "region",
      room: "pod3",
      before_ts: 1_700_000_000_000,
      before_seq: 41,
      limit: 20,
    });
    expect(frames[1]).toEqual({
      v: 1,
      t: "history",
      channel: "everyone",
      room: "",
      before_ts: 0,
      before_seq: 0,
      limit: 0,
    });
  });

  test("sendWhisperGroup builds an explicit-recipient group frame", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendWhisperGroup(["maya", "lee"], "hello team", "w-g1", "g-1");
    conn.sendWhisperGroup(["maya"], "no id", "", "g-2");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames[0]).toEqual({
      v: 1,
      t: "whisper",
      target: "",
      targets: ["maya", "lee"],
      group_id: "g-1",
      text: "hello team",
      id: "w-g1",
    });
    expect(frames[1]).toEqual({
      v: 1,
      t: "whisper",
      target: "",
      targets: ["maya"],
      group_id: "g-2",
      text: "no id",
    });
  });

  test("pod lock/knock/guest frames are shaped for the wire", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendPodLock("pod1", true);
    conn.sendKnock("pod1");
    conn.sendPodGuest("pod1", "maya", false);
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "pod-lock", region: "pod1", locked: true },
      { v: 1, t: "knock", region: "pod1" },
      { v: 1, t: "pod-guest", region: "pod1", target: "maya", admitted: false },
    ]);
  });

  test("sendStatus builds a shaped status frame", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendStatus("dnd", "Heads down");
    conn.sendStatus("online", "");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "status", status: "dnd", text: "Heads down" },
      { v: 1, t: "status", status: "online", text: "" },
    ]);
  });

  test("status helper copy distinguishes every phase and attempt", () => {
    expect(connectionStatusLabel({ phase: "connecting", attempt: 0 })).toBe("Connecting…");
    expect(connectionStatusLabel({ phase: "live", attempt: 0 })).toBe("Live");
    expect(connectionStatusLabel({ phase: "reconnecting", attempt: 3 })).toBe("Reconnecting (3)…");
    expect(connectionStatusLabel({ phase: "offline", attempt: 1 })).toBe("Offline");
    expect(connectionStatusLabel({ phase: "replaced", attempt: 0 })).toBe("Open elsewhere");
    expect(connectionPausedLabel({ phase: "live", attempt: 0 })).toBeNull();
    expect(connectionPausedLabel({ phase: "reconnecting", attempt: 2 })).toContain(
      "Reconnecting (2)"
    );
    expect(connectionPausedLabel({ phase: "offline", attempt: 2 })).toContain("Offline");
    expect(connectionPausedLabel({ phase: "replaced", attempt: 0 })).toContain("Use here");
  });
});

describe("chat polish frames", () => {
  test("sendChat carries optional attachment id while preserving legacy shape", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendChat("everyone", "caption", "m-1", "a_123");
    conn.sendChat("region", "text only", "m-2");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "chat", kind: "everyone", text: "caption", id: "m-1", attachment: "a_123" },
      { v: 1, t: "chat", kind: "region", text: "text only", id: "m-2" },
    ]);
  });

  test("edit/delete/reaction/search frames are shaped for the contract validator", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendChatEdit("m-1", "fixed typo");
    conn.sendChatDelete("m-1");
    conn.sendReaction("m-1", "👍", true);
    conn.sendReaction("m-1", "👍", false);
    conn.sendChatSearch("region", "hello", { room: "pod1", limit: 20 });
    conn.sendChatSearch("everyone", "hello");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "chat-edit", id: "m-1", text: "fixed typo" },
      { v: 1, t: "chat-delete", id: "m-1" },
      { v: 1, t: "reaction", target: "m-1", emoji: "👍", add: true },
      { v: 1, t: "reaction", target: "m-1", emoji: "👍", add: false },
      { v: 1, t: "chat-search", channel: "region", room: "pod1", query: "hello", limit: 20 },
      { v: 1, t: "chat-search", channel: "everyone", room: "", query: "hello", limit: 0 },
    ]);
  });
});

describe("voice stage frames", () => {
  test("sendStage builds raise/cancel/yield action frames", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendStage("raise");
    conn.sendStage("cancel");
    conn.sendStage("yield");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "stage", action: "raise" },
      { v: 1, t: "stage", action: "cancel" },
      { v: 1, t: "stage", action: "yield" },
    ]);
  });
});

describe("share request frames", () => {
  test("sendShareRequest builds request/cancel/approve/deny frames", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendShareRequest("request");
    conn.sendShareRequest("cancel");
    conn.sendShareRequest("approve", "p_2");
    conn.sendShareRequest("deny", "p_2");
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "share-request", action: "request", target: "" },
      { v: 1, t: "share-request", action: "cancel", target: "" },
      { v: 1, t: "share-request", action: "approve", target: "p_2" },
      { v: 1, t: "share-request", action: "deny", target: "p_2" },
    ]);
  });
});

describe("moderation frames", () => {
  test("sendRoleAction and sendModAction build role and moderation action frames", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendRoleAction("grant", "bob");
    conn.sendRoleAction("revoke", "bob");
    conn.sendModAction("mute", "bob");
    conn.sendModAction("unmute", "bob");
    conn.sendModAction("timeout", "bob", { durationS: 300 });
    conn.sendModAction("untimeout", "bob");
    conn.sendModAction("room_timeout", "bob", { durationS: 300, region: "pod1" });
    conn.sendModAction("room_clear", "bob", { region: "pod1" });
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "role", action: "grant", target: "bob" },
      { v: 1, t: "role", action: "revoke", target: "bob" },
      { v: 1, t: "mod-action", action: "mute", target: "bob", duration_s: 0, region: "" },
      { v: 1, t: "mod-action", action: "unmute", target: "bob", duration_s: 0, region: "" },
      { v: 1, t: "mod-action", action: "timeout", target: "bob", duration_s: 300, region: "" },
      { v: 1, t: "mod-action", action: "untimeout", target: "bob", duration_s: 0, region: "" },
      {
        v: 1,
        t: "mod-action",
        action: "room_timeout",
        target: "bob",
        duration_s: 300,
        region: "pod1",
      },
      {
        v: 1,
        t: "mod-action",
        action: "room_clear",
        target: "bob",
        duration_s: 0,
        region: "pod1",
      },
    ]);
  });
});

describe("seat move frames", () => {
  test("sendMove includes seat only when supplied (sit, stand, legacy omitted)", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendMove(184, 352, "right", false, true, "pod1_chair-seat");
    conn.sendMove(184, 352, "right", false, true, "");
    conn.sendMove(185, 352, "right", false, true);
    const frames = ws.sent.map((raw) => JSON.parse(String(raw)) as Record<string, unknown>);
    expect(frames).toEqual([
      { v: 1, t: "move", x: 184, y: 352, dir: "right", run: false, seat: "pod1_chair-seat" },
      { v: 1, t: "move", x: 184, y: 352, dir: "right", run: false, seat: "" },
      { v: 1, t: "move", x: 185, y: 352, dir: "right", run: false },
    ]);
  });

  test("sendMove quantizes coordinates to centipixels", () => {
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    ws.sent.length = 0;
    conn.sendMove(184.123456, 352.987654, "right", true, true);
    const sent = JSON.parse(String(ws.sent[0])) as { x: number; y: number };
    expect(sent.x).toBe(184.12);
    expect(sent.y).toBe(352.99);
  });
});

describe("welcome handshake and superseded-socket safety", () => {
  test("pre-welcome closes escalate backoff and preserve the send queue", () => {
    vi.useFakeTimers();
    const conn = makeConn();
    conn.connect();
    const ws1 = openSocket();
    conn.sendChat("everyone", "queued before welcome");
    expect(ws1.sent).toHaveLength(1); // join only, not the queued frame
    ws1.onclose!();
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 1 });
    vi.advanceTimersByTime(1500);
    expect(FakeWS.instances).toHaveLength(2);
    const ws2 = FakeWS.instances[1];
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 1 });
    expect(ws2.sent.map((raw) => JSON.parse(String(raw)).t)).toEqual(["join"]);
    ws2.onclose!(); // refused/closed before welcome → escalates, still not reset
    expect(conn.status).toEqual({ phase: "reconnecting", attempt: 2 });
    vi.advanceTimersByTime(1500);
    expect(FakeWS.instances).toHaveLength(2); // 2s±15% backoff has not elapsed
    vi.advanceTimersByTime(1000);
    expect(FakeWS.instances).toHaveLength(3);
    const ws3 = FakeWS.instances[2];
    ws3.readyState = FakeWS.OPEN;
    ws3.onopen!();
    deliver(ws3, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });
    const sent = ws3.sent.map((raw) => JSON.parse(String(raw)) as { t: string; text?: string });
    expect(sent.map((f) => f.t)).toEqual(["join", "chat"]);
    expect(sent[1]?.text).toBe("queued before welcome");
    conn.close();
  });

  test("missing welcome times out, closes the socket, and schedules reconnect", () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const conn = makeConn();
    try {
      conn.connect();
      openSocket();
      expect(FakeWS.instances).toHaveLength(1);
      expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });
      vi.advanceTimersByTime(9_999);
      expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });
      expect(FakeWS.instances).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(conn.status).toEqual({ phase: "reconnecting", attempt: 1 });
      expect(
        warn.mock.calls.some((call) =>
          String(call[0]).includes("timed out waiting for join welcome")
        )
      ).toBe(true);
      vi.advanceTimersByTime(1_200);
      expect(FakeWS.instances).toHaveLength(2);
    } finally {
      conn.close();
      warn.mockRestore();
    }
  });

  test("welcome clears the handshake deadline so a live socket stays open", () => {
    vi.useFakeTimers();
    const closes: string[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: () => {},
      onClose: (kind) => closes.push(kind),
    });
    try {
      conn.connect();
      const ws = openSocket();
      deliver(ws, WELCOME);
      expect(conn.status).toEqual({ phase: "live", attempt: 0 });
      vi.advanceTimersByTime(60_000);
      expect(FakeWS.instances).toHaveLength(1);
      expect(conn.status).toEqual({ phase: "live", attempt: 0 });
      expect(closes).toEqual([]);
    } finally {
      conn.close();
    }
  });

  test("superseded socket late frames and close are ignored", () => {
    const frames: Frame[] = [];
    const closeKinds: string[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: (kind) => closeKinds.push(kind),
    });
    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, WELCOME);
    expect(conn.status.phase).toBe("live");

    conn.connect();
    const ws2 = FakeWS.instances[1]!;
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });

    ws1.onmessage?.({ data: JSON.stringify({ ...WELCOME, id: "stale-id" }) });
    ws1.onclose!({ code: 1006 });
    expect(conn.status).toEqual({ phase: "connecting", attempt: 0 });
    expect(closeKinds).toEqual([]);

    frames.length = 0;
    deliver(ws2, WELCOME);
    expect(conn.status).toEqual({ phase: "live", attempt: 0 });
    expect(frames.filter((f) => f.t === "welcome")).toHaveLength(1);
    expect((frames[0] as { id?: string }).id).toBe("me1");
    conn.close();
  });

  test("superseded socket pending compression does not send on the new socket", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    class DeferredCompression {
      readonly writable: WritableStream;
      readonly readable: ReadableStream<Uint8Array>;
      constructor() {
        this.writable = new WritableStream({ write() {}, close() {} });
        this.readable = new ReadableStream<Uint8Array>({
          start(controller) {
            void gate.then(() => {
              controller.enqueue(new Uint8Array([0]));
              controller.close();
            });
          },
        });
      }
    }
    vi.stubGlobal("CompressionStream", DeferredCompression);
    const conn = makeConn();
    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, { ...WELCOME, capabilities: ["ws-deflate"] });
    ws1.sent.length = 0;

    const sdp = "a=rtpmap:96 opus/48000/2\r\n".repeat(40);
    conn.sendRelay("offer", "peer-1", sdp, "");
    // Let the send chain construct the deferred CompressionStream and pause.
    await Promise.resolve();
    await Promise.resolve();

    conn.connect();
    const ws2 = FakeWS.instances[1]!;
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    deliver(ws2, { ...WELCOME, capabilities: ["ws-deflate"] });
    ws2.sent.length = 0;

    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ws2.sent).toEqual([]);
    conn.close();
  });

  test("superseded socket late async decompression is dropped", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const staleFrame = JSON.stringify({
      v: 1,
      t: "chat",
      kind: "region",
      name: "Alice",
      hue: "h",
      text: "stale",
    });
    const encoded = new TextEncoder().encode(staleFrame);
    class DeferredDecompression {
      readonly writable: WritableStream;
      readonly readable: ReadableStream<Uint8Array>;
      constructor() {
        this.writable = new WritableStream({ write() {}, close() {} });
        this.readable = new ReadableStream<Uint8Array>({
          start(controller) {
            void gate.then(() => {
              controller.enqueue(encoded);
              controller.close();
            });
          },
        });
      }
    }
    vi.stubGlobal("DecompressionStream", DeferredDecompression);
    const frames: Frame[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: () => {},
    });
    conn.connect();
    const ws1 = openSocket();
    deliver(ws1, WELCOME);
    ws1.onmessage?.({ data: new Uint8Array([BIN_OPCODE_DEFLATE_JSON, 0]) });
    await Promise.resolve();
    await Promise.resolve();

    conn.connect();
    const ws2 = FakeWS.instances[1]!;
    ws2.readyState = FakeWS.OPEN;
    ws2.onopen!();
    deliver(ws2, WELCOME);
    const observedBeforeRelease = frames.length;
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(frames).toHaveLength(observedBeforeRelease);
    conn.close();
  });

  test("downstream frame handler errors are not mislabeled as wire parse errors", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const conn = new Connection(new ClientState(), {
        onFrame: (f) => {
          if (f.t !== "welcome") throw new Error("handler bug");
        },
        onClose: () => {},
      });
      conn.connect();
      const ws = openSocket();
      deliver(ws, WELCOME);
      ws.onmessage?.({
        data: JSON.stringify({ v: 1, t: "chat", kind: "region", text: "hi", name: "A", hue: "h" }),
      });
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]?.[0]);
      expect(message).toContain("frame handler failed (chat/Error)");
      expect(message).not.toContain("frame-parse");
      conn.close();
    } finally {
      warn.mockRestore();
    }
  });
});

describe("binary pose-bin and ws-deflate envelopes", () => {
  test("decodes binary pose-bin synchronously and preserves FIFO order across ws-deflate", async () => {
    if (typeof DecompressionStream !== "function") return;
    const frames: Frame[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: () => {},
    });
    conn.connect();
    const ws = openSocket();
    deliver(ws, WELCOME);
    frames.length = 0;

    // 1. Synchronous pose-bin entry (uid=9, x=123.45, y=67.89, dir=-1, run=true)
    const xi = 12345;
    const yi = 6789;
    const binPose = new Uint8Array([
      BIN_OPCODE_POSE_BATCH,
      1,
      9,
      xi & 0xff,
      (xi >>> 8) & 0xff,
      ((xi >>> 16) & 0x0f) | ((yi & 0x0f) << 4),
      (yi >>> 4) & 0xff,
      (yi >>> 12) & 0xff,
      0x03,
    ]);
    ws.onmessage?.({ data: binPose.buffer });
    expect(frames).toHaveLength(1);
    expect(frames[0]).toEqual({
      v: 1,
      t: "pose-batch",
      poses: [{ u: 9, x: 123.45, y: 67.89, d: -1, r: true }],
    });

    // 2. Compressed chat frame immediately followed by plain text chat + pose-bin
    // must still dispatch strictly in FIFO order.
    const firstText = JSON.stringify({
      v: 1,
      t: "chat",
      kind: "region",
      name: "Alice",
      hue: "h",
      text: "first " + "payload ".repeat(60),
    });
    const deflated = deflateRawSync(Buffer.from(firstText, "utf8"));
    const env = new Uint8Array(deflated.length + 1);
    env[0] = BIN_OPCODE_DEFLATE_JSON;
    env.set(deflated, 1);
    ws.onmessage?.({ data: env.buffer });
    ws.onmessage?.({
      data: JSON.stringify({
        v: 1,
        t: "chat",
        kind: "region",
        name: "Alice",
        hue: "h",
        text: "second",
      }),
    });
    ws.onmessage?.({ data: binPose.buffer });

    // Oversized inflated frame (> LIMITS.maxFrameBytes) is dropped safely.
    const bomb = deflateRawSync(Buffer.alloc(LIMITS.maxFrameBytes + 512, 0x61));
    const bombEnv = new Uint8Array(bomb.length + 1);
    bombEnv[0] = BIN_OPCODE_DEFLATE_JSON;
    bombEnv.set(bomb, 1);
    ws.onmessage?.({ data: bombEnv.buffer });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(frames.slice(1).map((f) => f.t)).toEqual(["chat", "chat", "pose-batch"]);
    expect((frames[1] as { text?: string }).text?.startsWith("first ")).toBe(true);
    expect((frames[2] as { text?: string }).text).toBe("second");
  });

  test("compresses large outbound frames when server advertises ws-deflate and preserves order", async () => {
    if (typeof CompressionStream !== "function") return;
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, { ...WELCOME, capabilities: ["ws-deflate"] });
    ws.sent.length = 0;

    const sdp = "a=rtpmap:96 opus/48000/2\r\n".repeat(40);
    conn.sendRelay("offer", "peer-1", sdp, "");
    conn.sendRelay("ice", "peer-1", "", "cand-1");
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(ws.sent).toHaveLength(2);
    const first = ws.sent[0];
    expect(first).toBeInstanceOf(ArrayBuffer);
    const bytes = new Uint8Array(first as ArrayBuffer);
    expect(bytes[0]).toBe(BIN_OPCODE_DEFLATE_JSON);
    const offer = JSON.parse(inflateRawSync(bytes.subarray(1)).toString("utf8")) as {
      t: string;
      sdp: string;
    };
    expect(offer.t).toBe("offer");
    expect(offer.sdp).toBe(sdp);
    const second = JSON.parse(String(ws.sent[1])) as { t: string; candidate: string };
    expect(second.t).toBe("ice");
    expect(second.candidate).toBe("cand-1");
  });

  test("falls back to plain text when deflate-raw compression is unsupported", async () => {
    class UnsupportedCompression {
      constructor() {
        throw new TypeError("unsupported compression format");
      }
    }
    vi.stubGlobal("CompressionStream", UnsupportedCompression);
    const conn = makeConn();
    conn.connect();
    const ws = openSocket();
    deliver(ws, { ...WELCOME, capabilities: ["ws-deflate"] });
    ws.sent.length = 0;

    const sdp = "a=rtpmap:96 opus/48000/2\r\n".repeat(40);
    conn.sendRelay("offer", "peer-1", sdp, "");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ws.sent).toHaveLength(1);
    expect(typeof ws.sent[0]).toBe("string");
    expect(ws.sent[0]).toContain('"sdp"');
  });

  test("falls back to plain text when compression fails while sending", async () => {
    let constructions = 0;
    class FlakyCompression {
      constructor() {
        constructions++;
        if (constructions > 1) throw new TypeError("deflate-raw unavailable");
      }
    }
    vi.stubGlobal("CompressionStream", FlakyCompression);
    const conn = makeConn(); // capability probe succeeds once
    conn.connect();
    const ws = openSocket();
    deliver(ws, { ...WELCOME, capabilities: ["ws-deflate"] });
    ws.sent.length = 0;

    const sdp = "a=rtpmap:96 opus/48000/2\r\n".repeat(40);
    conn.sendRelay("offer", "peer-1", sdp, "");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(constructions).toBe(2);
    expect(ws.sent).toHaveLength(1);
    expect(typeof ws.sent[0]).toBe("string");
    expect(ws.sent[0]).toContain('"sdp"');
  });

  test("drops malformed binary frames once per throttle and accepts typed-array views", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const frames: Frame[] = [];
      const conn = new Connection(new ClientState(), {
        onFrame: (f) => frames.push(f),
        onClose: () => {},
      });
      conn.connect();
      const ws = openSocket();
      deliver(ws, WELCOME);
      frames.length = 0;

      ws.onmessage?.({ data: new Uint8Array([BIN_OPCODE_POSE_BATCH]) });
      ws.onmessage?.({ data: new Uint8Array([BIN_OPCODE_DEFLATE_JSON, 0xff, 0xff]) });
      ws.onmessage?.({ data: new Uint8Array([0x7f]) });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(frames).toEqual([]);
      // Per-reason throttling reports both malformed classes once.
      expect(warn).toHaveBeenCalledTimes(2);
      expect(String(warn.mock.calls[0]?.[0])).toContain("pose-bin");
      expect(String(warn.mock.calls[1]?.[0])).toContain("ws-deflate");

      // Uint8Array view with a non-zero byteOffset decodes through the typed
      // array branch.
      const xi = 12345;
      const yi = 6789;
      const raw = new Uint8Array([
        BIN_OPCODE_POSE_BATCH,
        1,
        9,
        xi & 0xff,
        (xi >>> 8) & 0xff,
        ((xi >>> 16) & 0x0f) | ((yi & 0x0f) << 4),
        (yi >>> 4) & 0xff,
        (yi >>> 12) & 0xff,
        0x03,
      ]);
      const padded = new Uint8Array(raw.length + 2);
      padded.set(raw, 1);
      const view = new Uint8Array(padded.buffer, 1, raw.length);
      ws.onmessage?.({ data: view });
      expect(frames).toEqual([
        { v: 1, t: "pose-batch", poses: [{ u: 9, x: 123.45, y: 67.89, d: -1, r: true }] },
      ]);
      conn.close();
    } finally {
      warn.mockRestore();
    }
  });

  test("advertises roster-snapshot capability, answers hb pings, and respects draining jitter", async () => {
    const frames: Frame[] = [];
    const conn = new Connection(new ClientState(), {
      onFrame: (f) => frames.push(f),
      onClose: () => {},
    });
    conn.connect();
    const ws = openSocket();
    const join = JSON.parse(String(ws.sent[0])) as { capabilities?: string[] };
    expect(join.capabilities).toContain("roster-snapshot");

    deliver(ws, WELCOME);
    ws.sent.length = 0;

    deliver(ws, { v: 1, t: "hb", ts: 12345, pong: false });
    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(String(ws.sent[0]))).toEqual({ v: 1, t: "hb", ts: 12345, pong: true });

    deliver(ws, {
      v: 1,
      t: "draining",
      reconnectMinMs: 250,
      reconnectMaxMs: 300,
      reason: "restart",
    });
    expect(frames.some((f) => f.t === "draining")).toBe(true);
    conn.close();
  });
});
