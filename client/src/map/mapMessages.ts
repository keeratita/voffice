// Centralized diagnostic, error, fallback, and label copy for the map, art,
// Character catalog, and layout compiler modules. Pure, zero-import TypeScript
// so it runs identically in browsers, workers, and Node/Bun pipeline scripts.

export const MAP_ASSET_ERRORS = {
  // Delivery manifest validation
  manifestUnsupportedSchema: (schema: unknown): string => `unsupported schema ${String(schema)}`,
  manifestArtifactsNotArray: "artifacts must be an array",
  manifestArtifactMissingId: "artifact missing id",
  manifestDuplicateArtifactId: (id: string): string => `duplicate artifact id ${id}`,
  manifestInvalidDeliveryClass: (id: string, cls: unknown): string =>
    `artifact ${id}: invalid deliveryClass ${String(cls)}`,
  manifestDepsNotArray: (id: string): string => `artifact ${id}: dependencies must be an array`,
  manifestMissingField: (id: string, key: string): string => `artifact ${id}: missing ${key}`,
  manifestUnsafePath: (id: string, key: string, rel: string): string =>
    `artifact ${id}: unsafe ${key} path ${rel}`,
  manifestInvalidDimensions: (id: string): string =>
    `artifact ${id}: width/height must be positive integers`,
  manifestInvalidSupersample: (id: string): string =>
    `artifact ${id}: supersample must be a positive integer`,
  manifestInvalidBytes: (id: string): string => `artifact ${id}: invalid bytes`,
  manifestInvalidSha256: (id: string): string => `artifact ${id}: invalid sha256`,
  manifestInvalidMetaSha256: (id: string): string => `artifact ${id}: invalid metaSha256`,
  manifestUnknownDep: (id: string, dep: string): string =>
    `artifact ${id}: unknown dependency ${dep}`,
  manifestSelfDep: (id: string): string => `artifact ${id}: self dependency`,
  manifestByClassMissing: (cls: string): string => `byClass.${cls} missing`,
  manifestByClassMismatch: (cls: string): string => `byClass.${cls} does not match artifacts`,
  // Image & fetch loading
  imageUnavailable: "Image unavailable",
  hudChromeFailed: (url: string): string => `HUD chrome asset failed: ${url}`,
  stageTimeout: (stage: string, ms: number): string =>
    `${stage} did not load within ${Math.round(ms)} ms`,
  lazyStageTimeout: (stage: string, ms: number): string =>
    `${stage} assets did not load within ${Math.round(ms)} ms`,
  loadFailed: (label: string, status: number, url: string): string =>
    `${label} load failed: ${status} ${url}`,
  mapLoadFailed: "map load failed",
  mapDocShapeInvalid: "map document shape invalid",
  mapDocViolatesRules: (problems: readonly string[]): string =>
    `map document violates layout rules: ${problems.join("; ")}`,
  layoutFixturesLabel: "layout fixtures",
  layoutFixturesShapeInvalid: "layout fixtures shape invalid",
  criticalBundleIncomplete: "critical asset bundle incomplete",
  fixturesMapSizeMismatch: (fw: number, fh: number, mw: number, mh: number): string =>
    `layout fixtures ${fw}x${fh} disagree with map ${mw}x${mh}`,
  bootWorldImageMissing: (key: string): string => `boot-critical world image missing: ${key}`,
  mapUpdateLabel: "map update",
  mapFixturesUpdateLabel: "map fixtures update",
  mapUpdateInvalid: (problems: readonly string[]): string =>
    `map update invalid: ${problems.join("; ")}`,
  mapUpdateShapeInvalid: "map update document shape invalid",
  mapUpdateSizeMismatch: "map update doc/fixtures size mismatch",
  // Character atlas & baked world decoding
  characterAtlasDomUnavailable: "browser Image/document unavailable for Character atlas loading",
  characterAtlasCanvasUnavailable: "2D canvas unavailable for Character atlas decode",
  characterAtlasLoadFailed: (url: string): string => `Character atlas image failed to load: ${url}`,
  missingBakedWorldImage: (key: string, artifactId: string): string =>
    `missing baked world image "${key}" (${artifactId}); load it before painting`,
  worldImageDomUnavailable: "browser Image/document unavailable for baked world loading",
  worldImageCanvasUnavailable: "2D canvas unavailable for baked world decode",
  worldImageLoadFailed: (url: string): string => `baked world image failed to load: ${url}`,
  unknownBakedCarpetTheme: (theme: string): string => `unknown baked carpet theme "${theme}"`,
} as const;

