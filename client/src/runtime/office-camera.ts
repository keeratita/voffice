// Framework-free camera controller for OfficeScene: owns zoom ladder,
// wheel-snap settling, overview transitions, bounds clamping, resize framing,
// and camera follow/glide math without depending on Angular bridge singletons.

import type { ViewportCamera } from "../world/viewportCamera";
import {
  clampCameraToMap as projectClampCamera,
  screenToWorld as projectScreenToWorld,
} from "./office-coordinates";
import {
  ZOOM_DEFAULT,
  ZOOM_MAX,
  isOverviewZoom,
  nearestZoomLevel,
  overviewCenterScroll,
  stepZoomLevel,
  zoomAtMax,
  zoomAtMin,
  zoomFloor,
  zoomLadder,
} from "../zoom";
import { ZOOM_SNAP_MS } from "./office-scene-types";

export interface CameraUiCallbacks {
  onZoomLimits(zoomInDisabled: boolean, zoomOutDisabled: boolean): void;
  onOverviewChanged(overview: boolean): void;
  onPanningChanged(panning: boolean): void;
  onPanTargetChanged?(target: { x: number; y: number } | null): void;
}

export class OfficeCameraController {
  camX = 0;
  camY = 0;
  zoomSettle = 0;
  following = true;
  overviewMode = false;
  panTarget: { x: number; y: number } | null = null;
  panning = false;

  constructor(
    readonly cam: ViewportCamera,
    private mapSize: () => { w: number; h: number },
    private readonly now: () => number,
    private readonly callbacks: CameraUiCallbacks
  ) {}

  fitScale(): number {
    const { w, h } = this.mapSize();
    return Math.min(this.cam.width / w, this.cam.height / h);
  }

  clamp(cam: ViewportCamera = this.cam): void {
    const { w, h } = this.mapSize();
    projectClampCamera(cam, this.overviewMode, w, h);
  }

  syncScrollFromCam(): void {
    this.camX = this.cam.scrollX;
    this.camY = this.cam.scrollY;
  }

  centerOn(wx: number, wy: number): void {
    this.cam.centerOn(wx, wy);
    this.clamp(this.cam);
    this.syncScrollFromCam();
  }

  private setPanTarget(target: { x: number; y: number } | null): void {
    this.panTarget = target;
    this.callbacks.onPanTargetChanged?.(target);
  }

  private setPanning(panning: boolean): void {
    this.panning = panning;
    this.callbacks.onPanningChanged(panning);
  }

  applyDefault(wx: number, wy: number): void {
    const floor = zoomFloor(this.fitScale());
    const zoom = Math.min(ZOOM_MAX, Math.max(floor, ZOOM_DEFAULT));
    this.zoomSettle = 0;
    this.setPanTarget(null);
    this.setPanning(false);
    this.cam.zoom = zoom;
    this.following = true;
    this.centerOn(wx, wy);
    this.syncOverviewMode();
    this.publishZoomUi();
  }

  preserveOnResize(previousWidth: number, previousHeight: number): void {
    const cam = this.cam;
    const prevW = Number.isFinite(previousWidth) && previousWidth > 0 ? previousWidth : cam.width;
    const prevH =
      Number.isFinite(previousHeight) && previousHeight > 0 ? previousHeight : cam.height;
    const centreX = cam.scrollX + prevW / 2;
    const centreY = cam.scrollY + prevH / 2;
    const floor = zoomFloor(this.fitScale());
    cam.zoom = Math.min(ZOOM_MAX, Math.max(floor, cam.zoom));
    this.zoomSettle = 0;
    this.setPanTarget(null);
    this.setPanning(false);
    this.syncOverviewMode();
    const { w, h } = this.mapSize();
    if (this.overviewMode) {
      cam.removeBounds();
    } else {
      cam.setBounds(0, 0, w, h);
    }
    cam.scrollX = centreX - cam.width / 2;
    cam.scrollY = centreY - cam.height / 2;
    this.clamp(cam);
    this.syncScrollFromCam();
    this.publishZoomUi();
  }

