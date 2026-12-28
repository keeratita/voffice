// Shared scene contracts/helpers extracted from the Phaser host scene.

import type { CanvasSprite } from "./canvas-stage";
import { packToken } from "../map/stack";
import type { LayoutFixtures, SeatFixture, WorldBakedImages } from "../map/stack";
import type { CharacterLook } from "../map/character/catalog";
import type { CharacterController } from "../map/stack/characterController";
import type {
  CharacterAtlas,
  CharacterDir,
  CharacterPoseInput,
  MutableCharacterRenderSpec,
} from "../map/stack/characterCompositor";
import type { ClientState } from "../state";

export const ZOOM_SNAP_MS = 360;
export const TAG_GAP = 8;
export const SETTLE_MS = 300;
/** Stage clear depth (-1e9) threshold for empty prop z-buffer pixels. */
export const EMPTY_Z_LIMIT = -1e8;
export const CHAR_W = 32;
export const CHAR_H = 46;

export type WireFacing = "right" | "left";

export interface OfficeWorldAssets {
  fixtures: LayoutFixtures;
  worldImages: WorldBakedImages;
  characterAtlas: CharacterAtlas;
}

export interface OfficeHooks {
  state: ClientState;
  onMove(x: number, y: number, dir: WireFacing, run: boolean): void;
  onSettled(x: number, y: number): void;
  toast(text: string, hue: string): void;
  onRunHomeStart(): void;
  onRunHomeEnd(): void;
  openAvMenu(id: string): void;
  /** First pointer interaction with the world (dismisses the onboarding hint). */
  onInteract?(): void;
  /** Polite live-region cue for sit/stand changes (optional in tests). */
  characterCue?(text: string): void;
  /** Re-evaluate zone/occupancy/mic-lock cues after local movement (optional in tests). */
  regionSign?(): void;
  /** Hovered region id under the pointer (plaque reveal; null when off-room/left). */
  hoverRegion?(regionId: string | null): void;
  /** Local seat transition (null = stood up) sent as a seat move frame. */
  onSeat?(seatId: string | null, x: number, y: number, dir: WireFacing, run: boolean): void;
}

export interface OfficePick {
  kind: "character" | "npc" | "prop";
  /** Stable tooltip id (`character` for the local Character). */
  id: string;
  /** Human object/character name. */
  name: string;
  depth: number;
  participantId?: string;
  isLocal?: boolean;
}

export interface RemoteState {
  /** Authoritative target (from presence frames). */
  targetX: number;
  targetY: number;
  /** Displayed, interpolated position fed to the renderer/picker. */
  x: number;
  y: number;
  dir: CharacterDir;
  moving: boolean;
  running: boolean;
  walkPhase: number;
  /** Remote seated seat (null = standing/walking). */
  seat: SeatFixture | null;
}

export interface CharacterView {
  id: string;
  name: string;
  hue: string;
  look: CharacterLook;
  lookKey: string;
  style: string;
  isLocal: boolean;
  controller: CharacterController | null;
  remote: RemoteState | null;
  sprite: CanvasSprite;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  tag: HTMLDivElement;
  ring: HTMLDivElement;
  micBadge: HTMLElement;
  shareBadge: HTMLElement;
  wireDir: WireFacing;
  spec: MutableCharacterRenderSpec;
  pose: CharacterPoseInput;
  lastSeen: number;
  mic: boolean;
  share: boolean;
  culled: boolean;
  dirtyWhileCulled: boolean;
  ringSize: number;
}

export const ICON_MIC = '<svg viewBox="0 0 24 24" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/></svg>';
export const ICON_MIC_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M3 3 21 21"/></svg>';
export const ICON_SHARE = '<svg viewBox="0 0 24 24" fill="none" stroke-width="3" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true"><rect x="4" y="6" width="16" height="11" rx="1"/><path d="M12 2.5 9.2 5.7h5.6z"/></svg>';

export const PROP_NAMES: Record<string, string> = {
  desk: "a desk",
  chair: "a chair",
  plant_small: "a small plant",
  plant_large: "a large plant",
  floor_lamp: "a floor lamp",
  cabinet: "a cabinet",
  bookshelf: "a bookshelf",
  monitor: "a monitor",
  keyboard: "a keyboard",
  mug: "a mug",
  paper: "a sheet of paper",
  long_table: "a long table",
  meeting_table: "a meeting table",
  sofa: "a sofa",
  armchair: "an armchair",
  coffee_table: "a coffee table",
  counter_bar: "the coffee bar",
  bar_return: "the bar return",
  bar_stool: "a bar stool",
  communal_table: "a communal table",
  communal_bench: "a communal bench",
  bistro_table: "a bistro table",
  side_table: "a side table",
  high_table: "a high table",
  garden_bench: "a garden bench",
  fountain: "a fountain",
  reception_desk: "the reception desk",
  sleeping_cat: "a sleeping cat",
  ficus_tree: "a ficus tree",
  topiary_tree: "a topiary tree",
  coffee_cart: "the coffee cart",
  menu_easel: "a menu easel",
  pastry_case: "a pastry case",
  coffee_machine: "the espresso machine",
  cash_register: "a cash register",
  low_coffee_station: "a coffee station",
  retro_fridge: "a retro fridge",
  vending_machine: "a vending machine",
  bench_tree: "a tree",
};

export function hexFromToken(token: Parameters<typeof packToken>[0]): number {
  const packed = packToken(token);
  return packed & 0xffffff;
}

/** Resolve whether an entity id is the local Character pick key. */
export function characterPickId(isLocal: boolean, id: string): string {
  return isLocal ? "character" : id;
}

