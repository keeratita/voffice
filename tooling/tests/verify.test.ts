import type { SpawnSyncReturns } from "node:child_process";
import { describe, expect, test } from "bun:test";
import {
  FAST_STAGES,
  FULL_STAGES,
  runStages,
  selectStages,
  unknownStages,
} from "../src/verify-lib.ts";

function ok(): SpawnSyncReturns<string> {
  return { status: 0 } as SpawnSyncReturns<string>;
}

describe("verify runner", () => {
  test("fast selection excludes full-only stages", () => {
    const ids = selectStages({ full: false }).map((stage) => stage.id);
    expect(ids).toContain("typecheck");
    expect(ids).toContain("pipeline");
    expect(ids).not.toContain("build");
  });

  test("full selection includes every fast and full-only stage in order", () => {
    const stages = selectStages({ full: true });
    const ids = stages.map((stage) => stage.id);
    expect(stages.length).toBe(FAST_STAGES.length + FULL_STAGES.length);
    expect(ids.at(-1)).toBe("e2e");
    expect(ids).toContain("server-build");
  });

  test("--stage filters to only the requested stages, including full-only stages", () => {
    expect(selectStages({ only: ["lint"] }).map((stage) => stage.id)).toEqual(["lint"]);
    expect(selectStages({ only: ["e2e"] }).map((stage) => stage.id)).toEqual(["e2e"]);
    expect(selectStages({ only: ["lint", "e2e"] }).map((stage) => stage.id)).toEqual([
      "lint",
      "e2e",
    ]);
    // Unknown ids are surfaced separately so the CLI can fail loudly.
    expect(selectStages({ only: ["missing"] })).toEqual([]);
    expect(unknownStages(["lint", "contarct", "e2e"])).toEqual(["contarct"]);
    expect(unknownStages(["lint", "e2e"])).toEqual([]);
  });

  test("failure propagates and stops subsequent stages", () => {
    const calls: string[][] = [];
    const results = runStages(selectStages({}), {
      log: () => {},
      run: (_cmd, args) => {
        calls.push(args);
        if (args.join(" ").includes("lint")) return { status: 7 } as SpawnSyncReturns<string>;
        return ok();
      },
    });
    expect(results.at(-1)?.id).toBe("lint");
    expect(results.at(-1)?.ok).toBe(false);
    expect(results.at(-1)?.exitCode).toBe(7);
    expect(results.every((r) => r.id !== "client")).toBe(true);
  });

  test("all passing stages report ok with duration", () => {
    const results = runStages(selectStages({ only: ["typecheck"] }), {
      log: () => {},
      run: () => ok(),
    });
    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(true);
    expect(results[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });
});
