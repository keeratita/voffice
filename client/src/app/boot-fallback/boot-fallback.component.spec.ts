import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BOOT_FALLBACK_BRIDGE, BootFallbackBridge } from "../boot-fallback-bridge";
import { BootFallbackComponent } from "./boot-fallback.component";

const ZERO = "".length;
const ONE = "x".length;

describe("BootFallbackComponent (Angular critical-boot fallback)", () => {
  let fixture: ComponentFixture<BootFallbackComponent>;
  let bridge: BootFallbackBridge;
  let retries: number;

  beforeEach(async () => {
    bridge = new BootFallbackBridge();
    retries = ZERO;
    await TestBed.configureTestingModule({
      imports: [BootFallbackComponent],
      providers: [{ provide: BOOT_FALLBACK_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(BootFallbackComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    bridge.hide();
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

  it("renders the preserved hidden alertdialog fallback contract", async () => {
    const overlay = root().querySelector("#bootFallback") as HTMLElement;
    expect(overlay.classList.contains("boot-fallback")).toBe(true);
    expect(overlay.classList.contains("is-hidden")).toBe(true);
    expect(overlay.getAttribute("role")).toBe("alertdialog");
    expect(overlay.getAttribute("aria-modal")).toBe("true");
    expect(overlay.getAttribute("aria-labelledby")).toBe("bootFallbackTitle");
    expect(overlay.getAttribute("aria-describedby")).toBe("bootFallbackMessage");
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
    expect(overlay.getAttribute("data-reason")).toBeNull();
    expect(root().querySelector("#bootFallbackTitle")?.textContent).toBe(
      "The office couldn't open"
    );
    expect(root().querySelector("#bootFallbackMessage")?.textContent).toContain(
      "required asset failed to load"
    );
    expect(root().querySelector("#bootFallbackRetry")?.textContent?.trim()).toBe("Try again");
  });

  it("shows the cause, aria state, focuses Retry and routes retry", async () => {
    bridge.show("A required asset took too long to arrive.", "character-atlas", () => {
      retries++;
    });
    await settle();
    const overlay = root().querySelector("#bootFallback") as HTMLElement;
    expect(overlay.classList.contains("is-hidden")).toBe(false);
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
    expect(overlay.getAttribute("data-reason")).toBe("character-atlas");
    expect(root().querySelector("#bootFallbackMessage")?.textContent).toBe(
      "A required asset took too long to arrive."
    );
    const retry = root().querySelector("#bootFallbackRetry") as HTMLButtonElement;
    expect(document.activeElement).toBe(retry);
    retry.click();
    expect(retries).toBe(ONE);
  });

  it("hides again through bridge.hide without losing the message", async () => {
    bridge.show("The office could not start.", "unknown", () => {});
    await settle();
    bridge.hide();
    await settle();
    expect(root().querySelector("#bootFallback")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelector("#bootFallback")?.getAttribute("aria-hidden")).toBe("true");
    expect(root().querySelector("#bootFallbackMessage")?.textContent).toBe(
      "The office could not start."
    );
  });
});
