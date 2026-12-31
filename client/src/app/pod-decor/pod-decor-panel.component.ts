import {
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { POD_DECOR_CATALOG } from "../../contracts/pod-decor.generated";
import {
  formatVariantLabel,
  POD_DECOR_BRIDGE,
  type PodDecorBasePropsMeta,
  type PodDecorFacing,
  type PodDecorSelection,
  type PodDecorTab,
  type PodDecorThumbProvider,
} from "./pod-decor-bridge";
import type { PodDecorDoc } from "../../wire";

interface SwatchOption {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly thumb: string | null;
}

interface InspectorOption {
  readonly id: string | null;
  readonly label: string;
  readonly ariaLabel: string;
  readonly active: boolean;
  readonly thumb: string | null;
}

interface SelectedInspector {
  readonly title: string;
  readonly subtitle: string;
  readonly thumb: string | null;
  readonly isWall: boolean;
  readonly canMove: boolean;
  readonly canRotate: boolean;
  readonly facingLabel: string | null;
  readonly canRemove: boolean;
  readonly removeLabel: string;
  readonly isRug: boolean;
  readonly patternOptions: readonly InspectorOption[];
  readonly styleLabel: string;
  readonly styleOptions: readonly InspectorOption[];
  readonly colorLabel: string;
  readonly colorOptions: readonly InspectorOption[];
  readonly isPlant: boolean;
  readonly isAccent: boolean;
}

interface PlacingBanner {
  readonly title: string;
  readonly subtitle: string;
  readonly thumb: string | null;
  readonly isWall: boolean;
  readonly canRotate: boolean;
  readonly facingLabel: string | null;
}

interface PlantComposer {
  readonly id: "plant_large" | "plant_small";
  readonly title: string;
  readonly active: boolean;
  readonly variant: string;
  readonly thumb: string | null;
  readonly species: readonly InspectorOption[];
  readonly glazes: readonly InspectorOption[];
}

interface DecorCard {
  readonly key: string;
  readonly object: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly variant?: string;
  readonly accent?: string;
  readonly allowsFacing?: boolean;
  readonly thumb: string | null;
}

interface DecorGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly DecorCard[];
  readonly kind: "wall" | "tabletop" | "ground";
  readonly compact?: boolean;
}

const WALL_ORDER = [
  "framed_print",
  "pinboard",
  "wall_clock",
  "wall_plaque",
  "wall_shelf",
  "whiteboard",
];

const PLANT_SPECIES = Array.from(
  new Set(POD_DECOR_CATALOG.plantVariants.map((v) => v.split(":")[0]!))
);
const PLANT_GLAZES = Array.from(
  new Set(POD_DECOR_CATALOG.plantVariants.map((v) => v.split(":")[1]!))
);

function makeInspector(
  partial: Pick<SelectedInspector, "title" | "subtitle" | "thumb"> &
    Partial<Omit<SelectedInspector, "title" | "subtitle" | "thumb">>
): SelectedInspector {
  return {
    isWall: false,
    canMove: true,
    canRotate: false,
    facingLabel: null,
    canRemove: true,
    removeLabel: "Remove",
    isRug: false,
    patternOptions: [],
    styleLabel: "",
    styleOptions: [],
    colorLabel: "",
    colorOptions: [],
    isPlant: false,
    isAccent: false,
    ...partial,
  };
}

function plantInspectorOptions(
  object: string,
  effectiveVariant: string,
  facing: PodDecorFacing,
  thumbs: PodDecorThumbProvider | null
): Pick<
  SelectedInspector,
  "styleLabel" | "styleOptions" | "colorLabel" | "colorOptions" | "isPlant"
> {
  const [species = "fig", glaze = "clay"] = effectiveVariant.split(":");
  return {
    isPlant: true,
    styleLabel: "Plant style",
    styleOptions: PLANT_SPECIES.map((sp) => ({
      id: `${sp}:${glaze}`,
      label: formatVariantLabel(sp),
      ariaLabel: `Plant style — ${formatVariantLabel(sp)}`,
      active: species === sp,
      thumb: thumbs?.voxel("ground", object, `${sp}:${glaze}`, undefined, facing) ?? null,
    })),
    colorLabel: "Pot color",
    colorOptions: PLANT_GLAZES.map((gl) => ({
      id: `${species}:${gl}`,
      label: formatVariantLabel(gl),
      ariaLabel: `Pot color — ${formatVariantLabel(gl)}`,
      active: glaze === gl,
      thumb: thumbs?.voxel("ground", object, `${species}:${gl}`, undefined, facing) ?? null,
    })),
  };
}

