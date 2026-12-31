import { APP_TOASTS } from "../connectionMessages";
import { chime } from "../audio";
import { isDoNotDisturb } from "../presence";
import type { FrameHandlerMap } from "./types";

export const governanceHandlers: FrameHandlerMap = {
  roles: ({ hud }, f) => {
    if (!Array.isArray(f.rows)) return;
    const rows: Array<{ username: string; name: string; hue: string }> = [];
    for (const row of f.rows) {
      if (!row || !row.username || row.username.length > 64) continue;
      const name = row.name && row.name.length <= 64 ? row.name : row.username;
      const hue = row.hue && row.hue.length <= 64 ? row.hue : "";
      if (rows.some((x) => x.username === row.username)) continue;
      rows.push({ username: row.username, name, hue });
      if (rows.length >= 256) break;
    }
    hud.onRoles(rows);
  },
  moderation: ({ hud }, f) => {
    const muted = f.muted === true;
    const timeoutMs =
      typeof f.timeoutMs === "number" && Number.isFinite(f.timeoutMs) && f.timeoutMs > 0
        ? Math.floor(f.timeoutMs)
        : 0;
    const roomTimeouts: Array<{ region: string; timeoutMs: number }> = [];
    if (Array.isArray(f.roomTimeouts)) {
      for (const row of f.roomTimeouts) {
        if (
          !row ||
          !row.region ||
          row.region.length > 64 ||
          typeof row.timeoutMs !== "number" ||
          !Number.isFinite(row.timeoutMs) ||
          row.timeoutMs <= 0
        ) {
          continue;
        }
        if (roomTimeouts.some((x) => x.region === row.region)) continue;
        roomTimeouts.push({ region: row.region, timeoutMs: Math.floor(row.timeoutMs) });
        if (roomTimeouts.length >= 64) break;
      }
    }
    hud.onModerationState({ muted, timeoutMs, roomTimeouts });
  },
  poke: ({ state, media, scene, hud }, f) => {
    if (typeof f.name !== "string" || typeof f.hue !== "string") return;
    if (isDoNotDisturb(state.meStatus)) return;
    if (media.preferences.chimeEnabled) chime(false);
    if (state.meId) {
      const tag = scene.avatarTag(state.meId);
      if (tag) {
        tag.classList.remove("nudged");
        requestAnimationFrame(() => {
          tag.classList.add("nudged");
          setTimeout(() => tag.classList.remove("nudged"), 600);
        });
      }
    }
    hud.toast(APP_TOASTS.pokedYou(f.name), f.hue);
  },
  bans: ({ hud }, f) => {
    hud.onBans(f.rows);
  },
  error: ({ hud }, f) => {
    hud.onError(f);
  },
};
