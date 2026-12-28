// Push-to-talk hold key: Space transmits only while held and is ignored
// while the user is typing, composing IME input, or holding a modifier.

import { isTyping } from "./dom";

export const PUSH_TO_TALK_CODE = "Space";
export const PUSH_TO_TALK_KEY_LABEL = "Space";

export interface PushToTalkMedia {
  preferences: { pttEnabled: boolean };
  pressPushToTalk(): Promise<void>;
  releasePushToTalk(): Promise<void>;
}

export interface PushToTalkEnvironment {
  window?: {
    addEventListener(type: string, listener: EventListener): void;
    removeEventListener(type: string, listener: EventListener): void;
  };
  document?: Pick<Document, "activeElement">;
  isTyping?: () => boolean;
}

export function shouldStartPushToTalk(
  event: Pick<
    KeyboardEvent,
    "code" | "repeat" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "isComposing"
  >,
  editing: boolean
): boolean {
  if (editing) return false;
  if (event.code !== PUSH_TO_TALK_CODE) return false;
  if (event.repeat || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.isComposing) return false;
  return true;
}

function activeIsEditing(doc: Pick<Document, "activeElement"> | undefined, typing: () => boolean) {
  if (typing()) return true;
  const active = doc?.activeElement as HTMLElement | null | undefined;
  if (!active) return false;
  if (active.isContentEditable) return true;
  const tag = active.tagName?.toUpperCase() ?? "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "OPTION";
}

/** Bind the hold-Space push-to-talk listener; returns the disposer. */
export function installPushToTalk(
  media: PushToTalkMedia,
  env: PushToTalkEnvironment = {}
): () => void {
  const win =
    env.window ?? (typeof window !== "undefined" ? (window as unknown as PushToTalkEnvironment["window"]) : undefined);
  if (!win) return () => {};
  const doc = env.document ?? (typeof document !== "undefined" ? document : undefined);
  const typing = env.isTyping ?? isTyping;
  let held = false;

  const onKeyDown = (event: Event): void => {
    const e = event as KeyboardEvent;
    if (!media.preferences.pttEnabled) return;
    if (!shouldStartPushToTalk(e, activeIsEditing(doc, typing))) return;
    e.preventDefault();
    if (held) return;
    held = true;
    void media.pressPushToTalk();
  };

  const onKeyUp = (event: Event): void => {
    if (!held) return;
    const e = event as KeyboardEvent;
    if (e.code !== PUSH_TO_TALK_CODE) return;
    held = false;
    void media.releasePushToTalk();
  };

  const onBlur = (): void => {
    if (!held) return;
    held = false;
    void media.releasePushToTalk();
  };

  win.addEventListener("keydown", onKeyDown);
  win.addEventListener("keyup", onKeyUp);
  win.addEventListener("blur", onBlur);
  return () => {
    win.removeEventListener("keydown", onKeyDown);
    win.removeEventListener("keyup", onKeyUp);
    win.removeEventListener("blur", onBlur);
    if (held) {
      held = false;
      void media.releasePushToTalk();
    }
  };
}