  zoomFit(): void {
    const { w, h } = this.mapSize();
    this.following = true;
    this.zoomSettle = 0;
    this.setPanTarget(null);
    this.setPanning(false);
    this.cam.zoom = Math.min(ZOOM_MAX, this.fitScale());
    this.cam.centerOn(w / 2, h / 2);
    this.syncScrollFromCam();
    this.syncOverviewMode();
    this.publishZoomUi();
  }

  zoomStep(dir: 1 | -1): void {
    const target = stepZoomLevel(this.cam.zoom, dir, zoomLadder(this.fitScale()));
    const z = this.cam.zoom;
    if (Math.abs(target - z) < 0.001) return;
    this.zoomSettle = 0;
    this.zoomAt(target / z, this.cam.width / 2, this.cam.height / 2, true);
  }

  wheelZoom(factor: number, px: number, py: number): void {
    this.zoomAt(factor, px, py, false);
    this.zoomSettle = this.now() + ZOOM_SNAP_MS;
  }

  zoomAt(factor: number, cx: number, cy: number, follow: boolean): void {
    const cam = this.cam;
    const fit = this.fitScale();
    const z = Math.max(zoomFloor(fit), Math.min(ZOOM_MAX, cam.zoom * factor));
    if (z === cam.zoom) return;
    const before = projectScreenToWorld(cam, cx, cy);
    cam.zoom = z;
    const after = projectScreenToWorld(cam, cx, cy);
    cam.scrollX -= after.x - before.x;
    cam.scrollY -= after.y - before.y;
    this.clamp(cam);
    this.syncScrollFromCam();
    this.following = follow;
    this.publishZoomUi();
  }

  stepZoomSnap(): void {
    if (this.zoomSettle === 0 || this.now() < this.zoomSettle) return;
    const cam = this.cam;
    const target = nearestZoomLevel(cam.zoom, zoomLadder(this.fitScale()));
    if (Math.abs(target - cam.zoom) < 0.004) {
      if (Math.abs(target - cam.zoom) > 0.0001) {
        this.zoomAt(target / cam.zoom, cam.width / 2, cam.height / 2, this.following);
      }
      this.zoomSettle = 0;
      this.publishZoomUi();
      return;
    }
    cam.zoom += (target - cam.zoom) * 0.35;
    this.clamp(cam);
    this.syncScrollFromCam();
    this.publishZoomUi();
    if (Math.abs(target - cam.zoom) < 0.003) {
      this.zoomAt(target / cam.zoom, cam.width / 2, cam.height / 2, this.following);
      this.zoomSettle = 0;
    }
  }

  followTarget(targetX: number, targetY: number, dt: number, rate: number, instant = false): void {
    if (!this.following || this.overviewMode) return;
    const cam = this.cam;
    const wantX = targetX - cam.width / 2;
    const wantY = targetY - cam.height / 2;
    const f = instant ? 1 : 1 - Math.exp(-dt * rate);
    cam.scrollX += (wantX - cam.scrollX) * f;
    cam.scrollY += (wantY - cam.scrollY) * f;
    this.clamp(cam);
    this.syncScrollFromCam();
  }

  publishZoomUi(): void {
    this.callbacks.onZoomLimits(zoomAtMax(this.cam.zoom), zoomAtMin(this.cam.zoom, this.fitScale()));
  }

  syncOverviewMode(): void {
    const overview = isOverviewZoom(this.cam.zoom);
    if (overview === this.overviewMode) return;
    this.overviewMode = overview;
    const { w, h } = this.mapSize();
    if (overview) {
      this.cam.removeBounds();
      this.setPanTarget(overviewCenterScroll(this.cam.width, this.cam.height, w, h));
      this.setPanning(false);
    } else {
      this.cam.setBounds(0, 0, w, h);
      this.setPanTarget(null);
      this.following = true;
      this.setPanning(false);
      this.clamp(this.cam);
    }
    this.syncScrollFromCam();
    this.callbacks.onOverviewChanged(overview);
  }
}
