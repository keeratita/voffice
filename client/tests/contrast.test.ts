// Computed contrast + keyboard focus regression tests over the real
// CSS tokens/selectors (not just a handful of pinned palette pairs).

import { describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { contrastRatio } from "../src/colors";

const CSS = fs.readFileSync(
  path.resolve(import.meta.dirname, "../src/app.css"),
  "utf8"
);

function token(name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6});`).exec(CSS);
  if (!match?.[1]) throw new Error(`missing token ${name}`);
  return match[1];
}

function block(selector: string): string {
  const start = CSS.indexOf(selector);
  if (start < 0) throw new Error(`missing selector ${selector}`);
  const open = CSS.indexOf("{", start);
  const close = CSS.indexOf("}", open);
  return CSS.slice(open + 1, close);
}

describe("computed contrast on real tokens/states", () => {
  const paper = token("--paper");
  const ink = token("--ink");
  const inkSoft = token("--ink-soft");
  const brass = token("--brass");
  const brassHighlight = token("--brass-highlight");
  const sage = token("--sage");
  const sageHighlight = token("--sage-highlight");
  const ember = token("--ember");

  test("light-accent surfaces carrying ink text clear normal-text AA (4.5:1)", () => {
    for (const [label, bg] of [
      ["brass", brass],
      ["brass-highlight", brassHighlight],
      ["sage", sage],
      ["sage-highlight", sageHighlight],
      ["ember", ember],
    ] as const) {
      expect(contrastRatio(ink, bg), `ink on ${label}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("muted ink-soft on paper stays AA (bold tooltip/plaque labels)", () => {
    expect(contrastRatio(inkSoft, paper)).toBeGreaterThanOrEqual(4.5);
  });

  test("primary/secondary buttons and selected states use ink-on-light accents", () => {
    expect(block(".cta {")).toMatch(/color:\s*var\(--ink\)/);
    expect(block(".char-tab[aria-selected=\"true\"] {")).toMatch(/color:\s*var\(--ink\)/);
    expect(block(".preview-modes .mode-btn[aria-pressed=\"true\"],\n.preview-modes .mode-btn.on {")).toMatch(
      /color:\s*var\(--ink\)/
    );
    expect(block(".cbtn:hover {")).toMatch(/color:\s*var\(--ink\)/);
    expect(block(".c-mint .cbtn.mint ")).toMatch(/color:\s*var\(--ink\)/);
    expect(block(".btn-action.save ")).toMatch(/color:\s*var\(--ink\)/);
    expect(block("#chatCount {")).toMatch(/color:\s*var\(--ink\)/);
    expect(block(".object-tip b {")).toMatch(/color:\s*var\(--ink-soft\)/);
  });

  test("baked chrome panel frames keep an opaque paper centre for contrast", () => {
    expect(
      block('html[data-chrome="ready"] :is(.region-sign, .ledger, .self-card, .customizer, .cabinet, .av-menu, .hint) {')
    ).toMatch(/background-color:\s*var\(--paper\);/);
  });

  test("no interactive :focus-visible ring uses brass-on-paper (below 3:1)", () => {
    const focusRules = [...CSS.matchAll(/:focus-visible[^{]*\{([^}]*)\}/g)].map(
      (m) => m[1] ?? ""
    );
    expect(focusRules.length).toBeGreaterThan(10);
    for (const rule of focusRules) {
      expect(rule, `focus rule uses low-contrast brass outline: ${rule}`).not.toMatch(
        /outline:\s*2px solid var\(--brass\)/
      );
    }
  });
});

describe("keyboard/focus coverage", () => {
  test("all interactive control families define :focus-visible styling", () => {
    for (const selector of [
      "\\.ltab:focus-visible",
      "\\.icon-btn:focus-visible",
      "\\.cbtn:focus-visible",
      "\\.ctab:focus-visible",
      "\\.linklike:focus-visible",
      "\\.tool:focus-visible",
      "\\.chip-btn:focus-visible",
      "\\.gear:focus-visible",
      "\\.zoom-dial button:focus-visible",
      "\\.char-tab:focus-visible",
      "\\.btn-action:focus-visible",
      "\\.opt-btn:focus-visible",
      "\\.avatar-tag\\[role=\"button\"\\]:focus-visible",
      "#loginForm input:focus-visible",
      "#chatInput:focus-visible",
      "\\.options-pane input:focus-visible",
    ]) {
      expect(CSS, `missing ${selector}`).toMatch(new RegExp(selector));
    }
  });

  test("linklike and primary controls meet the >=24px target floor", () => {
    expect(block(".lobby-switch .linklike {")).toMatch(/min-height:\s*24px;/);
    expect(block(".btn-action {")).toMatch(/min-height:\s*24px;/);
  });

  test("long chat notes wrap and won't overflow the ledger", () => {
    expect(block(".note {")).toMatch(/overflow-wrap:\s*anywhere;/);
  });
});
