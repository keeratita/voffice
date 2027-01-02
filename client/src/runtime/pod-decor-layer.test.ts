import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { MapDoc } from "../map/types";
import type { LayoutFixtures } from "../map/stack/layoutFixtures";
import { composeStackMap } from "../map/stack/compose";
import { createPixelBuffer, fillRect } from "../map/stack/raster";
import { packToken } from "../map/stack/palette";
import { patchPodDecorRectWithSilhouette, POD_EMPTY_Z } from "./pod-decor-layer";
import { WALL_OCCLUDED_ALPHA } from "./office-avatar-paint";
import { emptyPodDecorDoc } from "../podDecor";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const MAP_DOC = JSON.parse(fs.readFileSync(path.join(ROOT, "maps/office.json"), "utf8")) as MapDoc;
const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "maps/layout-fixtures.json"), "utf8")
) as LayoutFixtures;

function stubImages() {
  const mk = (w: number, h: number, token: Parameters<typeof packToken>[0]) => {
    const buf = createPixelBuffer(w, h, 0);
    fillRect(buf, 0, 0, w, h, packToken(token));
    return buf;
  };
  return {
    wood: mk(64, 64, "wood"),
    terrazzo: mk(64, 64, "paper"),
    carpets: mk(192, 128, "mint"),
    rugMotifs: mk(192, 64, "sand"),
    wallPanel: mk(64, 32, "wallFace"),
    window: mk(36, 22, "blue"),
    whiteboard: mk(90, 28, "paper"),
    screen: mk(180, 44, "inkDark"),
    menuBoard: mk(60, 30, "inkDark"),
    wallLife: mk(280, 64, "coral"),
    boardVariants: mk(280, 64, "paper"),
    signage: mk(96, 64, "amber"),
  };
}

