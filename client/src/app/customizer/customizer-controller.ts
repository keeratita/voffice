import {
  type CharacterLook,
  changeCharacterGender,
  cloneCharacterLook,
  encodeCharacterStyle,
  localFrameIndex,
  lookForStyle,
  lookFromPreset,
  sanitizeCharacterLook,
} from "../../map/character/catalog";
import {
  type CharacterCompositor,
  type CharacterDir,
  drawCharacterCell,
} from "../../map/stack/characterCompositor";
import {
  CUSTOMIZER_PREVIEW_H,
  CUSTOMIZER_PREVIEW_SCALE,
  CUSTOMIZER_PREVIEW_W,
  CUSTOMIZER_SWATCH_H,
  CUSTOMIZER_SWATCH_W,
  CUSTOMIZER_THUMB_H,
  CUSTOMIZER_THUMB_SCALE,
  CUSTOMIZER_THUMB_W,
  type CustomizerMode,
  type CustomizerOptionDef,
  presetById,
  thumbnailLookFor,
} from "./customizer-model";

/**
 * Framework-free customizer domain controller: owns the working
 * Character draft, applies catalog option selections immutably, and paints
 * preview/tile/snapshot canvases through the shared CharacterCompositor.
 */
export class CustomizerController {
  private draftLook: CharacterLook;
  private compositor: CharacterCompositor | null = null;

  constructor(style: string = "", compositor: CharacterCompositor | null = null) {
    this.draftLook = cloneCharacterLook(lookForStyle(style));
    this.compositor = compositor;
  }

  setCompositor(compositor: CharacterCompositor | null): void {
    this.compositor = compositor;
  }

  reset(style: string): void {
    this.draftLook = cloneCharacterLook(lookForStyle(style));
  }

  get draft(): CharacterLook {
    return this.draftLook;
  }

  /** Apply one option card selection; returns false when gated/invalid. */
  applyOption(option: CustomizerOptionDef): boolean {
    switch (option.kind) {
      case "preset": {
        const preset = option.presetId ? presetById(option.presetId) : null;
        if (!preset) return false;
        this.draftLook = cloneCharacterLook(lookFromPreset(preset));
        return true;
      }
      case "gender": {
        if (!option.genderId) return false;
        const next = changeCharacterGender(this.draftLook, option.genderId);
        if (!next) return false;
        this.draftLook = next;
        return true;
      }
      case "style": {
        if (!option.styleField || option.styleIndex === undefined) return false;
        const next = cloneCharacterLook(this.draftLook);
        (next as unknown as Record<string, number>)[option.styleField] = option.styleIndex;
        this.draftLook = next;
        return true;
      }
      case "palette": {
        if (!option.paletteGroup || !option.paletteId) return false;
        const next = cloneCharacterLook(this.draftLook);
        (next as unknown as Record<string, string>)[option.paletteGroup] = option.paletteId;
        this.draftLook = next;
        return true;
      }
    }
  }

  encodeCurrent(): string {
    return encodeCharacterStyle(sanitizeCharacterLook(this.draftLook));
  }

  paintCharacter(
    canvas: HTMLCanvasElement | null,
    look: CharacterLook,
    width: number,
    height: number,
    scale: number
  ): void {
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    if (!this.compositor) return;
    const cell = this.compositor.getFrame(
      sanitizeCharacterLook(look),
      localFrameIndex("S", "stand", 0)
    );
    const x = Math.round((width - cell.width * scale) / 2);
    const y = height - cell.height * scale;
    drawCharacterCell(ctx, cell, x, y, scale);
  }

  paintSwatch(
    canvas: HTMLCanvasElement | null,
    ramp: readonly (readonly number[])[],
    width: number = CUSTOMIZER_SWATCH_W,
    height: number = CUSTOMIZER_SWATCH_H
  ): void {
    const ctx = canvas?.getContext("2d");
    if (!ctx || !ramp.length) return;
    ctx.clearRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = false;
    for (let i = 0; i < ramp.length; i++) {
      const x0 = Math.floor((i * width) / ramp.length);
      const x1 = Math.floor(((i + 1) * width) / ramp.length);
      if (x1 <= x0) continue;
      const rgb = ramp[i] ?? [0, 0, 0];
      ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
      ctx.fillRect(x0, 0, x1 - x0, height);
    }
  }

  paintOptionThumb(
    canvas: HTMLCanvasElement | null,
    option: CustomizerOptionDef,
    base: CharacterLook
  ): void {
    const look = thumbnailLookFor(option, base);
    if (!look) return;
    this.paintCharacter(
      canvas,
      look,
      CUSTOMIZER_THUMB_W,
      CUSTOMIZER_THUMB_H,
      CUSTOMIZER_THUMB_SCALE
    );
  }

  paintPreview(
    canvas: HTMLCanvasElement | null,
    look: CharacterLook,
    dir: CharacterDir,
    mode: CustomizerMode,
    frame: number
  ): void {
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, CUSTOMIZER_PREVIEW_W, CUSTOMIZER_PREVIEW_H);
    ctx.imageSmoothingEnabled = false;
    if (!this.compositor) return;
    const localFrame =
      mode === "stand" ? localFrameIndex(dir, "stand", 0) : localFrameIndex(dir, "walk", frame);
    const cell = this.compositor.getFrame(look, localFrame);
    const x = Math.round((CUSTOMIZER_PREVIEW_W - cell.width * CUSTOMIZER_PREVIEW_SCALE) / 2);
    const y = CUSTOMIZER_PREVIEW_H - cell.height * CUSTOMIZER_PREVIEW_SCALE;
    drawCharacterCell(ctx, cell, x, y, CUSTOMIZER_PREVIEW_SCALE);
  }
}

export function previewFrameFor(now: number, mode: CustomizerMode, reducedMotion: boolean): number {
  // Under reduced motion the previews freeze on the first frame; mode/look
  // changes still recompose immediately through redrawPreview.
  return mode === "stand" || reducedMotion ? 0 : Math.floor((now % 1000) / 125) % 8;
}
