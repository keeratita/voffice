// Decorator barrel — overview card decorator and factory wiring.

import { RoomDecoratorFactory } from "./types";
import { FlatRoomDecorator } from "./flat";

export { RoomDecoratorFactory, PlainRoomDecorator } from "./types";
export type { DecoratorContext, MapDecorator } from "./types";
export { FlatRoomDecorator } from "./flat";

/** The flat overview's room decorators (every kind gets the same card). */
export function flatRoomFactory(): RoomDecoratorFactory {
  return new RoomDecoratorFactory().register("*", () => new FlatRoomDecorator());
}