describe("patchPodDecorRect", () => {
  it("patches only the edited pod Room rect and writes depth-aligned propZ", () => {
    const images = stubImages();
    const composed = composeStackMap(MAP_DOC, FIXTURES, images, { background: "paperShade" });
    const frame = composed.render();
    const beforeOutside = new Uint32Array(frame.data);
    const propZ = new Float32Array(composed.scene.stage.zBuf);
    const room = MAP_DOC.rooms.find((r) => r.id === "pod1")!;

    const res = patchPodDecorRectWithSilhouette(
      {
        doc: MAP_DOC,
        fixtures: FIXTURES,
        images,
        fullScene: composed.scene,
        mapFrame: frame,
        mapCanvas: null,
        propZ,
        wallOcclusion: composed.wallOcclusion,
      },
      "pod1",
      {
        ...emptyPodDecorDoc(),
        floorTheme: "coral",
        hideBasePlant: true,
        ground: [{ id: "lamp1", object: "floor_lamp", variant: "linen", x: 28, y: 148 }],
      }
    );
    expect(res.patched).toBe(true);

    // Every pixel outside pod1's Room rect must stay byte-identical.
    for (let y = 0; y < frame.height; y++) {
      const inY = y >= room.y && y < room.y + room.h;
      for (let x = 0; x < frame.width; x++) {
        if (inY && x >= room.x && x < room.x + room.w) continue;
        if (frame.data[y * frame.width + x] !== beforeOutside[y * frame.width + x]) {
          throw new Error(`bleed outside pod1 room rect at (${x}, ${y})`);
        }
      }
    }

    // Placed lamp pixels inside pod1 must carry finite global camera depth (not empty sentinel).
    const gx = room.x + 28;
    const gy = room.y + 148;
    expect(propZ[gy * frame.width + gx]).toBeGreaterThan(POD_EMPTY_Z + 1e8);

    // Pre-existing pod1 desk monitor remains rendered when pod is decorated.
    const monitor = FIXTURES.props.find((p) => p.id === "pod1_desk_monitor")!;
    expect(
      propZ[Math.round(monitor.y) * frame.width + Math.round(monitor.x)]
    ).toBeGreaterThan(POD_EMPTY_Z + 1e8);
  });

  it("keeps each pod's seeded map-default chair accent when baseChairAccent is null", () => {
    const images = stubImages();
    const composed = composeStackMap(MAP_DOC, FIXTURES, images, { background: "paperShade" });
    const before = composed.render();
    const frame = composed.render();
    const propZ = new Float32Array(composed.scene.stage.zBuf);
    const chair = FIXTURES.props.find((p) => p.id === "pod6_chair")!;

    patchPodDecorRectWithSilhouette(
      {
        doc: MAP_DOC,
        fixtures: FIXTURES,
        images,
        fullScene: composed.scene,
        mapFrame: frame,
        mapCanvas: null,
        propZ,
        wallOcclusion: composed.wallOcclusion,
      },
      "pod6",
      { ...emptyPodDecorDoc(), baseChairAccent: null }
    );

    const cx = Math.round(chair.x);
    const cy = Math.round(chair.y - 6);
    expect(frame.data[cy * frame.width + cx]).toBe(before.data[cy * frame.width + cx]);
  });

  it("renders a moved base desk and shifts its default tabletop props with it", () => {
    const images = stubImages();
    const composed = composeStackMap(MAP_DOC, FIXTURES, images, { background: "paperShade" });
    const frame = composed.render();
    const propZ = new Float32Array(composed.scene.stage.zBuf);
    const room = MAP_DOC.rooms.find((r) => r.id === "pod6")!;
    const desk = FIXTURES.props.find((p) => p.id === "pod6_desk")!;
    const monitor = FIXTURES.props.find((p) => p.id === "pod6_desk_monitor")!;
    const targetY = 140;
    const deskDy = targetY - (desk.y - room.y);

    patchPodDecorRectWithSilhouette(
      {
        doc: MAP_DOC,
        fixtures: FIXTURES,
        images,
        fullScene: composed.scene,
        mapFrame: frame,
        mapCanvas: null,
        propZ,
        wallOcclusion: composed.wallOcclusion,
      },
      "pod6",
      { ...emptyPodDecorDoc(), baseDeskPos: { x: desk.x - room.x, y: targetY } }
    );

    const movedMonitorX = Math.round(monitor.x);
    const movedMonitorY = Math.round(monitor.y + deskDy - 12);
    expect(propZ[movedMonitorY * frame.width + movedMonitorX]).toBeGreaterThan(POD_EMPTY_Z + 1e8);
    expect(
      propZ[Math.round(room.y + targetY - 20) * frame.width + Math.round(desk.x)]
    ).toBeGreaterThan(POD_EMPTY_Z + 1e8);
  });

  it("emits viewer-local translucent silhouettes behind outward and shared south walls without altering the painted wall", () => {
    const images = stubImages();
    for (const podId of ["pod10", "pod7"] as const) {
      const composed = composeStackMap(MAP_DOC, FIXTURES, images, { background: "paperShade" });
      const frame = composed.render();
      const beforeWall = new Uint32Array(frame.data);
      const beforeZ = new Float32Array(composed.scene.stage.zBuf);
      const propZ = new Float32Array(beforeZ);
      const room = MAP_DOC.rooms.find((r) => r.id === podId)!;

      const res = patchPodDecorRectWithSilhouette(
        {
          doc: MAP_DOC,
          fixtures: FIXTURES,
          images,
          fullScene: composed.scene,
          mapFrame: frame,
          mapCanvas: null,
          propZ,
          wallOcclusion: composed.wallOcclusion,
        },
        podId,
        {
          ...emptyPodDecorDoc(),
          ground: [{ id: "splant", object: "plant_small", x: 32, y: 175 }],
        }
      );

      expect(res.patched).toBe(true);
      expect(res.silhouette).not.toBeNull();
      const sil = res.silhouette!;
      expect(sil.x).toBe(Math.round(room.x));
      expect(sil.y).toBe(Math.round(room.y + room.h));

      let silCount = 0;
      for (let sy = 0; sy < sil.buffer.height; sy++) {
        const gy = sil.y + sy;
        for (let sx = 0; sx < sil.buffer.width; sx++) {
          const gx = sil.x + sx;
          const idx = gy * frame.width + gx;
          // Painted wall in mapFrame/propZ stays solid and unchanged from outside.
          if (composed.wallOcclusion.faceAt[idx] !== 0) {
            expect(frame.data[idx]).toBe(beforeWall[idx]);
            expect(propZ[idx]).toBe(beforeZ[idx]);
          }
          const px = sil.buffer.data[sy * sil.buffer.width + sx] >>> 0;
          const alpha = px >>> 24;
          if (alpha !== 0) {
            expect(alpha).toBe(WALL_OCCLUDED_ALPHA);
            silCount++;
          }
        }
      }
      expect(silCount).toBeGreaterThan(20);

      const cleared = patchPodDecorRectWithSilhouette(
        {
          doc: MAP_DOC,
          fixtures: FIXTURES,
          images,
          fullScene: composed.scene,
          mapFrame: frame,
          mapCanvas: null,
          propZ,
          wallOcclusion: composed.wallOcclusion,
        },
        podId,
        null
      );
      expect(cleared.patched).toBe(true);
      expect(cleared.silhouette).toBeNull();
    }
  });
});
