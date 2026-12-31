// Bundled owner for the scene's animated critter/decor overlays: the sleeping
// cat, spawn corgi, bench husky and fountain water. Keeps OfficeScene's
// lifecycle/picking wiring small while preserving each layer's manual-clock,
// overview-hiding and reduced-motion behavior.

import type { CanvasStageHost } from "./canvas-stage";
import type { LayoutFixtures } from "../map/stack";
import { OfficeCatLayer, catAnchors } from "./office-cat";
import { OfficeCorgiLayer, corgiAnchors } from "./office-corgi";
import { OfficeFountainLayer, fountainAnchors } from "./office-fountain";
import { OfficeHuskyLayer, huskyAnchors } from "./office-husky";
import { OFFICE_STATUS } from "./officeMessages";

export type PetHover = "cat" | "corgi" | "husky" | null;

export interface PetPick {
  kind?: string;
  id?: string;
}

export class OfficeAnimals {
  private readonly catLayer: OfficeCatLayer;
  private readonly corgiLayer: OfficeCorgiLayer;
  private readonly huskyLayer: OfficeHuskyLayer;
  private readonly fountainLayer: OfficeFountainLayer;
  private readonly catIds: Set<string>;

  constructor(scene: CanvasStageHost, fixtures: LayoutFixtures) {
    const catProps = catAnchors(fixtures);
    this.catIds = new Set(catProps.map((a) => a.id));
    this.catLayer = new OfficeCatLayer(scene, catProps);
    this.corgiLayer = new OfficeCorgiLayer(scene, corgiAnchors(fixtures));
    this.huskyLayer = new OfficeHuskyLayer(scene, huskyAnchors(fixtures));
    this.fountainLayer = new OfficeFountainLayer(scene, fountainAnchors(fixtures));
  }

  setOverview(overview: boolean): void {
    this.catLayer.setOverview(overview);
    this.corgiLayer.setOverview(overview);
    this.huskyLayer.setOverview(overview);
    this.fountainLayer.setOverview(overview);
  }

  step(nowMs: number, overview: boolean, reducedMotion: boolean): void {
    this.catLayer.step(nowMs, overview, reducedMotion);
    this.corgiLayer.step(nowMs, overview, reducedMotion);
    this.huskyLayer.step(nowMs, overview, reducedMotion);
    this.fountainLayer.step(nowMs, overview, reducedMotion);
  }

  /** Click handling for critter overlays; returns the status cue when one fired. */
  click(
    wx: number,
    wy: number,
    nowMs: number,
    reducedMotion: boolean,
    pick: PetPick | null
  ): string | null {
    const catId =
      pick?.kind === "prop" && this.catIds.has(pick.id ?? "")
        ? (pick.id ?? null)
        : !pick
          ? (this.catLayer.catAtPoint(wx, wy)?.id ?? null)
          : null;
    if (catId && this.catLayer.triggerYawn(catId, nowMs, reducedMotion)) {
      return OFFICE_STATUS.catYawn;
    }
    if (pick) return null;
    const corgi = this.corgiLayer.corgiAtPoint(wx, wy);
    if (corgi && this.corgiLayer.triggerShake(corgi.id, nowMs, reducedMotion)) {
      return OFFICE_STATUS.corgiShake;
    }
    const husky = this.huskyLayer.huskyAtPoint(wx, wy);
    if (husky && this.huskyLayer.triggerHowl(husky.id, nowMs, reducedMotion)) {
      return OFFICE_STATUS.huskyHowl;
    }
    return null;
  }

  hoverAt(wx: number, wy: number): PetHover {
    if (this.catLayer.catAtPoint(wx, wy)) return "cat";
    if (this.corgiLayer.corgiAtPoint(wx, wy)) return "corgi";
    if (this.huskyLayer.huskyAtPoint(wx, wy)) return "husky";
    return null;
  }

  /** Toggle pointer cursor classes for all critters (seat hover wins). */
  syncHover(canvas: HTMLElement | null, seat: boolean, wx: number, wy: number): void {
    const pet = seat ? null : this.hoverAt(wx, wy);
    canvas?.classList.toggle("cat-hover", pet === "cat");
    canvas?.classList.toggle("corgi-hover", pet === "corgi");
    canvas?.classList.toggle("husky-hover", pet === "husky");
  }

  clearHover(canvas: HTMLElement | null): void {
    canvas?.classList.remove("cat-hover", "corgi-hover", "husky-hover");
  }

  catState(): ReturnType<OfficeCatLayer["state"]> {
    return this.catLayer.state();
  }

  corgiState(): ReturnType<OfficeCorgiLayer["state"]> {
    return this.corgiLayer.state();
  }

  huskyState(): ReturnType<OfficeHuskyLayer["state"]> {
    return this.huskyLayer.state();
  }

  fountainState(): ReturnType<OfficeFountainLayer["state"]> {
    return this.fountainLayer.state();
  }

  destroy(): void {
    this.catLayer.destroy();
    this.corgiLayer.destroy();
    this.huskyLayer.destroy();
    this.fountainLayer.destroy();
  }
}
