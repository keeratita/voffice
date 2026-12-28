// A minimal browser-ish environment for the pure module tests. The model data
// files (plain scripts) assign to `window.MODELS`; node has no window, so
// provide a stand-in before any model import runs.
const stubEl = () => ({
  width: 0,
  height: 0,
  getContext: () => null,
  addEventListener: () => {},
  classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
  setAttribute: () => {},
  getAttribute: () => null,
  dataset: {},
  style: {},
  focus: () => {},
  appendChild: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
  textContent: "",
});
(globalThis as Record<string, unknown>).window = globalThis;
(globalThis as Record<string, unknown>).document = {
  activeElement: null,
  createElement: () => stubEl(),
  getElementById: () => stubEl(),
  addEventListener: () => {},
} as unknown as Document;
