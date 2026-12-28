//! GENERATED FILE — do not edit by hand.
//! Source: maps/layout-rules.json; regenerate with `bun run rules:gen`.

pub const EXPECTED_POD: usize = 30;
pub const EXPECTED_BOOTH: usize = 6;
pub const EXPECTED_MEETING: usize = 4;
pub const EXPECTED_LARGE: usize = 2;
pub const EXPECTED_COFFEE: usize = 1;
pub const DOOR_WIDTHS: [(&str, f64, u64); 5] = [
    ("pod", 64.0, 5),
    ("booth", 64.0, 2),
    ("meeting", 72.0, 10),
    ("large", 80.0, 0),
    ("coffee", 112.0, 0),
];
pub const CS: f64 = 16.0;
pub const R: f64 = 10.0;
pub const COLLIDER_RADIUS: f64 = 10.0;
pub const SPOT_PITCH: f64 = 32.0;
pub const MIN_LANE: f64 = 64.0;
pub const SOUTH_CUTAWAY_HEIGHT: f64 = 40.0;
pub const SIDE_WALL_WIDTH: f64 = 8.0;
pub const WALL_THICKNESS_DEFAULT: f64 = 7.0;
pub const DEFAULT_NORTH_FACE_HEIGHT: f64 = 40.0;
pub const NORTH_FACE_HEIGHTS: [(&str, f64); 5] = [
    ("large", 48.0),
    ("coffee", 48.0),
    ("meeting", 40.0),
    ("pod", 30.0),
    ("booth", 40.0),
];
pub fn north_face_height(kind: &str) -> Option<f64> {
    NORTH_FACE_HEIGHTS
        .iter()
        .find(|(k, _)| *k == kind)
        .map(|(_, v)| *v)
}
pub const VOICE_MAX_SCOPE: usize = 10;
pub const VOICE_HUDDLE_CELL: f64 = 192.0;
pub const VOICE_HUDDLE_HYSTERESIS: f64 = 32.0;
pub const VOICE_STAGE_SPEAKERS: usize = 3;
