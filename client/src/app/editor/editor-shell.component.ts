import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  Injector,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { PROP_CATALOG } from "../../contracts/prop-catalog.generated";
import { isTyping } from "../../dom";
import { deriveCollision, innerBounds } from "../../map";
import type {
  DoorSpec,
  FloorZoneSpec,
  LayoutSpecV3,
  OpenRegionSpec,
  PropPlacementV3,
  RoomSpecV3,
  WallSegmentSpec,
} from "../../map/compiler/types";
import {
  buildSeatRegistry,
  CharacterController,
  presentPixelBuffer,
  type CharacterControllerContext,
  type LayoutFixtures,
  type SeatRegistry,
} from "../../map/stack";
import type { MapDoc } from "../../map/types";
import {
  ALL_WORLD_IMAGE_KEYS,
  loadWorldBakedImages,
  type WorldBakedImages,
} from "../../map/stack/worldAssets";
import { Nav } from "../../nav";
import {
  mapCompilerErrors,
  normalizeDiagnostics,
  type EditorDiagnostic,
} from "../../editor/diagnostics";
import { EditorStore, cloneSpec, snapRoomRect, snapValue } from "../../editor/store";
import { buildEditorCompileOutput } from "../../editor/compile";
import { EDITOR_TEMPLATES, buildTemplateBlueprint } from "../../editor/templates";
import { drawEditorOverlay } from "../../editor/overlayRenderer";
import { EditorViewport } from "../../editor/viewport";
import { readMapApiJson } from "../../editor/mapApi";
import { fetchWithTimeout, isAbortError, readJsonResponse } from "../http-resource";
import { formatEditorExportJson, normalizeEditorSpec } from "../../editor/spec";
import type {
  EditorCompileOutput,
  EditorCompileRequest,
  EditorCompileResponse,
} from "../../editor/compile-protocol";
import { EditorLauncherBridge, EDITOR_LAUNCHER_BRIDGE } from "../editor-launcher-bridge";
import { modalFocusables, trapModalTabKey } from "../modal-focus";
import type {
  CatalogView,
  EditorDrag,
  EditorTool,
  FlatRect,
  MapPoint,
  Selection,
  ServerDiagnosticResponse,
} from "../../editor/shell-types";
import {
  EDITOR_ERRORS,
  EDITOR_HISTORY,
  EDITOR_LABELS,
  EDITOR_LOGS,
  EDITOR_STATUS,
} from "../../editor/editor-messages";

const TOOLS: Array<{ id: EditorTool; label: string }> = [
  { id: "select", label: EDITOR_LABELS.tools.select },
  { id: "room", label: EDITOR_LABELS.tools.room },
  { id: "door", label: EDITOR_LABELS.tools.door },
  { id: "prop", label: EDITOR_LABELS.tools.prop },
  { id: "region", label: EDITOR_LABELS.tools.region },
  { id: "spawn", label: EDITOR_LABELS.tools.spawn },
  { id: "start", label: EDITOR_LABELS.tools.start },
  { id: "wall", label: EDITOR_LABELS.tools.wall },
  { id: "floor", label: EDITOR_LABELS.tools.floor },
  { id: "erase", label: EDITOR_LABELS.tools.erase },
];

const ROOM_KINDS = ["open_room", "pod", "booth", "meeting", "large", "coffee"];
const DOOR_SIDES = ["north", "south", "east", "west"] as const;
const FACINGS = ["south", "north", "east", "west"] as const;
const ACCENT_KEYS = ["coral", "blue", "mint", "sage", "amber", "cream"] as const;
const FLOOR_KINDS = ["wood", "terrazzo", "carpet", "rug", "paver"];
const FLOOR_THEMES = ["sand", "mint", "coral", "blue", "sage", "amber"];
class ComposeTimeoutError extends Error {}
class WorkerUnavailableError extends Error {}

const COMPILE_WORKER_TIMEOUT_MS = 20_000;

const TEMPLATES = EDITOR_TEMPLATES;

