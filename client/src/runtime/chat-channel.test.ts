import { describe, expect, test, vi } from "vitest";
import type { ChatTab, DmThreadView } from "../app/chat-bridge";
import type { Connection } from "../connection";
import { ClientState, type ChatNote } from "../state";
import { ChatChannel, type ChatBridgePort } from "./chat-channel";
import { buildDmInboxViews, resolvePersonLabel } from "./chat-dm-store";
import { TypingTracker, TYPING_SWEEP_MS, TYPING_TTL_MS } from "./chat-typing";
import { canonicalDmKey, parseWireNote, parseWireReactions } from "./chat-wire";

function fakeBridge(initialTab: ChatTab = "region") {
  let tab: ChatTab = initialTab;
  let notes: ChatNote[] = [];
  let typingUsers: string[] = [];
  let dmThreads: DmThreadView[] = [];
  let threadKey: string | null = null;
  let tabUnread = { everyone: 0, nearby: 0, region: 0, whisper: 0 };
  const port: ChatBridgePort = {
    activeTab: () => tab,
    ledgerOpen: () => true,
    directory: () => [{ username: "bob", name: "Bob", hue: "#4a90e2", online: true }],
    tabUnread: () => tabUnread,
    setTabUnread: (next) => {
      tabUnread = next;
    },
    setDmThreads: (views) => {
      dmThreads = views;
    },
    setTypingUsers: (names) => {
      typingUsers = names;
    },
    setHistoryState: vi.fn(),
    searchOpen: () => false,
    searchQuery: () => "",
    searchResults: () => [],
    setSearchResults: vi.fn(),
    setSearchLoading: vi.fn(),
    patchSearchNote: vi.fn(),
    removeSearchNote: vi.fn(),
    sendBlocked: () => false,
    moderationBlocked: () => false,
    moderationReason: () => "",
    firstUnreadId: () => null,
    setFirstUnreadId: vi.fn(),
    bumpUnread: vi.fn(),
    setActiveThreadKey: (key) => {
      threadKey = key;
    },
    setNotes: (next) => {
      notes = [...next];
    },
  };
  return {
    port,
    setTab: (next: ChatTab) => {
      tab = next;
    },
    getNotes: () => notes,
    getTypingUsers: () => typingUsers,
    getDmThreads: () => dmThreads,
    getThreadKey: () => threadKey,
  };
}

describe("chat-wire, chat-typing & chat-dm-store", () => {
  test("canonicalizes DM keys and filters/sorts wire reactions", () => {
    expect(canonicalDmKey("Bob", "alice")).toBe("dm:alice:bob");
    const reactions = parseWireReactions([
      { emoji: "🎉", count: 2, mine: true },
      { emoji: "invalid", count: 99, mine: false },
      { emoji: "👍", count: 3, mine: false },
      { emoji: "👍", count: 1, mine: true },
    ]);
    expect(reactions.map((r) => r.emoji)).toEqual(["👍", "🎉"]);
    const note = parseWireNote(
      {
        kind: "region",
        name: "Bob",
        hue: "#445566",
        text: "hi @alice",
        ts: 1000,
        username: "bob",
        id: "n1",
      },
      "region",
      "pod_1",
      { meName: "Alice", meUsername: "alice" },
      0
    );
    expect(note?.mentionsMe).toBe(true);
    expect(note?.me).toBe(false);
  });

  test("TypingTracker expires entries deterministically with injected clock", () => {
    let now = 10_000;
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const onChange = vi.fn();
    const tracker = new TypingTracker(onChange, {
      now: () => now,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: vi.fn(),
    });
    tracker.record("p1", "Bob", "dm", "dm:alice:bob", true);
    expect(tracker.activeNamesFor("whisper", "dm:alice:bob")).toEqual(["Bob"]);
    expect(tracker.canSend(true)).toBe(true);
    tracker.markSent();
    expect(tracker.canSend(true)).toBe(false);
    now += TYPING_TTL_MS + 1;
    expect(timers[0]?.ms).toBe(TYPING_SWEEP_MS);
    timers[0]!.fn();
    expect(tracker.activeNamesFor("whisper", "dm:alice:bob")).toEqual([]);
  });

  test("resolves directory/live labels and sorts DM inbox views", () => {
    const label = resolvePersonLabel(
      "bob",
      [{ username: "bob", name: "Bob Dir", hue: "#112233", online: true }],
      [],
      "#aaaaaa"
    );
    expect(label).toEqual({ username: "bob", name: "Bob Dir", hue: "#112233", online: true });
    const st = new ClientState();
    st.meUsername = "alice";
    st.dmThreads.set("dm:alice:bob", {
      threadKey: "dm:alice:bob",
      isGroup: false,
      members: ["alice", "bob"],
      lastText: "hey",
      lastWho: "Bob",
      lastUsername: "bob",
      lastHue: "#112233",
      lastTs: 500,
      lastHasAttachment: false,
      unread: 2,
      notes: [],
      historyLoaded: false,
      hasMore: false,
      nextBeforeTs: 0,
      nextBeforeSeq: 0,
    });
    const inbox = buildDmInboxViews(st, [
      { username: "bob", name: "Bob", hue: "#112233", online: true },
    ]);
    expect(inbox.totalUnread).toBe(2);
    expect(inbox.views[0]?.title).toBe("Bob");
  });
});

