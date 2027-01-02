// Centralized user-facing labels and ARIA copy for the bottom Conversation
// Dock. Pure and framework-free; zero Angular imports.

import type { MediaShortcutLabels } from "../media-shortcuts";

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

export function buildDockAria(shortcuts: MediaShortcutLabels) {
  return {
    micMute: `Mute microphone (${shortcuts.mic})`,
    micUnmute: `Muted — press to unmute microphone (${shortcuts.mic})`,
    shareStop: `Sharing — stop sharing your screen (${shortcuts.share})`,
    shareCancelRequest: (holder: string): string =>
      `Waiting for ${holder} — cancel screen-share request (${shortcuts.share})`,
    shareStartNow: `Start sharing now (${shortcuts.share})`,
    shareStartNowClock: (clock: string): string =>
      `Start sharing now (${clock}) (${shortcuts.share})`,
    shareTakeOver: (presenter: string): string =>
      `Take over — ask ${presenter} to hand over (${shortcuts.share})`,
    shareDefault: `Share your screen (${shortcuts.share})`,
    shareAudioNone: "No shared audio",
    shareAudioUnmute: "Unmute screen audio",
    shareAudioMute: "Mute screen audio",
    chatOpen: "Open chat while sharing",
    chatClose: "Close chat",
    chatUnread: (count: number): string => `Open chat — ${count} unread`,
    micOptions: "Microphone and audio options",
    shareQuality: "Screen share quality",
    status: (label: string): string => `Status: ${label} — set availability and note`,
    group: (count: number): string => `Voice group · ${count} — open the voice roster`,
    dockChatOpen: "Open chat",
    dockChatClose: "Close chat",
    dockChatUnread: (count: number): string => `Open chat — ${count} unread`,
  } as const;
}
