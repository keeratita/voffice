// Minimal, deterministic PNG codec for the offline art/layout pipelines.
// Uses the pure-Rust `png-tool` binary (flate2/miniz_oxide) for zlib
// deflate/inflate so Bun emits identical PNG bytes without `node:zlib` drift.
//
// Supported input: 8-bit RGB (color type 2), indexed (color type 3), and
// RGBA (color type 6), non-interlaced. Output: 8-bit RGBA by default, or
// deterministic 8-bit indexed (`PLTE` + optional `tRNS`) when `opts.indexed`
// is set on hard-alpha ≤256-colour inputs. Fixed filter 0.
// Everything the pipeline authors/emits is RGBA8, so this is deliberately
// narrow and fails loudly on anything else instead of guessing.

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ROOT = path.resolve(import.meta.dirname, "../..");
const RELEASE_TOOLS_BIN = path.join(ROOT, "server/target/release-tools/png-tool");
const RELEASE_BIN = path.join(ROOT, "server/target/release/png-tool");
const DEBUG_BIN = path.join(ROOT, "server/target/debug/png-tool");
const MAX_BATCH_INPUT_BYTES = 48 * 1024 * 1024;

let cachedBin = null;

function resolvePngTool() {
  if (cachedBin && existsSync(cachedBin)) return cachedBin;
  const optCandidates = [RELEASE_TOOLS_BIN, RELEASE_BIN].filter((bin) => existsSync(bin));
  if (optCandidates.length) {
    optCandidates.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    cachedBin = optCandidates[0];
    return cachedBin;
  }
  if (existsSync(DEBUG_BIN)) {
    cachedBin = DEBUG_BIN;
    return cachedBin;
  }
  const built = spawnSync(
    "cargo",
    [
      "build",
      "--offline",
      "--profile",
      "release-tools",
      "--manifest-path",
      path.join(ROOT, "server/Cargo.toml"),
      "-p",
      "voffice-tools",
      "--bin",
      "png-tool",
    ],
    { encoding: "utf8" }
  );
  if (built.status !== 0) {
    throw new Error(`failed to build png-tool: ${built.stderr || built.stdout}`);
  }
  cachedBin = RELEASE_TOOLS_BIN;
  return cachedBin;
}

function runPngToolBatch(requests) {
  if (!requests.length) return [];
  const bin = resolvePngTool();
  const outputs = new Array(requests.length);
  let start = 0;
  while (start < requests.length) {
    let end = start;
    let totalBytes = 0;
    while (end < requests.length) {
      const nextSize = 6 + requests[end].payload.length;
      if (end > start && totalBytes + nextSize > MAX_BATCH_INPUT_BYTES) break;
      totalBytes += nextSize;
      end++;
    }
    const frameBuf = Buffer.allocUnsafe(totalBytes);
    let offset = 0;
    for (let i = start; i < end; i++) {
      const req = requests[i];
      frameBuf[offset] = req.op;
      frameBuf[offset + 1] = req.level ?? 0;
      frameBuf.writeUInt32BE(req.payload.length, offset + 2);
      offset += 6;
      req.payload.copy(frameBuf, offset);
      offset += req.payload.length;
    }
    const res = spawnSync(bin, ["batch"], {
      input: frameBuf,
      maxBuffer: 128 * 1024 * 1024,
    });
    if (res.status !== 0) {
      const err = res.stderr ? res.stderr.toString("utf8").trim() : `exit ${res.status}`;
      throw new Error(`png-tool batch failed: ${err}`);
    }
    const stdout = res.stdout;
    let pos = 0;
    for (let i = start; i < end; i++) {
      if (pos + 4 > stdout.length) throw new Error("png-tool batch response truncated (header)");
      const outLen = stdout.readUInt32BE(pos);
      pos += 4;
      if (pos + outLen > stdout.length) throw new Error("png-tool batch response truncated (payload)");
      outputs[i] = stdout.subarray(pos, pos + outLen);
      pos += outLen;
    }
    if (pos !== stdout.length) throw new Error("png-tool batch response had trailing bytes");
    start = end;
  }
  return outputs;
}

function runPngTool(args, input) {
  const bin = resolvePngTool();
  const res = spawnSync(bin, args, {
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const err = res.stderr ? res.stderr.toString("utf8").trim() : `exit ${res.status}`;
    throw new Error(`png-tool ${args.join(" ")} failed: ${err}`);
  }
  return res.stdout;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crc]);
}

