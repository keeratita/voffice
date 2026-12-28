import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVERLAY_BRIDGE, OverlayBridge, type OverlayPlaque } from "../overlay-bridge";
import { OfficeOverlayComponent } from "./office-overlay.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;

function plaque(overrides: Partial<OverlayPlaque> = {}): OverlayPlaque {
  return {
    id: "coffee",
    base: "COFFEE SHOP",
    label: "COFFEE SHOP",
    small: false,
    ...overrides,
  };
}

describe("OfficeOverlayComponent (Angular plaque layer + zoom dial)", () => {
  let fixture: ComponentFixture<OfficeOverlayComponent>;
  let bridge: OverlayBridge;
  let zooms: { in: number; out: number; fit: number; goTo: number };

  beforeEach(async () => {
    bridge = new OverlayBridge();
    zooms = { in: ZERO, out: ZERO, fit: ZERO, goTo: ZERO };
    bridge.register({
      zoomIn: () => {
        zooms.in++;
      },
      zoomOut: () => {
        zooms.out++;
      },
      zoomFit: () => {
        zooms.fit++;
      },
      goToCharacter: () => {
        zooms.goTo++;
      },
    });
    await TestBed.configureTestingModule({
      imports: [OfficeOverlayComponent],
      providers: [{ provide: OVERLAY_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(OfficeOverlayComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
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

  async function show(): Promise<void> {
    bridge.setOfficeVisible(true);
    await settle();
  }

  it("renders the preserved plaque layer and zoom control markup hidden until the office is visible", async () => {
    const signs = root().querySelector("#signs") as HTMLElement;
    const dial = root().querySelector(".zoom-dial") as HTMLElement;
    expect(signs.classList.contains("tags-layer")).toBe(true);
    expect(signs.getAttribute("aria-hidden")).toBe("true");
    expect(signs.classList.contains("is-hidden")).toBe(true);
    expect(dial.classList.contains("is-hidden")).toBe(true);
    expect(dial.getAttribute("role")).toBe("group");
    expect(dial.getAttribute("aria-label")).toBe("Map controls");
    for (const [id, label, tip] of [
      ["zoomIn", "Zoom in", "Zoom in"],
      ["zoomFit", "Fit to screen", "Fit to screen"],
      ["zoomOut", "Zoom out", "Zoom out"],
      ["goToCharacter", "Go to my Character", "Go to my Character"],
    ]) {
      const btn = root().querySelector(`#${id}`) as HTMLButtonElement;
      expect(btn.getAttribute("aria-label")).toBe(label);
      expect(btn.dataset.tooltip).toBe(tip);
      expect(btn.querySelector("svg")).toBeTruthy();
    }
    await show();
    expect(signs.classList.contains("is-hidden")).toBe(false);
    expect(dial.classList.contains("is-hidden")).toBe(false);
  });

  it("renders plaque labels/attributes and toggles hover visibility from the bridge", async () => {
    await show();
    bridge.setPlaques([
      plaque(),
      plaque({
        id: "pod1",
        base: "POD 1",
        label: "Maya's · 2/5",
        small: true,
      }),
    ]);
    await settle();
    const nodes = [...root().querySelectorAll<HTMLElement>("#signs .plaque")];
    expect(nodes.length).toBe(TWO);
    expect(nodes[ZERO]?.getAttribute("data-region")).toBe("coffee");
    expect(nodes[ZERO]?.getAttribute("data-base")).toBe("COFFEE SHOP");
    expect(nodes[ZERO]?.textContent).toBe("COFFEE SHOP");
    expect(nodes[ZERO]?.classList.contains("small")).toBe(false);
    expect(nodes[ZERO]?.classList.contains("show")).toBe(false);
    expect(nodes[ONE]?.textContent).toBe("Maya's · 2/5");
    expect(nodes[ONE]?.classList.contains("small")).toBe(true);

    bridge.setHoverRegion("pod1");
    await settle();
    expect(nodes[ZERO]?.classList.contains("show")).toBe(false);
    expect(nodes[ONE]?.classList.contains("show")).toBe(true);

    bridge.setHoverRegion(null);
    await settle();
    expect(root().querySelectorAll("#signs .plaque.show").length).toBe(ZERO);

    bridge.setPlaques([plaque({ label: "COFFEE SHOP · busy" })]);
    await settle();
    expect(root().querySelectorAll("#signs .plaque").length).toBe(ONE);
    expect(root().querySelector("#signs .plaque")?.textContent).toBe("COFFEE SHOP · busy");
  });

  it("routes zoom actions and reflects disabled limit state", async () => {
    await show();
    const zoomIn = root().querySelector("#zoomIn") as HTMLButtonElement;
    const zoomOut = root().querySelector("#zoomOut") as HTMLButtonElement;
    const zoomFit = root().querySelector("#zoomFit") as HTMLButtonElement;
    const goToCharacter = root().querySelector("#goToCharacter") as HTMLButtonElement;

    zoomIn.click();
    zoomFit.click();
    zoomOut.click();
    goToCharacter.click();
    expect(zooms).toEqual({ in: ONE, out: ONE, fit: ONE, goTo: ONE });
    expect(zoomIn.disabled).toBe(false);
    expect(zoomOut.disabled).toBe(false);
    expect(zoomIn.getAttribute("aria-disabled")).toBe("false");

    bridge.setZoomDisabled("in", true);
    bridge.setZoomDisabled("out", true);
    await settle();
    expect(zoomIn.disabled).toBe(true);
    expect(zoomIn.getAttribute("aria-disabled")).toBe("true");
    expect(zoomOut.disabled).toBe(true);
    expect(zoomOut.getAttribute("aria-disabled")).toBe("true");
    zoomIn.click();
    zoomOut.click();
    expect(zooms.in).toBe(ONE);
    expect(zooms.out).toBe(ONE);
    goToCharacter.click(); // recentering stays available at zoom limits
    expect(zooms.goTo).toBe(TWO);

    bridge.setZoomDisabled("in", false);
    await settle();
    expect(zoomIn.disabled).toBe(false);
    zoomIn.click();
    expect(zooms.in).toBe(TWO);
  });

  it("drives the viewport voice ring active class and resolved glow colour", async () => {
    const ring = root().querySelector("#voiceRing") as HTMLElement;
    expect(ring.getAttribute("aria-hidden")).toBe("true");
    expect(ring.classList.contains("voice-ring")).toBe(true);
    expect(ring.classList.contains("on")).toBe(false);
    expect(ring.style.boxShadow).toBe("");

    bridge.setVoiceRing(true, "rgba(10, 20, 30, .5)");
    await settle();
    expect(ring.classList.contains("on")).toBe(true);
    const probe = document.createElement("div");
    probe.style.boxShadow = "inset 0 0 150px rgba(10, 20, 30, .5)";
    expect(ring.style.boxShadow).toBe(probe.style.boxShadow);

    bridge.setVoiceRing(false);
    await settle();
    expect(ring.classList.contains("on")).toBe(false);
    // Omitting a new hue keeps the last glow colour, matching legacy DOM state.
    expect(ring.style.boxShadow).toBe(probe.style.boxShadow);

    bridge.setVoiceRing(true, "rgba(9, 8, 7, .5)");
    await settle();
    const probe2 = document.createElement("div");
    probe2.style.boxShadow = "inset 0 0 150px rgba(9, 8, 7, .5)";
    expect(ring.style.boxShadow).toBe(probe2.style.boxShadow);

    bridge.resetSession();
    await settle();
    expect(ring.classList.contains("on")).toBe(false);
    expect(ring.style.boxShadow).toBe("");
  });

  it("resetSession hides the overlay and clears plaques, hover and zoom limits", async () => {
    await show();
    bridge.setPlaques([plaque()]);
    bridge.setHoverRegion("coffee");
    bridge.setZoomDisabled("in", true);
    bridge.setZoomDisabled("out", true);
    await settle();
    expect(root().querySelectorAll("#signs .plaque").length).toBe(ONE);

    bridge.resetSession();
    await settle();
    expect(root().querySelector("#signs")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector(".zoom-dial")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelectorAll("#signs .plaque").length).toBe(ZERO);
    expect(bridge.hoverRegion()).toBe(null);
    expect((root().querySelector("#zoomIn") as HTMLButtonElement).disabled).toBe(false);
    expect((root().querySelector("#zoomOut") as HTMLButtonElement).disabled).toBe(false);
    expect((root().querySelector("#voiceRing") as HTMLElement).classList.contains("on")).toBe(
      false
    );
  });
});
