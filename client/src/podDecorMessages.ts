// Centralized user-facing error, status, hint, and label copy for Home pod
// decoration. Pure and framework-free; mirrors the `client/src/messages.ts`
// convention so validation, controller, catalog, and Angular UI stay in sync.

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

export const POD_DECOR_ERRORS = {
  claimPodFirst: "Claim this pod before decorating it",
  cantPlaceThere: "Can't place there",
  unsupportedVersion: "Unsupported layout version",
  tooMuchData: "Too much decor data",
  unknownCarpetTheme: "Unknown carpet theme",
  unknownChairAccent: "Unknown chair accent",
  unknownPlantStyle: "Unknown plant style",
  tooManyHiddenItems: "Too many hidden items",
  unknownDefaultDeskItem: "Unknown default desk item",
  rugOutsideFloor: "Rug must stay inside the pod floor",
  maxWallItems: (max: number): string => `Max ${max} wall items`,
  maxFloorItems: (max: number): string => `Max ${max} floor items`,
  maxTabletopItems: (max: number): string => `Max ${max} tabletop items`,
  duplicateWallItemId: "Duplicate wall item id",
  unsupportedWallItem: "Unsupported wall item",
  wallItemNorthWall: "Wall item must fit on the north wall",
  cantCoverDoorway: "Can't cover the doorway",
  overlapsWallItem: "Overlaps another wall item",
  noDefaultDesk: "No default desk in this pod",
  invalidDeskPosition: "Invalid desk position",
  deskOutsideFloor: "Keep the desk inside the pod floor",
  keepDoorwayClear: "Keep the doorway clear",
  overlapsFurniture: "Overlaps existing furniture",
  overlapsDeskChair: "Overlaps the desk chair",
  movePeopleOut: "Move people out of that spot first",
  duplicateFloorItemId: "Duplicate floor item id",
  unsupportedFloorItem: "Unsupported floor item",
  furnitureOutsideFloor: "Keep furniture inside the pod floor",
  overlapsSeating: "Overlaps seating",
  duplicateTabletopItemId: "Duplicate tabletop item id",
  unsupportedTabletopItem: "Unsupported tabletop item",
  noTableUnderItem: "No table under that item",
  maxItemsOnSurface: (max: number): string => `Max ${max} items on that surface`,
  itemOutsideTabletop: "Item must fit on the tabletop",
  clearPathFromDoor: "Keep a clear path from the door",
  wallLimitReached: (used: number, max: number, actionVerb = "place another"): string =>
    `Wall limit reached (${used}/${max}) — remove a wall item to ${actionVerb}`,
  floorLimitReached: (used: number, max: number, actionVerb = "place another"): string =>
    `Floor limit reached (${used}/${max}) — remove a floor item to ${actionVerb}`,
  deskLimitReached: (used: number, max: number): string =>
    `Desk limit reached (${used}/${max}) — remove a desk item first`,
  supportFull: (label: string, used: number, max: number): string =>
    `${label} is full (${used}/${max}) — remove an item from it first`,
} as const;

export const POD_DECOR_STATUS = {
  selectOrEdit: "Select an object to place or click an item to edit",
  savedLive: "Saved live",
  saving: "Saving…",
  ready: "Ready",
  resetToDefaults: "Reset to defaults — Undo available",
  resetAnnouncement: "Room reset to defaults. Undo is available.",
  placedLimitReached: "Placed — capacity limit reached",
  dropInPod: "Drop in pod",
  placeHere: "Place here",
} as const;

