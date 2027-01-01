// GENERATED FILE — do not edit by hand.
// Source: maps/layout-rules.json; regenerate with `bun run rules:gen`.

export const ROOM_RULES = Object.freeze({
  pod: Object.freeze({ doorWidth: 64, cap: 5, expectedRooms: 30 }),
  booth: Object.freeze({ doorWidth: 64, cap: 2, expectedRooms: 6 }),
  meeting: Object.freeze({ doorWidth: 72, cap: 10, expectedRooms: 4 }),
  large: Object.freeze({ doorWidth: 80, cap: 0, expectedRooms: 2 }),
  coffee: Object.freeze({ doorWidth: 112, cap: 0, expectedRooms: 1 }),
});

export const ROOM_DOOR_WIDTHS = Object.freeze({ pod: 64, booth: 64, meeting: 72, large: 80, coffee: 112 });
export const ROOM_CAPS = Object.freeze({ pod: 5, booth: 2, meeting: 10, large: 0, coffee: 0 });
export const EXPECTED_ROOM_COUNTS = Object.freeze({ pod: 30, booth: 6, meeting: 4, large: 2, coffee: 1 });

export const NAV_CELL = 16;
export const CLEARANCE = 10;
export const COLLIDER_RADIUS = 10;
export const SPOT_PITCH = 32;
export const MIN_LANE = 64;
export const SOUTH_CUTAWAY_HEIGHT = 40;
export const SIDE_WALL_WIDTH = 8;
export const WALL_THICKNESS_DEFAULT = 7;
export const DEFAULT_NORTH_FACE_HEIGHT = 40;
export const CS = 16;
export const R = 10;
export const COLLIDER = 10;
export const SPOT = 32;
export const NORTH_FACE_HEIGHTS = Object.freeze({ large: 48, coffee: 48, meeting: 40, pod: 40, booth: 40 });
export const VOICE_POLICY = Object.freeze({ maxScope: 10, huddleCell: 192, huddleHysteresis: 32, stageSpeakers: 3 });
