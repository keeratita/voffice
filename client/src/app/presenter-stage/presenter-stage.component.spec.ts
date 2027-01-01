import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { PRESENTER_BRIDGE, PresenterBridge } from "../presenter-bridge";
import { PresenterStageComponent } from "./presenter-stage.component";

describe("PresenterStageComponent (Gather-style Spotlight & Live Mini Tile)", () => {
  let fixture: ComponentFixture<PresenterStageComponent>;
  let bridge: PresenterBridge;
  let chat: ChatBridge;

  beforeEach(async () => {
    bridge = new PresenterBridge();
    chat = new ChatBridge();
    chat.setOfficeVisible(true);
    await TestBed.configureTestingModule({
      imports: [PresenterStageComponent],
      providers: [
        { provide: PRESENTER_BRIDGE, useValue: bridge },
        { provide: CHAT_BRIDGE, useValue: chat },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PresenterStageComponent);
    await fixture.whenStable();
  });

  afterEach(() => {
    document.body.classList.remove("is-stage-focus", "is-presenter-open", "is-presenter-theater");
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

  function btn(id: string): HTMLButtonElement {
    return root().querySelector(`#${id}`) as HTMLButtonElement;
  }

  it("renders the hidden presenter stage markup, controls and video contract", async () => {
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    const video = root().querySelector("#presenterVideo") as HTMLVideoElement;
    expect(stage.classList.contains("presenter-stage")).toBe(true);
    expect(stage.classList.contains("is-hidden")).toBe(true);
    expect(stage.getAttribute("aria-label")).toBe("Screen share");
    expect(stage.getAttribute("aria-hidden")).toBe("true");
    expect(stage.dataset.minimized).toBe("false");
    expect(stage.dataset.zoom).toBe("fit");
    expect(stage.dataset.focus).toBe("false");
    expect(stage.dataset.fullscreen).toBe("false");
    expect(root().querySelector("#presenterViewport")?.contains(video)).toBe(true);
    expect(video.getAttribute("muted")).not.toBeNull();
    expect(video.getAttribute("autoplay")).not.toBeNull();
    expect(video.getAttribute("playsinline")).not.toBeNull();
    expect(video.getAttribute("aria-label")).toBe("Live screen share");
    expect(root().querySelector("#presenterLabel")?.textContent).toBe(
      "Someone is sharing their screen"
    );
    expect(root().querySelector("#presenterName")?.textContent).toBe("Someone");
    expect(root().querySelector("#presenterAudience")?.textContent?.trim()).toBe("");
    for (const id of [
      "presenterControls",
      "presenterMinimize",
      "presenterFit",
      "presenterZoomOut",
      "presenterZoomReadout",
      "presenterZoomIn",
      "presenterFullscreen",
    ]) {
      expect(root().querySelector(`#${id}`)).toBeTruthy();
    }
    expect(btn("presenterFit").getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#presenterZoomReadout")?.textContent?.trim()).toBe("Fit");
    expect(btn("presenterActual")).toBeNull();
    expect(root().querySelector("#presenterSwitcher")).toBeNull();
    expect(root().querySelector("#presenterRestore")).toBeNull();
  });

  it("auto-opens in Spotlight with presenter name, truthful audience hint and hides cleanly", async () => {
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    bridge.setLabel("Maya is sharing their screen");
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.setAudience(2, "West Lounge");
    bridge.show();
    await settle();
    expect(stage.classList.contains("is-hidden")).toBe(false);
    expect(stage.classList.contains("is-focused")).toBe(true);
    expect(stage.dataset.focus).toBe("true");
    expect(stage.getAttribute("aria-hidden")).toBe("false");
    expect(root().querySelector("#presenterLabel")?.textContent).toBe(
      "Maya is sharing their screen"
    );
    expect(root().querySelector("#presenterName")?.textContent).toBe("Maya");
    expect(root().querySelector("#presenterAudience")?.textContent?.trim()).toBe(
      "You + 1 other watching · West Lounge"
    );
    expect(document.body.classList.contains("is-presenter-open")).toBe(true);
    expect(document.body.classList.contains("is-stage-focus")).toBe(true);

    // Truthful large-room stage audience detail (speakers vs chat-only listeners).
    bridge.setAudience(
      2,
      "Large Room 1",
      ["Alex", "Lee"],
      "Visible to 2 on stage · 9 listening (chat only)"
    );
    await settle();
    expect(root().querySelector("#presenterAudience")?.textContent?.trim()).toBe(
      "Visible to 2 on stage · 9 listening (chat only)"
    );

    bridge.hide();
    await settle();
    expect(stage.classList.contains("is-hidden")).toBe(true);
    expect(stage.getAttribute("aria-hidden")).toBe("true");
    expect(root().querySelector("#presenterLabel")?.textContent).toBe(
      "Maya is sharing their screen"
    );
    expect(document.body.classList.contains("is-presenter-open")).toBe(false);
    expect(document.body.classList.contains("is-stage-focus")).toBe(false);

    bridge.resetSession();
    await settle();
    expect(root().querySelector("#presenterLabel")?.textContent).toBe(
      "Someone is sharing their screen"
    );
    expect(root().querySelector("#presenterAudience")?.textContent?.trim()).toBe("");
    expect(root().querySelector("#presenterName")?.textContent).toBe("Someone");
  });

  it("collapses to a live clickable mini tile and expands back without detaching the stream", async () => {
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.show();
    await settle();
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    const video = root().querySelector("#presenterVideo") as HTMLVideoElement;
    const viewport = root().querySelector("#presenterViewport") as HTMLElement;
    const stream = { id: "live-stream" };
    (video as unknown as { srcObject: unknown }).srcObject = stream;

    // Zooming before minimizing clears inline zoom sizing while in the mini tile.
    bridge.setZoomLevel(150);
    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });
    video.dispatchEvent(new Event("loadedmetadata"));
    await settle();
    expect(video.style.width).toBe("1920px");

    btn("presenterMinimize").click();
    await settle();
    expect(stage.classList.contains("is-minimized")).toBe(true);
    expect(stage.classList.contains("is-mini-tile")).toBe(true);
    expect(stage.dataset.minimized).toBe("true");
    expect(stage.dataset.focus).toBe("false");
    expect(root().querySelector("#presenterRestore")).toBeTruthy();
    expect(btn("presenterRestore").textContent?.trim()).toBe("Expand");
    expect(root().querySelector("#presenterMinimize")).toBeNull();
    expect(root().querySelector("#presenterZoomIn")).toBeNull();
    // Live mini tile keeps the video visible & clickable without detaching srcObject.
    expect(viewport.getAttribute("aria-hidden")).toBe("false");
    expect(viewport.classList.contains("is-mini-clickable")).toBe(true);
    expect(root().querySelector("#presenterVideo")).toBe(video);
    expect((video as unknown as { srcObject: unknown }).srcObject).toBe(stream);
    expect(video.style.width).toBe("");
    expect(document.body.classList.contains("is-presenter-open")).toBe(false);
    expect(document.body.classList.contains("is-stage-focus")).toBe(false);

    // Clicking directly on the mini video tile expands straight back to Spotlight.
    viewport.click();
    await settle();
    expect(stage.classList.contains("is-minimized")).toBe(false);
    expect(stage.classList.contains("is-mini-tile")).toBe(false);
    expect(stage.dataset.minimized).toBe("false");
    expect(stage.dataset.focus).toBe("true");
    expect(root().querySelector("#presenterRestore")).toBeNull();
    expect(root().querySelector("#presenterVideo")).toBe(video);
    expect((video as unknown as { srcObject: unknown }).srcObject).toBe(stream);
    expect(document.body.classList.contains("is-presenter-open")).toBe(true);
    expect(document.body.classList.contains("is-stage-focus")).toBe(true);

    // Restore button also expands back cleanly.
    btn("presenterMinimize").click();
    await settle();
    btn("presenterRestore").click();
    await settle();
    expect(stage.classList.contains("is-minimized")).toBe(false);
  });

  it("pops the remote presenter into PiP, survives hand-over, returns, and auto-exits on hide", async () => {
    const video = root().querySelector("#presenterVideo") as HTMLVideoElement;
    const viewport = root().querySelector("#presenterViewport") as HTMLElement;
    const doc = document as Document & {
      pictureInPictureEnabled?: boolean;
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    const origEnabled = Object.getOwnPropertyDescriptor(doc, "pictureInPictureEnabled");
    const origElement = Object.getOwnPropertyDescriptor(doc, "pictureInPictureElement");
    const origExit = doc.exitPictureInPicture;
    const origReq = (video as unknown as { requestPictureInPicture?: unknown })
      .requestPictureInPicture;
    let pipEl: Element | null = null;
    Object.defineProperty(doc, "pictureInPictureEnabled", { configurable: true, value: true });
    Object.defineProperty(doc, "pictureInPictureElement", {
      configurable: true,
      get: () => pipEl,
    });
    const exitMock = vi.fn(async () => {
      pipEl = null;
      video.dispatchEvent(new Event("leavepictureinpicture"));
    });
    doc.exitPictureInPicture = exitMock;
    (video as unknown as { requestPictureInPicture: () => Promise<void> }).requestPictureInPicture =
      vi.fn(async () => {
        pipEl = video;
        video.dispatchEvent(new Event("enterpictureinpicture"));
      });
    try {
      fixture.componentInstance.pipSupported.set(true);
      bridge.setPresenter({ peerId: "p1", name: "Maya" });
      bridge.show();
      await settle();
      const stage = root().querySelector("#presenterStage") as HTMLElement;
      expect(root().querySelector("#presenterPopOut")).toBeTruthy();
      btn("presenterPopOut").click();
      await settle();
      expect(bridge.pipActive()).toBe(true);
      expect(stage.classList.contains("is-minimized")).toBe(true);
      expect(stage.classList.contains("is-pip")).toBe(true);
      expect(stage.classList.contains("is-mini-tile")).toBe(false);
      expect(viewport.getAttribute("aria-hidden")).toBe("true");
      expect(root().querySelector("#presenterPipState")?.textContent).toContain(
        "Popped out · Maya"
      );
      expect(btn("presenterRestore").textContent?.trim()).toBe("Return");
      expect(root().querySelector("#presenterVideo")).toBe(video);

      // Hand-over switches the same video element's stream and keeps PiP open.
      bridge.setPresenter({ peerId: "p2", name: "Lee" });
      await settle();
      expect(bridge.pipActive()).toBe(true);
      expect(root().querySelector("#presenterPipState")?.textContent).toContain("Popped out · Lee");
      expect(exitMock).not.toHaveBeenCalled();

      btn("presenterRestore").click();
      await settle();
      expect(exitMock).toHaveBeenCalledTimes(1);
      expect(bridge.pipActive()).toBe(false);
      expect(stage.classList.contains("is-minimized")).toBe(false);
      expect(root().querySelector("#presenterPopOut")).toBeTruthy();

      // Presenter stop/scope leave auto-exits an active PiP.
      btn("presenterPopOut").click();
      await settle();
      expect(bridge.pipActive()).toBe(true);
      bridge.hide();
      await settle();
      expect(exitMock).toHaveBeenCalledTimes(2);
      expect(bridge.pipActive()).toBe(false);
    } finally {
      if (origEnabled) Object.defineProperty(doc, "pictureInPictureEnabled", origEnabled);
      else Reflect.deleteProperty(doc, "pictureInPictureEnabled");
      if (origElement) Object.defineProperty(doc, "pictureInPictureElement", origElement);
      else Reflect.deleteProperty(doc, "pictureInPictureElement");
      doc.exitPictureInPicture = origExit;
      (video as unknown as { requestPictureInPicture?: unknown }).requestPictureInPicture = origReq;
    }
  });

  it("steps the Fit/−/100/125/150/200/+ zoom ladder and supports Ctrl+wheel zoom", async () => {
    bridge.show();
    await settle();
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    const viewport = root().querySelector("#presenterViewport") as HTMLElement;
    const video = root().querySelector("#presenterVideo") as HTMLVideoElement;
    expect(stage.dataset.zoom).toBe("fit");
    expect(stage.classList.contains("is-zoomed")).toBe(false);
    expect(video.style.width).toBe("");
    expect(btn("presenterZoomOut").disabled).toBe(true);

    Object.defineProperty(video, "videoWidth", { value: 1280, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 720, configurable: true });
    video.dispatchEvent(new Event("loadedmetadata"));
    await settle();

    btn("presenterZoomIn").click(); // 100%
    await settle();
    expect(stage.dataset.zoom).toBe("100");
    expect(root().querySelector("#presenterZoomReadout")?.textContent?.trim()).toBe("100%");
    expect(stage.classList.contains("is-zoomed")).toBe(true);
    expect(video.style.width).toBe("1280px");
    expect(video.style.height).toBe("720px");
    expect(btn("presenterZoomOut").disabled).toBe(false);

    // Ctrl+wheel zooms smoothly in without hijacking plain wheel events.
    viewport.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: false }));
    await settle();
    expect(stage.dataset.zoom).toBe("100");
    viewport.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, cancelable: true })
    );
    await settle();
    expect(stage.dataset.zoom).toBe("125");
    expect(video.style.width).toBe("1600px");
    expect(video.style.height).toBe("900px");

    btn("presenterZoomIn").click(); // 150%
    await settle();
    btn("presenterZoomIn").click(); // 200%
    await settle();
    expect(stage.dataset.zoom).toBe("200");
    expect(video.style.width).toBe("2560px");
    expect(btn("presenterZoomIn").disabled).toBe(true);

    btn("presenterZoomOut").click(); // 150%
    await settle();
    expect(stage.dataset.zoom).toBe("150");
    btn("presenterFit").click();
    await settle();
    expect(stage.dataset.zoom).toBe("fit");
    expect(stage.classList.contains("is-zoomed")).toBe(false);
    expect(btn("presenterFit").getAttribute("aria-pressed")).toBe("true");
    expect(video.style.width).toBe("");
    expect(video.style.height).toBe("");
  });

  it("allows pointer drag-to-pan only when zoomed beyond 100% and updates scroll offsets", async () => {
    bridge.show();
    bridge.setZoomLevel(200);
    await settle();
    const viewport = root().querySelector("#presenterViewport") as HTMLElement;
    expect(viewport.classList.contains("is-zoomed")).toBe(true);
    viewport.scrollLeft = 100;
    viewport.scrollTop = 50;
    viewport.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 1, button: 0, clientX: 200, clientY: 200 })
    );
    await settle();
    expect(viewport.classList.contains("dragging")).toBe(true);
    viewport.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 160, clientY: 230 })
    );
    expect(viewport.scrollLeft).toBe(140);
    expect(viewport.scrollTop).toBe(20);
    viewport.dispatchEvent(
      new PointerEvent("pointerup", { pointerId: 1, clientX: 160, clientY: 230 })
    );
    await settle();
    expect(viewport.classList.contains("dragging")).toBe(false);

    // Fit disables pan.
    bridge.setZoomLevel("fit");
    await settle();
    viewport.scrollLeft = 100;
    viewport.dispatchEvent(
      new PointerEvent("pointerdown", { pointerId: 2, button: 0, clientX: 200, clientY: 200 })
    );
    await settle();
    expect(viewport.classList.contains("dragging")).toBe(false);
    viewport.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 2, clientX: 150, clientY: 150 })
    );
    expect(viewport.scrollLeft).toBe(100);
  });

  it("unwinds Escape cleanly: viewers popover → fullscreen → Spotlight to live mini tile", async () => {
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.setAudience(2, "West Lounge", ["Alex", "Lee"]);
    bridge.show();
    await settle();
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    expect(stage.classList.contains("is-focused")).toBe(true);
    expect(document.body.classList.contains("is-stage-focus")).toBe(true);

    // Opening viewers popover: Escape closes popover first without minimizing.
    btn("presenterAudience").click();
    await settle();
    expect(root().querySelector("#presenterViewers")).toBeTruthy();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    expect(root().querySelector("#presenterViewers")).toBeNull();
    expect(stage.classList.contains("is-minimized")).toBe(false);

    // Fullscreen entry → Escape exits fullscreen and stays in Spotlight.
    const doc = document;
    const originalFullscreen = Object.getOwnPropertyDescriptor(doc, "fullscreenElement");
    const originalRequest = stage.requestFullscreen;
    const originalExit = doc.exitFullscreen;
    let fullscreenElement: Element | null = null;
    Object.defineProperty(doc, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement,
    });
    (stage as unknown as { requestFullscreen: () => Promise<void> }).requestFullscreen = vi.fn(
      async () => {
        fullscreenElement = stage;
        doc.dispatchEvent(new Event("fullscreenchange"));
      }
    );
    (doc as unknown as { exitFullscreen: () => Promise<void> }).exitFullscreen = vi.fn(async () => {
      fullscreenElement = null;
      doc.dispatchEvent(new Event("fullscreenchange"));
    });
    try {
      await fixture.componentInstance.toggleFullscreen();
      await settle();
      expect(fullscreenElement).toBe(stage);
      expect(bridge.fullscreen()).toBe(true);
      expect(stage.dataset.fullscreen).toBe("true");
      expect(stage.classList.contains("is-fullscreen")).toBe(true);

      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await vi.waitFor(() => expect(bridge.fullscreen()).toBe(false));
      await settle();
      expect(fullscreenElement).toBeNull();
      expect(stage.classList.contains("is-minimized")).toBe(false);

      // Next Escape collapses Spotlight straight to the live mini tile.
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await settle();
      expect(stage.classList.contains("is-minimized")).toBe(true);
      expect(stage.classList.contains("is-mini-tile")).toBe(true);
      expect(document.body.classList.contains("is-stage-focus")).toBe(false);
    } finally {
      if (originalFullscreen) {
        Object.defineProperty(doc, "fullscreenElement", originalFullscreen);
      } else {
        delete (doc as unknown as { fullscreenElement?: unknown }).fullscreenElement;
      }
      if (originalRequest === undefined) {
        delete (stage as unknown as { requestFullscreen?: unknown }).requestFullscreen;
      } else {
        (stage as unknown as { requestFullscreen: unknown }).requestFullscreen = originalRequest;
      }
      if (originalExit === undefined) {
        delete (doc as unknown as { exitFullscreen?: unknown }).exitFullscreen;
      } else {
        (doc as unknown as { exitFullscreen: unknown }).exitFullscreen = originalExit;
      }
      bridge.resetSession();
    }
  });

  it("opens viewer names in a clean popover and never renders a multi-presenter switcher", async () => {
    bridge.setLabel("Maya is sharing their screen");
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.setPresenters([
      { peerId: "p1", name: "Maya" },
      { peerId: "p2", name: "Lee" },
    ]);
    bridge.setAudience(3, "West Lounge", ["Alex", "Lee", "Sam"]);
    bridge.show();
    await settle();
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    expect(stage.classList.contains("is-hidden")).toBe(false);
    expect(root().querySelector("#presenterViewers")).toBeNull();
    expect(root().querySelector("#presenterAudience")?.textContent?.trim()).toBe(
      "You + 2 others watching · West Lounge"
    );

    btn("presenterAudience").click();
    await settle();
    const viewersDialog = root().querySelector("#presenterViewers") as HTMLElement;
    expect(viewersDialog).toBeTruthy();
    expect(viewersDialog.getAttribute("aria-label")).toBe("People watching");
    expect(
      [...root().querySelectorAll(".presenter-viewer")].map((el) => el.textContent?.trim())
    ).toEqual(["Alex", "Lee", "Sam"]);
    expect(root().querySelector("#presenterSwitcher")).toBeNull();
    expect(root().querySelectorAll(".presenter-tab")).toHaveLength(0);

    // Outside click dismisses the watchers popover.
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    expect(root().querySelector("#presenterViewers")).toBeNull();

    bridge.setAudience(1, "West Lounge", []);
    await settle();
    expect(root().querySelector("#presenterViewers")).toBeNull();
  });

  it("pops out and returns via the WebKit presentation-mode fallback (Safari)", async () => {
    const video = root().querySelector("#presenterVideo") as HTMLVideoElement & {
      webkitSetPresentationMode?: (mode: string) => void;
      webkitPresentationMode?: string;
    };
    const doc = document as Document & { pictureInPictureEnabled?: boolean };
    const origEnabled = Object.getOwnPropertyDescriptor(doc, "pictureInPictureEnabled");
    const origSet = video.webkitSetPresentationMode;
    const origMode = Object.getOwnPropertyDescriptor(video, "webkitPresentationMode");
    Object.defineProperty(doc, "pictureInPictureEnabled", { configurable: true, value: false });
    Object.defineProperty(video, "webkitPresentationMode", {
      configurable: true,
      get: () => (video as unknown as { _wkMode?: string })._wkMode ?? "inline",
      set: (value: string) => {
        (video as unknown as { _wkMode?: string })._wkMode = value;
      },
    });
    const setMode = vi.fn((mode: string) => {
      (video as unknown as { _wkMode?: string })._wkMode = mode;
      video.dispatchEvent(new Event("webkitpresentationmodechanged"));
    });
    video.webkitSetPresentationMode = setMode;
    try {
      fixture.componentInstance.pipSupported.set(true);
      bridge.setPresenter({ peerId: "p1", name: "Maya" });
      bridge.show();
      await settle();
      expect(root().querySelector("#presenterPopOut")).toBeTruthy();
      btn("presenterPopOut").click();
      await settle();
      expect(setMode).toHaveBeenCalledWith("picture-in-picture");
      expect(bridge.pipActive()).toBe(true);
      expect(bridge.minimized()).toBe(true);
      expect(root().querySelector("#presenterPipState")?.textContent).toContain(
        "Popped out · Maya"
      );

      btn("presenterRestore").click();
      await settle();
      expect(setMode).toHaveBeenCalledWith("inline");
      expect(bridge.pipActive()).toBe(false);
      expect(bridge.minimized()).toBe(false);
    } finally {
      if (origEnabled) Object.defineProperty(doc, "pictureInPictureEnabled", origEnabled);
      else Reflect.deleteProperty(doc, "pictureInPictureEnabled");
      if (origSet === undefined) delete video.webkitSetPresentationMode;
      else video.webkitSetPresentationMode = origSet;
      if (origMode) Object.defineProperty(video, "webkitPresentationMode", origMode);
      else Reflect.deleteProperty(video, "webkitPresentationMode");
      (video as unknown as { _wkMode?: string })._wkMode = undefined;
      bridge.resetSession();
    }
  });

  it("shows the drag-to-pan hint only when zoomed beyond 100%", async () => {
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.show();
    await settle();

    expect(root().querySelector(".presenter-pan-hint")).toBeNull();
    bridge.setZoomLevel(125);
    await settle();
    expect(root().querySelector(".presenter-pan-hint")?.textContent?.trim()).toBe("Drag to pan");
    bridge.resetSession();
  });

  it("drives full-viewport Theater chrome, idle reveal, chat drawer Escape order and pin-free state", async () => {
    chat.setRoomName("West Lounge", "west");
    bridge.setPresenter({ peerId: "p1", name: "Maya" });
    bridge.setAudience(2, "West Lounge", ["Alex", "Lee"]);
    bridge.show();
    await settle();
    const stage = root().querySelector("#presenterStage") as HTMLElement;
    expect(stage.classList.contains("is-theater")).toBe(true);
    expect(stage.dataset.theater).toBe("true");
    expect(document.body.classList.contains("is-presenter-theater")).toBe(true);
    expect(stage.classList.contains("is-chrome-hidden")).toBe(false);

    // Idle fade hides chrome; pointer activity reveals it again.
    fixture.componentInstance.controlsVisible.set(false);
    await settle();
    expect(stage.classList.contains("is-chrome-hidden")).toBe(true);
    fixture.componentInstance.onStagePointerActivity();
    await settle();
    expect(stage.classList.contains("is-chrome-hidden")).toBe(false);

    // Chat opens over the share defaulting to Here; escapes closes chat first.
    btn("presenterChat").click();
    await settle();
    expect(chat.ledgerOpen()).toBe(true);
    expect(chat.activeTab()).toBe("region");
    expect(btn("presenterChat").getAttribute("aria-pressed")).toBe("true");
    expect(btn("presenterChat").getAttribute("aria-label")).toBe("Close chat");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
    await Promise.resolve();
    await settle();
    expect(chat.ledgerOpen()).toBe(false);
    expect(stage.classList.contains("is-minimized")).toBe(false);
    expect(btn("presenterChat").getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(btn("presenterChat"));

    // The next Escape (or Map button) collapses to the map mini tile.
    btn("presenterMinimize").click();
    await settle();
    expect(stage.classList.contains("is-minimized")).toBe(true);
    expect(stage.classList.contains("is-theater")).toBe(false);
    expect(document.body.classList.contains("is-presenter-theater")).toBe(false);

    // Unread badge appears when chat is closed with pending notes.
    chat.bumpUnread("region");
    bridge.resetSession();
    await settle();
    bridge.show();
    chat.setRoomName("West Lounge", "west");
    await settle();
    expect(btn("presenterChat").getAttribute("aria-label")).toContain("1 unread");
    expect(root().querySelector(".presenter-chat-badge")?.textContent?.trim()).toBe("1");
  });
});
