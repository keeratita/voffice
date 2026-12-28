import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ChatImageError,
  attachmentUrl,
  imageMimeFor,
  uploadChatAttachment,
  validateChatImage,
} from "../src/chat-images";
import { LIMITS } from "../src/wire";

afterEach(() => vi.unstubAllGlobals());

describe("chat image helpers", () => {
  test("imageMimeFor accepts raster MIME/extension fallbacks and rejects others", () => {
    expect(imageMimeFor({ type: "image/png", name: "a.png" })).toBe("image/png");
    expect(imageMimeFor({ type: "image/jpeg", name: "a.jpg" })).toBe("image/jpeg");
    expect(imageMimeFor({ type: "image/webp", name: "a.webp" })).toBe("image/webp");
    expect(imageMimeFor({ type: "", name: "shot.JPEG" })).toBe("image/jpeg");
    expect(imageMimeFor({ type: "image/svg+xml", name: "a.svg" })).toBeNull();
    expect(imageMimeFor({ type: "image/gif", name: "a.gif" })).toBeNull();
    expect(imageMimeFor({ type: "text/plain", name: "a.txt" })).toBeNull();
  });

  test("validateChatImage enforces supported type, non-empty, and raw cap", () => {
    expect(() => validateChatImage({ type: "image/png", name: "a.png", size: 100 })).not.toThrow();
    try {
      validateChatImage({ type: "image/png", name: "a.png", size: 0 });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ChatImageError);
      expect((err as ChatImageError).code).toBe("attachment_invalid");
    }
    try {
      validateChatImage({ type: "image/svg+xml", name: "a.svg", size: 100 });
      expect.unreachable();
    } catch (err) {
      expect((err as ChatImageError).code).toBe("attachment_invalid");
    }
    try {
      validateChatImage({ type: "image/png", name: "big.png", size: 17 * 1024 * 1024 });
      expect.unreachable();
    } catch (err) {
      expect((err as ChatImageError).code).toBe("attachment_too_large");
    }
  });

  test("uploadChatAttachment POSTs raw bytes and validates the response", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ ok: true, id: "a_ok", mime: "image/webp", width: 320, height: 180 }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" });
    const wire = await uploadChatAttachment(blob, fetchMock);
    expect(wire).toEqual({ id: "a_ok", mime: "image/webp", width: 320, height: 180 });
    expect(calls[0]?.url).toBe("/attachments");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.credentials).toBe("same-origin");
    expect((calls[0]?.init?.headers as Record<string, string>)["content-type"]).toBe("image/webp");
  });

  test("uploadChatAttachment maps server failures to typed user-facing errors", async () => {
    const errFetch = (status: number, body: Record<string, unknown>) =>
      (async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })) as typeof fetch;
    const cases: Array<[number, Record<string, unknown>, string]> = [
      [413, { error: "attachment_too_large" }, "attachment_too_large"],
      [422, { error: "attachment_invalid" }, "attachment_invalid"],
      [507, { error: "attachment_storage_full" }, "attachment_storage_full"],
      [429, { error: "rate_limited" }, "rate_limited"],
      [500, {}, "unavailable"],
    ];
    for (const [status, body, code] of cases) {
      try {
        await uploadChatAttachment(new Blob([new Uint8Array([1])], { type: "image/png" }), errFetch(status, body));
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(ChatImageError);
        expect((err as ChatImageError).code).toBe(code);
      }
    }
    // Invalid JSON success shape is rejected rather than rendering garbage.
    const invalidSuccess = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    await expect(
      uploadChatAttachment(new Blob([new Uint8Array([1])], { type: "image/png" }), invalidSuccess)
    ).rejects.toMatchObject({ code: "attachment_invalid" });
    // Network failure collapses to unavailable.
    const offline = (async () => {
      throw new TypeError("offline");
    }) as typeof fetch;
    await expect(
      uploadChatAttachment(new Blob([new Uint8Array([1])], { type: "image/png" }), offline)
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  test("attachmentUrl encodes the id and the wire limit matches the server cap", () => {
    expect(attachmentUrl("abc_123")).toBe("/attachments/abc_123");
    expect(attachmentUrl("../evil?")).toBe("/attachments/..%2Fevil%3F");
    expect(LIMITS.attachmentMaxBytes).toBe(1024 * 1024);
    expect(LIMITS.attachmentClientMaxEdge).toBe(1280);
  });
});
