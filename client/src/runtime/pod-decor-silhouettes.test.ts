import { describe, expect, it } from "vitest";
import {
  POD_SILHOUETTE_DEPTH,
  PodDecorSilhouetteLayer,
  type PodDecorSilhouettePatch,
  type SilhouetteSprite,
  type SilhouetteSpriteHost,
} from "./pod-decor-silhouettes";
import { createPixelBuffer, fillRect, packToken } from "../map/stack";

interface FakeSprite extends SilhouetteSprite {
  x: number;
  y: number;
  depth: number;
  visible: boolean;
  destroyed: boolean;
}

function fakeHost(): {
  host: SilhouetteSpriteHost;
  sprites: FakeSprite[];
  created: Array<{ canvas: HTMLCanvasElement; depth: number }>;
} {
  const sprites: FakeSprite[] = [];
  const created: Array<{ canvas: HTMLCanvasElement; depth: number }> = [];
  const host: SilhouetteSpriteHost = {
    createSprite(opts) {
      created.push({ canvas: opts.canvas, depth: opts.depth });
      const sprite: FakeSprite = {
        x: opts.x,
        y: opts.y,
        depth: opts.depth,
        visible: true,
        destroyed: false,
        setPosition(x, y) {
          this.x = x;
          this.y = y;
          return this;
        },
        setVisible(visible) {
          this.visible = visible;
          return this;
        },
        destroy() {
          this.destroyed = true;
        },
      };
      sprites.push(sprite);
      return sprite;
    },
  };
  return { host, sprites, created };
}

function patch(x = 10, y = 20): PodDecorSilhouettePatch {
  const buffer = createPixelBuffer(4, 4, 0);
  fillRect(buffer, 0, 0, 2, 2, packToken("coral"));
  return { x, y, buffer };
}

function fakePresentation() {
  const canvases: HTMLCanvasElement[] = [];
  const presented: Array<{ canvas: HTMLCanvasElement; width: number }> = [];
  return {
    canvases,
    presented,
    presentation: {
      createCanvas: () => {
        const canvas = {} as HTMLCanvasElement;
        canvases.push(canvas);
        return canvas;
      },
      present: (canvas: HTMLCanvasElement, buffer: { width: number }) => {
        presented.push({ canvas, width: buffer.width });
      },
    },
  };
}

describe("PodDecorSilhouetteLayer", () => {
  it("creates one sprite per Region and updates its pixels/position in place", () => {
    const { host, sprites, created } = fakeHost();
    const { canvases, presented, presentation } = fakePresentation();
    const layer = new PodDecorSilhouetteLayer(host, presentation);

    const first = patch();
    layer.update("pod7", first);
    expect(sprites.length).toBe(1);
    expect(created[0]).toEqual({ canvas: canvases[0], depth: POD_SILHOUETTE_DEPTH });
    expect(presented).toEqual([{ canvas: canvases[0], width: 4 }]);
    expect(sprites[0]!.visible).toBe(false);

    const moved = patch(30, 40);
    layer.update("pod7", moved);
    expect(sprites.length).toBe(1);
    expect(sprites[0]).toMatchObject({ x: 30, y: 40, visible: false });
    expect(presented.length).toBe(2);

    layer.update("pod7", null);
    expect(sprites[0]!.destroyed).toBe(true);
  });

  it("shows only the active Region silhouette outside overview and reacts to both switches", () => {
    const { host, sprites } = fakeHost();
    const { presentation } = fakePresentation();
    const layer = new PodDecorSilhouetteLayer(host, presentation);
    layer.update("pod7", patch());
    layer.update("pod10", patch());

    layer.setActiveRegion("pod7");
    expect(sprites.map((s) => s.visible)).toEqual([true, false]);

    layer.setActiveRegion("pod10");
    expect(sprites.map((s) => s.visible)).toEqual([false, true]);

    layer.setOverview(true);
    expect(sprites.map((s) => s.visible)).toEqual([false, false]);
    expect(layer.isOverview()).toBe(true);

    layer.setOverview(false);
    expect(sprites.map((s) => s.visible)).toEqual([false, true]);
    expect(layer.activeRegion()).toBe("pod10");
  });

  it("applies visibility to newly created patches and tears everything down on clear", () => {
    const { host, sprites } = fakeHost();
    const { presentation } = fakePresentation();
    const layer = new PodDecorSilhouetteLayer(host, presentation);
    layer.setActiveRegion("pod7");
    layer.update("pod7", patch());
    expect(sprites[0]!.visible).toBe(true);

    layer.setOverview(true);
    layer.update("pod7", patch(5, 6));
    expect(sprites[0]!.visible).toBe(false);

    layer.clearSprites();
    expect(sprites[0]!.destroyed).toBe(true);
    expect(layer.activeRegion()).toBe("pod7");

    layer.clear();
    expect(layer.activeRegion()).toBeNull();
    expect(layer.isOverview()).toBe(false);

    layer.update("pod7", patch());
    expect(sprites.length).toBe(2);
    expect(sprites[1]!.visible).toBe(false);

    layer.setActiveRegion("pod7");
    expect(sprites[1]!.visible).toBe(true);
  });
});
