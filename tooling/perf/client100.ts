// 100-avatar browser perf harness + locked budget gate.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CLIENT100_BUDGETS } from "./budgets.ts";
import { probeClient100 } from "./probes.ts";
import { ROOT, startServer } from "./shared.ts";

const { values } = parseArgs({
  options: {
    avatars: { type: "string", default: String(CLIENT100_BUDGETS.avatars) },
    frames: { type: "string", default: String(CLIENT100_BUDGETS.minFrames) },
    "warmup-ms": { type: "string", default: "1400" },
    "min-fps": { type: "string", default: String(CLIENT100_BUDGETS.minAverageFps) },
    "max-update-p95": { type: "string", default: String(CLIENT100_BUDGETS.maxUpdateP95Ms) },
    "max-heap-slope": {
      type: "string",
      default: String(CLIENT100_BUDGETS.maxHeapSlopeBytesPerMinute),
    },
    "max-allocations": { type: "string", default: String(CLIENT100_BUDGETS.maxSteadyAllocations) },
    report: { type: "string", default: "art/reports/client100.json" },
    "no-assert": { type: "boolean", default: false },
  },
});
const avatars = Number.parseInt(values.avatars ?? "100", 10);
const frames = Number.parseInt(values.frames ?? "180", 10);
const warmupMs = Number.parseInt(values["warmup-ms"] ?? "1400", 10);
if (!Number.isFinite(avatars) || avatars < 1) {
  console.error("--avatars must be positive");
  process.exit(2);
}
if (!Number.isFinite(frames) || frames < 30) {
  console.error("--frames must be >= 30");
  process.exit(2);
}

async function main(): Promise<void> {
  const server = await startServer({ log: (line) => console.log(line) });
  try {
    const report = {
      generatedAt: new Date().toISOString(),
      ...(await probeClient100(server.baseUrl, avatars, { frames, warmupMs })),
    };
    const reportPath = path.resolve(ROOT, values.report ?? "art/reports/client100.json");
    mkdirSync(path.dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify(report, null, 2));
    console.log(`wrote ${path.relative(ROOT, reportPath)}`);
    if (values["no-assert"]) return;

    const minFps = Number.parseFloat(values["min-fps"] ?? String(CLIENT100_BUDGETS.minAverageFps));
    const maxUpdateP95 = Number.parseFloat(
      values["max-update-p95"] ?? String(CLIENT100_BUDGETS.maxUpdateP95Ms)
    );
    const maxHeapSlope = Number.parseFloat(
      values["max-heap-slope"] ?? String(CLIENT100_BUDGETS.maxHeapSlopeBytesPerMinute)
    );
    const maxAllocations = Number.parseFloat(
      values["max-allocations"] ?? String(CLIENT100_BUDGETS.maxSteadyAllocations)
    );
    const failures: string[] = [];
    if (report.frames < CLIENT100_BUDGETS.minFrames) {
      failures.push(`frames ${report.frames} < ${CLIENT100_BUDGETS.minFrames}`);
    }
    if (report.averageFps < minFps) {
      failures.push(`averageFps ${report.averageFps} < ${minFps}`);
    }
    if (report.updateMs.p95 > maxUpdateP95) {
      failures.push(`updateMs.p95 ${report.updateMs.p95} > ${maxUpdateP95}`);
    }
    if (report.heapSlopeBytesPerMinute > maxHeapSlope) {
      failures.push(`heapSlopeBytesPerMinute ${report.heapSlopeBytesPerMinute} > ${maxHeapSlope}`);
    }
    if (report.steadyState.allocationDelta > maxAllocations) {
      failures.push(
        `steadyState.allocationDelta ${report.steadyState.allocationDelta} > ${maxAllocations}`
      );
    }
    if (report.steadyState.compositorFramesAfter !== report.steadyState.compositorFramesBefore) {
      failures.push(
        `compositorFrames grew ${report.steadyState.compositorFramesBefore} -> ${report.steadyState.compositorFramesAfter}`
      );
    }
    if (report.audit.partialAlpha !== 0) {
      failures.push(`audit.partialAlpha ${report.audit.partialAlpha} !== 0`);
    }
    if (report.audit.distinctColors > 256) {
      failures.push(`audit.distinctColors ${report.audit.distinctColors} > 256`);
    }
    if (report.audit.pendingWorld) {
      failures.push("lazy world tiles still pending after warmup");
    }
    if (failures.length) {
      console.error(`client100 failed:\n  - ${failures.join("\n  - ")}`);
      process.exitCode = 1;
    } else {
      console.log(
        `client100 PASS: ${report.avatars} avatars, ${report.averageFps} fps, ` +
          `update p95 ${report.updateMs.p95} ms, heap slope ${report.heapSlopeBytesPerMinute} B/min, ` +
          `alloc delta ${report.steadyState.allocationDelta}`
      );
    }
  } finally {
    await server.stop();
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
