import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium, type Page } from "@playwright/test";
import WebSocket from "ws";
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  cookiePair,
  INVITE,
  postJson,
  ROOT,
  summarize,
  waitFor,
} from "./shared.ts";

export interface PipelineProbe {
  checks: Array<{
    label: string;
    command: string[];
    wallMs: number;
    maxRssMb: number | null;
    exitCode: number | null;
  }>;
}

interface TimedCommandResult {
  wallMs: number;
  maxRssMb: number | null;
  exitCode: number | null;
}

function timedCommand(cmd: string, args: string[]): TimedCommandResult {
  const timeBin = "/usr/bin/time";
  const platformArgs = process.platform === "darwin" ? ["-l"] : ["-v"];
  const start = Date.now();
  const res = spawnSync(timeBin, [...platformArgs, cmd, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  const wallMs = Date.now() - start;
  const timed = res.stderr ?? "";
  let maxRssMb: number | null = null;
  if (process.platform === "darwin") {
    const match = timed.match(/^\s*(\d+)\s+maximum resident set size/m);
    if (match?.[1]) maxRssMb = Math.round(Number(match[1]) / 1024 / 1024);
  } else {
    const match = timed.match(/Maximum resident set size \(kbytes\):\s*(\d+)/);
    if (match?.[1]) maxRssMb = Math.round(Number(match[1]) / 1024);
  }
  if (res.status !== 0) process.stderr.write(timed.slice(-2000));
  return { wallMs, maxRssMb, exitCode: res.status };
}

export function probePipeline(): PipelineProbe {
  const checks: Array<{ label: string; cmd: string[] }> = [
    {
      label: "author_character_masters --check",
      cmd: ["bun", "scripts/author_character_masters.mjs", "--check"],
    },
    { label: "world_masters --check", cmd: ["bun", "scripts/world_masters.mjs", "--check"] },
    { label: "derive_layout --check", cmd: ["bun", "scripts/derive_layout.mjs", "--check"] },
    {
      label: "audit-map --golden",
      cmd: [
        "cargo",
        "run",
        "-q",
        "--offline",
        "--release",
        "--manifest-path",
        "server/Cargo.toml",
        "-p",
        "voffice-tools",
        "--bin",
        "audit-map",
        "--",
        "maps/office.json",
        "--golden",
        "maps/geometry-golden.json",
      ],
    },
    { label: "bake_art --check", cmd: ["bun", "scripts/bake_art.mjs", "--check"] },
    { label: "metrics_snapshot --check", cmd: ["bun", "scripts/metrics_snapshot.mjs", "--check"] },
    { label: "preview_digests --check", cmd: ["bun", "scripts/preview_digests.mjs", "--check"] },
  ];
  return {
    checks: checks.map((check) => ({
      label: check.label,
      command: check.cmd,
      ...timedCommand(check.cmd[0] ?? "bun", check.cmd.slice(1)),
    })),
  };
}

export interface BundleExtensionStats {
  files: number;
  rawBytes: number;
  gzipBytes: number;
}

export interface BundleProbe {
  files: number;
  rawBytes: number;
  gzipBytes: number;
  byExtension: Record<string, BundleExtensionStats>;
  /** Entry files referenced by index.html plus their static ESM imports. */
  initialFiles: string[];
  /** Dynamically imported/lazy chunks (e.g. OfficeScene, Map Editor). */
  lazyFiles: string[];
  initialByExtension: Record<string, BundleExtensionStats>;
  sourceMaps: string[];
  fileList: Array<{ path: string; bytes: number; gzipBytes: number }>;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

function accumulateExt(
  target: Record<string, BundleExtensionStats>,
  file: { path: string; bytes: number; gzipBytes: number }
): void {
  const ext = path.extname(file.path) || "(none)";
  let bucket = target[ext];
  if (!bucket) {
    bucket = { files: 0, rawBytes: 0, gzipBytes: 0 };
    target[ext] = bucket;
  }
  bucket.files += 1;
  bucket.rawBytes += file.bytes;
  bucket.gzipBytes += file.gzipBytes;
}

/**
 * Start from files referenced by index.html and follow only static ESM
 * imports (`from "./x.js"`, `import "./x.js"`). Dynamic `import("./x.js")`
 * chunks (lazy Phaser runtime, Map Editor shell) stay outside the initial set.
 */
function classifyInitialFiles(
  distDir: string,
  files: Array<{ path: string; bytes: number; gzipBytes: number }>
): Set<string> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const initial = new Set<string>();
  const queue: string[] = [];
  const indexPath = path.join(distDir, "index.html");
  if (byPath.has("index.html") && existsSync(indexPath)) {
    initial.add("index.html");
    const html = readFileSync(indexPath, "utf8");
    for (const match of html.matchAll(/(?:src|href)=["']([^"'?#]+)["']/g)) {
      const ref = match[1]?.replace(/^\/+/, "");
      if (ref && byPath.has(ref) && !initial.has(ref)) {
        initial.add(ref);
        queue.push(ref);
      }
    }
  }
  const staticImport = /(?:\bfrom\s*|\bimport\s*)(?!\()["']([^"']+)["']/g;
  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (!rel.endsWith(".js")) continue;
    const data = readFileSync(path.join(distDir, rel), "utf8");
    for (const match of data.matchAll(staticImport)) {
      const ref = match[1]?.replace(/^\.\//, "");
      if (!ref || ref.startsWith("/") || ref.startsWith("http")) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref));
      if (byPath.has(resolved) && !initial.has(resolved)) {
        initial.add(resolved);
        queue.push(resolved);
      }
    }
  }
  return initial;
}

export function probeBundle(distDir = path.join(ROOT, "client/dist")): BundleProbe {
  if (!existsSync(distDir))
    throw new Error(`client bundle missing at ${distDir} (run bun run build)`);
  const files = walkFiles(distDir).map((full) => {
    const data = readFileSync(full);
    const rel = path.relative(distDir, full).split(path.sep).join("/");
    return { path: rel, bytes: data.length, gzipBytes: zlib.gzipSync(data, { level: 9 }).length };
  });
  const byExtension: BundleProbe["byExtension"] = {};
  const initialByExtension: BundleProbe["byExtension"] = {};
  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of files) {
    rawBytes += file.bytes;
    gzipBytes += file.gzipBytes;
    accumulateExt(byExtension, file);
  }
  const initialSet = classifyInitialFiles(distDir, files);
  for (const file of files) {
    if (initialSet.has(file.path)) accumulateExt(initialByExtension, file);
  }
  return {
    files: files.length,
    rawBytes,
    gzipBytes,
    byExtension,
    initialFiles: files.filter((f) => initialSet.has(f.path)).map((f) => f.path),
    lazyFiles: files.filter((f) => !initialSet.has(f.path)).map((f) => f.path),
    initialByExtension,
    sourceMaps: files.filter((f) => f.path.endsWith(".map")).map((f) => f.path),
    fileList: files,
  };
}

