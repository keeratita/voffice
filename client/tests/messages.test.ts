// Message metadata helpers: stable ids, timestamp formatting, friendly
// correlated-error copy.

import { describe, expect, test } from "vitest";
import {
  formatMessageTime,
  friendlyChatError,
  messageIsoTime,
  messageTimestamp,
  newMessageId,
  normalizeMessageId,
} from "../src/messages";

describe("C1 message helpers", () => {
  test("newMessageId produces unique compact ids under the 64-byte cap", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = newMessageId("m");
      expect(id.startsWith("m-")).toBe(true);
      expect(id.length).toBeGreaterThan(6);
      expect(id.length).toBeLessThanOrEqual(64);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    expect(newMessageId("w").startsWith("w-")).toBe(true);
  });

  test("normalizeMessageId preserves sane ids and replaces missing/oversized ones", () => {
    expect(normalizeMessageId("srv-123", "x")).toBe("srv-123");
    expect(normalizeMessageId("", "x")).not.toBe("");
    expect(normalizeMessageId(undefined, "x").startsWith("x-")).toBe(true);
    expect(normalizeMessageId("x".repeat(65), "x")).not.toBe("x".repeat(65));
  });

  test("messageTimestamp keeps positive finite numbers and falls back to now", () => {
    expect(messageTimestamp(1_700_000_000_000)).toBe(1_700_000_000_000);
    const before = Date.now();
    const fallback = messageTimestamp(undefined);
    expect(fallback).toBeGreaterThanOrEqual(before);
    expect(messageTimestamp(Number.NaN)).toBeGreaterThan(0);
    expect(messageTimestamp(-5)).toBeGreaterThan(0);
    expect(messageTimestamp("123")).toBeGreaterThan(0);
  });

  test("formatMessageTime renders compact 24h local HH:MM + ISO datetime", () => {
    const ts = new Date(2026, 0, 2, 9, 7).getTime();
    expect(formatMessageTime(ts)).toBe("09:07");
    expect(messageIsoTime(ts)).toBe(new Date(ts).toISOString());
    expect(formatMessageTime(0)).toBe("");
    expect(formatMessageTime(Number.NaN)).toBe("");
    expect(messageIsoTime(Number.NaN)).toBe("");
  });

  test("friendlyChatError maps correlated server errors to clear copy", () => {
    expect(friendlyChatError("rate_limited", "chat")).toContain("Slow down");
    expect(friendlyChatError("too_long", "chat")).toContain("too long");
    expect(friendlyChatError("not_in_region", "region chat from the open floor")).toContain(
      "step back into the region"
    );
    expect(friendlyChatError("undeliverable", "cannot whisper yourself")).toContain("That's you");
    expect(friendlyChatError("undeliverable", "addressee not connected")).toContain(
      "isn't reachable"
    );
    expect(friendlyChatError("undeliverable", "other")).toContain("couldn't be delivered");
    expect(friendlyChatError("bad_frame", "chat")).toContain("couldn't be sent");
    expect(friendlyChatError("other", "mystery")).toBe("Not sent — mystery");
    expect(friendlyChatError("other", "")).toBe("Message wasn't sent");
  });
});

import {
  applyMention,
  applyReactionState,
  mentionCandidates,
  mentionQueryAt,
  parseAttachmentWire,
  parseMentionSegments,
  parseRichSegments,
  textMentionsUser,
} from "../src/messages";

