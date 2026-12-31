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
  type PodDecorBucketCapacity,
  type PodDecorSupportCapacity,
} from "../../podDecor";
import {
  formatVariantLabel,
  POD_DECOR_BRIDGE,
  type PodDecorTab,
  type PodDecorThumbProvider,
} from "./pod-decor-bridge";
import {
  applyStartingLookToDoc,
  buildAllCatalogCards,
  buildPodInventory,
  buildSelectedInspector,
  buildToolControlSpec,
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

interface CatalogDragSession {
  pointerId: number;
  pointerType: string;
  card: CatalogCard;
  cardKey: string;
  originEl: HTMLElement | null;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  overWorld: boolean;
  holdTimer: ReturnType<typeof setTimeout> | null;
}

interface CatalogDragVisualState {
  readonly card: CatalogCard;
  readonly cardKey: string;
  readonly pointerType: string;
  readonly clientX: number;
  readonly clientY: number;
  readonly overWorld: boolean;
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
const CATALOG_DRAG_THRESHOLD_PX = 6;
const CATALOG_TOUCH_HOLD_MS = 220;
const CATALOG_TOUCH_CANCEL_PX = 8;
const CATALOG_SUPPRESS_CLICK_MS = 300;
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
    { id: "room", label: "Room" },
    { id: "floor", label: "Floor" },
    { id: "wall", label: "Wall" },
    { id: "desk", label: "Desk" },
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
  private catalogDragSession: CatalogDragSession | null = null;
  private suppressClickUntil = 0;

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
    if (this.catalogDragSession?.active) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.clearCatalogDragSession(true);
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

  private readonly onCatalogPointerMove = (event: PointerEvent): void => {
    const session = this.catalogDragSession;
    if (!session || event.pointerId !== session.pointerId) return;
    session.clientX = event.clientX;
    session.clientY = event.clientY;
    if (!session.active) {
      const dist = Math.hypot(event.clientX - session.startX, event.clientY - session.startY);
      if (session.pointerType === "touch") {
        if (dist >= CATALOG_TOUCH_CANCEL_PX) this.clearCatalogDragSession(false);
        return;
      }
      if (dist < CATALOG_DRAG_THRESHOLD_PX) return;
      this.activateCatalogDrag();
      return;
    }
    event.preventDefault();
    const overWorld = this.isPointOverWorld(event.clientX, event.clientY);
    session.overWorld = overWorld;
    this.bridge.updateCatalogDrag(overWorld, event.clientX, event.clientY);
    this.catalogDrag.set({
      card: session.card,
      cardKey: session.cardKey,
      pointerType: session.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
      overWorld,
    });
  };

  private readonly onCatalogPointerUp = (event: PointerEvent): void => {
    const session = this.catalogDragSession;
    if (!session || event.pointerId !== session.pointerId) return;
    const wasActive = session.active;
    const overWorld = wasActive ? this.isPointOverWorld(event.clientX, event.clientY) : false;
    this.clearCatalogDragSession(false);
    if (!wasActive) return;
    this.suppressClickUntil = Date.now() + CATALOG_SUPPRESS_CLICK_MS;
    this.bridge.endCatalogDrag(overWorld, event.clientX, event.clientY);
  };

  private readonly onCatalogPointerCancel = (event: PointerEvent): void => {
    const session = this.catalogDragSession;
    if (!session || event.pointerId !== session.pointerId) return;
    this.clearCatalogDragSession(true);
  };

  private readonly onCatalogWindowBlur = (): void => {
    if (!this.catalogDragSession) return;
    this.clearCatalogDragSession(true);
  };

  private readonly onCatalogTouchMove = (event: TouchEvent): void => {
    if (!this.catalogDragSession?.active) return;
    event.preventDefault();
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
      this.clearCatalogDragSession(true);
      this.popoverObserver?.disconnect();
      this.popoverObserver = null;
    });

    effect(() => {
      if (!this.bridge.open() && this.catalogDragSession) {
        this.clearCatalogDragSession(false);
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
          bottom: matches ? Math.round((window.innerHeight || 720) * 0.46) : 0,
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
    buildAllCatalogCards(this.activeCards(), this.bridge.hasNorthDoor())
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
    const cap = this.placementCapacity();
    if (!cap) return null;
    if (tab === "floor" && cap.full) {
      return `Floor limit reached (${cap.used}/${cap.max}) — remove a floor item to place another.`;
    }
    if (tab === "wall" && cap.full) {
      return `Wall limit reached (${cap.used}/${cap.max}) — remove a wall item to place another.`;
    }
    if (tab === "desk") {
      if (cap.full) {
        return `Desk limit reached (${cap.used}/${cap.max}) — remove a desk item first.`;
      }
      const support = this.activeSupportCapacity();
      if (support?.full) {
        return `${support.label} is full (${support.used}/${support.max}) — remove an item from it first.`;
      }
    }
    return null;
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
    if (tool.kind === "wall") return "Click on the north wall · Esc cancels";
    if (tool.kind === "tabletop") return "Click on a desk or table surface · Esc cancels";
    return "Click inside your pod · Esc cancels";
  });

  readonly previewState = computed<PlacementPreview>(() => {
    const valid = this.bridge.previewValid();
    const reason = this.bridge.previewReason();
    return { valid, reason: valid ? "" : reason || "Can't place there" };
  });

  readonly browseGuidance = computed<string>(() => {
    if (this.bridge.activeTool()) return "";
    if (this.bridge.selection()) {
      return "Edit the selected object in its label. Drag it in the room or use the label controls.";
    }
    if (this.bridge.tab() === "room") {
      return "Style the whole room, restore hidden defaults, or pick an object from the placement tabs.";
    }
    if (this.bridge.tab() === "floor")
      return "Drag a floor card into the pod, or click to arm placement.";
    if (this.bridge.tab() === "wall")
      return "Drag a wall card onto the north wall, or click to arm placement.";
    return "Drag a desk card onto the desk surface, or click to arm placement.";
  });

  readonly statusTone = computed<"busy" | "ok" | "warn">(() => {
    if (this.bridge.saving()) return "busy";
    if (this.bridge.invalidFeedback()) return "warn";
    return "ok";
  });

  readonly statusText = computed<string>(() => {
    if (this.bridge.saving()) return "Saving…";
    return this.bridge.statusMessage() || "Ready";
  });

  readonly isCustomized = computed(() => isPodDecorCustomized(this.bridge.doc()));
  readonly resetSummary = computed(() => describePodDecorClearSummary(this.bridge.doc()));

  readonly thumbs = computed<PodDecorThumbProvider | null>(() => this.bridge.thumbs());

  readonly carpetSwatches = computed(() => {
    const thumbs = this.thumbs();
    return this.catalog.floorThemes.map((theme) => ({
      id: theme,
      label: formatVariantLabel(theme),
      ariaLabel: `Carpet theme — ${formatVariantLabel(theme)}`,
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
      ariaLabel: `Area rug — ${formatVariantLabel(pattern)}`,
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
      ariaLabel: `Rug color — ${formatVariantLabel(theme)}`,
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

  readonly baseRows = computed<readonly PodInventoryRow[]>(() =>
    this.inventory()
      .flatMap((group) => group.rows)
      .filter((row) => row.selection.kind.startsWith("base"))
  );

  readonly roomDefaultRows = computed<readonly PodInventoryRow[]>(() =>
    this.baseRows().filter((row) => row.status !== "Hidden")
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

  readonly favoriteCards = computed<readonly CatalogCard[]>(() => {
    const byKey = new Map(this.allCards().map((card) => [`${card.kind}:${card.object}`, card]));
    return this.prefs()
      .favorites.map((key) => byKey.get(key))
      .filter((card): card is CatalogCard => !!card);
  });

  readonly recentCards = computed<readonly CatalogCard[]>(() => {
    const byKey = new Map(this.allCards().map((card) => [`${card.kind}:${card.object}`, card]));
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
    return this.tabs.find((item) => item.id === tab)?.label ?? "Room";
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
      statusText: !drag.overWorld ? "Drop in pod" : preview.valid ? "Place here" : preview.reason,
    };
  });

  isToolActive(card: CatalogCard): boolean {
    const tool = this.bridge.activeTool();
    if (!tool) return false;
    return tool.kind === card.kind && tool.object === card.object;
  }

  isDraggingCard(card: CatalogCard): boolean {
    return this.catalogDrag()?.cardKey === `${card.kind}:${card.object}`;
  }

  isFavorite(card: CatalogCard): boolean {
    return this.favoriteKeys().has(`${card.kind}:${card.object}`);
  }

  supportCapacity(id: string): PodDecorSupportCapacity | null {
    return this.capacity().bySupport[id] ?? null;
  }

  supportBlockReason(id: string): string | null {
    const support = this.supportCapacity(id);
    const cap = this.capacity().tabletop;
    if (cap.full) return `Desk limit reached (${cap.used}/${cap.max})`;
    if (support?.full) {
      return `${support.label} is full (${support.used}/${support.max}) — remove an item from it first`;
    }
    return null;
  }

  cardBlockReason(card: CatalogCard): string | null {
    const cap = this.capacity();
    if (card.kind === "wall" && cap.wall.full) {
      return `Wall limit reached (${cap.wall.used}/${cap.wall.max}) — remove a wall item to place another`;
    }
    if (card.kind === "ground" && cap.floor.full) {
      return `Floor limit reached (${cap.floor.used}/${cap.floor.max}) — remove a floor item to place another`;
    }
    if (card.kind === "tabletop") {
      if (cap.tabletop.full) {
        return `Desk limit reached (${cap.tabletop.used}/${cap.tabletop.max}) — remove a desk item first`;
      }
      const support = this.activeSupportCapacity();
      if (support?.full) {
        return `${support.label} is full (${support.used}/${support.max}) — remove an item from it first`;
      }
    }
    return null;
  }

  onTabClick(tab: PodDecorTab): void {
    this.catalogQuery.set("");
    this.overflowOpen.set(false);
    this.bridge.setTab(tab);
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
    const key = `${card.kind}:${card.object}`;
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

  private activateCatalogDrag(): void {
    const session = this.catalogDragSession;
    if (!session || session.active) return;
    if (session.holdTimer !== null) {
      clearTimeout(session.holdTimer);
      session.holdTimer = null;
    }
    const overWorld = this.isPointOverWorld(session.clientX, session.clientY);
    const tool = makeToolFromCard(session.card, this.activeSupportId() || undefined);
    if (!this.bridge.startCatalogDrag(tool, overWorld, session.clientX, session.clientY)) {
      this.clearCatalogDragSession(false);
      return;
    }
    if (session.originEl) this.pendingOrigin = session.originEl;
    session.active = true;
    session.overWorld = overWorld;
    if (session.pointerType === "touch" && typeof window !== "undefined") {
      window.addEventListener("touchmove", this.onCatalogTouchMove, { passive: false });
    }
    this.catalogDrag.set({
      card: session.card,
      cardKey: session.cardKey,
      pointerType: session.pointerType,
      clientX: session.clientX,
      clientY: session.clientY,
      overWorld,
    });
  }

  private clearCatalogDragSession(notifyBridge: boolean): void {
    const session = this.catalogDragSession;
    if (!session) return;
    const wasActive = session.active;
    if (session.holdTimer !== null) {
      clearTimeout(session.holdTimer);
      session.holdTimer = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pointermove", this.onCatalogPointerMove);
      window.removeEventListener("pointerup", this.onCatalogPointerUp);
      window.removeEventListener("pointercancel", this.onCatalogPointerCancel);
      window.removeEventListener("blur", this.onCatalogWindowBlur);
      window.removeEventListener("touchmove", this.onCatalogTouchMove);
    }
    this.catalogDragSession = null;
    this.catalogDrag.set(null);
    if (notifyBridge && wasActive) {
      this.suppressClickUntil = Date.now() + CATALOG_SUPPRESS_CLICK_MS;
      this.bridge.cancelCatalogDrag();
    }
  }

  onCardPointerDown(card: CatalogCard, event: PointerEvent): void {
    if (event.button > 0 || this.cardBlockReason(card) || !this.bridge.open()) return;
    if (this.catalogDragSession) return;
    this.suppressClickUntil = 0;
    const pointerType = event.pointerType || "mouse";
    const session: CatalogDragSession = {
      pointerId: event.pointerId,
      pointerType,
      card,
      cardKey: `${card.kind}:${card.object}`,
      originEl: event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      active: false,
      overWorld: false,
      holdTimer: null,
    };
    this.catalogDragSession = session;
    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", this.onCatalogPointerMove);
      window.addEventListener("pointerup", this.onCatalogPointerUp);
      window.addEventListener("pointercancel", this.onCatalogPointerCancel);
      window.addEventListener("blur", this.onCatalogWindowBlur);
    }
    if (pointerType === "touch") {
      session.holdTimer = setTimeout(() => this.activateCatalogDrag(), CATALOG_TOUCH_HOLD_MS);
    }
  }

  placeCard(card: CatalogCard, event?: Event): void {
    if (Date.now() < this.suppressClickUntil) {
      this.suppressClickUntil = 0;
      return;
    }
    this.suppressClickUntil = 0;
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
    if (option.id === null || option.active) return;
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
    if (inspector.isHidden) return "Hidden default — Restore brings it back into the pod.";
    const parts: string[] = [];
    parts.push(inspector.canMove ? "Drag to move · Arrow keys nudge" : "Use the controls to edit");
    if (inspector.canRotate) parts.push("R rotates");
    if (inspector.canPlaceAnother) parts.push("Place another arms a new ghost");
    if (inspector.secondaryAction === "restore") parts.push("Reset position returns it");
    parts.push("Esc closes");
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
    const label = state === "peek" ? "Peek" : state === "half" ? "Half" : "Tall";
    return `Decorator sheet: ${label}. Tap or drag to resize.`;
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
