import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  HUD_CHROME_URLS,
  HUD_ICON_INDEX,
  hudIconHtml,
  loadHudChrome,
  resetHudChromeLoadForTest,
  setHudChromeVars,
} from "../src/art/hudChrome";
import { deliveryManifest, artifactById } from "../src/art/baked";

const SRC = path.resolve(import.meta.dirname, "../src");

describe("HUD baked chrome integration", () => {
  test("chrome URL contract covers every decorative HUD artifact", () => {
    for (const key of Object.keys(HUD_CHROME_URLS)) {
      expect(typeof (HUD_CHROME_URLS as Record<string, string>)[key]).toBe("string");
      expect((HUD_CHROME_URLS as Record<string, string>)[key].length).toBeGreaterThan(0);
    }
    for (const id of [
      "hud.panel_frame_9slice",
      "hud.chip_frame_9slice",
      "hud.button_frame_9slice",
      "hud.divider",
      "hud.ornament.corner",
      "hud.icons.sheet",
      "hud.skeleton_frame_9slice",
    ]) {
      expect(artifactById(id)).toBeDefined();
      expect(deliveryManifest.artifacts.some((a) => a.id === id)).toBe(true);
    }
    expect(HUD_ICON_INDEX).toEqual({ mic: 0, share: 1, run_home: 2, customize: 3, account: 4 });
    expect(Object.keys(HUD_ICON_INDEX).length).toBe(5);
  });

  test("hud icons keep SVG fallback DOM wrapper; CSS switches to baked sheet only when ready", () => {
    const html = hudIconHtml("mic", "<svg></svg>");
    expect(html).toContain('class="hud-icon" data-icon="mic"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("<svg></svg>");
    const css = fs.readFileSync(path.join(SRC, "app.css"), "utf8");
    expect(css).toMatch(/html\[data-chrome="ready"\] \.hud-icon/);
    expect(css).toMatch(/html\[data-chrome="ready"\] \.hud-icon svg \{ display: none; \}/);
    expect(css).toMatch(/background-image: var\(--hud-icons-url\)/);
    expect(css).toMatch(/calc\(var\(--hud-icon-index, 0\) \* -24px\) 0/);
    expect(css).toMatch(/html\[data-chrome="pending"\] :is\(\.region-sign/);
    expect(css).toMatch(/border-image: var\(--hud-skeleton-url\) 6/);
    expect(css).toMatch(/html\[data-chrome="ready"\] :is\(\.region-sign/);
    expect(css).toMatch(/border-image: var\(--hud-panel-url\) 8 fill/);
    expect(css).toMatch(/html\[data-chrome="ready"\] \.chip::after/);
    expect(css).toMatch(/html\[data-chrome="ready"\] hr\.acc-sep/);
  });

  test("HUD controls keep accessible DOM semantics and >=24px targets", () => {
    const html = fs.readFileSync(path.resolve(import.meta.dirname, "../index.html"), "utf8");
    const selfCardHtml = fs.readFileSync(path.join(SRC, "app/self-card/self-card.component.html"), "utf8");
    const selfCardTs = fs.readFileSync(path.join(SRC, "app/self-card/self-card.component.ts"), "utf8");
    const selfCardMessagesTs = fs.readFileSync(
      path.join(SRC, "app/self-card/self-card-messages.ts"),
      "utf8"
    );
    const customizerHtml = fs.readFileSync(path.join(SRC, "app/customizer/customizer.component.html"), "utf8");
    expect(customizerHtml).toContain('aria-label="Customize Character"');
    expect(html).not.toContain("Customize your avatar");
    expect(customizerHtml).not.toContain("Customize your avatar");
    expect(selfCardTs).toContain("SELF_CARD_ARIA");
    expect(selfCardMessagesTs).toContain("Unmute microphone");
    expect(selfCardMessagesTs).toContain("Share your screen");
    expect(selfCardHtml).toContain('class="hud-icon" data-icon="mic"');
    expect(selfCardHtml).toContain('class="hud-icon" data-icon="share"');
    expect(selfCardHtml).toContain('class="hud-icon" data-icon="account"');
    expect(customizerHtml).toContain('role="dialog"');
    expect(customizerHtml).toContain('aria-modal="true"');
    expect(customizerHtml).toContain('aria-label="Customize Character"');
    const css = fs.readFileSync(path.join(SRC, "app.css"), "utf8");
    expect(css).toMatch(/\.tool \{[\s\S]*?width: 38px; height: 38px;/);
    expect(css).toMatch(/\.icon-btn \{[\s\S]*?width: 26px; height: 26px;/);
    expect(css).toMatch(/\.chip-btn:focus-visible/);
    expect(css).toMatch(/\.btn-action\.save/);
    expect(css).toMatch(/\.cbtn:hover/);
    const hudSrc = fs.readFileSync(path.join(SRC, "runtime/office-ui-controller.ts"), "utf8");
    expect(hudSrc).toContain("void loadHudChrome()");
    // typography stays DOM text; no bitmap text in baked HUD metadata
    for (const a of deliveryManifest.artifacts.filter((x) => x.family === "hud")) {
      const metaText = fs.readFileSync(path.join(SRC, "assets/baked", a.meta), "utf8");
      expect(metaText).not.toMatch(/bitmap text|rasteri[sz]ed text/i);
    }
  });

  test("setHudChromeVars sets CSS custom properties for baked chrome URLs", () => {
    const props: Record<string, string> = {};
    const root = {
      style: { setProperty: (name: string, value: string) => { props[name] = value; } },
    } as unknown as HTMLElement;
    setHudChromeVars(root);
    expect(props["--hud-panel-url"]).toContain("url(");
    expect(props["--hud-skeleton-url"]).toContain("url(");
    expect(props["--hud-icons-url"]).toContain("url(");
  });

  test("loadHudChrome degrades safely to fallback when browser image APIs are absent", async () => {
    resetHudChromeLoadForTest();
    const status = await loadHudChrome();
    expect(status).toBe("fallback");
    resetHudChromeLoadForTest();
  });
});
