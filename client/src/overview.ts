// Zoomed-out overview mode: below 100% zoom the map shows a schematic
// floor-plan and people render as small circular avatars instead of sprites.
// In-call groups in the same logical Region cluster into a row of overlapping
// circles under one shared name tag; Regions with an active call or a claim
// get a blue outline. All elements are fixed-screen-size DOM (positioned
// through the camera's world→screen transform) and are pooled across frames.

import type { ClientState, Participant } from "./state";
import type { Region } from "./map";
import { regionDisplayName, regionOf } from "./map";
import { contrastRatio, hexToRgb, hslToHex, PALETTE, rgbToHex } from "./colors";
import { OVERVIEW_LABELS } from "./connectionMessages";

/** Two-character avatar initials: uppercase first, then slice so expanding
 * Unicode cases (`ß` → `SS`) can never exceed the two-glyph contract. */
export function avatarInitials(name: string): string {
  const chars = Array.from(name.trim().toUpperCase());
  if (chars.length === 0) return "?";
  return chars.slice(0, 2).join("");
}

/** Self-pin SVG geometry: one closed teardrop outline (circle r=18 + tangent
 * tail to apex at y=44) whose 2px stroke yields a continuous 1px outer ring.
 * The stroke-rounded tip finishes at y=45, so both the overview anchor pin
 * and the rotating off-screen locator share the same crisp unified shape. */
export const SELF_PIN_VIEWBOX = "0 0 38 45";
export const SELF_PIN_PATH = "M 6.509 31.96 A 18 18 0 1 1 31.491 31.96 L 19 44 Z";

export interface OverviewHooks {
  state: ClientState;
  /** Active logical Regions (walled rooms + wall-less open areas). */
  regions: Region[];
  worldToScreen(wx: number, wy: number, out?: { x: number; y: number }): { x: number; y: number };
  zoom(): number;
  onCircleClick(id: string): void;
  onWheel(deltaY: number, clientX: number, clientY: number): void;
}

/// Avatar circle diameter (screen px) and the center-to-center offset between
/// overlapping circles in a cluster row (~40% overlap at 28px).
const CIRCLE = 28;
const STEP = 17;
/// Screen-space gap between a tag's bottom edge and the row/circle top.
const TAG_GAP = 7;
/// Cluster-tag pool key for the open floor (regionOf === null).
const FLOOR_KEY = "open-floor";
const LOCK = "🔒";

interface CircleView {
  el: HTMLDivElement;
  labelEl: HTMLSpanElement;
  bg: string;
  hueHex: string;
  initial: string;
  label: string;
  isSelf: boolean | null;
  sharing: boolean;
  aria: string;
  title: string;
  x: number;
  y: number;
}

interface RegionLabelView {
  el: HTMLDivElement;
  measured: boolean;
  width: number;
  visible: boolean;
  x: number;
  y: number;
}

/// Text + background colors for the circle's initial, chosen so the pair
/// passes WCAG AA (4.5:1 — 13px bold is not large text). Ink on light
/// hues, paper on dark ones; mid hues where neither passes get a darkened
/// circle background until paper passes (the senderLabelColor pattern).
export function circleColors(hueHex: string): { color: string; bg: string } {
  if (contrastRatio(PALETTE.ink, hueHex) >= 4.5) return { color: PALETTE.ink, bg: hueHex };
  if (contrastRatio(PALETTE.paper, hueHex) >= 4.5) return { color: PALETTE.paper, bg: hueHex };
  let { r, g, b } = hexToRgb(hueHex);
  for (let i = 0; i < 40; i++) {
    r *= 0.82;
    g *= 0.82;
    b *= 0.82;
    if (contrastRatio(PALETTE.paper, rgbToHex(r, g, b)) >= 4.5) break;
  }
  return { color: PALETTE.paper, bg: rgbToHex(r, g, b) };
}

interface TagView {
  el: HTMLDivElement;
  lockEl: HTMLSpanElement;
  nmEl: HTMLSpanElement;
  plusEl: HTMLSpanElement;
  sig: string; // last applied content signature — text only changes on it
  x: number;
  y: number;
}

interface ZoneView {
  el: HTMLDivElement;
  sig: string;
}

interface GroupBucket {
  region: Region | null;
  people: Participant[];
}

interface TargetPoint {
  x: number;
  y: number;
}