function variantInspectorOptions(
  variants: readonly string[],
  currentVariant: string | undefined,
  label: string,
  thumbOf: (variant: string) => string | null
): readonly InspectorOption[] {
  return variants.map((variant) => ({
    id: variant,
    label: formatVariantLabel(variant),
    ariaLabel: `${label} — ${formatVariantLabel(variant)}`,
    active: currentVariant === variant,
    thumb: thumbOf(variant),
  }));
}

function buildSelectedInspector(
  sel: PodDecorSelection,
  doc: PodDecorDoc,
  base: PodDecorBasePropsMeta | null,
  thumbs: PodDecorThumbProvider | null
): SelectedInspector | null {
  switch (sel.kind) {
    case "rug": {
      if (!doc.rug) return null;
      const { pattern, theme } = doc.rug;
      return makeInspector({
        title: "Area rug",
        subtitle: "Custom · drag or nudge to move",
        thumb: thumbs?.rug(pattern, theme) ?? null,
        isRug: true,
        patternOptions: POD_DECOR_CATALOG.rugPatterns.map((p) => ({
          id: p,
          label: formatVariantLabel(p),
          ariaLabel: `Rug pattern — ${formatVariantLabel(p)}`,
          active: pattern === p,
          thumb: thumbs?.rug(p, theme) ?? null,
        })),
        colorLabel: "Color",
        colorOptions: POD_DECOR_CATALOG.floorThemes.map((t) => ({
          id: t,
          label: formatVariantLabel(t),
          ariaLabel: `Rug color — ${formatVariantLabel(t)}`,
          active: theme === t,
          thumb: thumbs?.rug(pattern, t) ?? null,
        })),
      });
    }

    case "baseChair": {
      if (!base?.chair) return null;
      const currentAccent = doc.baseChairAccent ?? null;
      const facing = base.chair.facing ?? "south";
      return makeInspector({
        title: base.chair.label,
        subtitle: "Map default · fixed position",
        thumb:
          thumbs?.voxel("ground", "chair", undefined, currentAccent ?? base.chair.accent, facing) ??
          null,
        canMove: false,
        canRemove: false,
        isAccent: true,
        colorLabel: "Color",
        colorOptions: [
          {
            id: null,
            label: "Default",
            ariaLabel: "Chair color — Default",
            active: !currentAccent,
            thumb: thumbs?.voxel("ground", "chair", undefined, base.chair.accent, facing) ?? null,
          },
          ...POD_DECOR_CATALOG.accentKeys.map((accent) => ({
            id: accent,
            label: formatVariantLabel(accent),
            ariaLabel: `Chair color — ${formatVariantLabel(accent)}`,
            active: currentAccent === accent,
            thumb: thumbs?.voxel("ground", "chair", undefined, accent, facing) ?? null,
          })),
        ],
      });
    }

    case "basePlant": {
      if (!base?.plant) return null;
      const currentVariant =
        doc.basePlantVariant ??
        base.plant.variant ??
        POD_DECOR_CATALOG.objects.plant_small?.defaultVariant ??
        "fig:clay";
      return makeInspector({
        title: base.plant.label,
        subtitle: "Map default · edit to customize",
        thumb: thumbs?.voxel("ground", "plant_small", currentVariant, undefined, "south") ?? null,
        removeLabel: "Hide",
        ...plantInspectorOptions("plant_small", currentVariant, "south", thumbs),
      });
    }

    case "baseWallArt": {
      if (!base?.wallArt) return null;
      const art = base.wallArt;
      const entry = POD_DECOR_CATALOG.objects[art.object];
      const currentVariant = art.variant ?? entry?.defaultVariant;
      return makeInspector({
        title: art.label,
        subtitle: "Map default · edit to customize",
        thumb: thumbs?.wall(art.object, currentVariant) ?? null,
        isWall: true,
        removeLabel: "Hide",
        styleLabel: "Style",
        styleOptions: variantInspectorOptions(
          entry?.variants ?? [],
          currentVariant,
          art.label,
          (v) => thumbs?.wall(art.object, v) ?? null
        ),
      });
    }

    case "baseTabletop": {
      const tp = base?.tabletop.find((p) => p.id === sel.id);
      if (!tp) return null;
      const entry = POD_DECOR_CATALOG.objects[tp.object];
      const currentVariant = tp.variant ?? entry?.defaultVariant;
      const facing = tp.facing ?? "south";
      return makeInspector({
        title: tp.label,
        subtitle: "Map default · desk item",
        thumb: thumbs?.voxel("tabletop", tp.object, currentVariant, undefined, facing) ?? null,
        removeLabel: "Hide",
        styleLabel: "Style",
        styleOptions: variantInspectorOptions(
          entry?.variants ?? [],
          currentVariant,
          tp.label,
          (v) => thumbs?.voxel("tabletop", tp.object, v, undefined, facing) ?? null
        ),
      });
    }

    case "wall": {
      const item = doc.wall?.find((w) => w.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const currentVariant = item.variant ?? entry?.defaultVariant;
      return makeInspector({
        title: label,
        subtitle: "Wall item",
        thumb: thumbs?.wall(item.object, currentVariant) ?? null,
        isWall: true,
        styleLabel: "Style",
        styleOptions: variantInspectorOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.wall(item.object, v) ?? null
        ),
      });
    }

    case "tabletop": {
      const item = doc.tabletop?.find((t) => t.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const currentVariant = item.variant ?? entry?.defaultVariant;
      return makeInspector({
        title: label,
        subtitle: "Desk item",
        thumb: thumbs?.voxel("tabletop", item.object, currentVariant, undefined, "south") ?? null,
        styleLabel: "Style",
        styleOptions: variantInspectorOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.voxel("tabletop", item.object, v, undefined, "south") ?? null
        ),
      });
    }

    case "ground": {
      const item = doc.ground?.find((g) => g.id === sel.id);
      if (!item) return null;
      const entry = POD_DECOR_CATALOG.objects[item.object];
      const label = entry?.label ?? formatVariantLabel(item.object);
      const facing = (item.facing ?? "south") as PodDecorFacing;
      const canRotate = !!entry?.allowsFacing;
      const facingLabel = canRotate ? formatVariantLabel(facing) : null;
      const currentVariant = item.variant ?? entry?.defaultVariant;
      const currentAccent = item.accent ?? entry?.defaultAccent;

      if (item.object === "plant_small" || item.object === "plant_large") {
        const effective = currentVariant ?? "fig:clay";
        return makeInspector({
          title: label,
          subtitle: "Floor item",
          thumb: thumbs?.voxel("ground", item.object, effective, undefined, facing) ?? null,
          canRotate,
          facingLabel,
          ...plantInspectorOptions(item.object, effective, facing, thumbs),
        });
      }

      if (entry?.accents?.length) {
        return makeInspector({
          title: label,
          subtitle: canRotate ? `Floor item · Facing ${facing}` : "Floor item",
          thumb: thumbs?.voxel("ground", item.object, undefined, currentAccent, facing) ?? null,
          canRotate,
          facingLabel,
          isAccent: true,
          colorLabel: "Color",
          colorOptions: entry.accents.map((accent) => ({
            id: accent,
            label: formatVariantLabel(accent),
            ariaLabel: `${label} color — ${formatVariantLabel(accent)}`,
            active: currentAccent === accent,
            thumb: thumbs?.voxel("ground", item.object, undefined, accent, facing) ?? null,
          })),
        });
      }

      return makeInspector({
        title: label,
        subtitle: canRotate ? `Floor item · Facing ${facing}` : "Floor item",
        thumb: thumbs?.voxel("ground", item.object, currentVariant, currentAccent, facing) ?? null,
        canRotate,
        facingLabel,
        styleLabel: "Style",
        styleOptions: variantInspectorOptions(
          entry?.variants ?? [],
          currentVariant,
          label,
          (v) => thumbs?.voxel("ground", item.object, v, undefined, facing) ?? null
        ),
      });
    }
  }
}

