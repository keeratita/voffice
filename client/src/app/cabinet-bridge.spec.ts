import { describe, expect, it } from "vitest";
import { type CabinetBan, CabinetBridge, type CabinetPerson } from "./cabinet-bridge";

describe("CabinetBridge snapshot suppression", () => {
  const person = (over: Partial<CabinetPerson> = {}): CabinetPerson => ({
    id: "p1",
    name: "Maya",
    hue: "hsl(30,55%,45%)",
    username: "maya",
    muted: false,
    timedOut: false,
    isModerator: false,
    ...over,
  });
  const ban = (over: Partial<CabinetBan> = {}): CabinetBan => ({
    username: "bob",
    name: "Bob",
    hue: "hsl(210,55%,45%)",
    bannedAt: 1_700_000_000,
    ...over,
  });

  it("skips identical people/bans snapshots but reacts to every field", () => {
    const bridge = new CabinetBridge();
    const base = [person()];
    bridge.setPeople(base);
    const firstPeople = bridge.people();
    bridge.setPeople([person()]);
    expect(bridge.people()).toBe(firstPeople);

    const changes: Array<Partial<CabinetPerson>> = [
      { id: "p2" },
      { name: "Maya R." },
      { hue: "hsl(90,55%,45%)" },
      { username: "maya.r" },
      { muted: true },
      { timedOut: true },
      { isModerator: true },
    ];
    for (const change of changes) {
      const before = bridge.people();
      bridge.setPeople([person(change)]);
      expect(bridge.people()).not.toBe(before);
      expect(bridge.people()[0]).toMatchObject(change);
    }

    const bans = [ban()];
    bridge.setBans(bans);
    const firstBans = bridge.bans();
    bridge.setBans([ban()]);
    expect(bridge.bans()).toBe(firstBans);
    for (const change of [
      { username: "bob2" },
      { name: "Bobby" },
      { hue: "h" },
      { bannedAt: 42 },
    ] as Array<Partial<CabinetBan>>) {
      const before = bridge.bans();
      bridge.setBans([ban(change)]);
      expect(bridge.bans()).not.toBe(before);
      expect(bridge.bans()[0]).toMatchObject(change);
    }
  });

  it("re-baselines after resetSession so the next login's snapshot emits", () => {
    const bridge = new CabinetBridge();
    bridge.setPeople([person()]);
    bridge.setBans([ban()]);
    bridge.resetSession();
    const firstAfterReset = bridge.people();
    bridge.setPeople([person()]);
    expect(bridge.people()).not.toBe(firstAfterReset);
    const firstBansAfterReset = bridge.bans();
    bridge.setBans([ban()]);
    expect(bridge.bans()).not.toBe(firstBansAfterReset);
  });
});
