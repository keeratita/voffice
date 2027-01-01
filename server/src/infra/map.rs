//! Map geometry — the shared layout v2 derivation.
//! The server audits `maps/office.json` at boot and the cargo-test gate asserts
//! parity with the committed golden fixture (`maps/geometry-golden.json`), the
//! drift bound shared with the client TS derivation and `scripts/geometry.py`.
//!
//! Layout v2 adds:
//!   • all four centered door sides (north/south/east/west),
//!   • furniture collision `solids` derived by the LayoutSpec compiler,
//!   • a single connected nav-component audit.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::OnceLock;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde::Deserialize;

use crate::domain::generated_layout_rules as rules;
use crate::messages::map as msg;

pub const CS: f64 = rules::CS; // nav cell size
pub const R: f64 = rules::R; // nav clearance inflation (also character radius)
pub const COLLIDER: f64 = crate::domain::collision::COLLIDER;
pub const SPOT: f64 = rules::SPOT_PITCH; // standing spot pitch (pod capacity rule)

pub const EXPECTED_LARGE: usize = rules::EXPECTED_LARGE;
pub const EXPECTED_MEETING: usize = rules::EXPECTED_MEETING;
pub const EXPECTED_POD: usize = rules::EXPECTED_POD;
pub const EXPECTED_BOOTH: usize = rules::EXPECTED_BOOTH;
pub const EXPECTED_COFFEE: usize = rules::EXPECTED_COFFEE;
pub const DOOR_WIDTHS: [(&str, f64, u64); 5] = rules::DOOR_WIDTHS;

#[derive(Debug)]
pub enum MapError {
    Load(String),
    Audit(String),
}

impl std::fmt::Display for MapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Load(detail) => f.write_str(&msg::load_error(detail)),
            Self::Audit(detail) => f.write_str(&msg::audit_error(detail)),
        }
    }
}

impl std::error::Error for MapError {}

#[derive(Debug, Clone, Default, Deserialize, serde::Serialize)]
#[serde(default)]
pub struct Size {
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, serde::Serialize)]
pub struct Wall {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Default, Deserialize, serde::Serialize)]
#[serde(default)]
pub struct RoomDoor {
    pub side: String,
    pub width: f64,
    pub offset: f64,
    #[serde(default)]
    pub connecting: bool,
}

/// Layout v3 free-standing axis-aligned partition wall.
#[derive(Debug, Clone, Default, Deserialize, serde::Serialize)]
#[serde(default)]
pub struct WallSegment {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    #[serde(rename = "northFace")]
    pub north_face: Option<f64>,
    pub doors: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
#[serde(default)]
pub struct Room {
    pub id: String,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub cap: u64,
    pub door: String,
    #[serde(rename = "doorW")]
    pub door_w: f64,
    pub doors: Vec<RoomDoor>,
    /// Optional painted north wall-face height override (layout px units).
    #[serde(rename = "northFace")]
    pub north_face: Option<f64>,
    /// Open-area architecture (e.g. the coffee shop): its interior acts as
    /// open floor and it contributes no logical Region of its own.
    #[serde(rename = "openArea")]
    pub open_area: bool,
}

impl Default for Room {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: String::new(),
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
            cap: 0,
            door: String::new(),
            door_w: 0.0,
            doors: Vec::new(),
            north_face: None,
            open_area: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, serde::Serialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// A logical membership Region: a named, bounded area used for voice, chat,
/// and occupancy scopes. Walled rooms contribute Regions bound to a `room_id`;
/// wall-less open areas (`kind: "open"`) omit it. The coffee shop's physical
/// room is an open area and contributes no single Region.
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct Region {
    pub id: String,
    pub name: String,
    #[serde(default, rename = "roomId", skip_serializing_if = "Option::is_none")]
    pub room_id: Option<String>,
    pub kind: String,
    pub cap: u64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub plaque: String,
}

/// Minimal seat anchor from the layout compiler for server-side
/// remote seated-state validation (client visuals use the full fixtures table).
#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct SeatPoint {
    pub id: String,
    pub sx: f64,
    pub sy: f64,
    #[serde(rename = "standX")]
    pub stand_x: f64,
    #[serde(rename = "standY")]
    pub stand_y: f64,
    #[serde(default)]
    pub facing: String,
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct MapDoc {
    #[serde(default)]
    pub schema: String,
    #[serde(
        default,
        rename = "layoutVersion",
        skip_serializing_if = "Option::is_none"
    )]
    pub layout_version: Option<u32>,
    #[serde(default)]
    pub profile: Option<String>,
    pub size: Size,
    #[serde(rename = "wallThickness")]
    pub wall_thickness: f64,
    pub bars: Vec<Wall>,
    pub rooms: Vec<Room>,
    #[serde(default, rename = "wallSegments")]
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub wall_segments: Vec<WallSegment>,
    /// Authoritative logical membership Regions (walled rooms except open-area
    /// architecture, plus wall-less open regions from the layout compiler).
    #[serde(default)]
    pub regions: Vec<Region>,
    /// Ground-furniture collision footprints from the LayoutSpec compiler.
    #[serde(default)]
    pub solids: Vec<Wall>,
    /// Seat anchors (id + pivot/stand point), emitted by the layout
    /// compiler for server-side seated-state validation.
    #[serde(default)]
    pub seats: Vec<SeatPoint>,
    /// Safe open-floor spawn point from the layout source.
    #[serde(default)]
    pub spawn: Option<Point>,
    /// Lazily derived collision set (walls + furniture SOLIDS), cached so
    /// every join does not re-run the room-pair wall derivation.
    #[serde(skip)]
    pub(crate) collision_cache: OnceLock<Vec<Wall>>,
    /// Lazily built uniform spatial grid for O(1) `region_of` lookups.
    #[serde(skip)]
    pub(crate) region_grid: OnceLock<RegionGrid>,
}

impl MapDoc {
    /// Look up a seat by its fixture id (linear; only seat-change frames hit it).
    pub fn seat(&self, id: &str) -> Option<&SeatPoint> {
        self.seats.iter().find(|s| s.id == id)
    }

