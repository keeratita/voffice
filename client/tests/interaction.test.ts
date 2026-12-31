// Interaction-design contract tests: motion tokens/reduced-motion,
// transform/opacity-only transitions, interruptible sit glide, once-per-crossing
// zone cue, seat hover/click/auto-sit target model, accessibility markup.

import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  MOTION_EASING_OUT,
  MOTION_MS,
  SIT_GLIDE_MAX_MS,
  SIT_GLIDE_MIN_MS,
  SeatHoverModel,
  ZoneCueModel,
  autoSitCandidate,
  cancelSitGlide,
  motionDurationMs,
  prefersReducedMotion,
  seatClickTarget,
  startSitGlide,
  stepSitGlide,
  type MotionEnvironment,
} from "../src/interaction";
import {
  CUSTOMIZER_PREVIEW_DIRECTIONS,
  CUSTOMIZER_TABS,
} from "../src/app/customizer/customizer-model";
import { buildSeatRegistry } from "../src/map/stack";
import type { LayoutFixtures } from "../src/map/stack/layoutFixtures";

const ROOT = resolve(__dirname, "..", "..");
const CSS = readFileSync(resolve(ROOT, "client/src/app.css"), "utf8");
const HTML = readFileSync(resolve(ROOT, "client/index.html"), "utf8");
const SELF_CARD_HTML = readFileSync(
  resolve(ROOT, "client/src/app/self-card/self-card.component.html"),
  "utf8"
);
const CUSTOMIZER_HTML = readFileSync(
  resolve(ROOT, "client/src/app/customizer/customizer.component.html"),
  "utf8"
);
const STATUS_HTML = readFileSync(
  resolve(ROOT, "client/src/app/office-status/office-status.component.html"),
  "utf8"
);
const CUSTOMIZER_TS = readFileSync(
  resolve(ROOT, "client/src/app/customizer/customizer.component.ts"),
  "utf8"
);
const CUSTOMIZER_MODEL_TS = readFileSync(
  resolve(ROOT, "client/src/app/customizer/customizer-model.ts"),
  "utf8"
);
const CUSTOMIZER_CONTROLLER_TS = readFileSync(
  resolve(ROOT, "client/src/app/customizer/customizer-controller.ts"),
  "utf8"
);
const FIXTURES = JSON.parse(
  readFileSync(resolve(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

const REDUCED_ENV: MotionEnvironment = {
  matchMedia: (query) => ({ matches: query.includes("prefers-reduced-motion") }),
};
const NORMAL_ENV: MotionEnvironment = { matchMedia: () => ({ matches: false }) };

describe("motion tokens and reduced motion", () => {
  test("token durations match the interaction contract ranges", () => {
    expect(MOTION_MS.instant).toBe(0);
    expect(MOTION_MS.micro).toBeGreaterThanOrEqual(100);
    expect(MOTION_MS.micro).toBeLessThanOrEqual(150);
    expect(MOTION_MS.small).toBeGreaterThanOrEqual(200);
    expect(MOTION_MS.small).toBeLessThanOrEqual(300);
    expect(MOTION_MS.medium).toBeGreaterThanOrEqual(300);
    expect(MOTION_MS.medium).toBeLessThanOrEqual(400);
    expect(MOTION_MS.glide).toBeGreaterThanOrEqual(SIT_GLIDE_MIN_MS);
    expect(MOTION_MS.glide).toBeLessThanOrEqual(SIT_GLIDE_MAX_MS);
    expect(MOTION_EASING_OUT).toBe("cubic-bezier(0.16, 1, 0.3, 1)");
  });

  test("prefers-reduced-motion collapses every non-instant JS duration to 0ms", () => {
    expect(prefersReducedMotion(NORMAL_ENV)).toBe(false);
    expect(prefersReducedMotion(REDUCED_ENV)).toBe(true);
    expect(prefersReducedMotion(null)).toBe(false); // no DOM/matchMedia in Node
    expect(motionDurationMs("micro", NORMAL_ENV)).toBe(120);
    expect(motionDurationMs("small", NORMAL_ENV)).toBe(240);
    expect(motionDurationMs("medium", NORMAL_ENV)).toBe(320);
    expect(motionDurationMs("micro", REDUCED_ENV)).toBe(0);
    expect(motionDurationMs("small", REDUCED_ENV)).toBe(0);
    expect(motionDurationMs("medium", REDUCED_ENV)).toBe(0);
    expect(motionDurationMs("instant", NORMAL_ENV)).toBe(0);
  });

  test("CSS mirrors the tokens and collapses them under prefers-reduced-motion", () => {
    expect(CSS).toMatch(/--motion-instant:\s*0ms;/);
    expect(CSS).toMatch(/--motion-micro:\s*120ms;/);
    expect(CSS).toMatch(/--motion-small:\s*240ms;/);
    expect(CSS).toMatch(/--motion-medium:\s*320ms;/);
    expect(CSS).toMatch(/--motion-glide:\s*220ms;/);
    expect(CSS).toMatch(/--ease-out:\s*cubic-bezier\(0\.16, 1, 0\.3, 1\);/);
    const reduceBlock = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduceBlock).toMatch(/--motion-micro:\s*0ms;/);
    expect(reduceBlock).toMatch(/--motion-small:\s*0ms;/);
    expect(reduceBlock).toMatch(/--motion-medium:\s*0ms;/);
    expect(reduceBlock).toMatch(/--motion-glide:\s*0ms;/);
    expect(reduceBlock).toMatch(/transition-duration:\s*0ms !important/);
    expect(reduceBlock).toMatch(/\.voice-ring\.on[\s\S]*animation: none !important/);
    expect(reduceBlock).not.toMatch(/animation: ringPulse 3\.4s ease-in-out infinite !important/);
  });

  test("CSS transitions use only transform/opacity with motion-token timing", () => {
    const transitions = [...CSS.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(transitions.length).toBeGreaterThan(5);
    const allowed = new Set(["transform", "opacity"]);
    for (const decl of transitions) {
      // split comma-separated entries, but not commas inside cubic-bezier()
      const entries: string[] = [];
      let depth = 0;
      let current = "";
      for (const ch of decl) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (ch === "," && depth === 0) {
          entries.push(current.trim());
          current = "";
        } else current += ch;
      }
      entries.push(current.trim());
      for (const entry of entries) {
        const prop = entry.split(/\s+/)[0];
        expect(allowed.has(prop), `transition property "${prop}" in "${decl}"`).toBe(true);
        expect(entry, `transition timing in "${decl}"`).toMatch(/var\(--motion-/);
      }
    }
    // Keyframes only animate transform/opacity (ringPulse now pulses opacity).
    const keyframes: string[] = [];
    let from = 0;
    while (true) {
      const start = CSS.indexOf("@keyframes", from);
      if (start < 0) break;
      const open = CSS.indexOf("{", start);
      let depth = 1;
      let i = open + 1;
      while (i < CSS.length && depth > 0) {
        if (CSS[i] === "{") depth++;
        else if (CSS[i] === "}") depth--;
        i++;
      }
      keyframes.push(CSS.slice(start, i));
      from = i;
    }
    expect(keyframes.length).toBeGreaterThan(5);
    for (const kf of keyframes) {
      expect(kf).not.toMatch(/(?:^|[;{\s])(width|height|top|left|right|bottom|margin|padding|background|box-shadow|border)\s*:/);
      expect(kf).toMatch(/transform|opacity/);
    }
  });
});

describe("interruptible sit glide", () => {
  const from = { x: 10, y: 20, z: 0 };
  const to = { x: 50, y: 20, z: 2 };

  test("duration clamps to 140–280 ms and defaults to the 220 ms token", () => {
    expect(startSitGlide(from, to).durationMs).toBe(MOTION_MS.glide);
    expect(startSitGlide(from, to, { durationMs: 2000 }).durationMs).toBe(SIT_GLIDE_MAX_MS);
    expect(startSitGlide(from, to, { durationMs: 1 }).durationMs).toBe(SIT_GLIDE_MIN_MS);
    expect(startSitGlide(from, to, { durationMs: 2000 }).durationMs).toBeLessThanOrEqual(280);
  });

  test("quadratic ease-out progresses monotonically and lands exactly on target", () => {
    const glide = startSitGlide(from, to, { durationMs: 220 });
    expect(glide.done).toBe(false);
    const quarter = stepSitGlide(glide, 55); // t=0.25 -> k=1-(.75)^2 = .4375
    expect(quarter.position.x).toBeCloseTo(10 + 40 * 0.4375, 6);
    expect(quarter.done).toBe(false);
    const half = stepSitGlide(glide, 110); // t=.5 -> k=.75 = ease-out, > linear .5
    expect(half.position.x).toBeCloseTo(10 + 40 * 0.75, 6);
    const done = stepSitGlide(glide, 500);
    expect(done.done).toBe(true);
    expect(done.position).toEqual(to);
    expect(stepSitGlide(done.glide, 50).position).toEqual(to);
    // negative/NaN-ish dt cannot move backwards
    expect(stepSitGlide(glide, -200).position.x).toBe(from.x);
  });

  test("reduced motion snaps instantly and movement interruption snaps to target", () => {
    const snap = startSitGlide(from, to, { reduced: true });
    expect(snap.done).toBe(true);
    expect(snap.durationMs).toBe(0);
    const step = stepSitGlide(snap, 0);
    expect(step.position).toEqual(to);
    expect(step.done).toBe(true);

    const moving = startSitGlide(from, to);
    const mid = stepSitGlide(moving, 80);
    expect(mid.position.x).toBeGreaterThan(from.x);
    expect(mid.position.x).toBeLessThan(to.x);
    // Movement keys / new pointer target interrupt: snap to the seat target.
    const interrupted = cancelSitGlide(moving);
    expect(interrupted.done).toBe(true);
    expect(interrupted.position).toEqual(to);
    expect(interrupted.glide.done).toBe(true);
  });
});

describe("zone crossing cue model (announced once per crossing)", () => {
  const labels: Record<string, string> = {
    pod1: "Pod 1",
    pod2: "Pod 2",
    coffee: "Coffee Shop",
    meeting1: "Meeting Room 1",
  };
  const model = new ZoneCueModel((id) => labels[id] ?? id);

  test("boot baseline is silent; same region calls are silent; every actual crossing emits once", () => {
    expect(model.observe(null)).toBeNull(); // initial open floor
    expect(model.observe(null)).toBeNull();
    const enterPod = model.observe("pod1");
    expect(enterPod?.text).toBe("Entering Pod 1");
    expect(model.observe("pod1")).toBeNull(); // repeated presence-driven call
    expect(model.observe("pod1")).toBeNull();
    const enterCoffee = model.observe("coffee");
    expect(enterCoffee?.text).toBe("Entering Coffee Shop");
    expect(enterCoffee?.from).toBe("pod1");
    expect(enterCoffee?.to).toBe("coffee");
    const leave = model.observe(null);
    expect(leave?.text).toBe("Back to Open floor");
    expect(model.observe(null)).toBeNull();
    const enterMeet = model.observe("meeting1");
    expect(enterMeet?.text).toBe("Entering Meeting Room 1");
  });

  test("reset re-establishes a silent baseline", () => {
    model.reset();
    expect(model.observe("pod2")).toBeNull();
    expect(model.observe("pod2")).toBeNull();
    expect(model.observe("pod1")?.text).toBe("Entering Pod 1");
  });
});

describe("seat hover/click/auto-sit target model", () => {
  const registry = buildSeatRegistry(FIXTURES);
  const sofa = registry.all.find((s) => s.id === "coffee_lounge_sofa_n-left")!;
  const pod = registry.all.find((s) => s.zone === "pod1")!;

  test("pointer hover transitions only when the seat id changes, with tooltip label", () => {
    const hover = new SeatHoverModel(registry);
    expect(hover.hoveredId).toBeNull();
    const first = hover.observe(sofa.sx, sofa.sy);
    expect(first).toEqual({
      changed: true,
      seatId: sofa.id,
      label: "the lounge sofa",
    });
    expect(hover.observe(sofa.sx, sofa.sy).changed).toBe(false);
    const off = hover.observe(-1000, -1000);
    expect(off.changed).toBe(true);
    expect(off.seatId).toBeNull();
    expect(hover.observe(-1000, -1000).changed).toBe(false);
    expect(hover.observe(sofa.sx, sofa.sy).seatId).toBe(sofa.id);
    expect(hover.clear()).toBe(true);
    expect(hover.hoveredId).toBeNull();
    expect(hover.clear()).toBe(false);
  });

  test("pointer click hits the seat body, scaled hit radii work, keyboard stand path is non-pointer equivalent", () => {
    const chair = registry.all.find((s) => s.zone === "pod1")!;
    expect(seatClickTarget(registry, chair.sx, chair.sy)).toBe(chair.id);
    expect(seatClickTarget(registry, chair.sx + chair.hitR + 3, chair.sy)).toBeNull();
    expect(seatClickTarget(registry, chair.sx + chair.hitR + 3, chair.sy, 2)).toBe(chair.id);
    expect(seatClickTarget(registry, sofa.sx, sofa.sy)).toBe(sofa.id);
    // Keyboard/WASD auto-sit when movement stops near the stand point:
    expect(autoSitCandidate(registry, sofa.standX, sofa.standY)).toBe(sofa.id);
    expect(autoSitCandidate(registry, pod.standX, pod.standY)).toBe(pod.id);
    // …or directly on/next to the now-passable seat body: seat anchor centres
    // and footprint corners trigger auto-sit, with the tighter anchor winning
    // for two-seat sofas, and a small collider margin still counts as "near".
    expect(autoSitCandidate(registry, sofa.sx, sofa.sy)).toBe(sofa.id);
    expect(autoSitCandidate(registry, chair.sx, chair.sy)).toBe(chair.id);
    const sofaRight = registry.byId.get("coffee_lounge_sofa_n-right")!;
    expect(autoSitCandidate(registry, sofaRight.sx, sofaRight.sy)).toBe(sofaRight.id);
    const chairProp = FIXTURES.props.find((p) => p.id === chair.objectId)!;
    expect(autoSitCandidate(registry, chairProp.rect.x - 5, chairProp.rect.y - 5)).toBe(chair.id);
    expect(autoSitCandidate(registry, chairProp.rect.x - 20, chairProp.rect.y - 20)).toBeNull();
    expect(autoSitCandidate(registry, -1000, -1000)).toBeNull();
    // Every seat is addressable by unique ids and labels (one per fixture seat).
    expect(registry.all.length).toBe(FIXTURES.seats.length);
    expect(new Set(registry.all.map((s) => s.id)).size).toBe(FIXTURES.seats.length);
    expect(registry.all.every((s) => s.label.length > 0)).toBe(true);
  });
});

describe("main-client interaction markup + target/accessibility checks", () => {
  test("customizer button/dialog wiring, vertical tabs, 4-dir preview, labels and live cue exist", () => {
    expect(CUSTOMIZER_HTML).toMatch(
      /id="customizerModal"[\s\S]*?role="dialog"[\s\S]*?aria-modal="true"[\s\S]*?aria-label="Customize Character"/
    );
    expect(SELF_CARD_HTML).toMatch(
      /id="customizerBtn"[\s\S]*?aria-haspopup="dialog"[\s\S]*?aria-controls="customizerModal"[\s\S]*?\[attr\.aria-expanded\]="bridge\.customizerExpanded\(\)"/
    );
    expect(STATUS_HTML).toMatch(
      /id="zoneCue"[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"/
    );
    expect(STATUS_HTML).toMatch(
      /id="characterCue"[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"/
    );
    expect(STATUS_HTML).toContain('id="regionName"');
    expect(STATUS_HTML).toContain('id="regionOcc"');
    expect(STATUS_HTML).toContain('id="claimBtn"');
    expect(STATUS_HTML).toContain('class="online-pill card"');
    expect(CUSTOMIZER_HTML).toMatch(/id="previewWalk"[\s\S]*?\[class\.on\]="mode\(\) === 'walk'"/);
    expect(CUSTOMIZER_HTML).toMatch(/id="previewStand"[\s\S]*?\[class\.on\]="mode\(\) === 'stand'"/);
    // Vertical categories: exact labels/order in the catalog model, rendered
    // through an implicit roving Angular tablist/panels.
    expect(CUSTOMIZER_HTML).toMatch(/role="tablist"[\s\S]*?aria-orientation="vertical"/);
    expect(CUSTOMIZER_HTML).toContain('role="tabpanel"');
    expect(CUSTOMIZER_HTML).toContain('[attr.aria-selected]');
    expect(CUSTOMIZER_HTML).toContain('[tabIndex]="activeTab() === tab.id ? 0 : -1"');
    expect(CUSTOMIZER_TABS.find((t) => t.id === "preset")?.label).toBe("Preset");
    expect(CUSTOMIZER_TABS.find((t) => t.id === "hat")?.label).toBe("Hat");
    // Removed hue/name-tag slider and facing flip controls.
    for (const dead of ["charHueSlider", "charHueSwatch", "charStyleSelect", "previewDirLabel", 'id="prevDir"', 'id="nextDir"']) {
      expect(CUSTOMIZER_HTML).not.toContain(dead);
      expect(HTML).not.toContain(dead);
    }
    // 2×2 front/back/right/left preview canvases; primary label stays the live one.
    expect(CUSTOMIZER_HTML).toMatch(
      /class="preview-canvas"[\s\S]*?width="96"[\s\S]*?height="112"[\s\S]*?role="img"/
    );
    expect(CUSTOMIZER_HTML).toContain("'Live Character preview'");
    expect(CUSTOMIZER_PREVIEW_DIRECTIONS.map(({ label, canvasId }) => ({ label, canvasId }))).toEqual([
      { label: "Front", canvasId: "customizerPreview" },
      { label: "Back", canvasId: "customizerPreviewBack" },
      { label: "Right", canvasId: "customizerPreviewRight" },
      { label: "Left", canvasId: "customizerPreviewLeft" },
    ]);
    expect(CUSTOMIZER_HTML).toContain("<figcaption>{{ direction.label }}</figcaption>");
    // Self-card action tooltips now live in the Angular self-card component;
    // computed variant copy is covered by its TestBed spec.
    for (const id of ["micBtn", "shareBtn", "homeBtn", "customizerBtn", "namesBtn", "audioBtn", "accountBtn", "voiceToggle", "voiceRoster"]) {
      expect(SELF_CARD_HTML).toContain(`id="${id}"`);
    }
    expect(SELF_CARD_HTML).toMatch(/id="customizerBtn"[\s\S]*?data-tooltip="Customize Character"/);
    expect(SELF_CARD_HTML).toMatch(/id="namesBtn"[\s\S]*?data-tooltip="Show or hide object names"/);
    expect(SELF_CARD_HTML).toMatch(/id="audioBtn"[\s\S]*?data-tooltip="Audio settings"/);
    expect(SELF_CARD_HTML).toMatch(/id="accountBtn"[\s\S]*?data-tooltip="Account settings"/);
    expect(SELF_CARD_HTML).toContain('aria-label="Customize Character"');
    expect(HTML).not.toContain("Customize your avatar");
    expect(CUSTOMIZER_HTML).toContain("Customize Character");
  });

  test("HUD controls keep >=24px targets, focus rings and non-colour selected state", () => {
    expect(CSS).toMatch(/\.zbtn\.mini \{[\s\S]*?width: 26px; height: 26px;/);
    expect(CSS).not.toMatch(/#charHueSlider/);
    expect(CSS).toMatch(/\.btn-action \{[\s\S]*?min-height: 24px;/);
    expect(CSS).toMatch(/\.mode-btn\[aria-pressed="true"\][\s\S]*?border-width: 2px/);
    expect(CSS).toMatch(/\.mode-btn\[aria-pressed="true"\]::before \{ content: "✓ ";/);
    expect(CSS).toMatch(/\.zbtn\.mini:focus-visible/);
    expect(CSS).toMatch(/\.btn-action:focus-visible/);
    expect(CSS).toMatch(/\.preview-modes \.mode-btn:focus-visible/);
    expect(CSS).toMatch(/\.customizer\.closing/);
    expect(CSS).toMatch(/\.zone-cue\.show/);
    // Entering-region/character cues step below the live voice group strip
    // lane instead of rendering underneath its chips.
    expect(CSS).toMatch(/body\.is-group-strip-open \.zone-cue \{ top: 118px; \}/);
    expect(CSS).toMatch(/body\.is-group-strip-open \.character-cue \{ top: 152px; \}/);
    expect(CSS).toMatch(/body\.is-group-strip-open \.zone-cue \{ top: calc\(110px \+ env\(safe-area-inset-top\)\); \}/);
    expect(CSS).toMatch(/body\.is-group-strip-open \.character-cue \{ top: calc\(148px \+ env\(safe-area-inset-top\)\); \}/);
    // Visual customizer layout: vertical tabs, 2×2 preview grid, pixel thumbnails/swatches.
    expect(CSS).toMatch(/\.char-tab-list \{[\s\S]*?flex-direction: column;/);
    expect(CSS).toMatch(/\.char-tab \{[\s\S]*?min-height: 34px;/);
    expect(CSS).toMatch(/\.char-tab\[aria-selected="true"\][\s\S]*?border-width: 2px/);
    expect(CSS).toMatch(/\.preview-grid \{[\s\S]*?grid-template-columns: repeat\(2, auto\);/);
    expect(CSS).toMatch(/\.opt-thumb \{[\s\S]*?width: 64px; height: 92px;[\s\S]*?image-rendering: pixelated;/);
    expect(CSS).toMatch(/\.opt-swatch \{[\s\S]*?width: 64px; height: 16px;[\s\S]*?image-rendering: pixelated;/);
    expect(CSS).toMatch(/\.opt-btn\[aria-pressed="true"\][\s\S]*?border-width: 2px;/);
    // Self-card + HUD tooltips show on hover AND keyboard focus, above the control.
    expect(CSS).toMatch(/\.self-card \{[\s\S]*?overflow: visible;/);
    expect(CSS).toMatch(/\.tool\[data-tooltip\]::before \{[\s\S]*?content: attr\(data-tooltip\);[\s\S]*?bottom: calc\(100% \+ 8px\);/);
    expect(CSS).toMatch(/\.tool\[data-tooltip\]:hover::before,\s*\.tool\[data-tooltip\]:focus-visible::before/);
    expect(CSS).toMatch(/\.zoom-dial button\[data-tooltip\]:focus-visible::before/);
  });

  test("HUD source wires zone cue emit and Angular customizer reduced-motion/aria/close motion", () => {
    const hudSrc = readFileSync(resolve(ROOT, "client/src/runtime/office-ui-controller.ts"), "utf8");
    expect(hudSrc).toContain("new ZoneCueModel");
    expect(hudSrc).toContain('statusBridge.showZoneCue(event.text)');
    expect(STATUS_HTML).toContain('[class.show]="bridge.zoneCueVisible()"');
    expect(hudSrc).toContain("selfCardBridge.setCustomizerExpanded(expanded)");
    const customizerSrc = readFileSync(
      resolve(ROOT, "client/src/app/customizer/customizer.component.ts"),
      "utf8"
    );
    expect(customizerSrc).toContain('document.getElementById("customizerBtn")?.focus()');
    expect(hudSrc).toContain("plaqueBaseLabel");
    expect(hudSrc).toContain("selfCardBridge.setMediaState");
    expect(hudSrc).toContain("customizerBridge.setCompositor");
    expect(hudSrc).toContain("setAvatarStyle");
    expect(hudSrc).toContain("sendAvatar");
    expect(hudSrc).not.toContain("charHueSlider");
    expect(hudSrc).not.toContain("syncHueUi");
    // The Angular dialog owns closing motion, reduced-motion freeze and
    // catalog rendering; the controller/model own painting and option cards.
    expect(CUSTOMIZER_TS).toContain('motionDurationMs("small", window)');
    expect(CUSTOMIZER_TS).toContain("prefersReducedMotion()");
    expect(CUSTOMIZER_TS).toContain("CUSTOMIZER_TABS");
    expect(CUSTOMIZER_TS).toContain("CUSTOMIZER_PREVIEW_DIRECTIONS");
    expect(CUSTOMIZER_HTML).toContain('[class.closing]="closing()"');
    expect(CUSTOMIZER_CONTROLLER_TS).toContain("previewFrameFor");
    expect(CUSTOMIZER_MODEL_TS).toContain("styleOptionPreviewLook");
    expect(SELF_CARD_HTML).toContain("[attr.data-tooltip]");
    // Save preserves the existing participant hue: no picker, no hsl() rewrite,
    // and no setAvatarHue call in the customizer save path.
    const saveStart = hudSrc.indexOf("const style = encodeCharacterStyle(finalLook);");
    const saveBlock = hudSrc.slice(saveStart, saveStart + 1200);
    expect(saveBlock).toContain("const hue = st.meHue;");
    expect(saveBlock).not.toMatch(/hsl\(|st\.meHue\s*=|setAvatarHue/);
  });
});