function numberFromEvent(event: Event): number | null {
  const raw = (event.target as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function textFromEvent(event: Event): string {
  return (event.target as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
}

/**
 * Lazy-loaded in-browser Map Editor. Loaded only on demand by
 * EditorLauncherComponent so player initial JS/CSS pay 0 B for the editor.
 */
@Component({
  selector: "app-editor-shell",
  templateUrl: "./editor-shell.component.html",
  styleUrl: "./editor-shell.component.css",
})
export class EditorShellComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly launcher = inject<EditorLauncherBridge>(EDITOR_LAUNCHER_BRIDGE);
  private readonly workspace = viewChild<ElementRef<HTMLElement>>("editorWorkspace");
  private readonly baseCanvas = viewChild<ElementRef<HTMLCanvasElement>>("baseCanvas");
  private readonly overlayCanvas = viewChild<ElementRef<HTMLCanvasElement>>("overlayCanvas");
  private readonly scrollHost = viewChild<ElementRef<HTMLElement>>("canvasScroll");

  readonly tools = TOOLS;
  readonly roomKinds = ROOM_KINDS;
  readonly doorSides = DOOR_SIDES;
  readonly facings = FACINGS;
  readonly accentKeys = ACCENT_KEYS;
  readonly floorKinds = FLOOR_KINDS;
  readonly floorThemes = FLOOR_THEMES;
  readonly templates = TEMPLATES;

  readonly ready = signal(false);
  readonly error = signal<string | null>(null);
  readonly tick = signal(0);
  readonly tool = signal<EditorTool>("select");
  readonly roomKind = signal("open_room");
  readonly roomWidth = signal(240);
  readonly roomHeight = signal(160);
  readonly doorSide = signal<"north" | "south" | "east" | "west">("south");
  readonly doorWidth = signal(64);
  readonly doorOffset = signal(0);
  readonly propSearch = signal("");
  readonly selectedObject = signal("desk");
  readonly propFacing = signal<"south" | "north" | "east" | "west">("south");
  readonly propAccent = signal("");
  readonly propVariant = signal("");
  readonly regionName = signal<string>(EDITOR_LABELS.defaultRegionName);
  readonly floorKind = signal("wood");
  readonly floorTheme = signal("sand");
  readonly floorPattern = signal<"" | "border" | "weave" | "herringbone">("");
  readonly preparing = signal(true);
  readonly loadStep = signal(0);
  readonly loadPercent = signal(10);
  readonly loadStatus = signal<string>(EDITOR_STATUS.checkingAccess);
  readonly loadMeta = signal<string>(EDITOR_LABELS.keeperWorkspace);
  readonly loadingSteps = EDITOR_LABELS.loadingSteps;
  readonly diagnostics = signal<EditorDiagnostic[]>([]);
  readonly editorStatus = signal<string>(EDITOR_STATUS.loadingMap);
  readonly pixelSummary = signal<string>(EDITOR_LABELS.emptyMetric);
  readonly walktest = signal(false);
  readonly walkStatus = signal<string>(EDITOR_STATUS.walktestOff);
  readonly selected = signal<Selection | null>(null);
  readonly highlight = signal<FlatRect | null>(null);
  readonly revision = signal(1);
  readonly publishing = signal(false);
  readonly canUndo = signal(false);
  readonly canRedo = signal(false);
  readonly hoverCoords = signal<string>(EDITOR_LABELS.initialCoords);
  readonly mapW = signal(960);
  readonly mapH = signal(640);
  readonly showCollision = signal(true);
  readonly showNav = signal(false);
  readonly showSeats = signal(true);
  readonly showRegions = signal(true);
  readonly viewport = new EditorViewport({
    scroll: () => this.scrollHost()?.nativeElement ?? null,
    overlay: () => this.overlayCanvas()?.nativeElement ?? null,
    mapSize: () => ({ w: this.mapW(), h: this.mapH() }),
    isReady: () => this.ready(),
    isBusy: () => this.drag !== null,
    afterPaint: (callback) => requestAnimationFrame(() => requestAnimationFrame(callback)),
  });
  readonly viewW = computed(() => Math.max(1, Math.round(this.mapW() * this.viewport.zoom())));
  readonly viewH = computed(() => Math.max(1, Math.round(this.mapH() * this.viewport.zoom())));

  readonly catalogItems: CatalogView[] = Object.entries(PROP_CATALOG)
    .map(([object, def]) => ({
      object,
      label: def.label ?? object.replace(/_/g, " "),
      surface: def.surface,
    }))
    .sort((a, b) => {
      const order = { ground: 0, tabletop: 1, wall: 2, actor: 3 } as Record<string, number>;
      return (order[a.surface] ?? 9) - (order[b.surface] ?? 9) || a.object.localeCompare(b.object);
    });

  readonly filteredCatalog = computed(() => {
    const q = this.propSearch().trim().toLowerCase();
    if (!q) return this.catalogItems;
    return this.catalogItems.filter(
      (item) => item.object.includes(q) || item.label.toLowerCase().includes(q)
    );
  });

  readonly selectedRoom = computed<RoomSpecV3 | null>(() => {
    this.tick();
    const sel = this.selected();
    if (!sel || sel.kind !== "room") return null;
    return this.store?.spec.rooms.find((r) => r.id === sel.id) ?? null;
  });

  readonly selectedProp = computed<PropPlacementV3 | null>(() => {
    this.tick();
    const sel = this.selected();
    if (!sel || sel.kind !== "prop") return null;
    return this.store?.spec.props.find((p) => p.id === sel.id) ?? null;
  });

  readonly selectedDoor = computed<{ room: RoomSpecV3; door: DoorSpec; index: number } | null>(
    () => {
      this.tick();
      const sel = this.selected();
      if (!sel || sel.kind !== "door") return null;
      const room = this.store?.spec.rooms.find((r) => r.id === sel.roomId);
      const door = room?.doors?.[sel.index];
      return room && door ? { room, door, index: sel.index } : null;
    }
  );

  private store: EditorStore | null = null;
  private unsubscribe: (() => void) | null = null;
  private images: WorldBakedImages | null = null;
  private compiledDoc: MapDoc | null = null;
  private compiledFixtures: LayoutFixtures | null = null;
  private compiledWalls: number[][] = [];
  private compiledSolids: number[][] = [];
  private compiledNav: { nx: number; ny: number; cells: Uint8Array } | null = null;
  private pixelAuditOk = false;
  private compileWorker: Worker | null = null;
  private workerDisabled = false;
  private readonly pendingWorker = new Map<
    number,
    { resolve: (r: EditorCompileOutput) => void; reject: (err: Error) => void }
  >();
  private compileSeq = 0;
  private compileTimer: ReturnType<typeof setTimeout> | null = null;
  private compileBusy = false;
  private compileQueued = false;
  private destroyed = false;
  private initGeneration = 0;
  private initController: AbortController | null = null;
  private drag: EditorDrag | null = null;
  private ghost: FlatRect | null = null;
  private lastPointer: MapPoint | null = null;
  private pointerId: number | null = null;
  private canvasHover = false;

  // Walktest state (local CharacterController + Nav, zero WebSocket).
  private walkController: CharacterController | null = null;
  private walkSeats: SeatRegistry | null = null;
  private walkRaf: number | null = null;
  private walkLast = 0;
  private walkFrame = 0;
  private readonly walkKeys = new Set<string>();
  private walkLabel = "";

  private readonly onWindowKeyDown = (event: KeyboardEvent): void => this.handleKeyDown(event);
  private readonly onWindowKeyUp = (event: KeyboardEvent): void => this.handleKeyUp(event);
  private readonly onWindowBlur = (): void => {
    this.viewport.spaceHeld.set(false);
    if (this.viewport.endPan()) this.releasePointer();
  };

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.initGeneration++;
      this.cleanup();
    });
    afterNextRender(() => {
      window.addEventListener("keydown", this.onWindowKeyDown);
      window.addEventListener("keyup", this.onWindowKeyUp);
      window.addEventListener("blur", this.onWindowBlur);
      this.workspace()?.nativeElement.focus();
      void this.init();
    });
  }

  private cleanup(): void {
    window.removeEventListener("keydown", this.onWindowKeyDown);
    window.removeEventListener("keyup", this.onWindowKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);
    this.initController?.abort();
    this.initController = null;
    this.viewport.disconnect();
    this.stopWalktestLoop();
    this.tearDownWorker();
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.compileTimer) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    const win = window as unknown as Record<string, unknown>;
    if (win["__vofficeEditor"] === this.editorDebugHandle) delete win["__vofficeEditor"];
  }

  private setLoading(step: number, percent: number, status: string, meta?: string): void {
    this.loadStep.set(step);
    this.loadPercent.set(percent);
    this.loadStatus.set(status);
    if (meta !== undefined) this.loadMeta.set(meta);
  }

  private async init(): Promise<void> {
    const generation = ++this.initGeneration;
    const alive = () => !this.destroyed && generation === this.initGeneration;
    const controller = new AbortController();
    this.initController = controller;
    this.preparing.set(true);
    this.ready.set(false);
    this.loadMeta.set(EDITOR_LABELS.keeperWorkspace);
    this.setLoading(0, 10, EDITOR_STATUS.checkingAccess);
    const startedAt = performance.now();
    try {
      const parsed = await fetchWithTimeout(
        "/admin/maps/default",
        { credentials: "same-origin" },
        { outerSignal: controller.signal },
        async (res: Response) => {
          if (!res.ok) {
            throw new Error(
              res.status === 403
                ? EDITOR_ERRORS.keeperOnly
                : res.status === 401
                  ? EDITOR_ERRORS.signInAsKeeper
                  : EDITOR_ERRORS.loadMapStatus(res.status)
            );
          }
          return readMapApiJson(res);
        }
      );
      if (!alive()) return;
      if (!parsed || typeof parsed !== "object") {
        throw new Error(EDITOR_ERRORS.invalidApiResponse);
      }
      const data = parsed as {
        mapId?: string;
        revision?: number;
        name?: string;
        spec?: Record<string, unknown>;
      };
      const rawSpec = data.spec;
      if (!rawSpec || typeof rawSpec !== "object") throw new Error(EDITOR_ERRORS.noLayoutSpec);
      const mapId = data.mapId ?? "default";
      const revision = data.revision ?? 1;
      const name = data.name ?? EDITOR_LABELS.defaultMapName;
      this.setLoading(
        1,
        34,
        EDITOR_STATUS.unrollingLayout,
        EDITOR_STATUS.mapRevisionMeta(name, revision)
      );
      const spec = normalizeEditorSpec(rawSpec, { mapId, revision, name });
      if (!alive()) return;
      this.revision.set(revision);
      this.store = new EditorStore(spec);
      this.unsubscribe = this.store.onChange(() => {
        this.syncFromSpec();
        this.scheduleCompile();
      });
      this.setLoading(
        2,
        58,
        EDITOR_STATUS.loadingMaterials,
        EDITOR_STATUS.mapAssetsMeta(name, revision, spec.rooms.length, spec.props.length)
      );
      const images = await loadWorldBakedImages(ALL_WORLD_IMAGE_KEYS);
      if (!alive()) return;
      this.images = images;
      this.setLoading(3, 84, EDITOR_STATUS.composingOffice);
      this.ready.set(true);
      this.syncFromSpec();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (!alive()) return;
      this.viewport.observeViewport();
      this.editorStatus.set(EDITOR_STATUS.mapLoaded);
      await this.compileNow();
      if (!alive()) return;
      if (this.diagnostics().length === 0) {
        this.editorStatus.set(EDITOR_STATUS.mapLoaded);
      }
      this.setLoading(4, 100, EDITOR_STATUS.readyToRollOut);
      // Give the drafting-table loader a brief beat on fast local/dev loads so
      // arriving through the lazy chunk never feels like a hard flash.
      const remaining = 620 - (performance.now() - startedAt);
      if (remaining > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
      }
      if (!alive()) return;
      this.preparing.set(false);
      this.installDebugHandle();
      if (this.initController === controller) this.initController = null;
    } catch (err) {
      if (!alive()) return;
      this.preparing.set(false);
      this.ready.set(false);
      this.error.set(err instanceof Error ? err.message : String(err));
      this.editorStatus.set(EDITOR_ERRORS.failedToLoad);
      afterNextRender(
        () => {
          if (this.error()) document.getElementById("editorRetry")?.focus();
        },
        { injector: this.injector }
      );
    }
  }

  retryLoad(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.compileTimer) clearTimeout(this.compileTimer);
    this.compileTimer = null;
    this.compileBusy = false;
    this.compileQueued = false;
    this.tearDownWorker();
    this.workerDisabled = false;
    this.stopWalktestLoop();
    this.walktest.set(false);
    this.walkStatus.set(EDITOR_STATUS.walktestOff);
    this.viewport.reset();
    this.store = null;
    this.images = null;
    this.compiledDoc = null;
    this.compiledFixtures = null;
    this.compiledWalls = [];
    this.compiledSolids = [];
    this.compiledNav = null;
    this.pixelAuditOk = false;
    this.error.set(null);
    this.diagnostics.set([]);
    this.selected.set(null);
    this.highlight.set(null);
    this.pixelSummary.set(EDITOR_LABELS.emptyMetric);
    this.editorStatus.set(EDITOR_STATUS.loadingMap);
    this.revision.set(1);
    const win = window as unknown as Record<string, unknown>;
    if (win["__vofficeEditor"] === this.editorDebugHandle) delete win["__vofficeEditor"];
    afterNextRender(
      () => {
        if (!this.ready()) this.workspace()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
    void this.init();
  }

  private installDebugHandle(): void {
    const win = window as unknown as Record<string, unknown>;
    win["__vofficeEditor"] = this.editorDebugHandle;
  }

  private readonly editorDebugHandle = {
    getSpec: () => this.store?.spec ?? null,
    getDiagnostics: () => this.diagnostics(),
    getStatus: () => this.editorStatus(),
    getRevision: () => this.revision(),
    getWalkStatus: () => this.walkStatus(),
    getWalkState: () => {
      const c = this.walkController;
      return c
        ? {
            x: Math.round(c.x * 10) / 10,
            y: Math.round(c.y * 10) / 10,
            seated: c.seated?.id ?? null,
            moving: c.moving,
          }
        : null;
    },
    getSelected: () => this.selected(),
    getDiagnosticsCount: () => this.diagnostics().length,
    walktestClickSeat: (seatId: string) => this.debugClickSeat(seatId),
    chooseTool: (tool: EditorTool) => this.chooseTool(tool),
    redo: () => this.redo(),
    undo: () => this.undo(),
    setOverlay: (key: "collision" | "nav" | "seats" | "regions", on: boolean) => {
      this.setOverlayFlag(key, on);
      this.drawOverlay();
    },
    getNavCellCount: () => this.navFreeCellCount(),
    getCompiledSeatIds: () => (this.compiledFixtures?.seats ?? []).map((s) => s.id),
    getCompiledPropIds: () => (this.compiledFixtures?.props ?? []).map((p) => p.id),
    getOverlayState: () => ({
      collision: this.showCollision(),
      nav: this.showNav(),
      seats: this.showSeats(),
      regions: this.showRegions(),
    }),
    getZoom: () => ({
      scale: this.viewport.zoom(),
      percent: Math.round(this.viewport.zoom() * 100),
      fit: this.viewport.fitMode(),
      label: this.viewport.zoomLabel(),
      width: this.viewW(),
      height: this.viewH(),
    }),
    pickCatalog: (object: string) => this.pickCatalog(object),
    publish: () => this.publish(),
    addRoom: (
      room: Omit<RoomSpecV3, "doors"> & { doors?: DoorSpec[] },
      floor?: Partial<FloorZoneSpec>
    ) => {
      if (!this.store) return "";
      const id = this.store.addRoom(room, floor);
      this.selected.set({ kind: "room", id });
      this.bumpTick();
      return id;
    },
    addDoor: (roomId: string, door: DoorSpec) => {
      this.store?.addDoor(roomId, door);
    },
    addProp: (prop: PropPlacementV3) => {
      this.store?.addProp(prop);
    },
    addOpenRegion: (region: OpenRegionSpec) => {
      this.store?.addOpenRegion(region);
    },
    addStart: (start: { id: string; label?: string; x: number; y: number; zone?: string }) => {
      this.store?.addStart({
        id: start.id,
        label: start.label ?? EDITOR_LABELS.defaultRouteStartLabel,
        x: start.x,
        y: start.y,
        zone: start.zone ?? "office",
      });
    },
    selectProp: (id: string) => {
      if (this.store?.spec.props.some((p) => p.id === id)) {
        this.selected.set({ kind: "prop", id });
        this.bumpTick();
        this.drawOverlay();
      }
    },
    selectRoom: (id: string) => {
      if (this.store?.spec.rooms.some((r) => r.id === id)) {
        this.selected.set({ kind: "room", id });
        this.bumpTick();
        this.drawOverlay();
      }
    },
    moveSelectedRoom: (x: number, y: number) => {
      const room = this.selectedRoom();
      if (room) this.store?.updateRoom(room.id, { x, y });
    },
    clickAt: (x: number, y: number) => {
      this.lastPointer = { x, y };
      if (this.walktest()) this.walkClick({ x, y });
      else if (this.tool() === "prop") this.placePropAt({ x, y }, false);
      else if (this.tool() === "door") this.placeDoorAt({ x, y });
      else if (this.tool() === "floor") this.paintFloorAt({ x, y });
      else if (this.tool() === "spawn") this.placeSpawn({ x, y }, false);
    },
  };

  private bumpTick(): void {
    this.tick.update((n) => n + 1);
  }

  private syncFromSpec(): void {
    const spec = this.store?.spec;
    if (!spec) return;
    this.mapW.set(spec.size.w);
    this.mapH.set(spec.size.h);
    this.canUndo.set(this.store?.canUndo ?? false);
    this.canRedo.set(this.store?.canRedo ?? false);
    const self = this.selected();
    if (self?.kind === "prop") {
      const p = spec.props.find((x) => x.id === self.id);
      if (p) {
        this.propFacing.set(p.facing ?? "south");
        this.propAccent.set(p.accent ?? "");
        this.propVariant.set(p.variant ?? "");
      }
    }
    if (self?.kind === "door") {
      const d = spec.rooms.find((r) => r.id === self.roomId)?.doors?.[self.index];
      if (d) {
        if (d.side === "north" || d.side === "south" || d.side === "east" || d.side === "west") {
          this.doorSide.set(d.side);
        }
        this.doorWidth.set(d.width);
        this.doorOffset.set(d.offset ?? 0);
      }
    }
    this.bumpTick();
    const sel = this.selected();
    if (sel) {
      if (sel.kind === "room" && !spec.rooms.some((r) => r.id === sel.id)) this.selected.set(null);
      if (sel.kind === "prop" && !spec.props.some((p) => p.id === sel.id)) this.selected.set(null);
      if (sel.kind === "region" && !(spec.openRegions ?? []).some((r) => r.id === sel.id)) {
        this.selected.set(null);
      }
      if (sel.kind === "wall" && !(spec.walls ?? []).some((w) => w.id === sel.id)) {
        this.selected.set(null);
      }
    }
  }

  private scheduleCompile(): void {
    if (this.destroyed) return;
    if (this.compileTimer) clearTimeout(this.compileTimer);
    this.compileTimer = setTimeout(() => {
      this.compileTimer = null;
      void this.compileNow();
    }, 120);
  }

  private ensureWorker(): Worker | null {
    if (this.destroyed || this.workerDisabled) return null;
    if (this.compileWorker) return this.compileWorker;
    if (typeof Worker === "undefined" || typeof URL === "undefined") {
      this.workerDisabled = true;
      return null;
    }
    try {
      const worker = new Worker(new URL("../../editor/editorCompile.worker", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (event: MessageEvent<EditorCompileResponse>) => {
        const response = event.data;
        const pending = this.pendingWorker.get(response.id);
        if (!pending) return;
        this.pendingWorker.delete(response.id);
        if (response.ok && response.output) pending.resolve(response.output);
        else pending.reject(new Error(response.error ?? EDITOR_ERRORS.workerCompileFailed));
      };
      worker.onerror = (event) => {
        this.disableWorker(
          new WorkerUnavailableError(event.message || EDITOR_ERRORS.workerLoadFailed)
        );
      };
      this.compileWorker = worker;
      return worker;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private disposeWorker(err: Error): void {
    if (this.compileWorker) {
      try {
        this.compileWorker.terminate();
      } catch {
        // worker already stopped
      }
    }
    this.compileWorker = null;
    const pending = [...this.pendingWorker.values()];
    this.pendingWorker.clear();
    for (const waiter of pending) waiter.reject(err);
  }

  private disableWorker(err: Error): void {
    this.workerDisabled = true;
    this.disposeWorker(err);
  }

  private tearDownWorker(err: Error = new Error(EDITOR_ERRORS.workerDisposed)): void {
    this.disposeWorker(err);
  }

  private compileInWorker(
    worker: Worker,
    id: number,
    spec: LayoutSpecV3,
    images: WorldBakedImages
  ): Promise<EditorCompileOutput> {
    return new Promise<EditorCompileOutput>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pendingWorker.get(id);
        if (!pending) return;
        this.pendingWorker.delete(id);
        pending.reject(new ComposeTimeoutError(EDITOR_ERRORS.composeTimedOut));
      }, COMPILE_WORKER_TIMEOUT_MS);
      const pending = {
        resolve: (output: EditorCompileOutput) => {
          clearTimeout(timer);
          resolve(output);
        },
        reject: (err: Error) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      this.pendingWorker.set(id, pending);
      try {
        const request: EditorCompileRequest = {
          id,
          spec: cloneSpec(spec),
          images,
          background: "paperShade",
        };
        worker.postMessage(request);
      } catch (err) {
        this.pendingWorker.delete(id);
        pending.reject(
          err instanceof Error
            ? new WorkerUnavailableError(err.message)
            : new WorkerUnavailableError(String(err))
        );
      }
    });
  }

  /** Main-thread fallback + authoritative render used when Worker is absent. */
  private compileSynchronously(spec: LayoutSpecV3, images: WorldBakedImages): EditorCompileOutput {
    return buildEditorCompileOutput(spec, images, "paperShade");
  }

  private async compileNow(): Promise<void> {
    if (this.destroyed) return;
    if (this.compileBusy) {
      this.compileQueued = true;
      return;
    }
    this.compileBusy = true;
    try {
      await this.runCompileOnce();
    } finally {
      this.compileBusy = false;
    }
    if (this.compileQueued && !this.destroyed) {
      this.compileQueued = false;
      this.scheduleCompile();
    }
  }

  private async runCompileOnce(): Promise<void> {
    if (this.destroyed) return;
    const spec = this.store?.spec;
    const images = this.images;
    if (!spec || !images) return;
    const specSnapshot = cloneSpec(spec);
    const seq = ++this.compileSeq;
    let output: EditorCompileOutput;
    const worker = this.ensureWorker();
    try {
      output =
        worker && !this.destroyed
          ? await this.compileInWorker(worker, seq, specSnapshot, images)
          : this.compileSynchronously(specSnapshot, images);
    } catch (err) {
      if (this.destroyed || seq !== this.compileSeq) return;
      if (worker) {
        if (err instanceof ComposeTimeoutError) {
          this.tearDownWorker(new Error(EDITOR_ERRORS.workerTimedOut));
          console.warn(EDITOR_LOGS.composeWorkerTimedOut, err);
          this.applyCompileFailure(err, "compose_timeout", EDITOR_ERRORS.layoutComposeTimedOut);
          return;
        }
        if (err instanceof WorkerUnavailableError) {
          // Missing/CSP-blocked worker script or postMessage failure: latch
          // the main-thread fallback so the editor stays usable.
          console.warn(EDITOR_LOGS.composeWorkerUnavailable, err);
          this.disableWorker(err);
          try {
            output = this.compileSynchronously(specSnapshot, images);
          } catch (fallbackErr) {
            if (!this.destroyed) this.applyCompileFailure(fallbackErr);
            return;
          }
        } else {
          const failure = err instanceof Error ? err : new Error(String(err));
          // Do not freeze the UI running the heavy synchronous fallback for a
          // snapshot the worker just failed on; report the error and retry
          // with a fresh worker on the next edit.
          this.tearDownWorker(failure);
          console.warn(EDITOR_LOGS.composeWorkerFailed, failure);
          this.applyCompileFailure(failure);
          return;
        }
      } else {
        this.applyCompileFailure(err);
        return;
      }
    }
    if (this.destroyed || seq !== this.compileSeq) return;
    this.applyCompileOutput(output, specSnapshot);
  }

  private applyCompileFailure(
    err: unknown,
    code = "spec_invalid",
    status: string = EDITOR_ERRORS.layoutCompileFailed
  ): void {
    this.compiledDoc = null;
    this.compiledFixtures = null;
    const diag: EditorDiagnostic = {
      severity: "error",
      code,
      message: err instanceof Error ? err.message : String(err),
    };
    this.diagnostics.set([diag]);
    this.editorStatus.set(status);
    this.pixelSummary.set(EDITOR_LABELS.emptyMetric);
    this.syncCanvasSize();
    this.drawOverlay();
  }

  private decodeNavCells(base64: string): Uint8Array {
    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    } catch {
      return new Uint8Array(0);
    }
  }

  private applyCompileOutput(output: EditorCompileOutput, spec: LayoutSpecV3): void {
    this.compiledDoc = output.mapDoc;
    this.compiledFixtures = output.fixtures;
    this.compiledWalls = output.walls;
    this.compiledSolids = output.solids;
    this.compiledNav = output.nav
      ? { nx: output.nav.nx, ny: output.nav.ny, cells: this.decodeNavCells(output.nav.cellsBase64) }
      : null;
    const fixturesObj = output.fixtures as unknown as LayoutFixtures;
    let diags = mapCompilerErrors(output.errors, spec, fixturesObj);
    if (output.renderError) {
      diags = [
        ...diags,
        {
          severity: "error",
          code: "render_failed",
          message: output.renderError,
        },
      ];
      this.pixelSummary.set(EDITOR_ERRORS.renderFailed);
      this.pixelAuditOk = false;
    } else if (output.audit) {
      const audit = output.audit;
      if (!output.frame) {
        // Defensive: audit without frame should not happen.
      } else {
        this.pixelAuditOk = audit.distinctColors <= 256 && audit.partialAlpha === 0;
        if (!this.pixelAuditOk) {
          diags = [
            ...diags,
            {
              severity: "warning",
              code: "pixel_budget",
              message: EDITOR_ERRORS.pixelBudgetWarning(audit.distinctColors, audit.partialAlpha),
            },
          ];
        }
        this.pixelSummary.set(
          EDITOR_STATUS.pixelSummary(
            audit.distinctColors,
            audit.partialAlpha,
            audit.width,
            audit.height
          )
        );
        const base = this.baseCanvas()?.nativeElement;
        if (base) {
          presentPixelBuffer(base, output.frame, 1);
        }
      }
    }
    this.diagnostics.set(diags);
    if (this.editorStatus() === EDITOR_ERRORS.layoutCompileFailed) this.editorStatus.set("");
    const errCount = diags.filter((d) => d.severity === "error").length;
    this.editorStatus.set(
      errCount > 0
        ? EDITOR_STATUS.issuesCount(errCount)
        : EDITOR_STATUS.mapValid(spec.rooms.length, spec.props.length)
    );
    this.syncCanvasSize();
    this.viewport.applyCompileFit();
    this.drawOverlay();
    if (this.walktest()) this.restartWalktestFromLatest();
  }

  private navFreeCellCount(): number {
    if (!this.compiledNav) return 0;
    let n = 0;
    for (const cell of this.compiledNav.cells) if (cell === 0) n++;
    return n;
  }

  private syncCanvasSize(): void {
    const ov = this.overlayCanvas()?.nativeElement;
    if (!ov) return;
    const w = this.mapW();
    const h = this.mapH();
    if (ov.width !== w) ov.width = w;
    if (ov.height !== h) ov.height = h;
  }

  // --- catalog & tool option handlers (Angular template) ------------------
  chooseTool(tool: EditorTool): void {
    this.tool.set(tool);
    if (tool === "select") this.drag = null;
    this.ghost = null;
    this.drawOverlay();
  }
  private setOverlayFlag(key: "collision" | "nav" | "seats" | "regions", on: boolean): void {
    if (key === "collision") this.showCollision.set(on);
    else if (key === "nav") this.showNav.set(on);
    else if (key === "seats") this.showSeats.set(on);
    else this.showRegions.set(on);
  }

  toggleOverlay(key: "collision" | "nav" | "seats" | "regions", e: Event): void {
    const on = Boolean((e.target as HTMLInputElement | null)?.checked);
    this.setOverlayFlag(key, on);
    this.editorStatus.set(
      EDITOR_STATUS.overlayToggled(key, on, key === "nav" ? this.navFreeCellCount() : undefined)
    );
    this.drawOverlay();
  }
  onRoomKindChange(e: Event): void {
    const value = textFromEvent(e);
    this.roomKind.set(value);
    const room = this.selectedRoom();
    if (room) this.store?.updateRoom(room.id, { kind: value });
  }
  onSelectedRoomCapChange(e: Event): void {
    const room = this.selectedRoom();
    const n = numberFromEvent(e);
    if (!room || n === null || n < 0) return;
    this.store?.updateRoom(room.id, { cap: Math.round(n) });
  }
  onSelectedRoomFloorChange(e: Event): void {
    const room = this.selectedRoom();
    const kind = textFromEvent(e);
    if (!room || !this.store) return;
    this.store.batch(EDITOR_HISTORY.editRoomFloor, (spec) => {
      const r = spec.rooms.find((x) => x.id === room.id);
      if (r) r.floor = { ...(r.floor ?? { theme: "sand" }), kind };
      const zone = (spec.floorZones ?? []).find((f) => f.roomId === room.id);
      if (zone) zone.kind = kind;
    });
  }
  onRoomWidthChange(e: Event): void {
    const n = numberFromEvent(e);
    if (n !== null && n >= 48) this.roomWidth.set(n);
  }
  onRoomHeightChange(e: Event): void {
    const n = numberFromEvent(e);
    if (n !== null && n >= 48) this.roomHeight.set(n);
  }
  onDoorSideChange(e: Event): void {
    const value = textFromEvent(e);
    if (value === "north" || value === "south" || value === "east" || value === "west") {
      this.doorSide.set(value);
      const selectedDoor = this.selectedDoor();
      if (selectedDoor) {
        this.store?.updateDoor(selectedDoor.room.id, selectedDoor.index, { side: value });
      }
    }
  }
  onDoorWidthChange(e: Event): void {
    const n = numberFromEvent(e);
    if (n !== null) {
      const width = Math.max(48, Math.round(n));
      this.doorWidth.set(width);
      const selectedDoor = this.selectedDoor();
      if (selectedDoor) {
        this.store?.updateDoor(selectedDoor.room.id, selectedDoor.index, { width });
      }
    }
  }
  onDoorOffsetChange(e: Event): void {
    const n = numberFromEvent(e);
    if (n === null) return;
    const offset = Math.round(n);
    this.doorOffset.set(offset);
    const selectedDoor = this.selectedDoor();
    if (selectedDoor) {
      this.store?.updateDoor(selectedDoor.room.id, selectedDoor.index, { offset });
    }
  }
  onPropFacingChange(e: Event): void {
    const value = textFromEvent(e);
    if (value === "north" || value === "south" || value === "east" || value === "west") {
      this.propFacing.set(value);
      const prop = this.selectedProp();
      if (prop) this.store?.updateProp(prop.id, { facing: value });
    }
  }
  onPropAccentChange(e: Event): void {
    const value = textFromEvent(e);
    this.propAccent.set(value);
    const prop = this.selectedProp();
    if (prop) {
      this.store?.updateProp(prop.id, value ? { accent: value } : { accent: undefined });
    }
  }
  onPropVariantChange(e: Event): void {
    const value = textFromEvent(e).trim();
    this.propVariant.set(value);
    const prop = this.selectedProp();
    if (prop) {
      this.store?.updateProp(prop.id, value ? { variant: value } : { variant: undefined });
    }
  }
  onRegionNameInput(e: Event): void {
    this.regionName.set(textFromEvent(e));
  }
  onFloorKindChange(e: Event): void {
    this.floorKind.set(textFromEvent(e));
  }
  onFloorThemeChange(e: Event): void {
    this.floorTheme.set(textFromEvent(e));
  }
  onFloorPatternChange(e: Event): void {
    const value = textFromEvent(e);
    if (value === "" || value === "border" || value === "weave" || value === "herringbone") {
      this.floorPattern.set(value);
    }
  }
  onPropSearchInput(e: Event): void {
    this.propSearch.set(textFromEvent(e));
  }
  pickCatalog(object: string): void {
    if (!PROP_CATALOG[object]) return;
    this.selectedObject.set(object);
    this.tool.set("prop");
    this.editorStatus.set(EDITOR_STATUS.placeObject(PROP_CATALOG[object].label ?? object));
    this.drawOverlay();
  }
  updateSelectedRoomField(field: "x" | "y" | "w" | "h", e: Event): void {
    const room = this.selectedRoom();
    const n = numberFromEvent(e);
    if (!room || n === null) return;
    if ((field === "w" || field === "h") && n < 48) return;
    this.store?.updateRoom(room.id, { [field]: n });
  }
  updateSelectedPropField(field: "x" | "y", e: Event): void {
    const prop = this.selectedProp();
    const n = numberFromEvent(e);
    if (!prop || n === null) return;
    this.store?.updateProp(prop.id, { [field]: n });
  }
  rotateSelectedProp(): void {
    const prop = this.selectedProp();
    if (prop) {
      this.store?.rotateProp(prop.id, "cw");
      const next = this.store?.spec.props.find((p) => p.id === prop.id);
      if (next?.facing) this.propFacing.set(next.facing);
    }
  }
  duplicateSelectedRoom(): void {
    const room = this.selectedRoom();
    if (!room || !this.store) return;
    try {
      const id = this.store.duplicateRoom(room.id);
      this.selected.set({ kind: "room", id });
      this.editorStatus.set(EDITOR_STATUS.duplicated(room.id, id));
      this.bumpTick();
    } catch (err) {
      this.editorStatus.set(err instanceof Error ? err.message : String(err));
    }
  }

  duplicateSelectedProp(): void {
    const prop = this.selectedProp();
    if (!prop || !this.store) return;
    try {
      const id = this.store.duplicateProp(prop.id);
      this.selected.set({ kind: "prop", id });
      this.editorStatus.set(EDITOR_STATUS.duplicated(prop.id, id));
      this.bumpTick();
    } catch (err) {
      this.editorStatus.set(err instanceof Error ? err.message : String(err));
    }
  }

  onImportFile(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file || !this.store) return;
    void file
      .text()
      .then((text) => {
        const raw = JSON.parse(text) as Record<string, unknown>;
        const rawMeta =
          raw.meta && typeof raw.meta === "object"
            ? (raw.meta as Record<string, unknown>)
            : undefined;
        const mapId = String(rawMeta?.mapId ?? "default");
        const revision = Number(rawMeta?.revision ?? this.revision());
        const name = String(rawMeta?.name ?? EDITOR_LABELS.importedMapName);
        const spec = normalizeEditorSpec(raw, { mapId, revision, name });
        this.store?.replaceSpec(spec, EDITOR_HISTORY.importLayoutJson);
        this.selected.set(null);
        this.highlight.set(null);
        this.tool.set("select");
        this.lastPointer = null;
        this.stopWalktest();
        this.revision.set(revision);
        this.editorStatus.set(EDITOR_STATUS.imported(file.name));
        this.bumpTick();
        if (input) input.value = "";
      })
      .catch((err) => {
        this.editorStatus.set(
          EDITOR_ERRORS.importFailed(err instanceof Error ? err.message : String(err))
        );
        if (input) input.value = "";
      });
  }

  deleteSelection(): void {
    const sel = this.selected();
    if (!sel || !this.store) return;
    if (sel.kind === "room") this.store.removeRoom(sel.id);
    else if (sel.kind === "prop") this.store.removeProp(sel.id);
    else if (sel.kind === "region") this.store.removeOpenRegion(sel.id);
    else if (sel.kind === "wall") this.store.removeWall(sel.id);
    else if (sel.kind === "door") this.store.removeDoor(sel.roomId, sel.index);
    this.selected.set(null);
    this.bumpTick();
  }
  undo(): void {
    if (this.store?.undo()) {
      this.selected.set(null);
      this.bumpTick();
    }
  }
  redo(): void {
    if (this.store?.redo()) {
      this.selected.set(null);
      this.bumpTick();
    }
  }
  focusDiagnostic(diag: EditorDiagnostic): void {
    if (diag.focusRect) this.highlight.set({ ...diag.focusRect });
    this.editorStatus.set(diag.message);
    if (diag.entityId) {
      const spec = this.store?.spec;
      if (spec?.props.some((p) => p.id === diag.entityId)) {
        this.selected.set({ kind: "prop", id: diag.entityId });
      } else if (spec?.rooms.some((r) => r.id === diag.entityId)) {
        this.selected.set({ kind: "room", id: diag.entityId });
      } else if (spec?.openRegions?.some((r) => r.id === diag.entityId)) {
        this.selected.set({ kind: "region", id: diag.entityId });
      }
    }
    this.bumpTick();
    this.drawOverlay();
  }
  closeEditor(): void {
    this.launcher.close();
  }

  // --- pointer / canvas coords --------------------------------------------
  private pointFromEvent(e: PointerEvent): MapPoint | null {
    const ov = this.overlayCanvas()?.nativeElement;
    if (!ov) return null;
    const rect = ov.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * this.mapW(),
      y: ((e.clientY - rect.top) / rect.height) * this.mapH(),
    };
  }

  onPointerDown(e: PointerEvent): void {
    if (!this.ready()) return;
    if (this.viewport.canStartPan(e)) {
      if (this.viewport.startPan(e)) {
        this.drag = null;
        this.ghost = null;
        this.pointerId = e.pointerId;
      }
      return;
    }
    const p = this.pointFromEvent(e);
    if (!p) return;
    this.lastPointer = p;
    this.setHoverCoords(p);
    const ov = this.overlayCanvas()?.nativeElement;
    if (e.button !== 0 || this.publishing()) return;
    if (this.walktest()) {
      this.walkClick(p);
      return;
    }
    const tool = this.tool();
    if (tool === "select") {
      const hit = this.hitTest(p);
      this.selected.set(hit);
      this.bumpTick();
      if (hit?.kind === "prop") {
        this.drag = { kind: "move", start: p, cur: p, fine: e.altKey, propId: hit.id };
        this.pointerId = e.pointerId;
        try {
          ov?.setPointerCapture(e.pointerId);
        } catch {
          // headless/test environments may not support pointer capture
        }
      }
      this.drawOverlay();
      return;
    }
    if (tool === "prop") {
      this.placePropAt(p, e.altKey);
      return;
    }
    if (tool === "door") {
      this.placeDoorAt(p);
      return;
    }
    if (tool === "floor") {
      this.paintFloorAt(p);
      return;
    }
    if (tool === "spawn") {
      this.placeSpawn(p, e.altKey);
      return;
    }
    if (tool === "start") {
      this.placeStart(p, e.altKey);
      return;
    }
    if (tool === "erase") {
      this.eraseAt(p);
      return;
    }
    this.drag = { kind: tool, start: p, cur: p, fine: e.altKey };
    this.ghost = this.rectForDrag(tool, p, p, e.altKey);
    this.pointerId = e.pointerId;
    try {
      ov?.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    this.drawOverlay();
  }

  onPointerMove(e: PointerEvent): void {
    if (!this.ready()) return;
    if (this.viewport.movePan(e)) return;
    const p = this.pointFromEvent(e);
    if (!p) return;
    this.lastPointer = p;
    this.setHoverCoords(p);
    if (this.drag) {
      this.drag.cur = p;
      this.drag.fine = e.altKey;
      this.ghost = this.rectForDrag(this.drag.kind, this.drag.start, p, e.altKey, this.drag.propId);
      this.drawOverlay();
    } else if (this.walktest()) {
      this.drawOverlay();
    }
  }

  onPointerUp(e: PointerEvent): void {
    if (this.viewport.endPan()) {
      this.releasePointer();
      return;
    }
    const p = this.pointFromEvent(e) ?? this.lastPointer;
    this.releasePointer();
    const drag = this.drag;
    this.drag = null;
    this.ghost = null;
    if (!drag || !p || !this.store) {
      this.drawOverlay();
      return;
    }
    const moved = Math.hypot(p.x - drag.start.x, p.y - drag.start.y) >= 4;
    if (drag.kind === "move" && drag.propId) {
      if (moved) {
        const x = snapValue(p.x, e.altKey);
        const y = snapValue(p.y, e.altKey);
        this.store.moveProp(drag.propId, x, y);
        this.editorStatus.set(EDITOR_STATUS.moved(drag.propId));
      }
      this.drawOverlay();
      return;
    }
    if (drag.kind === "room") {
      let rect = moved
        ? this.rectForDrag("room", drag.start, p, e.altKey)
        : this.defaultDragRect("room", p);
      rect = this.clampToMap(rect);
      const kind = this.roomKind();
      const cap = kind === "pod" ? 5 : kind === "booth" ? 2 : kind === "meeting" ? 10 : 0;
      const id = this.store.nextRoomId(kind);
      this.store.addRoom({
        id,
        kind,
        x: rect.x,
        y: rect.y,
        w: rect.w,
        h: rect.h,
        cap,
        doors: [],
        floor: { kind: this.floorKind(), theme: this.floorTheme() },
      });
      this.selected.set({ kind: "room", id });
      this.tool.set("select");
      this.editorStatus.set(EDITOR_STATUS.addedRoom(kind, id));
    } else if (drag.kind === "region") {
      let rect = moved
        ? this.rectForDrag("region", drag.start, p, e.altKey)
        : this.defaultDragRect("region", p);
      rect = this.clampToMap(rect);
      const id = this.store.nextRegionId();
      const name = this.regionName().trim() || id;
      this.store.addOpenRegion({
        id,
        name,
        plaque: name.toUpperCase(),
        rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
      });
      this.selected.set({ kind: "region", id });
      this.tool.set("select");
      this.editorStatus.set(EDITOR_STATUS.addedOpenRegion(name));
    } else if (drag.kind === "wall") {
      const dx = Math.abs(p.x - drag.start.x);
      const dy = Math.abs(p.y - drag.start.y);
      const id = this.store.nextWallId();
      const startX = snapValue(Math.min(drag.start.x, p.x), e.altKey);
      const startY = snapValue(Math.min(drag.start.y, p.y), e.altKey);
      const wall: WallSegmentSpec = moved
        ? dx >= dy
          ? {
              id,
              x: startX,
              y: snapValue(drag.start.y, e.altKey),
              w: Math.max(48, snapValue(dx, e.altKey)),
              h: 7,
              northFace: 40,
            }
          : {
              id,
              x: snapValue(drag.start.x, e.altKey),
              y: startY,
              w: 7,
              h: Math.max(48, snapValue(dy, e.altKey)),
            }
        : {
            id,
            x: snapValue(p.x, e.altKey),
            y: snapValue(p.y, e.altKey),
            w: 64,
            h: 7,
            northFace: 40,
          };
      this.store.addWall(wall);
      this.selected.set({ kind: "wall", id });
      this.tool.set("select");
      this.editorStatus.set(EDITOR_STATUS.addedWall(id));
    }
    this.bumpTick();
    this.drawOverlay();
  }

  onPointerCancel(_e: PointerEvent): void {
    this.releasePointer();
    this.drag = null;
    this.ghost = null;
    this.viewport.endPan();
    this.drawOverlay();
  }

  onCanvasPointerEnter(): void {
    this.canvasHover = true;
  }

  onCanvasPointerLeave(): void {
    this.canvasHover = false;
  }

  private releasePointer(): void {
    if (this.pointerId !== null) {
      const ov = this.overlayCanvas()?.nativeElement;
      try {
        ov?.releasePointerCapture(this.pointerId);
      } catch {
        // ignore
      }
      this.pointerId = null;
    }
  }

  private setHoverCoords(p: MapPoint): void {
    this.hoverCoords.set(EDITOR_LABELS.coords(p.x, p.y));
  }

  private rectForDrag(
    kind: "room" | "region" | "wall" | "move",
    a: MapPoint,
    b: MapPoint,
    fine: boolean,
    propId?: string
  ): FlatRect {
    if (kind === "move" && propId) {
      const fx = this.compiledFixtures?.props.find((p) => p.id === propId);
      if (fx) {
        const dx = snapValue(b.x - a.x, fine);
        const dy = snapValue(b.y - a.y, fine);
        return { x: fx.rect.x + dx, y: fx.rect.y + dy, w: fx.rect.w, h: fx.rect.h };
      }
    }
    const x0 = snapValue(Math.min(a.x, b.x), fine);
    const x1 = snapValue(Math.max(a.x, b.x), fine);
    const y0 = snapValue(Math.min(a.y, b.y), fine);
    const y1 = snapValue(Math.max(a.y, b.y), fine);
    const rect = { x: x0, y: y0, w: Math.max(16, x1 - x0), h: Math.max(16, y1 - y0) };
    if (kind === "room" && !fine && this.store) {
      return snapRoomRect(rect, this.store.spec.rooms);
    }
    return rect;
  }

  private defaultDragRect(kind: "room" | "region" | "wall", p: MapPoint): FlatRect {
    if (kind === "room") {
      const w = Math.max(48, snapValue(this.roomWidth()));
      const h = Math.max(48, snapValue(this.roomHeight()));
      return { x: snapValue(p.x - w / 2), y: snapValue(p.y - h / 2), w, h };
    }
    if (kind === "region") {
      return { x: snapValue(p.x), y: snapValue(p.y), w: 160, h: 112 };
    }
    return { x: snapValue(p.x), y: snapValue(p.y), w: 64, h: 7 };
  }

  private clampToMap(rect: FlatRect): FlatRect {
    const w = Math.min(rect.w, this.mapW());
    const h = Math.min(rect.h, this.mapH());
    return {
      x: Math.max(0, Math.min(this.mapW() - w, rect.x)),
      y: Math.max(0, Math.min(this.mapH() - h, rect.y)),
      w,
      h,
    };
  }

  private zoneAt(p: MapPoint): string {
    const spec = this.store?.spec;
    if (!spec) return "office";
    const room = spec.rooms.find(
      (r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
    );
    if (room) return room.id;
    const open = (spec.openRegions ?? []).find(
      (r) =>
        p.x >= r.rect.x &&
        p.x <= r.rect.x + r.rect.w &&
        p.y >= r.rect.y &&
        p.y <= r.rect.y + r.rect.h
    );
    return open?.id ?? "office";
  }

  private hitTest(p: MapPoint): Selection | null {
    const spec = this.store?.spec;
    if (!spec) return null;
    // selected props / fixtures use fixtures for exact rects
    const fixtures = this.compiledFixtures;
    if (fixtures) {
      for (let i = fixtures.props.length - 1; i >= 0; i--) {
        const prop = fixtures.props[i];
        if (
          p.x >= prop.rect.x - 4 &&
          p.x <= prop.rect.x + prop.rect.w + 4 &&
          p.y >= prop.rect.y - 4 &&
          p.y <= prop.rect.y + prop.rect.h + 4
        ) {
          if (spec.props.some((sp) => sp.id === prop.id)) return { kind: "prop", id: prop.id };
        }
      }
      const actor = (fixtures.actors ?? []).find(
        (a) => Math.abs(p.x - a.x) <= 18 && Math.abs(p.y - (a.y - 12)) <= 26
      );
      if (actor) return { kind: "prop", id: actor.id };
      const door = fixtures.doors.find((d) => {
        const pad = 18;
        const minX = Math.min(d.gap.x0, d.gap.x1) - pad;
        const maxX = Math.max(d.gap.x0, d.gap.x1) + pad;
        const minY = Math.min(d.gap.y0, d.gap.y1) - pad;
        const maxY = Math.max(d.gap.y0, d.gap.y1) + pad;
        return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
      });
      if (door) {
        const room = spec.rooms.find((r) => r.id === door.roomId);
        const idx = room?.doors?.findIndex((d) => d.side === door.side) ?? -1;
        if (room && idx >= 0) return { kind: "door", roomId: room.id, index: idx };
      }
    }
    for (let i = spec.rooms.length - 1; i >= 0; i--) {
      const r = spec.rooms[i];
      if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) {
        return { kind: "room", id: r.id };
      }
    }
    for (const r of [...(spec.openRegions ?? [])].reverse()) {
      if (
        p.x >= r.rect.x &&
        p.x <= r.rect.x + r.rect.w &&
        p.y >= r.rect.y &&
        p.y <= r.rect.y + r.rect.h
      ) {
        return { kind: "region", id: r.id };
      }
    }
    for (const w of [...(spec.walls ?? [])].reverse()) {
      if (p.x >= w.x - 4 && p.x <= w.x + w.w + 4 && p.y >= w.y - 4 && p.y <= w.y + w.h + 4) {
        return { kind: "wall", id: w.id ?? "" };
      }
    }
    return null;
  }

  private placePropAt(p: MapPoint, fine: boolean): void {
    if (!this.store) return;
    const object = this.selectedObject();
    const def = PROP_CATALOG[object];
    if (!def) {
      this.editorStatus.set(EDITOR_ERRORS.unknownCatalogObject(object));
      return;
    }
    const zone = this.zoneAt(p);
    const id = this.store.nextPropId(object);
    const snapped = { x: snapValue(p.x, fine), y: snapValue(p.y, fine) };
    if (def.surface === "actor") {
      this.store.addProp({
        id,
        object,
        zone,
        x: snapped.x,
        y: snapped.y,
        facing: this.propFacing(),
      });
    } else if (def.surface === "tabletop") {
      const spec = this.store.spec;
      const supports = spec.props
        .filter((pr) => {
          if (pr.on) return false;
          const d = PROP_CATALOG[pr.object];
          if (d?.surface !== "ground" || typeof pr.x !== "number" || typeof pr.y !== "number")
            return false;
          const fp = d.footprint ?? { w: 24, h: 24 };
          const dx = p.x - pr.x;
          const dy = p.y - pr.y;
          return Math.abs(dx) <= fp.w / 2 + 16 && Math.abs(dy) <= fp.h / 2 + 16;
        })
        .sort((a, b) => {
          const da = Math.hypot(p.x - (a.x ?? 0), p.y - (a.y ?? 0));
          const db = Math.hypot(p.x - (b.x ?? 0), p.y - (b.y ?? 0));
          return da - db;
        });
      const support = supports[0];
      if (!support || typeof support.x !== "number" || typeof support.y !== "number") {
        this.editorStatus.set(EDITOR_ERRORS.tabletopNeedsSupport);
        return;
      }
      const dx = snapValue(p.x - support.x, fine);
      const dy = snapValue(p.y - support.y, fine);
      this.store.addProp({ id, object, zone: support.zone ?? zone, on: support.id, dx, dy });
    } else if (def.surface === "wall") {
      this.store.addProp({
        id,
        object,
        zone,
        x: snapValue(p.x, fine) + 8,
        y: snapValue(p.y, fine),
        ...(this.propAccent() ? { accent: this.propAccent() } : {}),
        ...(this.propVariant() ? { variant: this.propVariant() } : {}),
      });
    } else {
      this.store.addProp({
        id,
        object,
        zone,
        x: snapped.x,
        y: snapped.y,
        facing: this.propFacing(),
        ...(this.propAccent() ? { accent: this.propAccent() } : {}),
        ...(this.propVariant() ? { variant: this.propVariant() } : {}),
      });
    }
    this.selected.set({ kind: "prop", id });
    this.editorStatus.set(EDITOR_STATUS.placed(id));
    this.drawOverlay();
  }

  private placeDoorAt(p: MapPoint): void {
    const spec = this.store?.spec;
    if (!spec || !this.store) return;
    const room = [...spec.rooms]
      .reverse()
      .find((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
    if (!room) {
      this.editorStatus.set(EDITOR_ERRORS.doorNeedsRoom);
      return;
    }
    const side = this.doorSide();
    const span = side === "north" || side === "south" ? room.w : room.h;
    const width = Math.max(48, Math.min(Math.round(span - 16), Math.round(this.doorWidth())));
    const baseCenter =
      side === "north" || side === "south" ? room.x + room.w / 2 : room.y + room.h / 2;
    const clickAlong = side === "north" || side === "south" ? p.x : p.y;
    let offset = Math.round((clickAlong - baseCenter) / 4) * 4;
    const maxOffset = Math.max(0, span / 2 - width / 2 - 8);
    offset = Math.max(-maxOffset, Math.min(maxOffset, offset));
    const index = room.doors?.length ?? 0;
    this.store.addDoor(room.id, { side, width, offset });
    this.selected.set({ kind: "door", roomId: room.id, index });
    this.editorStatus.set(EDITOR_STATUS.addedDoor(side, room.id));
  }

  private placeSpawn(p: MapPoint, fine: boolean): void {
    this.store?.setSpawn(snapValue(p.x, fine), snapValue(p.y, fine));
    this.editorStatus.set(EDITOR_STATUS.spawnSet);
  }

  private placeStart(p: MapPoint, fine: boolean): void {
    const spec = this.store?.spec;
    if (!spec || !this.store) return;
    const existing = (spec.starts ?? []).map((s) => s.id);
    let n = 1;
    while (existing.includes(`start_${n}`)) n++;
    const id = `start_${n}`;
    this.store.addStart({
      id,
      label: EDITOR_LABELS.numberedRouteStartLabel(n),
      x: snapValue(p.x, fine),
      y: snapValue(p.y, fine),
      zone: this.zoneAt(p),
    });
    this.editorStatus.set(EDITOR_STATUS.addedRouteStart(id));
  }

  private paintFloorAt(p: MapPoint): void {
    const changed = this.store?.paintFloorAt(p.x, p.y, {
      kind: this.floorKind(),
      theme: this.floorTheme(),
      ...(this.floorPattern() ? { pattern: this.floorPattern() } : {}),
    });
    this.editorStatus.set(changed ? EDITOR_STATUS.floorPainted : EDITOR_STATUS.noFloorZone);
  }

  private eraseAt(p: MapPoint): void {
    const hit = this.hitTest(p);
    if (!hit || !this.store) {
      this.editorStatus.set(EDITOR_ERRORS.nothingToErase);
      return;
    }
    this.selected.set(hit);
    this.deleteSelection();
    this.editorStatus.set(EDITOR_STATUS.deleted);
  }

  private walkClick(p: MapPoint): void {
    const ctrl = this.walkController;
    if (!ctrl) return;
    const seat = this.walkSeats?.atPoint(p.x, p.y, 1);
    if (seat && ctrl.clickSeat(seat)) {
      this.walkStatus.set(EDITOR_STATUS.walkingToSeat(seat.id));
    } else if (ctrl.clickFloor(p.x, p.y)) {
      this.walkStatus.set(EDITOR_STATUS.walking);
    }
    this.walkLabel = this.walkStatus();
  }

  private debugClickSeat(seatId: string): boolean {
    const seat = this.walkSeats?.byId.get(seatId);
    if (!seat || !this.walkController) return false;
    const ok = this.walkController.clickSeat(seat);
    if (ok) this.walkStatus.set(EDITOR_STATUS.walkingToSeat(seat.id));
    return ok;
  }

  // --- keyboard shortcuts --------------------------------------------------
  private handleKeyDown(event: KeyboardEvent): void {
    if (event.key === "Escape" && (this.preparing() || this.error())) {
      event.preventDefault();
      this.closeEditor();
      return;
    }
    if (event.key === "Tab") {
      const workspace = this.workspace()?.nativeElement ?? null;
      if (workspace) {
        if (modalFocusables(workspace).length === 0) {
          event.preventDefault();
          workspace.focus();
        } else {
          trapModalTabKey(event, workspace);
        }
      }
      return;
    }
    if (!this.ready() || isTyping()) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.code === "Space" && !mod) {
      const target = event.target instanceof Element ? event.target : null;
      const formField = target?.closest("input, textarea, select, [contenteditable='true']");
      const interactive = target?.closest("button, a, [role='button']");
      if (!formField && (!interactive || this.canvasHover)) {
        this.viewport.spaceHeld.set(true);
        event.preventDefault();
      }
      return;
    }
    if (!mod && (key === "+" || key === "=")) {
      event.preventDefault();
      this.viewport.zoomStep(1);
      return;
    }
    if (!mod && (key === "-" || key === "_")) {
      event.preventDefault();
      this.viewport.zoomStep(-1);
      return;
    }
    if (!mod && key === "0") {
      event.preventDefault();
      this.viewport.fitToViewport();
      return;
    }
    if (!mod && key === "1") {
      event.preventDefault();
      this.viewport.setActualZoom();
      return;
    }
    if (mod && key === "z") {
      event.preventDefault();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key === "y") {
      event.preventDefault();
      this.redo();
      return;
    }
    if (this.walktest()) {
      if (
        ["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(
          key
        )
      ) {
        this.walkKeys.add(key);
        if (key.startsWith("arrow")) event.preventDefault();
      }
      if (key === "escape") this.toggleWalktest();
      return;
    }
    if (key === "escape") {
      if (this.drag) {
        this.drag = null;
        this.ghost = null;
      } else {
        this.selected.set(null);
        this.highlight.set(null);
      }
      this.bumpTick();
      this.drawOverlay();
      return;
    }
    if (key === "delete" || key === "backspace") {
      event.preventDefault();
      this.deleteSelection();
      return;
    }
    if (key === "r") {
      this.rotateSelectedProp();
      return;
    }
    const arrow =
      key === "arrowleft"
        ? [-1, 0]
        : key === "arrowright"
          ? [1, 0]
          : key === "arrowup"
            ? [0, -1]
            : key === "arrowdown"
              ? [0, 1]
              : null;
    if (arrow) {
      event.preventDefault();
      this.nudgeSelection(arrow[0] * 16, arrow[1] * 16);
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    this.walkKeys.delete(event.key.toLowerCase());
    if (event.code === "Space") this.viewport.spaceHeld.set(false);
  }

  private nudgeSelection(dx: number, dy: number): void {
    const sel = this.selected();
    if (!sel || !this.store) return;
    if (sel.kind === "prop") {
      const prop = this.store.spec.props.find((p) => p.id === sel.id);
      if (!prop) return;
      if (prop.on) {
        this.store.updateProp(prop.id, { dx: (prop.dx ?? 0) + dx, dy: (prop.dy ?? 0) + dy });
      } else if (typeof prop.x === "number" && typeof prop.y === "number") {
        this.store.updateProp(prop.id, { x: prop.x + dx, y: prop.y + dy });
      }
    } else if (sel.kind === "room") {
      const room = this.store.spec.rooms.find((r) => r.id === sel.id);
      if (room) this.store.updateRoom(room.id, { x: room.x + dx, y: room.y + dy });
    } else if (sel.kind === "region") {
      const region = this.store.spec.openRegions?.find((r) => r.id === sel.id);
      if (region) {
        this.store.updateOpenRegion(region.id, {
          rect: { ...region.rect, x: region.rect.x + dx, y: region.rect.y + dy },
        });
      }
    } else if (sel.kind === "wall") {
      const wall = this.store.spec.walls?.find((w) => w.id === sel.id);
      if (wall) this.store.updateWall(sel.id, { x: wall.x + dx, y: wall.y + dy });
    }
  }

  // --- templates ------------------------------------------------------
  stampTemplate(templateId: string): void {
    if (!this.store) return;
    const id = EDITOR_TEMPLATES.some((t) => t.id === templateId)
      ? (templateId as (typeof EDITOR_TEMPLATES)[number]["id"])
      : "pod";
    const anchor = this.lastPointer ?? {
      x: snapValue(this.mapW() / 2),
      y: snapValue(this.mapH() / 2),
    };
    const spec = this.store.spec;
    const dims =
      id === "pod" ? { w: 152, h: 142 } : id === "booth" ? { w: 152, h: 168 } : { w: 280, h: 200 };
    const kind =
      id === "pod" ? "pod" : id === "booth" ? "booth" : id === "meeting" ? "meeting" : "open_room";
    const roomId = this.store.nextRoomId(kind);
    // Find a non-overlapping anchor near the pointer by nudging diagonally.
    let x = snapValue(anchor.x - dims.w / 2);
    let y = snapValue(anchor.y - dims.h / 2);
    x = Math.max(16, Math.min(spec.size.w - dims.w - 16, x));
    y = Math.max(16, Math.min(spec.size.h - dims.h - 16, y));
    const overlaps = (rx: number, ry: number) =>
      spec.rooms.some(
        (r) =>
          rx < r.x + r.w + 7 && rx + dims.w + 7 > r.x && ry < r.y + r.h + 7 && ry + dims.h + 7 > r.y
      );
    for (let tries = 0; tries < 24 && overlaps(x, y); tries++) {
      x += 64;
      if (x + dims.w > spec.size.w - 16) {
        x = 16;
        y += 64;
      }
      y = Math.max(16, Math.min(spec.size.h - dims.h - 16, y));
    }
    const blueprint = buildTemplateBlueprint(id, roomId, x, y);
    this.store.batch(EDITOR_HISTORY.stampTemplate(id), (draft) => {
      draft.rooms.push(blueprint.room);
      draft.floorZones = draft.floorZones ?? [];
      draft.floorZones.push(blueprint.floor);
      draft.props.push(...blueprint.props);
    });
    this.lastPointer = { x: x + dims.w + 32, y };
    this.selected.set({ kind: "room", id: roomId });
    this.bumpTick();
    this.editorStatus.set(EDITOR_STATUS.stampedTemplate(roomId));
  }

  // --- walktest ------------------------------------------------------------
  toggleWalktest(): void {
    if (this.walktest()) {
      this.stopWalktest();
      return;
    }
    this.startWalktest();
  }

  private startWalktest(): void {
    if (!this.compiledDoc || !this.compiledFixtures) {
      this.editorStatus.set(EDITOR_ERRORS.notCompiledYet);
      return;
    }
    if (this.diagnostics().some((d) => d.severity === "error")) {
      this.editorStatus.set(EDITOR_ERRORS.fixDiagnosticsBeforeWalk);
      return;
    }
    const doc = this.compiledDoc;
    const fixtures = this.compiledFixtures;
    let controller: CharacterController;
    let seats: SeatRegistry;
    try {
      const walls = deriveCollision(doc);
      const bounds = innerBounds(doc);
      const nav = new Nav(walls, doc.size.w, doc.size.h);
      seats = buildSeatRegistry(fixtures);
      const ctx: CharacterControllerContext = {
        walls,
        nav,
        seats,
        mapWidth: doc.size.w,
        mapHeight: doc.size.h,
        minX: bounds.minX,
        maxX: bounds.maxX,
        minY: bounds.minY,
        maxY: bounds.maxY,
      };
      const spawn = fixtures.spawn ?? { x: doc.size.w / 2, y: doc.size.h / 2 };
      controller = new CharacterController(ctx, { x: spawn.x, y: spawn.y });
    } catch (err) {
      this.editorStatus.set(
        EDITOR_ERRORS.walktestFailed(err instanceof Error ? err.message : String(err))
      );
      return;
    }
    this.walkController = controller;
    this.walkSeats = seats;
    this.walkKeys.clear();
    this.walkLabel = "";
    this.walkStatus.set(EDITOR_STATUS.walktestControls);
    this.walktest.set(true);
    this.walkLast = performance.now();
    this.walkRaf = requestAnimationFrame((now) => this.walkTick(now));
    this.drawOverlay();
  }

  private restartWalktestFromLatest(): void {
    this.stopWalktestLoop();
    if (!this.compiledDoc || !this.compiledFixtures) return;
    this.startWalktest();
  }

  private stopWalktestLoop(): void {
    if (this.walkRaf !== null) cancelAnimationFrame(this.walkRaf);
    this.walkRaf = null;
    this.walkController = null;
    this.walkSeats = null;
    this.walkKeys.clear();
  }

  private stopWalktest(): void {
    this.stopWalktestLoop();
    this.walktest.set(false);
    this.walkStatus.set(EDITOR_STATUS.walktestOff);
    this.drawOverlay();
  }

  private walkTick(now: number): void {
    if (!this.walktest() || !this.walkController) return;
    const ctrl = this.walkController;
    const dt = Math.max(0, Math.min(50, now - this.walkLast));
    this.walkLast = now;
    let dx = 0;
    let dy = 0;
    if (this.walkKeys.has("a") || this.walkKeys.has("arrowleft")) dx -= 1;
    if (this.walkKeys.has("d") || this.walkKeys.has("arrowright")) dx += 1;
    if (this.walkKeys.has("w") || this.walkKeys.has("arrowup")) dy -= 1;
    if (this.walkKeys.has("s") || this.walkKeys.has("arrowdown")) dy += 1;
    const res = ctrl.step(dt, { dx, dy, run: this.walkKeys.has("shift") }, { allowAutoSit: true });
    let label = "";
    if (res.seated) label = EDITOR_STATUS.seatedAt(res.seated.id);
    else if (res.moving || ctrl.moving) label = EDITOR_STATUS.walking;
    else if (ctrl.getTarget()) label = EDITOR_STATUS.walkingToTarget;
    else label = EDITOR_STATUS.standingControls;
    if (label !== this.walkLabel) {
      this.walkLabel = label;
      this.walkStatus.set(label);
    }
    this.walkFrame++;
    if (this.walkFrame % 3 === 0) this.drawOverlay();
    if (this.walktest()) this.walkRaf = requestAnimationFrame((t) => this.walkTick(t));
  }

  // --- server validate / publish / export ---------------------------------
  async validateRemote(): Promise<void> {
    if (!this.store || this.publishing()) return;
    this.publishing.set(true);
    this.editorStatus.set(EDITOR_STATUS.validating);
    try {
      const res = await fetchWithTimeout(
        "/admin/maps/default/validate",
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ spec: this.store.spec }),
        },
        {},
        readJsonResponse<ServerDiagnosticResponse>
      );
      const data = res.body;
      if (res.ok && data.ok) {
        this.diagnostics.set(normalizeDiagnostics(data.diagnostics));
        this.editorStatus.set(EDITOR_STATUS.serverValidationPassed);
      } else {
        const ds = normalizeDiagnostics(data.diagnostics);
        if (data.diagnostics?.length) this.diagnostics.set(ds);
        this.editorStatus.set(
          res.status === 403
            ? EDITOR_ERRORS.onlyKeepersValidate
            : ds.length
              ? EDITOR_ERRORS.validationFailedCount(ds.length)
              : EDITOR_ERRORS.validationFailedStatus(res.status)
        );
      }
    } catch (err) {
      this.editorStatus.set(
        isAbortError(err)
          ? EDITOR_ERRORS.validationTimedOut
          : EDITOR_ERRORS.validationUnavailable(err instanceof Error ? err.message : String(err))
      );
    } finally {
      this.publishing.set(false);
    }
  }

  async publish(): Promise<void> {
    if (!this.store || this.publishing()) return;
    const localErrors = this.diagnostics().filter((d) => d.severity === "error");
    if (localErrors.length > 0 || !this.pixelAuditOk) {
      this.editorStatus.set(EDITOR_ERRORS.fixBeforePublish);
      return;
    }
    this.publishing.set(true);
    this.editorStatus.set(EDITOR_STATUS.publishing);
    try {
      const res = await fetchWithTimeout(
        "/admin/maps/default/publish",
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ spec: this.store.spec }),
        },
        {},
        readJsonResponse<ServerDiagnosticResponse>
      );
      const data = res.body;
      if (res.ok && data.ok) {
        const rev = data.mapRev ?? this.revision() + 1;
        this.revision.set(rev);
        const spec = this.store.spec;
        if (spec.meta) spec.meta.revision = rev;
        this.diagnostics.set([]);
        this.editorStatus.set(EDITOR_STATUS.publishedRevision(rev));
        this.publishing.set(false);
        return;
      }
      const ds = normalizeDiagnostics(data.diagnostics);
      if (ds.length) this.diagnostics.set(ds);
      this.editorStatus.set(
        res.status === 403
          ? EDITOR_ERRORS.onlyKeepersPublish
          : ds.length
            ? EDITOR_ERRORS.publishRejectedCount(ds.length)
            : EDITOR_ERRORS.publishFailedStatus(res.status)
      );
    } catch (err) {
      this.editorStatus.set(
        isAbortError(err)
          ? EDITOR_ERRORS.publishTimedOut
          : EDITOR_ERRORS.publishFailed(err instanceof Error ? err.message : String(err))
      );
    } finally {
      this.publishing.set(false);
    }
  }

  exportJson(): void {
    if (!this.store) return;
    if (this.diagnostics().some((d) => d.severity === "error") || !this.pixelAuditOk) {
      this.editorStatus.set(EDITOR_ERRORS.fixBeforeExport);
      return;
    }
    const payload = formatEditorExportJson(this.store.spec, this.revision());
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const pulse: HTMLAnchorElement = document.createElement("a");
    pulse.href = url;
    pulse.download = "layout-v3.json";
    pulse.click();
    URL.revokeObjectURL(url);
    this.editorStatus.set(EDITOR_STATUS.exportedLayout);
  }

  newBlankMap(): void {
    if (!this.store) return;
    const blank: LayoutSpecV3 = {
      schema: "voffice-layout/3",
      version: 3,
      meta: {
        mapId: "default",
        revision: this.revision(),
        name: EDITOR_LABELS.blankMapName,
        profile: "custom",
      },
      size: { w: 960, h: 640 },
      wallThickness: 7,
      bars: [],
      rooms: [
        {
          id: "studio",
          kind: "open_room",
          x: 96,
          y: 96,
          w: 256,
          h: 192,
          cap: 0,
          doors: [{ side: "south", width: 64, offset: 0 }],
          region: {
            name: EDITOR_LABELS.defaultRegionName,
            plaque: EDITOR_LABELS.defaultRegionPlaque,
          },
          floor: { kind: "wood", theme: "sand" },
        },
      ],
      openRegions: [],
      props: [
        { id: "studio_desk", object: "desk", zone: "studio", x: 160, y: 140 },
        { id: "studio_chair", object: "chair", zone: "studio", x: 210, y: 200, facing: "west" },
      ],
      floorZones: [
        {
          id: "studio_floor",
          zone: "studio",
          roomId: "studio",
          layer: 0,
          kind: "wood",
          theme: "sand",
          rect: { x: 96, y: 96, w: 256, h: 192 },
        },
      ],
      spawn: {
        id: "office_spawn",
        label: EDITOR_LABELS.defaultSpawnLabel,
        x: 480,
        y: 480,
        zone: "office",
      },
      starts: [],
      walls: [],
      actors: [],
      portals: [],
    };
    this.store.replaceSpec(blank, EDITOR_HISTORY.newBlankMap);
    this.selected.set(null);
    this.highlight.set(null);
    this.tool.set("select");
    this.lastPointer = null;
    this.stopWalktest();
    this.editorStatus.set(EDITOR_STATUS.startedBlankMap);
    this.bumpTick();
  }

  // --- overlay drawing -----------------------------------------------------
  private drawOverlay(): void {
    const ov = this.overlayCanvas()?.nativeElement;
    if (!ov) return;
    const ctx = ov.getContext("2d");
    if (!ctx) return;
    const w = this.mapW();
    const h = this.mapH();
    if (ov.width !== w) ov.width = w;
    if (ov.height !== h) ov.height = h;
    ctx.clearRect(0, 0, w, h);
    const spec = this.store?.spec;
    if (!spec) return;
    drawEditorOverlay(ctx, {
      width: w,
      height: h,
      spec,
      fixtures: this.compiledFixtures,
      walls: this.compiledWalls,
      solids: this.compiledSolids,
      nav: this.compiledNav,
      showCollision: this.showCollision(),
      showNav: this.showNav(),
      showSeats: this.showSeats(),
      showRegions: this.showRegions(),
      selected: this.selected(),
      selectedPropId: this.selectedProp()?.id ?? null,
      highlight: this.highlight(),
      ghost: this.ghost,
      walkActive: this.walktest(),
      walk: this.walkController,
    });
  }
}
