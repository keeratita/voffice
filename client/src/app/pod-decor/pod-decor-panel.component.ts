import { NgTemplateOutlet } from "@angular/common";
import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { POD_DECOR_CATALOG } from "../../contracts/pod-decor.generated";
import {
  computePodDecorCapacity,
  describePodDecorClearSummary,
  isPodDecorCustomized,
  podDecorCapacityBlockReason,
  type PodDecorBucketCapacity,
  type PodDecorSupportCapacity,
} from "../../podDecor";
import {
  POD_DECOR_ERRORS,
  POD_DECOR_HINTS,
  POD_DECOR_LABELS,
  POD_DECOR_STATUS,
} from "../../podDecorMessages";
import {
  formatVariantLabel,
  POD_DECOR_BRIDGE,
  podDecorSheetHalfFraction,
  type PodDecorTab,
  type PodDecorThumbProvider,
} from "./pod-decor-bridge";
import {
  applyStartingLookToDoc,
  buildAllCatalogCards,
  buildPodInventory,
  buildSelectedInspector,
  buildToolControlSpec,
  cardKey,
  cardMatchesQuery,
  DECOR_THEME_FILTERS,
  isStartingLookActive,
  loadPodDecorPrefs,
  makeToolFromCard,
  savePodDecorPrefs,
  STARTING_LOOKS,
  type CatalogCard,
  type DecorThemeFilter,
  type InspectorOption,
  type PlacementTabId,
  type PodDecorPrefs,
  type PodInventoryRow,
  type SelectedInspector,
  type StartingLook,
  type ToolControlSpec,
} from "./pod-decor-catalog";
import { CatalogDragController, type CatalogDragVisualState } from "./pod-decor-catalog-drag";
import {
  computePopoverLayout,
  type PopoverAnchoredPlacement,
  type PopoverPlacement,
} from "./pod-decor-popover-layout";

type SheetState = "peek" | "half" | "tall";

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

interface PopoverSize {
  readonly width: number;
  readonly height: number;
}

interface StartingLookCard extends StartingLook {
  readonly active: boolean;
  readonly thumb: string | null;
}

interface PlacementPreview {
  readonly valid: boolean;
  readonly reason: string;
}

interface SheetDragState {
  pointerId: number;
  startY: number;
  startState: SheetState;
  moved: boolean;
}

interface CatalogDragPreview {
  readonly title: string;
  readonly thumb: string | null;
  readonly isWall: boolean;
  readonly facingLabel: string | null;
  readonly left: number;
  readonly top: number;
  readonly overWorld: boolean;
  readonly valid: boolean;
  readonly statusText: string;
}

const RAIL_INSET = 364;
const POPOVER_DEFAULT_WIDTH = 304;
const POPOVER_DEFAULT_HEIGHT = 320;
const PHONE_MEDIA = "(max-width: 720px), (pointer: coarse) and (max-height: 520px)";

function nextSheetState(state: SheetState): SheetState {
  if (state === "peek") return "half";
  if (state === "half") return "tall";
  return "peek";
}

function largerSheetState(state: SheetState): SheetState {
  if (state === "peek") return "half";
  if (state === "half") return "tall";
  return "tall";
}

function smallerSheetState(state: SheetState): SheetState {
  if (state === "tall") return "half";
  if (state === "half") return "peek";
  return "peek";
}

