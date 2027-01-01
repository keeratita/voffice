// Shared keyboard chords for office media controls, Mini mode and map zoom:
// Alt+M / Alt+S and Alt+Plus/Minus/0 on Windows and Linux; Cmd equivalents on
// macOS. Matching uses KeyboardEvent.code so transformed Option/layout key
// values still resolve to the physical key; callers guard focus/typing/modals
// before invoking their actions.

export type ShortcutPlatform = "mac" | "other";

export const MEDIA_SHORTCUTS = {
  mic: { code: "KeyM", letter: "M" },
  share: { code: "KeyS", letter: "S" },
} as const;

export type MediaShortcut = keyof typeof MEDIA_SHORTCUTS;

export type ZoomShortcut = "in" | "out" | "fit";

export const ZOOM_SHORTCUT_KEYS = {
  in: { label: "Plus" },
  out: { label: "Minus" },
  fit: { label: "0" },
} as const;

export interface MediaShortcutEvent {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  code?: string;
  key?: string;
}

function currentPlatform(): string {
  if (typeof navigator === "undefined") return "";
  const data = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  return (data?.platform || navigator.platform || navigator.userAgent || "").toString();
}

/** Classify a navigator.platform / userAgentData.platform value as macOS or other. */
export function shortcutPlatform(platform?: string | null): ShortcutPlatform {
  const value = platform === undefined ? currentPlatform() : (platform ?? "");
  return /mac|iphone|ipad|ipod/i.test(value) ? "mac" : "other";
}

export function mediaShortcutLabel(
  shortcut: MediaShortcut,
  platform: ShortcutPlatform = shortcutPlatform()
): string {
  const modifier = platform === "mac" ? "Cmd" : "Alt";
  return `${modifier}+${MEDIA_SHORTCUTS[shortcut].letter}`;
}

export function mediaShortcutLabels(platform: ShortcutPlatform = shortcutPlatform()): {
  mic: string;
  share: string;
} {
  return {
    mic: mediaShortcutLabel("mic", platform),
    share: mediaShortcutLabel("share", platform),
  };
}

/** WAI-ARIA aria-keyshortcuts syntax uses Meta for macOS Command. */
export function mediaShortcutAriaLabels(platform: ShortcutPlatform = shortcutPlatform()): {
  mic: string;
  share: string;
} {
  const modifier = platform === "mac" ? "Meta" : "Alt";
  return {
    mic: `${modifier}+${MEDIA_SHORTCUTS.mic.letter}`,
    share: `${modifier}+${MEDIA_SHORTCUTS.share.letter}`,
  };
}

export function zoomShortcutLabels(platform: ShortcutPlatform = shortcutPlatform()): {
  in: string;
  out: string;
  fit: string;
} {
  const modifier = platform === "mac" ? "Cmd" : "Alt";
  return {
    in: `${modifier}+${ZOOM_SHORTCUT_KEYS.in.label}`,
    out: `${modifier}+${ZOOM_SHORTCUT_KEYS.out.label}`,
    fit: `${modifier}+${ZOOM_SHORTCUT_KEYS.fit.label}`,
  };
}

export function zoomShortcutAriaLabels(platform: ShortcutPlatform = shortcutPlatform()): {
  in: string;
  out: string;
  fit: string;
} {
  const modifier = platform === "mac" ? "Meta" : "Alt";
  return {
    in: `${modifier}+=`,
    out: `${modifier}+-`,
    fit: `${modifier}+0`,
  };
}

/** Resolve an allowlisted platform modifier chord, ignoring repeats and extra modifiers. */
export function matchMediaShortcut(
  event: MediaShortcutEvent,
  platform: ShortcutPlatform = shortcutPlatform()
): MediaShortcut | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (event.ctrlKey || event.shiftKey) return null;
  if (platform === "mac") {
    if (!event.metaKey || event.altKey) return null;
  } else {
    if (!event.altKey || event.metaKey) return null;
  }
  const code =
    event.code || (event.key && /^[a-z]$/i.test(event.key) ? `Key${event.key.toUpperCase()}` : "");
  if (code === MEDIA_SHORTCUTS.mic.code) return "mic";
  if (code === MEDIA_SHORTCUTS.share.code) return "share";
  return null;
}

/** Match platform-modifier zoom chords: +/= in, - out, 0 fit. */
export function matchZoomShortcut(
  event: MediaShortcutEvent,
  platform: ShortcutPlatform = shortcutPlatform()
): ZoomShortcut | null {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey) return null;
  if (platform === "mac") {
    if (!event.metaKey || event.altKey) return null;
  } else {
    if (!event.altKey || event.metaKey) return null;
  }
  const code = event.code ?? "";
  const key = event.key ?? "";
  // Top-row '=' with Shift maps to '+' on most layouts; accept either chord.
  if (code === "Equal" || code === "NumpadAdd" || key === "+" || key === "=") return "in";
  if (event.shiftKey) return null;
  if (code === "Minus" || code === "NumpadSubtract" || key === "-") return "out";
  if (code === "Digit0" || code === "Numpad0" || key === "0") return "fit";
  return null;
}