    pub fn load(path: &Path) -> Result<Self, MapError> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| MapError::Load(msg::load_path_error(&path.display(), &e)))?;
        serde_json::from_str(&text).map_err(|e| MapError::Load(e.to_string()))
    }

    /// Painted north facade height for a room (mirrors client/layout constants).
    pub fn north_face_height(rt: &Room) -> f64 {
        let raw = rt.north_face.unwrap_or_else(|| {
            rules::north_face_height(&rt.kind).unwrap_or(rules::DEFAULT_NORTH_FACE_HEIGHT)
        });
        raw.min(rt.h)
    }

    /// Structural room walls for all four centered door sides. Floor-level
    /// horizontal wall collision is `wt` (7px) at the wall's base so Characters
    /// walk behind tall 40px walls on shared walls (e.g. Pod 5 behind Pod 6's
    /// north wall), open-north rooms (starting side walls at `ny`), and
    /// non-shared south walls. Rooms flush against the outer north bar keep a
    /// solid `wt + north_h` north slab.
    fn room_walls(
        rt: &Room,
        wt: f64,
        touches_outer_north: bool,
        touches_outer_south: bool,
        shared_south: bool,
        shared_north: bool,
    ) -> Vec<Wall> {
        let (x, y, w, h) = (rt.x, rt.y, rt.w, rt.h);
        let cx = x + w / 2.0;
        let cy = y + h / 2.0;
        let dx = rt.door_w / 2.0;
        let dy = rt.door_w / 2.0;
        let north_h = Self::north_face_height(rt);
        let mut bars = Vec::new();
        let mut push = |x: f64, y: f64, w: f64, h: f64| {
            if w > 0.0 && h > 0.0 {
                bars.push(Wall { x, y, w, h });
            }
        };
        if !rt.doors.is_empty() {
            fn cut(lo: f64, hi: f64, gaps: &[(f64, f64)]) -> Vec<(f64, f64)> {
                let mut out = vec![(lo, hi)];
                for &(g0, g1) in gaps {
                    let mut next = Vec::new();
                    for &(a, b) in &out {
                        if g1 <= a || g0 >= b {
                            next.push((a, b));
                            continue;
                        }
                        if g0 > a {
                            next.push((a, g0));
                        }
                        if g1 < b {
                            next.push((g1, b));
                        }
                    }
                    out = next;
                }
                out
            }
            let gap_list = |side: &str, center: f64| -> Vec<(f64, f64)> {
                let mut v: Vec<(f64, f64)> = rt
                    .doors
                    .iter()
                    .filter(|d| d.side == side)
                    .map(|d| {
                        let c = center + d.offset;
                        (c - d.width / 2.0, c + d.width / 2.0)
                    })
                    .collect();
                v.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
                v
            };
            let ny = if touches_outer_north {
                y - wt
            } else {
                y + north_h - wt
            };
            let nh = if touches_outer_north {
                wt + north_h
            } else {
                wt
            };
            for (a, b) in cut(x - wt, x + w + wt, &gap_list("north", cx)) {
                push(a, ny, b - a, nh);
            }
            let outward_south = !shared_south && !touches_outer_south;
            if !shared_south {
                let sy = if outward_south {
                    y + h + rules::SOUTH_CUTAWAY_HEIGHT
                } else {
                    y + h
                };
                for (a, b) in cut(x - wt, x + w + wt, &gap_list("south", cx)) {
                    push(a, sy, b - a, wt);
                }
            }
            let side_y = if shared_north {
                y - wt
            } else if touches_outer_north {
                y
            } else {
                ny
            };
            let side_bottom = if outward_south {
                y + h + wt + rules::SOUTH_CUTAWAY_HEIGHT
            } else {
                y + h
            };
            for (a, b) in cut(side_y, side_bottom, &gap_list("west", cy)) {
                push(x - wt, a, wt, b - a);
            }
            for (a, b) in cut(side_y, side_bottom, &gap_list("east", cy)) {
                push(x + w, a, wt, b - a);
            }
            return bars;
        }
        let ny = if touches_outer_north {
            y - wt
        } else {
            y + north_h - wt
        };
        let nh = if touches_outer_north {
            wt + north_h
        } else {
            wt
        };
        if rt.door == "north" {
            push(x - wt, ny, cx - dx - (x - wt), nh);
            push(cx + dx, ny, (x + w + wt) - (cx + dx), nh);
        } else {
            push(x - wt, ny, w + 2.0 * wt, nh);
        }
        let outward_south = !shared_south && !touches_outer_south;
        if !shared_south {
            let sy = if outward_south {
                y + h + rules::SOUTH_CUTAWAY_HEIGHT
            } else {
                y + h
            };
            if rt.door == "south" {
                push(x - wt, sy, cx - dx - (x - wt), wt);
                push(cx + dx, sy, (x + w + wt) - (cx + dx), wt);
            } else {
                push(x - wt, sy, w + 2.0 * wt, wt);
            }
        }
        let side_y = if shared_north {
            y - wt
        } else if touches_outer_north {
            y
        } else {
            ny
        };
        let side_bottom = if outward_south {
            y + h + wt + rules::SOUTH_CUTAWAY_HEIGHT
        } else {
            y + h
        };
        if rt.door == "west" {
            push(x - wt, side_y, wt, cy - dy - side_y);
            push(x - wt, cy + dy, wt, side_bottom - (cy + dy));
        } else {
            push(x - wt, side_y, wt, side_bottom - side_y);
        }
        if rt.door == "east" {
            push(x + w, side_y, wt, cy - dy - side_y);
            push(x + w, cy + dy, wt, side_bottom - (cy + dy));
        } else {
            push(x + w, side_y, wt, side_bottom - side_y);
        }
        bars
    }

    /// Structural walls only: explicit outer bars + derived room walls.
    pub fn derive_walls(&self) -> Vec<Wall> {
        let wt = self.wall_thickness;
        let mut walls: Vec<Wall> = self.bars.clone();
        let inner_north = self
            .bars
            .iter()
            .map(|b| b.y + b.h)
            .fold(f64::INFINITY, f64::min);
        let inner_south = self
            .bars
            .iter()
            .filter(|b| b.y > inner_north)
            .map(|b| b.y)
            .fold(f64::NEG_INFINITY, f64::max);
        let mut shared_south: HashSet<&str> = HashSet::new();
        let mut shared_north: HashSet<&str> = HashSet::new();
        for a in &self.rooms {
            for b in &self.rooms {
                if a.id == b.id {
                    continue;
                }
                let x_overlap = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
                if x_overlap > 0.0 && (b.y - (a.y + a.h) - wt).abs() <= 1.0 {
                    shared_south.insert(a.id.as_str());
                    shared_north.insert(b.id.as_str());
                }
            }
        }
        for rt in &self.rooms {
            walls.extend(Self::room_walls(
                rt,
                wt,
                rt.y <= inner_north + 1.0,
                rt.y + rt.h >= inner_south - 1.0,
                shared_south.contains(rt.id.as_str()),
                shared_north.contains(rt.id.as_str()),
            ));
        }
        for seg in &self.wall_segments {
            if seg.w > 0.0 && seg.h > 0.0 {
                walls.push(Wall {
                    x: seg.x,
                    y: seg.y,
                    w: seg.w,
                    h: seg.h,
                });
            }
        }
        walls
    }

    /// Authoritative collision set: structural walls + furniture SOLIDS.
    pub fn derive_collision(&self) -> Vec<Wall> {
        let mut rects = self.derive_walls();
        rects.extend(self.solids.iter().copied());
        rects
    }

    /// Circle-vs-rect collision, same as the client.
    pub fn blocked(&self, rects: &[Wall], x: f64, y: f64, r: f64) -> bool {
        rects
            .iter()
            .any(|w| crate::domain::collision::circle_overlaps_rect(x, y, r, w.x, w.y, w.w, w.h))
    }

    /// The logical Region a point belongs to (membership is
    /// computed from server state, never client assertions). Wall-less open
    /// regions resolve exactly like walled rooms; the café circulation between
    /// them is open floor, so café points outside any Region return `None`.
    pub fn region_of(&self, x: f64, y: f64) -> Option<&Region> {
        let grid = self
            .region_grid
            .get_or_init(|| RegionGrid::from_regions(self.size.w, self.size.h, &self.regions));
        grid.region_of(&self.regions, x, y)
    }

    pub fn region(&self, region_id: &str) -> Option<&Region> {
        self.regions.iter().find(|rg| rg.id == region_id)
    }

    pub fn kind_of(&self, region_id: &str) -> Option<&str> {
        self.region(region_id).map(|rg| rg.kind.as_str())
    }

    pub fn cap_of(&self, region_id: &str) -> Option<u64> {
        self.regions
            .iter()
            .find(|rg| rg.id == region_id)
            .map(|rg| rg.cap)
    }

    /// Outer-building inner faces: (west, east, north, south).
    pub fn inner_faces(&self) -> (f64, f64, f64, f64) {
        if self.bars.is_empty() {
            return (0.0, self.size.w, 0.0, self.size.h);
        }
        let west = self
            .bars
            .iter()
            .map(|b| b.x + b.w)
            .fold(f64::INFINITY, f64::min);
        let east = self.bars.iter().map(|b| b.x).fold(0.0, f64::max);
        let north = self
            .bars
            .iter()
            .map(|b| b.y + b.h)
            .fold(f64::INFINITY, f64::min);
        let south = self.bars.iter().map(|b| b.y).fold(0.0, f64::max);
        (west, east, north, south)
    }

    /// Movement bounds derived from the shared map frame (matches client).
    pub fn in_bounds(&self, x: f64, y: f64) -> bool {
        let (west, east, north, south) = self.inner_faces();
        x > west && x < east && y > north && y < south
    }

    /// Join placement: clamp into the frame, reject collision, then fall back
    /// to the shared spawn point. Mirrors the layout fixture's office spawn.
    pub fn join_position(&self, x: f64, y: f64) -> (f64, f64) {
        let (west, east, north, south) = self.inner_faces();
        let (cx, cy) = (x.clamp(west, east), y.clamp(north, south));
        let collision = self.collision_cache.get_or_init(|| self.derive_collision());
        if self.in_bounds(cx, cy) && !self.blocked(collision, cx, cy, COLLIDER) {
            return (cx, cy);
        }
        match self.spawn {
            Some(p) if !self.blocked(collision, p.x, p.y, COLLIDER) => (p.x, p.y),
            _ => (2000.0, 760.0),
        }
    }

    /// Supercover 16px nav grid over the collision set, inflated by R.
    pub fn nav_grid(&self, rects: &[Wall]) -> (usize, usize, Vec<u8>) {
        nav_grid_for(rects, self.size.w, self.size.h)
    }
}

