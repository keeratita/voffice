import { describe, expect, test } from "bun:test";
import { encodeGif, lzwEncode } from "../../scripts/lib/gif.mjs";

interface ParsedGif {
  width: number;
  height: number;
  colors: number[][];
  pixels: number[];
}

function decodeLzw(minCodeSize: number, bytes: Uint8Array, pixelCount: number): number[] {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = clear + 2;
  let dict: number[][] = [];
  let prev: number[] | null = null;
  const out: number[] = [];
  let bitPos = 0;
  const readCode = () => {
    let v = 0;
    for (let bit = 0; bit < codeSize; bit++) {
      const b = bytes[bitPos >> 3] ?? 0;
      v |= ((b >> (bitPos & 7)) & 1) << bit;
      bitPos++;
    }
    return v;
  };
  const reset = () => {
    dict = Array.from({ length: clear }, (_, i) => [i]);
    dict[clear] = [];
    dict[end] = [];
    prev = null;
    next = clear + 2;
    codeSize = minCodeSize + 1;
  };
  reset();
  while (out.length < pixelCount) {
    const code = readCode();
    if (code === clear) {
      reset();
      continue;
    }
    if (code === end) break;
    let entry: number[];
    if (code < dict.length && dict[code]) entry = dict[code];
    else if (code === next && prev) entry = [...prev, prev[0]!];
    else throw new Error(`bad LZW code ${code}`);
    out.push(...entry);
    if (prev && next < 4096) {
      dict[next++] = [...prev, entry[0]!];
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    prev = entry;
  }
  return out.slice(0, pixelCount);
}

function parseGif(buf: Buffer): ParsedGif {
  expect(buf.subarray(0, 6).toString("ascii")).toBe("GIF89a");
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const packed = buf[10]!;
  const tableBits = (packed & 7) + 1;
  const tableSize = 1 << tableBits;
  const colors: number[][] = [];
  let pos = 13;
  for (let i = 0; i < tableSize; i++) {
    colors.push([buf[pos]!, buf[pos + 1]!, buf[pos + 2]!]);
    pos += 3;
  }
  // Walk extensions until the image descriptor.
  while (pos < buf.length && buf[pos] === 0x21) {
    pos += 2; // introducer + label
    while (buf[pos] !== 0) pos += 1 + buf[pos]!;
    pos += 1;
  }
  expect(buf[pos]).toBe(0x2c);
  pos += 10; // descriptor tag + left/top/width/height/packed
  const minCodeSize = buf[pos]!;
  pos++;
  const data: number[] = [];
  while (buf[pos] !== 0) {
    const len = buf[pos]!;
    for (let i = 0; i < len; i++) data.push(buf[pos + 1 + i]!);
    pos += 1 + len;
  }
  const pixels = decodeLzw(minCodeSize, Uint8Array.from(data), width * height);
  return { width, height, colors, pixels };
}

describe("GIF encoder", () => {
  test("writes the real global colour table and pixel indices (red / green)", () => {
    const gif = parseGif(
      encodeGif({
        width: 2,
        height: 1,
        frames: [
          {
            width: 2,
            height: 1,
            data: Uint8Array.from([255, 0, 0, 255, 0, 255, 0, 255]),
          },
        ],
      })
    );
    expect(gif.width).toBe(2);
    expect(gif.height).toBe(1);
    expect(gif.colors.slice(0, 3)).toEqual([
      [0, 0, 0],
      [255, 0, 0],
      [0, 255, 0],
    ]);
    expect(gif.pixels).toEqual([1, 2]);
  });

  test("keeps pure black opaque and transparent pixels on distinct indices", () => {
    const gif = parseGif(
      encodeGif({
        width: 2,
        height: 1,
        frames: [
          {
            width: 2,
            height: 1,
            data: Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 255]),
          },
        ],
      })
    );
    expect(gif.colors.slice(0, 2)).toEqual([
      [0, 0, 0],
      [0, 0, 0],
    ]);
    expect(gif.pixels).toEqual([0, 1]);
  });

  test("rejects >255 opaque colours and keeps LZW deterministic", () => {
    const frame = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      frame[i * 4] = i;
      frame[i * 4 + 1] = i;
      frame[i * 4 + 2] = i;
      frame[i * 4 + 3] = 255;
    }
    expect(() =>
      encodeGif({ width: 256, height: 1, frames: [{ width: 256, height: 1, data: frame }] })
    ).toThrow(/255 colours/);
    const indices = Uint8Array.from([1, 2, 2, 3, 1, 2, 2, 3, 1, 2, 2, 3]);
    expect(Array.from(lzwEncode(indices, 2))).toEqual(Array.from(lzwEncode(indices, 2)));
  });
});
