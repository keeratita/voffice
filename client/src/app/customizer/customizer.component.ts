import {
  afterNextRender,
  Component,
  DestroyRef,
  type ElementRef,
  effect,
  Injector,
  inject,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { motionDurationMs, prefersReducedMotion } from "../../interaction";
import { sanitizeCharacterLook, validateCharacterLook } from "../../map/character/catalog";
import { CUSTOMIZER_BRIDGE } from "../customizer-bridge";
import { installModalKeyboardFallback, trapModalTabKey } from "../modal-focus";
import { CustomizerController, previewFrameFor } from "./customizer-controller";
import {
  CUSTOMIZER_PANELS,
  CUSTOMIZER_PREVIEW_DIRECTIONS,
  CUSTOMIZER_TABS,
  type CustomizerMode,
  type CustomizerOptionDef,
  type CustomizerTab,
  optionAllowed,
  optionPressed,
  paletteById,
} from "./customizer-model";

/**
 * Angular standalone customizer dialog: renders the exact 10-tab /
 * catalog-driven option-card markup (84 visual cards) and delegates draft
 * application and canvas painting to CustomizerController. Preserves the
 * 2×2 directional preview loop, reduced-motion freeze, mode buttons, grading
 * roving keyboard tabs, focus trap/Escape/backdrop dismissal and exit motion.
 */
@Component({
  selector: "app-customizer",
  templateUrl: "./customizer.component.html",
})
export class CustomizerComponent {
  readonly bridge = inject(CUSTOMIZER_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  readonly visible = this.bridge.visible;
  readonly closing = this.bridge.closing;
  readonly mode = this.bridge.mode;
  readonly activeTab = this.bridge.activeTab;
  readonly tabs = CUSTOMIZER_TABS;
  readonly panels = CUSTOMIZER_PANELS;
  readonly previewDirections = CUSTOMIZER_PREVIEW_DIRECTIONS;
  private readonly controller = new CustomizerController();
  readonly draft = signal(this.controller.draft);
  private readonly modal = viewChild<ElementRef<HTMLElement>>("modal");
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>("closeButton");

  private wasVisible = false;
  private canvasByKey = new Map<string, HTMLCanvasElement>();
  private dirtyTabs = new Set<CustomizerTab>();
  private raf = 0;
  private lastFrameSig = "";
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.destroyRef.onDestroy(
      installModalKeyboardFallback({
        isOpen: () => this.visible(),
        modal: () => this.modal()?.nativeElement ?? null,
        close: () => this.close(),
      })
    );
    effect(() => {
      const nonce = this.bridge.openNonce();
      if (nonce === 0) return;
      // React only to open requests; the setup reads draft/activeTab/etc. and
      // must not re-run (and reset the draft/preview) on those signal changes.
      untracked(() => this.onOpenRequest());
    });

    effect(() => {
      const visible = this.bridge.visible();
      if (!visible) {
        this.stopPreview();
        if (this.closeTimer) {
          clearTimeout(this.closeTimer);
          this.closeTimer = null;
        }
        if (this.wasVisible) {
          afterNextRender(
            () => {
              if (!this.bridge.visible()) {
                document.getElementById("customizerBtn")?.focus();
              }
            },
            { injector: this.injector }
          );
        }
      }
      this.wasVisible = visible;
    });

    this.destroyRef.onDestroy(() => {
      this.stopPreview();
      if (this.closeTimer) clearTimeout(this.closeTimer);
    });
  }

  private onOpenRequest(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.controller.setCompositor(this.bridge.compositor());
    this.controller.reset(this.bridge.baseStyle());
    this.draft.set(this.controller.draft);
    this.dirtyTabs = new Set(CUSTOMIZER_TABS.map((t) => t.id));
    this.canvasByKey = this.collectOptionCanvases();
    this.cachedPreviewViews = this.previewCanvases();
    this.paintAllSwatches();
    this.paintPanel(this.bridge.activeTab());
    this.stopPreview();
    this.startPreview();
    afterNextRender(
      () => {
        if (this.bridge.visible() && !this.bridge.closing()) {
          this.closeButton()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  isAllowed(option: CustomizerOptionDef): boolean {
    return optionAllowed(option, this.draft());
  }

  isPressed(option: CustomizerOptionDef): boolean {
    return optionPressed(option, this.draft());
  }

  private collectOptionCanvases(): Map<string, HTMLCanvasElement> {
    const map = new Map<string, HTMLCanvasElement>();
    const modal = this.modal()?.nativeElement;
    if (!modal) return map;
    for (const canvas of modal.querySelectorAll<HTMLCanvasElement>("canvas[data-opt-canvas]")) {
      const key = canvas.getAttribute("data-opt-canvas");
      if (key) map.set(key, canvas);
    }
    return map;
  }

  private paintAllSwatches(): void {
    for (const panel of CUSTOMIZER_PANELS) {
      for (const section of panel.sections) {
        for (const option of section.options) {
          if (option.canvasKind !== "swatch") continue;
          const canvas = this.canvasByKey.get(option.key);
          const palette = paletteById(option.paletteGroup, option.paletteId);
          if (canvas && palette) this.controller.paintSwatch(canvas, palette.ramp);
        }
      }
    }
  }

  private paintPanel(tab: CustomizerTab): void {
    if (!this.dirtyTabs.has(tab)) return;
    if (!this.bridge.compositor()) {
      this.dirtyTabs.delete(tab);
      return;
    }
    const panel = CUSTOMIZER_PANELS.find((p) => p.tab === tab);
    if (!panel) {
      this.dirtyTabs.delete(tab);
      return;
    }
    const draft = this.draft();
    for (const section of panel.sections) {
      for (const option of section.options) {
        if (option.canvasKind !== "thumb") continue;
        const canvas = this.canvasByKey.get(option.key) ?? null;
        this.controller.paintOptionThumb(canvas, option, draft);
      }
    }
    this.dirtyTabs.delete(tab);
  }

  private cachedPreviewViews: Array<{
    canvas: HTMLCanvasElement | null;
    dir: "S" | "N" | "E" | "W";
  }> | null = null;

  private previewCanvases(): Array<{
    canvas: HTMLCanvasElement | null;
    dir: "S" | "N" | "E" | "W";
  }> {
    const modal = this.modal()?.nativeElement;
    if (!modal) return [];
    return CUSTOMIZER_PREVIEW_DIRECTIONS.map((def) => ({
      canvas: modal.querySelector<HTMLCanvasElement>(`#${def.canvasId}`),
      dir: def.dir,
    }));
  }

  private paintPreviews(frame: number): void {
    if (!this.bridge.compositor()) return;
    const draft = this.draft();
    const mode = this.bridge.mode();
    const views = this.cachedPreviewViews?.length
      ? this.cachedPreviewViews
      : this.previewCanvases();
    for (const view of views) {
      this.controller.paintPreview(view.canvas, draft, view.dir, mode, frame);
    }
  }

  private readonly drawPreview = (now: number): void => {
    this.raf = 0;
    if (!this.bridge.visible()) return;
    const mode = this.bridge.mode();
    const reduced = prefersReducedMotion();
    const frame = previewFrameFor(now, mode, reduced);
    const sig = `${mode}|${frame}`;
    if (sig !== this.lastFrameSig) {
      this.lastFrameSig = sig;
      this.paintPreviews(frame);
    }
    if (mode === "walk" && !reduced && typeof requestAnimationFrame === "function") {
      this.raf = requestAnimationFrame(this.drawPreview);
    }
  };

  private startPreview(): void {
    if (typeof requestAnimationFrame !== "function") return;
    this.raf = requestAnimationFrame(this.drawPreview);
  }

  private redrawPreview(): void {
    if (!this.bridge.visible() || typeof requestAnimationFrame !== "function") return;
    this.stopPreview();
    this.lastFrameSig = "";
    this.raf = requestAnimationFrame(this.drawPreview);
  }

  private stopPreview(): void {
    if (this.raf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.raf);
    }
    this.raf = 0;
    this.lastFrameSig = "";
  }

  selectTab(tab: CustomizerTab): void {
    this.bridge.selectTab(tab);
    this.paintPanel(tab);
  }

  onTabKeydown(event: KeyboardEvent, tab: CustomizerTab): void {
    if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      return;
    }
    event.preventDefault();
    const index = CUSTOMIZER_TABS.findIndex((t) => t.id === tab);
    let nextIndex = index;
    if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      nextIndex = (index - 1 + CUSTOMIZER_TABS.length) % CUSTOMIZER_TABS.length;
    } else if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      nextIndex = (index + 1) % CUSTOMIZER_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = CUSTOMIZER_TABS.length - 1;
    }
    const nextDef = CUSTOMIZER_TABS[nextIndex];
    if (!nextDef) return;
    this.selectTab(nextDef.id);
    this.modal()?.nativeElement.querySelector<HTMLButtonElement>(`#${nextDef.tabId}`)?.focus();
  }

  onOption(option: CustomizerOptionDef): void {
    if (!this.isAllowed(option)) return;
    if (!this.controller.applyOption(option)) return;
    this.draft.set(this.controller.draft);
    this.dirtyTabs = new Set(CUSTOMIZER_TABS.map((t) => t.id));
    this.paintPanel(this.bridge.activeTab());
    this.redrawPreview();
  }

  setMode(mode: CustomizerMode): void {
    this.bridge.setMode(mode);
    this.redrawPreview();
  }

  close(): void {
    if (!this.bridge.visible() || this.bridge.closing()) return;
    this.stopPreview();
    this.bridge.startClosing();
    // Reduced motion collapses this to 0 ms (instant hide); ordinary motion
    // lets the 240 ms opacity/transform exit animation finish before display:none.
    const delay = motionDurationMs("small", window);
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.bridge.hide();
    }, delay);
  }

  onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    trapModalTabKey(event, this.modal()?.nativeElement ?? null);
  }

  onSave(): void {
    const finalLook = sanitizeCharacterLook(this.draft());
    if (validateCharacterLook(finalLook).length) {
      this.bridge.requestInvalidLook();
      return;
    }
    this.bridge.requestSave(finalLook);
    this.close();
  }
}
