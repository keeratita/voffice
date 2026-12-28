import { afterEach, describe, expect, test, vi } from "vitest";
import { ChatBridge } from "../src/app/chat-bridge";
import { CHAT_PREFS_KEY } from "../src/chatPrefs";

function memoryStorage() {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (key: string) => mem.get(key) ?? null,
    setItem: (key: string, value: string) => {
      mem.set(key, value);
    },
  };
  return { mem, storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("C2 ChatBridge preferences", () => {
  test("sound toggle flips and persists soundEnabled", () => {
    const { mem, storage } = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    const bridge = new ChatBridge();
    expect(bridge.soundEnabled()).toBe(true);
    expect(bridge.toggleSound()).toBe(false);
    expect(bridge.soundEnabled()).toBe(false);
    expect(JSON.parse(mem.get(CHAT_PREFS_KEY) ?? "{}")).toMatchObject({
      version: 1,
      soundEnabled: false,
      notifyEnabled: false,
    });
    const hydrated = new ChatBridge();
    expect(hydrated.soundEnabled()).toBe(false);
    expect(hydrated.toggleSound()).toBe(true);
    expect(hydrated.soundEnabled()).toBe(true);
  });

  test("browser notifications request permission on opt-in, persist, and toggle off", async () => {
    const { mem, storage } = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = vi.fn(async () => {
        FakeNotification.permission = "granted";
        return "granted" as NotificationPermission;
      });
    }
    vi.stubGlobal("Notification", FakeNotification);
    const bridge = new ChatBridge();
    expect(bridge.notifyPermission()).toBe("default");
    expect(bridge.notifyEnabled()).toBe(false);
    expect(await bridge.toggleBrowserNotifications()).toBe(true);
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    expect(bridge.notifyPermission()).toBe("granted");
    expect(bridge.notifyEnabled()).toBe(true);
    expect(JSON.parse(mem.get(CHAT_PREFS_KEY) ?? "{}")).toMatchObject({
      notifyEnabled: true,
    });
    expect(await bridge.toggleBrowserNotifications()).toBe(false);
    expect(bridge.notifyEnabled()).toBe(false);
    expect(JSON.parse(mem.get(CHAT_PREFS_KEY) ?? "{}")).toMatchObject({
      notifyEnabled: false,
    });
  });

  test("denied/unsupported Notification permission leaves notifications off", async () => {
    const { storage } = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    class DeniedNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = vi.fn(async () => "denied" as NotificationPermission);
    }
    vi.stubGlobal("Notification", DeniedNotification);
    const denied = new ChatBridge();
    expect(await denied.toggleBrowserNotifications()).toBe(false);
    expect(denied.notifyPermission()).toBe("denied");
    expect(denied.notifyEnabled()).toBe(false);

    vi.stubGlobal("Notification", undefined);
    const unsupported = new ChatBridge();
    expect(unsupported.notifyPermission()).toBe("unsupported");
    expect(await unsupported.toggleBrowserNotifications()).toBe(false);
    expect(unsupported.notifyEnabled()).toBe(false);
  });

  test("per-tab unread counts reset only when that tab is viewed; bubble total sums active tabs", () => {
    const bridge = new ChatBridge();
    expect(bridge.unread()).toBe(0);
    bridge.bumpUnread("nearby");
    bridge.bumpUnread("nearby");
    bridge.bumpUnread("region");
    bridge.bumpUnread("whisper");
    expect(bridge.tabUnread()).toEqual({ everyone: 0, nearby: 2, region: 1, whisper: 1 });
    expect(bridge.unread()).toBe(4);
    expect(bridge.whisperUnread()).toBe(true);

    // Default tab is `nearby` (`Here` on open floor), so opening clears `nearby`.
    bridge.openLedger();
    expect(bridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 1, whisper: 1 });
    expect(bridge.unread()).toBe(2);
    bridge.selectTab("whisper");
    expect(bridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 1, whisper: 0 });
    expect(bridge.whisperUnread()).toBe(false);
    expect(bridge.unread()).toBe(1);
    bridge.selectTab("region");
    expect(bridge.unread()).toBe(0);

    bridge.bumpUnread();
    expect(bridge.tabUnread().nearby).toBe(1);
    bridge.resetSession();
    expect(bridge.tabUnread()).toEqual({ everyone: 0, nearby: 0, region: 0, whisper: 0 });
    expect(bridge.unread()).toBe(0);
  });
});
