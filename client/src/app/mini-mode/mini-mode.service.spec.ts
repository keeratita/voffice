import { ApplicationRef } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIO_BRIDGE, AudioBridge } from "../audio-bridge";
import { CHAT_BRIDGE, ChatBridge } from "../chat-bridge";
import { PRESENTER_BRIDGE, PresenterBridge } from "../presenter-bridge";
import { SELF_CARD_BRIDGE, SelfCardBridge } from "../self-card-bridge";
import { STATUS_BRIDGE, StatusBridge } from "../status-bridge";
import { TOAST_BRIDGE, ToastBridge } from "../toast-bridge";
import { VOICE_BRIDGE, VoiceBridge } from "../voice-bridge";
import {
  MINI_MODE_BRIDGE,
  MiniModeBridge,
  supportsDocumentPictureInPicture,
} from "./mini-mode-bridge";
import { MiniModeService, prepareMiniModeCss } from "./mini-mode.service";

interface FakePipWindow {
  document: Document;
  closed: boolean;
  close: ReturnType<typeof vi.fn>;
  addEventListener: (type: string, listener: (event: Event) => void) => void;
  removeEventListener: (type: string, listener: (event: Event) => void) => void;
  requestAnimationFrame: ReturnType<typeof vi.fn>;
  cancelAnimationFrame: ReturnType<typeof vi.fn>;
  dispatch: (type: string, event: Event) => void;
  listenerCount: (type: string) => number;
}

function makePipWindow(): FakePipWindow {
  const doc = document.implementation.createHTMLDocument("vOffice mini mode");
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const fake = {
    document: doc,
    closed: false,
    close: vi.fn(),
    addEventListener: (type: string, listener: (event: Event) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: (event: Event) => void) => {
      listeners.get(type)?.delete(listener);
    },
    requestAnimationFrame: vi.fn((_cb: FrameRequestCallback) => 1),
    cancelAnimationFrame: vi.fn(),
    dispatch: (type: string, event: Event) => {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    },
    listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
  fake.close.mockImplementation(() => {
    fake.closed = true;
  });
  return fake as unknown as FakePipWindow;
}

function keyEvent(code: string): Event {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperties(event, {
    code: { value: code },
    key: { value: code === "Space" ? " " : code },
    repeat: { value: false },
    shiftKey: { value: false },
    ctrlKey: { value: false },
    metaKey: { value: false },
    altKey: { value: false },
    isComposing: { value: false },
  });
  return event;
}

async function waitFor(check: () => boolean, timeout = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
    TestBed.inject(ApplicationRef).tick();
  }
}

describe("prepareMiniModeCss (isolated PiP stylesheet)", () => {
  it("strips Angular scope selectors/placeholders and rebases root font URLs", () => {
    const raw = [
      '@font-face{font-family:Doto;src:url(/fonts/Doto-latin.woff2) format("woff2")}',
      "[_ngcontent-%COMP%]:root{--%NS%mm-paper:#f7efdf}",
      ".mini-mode-root[_ngcontent-%COMP%]{color:var(--%NS%mm-paper)}",
      "app-mini-mode[_ngcontent-ng-c42],.x{display:block}",
    ].join("");
    const css = prepareMiniModeCss(raw, "https://office.example/");
    expect(css).not.toContain("%COMP%");
    expect(css).not.toContain("%NS%");
    expect(css).not.toContain("_ngcontent-");
    expect(css).toContain("url(https://office.example/fonts/Doto-latin.woff2)");
    expect(css).toContain(":root{--mm-paper:#f7efdf}");
    expect(css).toContain(".mini-mode-root{color:var(--mm-paper)}");
  });
});

