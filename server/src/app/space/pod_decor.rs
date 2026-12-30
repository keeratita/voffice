//! Per-pod Gather.town-style live decoration overlay (Phase 1 + Phase 2).
//!
//! Ownership is strictly separate from `MapDoc`: only the Home pod's current
//! owner may edit or reset its decor, while the decor itself persists across
//! release and ban (cleared only on explicit owner reset or when a Keeper map
//! edit removes the pod room). Bounds, door keep-outs and BFS walkability are
//! derived from the physical `Room` rect (never `Region`).

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::OnceLock;

use serde::Deserialize;

use super::*;
use crate::db::PodDecorRow;
use crate::domain::collision::circle_overlaps_rect;
use crate::domain::generated_layout_rules as rules;
use crate::map::{Room, SeatPoint, Wall};
use crate::protocol::{
    PodDecorDoc, PodDecorEntryWire, PodDecorPayload, PodDecorResetPayload, PodDecorSetPayload,
    PodDecorSyncPayload, PodGroundItemWire, PodTabletopItemWire, PodWallItemWire,
};

const DOOR_KEEP_OUT_DEPTH: f64 = 32.0;
const WALL_BAND_PAD: f64 = 2.0;
const BFS_CELL: f64 = 16.0;
const POD_DECOR_MAX_GROUND: usize = limits::POD_DECOR_MAX_GROUND;
const POD_DECOR_MAX_WALL: usize = limits::POD_DECOR_MAX_WALL;
const POD_DECOR_MAX_TABLETOP: usize = limits::POD_DECOR_MAX_TABLETOP;
const POD_DECOR_MAX_DESK_ITEMS: usize = limits::POD_DECOR_MAX_DESK_ITEMS;
const POD_DECOR_MAX_SIDE_ITEMS: usize = limits::POD_DECOR_MAX_SIDE_ITEMS;
const POD_DECOR_MAX_BYTES: usize = limits::POD_DECOR_MAX_BYTES;
const POD_DECOR_ID_MAX: usize = limits::POD_DECOR_ID_MAX;
const POD_DECOR_WINDOW_MS: u64 = limits::POD_DECOR_WINDOW_MS;
const POD_DECOR_RATE: usize = limits::POD_DECOR_RATE;