export interface DataInventory {
  files: Array<{
    name: string;
    exists: boolean;
    bytes: number;
    sha256: string | null;
    records: number | null;
    admins: number | null;
    schemaHint: string | null;
  }>;
  totalAccounts: number;
  totalBans: number;
  totalClaims: number;
}

function sha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function probeDataInventory(dataDir = path.join(ROOT, "data")): DataInventory {
  const names = ["accounts.json", "bans.json", "claims.json"];
  const files = names.map((name) => {
    const fullness = path.join(dataDir, name);
    if (!existsSync(fullness)) {
      return {
        name,
        exists: false,
        bytes: 0,
        sha256: null,
        records: null,
        admins: null,
        schemaHint: null,
      };
    }
    const data = readFileSync(fullness);
    let records: number | null = null;
    let admins: number | null = null;
    let schemaHint: string | null = null;
    try {
      const parsed: unknown = JSON.parse(data.toString("utf8"));
      if (Array.isArray(parsed)) {
        records = parsed.length;
        if (name === "accounts.json") {
          admins = parsed.filter(
            (row) =>
              !!row &&
              typeof row === "object" &&
              (row as Record<string, unknown>)["isAdmin"] === true
          ).length;
        }
        const first = parsed[0];
        schemaHint =
          first && typeof first === "object"
            ? Object.keys(first as object)
                .sort()
                .join(",")
            : "[]";
      } else {
        schemaHint = typeof parsed;
      }
    } catch {
      schemaHint = "invalid-json";
    }
    return {
      name,
      exists: true,
      bytes: data.length,
      sha256: sha256(data),
      records,
      admins,
      schemaHint,
    };
  });
  return {
    files,
    totalAccounts: files.find((f) => f.name === "accounts.json")?.records ?? 0,
    totalBans: files.find((f) => f.name === "bans.json")?.records ?? 0,
    totalClaims: files.find((f) => f.name === "claims.json")?.records ?? 0,
  };
}

