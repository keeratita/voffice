// Shared keyboard chords for office media controls, Mini mode and map zoom.
// One descriptor table drives matching, visible labels and aria-keyshortcuts so
// copy cannot drift from behaviour. Media chords use Alt/Option on every
// platform (never the reserved macOS Cmd+M/Cmd+S window/page chords); zoom
// chords use Cmd on macOS and Alt elsewhere. Matching uses KeyboardEvent.code
// so Option/layout-transformed key values still resolve to the physical key.

export type ShortcutPlatform = "mac" | "other";

export type ShortcutAction = "mic" | "share" | "zoomIn" | "zoomOut" | "zoomFit";
export type ShortcutGroup = "media" | "zoom";

export type ShortcutLabels = Record<ShortcutAction, string>;

export interface ShortcutPresentation {
  labels: ShortcutLabels;
  aria: ShortcutLabels;
}

export interface MediaShortcutLabels {
  mic: string;
  share: string;
}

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

type ModifierScheme = "alt" | "primary";

interface ShortcutDefinition {
  group: ShortcutGroup;
  modifier: ModifierScheme;
  /** Physical keys (KeyboardEvent.code) accepted for this chord. */
  codes: readonly string[];
  /** Layout-independent key labels for fallback when `code` is absent. */
  keys: readonly string[];
  /** Also match `keys` when `code` is a different physical key (e.g. non-US +/-). */
  matchKeyWithCode?: boolean;
  /** Visible key label on platforms without a printable single key. */
  displayKey: string;
  /** Visible key label on all platforms when printable. */
  letter?: string;
  /** WAI-ARIA `aria-keyshortcuts` key token. */
  ariaKey: string;
  /** Shift is accepted for keys whose shifted glyph is the same chord (+). */
  allowShift?: boolean;
}

const DEFINITIONS: Record<ShortcutAction, ShortcutDefinition> = {
  mic: {
    group: "media",
    modifier: "alt",
    codes: ["KeyM"],
    keys: ["m"],
    letter: "M",
    displayKey: "M",
    ariaKey: "M",
  },
  share: {
    group: "media",
    modifier: "alt",
    codes: ["KeyS"],
    keys: ["s"],
    letter: "S",
    displayKey: "S",
    ariaKey: "S",
  },
  zoomIn: {
    group: "zoom",
    modifier: "primary",
    codes: ["Equal", "NumpadAdd"],
    keys: ["+", "="],
    matchKeyWithCode: true,
    displayKey: "Plus",
    ariaKey: "=",
    allowShift: true,
  },
  zoomOut: {
    group: "zoom",
    modifier: "primary",
    codes: ["Minus", "NumpadSubtract"],
    keys: ["-"],
    matchKeyWithCode: true,
    displayKey: "Minus",
    ariaKey: "-",
  },
  zoomFit: {
    group: "zoom",
    modifier: "primary",
    codes: ["Digit0", "Numpad0"],
    keys: ["0"],
    matchKeyWithCode: true,
    displayKey: "0",
    ariaKey: "0",
  },
};

const ACTIONS = Object.keys(DEFINITIONS) as ShortcutAction[];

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

function displayModifier(modifier: ModifierScheme, platform: ShortcutPlatform): string {
  if (modifier === "alt") return platform === "mac" ? "Option" : "Alt";
  return platform === "mac" ? "Cmd" : "Alt";
}

function ariaModifier(modifier: ModifierScheme, platform: ShortcutPlatform): string {
  if (modifier === "alt") return "Alt";
  return platform === "mac" ? "Meta" : "Alt";
}

function labelFor(def: ShortcutDefinition, platform: ShortcutPlatform): string {
  return `${displayModifier(def.modifier, platform)}+${def.letter ?? def.displayKey}`;
}

function ariaFor(def: ShortcutDefinition, platform: ShortcutPlatform): string {
  return `${ariaModifier(def.modifier, platform)}+${def.ariaKey}`;
}

/** Visible labels and aria-keyshortcuts tokens derived from the same table. */
export function shortcutCopy(
  platform: ShortcutPlatform = shortcutPlatform()
): ShortcutPresentation {
  const labels = {} as ShortcutLabels;
  const aria = {} as ShortcutLabels;
  for (const action of ACTIONS) {
    const def = DEFINITIONS[action];
    labels[action] = labelFor(def, platform);
    aria[action] = ariaFor(def, platform);
  }
  return { labels, aria };
}

function modifierMatches(
  event: MediaShortcutEvent,
  modifier: ModifierScheme,
  platform: ShortcutPlatform
): boolean {
  if (event.ctrlKey) return false;
  if (modifier === "alt") return event.altKey && !event.metaKey;
  if (platform === "mac") return event.metaKey && !event.altKey;
  return event.altKey && !event.metaKey;
}

/**
 * Resolve an allowlisted platform-modifier chord for a shortcut group,
 * ignoring repeats, composing input, extra modifiers and default-prevented
 * events. Callers remain responsible for focus/modal/visibility guards.
 */
export function matchShortcut(
  event: MediaShortcutEvent,
  group: ShortcutGroup,
  platform: ShortcutPlatform = shortcutPlatform()
): ShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  const key = (event.key ?? "").toLowerCase();
  for (const action of ACTIONS) {
    const def = DEFINITIONS[action];
    if (def.group !== group) continue;
    if (event.shiftKey && !def.allowShift) continue;
    if (!modifierMatches(event, def.modifier, platform)) continue;
    if (event.code && def.codes.includes(event.code)) return action;
    if ((!event.code || def.matchKeyWithCode) && key && def.keys.includes(key)) return action;
  }
  return null;
}