describe("C2 mention helpers", () => {
  test("parseMentionSegments splits @handles while preserving all original text", () => {
    const text = "hello @maya, review with @lee.dev! (cc @z)";
    const segs = parseMentionSegments(text);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs.filter((s) => s.mention).map((s) => s.text)).toEqual(["@maya", "@lee.dev", "@z"]);
    expect(segs.filter((s) => !s.mention).map((s) => s.text)).toEqual([
      "hello ",
      ", review with ",
      "! (cc ",
      ")",
    ]);
    const plain = "no mentions here";
    expect(parseMentionSegments(plain)).toEqual([{ text: plain, mention: false }]);
    expect(parseMentionSegments("")).toEqual([]);
  });

  test("emails and identifier suffixes are not highlighted as mentions", () => {
    const segs = parseMentionSegments("mail maya@office.example or foo@bar, not an @mention?");
    expect(segs.filter((s) => s.mention).map((s) => s.text)).toEqual(["@mention"]);
    expect(segs.map((s) => s.text).join("")).toBe(
      "mail maya@office.example or foo@bar, not an @mention?"
    );
  });

  test("mentionQueryAt detects an active @query at the caret only at a boundary", () => {
    expect(mentionQueryAt("hi @ma", 6)).toEqual({ start: 3, end: 6, query: "ma" });
    expect(mentionQueryAt("hi @ma", 4)).toEqual({ start: 3, end: 4, query: "" });
    expect(mentionQueryAt("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(mentionQueryAt("hi @maya", 8)).toEqual({ start: 3, end: 8, query: "maya" });
    // Mid-word/email, spaces, non-handle chars and absurd handles don't trigger.
    expect(mentionQueryAt("foo@bar", 7)).toBeNull();
    expect(mentionQueryAt("hi @maya now", 12)).toBeNull();
    expect(mentionQueryAt("hi @ma, thanks", 9)).toBeNull();
    expect(mentionQueryAt("hi @abcdefghijklmnop", 20)).toBeNull();
    expect(mentionQueryAt("nothing here", 12)).toBeNull();
  });

  test("applyMention replaces the active query and positions the caret after a trailing space", () => {
    expect(applyMention("hi @ma please", { start: 3, end: 6, query: "ma" }, "maya")).toEqual({
      value: "hi @maya please",
      caret: 8,
    });
    expect(applyMention("hi @l", { start: 3, end: 5, query: "l" }, "lee.dev")).toEqual({
      value: "hi @lee.dev ",
      caret: 12,
    });
    // Existing whitespace after the query isn't doubled.
    expect(applyMention("hi @ma there", { start: 3, end: 6, query: "ma" }, "maya")).toEqual({
      value: "hi @maya there",
      caret: 8,
    });
    expect(applyMention("@z", { start: 0, end: 2, query: "z" }, "zoe")).toEqual({
      value: "@zoe ",
      caret: 5,
    });
  });

  test("mentionCandidates filters by name/username, sorts online then prefix then name, caps results", () => {
    const people = [
      { username: "zed", name: "Zed", online: false },
      { username: "maya", name: "Maya", online: false },
      { username: "marco", name: "Marco", online: true },
      { username: "samuel", name: "Samuel", online: true },
      { username: "amaya", name: "Amaya", online: true },
    ];
    expect(mentionCandidates(people, "m").map((p) => p.username)).toEqual([
      "marco",
      "amaya",
      "samuel",
      "maya",
    ]);
    expect(mentionCandidates(people, "@s").map((p) => p.username)).toEqual(["samuel"]);
    expect(mentionCandidates(people, "").map((p) => p.username)).toEqual([
      "amaya",
      "marco",
      "samuel",
      "maya",
      "zed",
    ]);
    expect(mentionCandidates(people, "", 2).map((p) => p.username)).toEqual(["amaya", "marco"]);
    expect(mentionCandidates(people, "nomatch")).toEqual([]);
    expect(mentionCandidates(people, "zed")).toEqual([people[0]]);
  });

  test("textMentionsUser matches durable username or display name with word boundaries", () => {
    expect(textMentionsUser("hey @maya check this", { username: "MAYA", name: "M" })).toBe(true);
    expect(textMentionsUser("hey @mayan check", { username: "maya", name: "" })).toBe(false);
    expect(textMentionsUser("mail x@maya.com", { username: "maya", name: "" })).toBe(false);
    expect(textMentionsUser("(@maya!)", { username: "maya" })).toBe(true);
    expect(textMentionsUser("hi @Alex there", { name: "Alex" })).toBe(true);
    expect(textMentionsUser("hi @Alexandra", { name: "Alex" })).toBe(false);
    expect(textMentionsUser("ask @Voice A, please", { name: "Voice A", username: "voicea" })).toBe(
      true
    );
    expect(textMentionsUser("ask @Voice Abs", { name: "Voice A", username: "voicea" })).toBe(false);
    expect(textMentionsUser("no mention", { name: "Alex", username: "alex" })).toBe(false);
    expect(textMentionsUser("", { name: "Alex" })).toBe(false);
  });
});

describe("chat polish helpers", () => {
  test("parseRichSegments linkifies http(s) safely and preserves every character", () => {
    const text =
      "hi @maya see https://example.com/a_b?x=1&y=2, and (https://example.com/doc_(1)).";
    const segs = parseRichSegments(text);
    expect(segs.map((s) => s.text).join("")).toBe(text);
    expect(segs.filter((s) => s.mention).map((s) => s.text)).toEqual(["@maya"]);
    expect(segs.filter((s) => s.href).map((s) => s.href)).toEqual([
      "https://example.com/a_b?x=1&y=2",
      "https://example.com/doc_(1)",
    ]);
    // Bare http/https schemes are not turned into empty links.
    expect(parseRichSegments("see https://").every((s) => !s.href)).toBe(true);
    // Mentions inside a URL stay part of the link, not double-highlighted.
    const inUrl = parseRichSegments("https://example.com/@maya");
    expect(inUrl.filter((s) => s.mention)).toEqual([]);
    expect(inUrl.some((s) => s.href === "https://example.com/@maya")).toBe(true);
    // Dangerous schemes are never linkified.
    for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>", "file:///etc/passwd"]) {
      const out = parseRichSegments(bad);
      expect(out.every((s) => !s.href)).toBe(true);
      expect(out.map((s) => s.text).join("")).toBe(bad);
    }
    expect(parseRichSegments("")).toEqual([]);
  });

  test("parseAttachmentWire accepts only supported bounded image metadata", () => {
    expect(
      parseAttachmentWire({ id: "a_123", mime: "image/png", width: 640, height: 480 })
    ).toEqual({ id: "a_123", mime: "image/png", width: 640, height: 480 });
    expect(parseAttachmentWire(null)).toBeUndefined();
    expect(parseAttachmentWire({ id: "bad id!", mime: "image/png", width: 1, height: 1 })).toBeUndefined();
    expect(parseAttachmentWire({ id: "a", mime: "image/svg+xml", width: 1, height: 1 })).toBeUndefined();
    expect(parseAttachmentWire({ id: "a", mime: "image/png", width: 0, height: 1 })).toBeUndefined();
    expect(parseAttachmentWire({ id: "a", mime: "image/png", width: 5001, height: 1 })).toBeUndefined();
    expect(parseAttachmentWire({ id: "a", mime: "image/png", width: 1.5, height: 1 })).toBeUndefined();
  });

  test("applyReactionState folds server counts, viewer mine, and palette order", () => {
    let list = applyReactionState(undefined, "🎉", true, true, 1);
    expect(list).toEqual([{ emoji: "🎉", count: 1, mine: true }]);
    list = applyReactionState(list, "👍", true, false, 2);
    expect(list).toEqual([
      { emoji: "👍", count: 2, mine: false },
      { emoji: "🎉", count: 1, mine: true },
    ]);
    // Another viewer adding 👍 keeps my 🎉 mine and the new array is independent.
    list = applyReactionState(list, "👍", true, false, 3);
    expect(list.find((r) => r.emoji === "👍")).toEqual({ emoji: "👍", count: 3, mine: false });
    list = applyReactionState(list, "🎉", false, true, 0);
    expect(list).toEqual([{ emoji: "👍", count: 3, mine: false }]);
    // Unknown/off-palette emoji is appended deterministically at the front.
    expect(applyReactionState([], "🦄", true, false, 1)[0]).toEqual({
      emoji: "🦄",
      count: 1,
      mine: false,
    });
  });

  test("friendlyChatError maps attachment/reaction/edit rejections", () => {
    expect(friendlyChatError("attachment_unavailable", "x")).toBe(
      "Images are unavailable in this channel"
    );
    expect(friendlyChatError("world_chat_disabled", "x")).toContain("World chat is disabled");
    expect(friendlyChatError("not_on_open_floor", "x")).toContain("open floor");
    expect(friendlyChatError("no_one_nearby", "x")).toContain("No one is nearby yet");
    expect(friendlyChatError("attachment_invalid", "x")).toContain("try another");
    expect(friendlyChatError("attachment_too_large", "x")).toContain("too large");
    expect(friendlyChatError("attachment_storage_full", "x")).toContain("full");
    expect(friendlyChatError("reaction_limit", "x")).toContain("reactions used");
    expect(friendlyChatError("forbidden", "only the author can change this note")).toContain(
      "author"
    );
    expect(friendlyChatError("unknown_target", "message not found")).toContain("no longer here");
  });
});
