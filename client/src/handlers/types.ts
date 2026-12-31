import type { ServerFrame } from "../wire";
import type { Connection } from "../connection";
import type { ClientState } from "../state";
import type { OfficeUiController } from "../runtime/office-ui-controller";
import type { OfficeScene } from "../runtime/office-scene";
import type { Room } from "../map";
import type { Media } from "../media";
import { hexToGlow, hslToHex } from "../colors";
import { overlayBridge } from "../app/overlay-bridge";

export interface MapUpdateInfo {
  mapId: string;
  mapRev: number;
  mapRef: string;
  fixturesRef: string;
}

export interface AppDeps {
  state: ClientState;
  conn: Connection;
  scene: OfficeScene;
  hud: OfficeUiController;
  media: Media;
  rooms: Room[];
  onMapUpdate?: (info: MapUpdateInfo) => void;
}

export type FrameHandlerMap = {
  [K in ServerFrame["t"]]?: (app: AppDeps, frame: Extract<ServerFrame, { t: K }>) => void;
};

export function voiceRing(on: boolean, hue?: string): void {
  const glow = hue ? hexToGlow(hslToHex(hue)) : undefined;
  overlayBridge.setVoiceRing(on, glow);
}

export function inAnyConversation(state: ClientState): boolean {
  return (state.scopeOf.get(state.meId ?? "")?.size ?? 0) > 0;
}

export function refreshPresenceHud(hud: OfficeUiController): void {
  hud.renderDots();
  hud.renderPlaques();
  hud.regionSign();
}

export function popMotion(state: ClientState, id: string, x: number, y: number): "walk" | "stand" {
  const prev = state.lastMotionPos.get(id);
  state.lastMotionPos.set(id, { x, y });
  return prev ? (Math.hypot(x - prev.x, y - prev.y) > 3 ? "walk" : "stand") : "stand";
}
