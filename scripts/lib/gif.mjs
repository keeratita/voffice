// Minimal deterministic GIF89a encoder for walk-cycle previews (pure Node).
// Supports a global palette with index 0 transparent, multiple full frames,
// Netscape infinite loop extension, and LZW compression.

export function encodeGif({ width, height, frames, delayCs = 10, loop = 0 }) {
  if (!frames.length) throw new Error("encodeGif: no frames");
  // Index 0 is reserved for transparency; opaque colours (including pure
  // black) get their own distinct table entries indexed by RGB key.
  const colors = [[0, 0, 0]];
  const indexByColor = new Map();
  const frameIndices = frames.map((frame) => {
    if (frame.width !== width || frame.height !== height) {
      throw new Error("encodeGif: inconsistent frame dimensions");
    }
    const idx = new Uint8Array(width * height);
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      const a = frame.data[i + 3];
      if (a === 0) {
        idx[p] = 0;
        continue;
      }
      if (a !== 255) throw new Error("encodeGif: partial alpha not allowed");
      const r = frame.data[i];
      const g = frame.data[i + 1];
      const b = frame.data[i + 2];
      const key = (r << 16) | (g << 8) | b;
      let index = indexByColor.get(key);
      if (index === undefined) {
        index = colors.length;
        if (index > 255) throw new Error("encodeGif: more than 255 colours + transparency");
        colors.push([r, g, b]);
        indexByColor.set(key, index);
      }
      idx[p] = index;
    }
    return idx;
  });
  const distinctColors = colors.length - 1;
  const neededEntries = colors.length;
  if (neededEntries > 256) throw new Error("encodeGif: more than 255 colours + transparency");
  let tableBits = 1;
  while (1 << tableBits < neededEntries) tableBits++;
  const tableSize = 1 << tableBits;
  const out = [];
  const pushByte = (b) => out.push(b & 255);
  const pushShort = (n) => {
    pushByte(n);
    pushByte(n >> 8);
  };
  const pushStr = (s) => {
    for (const c of s) pushByte(c.charCodeAt(0));
  };
  pushStr("GIF89a");
  pushShort(width);
  pushShort(height);
  pushByte(0xf0 | ((tableBits - 1) & 7)); // global color table, 8-bit color resolution
  pushByte(0); // background index 0 (transparent)
  pushByte(0); // pixel aspect
  // Global color table (index order matches frameIndices).
  for (let i = 0; i < tableSize; i++) {
    const rgb = colors[i] ?? [0, 0, 0];
    pushByte(rgb[0]);
    pushByte(rgb[1]);
    pushByte(rgb[2]);
  }
  // Infinite loop extension
  if (loop >= 0) {
    pushByte(0x21);
    pushByte(0xff);
    pushByte(0x0b);
    pushStr("NETSCAPE2.0");
    pushByte(0x03);
    pushByte(0x01);
    pushShort(loop);
    pushByte(0x00);
  }
  const minCodeSize = Math.max(2, tableBits);
  for (const indices of frameIndices) {
    // Graphic control extension
    pushByte(0x21);
    pushByte(0xf9);
    pushByte(0x04);
    pushByte(0x09); // disposal=2 restore to background, transparency flag set
    pushShort(delayCs);
    pushByte(0x00); // transparent color index
    pushByte(0x00);
    // Image descriptor
    pushByte(0x2c);
    pushShort(0);
    pushShort(0);
    pushShort(width);
    pushShort(height);
    pushByte(0x00);
    // LZW payload
    pushByte(minCodeSize);
    const bytes = lzwEncode(indices, minCodeSize);
    for (let i = 0; i < bytes.length; i += 255) {
      const chunk = bytes.subarray(i, Math.min(bytes.length, i + 255));
      pushByte(chunk.length);
      for (const b of chunk) pushByte(b);
    }
    pushByte(0);
  }
  pushByte(0x3b); // trailer
  return Buffer.from(out);
}

export function lzwEncode(indices, minCodeSize) {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  const bytes = [];
  let bitAcc = 0;
  let bitCount = 0;
  const emit = (code, codeSize) => {
    bitAcc |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      bytes.push(bitAcc & 255);
      bitAcc >>>= 8;
      bitCount -= 8;
    }
  };
  let dict = new Map();
  let nextCode = clearCode + 2;
  let codeSize = minCodeSize + 1;
  emit(clearCode, codeSize);
  if (indices.length === 0) {
    emit(endCode, codeSize);
    if (bitCount > 0) bytes.push(bitAcc & 255);
    return Uint8Array.from(bytes);
  }
  let prefix = indices[0];
  for (let pos = 1; pos < indices.length; pos++) {
    const k = indices[pos];
    const key = prefix * 256 + k;
    const found = dict.get(key);
    if (found !== undefined) {
      prefix = found;
      continue;
    }
    emit(prefix, codeSize);
    if (nextCode < 4096) {
      dict.set(key, nextCode++);
      if (nextCode > (1 << codeSize) - 1 && codeSize < 12) codeSize++;
    } else {
      emit(clearCode, codeSize);
      dict = new Map();
      nextCode = clearCode + 2;
      codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix, codeSize);
  emit(endCode, codeSize);
  if (bitCount > 0) bytes.push(bitAcc & 255);
  return Uint8Array.from(bytes);
}
