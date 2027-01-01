export interface DecodedPng {
  width: number;
  height: number;
  data: Uint8Array;
}

export function decodePng(input: Uint8Array | Buffer): DecodedPng;
export function encodePng(
  width: number,
  height: number,
  rgba: Uint8Array,
  opts?: { level?: number; indexed?: boolean }
): Buffer;
export function encodePngBatch(
  items: Array<{
    width: number;
    height: number;
    rgba: Uint8Array;
    opts?: { level?: number; indexed?: boolean };
  }>
): Buffer[];
export const PNG_SIGNATURE: Buffer;