export class OverviewLayer {
  private readonly hooks: OverviewHooks;
  private readonly root: HTMLDivElement;
  private readonly circles = new Map<string, CircleView>();
  private readonly soloTags = new Map<string, TagView>();
  private readonly clusterTags = new Map<string, TagView>();
  private readonly zones = new Map<string, ZoneView>();
  private readonly shareBadges = new Map<string, HTMLDivElement>();
  /** Regions currently containing a participant with p.share === true. */
  private readonly sharingZones = new Set<string>();
  private readonly regionLabels = new Map<string, RegionLabelView>();
  // Reusable per-frame scratch (hot path runs at 60 Hz): groups, targets,
  // active-zone/cluster/solo sets and screen points are cleared and refilled.
  private readonly groupMap = new Map<string | null, GroupBucket>();
  private readonly groupPool: GroupBucket[] = [];
  private groupPoolIndex = 0;
  private readonly targetMap = new Map<string, TargetPoint>();
  private readonly activeZones = new Set<string>();
  private readonly activeClusters = new Set<string>();
  private readonly activeSolos = new Set<string>();
  private readonly scratchPoint: TargetPoint = { x: 0, y: 0 };

  constructor(container: HTMLDivElement, hooks: OverviewHooks) {
    this.hooks = hooks;
    const layer = document.createElement("div");
    layer.className = "ov-layer";
    container.appendChild(layer);
    this.root = layer;
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? "" : "none";
  }

  destroy(): void {
    this.root.remove();
    this.circles.clear();
    this.soloTags.clear();
    this.clusterTags.clear();
    this.zones.clear();
    this.shareBadges.clear();
    this.regionLabels.clear();
    this.groupMap.clear();
    this.groupPool.length = 0;
    this.targetMap.clear();
    this.activeZones.clear();
    this.activeClusters.clear();
    this.activeSolos.clear();
  }

  private borrowGroup(region: Region | null): GroupBucket {
    let g = this.groupPool[this.groupPoolIndex];
    if (!g) {
      g = { region, people: [] };
      this.groupPool[this.groupPoolIndex] = g;
    }
    this.groupPoolIndex++;
    g.region = region;
    g.people.length = 0;
    return g;
  }

