import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

export interface RunResult extends SpawnSyncReturns<string> {}
export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeout?: number;
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): RunResult {
  return spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    env: {
      ...process.env,
      // Keep tests hermetic: no inherited VOFFICE_* lease and no systemctl PATH surprises.
      ...opts.env,
    },
    encoding: "utf8",
    timeout: opts.timeout ?? 30_000,
  });
}

export function writeExecutable(file: string, content: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

export function tempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function treeSnapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isDirectory()) {
        out[`dir:${rel}`] = (statSync(full).mode & 0o777).toString(8);
        walk(full);
      } else if (entry.isSymbolicLink()) {
        out[`link:${rel}`] = "symlink";
      } else {
        const stat = statSync(full);
        const sha = crypto.createHash("sha256").update(readFileSync(full)).digest("hex");
        out[`file:${rel}`] = `${(stat.mode & 0o777).toString(8)}:${sha}`;
      }
    }
  };
  walk(dir);
  return out;
}
