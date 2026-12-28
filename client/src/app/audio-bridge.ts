import { InjectionToken, signal } from "@angular/core";
import type { MediaControllerState } from "../media";

export interface AudioDeviceView {
  deviceId: string;
  label: string;
}

export interface AudioPrefsView {
  inputDeviceId?: string;
  outputVolume: number;
  pttEnabled: boolean;
  chimeEnabled: boolean;
  /** Input processing prefs (default on; optional for legacy snapshots). */
  noiseSuppression?: boolean;
  echoCancellation?: boolean;
}

export interface AudioBridgeSnapshot extends AudioPrefsView {
  micState: MediaControllerState;
}

export interface AudioPanelHandlers {
  /** Settings modal dismissed by close button/Escape/backdrop (HUD stops meter). */
  close(): void;
  selectDevice(deviceId: string | undefined): void;
  setOutputVolume(volume: number): void;
  setPushToTalk(enabled: boolean): void;
  setChimeEnabled(enabled: boolean): void;
  setNoiseSuppression(enabled: boolean): void;
  setEchoCancellation(enabled: boolean): void;
}

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0);

/**
 * Bridge between the Angular audio settings dialog and the runtime media
 * controller: the controller publishes preference/device/meter snapshots and routes
 * dialog changes to MediaController, which owns persistence and transport.
 */
export class AudioBridge {
  readonly open = signal(false);
  readonly devices = signal<AudioDeviceView[]>([]);
  readonly inputDeviceId = signal<string | undefined>(undefined);
  readonly outputVolume = signal(1);
  readonly pttEnabled = signal(false);
  readonly chimeEnabled = signal(true);
  readonly noiseSuppression = signal(true);
  readonly echoCancellation = signal(true);
  readonly micState = signal<MediaControllerState>("idle");
  readonly micLevel = signal(0);

  private handlers: Partial<AudioPanelHandlers> = {};

  register(handlers: Partial<AudioPanelHandlers>): void {
    this.handlers = handlers;
  }

  show(snapshot: AudioBridgeSnapshot): void {
    this.devices.set([]);
    this.setPreferences(snapshot);
    this.micState.set(snapshot.micState);
    this.micLevel.set(0);
    this.open.set(true);
  }

  /** Locally close the modal and notify the HUD to stop its meter. */
  close(): void {
    if (!this.open()) return;
    this.open.set(false);
    this.handlers.close?.();
  }

  /** Silent hide used by HUD sign-out / reset without callback recursion. */
  hide(): void {
    this.open.set(false);
  }

  setPreferences(prefs: AudioPrefsView): void {
    this.inputDeviceId.set(prefs.inputDeviceId);
    this.outputVolume.set(clamp01(prefs.outputVolume));
    this.pttEnabled.set(prefs.pttEnabled);
    this.chimeEnabled.set(prefs.chimeEnabled);
    this.noiseSuppression.set(prefs.noiseSuppression ?? true);
    this.echoCancellation.set(prefs.echoCancellation ?? true);
  }

  setDevices(devices: AudioDeviceView[]): void {
    this.devices.set(devices);
  }

  setMicState(state: MediaControllerState): void {
    this.micState.set(state);
  }

  setMicLevel(level: number): void {
    this.micLevel.set(clamp01(level));
  }

  requestSelectDevice(deviceId: string | undefined): void {
    this.handlers.selectDevice?.(deviceId);
  }

  requestOutputVolume(volume: number): void {
    this.handlers.setOutputVolume?.(clamp01(volume));
  }

  requestPushToTalk(enabled: boolean): void {
    this.handlers.setPushToTalk?.(enabled);
  }

  requestChimeEnabled(enabled: boolean): void {
    this.handlers.setChimeEnabled?.(enabled);
  }

  requestNoiseSuppression(enabled: boolean): void {
    this.handlers.setNoiseSuppression?.(enabled);
  }

  requestEchoCancellation(enabled: boolean): void {
    this.handlers.setEchoCancellation?.(enabled);
  }

  resetSession(): void {
    this.open.set(false);
    this.devices.set([]);
    this.inputDeviceId.set(undefined);
    this.outputVolume.set(1);
    this.pttEnabled.set(false);
    this.chimeEnabled.set(true);
    this.noiseSuppression.set(true);
    this.echoCancellation.set(true);
    this.micState.set("idle");
    this.micLevel.set(0);
  }
}

export const audioBridge = new AudioBridge();

export const AUDIO_BRIDGE = new InjectionToken<AudioBridge>("VOFFICE_AUDIO_BRIDGE", {
  providedIn: "root",
  factory: () => audioBridge,
});
