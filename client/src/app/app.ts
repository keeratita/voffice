import { afterNextRender, Component, effect, inject, signal } from "@angular/core";
import { AccountComponent } from "./account/account.component";
import { BookingComponent } from "./booking/booking.component";
import { AudioComponent } from "./audio/audio.component";
import { AvatarMenuComponent } from "./avatar-menu/avatar-menu.component";
import { BootFallbackComponent } from "./boot-fallback/boot-fallback.component";
import { BOOT_FALLBACK_BRIDGE } from "./boot-fallback-bridge";
import { BootLoadingComponent } from "./boot-loading/boot-loading.component";
import { BOOT_LOADING_BRIDGE } from "./boot-loading-bridge";
import { VOFFICE_BOOT } from "./boot-token";
import { CabinetComponent } from "./cabinet/cabinet.component";
import { ChatComponent } from "./chat/chat.component";
import { ConversationDockComponent } from "./conversation-dock/conversation-dock.component";
import { CustomizerComponent } from "./customizer/customizer.component";
import { EditorLauncherComponent } from "./editor/editor-launcher.component";
import { PodDecorLauncherComponent } from "./pod-decor/pod-decor-launcher.component";
import { GroupStripComponent } from "./group-strip/group-strip.component";
import { LobbyComponent } from "./lobby/lobby.component";
import { MiniModeService } from "./mini-mode/mini-mode.service";
import { LOBBY_BRIDGE } from "./lobby-bridge";
import { OfficeOverlayComponent } from "./office-overlay/office-overlay.component";
import { OfficeStatusComponent } from "./office-status/office-status.component";
import { PresenterStageComponent } from "./presenter-stage/presenter-stage.component";
import { SelfCardComponent } from "./self-card/self-card.component";
import { SessionService } from "./services/session.service";
import { ToastsComponent } from "./toasts/toasts.component";
import { VirtualDpadComponent } from "./virtual-dpad/virtual-dpad.component";
import { resetTokenFromLocation, verificationTokenFromLocation } from "./reset-link";
import { SHELL_ERRORS } from "./shell-messages";
import { WorldHostComponent } from "./world-host/world-host.component";

const UNEXPECTED_BOOT_FAILURE_MESSAGE = SHELL_ERRORS.unexpectedBootFailure;
const SESSION_CHECK_FAILURE_MESSAGE = SHELL_ERRORS.sessionCheckFailure;

/**
 * Angular application shell. The lobby/auth screen, account modal, chat
 * ledger, filing cabinet, avatar menu, self-card, customizer, office status
 * chrome, conversation dock, group strip, booking, editor launcher, virtual
 * D-pad, world plaque/zoom overlay, toast queue, first-load page, boot
 * fallback, presenter stage, mini mode and `#world` host are standalone
 * zoneless Angular components; `VOFFICE_BOOT` bridges the imperative native
 * Canvas2D boot/runtime into this shell.
 */
