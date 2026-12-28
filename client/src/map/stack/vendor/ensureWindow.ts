// Ensure the pinned global bundle (which writes `window.PLY2D`) can execute in
// Node tooling (tests, preview generator) as well as browsers. Harmless in a
// browser where `window` already exists.
const root = globalThis as unknown as Record<string, unknown>;
if (typeof root.window === "undefined") {
  root.window = globalThis;
}
