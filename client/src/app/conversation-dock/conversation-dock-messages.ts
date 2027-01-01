// Centralized user-facing labels and ARIA copy for the bottom Conversation
// Dock. Pure and framework-free; zero Angular imports.

import { mediaShortcutLabels } from "../media-shortcuts";

const SHORTCUTS = mediaShortcutLabels();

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
  micMute: `Mute microphone (${SHORTCUTS.mic})`,
  micUnmute: `Muted — press to unmute microphone (${SHORTCUTS.mic})`,
  shareStop: `Sharing — stop sharing your screen (${SHORTCUTS.share})`,
  shareCancelRequest: (holder: string): string =>
    `Waiting for ${holder} — cancel screen-share request (${SHORTCUTS.share})`,
  shareStartNow: `Start sharing now (${SHORTCUTS.share})`,
  shareStartNowClock: (clock: string): string =>
    `Start sharing now (${clock}) (${SHORTCUTS.share})`,
  shareTakeOver: (presenter: string): string =>
    `Take over — ask ${presenter} to hand over (${SHORTCUTS.share})`,
  shareDefault: `Share your screen (${SHORTCUTS.share})`,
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
