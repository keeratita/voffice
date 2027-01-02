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
import type {
  DoorSpec,
  FloorZoneSpec,
  LayoutSpecV3,
  OpenRegionSpec,
  PropPlacementV3,
  RoomSpecV3,
} from "../../map/compiler/types";
import { presentPixelBuffer, type LayoutFixtures } from "../../map/stack";
import type { MapDoc } from "../../map/types";
import {
  ALL_WORLD_IMAGE_KEYS,
  loadWorldBakedImages,
  type WorldBakedImages,
} from "../../map/stack/worldAssets";
import {
  mapCompilerErrors,
  normalizeDiagnostics,
  type EditorDiagnostic,
} from "../../editor/diagnostics";
import { EditorStore, snapValue } from "../../editor/store";
import { EDITOR_TEMPLATES, buildTemplateBlueprint } from "../../editor/templates";
import { drawEditorOverlay } from "../../editor/overlayRenderer";
import { EditorViewport } from "../../editor/viewport";
import { isAbortError } from "../http-resource";
import { formatEditorExportJson, normalizeEditorSpec } from "../../editor/spec";
import type { EditorCompileOutput } from "../../editor/compile-protocol";
import { EditorCompileRunner, decodeNavCells } from "../../editor/compileRunner";
import {
  deleteSelectedEntity,
  nudgeSelectedEntity,
  resolveDiagnosticSelection,
  selectionExists,
} from "../../editor/inspectorState";
import { loadDefaultMap, publishMapSpec, validateMapSpec } from "../../editor/mapClient";
import {
  buildDoorPlacement,
  buildPropPlacement,
  buildWallFromDrag,
  clampRectToMap,
  defaultDragRect,
  defaultRoomCap,
  findTemplateAnchor,
  hitTestSpec,
  isCardinalSide,
  newBlankMapSpec,
  rectForDrag,
  resolveTemplateDefinition,
  zoneAtPoint,
  type CardinalSide,
} from "../../editor/tools";
import { WalktestSession } from "../../editor/walktest";
import { EditorLauncherBridge, EDITOR_LAUNCHER_BRIDGE } from "../editor-launcher-bridge";
import { modalFocusables, trapModalTabKey } from "../modal-focus";
import type {
  CatalogView,
  EditorDrag,
  EditorTool,
  FlatRect,
  MapPoint,
  Selection,
} from "../../editor/shell-types";
import {
  EDITOR_ERRORS,
  EDITOR_HISTORY,
  EDITOR_LABELS,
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
  readonly templates = EDITOR_TEMPLATES;

  readonly ready = signal(false);
  readonly error = signal<string | null>(null);
  readonly tick = signal(0);
  readonly tool = signal<EditorTool>("select");
  readonly roomKind = signal("open_room");
  readonly roomWidth = signal(240);
  readonly roomHeight = signal(160);
  readonly doorSide = signal<CardinalSide>("south");
  readonly doorWidth = signal(64);
  readonly doorOffset = signal(0);
  readonly propSearch = signal("");
  readonly selectedObject = signal("desk");
  readonly propFacing = signal<CardinalSide>("south");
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
  private destroyed = false;
  private initGeneration = 0;
  private initController: AbortController | null = null;
  private drag: EditorDrag | null = null;
  private ghost: FlatRect | null = null;
  private lastPointer: MapPoint | null = null;
  private pointerId: number | null = null;
  private canvasHover = false;

  private readonly compiler = new EditorCompileRunner({
    getSpec: () => this.store?.spec ?? null,
    getImages: () => this.images,
    onSuccess: (output, spec) => this.applyCompileOutput(output, spec),
    onFailure: (err, code, status) => this.applyCompileFailure(err, code, status),
  });

  private readonly walkSession = new WalktestSession({
    onStatus: (label) => this.walkStatus.set(label),
    onActiveChange: (active) => this.walktest.set(active),
    onFrame: () => this.drawOverlay(),
  });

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
    this.walkSession.stopLoop();
    this.compiler.dispose();
    this.unsubscribe?.();
    this.unsubscribe = null;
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
      const data = await loadDefaultMap(controller.signal);
      if (!alive()) return;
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
        this.compiler.schedule();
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
      await this.compiler.compileNow();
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
    this.compiler.reset();
    this.walkSession.stopLoop();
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
    getWalkState: () => this.walkSession.debugState(),
    getSelected: () => this.selected(),
    getDiagnosticsCount: () => this.diagnostics().length,
    walktestClickSeat: (seatId: string) => this.walkSession.clickSeat(seatId),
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
      if (this.walktest()) this.walkSession.click({ x, y });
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
        if (isCardinalSide(d.side)) this.doorSide.set(d.side);
        this.doorWidth.set(d.width);
        this.doorOffset.set(d.offset ?? 0);
      }
    }
    this.bumpTick();
    const sel = this.selected();
    if (sel && !selectionExists(spec, sel)) {
      this.selected.set(null);
    }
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

  private applyCompileOutput(output: EditorCompileOutput, spec: LayoutSpecV3): void {
    this.compiledDoc = output.mapDoc;
    this.compiledFixtures = output.fixtures;
    this.compiledWalls = output.walls;
    this.compiledSolids = output.solids;
    this.compiledNav = output.nav
      ? { nx: output.nav.nx, ny: output.nav.ny, cells: decodeNavCells(output.nav.cellsBase64) }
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
    } else if (output.audit && output.frame) {
      const audit = output.audit;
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
    this.diagnostics.set(diags);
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
    if (!isCardinalSide(value)) return;
    this.doorSide.set(value);
    const selectedDoor = this.selectedDoor();
    if (selectedDoor) {
      this.store?.updateDoor(selectedDoor.room.id, selectedDoor.index, { side: value });
    }
  }

  onDoorWidthChange(e: Event): void {
    const n = numberFromEvent(e);
    if (n === null) return;
    const width = Math.max(48, Math.round(n));
    this.doorWidth.set(width);
    const selectedDoor = this.selectedDoor();
    if (selectedDoor) {
      this.store?.updateDoor(selectedDoor.room.id, selectedDoor.index, { width });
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
    if (!isCardinalSide(value)) return;
    this.propFacing.set(value);
    const prop = this.selectedProp();
    if (prop) this.store?.updateProp(prop.id, { facing: value });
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
        this.resetWorkspaceSpec(spec, EDITOR_HISTORY.importLayoutJson);
        this.revision.set(revision);
        this.editorStatus.set(EDITOR_STATUS.imported(file.name));
        if (input) input.value = "";
      })
      .catch((err) => {
        this.editorStatus.set(
          EDITOR_ERRORS.importFailed(err instanceof Error ? err.message : String(err))
        );
        if (input) input.value = "";
      });
  }

  private resetWorkspaceSpec(spec: LayoutSpecV3, label: string): void {
    this.store?.replaceSpec(spec, label);
    this.selected.set(null);
    this.highlight.set(null);
    this.tool.set("select");
    this.lastPointer = null;
    this.walkSession.stop();
    this.bumpTick();
  }

  deleteSelection(): void {
    const sel = this.selected();
    if (!sel || !this.store) return;
    deleteSelectedEntity(this.store, sel);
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
    if (diag.entityId && this.store) {
      const target = resolveDiagnosticSelection(this.store.spec, diag.entityId);
      if (target) this.selected.set(target);
    }
    this.bumpTick();
    this.drawOverlay();
  }

  closeEditor(): void {
    this.launcher.close();
  }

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
    this.hoverCoords.set(EDITOR_LABELS.coords(p.x, p.y));
    const ov = this.overlayCanvas()?.nativeElement;
    if (e.button !== 0 || this.publishing()) return;
    if (this.walktest()) {
      this.walkSession.click(p);
      return;
    }
    const tool = this.tool();
    if (tool === "select") {
      const hit = this.store ? hitTestSpec(this.store.spec, this.compiledFixtures, p) : null;
      this.selected.set(hit);
      this.bumpTick();
      if (hit?.kind === "prop") {
        this.drag = { kind: "move", start: p, cur: p, fine: e.altKey, propId: hit.id };
        this.pointerId = e.pointerId;
        this.capturePointer(ov, e.pointerId);
      }
      this.drawOverlay();
      return;
    }
    if (tool === "prop") return this.placePropAt(p, e.altKey);
    if (tool === "door") return this.placeDoorAt(p);
    if (tool === "floor") return this.paintFloorAt(p);
    if (tool === "spawn") return this.placeSpawn(p, e.altKey);
    if (tool === "start") return this.placeStart(p, e.altKey);
    if (tool === "erase") return this.eraseAt(p);
    this.drag = { kind: tool, start: p, cur: p, fine: e.altKey };
    this.ghost = rectForDrag(tool, p, p, e.altKey, this.store?.spec ?? null, this.compiledFixtures);
    this.pointerId = e.pointerId;
    this.capturePointer(ov, e.pointerId);
    this.drawOverlay();
  }

  private capturePointer(ov: HTMLCanvasElement | undefined, pointerId: number): void {
    try {
      ov?.setPointerCapture(pointerId);
    } catch {
      // Headless/test environments may not support pointer capture.
    }
  }

  onPointerMove(e: PointerEvent): void {
    if (!this.ready()) return;
    if (this.viewport.movePan(e)) return;
    const p = this.pointFromEvent(e);
    if (!p) return;
    this.lastPointer = p;
    this.hoverCoords.set(EDITOR_LABELS.coords(p.x, p.y));
    if (this.drag) {
      this.drag.cur = p;
      this.drag.fine = e.altKey;
      this.ghost = rectForDrag(
        this.drag.kind,
        this.drag.start,
        p,
        e.altKey,
        this.store?.spec ?? null,
        this.compiledFixtures,
        this.drag.propId
      );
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
        this.store.moveProp(drag.propId, snapValue(p.x, e.altKey), snapValue(p.y, e.altKey));
        this.editorStatus.set(EDITOR_STATUS.moved(drag.propId));
      }
      this.drawOverlay();
      return;
    }
    if (drag.kind === "room") {
      const rect = clampRectToMap(
        moved
          ? rectForDrag("room", drag.start, p, e.altKey, this.store.spec, this.compiledFixtures)
          : defaultDragRect("room", p, this.roomWidth(), this.roomHeight()),
        this.mapW(),
        this.mapH()
      );
      const kind = this.roomKind();
      const id = this.store.nextRoomId(kind);
      this.store.addRoom({
        id,
        kind,
        ...rect,
        cap: defaultRoomCap(kind),
        doors: [],
        floor: { kind: this.floorKind(), theme: this.floorTheme() },
      });
      this.selected.set({ kind: "room", id });
      this.tool.set("select");
      this.editorStatus.set(EDITOR_STATUS.addedRoom(kind, id));
    } else if (drag.kind === "region") {
      const rect = clampRectToMap(
        moved
          ? rectForDrag("region", drag.start, p, e.altKey, this.store.spec, this.compiledFixtures)
          : defaultDragRect("region", p, this.roomWidth(), this.roomHeight()),
        this.mapW(),
        this.mapH()
      );
      const id = this.store.nextRegionId();
      const name = this.regionName().trim() || id;
      this.store.addOpenRegion({ id, name, plaque: name.toUpperCase(), rect });
      this.selected.set({ kind: "region", id });
      this.tool.set("select");
      this.editorStatus.set(EDITOR_STATUS.addedOpenRegion(name));
    } else if (drag.kind === "wall") {
      const id = this.store.nextWallId();
      this.store.addWall(buildWallFromDrag(id, drag.start, p, moved, e.altKey));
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

  private placePropAt(p: MapPoint, fine: boolean): void {
    if (!this.store) return;
    const object = this.selectedObject();
    const id = this.store.nextPropId(object);
    const result = buildPropPlacement(this.store.spec, {
      id,
      object,
      point: p,
      fine,
      facing: this.propFacing(),
      accent: this.propAccent(),
      variant: this.propVariant(),
    });
    if (!result.ok) {
      this.editorStatus.set(result.error);
      return;
    }
    this.store.addProp(result.prop);
    this.selected.set({ kind: "prop", id });
    this.editorStatus.set(EDITOR_STATUS.placed(id));
    this.drawOverlay();
  }

  private placeDoorAt(p: MapPoint): void {
    if (!this.store) return;
    const placement = buildDoorPlacement(this.store.spec, p, this.doorSide(), this.doorWidth());
    if (!placement) {
      this.editorStatus.set(EDITOR_ERRORS.doorNeedsRoom);
      return;
    }
    this.store.addDoor(placement.roomId, placement.door);
    this.selected.set({ kind: "door", roomId: placement.roomId, index: placement.index });
    this.editorStatus.set(EDITOR_STATUS.addedDoor(placement.door.side, placement.roomId));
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
      zone: zoneAtPoint(spec, p),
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
    const hit = this.store ? hitTestSpec(this.store.spec, this.compiledFixtures, p) : null;
    if (!hit || !this.store) {
      this.editorStatus.set(EDITOR_ERRORS.nothingToErase);
      return;
    }
    this.selected.set(hit);
    this.deleteSelection();
    this.editorStatus.set(EDITOR_STATUS.deleted);
  }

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
      if (this.walkSession.keyDown(key)) event.preventDefault();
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
    if (arrow && this.selected() && this.store) {
      event.preventDefault();
      nudgeSelectedEntity(this.store, this.selected()!, arrow[0] * 16, arrow[1] * 16);
    }
  }

  private handleKeyUp(event: KeyboardEvent): void {
    this.walkSession.keyUp(event.key.toLowerCase());
    if (event.code === "Space") this.viewport.spaceHeld.set(false);
  }

  stampTemplate(templateId: string): void {
    if (!this.store) return;
    const def = resolveTemplateDefinition(templateId);
    const anchor = this.lastPointer ?? {
      x: snapValue(this.mapW() / 2),
      y: snapValue(this.mapH() / 2),
    };
    const roomId = this.store.nextRoomId(def.kind);
    const { x, y } = findTemplateAnchor(this.store.spec, anchor, { w: def.w, h: def.h });
    const blueprint = buildTemplateBlueprint(def.id, roomId, x, y);
    this.store.batch(EDITOR_HISTORY.stampTemplate(def.id), (draft) => {
      draft.rooms.push(blueprint.room);
      draft.floorZones = draft.floorZones ?? [];
      draft.floorZones.push(blueprint.floor);
      draft.props.push(...blueprint.props);
    });
    this.lastPointer = { x: x + def.w + 32, y };
    this.selected.set({ kind: "room", id: roomId });
    this.bumpTick();
    this.editorStatus.set(EDITOR_STATUS.stampedTemplate(roomId));
  }

  toggleWalktest(): void {
    if (this.walktest()) {
      this.walkSession.stop();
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
    const res = this.walkSession.start(this.compiledDoc, this.compiledFixtures);
    if (!res.ok) this.editorStatus.set(res.error);
  }

  private restartWalktestFromLatest(): void {
    this.walkSession.stopLoop();
    if (!this.compiledDoc || !this.compiledFixtures) return;
    this.startWalktest();
  }

  async validateRemote(): Promise<void> {
    if (!this.store || this.publishing()) return;
    this.publishing.set(true);
    this.editorStatus.set(EDITOR_STATUS.validating);
    try {
      const res = await validateMapSpec(this.store.spec);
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
      const res = await publishMapSpec(this.store.spec);
      const data = res.body;
      if (res.ok && data.ok) {
        const rev = data.mapRev ?? this.revision() + 1;
        this.revision.set(rev);
        this.store.setMetaRevision(rev);
        this.diagnostics.set([]);
        this.editorStatus.set(EDITOR_STATUS.publishedRevision(rev));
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
    const link: HTMLAnchorElement = document.createElement("a");
    link.href = url;
    link.download = "layout-v3.json";
    link.click();
    URL.revokeObjectURL(url);
    this.editorStatus.set(EDITOR_STATUS.exportedLayout);
  }

  newBlankMap(): void {
    if (!this.store) return;
    this.resetWorkspaceSpec(newBlankMapSpec(this.revision()), EDITOR_HISTORY.newBlankMap);
    this.editorStatus.set(EDITOR_STATUS.startedBlankMap);
  }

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
      walk: this.walkSession.currentController,
    });
  }
}
