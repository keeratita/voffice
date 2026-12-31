// Centralized user-facing status, error, toast, label, and hint copy for the
// shared root core modules (`connection.ts`, `main.ts`, `app.ts`,
// `chat-images.ts`, `overview.ts`, `sharePrefs.ts`, `presence.ts`,
// `interaction.ts`, `dom.ts`). Pure and framework-free; zero imports so it
// stays cycle-free across the initial client bundle.

export const CONNECTION_STATUS_LABELS = {
  connecting: "Connecting…",
  live: "Live",
  reconnecting: (attempt: number): string => `Reconnecting (${Math.max(1, attempt)})…`,
  offline: "Offline",
  replaced: "Open elsewhere",
} as const;

export const CONNECTION_PAUSED_LABELS = {
  connecting: "Connecting — chat starts once you're live",
  reconnecting: (attempt: number): string => `Reconnecting (${Math.max(1, attempt)}) — chat paused`,
  offline: "Offline — chat paused until you reconnect",
  replaced: "Open in another tab or device — click Use here to reconnect",
} as const;

export const BOOT_STATUS = {
  worldPending: "Preparing nearby room details…",
  worldReady: "Room details ready",
  worldPartial: "Some room details couldn't load — reload to try again",
  mapUpdateFailed: "Couldn't load the updated map — reload to try again",
  worldMountMissing: "The #world mount element is missing.",
} as const;

export const APP_TOASTS = {
  shareEndedReconnect: "Screen share ended — reconnected",
  micEndedReconnect: "Microphone ended — reconnected",
  pokedYou: (name: string): string => `${name} poked you`,
  mediaNegotiationHiccup: "Media negotiation hiccup — try again",
} as const;

export const CHAT_IMAGE_ERRORS = {
  fileEmpty: "That file is empty — pick another image",
  unsupportedType: "Only PNG, JPEG, or WebP images can be shared",
  tooLargeToPrepare: "That image is too large to prepare — choose one under 16 MB",
  browserCannotRead: "This browser cannot read that image",
  unreadableImage: "That image couldn't be read — try another",
  browserCannotPrepare: "This browser cannot prepare that image",
  tooLargeAfterShrinking: "That image is still too large after shrinking — try a smaller one",
  uploadTimedOut: "Image upload timed out — try again",
  uploadNetworkFailed: "Image upload failed — check your connection",
  exceedsUploadLimit: "That image exceeds the 1 MB upload limit",
  rateLimited: "Slow down — try attaching again in a moment",
  cannotAttach: "That image couldn't be attached",
  uploadFailed: "Image upload failed — try again",
  invalidUploadResponse: "The upload response was invalid",
} as const;

export const OVERVIEW_LABELS = {
  screenShareActive: "Screen share active",
  selfAria: (name: string, sharing: boolean): string =>
    `${name} (you)${sharing ? ", sharing screen" : ""} — your Character`,
  peerAria: (name: string, sharing: boolean): string =>
    `${name}${sharing ? ", sharing screen" : ""} — open avatar menu`,
  sharingScreenTitle: (name: string): string => `${name} is sharing their screen`,
} as const;

export const SHARE_QUALITY_COPY = {
  data: {
    label: "Data saver",
    description: "640×360 · 12 fps · ~400 kbps — lightest on bandwidth",
  },
  balanced: {
    label: "Balanced",
    description: "1280×720 · 15 fps · ~1.2 Mbps — default sharp text at modest cost",
  },
  sharp: {
    label: "Sharp",
    description: "1920×1080 · 24 fps · ~3 Mbps — best for dense slides on fast links",
  },
} as const;

export const PRESENCE_LABELS = {
  online: "Online",
  away: "Away",
  busy: "Busy",
  dnd: "Do not disturb",
} as const;

export const ZONE_CUE_LABELS = {
  openFloor: "Open floor",
  entering: (label: string): string => `Entering ${label}`,
  backToOpenFloor: "Back to Open floor",
} as const;

export const DOM_ERRORS = {
  missingElement: (id: string): string => `#${id} missing`,
} as const;
