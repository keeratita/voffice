// ClientState: the single source of truth the UI renders from (state.ts).
// Presence/scope/claims/chat are the facts the server frames mutate — these
// tests pin the bookkeeping the UI depends on (byName cleanup, scope pruning,
// claim adoption, chat cap).

import { describe, expect, test } from "vitest";
import { ClientState } from "../src/state";
import { DEFAULT_STYLE } from "../src/wire";
import type { Participant, ChatNote } from "../src/state";

const p = (id: string, name: string, x = 0, y = 0): Participant => ({
  id, name, hue: "hsl(0,55%,45%)", x, y,
  dir: "right", run: false, mic: false, share: false,
  style: "megaman-x", scope: new Set(), scopeRegion: null, scopeVersion: 0,
});

describe("participants", () => {
  test("addParticipant indexes by id and name", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    expect(st.participantById("a")?.name).toBe("Alex");
    expect(st.participantByName("Alex")?.id).toBe("a");
    expect(st.scopeOf.has("a")).toBe(true);
  });

  test("removeParticipant cleans the name index and strips them from every scope", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    st.addParticipant(p("b", "Maya"));
    st.applyScope("a", { joined: ["b"], left: [], region: null, version: 1 });
    st.removeParticipant("a");
    expect(st.participantById("a")).toBeUndefined();
    expect(st.participantByName("Alex")).toBeUndefined();
    expect(st.scopeOf.has("a")).toBe(false);
    expect(st.scopeOf.get("b")?.has("a")).toBe(false);
  });

  test("applyPresence updates an existing participant and adds a new one", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex", 10, 10));
    st.applyPresence({ id: "a", name: "Alex", x: 50, y: 60, dir: "left", run: true, mic: true, share: false, hue: "hsl(1,55%,45%)" , guest: false});
    expect(st.participantById("a")).toMatchObject({ x: 50, y: 60, dir: "left", run: true, mic: true });
    st.applyPresence({ id: "b", name: "Maya", x: 1, y: 2, dir: "right", run: false, mic: false, share: false, hue: "hsl(2,55%,45%)" , guest: false});
    expect(st.participantById("b")?.name).toBe("Maya");
  });

  test("pose-batch resolves the uid alias and cleans up on removal", () => {
    const st = new ClientState();
    st.applyPresence({
      id: "p1", uid: 77, name: "Maya", hue: "h", x: 10, y: 20, dir: "right",
      mic: false, share: false, guest: false,
    });
    expect(st.participantByUid(77)?.id).toBe("p1");
    const updated = st.applyPose({ u: 77, x: 50.25, y: 60.5, d: -1, r: true });
    expect(updated).toMatchObject({ id: "p1", x: 50.25, y: 60.5, dir: "left", run: true });
    expect(st.applyPose({ u: 999, x: 0, y: 0, d: 1 })).toBeUndefined();
    expect(st.applyPose({ u: 77, x: Number.NaN, y: 60.5, d: 1 })).toBeUndefined();
    expect(st.participantById("p1")?.x).toBe(50.25);
    st.removeParticipant("p1");
    expect(st.participantByUid(77)).toBeUndefined();
  });

  test("replacing a participant row cleans a stale pose alias", () => {
    const st = new ClientState();
    st.addParticipant({ ...p("a", "Alex"), uid: 91 });
    expect(st.participantByUid(91)?.id).toBe("a");
    st.addParticipant(p("a", "Alex")); // welcome/reconnect replacement without uid
    expect(st.participantByUid(91)).toBeUndefined();
  });

  test("applyPresence remaps a changed pose alias and updates the name index", () => {
    const st = new ClientState();
    st.applyPresence({
      id: "p1", uid: 55, name: "Maya", hue: "h", x: 1, y: 2, dir: "right",
      mic: false, share: false, guest: false,
    });
    st.applyPresence({
      id: "p1", uid: 66, name: "Maya Renamed", hue: "h", x: 3, y: 4, dir: "left",
      mic: false, share: false, guest: false,
    });
    expect(st.participantByUid(55)).toBeUndefined();
    expect(st.participantByUid(66)?.id).toBe("p1");
    expect(st.participantByName("Maya")).toBeUndefined();
    expect(st.participantByName("Maya Renamed")?.id).toBe("p1");
  });

  test("resetSession drops pose aliases from the previous login", () => {
    const st = new ClientState();
    st.applyPresence({
      id: "a", uid: 77, name: "Alex", hue: "h", x: 1, y: 2, dir: "right",
      mic: false, share: false, guest: false,
    });
    expect(st.participantByUid(77)?.id).toBe("a");
    st.resetSession();
    // A fresh row reusing the old participant id without a uid must not
    // inherit the prior session's uid alias.
    st.addParticipant(p("a", "Alex"));
    expect(st.participantByUid(77)).toBeUndefined();
  });

  test("applyPresence carries status/text with legacy online defaults", () => {
    const st = new ClientState();
    st.applyPresence({
      id: "b",
      name: "Maya",
      x: 1,
      y: 2,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "hsl(2,55%,45%)",
      status: "dnd",
      status_text: "  heads down  ",
      guest: false,
    });
    expect(st.participantById("b")).toMatchObject({
      status: "dnd",
      statusText: "heads down",
    });
    st.applyPresence({
      id: "b",
      name: "Maya",
      x: 3,
      y: 4,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "hsl(2,55%,45%)",
      guest: false,
    });
    expect(st.participantById("b")).toMatchObject({ status: "online", statusText: "" });
    expect(st.meStatus).toBe("online");
    expect(st.meStatusText).toBe("");
    st.meStatus = "dnd";
    st.meStatusText = "focus";
    st.whisperTo = "maya";
    st.whisperTargets = ["maya", "lee"];
    st.whisperGroupId = "g-1";
    st.resetSession();
    expect(st.meStatus).toBe("online");
    expect(st.meStatusText).toBe("");
    expect(st.whisperTo).toBeNull();
    expect(st.whisperTargets).toEqual([]);
    expect(st.whisperGroupId).toBeNull();
  });
});

