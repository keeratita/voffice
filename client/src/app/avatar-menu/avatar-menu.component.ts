import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  type ElementRef,
  effect,
  Injector,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { AVATAR_MENU_BRIDGE } from "../avatar-menu-bridge";

/**
 * Angular standalone avatar action menu: repositions/is clamped to
 * the viewport beside the clicked/focused avatar, focuses Poke on open and
 * dismisses on Escape or an outside pointerdown. Poke/Whisper route through
 * the HUD bridge so scene/WS actions stay single-owned.
 */
@Component({
  selector: "app-avatar-menu",
  templateUrl: "./avatar-menu.component.html",
  styleUrl: "./avatar-menu.component.css",
})
export class AvatarMenuComponent {
  readonly bridge = inject(AVATAR_MENU_BRIDGE);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  readonly visible = this.bridge.open;
  readonly target = this.bridge.target;
  readonly name = computed(() => this.target()?.name ?? "");
  readonly hue = computed(() => this.target()?.hue ?? "");
  readonly volumePercent = computed(() => Math.round(this.bridge.peerVolume() * 100));
  readonly endShareConfirm = signal(false);

  private readonly menu = viewChild<ElementRef<HTMLElement>>("menu");
  private readonly firstButton = viewChild<ElementRef<HTMLButtonElement>>("firstButton");
  private readonly confirmEndShareButton =
    viewChild<ElementRef<HTMLButtonElement>>("confirmEndShareButton");
  private wasOpen = false;

  private readonly onPointerDown = (event: Event): void => {
    if (!this.bridge.open()) return;
    const target = event.target;
    if (target instanceof Element && target.closest("#avMenu")) return;
    this.bridge.requestClose();
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") this.bridge.requestClose();
  };

  constructor() {
    if (typeof document !== "undefined") {
      document.addEventListener("pointerdown", this.onPointerDown, true);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onKeyDown);
    }
    this.destroyRef.onDestroy(() => {
      if (typeof document !== "undefined") {
        document.removeEventListener("pointerdown", this.onPointerDown, true);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", this.onKeyDown);
      }
    });

    effect(() => {
      if (!this.bridge.open() || !this.bridge.target()?.sharing) {
        this.endShareConfirm.set(false);
      }
    });

    effect(() => {
      const open = this.bridge.open();
      const target = this.bridge.target();
      if (open && !this.wasOpen) {
        afterNextRender(
          () => {
            if (!this.bridge.open()) return;
            const menu = this.menu()?.nativeElement;
            const anchor = target?.anchor;
            if (menu && anchor && typeof window !== "undefined") {
              const width = menu.offsetWidth || 180;
              const height = menu.offsetHeight || 96;
              const left = Math.max(
                10,
                Math.min(window.innerWidth - width - 10, anchor.x - width / 2)
              );
              const top = Math.max(
                10,
                Math.min(window.innerHeight - height - 10, anchor.y - height - 8)
              );
              menu.style.left = `${left}px`;
              menu.style.top = `${top}px`;
            }
            const first = this.firstButton()?.nativeElement;
            if (first && "focus" in first) {
              first.focus();
            } else if (menu) {
              menu.focus();
            }
          },
          { injector: this.injector }
        );
      }
      this.wasOpen = open;
    });
  }

  onPoke(): void {
    this.bridge.requestPoke();
  }

  onWhisper(): void {
    this.bridge.requestWhisper();
  }

  onVolumeInput(event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (Number.isFinite(value)) this.bridge.requestPeerVolume(value / 100);
  }

  onToggleMute(): void {
    this.bridge.requestPeerMute(!this.bridge.peerMuted());
  }

  onEndShare(): void {
    if (!this.bridge.target()?.canEndShare) return;
    this.endShareConfirm.set(true);
    afterNextRender(
      () => {
        if (this.bridge.open() && this.endShareConfirm()) {
          this.confirmEndShareButton()?.nativeElement.focus();
        }
      },
      { injector: this.injector }
    );
  }

  onConfirmEndShare(): void {
    if (!this.bridge.target()?.canEndShare) return;
    this.endShareConfirm.set(false);
    this.bridge.requestEndShare();
  }

  onCancelEndShare(): void {
    this.endShareConfirm.set(false);
    afterNextRender(
      () => {
        if (this.bridge.open()) this.menu()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }
}