describe("MiniModeService (Document PiP lifecycle)", () => {
  let mini: MiniModeBridge;
  let voice: VoiceBridge;
  let status: StatusBridge;
  let self: SelfCardBridge;
  let chat: ChatBridge;
  let audio: AudioBridge;
  let presenter: PresenterBridge;
  let toast: ToastBridge;
  let pipWindow: FakePipWindow;
  let requestWindow: ReturnType<typeof vi.fn>;
  let originalPip: PropertyDescriptor | undefined;
  let handlers: {
    pttDown: number;
    pttUp: number;
    mic: number;
  };

  beforeEach(async () => {
    originalPip = Object.getOwnPropertyDescriptor(window, "documentPictureInPicture");
    pipWindow = makePipWindow();
    requestWindow = vi.fn(async () => pipWindow as unknown as Window);
    Object.defineProperty(window, "documentPictureInPicture", {
      configurable: true,
      value: { requestWindow },
    });
    mini = new MiniModeBridge();
    voice = new VoiceBridge();
    status = new StatusBridge();
    self = new SelfCardBridge();
    chat = new ChatBridge();
    audio = new AudioBridge();
    presenter = new PresenterBridge();
    toast = new ToastBridge({ holdMs: 1000, exitMs: 10 });
    handlers = { pttDown: 0, pttUp: 0, mic: 0 };
    self.register({
      pttDown: () => {
        handlers.pttDown++;
      },
      pttUp: () => {
        handlers.pttUp++;
      },
      mic: () => {
        handlers.mic++;
      },
    });
    status.setOfficeVisible(true);
    status.setConnection({ phase: "live", attempt: 0 });
    status.setRegion("West Lounge");
    status.setOccupancy(4, null);
    status.setSelfPresence("online", "");
    self.setOfficeVisible(true);
    self.setProfile("Mia", "hsl(30,55%,45%)", false, false, false);
    self.setMediaState(true, false, false);
    voice.setSnapshot({
      active: true,
      label: "In voice",
      space: "West Lounge",
      otherCount: 1,
      members: [
        {
          id: "me",
          name: "Mia",
          hue: "hsl(30,55%,45%)",
          isMe: true,
          micLive: false,
          speaking: false,
        },
      ],
      speakingIds: [],
    });
    await TestBed.configureTestingModule({
      providers: [
        { provide: MINI_MODE_BRIDGE, useValue: mini },
        { provide: VOICE_BRIDGE, useValue: voice },
        { provide: STATUS_BRIDGE, useValue: status },
        { provide: SELF_CARD_BRIDGE, useValue: self },
        { provide: CHAT_BRIDGE, useValue: chat },
        { provide: AUDIO_BRIDGE, useValue: audio },
        { provide: PRESENTER_BRIDGE, useValue: presenter },
        { provide: TOAST_BRIDGE, useValue: toast },
      ],
    }).compileComponents();
    TestBed.inject(MiniModeService);
    TestBed.inject(ApplicationRef).tick();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    if (originalPip) Object.defineProperty(window, "documentPictureInPicture", originalPip);
    else Reflect.deleteProperty(window, "documentPictureInPicture");
  });

  async function openMini(): Promise<void> {
    mini.requestOpen();
    await waitFor(() => mini.open() && !!pipWindow.document.querySelector(".mini-mode-root"));
  }

  it("feature-detects documentPictureInPicture and stays hidden when unsupported", () => {
    expect(supportsDocumentPictureInPicture({})).toBe(false);
    expect(supportsDocumentPictureInPicture({ documentPictureInPicture: {} })).toBe(false);
    expect(
      supportsDocumentPictureInPicture({
        documentPictureInPicture: { requestWindow: () => Promise.resolve({}) },
      })
    ).toBe(true);
    expect(mini.supported()).toBe(true);
  });

  it("opens an Angular component in the PiP document, copies lazy CSS and returns focus", async () => {
    expect(mini.open()).toBe(false);
    await openMini();
    expect(requestWindow).toHaveBeenCalledWith({
      width: 320,
      height: 220,
      preferInitialWindowPlacement: true,
    });
    expect(pipWindow.document.documentElement.lang).toBe("en");
    expect(pipWindow.document.title).toBe("vOffice mini mode");
    expect(pipWindow.document.querySelector("app-mini-mode .mini-mode-root")).toBeTruthy();
    expect(pipWindow.document.querySelector("#miniRegion")?.textContent).toContain("West Lounge");
    expect(pipWindow.document.querySelector("#miniLive")?.getAttribute("aria-live")).toBe("polite");
    const style = pipWindow.document.querySelector("[data-mini-mode-style]");
    expect(style).toBeTruthy();
    // Either the lazy stylesheet <link> or inline fallback carries the CSS.
    if (style?.tagName.toLowerCase() === "link") {
      expect(style.getAttribute("rel")).toBe("stylesheet");
      expect(style.getAttribute("href")).toBeTruthy();
    } else {
      expect(style?.textContent ?? "").toContain(".mini-mode-root");
    }

    const focusSpy = vi.spyOn(window, "focus").mockImplementation(() => {});
    try {
      const returnBtn = pipWindow.document.querySelector("#miniReturn") as HTMLButtonElement;
      returnBtn.click();
      await waitFor(() => !mini.open());
      expect(pipWindow.close).toHaveBeenCalledTimes(1);
      expect(pipWindow.document.querySelector("app-mini-mode")).toBeNull();
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(pipWindow.cancelAnimationFrame).toHaveBeenCalledWith(1);
    } finally {
      focusSpy.mockRestore();
    }
  });

  it("cancels an in-flight window request when the office hides and closes the late window", async () => {
    let resolveWindow!: (win: Window) => void;
    requestWindow.mockReturnValueOnce(
      new Promise<Window>((resolve) => {
        resolveWindow = resolve;
      })
    );
    mini.requestOpen();
    expect(requestWindow).toHaveBeenCalledTimes(1);
    status.setOfficeVisible(false);
    TestBed.inject(ApplicationRef).tick();
    const late = makePipWindow();
    resolveWindow(late as unknown as Window);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(late.closed).toBe(true);
    expect(mini.open()).toBe(false);
    expect(late.document.querySelector("app-mini-mode")).toBeNull();
  });

  it("cancels a pending lazy open when the presenter PiP becomes active", async () => {
    let resolveWindow!: (win: Window) => void;
    requestWindow.mockReturnValueOnce(
      new Promise<Window>((resolve) => {
        resolveWindow = resolve;
      })
    );
    mini.requestOpen();
    presenter.setPipActive(true);
    TestBed.inject(ApplicationRef).tick();
    const late = makePipWindow();
    resolveWindow(late as unknown as Window);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(late.close).toHaveBeenCalledTimes(1);
    expect(mini.open()).toBe(false);
  });

  it("installs push-to-talk in the PiP window and disposes it on close", async () => {
    audio.setPreferences({
      inputDeviceId: undefined,
      outputVolume: 1,
      pttEnabled: true,
      chimeEnabled: true,
    });
    await openMini();
    expect(pipWindow.listenerCount("keydown")).toBeGreaterThan(0);
    pipWindow.dispatch("keydown", keyEvent("Space"));
    expect(handlers.pttDown).toBe(1);
    const keyup = keyEvent("Space");
    Object.defineProperty(keyup, "type", { value: "keyup" });
    pipWindow.dispatch("keyup", keyup);
    expect(handlers.pttUp).toBe(1);
    // All keys ignored while PTT is disabled.
    audio.setPreferences({
      inputDeviceId: undefined,
      outputVolume: 1,
      pttEnabled: false,
      chimeEnabled: true,
    });
    pipWindow.dispatch("keydown", keyEvent("Space"));
    expect(handlers.pttDown).toBe(1);

    mini.requestClose();
    await waitFor(() => !mini.open());
    expect(pipWindow.listenerCount("keydown")).toBe(0);
    expect(pipWindow.listenerCount("keyup")).toBe(0);
    expect(pipWindow.listenerCount("blur")).toBe(0);
  });

  it("auto-closes on office hidden (sign-out/kick/ban), offline and Presenter PiP", async () => {
    await openMini();
    status.setOfficeVisible(false);
    await waitFor(() => !mini.open());
    expect(pipWindow.close).toHaveBeenCalledTimes(1);

    // Reopen works once a fresh session signals office visibility again.
    status.setOfficeVisible(true);
    pipWindow = makePipWindow();
    requestWindow.mockResolvedValue(pipWindow as unknown as Window);
    await openMini();
    status.setConnection({ phase: "offline", attempt: 1 });
    await waitFor(() => !mini.open());
    expect(toast.toasts().some((t) => t.text.includes("connection lost"))).toBe(true);
    status.setConnection({ phase: "live", attempt: 0 });

    pipWindow = makePipWindow();
    requestWindow.mockResolvedValue(pipWindow as unknown as Window);
    await openMini();
    status.setConnection({ phase: "replaced", attempt: 0 });
    await waitFor(() => !mini.open());
    expect(toast.toasts().some((t) => t.text.includes("open elsewhere"))).toBe(true);
    status.setConnection({ phase: "live", attempt: 0 });

    pipWindow = makePipWindow();
    requestWindow.mockResolvedValue(pipWindow as unknown as Window);
    await openMini();
    presenter.setPipActive(true);
    await waitFor(() => !mini.open());
    expect(toast.toasts().some((t) => t.text.includes("Presenter PiP"))).toBe(true);
    presenter.setPipActive(false);
  });

  it("opening Mini mode closes an active video PiP first", async () => {
    const exitMock = vi.fn(async () => {});
    const doc = document as Document & { exitPictureInPicture?: () => Promise<void> };
    const origExit = doc.exitPictureInPicture;
    doc.exitPictureInPicture = exitMock;
    try {
      presenter.setPipActive(true);
      await openMini();
      expect(exitMock).toHaveBeenCalledTimes(1);
      expect(presenter.pipActive()).toBe(false);
      expect(toast.toasts().some((t) => t.text.includes("Presenter PiP"))).toBe(true);
    } finally {
      doc.exitPictureInPicture = origExit;
    }
  });

  it("closing the PiP window with pagehide resets state with no mic side effects", async () => {
    await openMini();
    pipWindow.dispatch("pagehide", new Event("pagehide"));
    await waitFor(() => !mini.open());
    expect(handlers.mic).toBe(0);
    expect(handlers.pttDown).toBe(0);
    expect(pipWindow.document.querySelector("app-mini-mode")).toBeNull();
  });

  it("closes when the main window pagehides and reports requestWindow failures", async () => {
    await openMini();
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => !mini.open());
    expect(pipWindow.close).toHaveBeenCalledTimes(1);

    requestWindow.mockRejectedValueOnce(new Error("denied"));
    mini.requestOpen();
    await waitFor(() => !!mini.error());
    expect(mini.open()).toBe(false);
    expect(mini.error()).toContain("Couldn't open Mini mode");
  });

  it("registers best-effort Media Session handlers and clears them on close", async () => {
    const actions = new Map<string, unknown>();
    const mediaSession = {
      metadata: null as unknown,
      setActionHandler: vi.fn((action: string, handler: unknown) => {
        actions.set(action, handler);
      }),
    };
    const origDesc = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: mediaSession,
    });
    try {
      await openMini();
      expect(mediaSession.metadata).not.toBeNull();
      expect(actions.has("togglemicrophone")).toBe(true);
      expect(actions.has("hangup")).toBe(true);
      (actions.get("togglemicrophone") as () => void)();
      expect(handlers.mic).toBe(1);
      mini.requestClose();
      await waitFor(() => !mini.open());
      expect(actions.get("togglemicrophone")).toBeNull();
      expect(mediaSession.metadata).toBeNull();
    } finally {
      if (origDesc) Object.defineProperty(navigator, "mediaSession", origDesc);
      else Reflect.deleteProperty(navigator, "mediaSession");
    }
  });
});