describe("scope", () => {
  test("applyScope adds joined, removes left, records region + version", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    st.addParticipant(p("b", "Maya"));
    st.applyScope("a", { joined: ["b"], left: [], region: "pod1", version: 3 });
    expect(st.scopeOf.get("a")?.has("b")).toBe(true);
    expect(st.participantById("a")).toMatchObject({ scopeRegion: "pod1", scopeVersion: 3 });
    st.applyScope("a", { joined: [], left: ["b"], region: null, version: 4 });
    expect(st.scopeOf.get("a")?.has("b")).toBe(false);
    expect(st.participantById("a")?.scopeRegion).toBeNull();
  });

  test("applyScope for an unknown participant is a no-op", () => {
    const st = new ClientState();
    st.applyScope("ghost", { joined: ["a"], left: [], region: null, version: 1 });
    expect(st.scopeOf.size).toBe(0);
  });

  test("a full scope frame replaces the set instead of applying deltas (B11 resync)", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    st.addParticipant(p("b", "Maya"));
    st.addParticipant(p("c", "Zero"));
    // a stale scope: b was in scope but left while the client was stalled
    st.applyScope("a", { joined: ["b"], left: [], region: null, version: 3 });
    // the resync snapshot: joined is the complete member list (only c)
    st.applyScope("a", { joined: ["c"], left: [], region: "pod1", version: 4, full: true });
    expect(st.scopeOf.get("a")?.has("b")).toBe(false); // stale member gone
    expect(st.scopeOf.get("a")?.has("c")).toBe(true);
    expect(st.participantById("a")).toMatchObject({ scopeRegion: "pod1", scopeVersion: 4 });
  });

  test("a full scope frame with an empty member list clears the scope", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    st.addParticipant(p("b", "Maya"));
    st.applyScope("a", { joined: ["b"], left: [], region: "pod1", version: 3 });
    st.applyScope("a", { joined: [], left: [], region: null, version: 4, full: true });
    expect(st.scopeOf.get("a")?.size).toBe(0);
    expect(st.participantById("a")?.scopeRegion).toBeNull();
  });

  test("a full scope frame ignores the left list (the set is replaced)", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex"));
    st.addParticipant(p("b", "Maya"));
    st.addParticipant(p("c", "Zero"));
    st.applyScope("a", { joined: ["b", "c"], left: [], region: null, version: 3 });
    // a full frame with a left list is malformed — the replace wins
    st.applyScope("a", { joined: ["c"], left: ["c"], region: null, version: 4, full: true });
    expect(st.scopeOf.get("a")?.has("c")).toBe(true); // left is ignored on full
    expect(st.scopeOf.get("a")?.has("b")).toBe(false);
  });
});