/// Supercover 16px nav grid over a collision set, inflated by `R` (nav clearance).
pub(crate) fn nav_grid_for(rects: &[Wall], width: f64, height: f64) -> (usize, usize, Vec<u8>) {
    let nx = (width / CS).ceil() as usize;
    let ny = (height / CS).ceil() as usize;
    let mut cells = vec![0u8; nx * ny];
    for gy in 0..ny {
        for gx in 0..nx {
            let cx = gx as f64 * CS;
            let cy = gy as f64 * CS;
            for w in rects {
                if (w.x - R).max(cx) < (w.x + w.w + R).min(cx + CS)
                    && (w.y - R).max(cy) < (w.y + w.h + R).min(cy + CS)
                {
                    cells[gy * nx + gx] = 1;
                    break;
                }
            }
        }
    }
    (nx, ny, cells)
}

/// Walkable Room-to-Region `(y, bottom)` bounds shared by `audit_with` and `map_compiler`.
pub(crate) fn walkable_room_region_bounds(
    rt: &Room,
    rooms: &[Room],
    wt: f64,
    inner_south: f64,
) -> (f64, f64) {
    let shared_below = rooms.iter().find(|b| {
        b.id != rt.id
            && (rt.x + rt.w).min(b.x + b.w) > rt.x.max(b.x)
            && (b.y - (rt.y + rt.h) - wt).abs() <= 1.0
    });
    let ry = rt.y + MapDoc::north_face_height(rt);
    let touches_outer_south = rt.y + rt.h >= inner_south - 1.0;
    let bottom = match shared_below {
        Some(b) => b.y + MapDoc::north_face_height(b) - wt,
        None if touches_outer_south => rt.y + rt.h,
        None => rt.y + rt.h + rules::SOUTH_CUTAWAY_HEIGHT,
    };
    (ry, bottom)
}

#[derive(Debug, Default, Deserialize)]
struct Golden {
    #[serde(default)]
    schema: String,
    #[serde(default)]
    walls: Vec<[f64; 4]>,
    #[serde(default)]
    solids: Vec<[f64; 4]>,
    #[serde(default)]
    nav: GoldenNav,
}

#[derive(Debug, Default, Deserialize)]
struct GoldenNav {
    nx: usize,
    ny: usize,
    cells: String,
}

fn wall_tuples(rects: &[Wall]) -> Vec<[f64; 4]> {
    rects.iter().map(|w| [w.x, w.y, w.w, w.h]).collect()
}

/// Uniform spatial grid indexing static collision rects for O(1) swept-move
/// queries instead of linearly scanning all walls + solids per sample.
pub const SPATIAL_GRID_CELL: f64 = 128.0;

#[derive(Debug, Clone)]
pub struct SpatialGrid {
    cols: usize,
    rows: usize,
    buckets: Vec<Vec<usize>>,
}