@Component({
  selector: "app-pod-decor-panel",
  templateUrl: "./pod-decor-panel.component.html",
  styleUrl: "./pod-decor-panel.component.css",
  imports: [NgTemplateOutlet],
})
export class PodDecorPanelComponent {
  readonly bridge = inject(POD_DECOR_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  readonly catalog = POD_DECOR_CATALOG;
  readonly tabs: Array<{ id: PodDecorTab; label: string }> = [
    { id: "room", label: POD_DECOR_LABELS.tabs.room },
    { id: "floor", label: POD_DECOR_LABELS.tabs.floor },
    { id: "wall", label: POD_DECOR_LABELS.tabs.wall },
    { id: "desk", label: POD_DECOR_LABELS.tabs.desk },
  ];

  readonly phoneLayout = signal(false);
  readonly sheetState = signal<SheetState>("half");
  readonly overflowOpen = signal(false);
  readonly resetPromptOpen = signal(false);
  readonly selectedSupport = signal("");
  readonly catalogQuery = signal("");
  readonly themeFilter = signal<DecorThemeFilter>("all");
  readonly themeFilters = DECOR_THEME_FILTERS;
  readonly roomSearch = signal("");
  readonly viewport = signal<ViewportSize>(
    typeof window !== "undefined"
      ? { width: window.innerWidth || 1280, height: window.innerHeight || 720 }
      : { width: 1280, height: 720 }
  );
  readonly popoverSize = signal<PopoverSize>({
    width: POPOVER_DEFAULT_WIDTH,
    height: POPOVER_DEFAULT_HEIGHT,
  });
  readonly prefs = signal<PodDecorPrefs>(loadPodDecorPrefs());
  readonly catalogDrag = signal<CatalogDragVisualState | null>(null);

  private readonly panelEl = viewChild<ElementRef<HTMLElement>>("panelEl");
  private readonly popoverEl = viewChild<ElementRef<HTMLElement>>("popoverEl");
  private readonly confirmCancelEl = viewChild<ElementRef<HTMLButtonElement>>("confirmCancelEl");

  private pendingOrigin: HTMLElement | null = null;
  private focusOrigin: HTMLElement | null = null;
  private lastSelectionKey = "";
  private lastEnterToken = 0;
  private wasDragging = false;
  private sheetBeforeDrag: SheetState = "half";
  private popoverObserver: ResizeObserver | null = null;
  private sheetDrag: SheetDragState | null = null;
  private suppressSheetClick = false;
  private readonly catalogDragCtrl = new CatalogDragController({
    isOpen: () => this.bridge.open(),
    isBlocked: (card) => !!this.cardBlockReason(card),
    isOverWorld: (x, y) => this.isPointOverWorld(x, y),
    onStart: (card, originEl, overWorld, x, y) => {
      const tool = makeToolFromCard(card, this.activeSupportId() || undefined);
      const started = this.bridge.startCatalogDrag(tool, overWorld, x, y);
      if (started && originEl) this.pendingOrigin = originEl;
      return started;
    },
    onUpdate: (overWorld, x, y) => this.bridge.updateCatalogDrag(overWorld, x, y),
    onEnd: (overWorld, x, y) => this.bridge.endCatalogDrag(overWorld, x, y),
    onCancel: () => this.bridge.cancelCatalogDrag(),
    onVisualChange: (state) => this.catalogDrag.set(state),
  });

  private readonly onWindowResize = (): void => {
    if (typeof window === "undefined") return;
    const width = window.innerWidth || 1280;
    const height = window.innerHeight || 720;
    this.viewport.set({ width, height });
    if (typeof window.matchMedia !== "function") this.phoneLayout.set(width <= 720);
  };

  private readonly onDocumentClick = (event: MouseEvent): void => {
    if (!this.overflowOpen()) return;
    const target = event.target as Element | null;
    if (!target?.closest(".pd-overflow, .pd-overflow-menu")) this.overflowOpen.set(false);
  };

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (this.catalogDragCtrl.isActive()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.catalogDragCtrl.cancel(true);
      return;
    }
    if (this.resetPromptOpen()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.resetPromptOpen.set(false);
      return;
    }
    if (this.overflowOpen()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.overflowOpen.set(false);
    }
  };

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onWindowResize);
      document.addEventListener("click", this.onDocumentClick);
      document.addEventListener("keydown", this.onDocumentKeyDown, true);
    }

    this.bindPhoneMedia();

    this.destroyRef.onDestroy(() => {
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", this.onWindowResize);
        document.removeEventListener("click", this.onDocumentClick);
        document.removeEventListener("keydown", this.onDocumentKeyDown, true);
      }
      this.catalogDragCtrl.destroy();
      this.popoverObserver?.disconnect();
      this.popoverObserver = null;
    });

    effect(() => {
      if (!this.bridge.open()) {
        this.catalogDragCtrl.cancel(false);
      }
    });

    // Keep a weak focus origin so closing the editor returns keyboard users to
    // the catalog card or inventory row that opened it.
    effect(() => {
      const sel = this.bridge.selection();
      const key = sel ? `${sel.kind}:${sel.id}` : "";
      if (key === this.lastSelectionKey) return;
      const previous = this.lastSelectionKey;
      this.lastSelectionKey = key;
      if (key) {
        if (this.pendingOrigin) {
          this.focusOrigin = this.pendingOrigin;
          this.pendingOrigin = null;
        } else if (!previous) {
          const active = typeof document !== "undefined" ? document.activeElement : null;
          if (
            active instanceof HTMLElement &&
            active !== document.body &&
            active !== document.documentElement
          ) {
            this.focusOrigin = active;
          }
        }
        if (
          untracked(() => this.phoneLayout()) &&
          untracked(() => this.sheetState()) === "peek" &&
          !untracked(() => this.bridge.draggingItem())
        ) {
          this.sheetState.set("half");
        }
      } else {
        const origin = this.focusOrigin;
        this.focusOrigin = null;
        const shouldRestore = !untracked(() => this.bridge.activeTool());
        if (this.bridge.open() && shouldRestore) {
          queueMicrotask(() => {
            if (!this.bridge.open() || this.bridge.activeTool()) return;
            if (origin && origin.isConnected) {
              origin.focus({ preventScroll: true });
              return;
            }
            const activeTab =
              typeof document !== "undefined"
                ? document.querySelector<HTMLElement>("#podDecorPanel .pod-decor-tab.active")
                : null;
            activeTab?.focus({ preventScroll: true });
          });
        }
      }
    });

    // Dragging collapses the phone bottom sheet to peek and restores it on release.
    effect(() => {
      const dragging = this.bridge.draggingItem();
      if (dragging === this.wasDragging) return;
      this.wasDragging = dragging;
      if (!untracked(() => this.phoneLayout())) return;
      if (dragging) {
        const current = untracked(() => this.sheetState());
        if (current !== "peek") this.sheetBeforeDrag = current;
        this.sheetState.set("peek");
      } else {
        this.sheetState.set(this.sheetBeforeDrag === "peek" ? "half" : this.sheetBeforeDrag);
      }
    });

    // Enter on a selected item opens and focuses its popover/mobile editor.
    effect(() => {
      const token = this.bridge.enterPopoverToken();
      if (token === this.lastEnterToken) return;
      this.lastEnterToken = token;
      if (!token) return;
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement
      ) {
        this.focusOrigin = active;
      }
      this.focusEditorRoot();
    });

    // Measure the anchored editor so the geometry helper can flip and avoid the rail.
    effect(() => {
      const el = this.popoverEl()?.nativeElement ?? null;
      this.popoverObserver?.disconnect();
      this.popoverObserver = null;
      if (!el) return;
      const measure = (): void => {
        const rect = el.getBoundingClientRect();
        const width = Math.round(el.offsetWidth || rect.width || 0);
        const height = Math.round(el.offsetHeight || rect.height || 0);
        if (width <= 0 || height <= 0) return;
        const prev = untracked(() => this.popoverSize());
        if (prev.width !== width || prev.height !== height) {
          this.popoverSize.set({ width, height });
        }
      };
      measure();
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        this.popoverObserver = observer;
      }
    });

    // Persist recently placed objects alongside favourites.
    effect(() => {
      const recent = this.bridge.recentObjects();
      if (recent.length === 0) return;
      const keys = recent.map((item) => `${item.kind}:${item.object}`);
      const prefs = untracked(() => this.prefs());
      const merged = [...keys, ...prefs.recents.filter((key) => !keys.includes(key))].slice(0, 6);
      if (merged.join("|") === prefs.recents.join("|")) return;
      const next = { ...prefs, recents: merged };
      this.prefs.set(next);
      savePodDecorPrefs(next);
    });

    // Confirmation dialogs start on the safe action.
    effect(() => {
      if (!this.resetPromptOpen()) return;
      queueMicrotask(() => this.confirmCancelEl()?.nativeElement.focus({ preventScroll: true }));
    });
  }

  private bindPhoneMedia(): void {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      this.phoneLayout.set(typeof window !== "undefined" && (window.innerWidth || 1280) <= 720);
      return;
    }
    const mq = window.matchMedia(PHONE_MEDIA);
    const apply = (matches: boolean): void => {
      if (this.phoneLayout() === matches) return;
      this.phoneLayout.set(matches);
      if (matches) this.sheetState.set("half");
      if (this.bridge.open()) {
        this.bridge.reframeCamera({
          right: matches ? 0 : this.bridge.railCollapsed() ? 0 : RAIL_INSET,
          bottom: matches
            ? Math.round(
                (window.innerHeight || 720) * podDecorSheetHalfFraction(window.innerHeight || 720)
              )
            : 0,
        });
      }
    };
    this.phoneLayout.set(mq.matches);
    const onChange = (event: MediaQueryListEvent): void => apply(event.matches);
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      this.destroyRef.onDestroy(() => mq.removeEventListener("change", onChange));
    } else if (typeof mq.addListener === "function") {
      mq.addListener(onChange);
      this.destroyRef.onDestroy(() => mq.removeListener(onChange));
    }
  }

  private readonly activeCards = computed(() => this.bridge.thumbs());
  readonly allCards = computed<readonly CatalogCard[]>(() =>
    buildAllCatalogCards(this.activeCards())
  );

  private readonly cardsByTab = computed<Record<PlacementTabId, readonly CatalogCard[]>>(() => {
    const cards = this.allCards();
    return {
      floor: cards.filter((card) => card.tab === "floor"),
      wall: cards.filter((card) => card.tab === "wall"),
      desk: cards.filter((card) => card.tab === "desk"),
    };
  });

  readonly visibleCatalogCards = computed<readonly CatalogCard[]>(() => {
    const tab = this.bridge.tab();
    if (tab === "room") return [];
    const cards = this.cardsByTab()[tab];
    const theme = this.themeFilter();
    const query = this.catalogQuery();
    return cards.filter(
      (card) => (theme === "all" || card.theme === theme) && cardMatchesQuery(card, query)
    );
  });

  readonly roomSearchResults = computed<readonly CatalogCard[]>(() => {
    const query = this.roomSearch();
    if (!query.trim()) return [];
    return this.allCards().filter((card) => cardMatchesQuery(card, query));
  });

  // Single derived capacity snapshot shared by tab badges, card guards, and the inspector.
  readonly capacity = computed(() =>
    computePodDecorCapacity(this.bridge.doc(), this.bridge.baseDeskId(), this.bridge.supports())
  );

  readonly activeSupportId = computed<string>(() => {
    const chosen = this.selectedSupport();
    const list = this.bridge.supports();
    if (chosen && list.some((support) => support.id === chosen)) return chosen;
    return this.bridge.baseDeskId() ?? list[0]?.id ?? "";
  });

  readonly activeSupportCapacity = computed<PodDecorSupportCapacity | null>(() => {
    const id = this.activeSupportId();
    if (!id) return null;
    return this.capacity().bySupport[id] ?? null;
  });

  readonly placementCapacity = computed<PodDecorBucketCapacity | null>(() => {
    const tab = this.bridge.tab();
    const cap = this.capacity();
    if (tab === "floor") return cap.floor;
    if (tab === "wall") return cap.wall;
    if (tab === "desk") return cap.tabletop;
    return null;
  });

  readonly fullReasonForCurrentTab = computed<string | null>(() => {
    const tab = this.bridge.tab();
    if (tab === "room") return null;
    const kind = tab === "floor" ? "ground" : tab === "wall" ? "wall" : "tabletop";
    const reason = podDecorCapacityBlockReason(
      this.capacity(),
      kind,
      kind === "tabletop" ? this.activeSupportId() : null
    );
    return reason && !reason.endsWith(".") ? `${reason}.` : reason;
  });

  readonly inspector = computed<SelectedInspector | null>(() => {
    const sel = this.bridge.selection();
    const doc = this.bridge.doc();
    if (!sel || !doc) return null;
    return buildSelectedInspector(
      sel,
      doc,
      this.bridge.baseProps(),
      this.bridge.thumbs(),
      this.capacity()
    );
  });

  readonly selectedTitle = computed(() => this.inspector()?.title ?? "");

  readonly placingSpec = computed<ToolControlSpec | null>(() => {
    const tool = this.bridge.activeTool();
    if (!tool) return null;
    return buildToolControlSpec(tool, this.bridge.thumbs());
  });

  readonly placingHint = computed<string>(() => {
    const tool = this.bridge.activeTool();
    if (!tool) return "";
    if (tool.kind === "wall") return POD_DECOR_HINTS.placeWall;
    if (tool.kind === "tabletop") return POD_DECOR_HINTS.placeTabletop;
    return POD_DECOR_HINTS.placeGround;
  });

  readonly previewState = computed<PlacementPreview>(() => {
    const valid = this.bridge.previewValid();
    const reason = this.bridge.previewReason();
    return { valid, reason: valid ? "" : reason || POD_DECOR_ERRORS.cantPlaceThere };
  });

  readonly browseGuidance = computed<string>(() => {
    if (this.bridge.activeTool() || this.bridge.selection()) return "";
    if (this.bridge.tab() === "room") return POD_DECOR_HINTS.browseRoom;
    if (this.bridge.tab() === "floor") return POD_DECOR_HINTS.browseFloor;
    if (this.bridge.tab() === "wall") return POD_DECOR_HINTS.browseWall;
    return POD_DECOR_HINTS.browseDesk;
  });

  readonly statusTone = computed<"busy" | "ok" | "warn">(() => {
    if (this.bridge.saving()) return "busy";
    if (this.bridge.invalidFeedback()) return "warn";
    return "ok";
  });

  readonly statusText = computed<string>(() => {
    if (this.bridge.saving()) return POD_DECOR_STATUS.saving;
    const message = this.bridge.statusMessage();
    // The first-open instruction is carried by the footer guidance; keep the
    // header line for save state and actionable feedback.
    if (!message || message === POD_DECOR_STATUS.selectOrEdit) return POD_DECOR_STATUS.ready;
    return message;
  });

  readonly isCustomized = computed(() => isPodDecorCustomized(this.bridge.doc()));
  readonly resetSummary = computed(() => describePodDecorClearSummary(this.bridge.doc()));

  readonly thumbs = computed<PodDecorThumbProvider | null>(() => this.bridge.thumbs());

  readonly carpetSwatches = computed(() => {
    const thumbs = this.thumbs();
    return this.catalog.floorThemes.map((theme) => ({
      id: theme,
      label: formatVariantLabel(theme),
      ariaLabel: POD_DECOR_LABELS.aria.carpetTheme(formatVariantLabel(theme)),
      thumb: thumbs?.carpet(theme) ?? null,
    }));
  });

  readonly rugPatternCards = computed(() => {
    const thumbs = this.thumbs();
    const doc = this.bridge.doc();
    const previewTheme = doc?.rug?.theme ?? doc?.floorTheme ?? "coral";
    return this.catalog.rugPatterns.map((pattern) => ({
      id: pattern,
      label: formatVariantLabel(pattern),
      ariaLabel: POD_DECOR_LABELS.aria.areaRugPattern(formatVariantLabel(pattern)),
      thumb: thumbs?.rug(pattern, previewTheme) ?? null,
    }));
  });

  readonly rugThemeSwatches = computed(() => {
    const rug = this.bridge.doc()?.rug;
    if (!rug) return [];
    const thumbs = this.thumbs();
    return this.catalog.floorThemes.map((theme) => ({
      id: theme,
      label: formatVariantLabel(theme),
      ariaLabel: POD_DECOR_LABELS.aria.rugColor(formatVariantLabel(theme)),
      thumb: thumbs?.rug(rug.pattern, theme) ?? null,
    }));
  });

  readonly startingLooks = computed<readonly StartingLookCard[]>(() => {
    const doc = this.bridge.doc();
    const thumbs = this.thumbs();
    return STARTING_LOOKS.map((look) => ({
      ...look,
      active: isStartingLookActive(look, doc),
      thumb: thumbs?.rug(look.rugPattern, look.rugTheme) ?? null,
    }));
  });

  readonly inventory = computed(() =>
    buildPodInventory(
      this.bridge.doc(),
      this.bridge.baseProps(),
      this.bridge.supports(),
      this.bridge.thumbs()
    )
  );

  readonly inventoryCount = computed(() =>
    this.inventory().reduce((sum, group) => sum + group.rows.length, 0)
  );

  readonly hiddenRows = computed<readonly PodInventoryRow[]>(() =>
    this.inventory()
      .flatMap((group) => group.rows)
      .filter((row) => row.status === "Hidden")
  );

  readonly favoriteKeys = computed(() => new Set(this.prefs().favorites));

  readonly recentKeys = computed<string[]>(() => {
    const runtime = this.bridge.recentObjects().map((item) => `${item.kind}:${item.object}`);
    const persisted = this.prefs().recents;
    const out: string[] = [];
    for (const key of [...runtime, ...persisted]) {
      if (key && !out.includes(key)) out.push(key);
    }
    return out.slice(0, 6);
  });

  private readonly cardsByKey = computed<Map<string, CatalogCard>>(
    () => new Map(this.allCards().map((card) => [cardKey(card), card]))
  );

  readonly favoriteCards = computed<readonly CatalogCard[]>(() => {
    const byKey = this.cardsByKey();
    return this.prefs()
      .favorites.map((key) => byKey.get(key))
      .filter((card): card is CatalogCard => !!card);
  });

  readonly recentCards = computed<readonly CatalogCard[]>(() => {
    const byKey = this.cardsByKey();
    return this.recentKeys()
      .map((key) => byKey.get(key))
      .filter((card): card is CatalogCard => !!card);
  });

  readonly popoverLayout = computed<PopoverPlacement | null>(() => {
    if (this.phoneLayout()) return null;
    if (!this.inspector()) return null;
    const dragging = this.bridge.draggingItem();
    const size = this.popoverSize();
    const fallbackWidth = dragging ? 168 : POPOVER_DEFAULT_WIDTH;
    const fallbackHeight = dragging ? 42 : POPOVER_DEFAULT_HEIGHT;
    const rect = this.bridge.selectedScreenRect();
    const anchor =
      rect && rect.width > 0 && rect.height > 0
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        : null;
    const viewport = this.viewport();
    const railWidth = this.bridge.railCollapsed() ? 0 : RAIL_INSET;
    return computePopoverLayout({
      anchor,
      popoverWidth: size.width || fallbackWidth,
      popoverHeight: size.height || fallbackHeight,
      viewport: { width: viewport.width, height: viewport.height },
      railWidth,
    });
  });

  capacityLabel(badge: string): string {
    const index = badge.search(/\d+\/\d+/);
    return index >= 0 ? badge.slice(0, index).trim() : badge;
  }

  capacityNumbers(badge: string): string {
    return badge.match(/\d+\/\d+/)?.[0] ?? "";
  }

  tabTitle(tab: PodDecorTab): string {
    return this.tabs.find((item) => item.id === tab)?.label ?? POD_DECOR_LABELS.surfaces.room;
  }

  isRowSelected(row: PodInventoryRow): boolean {
    const sel = this.bridge.selection();
    return !!sel && sel.kind === row.selection.kind && sel.id === row.selection.id;
  }

  readonly catalogDragPreview = computed<CatalogDragPreview | null>(() => {
    const drag = this.catalogDrag();
    if (!drag) return null;
    const spec = this.placingSpec();
    const preview = this.previewState();
    const vp = this.viewport();
    const isTouch = drag.pointerType === "touch";
    const estW = 224;
    const estH = 56;
    let left = isTouch ? drag.clientX - estW / 2 : drag.clientX + 16;
    if (!isTouch && left + estW > vp.width - 8) left = drag.clientX - estW - 12;
    left = Math.max(8, Math.min(Math.max(8, vp.width - estW - 8), Math.round(left)));
    const rawTop = isTouch ? drag.clientY - 64 : drag.clientY - 24;
    const top = Math.max(8, Math.min(Math.max(8, vp.height - estH - 8), Math.round(rawTop)));
    return {
      title: spec?.title ?? drag.card.label,
      thumb: spec?.thumb ?? drag.card.thumb,
      isWall: spec?.isWall ?? drag.card.kind === "wall",
      facingLabel: spec?.facingLabel ?? null,
      left,
      top,
      overWorld: drag.overWorld,
      valid: !drag.overWorld || preview.valid,
      statusText: !drag.overWorld
        ? POD_DECOR_STATUS.dropInPod
        : preview.valid
          ? POD_DECOR_STATUS.placeHere
          : preview.reason,
    };
  });

  isToolActive(card: CatalogCard): boolean {
    const tool = this.bridge.activeTool();
    if (!tool) return false;
    return tool.kind === card.kind && tool.object === card.object;
  }

  isDraggingCard(card: CatalogCard): boolean {
    return this.catalogDrag()?.cardKey === cardKey(card);
  }

  isFavorite(card: CatalogCard): boolean {
    return this.favoriteKeys().has(cardKey(card));
  }

  supportCapacity(id: string): PodDecorSupportCapacity | null {
    return this.capacity().bySupport[id] ?? null;
  }

  supportBlockReason(id: string): string | null {
    return podDecorCapacityBlockReason(this.capacity(), "tabletop", id);
  }

  cardBlockReason(card: CatalogCard): string | null {
    return podDecorCapacityBlockReason(
      this.capacity(),
      card.kind,
      card.kind === "tabletop" ? this.activeSupportId() : null
    );
  }

  onTabClick(tab: PodDecorTab): void {
    this.catalogQuery.set("");
    this.overflowOpen.set(false);
    this.bridge.setTab(tab);
  }

  onTabKeydown(index: number, event: KeyboardEvent): void {
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (index + 1) % this.tabs.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + this.tabs.length) % this.tabs.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = this.tabs.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    const tab = this.tabs[next];
    if (!tab) return;
    this.onTabClick(tab.id);
    queueMicrotask(() => {
      if (typeof document === "undefined") return;
      document.getElementById(`podDecorTab-${tab.id}`)?.focus({ preventScroll: true });
    });
  }

  onCatalogInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.catalogQuery.set(input?.value ?? "");
  }

  clearCatalogQuery(): void {
    this.catalogQuery.set("");
  }

  setThemeFilter(theme: DecorThemeFilter): void {
    this.themeFilter.set(theme);
  }

  onRoomSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.roomSearch.set(input?.value ?? "");
  }

  clearRoomSearch(): void {
    this.roomSearch.set("");
  }

  toggleFavorite(card: CatalogCard): void {
    const key = cardKey(card);
    const prefs = this.prefs();
    const favorites = prefs.favorites.includes(key)
      ? prefs.favorites.filter((item) => item !== key)
      : [...prefs.favorites, key];
    const next = { ...prefs, favorites };
    this.prefs.set(next);
    savePodDecorPrefs(next);
  }

  private rememberOrigin(target: EventTarget | null): void {
    if (target instanceof HTMLElement) this.pendingOrigin = target;
  }

  private isPointOverWorld(clientX: number, clientY: number): boolean {
    const panelRect = this.panelEl()?.nativeElement.getBoundingClientRect();
    if (
      panelRect &&
      panelRect.width > 0 &&
      panelRect.height > 0 &&
      clientX >= panelRect.left &&
      clientX <= panelRect.right &&
      clientY >= panelRect.top &&
      clientY <= panelRect.bottom
    ) {
      return false;
    }
    if (typeof document !== "undefined" && typeof document.elementFromPoint === "function") {
      const target = document.elementFromPoint(clientX, clientY);
      return !!target?.closest(".world");
    }
    return true;
  }

  onCardPointerDown(card: CatalogCard, event: PointerEvent): void {
    this.catalogDragCtrl.onPointerDown(card, cardKey(card), event);
  }

  placeCard(card: CatalogCard, event?: Event): void {
    if (this.catalogDragCtrl.consumeSuppressedClick()) return;
    if (event) this.rememberOrigin(event.currentTarget);
    const tool = makeToolFromCard(card, this.activeSupportId() || undefined);
    this.bridge.selectTool(tool);
  }

  selectRow(row: PodInventoryRow, event: Event): void {
    this.rememberOrigin(event.currentTarget);
    this.bridge.selectItem(row.selection);
  }

  restoreHiddenRow(row: PodInventoryRow, event: Event): void {
    this.rememberOrigin(event.currentTarget);
    this.bridge.selectItem(row.selection);
    this.bridge.restoreSelected();
    this.focusEditorRoot();
  }

  selectSupport(id: string): void {
    this.selectedSupport.set(id);
    const tool = this.bridge.activeTool();
    if (tool?.kind === "tabletop") {
      this.bridge.updateActiveTool({ support: id });
    }
  }

  applyStartingLook(look: StartingLook): void {
    const doc = this.bridge.doc();
    if (!doc) return;
    this.bridge.applyDoc(applyStartingLookToDoc(look, doc));
  }

  setFloorTheme(theme: string | null): void {
    this.bridge.setFloorTheme(theme);
  }

  toggleRug(pattern: string): void {
    this.bridge.toggleRug(pattern);
  }

  setRugOff(): void {
    const current = this.bridge.doc()?.rug;
    if (current) this.bridge.toggleRug(current.pattern);
  }

  setRugTheme(theme: string): void {
    this.bridge.setRugTheme(theme);
  }

  setToolStyleOption(option: InspectorOption): void {
    if (option.id === null || option.active) return;
    this.bridge.updateActiveTool({ variant: option.id });
  }

  setToolColorOption(option: InspectorOption): void {
    if (option.id === null || option.active) return;
    const spec = this.placingSpec();
    if (!spec) return;
    if (spec.isPlant) {
      this.bridge.updateActiveTool({ variant: option.id });
    } else {
      this.bridge.updateActiveTool({ accent: option.id });
    }
  }

  rotatePlacement(): void {
    this.bridge.rotateActiveTool();
  }

  cancelPlacement(): void {
    this.bridge.selectTool(null);
  }

  toggleStickyPlace(): void {
    this.bridge.stickyPlace.update((value) => !value);
  }

  onPatternOption(option: InspectorOption): void {
    if (option.id === null || option.active) return;
    this.bridge.setRugPattern(option.id);
  }

  onStyleOption(option: InspectorOption): void {
    if (option.active) return;
    this.bridge.updateSelected({ variant: option.id });
  }

  onColorOption(option: InspectorOption, inspector: SelectedInspector): void {
    if (option.active) return;
    if (inspector.isRug) {
      if (option.id !== null) this.bridge.setRugTheme(option.id);
      return;
    }
    if (inspector.isPlant) {
      if (option.id !== null) this.bridge.updateSelected({ variant: option.id });
      return;
    }
    if (inspector.isAccent) {
      this.bridge.updateSelected({ accent: option.id });
    }
  }

  nudgeSelected(dx: number, dy: number): void {
    this.bridge.nudgeSelected(dx, dy);
  }

  rotateSelected(): void {
    this.bridge.rotateSelected();
  }

  onSecondaryAction(inspector: SelectedInspector): void {
    if (inspector.secondaryAction === "restore") {
      this.bridge.restoreSelected();
      return;
    }
    if (inspector.secondaryAction === "hide" || inspector.secondaryAction === "remove") {
      this.bridge.deleteSelected();
    }
  }

  onPlaceAnother(inspector: SelectedInspector): void {
    if (inspector.placeAnotherDisabledReason || !inspector.canPlaceAnother) return;
    this.bridge.placeAnotherFromSelected();
  }

  closeEditor(): void {
    this.bridge.clearSelection();
  }

  editorHint(inspector: SelectedInspector): string {
    if (inspector.isHidden) return POD_DECOR_HINTS.editorHidden;
    const parts: string[] = [];
    parts.push(
      inspector.canMove ? POD_DECOR_HINTS.editorDragToMove : POD_DECOR_HINTS.editorUseControls
    );
    if (inspector.canRotate) parts.push(POD_DECOR_HINTS.editorRotate);
    if (inspector.canPlaceAnother) parts.push(POD_DECOR_HINTS.editorPlaceAnother);
    if (inspector.secondaryAction === "restore") parts.push(POD_DECOR_HINTS.editorResetPosition);
    parts.push(POD_DECOR_HINTS.editorEscCloses);
    return parts.join(" · ");
  }

  centerOnSelection(): void {
    this.bridge.centerOnSelected();
  }

  private focusEditorRoot(): void {
    queueMicrotask(() => {
      queueMicrotask(() => {
        if (typeof document === "undefined") return;
        const phone = this.phoneLayout();
        const root = phone
          ? document.getElementById("podDecorMobileEditor")
          : (document.getElementById("podDecorPopover") ??
            document.getElementById("podDecorPinnedEdit"));
        if (root && typeof root.focus === "function") {
          root.focus({ preventScroll: true });
        }
      });
    });
  }

  notchStyle(layout: PopoverPlacement): Record<string, string> {
    if (layout.mode !== "anchored") return {};
    const anchored: PopoverAnchoredPlacement = layout;
    if (anchored.notchSide === "left" || anchored.notchSide === "right") {
      return { top: `${anchored.notchOffsetPx}px` };
    }
    if (anchored.notchSide === "top" || anchored.notchSide === "bottom") {
      return { left: `${anchored.notchOffsetPx}px` };
    }
    return {};
  }

  toggleOverflow(): void {
    this.overflowOpen.update((value) => !value);
  }

  openResetPrompt(): void {
    this.overflowOpen.set(false);
    if (!this.isCustomized()) return;
    this.resetPromptOpen.set(true);
  }

  cancelResetPrompt(): void {
    this.resetPromptOpen.set(false);
  }

  onConfirmBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.resetPromptOpen.set(false);
  }

  performReset(): void {
    this.resetPromptOpen.set(false);
    this.bridge.resetPod();
  }

  toggleRail(): void {
    const collapsed = !this.bridge.railCollapsed();
    this.bridge.railCollapsed.set(collapsed);
    if (!this.phoneLayout()) {
      this.bridge.reframeCamera({ right: collapsed ? 0 : RAIL_INSET, bottom: 0 });
    }
  }

  toggleSheet(): void {
    this.sheetState.set(nextSheetState(this.sheetState()));
  }

  sheetHandleLabel(): string {
    const state = this.sheetState();
    const label = POD_DECOR_LABELS.sheetStates[state];
    return POD_DECOR_HINTS.sheetHandleLabel(label);
  }

  onSheetHandleClick(): void {
    if (this.suppressSheetClick) {
      this.suppressSheetClick = false;
      return;
    }
    this.toggleSheet();
  }

  onSheetHandlePointerDown(event: PointerEvent): void {
    if (event.button > 0) return;
    this.sheetDrag = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startState: this.sheetState(),
      moved: false,
    };
    this.suppressSheetClick = false;
    const target = event.currentTarget as HTMLElement | null;
    if (target && typeof target.setPointerCapture === "function") {
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic events in tests may not be active.
      }
    }
  }

  onSheetHandlePointerMove(event: PointerEvent): void {
    const drag = this.sheetDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dy = event.clientY - drag.startY;
    if (Math.abs(dy) < 24) return;
    drag.moved = true;
    const next = dy < 0 ? largerSheetState(drag.startState) : smallerSheetState(drag.startState);
    if (next !== this.sheetState()) this.sheetState.set(next);
  }

  onSheetHandlePointerUp(event: PointerEvent): void {
    const drag = this.sheetDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.sheetDrag = null;
    const target = event.currentTarget as HTMLElement | null;
    if (target && typeof target.releasePointerCapture === "function") {
      try {
        target.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic release errors.
      }
    }
    if (drag.moved) this.suppressSheetClick = true;
  }

  onSheetHandlePointerCancel(): void {
    this.sheetDrag = null;
  }
}
