// Single app-level fan-out for the office visibility gate and session teardown.
// Bridges stay module singletons bound to their InjectionTokens; the runtime
// calls these helpers instead of maintaining hand-copied reset lists.

import { accountBridge } from "./account-bridge";
import { audioBridge } from "./audio-bridge";
import { avatarMenuBridge } from "./avatar-menu-bridge";
import { bookingBridge } from "./booking-bridge";
import { cabinetBridge } from "./cabinet-bridge";
import { chatBridge } from "./chat-bridge";
import { customizerBridge } from "./customizer-bridge";
import { editorLauncherBridge } from "./editor-launcher-bridge";
import { miniModeBridge } from "./mini-mode/mini-mode-bridge";
import { overlayBridge } from "./overlay-bridge";
import { podDecorBridge } from "./pod-decor/pod-decor-bridge";
import { presenterBridge } from "./presenter-bridge";
import { selfCardBridge } from "./self-card-bridge";
import { statusBridge } from "./status-bridge";
import { toastBridge } from "./toast-bridge";
import { voiceBridge } from "./voice-bridge";

/** Flip every office-gated bridge at once (enter / leave office). */
export function setAppOfficeVisible(visible: boolean): void {
  chatBridge.setOfficeVisible(visible);
  selfCardBridge.setOfficeVisible(visible);
  voiceBridge.setOfficeVisible(visible);
  statusBridge.setOfficeVisible(visible);
  overlayBridge.setOfficeVisible(visible);
  toastBridge.setOfficeVisible(visible);
}

/** Clear all per-session bridge state on sign-out / before the next login. */
export function resetAppSession(): void {
  accountBridge.resetSession();
  chatBridge.resetSession();
  cabinetBridge.resetSession();
  bookingBridge.resetSession();
  avatarMenuBridge.resetSession();
  selfCardBridge.resetSession();
  customizerBridge.resetSession();
  audioBridge.resetSession();
  voiceBridge.resetSession();
  presenterBridge.resetSession();
  statusBridge.resetSession();
  overlayBridge.resetSession();
  podDecorBridge.resetSession();
  toastBridge.resetSession();
  miniModeBridge.resetSession();
  editorLauncherBridge.resetSession();
}
