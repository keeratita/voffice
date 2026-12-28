export interface GifFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

export function encodeGif(opts: {
  width: number;
  height: number;
  frames: GifFrame[];
  delayCs?: number;
  loop?: number;
}): Buffer;
export function lzwEncode(indices: Uint8Array, minCodeSize: number): Uint8Array;
