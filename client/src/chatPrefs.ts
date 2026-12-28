// Persisted local chat notification preferences: chat alert sound and
// browser-notification opt-in. Tolerant of missing/corrupt storage so a quota
// or privacy error degrades to defaults instead of breaking the ledger.

export const CHAT_PREFS_KEY = "voffice.chat-prefs.v1";

export interface ChatPrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ChatPrefsSnapshot {
  soundEnabled: boolean;
  notifyEnabled: boolean;
}

export function defaultChatPreferences(): ChatPrefsSnapshot {
  return { soundEnabled: true, notifyEnabled: false };
}

export function parseChatPreferences(raw: string | null | undefined): ChatPrefsSnapshot {
  const out = defaultChatPreferences();
  if (!raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.soundEnabled === "boolean") out.soundEnabled = obj.soundEnabled;
  if (typeof obj.notifyEnabled === "boolean") out.notifyEnabled = obj.notifyEnabled;
  return out;
}

export function serializeChatPreferences(prefs: ChatPrefsSnapshot): string {
  return JSON.stringify({
    version: 1,
    soundEnabled: !!prefs.soundEnabled,
    notifyEnabled: !!prefs.notifyEnabled,
  });
}

function defaultStorage(): ChatPrefStorage | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // storage access can throw in privacy contexts; preferences stay in-memory
  }
  return null;
}

export function loadChatPreferences(
  storage: ChatPrefStorage | null = defaultStorage()
): ChatPrefsSnapshot {
  if (!storage) return defaultChatPreferences();
  try {
    return parseChatPreferences(storage.getItem(CHAT_PREFS_KEY));
  } catch {
    return defaultChatPreferences();
  }
}

export function saveChatPreferences(
  prefs: ChatPrefsSnapshot,
  storage: ChatPrefStorage | null = defaultStorage()
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(CHAT_PREFS_KEY, serializeChatPreferences(prefs));
    return true;
  } catch {
    return false;
  }
}
