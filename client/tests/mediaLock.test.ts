import { describe, expect, test } from "vitest";
import { mediaLockReason, mediaLockTooltip } from "../src/app/media-lock";

describe("shared media lock policy", () => {
  test("applies lock precedence consistently", () => {
    expect(
      mediaLockReason({
        live: false,
        stageListener: true,
        timedOut: true,
        muted: true,
        canTalk: true,
      })
    ).toBe("offline");
    expect(
      mediaLockReason({
        live: true,
        stageListener: true,
        timedOut: true,
        muted: true,
        canTalk: false,
      })
    ).toBe("stage_listener");
    expect(
      mediaLockReason({ live: true, timedOut: true, muted: true, canTalk: false })
    ).toBe("timed_out");
    expect(mediaLockReason({ live: true, muted: true, canTalk: false })).toBe("server_muted");
    expect(mediaLockReason({ live: true, canTalk: false })).toBe("not_in_scope");
    expect(mediaLockReason({ live: true, canTalk: true })).toBeNull();
  });

  test("maps canonical tooltip copy per surface mode", () => {
    expect(mediaLockTooltip("offline")).toContain("Reconnecting");
    expect(mediaLockTooltip("stage_listener")).toBe("Listen-only stage — raise your hand to speak");
    expect(mediaLockTooltip("stage_listener", "share")).toBe(
      "Listen-only stage — screen share is off for listeners"
    );
    expect(mediaLockTooltip("timed_out")).toContain("Timed out");
    expect(mediaLockTooltip("server_muted")).toContain("Server-muted");
    expect(mediaLockTooltip("not_in_scope")).toContain("step into a region");
    expect(mediaLockTooltip("not_in_scope", "share")).toContain("Screen share locked");
    expect(mediaLockTooltip(null)).toBe("");
  });
});
