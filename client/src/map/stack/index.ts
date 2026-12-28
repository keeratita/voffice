// Stack runtime library — Gather-bright pixel backdrop + ply2d voxel kit.
// Rendering runs on native typed-array buffers; Canvas2D presentation is
// integer-only. Nothing here is wired into the main office scene until.

export {
  STACK_PALETTE,
  CHARACTER_PALETTE,
  tokenRgb,
  characterRgb,
  tokenCss,
  stackTokens,
  characterTokens,
  paletteColorKeys,
  packColor,
  packToken,
} from "./palette";
export type { Rgb, StackToken, CharacterToken } from "./palette";

export {
  assertIntegerScale,
  unpackColor,
  createPixelBuffer,
  clonePixelBuffer,
  pixelBufferFromRgba,
  toRgbaBytes,
  fillRect,
  drawRectOutline,
  setPixel,
  getPixel,
  blitRegion,
  blitImage,
  fillTiled,
  intersectRects,
  recolorPixels,
  cropPixelBuffer,
  scalePixelBuffer,
  auditPixelBuffer,
} from "./raster";
export type { PackedColor, PixelBuffer, Rect, BlitOptions, TileOptions, PixelAudit } from "./raster";

export { model, box, STACK_SQUASH, STACK_LIFT, TURNTABLE_STEPS, STACK_LIGHT, STACK_OUTLINE_OPTS } from "./volumes";
export type { VolumeBuilder } from "./volumes";

export { cacheFor, turntableSizeFor } from "./cache";

export {
  createStackScene,
  composeStackFrame,
  createBackdropBuffer,
  presentPixelBuffer,
  stagePixelBuffer,
} from "./scene";
export type { StackScene, StackSceneOptions, StackPlaceOptions } from "./scene";

export type {
  BuiltVolume,
  RawVolume,
  Light,
  OutlineOpts,
  Stage,
  SpanSprite,
  TurntableCache,
  SceneCamera,
  SceneEntity,
  SceneEntityInit,
  PlyScene,
  Ply2dApi,
} from "./vendor/ply2d";

export {
  NORTH_FACE_HEIGHTS,
  DEFAULT_NORTH_FACE_HEIGHT,
  SOUTH_CUTAWAY_HEIGHT,
  SIDE_WALL_WIDTH,
  OUTER_TOP_FACE_HEIGHT,
  RUG_THEME_RAMPS,
  northFaceHeight,
  paintWoodFloor,
  paintTerrazzoFloor,
  paintCarpetFloor,
  paintPaverFloor,
  paintRug,
  paintFloorFixture,
  paintTallFaceStrip,
  paintCutawayWallRun,
  paintSideWallBand,
  paintRoomWalls,
  structuralWallRects,
  paintStructuralSlabs,
  paintOuterFrameWalls,
  paintWallFixture,
  paintDecal,
  paintGroundContactShadow,
  findRoomForProp,
  paintStackBackdrop,
  createBackdropBufferFor,
  wallOccluderFaces,
} from "./backdrop";
export type { PaintStackBackdropOptions } from "./backdrop";
export {
  createWallOcclusionMap,
  wallFaceDepthForMapPixel,
  wallFaceDepthAtPixel,
  wallOccludesAtPixel,
} from "./wallOcclusion";
export type { WallOccluderFace, WallOccluderKind, WallOcclusionMap } from "./wallOcclusion";

export {
  WORLD_IMAGE_URLS,
  ALL_WORLD_IMAGE_KEYS,
  WORLD_ARTIFACT_IDS,
  CARPET_THEMES,
  CARPET_TILES,
  RUG_MOTIF_CELLS,
  RUG_BORDER_PX,
  WALL_PANEL_BANDS,
  WALL_PANEL_STRIP,
  DECAL_CELLS,
  MATERIAL_PATTERNS,
  WALL_FIXTURE_IMAGES,
  WALL_LIFE_CELLS,
  WALL_LIFE_ATLAS,
  BOARD_VARIANT_CELLS,
  BOARD_VARIANTS_ATLAS,
  WALL_ART_CELLS,
  resolveWallArt,
  requireWorldImage,
  loadWorldBakedImages,
  carpetCell,
  resolveCarpetTheme,
} from "./worldAssets";
export type {
  WorldImageKey,
  WorldBakedImages,
  CarpetTheme,
  RugPattern,
  DecalId,
  MaterialPatternDef,
  WallFixtureObject,
  WallArtCell,
  ResolvedWallArt,
} from "./worldAssets";