  update(): void {
    const { state, regions } = this.hooks;
    const worldToScreen = this.hooks.worldToScreen;
    const zoom = this.hooks.zoom();
    const meId = state.meId ?? "";
    const myScope = state.scopeOf.get(meId);

    // In-call: mic open, or in my scope. Group in-call people by the logical
    // Region they stand in (null key = open floor, including café circulation).
    const groups = this.groupMap;
    groups.clear();
    this.groupPoolIndex = 0;
    for (const p of state.participants.values()) {
      if (!p.mic && !p.share && !(myScope?.has(p.id) ?? false)) continue;
      const px = p.id === meId ? state.meX : p.x;
      const py = p.id === meId ? state.meY : p.y;
      const region = regionOf(regions, px, py);
      const key = region ? region.id : null;
      let g = groups.get(key);
      if (!g) {
        g = this.borrowGroup(region);
        groups.set(key, g);
      } else if (g.region !== region) {
        g.region = region;
      }
      g.people.push(p);
    }

    // Blue zones: Regions with 2+ in-call people or that are claimed.
    const activeZones = this.activeZones;
    activeZones.clear();
    for (const region of regions) {
      if (state.claims.has(region.id)) activeZones.add(region.id);
    }
    for (const [key, g] of groups) {
      if (key !== null && g.people.length >= 2) activeZones.add(key);
    }
    // Muted/solo presenters stay discoverable in Overview too —
    // track every Region containing a sharer for the amber share badge.
    const sharingZones = this.sharingZones;
    sharingZones.clear();
    for (const p of state.participants.values()) {
      if (!p.share) continue;
      const px = p.id === meId ? state.meX : p.x;
      const py = p.id === meId ? state.meY : p.y;
      const region = regionOf(regions, px, py);
      if (region) sharingZones.add(region.id);
    }

    // Where each person's circle lands: on the cluster row (centered on the
    // group centroid, in screen space) when their group has 2+, else at
    // their own position. Target points are reused per participant id.
    const targets = this.targetMap;
    for (const id of targets.keys()) {
      if (!state.participants.has(id)) targets.delete(id);
    }
    const point = this.scratchPoint;
    for (const p of state.participants.values()) {
      let t = targets.get(p.id);
      if (!t) {
        t = { x: 0, y: 0 };
        targets.set(p.id, t);
      }
      const px = p.id === meId ? state.meX : p.x;
      const py = p.id === meId ? state.meY : p.y;
      const screen = worldToScreen(px, py, point);
      t.x = screen.x;
      t.y = screen.y;
    }
    for (const g of groups.values()) {
      const n = g.people.length;
      if (n < 2) continue;
      let cx = 0;
      let cy = 0;
      for (const p of g.people) {
        cx += p.id === meId ? state.meX : p.x;
        cy += p.id === meId ? state.meY : p.y;
      }
      const screen = worldToScreen(cx / n, cy / n, point);
      const baseX = screen.x;
      const baseY = screen.y;
      for (let i = 0; i < n; i++) {
        const t = targets.get(g.people[i]!.id)!;
        t.x = baseX + (i - (n - 1) / 2) * STEP;
        t.y = baseY;
      }
    }

    // Circles (pooled by participant id).
    for (const p of state.participants.values()) {
      const pos = targets.get(p.id)!;
      const v = this.circleFor(p);
      const x = Math.round(pos.x);
      const y = Math.round(pos.y);
      if (x !== v.x || y !== v.y) {
        v.x = x;
        v.y = y;
        v.el.style.left = `${x}px`;
        v.el.style.top = `${y}px`;
      }
      v.el.style.display = "";
    }
    for (const [id, v] of this.circles) {
      if (!state.participants.has(id)) {
        v.el.remove();
        this.circles.delete(id);
      }
    }

    // Name tags: cluster tags per room, solo tags per person.
    const activeClusters = this.activeClusters;
    const activeSolos = this.activeSolos;
    activeClusters.clear();
    activeSolos.clear();
    for (const [key, g] of groups) {
      const n = g.people.length;
      const claimed = g.region !== null && state.claims.has(g.region.id);
      if (n === 1) {
        // solo in-call: one circle + a small tag with just their name; blue
        // when their room is a blue zone (claimed)
        const p = g.people[0]!;
        activeSolos.add(p.id);
        const pos = targets.get(p.id)!;
        this.showTag(
          this.tagFor(this.soloTags, p.id),
          pos.x,
          pos.y - CIRCLE / 2 - TAG_GAP,
          claimed,
          claimed,
          g.people,
          1
        );
        continue;
      }
      if (n < 2) continue;
      // the tag sits above the cluster row — the row's span is already in
      // `target` (first/last member), so no second centroid pass
      const first = targets.get(g.people[0]!.id)!;
      const last = targets.get(g.people[n - 1]!.id)!;
      const rowX = (first.x + last.x) / 2;
      // 2+ in-call in a real room is always a blue zone; the open floor has
      // no zone, so its cluster tag stays neutral
      const k = key ?? FLOOR_KEY;
      activeClusters.add(k);
      this.showTag(
        this.tagFor(this.clusterTags, k),
        rowX,
        first.y - CIRCLE / 2 - TAG_GAP,
        key !== null,
        claimed,
        g.people,
        n
      );
    }
    for (const [k, v] of this.clusterTags) if (!activeClusters.has(k)) v.el.style.display = "none";
    for (const [id, v] of this.soloTags) {
      if (!state.participants.has(id)) {
        v.el.remove();
        this.soloTags.delete(id);
      } else if (!activeSolos.has(id)) {
        v.el.style.display = "none";
      }
    }

    // Blue region outlines (pooled by region id, scale with zoom).
    for (const region of regions) {
      const v = this.zoneFor(region.id);
      const sharing = sharingZones.has(region.id);
      v.el.classList.toggle("sharing", sharing);
      if (!activeZones.has(region.id) && !sharing) {
        v.el.style.display = "none";
        continue;
      }
      const screen = worldToScreen(region.x, region.y, point);
      const left = Math.round(screen.x);
      const top = Math.round(screen.y);
      const w = Math.round(region.w * zoom);
      const h = Math.round(region.h * zoom);
      const sig = `${left}|${top}|${w}|${h}`;
      if (sig !== v.sig) {
        v.sig = sig;
        v.el.style.left = `${left}px`;
        v.el.style.top = `${top}px`;
        v.el.style.width = `${w}px`;
        v.el.style.height = `${h}px`;
      }
      v.el.style.display = "";
    }

    // Amber screen-share badge on every Region with a sharer.
    if (true) {
      const box = 22;
      for (const region of regions) {
        let badge = this.shareBadges.get(region.id);
        if (!badge) {
          badge = document.createElement("div");
          badge.className = "ov-share-badge";
          badge.setAttribute("role", "img");
          badge.setAttribute("aria-label", OVERVIEW_LABELS.screenShareActive);
          badge.title = OVERVIEW_LABELS.screenShareActive;
          badge.textContent = "▣";
          badge.style.display = "none";
          this.root.appendChild(badge);
          this.shareBadges.set(region.id, badge);
        }
        if (!sharingZones.has(region.id)) {
          badge.style.display = "none";
          continue;
        }
        const corner = worldToScreen(region.x + region.w, region.y, point);
        badge.style.left = `${Math.round(corner.x - box)}px`;
        badge.style.top = `${Math.round(corner.y - 4)}px`;
        badge.style.display = "";
      }
    }

    // Logical Region labels (pooled; walled + wall-less open Regions).
    for (const region of regions) {
      const v = this.regionLabelFor(region);
      if (!v.measured) {
        const prior = v.el.style.display;
        v.el.style.display = "";
        v.width = v.el.offsetWidth;
        v.measured = true;
        v.el.style.display = prior || "none";
      }
      const cardW = region.w * zoom;
      const cardH = region.h * zoom;
      // Cartographic culling: hide a pill when its card is too narrow/short
      // to hold it legibly at the current zoom/viewport (fixed-screen labels).
      const visible = cardW + 8 >= v.width && cardH >= 12;
      if (visible !== v.visible) {
        v.visible = visible;
        v.el.style.display = visible ? "" : "none";
      }
      if (!visible) continue;
      const screen = worldToScreen(region.x + region.w / 2, region.y + region.h / 2, point);
      const x = Math.round(screen.x);
      const y = Math.round(screen.y);
      if (x !== v.x || y !== v.y) {
        v.x = x;
        v.y = y;
        v.el.style.left = `${x}px`;
        v.el.style.top = `${y}px`;
      }
    }
  }