describe("claims", () => {
  test("setClaims adopts my own claim as home", () => {
    const st = new ClientState();
    st.meName = "Maya";
    st.setClaims([
      { regionId: "pod1", owner: { name: "Alex", hue: "hsl(0,55%,45%)" } },
      { regionId: "pod2", owner: { name: "Maya", hue: "hsl(1,55%,45%)" } },
    ]);
    expect(st.home).toBe("pod2");
    expect(st.claimOwner("pod1")).toBe("Alex");
    expect(st.claimOwner("pod3")).toBeNull();
  });

  test("setClaims replaces the whole table", () => {
    const st = new ClientState();
    st.meName = "Maya";
    st.setClaims([{ regionId: "pod1", owner: { name: "Maya", hue: "hsl(1,55%,45%)" } }]);
    st.setClaims([{ regionId: "pod9", owner: { name: "Zero", hue: "hsl(2,55%,45%)" } }]);
    expect(st.claims.size).toBe(1);
    expect(st.claims.has("pod1")).toBe(false);
    expect(st.home).toBeNull();
  });

  test("server-personalized mine disambiguates duplicate display names", () => {
    const st = new ClientState();
    st.meName = "Maya";
    const table = [
      { regionId: "pod1", owner: { name: "Maya", hue: "hsl(1,55%,45%)" } },
      { regionId: "pod2", owner: { name: "Maya", hue: "hsl(2,55%,45%)" } },
    ];
    st.setClaims(table, "pod2");
    expect(st.home).toBe("pod2");
    // Authoritative null means I own nothing even though a name matches.
    st.setClaims(table, null);
    expect(st.home).toBeNull();
    // Defensive: an id missing from the table cannot become home.
    st.setClaims(table, "pod9");
    expect(st.home).toBeNull();
  });
});

