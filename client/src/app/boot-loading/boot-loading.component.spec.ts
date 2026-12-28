import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOOT_LOADING_BRIDGE, BootLoadingBridge } from "../boot-loading-bridge";
import { BootLoadingComponent } from "./boot-loading.component";

describe("BootLoadingComponent (Angular first-load page)", () => {
  let fixture: ComponentFixture<BootLoadingComponent>;
  let bridge: BootLoadingBridge;

  beforeEach(async () => {
    bridge = new BootLoadingBridge();
    await TestBed.configureTestingModule({
      imports: [BootLoadingComponent],
      providers: [{ provide: BOOT_LOADING_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(BootLoadingComponent);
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

  it("renders the first-load page with brand, lit windows, meter and required-asset stages", async () => {
    const overlay = root().querySelector("#bootLoading") as HTMLElement;
    expect(overlay.classList.contains("boot-loading")).toBe(true);
    expect(overlay.classList.contains("is-hidden")).toBe(false);
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
    expect(overlay.hasAttribute("aria-busy")).toBe(false);
    expect(overlay.getAttribute("data-phase")).toBe("assets");
    expect(overlay.getAttribute("aria-label")).toBe("Opening vOffice");

    expect(root().querySelector(".wordmark")?.textContent?.trim()).toBe("vOffice");
    const building = root().querySelector(".boot-loading-building") as HTMLElement;
    expect(building.getAttribute("aria-hidden")).toBe("true");
    expect(root().querySelector(".boot-loading-facade")?.getAttribute("aria-hidden")).toBe("true");
    expect(root().querySelectorAll(".boot-loading-window").length).toBe(4);
    expect(
      [...root().querySelectorAll<HTMLElement>(".boot-loading-window")].map(
        (w) => w.dataset["stage"]
      )
    ).toEqual(["map", "fixtures", "world-boot", "character-atlas"]);
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(0);
    expect(root().querySelector(".boot-loading-door.checking")).toBeNull();

    const status = root().querySelector("#bootLoadingStatus") as HTMLElement;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.textContent).toBe("Loading the office…");

    const meter = root().querySelector('[role="progressbar"]') as HTMLElement;
    expect(meter.getAttribute("aria-label")).toBe("Loading required assets");
    expect(meter.getAttribute("aria-valuemin")).toBe("0");
    expect(meter.getAttribute("aria-valuemax")).toBe("4");
    expect(meter.getAttribute("aria-valuenow")).toBe("0");
    expect(meter.getAttribute("aria-valuetext")).toBe("0 of 4 required assets loaded");
    expect((root().querySelector(".boot-loading-meter-fill") as HTMLElement).style.transform).toBe(
      "scaleX(0)"
    );

    const stages = [...root().querySelectorAll<HTMLElement>(".boot-loading-stage")];
    expect(stages.map((s) => s.dataset["stage"])).toEqual([
      "map",
      "fixtures",
      "world-boot",
      "character-atlas",
    ]);
    expect(stages.map((s) => s.textContent?.trim())).toEqual([
      "Floor plan",
      "Rooms & fixtures",
      "World tiles",
      "Characters",
    ]);
    expect(stages.every((s) => s.dataset["state"] === "pending")).toBe(true);
    expect(stages.map((s) => s.getAttribute("aria-label"))).toEqual([
      "Floor plan: loading",
      "Rooms & fixtures: loading",
      "World tiles: loading",
      "Characters: loading",
    ]);
  });

  it("lights each window and announces progress as required-asset stages finish", async () => {
    bridge.stageReady("map");
    bridge.stageReady("map"); // idempotent
    await settle();
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(1);
    const mapStage = root().querySelector<HTMLElement>('.boot-loading-stage[data-stage="map"]');
    expect(mapStage?.dataset["state"]).toBe("ready");
    expect(mapStage?.getAttribute("aria-label")).toBe("Floor plan: ready");
    expect(mapStage?.querySelector(".boot-loading-tick")?.textContent).toBe("✓");
    expect(root().querySelector("#bootLoadingStatus")?.textContent).toBe(
      "Loading the office… 1 of 4 ready"
    );
    const meter = root().querySelector('[role="progressbar"]') as HTMLElement;
    expect(meter.getAttribute("aria-valuenow")).toBe("1");
    expect(meter.getAttribute("aria-valuetext")).toBe("1 of 4 required assets loaded");
    expect((root().querySelector(".boot-loading-meter-fill") as HTMLElement).style.transform).toBe(
      "scaleX(0.25)"
    );

    bridge.stageReady("fixtures");
    bridge.stageReady("world-boot");
    await settle();
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(3);
    expect((root().querySelector(".boot-loading-meter-fill") as HTMLElement).style.transform).toBe(
      "scaleX(0.75)"
    );
    bridge.stageReady("character-atlas");
    await settle();
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(4);
    expect(root().querySelector("#bootLoadingStatus")?.textContent).toBe(
      "Loading the office… 4 of 4 ready"
    );
    expect(meter.getAttribute("aria-valuenow")).toBe("4");

    // Sign-in check uses the checking copy + door light, then stop hides the page.
    bridge.beginSession();
    await settle();
    expect(root().querySelector("#bootLoading")?.getAttribute("data-phase")).toBe("session");
    expect(root().querySelector("#bootLoadingStatus")?.textContent).toBe("Checking your sign-in…");
    expect(root().querySelector(".boot-loading-door")?.classList.contains("checking")).toBe(true);
    expect(root().querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext")).toBe(
      "Required assets loaded — checking your sign-in"
    );
    expect((root().querySelector(".boot-loading-meter-fill") as HTMLElement).style.transform).toBe(
      "scaleX(1)"
    );

    bridge.stop();
    await settle();
    const overlay = root().querySelector("#bootLoading") as HTMLElement;
    expect(overlay.classList.contains("is-hidden")).toBe(true);
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    expect(overlay.getAttribute("data-phase")).toBe("done");
  });

  it("startAssets resets the progress state for a fresh load", async () => {
    bridge.stageReady("map");
    bridge.beginSession();
    await settle();
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(1);
    bridge.startAssets();
    await settle();
    expect(root().querySelectorAll(".boot-loading-window.lit").length).toBe(0);
    expect(root().querySelector("#bootLoadingStatus")?.textContent).toBe("Loading the office…");
    expect(root().querySelector("#bootLoading")?.getAttribute("data-phase")).toBe("assets");
  });
});
