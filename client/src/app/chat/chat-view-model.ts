// Pure view-model derivations and keyboard guards for ChatComponent.

import { senderLabelColor } from "../../colors";
import {
  formatMessageTime,
  messageIsoTime,
  parseRichSegments,
  type RichSegment,
} from "../../messages";
import type { ChatReactionWire } from "../../wire";
import {
  normalizeMemberHandle,
  type ChatDirectoryUser,
  type ChatNoteView,
  type DmThreadView,
} from "../chat-bridge";
import { CHAT_ERRORS, CHAT_LABELS } from "./chat-messages";

export interface LabeledNote extends ChatNoteView {
  label: string;
  color: string;
  time: string;
  isoTime: string;
  errorLabel: string;
  richSegments: RichSegment[];
  reactions: ChatReactionWire[];
  editedLabel: string;
  editedTitle: string;
}

export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function decorateNote(note: ChatNoteView): LabeledNote {
  const editedTs = note.editedTs && note.editedTs > 0 ? note.editedTs : 0;
  return {
    ...note,
    label: note.me ? (note.to ? CHAT_LABELS.youTo(note.to) : CHAT_LABELS.you) : note.who,
    color: note.me ? "var(--brass-deep)" : senderLabelColor(note.hue),
    time: formatMessageTime(note.ts),
    isoTime: messageIsoTime(note.ts),
    errorLabel: note.error ?? CHAT_ERRORS.notSent,
    richSegments: parseRichSegments(note.text),
    reactions: (note.reactions ?? []).map((r) => ({ ...r })),
    editedLabel: editedTs ? CHAT_LABELS.edited : "",
    editedTitle: editedTs ? CHAT_LABELS.editedAt(formatMessageTime(editedTs)) : "",
  };
}

export function filterDmThreads(
  list: readonly DmThreadView[],
  query: string
): readonly DmThreadView[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (t) =>
      t.title.toLowerCase().includes(q) ||
      t.lastText.toLowerCase().includes(q) ||
      t.members.some((m) => m.toLowerCase().includes(q))
  );
}

export function filterDirectoryMembers(
  list: readonly ChatDirectoryUser[],
  normalizedQuery: string
): ChatDirectoryUser[] {
  const filtered = normalizedQuery
    ? list.filter(
        (m) =>
          m.name.toLowerCase().includes(normalizedQuery) ||
          m.username.toLowerCase().includes(normalizedQuery)
      )
    : [...list];
  return filtered.sort(
    (a, b) =>
      Number(b.online) - Number(a.online) ||
      a.name.localeCompare(b.name) ||
      a.username.localeCompare(b.username)
  );
}

export function findManualHandle(
  query: string,
  directory: readonly ChatDirectoryUser[]
): string | null {
  const handle = normalizeMemberHandle(query);
  if (!handle) return null;
  return directory.some((m) => m.username === handle) ? null : handle;
}

export type PickerEnterTarget =
  { kind: "member"; member: ChatDirectoryUser } | { kind: "handle"; handle: string } | null;

export function resolvePickerEnterTarget(
  normalizedQuery: string,
  filtered: readonly ChatDirectoryUser[],
  manualHandle: string | null
): PickerEnterTarget {
  if (!normalizedQuery) return null;
  const exact = filtered.find((m) => m.username === normalizedQuery);
  if (exact) return { kind: "member", member: exact };
  if (filtered.length === 1) return { kind: "member", member: filtered[0]! };
  if (manualHandle) return { kind: "handle", handle: manualHandle };
  return null;
}
