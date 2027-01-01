// Dirty-rect per-pod renderer for live Gather.town-style pod decoration.
//
// Re-composes only a single pod's `Room` rect (~152x168 px = 0.44% of the map)
// using the exact baked carpet/rug/wall-art painters and a local StackScene,
// shifting the local z-buffer by the global camera depth delta so Characters
// continue depth-testing through `office-avatar-paint.ts` with zero hot-path cost.

import { PROP_CATALOG } from "../contracts/prop-catalog.generated";
import type { MapDoc, Room } from "../map/types";
import {
  northFaceHeight,
  paintCarpetFloor,
  paintGroundContactShadow,
  paintRoomWalls,
  paintRug,
  paintSideDoorThresholds,
  paintWallFixture,
} from "../map/stack/backdrop";
import { accentForProp } from "../map/stack/compose";
import { resolveDecorVariant } from "../map/stack/decorCatalog";
import {
  resolvePodExtraGroundVolume,
  resolvePodExtraTabletopVolume,
} from "../map/stack/podDecorModels";
import {
  resolveSeasonalGroundVolume,
  resolveSeasonalTabletopVolume,
} from "../map/stack/podDecorSeasonalModels";
import { paintSeasonalWallArt } from "../map/stack/podDecorSeasonalWall";
import {
  accentArmchairVolume,
  accentChairVolume,
  accentSofaVolume,
  kitByObject,
  TABLETOP_LIFT,
  tabletopZ,
  type AccentKey,
} from "../map/stack/kit";
import type { Facing, LayoutFixtures, PropFixture } from "../map/stack/layoutFixtures";
import {
  CARPET_TILES,
  resolveCarpetTheme,
  type RugPattern,
  type WorldBakedImages,
} from "../map/stack/worldAssets";
import { createPixelBuffer, fillTiled, toRgbaBytes, type PixelBuffer } from "../map/stack/raster";
import { createStackScene, type StackScene } from "../map/stack/scene";
import { facingYaw } from "../map/stack/seats";
import { STACK_SQUASH } from "../map/stack/volumes";
import type { BuiltVolume } from "../map/stack/vendor/ply2d";
import {
  baseDeskFacing,
  baseTabletopCenterLocal,
  extractPodBaseProps,
  orientedFootprint,
  podSouthFloorExtension,
} from "../podDecor";
import type { WallOcclusionMap } from "../map/stack/wallOcclusion";
import { wallOccludedPixel } from "./office-avatar-paint";
import type { PodDecorDoc } from "../wire";

export const POD_EMPTY_Z = -1e9;
const POD_EMPTY_Z_LIMIT = -1e8;

export interface PodDecorSilhouettePatch {
  x: number;
  y: number;
  buffer: PixelBuffer;
}

export interface PodDecorPatchResult {
  patched: boolean;
  silhouette: PodDecorSilhouettePatch | null;
}

export interface PodPatchTarget {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  fullScene: StackScene;
  mapFrame: PixelBuffer;
  mapCanvas: HTMLCanvasElement | null;
  propZ: Float32Array;
  wallOcclusion?: WallOcclusionMap;
}

function buildFloorBase(
  localBuf: PixelBuffer,
  room: Room,
  fixtures: LayoutFixtures,
  images: WorldBakedImages,
  themeOverride: string | null | undefined
): void {
  const baseFloor = fixtures.floors.find(
    (f) => f.kind === "carpet" && (f.roomId === room.id || f.zone === room.id)
  );
  const theme = themeOverride || baseFloor?.theme || "mint";
  const localRect = { x: 0, y: 0, w: Math.round(room.w), h: Math.round(room.h) };
  if (images.carpets) {
    const resolved = resolveCarpetTheme(theme);
    fillTiled(localBuf, images.carpets, localRect, {
      cell: CARPET_TILES[resolved],
      originX: -Math.round(room.x),
      originY: -Math.round(room.y),
    });
  } else {
    paintCarpetFloor(localBuf, images, localRect, theme);
  }
}

export function resolveGroundVolume(
  object: string,
  variant: string | undefined,
  accent: string | undefined,
  fixtures: LayoutFixtures,
  propId: string,
  zone: string
): BuiltVolume | null {
  const seasonal = resolveSeasonalGroundVolume(object, variant);
  if (seasonal) return seasonal;
  const extra = resolvePodExtraGroundVolume(object, variant, accent);
  if (extra) return extra;
  if (accent) {
    const key = accent as AccentKey;
    if (object === "chair") return accentChairVolume(key);
    if (object === "armchair") return accentArmchairVolume(key);
    if (object === "sofa") return accentSofaVolume(key);
  }
  const fakeProp: PropFixture = {
    id: propId,
    object,
    zone,
    surface: "ground",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    rect: { x: 0, y: 0, w: 1, h: 1 },
    yaw: 0,
    facing: "south",
    lift: 0,
    solid: false,
    variant,
  };
  const decor = resolveDecorVariant(fakeProp, fixtures);
  if (decor) return decor.volume;
  return kitByObject(object)?.volume ?? null;
}

