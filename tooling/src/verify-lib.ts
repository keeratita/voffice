import { type SpawnSyncReturns, spawnSync } from "node:child_process";

export interface Stage {
  id: string;
  label: string;
  commands: string[][];
  fullOnly?: boolean;
}

export interface StageResult {
  id: string;
  label: string;
  ok: boolean;
  durationMs: number;
  failedCommand?: string[];
  exitCode?: number | null;
}

export interface VerifyOptions {
  full?: boolean;
  only?: string[];
  log?: (line: string) => void;
  run?: (cmd: string, args: string[]) => SpawnSyncReturns<string>;
}

export const FAST_STAGES: Stage[] = [
  {
    id: "typecheck",
    label: "type-check client + tooling",
    commands: [["bun", "run", "typecheck"]],
  },
  {
    id: "contract",
    label: "generated contract drift (wire types/validators/fixtures)",
    commands: [["bun", "run", "contract:check"]],
  },
  {
    id: "lint",
    label: "lint + format + clippy",
    commands: [["bun", "run", "lint"]],
  },
  {
    id: "client",
    label: "client tests (Bun + Angular/Vitest)",
    commands: [["bun", "run", "test:client"]],
  },
  {
    id: "tooling",
    label: "tooling + ops tests (Bun)",
    commands: [["bun", "run", "test:tooling"]],
  },
  { id: "rust", label: "server tests (Cargo)", commands: [["bun", "run", "test:rust"]] },
  {
    id: "pipeline",
    label: "pipeline drift + derived-artifact checks",
    commands: [["bun", "run", "verify:pipeline"]],
  },
];

export const FULL_STAGES: Stage[] = [
  {
    id: "build",
    label: "production client build",
    commands: [["bun", "run", "build"]],
    fullOnly: true,
  },
  {
    id: "bundle-budget",
    label: "production bundle + baked asset budgets",
    commands: [["bun", "run", "test:bundle"]],
    fullOnly: true,
  },
  {
    id: "server-build",
    label: "Rust server build with embedded client",
    commands: [["cargo", "build", "--manifest-path", "server/Cargo.toml"]],
    fullOnly: true,
  },
  {
    id: "perf100",
    label: "100-avatar client perf gate",
    commands: [["bun", "run", "perf:100"]],
    fullOnly: true,
  },
  {
    id: "e2e",
    label: "Playwright E2E smoke (auto-started server fixture)",
    commands: [["bun", "run", "e2e"]],
    fullOnly: true,
  },
];

export function selectStages(options: VerifyOptions = {}): Stage[] {
  const all = [...FAST_STAGES, ...FULL_STAGES];
  if (!options.only?.length) {
    return options.full ? all : [...FAST_STAGES];
  }
  // Explicit --stage selection resolves against every stage (including
  // full-only ones); unknown ids are surfaced separately by unknownStages so
  // callers can fail instead of silently skipping a mistyped gate.
  const wanted = new Set(options.only);
  return all.filter((stage) => wanted.has(stage.id));
}

/** Requested stage ids that match no known fast/full stage, in input order. */
export function unknownStages(only: readonly string[]): string[] {
  const known = new Set([...FAST_STAGES, ...FULL_STAGES].map((stage) => stage.id));
  return only.filter((id) => !known.has(id));
}

export function runStages(stages: Stage[], options: VerifyOptions = {}): StageResult[] {
  const log = options.log ?? ((line: string) => console.log(line));
  const run =
    options.run ??
    ((cmd: string, args: string[]) => spawnSync(cmd, args, { stdio: "inherit", encoding: "utf8" }));
  const results: StageResult[] = [];
  for (const stage of stages) {
    const start = Date.now();
    log(`\n▶ ${stage.label} [${stage.id}]`);
    let ok = true;
    let failedCommand: string[] | undefined;
    let exitCode: number | null = 0;
    for (const command of stage.commands) {
      const [cmd, ...args] = command;
      if (!cmd) continue;
      const result = run(cmd, args);
      if (result.status !== 0) {
        ok = false;
        failedCommand = command;
        exitCode = result.status;
        break;
      }
    }
    const durationMs = Date.now() - start;
    log(`${ok ? "✔" : "✘"} ${stage.id} (${durationMs} ms)`);
    results.push({ id: stage.id, label: stage.label, ok, durationMs, failedCommand, exitCode });
    if (!ok) break;
  }
  return results;
}