describe("ChatChannel (injected bridge)", () => {
  test("sends with scopeOverride without mutating active tab and reconciles ack", () => {
    const st = new ClientState();
    st.meId = "me";
    st.meName = "Alice";
    st.meUsername = "alice";
    st.meHue = "#ffaa00";
    const sendChat = vi.fn();
    const bridge = fakeBridge("whisper");
    const toast = vi.fn();
    const channel = new ChatChannel({
      state: st,
      conn: { isLive: () => true, sendChat } as unknown as Connection,
      toast,
      regionAt: () => ({
        id: "pod_1",
        name: "Pod 1",
        plaque: "POD 1",
        cap: 5,
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        kind: "pod",
      }),
      bridge: bridge.port,
    });
    channel.send("quick hello", undefined, "", "region");
    expect(sendChat).toHaveBeenCalledTimes(1);
    expect(sendChat.mock.calls[0]?.[0]).toBe("region");
    const sentId = sendChat.mock.calls[0]?.[2] as string;
    expect(bridge.port.activeTab()).toBe("whisper");
    expect(channel.onAck({ id: sentId, ts: 9999 })).toBe(true);
    expect(st.findChatNote(sentId)?.status).toBe("sent");
    expect(channel.onAck({ id: sentId, ts: 9999 })).toBe(false);
  });

  test("rejects edit/delete for non-sent notes and retries failed notes", () => {
    const st = new ClientState();
    st.meId = "me";
    st.meName = "Alice";
    st.meUsername = "alice";
    st.meHue = "#ffaa00";
    const sendChat = vi.fn();
    const sendChatEdit = vi.fn();
    const sendChatDelete = vi.fn();
    const bridge = fakeBridge("region");
    const channel = new ChatChannel({
      state: st,
      conn: { isLive: () => true, sendChat, sendChatEdit, sendChatDelete } as unknown as Connection,
      toast: vi.fn(),
      regionAt: () => ({
        id: "pod_1",
        name: "Pod 1",
        plaque: "POD 1",
        cap: 5,
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        kind: "pod",
      }),
      bridge: bridge.port,
    });
    channel.send("draft");
    const id = sendChat.mock.calls[0]?.[2] as string;
    expect(channel.editMessage(id, "edited")).toBe(false);
    expect(channel.deleteMessage(id)).toBe(false);
    expect(channel.onFailed(id, "rate_limited", "")).toBeTruthy();
    expect(channel.retry(id)).toBe(true);
    expect(sendChat).toHaveBeenCalledTimes(2);
    channel.onAck({ id, ts: 2000 });
    expect(channel.editMessage(id, "edited")).toBe(true);
    expect(channel.deleteMessage(id)).toBe(true);
  });
});
