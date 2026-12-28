// Deterministic WS/contract fuzz smoke: starts an isolated server,
// opens a real authenticated WS, sends a pseudo-random corpus of malformed,
// rejected and boundary frames for --seconds, and asserts the process stays
// healthy (readyz + bounded metrics). Usage: bun run fuzz -- --seconds 60
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  cookiePair,
  INVITE,
  postJson,
  ROOT,
  startServer,
} from "./perf/shared.ts";

const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "60" },
    profile: { type: "string", default: "debug" },
    seed: { type: "string", default: "424242" },
  },
});
const seconds = Number(values.seconds ?? "60");
if (!Number.isFinite(seconds) || seconds <= 0) {
  console.error("--seconds must be positive");
  process.exit(2);
}
const initialSeed = Number(values.seed ?? "424242") >>> 0;
let seed = initialSeed;
function rnd(): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
function randomBytes(n: number): Buffer {
  const buf = Buffer.alloc(n);
  for (let i = 0; i < n; i++) buf[i] = rnd() & 0xff;
  return buf;
}

const CORPUS = [
  "not json",
  "{}",
  '{"v":2,"t":"join","x":0,"y":0}',
  '{"v":1,"t":"teleport"}',
  '{"v":1,"t":"join","x":1,"y":2,"dir":"right"}',
  '{"v":1,"t":"move","x":"NaN","y":[]}',
  '{"v":1,"t":"move","x":1e309,"y":0,"dir":"right","run":false}',
  '{"v":1,"t":"chat","kind":"everyone","text":"ok"}',
  '{"v":1,"t":"chat","kind":"__proto__","text":"x"}',
  '{"v":1,"t":"claim","region":"../../etc/passwd"}',
  '{"v":1,"t":"poke","target":"00000000-0000-0000-0000-000000000000"}',
  '{"v":1,"t":"avatar","style":"","hue":"bad"}',
  '{"v":1,"t":"offer","target":"ghost","sdp":"x"}',
  '{"v":1,"t":"kick","target":"x"}',
  '{"v":1,"t":"bans"}',
  '{"v":1,"t":"medte-state","mic":true}',
  '{"v":1,"t":"scope","joined":["x"],"left":[],"version":1}',
];

async function main(): Promise<void> {
  const server = await startServer({
    log: (line) => console.log(line),
    profile: values.profile === "release" ? "release" : "debug",
  });
  let socketsOpened = 0;
  let sent = 0;
  let shuttingDown = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const failures: string[] = [];
  try {
    const signup = await postJson(server.baseUrl, "/signup", {
      invite: INVITE,
      username: `fuzz${(rnd() % 900000).toString(36)}`,
      password: "Fuzz-pass-123",
      displayName: "Fuzz Bot",
    });
    if (signup.status !== 200) throw new Error(`signup failed: ${signup.status}`);
    const cookie = cookiePair(signup.cookie);
    if (!cookie) throw new Error("no session cookie");
    let ws!: WebSocket;
    const openSocket = () => {
      if (shuttingDown || socketsOpened >= 10) return;
      socketsOpened++;
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
        headers: { cookie, origin: server.baseUrl },
      });
      ws = socket;
      socket.on("open", () => {
        if (ws === socket) {
          socket.send(JSON.stringify({ v: 1, t: "join", x: 1200, y: 466, dir: "right" }));
        }
      });
      socket.on("error", () => {});
      socket.on("close", () => {
        // A hard transport rejection may close the socket; reconnect on a
        // bounded backoff until the bounded socket budget is exhausted.
        if (shuttingDown || ws !== socket || reconnectTimer) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          openSocket();
        }, 50);
      });
    };
    openSocket();
    const sendSafe = (data: string | Buffer, binary = false) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      sent++;
      ws.send(data, { binary });
    };

    const start = Date.now();
    const deadline = start + seconds * 1000;
    let nextHealth = start + 250;
    while (Date.now() < deadline) {
      const kind = rnd() % 6;
      if (kind === 0) sendSafe(CORPUS[rnd() % CORPUS.length]!, false);
      else if (kind === 1) sendSafe(randomBytes(1 + (rnd() % 128)).toString("base64"), false);
      else if (kind === 2) sendSafe(randomBytes(1 + (rnd() % 256)), true);
      else if (kind === 3) {
        const len = 1 + (rnd() % 32_000);
        sendSafe(JSON.stringify({ v: 1, t: "whisper", target: "x", text: "a".repeat(len) }));
      } else if (kind === 4) {
        sendSafe(JSON.stringify({ v: 1, t: "relay", target: "x", sdp: "s".repeat(1 + (rnd() % 500)) }));
      } else {
        sendSafe(JSON.stringify({ v: 1, t: "poke", target: `ghost-${rnd()}` }));
      }
      await new Promise((r) => setTimeout(r, 1 + (rnd() % 3)));
      const now = Date.now();
      if (now >= nextHealth) {
        nextHealth = now + 250;
        try {
          const ready = await fetch(`${server.baseUrl}/readyz`);
          if (!ready.ok) failures.push(`readyz ${ready.status}`);
          const health = await fetch(`${server.baseUrl}/healthz`);
          if (!health.ok) failures.push(`healthz ${health.status}`);
        } catch (err) {
          failures.push(String(err));
        }
      }
    }
    const metricsRes = await fetch(`${server.baseUrl}/metrics`);
    const metricsText = await metricsRes.text();
    let wsErrors = 0;
    for (const line of metricsText.split("\n")) {
      if (line.startsWith("ws_errors ")) wsErrors = Number(line.split(" ")[1] ?? 0);
    }
    if (wsErrors === 0) failures.push("fuzz corpus produced zero rejected frames");
    if (sent < 10) failures.push(`fuzz corpus sent too few frames: ${sent}`);
    if (socketsOpened > 10) failures.push(`too many reconnects: ${socketsOpened}`);
    const report = {
      schema: "voffice-fuzz-smoke/1",
      generatedAt: new Date().toISOString(),
      seed: initialSeed,
      seconds,
      corpusOfSamples: CORPUS.length,
      framesSent: sent,
      socketsOpened,
      wsErrorsMetric: wsErrors,
      failures,
      passed: failures.length === 0,
    };
    const out = path.resolve(ROOT, "art/reports/fuzz.json");
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    shuttingDown = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    try {
      ws.close();
    } catch {
      // ignore
    }
    if (failures.length) process.exitCode = 1;
  } finally {
    await server.stop();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