describe("chat", () => {
  function note(overrides: Partial<import("../src/state").ChatNote> = {}) {
    return {
      id: "m1",
      ts: 1_700_000_000_000,
      status: "sent" as const,
      kind: "everyone" as const,
      me: false,
      who: "Alex",
      hue: "hsl(0,55%,45%)",
      text: "hi",
      ...overrides,
    };
  }

  test("pushChat appends to the right channel and caps at 200", () => {
    const st = new ClientState();
    for (let i = 0; i < 205; i++) {
      st.pushChat(note({ id: `n${i}`, text: `n${i}` }));
    }
    expect(st.chat.everyone).toHaveLength(200);
    expect(st.chat.everyone[0].text).toBe("n5");
    expect(st.chat.everyone[199].text).toBe("n204");
    expect(st.chat.nearby).toHaveLength(0);
  });

  test("resetChat drops all history (sign-out starts clean)", () => {
    const st = new ClientState();
    st.pushChat(note({ text: "hi" }));
    st.pushChat(note({ id: "w1", kind: "whisper", who: "Maya", text: "psst", from: "p1" }));
    st.pushChat(note({ id: "r1", kind: "region", who: "Zero", text: "in pod", room: "pod1" }));
    st.resetChat();
    expect(st.chat.everyone).toHaveLength(0);
    expect(st.chat.nearby).toHaveLength(0);
    expect(st.chat.whisper).toHaveLength(0);
    expect(st.regionChat.size).toBe(0);
  });

  test("C3 mergeChatHistory dedupes ids, orders older history first, reconciles pending and scopes regions", () => {
    const st = new ClientState();
    st.pushChat(note({ id: "m1", ts: 1_000, text: "one", status: "pending" }));
    const added = st.mergeChatHistory("everyone", undefined, [
      note({ id: "m0", ts: 500, text: "zero" }),
      note({ id: "m1", ts: 1_000, text: "one" }),
      note({ id: "m2", ts: 1_500, text: "two" }),
    ]);
    expect(added).toBe(true);
    expect(st.chat.everyone.map((n) => n.id)).toEqual(["m0", "m1", "m2"]);
    expect(st.chat.everyone[1]).toMatchObject({ id: "m1", status: "sent", ts: 1_000 });
    // Idempotent replay of the same page.
    expect(
      st.mergeChatHistory("everyone", undefined, [note({ id: "m0", ts: 500, text: "zero" })])
    ).toBe(false);
    expect(st.chat.everyone).toHaveLength(3);

    // Region pages merge into only their room and require a room id.
    expect(
      st.mergeChatHistory("region", undefined, [note({ id: "r0", kind: "region", text: "x" })])
    ).toBe(false);
    expect(
      st.mergeChatHistory("region", "pod1", [
        note({ id: "r0", kind: "region", room: "pod1", ts: 700, text: "older region" }),
        note({ id: "r1", kind: "region", room: "pod1", ts: 900, text: "newer region" }),
      ])
    ).toBe(true);
    expect(st.regionNotes("pod1").map((n) => n.text)).toEqual(["older region", "newer region"]);
    expect(st.regionNotes("pod2")).toEqual([]);

    // Loading older pages stays bounded to the newest 200 notes.
    const st2 = new ClientState();
    for (let i = 0; i < 200; i++) {
      st2.pushChat(note({ id: `new-${i}`, ts: 10_000 + i, text: `n${i}` }));
    }
    expect(
      st2.mergeChatHistory("everyone", undefined, [
        note({ id: "old-1", ts: 1, text: "too old" }),
        note({ id: "old-2", ts: 2, text: "too old" }),
      ])
    ).toBe(true);
    expect(st2.chat.everyone).toHaveLength(200);
    expect(st2.chat.everyone.at(-1)?.id).toBe("new-199");
    expect(st2.chat.everyone.some((n) => n.id === "old-1")).toBe(false);
  });

  test("findChatNote scans every chat channel and removeChatNote rolls back region lists", () => {
    const st = new ClientState();
    st.pushChat(note({ id: "e1", text: "everyone" }));
    st.pushChat(note({
      id: "w1",
      kind: "whisper",
      who: "Maya",
      text: "secret",
      to: "maya",
      status: "pending",
    }));
    st.pushChat(note({ id: "r1", kind: "region", room: "pod1", text: "room note" }));
    expect(st.findChatNote("e1")?.text).toBe("everyone");
    expect(st.findChatNote("w1")).toMatchObject({ status: "pending", to: "maya" });
    expect(st.findChatNote("r1")?.room).toBe("pod1");
    expect(st.findChatNote("missing")).toBeUndefined();
    expect(st.findChatNote("")).toBeUndefined();

    expect(st.removeChatNote("w1")).toBe(true);
    expect(st.chat.whisper).toHaveLength(0);
    expect(st.removeChatNote("r1")).toBe(true);
    expect(st.regionChat.size).toBe(0);
    expect(st.removeChatNote("r1")).toBe(false);
    expect(st.chat.everyone).toHaveLength(1);
  });
});

describe("sign-out reset", () => {
  test("resetSession clears participants/scopes/claims/profile/media flags", () => {
    const st = new ClientState();
    st.meId = "me";
    st.meName = "Maya";
    st.meHue = "hsl(30,55%,45%)";
    st.meStyle = "c1abc";
    st.isAdmin = true;
    st.micLive = true;
    st.shareLive = true;
    st.home = "pod1";
    st.addParticipant(p("me", "Maya"));
    st.addParticipant(p("p2", "Lee"));
    st.scopeOf.set("me", new Set(["p2"]));
    st.setClaims([{ regionId: "pod1", owner: { name: "Maya", hue: "hsl(30,55%,45%)" } }]);
    st.banRows = [{ username: "bad", name: "Bad", hue: "h", bannedAt: 1 }];
    st.whisperTo = "p2";

    st.resetSession();
    expect(st.meId).toBeNull();
    expect(st.meName).toBe("");
    expect(st.meHue).toBe("");
    expect(st.meStyle).toBe(DEFAULT_STYLE);
    expect(st.isAdmin).toBe(false);
    expect(st.micLive).toBe(false);
    expect(st.shareLive).toBe(false);
    expect(st.home).toBeNull();
    expect(st.participants.size).toBe(0);
    expect(st.scopeOf.size).toBe(0);
    expect(st.claims.size).toBe(0);
    expect(st.banRows).toEqual([]);
    expect(st.whisperTo).toBeNull();
    expect(st.participantByName("Lee")).toBeUndefined();
  });
});

