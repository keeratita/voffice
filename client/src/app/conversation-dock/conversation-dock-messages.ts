// Centralized user-facing labels and ARIA copy for the bottom Conversation
// Dock. Pure and framework-free; zero Angular imports.

export const DOCK_LABELS = {
  micLocked: "Locked",
  micMute: "Mute",
  micMuted: "Muted",
  presenterFallback: "the presenter",
  shareSharing: "Sharing",
  shareStart: "Start",
  shareWaiting: "Waiting…",
  shareTakeOver: "Take over",
  shareDefault: "Share",
  shareAudioNone: "No audio",
  shareAudioMuted: "Muted",
  shareAudioOn: "Audio",
  areaFallback: "this area",
  visibleTo: (count: number, scope: string): string => `Visible to ${count} in ${scope}`,
} as const;

export const DOCK_ARIA = {
  micMute: "Mute microphone (M)",
  micUnmute: "Muted — press to unmute microphone (M)",
  shareStop: "Sharing — stop sharing your screen",
  shareCancelRequest: (holder: string): string =>
    `Waiting for ${holder} — cancel screen-share request`,
  shareStartNow: "Start sharing now",
  shareStartNowClock: (clock: string): string => `Start sharing now (${clock})`,
  shareTakeOver: (presenter: string): string => `Take over — ask ${presenter} to hand over`,
  shareDefault: "Share your screen",
  shareAudioNone: "No shared audio",
  shareAudioUnmute: "Unmute screen audio",
  shareAudioMute: "Mute screen audio",
  chatOpen: "Open chat while sharing",
  chatClose: "Close chat",
  chatUnread: (count: number): string => `Open chat — ${count} unread`,
} as const;
