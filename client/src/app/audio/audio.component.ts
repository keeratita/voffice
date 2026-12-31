import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  effect,
  Injector,
  inject,
  viewChild,
} from "@angular/core";
import { PUSH_TO_TALK_KEY_LABEL } from "../../ptt";
import { AUDIO_BRIDGE } from "../audio-bridge";
import { blurFocusWithin, installModalKeyboardFallback, trapModalTabKey } from "../modal-focus";
import { AUDIO_MIC_STATE } from "./audio-messages";

const METER_BARS = 12;

/**
 * Angular standalone audio settings dialog: microphone device picker,
 * live mic level meter, mute-toggle/push-to-talk mode, output volume and
 * chime toggle. Values are signal-driven snapshots from AudioBridge; the HUD
 * routes requests to MediaController and persists preferences.
 */
@Component({
  selector: "app-audio",
  templateUrl: "./audio.component.html",
})
export class AudioComponent {
  readonly bridge = inject(AUDIO_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  readonly visible = this.bridge.open;
  readonly meterBars = Array.from({ length: METER_BARS }, (_, i) => i);
  readonly pttKeyLabel = PUSH_TO_TALK_KEY_LABEL;

  readonly levelPercent = computed(() => Math.round(this.bridge.micLevel() * 100));
  readonly litBars = computed(() => Math.round(this.bridge.micLevel() * METER_BARS));
  readonly volumePercent = computed(() => Math.round(this.bridge.outputVolume() * 100));
  readonly savedDeviceMissing = computed(() => {
    const id = this.bridge.inputDeviceId();
    return !!id && !this.bridge.devices().some((device) => device.deviceId === id);
  });
  readonly micStateLabel = computed(() => {
    switch (this.bridge.micState()) {
      case "active":
        return AUDIO_MIC_STATE.active;
      case "requesting":
        return AUDIO_MIC_STATE.requesting;
      case "muted":
        return AUDIO_MIC_STATE.muted;
      case "listen-only":
        return AUDIO_MIC_STATE.listenOnly;
      case "outside":
        return AUDIO_MIC_STATE.outside;
      case "error":
        return AUDIO_MIC_STATE.error;
      default:
        return AUDIO_MIC_STATE.idle;
    }
  });

  private readonly modal = viewChild<ElementRef<HTMLElement>>("modal");
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>("closeButton");
  private wasVisible = false;

  constructor() {
    this.destroyRef.onDestroy(
      installModalKeyboardFallback({
        isOpen: () => this.visible(),
        modal: () => this.modal()?.nativeElement ?? null,
        close: () => this.close(),
      })
    );
    effect(() => {
      const visible = this.bridge.open();
      if (visible && !this.wasVisible) {
        afterNextRender(
          () => {
            if (this.bridge.open()) this.closeButton()?.nativeElement.focus();
          },
          { injector: this.injector }
        );
      } else if (!visible && this.wasVisible) {
        blurFocusWithin("#audioModal");
      }
      this.wasVisible = visible;
    });
  }

  close(): void {
    blurFocusWithin("#audioModal");
    this.bridge.close();
    setTimeout(() => {
      if (!this.bridge.open()) document.getElementById("audioBtn")?.focus();
    }, 0);
  }

  onBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    trapModalTabKey(event, this.modal()?.nativeElement ?? null);
  }

  onDeviceChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.bridge.requestSelectDevice(value ? value : undefined);
  }

  onOutputVolume(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.bridge.requestOutputVolume(value / 100);
  }

  setPtt(enabled: boolean): void {
    this.bridge.requestPushToTalk(enabled);
  }

  onChimeChange(event: Event): void {
    this.bridge.requestChimeEnabled((event.target as HTMLInputElement).checked);
  }

  onNoiseChange(event: Event): void {
    this.bridge.requestNoiseSuppression((event.target as HTMLInputElement).checked);
  }

  onEchoChange(event: Event): void {
    this.bridge.requestEchoCancellation((event.target as HTMLInputElement).checked);
  }
}
