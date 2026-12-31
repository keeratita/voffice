// Wire frame → domain handler registry: single inbound dispatch path.

import type { ServerFrame } from "./wire";
import type { AppDeps, FrameHandlerMap, MapUpdateInfo } from "./handlers/types";
import { presenceHandlers } from "./handlers/presenceHandlers";
import { chatHandlers } from "./handlers/chatHandlers";
import { podHandlers } from "./handlers/podHandlers";
import { mediaHandlers } from "./handlers/mediaHandlers";
import { governanceHandlers } from "./handlers/governanceHandlers";

export type { AppDeps, MapUpdateInfo };

const HANDLERS: FrameHandlerMap = {
  ...presenceHandlers,
  ...chatHandlers,
  ...podHandlers,
  ...mediaHandlers,
  ...governanceHandlers,
};

export function dispatchFrame(app: AppDeps, f: ServerFrame): void {
  const handler = HANDLERS[f.t] as ((deps: AppDeps, frame: ServerFrame) => void) | undefined;
  if (handler) handler(app, f);
}

/** A remote avatar in motion whose presence has been quiet for `settleMs` has settled. */
export function settleDue(
  now: number,
  lastSeen: number,
  motion: "walk" | "stand",
  settleMs: number
): boolean {
  return motion === "walk" && now - lastSeen > settleMs;
}
