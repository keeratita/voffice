// Per-avatar pose sync, culling and pixel compositing helpers extracted from
// `office-scene.ts`. Kept allocation-free after warm-up by operating on
// caller-owned view/pose/scratch objects.

import type { CharacterCompositor } from "../map/stack/characterCompositor";
import {
  CharacterShadowSampler,
  CharacterViewStore,
} from "../world/characterViews";
import type { ComposedMap } from "../map/stack";
import { wallFaceDepthForMapPixel } from "../map/stack/wallOcclusion";
import {
  CHAR_H,
  CHAR_W,
  EMPTY_Z_LIMIT,
  type CharacterView,
} from "./office-scene-types";
import type { CharacterPoseInput } from "../map/stack/characterCompositor";

export interface AvatarRenderHost {
  compositor(): CharacterCompositor | null;
  composed(): ComposedMap | null;
  propRevision(): number;
  cameraDepth(): (sceneY: number, z: number) => number;
  mapW(): number;
  mapH(): number;
  viewStore: CharacterViewStore;
  shadowSampler: CharacterShadowSampler;
  shadowCore(): number;
  shadowRim(): number;
  propZ(): Float32Array;
  wallRowCache: Map<number, number>;
  overviewMode(): boolean;
  scaleWidth(): number;
  scaleHeight(): number;
  zoom(): number;
  screenScratch: { x: number; y: number };
  worldToScreen(wx: number, wy: number, out?: { x: number; y: number }): { x: number; y: number };
}

export function syncCharacterPose(view: CharacterView): CharacterPoseInput {
    const pose = view.pose;
    if (view.controller) {
      const c = view.controller;
      const from = c.glideFrom;
      pose.x = c.x;
      pose.y = c.y;
      pose.dir = c.dir;
      pose.moving = c.moving;
      pose.walkPhase = c.walkPhase;
      pose.seated = c.seated;
      pose.glideT = c.glideT;
      pose.glideFromX = from?.x;
      pose.glideFromY = from?.y;
      return pose;
    }
    const r = view.remote;
    if (r) {
      pose.x = r.x;
      pose.y = r.y;
      pose.dir = r.dir;
      pose.moving = r.moving;
      pose.walkPhase = r.walkPhase;
      pose.seated = r.moving ? null : r.seat;
      pose.glideT = null;
    }
    return pose;
  }

interface PaintedSignature {
  lookKey: string;
  propRevision: number;
  left: number;
  top: number;
  localFrame: number;
  seated: boolean;
  shadowVisible: boolean;
  shadowCx: number;
  shadowCy: number;
  depth: number;
}

const paintedSignatures = new WeakMap<CharacterView, PaintedSignature>();
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 4;

export function renderCharacterView(host: AvatarRenderHost, view: CharacterView, force = false): void {
    const compositor = host.compositor();
    if (!compositor || !host.composed()) return;
    if (!view.controller && !view.remote) return;
    const pose = syncCharacterPose(view);
    const changed = host.viewStore.shouldRender(
      view.id,
      view.lookKey,
      host.propRevision(),
      pose
    );
    if (!changed && !force) {
      if (updateViewCulling(host, view) && view.dirtyWhileCulled) {
        view.dirtyWhileCulled = false;
        paintCharacterView(host, view);
      }
      return;
    }
    view.spec.update(pose, compositor.pack, host.cameraDepth(), host.mapH());
    if (!updateViewCulling(host, view)) {
      // Keep the memo/spec current but don't pay pixel compositing or texture
      // upload for avatars outside the camera view.
      view.dirtyWhileCulled = true;
      return;
    }
    const spec = view.spec;
    const orderY = spec.seated && pose.seated ? pose.seated.sy : pose.y;
    const depth = 1000 + Math.round(orderY);
    const propRev = host.propRevision();
    const prev = paintedSignatures.get(view);
    if (
      !force &&
      !view.dirtyWhileCulled &&
      prev &&
      prev.lookKey === view.lookKey &&
      prev.propRevision === propRev &&
      prev.left === spec.left &&
      prev.top === spec.top &&
      prev.localFrame === spec.localFrame &&
      prev.seated === spec.seated &&
      prev.shadowVisible === spec.shadow.visible &&
      prev.shadowCx === spec.shadow.cx &&
      prev.shadowCy === spec.shadow.cy
    ) {
      if (prev.depth !== depth) {
        prev.depth = depth;
        view.sprite.setDepth(depth);
      }
      return;
    }
    view.dirtyWhileCulled = false;
    paintCharacterView(host, view);
  }

function updateViewCulling(host: AvatarRenderHost, view: CharacterView): boolean {
    const spec = view.spec;
    const zoom = host.zoom();
    const topLeft = host.worldToScreen(spec.left, spec.top, host.screenScratch);
    const w = CHAR_W * zoom;
    const h = CHAR_H * zoom;
    const margin = 48;
    const visible =
      !host.overviewMode() &&
      topLeft.x + w >= -margin &&
      topLeft.x <= host.scaleWidth() + margin &&
      topLeft.y + h >= -margin &&
      topLeft.y <= host.scaleHeight() + margin;
    if (visible) {
      if (view.culled) {
        view.sprite.setVisible(true);
        view.culled = false;
      }
    } else if (!view.culled) {
      view.sprite.setVisible(false);
      view.culled = true;
    }
    return visible;
  }