export interface LoginHammerReport {
  requests: number;
  statuses: Record<string, number>;
  latencyMs: { count: number; p50: number; p95: number; max: number };
  resetSessions?: number;
}

export async function probeLoginHammer(
  baseUrl: string,
  requests = 100
): Promise<LoginHammerReport> {
  const latencies: number[] = [];
  const statuses: Record<string, number> = {};
  const results = await Promise.all(
    Array.from({ length: requests }, async () => {
      const t0 = Date.now();
      const res = await postJson(baseUrl, "/login", {
        username: ADMIN_USER,
        password: ADMIN_PASSWORD,
      });
      latencies.push(Date.now() - t0);
      const key = String(res.status);
      statuses[key] = (statuses[key] ?? 0) + 1;
      return res.status;
    })
  );
  return {
    requests,
    statuses,
    latencyMs: summarize(latencies),
    ...(results.some((s) => s === 429)
      ? { resetSessions: results.filter((s) => s === 429).length }
      : {}),
  };
}

export interface Load100Report {
  clients: number;
  signupStatuses: Record<string, number>;
  wsStates: Record<string, number>;
  errorCodes: Record<string, number>;
  welcomed: number;
  metrics: Record<string, number>;
  signupMs: number;
  joinSetupMs: number;
  totalMs: number;
}

