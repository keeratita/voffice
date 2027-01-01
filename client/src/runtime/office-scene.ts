// The Canvas2D office scene.
//
// L4 renderer + L2 orchestration for the main client:
//  the map texture is the composed stack map (StackStyle content):
//    native 3200×1800 backdrop + depth-sorted cached voxel props;
//  - Characters are the layered 2D compositor cells, rendered as per-avatar
//    native Canvas textures with true per-pixel depth occlusion against the
//    baked prop z-buffer (CHARACTER_DEPTH_BIAS 0.25; seated legs clamped at
//    cushion surfaceZ; +20.0 south/side/backless seats so the full pose clears
//    the cushion, +3.0 north-facing backed seats so the backrest stays in front);
//  - the zoomed-out FlatStyle overview, link tree, dust, run-home jog, camera
//    pan/zoom and DOM tags stay;
//  - local movement/click-to-walk/seating runs the pure CharacterController
//    (same collision + Nav contracts as the server); remote presence drives
//    remote Character sprites with 4-way facing inferred from motion;
//  - lazy world tiles arrive via `applyWorldImages`, repainting the stack
//    map + z-buffer without blocking input.

import { ViewportCamera } from "../world/viewportCamera";
import { CanvasStage, type CanvasSprite } from "./canvas-stage";
import type { CanvasGraphics } from "./canvas-graphics";
import type { CanvasPointerEvent } from "./canvas-input";
import { createSceneInput, type SceneInputController } from "./office-scene-input";
import type { MapDoc, Region, Room, Wall } from "../map";
import { activeRegions, deriveCollision, innerBounds, regionOf, paintOverview } from "../map";
import { Nav } from "../nav";
import { planRunHome, stepRunHome, homeSpot } from "../runhome";
import { settleDue } from "../app";
import { isTyping } from "../dom";
import { overlayBridge } from "../app/overlay-bridge";
import { hexToGlow, hslToHex } from "../colors";
import {
  CharacterShadowSampler,
  CharacterViewStore,
} from "../world/characterViews";
import { OverlayTransformPool } from "../world/overlayTransforms";
import {
  RemotePositionInterpolator,
  type RemoteSampleOut,
} from "../world/remoteInterpolation";
import { HoverPickScheduler } from "../world/hoverPick";
import {
  packToken,
  presentPixelBuffer,
  type ComposedMap,
  type LayoutFixtures,
  type PixelBuffer,
  type SeatFixture,
  type SeatRegistry,
  type WorldBakedImages,
} from "../map/stack";
import { composeOfficeStackMap, hasPendingWorldTiles } from "./office-scene-map";
import { pickOfficeEntity } from "./office-scene-pick";
import { OverviewLayer } from "../overview";
import {
  characterLookKey,
  lookForStyle,
  type CharacterLook,
} from "../map/character/catalog";
import {
  CharacterCompositor,
  MutableCharacterRenderSpec,
  type CharacterDir,
} from "../map/stack/characterCompositor";
import { RunDustSystem } from "../map/stack/runDust";
import {
  CHARACTER_WARP_TIMEOUT_MS,
  CharacterController,
  chooseCharacterDirection,
  wireFacingForCharacter,
} from "../map/stack/characterController";
import { OfficeAnimals } from "./office-animals";
import { OfficeBaristaLayer, type BaristaDepthContext } from "./office-baristas";
import { baristaSpecsFromFixtures } from "../map/stack/baristas";
import { OfficeDoorLayer } from "./office-doors";
import { SelfLocator } from "./self-locator";
import {
  drawConversationHaloOverlay,
  drawRunDustOverlay,
  drawTargetMarkerOverlay,
  makeConversationHaloCache,
  makeOverlayScratch,
  type ConversationHaloCache,
  type OverlayScratch,
} from "./office-scene-overlays";
import { mergeWorldImages } from "../art/officeAssets";
import {
  setAvatarHueView,
  setAvatarNameView,
  setPeerInCallView,
  setPeerMediaView,
  setPeerSpeakingView,
  syncAvatarTag,
  updateAvatarTagOverlays,
  updateRegionPlaques,
  updateSelfLocatorOverlay,
} from "./office-avatar-tags";
import {
  clampCameraToMap as projectClampCamera,
  clientPointForWorld as projectClientPoint,
  screenToWorld as projectScreenToWorld,
  snapCameraFocus,
  stepCameraPan,
  worldToScreen as projectWorldToScreen,
} from "./office-coordinates";
import {
  renderCharacterView as renderAvatarView,
  type AvatarRenderHost,
} from "./office-avatar-paint";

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

import { rebuildPodDecorGeometry } from "./pod-decor-scene";
import type { PodDecorSilhouettePatch } from "./pod-decor-layer";
import {
  applyPodDecorSceneVisual,
  computePodFocus,
  computeWorldFocus,
  drawScenePodGhost,
  projectPodSelection,
  replayPodDecorScene,
  type PodDecorInputHooks,
  type PodDecorSceneContext,
  type PodFocusTarget,
} from "./office-scene-pod-decor";
import {
  readAllocationStats,
  readAuditMap,
  readAvatarSeatState,
  readCharacterState,
  readDustState,
  runDebugAction,
  runDebugPlaceCharacter,
  runDebugStep,
  type AllocationStatsSnapshot,
  type CharacterStateSnapshot,
} from "./office-scene-debug";
import type { PodDecorGhostState } from "./pod-decor-ghost-state";
import type { PodDecorDoc } from "../wire";
import {
  CHAR_H,
  CHAR_W,
  ICON_MIC_OFF,
  ICON_SHARE,
  SETTLE_MS,
  ZOOM_SNAP_MS,
  type CharacterView,
  type RemoteState,
  type OfficeHooks,
  type OfficePick,
  type OfficeWorldAssets,
  type WireFacing,
} from "./office-scene-types";
import { OFFICE_ERRORS, OFFICE_LABELS, OFFICE_STATUS } from "./officeMessages";
export type {
  OfficeHooks,
  OfficePick,
  OfficeWorldAssets,
  WireFacing,
} from "./office-scene-types";

export class OfficeScene {
  private readonly cam = new ViewportCamera();
  readonly cameras = { main: this.cam };
  private readonly stage = new CanvasStage();
  readonly time = (() => {
    const stage = this.stage;
    return {
      get now(): number {
        return stage.now();
      },
    };
  })();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private inputCtrl: SceneInputController | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private doc!: MapDoc;
  private fixtures!: LayoutFixtures;
  private baseWalls: Wall[] = [];
  private walls!: Wall[];
  private nav!: Nav;
  private baseSeats: SeatRegistry | null = null;
  private seats!: SeatRegistry;
  private appliedPodDecor = new Map<string, PodDecorDoc>();
  private podDecorGfx: CanvasGraphics | null = null;
  private podDecorGhost: PodDecorGhostState | null = null;
  private podDecorInput: PodDecorInputHooks | null = null;
  private propsById = new Map<string, { object: string; label?: string }>();
  private images: WorldBakedImages = {};
  private composed: ComposedMap | null = null;
  private compositor: CharacterCompositor | null = null;
  private controller: CharacterController | null = null;
  private mapW = 3200;
  private mapH = 1800;
  mapBounds(): { w: number; h: number } { return { w: this.mapW, h: this.mapH }; }
  private mapFrame: PixelBuffer | null = null;
  private mapCanvas!: HTMLCanvasElement;
  private overviewCanvas: HTMLCanvasElement | null = null;
  private propZ: Float32Array = new Float32Array(0);
  private podSilhouettes = new Map<string, { canvas: HTMLCanvasElement; sprite: CanvasSprite }>();
  private activePodSilhouetteRegion: string | null = null;
  private propRevision = 0;
  private avatars = new Map<string, CharacterView>();
  private viewStore = new CharacterViewStore();
  private shadowSampler = new CharacterShadowSampler();
  private overlayPool = new OverlayTransformPool();
  private remoteInterp = new RemotePositionInterpolator();
  private regions: Region[] = [];
  private regionsById = new Map<string, Region>();
  private wallRowCache = new Map<number, number>();
  private hoverScheduler: HoverPickScheduler<OfficePick> | null = null;
  private readonly remoteSample: RemoteSampleOut = {
    x: 0,
    y: 0,
    active: false,
    settled: true,
  };
  private readonly cameraDepth = (sceneY: number, z: number): number =>
    this.composed?.scene.cameraDepthOf(sceneY, z) ?? 0;
  private frameCount = 0;
  private shadowCore = 0;
  private shadowRim = 0;
  private worldTornDown = false;
  private tagsLayer!: HTMLDivElement;
  private runDust = new RunDustSystem();
  private dustGfx!: CanvasGraphics;
  private animals: OfficeAnimals | null = null;
  private baristas: OfficeBaristaLayer | null = null;
  private doors: OfficeDoorLayer | null = null;
  private linkGfx!: CanvasGraphics;
  private borderGfx!: CanvasGraphics;
  private markerGfx!: CanvasGraphics;
  private hud: OfficeHooks;
  private following = false;
  private runningHome = false;
  private jogWp = 0;
  private jogStuck = 0;
  private jogPlan: ReturnType<typeof planRunHome> | null = null;
  private jogElapsedMs = 0;
  private jogTarget: { x: number; y: number } | null = null;
  private localWasMoving = false;
  /** Accidental share-exit guard — movement pauses while pinned. */
  private movementPinned = false;
  /** Virtual analog D-pad intent (normalized direction + auto-run). */
  private virtualDx = 0;
  private virtualDy = 0;
  private virtualRun = false;
  private camX = 0;
  private camY = 0;
  private zoomSettle = 0;
  private readonly haloCache: ConversationHaloCache = makeConversationHaloCache();
  private readonly dustScratch: OverlayScratch = makeOverlayScratch();
  private readonly overlayViewport = { width: 0, height: 0, margin: 96 };
  private readonly screenScratch = { x: 0, y: 0 };
  private readonly screenScratchBr = { x: 0, y: 0 };
  private readonly avatarRenderHost: AvatarRenderHost = {
    compositor: () => this.compositor,
    composed: () => this.composed,
    propRevision: () => this.propRevision,
    cameraDepth: () => this.cameraDepth,
    mapW: () => this.mapW,
    mapH: () => this.mapH,
    viewStore: this.viewStore,
    shadowSampler: this.shadowSampler,
    shadowCore: () => this.shadowCore,
    shadowRim: () => this.shadowRim,
    propZ: () => this.propZ,
    wallRowCache: this.wallRowCache,
    overviewMode: () => this.overviewMode,
    scaleWidth: () => this.cam.width,
    scaleHeight: () => this.cam.height,
    zoom: () => this.cam.zoom,
    screenScratch: this.screenScratch,
    worldToScreen: (wx, wy, out) => this.worldToScreen(wx, wy, out),
  };
  private readonly plaquePlacement = { x: 0, y: 0, viewport: this.overlayViewport };
  private readonly tagPlacement = { x: 0, y: 0, viewport: this.overlayViewport };
  private reducedMotion = false;
  private motionMql: MediaQueryList | null = null;
  private motionListener: ((event: MediaQueryListEvent) => void) | null = null;
  private selfLocator: SelfLocator | null = null;
  private plaques: HTMLElement[] | null = null;
  private mapSprite: CanvasSprite | null = null;
  private overview!: OverviewLayer;
  private overviewMode = false;
  private minX = 110;
  private maxX = 3073;
  private minY = 110;
  private maxY = 1687;
  private namesEnabled = false;
  private hoveredSeat: SeatFixture | null = null;
  /** Last seat id sent to the wire (null = standing). */
  private lastNotifiedSeat: string | null = null;
  private lastRepaintMs = 0;
  private lastRenderMs = 0;
  private readonly frame = (nowMs: number): void => {
    if (this.worldTornDown) return;
    const rawDelta = this.lastFrameMs > 0 ? nowMs - this.lastFrameMs : 16.667;
    this.lastFrameMs = nowMs;
    this.stage.setTime(nowMs);
    this.update(nowMs, Math.min(50, Math.max(0, rawDelta)));
    if (this.ctx) this.stage.render(this.ctx, this.cam);
    if (!this.worldTornDown) {
      this.rafId = requestAnimationFrame(this.frame);
    }
  };

