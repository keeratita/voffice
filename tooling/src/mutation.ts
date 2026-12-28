// Mutation gate: StrykerJS on the framework-free client runtime and
// cargo-mutants on critical pure server domain rules. Both must reach the
// locked >=80% floor. `--client` / `--rust` run one side (default: both).

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const FLOOR = 80;

interface CargoMutantOutcome {
  scenario: "Baseline" | { Mutant: { name: string } };
  summary: string;
}

function run(command: string, args: string[], cwd: string): number | null {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", encoding: "utf8" });
  if (result.error) throw result.error;
  return result.status;
}

function runClient(): boolean {
  console.log(
    "\n▶ client mutation gate (StrykerJS + Vitest, floor 80%; legacy Node tool — Stryker rejects packageManager=bun)"
  );
  const status = run(
    "node",
    [
      path.join(ROOT, "node_modules/@stryker-mutator/core/bin/stryker.js"),
      "run",
      "stryker.config.json",
    ],
    path.join(ROOT, "client")
  );
  if (status !== 0) {
    console.error(`client mutation gate failed (exit ${status})`);
    return false;
  }
  return true;
}

function runRust(): boolean {
  console.log("\n▶ server mutation gate (cargo-mutants, floor 80%)");
  const files = ["server/src/domain/identity.rs", "server/src/domain/rate.rs"];
  const originals = new Map(files.map((rel) => [rel, readFileSync(path.join(ROOT, rel))]));
  const outDir = "art/reports/mutation-rust";
  rmSync(path.join(ROOT, outDir), { recursive: true, force: true });
  const args = [
    "mutants",
    "--manifest-path",
    "server/Cargo.toml",
    "--in-place",
    ...files.flatMap((rel) => ["--file", rel.replace(/^server\//, "")]),
    "--cargo-test-arg",
    "--lib",
    "--cargo-test-arg",
    "domain::",
    "--timeout",
    "10",
    "-o",
    outDir,
  ];
  try {
    run("cargo", args, ROOT);
  } finally {
    // Defensive restore: cargo-mutants normally restores each file; if it was
    // interrupted, never leave a mutation in the working tree.
    for (const [rel, original] of originals) {
      const full = path.join(ROOT, rel);
      if (!existsSync(full) || !readFileSync(full).equals(original)) {
        writeFileSync(full, original);
      }
    }
  }
  const outcomesPath = path.join(ROOT, outDir, "mutants.out/outcomes.json");
  if (!existsSync(outcomesPath)) {
    console.error("cargo-mutants produced no outcomes.json");
    return false;
  }
  const parsed = JSON.parse(readFileSync(outcomesPath, "utf8")) as {
    outcomes?: CargoMutantOutcome[];
  };
  const outcomes = parsed.outcomes ?? [];
  const baseline = outcomes.find((outcome) => outcome.scenario === "Baseline");
  if (!baseline || baseline.summary !== "Success") {
    console.error(`cargo-mutants baseline failed (${baseline?.summary ?? "missing"})`);
    return false;
  }
  let caught = 0;
  let missed = 0;
  let timeout = 0;
  let unviable = 0;
  for (const outcome of outcomes) {
    if (outcome.scenario === "Baseline") continue;
    switch (outcome.summary) {
      case "CaughtMutant":
        caught++;
        break;
      case "MissedMutant":
        missed++;
        break;
      case "Timeout":
        timeout++;
        break;
      case "Unviable":
        unviable++;
        break;
      default:
        missed++;
        break;
    }
  }
  const tested = caught + missed + timeout;
  if (tested === 0) {
    console.error("cargo-mutants tested zero mutants");
    return false;
  }
  const score = ((caught + timeout) / tested) * 100;
  console.log(
    `server mutation score: ${score.toFixed(2)}% (${caught} caught + ${timeout} timeout-detected, ${missed} missed, ${unviable} unviable; floor ${FLOOR}%)`
  );
  if (score < FLOOR) {
    console.error(
      "server mutation floor failed — review art/reports/mutation-rust/mutants.out/missed.txt"
    );
    return false;
  }
  return true;
}

function main(): void {
  const flags = new Set(process.argv.slice(2));
  const runClientSide = flags.size === 0 || flags.has("--client");
  const runRustSide = flags.size === 0 || flags.has("--rust");
  if (!runClientSide && !runRustSide) {
    console.error("usage: bun tooling/src/mutation.ts [--client] [--rust]");
    process.exitCode = 2;
    return;
  }
  let ok = true;
  if (runClientSide) ok = runClient() && ok;
  if (runRustSide) ok = runRust() && ok;
  if (!ok) process.exitCode = 1;
}

main();
