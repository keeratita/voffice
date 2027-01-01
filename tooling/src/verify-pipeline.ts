import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

interface Check {
  label: string;
  cmd: string[];
  coveredByTooling?: boolean;
}

const ROOT = path.resolve(import.meta.dirname, "../..");
const AUDIT_MAP_INPUTS = [
  "server/Cargo.toml",
  "server/Cargo.lock",
  "server/tools/Cargo.toml",
  "server/tools/src/bin/audit-map.rs",
  "server/src/infra/map.rs",
  "server/src/domain/collision.rs",
  "server/src/domain/generated_layout_rules.rs",
  "server/src/messages.rs",
];

function resolvePrebuiltAuditMap(): string | null {
  const candidates = [
    path.join(ROOT, "server/target/release-tools/audit-map"),
    path.join(ROOT, "server/target/release/audit-map"),
  ].filter((bin) => existsSync(bin));
  if (!candidates.length) return null;

  let newestInputMs = 0;
  for (const rel of AUDIT_MAP_INPUTS) {
    const full = path.join(ROOT, rel);
    if (existsSync(full)) newestInputMs = Math.max(newestInputMs, statSync(full).mtimeMs);
  }
  const fresh = candidates
    .map((bin) => ({ bin, mtimeMs: statSync(bin).mtimeMs }))
    .filter((entry) => entry.mtimeMs >= newestInputMs)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  return fresh[0]?.bin ?? null;
}

function auditMapCommand(): string[] {
  const prebuilt = resolvePrebuiltAuditMap();
  if (prebuilt) {
    return [prebuilt, "maps/office.json", "--golden", "maps/geometry-golden.json"];
  }
  return [
    "cargo",
    "run",
    "-q",
    "--offline",
    "--profile",
    "release-tools",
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
  ];
}

function buildChecks(): Check[] {
  return [
    {
      label: "generated layout rules drift",
      cmd: ["bun", "tooling/src/generate-rules.ts", "--check"],
    },
    {
      label: "character masters drift",
      cmd: ["bun", "scripts/author_character_masters.mjs", "--check"],
      coveredByTooling: true,
    },
    {
      label: "world decor authoring drift",
      cmd: ["bun", "scripts/author_world_decor.mjs", "--check"],
    },
    { label: "world masters drift", cmd: ["bun", "scripts/world_masters.mjs", "--check"] },
    { label: "derived layout drift", cmd: ["bun", "scripts/derive_layout.mjs", "--check"] },
    {
      label: "independent Rust geometry audit",
      cmd: auditMapCommand(),
    },
    {
      label: "baked art drift + pixel gates",
      cmd: ["bun", "scripts/bake_art.mjs", "--check"],
      coveredByTooling: true,
    },
    {
      label: "metrics snapshot + doc drift",
      cmd: ["bun", "scripts/metrics_snapshot.mjs", "--check"],
    },
    { label: "preview digest baseline", cmd: ["bun", "scripts/preview_digests.mjs", "--check"] },
  ];
}

const CHECKS: Check[] = buildChecks();

export function runPipelineChecks(checks: Check[] = CHECKS): boolean {
  for (const check of checks) {
    const start = Date.now();
    process.stdout.write(`→ ${check.label}… `);
    const result = spawnSync(check.cmd[0] ?? "node", check.cmd.slice(1), {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    if (result.status !== 0) {
      console.log("FAIL");
      if (result.stdout?.trim()) console.log(result.stdout.trim());
      if (result.stderr?.trim()) console.error(result.stderr.trim());
      return false;
    }
    console.log(`ok (${Date.now() - start} ms)`);
  }
  return true;
}

/**
 * CLI entry. `--inject-failing-stage` inserts a failing stage after the first
 * check so tests verify fail-fast exit behavior. `--skip-covered-by-tooling`
 * omits checks already executed verbatim by `bun run test:tooling` in the same
 * CI job; local runs keep every stage enabled by default.
 */
export function cliChecks(argv: string[] = process.argv.slice(2)): Check[] {
  const skipCovered = argv.includes("--skip-covered-by-tooling");
  const checks = buildChecks().filter((check) => !(skipCovered && check.coveredByTooling));
  if (!argv.includes("--inject-failing-stage")) return checks;
  return [
    checks[0]!,
    {
      label: "injected failing stage",
      cmd: [process.execPath, "-e", "process.exit(7)"],
    },
    ...checks.slice(1),
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ok = runPipelineChecks(cliChecks());
  process.exit(ok ? 0 : 1);
}