export const POD_DECOR_HINTS = {
  placeWall: "Click on the north wall · Esc cancels",
  placeTabletop: "Click on a desk or table surface · Esc cancels",
  placeGround: "Click inside your pod · Esc cancels",
  browseSelected:
    "Edit the selected object in its label. Drag it in the room or use the label controls.",
  browseRoom:
    "Style the whole room, restore hidden defaults, or pick an object from the placement tabs.",
  browseFloor: "Drag a floor card into the pod, or click to arm placement.",
  browseWall: "Drag a wall card onto the north wall, or click to arm placement.",
  browseDesk: "Drag a desk card onto the desk surface, or click to arm placement.",
  editorHidden: "Hidden default — Restore brings it back into the pod.",
  editorDragToMove: "Drag to move · Arrow keys nudge",
  editorUseControls: "Use the controls to edit",
  editorRotate: "R rotates",
  editorPlaceAnother: "Place another arms a new ghost",
  editorResetPosition: "Reset position returns it",
  editorEscCloses: "Esc closes",
  sheetHandleLabel: (label: string): string => `Decorator sheet: ${label}. Tap or drag to resize.`,
} as const;

export const POD_DECOR_LABELS = {
  clearSummary: {
    customCarpetTheme: "Custom carpet theme",
    areaRug: "Area rug",
    podChairColor: "Pod chair color",
    basePlantStyle: "Base plant style",
    movedPodDesk: "Moved pod desk",
    floorItems: (count: number): string => `${count} floor ${plural(count, "item")}`,
    wallItems: (count: number): string => `${count} wall ${plural(count, "item")}`,
    deskItems: (count: number): string => `${count} desk ${plural(count, "item")}`,
    revealHiddenDefaults: (count: number): string =>
      `Reveal ${count} hidden ${plural(count, "default")}`,
  },
  capacity: {
    wall: (used: number, max: number): string => `Wall ${used}/${max}`,
    floor: (used: number, max: number): string => `Floor ${used}/${max}`,
    desk: (used: number, max: number): string => `Desk ${used}/${max}`,
    support: (label: string, used: number, max: number): string => `${label} ${used}/${max}`,
  },
  actions: {
    remove: "Remove",
    hide: "Hide",
    restore: "Restore",
    resetPosition: "Reset position",
  },
  fields: {
    style: "Style",
    color: "Color",
    plantSpecies: "Plant species",
    potColor: "Pot color",
    defaultOption: "Default",
  },
  tabs: {
    room: "Room",
    floor: "Floor",
    wall: "Wall",
    desk: "Desk",
  },
  themes: {
    all: "All",
    everyday: "Everyday",
    christmas: "Christmas",
    halloween: "Halloween",
    cny: "CNY",
    cozy: "Cozy",
  },
  sheetStates: {
    peek: "Peek",
    half: "Half",
    tall: "Tall",
  },
  surfaces: {
    pod: "Pod",
    room: "Room",
    floor: "Floor",
    wall: "Wall",
    desk: "Desk",
    areaRug: "Area rug",
    floorRug: "Floor rug",
    podDesk: "Pod desk",
    podChair: "Pod chair",
    podPlant: "Pod plant",
    deskChair: "Desk chair",
    deskChairHidden: "Desk chair · hidden",
    floorDefaultHidden: "Floor default · hidden",
    floorPlant: "Floor plant",
    wallDefaultHidden: "Wall default · hidden",
    wallItem: "Wall item",
    deskDefaultHidden: "Desk default · hidden",
    deskItem: "Desk item",
    floorItem: "Floor item",
    floorItemFacing: (facing: string): string => `Floor item · Facing ${facing}`,
    onSupport: (label: string): string => `On ${label}`,
    moved: "Moved",
    roomDefault: "Room default",
    hiddenDefault: "Hidden default",
  },
  aria: {
    plantSpecies: (label: string): string => `Plant species — ${label}`,
    potColor: (label: string): string => `Pot color — ${label}`,
    chairColorDefault: "Chair color — Default",
    chairColor: (label: string): string => `Chair color — ${label}`,
    styleOption: (owner: string, label: string): string => `${owner} — ${label}`,
    colorOption: (owner: string, label: string): string => `${owner} color — ${label}`,
    carpetTheme: (label: string): string => `Carpet theme — ${label}`,
    areaRugPattern: (label: string): string => `Area rug — ${label}`,
    rugPattern: (label: string): string => `Rug pattern — ${label}`,
    rugColor: (label: string): string => `Rug color — ${label}`,
  },
} as const;
