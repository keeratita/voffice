// Shared hard-pixel / palette-lock assertion for stack output tests.
// Every opaque pixel must be a deliberate palette token (packed 32-bit RGBA)
// and no partial-alpha pixel may survive any painting step.

import type { PixelBuffer } from "../../src/map/stack";
import { unpackColor } from "../../src/map/stack";

export function assertPaletteLocked(
  buffer: PixelBuffer,
  allowed: ReadonlySet<number>,
  label = "buffer"
): void {
  const bad = new Map<number, number>();
  for (let i = 0; i < buffer.data.length; i++) {
    const px = buffer.data[i] >>> 0;
    const a = px >>> 24;
    if (a === 0) continue;
    if (a !== 255) {
      throw new Error(`${label}: partial-alpha pixel ${px.toString(16)} at index ${i}`);
    }
    if (!allowed.has(px) && bad.size < 8) bad.set(px, i);
  }
  if (bad.size > 0) {
    const sample = [...bad.entries()]
      .map(([px, i]) => {
        const { r, g, b, a } = unpackColor(px);
        return `#${i} rgb(${r},${g},${b}) a=${a}`;
      })
      .join(", ");
    throw new Error(`${label}: ${bad.size} non-palette colour(s): ${sample}`);
  }
}
