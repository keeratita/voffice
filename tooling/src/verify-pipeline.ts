import { spawnSync } from "node:child_process";

interface Check {
  label: string;
  cmd: string[];
}

const CHECKS: Check[] = [
  {
    label: "generated layout rules drift",
    cmd: ["bun", "tooling/src/generate-rules.ts", "--check"],
  },
  {
    label: "character masters drift",
    cmd: ["bun", "scripts/author_character_masters.mjs", "--check"],
  },
  {
    label: "world decor authoring drift",
    cmd: ["bun", "scripts/author_world_decor.mjs", "--check"],
  },
  { label: "world masters drift", cmd: ["bun", "scripts/world_masters.mjs", "--check"] },
  { label: "derived layout drift", cmd: ["bun", "scripts/derive_layout.mjs", "--check"] },
  {
    label: "independent Rust geometry audit",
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
  { label: "baked art drift + pixel gates", cmd: ["bun", "scripts/bake_art.mjs", "--check"] },
  {
    label: "metrics snapshot + doc drift",
    cmd: ["bun", "scripts/metrics_snapshot.mjs", "--check"],
  },
  { label: "preview digest baseline", cmd: ["bun", "scripts/preview_digests.mjs", "--check"] },
];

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
 * CLI entry. `--inject-failing-stage` is a deterministic aggregation test hook:
 * it inserts a failing stage after the first check so the runner must fail fast
 * and exit non-zero without running later stages.
 */
export function cliChecks(argv: string[] = process.argv.slice(2)): Check[] {
  if (!argv.includes("--inject-failing-stage")) return CHECKS;
  return [
    CHECKS[0]!,
    {
      label: "injected failing stage",
      cmd: [process.execPath, "-e", "process.exit(7)"],
    },
    ...CHECKS.slice(1),
  ];
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ok = runPipelineChecks(cliChecks());
  process.exit(ok ? 0 : 1);
}