@Component({
  selector: "app-root",
  imports: [
    LobbyComponent,
    AccountComponent,
    AudioComponent,
    BookingComponent,
    ChatComponent,
    CabinetComponent,
    AvatarMenuComponent,
    SelfCardComponent,
    CustomizerComponent,
    OfficeStatusComponent,
    GroupStripComponent,
    ConversationDockComponent,
    OfficeOverlayComponent,
    ToastsComponent,
    BootFallbackComponent,
    BootLoadingComponent,
    PresenterStageComponent,
    WorldHostComponent,
    EditorLauncherComponent,
    PodDecorLauncherComponent,
    VirtualDpadComponent,
  ],
  template: `
    <main class="office-main" [class.is-hidden]="lobbyVisible()">
      <app-world-host />
      <app-self-card />
      <app-office-status />
      <app-group-strip />
      <app-conversation-dock />
      <app-office-overlay />
      <app-chat />
      <app-toasts />
      <app-presenter-stage />
      <app-virtual-dpad />
    </main>
    <app-lobby />
    <app-account />
    <app-audio />
    <app-cabinet />
    <app-avatar-menu />
    <app-customizer />
    <app-booking />
    <app-boot-loading />
    <app-boot-fallback />
    <app-editor-launcher />
    <app-pod-decor-launcher />
  `,
  host: { style: "display: contents" },
})
export class App {
  readonly lobbyVisible = inject(LOBBY_BRIDGE).visible;
  constructor() {
    // Eager owner of the lazy Document PiP Mini mode lifecycle (no initial
    // component or CSS import; only the bridge and listeners register here).
    inject(MiniModeService);
    const boot = inject(VOFFICE_BOOT);
    const fallback = inject(BOOT_FALLBACK_BRIDGE);
    const loading = inject(BOOT_LOADING_BRIDGE);
    const session = inject(SessionService);
    const lobby = inject(LOBBY_BRIDGE);
    const booted = signal(false);
    let sessionFailureLogged = false;
    const showFailure = (detail: string, reason: string): void => {
      loading.stop();
      fallback.show(detail, reason, () => location.reload());
    };

    // First-load sequence: required assets (loading page) → check sign-in →
    // office for a valid session or the login dialog otherwise. The lobby is
    // hidden until the check settles so a returning member never sees a
    // flash of the login form while assets load. App owns loading.stop() and
    // the terminal surface (office, login lobby, or fallback) in every path.
    lobby.hide();

    afterNextRender(() => {
      void boot().then(
        (result) => {
          if (!result) {
            // Legacy void-returning providers signal failure by showing the
            // fallback as a side effect; preserve that contract if present.
            if (fallback.visible()) {
              loading.stop();
              return;
            }
          } else if (!result.ok) {
            showFailure(result.detail, result.stage);
            return;
          }
          loading.beginSession();
          if (
            lobby.resetRequested() ||
            resetTokenFromLocation() ||
            lobby.verifyRequested() ||
            verificationTokenFromLocation()
          ) {
            // A /reset?token=… or /verify-email?token=… link opens the lobby
            // flow even if this browser still has a session; don't auto-enter.
            loading.stop();
            lobby.show();
            booted.set(true);
            return;
          }
          session.restore();
          booted.set(true);
        },
        (err) => {
          // An unexpected assembly/runtime failure must not leave a dead lobby:
          // route it to the same recoverable fallback alertdialog.
          console.error("[boot] office start rejected", err);
          showFailure(UNEXPECTED_BOOT_FAILURE_MESSAGE, "unknown");
        }
      );
    });

    effect(() => {
      if (!booted()) return;
      if (fallback.visible()) {
        loading.stop();
        return;
      }
      if (!session.settled()) return;
      loading.stop();
      if (session.unavailable()) {
        if (!sessionFailureLogged) {
          sessionFailureLogged = true;
          console.warn("[boot] session check unavailable", session.failureSummary());
        }
        showFailure(SESSION_CHECK_FAILURE_MESSAGE, "session");
        return;
      }
      // Only read profile.value once `/me` resolved; on error resources
      // `.value` throws the stored HTTP error.
      const profile = session.isAuthenticated() ? session.profile.value() : null;
      if (profile) {
        try {
          lobby.restore({
            name: profile.name,
            hue: profile.hue,
            isAdmin: profile.isAdmin,
            username: profile.username,
            isGuest: profile.isGuest,
            ...(profile.email !== undefined ? { email: profile.email } : {}),
            ...(profile.emailVerified !== undefined
              ? { emailVerified: profile.emailVerified }
              : {}),
            ...(profile.pendingEmail !== undefined ? { pendingEmail: profile.pendingEmail } : {}),
          });
        } catch (err) {
          console.error("[boot] lobby restore failed", err);
          showFailure(UNEXPECTED_BOOT_FAILURE_MESSAGE, "unknown");
        }
        return;
      }
      lobby.show();
    });

    effect(() => {
      // HUD sign-out restores the lobby without a routed /signout state
      // bridge; clear the Angular restore read-model so a second account in
      // the same tab never inherits the previous profile.
      if (lobby.visible() && session.isAuthenticated()) session.clear();
    });
  }
}
