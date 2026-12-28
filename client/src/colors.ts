// Colour tokens and contrast helpers. Helper functions keep sender labels legible by
// darkening participant hues until ≥ 4.5:1 on paper, and the Vitest suite
// asserts the pinned component pairs.

export const PALETTE = {
  paper: "#F7EFDF",
  paper2: "#EFE3CC",
  ink: "#2A2118",
  inkSoft: "#5C4F40",
  brass: "#C9973E",
  brassDeep: "#A87A2B",
  ember: "#E2673F",
  sage: "#7C9A6D",
  dusk: "#1B2735",
  // chip grounds darkened until paper text passes ≥ 4.5:1 (DESIGN
  // "Accessibility": component chips — occupancy, unread, whisper strip)
  chipBrass: "#89672A",
  chipEmber: "#B05031",
} as const;

export const PAPER_BG = PALETTE.paper;
export const MIN_CONTRAST = 4.5;

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/// A soft glow color (voice ring, avatar tags): rgba from a hex color.
export function hexToGlow(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r},${g},${b},.5)`;
}

function channelLum(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function luminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * channelLum(r) + 0.7152 * channelLum(g) + 0.0722 * channelLum(b);
}

/// WCAG contrast ratio between two hex colors (1..21).
export function contrastRatio(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/// Darken a hex color toward black until it passes `min` on `bg`.
export function darkenForContrast(hex: string, bg: string, min = MIN_CONTRAST): string {
  let { r, g, b } = hexToRgb(hex);
  for (let i = 0; i < 40; i++) {
    if (contrastRatio(rgbToHex(r, g, b), bg) >= min) break;
    r *= 0.82;
    g *= 0.82;
    b *= 0.82;
  }
  return rgbToHex(r, g, b);
}

/// The participant hue arrives as `hsl(h,55%,45%)` from the server; convert
/// to the darkened hex the sender labels actually render in (never the raw
/// 45% token).
export function senderLabelColor(hsl: string, bg = PAPER_BG): string {
  const hex = hslToHex(hsl);
  return darkenForContrast(hex, bg);
}

export function hslToHex(hsl: string): string {
  const m = hsl.match(/hsl\((\d+),(\d+)%,(\d+)%\)/);
  if (!m) return "#2A2118";
  return hslToHexRaw(Number(m[1]), Number(m[2]), Number(m[3]));
}

export function hslToHexRaw(h: number, s: number, l: number): string {
  const S = s / 100;
  const L = l / 100;
  const c = (1 - Math.abs(2 * L - 1)) * S;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const m = L - c / 2;
  let rgb: [number, number, number];
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const c8 = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${c8(rgb[0])}${c8(rgb[1])}${c8(rgb[2])}`;
}

/// The pinned component pairs the port tests.
/// Every entry must hold ≥ 4.5:1; the suite fails otherwise.
export const PINNED_CONTRAST_PAIRS: Array<[string, string, string]> = [
  ["ink on paper", PALETTE.ink, PALETTE.paper],
  ["ink-soft on paper (large text)", PALETTE.inkSoft, PALETTE.paper],
  ["paper on chip-brass (occupancy chip)", PALETTE.paper, PALETTE.chipBrass],
  ["paper on chip-ember (unread count)", PALETTE.paper, PALETTE.chipEmber],
  ["ink on paper2 (whisper strip)", PALETTE.ink, PALETTE.paper2],
  ["paper on ink (toasts)", PALETTE.paper, PALETTE.dusk],
];
