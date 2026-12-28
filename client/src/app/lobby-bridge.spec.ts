import { describe, expect, it } from "vitest";
import { type AuthProfile, LobbyBridge } from "./lobby-bridge";

const PROFILE: AuthProfile = {
  name: "Maya R.",
  hue: "hsl(30,55%,45%)",
  isAdmin: false,
};

describe("LobbyBridge", () => {
  it("queues a restored session until the restore handler registers", () => {
    const bridge = new LobbyBridge();
    bridge.restore(PROFILE);
    expect(bridge.visible()).toBe(false);

    const restored: AuthProfile[] = [];
    bridge.registerRestore((profile) => restored.push(profile));
    expect(restored).toEqual([PROFILE]);
  });

  it("dispatches restored sessions only to the restore handler", () => {
    const bridge = new LobbyBridge();
    const authProfiles: AuthProfile[] = [];
    const restored: AuthProfile[] = [];
    bridge.register((profile) => authProfiles.push(profile));
    bridge.registerRestore((profile) => restored.push(profile));

    bridge.restore(PROFILE);
    expect(restored).toEqual([PROFILE]);
    expect(authProfiles).toEqual([]);

    bridge.complete(PROFILE);
    expect(authProfiles).toEqual([PROFILE]);
    expect(restored).toEqual([PROFILE]);
  });
});
