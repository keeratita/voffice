// Pure Region occupancy, plaque, roster, and reach-count projections extracted
// from OfficeUiController so presence/HUD math stays compact and testable.

import { regionName, regionOf, type Region } from "../map";
import { plaqueBaseLabel } from "./plaque-labels";
import type { ClientState, Participant } from "../state";
import { OFFICE_LABELS, POD_MESSAGES } from "./officeMessages";

export interface PlaqueViewItem {
  id: string;
  base: string;
  label: string;
  small: boolean;
}

export interface RosterUserItem {
  id: string;
  username?: string;
  name: string;
  hue: string;
  isMe: boolean;
  where: string;
  status: NonNullable<Participant["status"]>;
  statusText: string;
  muted: boolean;
  timedOut: boolean;
  guest: boolean;
}

export function participantPosOf(
  st: ClientState,
  p: { id: string; x: number; y: number }
): { x: number; y: number } {
  return p.id === st.meId ? { x: st.meX, y: st.meY } : p;
}

export function countRegionOccupancy(
  st: ClientState,
  regions: readonly Region[],
  region: Region | null
): number {
  if (!region) return 0;
  let occ = 0;
  for (const p of st.participants.values()) {
    const pos = participantPosOf(st, p);
    if (regionOf(regions as Region[], pos.x, pos.y)?.id === region.id) occ++;
  }
  return occ;
}

export function plaqueFingerprint(st: ClientState, regions: readonly Region[]): string {
  return (
    [...st.participants.values()]
      .map((p) => {
        const pos = participantPosOf(st, p);
        return `${p.id}:${regionOf(regions as Region[], pos.x, pos.y)?.id ?? ""}`;
      })
      .sort()
      .join("|") +
    ";" +
    [...st.claims.entries()]
      .map(([k, v]) => `${k}=${v.owner.name}:${v.locked ? 1 : 0}`)
      .sort()
      .join(",")
  );
}

export function countAllRegionOccupancy(
  st: ClientState,
  regions: readonly Region[]
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of st.participants.values()) {
    const pos = participantPosOf(st, p);
    const id = regionOf(regions as Region[], pos.x, pos.y)?.id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export function buildPlaqueViews(st: ClientState, regions: readonly Region[]): PlaqueViewItem[] {
  const occupancy = countAllRegionOccupancy(st, regions);
  return regions.map((r) => {
    const base = plaqueBaseLabel(r, regions as Region[]);
    let label = base;
    if (r.kind === "pod") {
      const claim = st.claims.get(r.id);
      const owner = st.claimOwner(r.id);
      if (owner) label = POD_MESSAGES.ownerPossessive(owner);
      const occ = occupancy.get(r.id) ?? 0;
      label += ` · ${occ}/${r.cap}`;
      if (claim?.locked) label += POD_MESSAGES.lockedSuffix;
    }
    return { id: r.id, base, label, small: r.kind === "pod" };
  });
}

export function buildRosterUsers(st: ClientState, regions: readonly Region[]): RosterUserItem[] {
  return [...st.participants.values()]
    .map((p) => {
      const pos = participantPosOf(st, p);
      const region = regionOf(regions as Region[], pos.x, pos.y);
      return {
        id: p.id,
        username: p.username || undefined,
        name: p.name,
        hue: p.hue,
        isMe: p.id === st.meId,
        where: region ? regionName(region) : OFFICE_LABELS.openFloor,
        status: p.status ?? "online",
        statusText: p.statusText ?? "",
        muted: !!p.muted,
        timedOut: !!p.timedOut,
        guest: !!p.guest,
      };
    })
    .sort((a, b) => (a.isMe === b.isMe ? a.name.localeCompare(b.name) : a.isMe ? -1 : 1));
}

export function rosterFingerprint(users: readonly RosterUserItem[]): string {
  return users
    .map(
      (u) =>
        `${u.id}:${u.username ?? ""}:${u.name}:${u.hue}:${u.isMe}:${u.where}:${u.status}:${u.statusText}:${u.muted ? 1 : 0}:${u.timedOut ? 1 : 0}:${u.guest ? 1 : 0}`
    )
    .join(",");
}

export function buildReachCounts(st: ClientState, here: Region | null, occ: number) {
  return {
    everyone: st.participants.size,
    nearby: here ? 0 : st.meId ? (st.scopeOf.get(st.meId)?.size ?? 0) : 0,
    region: here ? occ : 0,
    podLocked: !!here && !!st.claims.get(here.id)?.locked,
  };
}
