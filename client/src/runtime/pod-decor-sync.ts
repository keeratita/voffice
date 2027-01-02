// Pure Home pod decor draft, undo/redo, and coalesced live-sync state machine.

import { clonePodDecorDoc, emptyPodDecorDoc } from "../podDecor";
import type { PodDecorDoc } from "../wire";

export const POD_DECOR_UNDO_CAP = 50;

export class PodDecorSyncState {
  draftDoc: PodDecorDoc | null = null;
  confirmedDoc: PodDecorDoc | null = null;
  baseRev = 0;
  inFlight = false;
  pendingDoc: PodDecorDoc | null = null;
  undoStack: PodDecorDoc[] = [];
  redoStack: PodDecorDoc[] = [];

  open(rev: number, decor: PodDecorDoc | null): void {
    this.baseRev = rev;
    this.confirmedDoc = decor ? clonePodDecorDoc(decor) : emptyPodDecorDoc();
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
    this.inFlight = false;
    this.pendingDoc = null;
    this.undoStack = [];
    this.redoStack = [];
  }

  close(): void {
    this.draftDoc = null;
    this.confirmedDoc = null;
    this.pendingDoc = null;
    this.inFlight = false;
    this.undoStack = [];
    this.redoStack = [];
  }

  applyCommit(next: PodDecorDoc, pushUndo = true): void {
    if (pushUndo && this.draftDoc) {
      this.undoStack.push(clonePodDecorDoc(this.draftDoc));
      if (this.undoStack.length > POD_DECOR_UNDO_CAP) this.undoStack.shift();
      this.redoStack = [];
    }
    this.draftDoc = clonePodDecorDoc(next);
  }

  queueSend(doc: PodDecorDoc, canSend: boolean): PodDecorDoc | null {
    if (!canSend) return null;
    if (this.inFlight) {
      this.pendingDoc = clonePodDecorDoc(doc);
      return null;
    }
    this.inFlight = true;
    return clonePodDecorDoc(doc);
  }

  popUndo(): PodDecorDoc | null {
    if (!this.draftDoc || this.undoStack.length === 0) return null;
    const prev = this.undoStack.pop()!;
    this.redoStack.push(clonePodDecorDoc(this.draftDoc));
    return prev;
  }

  popRedo(): PodDecorDoc | null {
    if (!this.draftDoc || this.redoStack.length === 0) return null;
    const next = this.redoStack.pop()!;
    this.undoStack.push(clonePodDecorDoc(this.draftDoc));
    return next;
  }

  onSync(rev: number, decor: PodDecorDoc | null): { refreshedDraft: boolean } {
    this.baseRev = rev;
    this.confirmedDoc = decor ? clonePodDecorDoc(decor) : emptyPodDecorDoc();
    if (!this.inFlight) {
      this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
      return { refreshedDraft: true };
    }
    return { refreshedDraft: false };
  }

  onAck(rev: number, decor: PodDecorDoc | null): { nextToSend: PodDecorDoc | null } {
    this.baseRev = rev;
    this.confirmedDoc = decor ? clonePodDecorDoc(decor) : emptyPodDecorDoc();
    if (this.pendingDoc) {
      const nextToSend = this.pendingDoc;
      this.pendingDoc = null;
      this.inFlight = true;
      return { nextToSend };
    }
    this.inFlight = false;
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
    return { nextToSend: null };
  }

  rollback(rev: number | undefined, decor: PodDecorDoc | null): void {
    this.pendingDoc = null;
    this.inFlight = false;
    this.baseRev = rev ?? this.baseRev;
    this.confirmedDoc = decor ? clonePodDecorDoc(decor) : emptyPodDecorDoc();
    this.draftDoc = clonePodDecorDoc(this.confirmedDoc);
  }
}
