import { Component, computed, inject, signal } from "@angular/core";
import { POD_DECOR_CATALOG } from "../../contracts/pod-decor.generated";
import { POD_DECOR_BRIDGE, type PodDecorTab } from "./pod-decor-bridge";

interface CatalogOption {
  id: string;
  label: string;
  variants?: readonly string[];
  defaultVariant?: string;
  accents?: readonly string[];
  defaultAccent?: string;
  allowsFacing?: boolean;
}

@Component({
  selector: "app-pod-decor-panel",
  templateUrl: "./pod-decor-panel.component.html",
  styleUrl: "./pod-decor-panel.component.css",
})
export class PodDecorPanelComponent {
  readonly bridge = inject(POD_DECOR_BRIDGE);
  readonly catalog = POD_DECOR_CATALOG;
  readonly tabs: Array<{ id: PodDecorTab; label: string }> = [
    { id: "floor", label: "Floor" },
    { id: "wall", label: "Wall" },
    { id: "style", label: "Style" },
    { id: "desk", label: "Desk" },
    { id: "furniture", label: "Furniture" },
  ];

  readonly selectedSupport = signal<string>("");

  readonly wallOptions = computed<CatalogOption[]>(() =>
    Object.entries(this.catalog.objects)
      .filter(([id, entry]) => {
        if (entry.category !== "wall") return false;
        if (id === "whiteboard" && this.bridge.hasNorthDoor()) return false;
        return true;
      })
      .map(([id, entry]) => ({
        id,
        label: entry.label,
        variants: entry.variants,
        defaultVariant: entry.defaultVariant,
      }))
  );

  readonly deskOptions: readonly CatalogOption[] = Object.entries(this.catalog.objects)
    .filter(([, entry]) => entry.category === "desk")
    .map(([id, entry]) => ({
      id,
      label: entry.label,
      variants: entry.variants,
      defaultVariant: entry.defaultVariant,
    }));

  readonly furnitureOptions: readonly CatalogOption[] = Object.entries(this.catalog.objects)
    .filter(([, entry]) => entry.category === "furniture")
    .map(([id, entry]) => ({
      id,
      label: entry.label,
      variants: entry.variants,
      defaultVariant: entry.defaultVariant,
      accents: entry.accents,
      defaultAccent: entry.defaultAccent,
      allowsFacing: entry.allowsFacing,
    }));

  readonly activeSupportId = computed(() => {
    const chosen = this.selectedSupport();
    const list = this.bridge.supports();
    if (chosen && list.some((s) => s.id === chosen)) return chosen;
    return this.bridge.baseDeskId() ?? list[0]?.id ?? "";
  });

  setFloorTheme(theme: string | null): void {
    this.bridge.updateDoc((doc) => ({ ...doc, floorTheme: theme }));
  }

  toggleRug(pattern: string): void {
    this.bridge.updateDoc((doc) => {
      if (doc.rug && doc.rug.pattern === pattern) return { ...doc, rug: null };
      const theme = doc.rug?.theme ?? doc.floorTheme ?? "coral";
      return {
        ...doc,
        rug: doc.rug ? { ...doc.rug, pattern } : { pattern, theme, x: 24, y: 68, w: 80, h: 52 },
      };
    });
  }

  setRugTheme(theme: string): void {
    this.bridge.updateDoc((doc) => (doc.rug ? { ...doc, rug: { ...doc.rug, theme } } : doc));
  }

  setBaseChairAccent(accent: string | null): void {
    this.bridge.updateDoc((doc) => ({ ...doc, baseChairAccent: accent }));
  }

  setBasePlantVariant(variant: string | null): void {
    this.bridge.updateDoc((doc) => ({ ...doc, basePlantVariant: variant }));
  }

  toggleHideBaseWallArt(): void {
    this.bridge.updateDoc((doc) => ({ ...doc, hideBaseWallArt: !doc.hideBaseWallArt }));
  }

  toggleHideBasePlant(): void {
    this.bridge.updateDoc((doc) => ({ ...doc, hideBasePlant: !doc.hideBasePlant }));
  }

  pickWallTool(opt: CatalogOption, variant?: string): void {
    this.bridge.selectTool({
      kind: "wall",
      object: opt.id,
      variant: variant ?? opt.defaultVariant,
    });
  }

  pickDeskTool(opt: CatalogOption, variant?: string): void {
    const support = this.activeSupportId();
    this.bridge.selectTool({
      kind: "tabletop",
      object: opt.id,
      variant: variant ?? opt.defaultVariant,
      support: support || undefined,
    });
  }

  pickFurnitureTool(opt: CatalogOption, variant?: string, accent?: string): void {
    this.bridge.selectTool({
      kind: "ground",
      object: opt.id,
      variant: variant ?? opt.defaultVariant,
      accent: accent ?? opt.defaultAccent,
      facing: opt.allowsFacing ? "south" : undefined,
    });
  }
}
