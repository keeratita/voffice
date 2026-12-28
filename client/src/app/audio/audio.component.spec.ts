import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUDIO_BRIDGE, AudioBridge, type AudioBridgeSnapshot } from "../audio-bridge";
import { AudioComponent } from "./audio.component";

const ZERO = "".length;
const ONE = "x".length;
const TWELVE = "xxxxxxxxxxxx".length;
const TEN = "xxxxxxxxxx".length;

describe("AudioComponent (Angular V1 audio settings dialog)", () => {
  let fixture: ComponentFixture<AudioComponent>;
  let bridge: AudioBridge;
  let closes: number;
  let deviceIds: Array<string | undefined>;
  let volumes: number[];
  let pttChanges: boolean[];
  let chimes: boolean[];
  let noiseChanges: boolean[];
  let echoChanges: boolean[];
  let prefs: AudioBridgeSnapshot;

  beforeEach(async () => {
    bridge = new AudioBridge();
    closes = ZERO;
    deviceIds = [];
    volumes = [];
    pttChanges = [];
    chimes = [];
    noiseChanges = [];
    echoChanges = [];
    prefs = {
      inputDeviceId: undefined,
      outputVolume: 1,
      pttEnabled: false,
      chimeEnabled: true,
      noiseSuppression: true,
      echoCancellation: true,
      micState: "muted",
    };
    const sync = () => bridge.setPreferences(prefs);
    bridge.register({
      close: () => {
        closes++;
      },
      selectDevice: (deviceId) => {
        deviceIds.push(deviceId);
        prefs = { ...prefs, inputDeviceId: deviceId };
        sync();
      },
      setOutputVolume: (volume) => {
        volumes.push(volume);
        prefs = { ...prefs, outputVolume: volume };
        sync();
      },
      setPushToTalk: (enabled) => {
        pttChanges.push(enabled);
        prefs = { ...prefs, pttEnabled: enabled };
        sync();
      },
      setChimeEnabled: (enabled) => {
        chimes.push(enabled);
        prefs = { ...prefs, chimeEnabled: enabled };
        sync();
      },
      setNoiseSuppression: (enabled) => {
        noiseChanges.push(enabled);
        prefs = { ...prefs, noiseSuppression: enabled };
        sync();
      },
      setEchoCancellation: (enabled) => {
        echoChanges.push(enabled);
        prefs = { ...prefs, echoCancellation: enabled };
        sync();
      },
    });
    await TestBed.configureTestingModule({
      imports: [AudioComponent],
      providers: [{ provide: AUDIO_BRIDGE, useValue: bridge }],
    }).compileComponents();
    fixture = TestBed.createComponent(AudioComponent);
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

  async function open(overrides: Partial<AudioBridgeSnapshot> = {}): Promise<void> {
    bridge.show({
      inputDeviceId: undefined,
      outputVolume: 0.7,
      pttEnabled: false,
      chimeEnabled: true,
      micState: "muted",
      ...overrides,
    });
    bridge.setDevices([
      { deviceId: "mic1", label: "Desk Mic" },
      { deviceId: "mic2", label: "" },
    ]);
    await settle();
  }

  it("renders the full audio dialog contract hidden until opened and closes cleanly", async () => {
    const modal = root().querySelector("#audioModal") as HTMLElement;
    expect(modal.classList.contains("is-hidden")).toBe(true);
    expect(modal.getAttribute("role")).toBe("dialog");
    expect(modal.getAttribute("aria-modal")).toBe("true");
    expect(modal.getAttribute("aria-label")).toBe("Audio settings");
    expect(modal.getAttribute("aria-labelledby")).toBe("audioTitle");

    await open();
    expect(modal.classList.contains("is-hidden")).toBe(false);
    for (const id of [
      "closeAudio",
      "audioTitle",
      "audioDevice",
      "micStateLabel",
      "micMeter",
      "micLevelText",
      "micModeToggle",
      "micModePtt",
      "pttHint",
      "pttKey",
      "audioOutput",
      "audioOutputValue",
      "audioChime",
      "audioChimeState",
      "audioDone",
    ]) {
      expect(root().querySelector(`#${id}`), id).toBeTruthy();
    }
    expect(document.activeElement).toBe(root().querySelector("#closeAudio"));
    const select = root().querySelector("#audioDevice") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent?.trim())).toEqual([
      "System default",
      "Desk Mic",
      "Microphone 2",
    ]);
    expect(select.value).toBe("");
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Microphone muted");
    expect(root().querySelector("#micStateLabel")?.getAttribute("data-state")).toBe("muted");
    const meter = root().querySelector("#micMeter") as HTMLElement;
    expect(meter.getAttribute("role")).toBe("meter");
    expect(meter.getAttribute("aria-valuemin")).toBe("0");
    expect(meter.getAttribute("aria-valuemax")).toBe("100");
    expect(meter.getAttribute("aria-valuenow")).toBe("0");
    expect(root().querySelectorAll("#micMeter .mic-bar").length).toBe(TWELVE);
    expect(root().querySelectorAll("#micMeter .mic-bar.on").length).toBe(ZERO);
    expect(root().querySelector("#micLevelText")?.textContent).toBe("0%");
    expect(root().querySelector("#micModeToggle")?.getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#micModePtt")?.getAttribute("aria-pressed")).toBe("false");
    expect(root().querySelector("#pttHint")?.textContent).toContain("Space");
    expect(root().querySelector("#pttHint")?.classList.contains("active")).toBe(false);
    expect(root().querySelector("#audioOutputValue")?.textContent).toBe("70%");
    expect((root().querySelector("#audioOutput") as HTMLInputElement).value).toBe("70");
    expect((root().querySelector("#audioChime") as HTMLInputElement).checked).toBe(true);
    expect(root().querySelector("#audioChimeState")?.textContent).toBe("On");

    (root().querySelector("#closeAudio") as HTMLButtonElement).click();
    await settle();
    expect(bridge.open()).toBe(false);
    expect(closes).toBe(ONE);
    expect(modal.classList.contains("is-hidden")).toBe(true);

    await open();
    (root().querySelector("#audioDone") as HTMLButtonElement).click();
    await settle();
    expect(closes).toBe(2);
  });

  it("wires device picker, unavailable saved device fallback and live meter states", async () => {
    await open({ inputDeviceId: "gone", micState: "requesting" });
    const select = root().querySelector("#audioDevice") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent?.trim())).toContain("gone (unavailable)");
    expect(select.value).toBe("gone");
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Requesting microphone…");

    select.value = "mic1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(deviceIds).toEqual(["mic1"]);
    expect(bridge.inputDeviceId()).toBe("mic1");
    expect(select.value).toBe("mic1");

    select.value = "";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(deviceIds).toEqual(["mic1", undefined]);
    expect(bridge.inputDeviceId()).toBeUndefined();
    expect(select.value).toBe("");

    bridge.setMicState("active");
    bridge.setMicLevel(0.8);
    await settle();
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Microphone live");
    expect(root().querySelector("#micStateLabel")?.getAttribute("data-state")).toBe("active");
    expect(root().querySelector("#micMeter")?.getAttribute("aria-valuenow")).toBe("80");
    expect(root().querySelector("#micMeter")?.getAttribute("aria-valuetext")).toBe(
      "Microphone live"
    );
    expect(root().querySelectorAll("#micMeter .mic-bar.on").length).toBe(TEN);
    expect(root().querySelector("#micLevelText")?.textContent).toBe("80%");

    bridge.setMicLevel(2);
    await settle();
    expect(root().querySelector("#micMeter")?.getAttribute("aria-valuenow")).toBe("100");
    expect(root().querySelectorAll("#micMeter .mic-bar.on").length).toBe(TWELVE);

    bridge.setMicState("outside");
    await settle();
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Outside voice area");
    bridge.setMicState("listen-only");
    await settle();
    expect(root().querySelector("#micStateLabel")?.textContent).toContain("Listen-only");
    bridge.setMicState("error");
    await settle();
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Microphone unavailable");
    bridge.setMicState("idle");
    await settle();
    expect(root().querySelector("#micStateLabel")?.textContent).toBe("Microphone idle");
  });

  it("routes PTT mode, output volume and chime controls with pressed/checked state", async () => {
    await open();
    (root().querySelector("#micModePtt") as HTMLButtonElement).click();
    await settle();
    expect(pttChanges).toEqual([true]);
    expect(bridge.pttEnabled()).toBe(true);
    expect(root().querySelector("#micModePtt")?.getAttribute("aria-pressed")).toBe("true");
    expect(root().querySelector("#micModePtt")?.classList.contains("active")).toBe(true);
    expect(root().querySelector("#micModeToggle")?.getAttribute("aria-pressed")).toBe("false");
    expect(root().querySelector("#pttHint")?.classList.contains("active")).toBe(true);

    (root().querySelector("#micModeToggle") as HTMLButtonElement).click();
    await settle();
    expect(pttChanges).toEqual([true, false]);
    expect(root().querySelector("#micModePtt")?.getAttribute("aria-pressed")).toBe("false");

    const output = root().querySelector("#audioOutput") as HTMLInputElement;
    output.value = "40";
    output.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(volumes).toEqual([0.4]);
    expect(bridge.outputVolume()).toBe(0.4);
    expect(root().querySelector("#audioOutputValue")?.textContent).toBe("40%");

    const chime = root().querySelector("#audioChime") as HTMLInputElement;
    chime.checked = false;
    chime.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(chimes).toEqual([false]);
    expect(bridge.chimeEnabled()).toBe(false);
    expect(root().querySelector("#audioChimeState")?.textContent).toBe("Off");
    chime.checked = true;
    chime.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(chimes).toEqual([false, true]);
    expect(root().querySelector("#audioChimeState")?.textContent).toBe("On");
  });

  it("toggles noise suppression and echo cancellation with persisted checked state", async () => {
    await open({ noiseSuppression: true, echoCancellation: true });
    const noise = root().querySelector("#audioNoiseSuppression") as HTMLInputElement;
    const echo = root().querySelector("#audioEchoCancellation") as HTMLInputElement;
    expect(noise).toBeTruthy();
    expect(echo).toBeTruthy();
    expect(noise.checked).toBe(true);
    expect(root().querySelector("#audioNoiseState")?.textContent).toBe("On");
    expect(echo.checked).toBe(true);
    expect(root().querySelector("#audioEchoState")?.textContent).toBe("On");

    noise.checked = false;
    noise.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(noiseChanges).toEqual([false]);
    expect(bridge.noiseSuppression()).toBe(false);
    expect(root().querySelector("#audioNoiseState")?.textContent).toBe("Off");
    expect(bridge.echoCancellation()).toBe(true);

    echo.checked = false;
    echo.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(echoChanges).toEqual([false]);
    expect(bridge.echoCancellation()).toBe(false);
    expect(root().querySelector("#audioEchoState")?.textContent).toBe("Off");

    // Reopening with stored prefs hydrates unchecked toggles.
    bridge.hide();
    await open({ noiseSuppression: false, echoCancellation: true });
    expect((root().querySelector("#audioNoiseSuppression") as HTMLInputElement).checked).toBe(
      false
    );
    expect(root().querySelector("#audioNoiseState")?.textContent).toBe("Off");
    expect((root().querySelector("#audioEchoCancellation") as HTMLInputElement).checked).toBe(true);
    expect(root().querySelector("#audioEchoState")?.textContent).toBe("On");
  });

  it("closes on Escape/backdrop and wraps Tab focus inside the dialog", async () => {
    await open();
    const modal = root().querySelector("#audioModal") as HTMLElement;
    const done = root().querySelector("#audioDone") as HTMLButtonElement;
    done.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    modal.dispatchEvent(tab);
    await settle();
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(root().querySelector("#closeAudio"));

    modal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(closes).toBe(ONE);
    expect(bridge.open()).toBe(false);

    await open();
    modal.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();
    expect(closes).toBe(2);
    expect(bridge.open()).toBe(false);
  });
});
