//! Per-pod live decoration overlay.
//!
//! Ownership is strictly separate from `MapDoc`: only the Home pod's current
//! owner may edit or reset its decor, while the decor itself persists across
//! release and ban (cleared only on explicit owner reset or when a Keeper map
//! edit removes the pod room). Bounds and desk support envelopes are derived
//! from the physical `Room` rect (never `Region`).

use std::collections::{HashMap, HashSet};

use super::*;
use crate::db::PodDecorRow;
use crate::domain::collision::circle_overlaps_rect;
use crate::domain::generated_layout_rules as rules;
use crate::map::{Room, SeatPoint, Wall};
use crate::protocol::{
    PodDecorDoc, PodDecorPayload, PodDecorResetPayload, PodDecorSetPayload, PodDecorSyncPayload,
    PodGroundItemWire, PodTabletopItemWire, PodWallItemWire,
};
use voffice_contract::{
    derive_seat_anchor, pod_decor_catalog, DecorObjectSpec, PodDecorCatalogDef,
};

const WALL_BAND_PAD: f64 = 2.0;
const POD_DECOR_MAX_GROUND: usize = limits::POD_DECOR_MAX_GROUND;
const POD_DECOR_MAX_WALL: usize = limits::POD_DECOR_MAX_WALL;
const POD_DECOR_MAX_TABLETOP: usize = limits::POD_DECOR_MAX_TABLETOP;
const POD_DECOR_MAX_DESK_ITEMS: usize = limits::POD_DECOR_MAX_DESK_ITEMS;
const POD_DECOR_MAX_SIDE_ITEMS: usize = limits::POD_DECOR_MAX_SIDE_ITEMS;
const POD_DECOR_MAX_BYTES: usize = limits::POD_DECOR_MAX_BYTES;
const POD_DECOR_ID_MAX: usize = limits::POD_DECOR_ID_MAX;
const POD_DECOR_WINDOW_MS: u64 = limits::POD_DECOR_WINDOW_MS;
const POD_DECOR_RATE: usize = limits::POD_DECOR_RATE;

pub(super) fn decor_catalog() -> &'static PodDecorCatalogDef {
    pod_decor_catalog()
}

/// Base furniture geometry extracted from `layout-fixtures.json` per pod so
/// server validation stays synchronized with the active map without modifying
/// `maps/office.json`.
#[derive(Debug, Clone, Default)]
pub(super) struct PodBaseInfo {
    pub(super) desk_id: Option<String>,
    pub(super) desk_rect_global: Option<Wall>,
    pub(super) desk_rect_local: Option<Wall>,
    pub(super) desk_facing: Option<String>,
    pub(super) chair_rect_local: Option<Wall>,
    pub(super) chair_stand_local: Option<(f64, f64)>,
    pub(super) chair_seat_id: Option<String>,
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
    pub(super) removed_seat_ids: Vec<String>,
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
}

fn pod_south_floor_extension(room: &Room, map: &MapDoc) -> f64 {
    let wt = map.wall_thickness.max(0.0);
    let inner_north = map
        .bars
        .iter()
        .map(|b| b.y + b.h)
        .fold(f64::INFINITY, f64::min);
    let inner_south = if map.bars.is_empty() {
        f64::INFINITY
    } else {
        map.bars
            .iter()
            .filter(|b| b.y > inner_north)
            .map(|b| b.y)
            .fold(f64::NEG_INFINITY, f64::max)
    };
    let (_, r_bottom) = crate::map::walkable_room_region_bounds(room, &map.rooms, wt, inner_south);
    (r_bottom - (room.y + room.h)).max(0.0).round()
}

