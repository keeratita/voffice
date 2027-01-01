import { APP_TOASTS } from "../connectionMessages";
import { MEDIA_ERRORS } from "../mediaMessages";
import { PALETTE } from "../colors";
import type { FrameHandlerMap } from "./types";

export const mediaHandlers: FrameHandlerMap = {
  stage: ({ state, hud }, f) => {
    if (!f.region) return;
    if (!f.active) {
      state.stage = null;
    } else {
      const cleanIds = (raw?: readonly string[]): string[] => {
        if (!Array.isArray(raw)) return [];
        const ids: string[] = [];
        for (const item of raw) {
          if (typeof item !== "string" || item.length === 0 || item.length > 64) continue;
          if (ids.includes(item)) continue;
          ids.push(item);
          if (ids.length >= 64) break;
        }
        return ids;
      };
      const maxSpeakers =
        typeof f.max_speakers === "number" && Number.isFinite(f.max_speakers)
          ? Math.max(1, Math.min(32, Math.floor(f.max_speakers)))
          : 3;
      state.stage = {
        region: f.region,
        active: true,
        speakers: cleanIds(f.speakers),
        queue: cleanIds(f.queue),
        maxSpeakers,
      };
    }
    hud.syncSelfCard?.();
  },
  "share-event": ({ hud }, f) => {
    const kind =
      f.kind === "prompt" ||
      f.kind === "closed" ||
      f.kind === "approved" ||
      f.kind === "denied" ||
      f.kind === "handed_over" ||
      f.kind === "ended"
        ? f.kind
        : null;
    if (!kind || !f.requester || f.requester.length > 64) return;
    const name = f.name && f.name.length <= 64 ? f.name : "";
    const hue = f.hue && f.hue.length <= 64 ? f.hue : "";
    hud.onShareEvent?.({ kind, requester: f.requester, name, hue });
  },
  offer: ({ media, hud }, f) => {
    void media.onOffer(f).catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
  },
  answer: ({ media, hud }, f) => {
    void media.onAnswer(f).catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
  },
  ice: ({ media, hud }, f) => {
    void media
      .onIce({ from: f.from, target: f.target, candidate: f.candidate ?? "" })
      .catch(() => hud.toast(APP_TOASTS.mediaNegotiationHiccup, PALETTE.brass));
  },
  "sfu-grant": ({ media, hud }, f) => {
    void media.applySfuGrant(f).catch(() => hud.toast(MEDIA_ERRORS.sfuUnavailable, PALETTE.brass));
  },
};