export const MAP_BOOT_FALLBACK = {
  timedOut: "A required asset took too long to arrive.",
  failed: "A required asset failed to load.",
  couldNotStart: "The office could not start.",
} as const;

export const MAP_LOGS = {
  progressObserverFailed: (stage: string): string =>
    `critical load progress observer failed after ${stage}`,
} as const;

export const MAP_CHARACTER_ERRORS = {
  unknownPreset: (preset: unknown): string => `unknown Character preset ${String(preset)}`,
  unknownTargetGender: (targetGender: unknown): string =>
    `unknown target gender ${JSON.stringify(targetGender)}`,
  unknownGender: (gender: string): string => `unknown gender ${gender}`,
  hairNotOffered: (hairStyle: number, genderId: string): string =>
    `hairStyle ${hairStyle} is not offered for gender ${genderId}`,
  unknownEyeStyle: (style: number): string => `unknown eye style ${style}`,
  unknownTopStyle: (style: number): string => `unknown top style ${style}`,
  topGenderRestricted: (name: string, genders: string): string =>
    `top style ${name} is gender-restricted to ${genders}`,
  unknownBottomStyle: (style: number): string => `unknown bottom style ${style}`,
  unknownShoeStyle: (style: number): string => `unknown shoe style ${style}`,
  unknownGlassesStyle: (style: number): string => `unknown glasses style ${style}`,
  unknownHatStyle: (style: number): string => `unknown hat style ${style}`,
  unknownPaletteGroup: (groupName: string): string => `unknown palette group ${groupName}`,
  unknownPalette: (groupName: string, paletteId: string): string =>
    `unknown ${groupName} palette ${paletteId}`,
  fieldNotEncodable: (field: string, value: unknown): string =>
    `Character look field ${field} cannot be encoded (${String(value)})`,
  packedValueOverflow: "Character look packed value exceeds supported width",
  missingHeadLayer: (hair: number, eyes: number): string =>
    `No head layer set for hair=${hair} eyes=${eyes}`,
  missingTopLayer: (style: number): string => `Missing top layer set style=${style}`,
  missingBottomLayer: (style: number): string => `Missing bottom layer set style=${style}`,
  missingShoeLayer: (style: number): string => `Missing shoe layer set style=${style}`,
  missingAccessoryLayer: (kind: string, style: number): string =>
    `Missing ${kind} layer set style=${style}`,
  sheetSizeMismatch: (sw: number, sh: number, mw: number, mh: number): string =>
    `Character sheet ${sw}x${sh} disagrees with baked metadata ${mw}x${mh}`,
  cellSizeMismatch: (fw: number, fh: number, ew: number, eh: number): string =>
    `Character cell size ${fw}x${fh} must be ${ew}x${eh}`,
  tooFewFrames: (count: number): string => `Character atlas has too few frames: ${count}`,
  frameIndexOutOfRange: (index: number): string => `Character frame index out of range: ${index}`,
  packedFrameIndexOutOfRange: (index: unknown): string =>
    `Character packed frame index out of range: ${String(index)}`,
  unknownGroupPalette: (groupName: string, paletteId: unknown): string =>
    `Unknown palette for ${groupName}: ${String(paletteId)}`,
  paletteRampMismatch: (groupName: string, id: string, rampLen: number, keyLen: number): string =>
    `Palette ${groupName}/${id} has ${rampLen} ramp entries for ${keyLen} keys`,
  paletteKeyMissing: (groupName: string, key: string): string =>
    `Palette group ${groupName} key ${key} missing from base palette`,
  paletteRampMissing: (groupName: string, id: string, index: number): string =>
    `Palette ${groupName}/${id} missing ramp entry ${index}`,
  localFrameOutOfRange: (max: number, got: number): string =>
    `Character local frame must be 0..${max}, got ${got}`,
  basePaletteMissingInk: "Character basePalette is missing ink",
  previewCanvasUnavailable: "Character preview scratch canvas unavailable",
} as const;