/** Decode an 8-bit RGB/indexed/RGBA non-interlaced PNG into RGBA bytes. */
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("not a PNG file (bad signature)");
  }
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let plte = null;
  let trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const start = pos + 8;
    const end = start + len;
    if (end + 4 > buf.length) throw new Error(`truncated PNG chunk ${type}`);
    const data = buf.subarray(start, end);
    const expected = buf.readUInt32BE(end);
    const actual = crc32(buf.subarray(pos + 4, end));
    if (expected !== actual) throw new Error(`bad PNG CRC in chunk ${type}`);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      interlace = data[12];
      if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth}`);
      if (colorType !== 6 && colorType !== 2 && colorType !== 3) {
        throw new Error(`unsupported PNG color type ${colorType} (need RGBA, RGB, or indexed)`);
      }
      if (compression !== 0 || filter !== 0) throw new Error("unsupported PNG compression/filter method");
      if (interlace !== 0) throw new Error("interlaced PNG is unsupported");
    } else if (type === "PLTE") {
      plte = data;
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    pos = end + 4;
  }
  if (!width || !height) throw new Error("PNG missing IHDR");
  if (colorType === 3 && (!plte || plte.length % 3 !== 0 || plte.length === 0)) {
    throw new Error("indexed PNG missing valid PLTE chunk");
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * bpp;
  const raw = runPngTool(["inflate"], Buffer.concat(idat));
  if (raw.length !== (stride + 1) * height) {
    throw new Error(`PNG data size mismatch: got ${raw.length}, expected ${(stride + 1) * height}`);
  }
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  let rawPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rawPos++];
    if (colorType === 6 && filter === 0) {
      const rowSlice = raw.subarray(rawPos, rawPos + stride);
      out.set(rowSlice, y * stride);
      prev.set(rowSlice);
      rawPos += stride;
      continue;
    }
    cur.set(raw.subarray(rawPos, rawPos + stride));
    rawPos += stride;
    if (filter !== 0) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        let v = cur[i];
        if (filter === 1) v += a;
        else if (filter === 2) v += b;
        else if (filter === 3) v += (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        } else {
          throw new Error(`unsupported PNG filter type ${filter}`);
        }
        cur[i] = v & 255;
      }
    }
    if (colorType === 6) {
      out.set(cur, y * stride);
    } else if (colorType === 3) {
      for (let x = 0; x < width; x++) {
        const pi = cur[x];
        if (pi * 3 + 2 >= plte.length) throw new Error(`indexed PNG palette index ${pi} out of range`);
        const di = (y * width + x) * 4;
        out[di] = plte[pi * 3];
        out[di + 1] = plte[pi * 3 + 1];
        out[di + 2] = plte[pi * 3 + 2];
        out[di + 3] = trns && pi < trns.length ? trns[pi] : 255;
      }
    } else {
      for (let x = 0; x < width; x++) {
        const si = x * bpp;
        const di = (y * width + x) * 4;
        out[di] = cur[si];
        out[di + 1] = cur[si + 1];
        out[di + 2] = cur[si + 2];
        out[di + 3] = 255;
      }
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return { width, height, data: out };
}

function tryEncodeIndexedPng(width, height, rgba, level) {
  let hasTransparent = false;
  const opaqueSet = new Set();
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) hasTransparent = true;
    else if (a === 255) opaqueSet.add((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
    else return null;
  }
  const colors = [...opaqueSet].sort((a, b) => a - b);
  const total = colors.length + (hasTransparent ? 1 : 0);
  if (total === 0 || total > 256) return null;
  const indexByRgb = new Map();
  const plte = Buffer.alloc(total * 3);
  const offset = hasTransparent ? 1 : 0;
  for (let i = 0; i < colors.length; i++) {
    const packed = colors[i];
    const pi = i + offset;
    indexByRgb.set(packed, pi);
    plte[pi * 3] = (packed >>> 16) & 255;
    plte[pi * 3 + 1] = (packed >>> 8) & 255;
    plte[pi * 3 + 2] = packed & 255;
  }
  const stride = width;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * (stride + 1);
    raw[rowOut] = 0;
    const rowIn = y * width * 4;
    for (let x = 0; x < width; x++) {
      const si = rowIn + x * 4;
      raw[rowOut + 1 + x] =
        rgba[si + 3] === 0
          ? 0
          : indexByRgb.get((rgba[si] << 16) | (rgba[si + 1] << 8) | rgba[si + 2]);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const chunks = [SIGNATURE, chunk("IHDR", ihdr), chunk("PLTE", plte)];
  if (hasTransparent) chunks.push(chunk("tRNS", Buffer.from([0])));
  const compressed = runPngTool(["deflate", String(level)], raw);
  chunks.push(chunk("IDAT", compressed), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function buildRgbaScanlines(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  return raw;
}

function finalizeRgbaPng(width, height, compressed) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", compressed),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Encode RGBA bytes into a deterministic PNG (filter 0, Rust miniz_oxide level 9). */
export function encodePng(width, height, rgba, opts = {}) {
  if (rgba.length !== width * height * 4) {
    throw new Error(`encodePng: ${rgba.length} bytes != ${width}x${height}x4`);
  }
  const level = opts.level ?? 9;
  if (opts.indexed) {
    const indexed = tryEncodeIndexedPng(width, height, rgba, level);
    if (indexed) return indexed;
  }
  const raw = buildRgbaScanlines(width, height, rgba);
  const compressed = runPngTool(["deflate", String(level)], raw);
  return finalizeRgbaPng(width, height, compressed);
}

/** Encode multiple RGBA8 images through batched `png-tool batch` calls with identical bytes. */
export function encodePngBatch(items) {
  if (!items.length) return [];
  const results = new Array(items.length);
  const batchIndices = [];
  const batchRequests = [];
  for (let i = 0; i < items.length; i++) {
    const { width, height, rgba, opts = {} } = items[i];
    if (rgba.length !== width * height * 4) {
      throw new Error(`encodePngBatch[${i}]: ${rgba.length} bytes != ${width}x${height}x4`);
    }
    const level = opts.level ?? 9;
    if (opts.indexed) {
      const indexed = tryEncodeIndexedPng(width, height, rgba, level);
      if (indexed) {
        results[i] = indexed;
        continue;
      }
    }
    batchIndices.push(i);
    batchRequests.push({
      op: 1,
      level,
      payload: buildRgbaScanlines(width, height, rgba),
    });
  }
  const compressedList = runPngToolBatch(batchRequests);
  for (let k = 0; k < batchIndices.length; k++) {
    const idx = batchIndices[k];
    const { width, height } = items[idx];
    results[idx] = finalizeRgbaPng(width, height, compressedList[k]);
  }
  return results;
}

export const PNG_SIGNATURE = SIGNATURE;
