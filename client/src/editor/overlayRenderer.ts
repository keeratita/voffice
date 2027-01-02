// Pure Canvas2D overlay drawing for the lazy Map Editor: rooms/regions,
// nav heat map, compiled collision, fixtures/doors/actors/seats, selection,
// diagnostic focus, drag ghost + snap guides and the Walktest marker.

import type { LayoutSpecV3 } from "../map/compiler/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { EDITOR_LABELS } from "./editor-messages";

type OverlayRect = { x: number; y: number; w: number; h: number };

export interface EditorOverlaySelection {
  kind: string;
  id?: string;
}

export interface EditorOverlayState {
  width: number;
  height: number;
  spec: LayoutSpecV3;
  fixtures: LayoutFixtures | null;
  walls: readonly number[][];
  solids: readonly number[][];
  nav: { nx: number; ny: number; cells: Uint8Array } | null;
  showCollision: boolean;
  showNav: boolean;
  showSeats: boolean;
  showRegions: boolean;
  selected: EditorOverlaySelection | null;
  selectedPropId: string | null;
  highlight: OverlayRect | null;
  ghost: OverlayRect | null;
  walkActive: boolean;
  walk: { x: number; y: number; seated: unknown } | null;
}

const BUILD_COLORS: Record<string, string> = {
  ground: "#C9973E",
  tabletop: "#3B5BDB",
  wall: "#5C4F40",
  actor: "#7C9A6D",
};

