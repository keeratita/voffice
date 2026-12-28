// Browser Notification helpers: feature detection + opt-in permission
// request, kept pure enough for Node unit tests via global Notification stubs.

export type NotificationState = NotificationPermission | "unsupported";

export interface BrowserNotificationOptions {
  body?: string;
  tag?: string;
}

type NotificationCtor = {
  permission: NotificationPermission;
  requestPermission?: () => Promise<NotificationPermission>;
  new (title: string, options?: BrowserNotificationOptions): unknown;
};

function notificationCtor(): NotificationCtor | null {
  const ctor = (globalThis as { Notification?: NotificationCtor }).Notification;
  return typeof ctor === "function" ? ctor : null;
}

export function notificationPermission(): NotificationState {
  const ctor = notificationCtor();
  if (!ctor) return "unsupported";
  return typeof ctor.permission === "string" ? ctor.permission : "default";
}

export function notificationsSupported(): boolean {
  return notificationPermission() !== "unsupported";
}

export async function requestNotificationPermission(): Promise<NotificationState> {
  const ctor = notificationCtor();
  if (!ctor) return "unsupported";
  if (ctor.permission === "granted" || ctor.permission === "denied") return ctor.permission;
  if (typeof ctor.requestPermission !== "function") return ctor.permission;
  try {
    return await ctor.requestPermission();
  } catch {
    return notificationPermission();
  }
}

/** Show one browser notification when supported + granted; never throws. */
export function sendBrowserNotification(
  title: string,
  body: string,
  tag?: string
): boolean {
  const ctor = notificationCtor();
  if (!ctor || ctor.permission !== "granted") return false;
  try {
    new ctor(title, tag ? { body, tag } : { body });
    return true;
  } catch {
    return false;
  }
}
