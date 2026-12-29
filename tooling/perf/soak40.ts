// 30–40 CCU walk / talk / screen-share capacity probe.
//
// Starts the real release server, creates the accounts, joins live WebSocket
// clients, and drives a steady 20–30 Hz walking crowd plus voice signalling
// bursts and media-state transitions. An optional in-process TCP latency
// proxy adds a configurable round-trip delay (and one-way jitter) so 600–900
// ms remote links can be reproduced without privileged network shaping.
// The probe measures the actor tick histogram, server RSS/CPU, WS egress,
// rate-limit/rejection counters, and client-observed movement-frame volume
// using the updated client's `pose-batch` join capability.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import WebSocket from "ws";
import {
  BIN_OPCODE_DEFLATE_JSON,
  BIN_OPCODE_POSE_BATCH,
  POSE_BATCH_CAPABILITY,
  POSE_BIN_CAPABILITY,
  WS_DEFLATE_CAPABILITY,
} from "../../client/src/wire.ts";
import { SOAK40_BUDGETS } from "./budgets.ts";
import {
  cookiePair,
  fetchMetrics,
  INVITE,
  metricWindow,
  ROOT,
  startServer,
  summarize,
  tickPercentile,
} from "./shared.ts";

interface WireFrame {
  t?: string;
  id?: string;
  x?: number;
  y?: number;
  role?: string;
  listen_only?: boolean;
  region?: string | null;
  joined?: string[];
  left?: string[];
  code?: string;
}

const { values } = parseArgs({
  options: {
    clients: { type: "string", default: String(SOAK40_BUDGETS.clients) },
    seconds: { type: "string", default: "20" },
    scenario: { type: "string", default: "large" }, // large | meeting
    region: { type: "string", default: "large1" },
    "move-hz": { type: "string", default: "20" },
    "active-walkers": { type: "string", default: "" },
    "rtt-ms": { type: "string", default: "0" },
    "rtt-jitter-ms": { type: "string", default: "0" },
    report: { type: "string", default: "art/reports/soak40.json" },
    profile: { type: "string", default: "release" },
    sfu: { type: "boolean", default: false },
    "no-assert": { type: "boolean", default: false },
  },
});

const clients = Number.parseInt(values.clients!, 10);
const seconds = Number.parseInt(values.seconds!, 10);
const scenario = values.scenario!;
const moveHz = Number.parseInt(values["move-hz"]!, 10);
const activeWalkers = Math.min(
  clients,
  Number.parseInt(values["active-walkers"] || String(clients), 10)
);
const parsedRttMs = Number(values["rtt-ms"] || "0");
const parsedJitterMs = Number(values["rtt-jitter-ms"] || "0");
if (
  !Number.isSafeInteger(parsedRttMs) ||
  parsedRttMs < 0 ||
  !Number.isSafeInteger(parsedJitterMs) ||
  parsedJitterMs < 0
) {
  fail("--rtt-ms and --rtt-jitter-ms must be non-negative integers");
}
const rttMs = parsedRttMs;
// One-way delay = rtt/2 + uniform(0..jitter), so the observed RTT spans
// [rtt, rtt + 2*jitter]. `--rtt-ms 600 --rtt-jitter-ms 150` models 600–900ms.
const jitterMs = parsedJitterMs;
if (!Number.isFinite(clients) || clients < 1 || clients > 64) fail("--clients must be 1..64");
if (!Number.isFinite(seconds) || seconds < 1) fail("--seconds must be positive");
if (scenario !== "large" && scenario !== "meeting") fail("--scenario must be large | meeting");
if (!Number.isFinite(moveHz) || moveHz < 1 || moveHz > 30) fail("--move-hz must be 1..30");
if (!Number.isFinite(activeWalkers) || activeWalkers < 1) fail("--active-walkers must be positive");

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function runProbe(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout : "";
}

function processRssMb(pid: number): number | null {
  const kb = Number.parseInt(runProbe("ps", ["-o", "rss=", "-p", String(pid)]).trim(), 10);
  return Number.isFinite(kb) ? Math.round(kb / 1024) : null;
}

