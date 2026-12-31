// WebSocket wire codec: raw-deflate envelope compression/inflation with hard
// output caps, binary pose-batch fast path, and fault-tolerant JSON parsing.

import {
  BIN_OPCODE_DEFLATE_JSON,
  BIN_OPCODE_POSE_BATCH,
  LIMITS,
  parseServerFrame,
  WS_DEFLATE_MIN_BYTES,
} from "../wire";
import type { ServerFrame } from "../wire";
import { decodePoseBatchBinary, salvagePoseBatchFrame } from "../world/poseBatch";

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export interface DeflateSupport {
  compress: boolean;
  decompress: boolean;
}

export function probeDeflateSupport(): DeflateSupport {
  let compress = false;
  let decompress = false;
  if (typeof DecompressionStream === "function") {
    try {
      new DecompressionStream("deflate-raw");
      decompress = true;
    } catch {
      decompress = false;
    }
  }
  if (typeof CompressionStream === "function") {
    try {
      new CompressionStream("deflate-raw");
      compress = true;
    } catch {
      compress = false;
    }
  }
  return { compress, decompress };
}

type DeflateTransform = CompressionStream | DecompressionStream;

async function runDeflateTransform(
  makeStream: () => DeflateTransform,
  input: Uint8Array<ArrayBuffer>,
  maxBytes?: number
): Promise<Uint8Array | null> {
  let failed = false;
  try {
    const stream = makeStream();
    const writer = stream.writable.getWriter();
    const writePromise = writer
      .write(input)
      .then(() => writer.close())
      .catch(() => {
        failed = true;
      });
    const reader = stream.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (maxBytes !== undefined && total > maxBytes) {
        failed = true;
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    await writePromise;
    if (failed || total === 0) return null;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  } catch {
    return null;
  }
}

export async function inflateRawBounded(
  payload: Uint8Array,
  maxBytes: number
): Promise<string | null> {
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  const merged = await runDeflateTransform(
    () => new DecompressionStream("deflate-raw"),
    copy,
    maxBytes
  );
  if (!merged) return null;
  try {
    return utf8Decoder.decode(merged);
  } catch {
    return null;
  }
}

export async function deflateRawFrame(text: string): Promise<ArrayBuffer | null> {
  const raw = utf8Encoder.encode(text);
  if (raw.byteLength < WS_DEFLATE_MIN_BYTES) return null;
  const compressed = await runDeflateTransform(() => new CompressionStream("deflate-raw"), raw);
  if (!compressed || compressed.byteLength + 1 >= raw.byteLength) return null;
  const out = new Uint8Array(compressed.byteLength + 1);
  out[0] = BIN_OPCODE_DEFLATE_JSON;
  out.set(compressed, 1);
  return out.buffer;
}

export type DecodedInbound =
  | { kind: "frame"; frame: ServerFrame }
  | { kind: "error"; reason: "pose-bin" | "ws-deflate" | "frame-parse" }
  | { kind: "ignore" };

export function parseInboundText(text: string): DecodedInbound {
  try {
    return { kind: "frame", frame: parseServerFrame(text) };
  } catch {
    const poses = salvagePoseBatchFrame(text);
    if (poses) return { kind: "frame", frame: { v: 1, t: "pose-batch", poses } };
    return { kind: "error", reason: "frame-parse" };
  }
}

export function decodePoseBinary(bytes: Uint8Array): DecodedInbound {
  const poses = decodePoseBatchBinary(bytes, BIN_OPCODE_POSE_BATCH);
  if (poses) return { kind: "frame", frame: { v: 1, t: "pose-batch", poses } };
  return { kind: "error", reason: "pose-bin" };
}

export function isBinaryPoseFrame(bytes: Uint8Array): boolean {
  return bytes[0] === BIN_OPCODE_POSE_BATCH;
}

export function isBinaryDeflateFrame(bytes: Uint8Array): boolean {
  return bytes[0] === BIN_OPCODE_DEFLATE_JSON;
}

export async function decodeDeflatePayload(payload: Uint8Array): Promise<DecodedInbound> {
  const text = await inflateRawBounded(payload, LIMITS.maxFrameBytes);
  if (text === null) return { kind: "error", reason: "ws-deflate" };
  return parseInboundText(text);
}
