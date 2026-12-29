import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const ADMIN_USER = "baseline-admin";
export const ADMIN_PASSWORD = "Voffice-pass-1";
export const INVITE = "baseline-invite";
export const LINK = "baseline-link";

export function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(0, Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[rank] ?? 0);
}

export function summarize(values: number[]): {
  count: number;
  p50: number;
  p95: number;
  max: number;
} {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.max(0, ...values.map((v) => Math.round(v))),
  };
}

export interface RawMetrics {
  [key: string]: number;
}

export async function fetchMetrics(baseUrl: string): Promise<RawMetrics> {
  const text = await (await fetch(`${baseUrl}/metrics`)).text();
  const out: RawMetrics = {};
  for (const line of text.trim().split("\n")) {
    const [key, value] = line.split(" ");
    if (key && value !== undefined && Number.isFinite(Number(value))) out[key] = Number(value);
  }
  return out;
}

/** Non-negative deltas for keys present in `after`/`before`. */
export function metricWindow(before: RawMetrics, after: RawMetrics): RawMetrics {
  const out: RawMetrics = {};
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) out[key] = Math.max(0, (after[key] ?? 0) - (before[key] ?? 0));
  return out;
}

export interface TickPercentile {
  upperBoundUs: number | null;
  bucket: string;
}

export function tickPercentile(metrics: RawMetrics, percentile: 95 | 99): TickPercentile {
  const labels = [
    "tick_us_le_500",
    "tick_us_le_1000",
    "tick_us_le_2000",
    "tick_us_le_5000",
    "tick_us_le_10000",
    "tick_us_le_inf",
  ];
  const bounds = [500, 1000, 2000, 5000, 10000, null];
  const total = metrics["tick_us_count"] ?? 0;
  if (!total) return { upperBoundUs: null, bucket: "none" };
  const threshold = Math.ceil((percentile / 100) * total);
  for (let i = 0; i < labels.length; i++) {
    if ((metrics[labels[i]!] ?? 0) >= threshold) {
      return { upperBoundUs: bounds[i] ?? null, bucket: labels[i]! };
    }
  }
  return { upperBoundUs: null, bucket: labels[labels.length - 1]! };
}

export function ensureServerBinary(
  log: (message: string) => void = console.log,
  profile: "debug" | "release" = "debug"
): string {
  const binary = path.join(ROOT, `server/target/${profile}/voffice-server`);
  if (!existsSync(binary)) {
    log(`building ${profile} server binary for harness…`);
    const args = ["build", "--manifest-path", "server/Cargo.toml"];
    if (profile === "release") args.push("--release");
    const result = spawnSync("cargo", args, {
      cwd: ROOT,
      stdio: "inherit",
    });
    if (result.status !== 0) throw new Error("cargo build failed");
  }
  return binary;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("cannot allocate a loopback port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

export interface RunningServer {
  port: number;
  baseUrl: string;
  dataDir: string;
  pid: number;
  stop: () => Promise<void>;
}

export interface StartServerOptions {
  env?: Record<string, string>;
  log?: (line: string) => void;
  profile?: "debug" | "release";
}

export async function startServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const binary = ensureServerBinary(options.log, options.profile ?? "debug");
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "voffice-baseline-"));
  const output: string[] = [];
  const child = spawn(binary, [], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      VOFFICE_ORIGIN: `http://127.0.0.1:${port}`,
      DATA_DIR: dataDir,
      VOFFICE_LINK: LINK,
      VOFFICE_INVITE: INVITE,
      SESSION_SECRET: "baseline-pepper",
      VOFFICE_ADMIN_USER: ADMIN_USER,
      VOFFICE_ADMIN_PASSWORD: ADMIN_PASSWORD,
      RUST_LOG: "warn",
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  try {
    await waitFor(
      async () => {
        if (exited) throw new Error(`server exited early:\n${output.join("")}`);
        const res = await fetch(`${baseUrl}/readyz`).catch(() => null);
        return !!res?.ok;
      },
      15_000,
      100
    );
  } catch (err) {
    child.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
  let stopped = false;
  return {
    port,
    baseUrl,
    dataDir,
    pid: child.pid ?? 0,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      if (!exited) {
        child.kill("SIGTERM");
        await waitFor(async () => exited, 5000, 50).catch(() => {
          child.kill("SIGKILL");
        });
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function waitFor(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  intervalMs: number
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out after ${timeoutMs} ms`);
}

export async function postJson(
  baseUrl: string,
  route: string,
  body: unknown
): Promise<{ status: number; body: unknown; cookie?: string }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // non-JSON error bodies are kept as text for diagnostics
  }
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, body: parsed, ...(setCookie ? { cookie: setCookie } : {}) };
}

export function cookiePair(setCookie: string | undefined): string | null {
  if (!setCookie) return null;
  const first = setCookie.split(";")[0]?.trim();
  return first && first.includes("=") ? first : null;
}

export function ensureInnerPid(child: ChildProcess | undefined): void {
  if (!child || child.killed || !child.pid) return;
  try {
    process.kill(child.pid, "SIGTERM");
  } catch {
    // already gone
  }
}