export {
  KIT,
  ALL_KIT_MODELS,
  GROUND_KIT_MODELS,
  TABLETOP_KIT_MODELS,
  SUPPORT_MODEL_IDS,
  TABLETOP_LIFT,
  ACCENT_KEYS,
  ACCENT_RAMPS,
  accentArmchairVolume,
  accentChairVolume,
  accentGardenBenchVolume,
  accentSofaVolume,
  tabletopZ,
  lowestOccupiedLayer,
  highestOccupiedLayer,
  kitByObject,
} from "./kit";
export type { KitModel, KitSurface, Footprint, KitId, AccentKey } from "./kit";

export {
  PLANT_SPECIES,
  POT_GLAZES,
  BOOKSHELF_STYLES,
  CABINET_STYLES,
  LAMP_STYLES,
  MUG_FINISHES,
  PAPER_STYLES,
  VASE_FLORALS,
  COFFEE_MACHINE_STYLES,
  PASTRY_CASE_STYLES,
  BIN_FINISHES,
  PLANT_VARIANTS,
  VARIANT_FAMILY_OBJECTS,
  variantFamilyForObject,
  variantPoolForObject,
  normalizeDecorVariant,
  decorVariantAssignments,
  resolveDecorVariant,
  decorVariantVolumesForObject,
} from "./decorCatalog";
export type { PlantSpecies, PotGlaze, VariantFamilySpec, DecorVariantResolution } from "./decorCatalog";

export {
  composeStackMap,
  composeRegionFrame,
  composedCacheStats,
  accentFingerprint,
  accentForTheme,
  accentForKey,
  accentForProp,
  connectingDoorCue,
  paintWayfindingAndDoorCue,
  WAYFINDING_DECALS,
} from "./compose";
export type {
  ComposedMap,
  ComposedProp,
  ComposedMapOptions,
  ComposedCacheStats,
  WayfindingDecal,
  DoorCueGeometry,
} from "./compose";

export {
  buildSeatRegistry,
  validateSeatFixtures,
  facingYaw,
  yawFacing,
} from "./seats";
export type { SeatRegistry } from "./seats";

export {
  createCharacterAtlas,
  CharacterCompositor,
  MutableCharacterRenderSpec,
  recolorMapFor,
  groundDepthFor,
  characterRenderSpec,
  characterShadowPixels,
  characterShadowDots,
  writeCharacterIntoStage,
  pickCharacterDepth,
  drawCharacterCell,
  CHARACTER_DEPTH_BIAS,
  CHARACTER_SEAT_DEPTH_BIAS,
  CHARACTER_BACK_SEAT_DEPTH_BIAS,
  CHARACTER_SEAT_CONTACT_Z,
  seatDepthBiasFor,
} from "./characterCompositor";
export type {
  CharacterAtlas,
  CharacterDir,
  CharacterDrawDir,
  CharacterCacheStats,
  CharacterPoseInput,
  CharacterRenderSpec,
  CharacterShadowPose,
  CharacterShadowDot,
  CameraDepthFn,
} from "./characterCompositor";

export {
  RunDustSystem,
  puffStage,
  puffSpans,
  RUN_DUST_STEP_PX,
  RUN_DUST_INTERVAL_MS,
  RUN_DUST_MAX_PUFFS,
  RUN_DUST_MIN_LIFE_MS,
  RUN_DUST_EXTRA_LIFE_MS,
  RUN_DUST_TOKENS,
  RUN_DUST_MAIN_FRAMES,
  RUN_DUST_ALT_FRAMES,
} from "./runDust";
export type { RunDustPuff, RunDustSpan, RunDustEmitOptions } from "./runDust";

export {
  CharacterController,
  chooseCharacterDirection,
  wireFacingForCharacter,
  characterDirectionForSeat,
  characterSitFrameForSeat,
  CHARACTER_COLLIDER,
  CHARACTER_WALK_SPEED,
  CHARACTER_RUN_SPEED,
  CHARACTER_WALK_FPS,
  CHARACTER_RUN_FPS,
  CHARACTER_AUTO_SIT_IDLE_MS,
  CHARACTER_NO_SIT_AFTER_STAND_MS,
  CHARACTER_WAYPOINT_EPS,
} from "./characterController";
export type {
  CharacterControllerContext,
  CharacterControllerOptions,
  CharacterInput,
  CharacterStepResult,
  CharacterTarget,
} from "./characterController";