export const MAP_COMPILER_ERRORS = {
  // Layout compiler diagnostics
  duplicateRoomId: (id: string): string => `duplicate room id ${id}`,
  roomBadDoorSide: (id: string, side: unknown): string => `room ${id}: bad door side ${side}`,
  roomDoorWidthMin: (id: string): string => `room ${id}: door width must be >= 48px`,
  roomDoorOffsetFinite: (id: string): string => `room ${id}: door offset must be finite`,
  roomConnectingDoorMin: (id: string): string => `room ${id}: connecting door must be >= 64px`,
  largeRoomTotal: (got: number, expected: number): string =>
    `large room total ${got} !== ${expected}`,
  meetingRoomTotal: (got: number, expected: number): string =>
    `small meeting room total ${got} !== ${expected}`,
  podRoomTotal: (got: number, expected: number): string =>
    `office pod total ${got} !== ${expected}`,
  coffeeRoomTotal: (got: number, expected: number): string =>
    `coffee shop total ${got} !== ${expected}`,
  boothRoomTotal: (got: number, expected: number): string => `booth total ${got} !== ${expected}`,
  roomUnknownKind: (id: string, kind: string): string => `room ${id}: unknown kind ${kind}`,
  roomCapMin: (id: string): string => `room ${id}: cap must be >= 0`,
  roomCapMismatch: (id: string, got: number, expected: number): string =>
    `room ${id}: cap ${got} != ${expected}`,
  roomDoorWMismatch: (id: string, got: number, expected: number): string =>
    `room ${id}: doorW ${got} != ${expected}`,
  roomEscapesBounds: (id: string): string => `room ${id} escapes inner bounds`,
  coffeeRoomCount: (got: number): string => `expected exactly 1 coffee room, got ${got}`,
  coffeeDoorCount: (got: number): string =>
    `coffee shop must have exactly one connecting door, got ${got}`,
  roomCollidesCoffee: (id: string): string => `room ${id} collides with coffee shop`,
  openRegionIdFormat: (id: unknown): string =>
    `open region ${String(id)}: id must be snake_case starting with a letter`,
  openRegionReservedPrefix: (id: string): string =>
    `open region ${id}: id must not use the reserved pod claim prefix`,
  duplicateRegionId: (id: string): string => `duplicate region id ${id}`,
  openRegionInvalidRect: (id: string): string =>
    `open region ${id}: rect must have finite x, y, w>0, h>0`,
  openRegionEscapesBounds: (id: string): string => `open region ${id} escapes inner bounds`,
  regionCollidesCoffee: (id: string): string => `region ${id} collides with coffee shop`,
  regionsOverlap: (a: string, b: string): string => `regions overlap: ${a} vs ${b}`,
  propUnknownObject: (propId: string, objectName: string): string =>
    `prop ${propId}: unknown object ${objectName}`,
  duplicateSeatId: (id: string): string => `duplicate seat id ${id}`,
  propSeatSurfaceNumbers: (propId: string): string =>
    `prop ${propId}: seatSurface dy/z must be finite numbers`,
  propSeatSurfaceBackrest: (propId: string): string =>
    `prop ${propId}: seatSurface.backrest must be a boolean`,
  actorNeedsId: "actor needs id",
  actorNeedsFiniteCoords: (id: string): string => `actor ${id}: needs finite x,y`,
  duplicatePropId: (id: string): string => `duplicate prop id ${id}`,
  propGroundNoFootprint: (id: string, object: string): string =>
    `prop ${id}: ground object ${object} has no footprint`,
  propGroundNeedsCoords: (id: string): string => `prop ${id}: ground prop needs x,y`,
  propInvalidFacing: (id: string, facing: string): string =>
    `prop ${id}: facing must be north, south, east or west, got ${facing}`,
  propSupportNotFound: (id: string, support: unknown): string =>
    `prop ${id}: tabletop support ${support} not found`,
  propSupportNotGround: (id: string, support: unknown): string =>
    `prop ${id}: support ${support} is not ground`,
  propTabletopOutsideSupport: (id: string, support: unknown): string =>
    `prop ${id}: tabletop anchor is outside support ${support}`,
  propWallNeedsCoords: (id: string): string => `prop ${id}: wall prop needs x,y`,
  propUnknownSurface: (id: string, surface: string): string =>
    `prop ${id}: unknown surface ${surface}`,
  propFacesNotFound: (id: string, target: string): string =>
    `prop ${id}: faces target ${target} not found`,
  propFacesHalfPlane: (id: string, target: string): string =>
    `prop ${id} faces ${target}, but ${target} is not in its facing half-plane`,
  groundPropsOverlap: (a: string, b: string): string => `ground props overlap: ${a} vs ${b}`,
  expectedSolidsCount: (got: number, expected: number): string =>
    `expected solids for every collidable ground prop: ${got} vs ${expected}`,
  navDisconnected: (count: number): string =>
    `nav grid must be one connected walkable component, found ${count}`,
  roomMissingBaseFloor: (id: string): string => `room ${id} has no base floor zone`,
  floorZoneEscapesBounds: "floor zone escapes map bounds",
  expectedOneConnectingDoor: (got: number): string =>
    `expected exactly one connecting door, got ${got}`,
  connectingDoorGenerous: "connecting door must be generous (>=64px)",
  doorConnectingMin: (id: string): string => `door ${id}: connecting door must be >= 64px`,
  doorNoNavGap: (id: string, crossing: number): string =>
    `door ${id} has no navigable gap (${crossing} cells)`,
  propBlocksDoor: (propId: string, doorId: string): string =>
    `prop ${propId} blocks door approach ${doorId}`,
  doorWidthMismatch: (id: string): string => `door ${id} width mismatch`,
  doorOutsideOverlapsRoom: (doorId: string, roomId: string | undefined): string =>
    `door ${doorId} outside clearance overlaps room ${roomId}`,
  startMissingCoords: (id: string | undefined): string => `start ${id}: missing coordinates`,
  startInCollision: (id: string, x: number, y: number): string =>
    `start ${id} is inside collision at (${x},${y})`,
  startNotInFreeNav: (id: string): string => `start ${id} does not sit in a free nav cell`,
  needOneRouteStart: "need at least 1 route start",
  needThreeRouteStarts: (got: number): string => `need at least 3 route starts, got ${got}`,
  seatNonFiniteAnchors: (id: string): string => `seat ${id} has non-finite anchors`,
  seatSitZRange: (id: string): string => `seat ${id}: sitZ out of range 0..13`,
  seatSurfaceZRange: (id: string): string => `seat ${id}: surfaceZ out of range 1..32`,
  seatBackrestBoolean: (id: string): string => `seat ${id}: hasBackrest must be boolean`,
  seatStandBlocked: (id: string, x: number, y: number): string =>
    `seat ${id} stand point (${x},${y}) is blocked`,
  seatStandOutsideNav: (id: string): string => `seat ${id} stand point is outside the nav grid`,
  seatUnreachable: (seatId: string, startId: string): string =>
    `seat ${seatId} unreachable from ${startId}`,
  seatRouteNotExact: (seatId: string, startId: string): string =>
    `seat ${seatId} route from ${startId} did not end at exact stand point`,
  seatRouteHitsCollision: (seatId: string, startId: string, x: number, y: number): string =>
    `seat ${seatId} route from ${startId} hits collision at (${x},${y})`,
  seatRouteClipsCollision: (
    seatId: string,
    startId: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ): string =>
    `seat ${seatId} route from ${startId} clips collision between (${x0},${y0}) and (${x1},${y1})`,
  seatsCardinalFacing: "seats must face north, south, east or west (yaw 0, ±π/2, π)",
  sharedWallPairsMismatch: (got: number, expected: number): string =>
    `shared-wall pairs ${got} !== proposed ${expected}`,
  compileFailed: (errors: readonly string[]): string =>
    `layout compile failed (${errors.length}):\n  - ${errors.join("\n  - ")}`,
  specSchemaRequired: "layout spec must declare schema voffice-layout/2 or voffice-layout/3",
  specMissingSize: "layout spec missing size",
  specFrameInvalid: "layout spec frame must have margin>=0, thickness>0",
  specMissingFrame: "layout spec missing frame{margin,thickness}",
  specBarsInvalid: "layout spec bars must be an array of finite positive rects",
  specMissingWallThickness: "layout spec missing wallThickness",
  specMissingRooms: "layout spec missing rooms",
  specOpenRegionsNotArray: "layout spec openRegions must be an array",
  specMissingProps: "layout spec missing props array",
  specMissingPropCatalog: "layout spec missing propCatalog",
  specMissingProgrammeTotals: "layout spec missing programme.totals",
  specMissingSpawn: "layout spec missing spawn",
  // Geometry rule checks
  unknownRoomKindWithId: (kind: string, id: string): string => `unknown room kind ${kind} (${id})`,
  roomNonFiniteGeometry: (id: string): string => `room ${id}: non-finite geometry`,
  roomInvalidSizeCap: (id: string): string => `room ${id}: invalid size/cap`,
  roomDoorWidthBelowMin: (id: string, width: number, min: number): string =>
    `room ${id}: door width ${width} < ${min}`,
  roomNonFiniteDoorOffset: (id: string): string => `room ${id}: non-finite door offset`,
  wallInvalidGeometry: (id: string): string => `wall ${id}: invalid geometry`,
  roomCountMismatch: (kind: string, got: number, expected: number): string =>
    `room count ${kind}: ${got} != ${expected}`,
  wallsDrifted: "structural walls drifted from the golden fixture",
  solidsDrifted: "furniture solids drifted from the golden fixture",
  navGridDrifted: (nx: number, ny: number, gnx: number, gny: number): string =>
    `nav grid drifted: got ${nx}x${ny}, golden ${gnx}x${gny}`,
  // Seat fixture validation
  seatMissingLabel: (id: string): string => `seat ${id}: missing label`,
  seatMissingObjectId: (id: string): string => `seat ${id}: missing objectId`,
  seatUnknownObject: (id: string, objectId: string): string =>
    `seat ${id}: unknown object ${objectId}`,
  seatZoneMismatch: (id: string): string => `seat ${id}: zone mismatch`,
  seatInvalidAnchor: (id: string): string => `seat ${id}: invalid anchor`,
  seatStandTooFar: (id: string): string => `seat ${id}: stand point unexpectedly far from seat`,
  seatYawMismatch: (id: string, yaw: number, facing: string): string =>
    `seat ${id}: yaw ${yaw} disagrees with facing ${facing}`,
  seatInvalidRadii: (id: string): string => `seat ${id}: invalid radii`,
  invalidSeatFixtures: (problems: readonly string[]): string =>
    `invalid layout seat fixtures: ${problems.join("; ")}`,
} as const;

