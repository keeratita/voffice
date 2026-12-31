import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHARACTER_CATALOG,
  type CharacterLook,
  cloneCharacterLook,
  lookFromPreset,
  validateCharacterLook,
} from "../../map/character/catalog";
import type { CharacterCompositor } from "../../map/stack/characterCompositor";
import { createPixelBuffer } from "../../map/stack/raster";
import { CUSTOMIZER_BRIDGE, CustomizerBridge } from "../customizer-bridge";
import { CustomizerComponent } from "./customizer.component";
import {
  CUSTOMIZER_PANELS,
  CUSTOMIZER_PREVIEW_DIRECTIONS,
  CUSTOMIZER_TABS,
} from "./customizer-model";

const ZERO = "".length;
const ONE = "x".length;
const FOUR = "xxxx".length;

class FakeImageData {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

describe("CustomizerComponent (Angular catalog customizer)", () => {
  let fixture: ComponentFixture<CustomizerComponent>;
  let bridge: CustomizerBridge;
  let ctx: {
    clearRect: ReturnType<typeof vi.fn>;
    fillRect: ReturnType<typeof vi.fn>;
    drawImage: ReturnType<typeof vi.fn>;
    putImageData: ReturnType<typeof vi.fn>;
    imageSmoothingEnabled: boolean;
    fillStyle: string;
  };
  let compositor: CharacterCompositor;
  let saves: CharacterLook[];
  let invalid: number;
  let expanded: boolean[];
  let rafMap: Map<number, FrameRequestCallback>;
  let rafSeq: number;
  let originalRaf: typeof requestAnimationFrame;
  let originalCaf: typeof cancelAnimationFrame;
  let originalImageData: unknown;
  let originalMatchMedia: typeof window.matchMedia | undefined;
  let canvasGetContext: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    bridge = new CustomizerBridge();
    saves = [];
    invalid = ZERO;
    expanded = [];
    bridge.register({
      saveLook: (look) => saves.push(cloneCharacterLook(look)),
      invalidLook: () => {
        invalid++;
      },
      expanded: (value) => {
        expanded.push(value);
      },
    });
    ctx = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      imageSmoothingEnabled: false,
      fillStyle: "",
    };
    canvasGetContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
    compositor = {
      getFrame: vi.fn(() => createPixelBuffer(4, 4, 0)),
    } as unknown as CharacterCompositor;
    rafMap = new Map();
    rafSeq = ZERO;
    originalRaf = globalThis.requestAnimationFrame;
    originalCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      const id = ++rafSeq;
      rafMap.set(id, callback);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      rafMap.delete(id);
    }) as typeof cancelAnimationFrame;
    originalImageData = (globalThis as { ImageData?: unknown }).ImageData;
    (globalThis as { ImageData?: unknown }).ImageData = FakeImageData;
    originalMatchMedia = window.matchMedia;

    await TestBed.configureTestingModule({
      imports: [CustomizerComponent],
      providers: [{ provide: CUSTOMIZER_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(CustomizerComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
    (globalThis as { ImageData?: unknown }).ImageData = originalImageData;
    if (originalMatchMedia === undefined) {
      delete (window as unknown as { matchMedia?: unknown }).matchMedia;
    } else {
      window.matchMedia = originalMatchMedia;
    }
    canvasGetContext.mockRestore();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  async function settle(): Promise<void> {
    await fixture.whenStable();
    await Promise.resolve();
    await fixture.whenStable();
  }

  async function openCustomizer(style = "megaman-x"): Promise<void> {
    bridge.setCompositor(compositor);
    bridge.show(style);
    await settle();
  }

  function optionButtons(): HTMLButtonElement[] {
    return [...root().querySelectorAll<HTMLButtonElement>("#characterRows .opt-btn")];
  }

  function buttonByTitle(title: string): HTMLButtonElement {
    const found = optionButtons().find((b) => b.title === title);
    if (!found) throw new Error(`missing option ${title}`);
    return found;
  }

  function tabButton(tabId: string): HTMLButtonElement {
    const el = root().querySelector(`#${tabId}`);
    if (!el) throw new Error(`missing tab ${tabId}`);
    return el as HTMLButtonElement;
  }

  function tick(now: number): void {
    const callbacks = [...rafMap.values()];
    rafMap.clear();
    for (const callback of callbacks) callback(now);
  }

  function setReducedMotion(matches: boolean): void {
    const listener = () => {};
    window.matchMedia = ((query: string) =>
      ({
        matches: matches && query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addListener: listener,
        removeListener: listener,
        addEventListener: listener,
        removeEventListener: listener,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList) as typeof window.matchMedia;
  }

  it("renders all 10 tab panels, 187 catalog option cards with canvases and the 4-direction preview", async () => {
    const modal = root().querySelector("#customizerModal") as HTMLElement;
    expect(modal.classList.contains("is-hidden")).toBe(true);
    expect(modal.getAttribute("role")).toBe("dialog");
    expect(modal.getAttribute("aria-modal")).toBe("true");
    expect(modal.getAttribute("aria-label")).toBe("Customize Character");
    expect(root().querySelector("#closeCustomizer")).toBeTruthy();
    expect(root().querySelector("#cancelCustomizer")?.textContent?.trim()).toBe("Cancel");
    expect(root().querySelector("#saveCustomizer")?.textContent?.trim()).toBe("Save Settings");

    const tablist = root().querySelector("#charTabList") as HTMLElement;
    expect(tablist.getAttribute("role")).toBe("tablist");
    expect(tablist.getAttribute("aria-orientation")).toBe("vertical");
    const tabs = [...tablist.querySelectorAll<HTMLButtonElement>("[role=tab]")];
    expect(tabs.map((t) => t.id)).toEqual(CUSTOMIZER_TABS.map((t) => t.tabId));
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(CUSTOMIZER_TABS.map((t) => t.label));
    expect(tabs[ZERO]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[ZERO]?.getAttribute("aria-controls")).toBe("charPanelPreset");
    expect(tabs[ZERO]?.tabIndex).toBe(0);
    expect(tabs[ONE]?.tabIndex).toBe(-1);

    const panels = [...root().querySelectorAll<HTMLElement>("#characterRows .char-panel")];
    expect(panels.length).toBe(CUSTOMIZER_TABS.length);
    expect(panels[ZERO]?.id).toBe("charPanelPreset");
    expect(panels[ZERO]?.getAttribute("role")).toBe("tabpanel");
    expect(panels[ZERO]?.getAttribute("aria-labelledby")).toBe("charTabPreset");
    expect(panels[ZERO]?.hidden).toBe(false);
    expect(panels[ONE]?.hidden).toBe(true);
    expect(panels[ONE]?.classList.contains("is-hidden")).toBe(true);

    const options = optionButtons();
    const expectedTotal = CUSTOMIZER_PANELS.reduce(
      (sum, panel) => sum + panel.sections.reduce((n, s) => n + s.options.length, ZERO),
      ZERO
    );
    expect(options.length).toBe(expectedTotal);
    expect(options.length).toBe(187);
    expect(
      options.every((b) => b.classList.contains("opt-btn") && b.classList.contains("opt-card"))
    ).toBe(true);
    for (const button of options) {
      const canvas = button.querySelector("canvas");
      expect(canvas).toBeTruthy();
      expect(canvas?.getAttribute("aria-hidden")).toBe("true");
      expect(["true", "false"]).toContain(button.getAttribute("aria-pressed"));
      expect(button.querySelector(".opt-name")?.textContent).toBeTruthy();
    }
    expect(root().querySelectorAll("#characterRows .opt-section-label").length).toBeGreaterThan(
      ZERO
    );
    expect(
      root().querySelector("#characterRows")?.querySelectorAll(".opt-section").length
    ).toBeGreaterThan(ZERO);

    const previews = CUSTOMIZER_PREVIEW_DIRECTIONS.map((d) =>
      root().querySelector(`#${d.canvasId}`)
    );
    expect(previews.every((c) => c instanceof HTMLCanvasElement)).toBe(true);
    expect(
      [...root().querySelectorAll(".preview-tile figcaption")].map((c) => c.textContent?.trim())
    ).toEqual(CUSTOMIZER_PREVIEW_DIRECTIONS.map((d) => d.label));
    const front = root().querySelector("#customizerPreview") as HTMLCanvasElement;
    expect(front.width).toBe(96);
    expect(front.height).toBe(112);
    expect(front.getAttribute("aria-label")).toBe("Live Character preview");
    expect(root().querySelector("#customizerPreviewBack")?.getAttribute("aria-label")).toBe(
      "Back preview"
    );
    expect(root().querySelector("#previewWalk")?.getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#previewWalk")?.classList.contains("on")).toBe(true);
    expect(root().querySelector("#previewStand")?.getAttribute("aria-pressed")).toBe("false");
    expect(root().querySelector("#charHueSlider")).toBeNull();
    expect(root().querySelector("#charHueSwatch")).toBeNull();
  });

  it("opens focused on close, drives tab roving keys/panels and closes with exit motion + focus handoff", async () => {
    await openCustomizer();
    expect(bridge.visible()).toBe(true);
    expect(expanded).toEqual([true]);
    expect(root().querySelector("#closeCustomizer")).toBe(document.activeElement);
    expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(false);

    tabButton("charTabPreset").focus();
    const down = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    tabButton("charTabPreset").dispatchEvent(down);
    await settle();
    expect(down.defaultPrevented).toBe(true);
    expect(bridge.activeTab()).toBe("gender");
    expect(document.activeElement).toBe(tabButton("charTabGender"));
    expect(tabButton("charTabGender").getAttribute("aria-selected")).toBe("true");
    expect(tabButton("charTabGender").tabIndex).toBe(0);
    expect(tabButton("charTabPreset").tabIndex).toBe(-1);
    expect(root().querySelector("#charPanelGender")?.hasAttribute("hidden")).toBe(false);
    expect(root().querySelector("#charPanelPreset")?.hasAttribute("hidden")).toBe(true);

    const end = new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true });
    tabButton("charTabGender").dispatchEvent(end);
    await settle();
    expect(bridge.activeTab()).toBe("hat");
    expect(document.activeElement).toBe(tabButton("charTabHat"));
    const home = new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true });
    tabButton("charTabHat").dispatchEvent(home);
    await settle();
    expect(bridge.activeTab()).toBe("preset");
    expect(document.activeElement).toBe(tabButton("charTabPreset"));

    // Focus trap wraps between save (last) and close (first); Escape closes.
    const modal = root().querySelector("#customizerModal") as HTMLElement;
    const closeBtn = root().querySelector("#closeCustomizer") as HTMLButtonElement;
    const saveBtn = root().querySelector("#saveCustomizer") as HTMLButtonElement;
    saveBtn.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    saveBtn.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);
    const backTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    closeBtn.dispatchEvent(backTab);
    expect(backTab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(saveBtn);

    const trigger = document.createElement("button");
    trigger.id = "customizerBtn";
    document.body.appendChild(trigger);
    try {
      modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Promise.resolve();
      await settle();
      expect(bridge.closing()).toBe(true);
      expect(expanded).toEqual([true, false]);
      expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(false);
      expect(root().querySelector(".customizer")?.classList.contains("closing")).toBe(true);
      await vi.waitFor(() => expect(bridge.visible()).toBe(false));
      await settle();
      expect(bridge.visible()).toBe(false);
      expect(bridge.closing()).toBe(false);
      expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(true);
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }

    await openCustomizer();
    expect(expanded).toEqual([true, false, true]);
    expect(bridge.closing()).toBe(false);
    expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(false);
  });

  it("applies catalog options, gender gating, pressed state and repaints active tiles", async () => {
    await openCustomizer();
    tick(0);
    const pressedBefore = optionButtons()
      .filter((b) => b.getAttribute("aria-pressed") === "true")
      .map((b) => b.title);
    expect(pressedBefore.length).toBeGreaterThan(ZERO);

    const rose = CHARACTER_CATALOG.presets.find((p) => p.name === "Rose");
    if (!rose) throw new Error("missing Rose preset");
    buttonByTitle("Preset: Rose").click();
    await settle();
    expect(fixture.componentInstance.draft()).toEqual(lookFromPreset(rose));
    expect(buttonByTitle("Preset: Rose").getAttribute("aria-pressed")).toBe("true");
    expect(
      optionButtons().filter((b) => b.getAttribute("aria-pressed") === "true").length
    ).toBeGreaterThanOrEqual(ONE);
    expect(rafMap.size).toBe(ONE);

    // Gender-gated style cards flip hidden/disabled from the catalog rule.
    const gated = CUSTOMIZER_PANELS.flatMap((panel) =>
      panel.sections.flatMap((section) => section.options)
    ).find((opt) => opt.kind === "style" && opt.genders && opt.genders.length === ONE);
    expect(gated).toBeTruthy();
    const allowedGender = CHARACTER_CATALOG.genders.find((g) => gated?.genders?.includes(g.id));
    const otherGender = CHARACTER_CATALOG.genders.find(
      (g) => gated && !gated.genders?.includes(g.id)
    );
    expect(allowedGender).toBeTruthy();
    expect(otherGender).toBeTruthy();
    if (gated && allowedGender && otherGender) {
      const gatedButton = buttonByTitle(gated.title);
      tabButton("charTabGender").click();
      await settle();
      buttonByTitle(`Gender: ${allowedGender.name}`).click();
      await settle();
      expect(fixture.componentInstance.draft().gender).toBe(allowedGender.id);
      expect(gatedButton.hidden).toBe(false);
      expect(gatedButton.disabled).toBe(false);
      buttonByTitle(`Gender: ${otherGender.name}`).click();
      await settle();
      expect(fixture.componentInstance.draft().gender).toBe(otherGender.id);
      expect(gatedButton.hidden).toBe(true);
      expect(gatedButton.disabled).toBe(true);
      expect(gatedButton.getAttribute("aria-pressed")).toBe("false");
    }

    // Palette swatch selection updates the draft and refills the swatch canvas.
    const paletteOpt = CUSTOMIZER_PANELS.flatMap((panel) =>
      panel.sections.flatMap((section) => section.options)
    ).find(
      (opt) =>
        opt.kind === "palette" &&
        opt.paletteId !== fixture.componentInstance.draft()[opt.paletteGroup ?? "skin"]
    );
    expect(paletteOpt).toBeTruthy();
    if (paletteOpt?.paletteGroup && paletteOpt.paletteId) {
      const group = paletteOpt.paletteGroup;
      const tabDef = CUSTOMIZER_TABS.find((t) => t.id === group);
      if (!tabDef) throw new Error("palette tab missing");
      tabButton(tabDef.tabId).click();
      await settle();
      buttonByTitle(paletteOpt.title).click();
      await settle();
      expect(fixture.componentInstance.draft()[group]).toBe(paletteOpt.paletteId);
      expect(buttonByTitle(paletteOpt.title).getAttribute("aria-pressed")).toBe("true");
      expect(ctx.fillRect).toHaveBeenCalled();
    }
  });

  it("cycles the 4-direction previews in walk mode and freezes on stand", async () => {
    await openCustomizer();
    expect(rafMap.size).toBe(ONE);
    ctx.drawImage.mockClear();
    tick(0);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);
    expect(rafMap.size).toBe(ONE);

    ctx.drawImage.mockClear();
    tick(0);
    expect(ctx.drawImage).toHaveBeenCalledTimes(ZERO);
    tick(125);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);

    const walk = root().querySelector("#previewWalk") as HTMLButtonElement;
    const stand = root().querySelector("#previewStand") as HTMLButtonElement;
    stand.click();
    await settle();
    expect(bridge.mode()).toBe("stand");
    expect(stand.classList.contains("on")).toBe(true);
    expect(stand.getAttribute("aria-pressed")).toBe("true");
    expect(walk.classList.contains("on")).toBe(false);
    expect(walk.getAttribute("aria-pressed")).toBe("false");
    expect(rafMap.size).toBe(ONE);

    ctx.drawImage.mockClear();
    tick(500);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);
    ctx.drawImage.mockClear();
    tick(750);
    expect(ctx.drawImage).toHaveBeenCalledTimes(ZERO);

    walk.click();
    await settle();
    expect(bridge.mode()).toBe("walk");
    expect(walk.getAttribute("aria-pressed")).toBe("true");
    expect(stand.getAttribute("aria-pressed")).toBe("false");
  });

  it("freezes previews under reduced motion but recomposes immediately on mode/look changes", async () => {
    setReducedMotion(true);
    await openCustomizer();
    ctx.drawImage.mockClear();
    tick(125);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);
    ctx.drawImage.mockClear();
    tick(250);
    expect(ctx.drawImage).toHaveBeenCalledTimes(ZERO);

    const stand = root().querySelector("#previewStand") as HTMLButtonElement;
    stand.click();
    await settle();
    ctx.drawImage.mockClear();
    tick(300);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);

    buttonByTitle("Preset: Sunny").click();
    await settle();
    expect(rafMap.size).toBe(ONE);
    ctx.drawImage.mockClear();
    tick(400);
    expect(ctx.drawImage).toHaveBeenCalledTimes(FOUR);
  });

  it("saves a valid look through the bridge and closes", async () => {
    await openCustomizer();
    (root().querySelector("#saveCustomizer") as HTMLButtonElement).click();
    await Promise.resolve();
    expect(saves.length).toBe(ONE);
    expect(validateCharacterLook(saves[ZERO] as CharacterLook)).toEqual([]);
    expect(invalid).toBe(ZERO);
    expect(bridge.closing()).toBe(true);
    expect(expanded).toEqual([true, false]);
    await vi.waitFor(() => expect(bridge.visible()).toBe(false));
    await settle();
    expect(bridge.visible()).toBe(false);
    expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(true);
  });

  it("dismisses from backdrop/cancel/close and resets transiently on sign-out", async () => {
    await openCustomizer();
    const modal = root().querySelector("#customizerModal") as HTMLElement;
    modal.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    expect(bridge.closing()).toBe(true);
    await vi.waitFor(() => expect(bridge.visible()).toBe(false));
    await settle();
    expect(bridge.visible()).toBe(false);

    await openCustomizer();
    (root().querySelector("#cancelCustomizer") as HTMLButtonElement).click();
    await Promise.resolve();
    expect(bridge.closing()).toBe(true);
    await vi.waitFor(() => expect(bridge.visible()).toBe(false));
    await settle();
    expect(bridge.visible()).toBe(false);

    await openCustomizer();
    (root().querySelector("#closeCustomizer") as HTMLButtonElement).click();
    await Promise.resolve();
    expect(bridge.closing()).toBe(true);
    await vi.waitFor(() => expect(bridge.visible()).toBe(false));
    await settle();
    expect(bridge.visible()).toBe(false);

    await openCustomizer();
    bridge.resetSession();
    await settle();
    expect(bridge.visible()).toBe(false);
    expect(bridge.closing()).toBe(false);
    expect(root().querySelector("#customizerModal")?.classList.contains("is-hidden")).toBe(true);
    expect(rafMap.size).toBe(ZERO);
  });
});
