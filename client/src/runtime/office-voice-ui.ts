// Pure voice-scope snapshot, stage projection, and fingerprint helpers for
// OfficeUiController.

import type { VoiceMemberView, VoiceSnapshot, VoiceStagePerson, VoiceStageView } from "../app/voice-bridge";
import { regionName, type Region } from "../map";
import type { ClientState } from "../state";
import { OFFICE_LABELS, OFFICE_STATUS } from "./officeMessages";

export function voiceScopeIds(st: ClientState): string[] {
  const meId = st.meId;
  if (!meId) return [];
  const me = st.participantById(meId);
  const active = (st.scopeOf.get(meId)?.size ?? 0) > 0 || me?.scopeRegion != null;
  if (!active) return [];
  const ids: string[] = [meId];
  const seen = new Set<string>([meId]);
  for (const id of st.scopeOf.get(meId) ?? []) {
    if (!seen.has(id) && st.participants.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

export function buildVoiceStage(
  st: ClientState,
  meId: string,
  regionId: string | null,
  active: boolean,
  voiceSpeaking: ReadonlySet<string>,
  regionAt: (x: number, y: number) => Region | null
): VoiceStageView | null {
  const raw = st.stage;
  if (!active || !raw || !raw.active || raw.region !== regionId) return null;
  const person = (id: string): VoiceStagePerson | null => {
    const p = st.participantById(id);
    if (!p) return null;
    return {
      id,
      name: p.name,
      hue: p.hue,
      isMe: id === meId,
      micLive: id === meId ? st.micLive : p.mic,
      speaking: voiceSpeaking.has(id),
    };
  };
  const speakers = raw.speakers.map(person).filter((p): p is VoiceStagePerson => !!p);
  const queue = raw.queue.map(person).filter((p): p is VoiceStagePerson => !!p);
  let occupants = 0;
  for (const p of st.participants.values()) {
    const pos = p.id === meId ? { x: st.meX, y: st.meY } : p;
    if (regionAt(pos.x, pos.y)?.id === raw.region) occupants++;
  }
  const listeningCount = Math.max(0, occupants - speakers.length);
  return {
    active: true,
    region: raw.region,
    speakers,
    queue,
    maxSpeakers: raw.maxSpeakers,
    listeningCount,
  };
}

export function buildVoiceSnapshot(
  st: ClientState,
  voiceSpeaking: ReadonlySet<string>,
  regionById: (id: string) => Region | null | undefined,
  regionAt: (x: number, y: number) => Region | null
): { snapshot: VoiceSnapshot; fingerprint: string } {
  const meId = st.meId;
  const inScope = meId ? (st.scopeOf.get(meId)?.size ?? 0) > 0 : false;
  const me = meId ? st.participantById(meId) : undefined;
  const regionId = me?.scopeRegion ?? null;
  const active = !!meId && (inScope || regionId !== null);
  let space = "";
  if (active) {
    if (regionId) {
      const region = regionById(regionId);
      space = region ? regionName(region) : regionId;
    } else {
      space = OFFICE_LABELS.nearby;
    }
  }
  const ids = active ? voiceScopeIds(st) : [];
  const members: VoiceMemberView[] = [];
  for (const id of ids) {
    const p = st.participantById(id);
    if (!p) continue;
    members.push({
      id,
      name: p.name,
      hue: p.hue,
      isMe: id === meId,
      micLive: id === meId ? st.micLive : p.mic,
      speaking: voiceSpeaking.has(id),
    });
  }
  members.sort((a, b) => (a.isMe === b.isMe ? a.name.localeCompare(b.name) : a.isMe ? -1 : 1));
  const otherCount = Math.max(0, members.length - 1);
  const ownRole = st.meVoiceRole;
  const listenOnly = st.meListenOnly;
  const stage = meId ? buildVoiceStage(st, meId, regionId, active, voiceSpeaking, regionAt) : null;
  const label = !active
    ? OFFICE_STATUS.outsideVoiceArea
    : stage
      ? ownRole === "speaker"
        ? OFFICE_STATUS.onStage
        : OFFICE_STATUS.listeningToStage
      : otherCount > 0
        ? OFFICE_STATUS.inVoiceWith(otherCount)
        : OFFICE_STATUS.inVoice;
  const speakingIds = members
    .filter((m) => m.speaking)
    .map((m) => m.id)
    .sort();
  const stageFp = stage
    ? `${stage.region}:${stage.maxSpeakers}:${stage.listeningCount}|` +
      stage.speakers
        .map(
          (p) =>
            `s:${p.id}:${p.micLive ? "1" : "0"}:${p.speaking ? "1" : "0"}:${p.isMe ? "1" : "0"}`
        )
        .join(",") +
      "|" +
      stage.queue.map((p) => `q:${p.id}:${p.isMe ? "1" : "0"}`).join(",")
    : "";
  const fingerprint = `${active}|${ownRole}|${listenOnly ? "1" : "0"}|${stageFp}|${space}|${label}|${members
    .map(
      (m) =>
        `${m.id}:${m.name}:${m.hue}:${m.isMe ? "1" : "0"}:${m.micLive ? "1" : "0"}:${m.speaking ? "1" : "0"}`
    )
    .join(",")}`;
  return {
    snapshot: {
      active,
      label,
      space,
      otherCount,
      members,
      speakingIds,
      ownRole,
      listenOnly,
      stage,
    },
    fingerprint,
  };
}
