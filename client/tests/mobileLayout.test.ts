// Mobile/touch layout contracts for the office chrome and world host.

import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";

const CSS = fs.readFileSync(path.resolve(import.meta.dirname, "../src/app.css"), "utf8");
const INDEX = fs.readFileSync(path.resolve(import.meta.dirname, "../index.html"), "utf8");

function rule(source: string, selectorPattern: RegExp): string {
  const match = selectorPattern.exec(source);
  if (!match) throw new Error(`missing rule ${selectorPattern}`);
  return match[0];
}

describe("phone/touch layout contracts", () => {
  test("the world and its Canvas2D canvas own touch gestures with touch-action:none", () => {
    expect(rule(CSS, /\.world \{[^}]+\}/)).toMatch(/touch-action:\s*none;/);
    expect(rule(CSS, /\.world canvas \{[^}]+\}/)).toMatch(/touch-action:\s*none;/);
  });

  test("viewport opts into safe-area insets and hint swaps to touch copy on coarse pointers", () => {
    expect(INDEX).toContain("viewport-fit=cover");
    expect(INDEX).toContain('class="hint-touch"');
    expect(INDEX).toContain("pinch to zoom");
    expect(CSS).toMatch(/@media \(pointer: coarse\) \{[\s\S]*?\.hint-touch \{ display: inline; \}/);
    expect(CSS).toMatch(/\.hint-touch \{ display: none; \}/);
  });

  test("portrait mobile chrome consumes safe-area insets on every edge-anchored surface", () => {
    const mobileStart = CSS.indexOf("@media (max-width: 720px)");
    const landscapeStart = CSS.indexOf("@media (pointer: coarse) and (max-height: 520px)");
    const modalsStart = CSS.indexOf("/* Modals and dialogs fit phones without horizontal scroll. */");
    expect(mobileStart).toBeGreaterThan(-1);
    expect(landscapeStart).toBeGreaterThan(mobileStart);
    expect(modalsStart).toBeGreaterThan(landscapeStart);
    const portrait = CSS.slice(mobileStart, landscapeStart);
    const landscape = CSS.slice(landscapeStart, modalsStart);
    for (const block of [portrait, landscape]) {
      expect(block).toMatch(/\.region-sign \{[^}]*safe-area-inset-top/);
      expect(block).toMatch(/\.online-pill \{[\s\S]*?safe-area-inset-right/);
      expect(block).toMatch(/\.gear \{[^}]*safe-area-inset-left/);
      expect(block).toMatch(/\.gear \{[^}]*safe-area-inset-top/);
      expect(block).toMatch(/\.self-card \{[\s\S]*?safe-area-inset-bottom/);
      expect(block).toMatch(/\.self-card \{[\s\S]*?safe-area-inset-left/);
      expect(block).toMatch(/\.ledger \{[\s\S]*?safe-area-inset-bottom/);
      expect(block).toMatch(/\.ledger \{[\s\S]*?safe-area-inset-right/);
      expect(block).toMatch(/\.chat-bubble \{[\s\S]*?safe-area-inset-bottom/);
      expect(block).toMatch(/\.hint \{[\s\S]*?safe-area-inset-bottom/);
      expect(block).toMatch(/\.zoom-dial \{[^}]*safe-area-inset-left/);
    }
  });

  test("phone layout wraps self-card tools and keeps ledger clear of the column", () => {
    const mobile = CSS.slice(
      CSS.indexOf("@media (max-width: 720px)"),
      CSS.indexOf("@media (pointer: coarse) and (max-height: 520px)")
    );
    expect(mobile).toMatch(/\.self-card \{[^}]*flex-wrap:\s*wrap;/);
    expect(mobile).toMatch(/\.self-actions \{[^}]*flex:\s*1 1 100%/);
    expect(mobile).toMatch(/\.tool \{[^}]*width:\s*36px; height:\s*36px;/);
    expect(mobile).toMatch(/\.ledger \{[\s\S]*?bottom:\s*calc\(178px \+ env\(safe-area-inset-bottom\)\)/);
    expect(CSS).toMatch(/body:has\(#chatLedger:not\(\.is-hidden\)\) \.hint \{ display: none; \}/);
  });

  test("compact controls meet the target floor and keep focus-visible rings", () => {
    expect(CSS).toMatch(/\.hint-keyboard|\.ltab:focus-visible|\.cbtn:focus-visible/);
    expect(CSS).toMatch(/\.avatar-tag\[role="button"\] \{[^}]*min-height:\s*24px/);
    expect(CSS).toMatch(
      /#loginForm input, #signupForm input, #resetForm input, #forgotForm input \{[^}]*min-height:\s*26px/
    );
  });
});

describe("in-group HUD contracts", () => {
  test("chat tabs clip long Region labels with ellipsis instead of horizontal scroll", () => {
    expect(CSS).toMatch(/\.tabs \{[\s\S]*?overflow:\s*hidden;/);
    expect(CSS).not.toContain(".tabs::-webkit-scrollbar");
    expect(CSS).toMatch(/\.ltab-label \{[^}]*text-overflow:\s*ellipsis;/);
    expect(CSS).toMatch(/\.ltab \{[^}]*min-width:\s*0;/);
  });

  test("idle avatar badges stay hidden until voice/share and speaking uses a sage halo", () => {
    expect(CSS).toMatch(/\.avatar-tag \.badges \{[^}]*display:\s*none;/);
    expect(CSS).toMatch(/\.avatar-tag\.in-call \.badges[\s\S]*?display:\s*flex;/);
    expect(CSS).toMatch(/\.avatar-tag\.speaking \{[\s\S]*?border-color:\s*var\(--sage\)/);
    expect(CSS).toMatch(/\.avatar-tag\[role="button"\] \{[^}]*pointer-events:\s*auto;/);
  });

  test("Focus View reserves bottom clearance below the stage for the self card", () => {
    expect(CSS).toMatch(
      /body\.is-stage-focus \.presenter-stage:not\(\.is-minimized\):not\(\.is-fullscreen\) \{[^}]*bottom:\s*152px;/
    );
  });
});