  private regionLabelFor(region: Region): RegionLabelView {
    let v = this.regionLabels.get(region.id);
    if (!v) {
      const el = document.createElement("div");
      el.className = "ov-region-label";
      el.classList.toggle("open", region.kind === "open");
      el.textContent = regionDisplayName(region);
      el.setAttribute("aria-hidden", "true");
      el.style.display = "none";
      this.root.appendChild(el);
      v = { el, measured: false, width: 0, visible: false, x: NaN, y: NaN };
      this.regionLabels.set(region.id, v);
    }
    return v;
  }

  private circleFor(p: Participant): CircleView {
    let v = this.circles.get(p.id);
    if (!v) {
      const el = document.createElement("div");
      el.className = "ov-circle";
      el.style.display = "none";
      const pin = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      pin.setAttribute("class", "ov-pin");
      pin.setAttribute("viewBox", SELF_PIN_VIEWBOX);
      pin.setAttribute("aria-hidden", "true");
      const pinPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
      pinPath.setAttribute("d", SELF_PIN_PATH);
      pin.appendChild(pinPath);
      const labelEl = document.createElement("span");
      labelEl.className = "ov-label";
      el.append(pin, labelEl);
      // circles are the overview's avatars — clicking one opens the same
      // avatar menu the sprite opens at full zoom (Poke / whisper)
      el.addEventListener("click", () => this.hooks.onCircleClick(p.id));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.hooks.onCircleClick(p.id);
        }
      });
      // circles sit above the canvas and swallow wheel events — forward
      // them so zooming keeps working with the cursor over an avatar
      el.addEventListener("wheel", (e) => {
        e.preventDefault();
        this.hooks.onWheel(e.deltaY, e.clientX, e.clientY);
      });
      this.root.appendChild(el);
      v = {
        el,
        labelEl,
        bg: "",
        hueHex: "",
        initial: "",
        label: "",
        isSelf: null,
        sharing: false,
        aria: "",
        title: "",
        x: 0,
        y: 0,
      };
      this.circles.set(p.id, v);
    }
    const isSelf = p.id === this.hooks.state.meId;
    const selfChanged = v.isSelf !== isSelf;
    if (selfChanged) {
      v.isSelf = isSelf;
      v.el.classList.toggle("is-self", isSelf);
      if (isSelf) {
        // the local pin is a passive location marker (pointer-events:none so
        // dragging across it still pans the map)
        v.el.setAttribute("role", "img");
        v.el.removeAttribute("tabindex");
      } else {
        v.el.setAttribute("role", "button");
        v.el.setAttribute("tabindex", "0");
      }
      if (v.bg) v.el.style.background = isSelf ? "" : v.bg;
    }
    if (v.sharing !== !!p.share) {
      v.sharing = !!p.share;
      v.el.classList.toggle("sharing", v.sharing);
    }
    const aria = isSelf
      ? OVERVIEW_LABELS.selfAria(p.name, !!p.share)
      : OVERVIEW_LABELS.peerAria(p.name, !!p.share);
    const title = p.share ? OVERVIEW_LABELS.sharingScreenTitle(p.name) : "";
    if (v.aria !== aria) {
      v.aria = aria;
      v.el.setAttribute("aria-label", aria);
    }
    if (v.title !== title) {
      v.title = title;
      v.el.title = title;
    }
    if (p.name !== v.label || selfChanged) {
      v.label = p.name;
    }
    const hueHex = hslToHex(p.hue);
    if (hueHex !== v.hueHex) {
      v.hueHex = hueHex;
      const { color, bg } = circleColors(hueHex);
      v.bg = bg;
      v.el.style.background = isSelf ? "" : bg;
      v.el.style.color = color;
      // the local pin's single teardrop outline follows the participant hue
      v.el.style.setProperty("--ov-pin-bg", bg);
    }
    const initials = avatarInitials(p.name);
    if (initials !== v.initial) {
      v.initial = initials;
      v.labelEl.textContent = initials;
    }
    return v;
  }

  private tagFor(pool: Map<string, TagView>, key: string): TagView {
    let v = pool.get(key);
    if (!v) {
      const el = document.createElement("div");
      el.className = "ov-tag";
      const lockEl = document.createElement("span");
      lockEl.className = "ov-lock";
      lockEl.style.display = "none";
      const nmEl = document.createElement("span");
      nmEl.className = "ov-nm";
      const plusEl = document.createElement("span");
      plusEl.className = "ov-plus";
      plusEl.style.display = "none";
      el.append(lockEl, nmEl, plusEl);
      el.style.display = "none";
      this.root.appendChild(el);
      v = { el, lockEl, nmEl, plusEl, sig: "", x: 0, y: 0 };
      pool.set(key, v);
    }
    return v;
  }

  private showTag(
    v: TagView,
    x: number,
    y: number,
    blue: boolean,
    lock: boolean,
    people: readonly Participant[],
    count: number
  ): void {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px !== v.x || py !== v.y) {
      v.x = px;
      v.y = py;
      v.el.style.left = `${px}px`;
      v.el.style.top = `${py}px`;
    }
    // ≤3: list everyone; >3: first two + a "+N" chip (N = count − 2)
    const shownCount = count > 3 ? 2 : count;
    let text = "";
    for (let i = 0; i < shownCount; i++) {
      if (i > 0) text += ", ";
      text += people[i]?.name ?? "";
    }
    const sig = `${blue}|${lock}|${count}|${text}`;
    if (sig !== v.sig) {
      v.sig = sig;
      v.el.classList.toggle("blue", blue);
      v.lockEl.textContent = lock ? LOCK : "";
      v.lockEl.style.display = lock ? "" : "none";
      const extra = count > 3 ? count - 2 : 0;
      v.nmEl.textContent = text;
      v.plusEl.textContent = extra > 0 ? `+${extra}` : "";
      v.plusEl.style.display = extra > 0 ? "" : "none";
    }
    v.el.style.display = "";
  }

  private zoneFor(id: string): ZoneView {
    let v = this.zones.get(id);
    if (!v) {
      const el = document.createElement("div");
      el.className = "ov-zone";
      el.style.display = "none";
      this.root.appendChild(el);
      v = { el, sig: "" };
      this.zones.set(id, v);
    }
    return v;
  }
}