export function resolveTabletopVolume(
  object: string,
  variant: string | undefined,
  fixtures: LayoutFixtures,
  propId: string,
  zone: string
): BuiltVolume | null {
  const seasonal = resolveSeasonalTabletopVolume(object, variant);
  if (seasonal) return seasonal;
  const extra = resolvePodExtraTabletopVolume(object);
  if (extra) return extra;
  const fakeProp: PropFixture = {
    id: propId,
    object,
    zone,
    surface: "tabletop",
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    rect: { x: 0, y: 0, w: 1, h: 1 },
    yaw: 0,
    facing: "south",
    lift: TABLETOP_LIFT,
    solid: false,
    variant,
  };
  const decor = resolveDecorVariant(fakeProp, fixtures);
  if (decor) return decor.volume;
  return kitByObject(object)?.volume ?? null;
}

function toLocalRoomProp(prop: PropFixture, room: Room): PropFixture {
  return {
    ...prop,
    x: prop.x - room.x,
    y: prop.y - room.y,
    rect: {
      x: prop.rect.x - room.x,
      y: prop.rect.y - room.y,
      w: prop.rect.w,
      h: prop.rect.h,
    },
  };
}

/**
 * Re-render a single pod's room rect into `target.mapFrame`, `target.propZ`,
 * and `target.mapCanvas`. Passing `decor = null` restores the base map props.
 */
function populatePodSceneProps(
  scene: StackScene,
  room: Room,
  regionId: string,
  base: ReturnType<typeof extractPodBaseProps>,
  decor: PodDecorDoc | null,
  target: PodPatchTarget
): PropFixture[] {
  const groundFixtures: PropFixture[] = [];
  const supportHeights = new Map<string, { x: number; y: number; h: number; yaw: number }>();

  const placeGround = (
    id: string,
    object: string,
    lx: number,
    ly: number,
    w: number,
    h: number,
    facing: Facing,
    solid: boolean,
    variant: string | undefined,
    accent: string | undefined
  ) => {
    const vol = resolveGroundVolume(object, variant, accent, target.fixtures, id, regionId);
    if (!vol) return;
    const yaw = facingYaw(facing);
    scene.place(id, vol, lx, ly, { z: 0, yaw, radius: 8 });
    groundFixtures.push({
      id,
      object,
      zone: regionId,
      surface: "ground",
      x: lx,
      y: ly,
      w,
      h,
      rect: { x: lx - w / 2, y: ly - h / 2, w, h },
      yaw,
      facing,
      lift: 0,
      solid,
      variant,
      accent,
    });
    supportHeights.set(id, { x: lx, y: ly, h: vol.h, yaw });
  };

  if (base.desk) {
    const lp = toLocalRoomProp(base.desk, room);
    const dx = decor?.baseDeskPos ? decor.baseDeskPos.x - lp.x : 0;
    const dy = decor?.baseDeskPos ? decor.baseDeskPos.y - lp.y : 0;
    const facing = baseDeskFacing(base, decor);
    const deskFootprint = orientedFootprint(lp.object, facing);
    placeGround(
      lp.id,
      lp.object,
      lp.x + dx,
      lp.y + dy,
      deskFootprint.w,
      deskFootprint.h,
      facing,
      lp.solid,
      lp.variant,
      decor?.baseDeskStyle ?? lp.accent ?? undefined
    );
  }
  if (base.chair && !decor?.hideBaseChair) {
    const lp = toLocalRoomProp(base.chair, room);
    const defaultAccent = accentForProp(base.chair, target.fixtures)?.accent;
    placeGround(
      lp.id,
      lp.object,
      lp.x,
      lp.y,
      lp.w,
      lp.h,
      lp.facing,
      lp.solid,
      lp.variant,
      decor?.baseChairAccent ?? defaultAccent ?? lp.accent
    );
  }
  if (base.plant && !decor?.hideBasePlant) {
    const lp = toLocalRoomProp(base.plant, room);
    placeGround(
      lp.id,
      lp.object,
      lp.x,
      lp.y,
      lp.w,
      lp.h,
      lp.facing,
      lp.solid,
      decor?.basePlantVariant ?? lp.variant,
      lp.accent
    );
  }
  for (const item of decor?.ground ?? []) {
    const fp = orientedFootprint(item.object, item.facing);
    const propMeta = PROP_CATALOG[item.object];
    placeGround(
      `pd_${regionId}_${item.id}`,
      item.object,
      item.x,
      item.y,
      fp.w,
      fp.h,
      (item.facing ?? "south") as Facing,
      !!propMeta?.solid,
      item.variant ?? undefined,
      item.accent ?? undefined
    );
  }

  const hiddenBase = new Set(decor?.hiddenBaseProps ?? []);
  const deskSup = base.desk ? supportHeights.get(base.desk.id) : undefined;
  if (deskSup) {
    for (const tp of base.tabletop) {
      if (hiddenBase.has(tp.id)) continue;
      const center = baseTabletopCenterLocal(room, base, decor, tp);
      if (!center) continue;
      const vol = resolveTabletopVolume(tp.object, tp.variant, target.fixtures, tp.id, regionId);
      if (!vol) continue;
      scene.place(tp.id, vol, center.x, center.y, {
        z: tabletopZ(deskSup.h),
        yaw: deskSup.yaw,
        radius: 8,
        liftBottomOutline: true,
      });
    }
  }
  for (const item of decor?.tabletop ?? []) {
    const sup =
      supportHeights.get(item.support) ?? supportHeights.get(`pd_${regionId}_${item.support}`);
    if (!sup) continue;
    const vol = resolveTabletopVolume(
      item.object,
      item.variant ?? undefined,
      target.fixtures,
      item.id,
      regionId
    );
    if (!vol) continue;
    scene.place(`pd_${regionId}_${item.id}`, vol, sup.x + item.dx, sup.y + item.dy, {
      z: tabletopZ(sup.h),
      yaw: sup.yaw,
      radius: 8,
      liftBottomOutline: true,
    });
  }

  return groundFixtures;
}