export async function probeLoad100(baseUrl: string, clients = 100): Promise<Load100Report> {
  const t0 = Date.now();
  const accounts: Array<{ username: string; password: string; cookie: string | null }> = [];
  const signupStatuses: Record<string, number> = {};
  // Signups hash with Argon2; run in bounded batches so the baseline reflects
  // server throughput rather than an artificial 100-way signup stampede.
  const batchSize = 10;
  for (let base = 0; base < clients; base += batchSize) {
    const batch = Array.from({ length: Math.min(batchSize, clients - base) }, async (_, offset) => {
      const index = base + offset;
      const username = `bl${String(index).padStart(4, "0")}`;
      const password = "Bench-pass-12";
      const res = await postJson(baseUrl, "/signup", {
        invite: INVITE,
        username,
        password,
        displayName: `Bot ${index}`,
      });
      const status = String(res.status);
      signupStatuses[status] = (signupStatuses[status] ?? 0) + 1;
      return { username, password, cookie: cookiePair(res.cookie) };
    });
    accounts.push(...(await Promise.all(batch)));
  }
  const signupMs = Date.now() - t0;
  const joinStart = Date.now();
  const wsStates: Record<string, number> = {};
  const errorCodes: Record<string, number> = {};
  const welcomed: number[] = [];
  const sockets: WebSocket[] = [];
  await Promise.all(
    accounts.map(async ({ cookie }, index) => {
      if (!cookie) {
        wsStates["no-cookie"] = (wsStates["no-cookie"] ?? 0) + 1;
        return;
      }
      await new Promise<void>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${new URL(baseUrl).port}/ws`, {
          headers: { cookie, origin: baseUrl },
        });
        sockets.push(ws);
        const started = Date.now();
        let settled = false;
        const finish = (state: string) => {
          if (settled) return;
          settled = true;
          wsStates[state] = (wsStates[state] ?? 0) + 1;
          resolve();
        };
        ws.on("open", () => {
          ws.send(
            JSON.stringify({
              v: 1,
              t: "join",
              x: 1200 + (index % 40) * 5,
              y: 466 + Math.floor(index / 40) * 5,
              dir: "right",
            })
          );
        });
        ws.on("message", (data) => {
          try {
            const frame = JSON.parse(data.toString()) as { t?: string; code?: string };
            if (frame.t === "welcome") {
              welcomed.push(Date.now() - started);
              finish("welcomed");
            }
            if (frame.t === "error") {
              const code = frame.code ?? "unknown";
              errorCodes[code] = (errorCodes[code] ?? 0) + 1;
              finish(`error:${code}`);
            }
          } catch {
            // ignore unparsable baseline frame
          }
        });
        ws.on("error", () => finish("socket-error"));
        ws.on("close", () => finish("closed"));
        setTimeout(() => finish("timeout(4s)"), 4000);
      });
    })
  );
  const joinSetupMs = Date.now() - joinStart;
  await new Promise((resolve) => setTimeout(resolve, 600));
  const metricsRes = await fetch(`${baseUrl}/metrics`);
  const metricsText = await metricsRes.text();
  const metrics: Record<string, number> = {};
  for (const line of metricsText.trim().split("\n")) {
    const [key, value] = line.split(" ");
    if (key && value && Number.isFinite(Number(value))) metrics[key] = Number(value);
  }
  for (const ws of sockets) ws.terminate();
  return {
    clients,
    signupStatuses,
    wsStates,
    errorCodes,
    welcomed: welcomed.length,
    metrics,
    signupMs,
    joinSetupMs,
    totalMs: Date.now() - t0,
  };
}

export interface Client100Report {
  schema: "voffice-client100/2";
  avatars: number;
  frames: number;
  frameMs: {
    count: number;
    p50: number;
    p95: number;
    max: number;
  };
  averageFps: number;
  updateMs: {
    count: number;
    p50: number;
    p95: number;
    max: number;
  };
  averageUpdateMs: number;
  heapStartBytes: number | null;
  heapEndBytes: number | null;
  heapSlopeBytesPerMinute: number;
  heapElapsedMs: number;
  heapSampleCount: number;
  steadyState: {
    allocationsBefore: number;
    allocationsAfter: number;
    allocationDelta: number;
    compositorFramesBefore: number;
    compositorFramesAfter: number;
    viewStatesBefore: number;
    viewStatesAfter: number;
    overlayEntriesBefore: number;
    overlayEntriesAfter: number;
  };
  audit: {
    partialAlpha: number;
    distinctColors: number;
    pendingWorld: boolean;
    width: number;
    height: number;
  };
  bootPerf: unknown;
}

export interface Client100Options {
  frames?: number;
  warmupMs?: number;
  heapPollMs?: number;
}

interface AllocationStatsSnapshot {
  frames: number;
  updateMs: number;
  allocations: number;
  views: { entries: number; stateAllocations: number; scratchAllocations: number };
  shadow: { allocations: number };
  overlays: { entries: number; allocations: number };
  remote: { slots: number; allocations: number };
  compositor: { looks: number; frames: number; hits: number; misses: number };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function decimalSummary(values: number[]): {
  count: number;
  p50: number;
  p95: number;
  max: number;
} {
  if (!values.length) return { count: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) =>
    sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
  return {
    count: sorted.length,
    p50: round2(at(50)),
    p95: round2(at(95)),
    max: round2(sorted[sorted.length - 1] ?? 0),
  };
}

/**
 * Run the 100-avatar client perf measurement on an already logged-in page.
 * Exported so both the CLI probe and the Playwright perf spec exercise the exact
 * same script, budgets and allocation counters.
 */
export async function measureClient100OnPage(
  page: Page,
  avatars = 100,
  options: Client100Options = {}
): Promise<Client100Report> {
  const framesRequested = Math.max(30, options.frames ?? 180);
  const warmupMs = Math.max(0, options.warmupMs ?? 1400);
  const heapPollMs = Math.max(100, options.heapPollMs ?? 250);
  const context = page.context();
  const resources: string[] = [];
  const pageErrors: string[] = [];
  const onPageError = (error: Error) => pageErrors.push(String(error));
  const onConsoleError = (msg: { type(): string; text(): string }) => {
    if (msg.type() === "error") pageErrors.push(msg.text());
  };
  page.on("pageerror", onPageError);
  page.on("console", onConsoleError);
  try {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const heapMetric = async (): Promise<number | null> => {
      const metrics = await cdp.send("Performance.getMetrics");
      const entry = metrics.metrics.find((m) => m.name === "JSHeapUsedSize");
      return typeof entry?.value === "number" ? entry.value : null;
    };
    // Wait for the office scene to have its lazy world pass settled and chrome
    // resolved so warmup measures steady-state world work, not boot work.
    await waitFor(
      async () => {
        const ready = await page.evaluate(() => {
          const office = document.getElementById("office");
          const world = (window as unknown as Record<string, unknown>)["__voffice"] as
            { scene?: { performanceSnapshot?: () => { pendingWorld?: boolean } } } | undefined;
          const snap = world?.scene?.performanceSnapshot?.();
          return (
            !!office &&
            !office.classList.contains("is-hidden") &&
            !!world?.scene &&
            snap?.pendingWorld === false &&
            document.documentElement.dataset["chrome"] === "ready"
          );
        });
        return ready;
      },
      20000,
      100
    );
    const count = await page.evaluate((n) => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        state: { meX: number; meY: number };
        scene: {
          addAvatar: (
            id: string,
            name: string,
            hue: string,
            x: number,
            y: number,
            styleKey: string
          ) => void;
          updateAvatarMotion: (
            id: string,
            x: number,
            y: number,
            dir: string,
            run: boolean,
            motion: string
          ) => void;
        };
      };
      const { state, scene } = handle;
      const columns = 10;
      for (let i = 0; i < n; i++) {
        const col = i % columns;
        const row = Math.floor(i / columns);
        const x = Math.max(60, Math.min(3140, state.meX + (col - columns / 2) * 18));
        const y = Math.max(60, Math.min(1740, state.meY + (row - n / columns / 2) * 16));
        const id = `bench-${i}`;
        const hue = `hsl(${(i * 37) % 360},55%,45%)`;
        scene.addAvatar(id, `Bench ${i}`, hue, x, y, "megaman-x");
        scene.updateAvatarMotion(
          id,
          x,
          y,
          i % 2 === 0 ? "right" : "left",
          i % 3 === 0,
          i % 3 === 0 ? "walk" : "stand"
        );
      }
      return n;
    }, avatars);
    if (warmupMs > 0) {
      await page.waitForTimeout(warmupMs);
    }
    await cdp.send("HeapProfiler.enable").catch(() => undefined);
    await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
    const statsBefore = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: { allocationStats(): AllocationStatsSnapshot };
      };
      return handle.scene.allocationStats();
    });
    const heapStart = await heapMetric();
    const heapSamples: Array<{ atMs: number; bytes: number }> = [];
    const t0 = Date.now();
    let sampling = true;
    const sampler = (async () => {
      while (true) {
        const bytes = await heapMetric().catch(() => null);
        if (bytes !== null) heapSamples.push({ atMs: Date.now() - t0, bytes });
        if (!sampling) break;
        await new Promise((resolve) => setTimeout(resolve, heapPollMs));
      }
    })();
    let loopResult: { deltas: number[]; updates: number[]; elapsedMs: number };
    try {
      loopResult = await page.evaluate(async (frameCount) => {
        const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
          scene: { lastUpdateMs(): number };
        };
        const scene = handle.scene;
        // Collect frameCount post-warmup intervals: first 10 intervals prime
        // rAF/update synchronisation and are discarded by the caller.
        const totalFrames = frameCount + 11;
        const deltaCount = totalFrames - 1;
        const deltas = new Float64Array(deltaCount);
        const updates = new Float64Array(deltaCount);
        const started = performance.now();
        let previous = started;
        await new Promise<void>((resolve) => {
          let i = 0;
          const loop = (now: number) => {
            if (i > 0) deltas[i - 1] = now - previous;
            updates[i] = scene.lastUpdateMs();
            previous = now;
            i++;
            if (i >= totalFrames) resolve();
            else requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        });
        const elapsedMs = performance.now() - started;
        return {
          deltas: Array.from(deltas),
          updates: Array.from(updates),
          elapsedMs,
        };
      }, framesRequested);
    } finally {
      sampling = false;
      await sampler.catch(() => undefined);
    }
    const heapElapsedMs = Math.max(1, Date.now() - t0);
    // Retained steady-state heap: reclaim transient arrays allocated by the
    // sampling harness itself, then compare against the GC'd start point.
    await cdp.send("HeapProfiler.collectGarbage").catch(() => undefined);
    const heapEnd = await heapMetric();
    const after = await page.evaluate(() => {
      const handle = (window as unknown as Record<string, unknown>)["__voffice"] as {
        scene: {
          allocationStats(): AllocationStatsSnapshot;
          performanceSnapshot(): { pendingWorld: boolean; renderMs: number };
          auditMap(): {
            width: number;
            height: number;
            partialAlpha: number;
            distinctColors: number;
          };
        };
        perf?: unknown;
      };
      return {
        stats: handle.scene.allocationStats(),
        snap: handle.scene.performanceSnapshot(),
        audit: handle.scene.auditMap(),
        bootPerf: handle.perf ?? null,
      };
    });
    const statsAfter = after.stats;
    const frameValues = loopResult.deltas.slice(10);
    const updateValues = loopResult.updates.slice(10);
    const sorted = [...frameValues].sort((a, b) => a - b);
    const total = sorted.reduce((sum, v) => sum + v, 0);
    const sortedUpdates = [...updateValues].sort((a, b) => a - b);
    const totalUpdates = sortedUpdates.reduce((sum, v) => sum + v, 0);
    const report: Client100Report = {
      schema: "voffice-client100/2",
      avatars: count,
      frames: sorted.length,
      frameMs: summarize(frameValues),
      averageFps:
        sorted.length && total > 0 ? Math.round((1000 / (total / sorted.length)) * 10) / 10 : 0,
      updateMs: decimalSummary(updateValues),
      averageUpdateMs:
        sortedUpdates.length && totalUpdates > 0 ? round2(totalUpdates / sortedUpdates.length) : 0,
      heapStartBytes: heapStart,
      heapEndBytes: heapEnd,
      heapSlopeBytesPerMinute:
        heapStart !== null && heapEnd !== null
          ? Math.round(((heapEnd - heapStart) / heapElapsedMs) * 60_000)
          : 0,
      heapElapsedMs,
      heapSampleCount: heapSamples.length,
      steadyState: {
        allocationsBefore: statsBefore.allocations,
        allocationsAfter: statsAfter.allocations,
        allocationDelta: statsAfter.allocations - statsBefore.allocations,
        compositorFramesBefore: statsBefore.compositor.frames,
        compositorFramesAfter: statsAfter.compositor.frames,
        viewStatesBefore: statsBefore.views.stateAllocations,
        viewStatesAfter: statsAfter.views.stateAllocations,
        overlayEntriesBefore: statsBefore.overlays.entries,
        overlayEntriesAfter: statsAfter.overlays.entries,
      },
      audit: {
        partialAlpha: after.audit.partialAlpha,
        distinctColors: after.audit.distinctColors,
        pendingWorld: after.snap.pendingWorld,
        width: after.audit.width,
        height: after.audit.height,
      },
      bootPerf: after.bootPerf,
    };
    if (pageErrors.length) {
      throw new Error(`client perf page reported errors:\n${pageErrors.slice(0, 5).join("\n")}`);
    }
    void resources;
    return report;
  } finally {
    page.off("pageerror", onPageError);
    page.off("console", onConsoleError);
  }
}

export async function probeClient100(
  baseUrl: string,
  avatars = 100,
  options: Client100Options = {}
): Promise<Client100Report> {
  const launchPath =
    process.env["CHROME_PATH"] ??
    (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined);
  if (!launchPath) {
    throw new Error(
      "no Chromium executable available — set CHROME_PATH or run `npx playwright install chromium`"
    );
  }
  const browser = await chromium.launch({ headless: true, executablePath: launchPath });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${baseUrl}/`, { waitUntil: "networkidle" });
    await page.fill("#loginUser", ADMIN_USER);
    await page.fill("#loginPass", ADMIN_PASSWORD);
    await page.click('#loginForm button[type="submit"]');
    await waitFor(
      async () => {
        const visible = await page.evaluate(() => {
          const office = document.getElementById("office");
          const world = window as unknown as Record<string, unknown>;
          return !!office && !office.classList.contains("is-hidden") && !!world["__voffice"];
        });
        return visible;
      },
      15000,
      100
    );
    return await measureClient100OnPage(page, avatars, options);
  } finally {
    await browser.close();
  }
}