function processCpuPct(pid: number): number | null {
  const value = Number.parseFloat(runProbe("ps", ["-o", "%cpu=", "-p", String(pid)]).trim());
  return Number.isFinite(value) ? value : null;
}

// fetchMetrics/tickPercentile/metricWindow live in shared.ts so soak40 and
// soak100 compute the same steady-window deltas.

interface LatencyProxy {
  port: number;
  close: () => Promise<void>;
}

interface PipeState {
  queue: Array<{ data: Buffer; due: number }>;
  bytes: number;
  timer: ReturnType<typeof setTimeout> | null;
  paused: boolean;
  endPending: boolean;
  lastDue: number;
}

/** Delay a bidirectional TCP stream by a random per-chunk one-way latency,
 * preserving byte order; backpressure pauses the source at a bounded queue. */
function startLatencyProxy(
  targetPort: number,
  oneWayMs: number,
  jitterMs: number,
  queueCapBytes = 4 * 1024 * 1024
): Promise<LatencyProxy> {
  let randomState = 0x9e3779b9;
  const random = (): number => {
    randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
    return randomState / 0xffffffff;
  };
  const sockets = new Set<net.Socket>();
  const pipe = (src: net.Socket, dst: net.Socket): void => {
    const state: PipeState = {
      queue: [],
      bytes: 0,
      timer: null,
      paused: false,
      endPending: false,
      lastDue: 0,
    };
    const drain = (): void => {
      state.timer = null;
      const now = Date.now();
      while (state.queue.length && state.queue[0]!.due <= now) {
        const item = state.queue.shift()!;
        state.bytes -= item.data.length;
        if (!dst.destroyed) dst.write(item.data);
      }
      if (state.queue.length) {
        state.timer = setTimeout(drain, Math.max(1, state.queue[0]!.due - Date.now()));
      }
      if (state.paused && state.bytes <= queueCapBytes / 2 && !state.endPending) {
        state.paused = false;
        src.resume();
      }
      if (state.endPending && !state.queue.length && state.timer === null && !dst.destroyed) {
        dst.end();
      }
    };
    src.on("data", (data: Buffer) => {
      const now = Date.now();
      const jitter = jitterMs > 0 ? Math.floor(random() * jitterMs) : 0;
      const due = Math.max(state.lastDue, now + oneWayMs + jitter);
      state.lastDue = due;
      state.queue.push({ data, due });
      state.bytes += data.length;
      if (state.bytes > queueCapBytes && !state.paused) {
        state.paused = true;
        src.pause();
      }
      if (state.timer === null) state.timer = setTimeout(drain, Math.max(1, due - now));
    });
    src.on("end", () => {
      state.endPending = true;
      drain();
    });
    src.on("error", () => dst.destroy());
    dst.on("error", () => src.destroy());
  };
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort });
    sockets.add(client);
    sockets.add(upstream);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    pipe(client, upstream);
    pipe(upstream, client);
    const forget = () => {
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("close", forget);
    upstream.on("close", () => {
      forget();
      client.end();
    });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("latency proxy has no address"));
        return;
      }
      resolve({
        port: address.port,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

interface WalkLane {
  originX: number;
  x: number;
  y: number;
  halfSpan: number;
  direction: 1 | -1;
}

const WALK_SPEED_PX_S = 230;
const MAX_LANE_HALF_SPAN = 120;

function loadMapGeometry(): {
  lanes: (regionId: string, count: number) => WalkLane[];
} {
  const geometry = JSON.parse(
    readFileSync(path.join(ROOT, "maps/geometry-golden.json"), "utf8")
  ) as { walls: number[][]; solids: number[][] };
  const office = JSON.parse(readFileSync(path.join(ROOT, "maps/office.json"), "utf8")) as {
    regions: Array<{ id: string; x: number; y: number; w: number; h: number }>;
  };
  const rects: Array<[number, number, number, number]> = [
    ...geometry.walls.map((r) => [r[0]!, r[1]!, r[2]!, r[3]!] as [number, number, number, number]),
    ...geometry.solids.map((r) => [r[0]!, r[1]!, r[2]!, r[3]!] as [number, number, number, number]),
  ];
  // 12 px keeps walking paths clear of the 10 px collider edge.
  const radius = 12;
  const blocked = (x: number, y: number): boolean => {
    for (const [rx, ry, rw, rh] of rects) {
      const nx = Math.max(rx, Math.min(x, rx + rw));
      const ny = Math.max(ry, Math.min(y, ry + rh));
      const dx = x - nx;
      const dy = y - ny;
      if (dx * dx + dy * dy < radius * radius) return true;
    }
    return false;
  };
  const lanes = (regionId: string, count: number): WalkLane[] => {
    const region = office.regions.find((r) => r.id === regionId);
    if (!region) throw new Error(`unknown region ${regionId}`);
    const candidates: Array<{ x: number; y: number; halfSpan: number }> = [];
    const clearSpan = (x: number, y: number): number => {
      let left = 0;
      while (
        left < MAX_LANE_HALF_SPAN &&
        x - (left + 2) > region.x + 12 &&
        !blocked(x - (left + 2), y)
      ) {
        left += 2;
      }
      let right = 0;
      while (
        right < MAX_LANE_HALF_SPAN &&
        x + (right + 2) < region.x + region.w - 12 &&
        !blocked(x + (right + 2), y)
      ) {
        right += 2;
      }
      return Math.min(left, right);
    };
    for (let y = region.y + 32; y < region.y + region.h - 32; y += 24) {
      for (let x = region.x + 32; x < region.x + region.w - 32; x += 24) {
        if (blocked(x, y)) continue;
        const halfSpan = clearSpan(x, y);
        if (halfSpan >= 20) candidates.push({ x, y, halfSpan });
      }
    }
    candidates.sort((a, b) => b.halfSpan - a.halfSpan || a.y - b.y || a.x - b.x);
    if (candidates.length < count) {
      throw new Error(`only ${candidates.length}/${count} walkable lanes in ${regionId}`);
    }
    return candidates.slice(0, count).map((lane) => ({
      originX: lane.x,
      x: lane.x,
      y: lane.y,
      halfSpan: lane.halfSpan,
      direction: 1,
    }));
  };
  return { lanes };
}

async function createAccounts(baseUrl: string, count: number): Promise<Array<{ cookie: string }>> {
  const accounts: Array<{ cookie: string }> = [];
  // The signup route throttles per source IP (10/10s). A load driver signs up
  // more than ten accounts at once, so each request presents a distinct
  // X-Forwarded-For hop (Caddy overwrites this header at the trusted edge;
  // this harness talks to loopback directly).
  for (let base = 0; base < count; base += 10) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(10, count - base) }, async (_, offset) => {
        const index = base + offset;
        const response = await fetch(`${baseUrl}/signup`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `10.77.${Math.floor(index / 250)}.${(index % 250) + 1}`,
          },
          body: JSON.stringify({
            invite: INVITE,
            username: `load${String(index).padStart(4, "0")}`,
            password: "Load-pass-123",
            displayName: `Load ${index}`,
          }),
        });
        if (response.status !== 200) throw new Error(`signup ${index}: HTTP ${response.status}`);
        const cookie = cookiePair(response.headers.get("set-cookie") ?? undefined);
        if (!cookie) throw new Error(`signup ${index}: no session cookie`);
        return { cookie };
      })
    );
    accounts.push(...batch);
  }
  return accounts;
}