@Component({
  selector: "app-pod-decor-panel",
  templateUrl: "./pod-decor-panel.component.html",
  styleUrl: "./pod-decor-panel.component.css",
})
export class PodDecorPanelComponent {
  readonly bridge = inject(POD_DECOR_BRIDGE);
  private readonly destroyRef = inject(DestroyRef);
  readonly catalog = POD_DECOR_CATALOG;
  readonly tabs: Array<{ id: PodDecorTab; label: string }> = [
    { id: "floor", label: "Floor" },
    { id: "wall", label: "Wall" },
    { id: "style", label: "Style" },
    { id: "desk", label: "Desk" },
    { id: "furniture", label: "Furniture" },
  ];

  private readonly panelEl = viewChild<ElementRef<HTMLElement>>("panelEl");
  readonly selectedSupport = signal<string>("");
  readonly catalogQuery = signal<string>("");
  readonly seatingAccent = signal<string | null>(null);
  readonly panelPos = signal<{ x: number; y: number } | null>(null);
  readonly dragging = signal(false);
  private dragState: {
    pointerId: number;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  } | null = null;
  private readonly onResize = (): void => {
    const pos = this.panelPos();
    const el = this.panelEl()?.nativeElement;
    if (!pos || !el) return;
    const rect = el.getBoundingClientRect();
    this.panelPos.set(this.clampPanelPos(pos.x, pos.y, rect.width, rect.height));
  };
  readonly plantDraft = signal<Record<"plant_large" | "plant_small", string>>({
    plant_large: POD_DECOR_CATALOG.objects.plant_large?.defaultVariant ?? "snake:celadon",
    plant_small: POD_DECOR_CATALOG.objects.plant_small?.defaultVariant ?? "fig:clay",
  });

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("resize", this.onResize);
      this.destroyRef.onDestroy(() => window.removeEventListener("resize", this.onResize));
    }
  }

  private clampPanelPos(
    x: number,
    y: number,
    width: number,
    height: number
  ): { x: number; y: number } {
    const pad = 8;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 720;
    const maxX = Math.max(pad, vw - width - pad);
    const maxY = Math.max(pad, vh - height - pad);
    return {
      x: Math.round(Math.max(pad, Math.min(maxX, x))),
      y: Math.round(Math.max(pad, Math.min(maxY, y))),
    };
  }

  onHeadPointerDown(event: PointerEvent): void {
    if (event.button > 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, input, a, select, textarea")) return;
    const el = this.panelEl()?.nativeElement;
    const head = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    this.dragState = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
    };
    this.dragging.set(true);
    if (head && typeof head.setPointerCapture === "function") {
      try {
        head.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not be active.
      }
    }
    event.preventDefault();
  }

  onHeadPointerMove(event: PointerEvent): void {
    const drag = this.dragState;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.panelPos.set(
      this.clampPanelPos(
        event.clientX - drag.offsetX,
        event.clientY - drag.offsetY,
        drag.width,
        drag.height
      )
    );
  }

  onHeadPointerUp(event: PointerEvent): void {
    const drag = this.dragState;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.dragState = null;
    this.dragging.set(false);
    const head = event.currentTarget as HTMLElement | null;
    if (head && typeof head.releasePointerCapture === "function") {
      try {
        head.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore synthetic release errors.
      }
    }
  }

  onHeadDoubleClick(event: MouseEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, input, a, select, textarea")) return;
    this.panelPos.set(null);
  }

  readonly activeSupportId = computed(() => {
    const chosen = this.selectedSupport();
    const list = this.bridge.supports();
    if (chosen && list.some((s) => s.id === chosen)) return chosen;
    return this.bridge.baseDeskId() ?? list[0]?.id ?? "";
  });

  readonly statusTone = computed<"busy" | "ok" | "warn">(() => {
    if (this.bridge.saving()) return "busy";
    const msg = this.bridge.statusMessage();
    if (!msg || msg.startsWith("Saved") || msg.startsWith("Click")) return "ok";
    return "warn";
  });

  readonly placingBanner = computed<PlacingBanner | null>(() => {
    const tool = this.bridge.activeTool();
    if (!tool) return null;
    const entry = this.catalog.objects[tool.object];
    const label = entry?.label ?? formatVariantLabel(tool.object);
    const detailRaw = tool.accent ?? tool.variant;
    const title = detailRaw ? `${label} · ${formatVariantLabel(detailRaw)}` : label;
    const thumbs = this.bridge.thumbs();
    const facing = (tool.facing ?? "south") as PodDecorFacing;
    const thumb =
      tool.kind === "wall"
        ? (thumbs?.wall(tool.object, tool.variant) ?? null)
        : (thumbs?.voxel(tool.kind, tool.object, tool.variant, tool.accent, facing) ?? null);
    return {
      title,
      subtitle:
        tool.kind === "wall"
          ? "Click on the north wall · Esc to cancel"
          : tool.kind === "tabletop"
            ? "Click on the desk surface · Esc to cancel"
            : "Click inside your pod · Esc to cancel",
      thumb,
      isWall: tool.kind === "wall",
      canRotate: tool.kind === "ground" && !!entry?.allowsFacing,
      facingLabel: entry?.allowsFacing ? formatVariantLabel(facing) : null,
    };
  });

  readonly inspector = computed<SelectedInspector | null>(() => {
    const sel = this.bridge.selection();
    const doc = this.bridge.doc();
    if (!sel || !doc) return null;
    return buildSelectedInspector(sel, doc, this.bridge.baseProps(), this.bridge.thumbs());
  });

  readonly carpetSwatches = computed<readonly SwatchOption[]>(() => {
    if (this.bridge.tab() !== "floor") return [];
    const thumbs = this.bridge.thumbs();
    return this.catalog.floorThemes.map((theme) => ({
      id: theme,
      label: formatVariantLabel(theme),
      ariaLabel: `Carpet theme — ${formatVariantLabel(theme)}`,
      thumb: thumbs?.carpet(theme) ?? null,
    }));
  });

  readonly rugPatternCards = computed<readonly SwatchOption[]>(() => {
    if (this.bridge.tab() !== "floor") return [];
    const thumbs = this.bridge.thumbs();
    const doc = this.bridge.doc();
    const previewTheme = doc?.rug?.theme ?? doc?.floorTheme ?? "coral";
    return this.catalog.rugPatterns.map((pattern) => ({
      id: pattern,
      label: formatVariantLabel(pattern),
      ariaLabel: `Area rug — ${formatVariantLabel(pattern)}`,
      thumb: thumbs?.rug(pattern, previewTheme) ?? null,
    }));
  });

  readonly rugThemeSwatches = computed<readonly SwatchOption[]>(() => {
    if (this.bridge.tab() !== "floor") return [];
    const rug = this.bridge.doc()?.rug;
    if (!rug) return [];
    const thumbs = this.bridge.thumbs();
    return this.catalog.floorThemes.map((theme) => ({
      id: theme,
      label: formatVariantLabel(theme),
      ariaLabel: `Rug color — ${formatVariantLabel(theme)}`,
      thumb: thumbs?.rug(rug.pattern, theme) ?? null,
    }));
  });

  readonly wallGroups = computed<readonly DecorGroup[]>(() => {
    if (this.bridge.tab() !== "wall") return [];
    const thumbs = this.bridge.thumbs();
    const hideWhiteboard = this.bridge.hasNorthDoor();
    const entries = Object.entries(this.catalog.objects)
      .filter(([id, entry]) => {
        if (entry.category !== "wall") return false;
        if (id === "whiteboard" && hideWhiteboard) return false;
        return true;
      })
      .sort(([aId, a], [bId, b]) => {
        const ai = WALL_ORDER.indexOf(aId);
        const bi = WALL_ORDER.indexOf(bId);
        if (ai !== -1 && bi !== -1) return ai - bi;
        if (ai !== -1) return -1;
        if (bi !== -1) return 1;
        return a.label.localeCompare(b.label);
      });

    return entries.map(([id, entry]) => {
      const variants = entry.variants?.length ? entry.variants : [entry.defaultVariant];
      const items: DecorCard[] = variants.map((variant) => {
        const variantLabel = variant ? formatVariantLabel(variant) : entry.label;
        return {
          key: `${id}:${variant ?? ""}`,
          object: id,
          label: variant ? variantLabel : entry.label,
          ariaLabel: variant ? `${entry.label} — ${variantLabel}` : entry.label,
          variant,
          thumb: thumbs?.wall(id, variant) ?? null,
        };
      });
      return { id, title: entry.label, kind: "wall", items };
    });
  });

  readonly baseChairDefaultThumb = computed<string | null>(() => {
    if (this.bridge.tab() !== "style") return null;
    const chair = this.bridge.baseProps()?.chair;
    return (
      this.bridge
        .thumbs()
        ?.voxel("ground", "chair", undefined, chair?.accent, chair?.facing ?? "south") ?? null
    );
  });

  readonly chairAccentCards = computed<readonly SwatchOption[]>(() => {
    if (this.bridge.tab() !== "style") return [];
    const thumbs = this.bridge.thumbs();
    return this.catalog.accentKeys.map((accent) => ({
      id: accent,
      label: formatVariantLabel(accent),
      ariaLabel: `Pod chair accent — ${formatVariantLabel(accent)}`,
      thumb: thumbs?.voxel("ground", "chair", undefined, accent, "south") ?? null,
    }));
  });

  readonly seatingAccentCards = computed<readonly SwatchOption[]>(() => {
    if (this.bridge.tab() !== "furniture") return [];
    const thumbs = this.bridge.thumbs();
    return this.catalog.accentKeys.map((accent) => ({
      id: accent,
      label: formatVariantLabel(accent),
      ariaLabel: `Seating style — ${formatVariantLabel(accent)}`,
      thumb: thumbs?.voxel("ground", "chair", undefined, accent, "south") ?? null,
    }));
  });

  readonly basePlantState = computed(() => {
    if (this.bridge.tab() !== "style") return null;
    const thumbs = this.bridge.thumbs();
    const base = this.bridge.baseProps();
    const current =
      this.bridge.doc()?.basePlantVariant ??
      base?.plant?.variant ??
      this.catalog.objects.plant_small?.defaultVariant ??
      "fig:clay";
    const [species = "fig", glaze = "clay"] = current.split(":");
    return {
      variant: current,
      thumb: thumbs?.voxel("ground", "plant_small", current, undefined, "south") ?? null,
      species: PLANT_SPECIES.map((sp) => ({
        id: `${sp}:${glaze}`,
        label: formatVariantLabel(sp),
        ariaLabel: `Base plant style — ${formatVariantLabel(sp)}`,
        active: species === sp,
        thumb: thumbs?.voxel("ground", "plant_small", `${sp}:${glaze}`, undefined, "south") ?? null,
      })),
      glazes: PLANT_GLAZES.map((gl) => ({
        id: `${species}:${gl}`,
        label: formatVariantLabel(gl),
        ariaLabel: `Base plant pot — ${formatVariantLabel(gl)}`,
        active: glaze === gl,
        thumb:
          thumbs?.voxel("ground", "plant_small", `${species}:${gl}`, undefined, "south") ?? null,
      })),
    };
  });

  readonly deskGroups = computed<readonly DecorGroup[]>(() => {
    if (this.bridge.tab() !== "desk") return [];
    const q = this.catalogQuery().trim().toLowerCase();
    const thumbs = this.bridge.thumbs();
    const singles: DecorCard[] = [];
    const variantGroups: DecorGroup[] = [];
    const entries = Object.entries(this.catalog.objects)
      .filter(([, entry]) => entry.category === "desk")
      .sort(([, a], [, b]) => a.label.localeCompare(b.label));

    for (const [id, entry] of entries) {
      if (entry.variants?.length) {
        const items = entry.variants
          .map((variant) => {
            const variantLabel = formatVariantLabel(variant);
            return {
              key: `${id}:${variant}`,
              object: id,
              label: variantLabel,
              ariaLabel: `${entry.label} — ${variantLabel}`,
              variant,
              thumb: thumbs?.voxel("tabletop", id, variant, undefined, "south") ?? null,
            };
          })
          .filter(
            (card) =>
              !q || entry.label.toLowerCase().includes(q) || card.label.toLowerCase().includes(q)
          );
        if (items.length) {
          variantGroups.push({
            id,
            title: entry.label,
            kind: "tabletop",
            items,
          });
        }
      } else {
        if (q && !entry.label.toLowerCase().includes(q) && !id.toLowerCase().includes(q)) {
          continue;
        }
        singles.push({
          key: id,
          object: id,
          label: entry.label,
          ariaLabel: entry.label,
          variant: entry.defaultVariant,
          thumb: thumbs?.voxel("tabletop", id, entry.defaultVariant, undefined, "south") ?? null,
        });
      }
    }

    const groups: DecorGroup[] = [];
    if (singles.length) {
      groups.push({ id: "desk_items", title: "Desk items", kind: "tabletop", items: singles });
    }
    return groups.concat(variantGroups);
  });

  readonly furnitureGroups = computed<readonly DecorGroup[]>(() => {
    if (this.bridge.tab() !== "furniture") return [];
    const q = this.catalogQuery().trim().toLowerCase();
    const thumbs = this.bridge.thumbs();
    const chosenAccent = this.seatingAccent();
    const seating: DecorCard[] = [];
    const singles: DecorCard[] = [];
    const variantGroups: DecorGroup[] = [];
    const entries = Object.entries(this.catalog.objects)
      .filter(([, entry]) => entry.category === "furniture")
      .sort(([, a], [, b]) => a.label.localeCompare(b.label));

    for (const [id, entry] of entries) {
      if (id === "plant_large" || id === "plant_small") continue;
      if (entry.accents?.length) {
        const accent =
          chosenAccent && entry.accents.includes(chosenAccent)
            ? chosenAccent
            : (entry.defaultAccent ?? entry.accents[0]);
        const accentLabel = formatVariantLabel(accent);
        if (
          q &&
          !entry.label.toLowerCase().includes(q) &&
          !id.toLowerCase().includes(q) &&
          !accentLabel.toLowerCase().includes(q)
        ) {
          continue;
        }
        seating.push({
          key: `${id}:accent:${accent}`,
          object: id,
          label: entry.label,
          ariaLabel: `${entry.label} — ${accentLabel}`,
          accent,
          allowsFacing: entry.allowsFacing,
          thumb: thumbs?.voxel("ground", id, undefined, accent, "south") ?? null,
        });
      } else if (entry.variants?.length) {
        const items = entry.variants
          .map((variant) => {
            const variantLabel = formatVariantLabel(variant);
            return {
              key: `${id}:${variant}`,
              object: id,
              label: variantLabel,
              ariaLabel: `${entry.label} — ${variantLabel}`,
              variant,
              allowsFacing: entry.allowsFacing,
              thumb: thumbs?.voxel("ground", id, variant, undefined, "south") ?? null,
            };
          })
          .filter(
            (card) =>
              !q || entry.label.toLowerCase().includes(q) || card.label.toLowerCase().includes(q)
          );
        if (items.length) {
          variantGroups.push({
            id,
            title: entry.label,
            kind: "ground",
            items,
          });
        }
      } else {
        if (q && !entry.label.toLowerCase().includes(q) && !id.toLowerCase().includes(q)) {
          continue;
        }
        singles.push({
          key: id,
          object: id,
          label: entry.label,
          ariaLabel: entry.label,
          variant: entry.defaultVariant,
          accent: entry.defaultAccent,
          allowsFacing: entry.allowsFacing,
          thumb:
            thumbs?.voxel("ground", id, entry.defaultVariant, entry.defaultAccent, "south") ?? null,
        });
      }
    }

    const groups: DecorGroup[] = [];
    if (seating.length) {
      groups.push({ id: "seating", title: "Chairs & seating", kind: "ground", items: seating });
    }
    if (singles.length) {
      groups.push({ id: "furniture", title: "Furniture", kind: "ground", items: singles });
    }
    return groups.concat(variantGroups);
  });

  readonly plantComposers = computed<readonly PlantComposer[]>(() => {
    if (this.bridge.tab() !== "furniture") return [];
    const q = this.catalogQuery().trim().toLowerCase();
    const thumbs = this.bridge.thumbs();
    const draft = this.plantDraft();
    const tool = this.bridge.activeTool();
    const specs: Array<{ id: "plant_large" | "plant_small"; title: string }> = [
      { id: "plant_large", title: "Large plant" },
      { id: "plant_small", title: "Small plant" },
    ];
    return specs
      .filter(
        ({ id, title }) =>
          !q ||
          title.toLowerCase().includes(q) ||
          id.includes(q) ||
          PLANT_SPECIES.some((sp) => sp.includes(q)) ||
          PLANT_GLAZES.some((gl) => gl.includes(q))
      )
      .map(({ id, title }) => {
        const variant = draft[id];
        const [species = "fig", glaze = "clay"] = variant.split(":");
        return {
          id,
          title,
          active: tool?.kind === "ground" && tool.object === id,
          variant,
          thumb: thumbs?.voxel("ground", id, variant, undefined, "south") ?? null,
          species: PLANT_SPECIES.map((sp) => ({
            id: `${sp}:${glaze}`,
            label: formatVariantLabel(sp),
            ariaLabel: `${title} style — ${formatVariantLabel(sp)}`,
            active: species === sp,
            thumb: thumbs?.voxel("ground", id, `${sp}:${glaze}`, undefined, "south") ?? null,
          })),
          glazes: PLANT_GLAZES.map((gl) => ({
            id: `${species}:${gl}`,
            label: formatVariantLabel(gl),
            ariaLabel: `${title} pot — ${formatVariantLabel(gl)}`,
            active: glaze === gl,
            thumb: thumbs?.voxel("ground", id, `${species}:${gl}`, undefined, "south") ?? null,
          })),
        };
      });
  });

  onTabClick(tab: PodDecorTab): void {
    this.catalogQuery.set("");
    this.bridge.setTab(tab);
  }

  onSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.catalogQuery.set(input?.value ?? "");
  }

  pickPlantVariant(id: "plant_large" | "plant_small", variant: string | null): void {
    if (!variant) return;
    this.plantDraft.update((prev) => ({ ...prev, [id]: variant }));
    this.bridge.selectTool({ kind: "ground", object: id, variant });
  }

  placePlant(composer: PlantComposer): void {
    this.bridge.selectTool({
      kind: "ground",
      object: composer.id,
      variant: composer.variant,
    });
  }

  setInspectorPattern(pattern: string | null, active = false): void {
    if (active || !pattern) return;
    this.bridge.setRugPattern(pattern);
  }

  setInspectorStyle(value: string | null, active = false): void {
    if (active || value === null) return;
    this.bridge.updateSelected({ variant: value });
  }

  setInspectorColor(value: string | null, ins: SelectedInspector, active = false): void {
    if (active) return;
    if (ins.isRug) {
      if (value) this.bridge.setRugTheme(value);
      return;
    }
    if (ins.isPlant) {
      if (value) this.bridge.updateSelected({ variant: value });
      return;
    }
    if (ins.isAccent) {
      this.bridge.updateSelected({ accent: value });
    }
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

  setBaseChairAccent(accent: string | null): void {
    this.bridge.setBaseChairAccent(accent);
  }

  setBasePlantVariant(variant: string | null): void {
    if (variant) this.bridge.setBasePlantVariant(variant);
  }

  toggleHideBaseWallArt(): void {
    this.bridge.toggleHideBaseWallArt();
  }

  toggleHideBasePlant(): void {
    this.bridge.toggleHideBasePlant();
  }

  isToolActive(kind: "wall" | "tabletop" | "ground", card: DecorCard): boolean {
    const tool = this.bridge.activeTool();
    if (!tool || tool.kind !== kind || tool.object !== card.object) return false;
    return (
      (tool.variant ?? undefined) === card.variant && (tool.accent ?? undefined) === card.accent
    );
  }

  pickCard(kind: "wall" | "tabletop" | "ground", card: DecorCard): void {
    this.bridge.selectTool({
      kind,
      object: card.object,
      variant: card.variant,
      accent: card.accent,
      facing: kind === "ground" && card.allowsFacing ? "south" : undefined,
      support: kind === "tabletop" ? this.activeSupportId() || undefined : undefined,
    });
  }
}
