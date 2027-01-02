#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import path from "node:path";
import { appVersion } from "../src/version.ts";

/**
 * Angular CLI wrapper for client build/serve commands. Injects the computed
 * app version (`0.6.1-<commit>`) as the `__VOFFICE_VERSION__` define so the
 * shipped bundle embeds the exact revision it was built from.
 */
const ROOT = path.resolve(import.meta.dirname, "../..");
const CLIENT = path.join(ROOT, "client");
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("usage: client-ng.ts <ng-command> [...args]");
  process.exit(2);
}
// JSON-quote the version so the substituted define is a JS string literal.
const defineArg = `__VOFFICE_VERSION__=${JSON.stringify(appVersion(ROOT))}`;
const result = spawnSync("bun", ["--bun", "ng", ...args, "--define", defineArg], {
  cwd: CLIENT,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
