// Framework-free pooled DOM-overlay positioning.
//
// Avatar tags/rings and region plaques are pooled by key. Positioning uses the
// CSS `translate` individual property (equivalent to a transform translation
// and independent of each element's existing `transform: translate(-50%,-100%)`
// centring animation), written only when the value changes. Offscreen overlays
// are culled via `display:none` and restored/repositioned when they re-enter
// the viewport. Tests drive plain style objects; no DOM or Angular imports.

export interface OverlayStyle {
  translate?: string;
  display?: string;
}

export interface OverlayNode {
  style: OverlayStyle;
}

export interface OverlayViewport {
  width: number;
  height: number;
  /** Extra screen pixels around the viewport treated as visible. */
  margin?: number;
}

export interface OverlayPlacement {
  x: number;
  y: number;
  viewport?: OverlayViewport;
}

export type OverlayUpdateResult = "written" | "unchanged" | "culled";

export interface OverlayPoolMetrics {
  entries: number;
  allocations: number;
  rebinds: number;
  updates: number;
  transformWrites: number;
  displayWrites: number;
  unchanged: number;
  culls: number;
}

interface Slot {
  node: OverlayNode;
  lastTranslate: string | null;
  x: number;
  y: number;
  culled: boolean;
  lastResult: OverlayUpdateResult;
}

const DEFAULT_CULL_MARGIN = 96;

function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

/**
 * Pooled overlay slots keyed by stable identity. Binding an existing key to a
 * new node resets only that slot's cached style (rebind counter), never grows
 * the map; steady-state updates that did not move do not touch the node.
 */
export class OverlayTransformPool {
  private readonly slots = new Map<string, Slot>();
  private allocations = 0;
  private rebinds = 0;
  private updates = 0;
  private transformWrites = 0;
  private displayWrites = 0;
  private unchanged = 0;
  private culls = 0;

  /** Register/replace the DOM node pooled under `key`. */
  bind(key: string, node: OverlayNode): boolean {
    const existing = this.slots.get(key);
    if (existing) {
      if (existing.node === node) return false;
      existing.node = node;
      existing.lastTranslate = null;
      existing.culled = false;
      existing.lastResult = "unchanged";
      this.rebinds++;
      return true;
    }
    this.slots.set(key, {
      node,
      lastTranslate: null,
      x: NaN,
      y: NaN,
      culled: false,
      lastResult: "unchanged",
    });
    this.allocations++;
    return true;
  }

  /**
   * Position `node` under `key`. Returns `"written"` when any style changed,
   * `"unchanged"` when neither translation nor visibility needed a write, or
   * `"culled"` when the target is offscreen and hidden.
   */
  update(key: string, node: OverlayNode, placement: OverlayPlacement): OverlayUpdateResult {
    this.updates++;
    let slot = this.slots.get(key);
    if (!slot) {
      this.bind(key, node);
      slot = this.slots.get(key)!;
    } else if (slot.node !== node) {
      this.bind(key, node);
      slot = this.slots.get(key)!;
    }

    const viewport = placement.viewport;
    const margin = viewport?.margin ?? DEFAULT_CULL_MARGIN;
    const offscreen =
      viewport !== undefined &&
      (placement.x < -margin ||
        placement.x > viewport.width + margin ||
        placement.y < -margin ||
        placement.y > viewport.height + margin);

    if (offscreen) {
      if (!slot.culled) {
        if (slot.node.style.display !== "none") {
          slot.node.style.display = "none";
          this.displayWrites++;
        }
        slot.culled = true;
        slot.lastResult = "culled";
        slot.lastTranslate = null;
        this.culls++;
        return "culled";
      }
      slot.lastResult = "unchanged";
      return "unchanged";
    }

    let result: OverlayUpdateResult = "unchanged";
    if (slot.culled) {
      if (slot.node.style.display !== "") {
        slot.node.style.display = "";
        this.displayWrites++;
      }
      slot.culled = false;
      // Translation cache is invalid after culling; recompute/apply once.
      slot.lastTranslate = null;
    }
    const unchanged = sameNumber(slot.x, placement.x) && sameNumber(slot.y, placement.y);
    if (!unchanged || slot.lastTranslate === null) {
      const translate = `${placement.x}px ${placement.y}px`;
      slot.node.style.translate = translate;
      slot.lastTranslate = translate;
      slot.x = placement.x;
      slot.y = placement.y;
      this.transformWrites++;
      result = "written";
    }
    if (result === "unchanged") this.unchanged++;
    slot.lastResult = result;
    return result;
  }

  lastResult(key: string): OverlayUpdateResult | null {
    return this.slots.get(key)?.lastResult ?? null;
  }

  has(key: string): boolean {
    return this.slots.has(key);
  }

  remove(key: string): void {
    this.slots.delete(key);
  }

  removeByPrefix(prefix: string): void {
    for (const key of this.slots.keys()) {
      if (key.startsWith(prefix)) this.slots.delete(key);
    }
  }

  clear(): void {
    this.slots.clear();
  }

  metrics(): OverlayPoolMetrics {
    return {
      entries: this.slots.size,
      allocations: this.allocations,
      rebinds: this.rebinds,
      updates: this.updates,
      transformWrites: this.transformWrites,
      displayWrites: this.displayWrites,
      unchanged: this.unchanged,
      culls: this.culls,
    };
  }
}
