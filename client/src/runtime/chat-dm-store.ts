// Pure DM thread state and inbox projection helpers shared by ChatChannel and
// OfficeUiController.

import type { ChatDirectoryUser, DmThreadView } from "../app/chat-bridge";
import type { ChatNote, ClientState, DmThreadState } from "../state";
import { THREAD_NOTE_CAP } from "./chat-wire";

export interface ResolvedPersonLabel {
  username: string;
  name: string;
  hue: string;
  online: boolean;
}

/** Resolve a durable handle against the authenticated directory and live roster. */
export function resolvePersonLabel(
  handle: string,
  directory: readonly ChatDirectoryUser[],
  participants: Iterable<{ username?: string; name: string; hue: string }>,
  fallbackHue: string
): ResolvedPersonLabel {
  const dir = directory.find((u) => u.username === handle);
  let live: { username?: string; name: string; hue: string } | undefined;
  for (const p of participants) {
    if (p.username === handle) {
      live = p;
      break;
    }
  }
  return {
    username: handle,
    name: dir?.name ?? live?.name ?? `@${handle}`,
    hue: dir?.hue ?? live?.hue ?? fallbackHue,
    online: !!live || !!dir?.online,
  };
}

export function ensureDmThread(
  st: Pick<ClientState, "dmThreads">,
  threadKey: string,
  members: readonly string[] = []
): DmThreadState {
  let thread = st.dmThreads.get(threadKey);
  if (!thread) {
    thread = {
      threadKey,
      isGroup: threadKey.startsWith("group:"),
      members: [...members],
      lastText: "",
      lastWho: "",
      lastUsername: "",
      lastHue: "",
      lastTs: 0,
      lastHasAttachment: false,
      unread: 0,
      notes: [],
      historyLoaded: false,
      hasMore: false,
      nextBeforeTs: 0,
      nextBeforeSeq: 0,
    };
    st.dmThreads.set(threadKey, thread);
  } else if (members.length > 0 && thread.members.length === 0) {
    thread.members = [...members];
  }
  return thread;
}

export function updateDmThreadTail(
  thread: DmThreadState,
  last: {
    text: string;
    who: string;
    username?: string;
    hue: string;
    ts: number;
    hasAttachment: boolean;
  },
  options: { onlyIfNewer?: boolean; keepUsername?: boolean } = {}
): void {
  if (options.onlyIfNewer && last.ts < thread.lastTs) return;
  thread.lastText = last.text;
  thread.lastWho = last.who;
  if (!options.keepUsername) {
    thread.lastUsername = last.username ?? "";
  }
  thread.lastHue = last.hue;
  thread.lastTs = options.onlyIfNewer ? last.ts : Math.max(thread.lastTs, last.ts);
  thread.lastHasAttachment = last.hasAttachment;
}

export function mergeDmThreadHistory(thread: DmThreadState, parsed: readonly ChatNote[]): void {
  const byId = new Map<string, ChatNote>();
  for (const existing of thread.notes) {
    if (existing.id) byId.set(existing.id, existing);
  }
  for (const item of parsed) {
    const prev = byId.get(item.id);
    if (prev) {
      if (prev.status === "pending") {
        prev.status = "sent";
        prev.ts = item.ts;
      }
      continue;
    }
    thread.notes.push(item);
    byId.set(item.id, item);
  }
  thread.notes.sort((a, b) => a.ts - b.ts);
  if (thread.notes.length > THREAD_NOTE_CAP) {
    thread.notes = thread.notes.slice(thread.notes.length - THREAD_NOTE_CAP);
  }
}

export function buildDmInboxViews(
  st: Pick<ClientState, "dmThreads" | "meUsername" | "meHue" | "participants">,
  directory: readonly ChatDirectoryUser[]
): { views: DmThreadView[]; totalUnread: number } {
  const selfLower = (st.meUsername || "").trim().toLowerCase();
  const dirByUsername = new Map<string, ChatDirectoryUser>();
  for (const user of directory) {
    if (user.username && !dirByUsername.has(user.username)) {
      dirByUsername.set(user.username, user);
    }
  }
  const liveByUsername = new Map<string, { username?: string; name: string; hue: string }>();
  for (const p of st.participants.values()) {
    if (p.username && !liveByUsername.has(p.username)) {
      liveByUsername.set(p.username, p);
    }
  }
  const views: DmThreadView[] = [];
  let totalUnread = 0;
  for (const thread of st.dmThreads.values()) {
    totalUnread += thread.unread;
    const fallbackHue = thread.lastHue || st.meHue;
    const labels: ResolvedPersonLabel[] = [];
    for (const handle of thread.members) {
      if (handle.toLowerCase() === selfLower) continue;
      const dir = dirByUsername.get(handle);
      const live = liveByUsername.get(handle);
      labels.push({
        username: handle,
        name: dir?.name ?? live?.name ?? `@${handle}`,
        hue: dir?.hue ?? live?.hue ?? fallbackHue,
        online: !!live || !!dir?.online,
      });
    }
    const title =
      labels.length > 0
        ? labels.map((l) => l.name).join(", ")
        : thread.lastWho || thread.threadKey;
    const hue = labels[0]?.hue ?? fallbackHue;
    const online = labels.some((l) => l.online);
    views.push({
      threadKey: thread.threadKey,
      isGroup: thread.isGroup,
      members: [...thread.members],
      title,
      hue,
      online,
      lastText: thread.lastText,
      lastWho: thread.lastWho,
      lastTs: thread.lastTs,
      lastHasAttachment: thread.lastHasAttachment,
      unread: thread.unread,
    });
  }
  views.sort((a, b) => b.lastTs - a.lastTs || a.title.localeCompare(b.title));
  return { views, totalUnread };
}
