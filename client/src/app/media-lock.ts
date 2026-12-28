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
      return "Reconnecting — controls resume when you're live";
    case "stage_listener":
      return mode === "share"
        ? "Listen-only stage — screen share is off for listeners"
        : "Listen-only stage — raise your hand to speak";
    case "timed_out":
      return "Timed out — chat and media are locked until the timeout ends";
    case "server_muted":
      return "Server-muted — a moderator locked your mic and screen share";
    case "not_in_scope":
      return mode === "share"
        ? "Screen share locked — step into a region or near someone"
        : "Microphone locked — step into a region or near someone to talk";
    case null:
      return "";
  }
}
