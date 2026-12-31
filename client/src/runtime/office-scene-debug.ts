// Inspection and allocation-stat snapshot helpers for OfficeScene smoke probes
// and the 100-avatar perf gates.

import { auditPixelBuffer, type PixelBuffer } from "../map/stack";
import type { CharacterCompositor, CharacterDir } from "../map/stack/characterCompositor";
import type { CharacterController } from "../map/stack/characterController";
import type { RunDustPuff } from "../map/stack/runDust";
import type { CharacterShadowSampler, CharacterViewStore } from "../world/characterViews";
import type { HoverPickScheduler } from "../world/hoverPick";
import type { OverlayTransformPool } from "../world/overlayTransforms";
import type { RemotePositionInterpolator } from "../world/remoteInterpolation";
import type { CharacterView, OfficePick } from "./office-scene-types";
import { OFFICE_STATUS } from "./officeMessages";

export function readAuditMap(mapFrame: PixelBuffer | null): {
  width: number;
  height: number;
  opaque: number;
  transparent: number;
  partialAlpha: number;
  distinctColors: number;
} {
  if (!mapFrame) {
    return { width: 0, height: 0, opaque: 0, transparent: 0, partialAlpha: -1, distinctColors: 0 };
  }
  return auditPixelBuffer(mapFrame);
}

export function readDustState(
  puffs: readonly RunDustPuff[]
): Array<{ x: number; y: number; life: number; max: number; depthY: number }> {
  return puffs.map((p) => ({
    x: p.x,
    y: p.y,
    life: p.life,
    max: p.max,
    depthY: p.depthY,
  }));
}

export interface AllocationStatsSnapshot {
  frames: number;
  updateMs: number;
  allocations: number;
  views: ReturnType<CharacterViewStore["metrics"]>;
  shadow: ReturnType<CharacterShadowSampler["metrics"]>;
  overlays: ReturnType<OverlayTransformPool["metrics"]>;
  remote: ReturnType<RemotePositionInterpolator["metrics"]>;
  hover: ReturnType<HoverPickScheduler<OfficePick>["metrics"]> | null;
  compositor: ReturnType<CharacterCompositor["cacheStats"]>;
}

export function readAllocationStats(params: {
  frames: number;
  updateMs: number;
  viewStore: CharacterViewStore;
  shadowSampler: CharacterShadowSampler;
  overlayPool: OverlayTransformPool;
  remoteInterp: RemotePositionInterpolator;
  hoverScheduler: HoverPickScheduler<OfficePick> | null;
  compositor: CharacterCompositor | null;
}): AllocationStatsSnapshot {
  const views = params.viewStore.metrics();
  const shadow = params.shadowSampler.metrics();
  const overlays = params.overlayPool.metrics();
  const remote = params.remoteInterp.metrics();
  const compositor = params.compositor?.cacheStats() ?? {
    looks: 0,
    frames: 0,
    hits: 0,
    misses: 0,
  };
  return {
    frames: params.frames,
    updateMs: params.updateMs,
    allocations:
      views.stateAllocations +
      views.scratchAllocations +
      shadow.allocations +
      overlays.allocations +
      remote.allocations,
    views,
    shadow,
    overlays,
    remote,
    hover: params.hoverScheduler?.metrics() ?? null,
    compositor,
  };
}

export interface CharacterStateSnapshot {
  x: number;
  y: number;
  networkX: number;
  networkY: number;
  dir: CharacterDir;
  moving: boolean;
  walkingFrame: number;
  seated: string | null;
  seatedLabel: string | null;
  gliding: boolean;
  glidingT: number | null;
  target: { x: number; y: number; seatId: string | null } | null;
  hasShadow: boolean;
}

export function readCharacterState(c: CharacterController | null): CharacterStateSnapshot | null {
  if (!c) return null;
  return {
    x: c.x,
    y: c.y,
    networkX: c.networkX,
    networkY: c.networkY,
    dir: c.dir,
    moving: c.moving,
    walkingFrame: c.walkFrame,
    seated: c.seated?.id ?? null,
    seatedLabel: c.seated?.label ?? null,
    gliding: c.isGliding,
    glidingT: c.glideT,
    target: c.getTarget(),
    hasShadow: !c.isSeated,
  };
}

export function readAvatarSeatState(view: CharacterView | undefined): {
  seatId: string | null;
  poseSeatId: string | null;
  x: number;
  y: number;
} | null {
  if (!view) return null;
  const local = view.controller;
  const remote = view.remote;
  return {
    seatId: local ? local.seated?.id ?? null : remote?.seat?.id ?? null,
    poseSeatId: view.pose.seated?.id ?? null,
    x: local ? local.x : remote?.x ?? 0,
    y: local ? local.y : remote?.y ?? 0,
  };
}

export function runDebugPlaceCharacter(
  c: CharacterController | null,
  ready: boolean,
  x: number,
  y: number,
  dir: CharacterDir | undefined,
  sync: () => void
): boolean {
  if (!c || !ready) return false;
  c.driveKinematic(x, y, dir ?? "S", false, false, 0);
  sync();
  return true;
}

export function runDebugStep(
  c: CharacterController | null,
  ms: number,
  input: { dx: number; dy: number; run: boolean },
  sync: () => void,
  cue?: (msg: string) => void
): boolean {
  if (!c) return false;
  const res = c.step(ms, input, { allowAutoSit: true });
  sync();
  if (res.satDown) cue?.(OFFICE_STATUS.sittingOn(res.satDown.label));
  if (res.stoodUp) cue?.(OFFICE_STATUS.standingUp);
  return true;
}

export function runDebugAction(
  c: CharacterController | null,
  ready: boolean,
  action: () => boolean,
  sync: () => void
): boolean {
  if (!c || !ready) return false;
  const ok = action();
  sync();
  return ok;
}
