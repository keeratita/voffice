// Liquid Glass is the sole display theme. The document root is tagged in
// index.html at startup, there is no Account picker or device preference, and
// a legacy Paper & Brass preference value is ignored.

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  loginViaUi,
  startTestServer,
  type TestServer,
  waitForVoffice,
} from "./server.ts";

let server: TestServer;

test.beforeAll(async () => {
  server = await startTestServer();
});

test.afterAll(async () => {
  await server.stop();
});

async function glassViolations(page: Page): Promise<string[]> {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return typeof timing?.iterations === "number" && Number.isFinite(timing.iterations);
    });
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(
      (violation) => `${violation.id}: ${violation.nodes.map((n) => n.target.join(" ")).join(", ")}`
    );
}

test("display theme: Liquid Glass is the sole default and ignores a legacy Paper & Brass preference", async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("voffice.theme.v1", JSON.stringify({ version: 1, theme: "paper" }));
    } catch {
      // Storage can throw in privacy contexts; the theme must not depend on it.
    }
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  try {
    await page.goto(server.baseUrl, { waitUntil: "domcontentloaded" });
    await waitForVoffice(page);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "glass");
    await loginViaUi(page, server.baseUrl, ADMIN_USER, ADMIN_PASS);
    await expect(page.locator("#selfCard")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "glass");

    const initialGlass = await page.evaluate(() => {
      const root = document.getElementById("selfCard")!;
      return {
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        selfCardBackdrop: getComputedStyle(root).backdropFilter,
      };
    });
    expect(initialGlass.colorScheme).toBe("dark");
    expect(initialGlass.selfCardBackdrop).toContain("blur");

    await page.click("#accountBtn");
    await expect(page.locator("#accountModal .account-dialog")).toBeVisible();
    await expect(page.locator("#appearanceTitle")).toHaveCount(0);
    await expect(page.locator("#accountModal .appearance-panel")).toHaveCount(0);
    await expect(page.locator('#accountModal input[name="appTheme"]')).toHaveCount(0);
    await expect(page.locator("#accountModal")).not.toContainText("Paper & Brass");
    await expect(page.locator("#accountModal")).not.toContainText("Liquid Glass");
    const glassStyles = await page.evaluate(() => {
      const dialog = document.querySelector("#accountModal .account-dialog")!;
      const root = document.querySelector("#selfCard")!;
      return {
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
        dialogBackdrop: getComputedStyle(dialog).backdropFilter,
        dialogBackground: getComputedStyle(dialog).backgroundColor,
        selfCardBackdrop: getComputedStyle(root).backdropFilter,
      };
    });
    expect(glassStyles.colorScheme).toBe("dark");
    expect(glassStyles.dialogBackdrop).toContain("blur");
    expect(glassStyles.dialogBackground).toMatch(/^rgba\(/);
    expect(glassStyles.selfCardBackdrop).toContain("blur");
    expect(await glassViolations(page)).toEqual([]);

    await page.click("#closeAccount");
    await expect(page.locator("#selfCard")).toBeVisible();
    expect(await glassViolations(page)).toEqual([]);

    // Top-left instrument rail: equal 42px glass buttons, one aligned row,
    // uniform 8px gaps, legible hover feedback with cyan icons, and a gear
    // tooltip anchored inside the viewport instead of clipping at the left edge.
    const rail = await page.evaluate(() => {
      const els = ["#gearBtn", "#zoomIn", "#zoomFit", "#zoomOut", "#goToCharacter"].map(
        (selector) => document.querySelector(selector) as HTMLElement
      );
      return els.map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
      });
    });
    expect(rail.every((item) => item.y === 24 && item.width === 42 && item.height === 42)).toBe(
      true
    );
    const railGaps = rail
      .slice(1)
      .map((item, index) => item.x - (rail[index]!.x + rail[index]!.width));
    expect(railGaps).toEqual([8, 8, 8, 8]);

    await page.hover("#gearBtn");
    const gearHover = await page.evaluate(() => {
      const button = document.getElementById("gearBtn")!;
      const svg = button.querySelector("svg")!;
      return {
        background: getComputedStyle(button).backgroundColor,
        icon: getComputedStyle(svg).stroke,
        tooltipLeft: getComputedStyle(button, "::before").left,
        tooltipVisibility: getComputedStyle(button, "::before").visibility,
      };
    });
    expect(gearHover.background).toBe("rgba(38, 44, 56, 0.74)");
    expect(gearHover.icon).toBe("rgb(100, 210, 255)");
    expect(gearHover.tooltipLeft).toBe("0px");
    expect(gearHover.tooltipVisibility).toBe("visible");
    await page.hover("#zoomIn");
    const zoomHover = await page.evaluate(() => {
      const button = document.getElementById("zoomIn")!;
      return {
        background: getComputedStyle(button).backgroundColor,
        icon: getComputedStyle(button.querySelector("svg")!).stroke,
      };
    });
    expect(zoomHover.background).toBe("rgba(40, 45, 57, 0.7)");
    expect(zoomHover.icon).toBe("rgb(100, 210, 255)");

    // Messages inbox search input is borderless inside the glass capsule.
    await page.click("#chatBubble");
    await expect(page.locator("#chatLedger")).toBeVisible();
    await page.click("#ltab-whisper");
    await expect(page.locator("#dmInboxSearch")).toBeVisible();
    const search = await page.evaluate(() => {
      const input = document.getElementById("dmInboxSearch")!;
      const wrap = input.closest(".picker-search")!;
      const inputStyle = getComputedStyle(input);
      const wrapStyle = getComputedStyle(wrap);
      return {
        border: inputStyle.borderStyle,
        radius: inputStyle.borderRadius,
        background: inputStyle.backgroundColor,
        wrapRadius: wrapStyle.borderRadius,
        wrapBackground: wrapStyle.backgroundColor,
      };
    });
    expect(search.border).toBe("none");
    expect(search.radius).toBe("0px");
    expect(search.background).toBe("rgba(0, 0, 0, 0)");
    expect(search.wrapRadius).toBe("999px");
    expect(search.wrapBackground).toBe("rgba(6, 8, 12, 0.42)");
    await page.click("#ledgerClose");
    await expect(page.locator("#chatLedger")).toBeHidden();

    // Conversation dock dropdowns: mic/share splits read as joined glass
    // capsules with crisp chevrons and consistent hover/open feedback.
    const splits = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const split = document.querySelector(".dock-split:has(#dockMicCaret)")!;
      return {
        mic: box("#dockMicBtn"),
        micCaret: box("#dockMicCaret"),
        share: box("#dockShareBtn"),
        shareCaret: box("#dockShareCaret"),
        splitRadius: getComputedStyle(split).borderRadius,
        splitBorder: getComputedStyle(split).borderStyle,
        caretChevron: getComputedStyle(document.querySelector("#dockMicCaret .dock-caret-chevron")!)
          .display,
        caretGlyph: getComputedStyle(document.querySelector("#dockMicCaret .dock-caret-glyph")!)
          .display,
      };
    });
    expect(splits.splitRadius).toBe("999px");
    expect(splits.splitBorder).toBe("solid");
    expect(splits.caretChevron).toBe("block");
    expect(splits.caretGlyph).toBe("none");
    expect(splits.mic.height).toBe(29);
    expect(splits.micCaret.width).toBe(30);
    expect(splits.micCaret.height).toBe(29);
    expect(Math.abs(splits.micCaret.x - (splits.mic.x + splits.mic.width))).toBeLessThan(0.1);
    expect(Math.abs(splits.micCaret.y - splits.mic.y)).toBeLessThan(0.1);
    expect(Math.abs(splits.shareCaret.x - (splits.share.x + splits.share.width))).toBeLessThan(0.1);
    expect(Math.abs(splits.shareCaret.y - splits.share.y)).toBeLessThan(0.1);

    await page.hover("#dockMicCaret");
    const caretHover = await page.evaluate(() => {
      const caret = document.getElementById("dockMicCaret")!;
      return {
        background: getComputedStyle(caret).backgroundColor,
        icon: getComputedStyle(caret.querySelector(".dock-caret-chevron")!).stroke,
        dividerOpacity: getComputedStyle(caret.closest(".dock-split")!, "::before").opacity,
        expanded: caret.getAttribute("aria-expanded"),
      };
    });
    expect(caretHover.background).toBe("rgba(255, 255, 255, 0.13)");
    expect(caretHover.icon).toBe("rgb(100, 210, 255)");
    expect(caretHover.dividerOpacity).toBe("0");
    expect(caretHover.expanded).toBe("false");

    await page.click("#dockMicCaret");
    await expect(page.locator("#dockMicCaret")).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator("#dockMicPopover")).toBeVisible();
    expect(await glassViolations(page)).toEqual([]);
    const micMenu = await page.evaluate(() => {
      const popover = document.getElementById("dockMicPopover")!;
      const action = popover.querySelector<HTMLElement>(".dock-pop-action")!;
      const actionStyle = getComputedStyle(action);
      const row = popover.querySelector<HTMLElement>(".dock-pop-row")!;
      const key = popover.querySelector("kbd")!;
      const caret = document.getElementById("dockMicCaret")!;
      return {
        background: getComputedStyle(popover).backgroundColor,
        radius: getComputedStyle(popover).borderRadius,
        width: Math.round(popover.getBoundingClientRect().width),
        actionHeight: Math.round(action.getBoundingClientRect().height),
        actionNowrap:
          actionStyle.whiteSpace === "nowrap" && action.scrollWidth <= action.clientWidth,
        rowBorder: getComputedStyle(row).borderBottomStyle,
        keyHeight: Math.round(key.getBoundingClientRect().height),
        keyRadius: getComputedStyle(key).borderRadius,
        chevronTransform: getComputedStyle(caret.querySelector(".dock-caret-chevron")!).transform,
      };
    });
    expect(micMenu.background).toBe("rgba(16, 18, 25, 0.94)");
    expect(micMenu.radius).toBe("20px");
    expect(micMenu.width).toBe(232);
    expect(micMenu.actionHeight).toBe(34);
    expect(micMenu.actionNowrap).toBe(true);
    expect(micMenu.rowBorder).toBe("solid");
    expect(micMenu.keyHeight).toBe(20);
    expect(micMenu.keyRadius).toBe("6px");
    expect(micMenu.chevronTransform).toBe("matrix(-1, 0, 0, -1, 0, 0)");

    await page.hover("#dockMicPopover .dock-pop-action");
    const actionHover = await page.evaluate(() => {
      const style = getComputedStyle(document.querySelector("#dockMicPopover .dock-pop-action")!);
      return { background: style.backgroundColor, border: style.borderTopColor };
    });
    expect(actionHover.background).toMatch(/^rgba\(255, 255, 255, 0\.08\d*\)$/);
    expect(actionHover.border).toBe("rgba(255, 255, 255, 0.16)");
    await page.click("#dockMicCaret");
    await expect(page.locator("#dockMicPopover")).toBeHidden();

    await page.click("#dockStatusBtn");
    await expect(page.locator("#dockStatusPopover")).toBeVisible();
    expect(await glassViolations(page)).toEqual([]);
    const statusMenu = await page.evaluate(() => {
      const popover = document.getElementById("dockStatusPopover")!;
      const buttons = [...popover.querySelectorAll<HTMLElement>(".dock-pop-action")];
      const active = buttons.find((button) => button.classList.contains("active"))!;
      const activeStyle = getComputedStyle(active);
      return {
        width: Math.round(popover.getBoundingClientRect().width),
        activeBackground: activeStyle.backgroundColor,
        activeColor: activeStyle.color,
        activeCheck: getComputedStyle(active, "::after").content,
        inputHeight: Math.round(popover.querySelector("input")!.getBoundingClientRect().height),
        inputRadius: getComputedStyle(popover.querySelector("input")!).borderRadius,
      };
    });
    expect(statusMenu.width).toBe(238);
    expect(statusMenu.activeBackground).toBe("rgba(10, 132, 255, 0.28)");
    expect(statusMenu.activeColor).toBe("rgb(100, 210, 255)");
    expect(statusMenu.activeCheck).toContain("✓");
    expect(statusMenu.inputHeight).toBe(31);
    expect(statusMenu.inputRadius).toBe("999px");

    await page.locator("#dockStatusPopover .dock-pop-action").filter({ hasText: "Away" }).hover();
    const awayHover = await page.evaluate(() => {
      const away = [
        ...document.querySelectorAll<HTMLElement>("#dockStatusPopover .dock-pop-action"),
      ].find((button) => button.textContent?.trim() === "Away")!;
      const style = getComputedStyle(away);
      return { background: style.backgroundColor, border: style.borderTopColor };
    });
    expect(awayHover.background).toMatch(/^rgba\(255, 255, 255, 0\.08\d*\)$/);
    expect(awayHover.border).toBe("rgba(255, 255, 255, 0.16)");
    await page.click("#dockStatusBtn");
    await expect(page.locator("#dockStatusPopover")).toBeHidden();

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForVoffice(page);
    await expect(page.locator("#selfCard")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "glass");
    expect(
      await page.evaluate(
        () => getComputedStyle(document.getElementById("selfCard")!).backdropFilter
      )
    ).toContain("blur");
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(
      "dark"
    );
    // The legacy Paper & Brass preference stays untouched and inert; Liquid
    // Glass remains active with no theme picker after reload.
    expect(await page.evaluate(() => localStorage.getItem("voffice.theme.v1"))).toBe(
      JSON.stringify({ version: 1, theme: "paper" })
    );
    await page.click("#accountBtn");
    await expect(page.locator("#accountModal .account-dialog")).toBeVisible();
    await expect(page.locator("#accountModal .appearance-panel")).toHaveCount(0);
    await expect(page.locator("#accountModal")).not.toContainText("Paper & Brass");
    await page.click("#closeAccount");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
