import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import { PodDecorLauncherComponent } from "./pod-decor-launcher.component";
import { POD_DECOR_BRIDGE, PodDecorBridge } from "./pod-decor-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { TOAST_BRIDGE, ToastBridge } from "../toast-bridge";
import { emptyPodDecorDoc } from "../../podDecor";

describe("PodDecorLauncherComponent", () => {
  it("lazily mounts the pod decor panel only when opened", async () => {
    const decor = new PodDecorBridge();
    const status = new StatusBridge();
    const toast = new ToastBridge();
    status.setOfficeVisible(true);
    await TestBed.configureTestingModule({
      imports: [PodDecorLauncherComponent],
      providers: [
        { provide: POD_DECOR_BRIDGE, useValue: decor },
        { provide: STATUS_BRIDGE, useValue: status },
        { provide: TOAST_BRIDGE, useValue: toast },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(PodDecorLauncherComponent);
    const settle = async (): Promise<void> => {
      await fixture.whenStable();
      await Promise.resolve();
      await fixture.whenStable();
    };
    await settle();
    expect(document.getElementById("podDecorPanel")).toBeNull();

    decor.podLabel.set("Pod 1");
    decor.doc.set(emptyPodDecorDoc());
    decor.open.set(true);
    await settle();
    await import("./pod-decor-panel.component");
    await settle();
    await new Promise((r) => setTimeout(r, 0));
    await settle();
    expect(document.getElementById("podDecorPanel")).not.toBeNull();

    decor.open.set(false);
    await settle();
    expect(document.getElementById("podDecorPanel")).toBeNull();
  });
});