export const MAP_RUNTIME_ERRORS = {
  paintMapRequiresContext:
    "paintMap requires a StackStyle context (layout fixtures + baked world images)",
  stackStyleNotConfigured:
    "StackStyle context is not configured — load maps/layout-fixtures.json + baked world images before painting",
  unknownRugPattern: (pattern: unknown): string => `unknown rug motif pattern "${String(pattern)}"`,
  unsupportedFloorKind: (kind: string): string => `unsupported floor fixture kind "${kind}"`,
  bakedWallPanelSize: (ew: number, eh: number, gw: number, gh: number): string =>
    `baked wall panel must be ${ew}x${eh}, got ${gw}x${gh}`,
  wallArtOutOfBounds: (object: string, variant: string): string =>
    `wall-art cell ${object}:${variant} out of atlas bounds`,
  wallLifeAtlasSize: (ew: number, eh: number): string => `wall-life atlas must be ${ew}x${eh}`,
  boardVariantsAtlasSize: (ew: number, eh: number): string =>
    `board-variants atlas must be ${ew}x${eh}`,
  wallArtSizeMismatch: (
    object: string,
    variant: string,
    cw: number,
    ch: number,
    id: string,
    pw: number,
    ph: number
  ): string => `wall-art cell ${object}:${variant} is ${cw}x${ch} but fixture ${id} is ${pw}x${ph}`,
  unknownDecalId: (id: unknown): string => `unknown baked decal id "${String(id)}"`,
  backdropSizeMismatch: (bw: number, bh: number, mw: number, mh: number): string =>
    `backdrop buffer ${bw}x${bh} does not match map ${mw}x${mh}`,
  turntableCacheSize: (size: unknown): string =>
    `turntable cache size must be an integer >= 8, got ${String(size)}`,
  noKitModel: (objectName: string): string => `no kit model covers layout object "${objectName}"`,
  unknownPropSupport: (id: string, support: string): string =>
    `prop ${id}: unknown support ${support}`,
  tabletopLiftMismatch: (id: string, expected: number, got: number): string =>
    `tabletop prop ${id} must declare lift ${expected}, got ${got}`,
  groundLiftUnexpected: (id: string, got: number): string =>
    `ground prop ${id} has unexpected lift ${got}`,
  noDecorVariantFamily: (object: string): string =>
    `object "${object}" has no decor variant family`,
  invalidDecorVariant: (object: string, variant: string, pool: readonly string[]): string =>
    `object "${object}" variant "${variant}" is not in [${pool.join(", ")}]`,
  explicitVariantNotHonoured: (id: string, variant: string): string =>
    `prop ${id}: explicit variant "${variant}" was not honoured`,
  supportHeightPositiveInt: (height: unknown): string =>
    `support height must be a positive integer, got ${String(height)}`,
  unknownStackPaletteToken: (token: unknown): string =>
    `unknown stack palette token ${String(token)}`,
  unknownCharacterToken: (token: unknown): string => `unknown Character token ${String(token)}`,
  nonNegativeInt: (name: string, value: unknown): string =>
    `${name} must be a non-negative integer, got ${String(value)}`,
  stackScalePositiveInt: (scale: unknown): string =>
    `stack scale must be a positive integer, got ${String(scale)}`,
  rgbaSizeMismatch: (got: number, w: number, h: number): string =>
    `RGBA size mismatch: got ${got}, expected ${w}x${h}x4`,
  partialAlphaNotAllowed: (alpha: number): string =>
    `partial-alpha pixel (${alpha}) is not allowed in stack assets`,
  partialAlphaBlit: (alpha: number): string =>
    `partial-alpha source pixel encountered while blitting (alpha ${alpha})`,
  tileCellPositive: "tile cell must be positive",
  tileCellOutside: (cell: unknown, w: number, h: number): string =>
    `tile cell ${JSON.stringify(cell)} is outside ${w}x${h}`,
  sceneDimsPositiveInt: (w: number, h: number): string =>
    `stack scene dimensions must be positive integers, got ${w}x${h}`,
  backdropStageMismatch: (bw: number, bh: number, sw: number, sh: number): string =>
    `backdrop ${bw}x${bh} does not match stage ${sw}x${sh}`,
  partialAlphaStage: "partial-alpha pixel in stage output",
  presentNeeds2dContext: "stack presentation requires a 2D canvas context",
  presentScratchUnavailable: "stack presentation scratch canvas unavailable",
  bufferToCanvasNeedsDom: "pixelBufferToCanvas requires a DOM document",
  bufferToCanvasNeeds2d: "pixelBufferToCanvas requires a 2D canvas context",
  unknownHuskyGlyph: (ch: string): string => `unknown husky sprite glyph "${ch}"`,
  unknownCatGlyph: (ch: string): string => `unknown cat sprite glyph "${ch}"`,
  noRoomForDoor: (doorId: string): string => `no room for door ${doorId}`,
  unknownCorgiGlyph: (ch: string): string => `unknown corgi sprite glyph "${ch}"`,
  modelDimsPositiveInt: (w: number, l: number, h: number): string =>
    `model dimensions must be positive integers, got ${w}x${l}x${h}`,
  tooManyWallOccluders: (count: number): string =>
    `too many wall occluder faces for uint8 index: ${count}`,
} as const;

export const MAP_LABELS = {
  defaultMapName: "vOffice Map",
  rooms: {
    pod: (n: string): string => `Pod ${n}`,
    focusBooth: (n: string): string => `Focus Booth ${n}`,
    meetingRoom: (n: string): string => `Meeting Room ${n}`,
    largeRoom: (n: string): string => `Large Room ${n}`,
    coffeeShop: "Coffee Shop",
    podShort: (n: string): string => (n ? `Pod ${n}` : "Pod"),
    boothShort: (n: string): string => (n ? `Booth ${n}` : "Booth"),
    meetingShort: (n: string): string => (n ? `Meeting ${n}` : "Meeting"),
    largeShort: (n: string): string => (n ? `Large ${n}` : "Large"),
  },
  seatObjects: {
    chair: "a chair",
    stool: "a café stool",
    sofa: "the sofa",
    armchair: "the armchair",
    fallback: (objectName: string): string => `the ${objectName}`,
  },
  baristas: {
    name: "a barista",
    boyGreetCue: "The barista waves and pulls a fresh espresso",
    girlGreetCue: "The barista smiles and steams a warm latte",
  },
  companions: {
    husky: "Siberian Husky",
    corgi: "a happy corgi",
  },
} as const;
