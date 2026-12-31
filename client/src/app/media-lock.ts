import { SHELL_MEDIA_LOCK } from "./shell-messages";

/**
 * Shared media-gating policy for the self-card, bottom dock and Mini mode.
 * The lock precedence (offline → stage listener → timeout → server mute →
 * scope lock) and tooltip copy live here so every surface agrees.
 */

export type MediaLockReason =
  "offline" | "stage_listener" | "timed_out" | "server_muted" | "not_in_scope" | null;

export interface MediaLockInput {
  /** Omit for surfaces that only render while the connection is live. */
  live?: boolean;
  stageListener?: boolean;
  timedOut?: boolean;
  muted?: boolean;
  canTalk?: boolean;
}

export function mediaLockReason(input: MediaLockInput): MediaLockReason {
  if (input.live === false) return "offline";
  if (input.stageListener) return "stage_listener";
  if (input.timedOut) return "timed_out";
  if (input.muted) return "server_muted";
  if (!input.canTalk) return "not_in_scope";
  return null;
}

/** Canonical lock tooltip; `mode` only changes share-specific wording. */
export function mediaLockTooltip(reason: MediaLockReason, mode: "mic" | "share" = "mic"): string {
  switch (reason) {
    case "offline":
      return SHELL_MEDIA_LOCK.offline;
    case "stage_listener":
      return mode === "share"
        ? SHELL_MEDIA_LOCK.stageListenerShare
        : SHELL_MEDIA_LOCK.stageListenerMic;
    case "timed_out":
      return SHELL_MEDIA_LOCK.timedOut;
    case "server_muted":
      return SHELL_MEDIA_LOCK.serverMuted;
    case "not_in_scope":
      return mode === "share" ? SHELL_MEDIA_LOCK.notInScopeShare : SHELL_MEDIA_LOCK.notInScopeMic;
    case null:
      return "";
  }
}
