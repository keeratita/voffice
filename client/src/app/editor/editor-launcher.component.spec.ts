import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorLauncherBridge, EDITOR_LAUNCHER_BRIDGE } from "../editor-launcher-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { TOAST_BRIDGE, ToastBridge } from "../toast-bridge";
import { EditorLauncherComponent } from "./editor-launcher.component";

async function settle(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("EditorLauncherComponent", () => {
  let launcher: EditorLauncherBridge;
  let status: StatusBridge;
  let toast: ToastBridge;

  async function create() {
    launcher = new EditorLauncherBridge();
    status = new StatusBridge();
    toast = new ToastBridge({ holdMs: 1000, exitMs: 10 });
    await TestBed.configureTestingModule({
      imports: [EditorLauncherComponent],
      providers: [
        { provide: EDITOR_LAUNCHER_BRIDGE, useValue: launcher },
        { provide: STATUS_BRIDGE, useValue: status },
        { provide: TOAST_BRIDGE, useValue: toast },
      ],
    }).compileComponents();
    return TestBed.createComponent(EditorLauncherComponent);
  }

  afterEach(() => {
    history.replaceState(null, "", "/");
    TestBed.resetTestingModule();
  });

  it("cancels a lazy open when a close token arrives before the import resolves", async () => {
    const fixture = await create();
    await fixture.whenStable();
    launcher.open();
    launcher.close();
    // Await the same lazy chunk so the assertion runs after the import settled
    // instead of relying on a wall-clock sleep.
    await import("./editor-shell.component");
    await fixture.whenStable();
    await settle();
    expect(document.querySelector("#editorWorkspace")).toBeNull();
    fixture.destroy();
  });

  it("consumes closeToken and restores focus to the keeper rail trigger", async () => {
    const editorBtn = document.createElement("button");
    editorBtn.id = "editorBtn";
    document.body.appendChild(editorBtn);
    try {
      const fixture = await create();
      await fixture.whenStable();
      launcher.close();
      await fixture.whenStable();
      expect(document.activeElement).toBe(editorBtn);
      fixture.destroy();
    } finally {
      editorBtn.remove();
    }
  });

  it("only auto-opens /editor when the keeper rail is visible", async () => {
    history.replaceState(null, "", "/editor");
    const fixture = await create();
    status.setEditorVisible(false);
    await fixture.whenStable();
    await settle();
    expect(document.querySelector("#editorWorkspace")).toBeNull();
    fixture.destroy();
  });

  it("opens /editor for a keeper and closes the mounted editor via closeToken", async () => {
    const editorBtn = document.createElement("button");
    editorBtn.id = "editorBtn";
    document.body.appendChild(editorBtn);
    history.replaceState(null, "", "/editor");
    try {
      const fixture = await create();
      status.setEditorVisible(true);
      status.setOfficeVisible(true);
      await fixture.whenStable();
      await vi.waitFor(() => expect(document.querySelector("#editorWorkspace")).not.toBeNull(), {
        timeout: 1500,
      });
      launcher.close();
      await fixture.whenStable();
      expect(document.querySelector("#editorWorkspace")).toBeNull();
      expect(document.activeElement).toBe(editorBtn);
      fixture.destroy();
    } finally {
      editorBtn.remove();
    }
  });

  it("closes an open editor when the office/session becomes hidden", async () => {
    const fixture = await create();
    status.setEditorVisible(true);
    status.setOfficeVisible(true);
    await fixture.whenStable();
    launcher.open();
    await vi.waitFor(() => expect(document.querySelector("#editorWorkspace")).not.toBeNull(), {
      timeout: 5000,
    });
    status.setOfficeVisible(false);
    await fixture.whenStable();
    expect(document.querySelector("#editorWorkspace")).toBeNull();
    fixture.destroy();
  });
});