/**
 * Re-render a single pod's room rect into `target.mapFrame`, `target.propZ`,
 * and `target.mapCanvas`. Passing `decor = null` restores the base map props.
 * When any decor extends into the south behind-wall strip, pixels behind the
 * painted wall are returned as a viewer-local translucent silhouette patch
 * without modifying the opaque wall in `mapFrame`/`propZ`.
 */
export function patchPodDecorRectWithSilhouette(
  target: PodPatchTarget,
  regionId: string,
  decor: PodDecorDoc | null
): PodDecorPatchResult {
  const room = target.doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
  if (!room) return { patched: false, silhouette: null };
  const rx = Math.round(room.x);
  const ry = Math.round(room.y);
  const rw = Math.round(room.w);
  const rh = Math.round(room.h);
  if (rw <= 0 || rh <= 0) return { patched: false, silhouette: null };
  const localRoom: Room = { ...room, x: 0, y: 0 };
  const base = extractPodBaseProps(room, target.fixtures);
  const southExt = podSouthFloorExtension(room, target.doc);
  const hasSouthDecor =
    southExt > 0 &&
    ((!!decor?.rug && decor.rug.y + decor.rug.h > rh) ||
      (!!decor?.baseDeskPos && decor.baseDeskPos.y >= rh - 24) ||
      (decor?.ground ?? []).some((item) => {
        const fp = orientedFootprint(item.object, item.facing);
        return item.y + fp.h / 2 >= rh - 4;
      }));
  const extH = hasSouthDecor ? rh + southExt : rh;
  const localBuf = createPixelBuffer(rw, extH, 0);

  // 1) Floor + optional rug (strictly inside 0..rh for the base room paint).
  const floorBuf = createPixelBuffer(rw, rh, 0);
  buildFloorBase(floorBuf, room, target.fixtures, target.images, decor?.floorTheme);
  if (decor?.rug && target.images.rugMotifs) {
    paintRug(
      floorBuf,
      target.images,
      {
        x: Math.round(decor.rug.x),
        y: Math.round(decor.rug.y),
        w: Math.round(decor.rug.w),
        h: Math.round(decor.rug.h),
      },
      decor.rug.theme,
      decor.rug.pattern as RugPattern
    );
  }
  localBuf.data.set(floorBuf.data.subarray(0, rw * rh), 0);

  // 2) Gather ground/tabletop props to render in the local StackScene.
  const localScene = createStackScene(rw, extH, { shadows: false });
  const groundFixtures = populatePodSceneProps(localScene, room, regionId, base, decor, target);

  // Contact shadows strictly inside the walkable interior floor (0..rh).
  const nf = Math.min(rh, northFaceHeight(room.kind, room.northFace));
  const floorShadowBuf = createPixelBuffer(rw, rh, 0);
  for (const gp of groundFixtures) paintGroundContactShadow(floorShadowBuf, gp);
  for (let y = nf; y < rh; y++) {
    for (let x = 8; x < rw - 8; x++) {
      const px = floorShadowBuf.data[y * rw + x] >>> 0;
      if (px >>> 24 === 255) localBuf.data[y * rw + x] = px;
    }
  }

  // 3) Interior 3/4 walls + side-door threshold + wall art (base unless hidden + custom items).
  paintRoomWalls(localBuf, localRoom, target.images, {
    omitSouth: true,
    wallThickness: target.doc.wallThickness,
  });
  paintSideDoorThresholds(localBuf, target.doc, target.fixtures, {
    onlyRoomId: regionId,
    originX: room.x,
    originY: room.y,
  });
  if (base.wallArt && !decor?.hideBaseWallArt) {
    paintWallFixture(localBuf, target.images, toLocalRoomProp(base.wallArt, room), localRoom);
  }
  for (const item of decor?.wall ?? []) {
    const propMeta = PROP_CATALOG[item.object];
    if (!propMeta?.footprint) continue;
    const fw = propMeta.footprint.w;
    const fh = propMeta.footprint.h;
    const wallProp: PropFixture = {
      id: `pd_${regionId}_${item.id}`,
      object: item.object,
      zone: regionId,
      surface: "wall",
      x: item.x + fw / 2,
      y: item.y + fh / 2,
      w: fw,
      h: fh,
      rect: { x: item.x, y: item.y, w: fw, h: fh },
      yaw: 0,
      facing: "south",
      lift: 0,
      solid: false,
      variant: item.variant ?? undefined,
    };
    if (!paintSeasonalWallArt(localBuf, wallProp, localRoom)) {
      paintWallFixture(localBuf, target.images, wallProp, localRoom);
    }
  }

  // 4) Render local stage and composite visible interior (0..rh) into global
  //    mapFrame + depth-aligned propZ.
  const rendered = localScene.renderFrame(localBuf);
  const localZ = localScene.stage.zBuf;
  const mapW = target.mapFrame.width;
  const mapH = target.mapFrame.height;
  const deltaZ =
    target.fullScene.cameraDepthOf((ry + extH / 2 - mapH / 2) / STACK_SQUASH, 0) -
    localScene.cameraDepthOf(0, 0);

  for (let ly = 0; ly < rh; ly++) {
    const gy = ry + ly;
    if (gy < 0 || gy >= mapH) continue;
    const gRow = gy * mapW;
    const lRow = ly * rw;
    for (let lx = 0; lx < rw; lx++) {
      const gx = rx + lx;
      if (gx < 0 || gx >= mapW) continue;
      target.mapFrame.data[gRow + gx] = rendered.data[lRow + lx];
      const z = localZ[lRow + lx];
      target.propZ[gRow + gx] = z > POD_EMPTY_Z_LIMIT ? z + deltaZ : POD_EMPTY_Z;
    }
  }

  // 5) South behind-wall strip: keep painted walls opaque in mapFrame/propZ,
  //    restore open south-doorway carpet, and emit a viewer-local translucent
  //    silhouette buffer for behind-wall decor pixels.
  const hasSouthDoor = room.door === "south" && southExt > 0;
  const wallOcc = target.wallOcclusion;
  let silhouette: PodDecorSilhouettePatch | null = null;
  if (hasSouthDoor) {
    const baseFloor = target.fixtures.floors.find(
      (f) => f.kind === "carpet" && (f.roomId === room.id || f.zone === room.id)
    );
    const doorGapStart = Math.round((rw - room.doorW) / 2);
    const doorGapEnd = doorGapStart + Math.round(room.doorW);
    const doorBuf = createPixelBuffer(rw, southExt, 0);
    if (target.images.carpets) {
      const resolved = resolveCarpetTheme(baseFloor?.theme ?? "mint");
      fillTiled(
        doorBuf,
        target.images.carpets,
        { x: Math.max(0, doorGapStart), y: 0, w: Math.min(rw, doorGapEnd) - Math.max(0, doorGapStart), h: southExt },
        { cell: CARPET_TILES[resolved], originX: -rx, originY: -(ry + rh) }
      );
    }
    for (let sy = 0; sy < southExt; sy++) {
      const gy = ry + rh + sy;
      if (gy < 0 || gy >= mapH) continue;
      const gRow = gy * mapW;
      for (let lx = Math.max(0, doorGapStart); lx < Math.min(rw, doorGapEnd); lx++) {
        const gx = rx + lx;
        if (gx < 0 || gx >= mapW) continue;
        if (wallOcc && wallOcc.faceAt[gRow + gx] !== 0) continue;
        const px = doorBuf.data[sy * rw + lx];
        if (px >>> 24 !== 0) {
          target.mapFrame.data[gRow + gx] = px;
          target.propZ[gRow + gx] = POD_EMPTY_Z;
        }
      }
    }
  }

  if (hasSouthDecor) {
    const propsScene = createStackScene(rw, extH, { shadows: false });
    populatePodSceneProps(propsScene, room, regionId, base, decor, target);
    const propsRendered = propsScene.renderFrame(createPixelBuffer(rw, extH, 0));
    const propsZ = propsScene.stage.zBuf;
    let rugBuf: PixelBuffer | null = null;
    if (decor?.rug && decor.rug.y + decor.rug.h > rh && target.images.rugMotifs) {
      rugBuf = createPixelBuffer(rw, extH, 0);
      paintRug(
        rugBuf,
        target.images,
        {
          x: Math.round(decor.rug.x),
          y: Math.round(decor.rug.y),
          w: Math.round(decor.rug.w),
          h: Math.round(decor.rug.h),
        },
        decor.rug.theme,
        decor.rug.pattern as RugPattern
      );
    }
    const silBuf = createPixelBuffer(rw, southExt, 0);
    let silPixels = 0;
    for (let ly = rh; ly < extH; ly++) {
      const gy = ry + ly;
      if (gy < 0 || gy >= mapH) continue;
      const gRow = gy * mapW;
      const lRow = ly * rw;
      const sRow = (ly - rh) * rw;
      const rugDepth = propsScene.cameraDepthOf((ly - extH / 2) / STACK_SQUASH, 0) + deltaZ;
      for (let lx = 0; lx < rw; lx++) {
        const gx = rx + lx;
        if (gx < 0 || gx >= mapW) continue;
        const gIdx = gRow + gx;
        const propPx = propsRendered.data[lRow + lx] >>> 0;
        const propAlpha = propPx >>> 24;
        const rugPx = rugBuf ? rugBuf.data[lRow + lx] >>> 0 : 0;
        const faceId = wallOcc ? wallOcc.faceAt[gIdx] : 0;
        if (faceId === 0) {
          if (propAlpha !== 0) {
            target.mapFrame.data[gIdx] = propPx;
            const z = propsZ[lRow + lx];
            if (z > POD_EMPTY_Z_LIMIT) target.propZ[gIdx] = z + deltaZ;
          } else if (rugPx >>> 24 !== 0) {
            target.mapFrame.data[gIdx] = rugPx;
          }
          continue;
        }
        const fgPx = propAlpha !== 0 ? propPx : rugPx;
        if (fgPx >>> 24 === 0) continue;
        const fgDepth = propAlpha !== 0 ? propsZ[lRow + lx] + deltaZ : rugDepth;
        if (fgDepth > target.propZ[gIdx]) {
          silBuf.data[sRow + lx] = wallOccludedPixel(fgPx);
          silPixels++;
        }
      }
    }
    if (silPixels > 0) {
      silhouette = { x: rx, y: ry + rh, buffer: silBuf };
    }
  }

  // 6) Push the dirty room rectangle (plus south doorway if touched) to mapCanvas.
  if (target.mapCanvas) {
    const ctx = target.mapCanvas.getContext("2d");
    if (ctx) {
      const dirtyH = hasSouthDoor ? rh + southExt : rh;
      ctx.imageSmoothingEnabled = false;
      const rgba = toRgbaBytes({
        width: rw,
        height: dirtyH,
        data: cropRowData(target.mapFrame, rx, ry, rw, dirtyH),
      });
      const imageData = ctx.createImageData
        ? ctx.createImageData(rw, dirtyH)
        : new ImageData(rw, dirtyH);
      imageData.data.set(rgba);
      ctx.putImageData(imageData, rx, ry);
    }
  }
  return { patched: true, silhouette };
}

export function patchPodDecorRect(
  target: PodPatchTarget,
  regionId: string,
  decor: PodDecorDoc | null
): boolean {
  return patchPodDecorRectWithSilhouette(target, regionId, decor).patched;
}

function cropRowData(
  frame: PixelBuffer,
  rx: number,
  ry: number,
  rw: number,
  rh: number
): Uint32Array {
  const out = new Uint32Array(rw * rh);
  for (let ly = 0; ly < rh; ly++) {
    const srcOff = (ry + ly) * frame.width + rx;
    out.set(frame.data.subarray(srcOff, srcOff + rw), ly * rw);
  }
  return out;
}