export {
  FOUNTAIN_ENVELOPE,
  FOUNTAIN_FOOTPRINT,
  FOUNTAIN_WATER_FRAME,
  FOUNTAIN_WATER_FRAME_COUNT,
  FOUNTAIN_WATER_FRAME_MS,
  FOUNTAIN_WATER_TOKENS,
  fountainVolume,
  fountainWaterFrame,
  fountainFrameForTime,
  buildFountainWaterFrames,
} from "./fountain";

export {
  CAT_ANIM_FRAME,
  CAT_ANIM_TOKENS,
  CAT_IDLE_FRAME_COUNT,
  CAT_IDLE_FRAME_MS,
  CAT_REDUCED_YAWN_FRAME,
  CAT_REDUCED_YAWN_MS,
  CAT_YAWN_FRAME_COUNT,
  CAT_YAWN_FRAME_MS,
  buildCatFrames,
  catIdleFrame,
  catStateForTime,
  catYawnFrame,
} from "./sleepingCat";
export type { CatFrameSet, CatTimeState } from "./sleepingCat";

export {
  CORGI_ANIM_FRAME,
  CORGI_ANIM_TOKENS,
  CORGI_IDLE_FRAME_COUNT,
  CORGI_IDLE_FRAME_MS,
  CORGI_REDUCED_SHAKE_FRAME,
  CORGI_REDUCED_SHAKE_MS,
  CORGI_SHAKE_FRAME_COUNT,
  CORGI_SHAKE_FRAME_MS,
  SPAWN_CORGI_PLACEMENT,
  buildCorgiFrames,
  corgiIdleFrame,
  corgiShakeFrame,
  corgiStateForTime,
} from "./spawnCorgi";
export type { CorgiFrameSet, CorgiTimeState } from "./spawnCorgi";

export {
  BENCH_HUSKY_PLACEMENT,
  HUSKY_ANIM_FRAME,
  HUSKY_ANIM_TOKENS,
  HUSKY_IDLE_FRAME_COUNT,
  HUSKY_IDLE_FRAME_MS,
  HUSKY_REDUCED_HOWL_FRAME,
  HUSKY_REDUCED_HOWL_MS,
  HUSKY_HOWL_FRAME_COUNT,
  HUSKY_HOWL_FRAME_MS,
  buildHuskyFrames,
  huskyIdleFrame,
  huskyStateForTime,
  huskyHowlFrame,
} from "./siberianHusky";
export type { HuskyFrameSet, HuskyTimeState } from "./siberianHusky";

export {
  BARISTA_EXTRA_TOKENS,
  BARISTA_FRAME,
  BARISTA_GREET_FRAME_COUNT,
  BARISTA_GREET_FRAME_MS,
  BARISTA_IDLE_FRAME_COUNT,
  BARISTA_IDLE_FRAME_MS,
  BARISTA_REDUCED_GREET_FRAME,
  BARISTA_REDUCED_GREET_MS,
  ESPRESSO_BARISTAS,
  baristaSpecsFromFixtures,
  baristaStateForTime,
  buildBaristaFrames,
  composeBaristaFrame,
} from "./baristas";
export type {
  BaristaFrameSet,
  BaristaMode,
  BaristaTimeState,
  EspressoBaristaSpec,
} from "./baristas";

export {
  DOOR_HOLD_MS,
  DOOR_SENSE_PAD,
  DOOR_SLIDE_MS,
  DOOR_SLIDE_STEP_MS,
  DOOR_SLIDE_STEPS,
  SLIDING_DOOR_TOKENS,
  buildSlidingDoorFrames,
  doorAnchors,
  doorContainsPoint,
  doorOccupied,
  initialDoorState,
  nextSlidingDoorState,
  slidingDoorFrame,
} from "./slidingDoor";
export type {
  DoorPhase,
  DoorPoint,
  SlidingDoorAnchor,
  SlidingDoorState,
} from "./slidingDoor";

export {
  StackStyle,
  configureStackStyleContext,
  getStackStyleContext,
  resetStackStyleContextForTest,
  defaultStackStyle,
} from "./style";
export { pixelBufferToCanvas } from "./scene";
export type { StackStyleOptions, StackMapContext } from "./style";

export {
  floorFixtureImagesReady,
  paintPendingFloorPlaceholder,
} from "./backdrop";

export type {
  LayoutFixtures,
  FloorZoneFixture,
  PropFixture,
  DoorFixture,
  SharedWallFixture,
  SeatFixture,
  SolidFixture,
  StartFixture,
  FrameFixture,
  DoorSide as FixtureDoorSide,
  Facing,
  SurfaceKind,
} from "./layoutFixtures";