  constructor(hooks: OfficeHooks) {
    this.hud = hooks;
  }

  /** Lightweight compatibility facade for inspection/E2E consumers. */
  get game(): { canvas: HTMLCanvasElement; destroy: (removeCanvas?: boolean) => void } {
    return {
      canvas: this.canvas!,
      destroy: (removeCanvas = true) => this.destroy(removeCanvas),
    };
  }

  /** Active map surface identifier for overview-mode inspection/E2E checks. */
  get mapTextureKey(): "office-map" | "office-map-overview" {
    return this.overviewMode && this.overviewCanvas ? "office-map-overview" : "office-map";
  }

  /** Mount the native Canvas2D stage into `parentEl` and start the rAF loop. */
  mount(parentEl: HTMLElement): void {
    // Only reset prior rendering/input handles; never call `teardownWorld()`
    // here because initWorld already populated doc/regions/fixtures.
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.inputCtrl?.destroy();
    this.inputCtrl = null;
    if (this.canvas?.parentElement) {
      this.canvas.parentElement.removeChild(this.canvas);
    }
    this.worldTornDown = false;
    const rect = parentEl.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || window.innerWidth));
    const h = Math.max(1, Math.round(rect.height || window.innerHeight));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    parentEl.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.sceneCanvasContext);
    ctx.imageSmoothingEnabled = false;
    this.canvas = canvas;
    this.ctx = ctx;
    this.cam.setSize(w, h);
    this.stage.setBackgroundColor("#1B2735");
    this.stage.setTime(performance.now());
    this.lastFrameMs = this.stage.now();
    this.create(parentEl);
    this.applyDefaultCamera();
    this.update(this.stage.now(), 0);
    this.stage.render(ctx, this.cam);
    this.rafId = requestAnimationFrame(this.frame);
  }

  destroy(removeCanvas = true): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.inputCtrl?.destroy();
    this.inputCtrl = null;
    this.teardownWorld();
    this.stage.clear();
    if (removeCanvas && this.canvas?.parentElement) {
      this.canvas.parentElement.removeChild(this.canvas);
    }
    this.canvas = null;
    this.ctx = null;
  }

  /** Parse the shared map doc + stack fixtures/baked assets before create. */
  async initWorld(fileText: string, assets?: OfficeWorldAssets): Promise<void> {
    this.doc = JSON.parse(fileText) as MapDoc;
    if (!assets) throw new Error(OFFICE_ERRORS.sceneInitAssets);
    this.fixtures = assets.fixtures;
    this.images = { ...assets.worldImages };
    this.compositor = new CharacterCompositor(assets.characterPack);
    this.propsById = new Map(
      this.fixtures.props.map((p) => [p.id, { object: p.object, label: p.label }])
    );
    this.mapW = this.doc.size.w;
    this.mapH = this.doc.size.h;
    // Logical membership Regions: walled room regions plus wall-less open
    // areas; the coffee shop's architectural room is an open area (no Region).
    this.regions = activeRegions(this.doc.rooms, this.doc.regions ?? []);
    this.regionsById = new Map(this.regions.map((region) => [region.id, region]));
    this.baseWalls = deriveCollision(this.doc);
    this.walls = [...this.baseWalls];
    const bounds = innerBounds(this.doc);
    this.minX = bounds.minX;
    this.maxX = bounds.maxX;
    this.minY = bounds.minY;
    this.maxY = bounds.maxY;
    this.nav = new Nav(this.walls, this.mapW, this.mapH);
  }

  /**
   * live Map Editor update: swap the active MapDoc + fixtures in place
   * (recompose backdrop/nav/seats/overlays, rebuild local controller and layers)
   * while keeping the Canvas2D stage, WebSocket and active media alive.
   */
  currentRooms(): Room[] {
    return this.doc?.rooms ?? [];
  }

  currentFixtures(): LayoutFixtures {
    return this.fixtures;
  }

  currentMapDoc(): MapDoc | null {
    return this.doc ?? null;
  }

  currentWorldImages(): WorldBakedImages {
    return this.images;
  }

  setPodDecorInput(hooks: PodDecorInputHooks | null): void {
    this.podDecorInput = hooks;
  }

  setPodDecorGhost(ghost: PodDecorGhostState | null): void {
    this.podDecorGhost = ghost;
    drawScenePodGhost(this.podDecorGfx, this.podDecorGhost, this.overviewMode);
    this.syncPodDecorProjection();
  }

  focusPodCamera(
    room: Room,
    insets: { right: number; bottom: number } = { right: 0, bottom: 0 },
  ): void {
    this.applyPodFocus(computePodFocus(room, this.cam.width, this.cam.height, this.fitScale(), insets));
  }

  focusWorldPoint(
    wx: number,
    wy: number,
    insets: { right: number; bottom: number } = { right: 0, bottom: 0 },
  ): void {
    this.applyPodFocus(computeWorldFocus(wx, wy, this.fitScale(), this.cam.zoom, insets));
  }

  private applyPodFocus(focus: PodFocusTarget): void {
    if (!this.debugFocus(focus.x, focus.y, focus.zoom)) return;
    this.clampCameraScroll(this.cam);
    this.camX = this.cam.scrollX;
    this.camY = this.cam.scrollY;
    this.syncPodDecorProjection();
  }

  applyPodDecorVisual(regionId: string, decor: PodDecorDoc | null): void {
    applyPodDecorSceneVisual(this.podDecorSceneContext(), regionId, decor);
  }

  private podDecorSceneContext(): PodDecorSceneContext {
    return {
      doc: this.doc ?? null, fixtures: this.fixtures, images: this.images,
      composed: this.composed, mapFrame: this.mapFrame, mapCanvas: this.mapCanvas ?? null,
      propZ: this.propZ, applied: this.appliedPodDecor,
      onSilhouette: (regionId, patch) => this.updatePodDecorSilhouette(regionId, patch),
      afterPatch: (room) => {
        this.propRevision++; this.wallRowCache.clear(); this.viewStore.invalidateAll();
        this.rebuildEffectivePodGeometry(room);
      },
      afterReplay: () => {
        this.propRevision++; this.viewStore.invalidateAll(); this.rebuildEffectivePodGeometry();
      },
    };
  }

  private updatePodDecorSilhouette(
    regionId: string,
    patch: PodDecorSilhouettePatch | null
  ): void {
    const existing = this.podSilhouettes.get(regionId);
    if (!patch) {
      if (existing) {
        existing.sprite.destroy();
        this.podSilhouettes.delete(regionId);
      }
      return;
    }
    if (existing) {
      presentPixelBuffer(existing.canvas, patch.buffer, 1);
      existing.sprite.setPosition(patch.x, patch.y);
      existing.sprite.setVisible(
        !this.overviewMode && this.activePodSilhouetteRegion === regionId
      );
      return;
    }
    const canvas = document.createElement("canvas");
    presentPixelBuffer(canvas, patch.buffer, 1);
    const sprite = this.stage.createSprite({
      canvas,
      x: patch.x,
      y: patch.y,
      depth: 500,
    });
    sprite.setVisible(!this.overviewMode && this.activePodSilhouetteRegion === regionId);
    this.podSilhouettes.set(regionId, { canvas, sprite });
  }

  private syncPodSilhouetteVisibility(activeRegionId: string | null, force = false): void {
    if (!force && activeRegionId === this.activePodSilhouetteRegion) return;
    this.activePodSilhouetteRegion = activeRegionId;
    for (const [id, entry] of this.podSilhouettes) {
      entry.sprite.setVisible(!this.overviewMode && id === activeRegionId);
    }
  }

  private replayAllPodDecor(): void {
    replayPodDecorScene(this.podDecorSceneContext());
  }

  private rebuildEffectivePodGeometry(changedRoom?: Room): void {
    const merged = rebuildPodDecorGeometry({
      doc: this.doc, fixtures: this.fixtures, baseWalls: this.baseWalls, walls: this.walls,
      nav: this.nav, baseSeats: this.baseSeats, applied: this.appliedPodDecor, changedRoom,
    });
    if (!merged) return;
    this.seats = merged;
    const ctrl = this.controller;
    if (!ctrl) return;
    ctrl.setSeats(merged);
    if (ctrl.seated && !merged.byId.has(ctrl.seated.id)) { ctrl.standUp(); this.notifyLocalSeat(); }
  }

  private syncPodDecorProjection(): void {
    const canvasRect = this.canvas?.getBoundingClientRect() ?? null;
    const proj = projectPodSelection(
      this.podDecorGhost?.selectedRect ?? null, canvasRect, this.overviewMode,
      this.cam.width, this.cam.height,
      (x, y, out) => this.worldToScreen(x, y, out), this.screenScratch, this.screenScratchBr,
    );
    if (!proj) { this.podDecorInput?.onClearScreenProjection?.(); return; }
    this.podDecorInput?.onScreenProjection?.(
      proj.left, proj.top, proj.width, proj.height,
      proj.viewportLeft, proj.viewportTop, proj.viewportWidth, proj.viewportHeight,
    );
  }

  applyMapPackage(doc: MapDoc, fixtures: LayoutFixtures): void {
    const base = this.overviewMode ? null : 1;
    void base;
    this.doc = doc;
    this.fixtures = fixtures;
    this.propsById = new Map(
      fixtures.props.map((p) => [p.id, { object: p.object, label: p.label }])
    );
    this.mapW = doc.size.w;
    this.mapH = doc.size.h;
    this.regions = activeRegions(doc.rooms, doc.regions ?? []);
    this.regionsById = new Map(this.regions.map((region) => [region.id, region]));
    this.baseWalls = deriveCollision(doc);
    this.walls = [...this.baseWalls];
    const bounds = innerBounds(doc);
    this.minX = bounds.minX;
    this.maxX = bounds.maxX;
    this.minY = bounds.minY;
    this.maxY = bounds.maxY;
    this.nav = new Nav(this.walls, this.mapW, this.mapH);

    this.rebuildStackMap();
    if (this.mapCanvas) {
      this.mapCanvas.width = this.mapW;
      this.mapCanvas.height = this.mapH;
      if (this.mapFrame) presentPixelBuffer(this.mapCanvas, this.mapFrame, 1);
    }
    this.overviewCanvas = paintOverview(this.doc);
    if (this.overviewMode && this.mapSprite) this.mapSprite.setCanvas(this.overviewCanvas);

    // Rebuild animated layers tied to fixtures/props/doors.
    this.animals?.destroy();
    this.animals = new OfficeAnimals(this.stage, this.fixtures);
    this.baristas?.destroy();
    this.baristas = this.compositor
      ? new OfficeBaristaLayer(
          this.stage,
          this.compositor,
          this.baristaDepthContext()!,
          baristaSpecsFromFixtures(this.fixtures)
        )
      : null;
    this.doors?.destroy();
    this.doors = new OfficeDoorLayer(this.stage, this.doc, this.fixtures);

    // Rebuild the regional overview with the new logical Regions.
    this.overview?.destroy();
    this.plaques = null;
    this.overview = new OverviewLayer(document.getElementById("world") as HTMLDivElement, {
      state: this.hud.state,
      regions: this.regions,
      worldToScreen: (wx, wy, out) => this.worldToScreen(wx, wy, out),
      zoom: () => this.cam.zoom,
      onCircleClick: (id) => this.hud.openAvMenu(id),
      onWheel: (deltaY, clientX, clientY) => {
        if (isTyping() || !this.canvas) return;
        const rect = this.canvas.getBoundingClientRect();
        const px = (clientX - rect.left) * (this.cam.width / rect.width);
        const py = (clientY - rect.top) * (this.cam.height / rect.height);
        this.wheelZoom(Math.exp(-deltaY * 0.0018), px, py);
      },
    });
    this.overview.setVisible(this.overviewMode);
    this.animals.setOverview(this.overviewMode);
    this.doors.setOverview(this.overviewMode);
    this.baristas?.setOverview(this.overviewMode);

    // Rebuild the local CharacterController against the new walls/nav/seats.
    const st = this.hud.state;
    for (const view of this.avatars.values()) {
      if (!view.controller) continue;
      view.controller = new CharacterController(
        {
          walls: this.walls,
          nav: this.nav,
          seats: this.seats,
          mapWidth: this.mapW,
          mapHeight: this.mapH,
          minX: this.minX,
          maxX: this.maxX,
          minY: this.minY,
          maxY: this.maxY,
        },
        { x: st.meX, y: st.meY, reducedMotion: () => this.reducedMotion }
      );
      this.controller = view.controller;
      this.lastNotifiedSeat = null;
      view.pose.moving = false;
      view.pose.walkPhase = 0;
      view.pose.seated = null;
      view.pose.glideT = null;
      this.syncLocalStateFromController();
    }
    this.hoveredSeat = null;
    this.hideTooltip();
    this.following = true;
    const cam = this.cameras.main;
    if (this.overviewMode) {
      cam.removeBounds();
    } else {
      cam.setBounds(0, 0, this.mapW, this.mapH);
      this.centerCameraOn(this.controller?.x ?? this.mapW / 2, this.controller?.y ?? this.mapH / 2);
    }
    this.syncOverviewMode();
    this.overview.update();
    this.paintLobbyPreview();
  }

  private hasPendingWorld(): boolean {
    return hasPendingWorldTiles(this.images);
  }

  private rebuildStackMap(): void {
    if (!this.fixtures || !this.doc) return;
    const composed = composeOfficeStackMap(this.doc, this.fixtures, this.images);
    this.composed = composed;
    this.baseSeats = composed.seats;
    this.seats = composed.seats;
    const frame = composed.render();
    this.mapFrame = frame;
    this.snapshotPropZ();
    // Keep the existing offscreen canvas and repaint it in place.
    if (this.mapCanvas) {
      presentPixelBuffer(this.mapCanvas, frame, 1);
    }
    this.replayAllPodDecor();
    this.propRevision++;
    this.wallRowCache.clear();
    this.dustScratch.wallRows.clear();
    this.viewStore.invalidateAll();
    if (this.namesEnabled) this.hideTooltip();
  }

  private snapshotPropZ(): void {
    if (!this.composed) return;
    const stage = this.composed.scene.stage;
    if (this.propZ.length !== stage.zBuf.length) {
      this.propZ = new Float32Array(stage.zBuf.length);
    }
    this.propZ.set(stage.zBuf);
  }

  /** Cache the OS reduced-motion preference once; change events keep it current
   * without calling window.matchMedia on every 60 Hz update. */
  private initMotionPreference(): void {
    this.clearMotionPreference();
    this.reducedMotion = false;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    try {
      const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotion = mql.matches;
      this.motionMql = mql;
      const listener = (event: MediaQueryListEvent) => {
        this.reducedMotion = event.matches;
      };
      this.motionListener = listener;
      if (typeof mql.addEventListener === "function") mql.addEventListener("change", listener);
    } catch {
      this.reducedMotion = false;
    }
  }

  private clearMotionPreference(): void {
    if (this.motionMql && this.motionListener) {
      try {
        this.motionMql.removeEventListener("change", this.motionListener);
      } catch {
        // detached/unsupported MediaQueryList — nothing to clean
      }
    }
    this.motionMql = null;
    this.motionListener = null;
  }

  create(parentEl: HTMLElement = document.getElementById("world")!): void {
    this.frameCount = 0;
    this.worldTornDown = false;
    this.initMotionPreference();
    this.shadowCore = packToken("wallBase");
    this.shadowRim = packToken("shadowDark");
    this.hoverScheduler?.cancel();
    this.hoverScheduler = new HoverPickScheduler<OfficePick>({
      pick: (wx, wy) => this.pickAt(wx, wy),
      clamp: (clientX, clientY) => {
        const tw = 140;
        const th = 34;
        const x = Math.min(window.innerWidth - tw - 8, clientX + 14);
        const y = Math.min(window.innerHeight - th - 8, clientY + 16);
        return { left: Math.max(6, x), top: Math.max(6, y) };
      },
      publish: (pick, request) => {
        overlayBridge.setTooltip({
          name: pick.name,
          id: pick.id,
          left: request.clientX,
          top: request.clientY,
        });
      },
      clear: () => overlayBridge.setTooltip(null),
    });
    // Compose + present the initial stack map (boot images only allowPending
    // placeholder floors; main's lazy schedule calls applyWorldImages later).
    this.rebuildStackMap();
    this.mapCanvas = document.createElement("canvas");
    this.mapCanvas.width = this.mapW;
    this.mapCanvas.height = this.mapH;
    presentPixelBuffer(this.mapCanvas, this.mapFrame!, 1);
    this.overviewCanvas = paintOverview(this.doc);

    this.mapSprite = this.stage.createSprite({
      canvas: this.mapCanvas,
      x: 0,
      y: 0,
      depth: 0,
    });
    this.animals?.destroy();
    this.animals = new OfficeAnimals(this.stage, this.fixtures);
    this.baristas?.destroy();
    this.baristas = this.compositor
      ? new OfficeBaristaLayer(
          this.stage,
          this.compositor,
          this.baristaDepthContext()!,
          baristaSpecsFromFixtures(this.fixtures)
        )
      : null;
    this.doors?.destroy();
    this.doors = new OfficeDoorLayer(this.stage, this.doc, this.fixtures);

    const worldEl = parentEl;
    this.selfLocator?.destroy();
    this.selfLocator = new SelfLocator(worldEl);
    const existingTags = worldEl.querySelector<HTMLDivElement>(".tags-layer");
    this.tagsLayer = existingTags ?? document.createElement("div");
    if (!existingTags) {
      this.tagsLayer.className = "tags-layer";
      worldEl.appendChild(this.tagsLayer);
    }

    this.overview = new OverviewLayer(worldEl as HTMLDivElement, {
      state: this.hud.state,
      regions: this.regions,
      worldToScreen: (wx, wy, out) => this.worldToScreen(wx, wy, out),
      zoom: () => this.cam.zoom,
      onCircleClick: (id) => this.hud.openAvMenu(id),
      onWheel: (deltaY, clientX, clientY) => {
        if (isTyping() || !this.canvas) return;
        const rect = this.canvas.getBoundingClientRect();
        const px = (clientX - rect.left) * (this.cam.width / rect.width);
        const py = (clientY - rect.top) * (this.cam.height / rect.height);
        this.wheelZoom(Math.exp(-deltaY * 0.0018), px, py);
      },
    });
    this.overview.setVisible(false);

    this.linkGfx = this.stage.createGraphics(2);
    this.borderGfx = this.stage.createGraphics(1);
    this.markerGfx = this.stage.createGraphics(3);
    this.dustGfx = this.stage.createGraphics(999);
    this.podDecorGfx = this.stage.createGraphics(1200);
    this.podDecorGfx.setVisible(false);

    this.cam.setBounds(0, 0, this.mapW, this.mapH);
    this.cam.roundPixels = true;

    // Input wiring.
    if (this.canvas) {
      this.inputCtrl = createSceneInput(parentEl, this.canvas, {
        getCanvas: () => this.canvas,
        getCam: () => this.cam,
        getCamPos: () => ({ x: this.camX, y: this.camY }),
        isOverviewMode: () => this.overviewMode,
        fitScale: () => this.fitScale(),
        setFollowing: (following) => {
          this.following = following;
        },
        setZoomSettle: (atMs) => {
          this.zoomSettle = atMs;
        },
        now: () => this.stage.now(),
        onInteract: () => this.hud.onInteract?.(),
        onZoomKey: (dir) => this.zoomStep(dir),
        onZoomAt: (factor, px, py, follow) => this.zoomAt(factor, px, py, follow),
        onWheelZoom: (factor, px, py) => this.wheelZoom(factor, px, py),
        onDragStart: (wx, wy, p) =>
          this.podDecorInput?.onPointerDown?.(wx, wy, p.clientX, p.clientY) ?? false,
        onDragMove: (wx, wy, p) =>
          this.podDecorInput?.onMove(wx, wy, p.clientX, p.clientY) ?? false,
        onDragEnd: (wx, wy, p) =>
          this.podDecorInput?.onPointerUp?.(wx, wy, p.clientX, p.clientY) ?? false,
        onDragCancel: () => this.podDecorInput?.onPointerCancel?.(),
        onWorldClick: (wx, wy, p) => this.handleWorldClick(wx, wy, p),
        onHover: (p) => this.updatePointerHover(p),
        onClearHover: () => this.clearPointerHover(),
        onResize: (newWidth, newHeight) => {
          const prevW = this.cam.width;
          const prevH = this.cam.height;
          if (newWidth === prevW && newHeight === prevH) return;
          if (this.canvas) {
            this.canvas.width = newWidth;
            this.canvas.height = newHeight;
          }
          this.cam.setSize(newWidth, newHeight);
          this.preserveCameraOnResize(prevW, prevH);
          if (this.ctx) this.stage.render(this.ctx, this.cam);
        },
        screenToWorld: (sx, sy) => this.screenToWorld(sx, sy),
      });
    }

    this.paintLobbyPreview();
  }

  /** Lobby background preview. */
  paintLobbyPreview(): void {
    const lobbyCanvas = document.getElementById("lobbyMap") as HTMLCanvasElement | null;
    if (!lobbyCanvas || !this.mapFrame) return;
    lobbyCanvas.width = this.mapW;
    lobbyCanvas.height = this.mapH;
    presentPixelBuffer(lobbyCanvas, this.mapFrame, 1);
  }

  /** Lazy world tiles arrive here; repaint without blocking input. */
  applyWorldImages(incoming: WorldBakedImages): { repaintMs: number; pending: boolean } {
    const t0 = performance.now();
    this.images = mergeWorldImages(this.images, incoming);
    this.podDecorInput?.onWorldImagesUpdated?.();
    this.rebuildStackMap();
    this.lastRepaintMs = performance.now() - t0;
    this.paintLobbyPreview();
    return { repaintMs: this.lastRepaintMs, pending: this.hasPendingWorld() };
  }

  hasPendingWorldTiles(): boolean { return this.hasPendingWorld(); }

  /** Asset-independent spawn/texture timing handle for smoke diagnostics. */
  performanceSnapshot(): {
    repaintMs: number;
    renderMs: number;
    propRevision: number;
    hasStackMap: boolean;
    pendingWorld: boolean;
  } {
    return { repaintMs: this.lastRepaintMs, renderMs: this.lastRenderMs, propRevision: this.propRevision, hasStackMap: !!this.composed && !!this.mapFrame, pendingWorld: this.hasPendingWorld() };
  }

  /** Animated critter/decor overlay diagnostics (idle/click/reduced-motion tests). */
  catState() { return this.animals?.catState() ?? null; }
  corgiState() { return this.animals?.corgiState() ?? null; }
  huskyState() { return this.animals?.huskyState() ?? null; }
  fountainState() { return this.animals?.fountainState() ?? null; }
  /** Espresso Bar barista NPC diagnostics (idle/greet/reduced-motion tests). */
  baristaState() { return this.baristas?.state() ?? null; }
  /** Automatic sliding-door overlay diagnostics (sensor open/close tests). */
  doorState() { return this.doors?.state() ?? null; }

  private baristaDepthContext(): BaristaDepthContext | null {
    return this.composed ? { mapW: this.mapW, mapH: this.mapH, propZ: this.propZ, propRevision: this.propRevision, wallOcclusion: this.composed.wallOcclusion, cameraDepth: this.cameraDepth } : null;
  }

  resize(w: number, h: number): void {
    const prevW = this.cam.width;
    const prevH = this.cam.height;
    const nw = Math.max(1, Math.round(w));
    const nh = Math.max(1, Math.round(h));
    if (this.canvas) {
      this.canvas.width = nw;
      this.canvas.height = nh;
    }
    this.cam.setSize(nw, nh);
    this.preserveCameraOnResize(prevW, prevH);
  }

  private get panTarget(): { x: number; y: number } | null {
    return this.inputCtrl?.panTarget ?? null;
  }

  private set panTarget(value: { x: number; y: number } | null) {
    if (this.inputCtrl) this.inputCtrl.panTarget = value;
  }

  private get panning(): boolean {
    return this.inputCtrl?.panning ?? false;
  }

  private set panning(value: boolean) {
    if (this.inputCtrl) this.inputCtrl.panning = value;
  }

  private get pinching(): boolean {
    return this.inputCtrl?.pinching ?? false;
  }

  /** Touch/pinch introspection for E2E and gestures. */
  isPinching(): boolean {
    return this.pinching;
  }

  /** Zoom snapshots for mobile pinch/perf E2E (ladder, overview, limits). */
  zoomState(): {
    zoom: number;
    fit: number;
    default: number;
    ladder: number[];
    overview: boolean;
    pinching: boolean;
  } {
    const fit = this.fitScale();
    return {
      zoom: this.cameras.main.zoom,
      fit,
      default: ZOOM_DEFAULT,
      ladder: zoomLadder(fit),
      overview: this.overviewMode,
      pinching: this.pinching,
    };
  }

  /** Boot framing: 1× default detail zoom, centred on the local Character once present. */
  private applyDefaultCamera(): void {
    const cam = this.cameras.main;
    const floor = zoomFloor(this.fitScale());
    const zoom = Math.min(ZOOM_MAX, Math.max(floor, ZOOM_DEFAULT));
    this.zoomSettle = 0;
    this.panTarget = null;
    this.panning = false;
    cam.zoom = zoom;
    this.following = true;
    this.centerCameraOn(this.controller?.x ?? this.mapW / 2, this.controller?.y ?? this.mapH / 2);
    this.syncOverviewMode();
    this.updateZoomUi();
    this.canvas?.classList.add("pannable");
  }

  private centerCameraOn(wx: number, wy: number): void {
    const cam = this.cameras.main;
    cam.centerOn(wx, wy);
    this.clampCameraScroll(cam);
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
  }

  /**
   * Viewport resize keeps the chosen zoom level and the world point at the
   * viewport centre; only reclamp against the new overview floor when needed.
   */
  private preserveCameraOnResize(previousWidth: number, previousHeight: number): void {
    const cam = this.cam;
    const prevW =
      Number.isFinite(previousWidth) && previousWidth > 0 ? previousWidth : cam.width;
    const prevH =
      Number.isFinite(previousHeight) && previousHeight > 0 ? previousHeight : cam.height;
    const centreX = cam.scrollX + prevW / 2;
    const centreY = cam.scrollY + prevH / 2;
    const floor = zoomFloor(this.fitScale());
    cam.zoom = Math.min(ZOOM_MAX, Math.max(floor, cam.zoom));
    this.zoomSettle = 0;
    this.panTarget = null;
    this.panning = false;
    this.syncOverviewMode();
    if (this.overviewMode) {
      cam.removeBounds();
    } else {
      cam.setBounds(0, 0, this.mapW, this.mapH);
    }
    cam.scrollX = centreX - cam.width / 2;
    cam.scrollY = centreY - cam.height / 2;
    this.clampCameraScroll(cam);
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    this.updateZoomUi();
    this.canvas?.classList.add("pannable");
  }

  zoomFit(): void {
    this.following = true;
    this.zoomSettle = 0;
    this.panTarget = null;
    this.panning = false;
    this.cameras.main.zoom = Math.min(ZOOM_MAX, this.fitScale());
    this.cameras.main.centerOn(this.mapW / 2, this.mapH / 2);
    this.camX = this.cameras.main.scrollX;
    this.camY = this.cameras.main.scrollY;
    this.syncOverviewMode();
    this.updateZoomUi();
  }

  /** Google-Maps-style “my position”: recenter on the local Character (same zoom). */
  goToCharacter(): void {
    const controller = this.controller;
    const x = controller?.x ?? this.hud.state.meX;
    const y = controller?.y ?? this.hud.state.meY;
    this.following = true;
    // Keep any in-flight wheel snap running: the zoom-at-centre snap preserves
    // the Character-centred view instead of freezing mid-ladder.
    this.panTarget = null;
    this.panning = false;
    this.inputCtrl?.clearGesture();
    this.canvas?.classList.remove("panning");
    this.centerCameraOn(x, y);
    if (this.overviewMode) this.overview.update();
  }

  zoomIn(): void {
    this.zoomStep(1);
  }

  zoomOut(): void {
    this.zoomStep(-1);
  }

  private zoomStep(dir: 1 | -1): void {
    const target = stepZoomLevel(this.cam.zoom, dir, zoomLadder(this.fitScale()));
    const z = this.cam.zoom;
    if (Math.abs(target - z) < 0.001) return;
    this.zoomSettle = 0;
    this.zoomAt(target / z, this.cam.width / 2, this.cam.height / 2, true);
  }

  private wheelZoom(factor: number, px: number, py: number): void {
    this.zoomAt(factor, px, py, false);
    this.zoomSettle = this.stage.now() + ZOOM_SNAP_MS;
  }

  private zoomAt(factor: number, cx: number, cy: number, follow: boolean): void {
    const cam = this.cameras.main;
    const fit = this.fitScale();
    const z = Math.max(zoomFloor(fit), Math.min(ZOOM_MAX, cam.zoom * factor));
    if (z === cam.zoom) return;
    const before = this.screenToWorld(cx, cy);
    cam.zoom = z;
    const after = this.screenToWorld(cx, cy);
    cam.scrollX -= after.x - before.x;
    cam.scrollY -= after.y - before.y;
    this.clampCameraScroll(cam);
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    this.following = follow;
    this.updateZoomUi();
  }

  private stepZoomSnap(): void {
    if (this.zoomSettle === 0) return;
    if (this.time.now < this.zoomSettle) return;
    const cam = this.cameras.main;
    const target = nearestZoomLevel(cam.zoom, zoomLadder(this.fitScale()));
    if (Math.abs(target - cam.zoom) < 0.004) {
      // Lock exactly on the ladder stop (overview floor, fit or integer level) without drifting.
      if (Math.abs(target - cam.zoom) > 0.0001) {
        const follow = this.following;
        this.zoomAt(target / cam.zoom, this.cam.width / 2, this.cam.height / 2, follow);
      }
      this.zoomSettle = 0;
      this.updateZoomUi();
      return;
    }
    cam.zoom += (target - cam.zoom) * 0.35;
    // Zooming out widens the scroll range; keep scroll/camX/camY clamped now so
    // DOM overlays see the same camera state the Canvas2D transform will draw.
    this.clampCameraScroll(cam);
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    this.updateZoomUi();
    if (Math.abs(target - cam.zoom) < 0.003) {
      const follow = this.following;
      this.zoomAt(target / cam.zoom, this.cam.width / 2, this.cam.height / 2, follow);
      this.zoomSettle = 0;
    }
  }

  /** Reflect zoom limits on the Angular dial: gray/disabled +, and gray/disabled −. */
  private updateZoomUi(): void {
    const zoom = this.cam.zoom;
    const fit = this.fitScale();
    overlayBridge.setZoomDisabled("in", zoomAtMax(zoom));
    overlayBridge.setZoomDisabled("out", zoomAtMin(zoom, fit));
  }

  private fitScale(): number {
    return Math.min(this.cam.width / this.mapW, this.cam.height / this.mapH);
  }

  private syncOverviewMode(): void {
    // Any zoom below the 1× default renders as the schematic overview.
    const overview = isOverviewZoom(this.cam.zoom);
    if (overview === this.overviewMode) return;
    this.overviewMode = overview;
    const cam = this.cam;
    if (this.mapSprite) {
      this.mapSprite.setCanvas(overview && this.overviewCanvas ? this.overviewCanvas : this.mapCanvas);
    }
    this.animals?.setOverview(overview);
    this.baristas?.setOverview(overview);
    this.doors?.setOverview(overview);
    this.syncPodSilhouetteVisibility(this.activePodSilhouetteRegion, true);
    this.overview.setVisible(overview);
    this.tagsLayer.style.display = overview ? "none" : "";
    for (const av of this.avatars.values()) av.sprite.setVisible(!overview);
    if (overview) {
      cam.removeBounds();
      // Glide to a centred whole-map view on entry; dragging cancels this by
      // replacing panTarget in the pointer handler.
      this.panTarget = overviewCenterScroll(this.cam.width, this.cam.height, this.mapW, this.mapH);
      this.panning = false;
      this.canvas?.classList.remove("panning");
      this.clearPointerHover();
    } else {
      cam.setBounds(0, 0, this.mapW, this.mapH);
      this.panTarget = null;
      this.following = true;
      this.canvas?.classList.remove("panning");
      this.clampCameraScroll(cam);
    }
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    this.canvas?.classList.add("pannable");
  }

  // Character views.

  private makeCharacterCanvas(): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    imageData: ImageData;
  } {
    const canvas = document.createElement("canvas");
    canvas.width = CHAR_W;
    canvas.height = CHAR_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(OFFICE_ERRORS.characterCanvasContext);
    const imageData = ctx.createImageData(CHAR_W, CHAR_H);
    return { canvas, ctx, imageData };
  }

  addAvatar(id: string, name: string, hue: string, x: number, y: number, styleKey: string): void {
    if (this.avatars.has(id)) return;
    const look = lookForStyle(styleKey);
    const lookKey = characterLookKey(look);
    const tex = this.makeCharacterCanvas();
    const sprite = this.stage.createSprite({
      canvas: tex.canvas,
      x: 0,
      y: 0,
      depth: 1000,
      visible: !this.overviewMode,
    });

    const tag = document.createElement("div");
    tag.className = "avatar-tag";
    tag.dataset.speaking = "false";
    tag.innerHTML =
      `<span class="dot"></span><span class="nm"></span>` +
      `<span class="badges">` +
      `<span class="badge mic off" role="img" aria-label="${OFFICE_LABELS.micOff}" title="${OFFICE_LABELS.microphone}">${ICON_MIC_OFF}</span>` +
      `<span class="badge share off" role="img" aria-label="${OFFICE_LABELS.notSharingScreen}" title="${OFFICE_LABELS.sharingScreen}">${ICON_SHARE}</span>` +
      `</span>`;
    (tag.querySelector(".nm") as HTMLSpanElement).textContent = name;
    const hueHex = hslToHex(hue);
    tag.style.setProperty("--hue", hueHex);
    tag.style.setProperty("--glow", hexToGlow(hueHex));
    this.tagsLayer.appendChild(tag);

    const badges = tag.querySelectorAll<HTMLElement>(".badge");

    const isLocal = id === this.hud.state.meId;
    if (isLocal) {
      tag.tabIndex = -1;
      tag.setAttribute("aria-label", OFFICE_LABELS.avatarSelfAria(name));
    } else {
      // Neighbours are keyboard-focusable proxy buttons even when the
      // canvas itself is not; Enter/Space opens the same avatar menu.
      tag.tabIndex = 0;
      tag.setAttribute("role", "button");
      tag.setAttribute("aria-label", OFFICE_LABELS.avatarPeerAria(name));
      tag.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.hud.openAvMenu(id);
        }
      });
      tag.addEventListener("click", (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        this.hud.openAvMenu(id);
      });
    }
    let controller: CharacterController | null = null;
    if (isLocal) {
      controller = new CharacterController(
        {
          walls: this.walls,
          nav: this.nav,
          seats: this.seats,
          mapWidth: this.mapW,
          mapHeight: this.mapH,
          minX: this.minX,
          maxX: this.maxX,
          minY: this.minY,
          maxY: this.maxY,
        },
        {
          x,
          y,
          reducedMotion: () => this.reducedMotion,
        }
      );
      this.controller = controller;
      this.lastNotifiedSeat = null;
      this.following = true;
      if (!this.overviewMode) this.centerCameraOn(x, y);
    }
    const remote: RemoteState | null = isLocal
      ? null
      : {
          x,
          y,
          targetX: x,
          targetY: y,
          dir: "S",
          moving: false,
          running: false,
          walkPhase: 0,
          seat: null,
        };

    const view: CharacterView = {
      id,
      name,
      hue,
      look,
      lookKey,
      style: styleKey,
      isLocal,
      controller,
      remote,
      sprite,
      canvas: tex.canvas,
      ctx: tex.ctx,
      imageData: tex.imageData,
      tag,
      micBadge: badges[0],
      shareBadge: badges[1],
      wireDir: "right",
      spec: new MutableCharacterRenderSpec(),
      pose: {
        x,
        y,
        dir: "S",
        moving: false,
        walkPhase: 0,
        seated: null,
        glideT: null,
      },
      lastSeen: 0,
      mic: false,
      share: false,
      culled: false,
      dirtyWhileCulled: false,
    };
    this.avatars.set(id, view);
    if (remote) this.remoteInterp.seed(id, x, y);
    syncAvatarTag(view, name, hue, id === this.hud.state.meId);
    this.renderCharacterView(view, true);
  }

  private directionFromWire(dir: WireFacing): CharacterDir {
    return dir === "left" ? "W" : "E";
  }

  updateAvatarMotion(
    id: string,
    x: number,
    y: number,
    dir: WireFacing,
    run: boolean,
    motion: "stand" | "walk",
    seatId?: string | null
  ): void {
    const view = this.avatars.get(id);
    if (!view) return;
    if (view.controller) {
      // Server-authoritative resync for the local Character (rejections/joins).
      // Reconcile a rejected/changed seat with the authoritative seat
      // before positioning so a rejected seat rolls back to standing.
      if (seatId !== undefined) {
        const wantedSeat = seatId ? this.seats?.byId.get(seatId) ?? null : null;
        const currentId = view.controller.seated?.id ?? null;
        if ((wantedSeat?.id ?? null) !== currentId) {
          if (!wantedSeat) {
            if (view.controller.isSeated) view.controller.standUp();
          } else {
            view.controller.sitOn(wantedSeat);
          }
        }
        this.lastNotifiedSeat = view.controller.seated?.id ?? null;
      }
      view.controller.syncAuthoritativePosition(x, y);
      view.wireDir = dir;
      this.syncLocalStateFromController();
      this.renderCharacterView(view, true);
      return;
    }
    if (!view.remote) return;
    const r = view.remote;
    const dx = x - r.targetX;
    const dy = y - r.targetY;
    const dist = Math.hypot(dx, dy);
    if (dist > 0.1) {
      r.dir = chooseCharacterDirection(dx, dy, r.dir);
    } else if (dir !== view.wireDir && (r.dir === "E" || r.dir === "W" || !r.moving)) {
      r.dir = this.directionFromWire(dir);
    }
    r.targetX = x;
    r.targetY = y;
    r.moving = motion === "walk";
    r.running = run;
    r.seat = seatId ? this.seats?.byId.get(seatId) ?? null : null;
    if (!r.moving) r.walkPhase = 0;
    view.wireDir = dir;
    view.lastSeen = this.time.now;
    // Feed the authoritative target into the 60 fps glide. On a snap/initial
    // frame the displayed point updates immediately; otherwise the update
    // loop advances it every frame.
    this.remoteInterp.push(id, x, y, this.time.now, { moving: r.moving });
    this.remoteInterp.sampleInto(id, this.time.now, this.remoteSample);
    r.x = this.remoteSample.x;
    r.y = this.remoteSample.y;
    this.renderCharacterView(view);
  }

  /** Forward local sit/stand transitions as explicit seat move frames. */
  private notifyLocalSeat(): void {
    const c = this.controller;
    if (!c) return;
    const seatId = c.seated?.id ?? null;
    if (seatId === this.lastNotifiedSeat) return;
    this.lastNotifiedSeat = seatId;
    const dir = wireFacingForCharacter(c.dir, this.hud.state.meFacing);
    this.hud.onSeat?.(seatId, c.networkX, c.networkY, dir, false);
  }

  private syncLocalStateFromController(): void {
    const c = this.controller;
    if (!c) return;
    const st = this.hud.state;
    st.meX = c.networkX;
    st.meY = c.networkY;
  }

  private remoteWalkAdvance(dt: number): void {
    for (const view of this.avatars.values()) {
      const r = view.remote;
      if (!r || !r.moving) continue;
      r.walkPhase += dt * (r.running ? 14 : 9);
    }
  }

  /** Advance interpolated remote display positions in place (zero alloc). */
  private advanceRemoteInterpolation(): void {
    const out = this.remoteSample;
    for (const view of this.avatars.values()) {
      const r = view.remote;
      if (!r) continue;
      if (!this.remoteInterp.sampleInto(view.id, this.time.now, out)) continue;
      if (r.x !== out.x || r.y !== out.y) {
        r.x = out.x;
        r.y = out.y;
      }
    }
  }

  /** Fill the per-view reusable pose object in place (no per-frame object). */
  private renderCharacterView(view: CharacterView, force = false): void {
    renderAvatarView(this.avatarRenderHost, view, force);
  }

  private settleStale(): void {
    const now = this.time.now;
    const meId = this.hud.state.meId;
    for (const view of this.avatars.values()) {
      if (view.id === meId || !view.remote) continue;
      if (!settleDue(now, view.lastSeen, view.remote.moving ? "walk" : "stand", SETTLE_MS)) continue;
      view.remote.moving = false;
      view.remote.running = false;
      view.remote.walkPhase = 0;
      this.renderCharacterView(view, true);
    }
  }

  removeAvatar(id: string): void {
    const view = this.avatars.get(id);
    if (!view) return;
    view.sprite.destroy();
    view.tag.remove();
    this.overlayPool.remove(`tag:${id}`);
    this.viewStore.remove(id);
    this.remoteInterp.remove(id);
    this.avatars.delete(id);
    if (view.isLocal) this.controller = null;
  }


  // Per-frame world updates.
  update(_time: number, delta: number): void {
    const t0 = performance.now();
    this.frameCount++;
    const dt = Math.min(delta / 1000, 0.05);
    this.syncOverviewMode();
    this.settleStale();
    this.remoteWalkAdvance(dt);
    this.advanceRemoteInterpolation();
    if (this.runningHome) {
      // The run-home jog is interruptible by any movement key; the
      // controller takes over on the next frame instead of ignoring input.
      const typing = isTyping();
      const inp = this.inputCtrl?.input;
      const keyDown =
        !typing &&
        !!inp &&
        (inp.isDown("RIGHT") ||
          inp.isDown("D") ||
          inp.isDown("LEFT") ||
          inp.isDown("A") ||
          inp.isDown("DOWN") ||
          inp.isDown("S") ||
          inp.isDown("UP") ||
          inp.isDown("W"));
      const stickDown = !typing && (this.virtualDx !== 0 || this.virtualDy !== 0);
      if (keyDown || stickDown) this.cancelRunHome();
      else this.stepJog(dt);
    }
    if (!this.runningHome) this.stepMovement(dt);
    for (const view of this.avatars.values()) this.renderCharacterView(view);
    this.stepPan(dt);
    this.stepZoomSnap();
    // Edge bubble when my Character is outside the viewport (overview or pan).
    updateSelfLocatorOverlay(
      this.selfLocator,
      this.hud.state,
      this,
      this.screenScratch,
      this.cam.width,
      this.cam.height
    );
    // Project DOM overlays after every camera write/clamp so tags and
    // plaques match the exact transform CanvasStage will draw this frame.
    updateAvatarTagOverlays(
      this.overviewMode,
      this.cam.width,
      this.cam.height,
      this.avatars,
      this.overlayPool,
      this.overlayViewport,
      this.screenScratch,
      this.tagPlacement,
      this
    );
    this.plaques = updateRegionPlaques(
      this.plaques,
      this.regionsById,
      this.overlayPool,
      this.overlayViewport,
      this.plaquePlacement,
      this.screenScratch,
      this.cam.width,
      this.cam.height,
      this
    );
    this.runDust.step(dt);
    this.animals?.step(this.time.now, this.overviewMode, this.reducedMotion);
    const baristaDepth = this.baristaDepthContext();
    if (baristaDepth) this.baristas?.step(this.time.now, this.overviewMode, this.reducedMotion, baristaDepth);
    this.doors?.step(this.time.now, this.overviewMode, this.reducedMotion, this.avatars.values());
    drawRunDustOverlay(
      this.dustGfx,
      this.overviewMode,
      this.composed,
      this.runDust,
      this.mapW,
      this.mapH,
      this.propZ,
      this.dustScratch
    );
    drawConversationHaloOverlay(
      this.linkGfx,
      this.hud.state,
      this.avatars,
      this.overviewMode,
      this.time.now,
      this.haloCache,
      this.reducedMotion
    );
    this.drawRegionBorder();
    drawTargetMarkerOverlay(this.markerGfx, this.hoveredSeat, this.controller);
    if (this.podDecorGhost) {
      drawScenePodGhost(this.podDecorGfx, this.podDecorGhost, this.overviewMode);
      this.syncPodDecorProjection();
    }
    if (this.overviewMode) {
      this.overview.update();
    }
    this.lastRenderMs = performance.now() - t0;
  }

  /** Local movement/click-to-walk/seating step (CharacterController). */
  private stepMovement(dt: number): void {
    const st = this.hud.state;
    const ctrl = this.controller;
    if (!ctrl) return;
    if (this.movementPinned) return;
    const typing = isTyping();
    const inp = this.inputCtrl?.input;
    const keyDx =
      (!typing && inp && (inp.isDown("RIGHT") || inp.isDown("D")) ? 1 : 0) -
      (!typing && inp && (inp.isDown("LEFT") || inp.isDown("A")) ? 1 : 0);
    const keyDy =
      (!typing && inp && (inp.isDown("DOWN") || inp.isDown("S")) ? 1 : 0) -
      (!typing && inp && (inp.isDown("UP") || inp.isDown("W")) ? 1 : 0);
    const hasKey = keyDx !== 0 || keyDy !== 0;
    const vx = typing ? 0 : this.virtualDx;
    const vy = typing ? 0 : this.virtualDy;
    const dx = hasKey ? keyDx : vx;
    const dy = hasKey ? keyDy : vy;
    const run = (dx !== 0 || dy !== 0) && (hasKey ? !!inp?.isDown("SHIFT") : this.virtualRun);
    const prevNetX = ctrl.networkX;
    const prevNetY = ctrl.networkY;
    const res = ctrl.step(dt * 1000, { dx, dy, run }, { allowAutoSit: true });
    const netX = ctrl.networkX;
    const netY = ctrl.networkY;
    const wireDir = wireFacingForCharacter(ctrl.dir, st.meFacing);

    if (res.warped) {
      st.meX = netX; st.meY = netY; st.meFacing = wireDir; st.meRun = false;
      this.localWasMoving = false;
      this.runDust.resetCadence();
      this.hud.onWarp?.(netX, netY, wireDir);
      this.hud.regionSign?.();
      this.panTarget = null; this.following = true;
    } else if (res.moved) {
      // The local simulation owns state while walking; server echoes for self
      // reconcile through updateAvatarMotion, never per idle frame.
      st.meX = netX;
      st.meY = netY;
      st.meFacing = wireDir;
      st.meRun = run && res.moving;
      this.localWasMoving = true;
      this.hud.onMove(netX, netY, wireDir, run);
      // Door/Zone cues + mic/share unlocks react on the local move tick, not
      // only after stopping (fingerprinted; cheap when unchanged).
      this.hud.regionSign?.();
      if (run) {
        const stepDist = Math.hypot(netX - prevNetX, netY - prevNetY);
        this.runDust.emit(ctrl.x, ctrl.y, dx, dy, dt * 1000, {
          reducedMotion: this.reducedMotion,
          distancePx: stepDist,
        });
      } else {
        this.runDust.resetCadence();
      }
      this.panTarget = null;
      this.following = true;
    } else if (res.stoodUp) {
      this.runDust.resetCadence();
      if (this.localWasMoving && !res.moving) {
        st.meX = netX;
        st.meY = netY;
        this.hud.onSettled(netX, netY);
        this.localWasMoving = false;
      } else if (netX !== prevNetX || netY !== prevNetY) {
        st.meX = netX;
        st.meY = netY;
        st.meFacing = wireDir;
        this.hud.onSettled(netX, netY);
      }
    } else if (this.localWasMoving && !res.moving) {
      this.runDust.resetCadence();
      st.meX = netX;
      st.meY = netY;
      st.meFacing = wireDir;
      st.meRun = false;
      this.hud.onSettled(netX, netY);
      this.localWasMoving = false;
    }

    if (res.satDown) {
      this.hud.characterCue?.(OFFICE_STATUS.sittingOn(res.satDown.label));
    }
    if (res.stoodUp) {
      this.hud.characterCue?.(OFFICE_STATUS.standingUp);
    }
    // Glide finished no extra cue; the sit cue already announced entry.
    this.notifyLocalSeat();

    // Camera follows the local Character (visual position, seated included).
    if (this.following && !this.overviewMode) {
      const cam = this.cameras.main;
      const targetX = ctrl.x;
      const targetY = ctrl.y;
      const wantX = targetX - this.cam.width / 2;
      const wantY = targetY - this.cam.height / 2;
      const f = res.warped ? 1 : 1 - Math.exp(-dt * (res.moving ? 14 : 6));
      cam.scrollX += (wantX - cam.scrollX) * f;
      cam.scrollY += (wantY - cam.scrollY) * f;
      this.clampCameraScroll(cam);
      this.camX = cam.scrollX;
      this.camY = cam.scrollY;
    }
  }

  // Click-to-walk, seating, pick and tooltip.

  private handleWorldClick(wx: number, wy: number, p: CanvasPointerEvent): void {
    if (this.podDecorInput?.onClick(wx, wy)) return;
    if (!this.controller || !this.seats) return;
    if (this.runningHome) this.cancelRunHome();
    const pick = this.pickAt(wx, wy);
    if (pick?.kind === "character") {
      if (!pick.isLocal && pick.participantId) this.hud.openAvMenu(pick.participantId);
      return;
    }
    if (pick?.kind === "npc" && this.baristas) {
      const baristaDepth = this.baristaDepthContext();
      const cue = baristaDepth && this.baristas.triggerGreet(pick.id, this.time.now, this.reducedMotion, baristaDepth);
      if (cue) this.hud.characterCue?.(cue);
      return;
    }
    const petCue = this.animals?.click(
      wx,
      wy,
      this.time.now,
      this.reducedMotion,
      pick
    );
    if (petCue) {
      this.hud.characterCue?.(petCue);
      return;
    }
    if (this.movementPinned) return;
    const seat = this.seats.atPoint(wx, wy, 1);
    const wasSeated = this.controller.isSeated;
    if (seat) {
      this.controller.clickSeat(seat);
      if (wasSeated && !this.controller.isSeated) this.hud.characterCue?.(OFFICE_STATUS.standingUp);
      else if (this.controller.getTarget())
        this.hud.characterCue?.(OFFICE_STATUS.headingTo(seat.label));
      else if (this.controller.isSeated)
        this.hud.characterCue?.(OFFICE_STATUS.sittingOn(seat.label));
    } else {
      const ok = this.controller.clickFloor(wx, wy);
      if (wasSeated) {
        if (ok) this.hud.characterCue?.(OFFICE_STATUS.standingUp);
        else this.hud.characterCue?.(OFFICE_STATUS.standingUp);
      }
    }
    this.syncLocalStateFromController();
    this.notifyLocalSeat();
    this.localWasMoving = false;
    const ne = p.event as MouseEvent | undefined;
    if (this.namesEnabled && ne) {
      this.requestTooltip(wx, wy, ne.clientX, ne.clientY);
    }
  }

  /** Pixel-accurate pick at a native map coordinate: props (stage z-buffer)
   * plus layered Character cells by depth, matching the renderer's occlusion. */
  pickAt(wx: number, wy: number): OfficePick | null {
    return pickOfficeEntity({
      composed: this.composed,
      overviewMode: this.overviewMode,
      mapW: this.mapW,
      mapH: this.mapH,
      wx,
      wy,
      propsById: this.propsById,
      baristas: this.baristas,
      baristaDepth: this.baristas ? this.baristaDepthContext() : null,
      compositor: this.compositor,
      avatars: this.avatars,
    });
  }

  /** Convenience for tests/tooltips at screen-independent map coordinates. */
  pickAtWorld(wx: number, wy: number): OfficePick | null {
    return this.pickAt(wx, wy);
  }

  toggleObjectNames(): boolean {
    this.setObjectNames(!this.namesEnabled);
    return this.namesEnabled;
  }

  setObjectNames(enabled: boolean): void {
    this.namesEnabled = enabled;
    if (!enabled) this.hideTooltip();
  }

  objectNamesEnabled(): boolean {
    return this.namesEnabled;
  }

  /** Accidental share-exit guard: freeze local movement/click-walk
   * (camera pan/zoom and menus still work) while pinned during a share. */
  setMovementPinned(pinned: boolean): void {
    this.movementPinned = pinned;
    if (!pinned) return;
    if (this.runningHome) this.cancelRunHome();
    this.controller?.cancelMovement();
    this.syncLocalStateFromController();
    this.localWasMoving = false;
  }

  /** Normalized analog stick intent (0/0 stops). Keyboard still wins. */
  setVirtualInput(dx: number, dy: number, run: boolean): void {
    const magnitude = Number.isFinite(dx) && Number.isFinite(dy) ? Math.hypot(dx, dy) : 0;
    if (magnitude <= 1e-6) {
      this.virtualDx = 0;
      this.virtualDy = 0;
      this.virtualRun = false;
      return;
    }
    const scale = magnitude > 1 ? 1 / magnitude : 1;
    this.virtualDx = dx * scale;
    this.virtualDy = dy * scale;
    this.virtualRun = !!run && magnitude > 1e-6;
  }

  private updatePointerHover(p: CanvasPointerEvent): void {
    if (!this.seats || !this.canvas) return;
    const w = this.screenToWorld(p.x, p.y);
    if (this.podDecorInput?.onMove(w.x, w.y, p.clientX, p.clientY)) {
      this.hoveredSeat = null;
      this.hideTooltip();
      return;
    }
    const region = regionOf(this.regions, w.x, w.y)?.id ?? null;
    this.hud.hoverRegion?.(region);
    const seat = this.seats.atPoint(w.x, w.y, 1);
    this.hoveredSeat = seat ?? null;
    this.canvas.classList.toggle("seat-hover", !!seat);
    this.animals?.syncHover(this.canvas, !!seat, w.x, w.y);
    const baristaDepth = this.baristaDepthContext();
    if (this.baristas && baristaDepth) this.baristas.syncHover(this.canvas, !!seat, w.x, w.y, baristaDepth);
    if (!this.namesEnabled) {
      this.hideTooltip();
      return;
    }
    const ne = p.event as MouseEvent | undefined;
    const rect = this.canvas.getBoundingClientRect();
    const cx = ne?.clientX ?? rect.left + p.x * (rect.width / this.cam.width);
    const cy = ne?.clientY ?? rect.top + p.y * (rect.height / this.cam.height);
    this.requestTooltip(w.x, w.y, cx, cy);
  }

  private clearPointerHover(): void {
    this.hoveredSeat = null;
    this.canvas?.classList.remove("seat-hover");
    this.animals?.clearHover(this.canvas ?? null);
    this.baristas?.clearHover(this.canvas ?? null);
    this.hud.hoverRegion?.(null);
    this.hideTooltip();
  }

  /** Coalesce hover picks on the next animation frame (cached + suppressed). */
  private requestTooltip(wx: number, wy: number, clientX: number, clientY: number): void {
    this.hoverScheduler?.request({ wx, wy, clientX, clientY });
  }

  private hideTooltip(): void {
    if (this.hoverScheduler) {
      this.hoverScheduler.cancel();
    } else {
      overlayBridge.setTooltip(null);
    }
  }

  // Run-home.
  runHomeTo(rt: Room): boolean {
    const spot = homeSpot(this.walls, rt);
    return this.startRunHome(spot.x, spot.y);
  }

  private cancelRunHome(): void {
    if (!this.runningHome) return;
    this.runningHome = false;
    this.jogPlan = null;
    this.jogTarget = null;
    this.jogWp = 0;
    this.jogStuck = 0;
    this.jogElapsedMs = 0;
    this.localWasMoving = false;
    this.runDust.resetCadence();
    this.hud.onRunHomeEnd();
  }

  startRunHome(toX: number, toY: number): boolean {
    const st = this.hud.state;
    if (this.runningHome || this.movementPinned) return false;
    if (this.controller) {
      if (this.controller.isSeated) this.controller.standUp();
      this.controller.cancelMovement();
      this.syncLocalStateFromController();
      this.notifyLocalSeat();
    }
    const plan = planRunHome(this.nav, this.walls, st.meX, st.meY, toX, toY);
    this.runningHome = true;
    this.jogPlan = plan;
    this.jogWp = 0;
    this.jogStuck = 0;
    this.jogElapsedMs = 0;
    this.jogTarget = { x: toX, y: toY };
    this.localWasMoving = true;
    this.hud.onRunHomeStart();
    return true;
  }

  /** Server-authoritative fallback teleport for a blocked/overdue run home. */
  private warpRunHome(): void {
    const target = this.jogTarget;
    if (!target) { this.cancelRunHome(); return; }
    const st = this.hud.state;
    const dir: WireFacing = target.x >= st.meX ? "right" : "left";
    st.meX = target.x; st.meY = target.y; st.meFacing = dir; st.meRun = false;
    this.runningHome = false; this.jogPlan = null; this.jogTarget = null;
    this.jogWp = 0; this.jogStuck = 0; this.jogElapsedMs = 0; this.localWasMoving = false;
    this.runDust.resetCadence();
    this.controller?.driveKinematic(target.x, target.y, "S", false, false, 0);
    this.hud.onWarp?.(target.x, target.y, dir);
    this.hud.regionSign?.();
    this.hud.onRunHomeEnd();
    this.following = true; this.panTarget = null;
    if (!this.overviewMode) {
      const cam = this.cameras.main;
      cam.scrollX = target.x - cam.width / 2; cam.scrollY = target.y - cam.height / 2;
      this.clampCameraScroll(cam);
      this.camX = cam.scrollX; this.camY = cam.scrollY;
    }
  }

  private stepJog(dt: number): void {
    const st = this.hud.state;
    const plan = this.jogPlan;
    this.jogElapsedMs += dt * 1000;
    if (!plan) {
      // No route to the pod (e.g. doorway decor blocked it): wait for the
      // 10-second fallback window, then warp home.
      if (this.jogElapsedMs >= CHARACTER_WARP_TIMEOUT_MS) this.warpRunHome();
      return;
    }
    const prevX = st.meX;
    const prevY = st.meY;
    const r = stepRunHome(this.walls, plan, st.meX, st.meY, this.jogWp, this.jogStuck, dt);
    if (!r.done && this.jogElapsedMs >= CHARACTER_WARP_TIMEOUT_MS) { this.warpRunHome(); return; }
    st.meX = r.x;
    st.meY = r.y;
    this.jogWp = r.wp;
    this.jogStuck = r.stuck;
    const dir: WireFacing = r.dir ?? st.meFacing;
    const cdir: CharacterDir =
      dir === "left" ? "W" : dir === "right" ? "E" : this.controller?.dir ?? "S";
    if (!r.done) {
      st.meFacing = dir;
      st.meRun = true;
      this.controller?.driveKinematic(r.x, r.y, cdir, true, true, dt * 1000);
      this.hud.onMove(st.meX, st.meY, dir, true);
      this.hud.regionSign?.();
      const jogDx = r.x - prevX;
      const jogDy = r.y - prevY;
      this.runDust.emit(r.x, r.y, jogDx, jogDy, dt * 1000, {
        reducedMotion: this.reducedMotion,
        distancePx: Math.hypot(jogDx, jogDy),
      });
    } else {
      st.meRun = false;
      st.meFacing = dir;
      this.runningHome = false;
      this.jogPlan = null;
      this.runDust.resetCadence();
      this.controller?.driveKinematic(r.x, r.y, "S", false, false, dt * 1000);
      this.hud.onMove(st.meX, st.meY, dir, false);
      this.hud.onRunHomeEnd();
      this.localWasMoving = false;
    }
    this.following = true;
    this.panTarget = null;
    // Follow the jogging local Character.
    if (this.following && !this.overviewMode) {
      const cam = this.cam;
      const wantX = st.meX - cam.width / 2;
      const wantY = st.meY - cam.height / 2;
      const f = 1 - Math.exp(-dt * 14);
      cam.scrollX += (wantX - cam.scrollX) * f;
      cam.scrollY += (wantY - cam.scrollY) * f;
      this.clampCameraScroll(cam);
      this.camX = cam.scrollX;
      this.camY = cam.scrollY;
    }
  }

  private drawRegionBorder(): void {
    const g = this.borderGfx;
    g.clear();
    const st = this.hud.state;
    const meId = st.meId;
    if (!meId) return;
    const rg = regionOf(this.regions, st.meX, st.meY);
    this.syncPodSilhouetteVisibility(rg?.id ?? null);
    const inCall = rg !== null && (st.scopeOf.get(meId)?.size ?? 0) > 0;
    if (rg) {
      const rx = rg.x - 8;
      const ry = rg.y - 8;
      const rw = rg.w + 16;
      const rh = rg.h + 16;
      if (rg.kind !== "open" && !this.overviewMode) {
        g.fillStyle(0x1b2735, 0.18);
        if (ry > 0) g.fillRect(0, 0, this.mapW, ry);
        const bottomY = ry + rh;
        if (bottomY < this.mapH) g.fillRect(0, bottomY, this.mapW, this.mapH - bottomY);
        if (rx > 0) g.fillRect(0, ry, rx, rh);
        const rightX = rx + rw;
        if (rightX < this.mapW) g.fillRect(rightX, ry, this.mapW - rightX, rh);
      }
      const t = this.stage.now() / 1000;
      const breath = 0.5 + (this.reducedMotion ? 0 : (Math.sin(t * 2) + 1) * 0.25);
      g.lineStyle(2, 0x7c9a6d, inCall ? breath : 0.45);
      g.strokeRect(rx, ry, rw, rh);
    }
  }

  private clampCameraScroll(cam: ViewportCamera): void {
    projectClampCamera(cam, this.overviewMode, this.mapW, this.mapH);
  }

  worldToScreen(
    wx: number,
    wy: number,
    out?: { x: number; y: number }
  ): { x: number; y: number } {
    return projectWorldToScreen(this.cam, wx, wy, out);
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return projectScreenToWorld(this.cam, sx, sy);
  }

  cameraToWorld(clientX: number, clientY: number): { x: number; y: number } {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    const px = (clientX - rect.left) * (this.cam.width / rect.width);
    const py = (clientY - rect.top) * (this.cam.height / rect.height);
    return this.screenToWorld(px, py);
  }

  /** Canvas page-coordinate point for a native map point (smoke screenshots /
   * pointer hover verification). */
  clientPointForWorld(wx: number, wy: number): { x: number; y: number } {
    return projectClientPoint(
      this.cam,
      this.canvas!.getBoundingClientRect(),
      this.cam.width,
      this.cam.height,
      wx,
      wy
    );
  }

  /** Test/smoke helper: frame a map point at an integer zoom without walking. */
  debugFocus(wx: number, wy: number, zoom: number): boolean {
    const cam = this.cameras.main;
    if (!snapCameraFocus(cam, wx, wy, zoom, this.fitScale(), ZOOM_MAX)) return false;
    this.following = false;
    this.zoomSettle = 0;
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    this.syncOverviewMode();
    this.following = false;
    this.panTarget = null;
    this.panning = false;
    this.updateZoomUi();
    return true;
  }

  /** Test/smoke helper: place the local Character at a specific map spot and
   * centre the camera there for screenshots (bypasses collision deliberately). */
  debugStageAt(wx: number, wy: number, dir?: CharacterDir): void {
    const c = this.controller;
    if (!c) return;
    c.driveKinematic(wx, wy, dir ?? "S", false, false, 0);
    this.syncLocalStateFromController();
    // Stop auto-sit from stealing staged depth screenshots if near a seat.
    c.resetIdle();
    this.following = true;
  }

  private stepPan(dt: number): void {
    if (!this.panTarget) return;
    const cam = this.cam;
    const arrived = stepCameraPan(cam, this.panTarget, dt, this.overviewMode, this.mapW, this.mapH);
    this.camX = cam.scrollX;
    this.camY = cam.scrollY;
    if (arrived) this.panTarget = null;
  }

  avatarScreenPos(id: string): { x: number; y: number } | null {
    const view = this.avatars.get(id);
    if (!view || !view.spec || !view.pose) return null;
    const pose = view.pose;
    const x = pose.seated ? pose.seated.sx : pose.x;
    const y = pose.seated ? pose.seated.sy : pose.y;
    return this.worldToScreen(x, y);
  }

  avatarTag(id: string): HTMLElement | null {
    return this.avatars.get(id)?.tag ?? null;
  }

  setPeerMedia(id: string, mic: boolean, share: boolean): void {
    const view = this.avatars.get(id);
    if (view) setPeerMediaView(view, mic, share);
  }

  /** Speaking indicator: sage outline on the tag + accessible title. */
  setPeerSpeaking(id: string, speaking: boolean): void {
    const view = this.avatars.get(id);
    if (view) setPeerSpeakingView(view, speaking);
  }

  /** Swap the local/remote Character look (encoded style token or legacy key). */
  setAvatarStyle(id: string, style: string): void {
    const view = this.avatars.get(id);
    if (!view) return;
    const look = lookForStyle(style);
    const key = characterLookKey(look);
    if (key === view.lookKey) return;
    view.style = style;
    view.look = look;
    view.lookKey = key;
    this.viewStore.invalidate(id);
    this.renderCharacterView(view, true);
  }

  setAvatarName(id: string, name: string): void {
    const view = this.avatars.get(id);
    if (view) setAvatarNameView(view, name);
  }

  setAvatarHue(id: string, hue: string): void {
    const view = this.avatars.get(id);
    if (view) setAvatarHueView(view, hue);
  }

  setPeerInCall(id: string, inCall: boolean, viaRegion: boolean): void {
    const view = this.avatars.get(id);
    if (view) setPeerInCallView(view, inCall, viaRegion);
  }

  /**
   * Tear down scene-owned DOM/sprite/listener/pool state. Main singletons
   * (world host, PNG assets) stay owned by their hosts.
   */
  private teardownWorld(): void {
    if (this.worldTornDown) return;
    this.worldTornDown = true;
    this.hoverScheduler?.cancel();
    this.hoverScheduler = null;
    this.animals?.destroy();
    this.animals = null;
    this.baristas?.destroy();
    this.baristas = null;
    this.doors?.destroy();
    this.doors = null;
    this.clearMotionPreference();
    this.selfLocator?.destroy();
    this.selfLocator = null;
    this.overlayPool.clear();
    this.remoteInterp.clear();
    this.viewStore.clear();
    this.regionsById.clear();
    this.regions = [];
    this.wallRowCache.clear();
    this.dustScratch.wallRows.clear();
    this.dustScratch.spans.length = 0;
    this.haloCache.points.length = 0;
    this.haloCache.visited.length = 0;
    this.haloCache.queue.length = 0;
    this.haloCache.clusters.length = 0;
    this.haloCache.centroids.length = 0;
    this.haloCache.edges.length = 0;
    this.haloCache.clusterCount = 0;
    this.haloCache.edgeCount = 0;
    this.overview?.destroy();
    this.plaques = null;
    for (const view of this.avatars.values()) {
      view.sprite.destroy();
      view.tag.remove();
    }
    this.avatars.clear();
    for (const entry of this.podSilhouettes.values()) entry.sprite.destroy();
    this.podSilhouettes.clear();
    this.activePodSilhouetteRegion = null;
    this.controller = null;
    this.mapSprite?.destroy();
    this.mapSprite = null;
    this.overviewCanvas = null;
  }

  /** Primitive frame-update time getter (allocation-free for perf probes). */
  lastUpdateMs(): number {
    return this.lastRenderMs;
  }

  /** Hot-path allocation + cache counters for the 100-avatar perf gates. */
  allocationStats(): AllocationStatsSnapshot {
    return readAllocationStats({
      frames: this.frameCount,
      updateMs: this.lastRenderMs,
      viewStore: this.viewStore,
      shadowSampler: this.shadowSampler,
      overlayPool: this.overlayPool,
      remoteInterp: this.remoteInterp,
      hoverScheduler: this.hoverScheduler,
      compositor: this.compositor,
    });
  }

  // Debug / inspection surface for smoke scripts.

  auditMap() {
    return readAuditMap(this.mapFrame);
  }

  characterState(): CharacterStateSnapshot | null {
    return readCharacterState(this.controller);
  }

  characterLook(id?: string): CharacterLook | null {
    const target = id ?? this.hud.state.meId ?? "";
    return this.avatars.get(target)?.look ?? null;
  }

  debugSeatPoint(seatId: string): SeatFixture | null {
    return this.seats?.byId.get(seatId) ?? null;
  }

  private readonly syncDebugController = (): void => {
    this.syncLocalStateFromController();
    this.notifyLocalSeat();
  };

  /** Test/smoke helper: place the local Character at a free spot and stop. */
  debugPlaceCharacter(x: number, y: number, dir?: CharacterDir): boolean {
    return runDebugPlaceCharacter(this.controller, !!this.composed, x, y, dir, this.syncDebugController);
  }

  /** Test/smoke helper: directly trigger a seat click flow (bypassing pixel click). */
  debugClickSeat(seatId: string): boolean {
    const seat = this.seats?.byId.get(seatId);
    return runDebugAction(this.controller, !!seat, () => this.controller!.clickSeat(seat!), this.syncDebugController);
  }

  /** Test/smoke helper: deterministic walk-to-point (same path planner as a click). */
  debugClickFloor(x: number, y: number): boolean {
    return runDebugAction(this.controller, true, () => this.controller!.clickFloor(x, y), this.syncDebugController);
  }

  /** Test/smoke helper: active running-dust puff coordinates and stages. */
  dustState() {
    return readDustState(this.runDust.puffs);
  }

  /** Test/smoke helper: step the local controller directly (no keyboard needed). */
  debugStep(ms: number, input: { dx: number; dy: number; run: boolean }): boolean {
    return runDebugStep(this.controller, ms, input, this.syncDebugController, this.hud.characterCue);
  }

  /** Test/smoke helper: effective seated id + rendered pose seat for a view. */
  avatarSeatState(id: string): {
    seatId: string | null;
    poseSeatId: string | null;
    x: number;
    y: number;
  } | null {
    return readAvatarSeatState(this.avatars.get(id));
  }
}
