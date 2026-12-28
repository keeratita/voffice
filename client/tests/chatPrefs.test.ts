import { describe, expect, test } from "vitest";
import {
  CHAT_PREFS_KEY,
  defaultChatPreferences,
  loadChatPreferences,
  parseChatPreferences,
  saveChatPreferences,
  serializeChatPreferences,
} from "../src/chatPrefs";

describe("C2 chat preference storage", () => {
  test("defaults keep chat sound on and browser notifications off (explicit opt-in)", () => {
    expect(defaultChatPreferences()).toEqual({ soundEnabled: true, notifyEnabled: false });
    expect(parseChatPreferences(null)).toEqual(defaultChatPreferences());
  });

  test("parse tolerates corrupt/partial/wrong-typed JSON", () => {
    expect(parseChatPreferences("not json")).toEqual(defaultChatPreferences());
    expect(parseChatPreferences("[]")).toEqual(defaultChatPreferences());
    expect(parseChatPreferences('"str"')).toEqual(defaultChatPreferences());
    expect(parseChatPreferences(JSON.stringify({ soundEnabled: false }))).toEqual({
      soundEnabled: false,
      notifyEnabled: false,
    });
    expect(parseChatPreferences(JSON.stringify({ notifyEnabled: true }))).toEqual({
      soundEnabled: true,
      notifyEnabled: true,
    });
    expect(
      parseChatPreferences(JSON.stringify({ soundEnabled: "no", notifyEnabled: 1 }))
    ).toEqual(defaultChatPreferences());
  });

  test("serialize/parse round-trips both booleans with version 1", () => {
    const prefs = { soundEnabled: false, notifyEnabled: true };
    const raw = serializeChatPreferences(prefs);
    expect(JSON.parse(raw)).toEqual({ version: 1, soundEnabled: false, notifyEnabled: true });
    expect(parseChatPreferences(raw)).toEqual(prefs);
  });

  test("load/save use injected storage and degrade when storage is absent or throws", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    expect(loadChatPreferences(storage)).toEqual(defaultChatPreferences());
    expect(saveChatPreferences({ soundEnabled: false, notifyEnabled: true }, storage)).toBe(true);
    expect(mem.has(CHAT_PREFS_KEY)).toBe(true);
    expect(loadChatPreferences(storage)).toEqual({ soundEnabled: false, notifyEnabled: true });

    expect(loadChatPreferences(null)).toEqual(defaultChatPreferences());
    expect(saveChatPreferences({ soundEnabled: false, notifyEnabled: false }, null)).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadChatPreferences(broken)).toEqual(defaultChatPreferences());
    expect(saveChatPreferences(defaultChatPreferences(), broken)).toBe(false);
  });
});
