import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import type { Page } from "@playwright/test";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const ADMIN_USER = "baseline-admin";
export const ADMIN_PASS = "Voffice-pass-1";
export const INVITE = "baseline-invite";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("no port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForReady(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/readyz`);
      if (res.ok) return;
    } catch {
      // waiting for listen
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not become ready");
}

export interface TestServer {
  baseUrl: string;
  dataDir: string;
  stop: () => Promise<void>;
}

export async function startTestServer(extraEnv: Record<string, string> = {}): Promise<TestServer> {
  const binary = path.join(ROOT, "server/target/debug/voffice-server");
  if (!existsSync(binary)) {
    throw new Error("server binary missing — run cargo build --manifest-path server/Cargo.toml");
  }
  const port = await freePort();
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "voffice-e2e-"));
  const child: ChildProcess = spawn(binary, [], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      VOFFICE_ORIGIN: `http://127.0.0.1:${port}`,
      DATA_DIR: dataDir,
      VOFFICE_INVITE: INVITE,
      SESSION_SECRET: "e2e-pepper",
      VOFFICE_ADMIN_USER: ADMIN_USER,
      VOFFICE_ADMIN_PASSWORD: ADMIN_PASS,
      RUST_LOG: "warn",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs: string[] = [];
  child.stdout?.on("data", (b: Buffer) => logs.push(b.toString()));
  child.stderr?.on("data", (b: Buffer) => logs.push(b.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForReady(baseUrl);
  } catch (err) {
    child.kill("SIGKILL");
    rmSync(dataDir, { recursive: true, force: true });
    throw new Error(`${String(err)}\n${logs.join("")}`);
  }
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  return {
    baseUrl,
    dataDir,
    stop: async () => {
      if (!exited) {
        child.kill("SIGTERM");
        const deadline = Date.now() + 4000;
        while (!exited && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 50));
        }
        if (!exited) child.kill("SIGKILL");
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function signupViaApi(
  baseUrl: string,
  username: string,
  password = "pw-123456",
  displayName = "Test User"
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}/signup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ invite: INVITE, username, password, displayName }),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep text
  }
  return { status: res.status, body };
}

export async function readMetrics(baseUrl: string): Promise<Record<string, number>> {
  const res = await fetch(`${baseUrl}/metrics`);
  const text = await res.text();
  const out: Record<string, number> = {};
  for (const line of text.trim().split("\n")) {
    const [k, v] = line.split(" ");
    if (k && v) out[k] = Number(v);
  }
  return out;
}

export interface HeldRoute {
  /** Resolves when the route pattern is first requested. */
  seen: Promise<void>;
  /** Continue all held requests (safe to call more than once). */
  release: () => void;
  /** Number of matching requests intercepted so far. */
  count: () => number;
}

/** Hold a page route until released; lets tests prove request ordering/phases. */
export async function holdRoute(page: Page, pattern: string): Promise<HeldRoute> {
  let count = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markSeen!: () => void;
  const seen = new Promise<void>((resolve) => {
    markSeen = resolve;
  });
  await page.route(pattern, async (route) => {
    count += 1;
    if (count === 1) markSeen();
    await gate;
    await route.continue();
  });
  return { seen, release, count: () => count };
}

export async function waitForVoffice(page: Page): Promise<void> {
  await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>)["__voffice"], {
    timeout: 15000,
  });
}

export async function loginViaUi(
  page: Page,
  baseUrl: string,
  username: string,
  password: string
): Promise<void> {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await waitForVoffice(page);
  // the lobby is shown before the Phaser world mounts; submit when ready
  await page.waitForSelector("#loginUser");
  await page.fill("#loginUser", username);
  await page.fill("#loginPass", password);
  await page.click('#loginForm button[type="submit"]');
  await page.waitForFunction(() => {
    const office = document.getElementById("office");
    return !!office && !office.classList.contains("is-hidden");
  });
}