#[derive(Debug, Clone, Deserialize)]
struct RawSize {
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDecorObject {
    surface: String,
    #[serde(default)]
    variants: Vec<String>,
    #[serde(default)]
    accents: Vec<String>,
    #[serde(default)]
    supports_tabletop: bool,
    #[serde(default)]
    allows_facing: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDecorCatalog {
    floor_themes: Vec<String>,
    rug_patterns: Vec<String>,
    rug_min_size: RawSize,
    accent_keys: Vec<String>,
    plant_variants: Vec<String>,
    objects: HashMap<String, RawDecorObject>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct RawPropSeat {
    suffix: String,
    dx: f64,
    dy: f64,
    #[serde(rename = "standDistance")]
    stand_distance: f64,
    #[serde(rename = "standMode")]
    stand_mode: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct RawPropEntry {
    surface: String,
    solid: bool,
    footprint: Option<RawSize>,
    #[serde(rename = "footprintRotates")]
    footprint_rotates: bool,
    seats: Vec<RawPropSeat>,
}

#[derive(Debug, Clone)]
pub(super) struct DecorObjectSpec {
    pub(super) surface: String,
    pub(super) solid: bool,
    pub(super) w: f64,
    pub(super) h: f64,
    pub(super) footprint_rotates: bool,
    pub(super) variants: HashSet<String>,
    pub(super) accents: HashSet<String>,
    pub(super) supports_tabletop: bool,
    pub(super) allows_facing: bool,
    seats: Vec<RawPropSeat>,
}

pub(super) struct PodDecorCatalog {
    floor_themes: HashSet<String>,
    rug_patterns: HashSet<String>,
    rug_min_w: f64,
    rug_min_h: f64,
    accent_keys: HashSet<String>,
    plant_variants: HashSet<String>,
    objects: HashMap<String, DecorObjectSpec>,
}

static CATALOG: OnceLock<PodDecorCatalog> = OnceLock::new();

pub(super) fn decor_catalog() -> &'static PodDecorCatalog {
    CATALOG.get_or_init(|| {
        let raw_decor: RawDecorCatalog =
            serde_json::from_str(voffice_contract::POD_DECOR_CATALOG_JSON)
                .expect("pod_decor_catalog.json valid");
        let raw_props: HashMap<String, RawPropEntry> =
            serde_json::from_str(voffice_contract::PROP_CATALOG_JSON)
                .expect("prop_catalog.json valid");
        let mut objects = HashMap::new();
        for (id, d) in raw_decor.objects {
            let p = raw_props
                .get(&id)
                .unwrap_or_else(|| panic!("pod decor object {id} missing from prop_catalog.json"));
            let fp = p
                .footprint
                .as_ref()
                .unwrap_or_else(|| panic!("pod decor object {id} missing footprint"));
            objects.insert(
                id,
                DecorObjectSpec {
                    surface: d.surface,
                    solid: p.solid,
                    w: fp.w,
                    h: fp.h,
                    footprint_rotates: p.footprint_rotates,
                    variants: d.variants.into_iter().collect(),
                    accents: d.accents.into_iter().collect(),
                    supports_tabletop: d.supports_tabletop,
                    allows_facing: d.allows_facing,
                    seats: p.seats.clone(),
                },
            );
        }
        PodDecorCatalog {
            floor_themes: raw_decor.floor_themes.into_iter().collect(),
            rug_patterns: raw_decor.rug_patterns.into_iter().collect(),
            rug_min_w: raw_decor.rug_min_size.w,
            rug_min_h: raw_decor.rug_min_size.h,
            accent_keys: raw_decor.accent_keys.into_iter().collect(),
            plant_variants: raw_decor.plant_variants.into_iter().collect(),
            objects,
        }
    })
}

/// Base furniture geometry extracted from `layout-fixtures.json` per pod so
/// server validation stays synchronized with the active map without modifying
/// `maps/office.json`.
#[derive(Debug, Clone, Default)]
pub(super) struct PodBaseInfo {
    pub(super) desk_id: Option<String>,
    pub(super) desk_rect_local: Option<Wall>,
    pub(super) chair_rect_local: Option<Wall>,
    pub(super) chair_stand_local: Option<(f64, f64)>,
    pub(super) plant_rect_global: Option<Wall>,
    pub(super) plant_rect_local: Option<Wall>,
    pub(super) wall_art_rect_local: Option<Wall>,
    pub(super) tabletop_ids: HashSet<String>,
}

#[derive(Debug, Clone)]
pub(super) struct PodDecorState {
    pub(super) rev: u64,
    pub(super) decor: PodDecorDoc,
    pub(super) solids_global: Vec<Wall>,
    pub(super) removed_base_solids: Vec<Wall>,
    pub(super) seats: HashMap<String, SeatPoint>,
}

#[derive(Debug, Clone)]
pub(super) enum PendingPodDecorWrite {
    Upsert(PodDecorRow),
    Delete(String),
}

#[derive(Debug, Clone, Copy)]
struct PodBounds {
    floor: Wall,
    wall: Wall,
    north_face: f64,
}

fn pod_bounds(room: &Room) -> PodBounds {
    let nf = MapDoc::north_face_height(room);
    let sw = rules::SIDE_WALL_WIDTH;
    PodBounds {
        floor: Wall {
            x: sw,
            y: nf,
            w: (room.w - 2.0 * sw).max(0.0),
            h: (room.h - nf).max(0.0),
        },
        wall: Wall {
            x: WALL_BAND_PAD,
            y: WALL_BAND_PAD,
            w: (room.w - 2.0 * WALL_BAND_PAD).max(0.0),
            h: (nf - 2.0 * WALL_BAND_PAD).max(0.0),
        },
        north_face: nf,
    }
}

fn room_doors(room: &Room) -> Vec<(String, f64, f64)> {
    if !room.doors.is_empty() {
        return room
            .doors
            .iter()
            .map(|d| (d.side.clone(), d.width, d.offset))
            .collect();
    }
    if !room.door.is_empty() && room.door_w > 0.0 {
        vec![(room.door.clone(), room.door_w, 0.0)]
    } else {
        Vec::new()
    }
}

fn door_keep_outs(room: &Room, bounds: &PodBounds) -> Vec<Wall> {
    let mut out = Vec::new();
    let sw = rules::SIDE_WALL_WIDTH;
    for (side, width, offset) in room_doors(room) {
        let cx = room.w / 2.0 + offset;
        let cy = room.h / 2.0 + offset;
        match side.as_str() {
            "north" => out.push(Wall {
                x: cx - width / 2.0,
                y: bounds.north_face,
                w: width,
                h: DOOR_KEEP_OUT_DEPTH,
            }),
            "south" => out.push(Wall {
                x: cx - width / 2.0,
                y: room.h - DOOR_KEEP_OUT_DEPTH,
                w: width,
                h: DOOR_KEEP_OUT_DEPTH,
            }),
            "west" => out.push(Wall {
                x: sw,
                y: cy - width / 2.0,
                w: DOOR_KEEP_OUT_DEPTH,
                h: width,
            }),
            "east" => out.push(Wall {
                x: room.w - sw - DOOR_KEEP_OUT_DEPTH,
                y: cy - width / 2.0,
                w: DOOR_KEEP_OUT_DEPTH,
                h: width,
            }),
            _ => {}
        }
    }
    out
}

fn north_door_gaps(room: &Room) -> Vec<(f64, f64)> {
    room_doors(room)
        .into_iter()
        .filter(|(side, _, _)| side == "north")
        .map(|(_, width, offset)| {
            let cx = room.w / 2.0 + offset;
            (cx - width / 2.0, cx + width / 2.0)
        })
        .collect()
}

fn rects_overlap(a: Wall, b: Wall) -> bool {
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

fn rect_inside(inner: Wall, outer: Wall) -> bool {
    const EPS: f64 = 0.01;
    inner.x >= outer.x - EPS
        && inner.y >= outer.y - EPS
        && inner.x + inner.w <= outer.x + outer.w + EPS
        && inner.y + inner.h <= outer.y + outer.h + EPS
}

fn same_rect(a: Wall, b: Wall) -> bool {
    (a.x - b.x).abs() < 0.01
        && (a.y - b.y).abs() < 0.01
        && (a.w - b.w).abs() < 0.01
        && (a.h - b.h).abs() < 0.01
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= POD_DECOR_ID_MAX
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn valid_facing(f: &str) -> bool {
    matches!(f, "north" | "south" | "east" | "west")
}

fn oriented_size(spec: &DecorObjectSpec, facing: Option<&str>) -> (f64, f64) {
    if spec.footprint_rotates && matches!(facing, Some("east") | Some("west")) {
        (spec.h, spec.w)
    } else {
        (spec.w, spec.h)
    }
}

fn rotate_offset(dx: f64, dy: f64, facing: &str) -> (f64, f64) {
    match facing {
        "north" => (dx, dy),
        "south" => (-dx, -dy),
        "east" => (-dy, dx),
        "west" => (dy, -dx),
        _ => (dx, dy),
    }
}

fn stand_vector(facing: &str, mode: &str, dist: f64) -> (f64, f64) {
    let base = match facing {
        "north" => (0.0, 1.0),
        "south" => (0.0, -1.0),
        "east" => (-1.0, 0.0),
        "west" => (1.0, 0.0),
        _ => (0.0, 1.0),
    };
    let sign = if mode == "front" { -1.0 } else { 1.0 };
    (base.0 * dist * sign, base.1 * dist * sign)
}

fn build_item_seats(
    region_id: &str,
    room: &Room,
    item: &PodGroundItemWire,
    spec: &DecorObjectSpec,
) -> HashMap<String, SeatPoint> {
    let mut out = HashMap::new();
    let facing = item.facing.as_deref().unwrap_or("south");
    for s in &spec.seats {
        let suffix = if s.suffix.is_empty() {
            "seat"
        } else {
            s.suffix.as_str()
        };
        let raw_id = format!("pd_{region_id}_{}-{suffix}", item.id);
        let seat_id: String = raw_id.chars().take(SEAT_ID_MAX).collect();
        let (rx, ry) = rotate_offset(s.dx, s.dy, facing);
        let sx = room.x + item.x + rx;
        let sy = room.y + item.y + ry;
        let dist = if s.stand_distance > 0.0 {
            s.stand_distance
        } else {
            24.0
        };
        let mode = if s.stand_mode.is_empty() {
            "behind"
        } else {
            s.stand_mode.as_str()
        };
        let (sdx, sdy) = stand_vector(facing, mode, dist);
        out.insert(
            seat_id.clone(),
            SeatPoint {
                id: seat_id,
                sx,
                sy,
                stand_x: sx + sdx,
                stand_y: sy + sdy,
                facing: facing.to_string(),
            },
        );
    }
    out
}

fn bfs_reachable(
    room: &Room,
    bounds: &PodBounds,
    solids_local: &[Wall],
    targets_local: &[(f64, f64)],
) -> bool {
    let cols = (bounds.floor.w / BFS_CELL).floor().max(1.0) as usize;
    let rows = (bounds.floor.h / BFS_CELL).floor().max(1.0) as usize;
    let cell_center = |cx: usize, cy: usize| -> (f64, f64) {
        (
            bounds.floor.x + (cx as f64 + 0.5) * BFS_CELL,
            bounds.floor.y + (cy as f64 + 0.5) * BFS_CELL,
        )
    };
    let blocked_cell = |cx: usize, cy: usize| -> bool {
        let (px, py) = cell_center(cx, cy);
        solids_local
            .iter()
            .any(|s| circle_overlaps_rect(px, py, COLLIDER - 1.0, s.x, s.y, s.w, s.h))
    };
    let mut visited = vec![false; cols * rows];
    let mut queue = VecDeque::new();
    let seed_area = door_keep_outs(room, bounds);
    for cy in 0..rows {
        for cx in 0..cols {
            let (px, py) = cell_center(cx, cy);
            let in_seed = seed_area
                .iter()
                .any(|d| px >= d.x && px <= d.x + d.w && py >= d.y && py <= d.y + d.h);
            if in_seed && !blocked_cell(cx, cy) {
                let idx = cy * cols + cx;
                if !visited[idx] {
                    visited[idx] = true;
                    queue.push_back((cx, cy));
                }
            }
        }
    }
    if queue.is_empty() {
        return false;
    }
    while let Some((cx, cy)) = queue.pop_front() {
        for (dx, dy) in [(-1isize, 0), (1, 0), (0, -1), (0, 1)] {
            let nx = cx as isize + dx;
            let ny = cy as isize + dy;
            if nx < 0 || ny < 0 || nx >= cols as isize || ny >= rows as isize {
                continue;
            }
            let (ux, uy) = (nx as usize, ny as usize);
            let idx = uy * cols + ux;
            if visited[idx] || blocked_cell(ux, uy) {
                continue;
            }
            visited[idx] = true;
            queue.push_back((ux, uy));
        }
    }
    for &(tx, ty) in targets_local {
        let mut reachable = false;
        for cy in 0..rows {
            for cx in 0..cols {
                if !visited[cy * cols + cx] {
                    continue;
                }
                let (px, py) = cell_center(cx, cy);
                if (px - tx).hypot(py - ty) <= BFS_CELL + COLLIDER + 4.0 {
                    reachable = true;
                    break;
                }
            }
            if reachable {
                break;
            }
        }
        if !reachable {
            return false;
        }
    }
    true
}

/// Extract per-pod base prop rectangles/anchors from `layout-fixtures.json`.
pub(super) fn parse_pod_base_info(
    map: &MapDoc,
    fixtures_json: &str,
) -> HashMap<String, PodBaseInfo> {
    let mut out: HashMap<String, PodBaseInfo> = HashMap::new();
    let Ok(val) = serde_json::from_str::<serde_json::Value>(fixtures_json) else {
        return out;
    };
    let Some(props) = val.get("props").and_then(|v| v.as_array()) else {
        return out;
    };
    let seats_val = val.get("seats").and_then(|v| v.as_array());
    for room in map.rooms.iter().filter(|r| r.kind == "pod") {
        let mut info = PodBaseInfo::default();
        for p in props {
            if p.get("zone").and_then(|v| v.as_str()) != Some(room.id.as_str()) {
                continue;
            }
            let obj = p.get("object").and_then(|v| v.as_str()).unwrap_or("");
            let id = p.get("id").and_then(|v| v.as_str()).unwrap_or("");
            let surface = p.get("surface").and_then(|v| v.as_str()).unwrap_or("");
            let Some(rect) = p.get("rect") else {
                continue;
            };
            let global = Wall {
                x: rect.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0),
                y: rect.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0),
                w: rect.get("w").and_then(|v| v.as_f64()).unwrap_or(0.0),
                h: rect.get("h").and_then(|v| v.as_f64()).unwrap_or(0.0),
            };
            let local = Wall {
                x: global.x - room.x,
                y: global.y - room.y,
                w: global.w,
                h: global.h,
            };
            if obj == "desk" && info.desk_id.is_none() {
                info.desk_id = Some(id.to_string());
                info.desk_rect_local = Some(local);
            } else if obj == "chair" && info.chair_rect_local.is_none() {
                info.chair_rect_local = Some(local);
                if let Some(seats) = seats_val {
                    if let Some(s) = seats
                        .iter()
                        .find(|s| s.get("objectId").and_then(|v| v.as_str()) == Some(id))
                    {
                        let sx = s.get("standX").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        let sy = s.get("standY").and_then(|v| v.as_f64()).unwrap_or(0.0);
                        info.chair_stand_local = Some((sx - room.x, sy - room.y));
                    }
                }
            } else if obj == "plant_small" && info.plant_rect_local.is_none() {
                info.plant_rect_global = Some(global);
                info.plant_rect_local = Some(local);
            } else if surface == "wall" && info.wall_art_rect_local.is_none() {
                info.wall_art_rect_local = Some(local);
            } else if surface == "tabletop" && !id.is_empty() {
                info.tabletop_ids.insert(id.to_string());
            }
        }
        out.insert(room.id.clone(), info);
    }
    out
}

pub(super) fn load_initial_fixtures_json(db: &Db) -> Option<String> {
    if let Ok(Some(row)) = db.load_active_map() {
        return Some(row.fixtures_json);
    }
    for candidate in [
        "maps/layout-fixtures.json",
        "../maps/layout-fixtures.json",
        "../../maps/layout-fixtures.json",
    ] {
        if let Ok(text) = std::fs::read_to_string(candidate) {
            return Some(text);
        }
    }
    None
}

struct ValidatedDecor {
    solids_global: Vec<Wall>,
    removed_base_solids: Vec<Wall>,
    seats: HashMap<String, SeatPoint>,
}

fn validate_pod_decor(
    room: &Room,
    base: &PodBaseInfo,
    decor: &PodDecorDoc,
    prior_solids: &[Wall],
    participants_in_pod: &[(f64, f64)],
) -> Result<ValidatedDecor, ErrorPayload> {
    let cat = decor_catalog();
    let encoded_len = serde_json::to_vec(decor)
        .map(|b| b.len())
        .unwrap_or(usize::MAX);
    if encoded_len > POD_DECOR_MAX_BYTES {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_TOO_LARGE));
    }
    if decor.v != 1 {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    if let Some(theme) = decor.floor_theme.as_deref() {
        if !cat.floor_themes.contains(theme) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    if let Some(accent) = decor.base_chair_accent.as_deref() {
        if !cat.accent_keys.contains(accent) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    if let Some(variant) = decor.base_plant_variant.as_deref() {
        if !cat.plant_variants.contains(variant) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    if decor.hidden_base_props.len() > POD_DECOR_MAX_TABLETOP {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    let mut seen_hidden: HashSet<&str> = HashSet::new();
    for id in &decor.hidden_base_props {
        if !valid_id(id)
            || !seen_hidden.insert(id.as_str())
            || !base.tabletop_ids.contains(id.as_str())
        {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }

    let bounds = pod_bounds(room);
    if let Some(rug) = &decor.rug {
        if !cat.rug_patterns.contains(&rug.pattern)
            || !cat.floor_themes.contains(&rug.theme)
            || !rug.x.is_finite()
            || !rug.y.is_finite()
            || !rug.w.is_finite()
            || !rug.h.is_finite()
            || rug.w < cat.rug_min_w
            || rug.h < cat.rug_min_h
        {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        let r = Wall {
            x: rug.x,
            y: rug.y,
            w: rug.w,
            h: rug.h,
        };
        if !rect_inside(r, bounds.floor) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }

    if decor.wall.len() > POD_DECOR_MAX_WALL
        || decor.ground.len() > POD_DECOR_MAX_GROUND
        || decor.tabletop.len() > POD_DECOR_MAX_TABLETOP
    {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }

    let mut seen_ids: HashSet<&str> = HashSet::new();
    let north_gaps = north_door_gaps(room);
    let mut wall_rects: Vec<Wall> = Vec::new();
    if !decor.hide_base_wall_art {
        if let Some(base_wall) = base.wall_art_rect_local {
            wall_rects.push(base_wall);
        }
    }
    for item in &decor.wall {
        validate_wall_item(
            item,
            cat,
            &bounds,
            &north_gaps,
            &mut seen_ids,
            &mut wall_rects,
        )?;
    }

    let keep_outs = door_keep_outs(room, &bounds);
    let mut removed_base_solids = Vec::new();
    let mut fixed_solids_local = Vec::new();
    if let Some(desk) = base.desk_rect_local {
        fixed_solids_local.push(desk);
    }
    if decor.hide_base_plant {
        if let Some(plant_global) = base.plant_rect_global {
            removed_base_solids.push(plant_global);
        }
    } else if let Some(plant_local) = base.plant_rect_local {
        fixed_solids_local.push(plant_local);
    }

    let mut custom_solids_local: Vec<Wall> = Vec::new();
    let mut custom_solids_global: Vec<Wall> = Vec::new();
    let mut placed_supports: HashMap<&str, (f64, f64, usize)> = HashMap::new();
    if let (Some(desk_id), Some(desk_rect)) = (base.desk_id.as_deref(), base.desk_rect_local) {
        placed_supports.insert(
            desk_id,
            (desk_rect.w, desk_rect.h, POD_DECOR_MAX_DESK_ITEMS),
        );
    }
    let mut seats: HashMap<String, SeatPoint> = HashMap::new();
    let mut bfs_targets: Vec<(f64, f64)> = Vec::new();
    if let Some(stand) = base.chair_stand_local {
        bfs_targets.push(stand);
    }
    let mut seat_rects_local: Vec<Wall> = Vec::new();

    for item in &decor.ground {
        if !valid_id(&item.id) || !seen_ids.insert(item.id.as_str()) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        if !item.x.is_finite() || !item.y.is_finite() {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        let Some(spec) = cat.objects.get(&item.object) else {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        };
        if spec.surface != "ground" {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        if let Some(v) = item.variant.as_deref() {
            if !spec.variants.contains(v) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
        }
        if let Some(a) = item.accent.as_deref() {
            if !spec.accents.contains(a) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
        }
        if let Some(f) = item.facing.as_deref() {
            if !spec.allows_facing || !valid_facing(f) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
        }
        let (w, h) = oriented_size(spec, item.facing.as_deref());
        let rect = Wall {
            x: item.x - w / 2.0,
            y: item.y - h / 2.0,
            w,
            h,
        };
        if !rect_inside(rect, bounds.floor) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        if fixed_solids_local.iter().any(|s| rects_overlap(rect, *s))
            || custom_solids_local.iter().any(|s| rects_overlap(rect, *s))
        {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        if spec.solid {
            if keep_outs.iter().any(|k| rects_overlap(rect, *k))
                || seat_rects_local.iter().any(|s| rects_overlap(rect, *s))
            {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
            if let Some(chair) = base.chair_rect_local {
                if rects_overlap(rect, chair) {
                    return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
                }
            }
            let global = Wall {
                x: room.x + rect.x,
                y: room.y + rect.y,
                w: rect.w,
                h: rect.h,
            };
            let is_existing = prior_solids.iter().any(|p| same_rect(*p, global));
            if !is_existing
                && participants_in_pod.iter().any(|&(px, py)| {
                    circle_overlaps_rect(px, py, COLLIDER, global.x, global.y, global.w, global.h)
                })
            {
                return Err(err(ERR_POD_DECOR_OCCUPIED, MSG_POD_DECOR_OCCUPIED));
            }
            custom_solids_local.push(rect);
            custom_solids_global.push(global);
            if spec.supports_tabletop {
                placed_supports.insert(item.id.as_str(), (w, h, POD_DECOR_MAX_SIDE_ITEMS));
            }
        } else {
            if seat_rects_local.iter().any(|s| rects_overlap(rect, *s)) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
            if let Some(chair) = base.chair_rect_local {
                if rects_overlap(rect, chair) {
                    return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
                }
            }
            seat_rects_local.push(rect);
            if !spec.seats.is_empty() {
                let item_seats = build_item_seats(&room.id, room, item, spec);
                for sp in item_seats.values() {
                    bfs_targets.push((sp.stand_x - room.x, sp.stand_y - room.y));
                }
                seats.extend(item_seats);
            }
        }
    }

    let mut support_counts: HashMap<&str, usize> = HashMap::new();
    for item in &decor.tabletop {
        validate_tabletop_item(
            item,
            cat,
            &placed_supports,
            &mut support_counts,
            &mut seen_ids,
        )?;
    }

    // Local BFS reachability only needs to run when custom solids exist or a
    // new seat stand point is added.
    if !custom_solids_local.is_empty() || !seats.is_empty() {
        let mut all_solids_local = fixed_solids_local;
        all_solids_local.extend_from_slice(&custom_solids_local);
        if !bfs_reachable(room, &bounds, &all_solids_local, &bfs_targets) {
            return Err(err(ERR_POD_DECOR_BLOCKED_PATH, MSG_POD_DECOR_BLOCKED_PATH));
        }
    }

    Ok(ValidatedDecor {
        solids_global: custom_solids_global,
        removed_base_solids,
        seats,
    })
}

fn validate_wall_item<'a>(
    item: &'a PodWallItemWire,
    cat: &PodDecorCatalog,
    bounds: &PodBounds,
    north_gaps: &[(f64, f64)],
    seen_ids: &mut HashSet<&'a str>,
    wall_rects: &mut Vec<Wall>,
) -> Result<(), ErrorPayload> {
    if !valid_id(&item.id) || !seen_ids.insert(item.id.as_str()) {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    if !item.x.is_finite() || !item.y.is_finite() {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    let Some(spec) = cat.objects.get(&item.object) else {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    };
    if spec.surface != "wall" {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    if let Some(v) = item.variant.as_deref() {
        if !spec.variants.contains(v) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    let rect = Wall {
        x: item.x,
        y: item.y,
        w: spec.w,
        h: spec.h,
    };
    if !rect_inside(rect, bounds.wall) {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    for &(g0, g1) in north_gaps {
        if rect.x < g1 && rect.x + rect.w > g0 {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    if wall_rects.iter().any(|w| rects_overlap(rect, *w)) {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    wall_rects.push(rect);
    Ok(())
}

fn validate_tabletop_item<'a>(
    item: &'a PodTabletopItemWire,
    cat: &PodDecorCatalog,
    placed_supports: &HashMap<&str, (f64, f64, usize)>,
    support_counts: &mut HashMap<&'a str, usize>,
    seen_ids: &mut HashSet<&'a str>,
) -> Result<(), ErrorPayload> {
    if !valid_id(&item.id) || !seen_ids.insert(item.id.as_str()) {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    if !item.dx.is_finite() || !item.dy.is_finite() {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    let Some(spec) = cat.objects.get(&item.object) else {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    };
    if spec.surface != "tabletop" {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    if let Some(v) = item.variant.as_deref() {
        if !spec.variants.contains(v) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
    }
    let Some(&(sw, sh, cap)) = placed_supports.get(item.support.as_str()) else {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    };
    let count = support_counts.entry(item.support.as_str()).or_insert(0);
    *count += 1;
    if *count > cap {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    const EPS: f64 = 0.01;
    if item.dx.abs() + spec.w / 2.0 > sw / 2.0 + EPS
        || item.dy.abs() + spec.h / 2.0 > sh / 2.0 + EPS
    {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    Ok(())
}

impl SpaceInner {
    pub(super) fn load_pod_decor_from_db(&mut self) {
        let rows = match self.db.load_pod_decor() {
            Ok(rows) => rows,
            Err(e) => {
                tracing::error!(err = %e, "load pod_decor failed");
                return;
            }
        };
        for row in rows {
            let Some(room) = self
                .map
                .rooms
                .iter()
                .find(|r| r.id == row.region_id && r.kind == "pod")
                .cloned()
            else {
                continue;
            };
            let Ok(decor) = serde_json::from_str::<PodDecorDoc>(&row.decor_json) else {
                tracing::warn!(region = %row.region_id, "skipping unreadable pod_decor row");
                continue;
            };
            let base = self
                .pod_base_info
                .get(&row.region_id)
                .cloned()
                .unwrap_or_default();
            match validate_pod_decor(&room, &base, &decor, &[], &[]) {
                Ok(validated) => {
                    self.pod_decor.insert(
                        row.region_id.clone(),
                        PodDecorState {
                            rev: row.revision,
                            decor,
                            solids_global: validated.solids_global,
                            removed_base_solids: validated.removed_base_solids,
                            seats: validated.seats,
                        },
                    );
                }
                Err(e) => {
                    tracing::warn!(region = %row.region_id, code = %e.code, "skipping invalid persisted pod_decor row");
                }
            }
        }
        self.rebuild_pod_decor_indexes();
    }

    pub(super) fn rebuild_pod_decor_indexes(&mut self) {
        self.pod_decor_solids.clear();
        self.pod_decor_removed_solids.clear();
        self.pod_decor_seats.clear();
        for state in self.pod_decor.values() {
            self.pod_decor_solids
                .extend_from_slice(&state.solids_global);
            self.pod_decor_removed_solids
                .extend_from_slice(&state.removed_base_solids);
            for (k, v) in &state.seats {
                self.pod_decor_seats.insert(k.clone(), v.clone());
            }
        }
    }

    pub(super) fn effective_seat(&self, id: &str) -> Option<&SeatPoint> {
        self.map.seat(id).or_else(|| self.pod_decor_seats.get(id))
    }

    pub(super) fn pod_decor_sync_payload(&self) -> PodDecorSyncPayload {
        let mut pods: Vec<PodDecorEntryWire> = self
            .pod_decor
            .iter()
            .map(|(region, state)| PodDecorEntryWire {
                region: region.clone(),
                rev: state.rev,
                decor: state.decor.clone(),
            })
            .collect();
        pods.sort_by(|a, b| a.region.cmp(&b.region));
        PodDecorSyncPayload { pods }
    }

    fn send_pod_decor_snapshot(&self, recipient_id: &str, region: &str) {
        let payload = match self.pod_decor.get(region) {
            Some(state) => PodDecorPayload {
                region: region.to_string(),
                rev: state.rev,
                decor: Some(state.decor.clone()),
            },
            None => PodDecorPayload {
                region: region.to_string(),
                rev: 0,
                decor: None,
            },
        };
        if let Some(p) = self.participants.get(recipient_id) {
            p.frame(FrameKind::PodDecor, &payload);
        }
    }

    fn broadcast_pod_decor(&self, payload: &PodDecorPayload) {
        let frame = encode_frame(FrameKind::PodDecor, payload);
        for p in self.participants.values() {
            p.enqueue_event(OutEvent::Frame(frame.clone()), OutPriority::Protected);
        }
    }

    fn authorize_pod_decor_owner(
        &mut self,
        id: &str,
        region: &str,
        now: u64,
    ) -> Result<(String, Room), ErrorPayload> {
        let (username, is_guest) = {
            let Some(me) = self.participants.get(id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (me.username.clone(), me.is_guest)
        };
        if is_guest {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_CLAIM));
        }
        let Some(room) = self
            .map
            .rooms
            .iter()
            .find(|r| r.id == region && r.kind == "pod")
            .cloned()
        else {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        };
        let Some(claim) = self.claims.get(region) else {
            return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_NOT_CLAIMED));
        };
        if claim.username != username {
            return Err(err(ERR_POD_NOT_OWNED, MSG_POD_DECOR_NOT_OWNED));
        }
        let p = self.participants.get_mut(id).unwrap();
        if !Self::rate_ok(now, POD_DECOR_WINDOW_MS, POD_DECOR_RATE, &mut p.decor_ops) {
            return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_POD_DECOR));
        }
        Ok((username, room))
    }

    fn unseat_invalid_pod_occupants(&mut self, region: &str) {
        let valid_seats: HashSet<String> = self
            .pod_decor
            .get(region)
            .map(|s| s.seats.keys().cloned().collect())
            .unwrap_or_default();
        let prefix = format!("pd_{region}_");
        for p in self.participants.values_mut() {
            if p.seat.starts_with(&prefix) && !valid_seats.contains(&p.seat) {
                p.seat.clear();
                p.dirty = true;
                p.state_dirty = true;
            }
        }
    }

    pub(super) fn handle_pod_decor_set(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let req: PodDecorSetPayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_POD_DECOR_SET))?;
        let (username, room) = self.authorize_pod_decor_owner(&id, &req.region, now)?;
        let current_rev = self.pod_decor.get(&req.region).map(|s| s.rev).unwrap_or(0);
        if req.expected_rev != current_rev {
            self.send_pod_decor_snapshot(&id, &req.region);
            return Err(err(ERR_POD_DECOR_CONFLICT, MSG_POD_DECOR_CONFLICT));
        }
        let base = self
            .pod_base_info
            .get(&req.region)
            .cloned()
            .unwrap_or_default();
        let prior_solids = self
            .pod_decor
            .get(&req.region)
            .map(|s| s.solids_global.clone())
            .unwrap_or_default();
        let participants_in_pod: Vec<(f64, f64)> = self
            .participants
            .values()
            .filter(|p| {
                self.map.region_of(p.x, p.y).map(|r| r.id.as_str()) == Some(req.region.as_str())
            })
            .map(|p| (p.x, p.y))
            .collect();
        let validated = match validate_pod_decor(
            &room,
            &base,
            &req.decor,
            &prior_solids,
            &participants_in_pod,
        ) {
            Ok(v) => v,
            Err(e) => {
                self.send_pod_decor_snapshot(&id, &req.region);
                return Err(e);
            }
        };
        let next_rev = current_rev.saturating_add(1);
        let decor_json = serde_json::to_string(&req.decor)
            .map_err(|_| err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID))?;
        let row = PodDecorRow {
            region_id: req.region.clone(),
            updated_by: username.clone(),
            revision: next_rev,
            decor_json,
            updated_at: crate::db::now_secs(),
        };
        self.pod_decor.insert(
            req.region.clone(),
            PodDecorState {
                rev: next_rev,
                decor: req.decor.clone(),
                solids_global: validated.solids_global,
                removed_base_solids: validated.removed_base_solids,
                seats: validated.seats,
            },
        );
        self.rebuild_pod_decor_indexes();
        self.unseat_invalid_pod_occupants(&req.region);
        self.pending_pod_decor
            .push(PendingPodDecorWrite::Upsert(row));
        let broadcast = PodDecorPayload {
            region: req.region,
            rev: next_rev,
            decor: Some(req.decor),
        };
        self.broadcast_pod_decor(&broadcast);
        Ok(())
    }

    pub(super) fn handle_pod_decor_reset(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let req: PodDecorResetPayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_POD_DECOR_RESET))?;
        let (_username, _room) = self.authorize_pod_decor_owner(&id, &req.region, now)?;
        let current_rev = self.pod_decor.get(&req.region).map(|s| s.rev).unwrap_or(0);
        if let Some(expected) = req.expected_rev {
            if expected != current_rev {
                self.send_pod_decor_snapshot(&id, &req.region);
                return Err(err(ERR_POD_DECOR_CONFLICT, MSG_POD_DECOR_CONFLICT));
            }
        }
        if self.pod_decor.remove(&req.region).is_none() {
            return Ok(());
        }
        let next_rev = current_rev.saturating_add(1);
        self.rebuild_pod_decor_indexes();
        self.unseat_invalid_pod_occupants(&req.region);
        self.pending_pod_decor
            .push(PendingPodDecorWrite::Delete(req.region.clone()));
        let broadcast = PodDecorPayload {
            region: req.region,
            rev: next_rev,
            decor: None,
        };
        self.broadcast_pod_decor(&broadcast);
        Ok(())
    }

    /// Revalidate or prune all pod decor rows after a Keeper map publish.
    pub(super) fn reconcile_pod_decor_for_map(&mut self) {
        let regions: Vec<String> = self.pod_decor.keys().cloned().collect();
        let mut changed_broadcasts: Vec<PodDecorPayload> = Vec::new();
        for region in regions {
            let Some(room) = self
                .map
                .rooms
                .iter()
                .find(|r| r.id == region && r.kind == "pod")
                .cloned()
            else {
                self.pod_decor.remove(&region);
                self.pending_pod_decor
                    .push(PendingPodDecorWrite::Delete(region.clone()));
                changed_broadcasts.push(PodDecorPayload {
                    region,
                    rev: 0,
                    decor: None,
                });
                continue;
            };
            let base = self.pod_base_info.get(&region).cloned().unwrap_or_default();
            let current = self.pod_decor.get(&region).cloned().unwrap();
            if let Ok(validated) = validate_pod_decor(&room, &base, &current.decor, &[], &[]) {
                if let Some(entry) = self.pod_decor.get_mut(&region) {
                    entry.solids_global = validated.solids_global;
                    entry.removed_base_solids = validated.removed_base_solids;
                    entry.seats = validated.seats;
                }
                continue;
            }
            let next_rev = current.rev.saturating_add(1);
            self.pod_decor.remove(&region);
            self.pending_pod_decor
                .push(PendingPodDecorWrite::Delete(region.clone()));
            changed_broadcasts.push(PodDecorPayload {
                region,
                rev: next_rev,
                decor: None,
            });
        }
        self.rebuild_pod_decor_indexes();
        for payload in &changed_broadcasts {
            self.unseat_invalid_pod_occupants(&payload.region);
            self.broadcast_pod_decor(payload);
        }
    }
}

#[cfg(test)]
pub(super) fn validate_pod_decor_for_test(
    room: &Room,
    base: &PodBaseInfo,
    decor: &PodDecorDoc,
) -> Result<(), ErrorPayload> {
    validate_pod_decor(room, base, decor, &[], &[]).map(|_| ())
}
