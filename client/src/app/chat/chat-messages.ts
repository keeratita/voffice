// Centralized user-facing error, label, placeholder, and ARIA copy for the
// chat ledger and bridge. Pure and framework-free; zero Angular imports.

export const CHAT_ERRORS = {
  uploadUnavailable: "Image upload is unavailable",
  uploadFailed: "Image upload failed — try again",
  notSent: "Not sent",
  timedOutChatLocked: "Timed out — chat is locked until your timeout ends",
} as const;

export const CHAT_LABELS = {
  region: "Region",
  regionWithRoom: (room: string): string => `Region · ${room}`,
  nearby: "Nearby",
  messages: "Messages",
  quickChatRoom: (room: string): string => `To ${room} · not saved`,
  quickChatNearby: "Send nearby · not saved",
  lockedSuffix: " · 🔒 Locked",
  reachRegion: (room: string, count: number, lockSuffix: string): string =>
    `To: ${room} (${count}) · clears when empty${lockSuffix}`,
  reachNearby: (count: number): string => `To: Nearby (${count}) · not saved`,
  reachNearbyEmpty: "Walk near someone or enter a room to chat",
  reachWhisper: (name: string): string => `To: ${name} · saved 30d`,
  reachGroup: "To: Group · saved 30d",
  reachMessages: "Messages · saved 30d",
  openChat: "Open chat",
  openChatUnread: (count: number): string => `Open chat — ${count} unread`,
  placeholderTimedOut: "Timed out — chat is locked",
  placeholderConnecting: "Connecting — chat starts shortly",
  placeholderOffline: "Offline — chat paused",
  placeholderReplaced: "Open elsewhere — chat paused",
  placeholderReconnecting: "Reconnecting — chat paused",
  placeholderGroup: (count: number): string => `Message group (${count})… Enter to send`,
  placeholderWhisper: (name: string): string => `Whisper to ${name}… Enter to send`,
  placeholderDefault: "Write a note… Enter to send",
  searching: "Searching…",
  noMatches: (query: string): string => `No matches for “${query}”`,
  newestMatches: (count: number): string => `Newest ${count} matches`,
  matchCount: (count: number): string => `${count} ${count === 1 ? "match" : "matches"}`,
  typingOne: (name: string): string => `${name} is typing…`,
  typingTwo: (a: string, b: string): string => `${a} and ${b} are typing…`,
  typingMany: (first: string, others: number): string =>
    `${first} and ${others} others are typing…`,
  empty: {
    officeWideWho: "Office-wide",
    officeWideText: "No notes yet. Start the conversation.",
    nearbyWho: "Nearby",
    nearbyText: "No one has spoken nearby yet. Say hello.",
    regionText: "This region is quiet. Start the conversation.",
    groupWho: "Group",
    groupText: "No whispers in this group yet.",
    privateWho: "Private",
    privateWithTarget: (target: string): string => `No whispers with ${target} yet.`,
    privateEmpty: "Click an avatar or pick a colleague above to start a private whisper.",
  },
  imagePlaceholder: "[Image]",
  imageNameFallback: "image",
  earlierMessage: "Earlier message",
  you: "You",
  youTo: (to: string): string => `You → ${to}`,
  edited: "edited",
  editedAt: (time: string): string => `Edited ${time}`,
  replySnippet: (who: string, text: string): string => `${who}: ${text}`,
  presenceOnline: "online",
  presenceOffline: "offline",
} as const;

export const CHAT_ARIA = {
  soundMute: "Mute chat notification sound",
  soundUnmute: "Unmute chat notification sound",
  notifyUnavailable: "Browser notifications unavailable",
  notifyDenied: "Browser notifications blocked in browser settings",
  notifyTurnOff: "Turn off browser notifications",
  notifyEnable: "Enable browser notifications",
  worldChatDisabled: "World chat disabled",
  nearbyUnread: (count: number): string => `Nearby — ${count} unread`,
  regionUnread: (region: string, count: number): string => `${region} — ${count} unread`,
  messagesUnread: (count: number): string => `Messages — ${count} unread`,
  mention: (name: string, username: string, presence: string): string =>
    `Mention ${name} (@${username}), ${presence}`,
  reactionPill: (emoji: string, count: number, mine: boolean): string =>
    `${emoji} reaction, ${count}${mine ? ", including you" : ""}`,
  reactionRemove: (emoji: string): string => `Remove your ${emoji} reaction`,
  reactionAdd: (emoji: string): string => `React with ${emoji}`,
  whisperToMember: (name: string, username: string, presence: string): string =>
    `Whisper to ${name} (@${username}), ${presence}`,
  groupMemberToggle: (selected: boolean, name: string, username: string): string =>
    `${selected ? "Remove" : "Add"} ${name} (@${username}) ${selected ? "from" : "to"} group whisper`,
} as const;
