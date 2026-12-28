// The map library — the single entry point for map data, geometry, and
// rendering.
//
//   import { MapRepository, paintMap, regionOf } from "./map";
//   const repo = new MapRepository(MAP_REF);
//   const doc = await repo.load;
//   const canvas = paintMap(doc);

export type { MapDoc, Region, Room, Wall, Bar, Size } from "./types";
export {
  CS,
  R,
  MIN_LANE,
  SPOT,
  roomWalls,
  deriveWalls,
  deriveCollision,
  innerBounds,
  blocked,
  regionOf,
  regionName,
  regionDisplayName,
  activeRegions,
  docRegions,
  navGrid,
  b64encode,
  assertMatchesGolden,
} from "./geometry";
export type { Golden, DoorSide, RegionBounds } from "./geometry";
export { MapRepository } from "./repository";
export {
  RoomDecoratorFactory,
  PlainRoomDecorator,
  FlatRoomDecorator,
  flatRoomFactory,
} from "./decorators";
export type { DecoratorContext, MapDecorator } from "./decorators";
export { MapPainter, mapPainter, paintMap, W, H } from "./painter";
export type { MapStyle, MapLayer } from "./painter";
export { hardEdgeAudit, hardEdgeAuditMap } from "./audit";
export type { HardEdgeReport } from "./audit";
export { FlatStyle, overviewPainter, paintOverview } from "./overview";
