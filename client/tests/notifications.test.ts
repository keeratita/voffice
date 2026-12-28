import { describe, expect, test, vi } from "vitest";
import {
  notificationPermission,
  notificationsSupported,
  requestNotificationPermission,
  sendBrowserNotification,
} from "../src/notifications";

describe("C2 browser Notification helpers", () => {
  test("reports unsupported when Notification is absent", async () => {
    vi.stubGlobal("Notification", undefined);
    try {
      expect(notificationPermission()).toBe("unsupported");
      expect(notificationsSupported()).toBe(false);
      expect(await requestNotificationPermission()).toBe("unsupported");
      expect(sendBrowserNotification("title", "body")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("requests permission when default and returns granted/denied outcomes", async () => {
    const request = vi.fn(async () => "granted" as NotificationPermission);
    class FakeNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = request;
    }
    vi.stubGlobal("Notification", FakeNotification);
    try {
      expect(notificationPermission()).toBe("default");
      expect(notificationsSupported()).toBe(true);
      expect(await requestNotificationPermission()).toBe("granted");
      expect(request).toHaveBeenCalledTimes(1);

      // Once granted or denied, requestPermission isn't called again.
      FakeNotification.permission = "granted";
      expect(await requestNotificationPermission()).toBe("granted");
      FakeNotification.permission = "denied";
      expect(await requestNotificationPermission()).toBe("denied");
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("handles requestPermission rejection and missing requestPermission safely", async () => {
    class RejectNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = vi.fn(async () => {
        throw new Error("blocked");
      });
    }
    vi.stubGlobal("Notification", RejectNotification);
    try {
      expect(await requestNotificationPermission()).toBe("default");
    } finally {
      vi.unstubAllGlobals();
    }
    class NoRequestNotification {
      static permission: NotificationPermission = "default";
    }
    vi.stubGlobal("Notification", NoRequestNotification);
    try {
      expect(await requestNotificationPermission()).toBe("default");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("sends notifications only when granted, passing title/body/tag and never throwing", () => {
    const shown: Array<{ title: string; options?: { body?: string; tag?: string } }> = [];
    class FakeNotification {
      static permission: NotificationPermission = "denied";
      constructor(title: string, options?: { body?: string; tag?: string }) {
        shown.push({ title, options });
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
    try {
      expect(sendBrowserNotification("Maya mentioned you", "hi @alex", "m-1")).toBe(false);
      FakeNotification.permission = "granted";
      expect(sendBrowserNotification("Maya mentioned you", "hi @alex", "m-1")).toBe(true);
      expect(shown).toEqual([
        { title: "Maya mentioned you", options: { body: "hi @alex", tag: "m-1" } },
      ]);
      expect(sendBrowserNotification("Whisper", "psst")).toBe(true);
      expect(shown.at(-1)).toEqual({ title: "Whisper", options: { body: "psst" } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