describe("remote seat state", () => {
  test("applyPresence carries seats onto existing/new rows and clears malformed or absent seats", () => {
    const st = new ClientState();
    st.addParticipant(p("a", "Alex", 10, 10));
    st.applyPresence({
      id: "a",
      name: "Alex",
      x: 10,
      y: 10,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "h",
      seat: "pod1_chair-seat",
      guest: false,
    });
    expect(st.participantById("a")?.seat).toBe("pod1_chair-seat");
    st.applyPresence({
      id: "a",
      name: "Alex",
      x: 10,
      y: 10,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "h",
      guest: false,
    });
    expect(st.participantById("a")?.seat).toBeUndefined();
    st.applyPresence({
      id: "b",
      name: "Maya",
      x: 1,
      y: 2,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "h",
      seat: "x".repeat(70),
      guest: false,
    });
    expect(st.participantById("b")?.seat).toBeUndefined();
    st.applyPresence({
      id: "b",
      name: "Maya",
      x: 1,
      y: 2,
      dir: "right",
      run: false,
      mic: false,
      share: false,
      hue: "h",
      seat: "large1_chair_s1-seat",
      guest: false,
    });
    expect(st.participantById("b")?.seat).toBe("large1_chair_s1-seat");
  });
});

describe("replaceRegionChat (2026-12-27 ephemeral Region sessions)", () => {
  const note = (id: string, overrides: Partial<ChatNote> = {}): ChatNote => ({
    id,
    ts: 1,
    status: "sent",
    kind: "region",
    room: "pod1",
    me: false,
    who: "Maya",
    hue: "h",
    text: id,
    ...overrides,
  });

  test("replaces stale room notes with the authoritative page and sorts", () => {
    const st = new ClientState();
    st.regionChat.set("pod1", [note("stale", { ts: 1 })]);
    st.replaceRegionChat("pod1", [note("b", { ts: 20 }), note("a", { ts: 10 })]);
    expect(st.regionNotes("pod1").map((n) => n.id)).toEqual(["a", "b"]);
  });

  test("empty page deletes the room while preserving own pending notes", () => {
    const st = new ClientState();
    st.regionChat.set("pod1", [
      note("old", { ts: 1 }),
      note("pending", { ts: 2, me: true, status: "pending", who: "Alex" }),
      note("failed", { ts: 3, me: true, status: "failed", who: "Alex" }),
    ]);
    st.replaceRegionChat("pod1", []);
    expect(st.regionNotes("pod1").map((n) => n.id)).toEqual(["pending"]);
    // A confirmed page reconciles/removes the pending duplicate and clears room.
    st.replaceRegionChat("pod1", [note("pending", { ts: 5, me: true, who: "Alex" })]);
    expect(st.regionNotes("pod1").map((n) => n.id)).toEqual(["pending"]);
    expect(st.regionNotes("pod1")[0]?.status).toBe("sent");
    st.replaceRegionChat("pod1", []);
    expect(st.regionChat.has("pod1")).toBe(false);
  });

  test("other rooms are untouched and 200-note cap trims oldest", () => {
    const st = new ClientState();
    st.regionChat.set("pod2", [note("other", { room: "pod2" })]);
    const items = Array.from({ length: 205 }, (_, i) =>
      note(`n${i}`, { ts: i + 1, room: "pod1" })
    );
    st.replaceRegionChat("pod1", items);
    expect(st.regionNotes("pod1")).toHaveLength(200);
    expect(st.regionNotes("pod1")[0]?.id).toBe("n5");
    expect(st.regionNotes("pod1").at(-1)?.id).toBe("n204");
    expect(st.regionNotes("pod2").map((n) => n.id)).toEqual(["other"]);
  });
});
