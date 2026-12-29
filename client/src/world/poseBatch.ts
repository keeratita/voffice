// Fault-tolerant decoding for batched walking poses.
//
// `pose-batch` is an ephemeral, high-frequency wire frame. A single corrupt
// entry must never discard the whole tick or poison avatar state: entries are
// validated independently, duplicate aliases collapse to the latest pose, and
// structurally unusable frames are ignored. The all-or-nothing contract
// validator remains the first pass; this is the degraded-data fallback.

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
  if (!Array.isArray(raw)) return [];
  const byUid = new Map<number, SanitizedPose>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const u = entry.u;
    const x = entry.x;
    const y = entry.y;
    const d = entry.d;
    if (typeof u !== "number" || !Number.isSafeInteger(u) || u <= 0) continue;
    if (typeof x !== "number" || !Number.isFinite(x) || Math.abs(x) > MAX_POSE_COORD) continue;
    if (typeof y !== "number" || !Number.isFinite(y) || Math.abs(y) > MAX_POSE_COORD) continue;
    if (d !== -1 && d !== 1) continue;
    if (!byUid.has(u) && byUid.size >= MAX_POSE_BATCH_POSES) continue;
    byUid.set(u, { u, x, y, d, ...(entry.r === true ? { r: true } : {}) });
  }
  return [...byUid.values()];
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
