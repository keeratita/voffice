import type { FrameHandlerMap } from "./types";

export const podHandlers: FrameHandlerMap = {
  claims: ({ hud }, f) => {
    hud.onClaims(f.list, f.mine);
  },
  "pod-decor": ({ hud }, f) => {
    hud.onPodDecor(f.region, f.rev, f.decor ?? null);
  },
  "pod-decor-sync": ({ hud }, f) => {
    hud.onPodDecorSync(f.pods);
  },
  "knock-out": ({ hud }, f) => {
    if (!f.region || !f.from || !f.username || !f.name || !f.hue) return;
    hud.onPodKnock({
      region: f.region,
      from: f.from,
      username: f.username,
      name: f.name,
      hue: f.hue,
    });
  },
  "knock-result": ({ hud }, f) => {
    if (!f.region || typeof f.accepted !== "boolean" || typeof f.by !== "string") return;
    hud.onKnockResult({ region: f.region, accepted: f.accepted, by: f.by });
  },
};