export function drawEditorOverlay(
  ctx: CanvasRenderingContext2D,
  state: EditorOverlayState
): void {
  const { width: w, height: h, spec } = state;
  const fixtures = state.fixtures;
    const lw = Math.max(1.5, w / 720);
    const font = Math.max(10, Math.round(w / 160));

    // 16px/coarse guide grid (sparse for full-map fits).
    const step = w > 1600 ? 160 : 32;
    ctx.strokeStyle = "rgba(247, 239, 223, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Floors / room bounds.
    for (const room of spec.rooms) {
      ctx.fillStyle = "rgba(247, 239, 223, 0.06)";
      ctx.fillRect(room.x, room.y, room.w, room.h);
      ctx.strokeStyle = "rgba(201, 151, 62, 0.8)";
      ctx.lineWidth = lw;
      ctx.strokeRect(room.x, room.y, room.w, room.h);
      ctx.fillStyle = "rgba(247, 239, 223, 0.9)";
      ctx.font = `${font}px "Bitcount Prop Single", "Chakra Petch", monospace`;
      ctx.fillText(room.id, Math.round(room.x + 6), Math.round(room.y + font + 4));
    }

    // Open regions.
    if (state.showRegions)
      for (const region of spec.openRegions ?? []) {
        ctx.fillStyle = "rgba(124, 154, 109, 0.16)";
        ctx.fillRect(region.rect.x, region.rect.y, region.rect.w, region.rect.h);
        ctx.strokeStyle = "#7C9A6D";
        ctx.lineWidth = lw;
        ctx.strokeRect(region.rect.x, region.rect.y, region.rect.w, region.rect.h);
        ctx.fillStyle = "rgba(247, 239, 223, 0.9)";
        ctx.font = `${Math.max(9, font - 2)}px "Bitcount Prop Single", "Chakra Petch", monospace`;
        ctx.fillText(
          region.name ?? region.id,
          Math.round(region.rect.x + 6),
          Math.round(region.rect.y + font + 2)
        );
      }

    // Toggleable nav heat map (free cells) under collision/prop overlays.
    if (state.showNav && state.nav) {
      const { nx, ny, cells } = state.nav;
      const csW = w / nx;
      const csH = h / ny;
      const rw = csW - 0.5;
      const rh = csH - 0.5;
      ctx.fillStyle = "rgba(59, 91, 219, 0.16)";
      ctx.beginPath();
      for (let gy = 0; gy < ny; gy++) {
        const y = gy * csH;
        const rowOff = gy * nx;
        for (let gx = 0; gx < nx; gx++) {
          if (cells[rowOff + gx] === 0) {
            ctx.rect(gx * csW, y, rw, rh);
          }
        }
      }
      ctx.fill();
    }

    // Collision walls / solids from compiled golden (toggleable).
    if (state.showCollision) {
      ctx.fillStyle = "rgba(42, 33, 24, 0.62)";
      for (const wall of state.walls) {
        ctx.fillRect(wall[0], wall[1], wall[2], wall[3]);
      }
      ctx.fillStyle = "rgba(226, 103, 63, 0.3)";
      for (const solid of state.solids) {
        ctx.fillRect(solid[0], solid[1], solid[2], solid[3]);
      }
    }

    // Fixture props + doors + actors.
    if (fixtures) {
      for (const prop of fixtures.props) {
        const color = BUILD_COLORS[prop.surface] ?? "#F7EFDF";
        ctx.strokeStyle = color;
        ctx.lineWidth = lw;
        ctx.strokeRect(prop.rect.x, prop.rect.y, prop.rect.w, prop.rect.h);
        if (prop.surface === "ground") {
          ctx.fillStyle = "rgba(201, 151, 62, 0.2)";
          ctx.fillRect(prop.rect.x, prop.rect.y, prop.rect.w, prop.rect.h);
        }
        if (prop.id === (state.selectedPropId ?? undefined)) {
          ctx.strokeStyle = "#F7EFDF";
          ctx.lineWidth = lw * 2.2;
          ctx.strokeRect(prop.rect.x - 2, prop.rect.y - 2, prop.rect.w + 4, prop.rect.h + 4);
        }
      }
      for (const actor of fixtures.actors ?? []) {
        ctx.beginPath();
        ctx.arc(actor.x, actor.y, Math.max(8, lw * 5), 0, Math.PI * 2);
        ctx.fillStyle = "rgba(124, 154, 109, 0.75)";
        ctx.fill();
        ctx.strokeStyle = "#F7EFDF";
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      for (const door of fixtures.doors) {
        const horizontal = door.side === "north" || door.side === "south";
        const x = Math.min(door.gap.x0, door.gap.x1);
        const y = Math.min(door.gap.y0, door.gap.y1);
        const dw = Math.max(4, Math.abs(door.gap.x1 - door.gap.x0));
        const dh = Math.max(4, Math.abs(door.gap.y1 - door.gap.y0));
        ctx.fillStyle = "rgba(217, 172, 88, 0.5)";
        if (horizontal) ctx.fillRect(x, y - 4, dw, dh + 8);
        else ctx.fillRect(x - 4, y, dw + 8, dh);
        ctx.strokeStyle = "#D9AC58";
        ctx.lineWidth = lw;
        ctx.strokeRect(x, y, dw, dh);
      }
      const spawn = fixtures.spawn;
      if (spawn) {
        ctx.beginPath();
        ctx.arc(spawn.x, spawn.y, Math.max(10, lw * 6), 0, Math.PI * 2);
        ctx.strokeStyle = "#C9973E";
        ctx.lineWidth = lw * 1.5;
        ctx.stroke();
        ctx.fillStyle = "#F7EFDF";
        ctx.font = `${font}px "Bitcount Prop Single", "Chakra Petch", monospace`;
        ctx.fillText(EDITOR_LABELS.overlay.spawn, Math.round(spawn.x + 14), Math.round(spawn.y + 4));
      }
      for (const st of fixtures.starts ?? []) {
        if (fixtures.spawn && st.id === fixtures.spawn.id) continue;
        ctx.beginPath();
        ctx.arc(st.x, st.y, Math.max(8, lw * 5), 0, Math.PI * 2);
        ctx.strokeStyle = "#7C9A6D";
        ctx.lineWidth = lw * 1.5;
        ctx.stroke();
        ctx.fillStyle = "rgba(247, 239, 223, 0.9)";
        ctx.font = `${Math.max(9, font - 2)}px "Bitcount Prop Single", "Chakra Petch", monospace`;
        ctx.fillText(EDITOR_LABELS.overlay.start, Math.round(st.x + 12), Math.round(st.y + 4));
      }
    }

    // Seat pivots + stand engagement rings.
    if (state.showSeats && fixtures?.seats) {
      for (const seat of fixtures.seats) {
        ctx.strokeStyle = "rgba(124, 154, 109, 0.9)";
        ctx.fillStyle = "rgba(124, 154, 109, 0.35)";
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.arc(seat.sx, seat.sy, Math.max(4, lw * 2.4), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(seat.standX, seat.standY, Math.max(5, seat.sitR), 0, Math.PI * 2);
        ctx.setLineDash([lw * 2, lw * 2]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(seat.sx, seat.sy);
        ctx.lineTo(seat.standX, seat.standY);
        ctx.stroke();
      }
    }

    // Region/wall selections.
    const sel = state.selected;
    if (sel) {
      ctx.strokeStyle = "#7C9A6D";
      ctx.lineWidth = lw * 2;
      ctx.setLineDash([lw * 3, lw * 2]);
      if (sel.kind === "room") {
        const r = spec.rooms.find((x) => x.id === sel.id);
        if (r) ctx.strokeRect(r.x - 2, r.y - 2, r.w + 4, r.h + 4);
      } else if (sel.kind === "region") {
        const r = spec.openRegions?.find((x) => x.id === sel.id);
        if (r) ctx.strokeRect(r.rect.x - 2, r.rect.y - 2, r.rect.w + 4, r.rect.h + 4);
      } else if (sel.kind === "wall") {
        const r = spec.walls?.find((w) => w.id === sel.id);
        if (r) ctx.strokeRect(r.x - 2, r.y - 2, r.w + 4, r.h + 4);
      } else if (sel.kind === "prop") {
        const prop = spec.props.find((p) => p.id === sel.id);
        if (prop) {
          ctx.setLineDash([]);
          ctx.strokeStyle = "#F7EFDF";
          ctx.lineWidth = lw * 2;
          ctx.beginPath();
          if (typeof prop.x === "number" && typeof prop.y === "number") {
            ctx.arc(prop.x, prop.y, Math.max(14, lw * 8), 0, Math.PI * 2);
          }
          ctx.stroke();
        }
      }
      ctx.setLineDash([]);
    }

    // Diagnostic focus highlight.
    const focus = state.highlight;
    if (focus) {
      ctx.fillStyle = "rgba(226, 103, 63, 0.25)";
      ctx.fillRect(focus.x, focus.y, focus.w, focus.h);
      ctx.strokeStyle = "#E2673F";
      ctx.lineWidth = lw * 2;
      ctx.strokeRect(focus.x, focus.y, focus.w, focus.h);
    }

    // Drag ghost preview.
    if (state.ghost) {
      ctx.fillStyle =
        state.ghost.w >= w * 0.4 ? "rgba(226, 103, 63, 0.25)" : "rgba(217, 172, 88, 0.22)";
      ctx.fillRect(state.ghost.x, state.ghost.y, state.ghost.w, state.ghost.h);
      ctx.strokeStyle = "#D9AC58";
      ctx.lineWidth = lw * 1.5;
      ctx.strokeRect(state.ghost.x, state.ghost.y, state.ghost.w, state.ghost.h);
      // Snap guides.
      ctx.strokeStyle = "rgba(247, 239, 223, 0.55)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(state.ghost.x, 0);
      ctx.lineTo(state.ghost.x, h);
      ctx.moveTo(state.ghost.x + state.ghost.w, 0);
      ctx.lineTo(state.ghost.x + state.ghost.w, h);
      ctx.moveTo(0, state.ghost.y);
      ctx.lineTo(w, state.ghost.y);
      ctx.moveTo(0, state.ghost.y + state.ghost.h);
      ctx.lineTo(w, state.ghost.y + state.ghost.h);
      ctx.stroke();
    }

    // Walktest marker.
    const ctrl = state.walk;
    if (state.walkActive && ctrl) {
      const cx = Math.round(ctrl.x);
      const cy = Math.round(ctrl.y);
      ctx.beginPath();
      ctx.arc(cx, cy - 6, Math.max(10, lw * 6), 0, Math.PI * 2);
      ctx.fillStyle = ctrl.seated ? "#7C9A6D" : "#C9973E";
      ctx.fill();
      ctx.strokeStyle = "#F7EFDF";
      ctx.lineWidth = lw * 1.5;
      ctx.stroke();
      ctx.fillStyle = "#1B2735";
      ctx.font = `${Math.max(9, font - 2)}px "Bitcount Prop Single", "Chakra Petch", monospace`;
      ctx.fillText(EDITOR_LABELS.overlay.walkMarker, cx - Math.max(4, font * 0.3), cy - 2);
    }

}
