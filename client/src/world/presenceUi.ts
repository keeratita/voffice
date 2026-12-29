// Presence → HUD refresh gating.
//
// Authoritative movement streams arrive at 20 Hz per moving peer; at a
// crowded 30–40 person meeting a client can receive hundreds of presence
// frames per second. Roster, Region sign and plaque markup depend only on
// logical membership + metadata, not on in-place movement, so movement-only
// frames must not rebuild sorted roster/plaque fingerprints. This module
// isolates that comparison as a framework-free hot-path helper.

export interface PresenceUiSource {
  name: string;
  username?: string;
  hue: string;
  status?: string;
  statusText?: string;
  mic: boolean;
  share: boolean;
  muted?: boolean;
  timedOut?: boolean;
  guest?: boolean;
}

export interface PresenceUiSnapshot {
  regionId: string | null;
  name: string;
  username: string;
  hue: string;
  status: string;
  statusText: string;
  mic: boolean;
  share: boolean;
  muted: boolean;
  timedOut: boolean;
  guest: boolean;
}

export function presenceUiSnapshot(
  p: PresenceUiSource,
  regionId: string | null
): PresenceUiSnapshot {
  return {
    regionId,
    name: p.name,
    username: p.username ?? "",
    hue: p.hue,
    status: p.status ?? "online",
    statusText: p.statusText ?? "",
    mic: p.mic,
    share: p.share,
    muted: !!p.muted,
    timedOut: !!p.timedOut,
    guest: !!p.guest,
  };
}

/** True when a presence update can change any HUD-derived state. */
export function presenceUiChanged(
  prev: PresenceUiSnapshot | null,
  next: PresenceUiSnapshot
): boolean {
  if (!prev) return true;
  return (
    prev.regionId !== next.regionId ||
    prev.name !== next.name ||
    prev.username !== next.username ||
    prev.hue !== next.hue ||
    prev.status !== next.status ||
    prev.statusText !== next.statusText ||
    prev.mic !== next.mic ||
    prev.share !== next.share ||
    prev.muted !== next.muted ||
    prev.timedOut !== next.timedOut ||
    prev.guest !== next.guest
  );
}
