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
} from "../podDecor";
import type { PodDecorDoc } from "../wire";

export const POD_EMPTY_Z = -1e9;
const POD_EMPTY_Z_LIMIT = -1e8;

export interface PodPatchTarget {
  doc: MapDoc;
  fixtures: LayoutFixtures;
  images: WorldBakedImages;
  fullScene: StackScene;
  mapFrame: PixelBuffer;
  mapCanvas: HTMLCanvasElement | null;
  propZ: Float32Array;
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
export function patchPodDecorRect(
  target: PodPatchTarget,
  regionId: string,
  decor: PodDecorDoc | null
): boolean {
  const room = target.doc.rooms.find((r) => r.id === regionId && r.kind === "pod");
  if (!room) return false;
  const rx = Math.round(room.x);
  const ry = Math.round(room.y);
  const rw = Math.round(room.w);
  const rh = Math.round(room.h);
  if (rw <= 0 || rh <= 0) return false;
  const localRoom: Room = { ...room, x: 0, y: 0 };
  const base = extractPodBaseProps(room, target.fixtures);
  const localBuf = createPixelBuffer(rw, rh, 0);

  // 1) Floor + optional rug.
  buildFloorBase(localBuf, room, target.fixtures, target.images, decor?.floorTheme);
  if (decor?.rug && target.images.rugMotifs) {
    paintRug(
      localBuf,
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

  // 2) Gather ground/tabletop props to render in the local StackScene.
  const localScene = createStackScene(rw, rh, { shadows: false });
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
    localScene.place(id, vol, lx, ly, { z: 0, yaw, radius: 8 });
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

  // Contact shadows strictly inside the walkable floor.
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

  // 4) Place pre-existing desk tabletop props (unless hidden/promoted) and custom tabletop props.
  const hiddenBase = new Set(decor?.hiddenBaseProps ?? []);
  const deskSup = base.desk ? supportHeights.get(base.desk.id) : undefined;
  if (deskSup) {
    for (const tp of base.tabletop) {
      if (hiddenBase.has(tp.id)) continue;
      const center = baseTabletopCenterLocal(room, base, decor, tp);
      if (!center) continue;
      const vol = resolveTabletopVolume(tp.object, tp.variant, target.fixtures, tp.id, regionId);
      if (!vol) continue;
      localScene.place(tp.id, vol, center.x, center.y, {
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
    localScene.place(`pd_${regionId}_${item.id}`, vol, sup.x + item.dx, sup.y + item.dy, {
      z: tabletopZ(sup.h),
      yaw: sup.yaw,
      radius: 8,
      liftBottomOutline: true,
    });
  }

  // 5) Render local stage and composite into global mapFrame + depth-aligned propZ.
  const rendered = localScene.renderFrame(localBuf);
  const localZ = localScene.stage.zBuf;
  const mapW = target.mapFrame.width;
  const mapH = target.mapFrame.height;
  const deltaZ =
    target.fullScene.cameraDepthOf((ry + rh / 2 - mapH / 2) / STACK_SQUASH, 0) -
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

  // 6) Push only the dirty room rectangle to the live mapCanvas.
  if (target.mapCanvas) {
    const ctx = target.mapCanvas.getContext("2d");
    if (ctx) {
      ctx.imageSmoothingEnabled = false;
      const rgba = toRgbaBytes({
        width: rw,
        height: rh,
        data: cropRowData(target.mapFrame, rx, ry, rw, rh),
      });
      const imageData = ctx.createImageData ? ctx.createImageData(rw, rh) : new ImageData(rw, rh);
      imageData.data.set(rgba);
      ctx.putImageData(imageData, rx, ry);
    }
  }
  return true;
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