interface BotStats {
  frames: number;
  bytes: number;
  welcome: number;
  errors: number;
  errorCodes: Record<string, number>;
}

async function connectBots(
  wsPort: number,
  baseUrl: string,
  accounts: Array<{ cookie: string }>,
  lanes: WalkLane[],
  roles: Array<{ role: string; listenOnly: boolean; region: string | null }>,
  sockets: WebSocket[],
  stats: BotStats
): Promise<string[]> {
  const ids: string[] = Array.from({ length: accounts.length }, () => "");
  await Promise.all(
    accounts.map(
      ({ cookie }, index) =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws`, {
            headers: { cookie, origin: baseUrl },
          });
          sockets.push(ws);
          let settled = false;
          const timer = setTimeout(() => reject(new Error(`bot ${index} join timeout`)), 20000);
          ws.on("open", () => {
            const lane = lanes[index]!;
            ws.send(
              JSON.stringify({
                v: 1,
                t: "join",
                x: lane.x,
                y: lane.y,
                dir: "right",
                capabilities: [POSE_BATCH_CAPABILITY, POSE_BIN_CAPABILITY, WS_DEFLATE_CAPABILITY],
              })
            );
          });
          ws.on("message", (data) => {
            stats.frames++;
            const buffer = Buffer.isBuffer(data)
              ? data
              : Array.isArray(data)
                ? Buffer.concat(data)
                : Buffer.from(data as ArrayBuffer);
            stats.bytes += buffer.length;
            // Compact pose-bin binary frames need no parsing in the load
            // driver; deflated JSON envelopes prepend the deflate opcode.
            if (buffer[0] === BIN_OPCODE_POSE_BATCH) return;
            let text: string;
            if (buffer[0] === BIN_OPCODE_DEFLATE_JSON) {
              try {
                text = inflateRawSync(buffer.subarray(1)).toString("latin1");
              } catch {
                return;
              }
            } else {
              text = buffer.toString("latin1");
            }
            if (text.includes('"t":"welcome"')) {
              stats.welcome++;
              try {
                const frame = JSON.parse(text) as WireFrame;
                ids[index] = frame.id ?? "";
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  resolve();
                }
              } catch {
                // malformed welcome is counted by the zero-welcome gate
              }
            } else if (text.includes('"t":"scope"')) {
              try {
                const frame = JSON.parse(text) as WireFrame;
                if (typeof frame.role === "string") {
                  roles[index] = {
                    role: frame.role,
                    listenOnly: !!frame.listen_only,
                    region: typeof frame.region === "string" ? frame.region : null,
                  };
                }
              } catch {
                // ignore scope parse errors
              }
            } else if (text.includes('"t":"error"')) {
              stats.errors++;
              try {
                const code = (JSON.parse(text) as WireFrame).code ?? "unknown";
                stats.errorCodes[code] = (stats.errorCodes[code] ?? 0) + 1;
              } catch {
                // ignore error parse errors
              }
            }
          });
          ws.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
        })
    )
  );
  return ids;
}
async function main(): Promise<void> {
  const server = await startServer({
    log: console.log,
    profile: values.profile === "debug" ? "debug" : "release",
    env: values.sfu
      ? {
          VOFFICE_SFU_ENABLED: "true",
          VOFFICE_SFU_URL: "ws://127.0.0.1:7880",
          VOFFICE_SFU_API_URL: "http://127.0.0.1:7880",
          VOFFICE_SFU_API_KEY: "load-key",
          VOFFICE_SFU_API_SECRET: "load-secret",
        }
      : {},
  });
  const proxy =
    rttMs > 0 || jitterMs > 0
      ? await startLatencyProxy(server.port, Math.round(rttMs / 2), jitterMs)
      : null;
  const wsPort = proxy?.port ?? server.port;
  const sockets: WebSocket[] = [];
  const stats: BotStats = { frames: 0, bytes: 0, welcome: 0, errors: 0, errorCodes: {} };
  const rttSamples: number[] = [];
  try {
    const geometry = loadMapGeometry();
    const perRoom = Math.ceil(clients / 4);
    const lanes: WalkLane[] = [];
    const roomLanes = new Map<string, WalkLane[]>();
    for (let index = 0; index < clients; index++) {
      if (scenario === "meeting") {
        const roomIndex = Math.floor(index / perRoom);
        const local = index % perRoom;
        const room = `meeting${Math.min(4, roomIndex + 1)}`;
        if (!roomLanes.has(room)) {
          roomLanes.set(
            room,
            geometry.lanes(room, Math.min(perRoom, clients - roomIndex * perRoom))
          );
        }
        lanes.push(roomLanes.get(room)![local]!);
      } else {
        lanes.push(geometry.lanes(values.region!, clients)[index]!);
      }
    }
    const accounts = await createAccounts(server.baseUrl, clients);
    const roles: Array<{ role: string; listenOnly: boolean; region: string | null }> = Array.from(
      { length: clients },
      () => ({ role: "active", listenOnly: false, region: null })
    );
    const ids = await connectBots(wsPort, server.baseUrl, accounts, lanes, roles, sockets, stats);
    if (stats.welcome !== clients) throw new Error(`welcomed ${stats.welcome}/${clients}`);

    // One outstanding WS protocol ping measures the real proxy RTT.
    const outstandingPings: number[] = [];
    sockets[0]?.on("pong", () => {
      const started = outstandingPings.shift();
      if (started !== undefined) rttSamples.push(Date.now() - started);
    });
    const rttProbe = setInterval(() => {
      const ws = sockets[0];
      if (!ws || ws.readyState !== WebSocket.OPEN || outstandingPings.length >= 2) return;
      outstandingPings.push(Date.now());
      ws.ping();
    }, 1000);

    const propagationWaitMs = rttMs + 2 * jitterMs + 800;
    await new Promise((resolve) => setTimeout(resolve, 1000 + propagationWaitMs));
    const roleCounts = roles.reduce<Record<string, number>>((counts, role) => {
      counts[role.role] = (counts[role.role] ?? 0) + 1;
      counts[`${role.role}:listen_only`] =
        (counts[`${role.role}:listen_only`] ?? 0) + (role.listenOnly ? 1 : 0);
      return counts;
    }, {});

    // Talk: a ten-peer mesh per meeting room bundles an offer, an answer and
    // four ICE candidates per side for all 45 pairs; this is the burst that
    // historically tripped the relay rate window.
    if (scenario === "meeting") {
      const offerAtMs = rttMs + 2 * jitterMs + 600;
      for (let roomBase = 0; roomBase < clients; roomBase += perRoom) {
        const roomEnd = Math.min(clients, roomBase + perRoom);
        for (let a = roomBase; a < roomEnd; a++) {
          for (let b = a + 1; b < roomEnd; b++) {
            const target = ids[b];
            const ws = sockets[a];
            if (target && ws?.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ v: 1, t: "offer", target, sdp: "v=0 probe offer" }));
            }
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, offerAtMs));
      for (let roomBase = 0; roomBase < clients; roomBase += perRoom) {
        const roomEnd = Math.min(clients, roomBase + perRoom);
        for (let a = roomBase; a < roomEnd; a++) {
          for (let b = a + 1; b < roomEnd; b++) {
            const answerer = sockets[b];
            const offerer = sockets[a];
            const from = ids[a];
            const to = ids[b];
            if (!from || !to || answerer?.readyState !== WebSocket.OPEN) continue;
            answerer.send(
              JSON.stringify({ v: 1, t: "answer", target: from, sdp: "v=0 probe answer" })
            );
            for (let k = 0; k < 4; k++) {
              answerer.send(
                JSON.stringify({
                  v: 1,
                  t: "ice",
                  target: from,
                  candidate: `{"candidate":"probe-b-${k}"}`,
                })
              );
              offerer?.send(
                JSON.stringify({
                  v: 1,
                  t: "ice",
                  target: to,
                  candidate: `{"candidate":"probe-a-${k}"}`,
                })
              );
            }
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, offerAtMs));
    }

    const before = await fetchMetrics(server.baseUrl);
    const framesBefore = stats.frames;
    const bytesBefore = stats.bytes;
    const errorsBefore = stats.errors;
    const rssSamples: number[] = [];
    const cpuSamples: number[] = [];
    const sample = (): void => {
      const rss = processRssMb(server.pid);
      if (rss !== null) rssSamples.push(rss);
      const cpu = processCpuPct(server.pid);
      if (cpu !== null) cpuSamples.push(cpu);
    };
    sample();
    const vitalsTimer = setInterval(sample, 500);

    // Walk: active walkers move at the Character walk speed (230 px/s) along
    // collision-free horizontal lanes, reversing at the lane ends. At moveHz
    // this matches the client's throttled move cadence and exercises swept
    // collision plus the 20 Hz presence delta fanout.
    const moveStep = WALK_SPEED_PX_S / moveHz;
    const moveTimer = setInterval(
      () => {
        for (let index = 0; index < activeWalkers; index++) {
          const ws = sockets[index];
          if (!ws || ws.readyState !== WebSocket.OPEN) continue;
          const lane = lanes[index]!;
          let nextX = lane.x + lane.direction * moveStep;
          if (Math.abs(nextX - lane.originX) > lane.halfSpan) {
            lane.direction = lane.direction === 1 ? -1 : 1;
            nextX = lane.x + lane.direction * moveStep;
          }
          lane.x = nextX;
          ws.send(
            JSON.stringify({
              v: 1,
              t: "move",
              x: round2(lane.x),
              y: lane.y,
              dir: lane.direction === 1 ? "right" : "left",
              run: false,
            })
          );
        }
      },
      Math.max(1, Math.round(1000 / moveHz))
    );

    // Periodically exercise the server's inbound raw-deflate path with a
    // benign status frame padded over the compression threshold. Kept on one
    // socket at 1 Hz so it does not distort normal movement/egress metrics.
    const compressedStatus = Buffer.concat([
      Buffer.from([BIN_OPCODE_DEFLATE_JSON]),
      deflateRawSync(
        Buffer.from(
          JSON.stringify({
            v: 1,
            t: "status",
            status: "online",
            text: "",
            padding: "x".repeat(260),
          })
        )
      ),
    ]);
    const inflateTimer = setInterval(() => {
      const ws = sockets[0];
      if (ws?.readyState === WebSocket.OPEN) ws.send(compressedStatus);
    }, 1000);

    // Screen share: one presenter per voice scope toggles media-state; the
    // server enforces one-presenter-per-scope and fans presence changes to
    // viewers. Meeting scenario keeps one presenter per room.
    const shareTargets: number[] = [];
    if (scenario === "meeting") {
      for (let roomBase = 0; roomBase < clients; roomBase += perRoom) shareTargets.push(roomBase);
    } else {
      const presenter = roles.findIndex((role) => !role.listenOnly && role.role !== "listener");
      shareTargets.push(presenter >= 0 ? presenter : 0);
    }
    let shareToggle = 0;
    const shareTimer = setInterval(() => {
      shareToggle++;
      const sharing = shareToggle % 3 === 0;
      for (const index of shareTargets) {
        const ws = sockets[index];
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ v: 1, t: "media-state", mic: true, share: sharing }));
        }
      }
    }, 2000);

    // 4 messages per 10s stays under the 5/10s chat window even when timers
    // of the driving process drift around the sliding-window boundary. The
    // padded payload pushes its server fan-out over WS_DEFLATE_MIN_BYTES so
    // both soak scenarios exercise outbound compression.
    const probeText = `capacity probe ${"x".repeat(260)}`;
    const chatTimer = setInterval(() => {
      const ws = sockets[0];
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ v: 1, t: "chat", kind: "region", text: probeText }));
      }
    }, 2500);

    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    const elapsed = (Date.now() - started) / 1000;
    clearInterval(moveTimer);
    clearInterval(inflateTimer);
    clearInterval(shareTimer);
    clearInterval(chatTimer);
    clearInterval(vitalsTimer);
    await new Promise((resolve) => setTimeout(resolve, 300));
    clearInterval(rttProbe);
    sample();

    const after = await fetchMetrics(server.baseUrl);
    const windowMetrics = metricWindow(before, after);
    const delta = (key: string): number => windowMetrics[key] ?? 0;
    const ticks = delta("tick_us_count");
    const exportedBytes = delta("ws_bytes_out");
    const receivedFrames = stats.frames - framesBefore;
    const receivedBytes = stats.bytes - bytesBefore;
    let expectedMeetingRelays = 0;
    if (scenario === "meeting") {
      for (let roomBase = 0; roomBase < clients; roomBase += perRoom) {
        const roomCount = Math.min(perRoom, clients - roomBase);
        expectedMeetingRelays += ((roomCount * (roomCount - 1)) / 2) * 10;
      }
    }
    // Percentiles describe the measured steady window, not the server's
    // lifetime histogram (which includes startup and signalling warm-up).
    const p95 = tickPercentile(windowMetrics, 95);
    const p99 = tickPercentile(windowMetrics, 99);
    const rssStats = summarize(rssSamples);
    const rssGrowth = Math.max(0, rssStats.max - (rssSamples[0] ?? 0));
    const budgets = SOAK40_BUDGETS;
    const failures: string[] = [];
    if (stats.welcome !== clients) failures.push(`welcomed ${stats.welcome}/${clients}`);
    if (ticks === 0) failures.push("no tick histogram samples");
    if (ticks / elapsed < budgets.minTicksPerSecond) {
      failures.push(`ticks/s ${round2(ticks / elapsed)} < ${budgets.minTicksPerSecond}`);
    }
    if (p95.upperBoundUs === null || p95.upperBoundUs > budgets.maxTickP95Us) {
      failures.push(
        `tick p95 ${p95.upperBoundUs ?? "inf"}µs (${p95.bucket}) > ${budgets.maxTickP95Us}µs`
      );
    }
    if (p99.upperBoundUs === null || p99.upperBoundUs > budgets.maxTickP99Us) {
      failures.push(
        `tick p99 ${p99.upperBoundUs ?? "inf"}µs (${p99.bucket}) > ${budgets.maxTickP99Us}µs`
      );
    }
    if (rssStats.max > budgets.maxRssMb) {
      failures.push(`rss ${rssStats.max}MB > ${budgets.maxRssMb}MB`);
    }
    if (rssGrowth > budgets.maxRssGrowthMb) {
      failures.push(`rss growth ${rssGrowth}MB > ${budgets.maxRssGrowthMb}MB`);
    }
    if (exportedBytes / elapsed > budgets.maxEgressBytesPerSecond) {
      failures.push(
        `egress ${Math.round(exportedBytes / elapsed)}B/s > ${budgets.maxEgressBytesPerSecond}B/s`
      );
    }
    if (delta("moves_rejected") > budgets.maxMovesRejected) {
      failures.push(`moves_rejected ${delta("moves_rejected")} > ${budgets.maxMovesRejected}`);
    }
    if (delta("rate_limited") > budgets.maxRateLimited) {
      failures.push(`rate_limited ${delta("rate_limited")} > ${budgets.maxRateLimited}`);
    }
    if (delta("outbox_frames_dropped") > budgets.maxOutboxFramesDropped) {
      failures.push(
        `outbox_frames_dropped ${delta("outbox_frames_dropped")} > ${budgets.maxOutboxFramesDropped}`
      );
    }
    if (delta("outbox_resyncs") > budgets.maxOutboxResyncs) {
      failures.push(`outbox_resyncs ${delta("outbox_resyncs")} > ${budgets.maxOutboxResyncs}`);
    }
    if (delta("ws_write_errors") > budgets.maxWsWriteErrors) {
      failures.push(`ws_write_errors ${delta("ws_write_errors")} > ${budgets.maxWsWriteErrors}`);
    }
    if (delta("ws_inflate_errors_in") > budgets.maxWsInflateErrorsIn) {
      failures.push(
        `ws_inflate_errors_in ${delta("ws_inflate_errors_in")} > ${budgets.maxWsInflateErrorsIn}`
      );
    }
    if (delta("ws_inflate_frames_in") < 1) {
      failures.push("ws_inflate_frames_in did not exercise inbound deflate handling");
    }
    if (delta("ws_deflate_frames_out") < 1) {
      failures.push("ws_deflate_frames_out did not exercise outbound compression");
    }
    if (delta("ws_replaced") > budgets.maxWsReplaced) {
      failures.push(`ws_replaced ${delta("ws_replaced")} > ${budgets.maxWsReplaced}`);
    }
    const steadyErrors = stats.errors - errorsBefore;
    if (steadyErrors > budgets.maxErrorFrames) {
      failures.push(`steady error frames ${steadyErrors} > ${budgets.maxErrorFrames}`);
    }
    if (stats.errorCodes["rate_limited"]) {
      failures.push(`rate_limited frames: ${stats.errorCodes["rate_limited"]}`);
    }
    if (receivedFrames === 0) failures.push("no presence frames reached bots");
    if (scenario === "large" && clients > 10) {
      const speakers = roleCounts["speaker"] ?? 0;
      const listeners = roleCounts["listener"] ?? 0;
      if (values.sfu) {
        if (speakers !== 3 || listeners !== clients - 3) {
          failures.push(
            `SFU large-room stage roles bad: speakers=${speakers} listeners=${listeners}`
          );
        }
      } else if (listeners !== 0) {
        failures.push(`mesh-only large room formed ${listeners} listen-only members`);
      }
    }
    if (scenario === "meeting") {
      const accepted = after["relay_frames"] ?? 0;
      if (accepted < expectedMeetingRelays) {
        failures.push(
          `voice signalling accepted ${accepted}/${expectedMeetingRelays} relay frames`
        );
      }
    }

    const report = {
      schema: "voffice-soak-40/2",
      generatedAt: new Date().toISOString(),
      scenario,
      clients,
      activeWalkers,
      moveHz,
      sfuPolicy: !!values.sfu,
      voiceRoles: roleCounts,
      durationSeconds: round2(elapsed),
      rtt: {
        configuredMs: rttMs,
        jitterMs,
        samples: rttSamples.length,
        ...(rttSamples.length
          ? {
              p50: summarize(rttSamples).p50,
              p95: summarize(rttSamples).p95,
              max: summarize(rttSamples).max,
            }
          : {}),
      },
      tick: {
        basis: "steady-window-delta",
        count: ticks,
        perSecond: round2(ticks / elapsed),
        meanUs: ticks ? round2(delta("tick_us_sum") / ticks) : 0,
        p95,
        p99,
        histogram: {
          le500: delta("tick_us_le_500"),
          le1000: delta("tick_us_le_1000"),
          le2000: delta("tick_us_le_2000"),
          le5000: delta("tick_us_le_5000"),
          le10000: delta("tick_us_le_10000"),
          inf: delta("tick_us_le_inf"),
        },
      },
      egress: {
        bytes: exportedBytes,
        bytesPerSecond: Math.round(exportedBytes / elapsed),
        mbps: round2((exportedBytes * 8) / elapsed / 1e6),
      },
      clientsObserved: {
        frames: receivedFrames,
        framesPerClientPerSecond: round2(receivedFrames / clients / elapsed),
        bytes: receivedBytes,
      },
      voiceSignalling: {
        relayFramesAccepted: after["relay_frames"] ?? 0,
        expectedMeetingRelays,
      },
      server: {
        rssMb: rssStats,
        rssGrowthMb: rssGrowth,
        cpuPercent: summarize(cpuSamples),
      },
      metrics: {
        presencePushes: delta("presence_pushes"),
        rateLimited: delta("rate_limited"),
        framesErrored: delta("frames_errored"),
        movesRejected: delta("moves_rejected"),
        relayFrames: delta("relay_frames"),
        outboxFramesDropped: delta("outbox_frames_dropped"),
        outboxResyncs: delta("outbox_resyncs"),
        wsDeflateFramesOut: delta("ws_deflate_frames_out"),
        wsInflateFramesIn: delta("ws_inflate_frames_in"),
        wsInflateErrorsIn: delta("ws_inflate_errors_in"),
        wsWriteErrors: delta("ws_write_errors"),
        wsReplaced: delta("ws_replaced"),
        steadyErrorFrames: steadyErrors,
        totalErrorFrames: stats.errors,
        errorCodes: stats.errorCodes,
      },
      budgets,
      failures,
      passed: failures.length === 0,
      profile: values.profile === "debug" ? "debug" : "release",
      note:
        "Walks at 230 px/s, drives the real server's presence, movement, voice-signalling " +
        "and share-policy paths, and applies optional SFU policy/grants; media RTP is " +
        "carried by the browser mesh or LiveKit sidecar and is not synthesised here.",
    };
    const reportPath = path.resolve(ROOT, values.report!);
    mkdirSync(path.dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log(`wrote ${path.relative(ROOT, reportPath)}`);
    if (failures.length && !values["no-assert"]) {
      console.error(`soak40 failed: ${failures.join("; ")}`);
      process.exitCode = 1;
    }
  } finally {
    for (const ws of sockets) {
      try {
        ws.terminate();
      } catch {
        // ignore socket teardown
      }
    }
    await proxy?.close();
    await server.stop();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
