// 100-CCU soak harness: spins the real server with isolated
// DATA_DIR, signs up 100 accounts, keeps 100 WebSockets joined, drives steady
// moves/chat, and enforces locked tick/RSS/egress/fd budgets from the server's
// metrics + OS gauges. Short local soak by default; pass `--seconds 28800`
// for the 8-hour-equivalent droplet gate with `--allow-long`.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import WebSocket from "ws";
import {
  ADMIN_USER,
  cookiePair,
  INVITE,
  postJson,
  ROOT,
  startServer,
  summarize,
} from "./shared.ts";

const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "15" },
    clients: { type: "string", default: "100" },
    "rss-limit-mb": { type: "string", default: "180" },
    "egress-limit-bps": { type: "string", default: "1000000" },
    "tick-p95-us": { type: "string", default: "2000" },
    "tick-p99-us": { type: "string", default: "5000" },
    report: { type: "string", default: "art/reports/soak-100.json" },
    "no-assert": { type: "boolean", default: false },
    "allow-long": { type: "boolean", default: false },
    seed: { type: "string", default: "424242" },
    profile: { type: "string", default: "release" },
  },
});

const clients = Number.parseInt(values.clients ?? "100", 10);
const seconds = Number.parseInt(values.seconds ?? "15", 10);
if (!Number.isFinite(clients) || clients < 1 || clients > 128) {
  console.error("--clients must be 1..128");
  process.exit(2);
}
if (!Number.isFinite(seconds) || seconds < 1) {
  console.error("--seconds must be positive");
  process.exit(2);
}
const seedArg = Number.parseInt(values.seed ?? "424242", 10);
if (!Number.isFinite(seedArg)) {
  console.error("--seed must be an integer");
  process.exit(2);
}
const seed = seedArg >>> 0;
let randomState = seed;
function rnd(): number {
  randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
  return randomState;
}
// The 8-hour-equivalent droplet gate is long by design; require an explicit
// `--allow-long` flag so a typo in --seconds cannot launch a multi-hour soak.
if (seconds > 900 && !values["allow-long"]) {
  console.error("soaks over 900s require --allow-long");
  process.exit(2);
}

interface RawMetrics {
  [key: string]: number;
}

async function fetchMetrics(baseUrl: string): Promise<RawMetrics> {
  const res = await fetch(`${baseUrl}/metrics`);
  const text = await res.text();
  const out: RawMetrics = {};
  for (const line of text.trim().split("\n")) {
    const [key, value] = line.split(" ");
    if (key && value !== undefined && Number.isFinite(Number(value))) out[key] = Number(value);
  }
  return out;
}

function processVitals(pid: number): { rssMb: number | null; fds: number | null } {
  let rssMb: number | null = null;
  let fds: number | null = null;
  if (process.platform === "linux") {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8");
      const m = status.match(/VmRSS:\s+(\d+)\s+kB/);
      if (m?.[1]) rssMb = Math.round(Number(m[1]) / 1024);
    } catch {
      rssMb = null;
    }
    try {
      const entries = spawnSync("ls", [`/proc/${pid}/fd`], { encoding: "utf8" });
      if (entries.status === 0) fds = entries.stdout.trim().split("\n").filter(Boolean).length;
    } catch {
      fds = null;
    }
  } else {
    const ps = spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" });
    if (ps.status === 0) {
      const kb = Number.parseInt(ps.stdout.trim(), 10);
      if (Number.isFinite(kb)) rssMb = Math.round(kb / 1024);
    }
    const lsof = spawnSync("lsof", ["-p", String(pid), "-Fn"], { encoding: "utf8" });
    if (lsof.status === 0) {
      fds = lsof.stdout.split("\n").filter((line) => line.startsWith("f")).length;
    }
  }
  return { rssMb, fds };
}

function bucketUpperUs(index: number): number | null {
  return [500, 1000, 2000, 5000, 10000, null][index] ?? null;
}

function tickPercentile(
  m: RawMetrics,
  percentile: 95 | 99
): { upperBoundUs: number | null; bucket: string } {
  const labels = [
    "tick_us_le_500",
    "tick_us_le_1000",
    "tick_us_le_2000",
    "tick_us_le_5000",
    "tick_us_le_10000",
    "tick_us_le_inf",
  ];
  const total = m["tick_us_count"] ?? 0;
  if (!total) return { upperBoundUs: null, bucket: "none" };
  const threshold = Math.ceil((percentile / 100) * total);
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    if ((m[label] ?? 0) >= threshold) {
      return { upperBoundUs: bucketUpperUs(i), bucket: label };
    }
  }
  return { upperBoundUs: null, bucket: labels[labels.length - 1]! };
}

