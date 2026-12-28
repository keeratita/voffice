import { expect, test } from "@playwright/test";
import { CLIENT100_BUDGETS } from "../tooling/perf/budgets.ts";
import { measureClient100OnPage } from "../tooling/perf/probes.ts";
import { ADMIN_PASS, ADMIN_USER, loginViaUi, startTestServer, type TestServer } from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

test("100-avatar scene meets locked 60 fps/update p95/allocation/heap budgets while keeping hard pixels", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  try {
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    const report = await measureClient100OnPage(page, CLIENT100_BUDGETS.avatars, {
      frames: CLIENT100_BUDGETS.minFrames,
      warmupMs: 1400,
    });
    expect(report.schema).toBe("voffice-client100/2");
    expect(report.avatars).toBe(CLIENT100_BUDGETS.avatars);
    expect(report.frames).toBeGreaterThanOrEqual(CLIENT100_BUDGETS.minFrames);
    expect(report.averageFps).toBeGreaterThanOrEqual(CLIENT100_BUDGETS.minAverageFps);
    expect(report.updateMs.p95).toBeLessThanOrEqual(CLIENT100_BUDGETS.maxUpdateP95Ms);
    expect(report.steadyState.allocationDelta).toBeLessThanOrEqual(
      CLIENT100_BUDGETS.maxSteadyAllocations
    );
    expect(report.steadyState.viewStatesAfter).toBe(report.steadyState.viewStatesBefore);
    expect(report.steadyState.overlayEntriesAfter).toBe(report.steadyState.overlayEntriesBefore);
    expect(report.steadyState.compositorFramesAfter).toBe(
      report.steadyState.compositorFramesBefore
    );
    expect(report.heapSlopeBytesPerMinute).toBeLessThanOrEqual(
      CLIENT100_BUDGETS.maxHeapSlopeBytesPerMinute
    );
    expect(report.audit.partialAlpha).toBe(0);
    expect(report.audit.distinctColors).toBeGreaterThan(100);
    expect(report.audit.distinctColors).toBeLessThanOrEqual(256);
    expect(report.audit.pendingWorld).toBe(false);
  } finally {
    await context.close();
  }
});