impl SpatialGrid {
    pub fn from_walls(map_w: f64, map_h: f64, rects: &[Wall]) -> Self {
        let cols = (map_w / SPATIAL_GRID_CELL).ceil().max(1.0) as usize;
        let rows = (map_h / SPATIAL_GRID_CELL).ceil().max(1.0) as usize;
        let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); cols * rows];
        for (idx, w) in rects.iter().enumerate() {
            let x0 = (w.x / SPATIAL_GRID_CELL).floor().max(0.0) as usize;
            let y0 = (w.y / SPATIAL_GRID_CELL).floor().max(0.0) as usize;
            let x1 = ((w.x + w.w) / SPATIAL_GRID_CELL).floor().max(0.0) as usize;
            let y1 = ((w.y + w.h) / SPATIAL_GRID_CELL).floor().max(0.0) as usize;
            let cx0 = x0.min(cols - 1);
            let cx1 = x1.min(cols - 1);
            let cy0 = y0.min(rows - 1);
            let cy1 = y1.min(rows - 1);
            for cy in cy0..=cy1 {
                for cx in cx0..=cx1 {
                    buckets[cy * cols + cx].push(idx);
                }
            }
        }
        Self {
            cols,
            rows,
            buckets,
        }
    }

    pub fn blocked(&self, rects: &[Wall], x: f64, y: f64, r: f64) -> bool {
        if self.cols == 0 || self.rows == 0 {
            return false;
        }
        let cx0 = (((x - r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.cols - 1);
        let cy0 = (((y - r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.rows - 1);
        let cx1 = (((x + r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.cols - 1);
        let cy1 = (((y + r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.rows - 1);
        for cy in cy0..=cy1 {
            let row = cy * self.cols;
            for cx in cx0..=cx1 {
                for &idx in &self.buckets[row + cx] {
                    let w = &rects[idx];
                    if crate::domain::collision::circle_overlaps_rect(x, y, r, w.x, w.y, w.w, w.h) {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// Same collision check as `blocked`, ignoring rects matching `skip`
    /// (used when a claimed pod owner hides its default floor plant).
    pub fn blocked_except(&self, rects: &[Wall], skip: &[Wall], x: f64, y: f64, r: f64) -> bool {
        if skip.is_empty() {
            return self.blocked(rects, x, y, r);
        }
        if self.cols == 0 || self.rows == 0 {
            return false;
        }
        let cx0 = (((x - r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.cols - 1);
        let cy0 = (((y - r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.rows - 1);
        let cx1 = (((x + r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.cols - 1);
        let cy1 = (((y + r) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(self.rows - 1);
        for cy in cy0..=cy1 {
            let row = cy * self.cols;
            for cx in cx0..=cx1 {
                for &idx in &self.buckets[row + cx] {
                    let w = &rects[idx];
                    if skip.iter().any(|s| {
                        (s.x - w.x).abs() < 0.01
                            && (s.y - w.y).abs() < 0.01
                            && (s.w - w.w).abs() < 0.01
                            && (s.h - w.h).abs() < 0.01
                    }) {
                        continue;
                    }
                    if crate::domain::collision::circle_overlaps_rect(x, y, r, w.x, w.y, w.w, w.h) {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// Uniform spatial grid indexing logical Region rects for O(1) `region_of`
/// lookups. Bucket entries stay in slice order so ties match linear scan.
#[derive(Debug, Clone)]
pub struct RegionGrid {
    cols: usize,
    rows: usize,
    buckets: Vec<Vec<usize>>,
}

impl RegionGrid {
    pub fn from_regions(map_w: f64, map_h: f64, regions: &[Region]) -> Self {
        let cols = (map_w / SPATIAL_GRID_CELL).ceil().max(1.0) as usize;
        let rows = (map_h / SPATIAL_GRID_CELL).ceil().max(1.0) as usize;
        let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); cols * rows];
        for (idx, rg) in regions.iter().enumerate() {
            if rg.w <= 0.0 || rg.h <= 0.0 {
                continue;
            }
            let cx0 = ((rg.x / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(cols - 1);
            let cy0 = ((rg.y / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(rows - 1);
            let cx1 = (((rg.x + rg.w) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(cols - 1);
            let cy1 = (((rg.y + rg.h) / SPATIAL_GRID_CELL).floor().max(0.0) as usize).min(rows - 1);
            for cy in cy0..=cy1 {
                for cx in cx0..=cx1 {
                    buckets[cy * cols + cx].push(idx);
                }
            }
        }
        Self {
            cols,
            rows,
            buckets,
        }
    }

    pub fn region_of<'a>(&self, regions: &'a [Region], x: f64, y: f64) -> Option<&'a Region> {
        if self.cols == 0
            || self.rows == 0
            || x < 0.0
            || y < 0.0
            || !x.is_finite()
            || !y.is_finite()
        {
            return None;
        }
        let cx = (x / SPATIAL_GRID_CELL).floor() as usize;
        let cy = (y / SPATIAL_GRID_CELL).floor() as usize;
        if cx >= self.cols || cy >= self.rows {
            return None;
        }
        for &idx in &self.buckets[cy * self.cols + cx] {
            let rg = &regions[idx];
            if x > rg.x && x < rg.x + rg.w && y > rg.y && y < rg.y + rg.h {
                return Some(rg);
            }
        }
        None
    }
}

/// Parity gate: derived walls + solids + nav grid must equal the golden fixture.
pub fn assert_matches_golden(doc: &MapDoc, golden_path: &Path) -> Result<(), MapError> {
    let text = std::fs::read_to_string(golden_path)
        .map_err(|e| MapError::Load(msg::load_path_error(&golden_path.display(), &e)))?;
    let golden: Golden = serde_json::from_str(&text).map_err(|e| MapError::Load(e.to_string()))?;
    if golden.schema != "voffice-geometry-golden/2" {
        return Err(MapError::Audit(msg::golden_schema_mismatch(&golden.schema)));
    }
    let walls = doc.derive_walls();
    if wall_tuples(&walls) != golden.walls {
        return Err(MapError::Audit(msg::golden_walls_mismatch(
            walls.len(),
            golden.walls.len(),
        )));
    }
    if wall_tuples(&doc.solids) != golden.solids {
        return Err(MapError::Audit(msg::golden_solids_mismatch(
            doc.solids.len(),
            golden.solids.len(),
        )));
    }
    let collision = doc.derive_collision();
    let (nx, ny, cells) = doc.nav_grid(&collision);
    let cells_b64 = B64.encode(&cells);
    if nx != golden.nav.nx || ny != golden.nav.ny || cells_b64 != golden.nav.cells {
        return Err(MapError::Audit(msg::GOLDEN_NAV_DRIFT.into()));
    }
    Ok(())
}

pub(crate) fn nav_flood_fill(
    nx: usize,
    ny: usize,
    cells: &[u8],
    first: usize,
) -> (usize, Vec<bool>) {
    let mut seen = vec![false; nx * ny];
    let mut queue = VecDeque::new();
    seen[first] = true;
    queue.push_back(first);
    let mut reached = 0usize;
    while let Some(cur) = queue.pop_front() {
        reached += 1;
        let gx = cur % nx;
        let gy = cur / nx;
        for (ox, oy) in [(1isize, 0isize), (-1, 0), (0, 1), (0, -1)] {
            let x2 = gx as isize + ox;
            let y2 = gy as isize + oy;
            if x2 < 0 || y2 < 0 || x2 >= nx as isize || y2 >= ny as isize {
                continue;
            }
            let ni = y2 as usize * nx + x2 as usize;
            if cells[ni] == 0 && !seen[ni] {
                seen[ni] = true;
                queue.push_back(ni);
            }
        }
    }
    (reached, seen)
}

pub(crate) fn one_connected_component(nx: usize, ny: usize, cells: &[u8]) -> (usize, usize) {
    let total_free = cells.iter().filter(|&&c| c == 0).count();
    let Some(first) = cells.iter().position(|&c| c == 0) else {
        return (0, 0);
    };
    let (reached, _) = nav_flood_fill(nx, ny, cells, first);
    (total_free, reached)
}

/// Seat-route goal reachability mirroring the TS compiler's `findRoute` goal-cell
/// endpoint exemption: a padded-blocked stand cell qualifies when an orthogonal
/// neighbour is free and reachable.
pub(crate) fn seat_goal_cell_reachable(
    cells: &[u8],
    nx: usize,
    ny: usize,
    gx: usize,
    gy: usize,
    reached: Option<&[bool]>,
) -> bool {
    if gx >= nx || gy >= ny {
        return false;
    }
    let is_free = |x: usize, y: usize| cells[y * nx + x] == 0;
    let is_reached =
        |idx: usize| reached.is_none_or(|seen| seen.get(idx).copied().unwrap_or(false));
    if is_free(gx, gy) {
        return is_reached(gy * nx + gx);
    }
    for (ox, oy) in [(1isize, 0isize), (-1, 0), (0, 1), (0, -1)] {
        let x = gx as isize + ox;
        let y = gy as isize + oy;
        if x < 0 || y < 0 || x >= nx as isize || y >= ny as isize {
            continue;
        }
        let (ux, uy) = (x as usize, y as usize);
        if is_free(ux, uy) && is_reached(uy * nx + ux) {
            return true;
        }
    }
    false
}

/// Count free nav cells intersecting a door gap `[x0, y0, x1, y1]`.
pub(crate) fn door_crossing_cells_for_gap(
    side: &str,
    gap: [f64; 4],
    nx: usize,
    ny: usize,
    cells: &[u8],
) -> usize {
    let [x0, y0, x1, y1] = gap;
    let mut count = 0usize;
    match side {
        "south" | "north" => {
            let cy = (y0 + y1) / 2.0;
            let gy = (cy / CS).floor() as isize;
            if gy < 0 || gy >= ny as isize {
                return 0;
            }
            for gx in ((x0 / CS).floor() as isize)..=((x1 / CS).floor() as isize) {
                if gx < 0 || gx >= nx as isize {
                    continue;
                }
                let c0 = gx as f64 * CS;
                let c1 = c0 + CS;
                if c1 > x0 && c0 < x1 && cells[gy as usize * nx + gx as usize] == 0 {
                    count += 1;
                }
            }
        }
        "west" | "east" => {
            let cx = (x0 + x1) / 2.0;
            let gx = (cx / CS).floor() as isize;
            if gx < 0 || gx >= nx as isize {
                return 0;
            }
            for gy in ((y0 / CS).floor() as isize)..=((y1 / CS).floor() as isize) {
                if gy < 0 || gy >= ny as isize {
                    continue;
                }
                let c0 = gy as f64 * CS;
                let c1 = c0 + CS;
                if c1 > y0 && c0 < y1 && cells[gy as usize * nx + gx as usize] == 0 {
                    count += 1;
                }
            }
        }
        _ => {}
    }
    count
}

fn room_door_gap(wt: f64, rt: &Room, side: &str, width: f64, offset: f64) -> [f64; 4] {
    let (x, y, w, h) = (rt.x, rt.y, rt.w, rt.h);
    match side {
        "south" => {
            let cx = x + w / 2.0 + offset;
            [cx - width / 2.0, y + h, cx + width / 2.0, y + h + wt]
        }
        "north" => {
            let cx = x + w / 2.0 + offset;
            [cx - width / 2.0, y - wt, cx + width / 2.0, y]
        }
        "west" => {
            let cy = y + h / 2.0 + offset;
            [x - wt, cy - width / 2.0, x, cy + width / 2.0]
        }
        "east" => {
            let cy = y + h / 2.0 + offset;
            [x + w, cy - width / 2.0, x + w + wt, cy + width / 2.0]
        }
        _ => [0.0; 4],
    }
}

fn door_crossing_cells(doc: &MapDoc, rt: &Room, nx: usize, ny: usize, cells: &[u8]) -> usize {
    let gap = room_door_gap(doc.wall_thickness, rt, &rt.door, rt.door_w, 0.0);
    door_crossing_cells_for_gap(&rt.door, gap, nx, ny, cells)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditProfile {
    Preset,
    Custom,
}

impl AuditProfile {
    pub fn from_doc(doc: &MapDoc) -> Self {
        if doc.schema == "voffice-map/3" || doc.profile.as_deref() == Some("custom") {
            Self::Custom
        } else {
            Self::Preset
        }
    }
}

fn door_crossing_cells_at(
    doc: &MapDoc,
    rt: &Room,
    dr: &RoomDoor,
    nx: usize,
    ny: usize,
    cells: &[u8],
) -> usize {
    let gap = room_door_gap(doc.wall_thickness, rt, &dr.side, dr.width, dr.offset);
    door_crossing_cells_for_gap(&dr.side, gap, nx, ny, cells)
}

/// Layout v2/v3 audit: profile-aware (preset locks counts; custom checks
/// engine safety invariants only). Returns summary metrics on success.
pub fn audit(doc: &MapDoc) -> Result<Vec<(String, f64)>, MapError> {
    audit_with(doc, AuditProfile::from_doc(doc))
}

pub fn audit_with(doc: &MapDoc, profile: AuditProfile) -> Result<Vec<(String, f64)>, MapError> {
    let custom = profile == AuditProfile::Custom;
    let (iw, ie, in_, is_) = doc.inner_faces();
    let walls = doc.derive_walls();
    let collision = doc.derive_collision();
    let (nx, ny, cells) = doc.nav_grid(&collision);
    let mut problems: Vec<String> = Vec::new();
    let mut check = |name: &str, cond: bool, detail: String| {
        if !cond {
            problems.push(msg::audit_problem(name, &detail));
        }
    };

    check(
        "schema",
        if custom {
            doc.schema == "voffice-map/2" || doc.schema == "voffice-map/3"
        } else {
            doc.schema == "voffice-map/2"
        },
        doc.schema.clone(),
    );
    check(
        "layout_version",
        if custom {
            matches!(doc.layout_version, None | Some(2) | Some(3))
        } else {
            doc.layout_version == Some(2)
        },
        format!("{:?}", doc.layout_version),
    );
    if !custom {
        check(
            "outer_bars",
            doc.bars.len() == 4,
            doc.bars.len().to_string(),
        );
    }

    let mut ids = HashSet::new();
    let mut counts: HashMap<String, usize> = HashMap::new();
    for rt in &doc.rooms {
        check(
            &format!("room_id_unique_{}", rt.id),
            ids.insert(rt.id.clone()),
            rt.id.clone(),
        );
        *counts.entry(rt.kind.clone()).or_insert(0) += 1;
        if custom {
            check(
                &format!("room_kind_{}", rt.id),
                matches!(
                    rt.kind.as_str(),
                    "pod" | "booth" | "meeting" | "large" | "coffee" | "open_room"
                ),
                rt.kind.clone(),
            );
            check(
                &format!("room_size_{}", rt.id),
                rt.w > 0.0 && rt.h > 0.0 && rt.x.is_finite() && rt.y.is_finite(),
                format!("({},{} {}x{})", rt.x, rt.y, rt.w, rt.h),
            );
            let doors: Vec<&RoomDoor> = if rt.doors.is_empty() && !rt.door.is_empty() {
                Vec::new()
            } else {
                rt.doors.iter().collect()
            };
            if rt.doors.is_empty() && !rt.door.is_empty() {
                check(
                    &format!("door_side_{}", rt.id),
                    matches!(rt.door.as_str(), "north" | "south" | "east" | "west"),
                    rt.door.clone(),
                );
                check(
                    &format!("door_width_{}", rt.id),
                    rt.door_w >= 48.0,
                    format!("{} < 48", rt.door_w),
                );
            }
            for (di, dr) in doors.iter().enumerate() {
                check(
                    &format!("door_side_{}_{di}", rt.id),
                    matches!(dr.side.as_str(), "north" | "south" | "east" | "west"),
                    dr.side.clone(),
                );
                check(
                    &format!("door_width_{}_{di}", rt.id),
                    dr.width >= 48.0 && dr.offset.is_finite(),
                    format!("{} @ {}", dr.width, dr.offset),
                );
            }
        } else {
            let want = DOOR_WIDTHS.iter().find(|(k, _, _)| *k == rt.kind);
            match want {
                Some((_, dw, cap)) => {
                    check(
                        &format!("door_width_{}", rt.id),
                        (rt.door_w - dw).abs() < 0.01,
                        format!("{} != {}", rt.door_w, dw),
                    );
                    check(
                        &format!("cap_{}", rt.id),
                        rt.cap == *cap,
                        format!("{} != {}", rt.cap, cap),
                    );
                    check(
                        &format!("door_side_{}", rt.id),
                        matches!(rt.door.as_str(), "north" | "south" | "east" | "west"),
                        rt.door.clone(),
                    );
                }
                None => check(&format!("room_kind_{}", rt.id), false, rt.kind.clone()),
            }
        }
        check(
            &format!("room_bounds_{}", rt.id),
            rt.x >= iw && rt.y >= in_ && rt.x + rt.w <= ie && rt.y + rt.h <= is_,
            format!("({},{} {}x{})", rt.x, rt.y, rt.w, rt.h),
        );
        if !custom && rt.kind == "pod" {
            // standing-fit capacity rule (3×2 spots + clearances)
            check(
                &format!("pod_fit_{}", rt.id),
                rt.w >= 3.0 * SPOT + 2.0 * 16.0 && rt.h >= 2.0 * SPOT + 16.0 + 2.0 * 16.0,
                format!("{}x{}", rt.w, rt.h),
            );
        }
    }
    if !custom {
        check(
            "total_large",
            counts.get("large") == Some(&EXPECTED_LARGE),
            format!("{:?}", counts.get("large")),
        );
        check(
            "total_meeting",
            counts.get("meeting") == Some(&EXPECTED_MEETING),
            format!("{:?}", counts.get("meeting")),
        );
        check(
            "total_pod",
            counts.get("pod") == Some(&EXPECTED_POD),
            format!("{:?}", counts.get("pod")),
        );
        check(
            "total_booth",
            counts.get("booth") == Some(&EXPECTED_BOOTH),
            format!("{:?}", counts.get("booth")),
        );
        check(
            "total_coffee",
            counts.get("coffee") == Some(&EXPECTED_COFFEE),
            format!("{:?}", counts.get("coffee")),
        );
        let coffee_rooms = doc.rooms.iter().filter(|r| r.kind == "coffee").count();
        check("coffee_single", coffee_rooms == 1, coffee_rooms.to_string());
        let coffee_doors = doc
            .rooms
            .iter()
            .filter(|r| r.kind == "coffee" && !r.door.is_empty())
            .count();
        check(
            "connecting_door_count",
            coffee_doors == 1,
            coffee_doors.to_string(),
        );
    }

    // logical Regions: every walled room (except the open-area coffee room)
    // contributes its room Region, and wall-less open areas are first-class.
    let open_area_ids: HashSet<&str> = doc
        .rooms
        .iter()
        .filter(|r| r.open_area)
        .map(|r| r.id.as_str())
        .collect();
    let mut region_ids: HashSet<String> = HashSet::new();
    for (i, rg) in doc.regions.iter().enumerate() {
        check(
            &format!("region_id_unique_{}", rg.id),
            region_ids.insert(rg.id.clone()),
            rg.id.clone(),
        );
        check(
            &format!("region_bounds_{i}_{}", rg.id),
            rg.x.is_finite()
                && rg.y.is_finite()
                && rg.w.is_finite()
                && rg.h.is_finite()
                && rg.w > 0.0
                && rg.h > 0.0
                && rg.x >= iw
                && rg.y >= in_
                && rg.x + rg.w <= ie
                && rg.y + rg.h <= is_,
            format!("({},{} {}x{})", rg.x, rg.y, rg.w, rg.h),
        );
        check(
            &format!("region_not_open_area_room_{}", rg.id),
            !open_area_ids.contains(rg.id.as_str())
                && !rg
                    .room_id
                    .as_deref()
                    .map(|rid| open_area_ids.contains(rid))
                    .unwrap_or(false),
            msg::audit_open_area_region(&rg.id),
        );
        if rg.kind == "open" {
            check(
                &format!("open_region_shape_{}", rg.id),
                rg.cap == 0 && rg.room_id.is_none() && !rg.id.starts_with("pod"),
                format!("cap={} roomId={:?}", rg.cap, rg.room_id),
            );
        } else if let Some((_, _, cap)) = DOOR_WIDTHS.iter().find(|(k, _, _)| *k == rg.kind) {
            if custom {
                check(
                    &format!("region_cap_{}", rg.id),
                    rg.cap <= 64,
                    format!("cap={}", rg.cap),
                );
            } else {
                check(
                    &format!("region_cap_{}", rg.id),
                    rg.cap == *cap,
                    format!("{} != {cap}", rg.cap),
                );
                let backing = doc.rooms.iter().find(|r| !r.open_area && r.id == rg.id);
                match backing {
                    Some(rt) => {
                        let (want_y, want_bottom) =
                            walkable_room_region_bounds(rt, &doc.rooms, doc.wall_thickness, is_);
                        let want_h = want_bottom - want_y;
                        check(
                            &format!("region_bounds_match_room_{}", rg.id),
                            rg.room_id.as_deref() == Some(rg.id.as_str())
                                && (rg.x - rt.x).abs() < 1e-6
                                && (rg.y - want_y).abs() < 1e-6
                                && (rg.w - rt.w).abs() < 1e-6
                                && (rg.h - want_h).abs() < 1e-6,
                            msg::audit_region_geometry_mismatch(&rg.id),
                        );
                    }
                    None => check(
                        &format!("region_room_exists_{}", rg.id),
                        false,
                        msg::audit_region_missing_room(&rg.id),
                    ),
                }
            }
            if custom {
                check(
                    &format!("region_room_exists_{}", rg.id),
                    doc.rooms.iter().any(|r| !r.open_area && r.id == rg.id)
                        || rg.kind == "open_room",
                    msg::audit_region_missing_room(&rg.id),
                );
            }
        } else if custom && rg.kind == "open_room" {
            check(
                &format!("region_cap_{}", rg.id),
                rg.cap <= 64,
                format!("cap={}", rg.cap),
            );
        } else {
            check(&format!("region_kind_{}", rg.id), false, rg.kind.clone());
        }
    }
    for rt in &doc.rooms {
        if rt.open_area {
            continue;
        }
        check(
            &format!("room_has_region_{}", rt.id),
            region_ids.contains(&rt.id),
            msg::audit_room_missing_region(&rt.id),
        );
    }
    for i in 0..doc.regions.len() {
        for j in (i + 1)..doc.regions.len() {
            let a = &doc.regions[i];
            let b = &doc.regions[j];
            check(
                &format!("regions_disjoint_{}_{}", a.id, b.id),
                !(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y),
                msg::AUDIT_REGIONS_OVERLAP.into(),
            );
        }
    }

    // solids inside frame
    for (i, s) in doc.solids.iter().enumerate() {
        check(
            &format!("solid_bounds_{i}"),
            s.x >= iw
                && s.y >= in_
                && s.x + s.w <= ie
                && s.y + s.h <= is_
                && s.w > 0.0
                && s.h > 0.0,
            format!("({},{} {}x{})", s.x, s.y, s.w, s.h),
        );
    }

    // door gaps open in the nav grid
    for rt in &doc.rooms {
        if !rt.doors.is_empty() {
            for (di, dr) in rt.doors.iter().enumerate() {
                let crossing = door_crossing_cells_at(doc, rt, dr, nx, ny, &cells);
                let want = if dr.side == "x" {
                    1
                } else if rt.kind == "coffee" {
                    2
                } else {
                    1
                };
                check(
                    &format!("door_nav_{}_{di}", rt.id),
                    crossing >= want,
                    format!("{crossing} cells"),
                );
            }
            continue;
        }
        if rt.door.is_empty() {
            if custom {
                continue;
            }
            // preset rooms have doors; an empty door is an error elsewhere
            continue;
        }
        let crossing = door_crossing_cells(doc, rt, nx, ny, &cells);
        let want = if rt.kind == "coffee" { 2 } else { 1 };
        check(
            &format!("door_nav_{}", rt.id),
            crossing >= want,
            format!("{crossing} cells"),
        );
    }

    // single connected walkable component
    let (total_free, reached) = one_connected_component(nx, ny, &cells);
    check("nav_non_empty", total_free > 0, total_free.to_string());
    check(
        "nav_one_component",
        total_free == reached,
        format!("total={total_free} reached={reached}"),
    );

    // solids actually block with the authoritative collider
    for (i, s) in doc.solids.iter().take(8).enumerate() {
        let cx = s.x + s.w / 2.0;
        let cy = s.y + s.h / 2.0;
        check(
            &format!("solid_blocks_{i}"),
            doc.blocked(&collision, cx, cy, COLLIDER),
            msg::audit_solid_unblocked(cx, cy),
        );
    }

    if !problems.is_empty() {
        return Err(MapError::Audit(problems.join("; ")));
    }
    let open_region_count = doc.regions.iter().filter(|rg| rg.kind == "open").count();
    Ok(vec![
        ("rooms".into(), doc.rooms.len() as f64),
        ("regions".into(), doc.regions.len() as f64),
        ("open_regions".into(), open_region_count as f64),
        ("walls".into(), walls.len() as f64),
        ("solids".into(), doc.solids.len() as f64),
        ("nav_free".into(), total_free as f64),
        ("nav_components".into(), 1.0),
    ])
}

/// Boot-time gate: load + audit + golden check. Fails hard on any violation.
/// The path resolves against the CWD, falling back to the repo root (dev),
/// so `cargo run` works from `server/` or the repo root alike.
pub fn load_and_audit(path: &Path) -> Result<MapDoc, MapError> {
    let mut selected = path.to_path_buf();
    let mut doc = MapDoc::load(path).ok();
    if doc.is_none() {
        if let Some(root) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
            let alt = root.join(path);
            doc = MapDoc::load(&alt).ok();
            if doc.is_some() {
                selected = alt;
            }
        }
    }
    let doc = doc.ok_or_else(|| MapError::Load(msg::load_not_found(&path.display())))?;
    let profile = AuditProfile::from_doc(&doc);
    audit_with(&doc, profile)?;
    if profile == AuditProfile::Preset {
        let mut golden = selected.clone();
        golden.set_file_name("geometry-golden.json");
        assert_matches_golden(&doc, &golden)?;
    }
    Ok(doc)
}

/// Load + profile-aware compiler audit without the preset golden lock. Used by
/// the Map Editor publish path and custom map boot from SQLite.
pub fn load_and_audit_custom_file(path: &Path) -> Result<MapDoc, MapError> {
    let doc = MapDoc::load(path)?;
    audit_with(&doc, AuditProfile::Custom)?;
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("server is one level under the repo root")
            .to_path_buf()
    }

    fn load() -> MapDoc {
        MapDoc::load(&repo_root().join("maps/office.json")).unwrap()
    }

    #[test]
    fn derived_geometry_matches_golden() {
        let doc = load();
        assert_matches_golden(&doc, &repo_root().join("maps/geometry-golden.json")).unwrap();
    }

    #[test]
    fn audit_of_layout_v2_is_green() {
        let doc = load();
        let summary = audit(&doc).unwrap();
        let rooms = summary
            .iter()
            .find(|(k, _)| k == "rooms")
            .map(|(_, v)| *v)
            .unwrap();
        assert_eq!(rooms, 43.0);
        let regions = summary
            .iter()
            .find(|(k, _)| k == "regions")
            .map(|(_, v)| *v)
            .unwrap();
        let open_regions = summary
            .iter()
            .find(|(k, _)| k == "open_regions")
            .map(|(_, v)| *v)
            .unwrap();
        assert_eq!(regions, 53.0);
        assert_eq!(open_regions, 11.0);
    }

    #[test]
    fn logical_regions_include_wall_less_areas_and_coffee_is_open_floor() {
        let doc = load();
        // Walled-room regions behave as before.
        assert_eq!(
            doc.region_of(150.0, 330.0).map(|r| r.id.as_str()),
            Some("pod1")
        );
        assert_eq!(
            doc.region_of(640.0, 864.0).map(|r| r.id.as_str()),
            Some("meeting1")
        );
        // No single Coffee Shop region; open café circulation is open floor.
        assert!(doc.kind_of("coffee").is_none());
        assert!(doc.cap_of("coffee").is_none());
        assert!(doc.region_of(2760.0, 900.0).is_none());
        // Red-box open regions resolve by plain rectangles (no walls).
        let bar = doc.region_of(2500.0, 300.0).expect("espresso bar region");
        assert_eq!(
            (
                bar.id.as_str(),
                bar.kind.as_str(),
                bar.cap,
                bar.room_id.as_ref()
            ),
            ("coffee_bar", "open", 0, None)
        );
        assert_eq!(doc.kind_of("coffee_bar"), Some("open"));
        assert_eq!(doc.cap_of("coffee_bar"), Some(0));
        assert_eq!(
            doc.region_of(1240.0, 286.0).map(|r| r.id.as_str()),
            Some("north_commons")
        );
        assert_eq!(
            doc.region_of(440.0, 1605.0).map(|r| r.id.as_str()),
            Some("west_lounge")
        );
        assert_eq!(
            doc.region_of(2576.0, 790.0).map(|r| r.id.as_str()),
            Some("coffee_communal_north")
        );
        // Wall-less regions do not add collision: café circulation stays walkable.
        let collision = doc.derive_collision();
        assert!(!doc.blocked(&collision, 2760.0, 900.0, COLLIDER));
    }

    #[test]
    fn programme_totals_are_exactly_the_v2_targets() {
        let doc = load();
        let count = |kind: &str| doc.rooms.iter().filter(|r| r.kind == kind).count();
        assert_eq!(count("large"), EXPECTED_LARGE);
        assert_eq!(count("meeting"), EXPECTED_MEETING);
        assert_eq!(count("pod"), EXPECTED_POD);
        assert_eq!(count("booth"), EXPECTED_BOOTH);
        assert_eq!(count("coffee"), EXPECTED_COFFEE);
        let coffee_doors: Vec<_> = doc.rooms.iter().filter(|r| r.kind == "coffee").collect();
        assert_eq!(coffee_doors.len(), 1);
        assert_eq!(coffee_doors[0].door, "west");
        assert_eq!(coffee_doors[0].door_w, 112.0);
    }

    #[test]
    fn furniture_solids_block_movement() {
        let doc = load();
        let collision = doc.derive_collision();
        let solid = doc.solids[0];
        let cx = solid.x + solid.w / 2.0;
        let cy = solid.y + solid.h / 2.0;
        assert!(doc.blocked(&collision, cx, cy, COLLIDER));
        // structural walls alone would not block the furniture centre
        let walls = doc.derive_walls();
        assert!(!doc.blocked(&walls, cx, cy, COLLIDER));
    }

    #[test]
    fn nav_grid_is_one_connected_component_including_coffee_shop() {
        let doc = load();
        let collision = doc.derive_collision();
        let (nx, ny, cells) = doc.nav_grid(&collision);
        let (total, reached) = one_connected_component(nx, ny, &cells);
        assert!(total > 0);
        assert_eq!(total, reached);
        // both office spawn and inside the coffee shop are in free cells
        let cell = |x: f64, y: f64| {
            let gx = (x / CS).floor() as usize;
            let gy = (y / CS).floor() as usize;
            cells[gy * nx + gx]
        };
        let spawn = doc.spawn.as_ref().expect("map has a spawn point");
        assert_eq!(
            cell(spawn.x, spawn.y),
            0,
            "office lounge spawn cell is free"
        );
        let coffee = doc.rooms.iter().find(|r| r.kind == "coffee").unwrap();
        assert_eq!(
            cell(coffee.x + 140.0, 900.0),
            0,
            "coffee entry cell is free"
        );
    }

    #[test]
    fn connecting_door_has_generous_nav_opening() {
        let doc = load();
        let coffee = doc.rooms.iter().find(|r| r.kind == "coffee").unwrap();
        let collision = doc.derive_collision();
        let (nx, ny, cells) = doc.nav_grid(&collision);
        let crossing = door_crossing_cells(&doc, coffee, nx, ny, &cells);
        assert!(crossing >= 2, "coffee door crossing cells = {crossing}");
    }

    #[test]
    fn spatial_grid_matches_linear_blocked_scan() {
        let doc = load();
        let collision = doc.derive_collision();
        let grid = SpatialGrid::from_walls(doc.size.w, doc.size.h, &collision);
        let mut y = 0.0;
        while y < doc.size.h {
            let mut x = 0.0;
            while x < doc.size.w {
                let want = doc.blocked(&collision, x, y, COLLIDER);
                let got = grid.blocked(&collision, x, y, COLLIDER);
                assert_eq!(got, want, "spatial grid mismatch at ({x}, {y})");
                x += 16.0;
            }
            y += 16.0;
        }
    }

    #[test]
    fn region_grid_matches_linear_region_of_scan() {
        let doc = load();
        let mut y = -16.0;
        while y < doc.size.h + 16.0 {
            let mut x = -16.0;
            while x < doc.size.w + 16.0 {
                let want = doc
                    .regions
                    .iter()
                    .find(|rg| x > rg.x && x < rg.x + rg.w && y > rg.y && y < rg.y + rg.h)
                    .map(|rg| rg.id.as_str());
                let got = doc.region_of(x, y).map(|rg| rg.id.as_str());
                assert_eq!(got, want, "region grid mismatch at ({x}, {y})");
                x += 16.0;
            }
            y += 16.0;
        }
    }

    fn grid_from_rows(rows: &[&str]) -> (usize, usize, Vec<u8>) {
        let ny = rows.len();
        let nx = rows[0].len();
        let mut cells = Vec::with_capacity(nx * ny);
        for row in rows {
            for ch in row.chars() {
                cells.push(if ch == '#' { 1 } else { 0 });
            }
        }
        (nx, ny, cells)
    }

    #[test]
    fn seat_goal_cell_accepts_reachable_free_cell() {
        let (nx, ny, cells) = grid_from_rows(&["...", "...", "..."]);
        let (_, seen) = nav_flood_fill(nx, ny, &cells, 0);
        assert!(seat_goal_cell_reachable(&cells, nx, ny, 2, 2, Some(&seen)));
        let mut disconnected = vec![false; nx * ny];
        disconnected[0] = true;
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            2,
            2,
            Some(&disconnected)
        ));
    }

    #[test]
    fn open_north_room_banks_allow_walking_behind_north_walls_while_keeping_dividers() {
        let doc = load();
        let collision = doc.derive_collision();
        // Continuous horizontal passage behind pod7, pod8, and pod9 north faces (base slab y=557).
        for y in [540.0, 547.0] {
            let mut x = 1040.0;
            while x <= 1570.0 {
                assert!(
                    !doc.blocked(&collision, x, y, COLLIDER),
                    "expected free path behind pod7-9 north wall at ({x}, {y})"
                );
                x += 1.0;
            }
        }
        // North wall base slabs stay solid for pod7 and pod9; pod8 north doorway stays passable.
        assert!(doc.blocked(&collision, 1148.0, 560.0, COLLIDER));
        assert!(!doc.blocked(&collision, 1307.0, 560.0, COLLIDER));
        assert!(doc.blocked(&collision, 1466.0, 560.0, COLLIDER));
        // Room interiors and shared-north upper pockets remain sealed by divider walls.
        assert!(doc.blocked(&collision, 1227.0, 600.0, COLLIDER));
        assert!(doc.blocked(&collision, 1386.0, 600.0, COLLIDER));
        assert!(doc.blocked(&collision, 1227.0, 700.0, COLLIDER));
        assert!(doc.blocked(&collision, 1386.0, 700.0, COLLIDER));
        // Other open-north banks (pod1, meeting1-2, booth1-6) are likewise clear across their tops.
        assert!(!doc.blocked(&collision, 272.0, 260.0, COLLIDER));
        for x in [376.0, 683.0, 990.0] {
            assert!(!doc.blocked(&collision, x, 680.0, COLLIDER));
        }
        for x in [716.0, 875.0, 1034.0, 1193.0, 1352.0, 1511.0, 1670.0] {
            assert!(!doc.blocked(&collision, x, 1530.0, COLLIDER));
        }
    }

    #[test]
    fn seat_goal_cell_exempts_blocked_stand_cell_next_to_reachable_cell() {
        let (nx, ny, cells) = grid_from_rows(&["....", ".###", ".###", "####"]);
        let (_, seen) = nav_flood_fill(nx, ny, &cells, 0);
        assert!(seat_goal_cell_reachable(&cells, nx, ny, 1, 1, Some(&seen)));
        let mut diagonal_only = vec![false; nx * ny];
        diagonal_only[0] = true;
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            1,
            1,
            Some(&diagonal_only)
        ));
        let (nx, ny, sealed) = grid_from_rows(&["###", "###", "###"]);
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            1,
            1,
            Some(&diagonal_only)
        ));
        assert!(!seat_goal_cell_reachable(
            &sealed,
            nx,
            ny,
            1,
            1,
            Some(&diagonal_only)
        ));
        assert!(!seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            nx,
            0,
            Some(&seen)
        ));
    }
}
