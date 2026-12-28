// Ambient type shim for `bun:test` imports in tooling/ops tests (avoids
// adding an extra `@types/bun` devDependency when `vitest` types are already
// present in the root workspace for Angular CLI's unit-test builder).
declare module "bun:test" {
  export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, test } from "vitest";
}