function wallDepthFor(
  host: AvatarRenderHost,
  wallOcc: ComposedMap["wallOcclusion"],
  faceId: number,
  mapY: number
): number {
    const key = mapY * 256 + faceId;
    let depth = host.wallRowCache.get(key);
    if (depth === undefined) {
      depth = wallFaceDepthForMapPixel(
        wallOcc.faces[faceId - 1],
        mapY,
        host.mapH(),
        host.cameraDepth()
      );
      host.wallRowCache.set(key, depth);
    }
    return depth;
  }

/** Translucent alpha (~38%) applied to Character pixels behind painted 3/4 walls
 * so avatars remain subtly visible when walking behind south/shared walls. */
export const WALL_OCCLUDED_ALPHA = 96;

/** Return `raw` with its alpha replaced by `WALL_OCCLUDED_ALPHA`. */
export function wallOccludedPixel(raw: number): number {
  return ((raw & 0x00ffffff) | (WALL_OCCLUDED_ALPHA << 24)) >>> 0;
}

function paintCharacterView(host: AvatarRenderHost, view: CharacterView): void {
    const compositor = host.compositor();
    if (!compositor || !host.composed()) return;
    const spec = view.spec;
    const pose = view.pose;
    const cell = compositor.getFrame(view.look, spec.localFrame);
    // Pooled per-avatar scratch buffer (allocated once per avatar/size).
    const out = host.viewStore.acquireScratch(view.id, CHAR_W * CHAR_H);
    out.fill(0);
    const wallOcc = host.composed()!.wallOcclusion;
    // Standing floor shadow: world-locked 50% checker-dithered contact shadow
    // matching the map's furniture shadows, anchored right under the shoe
    // outline (`wallBase` sole contact core + `shadowDark` outer rim), hidden
    // by any prop pixel in the z-buffer or by a camera-facing painted wall in
    // front; seated frames carry no shadow. `depthAt(41)` is the standing foot depth.
    if (spec.shadow.visible) {
      const shadowCore = host.shadowCore();
      const shadowRim = host.shadowRim();
      const shadowDepth = spec.depthAt(41);
      const dots = host.shadowSampler.fill(spec.shadow);
      for (let i = 0; i < dots; i++) {
        const mx = host.shadowSampler.xs[i]!;
        const my = host.shadowSampler.ys[i]!;
        if (mx < 0 || my < 0 || mx >= host.mapW() || my >= host.mapH()) continue;
        const idx = my * host.mapW() + mx;
        if (host.propZ()[idx] > EMPTY_Z_LIMIT) continue;
        const faceId = wallOcc.faceAt[idx];
        if (faceId !== 0 && shadowDepth <= wallDepthFor(host, wallOcc, faceId, my)) continue;
        const cx = mx - spec.left;
        const cy = my - spec.top;
        if (cx < 0 || cy < 0 || cx >= CHAR_W || cy >= CHAR_H) continue;
        out[cy * CHAR_W + cx] = host.shadowSampler.core[i] ? shadowCore : shadowRim;
      }
    }
    // Character pixels: per-pixel depth against the baked prop z-buffer and
    // painted camera-facing wall faces (north tall walls / south cutaways).
    // Pixels behind a painted wall render at translucent ghost alpha instead
    // of disappearing completely; props in front still fully occlude.
    for (let r = 0; r < CHAR_H; r++) {
      const my = spec.top + r;
      if (my < 0 || my >= host.mapH()) continue;
      const d = spec.depthAt(r);
      const rowOff = r * CHAR_W;
      for (let c = 0; c < CHAR_W; c++) {
        const raw = cell.data[rowOff + c];
        if ((raw >>> 24) === 0) continue;
        const mx = spec.left + c;
        if (mx < 0 || mx >= host.mapW()) continue;
        const idx = my * host.mapW() + mx;
        if (d <= host.propZ()[idx]) continue;
        const faceId = wallOcc.faceAt[idx];
        const behindWall = faceId !== 0 && d <= wallDepthFor(host, wallOcc, faceId, my);
        out[rowOff + c] = behindWall ? wallOccludedPixel(raw) : raw;
      }
    }
    // Write packed RGBA into the avatar's native 32×46 CanvasTexture.
    const data = view.imageData.data;
    if (IS_LITTLE_ENDIAN) {
      new Uint32Array(data.buffer, data.byteOffset, out.length).set(out);
    } else {
      for (let i = 0; i < out.length; i++) {
        const px = out[i] >>> 0;
        const p = i * 4;
        data[p] = px & 255;
        data[p + 1] = (px >>> 8) & 255;
        data[p + 2] = (px >>> 16) & 255;
        data[p + 3] = (px >>> 24) & 255;
      }
    }
    view.ctx.putImageData(view.imageData, 0, 0);
    view.sprite.setPosition(spec.left, spec.top);
    const orderY = spec.seated && pose.seated ? pose.seated.sy : pose.y;
    const depth = 1000 + Math.round(orderY);
    view.sprite.setDepth(depth);
    const prev = paintedSignatures.get(view);
    if (prev) {
      prev.lookKey = view.lookKey;
      prev.propRevision = host.propRevision();
      prev.left = spec.left;
      prev.top = spec.top;
      prev.localFrame = spec.localFrame;
      prev.seated = spec.seated;
      prev.shadowVisible = spec.shadow.visible;
      prev.shadowCx = spec.shadow.cx;
      prev.shadowCy = spec.shadow.cy;
      prev.depth = depth;
    } else {
      paintedSignatures.set(view, {
        lookKey: view.lookKey,
        propRevision: host.propRevision(),
        left: spec.left,
        top: spec.top,
        localFrame: spec.localFrame,
        seated: spec.seated,
        shadowVisible: spec.shadow.visible,
        shadowCx: spec.shadow.cx,
        shadowCy: spec.shadow.cy,
        depth,
      });
    }
  }
