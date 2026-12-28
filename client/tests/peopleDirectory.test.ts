import { describe, expect, test } from "vitest";
import {
  filterRosterPeople,
  mergeRosterPeople,
  type OnlineUser,
} from "../src/app/people-directory";
import type { ChatDirectoryUser } from "../src/app/chat-bridge";

const present = (over: Partial<OnlineUser> = {}): OnlineUser => ({
  id: "p1",
  username: "maya",
  name: "Maya",
  hue: "hsl(210,55%,45%)",
  isMe: false,
  where: "Pod 1",
  ...over,
});

describe("people directory merge + search", () => {
  test("merges live presence with directory handles and offline colleagues", () => {
    const online: OnlineUser[] = [
      present({ id: "me", username: "alex", name: "Alex", isMe: true, where: "West Lounge" }),
      present({ username: "maya", name: "Maya", where: "Pod 1" }),
    ];
    const directory: ChatDirectoryUser[] = [
      { username: "maya", name: "Maya", hue: "hsl(210,55%,45%)", online: true },
      { username: "zoe", name: "Zoe", hue: "hsl(40,55%,45%)", online: false },
    ];
    const merged = mergeRosterPeople(online, directory);
    expect(merged.map((p) => p.name)).toEqual(["Alex", "Maya", "Zoe"]);
    expect(merged[0]).toMatchObject({ isMe: true, username: "alex", present: true });
    expect(merged[1]).toMatchObject({
      id: "p1",
      username: "maya",
      online: true,
      present: true,
      where: "Pod 1",
    });
    expect(merged[2]).toMatchObject({
      id: "member:zoe",
      username: "zoe",
      online: false,
      present: false,
      where: "Out of office",
    });
  });

  test("falls back to a unique display-name directory match when presence lacks a handle", () => {
    const online = [present({ id: "p9", username: undefined, name: "maya" })];
    const directory: ChatDirectoryUser[] = [
      { username: "maya", name: "Maya", hue: "hsl(210,55%,45%)", online: true },
    ];
    const merged = mergeRosterPeople(online, directory);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ id: "p9", username: "maya", present: true, online: true });

    // Ambiguous duplicate display names never borrow the wrong handle.
    const ambiguous = mergeRosterPeople(
      [present({ id: "p9", username: undefined, name: "Maya" })],
      [
        { username: "maya1", name: "Maya", hue: "h", online: true },
        { username: "maya2", name: "Maya", hue: "h", online: true },
      ]
    );
    expect(ambiguous.find((p) => p.id === "p9")?.username).toBe(undefined);
    expect(ambiguous.filter((p) => p.id.startsWith("member:"))).toHaveLength(2);
  });

  test("filters by name, @handle or place with case-insensitive input", () => {
    const people = mergeRosterPeople(
      [
        present({ id: "me", username: "alex", name: "Alex", isMe: true, where: "West Lounge" }),
        present({ id: "p1", username: "maya", name: "Maya", where: "Focus Booth 1" }),
      ],
      [{ username: "zoe", name: "Zoe", hue: "h", online: false }]
    );
    expect(filterRosterPeople(people, "").map((p) => p.name)).toEqual(["Alex", "Maya", "Zoe"]);
    expect(filterRosterPeople(people, "@MAY").map((p) => p.name)).toEqual(["Maya"]);
    expect(filterRosterPeople(people, "focus").map((p) => p.name)).toEqual(["Maya"]);
    expect(filterRosterPeople(people, "OUT OF").map((p) => p.name)).toEqual(["Zoe"]);
    expect(filterRosterPeople(people, "nobody")).toEqual([]);
  });

  test("carries presence status/text and lets search match status", () => {
    const people = mergeRosterPeople(
      [
        present({ id: "me", username: "alex", name: "Alex", isMe: true }),
        present({
          id: "p1",
          username: "maya",
          name: "Maya",
          status: "dnd",
          statusText: "  Deep   focus ",
        }),
      ],
      []
    );
    expect(people[0]).toMatchObject({ status: "online", statusText: "" });
    expect(people[1]).toMatchObject({ status: "dnd", statusText: "Deep focus" });
    expect(filterRosterPeople(people, "deep").map((p) => p.name)).toEqual(["Maya"]);
    expect(filterRosterPeople(people, "disturb").map((p) => p.name)).toEqual(["Maya"]);
  });
});