async function main(): Promise<void> {
  const server = await startServer({
    env: {
      VOFFICE_TICK_MS: "50",
    },
    log: (line) => console.log(line),
    profile: values.profile === "debug" ? "debug" : "release",
  });
  const sockets: WebSocket[] = [];
  const received = { frames: 0, bytes: 0 };
  const rssSamples: number[] = [];
  const fdSamples: number[] = [];
  try {
    // 1. accounts (bounded Argon2 batches)
    const accounts: Array<{ username: string; cookie: string }> = [];
    const batch = 10;
    for (let base = 0; base < clients; base += batch) {
      const chunk = await Promise.all(
        Array.from({ length: Math.min(batch, clients - base) }, async (_, offset) => {
          const i = base + offset;
          const username = `soak${String(i).padStart(4, "0")}`;
          const res = await postJson(server.baseUrl, "/signup", {
            invite: INVITE,
            username,
            password: "Soak-pass-123",
            displayName: `Soak ${i}`,
          });
          if (res.status !== 200) throw new Error(`signup ${username}: ${res.status}`);
          const cookie = cookiePair(res.cookie);
          if (!cookie) throw new Error(`signup ${username}: no cookie`);
          return { username, cookie };
        })
      );
      accounts.push(...chunk);
    }

    // 2. 100 joined WebSocket clients over the open north hall
    const welcomed = { count: 0 };
    const positions = accounts.map((_, i) => ({
      x: 1200 + (i % 40) * 5,
      // stay inside the free hall lane
      y: 466 + Math.floor(i / 40) * 5,
      dir: i % 2 === 0 ? "right" : "left",
    }));
    await Promise.all(
      accounts.map(
        ({ cookie }, i) =>
          new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
              headers: { cookie, origin: server.baseUrl },
            });
            sockets.push(ws);
            const timer = setTimeout(() => reject(new Error(`bot ${i} join timeout`)), 15000);
            ws.on("open", () => {
              const p = positions[i]!;
              ws.send(JSON.stringify({ v: 1, t: "join", x: p.x, y: p.y, dir: p.dir }));
            });
            ws.on("message", (data) => {
              received.frames++;
              const buf = Array.isArray(data)
                ? Buffer.concat(data)
                : Buffer.isBuffer(data)
                  ? data
                  : Buffer.from(data);
              received.bytes += buf.length;
              try {
                const frame = JSON.parse(buf.toString()) as { t?: string };
                if (frame.t === "welcome") {
                  welcomed.count++;
                  clearTimeout(timer);
                  resolve();
                }
              } catch {
                // ignore malformed
              }
            });
            ws.on("error", (err) => {
              clearTimeout(timer);
              reject(err);
            });
          })
      )
    );
    if (welcomed.count !== clients) throw new Error(`welcomed ${welcomed.count}/${clients}`);

    // settle initial presence/scope broadcasts
    await new Promise((r) => setTimeout(r, 2500));
    const before = await fetchMetrics(server.baseUrl);
    const vitalsBefore = processVitals(server.pid);
    if (vitalsBefore.rssMb !== null) rssSamples.push(vitalsBefore.rssMb);
    if (vitalsBefore.fds !== null) fdSamples.push(vitalsBefore.fds);

    // 3. steady synthetic office activity: 10 moves/s from a rotating bot
    // (500ms per bot, 3px jitter) + one everyone chat every 2s from an admin.
    const moveTimer = setInterval(() => {
      const idx = rnd() % clients;
      const ws = sockets[idx];
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const p = positions[idx]!;
      p.x = 1200 + ((p.x - 1200 + 3) % 160);
      p.dir = p.dir === "right" ? "left" : "right";
      ws.send(JSON.stringify({ v: 1, t: "move", x: p.x, y: p.y, dir: p.dir, run: false }));
    }, 100);

    const chatTimer = setInterval(() => {
      const ws = sockets[0];
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ v: 1, t: "chat", kind: "everyone", text: "soak ping" }));
    }, 2000);

    const vitalsTimer = setInterval(() => {
      const v = processVitals(server.pid);
      if (v.rssMb !== null) rssSamples.push(v.rssMb);
      if (v.fds !== null) fdSamples.push(v.fds);
    }, 1000);

    const started = Date.now();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const elapsedSec = (Date.now() - started) / 1000;
    clearInterval(moveTimer);
    clearInterval(chatTimer);
    clearInterval(vitalsTimer);

    // drain the last tick before sampling
    await new Promise((r) => setTimeout(r, 250));
    const after = await fetchMetrics(server.baseUrl);
    const vitalsAfter = processVitals(server.pid);
    if (vitalsAfter.rssMb !== null) rssSamples.push(vitalsAfter.rssMb);
    if (vitalsAfter.fds !== null) fdSamples.push(vitalsAfter.fds);

    const delta = (key: string) => Math.max(0, (after[key] ?? 0) - (before[key] ?? 0));
    const tickCount = delta("tick_us_count");
    const ticksPerSecond = tickCount / elapsedSec;
    const outBytes = delta("ws_bytes_out");
    const egressBps = outBytes / elapsedSec;
    const tickSumUs = delta("tick_us_sum");
    const p95 = tickPercentile(after, 95);
    const p99 = tickPercentile(after, 99);
    const maxRssMb = Math.max(0, ...rssSamples);
    const rssGrowthMb = maxRssMb - (rssSamples[0] ?? 0);
    const maxFds = Math.max(0, ...fdSamples);
    const fdGrowth = maxFds - (fdSamples[0] ?? 0);
    const rssLimitMb = Number.parseFloat(values["rss-limit-mb"] ?? "180");
    const egressLimit = Number.parseFloat(values["egress-limit-bps"] ?? "1000000");
    const p95Limit = Number.parseFloat(values["tick-p95-us"] ?? "2000");
    const p99Limit = Number.parseFloat(values["tick-p99-us"] ?? "5000");

    const failures: string[] = [];
    if (welcomed.count !== clients) failures.push(`joined ${welcomed.count}/${clients}`);
    if (ticksPerSecond < 10) failures.push(`ticks/s ${ticksPerSecond.toFixed(1)} < 10`);
    if (tickCount === 0) failures.push("no tick histogram samples");
    if (p95.upperBoundUs === null || p95.upperBoundUs > p95Limit) {
      failures.push(`tick p95 ${p95.upperBoundUs ?? "inf"}µs (${p95.bucket}) > ${p95Limit}µs`);
    }
    if (p99.upperBoundUs === null || p99.upperBoundUs > p99Limit) {
      failures.push(`tick p99 ${p99.upperBoundUs ?? "inf"}µs (${p99.bucket}) > ${p99Limit}µs`);
    }
    if (maxRssMb > rssLimitMb) failures.push(`rss ${maxRssMb}MB > ${rssLimitMb}MB`);
    if (rssGrowthMb > 20) failures.push(`rss growth ${rssGrowthMb}MB > 20MB`);
    if (egressBps > egressLimit)
      failures.push(`egress ${egressBps.toFixed(0)}B/s > ${egressLimit}B/s`);
    if (fdSamples.length > 1 && fdGrowth > 10) failures.push(`fd growth ${fdGrowth} > 10`);
    if (received.frames === 0) failures.push("no frames received by bots");
    if ((after["ws_opens"] ?? 0) < clients) {
      failures.push(`ws_opens ${after["ws_opens"] ?? 0}/${clients}`);
    }

    const report = {
      schema: "voffice-soak-100/1",
      generatedAt: new Date().toISOString(),
      seed,
      durationSeconds: Number(elapsedSec.toFixed(2)),
      clients,
      joined: welcomed.count,
      framesReceived: received.frames,
      bytesReceived: received.bytes,
      tick: {
        count: tickCount,
        perSecond: Number(ticksPerSecond.toFixed(2)),
        meanUs: tickCount ? Number((tickSumUs / tickCount).toFixed(2)) : 0,
        p95UpperBoundUs: p95.upperBoundUs,
        p95Bucket: p95.bucket,
        p99UpperBoundUs: p99.upperBoundUs,
        p99Bucket: p99.bucket,
        histogram: {
          le500: delta("tick_us_le_500"),
          le1000: delta("tick_us_le_1000"),
          le2000: delta("tick_us_le_2000"),
          le5000: delta("tick_us_le_5000"),
          le10000: delta("tick_us_le_10000"),
          inf: delta("tick_us_le_inf"),
        },
      },
      server: {
        rssMb: summarize(rssSamples),
        rssGrowthMb,
        fds: summarize(fdSamples),
        fdGrowth,
        egressBytes: outBytes,
        egressBytesPerSecond: Number(egressBps.toFixed(0)),
        wsBytesOut: after["ws_bytes_out"] ?? 0,
        wsOpensDelta: delta("ws_opens"),
        presencePushesDelta: delta("presence_pushes"),
        relayRateLimitedDelta: delta("rate_limited"),
        joins: after["joins_total"] ?? 0,
      },
      profile: values.profile === "debug" ? "debug" : "release",
      budgets: {
        tickP95Us: p95Limit,
        tickP99Us: p99Limit,
        rssMb: rssLimitMb,
        egressBytesPerSecond: egressLimit,
      },
      admin: {
        username: ADMIN_USER,
        seeded: true,
        source: "harness fixture (VOFFICE_ADMIN_USER/VOFFICE_ADMIN_PASSWORD env)",
      },
      failures,
      passed: failures.length === 0,
    };

    const reportPath = path.resolve(ROOT, values.report ?? "art/reports/soak-100.json");
    mkdirSync(path.dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log(`wrote ${path.relative(ROOT, reportPath)}`);
    if (failures.length && !values["no-assert"]) {
      console.error(`soak failed: ${failures.join("; ")}`);
      process.exitCode = 1;
    }
  } finally {
    for (const ws of sockets) {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
    await server.stop();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
