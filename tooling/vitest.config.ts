import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tooling/tests/**/*.test.ts", "tooling/src/**/*.test.ts", "ops/tests/**/*.test.ts"],
    // Full deterministic bake runs take several seconds per family in-process
    // (and spawn --check); keep headroom for slower CI hardware.
    testTimeout: 60_000,
  },
});