fn pod_bounds(room: &Room, map: &MapDoc) -> PodBounds {
    let nf = MapDoc::north_face_height(room);
    let sw = rules::SIDE_WALL_WIDTH;
    let south_ext = pod_south_floor_extension(room, map);
    PodBounds {
        floor: Wall {
            x: sw,
            y: nf,
            w: (room.w - 2.0 * sw).max(0.0),
            h: (room.h + south_ext - nf).max(0.0),
        },
        wall: Wall {
            x: WALL_BAND_PAD,
            y: WALL_BAND_PAD,
            w: (room.w - 2.0 * WALL_BAND_PAD).max(0.0),
            h: (nf - 2.0 * WALL_BAND_PAD).max(0.0),
        },
    }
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

/// Prefix custom seat IDs with `pd_{region}_{item}-` and truncate to
/// `SEAT_ID_MAX` so dynamic seats stay disjoint from base map seat IDs.
fn build_item_seats(
    region_id: &str,
    room: &Room,
    item: &PodGroundItemWire,
    spec: &DecorObjectSpec,
) -> HashMap<String, SeatPoint> {
    let mut out = HashMap::new();
    let facing = item.facing.as_deref().unwrap_or("south");
    for s in &spec.seats {
        let suffix = s
            .suffix
            .as_deref()
            .filter(|v| !v.is_empty())
            .unwrap_or("seat");
        let raw_id = format!("pd_{region_id}_{}-{suffix}", item.id);
        let seat_id: String = raw_id.chars().take(SEAT_ID_MAX).collect();
        let derived = derive_seat_anchor(room.x + item.x, room.y + item.y, facing, s, true);
        out.insert(
            seat_id.clone(),
            SeatPoint {
                id: seat_id,
                sx: derived.sx,
                sy: derived.sy,
                stand_x: derived.stand_x,
                stand_y: derived.stand_y,
                facing: facing.to_string(),
            },
        );
    }
    out
}

/// Extract per-pod base prop rectangles/anchors and bookable desk IDs from
/// `layout-fixtures.json` in a single pass.
pub(super) fn parse_fixtures_metadata(
    map: &MapDoc,
    fixtures_json: &str,
) -> (HashMap<String, PodBaseInfo>, HashSet<String>) {
    let mut out: HashMap<String, PodBaseInfo> = HashMap::new();
    let mut desks: HashSet<String> = HashSet::new();
    let Ok(val) = serde_json::from_str::<serde_json::Value>(fixtures_json) else {
        return (out, desks);
    };
    let Some(props) = val.get("props").and_then(|v| v.as_array()) else {
        return (out, desks);
    };
    for p in props {
        if p.get("object").and_then(|v| v.as_str()) == Some("desk") {
            if let Some(id) = p
                .get("id")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                desks.insert(id.to_string());
            }
        }
    }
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
                info.desk_rect_global = Some(global);
                info.desk_rect_local = Some(local);
                info.desk_facing = p.get("facing").and_then(|v| v.as_str()).map(str::to_string);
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
                        if let Some(seat_id) = s.get("id").and_then(|v| v.as_str()) {
                            info.chair_seat_id = Some(seat_id.to_string());
                        }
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
    (out, desks)
}

pub(super) struct ValidatedDecor {
    pub(super) solids_global: Vec<Wall>,
    pub(super) removed_base_solids: Vec<Wall>,
    pub(super) removed_seat_ids: Vec<String>,
    pub(super) seats: HashMap<String, SeatPoint>,
}

