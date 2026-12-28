import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOAST_BRIDGE, ToastBridge, type ToastItem } from "../toast-bridge";
import { ToastsComponent } from "./toasts.component";

const ZERO = "".length;
const ONE = "x".length;
const TWO = "xx".length;

function toast(overrides: Partial<ToastItem> = {}): ToastItem {
  return {
    id: 1,
    text: "Welcome back, Maya",
    color: "#C9973E",
    out: false,
    ...overrides,
  };
}

describe("ToastsComponent (Angular toast queue host)", () => {
  let fixture: ComponentFixture<ToastsComponent>;
  let bridge: ToastBridge;

  beforeEach(async () => {
    bridge = new ToastBridge();
    await TestBed.configureTestingModule({
      imports: [ToastsComponent],
      providers: [{ provide: TOAST_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(ToastsComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    bridge.resetSession();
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

  it("renders the preserved #toasts live region hidden until the office is visible", async () => {
    const host = root().querySelector("#toasts") as HTMLElement;
    expect(host.classList.contains("toasts")).toBe(true);
    expect(host.getAttribute("aria-live")).toBe("assertive");
    expect(host.classList.contains("is-hidden")).toBe(true);
    bridge.setOfficeVisible(true);
    await settle();
    expect(host.classList.contains("is-hidden")).toBe(false);
  });

  it("renders queued toasts in order with stamp colours, text and exit stage", async () => {
    bridge.setOfficeVisible(true);
    bridge.toasts.set([
      toast({ id: 1, text: "First notice", color: "#E2673F", out: false }),
      toast({ id: 2, text: "Second notice", color: "#C9973E", out: true }),
    ]);
    await settle();
    const nodes = [...root().querySelectorAll<HTMLElement>("#toasts .toast")];
    expect(nodes.length).toBe(TWO);
    expect(nodes[ZERO]?.querySelector(".stamp")).toBeTruthy();
    expect(nodes[ZERO]?.querySelector(".stamp")?.textContent).toBe("");
    expect(nodes[ZERO]?.querySelector("span:last-child")?.textContent).toBe("First notice");
    expect(nodes[ZERO]?.classList.contains("out")).toBe(false);
    const stamp = nodes[ZERO]?.querySelector(".stamp") as HTMLElement | null;
    if (!stamp) throw new Error("missing toast stamp");
    const probe = document.createElement("span");
    probe.style.background = "#E2673F";
    expect(stamp.style.background).toBe(probe.style.background);
    expect(nodes[ONE]?.querySelector("span:last-child")?.textContent).toBe("Second notice");
    expect(nodes[ONE]?.classList.contains("out")).toBe(true);

    bridge.toasts.update((list) => list.filter((t) => t.id !== 1));
    await settle();
    expect(root().querySelectorAll("#toasts .toast").length).toBe(ONE);
    expect(root().querySelector("#toasts .toast")?.textContent).toContain("Second notice");
  });

  it("reflects queue clearing and office gating from resetSession", async () => {
    bridge.setOfficeVisible(true);
    bridge.toasts.set([toast()]);
    await settle();
    expect(root().querySelectorAll("#toasts .toast").length).toBe(ONE);

    bridge.resetSession();
    await settle();
    expect(root().querySelector("#toasts")?.classList.contains("is-hidden")).toBe(true);
    expect(root().querySelectorAll("#toasts .toast").length).toBe(ZERO);
  });
});
