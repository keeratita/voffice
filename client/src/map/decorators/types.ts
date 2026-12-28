// The decorator contract (Bridge pattern) + the room-decorator factory
// (Factory pattern).
//
// Bridge: a MapDecorator is the *implementation* of one visual element;
// the painter is the *abstraction* that walks the map and calls decorators.
//
// Factory: RoomDecoratorFactory maps a room kind ("pod", "meeting",
// "large", …) to the decorator that draws it.

import type { Room } from "../types";

/** Everything a decorator needs to draw one room. */
export interface DecoratorContext {
  g: CanvasRenderingContext2D;
  room: Room;
  /** The map's wall thickness (room walls are drawn around the interior). */
  wt: number;
}

/** One visual element of the map. `id` names the decorator (debugging,
 * registry keys); `draw` renders it for the given room. */
export interface MapDecorator {
  readonly id: string;
  draw(ctx: DecoratorContext): void;
}

/** Minimal neutral fallback room decorator when an unknown kind has no handler. */
export class PlainRoomDecorator implements MapDecorator {
  readonly id = "plain";
  draw(ctx: DecoratorContext): void {
    const { g, room: rt, wt: t } = ctx;
    const cx = rt.x + rt.w / 2;
    const y2 = rt.y + rt.h;
    g.fillStyle = "#efe3cc";
    g.fillRect(rt.x, rt.y, rt.w, rt.h);
    g.fillStyle = "#2a2118";
    g.fillRect(rt.x - t, rt.y - t, rt.w + 2 * t, t);
    g.fillRect(rt.x - t, y2, rt.w + 2 * t, t);
    g.fillRect(rt.x - t, rt.y - t, t, rt.h + 2 * t);
    g.fillRect(rt.x + rt.w, rt.y - t, t, rt.h + 2 * t);
    g.fillStyle = "#efe3cc";
    if (rt.door === "south") {
      g.fillRect(cx - rt.doorW / 2, y2, rt.doorW, t);
    } else {
      g.fillRect(cx - rt.doorW / 2, rt.y - t, rt.doorW, t);
    }
  }
}

/** Maps room kinds to decorators. Register a kind to give it a look;
 * unregistered kinds get the plain fallback. */
export class RoomDecoratorFactory {
  private registry = new Map<string, () => MapDecorator>();
  private fallback: () => MapDecorator = () => new PlainRoomDecorator();

  /** Register the decorator factory for a room kind. */
  register(kind: string, make: () => MapDecorator): this {
    this.registry.set(kind, make);
    return this;
  }

  /** The decorator for a room kind (plain room when unregistered). */
  create(kind: string): MapDecorator {
    const make = this.registry.get(kind);
    return make ? make() : this.fallback();
  }

  /** The registered kinds (for debugging and tests). */
  kinds(): string[] {
    return [...this.registry.keys()];
  }
}
