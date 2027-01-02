// Centralized user-facing labels, tooltips, and ARIA copy for the self-card
// and its bridge. Pure and framework-free; zero Angular imports.

import type { MediaShortcutLabels } from "../media-shortcuts";

export const SELF_CARD_LABELS = {
  role: {
    keeper: "you · the keeper",
    moderator: "you · moderator",
    guest: "you · guest",
    you: "you",
  },
  voice: {
    stageCount: (speakers: number, listening: number): string =>
      `${speakers} on stage · ${listening} listening`,
    inVoiceCount: (count: number): string => `${count} in voice`,
    inactive: "inactive",
    headingDefault: "Voice",
    stageHeading: (space: string): string => `Listen-only stage${space ? ` · ${space}` : ""}`,
    inVoiceHeading: (space: string): string => (space ? `In voice · ${space}` : "In voice"),
  },
  moderation: {
    timedOutAndMuted: "Timed out · server-muted — chat, mic and screen share are locked",
    timedOut: "Timed out — chat, mic and screen share are locked until it ends",
    serverMuted: "Server-muted — a moderator locked your mic and screen share",
  },
  presenterFallback: "the presenter",
  areaFallback: "this area",
  podFallback: "your pod",
  primaryShareTakeOver: "Ask to take over",
  primaryShareStart: "Start sharing",
  preShareAudience: (count: number, scope: string): string =>
    `Will be visible to ${count} in ${scope}`,
  shareAudience: (count: number, scope: string): string => `Visible to ${count} in ${scope}`,
  watching: (count: number): string => `${count} watching`,
  requestBadge: (count: number): string => `${count} request${count === 1 ? "" : "s"}`,
  previewEnlarge: (enlarged: boolean): string => (enlarged ? "Restore preview" : "Enlarge preview"),
  previewChat: "Chat",
  namesOnTitle: "Object names: on",
  namesOffTitle: "Object names: off",
} as const;

export const SELF_CARD_ARIA = {
  voiceStageToggle: (label: string): string => `${label} — open speaker queue and roster`,
  voiceActiveToggle: (label: string): string => `${label} — open voice roster`,
  voiceIdleToggle: (label: string): string =>
    `${label} — walk into a region or near someone to use voice`,
  micStageListener: "Microphone locked on listen-only stage",
  micTimedOut: "Microphone locked — timed out",
  micServerMuted: "Microphone locked — server-muted",
  micNotInScope: "Microphone locked — step into a region or near someone",
  micMute: "Mute microphone",
  micUnmute: "Unmute microphone",
  shareStageListener: "Screen share locked on listen-only stage",
  shareTimedOut: "Screen share locked — timed out",
  shareServerMuted: "Screen share locked — server-muted",
  shareNotInScope: "Screen share locked — step into a region or near someone",
  shareStop: "Stop sharing your screen",
  shareWaitingCancel: (holder: string): string => `Waiting for ${holder} — cancel request`,
  shareTurnClock: (clock: string): string => `Your turn — click to start sharing (${clock})`,
  shareTurn: "Your turn — click to start sharing",
  shareAskTakeOver: (holder: string): string => `Ask ${holder} to take over`,
  shareDefault: "Share your screen",
  shareAudioNone: "No shared audio",
  shareAudioUnmute: "Unmute screen audio",
  shareAudioMute: "Mute screen audio",
  homeRun: (label: string): string => `Run home to ${label}`,
  homeUnclaimed: "Run home — no pod claimed",
  namesHide: "Hide object names",
  namesShow: "Show object names",
  previewEnlarge: "Enlarge screen preview",
  previewRestore: "Restore preview panel",
  previewChatOpen: "Open chat while sharing",
  previewChatClose: "Close chat",
  previewChatUnread: (count: number): string => `Open chat — ${count} unread`,
} as const;

export function selfCardTooltips(shortcuts: MediaShortcutLabels) {
  return {
    micMute: `Mute microphone — ${shortcuts.mic}`,
    micUnmute: `Unmute microphone — ${shortcuts.mic}`,
    shareStop: `Stop sharing your screen — ${shortcuts.share}`,
    shareWaitingCancel: (holder: string): string =>
      `Waiting for ${holder} — cancel request — ${shortcuts.share}`,
    shareTurn: `Your turn — start sharing before the grant expires — ${shortcuts.share}`,
    shareAskTakeOver: (holder: string): string => `Ask ${holder} to take over — ${shortcuts.share}`,
    shareDefault: `Share your screen — ${shortcuts.share}`,
    homeRun: (label: string): string => `Run home to ${label}`,
    homeUnclaimed: "Run home to your pod — claim a pod first",
  } as const;
}