pub(super) fn validate_pod_decor(
    map: &MapDoc,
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
    if let Some(facing) = decor.base_desk_facing.as_deref() {
        if !valid_facing(facing) {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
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
    if let Some(style) = decor.base_desk_style.as_deref() {
        if !cat.accent_keys.contains(style) {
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

    let bounds = pod_bounds(room, map);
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
    let mut wall_rects: Vec<Wall> = Vec::new();
    if !decor.hide_base_wall_art {
        if let Some(base_wall) = base.wall_art_rect_local {
            wall_rects.push(base_wall);
        }
    }
    for item in &decor.wall {
        validate_wall_item(item, cat, &bounds, &mut seen_ids, &mut wall_rects)?;
    }
    let mut removed_base_solids = Vec::new();
    let mut removed_seat_ids = Vec::new();
    if decor.hide_base_chair {
        if let Some(seat_id) = base.chair_seat_id.as_deref() {
            removed_seat_ids.push(seat_id.to_string());
        }
    }
    let chair_rect_local = if decor.hide_base_chair {
        None
    } else {
        base.chair_rect_local
    };
    let mut fixed_solids_local = Vec::new();
    let mut custom_solids_local: Vec<Wall> = Vec::new();
    let mut custom_solids_global: Vec<Wall> = Vec::new();
    if decor.hide_base_plant {
        if let Some(plant_global) = base.plant_rect_global {
            removed_base_solids.push(plant_global);
        }
    } else if let Some(plant_local) = base.plant_rect_local {
        fixed_solids_local.push(plant_local);
    }

    // Shifting or rotating the base desk projects a removal of
    // `base_desk_global` plus a dynamic solid at the effective desk rect while
    // leaving `base.desk_id` unchanged so tabletop props stay attached.
    let base_desk_facing = base.desk_facing.as_deref().unwrap_or("south");
    let desk_facing = decor
        .base_desk_facing
        .as_deref()
        .unwrap_or(base_desk_facing);
    let desk_quarter_turn = matches!(desk_facing, "east" | "west");
    let desk_facing_changed = desk_facing != base_desk_facing;
    if decor.base_desk_pos.is_some() || desk_facing_changed {
        let (Some(base_desk_local), Some(base_desk_global)) =
            (base.desk_rect_local, base.desk_rect_global)
        else {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        };
        let desk_w = if desk_quarter_turn {
            base_desk_local.h
        } else {
            base_desk_local.w
        };
        let desk_h = if desk_quarter_turn {
            base_desk_local.w
        } else {
            base_desk_local.h
        };
        let (cx, cy) = match decor.base_desk_pos.as_ref() {
            Some(pos) => {
                if !pos.x.is_finite() || !pos.y.is_finite() {
                    return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
                }
                (pos.x, pos.y)
            }
            None => (
                base_desk_local.x + base_desk_local.w / 2.0,
                base_desk_local.y + base_desk_local.h / 2.0,
            ),
        };
        let moved_local = Wall {
            x: cx - desk_w / 2.0,
            y: cy - desk_h / 2.0,
            w: desk_w,
            h: desk_h,
        };
        if !rect_inside(moved_local, bounds.floor)
            || fixed_solids_local
                .iter()
                .any(|s| rects_overlap(moved_local, *s))
            || chair_rect_local.is_some_and(|c| rects_overlap(moved_local, c))
        {
            return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
        }
        let moved_global = Wall {
            x: room.x + moved_local.x,
            y: room.y + moved_local.y,
            w: moved_local.w,
            h: moved_local.h,
        };
        if !same_rect(moved_global, base_desk_global) {
            // Unchanged solids skip occupant overlap so editing unrelated decor
            // does not fail while someone stands beside the already-placed desk.
            let is_existing = prior_solids.iter().any(|p| same_rect(*p, moved_global));
            if !is_existing
                && participants_in_pod.iter().any(|&(px, py)| {
                    circle_overlaps_rect(
                        px,
                        py,
                        COLLIDER,
                        moved_global.x,
                        moved_global.y,
                        moved_global.w,
                        moved_global.h,
                    )
                })
            {
                return Err(err(ERR_POD_DECOR_OCCUPIED, MSG_POD_DECOR_OCCUPIED));
            }
            removed_base_solids.push(base_desk_global);
            custom_solids_global.push(moved_global);
        }
        fixed_solids_local.push(moved_local);
    } else if let Some(desk) = base.desk_rect_local {
        fixed_solids_local.push(desk);
    }
    let mut placed_supports: HashMap<&str, (f64, f64, usize, bool)> = HashMap::new();
    // Preserve the base desk ID and dimensions after shifting/rotating so
    // tabletop props referenced by `support == desk_id` stay attached.
    if let (Some(desk_id), Some(desk_rect)) = (base.desk_id.as_deref(), base.desk_rect_local) {
        let (dw, dh) = if desk_quarter_turn {
            (desk_rect.h, desk_rect.w)
        } else {
            (desk_rect.w, desk_rect.h)
        };
        placed_supports.insert(
            desk_id,
            (dw, dh, POD_DECOR_MAX_DESK_ITEMS, desk_quarter_turn),
        );
    }
    let mut seats: HashMap<String, SeatPoint> = HashMap::new();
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
            if seat_rects_local.iter().any(|s| rects_overlap(rect, *s)) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
            if let Some(chair) = chair_rect_local {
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
            // Same unchanged-solid exemption as the moved base desk above.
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
                placed_supports.insert(
                    item.id.as_str(),
                    (
                        w,
                        h,
                        POD_DECOR_MAX_SIDE_ITEMS,
                        item_quarter_turn(spec, item.facing.as_deref()),
                    ),
                );
            }
        } else {
            if seat_rects_local.iter().any(|s| rects_overlap(rect, *s)) {
                return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
            }
            if let Some(chair) = chair_rect_local {
                if rects_overlap(rect, chair) {
                    return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
                }
            }
            seat_rects_local.push(rect);
            if !spec.seats.is_empty() {
                let item_seats = build_item_seats(&room.id, room, item, spec);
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

    Ok(ValidatedDecor {
        solids_global: custom_solids_global,
        removed_base_solids,
        removed_seat_ids,
        seats,
    })
}

fn validate_wall_item<'a>(
    item: &'a PodWallItemWire,
    cat: &PodDecorCatalogDef,
    bounds: &PodBounds,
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
    if wall_rects.iter().any(|w| rects_overlap(rect, *w)) {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    wall_rects.push(rect);
    Ok(())
}

fn item_quarter_turn(spec: &DecorObjectSpec, facing: Option<&str>) -> bool {
    spec.footprint_rotates && matches!(facing, Some("east") | Some("west"))
}

fn validate_tabletop_item<'a>(
    item: &'a PodTabletopItemWire,
    cat: &PodDecorCatalogDef,
    placed_supports: &HashMap<&str, (f64, f64, usize, bool)>,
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
    let Some(&(sw, sh, cap, quarter_turn)) = placed_supports.get(item.support.as_str()) else {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    };
    let count = support_counts.entry(item.support.as_str()).or_insert(0);
    *count += 1;
    if *count > cap {
        return Err(err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID));
    }
    const EPS: f64 = 0.01;
    let (iw, ih) = if quarter_turn {
        (spec.h, spec.w)
    } else {
        (spec.w, spec.h)
    };
    if item.dx.abs() + iw / 2.0 > sw / 2.0 + EPS || item.dy.abs() + ih / 2.0 > sh / 2.0 + EPS {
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
        self.world.load_pod_decor_rows(rows);
    }

    pub(super) fn pod_decor_sync_payload(&self) -> PodDecorSyncPayload {
        self.world.pod_decor_sync_payload()
    }

    fn send_pod_decor_snapshot(&self, recipient_id: &str, region: &str) {
        let payload = self.world.pod_decor_snapshot(region);
        if let Some(p) = self.participants.get(recipient_id) {
            p.frame(FrameKind::PodDecor, &payload);
        }
    }

    pub(super) fn broadcast_pod_decor(&self, payload: &PodDecorPayload) {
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
    ) -> Result<String, ErrorPayload> {
        let (username, is_guest) = {
            let Some(me) = self.participants.get(id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (me.username.clone(), me.is_guest)
        };
        if is_guest {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_CLAIM));
        }
        if self.world.pod_room(region).is_none() {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        }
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
        Ok(username)
    }

    pub(super) fn unseat_invalid_pod_occupants(&mut self, region: &str) {
        let valid_seats = self.world.valid_pod_seat_ids(region);
        let prefix = format!("pd_{region}_");
        let stale: std::collections::HashSet<String> = self
            .participants
            .iter()
            .filter(|(_, p)| !p.seat.is_empty() && self.world.seat(&p.seat).is_none())
            .map(|(id, _)| id.clone())
            .collect();
        for (id, p) in self.participants.iter_mut() {
            if stale.contains(id) || (p.seat.starts_with(&prefix) && !valid_seats.contains(&p.seat))
            {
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
        let username = self.authorize_pod_decor_owner(&id, &req.region, now)?;
        let participants_in_pod: Vec<(f64, f64)> = self
            .participants
            .values()
            .filter(|p| {
                self.world.region_of(p.x, p.y).map(|r| r.id.as_str()) == Some(req.region.as_str())
            })
            .map(|p| (p.x, p.y))
            .collect();
        let mutation = match self.world.apply_pod_decor(
            &req.region,
            &username,
            req.expected_rev,
            req.decor,
            &participants_in_pod,
        ) {
            Ok(m) => m,
            Err(e) => {
                self.send_pod_decor_snapshot(&id, &req.region);
                return Err(e);
            }
        };
        self.unseat_invalid_pod_occupants(&req.region);
        self.pending_pod_decor.push(mutation.write);
        self.broadcast_pod_decor(&mutation.broadcast);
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
        let _username = self.authorize_pod_decor_owner(&id, &req.region, now)?;
        let mutation = match self.world.reset_pod_decor(&req.region, req.expected_rev) {
            Ok(Some(m)) => m,
            Ok(None) => return Ok(()),
            Err(e) => {
                self.send_pod_decor_snapshot(&id, &req.region);
                return Err(e);
            }
        };
        self.unseat_invalid_pod_occupants(&req.region);
        self.pending_pod_decor.push(mutation.write);
        self.broadcast_pod_decor(&mutation.broadcast);
        Ok(())
    }
}
