// Centralized user-facing error, status, label, and log copy for Mini mode.
// Pure and framework-free so the lazy PiP chunk keeps all strings in one place.

import type { MediaShortcutLabels } from "../media-shortcuts";

export const MINI_MODE_ERRORS = {
  openRequestFailed: "Couldn't open Mini mode — check browser permissions and try again.",
  openToastFailed: "Couldn't open Mini mode — try again",
  loadToastFailed: "Couldn't load Mini mode — try again",
} as const;

export const MINI_MODE_STATUS = {
  closedReplaced: "Mini mode closed — open elsewhere",
  closedOffline: "Mini mode closed — connection lost",
  closedForPresenter: "Mini mode closed for Presenter PiP",
  presenterClosedOpening: "Presenter PiP closed — Mini mode is opening",
  offlinePaused: "Offline — voice controls paused",
  replacedPaused: "Open elsewhere — voice controls paused",
  micOn: "Microphone on",
  micMuted: "Microphone muted",
  newMention: "New mention",
  occupancy: (count: number, cap: number | null): string =>
    cap === null || cap === 0 ? `${count} here` : `${count}/${cap} here`,
  outsideVoice: "Outside voice area",
  outsideVoiceHint: "Move near someone in the office to start talking.",
  listenOnlyStage: (space: string | null | undefined): string =>
    `Listen-only stage${space ? ` · ${space}` : ""}`,
  inVoiceSpace: (space: string): string => `In voice · ${space}`,
  inVoice: "In voice",
  sharingDetail: (detail: string): string => `Sharing · ${detail}`,
  sharingWatching: (count: number): string => `Sharing · ${count} watching`,
  sharingPrivacy: "Names and chat are hidden while you share",
  poked: (name: string): string => `Poked ${name}`,
} as const;

export function miniModeHints(shortcuts: MediaShortcutLabels) {
  return {
    muteMic: `Mute microphone — ${shortcuts.mic}`,
    toggleMic: `Unmute microphone — ${shortcuts.mic}`,
    shareStart: `Share your screen — ${shortcuts.share}`,
    sharePending: `Cancel screen-share request — ${shortcuts.share}`,
    shareReady: `Your turn — start sharing — ${shortcuts.share}`,
    shareTakeOver: (holder: string): string => `Ask ${holder} to take over — ${shortcuts.share}`,
    shareStop: `Stop sharing your screen — ${shortcuts.share}`,
    shareConfirm: "Mini mode is open and may be visible on your shared screen.",
    confirmStart: "Start sharing — then choose a screen or window",
    confirmCancel: "Cancel — stay in Mini mode without sharing",
    raiseHand: "Raise your hand to speak on stage",
    cancelHand: "Cancel your request to speak",
    yieldStage: "Yield the stage and leave the speaker list",
    availability: (label: string): string => `Availability: ${label} — change availability status`,
    availabilityPaused: "Reconnecting — availability controls resume when live",
    chatEmpty: "Chat is all caught up — Mini mode shows counts only",
    chatSummary: (total: number, detail: string): string =>
      detail
        ? `Chat: ${total} unread (${detail}). Counts only; open Chat in vOffice to read.`
        : `Chat: ${total} unread. Counts only; open Chat in vOffice to read.`,
  } as const;
}

export const MINI_MODE_LABELS = {
  documentTitle: "vOffice mini mode",
  mediaTitle: "vOffice",
  mediaArtist: "Mini mode",
  openFloor: "Open floor",
  voiceChip: {
    live: "In voice",
    stage: "Stage",
    onStage: "On stage",
    muted: "Outside voice",
  },
  mic: {
    offline: "Offline",
    locked: "Locked",
    timedOut: "Timed out",
    serverMuted: "Server-muted",
    mute: "Mute",
    unmute: "Unmute",
  },
  share: {
    start: "Share your screen",
    pending: "Cancel screen-share request",
    takeOver: (holder: string): string => `Ask ${holder} to take over`,
    confirmStartTitle: "Share your screen?",
    confirmTakeOverTitle: (holder: string): string => `${holder} is sharing their screen`,
    confirmStart: "Start sharing",
    confirmTakeOver: "Ask to take over",
    cancel: "Cancel",
  },
  memberActions: (name: string): string => `Actions for ${name}`,
  pokeMember: (name: string): string => `Poke ${name}`,
  whisperMember: (name: string): string =>
    `Whisper to ${name} — opens a private chat in the main vOffice window`,
  muteForMe: (name: string, muted: boolean): string =>
    `${muted ? "Unmute" : "Mute"} ${name} for you`,
  closeMemberActions: (name: string): string => `Close actions for ${name}`,
} as const;

export const MINI_MODE_LOGS = {
  windowRequestRejected: "[mini-mode] window request rejected",
  lazyLoadFailed: "[mini-mode] lazy load failed",
} as const;
