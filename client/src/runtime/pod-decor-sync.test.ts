import { describe, expect, test } from "vitest";
import { routeServerError } from "./office-error-router";
import { POD_DECOR_UNDO_CAP, PodDecorSyncState } from "./pod-decor-sync";
import { applyRestoreHiddenBaseProp, applyRugPattern, applyToggleRug } from "./pod-decor-mutations";
import { emptyPodDecorDoc } from "../podDecor";

describe("routeServerError", () => {
  test("routes chat, scope, presenter, moderation, pod, and pod-decor errors cleanly", () => {
    expect(routeServerError({ code: "not_in_scope", message: "left" })).toEqual({
      kind: "notInScope",
      message: "left",
    });
    expect(routeServerError({ code: "presenter_taken", message: "" })).toEqual({
      kind: "presenterRefusal",
      code: "presenter_taken",
    });
    expect(routeServerError({ code: "timed_out", message: "" }).kind).toBe("timedOut");
    expect(routeServerError({ code: "pod_unlocked", message: "" }).kind).toBe("clearKnockAndToast");
    expect(routeServerError({ code: "rate_limited", message: "pod-decor" })).toEqual({
      kind: "podDecorError",
      code: "rate_limited",
      message: expect.any(String),
    });
    expect(routeServerError({ code: "invalid_move", message: "wall" })).toEqual({
      kind: "toastIfAbsent",
      message: "wall",
    });
    expect(routeServerError({ code: "unknown_custom", message: "boom" })).toEqual({
      kind: "toast",
      message: "boom",
    });
  });
});

describe("PodDecorSyncState & mutations", () => {
  test("coalesces pending writes while in flight, caps undo history, and rolls back", () => {
    const sync = new PodDecorSyncState();
    const base = emptyPodDecorDoc();
    sync.open(2, base);

    const d1 = emptyPodDecorDoc();
    d1.floorTheme = "mint";
    sync.applyCommit(d1);
    expect(sync.queueSend(d1, true)?.floorTheme).toBe("mint");
    expect(sync.inFlight).toBe(true);

    const d2 = emptyPodDecorDoc();
    d2.floorTheme = "coral";
    sync.applyCommit(d2);
    expect(sync.queueSend(d2, true)).toBeNull();
    expect(sync.onSync(3, d1).refreshedDraft).toBe(false);

    const ack = sync.onAck(3, d1);
    expect(ack.nextToSend?.floorTheme).toBe("coral");
    expect(sync.onAck(4, d2).nextToSend).toBeNull();
    expect(sync.inFlight).toBe(false);

    for (let i = 0; i < POD_DECOR_UNDO_CAP + 5; i++) {
      const next = emptyPodDecorDoc();
      next.floorTheme = `t${i}`;
      sync.applyCommit(next);
    }
    expect(sync.undoStack.length).toBe(POD_DECOR_UNDO_CAP);

    sync.rollback(9, base);
    expect(sync.baseRev).toBe(9);
    expect(sync.pendingDoc).toBeNull();
    expect(sync.inFlight).toBe(false);
    expect(sync.draftDoc?.floorTheme).toBeNull();
  });

  test("toggles rug, updates pattern, and restores hidden base props", () => {
    const doc = emptyPodDecorDoc();
    applyToggleRug(doc, "weave");
    expect(doc.rug?.pattern).toBe("weave");
    expect(applyRugPattern(doc, "border")).toBe(true);
    expect(doc.rug?.pattern).toBe("border");
    applyToggleRug(doc, "border");
    expect(doc.rug).toBeNull();
    doc.hiddenBaseProps = ["chair_1", "lamp_1"];
    expect(applyRestoreHiddenBaseProp(doc, "chair_1")).toBe(true);
    expect(doc.hiddenBaseProps).toEqual(["lamp_1"]);
    expect(applyRestoreHiddenBaseProp(doc, "missing")).toBe(false);
  });
});
