import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  probeBundle,
  probeClient100,
  probeDataInventory,
  probeLoad100,
  probeLoginHammer,
  probePipeline,
} from "../perf/probes.ts";
import { ROOT, startServer } from "../perf/shared.ts";

const { values } = parseArgs({
  options: {
    count: { type: "string", default: "100" },
    skipClient: { type: "boolean", default: false },
    skipLoad: { type: "boolean", default: false },
  },
});

const count = Number.parseInt(values.count ?? "100", 10);
if (!Number.isFinite(count) || count <= 0) {
  console.error("--count must be a positive integer");
  process.exit(2);
}

const REPORT_DIR = path.join(ROOT, "art/reports");
mkdirSync(REPORT_DIR, { recursive: true });

function writeReport(name: string, data: unknown): void {
  const file = path.join(REPORT_DIR, name);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`wrote ${path.relative(ROOT, file)}`);
}

const started = Date.now();
console.log("baseline: pipeline probe (spawns fresh processes)");
const pipeline = probePipeline();
writeReport("baseline-pipeline.json", { generatedAt: new Date().toISOString(), ...pipeline });

console.log("baseline: bundle probe");
const bundle = probeBundle();
writeReport("baseline-bundle.json", { generatedAt: new Date().toISOString(), ...bundle });

console.log("baseline: local data inventory");
const dataInventory = probeDataInventory();
writeReport("baseline-data-inventory.json", {
  generatedAt: new Date().toISOString(),
  ...dataInventory,
});

console.log("baseline: server harness probes");
const server = await startServer({ log: console.log });
try {
  const loginHammer = await probeLoginHammer(server.baseUrl, count);
  writeReport("baseline-login-hammer.json", {
    generatedAt: new Date().toISOString(),
    count,
    ...loginHammer,
  });
  if (!values.skipLoad) {
    const load100 = await probeLoad100(server.baseUrl, count);
    writeReport("baseline-load100.json", {
      generatedAt: new Date().toISOString(),
      ...load100,
    });
  }
  if (!values.skipClient) {
    const client100 = await probeClient100(server.baseUrl, count);
    writeReport("baseline-client100.json", {
      generatedAt: new Date().toISOString(),
      ...client100,
    });
  }
} finally {
  await server.stop();
}

console.log(`baseline complete in ${((Date.now() - started) / 1000).toFixed(1)} s`);
