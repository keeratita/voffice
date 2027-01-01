// Centralized user-facing error, status, label, and ARIA copy for the
// initial-bundle Angular shell chrome, launchers, and shared bridges. Pure
// and framework-free; zero Angular imports so lazy feature chunks never leak
// into the initial bundle.

export const SHELL_ERRORS = {
  network: "Couldn't reach the office — check your connection and try again.",
  unexpectedBootFailure: "Something went wrong while opening the office. Reload to try again.",
  sessionCheckFailure: "We couldn't check your sign-in. Check your connection and try again.",
  bootAssetFailed: "A required asset failed to load.",
  openEditorFailed: "Couldn't open the Map Editor — reload and try again",
  openPodDecorFailed: "Couldn't open pod decor — reload and try again",
} as const;

export const SHELL_BOOT = {
  stages: {
    map: "Floor plan",
    fixtures: "Rooms & fixtures",
    "world-boot": "World tiles",
    "character-atlas": "Characters",
  },
  loadingAssets: "Loading the office…",
  loadingAssetsCount: (count: number, total: number): string =>
    `Loading the office… ${count} of ${total} ready`,
  checkingSession: "Checking your sign-in…",
  progressAssets: (count: number, total: number): string =>
    `${count} of ${total} required assets loaded`,
  progressSession: "Required assets loaded — checking your sign-in",
  progressReady: "Ready",
} as const;

export const SHELL_MEDIA_LOCK = {
  offline: "Reconnecting — controls resume when you're live",
  stageListenerShare: "Listen-only stage — screen share is off for listeners",
  stageListenerMic: "Listen-only stage — raise your hand to speak",
  timedOut: "Timed out — chat and media are locked until the timeout ends",
  serverMuted: "Server-muted — a moderator locked your mic and screen share",
  notInScopeShare: "Screen share locked — step into a region or near someone",
  notInScopeMic: "Microphone locked — step into a region or near someone to talk",
} as const;

export const SHELL_LABELS = {
  status: {
    openFloor: "Open floor",
    claimPod: "Claim pod",
    lockPod: "Lock pod",
    knock: "Knock",
    knockWaiting: (ownerName: string): string => `Waiting for ${ownerName}…`,
    knockOn: (podName: string): string => `Knock on ${podName}`,
    knockHeadCount: (waiting: number): string => `${waiting} waiting`,
    podDrawer: (count: number): string => `Pod · ${count}`,
    muted: "Muted",
    timedOut: "Timed out",
  },
  voice: {
    outsideArea: "Outside voice area",
  },
  presenter: {
    defaultLabel: "Someone is sharing their screen",
    someoneFallback: "Someone",
    areaFallback: "this area",
    visibleTo: (count: number, scope: string): string => `Visible to ${count} in ${scope}`,
    watching: (count: number, scope: string): string => `${count} watching · ${scope}`,
    /** Viewer stage count includes the viewer themselves. */
    viewerWatching: (count: number, scope: string): string =>
      count <= 1
        ? `You are watching · ${scope}`
        : `You + ${count - 1} ${count === 2 ? "other" : "others"} watching · ${scope}`,
    exitFullscreen: "Exit full screen",
    enterFullscreen: "Enter full screen",
    zoomFit: "Fit",
    chatOpen: "Open chat",
    chatClose: "Close chat",
    chatUnread: (count: number): string => `Open chat — ${count} unread`,
    theaterHint: "Esc for map · Ctrl/⌘+wheel zooms · Chat opens over the share",
    theaterHintPortrait: "Rotate for a larger view · Tap for controls",
  },
  groupStrip: {
    presenting: "presenting",
    speaking: "speaking",
    micOn: "mic on",
    muted: "muted",
    mutedForYou: "muted for you",
    statusLabel: (name: string, isMe: boolean, parts: readonly string[]): string =>
      `${name}${isMe ? " (you)" : ""}, ${parts.join(", ")}`,
    stageSummary: (speakers: number, listening: number): string =>
      `${speakers} on stage, ${listening} listening`,
    stepDown: "Step down",
    lowerHand: "Lower hand",
    raiseHand: "Raise hand",
  },
  people: {
    inOffice: "In the office",
    outOfOffice: "Out of office",
  },
} as const;

export const SHELL_ARIA = {
  knockOnPod: (podName: string, ownerName: string): string =>
    `Knock on ${podName} — owned by ${ownerName}`,
  knockFallback: "Knock on a nearby locked pod",
  keeperUnlockPod: (podName: string, ownerName: string): string =>
    `Unlock ${podName} as keeper (currently locked by ${ownerName})`,
  keeperUnlockFallback: "Keeper unlock",
  whisperOutOfOfficeSuffix: ", out of office",
  whisperTo: (name: string, handle: string, out: string): string =>
    `Whisper to ${name}${handle}${out}`,
} as const;
