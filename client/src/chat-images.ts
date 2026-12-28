// Chat image attachment helpers: validate a picked raster file,
// downscale/re-encode it inside the client to the bounded upload envelope, POST
// it to /attachments, and expose the canonical authenticated image URL.

import { parseAttachmentWire } from "./messages";
import { LIMITS, type AttachmentWire } from "./wire";
import { fetchWithTimeout, isAbortError } from "./boundedFetch";

export type ChatImageErrorCode =
  | "attachment_invalid"
  | "attachment_too_large"
  | "attachment_storage_full"
  | "attachment_unavailable"
  | "rate_limited"
  | "unavailable";

export class ChatImageError extends Error {
  readonly code: ChatImageErrorCode;
  constructor(code: ChatImageErrorCode, message: string) {
    super(message);
    this.name = "ChatImageError";
    this.code = code;
  }
}

export interface PreparedImage {
  blob: Blob;
  mime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
}

const RAW_MAX_BYTES = 16 * 1024 * 1024;
const SUPPORTED = new Set(["image/png", "image/jpeg", "image/webp"]);

export function imageMimeFor(file: { type?: string; name?: string }): PreparedImage["mime"] | null {
  const type = (file.type ?? "").toLowerCase();
  if (SUPPORTED.has(type)) return type as PreparedImage["mime"];
  const name = (file.name ?? "").toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  return null;
}

/** Pre-flight validation copy; throws ChatImageError with a user-facing message. */
export function validateChatImage(file: { type?: string; name?: string; size: number }): void {
  if (typeof file.size === "number" && file.size <= 0) {
    throw new ChatImageError("attachment_invalid", "That file is empty — pick another image");
  }
  if (!imageMimeFor(file)) {
    throw new ChatImageError(
      "attachment_invalid",
      "Only PNG, JPEG, or WebP images can be shared"
    );
  }
  if (typeof file.size === "number" && file.size > RAW_MAX_BYTES) {
    throw new ChatImageError(
      "attachment_too_large",
      "That image is too large to prepare — choose one under 16 MB"
    );
  }
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function decodeImage(
  blob: Blob
): Promise<{ source: CanvasImageSource; width: number; height: number; close(): void }> {
  const bitmapFactory = (globalThis as { createImageBitmap?: typeof createImageBitmap })
    .createImageBitmap;
  if (typeof bitmapFactory === "function") {
    try {
      const bitmap = await bitmapFactory(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close?.(),
      };
    } catch {
      // fall through to the <img> decoder
    }
  }
  const ImageCtor = (globalThis as { Image?: typeof Image }).Image;
  if (typeof ImageCtor !== "function" || typeof URL.createObjectURL !== "function") {
    throw new ChatImageError("attachment_invalid", "This browser cannot read that image");
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new ImageCtor();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode failed"));
      img.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      close: () => {
        img.src = "";
      },
    };
  } catch {
    throw new ChatImageError("attachment_invalid", "That image couldn't be read — try another");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Prepare a picked image for upload: keep small bounded originals untouched;
 * otherwise draw to a canvas within the client max edge and re-encode WebP
 * (JPEG fallback) stepping quality/size down until it fits the 1 MB server cap.
 */
export async function prepareChatImage(file: File): Promise<PreparedImage> {
  validateChatImage(file);
  const originalMime = imageMimeFor(file) as PreparedImage["mime"];
  const decoded = await decodeImage(file);
  try {
    if (decoded.width <= 0 || decoded.height <= 0) {
      throw new ChatImageError("attachment_invalid", "That image couldn't be read — try another");
    }
    const maxEdge = LIMITS.attachmentClientMaxEdge;
    const largest = Math.max(decoded.width, decoded.height);
    if (
      file.size <= LIMITS.attachmentMaxBytes &&
      largest <= maxEdge &&
      decoded.width <= LIMITS.attachmentMaxEdge &&
      decoded.height <= LIMITS.attachmentMaxEdge
    ) {
      return {
        blob: file,
        mime: originalMime,
        width: decoded.width,
        height: decoded.height,
      };
    }
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new ChatImageError("attachment_invalid", "This browser cannot prepare that image");
    }
    let scale = Math.min(1, maxEdge / largest);
    for (let round = 0; round < 3; round++) {
      const width = Math.max(1, Math.round(decoded.width * scale));
      const height = Math.max(1, Math.round(decoded.height * scale));
      canvas.width = width;
      canvas.height = height;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(decoded.source, 0, 0, width, height);
      for (const quality of [0.82, 0.66, 0.5]) {
        let blob = await encodeCanvas(canvas, "image/webp", quality);
        let mime: PreparedImage["mime"] = "image/webp";
        if (!blob) {
          blob = await encodeCanvas(canvas, "image/jpeg", quality);
          mime = "image/jpeg";
        }
        if (!blob) continue;
        if (blob.size <= LIMITS.attachmentMaxBytes) {
          return { blob, mime, width, height };
        }
      }
      scale *= 0.72;
    }
    throw new ChatImageError(
      "attachment_too_large",
      "That image is still too large after shrinking — try a smaller one"
    );
  } finally {
    decoded.close();
  }
}

/** Authenticated raw-body upload to POST /attachments. `ephemeral` stores
 * validated bytes in Space RAM (1 h TTL / wiped when room empties) for `Here`. */
export async function uploadChatAttachment(
  blob: Blob,
  fetchImpl: typeof fetch = fetch,
  scope: "dm" | "ephemeral" = "dm",
  signal?: AbortSignal
): Promise<AttachmentWire> {
  const headers: Record<string, string> = {
    "content-type": blob.type || "application/octet-stream",
  };
  if (scope === "ephemeral") headers["x-attachment-scope"] = "ephemeral";
  let response: Response;
  let json: Record<string, unknown> | null = null;
  try {
    const result = await fetchWithTimeout(
      "/attachments",
      {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: blob,
      },
      { outerSignal: signal, fetchImpl },
      async (res) => {
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = (await res.json()) as Record<string, unknown>;
        } catch (err) {
          if (isAbortError(err)) throw err;
          parsed = null;
        }
        return { response: res, json: parsed };
      }
    );
    response = result.response;
    json = result.json;
  } catch (err) {
    const timedOut = isAbortError(err);
    throw new ChatImageError(
      "unavailable",
      timedOut
        ? "Image upload timed out — try again"
        : "Image upload failed — check your connection"
    );
  }
  if (!response.ok) {
    const code = typeof json?.error === "string" ? json.error : "";
    const message = typeof json?.message === "string" ? json.message : "";
    if (response.status === 413 || code === "attachment_too_large") {
      throw new ChatImageError("attachment_too_large", "That image exceeds the 1 MB upload limit");
    }
    if (code === "attachment_storage_full" || response.status === 507) {
      throw new ChatImageError(
        "attachment_storage_full",
        message || "Image storage is full — try again later"
      );
    }
    if (code === "rate_limited" || response.status === 429) {
      throw new ChatImageError("rate_limited", "Slow down — try attaching again in a moment");
    }
    if (code === "attachment_invalid" || response.status === 422) {
      throw new ChatImageError("attachment_invalid", message || "That image couldn't be attached");
    }
    throw new ChatImageError("unavailable", "Image upload failed — try again");
  }
  const wire = parseAttachmentWire(json);
  if (!wire) throw new ChatImageError("attachment_invalid", "The upload response was invalid");
  return wire;
}

/** Canonical authenticated image URL for an attachment id. */
export function attachmentUrl(id: string): string {
  return `/attachments/${encodeURIComponent(id)}`;
}
