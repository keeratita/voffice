// Map Editor viewport controller: zoom/fit state, anchored wheel/keyboard
// zoom, resize-aware fit and pointer panning. Framework-light (signals only)
// and DOM-measured through a host adapter so the Angular shell stays slim.

import { computed, signal } from "@angular/core";
import { EDITOR_LABELS } from "./editor-messages";

export interface ViewportPoint {
  x: number;
  y: number;
}

export interface EditorViewportHost {
  scroll(): HTMLElement | null;
  overlay(): HTMLCanvasElement | null;
  mapSize(): { w: number; h: number };
  isReady(): boolean;
  isBusy(): boolean;
  afterPaint(callback: () => void): void;
}

export const VIEWPORT_ZOOM_MIN = 0.05;
export const VIEWPORT_ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
const FIT_SLACK = 20;

export function clampViewportZoom(z: number): number {
  return Math.min(VIEWPORT_ZOOM_MAX, Math.max(VIEWPORT_ZOOM_MIN, z));
}

/** Largest zoom (CSS px per map unit) that keeps the map inside the viewport. */
export function fitViewportZoom(
  viewportWidth: number,
  viewportHeight: number,
  mapWidth: number,
  mapHeight: number
): number {
  if (mapWidth <= 0 || mapHeight <= 0) return 1;
  // Leave padding plus a little slack so fit never spawns scrollbars.
  const availW = Math.max(80, viewportWidth - FIT_SLACK);
  const availH = Math.max(80, viewportHeight - FIT_SLACK);
  return clampViewportZoom(Math.min(availW / mapWidth, availH / mapHeight));
}

export class EditorViewport {
  readonly zoom = signal(1);
  readonly fitMode = signal(true);
  readonly spaceHeld = signal(false);
  readonly panMode = signal(false);
  readonly panning = signal(false);
  readonly zoomLabel = computed(() => {
    const percent = Math.max(1, Math.round(this.zoom() * 100));
    return this.fitMode() ? EDITOR_LABELS.zoomFit(percent) : `${percent}%`;
  });

  private pan: { lastX: number; lastY: number } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private paintToken = 0;

  constructor(private readonly host: EditorViewportHost) {}

  observeViewport(): void {
    const sc = this.host.scroll();
    if (!sc || typeof ResizeObserver === "undefined") return;
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      if (!this.host.isReady() || !this.fitMode() || this.host.isBusy()) return;
      this.applyFit(false);
    });
    this.resizeObserver.observe(sc);
  }

  disconnect(): void {
    this.paintToken++;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.pan = null;
    this.panning.set(false);
  }

  reset(): void {
    this.disconnect();
    this.spaceHeld.set(false);
    this.panMode.set(false);
    this.zoom.set(1);
    this.fitMode.set(true);
  }

  /** Recompute fit after a compile if auto-fit is still active. */
  applyCompileFit(): void {
    if (this.fitMode()) this.applyFit(false);
  }

  fitToViewport(): void {
    if (!this.host.isReady()) return;
    this.paintToken++;
    this.fitMode.set(true);
    this.applyFit(true);
  }

  zoomStep(direction: number): void {
    if (direction !== 0) this.changeZoom(this.zoom() * Math.pow(ZOOM_STEP, direction));
  }

  setActualZoom(): void {
    this.changeZoom(1);
  }

  togglePanMode(): void {
    const next = !this.panMode();
    this.panMode.set(next);
    if (!next) this.endPan();
  }

  onCanvasWheel(event: WheelEvent): void {
    if (!this.host.isReady() || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const delta = Math.max(-240, Math.min(240, event.deltaY));
    this.changeZoom(this.zoom() * Math.exp(-delta * 0.0015), {
      x: event.clientX,
      y: event.clientY,
    });
  }

  canStartPan(event: PointerEvent): boolean {
    return (
      event.button === 1 ||
      (event.button === 0 && (this.spaceHeld() || this.panMode()))
    );
  }

  startPan(event: PointerEvent): boolean {
    const sc = this.host.scroll();
    const ov = this.host.overlay();
    if (!sc || !ov) return false;
    event.preventDefault();
    this.pan = { lastX: event.clientX, lastY: event.clientY };
    this.panning.set(true);
    try {
      ov.setPointerCapture(event.pointerId);
    } catch {
      // headless/test environments may not support pointer capture
    }
    return true;
  }

  movePan(event: PointerEvent): boolean {
    if (!this.pan) return false;
    const sc = this.host.scroll();
    if (sc) {
      sc.scrollLeft -= event.clientX - this.pan.lastX;
      sc.scrollTop -= event.clientY - this.pan.lastY;
    }
    this.pan.lastX = event.clientX;
    this.pan.lastY = event.clientY;
    return true;
  }

  endPan(): boolean {
    if (!this.pan) return false;
    this.pan = null;
    this.panning.set(false);
    return true;
  }

  private applyFit(resetScroll: boolean): void {
    const sc = this.host.scroll();
    const { w, h } = this.host.mapSize();
    if (!sc || w <= 0 || h <= 0) return;
    this.zoom.set(
      fitViewportZoom(sc.clientWidth, sc.clientHeight, w, h)
    );
    if (resetScroll) {
      sc.scrollLeft = 0;
      sc.scrollTop = 0;
    }
  }

  private changeZoom(next: number, anchorClient?: ViewportPoint): void {
    if (!this.host.isReady()) return;
    const zoom = clampViewportZoom(next);
    const oldZoom = this.zoom();
    if (Math.abs(zoom - oldZoom) < 0.0001) return;
    const sc = this.host.scroll();
    const ov = this.host.overlay();
    const { w: mapW, h: mapH } = this.host.mapSize();
    let anchor = anchorClient;
    if (!anchor && sc) {
      const sr = sc.getBoundingClientRect();
      anchor = { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 };
    }
    let mapPoint: ViewportPoint | null = null;
    if (anchor && ov && sc) {
      const rect = ov.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        // Clamp the pivot to the map when the click/center sits in the
        // letterbox margin so scroll anchoring stays tied to the canvas.
        anchor = {
          x: Math.min(rect.right, Math.max(rect.left, anchor.x)),
          y: Math.min(rect.bottom, Math.max(rect.top, anchor.y)),
        };
        mapPoint = {
          x: ((anchor.x - rect.left) / rect.width) * mapW,
          y: ((anchor.y - rect.top) / rect.height) * mapH,
        };
      }
    }
    this.fitMode.set(false);
    this.zoom.set(zoom);
    if (!mapPoint || !anchor) return;
    const targetAnchor = anchor;
    const targetMap = mapPoint;
    const token = ++this.paintToken;
    // Wait for the pair's CSS width/height to update before compensating the
    // scroll offset, so the grabbed map point stays under the pointer. Rapid
    // wheel streams coalesce to the latest anchor instead of stacking nudges.
    this.host.afterPaint(() => {
      if (token !== this.paintToken) return;
      const ovNow = this.host.overlay();
      const scNow = this.host.scroll();
      if (!ovNow || !scNow) return;
      const rect = ovNow.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const { w: nowW, h: nowH } = this.host.mapSize();
      if (nowW <= 0 || nowH <= 0) return;
      const dx = rect.left + targetMap.x * (rect.width / nowW) - targetAnchor.x;
      const dy = rect.top + targetMap.y * (rect.height / nowH) - targetAnchor.y;
      scNow.scrollLeft = Math.max(0, scNow.scrollLeft + dx);
      scNow.scrollTop = Math.max(0, scNow.scrollTop + dy);
    });
  }
}
