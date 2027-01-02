// Pure semantic document mutators for Home pod decoration.

import type { PodDecorDoc } from "../wire";

export const DEFAULT_RUG_RECT = { x: 24, y: 68, w: 80, h: 52 } as const;

export function applyFloorTheme(doc: PodDecorDoc, theme: string | null): void {
  doc.floorTheme = theme;
}

export function applyToggleRug(doc: PodDecorDoc, pattern: string): void {
  if (doc.rug && doc.rug.pattern === pattern) {
    doc.rug = null;
    return;
  }
  const theme = doc.rug?.theme ?? doc.floorTheme ?? "coral";
  doc.rug = doc.rug ? { ...doc.rug, pattern } : { pattern, theme, ...DEFAULT_RUG_RECT };
}

export function applyRugPattern(doc: PodDecorDoc, pattern: string): boolean {
  if (!doc.rug) return false;
  doc.rug = { ...doc.rug, pattern };
  return true;
}

export function applyRugTheme(doc: PodDecorDoc, theme: string): boolean {
  if (!doc.rug) return false;
  doc.rug = { ...doc.rug, theme };
  return true;
}

export function applyRestoreHiddenBaseProp(doc: PodDecorDoc, id: string): boolean {
  const prev = doc.hiddenBaseProps ?? [];
  if (!prev.includes(id)) return false;
  doc.hiddenBaseProps = prev.filter((item) => item !== id);
  return true;
}
