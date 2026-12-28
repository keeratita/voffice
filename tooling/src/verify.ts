import { parseArgs } from "node:util";
import { FAST_STAGES, FULL_STAGES, runStages, selectStages, unknownStages } from "./verify-lib.ts";

const { values } = parseArgs({
  options: {
    fast: { type: "boolean", default: false },
    full: { type: "boolean", default: false },
    list: { type: "boolean", default: false },
    stage: { type: "string", multiple: true },
  },
  allowPositionals: false,
});

if (values.list) {
  for (const stage of [...FAST_STAGES, ...FULL_STAGES]) {
    console.log(`${stage.fullOnly ? "full" : "fast"}\t${stage.id}\t${stage.label}`);
  }
  process.exit(0);
}

const full = values.full && !values.fast;
const only = (values.stage ?? []).filter(Boolean);
if ((values.fast || values.full) && only.length) {
  console.error("--stage cannot be combined with --fast/--full");
  process.exit(2);
}
const unknown = unknownStages(only);
if (unknown.length) {
  console.error(`unknown stage${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}`);
  process.exit(2);
}
const stages = selectStages({ full, only });
if (!stages.length) {
  console.error(`no matching stages: ${only.join(", ")}`);
  process.exit(2);
}
const results = runStages(stages);
const failed = results.find((result) => !result.ok);
const total = results.reduce((sum, result) => sum + result.durationMs, 0);
console.log(
  `\n${results.length} stage(s) in ${(total / 1000).toFixed(1)} s — ${failed ? `FAILED at ${failed.id}` : "all green"}`
);
process.exit(failed ? (failed.exitCode ?? 1) : 0);
