// Fault-tolerant decoding for batched walking poses.
//
// `pose-batch` is an ephemeral, high-frequency wire frame. A single corrupt
// entry must never discard the whole tick or poison avatar state: entries are
// validated independently, duplicate aliases collapse to the latest pose, and
// structurally unusable frames are ignored. The all-or-nothing contract
// validator remains the first pass; this is the degraded-data fallback.

// Pure wire-free binary opcode default (callers in the transport layer pass the
// generated `BIN_OPCODE_POSE_BATCH` constant to keep this module standalone).
export const DEFAULT_POSE_BIN_OPCODE = 0x01;

export const MAX_POSE_BATCH_POSES = 256;
const MAX_POSE_COORD = 100_000;

export interface SanitizedPose {
  u: number;
  x: number;
  y: number;
  d: -1 | 1;
  r?: boolean;
}

/** Validate one batch's pose array, dropping bad entries and deduping by uid
 * (last valid entry wins). Never throws. */
export function sanitizePoseEntries(raw: unknown): SanitizedPose[] {
  return filterPoseEntries(raw, MAX_POSE_COORD, MAX_POSE_COORD, true);
}

/** Single-pass bounds check, validation and uid dedupe (last valid entry wins).
 * Filtering out-of-map/non-finite entries before dedupe ensures a corrupt
 * later duplicate cannot mask an earlier valid pose. */
export function filterPoseEntries(
  raw: unknown,
  mapW: number,
  mapH: number,
  allowNegative = false
): SanitizedPose[] {
  if (!Array.isArray(raw)) return [];
  const minCoord = allowNegative ? -MAX_POSE_COORD : 0;
  const maxW = Math.min(mapW, MAX_POSE_COORD);
  const maxH = Math.min(mapH, MAX_POSE_COORD);
  const byUid = new Map<number, SanitizedPose>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const u = entry.u;
    const x = entry.x;
    const y = entry.y;
    const d = entry.d;
    if (typeof u !== "number" || !Number.isSafeInteger(u) || u <= 0) continue;
    if (typeof x !== "number" || !Number.isFinite(x) || x < minCoord || x > maxW) continue;
    if (typeof y !== "number" || !Number.isFinite(y) || y < minCoord || y > maxH) continue;
    if (d !== -1 && d !== 1) continue;
    if (!byUid.has(u) && byUid.size >= MAX_POSE_BATCH_POSES) continue;
    byUid.set(u, entry.r === true ? { u, x, y, d, r: true } : { u, x, y, d });
  }
  return [...byUid.values()];
}

function readUleb128(bytes: Uint8Array, state: { pos: number }): number | null {
  let result = 0;
  let multiplier = 1;
  for (let i = 0; i < 8; i++) {
    if (state.pos >= bytes.length) return null;
    const byte = bytes[state.pos++]!;
    result += (byte & 0x7f) * multiplier;
    if (!Number.isSafeInteger(result)) return null;
    if ((byte & 0x80) === 0) return result;
    multiplier *= 128;
  }
  return null;
}

/** Decode a stateless binary `pose-bin` frame (`[0x01][uleb128 count][entries]`).
 * Each entry is `[uleb128 uid][6-byte packed centipx + dir/run flags]`.
 * Strictly rejects wrong opcode, reserved bits, invalid uids, truncation, and
 * trailing bytes so corrupt binary payloads never poison avatar state. */
export function decodePoseBatchBinary(
  input: ArrayBuffer | Uint8Array,
  opcode: number = DEFAULT_POSE_BIN_OPCODE
): SanitizedPose[] | null {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 2 || bytes[0] !== opcode) return null;
  const state = { pos: 1 };
  const count = readUleb128(bytes, state);
  if (count === null || count <= 0 || count > MAX_POSE_BATCH_POSES) return null;
  const byUid = new Map<number, SanitizedPose>();
  for (let i = 0; i < count; i++) {
    const u = readUleb128(bytes, state);
    if (u === null || u <= 0 || state.pos + 6 > bytes.length) return null;
    const b0 = bytes[state.pos]!;
    const b1 = bytes[state.pos + 1]!;
    const b2 = bytes[state.pos + 2]!;
    const b3 = bytes[state.pos + 3]!;
    const b4 = bytes[state.pos + 4]!;
    const b5 = bytes[state.pos + 5]!;
    state.pos += 6;
    if ((b5 & 0xfc) !== 0) return null;
    const xi = b0 | (b1 << 8) | ((b2 & 0x0f) << 16);
    const yi = (b2 >>> 4) | (b3 << 4) | (b4 << 12);
    const d: -1 | 1 = (b5 & 0x01) !== 0 ? -1 : 1;
    const r = (b5 & 0x02) !== 0;
    byUid.set(
      u,
      r ? { u, x: xi / 100, y: yi / 100, d, r: true } : { u, x: xi / 100, y: yi / 100, d }
    );
  }
  if (state.pos !== bytes.length) return null;
  return byUid.size > 0 ? [...byUid.values()] : null;
}

/** Salvage valid poses from a raw JSON frame that failed strict contract
 * validation. Returns null when this is not a v1 `pose-batch` frame or no
 * valid pose survives. */
export function salvagePoseBatchFrame(text: string): SanitizedPose[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const frame = raw as Record<string, unknown>;
  if (frame.v !== 1 || frame.t !== "pose-batch" || !Array.isArray(frame.poses)) return null;
  const poses = sanitizePoseEntries(frame.poses);
  return poses.length > 0 ? poses : null;
}
