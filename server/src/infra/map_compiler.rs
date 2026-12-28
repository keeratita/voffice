//! Authoritative Rust LayoutSpec v3 compiler.
//!
//! Parses only the declarative LayoutSpec JSON (<=2 MiB), derives walls,
//! regions, solids and seat anchors from the shared contract `propCatalog`
//! (never trusting client-computed collision), audits custom maps, and emits
//! the client `MapDoc` + composition fixtures JSON. Mirrors the pure-TS
//! compiler in `client/src/map/compiler/layout.ts`.

use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

use serde::Deserialize;
use serde_json::{json, Value};

use crate::infra::map::{
    self, AuditProfile, MapDoc, Point, Region, Room, RoomDoor, SeatPoint, Size, Wall, WallSegment,
};

const CS: f64 = 16.0;
const R_CLEAR: f64 = 10.0;
const COLLIDER_R: f64 = 10.0;
const SOUTH_CUTAWAY: f64 = 40.0;
const SEAT_SQUASH: f64 = 0.68;
const MAP_MAX_DIM: f64 = 8192.0;
const MAX_ROOMS: usize = 512;
const MAX_PROPS: usize = 4000;
const MAX_REGIONS: usize = 1024;

#[path = "map_compiler_helpers.rs"]
mod helpers;
use helpers::{
    flood_fill, matching_facing, nav_component_stats, region_ids, seat_goal_cell_reachable,
    NumberFinite,
};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub severity: String,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus_rect: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entity_id: Option<String>,
}

impl Diagnostic {
    fn error(
        code: &str,
        message: impl Into<String>,
        entity: Option<String>,
        rect: Option<[f64; 4]>,
    ) -> Self {
        Self {
            severity: "error".into(),
            code: code.into(),
            message: message.into(),
            focus_rect: rect.map(|r| json!({ "x": r[0], "y": r[1], "w": r[2], "h": r[3] })),
            entity_id: entity,
        }
    }
}

pub struct CompiledMap {
    pub map_doc: MapDoc,
    pub map_doc_json: String,
    pub fixtures_json: String,
    pub spec_json: String,
    pub name: String,
    pub profile: String,
    pub revision_hint: u32,
    pub summary: Value,
}

fn push_err(
    diags: &mut Vec<Diagnostic>,
    code: &str,
    message: impl Into<String>,
    entity: Option<String>,
    rect: Option<[f64; 4]>,
) {
    diags.push(Diagnostic::error(code, message, entity, rect));
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct MetaSpec {
    map_id: String,
    revision: u32,
    name: String,
    profile: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct FrameSpec {
    margin: f64,
    thickness: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct DoorSpec {
    side: String,
    width: f64,
    offset: f64,
    connecting: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct RegionSpec {
    name: Option<String>,
    plaque: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
struct RoomSpec {
    id: String,
    kind: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    cap: u64,
    door: Option<DoorSpec>,
    #[serde(rename = "doorW")]
    door_w: f64,
    doors: Vec<DoorSpec>,
    #[serde(rename = "northFace")]
    north_face: Option<f64>,
    #[serde(rename = "openArea")]
    open_area: bool,
    region: Option<RegionSpec>,
}

impl Default for RoomSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            kind: String::new(),
            x: 0.0,
            y: 0.0,
            w: 0.0,
            h: 0.0,
            cap: 0,
            door: None,
            door_w: 0.0,
            doors: Vec::new(),
            north_face: None,
            open_area: false,
            region: None,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct RectSpec {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct OpenRegionSpec {
    id: String,
    name: String,
    plaque: String,
    rect: RectSpec,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct PropSpec {
    id: String,
    object: String,
    zone: String,
    x: Option<f64>,
    y: Option<f64>,
    facing: Option<String>,
    on: Option<String>,
    dx: f64,
    dy: f64,
    faces: Option<String>,
    accent: Option<String>,
    variant: Option<String>,
    label: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct FloorZoneSpec {
    id: String,
    zone: String,
    #[serde(rename = "roomId")]
    room_id: Option<String>,
    layer: i32,
    kind: String,
    theme: String,
    pattern: Option<String>,
    rect: RectSpec,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct ActorSpec {
    id: String,
    kind: Option<String>,
    object: Option<String>,
    name: Option<String>,
    zone: Option<String>,
    x: f64,
    y: f64,
    facing: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct StartSpec {
    id: String,
    label: Option<String>,
    x: f64,
    y: f64,
    zone: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct WallSpec {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    #[serde(rename = "northFace")]
    north_face: Option<f64>,
    doors: Vec<WallDoorSpec>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct WallDoorSpec {
    offset: f64,
    width: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct LayoutSpecV3 {
    schema: String,
    version: u32,
    name: String,
    meta: Option<MetaSpec>,
    size: Size,
    #[serde(rename = "wallThickness")]
    wall_thickness: f64,
    frame: Option<FrameSpec>,
    bars: Option<Vec<Wall>>,
    rooms: Vec<RoomSpec>,
    #[serde(alias = "openRegions")]
    open_regions: Vec<OpenRegionSpec>,
    props: Vec<PropSpec>,
    #[serde(alias = "floorZones")]
    floor_zones: Vec<FloorZoneSpec>,
    spawn: Option<StartSpec>,
    starts: Vec<StartSpec>,
    walls: Vec<WallSpec>,
    actors: Vec<ActorSpec>,
    #[serde(default)]
    portals: Vec<Value>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct SeatSurfaceDef {
    dy: f64,
    z: f64,
    backrest: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct SeatSlotDef {
    suffix: Option<String>,
    label: Option<String>,
    category: Option<String>,
    dx: f64,
    dy: f64,
    #[serde(rename = "sitDX")]
    sit_dx: Option<f64>,
    #[serde(rename = "sitDY")]
    sit_dy: Option<f64>,
    #[serde(rename = "sitZ")]
    sit_z: Option<f64>,
    #[serde(rename = "standDistance")]
    stand_distance: Option<f64>,
    #[serde(rename = "standMode")]
    stand_mode: Option<String>,
    #[serde(rename = "hitR")]
    hit_r: Option<f64>,
    #[serde(rename = "sitR")]
    sit_r: Option<f64>,
    #[serde(rename = "seatSurface")]
    seat_surface: Option<SeatSurfaceDef>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct FootprintDef {
    w: f64,
    h: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
struct CatalogEntry {
    surface: String,
    solid: Option<bool>,
    footprint: Option<FootprintDef>,
    #[serde(rename = "footprintRotates")]
    footprint_rotates: bool,
    seats: Vec<SeatSlotDef>,
    label: Option<String>,
}

#[derive(Debug, Clone)]
struct SeatOut {
    value: Value,
    id: String,
    stand_x: f64,
    stand_y: f64,
}

#[derive(Debug, Clone)]
struct PropOut {
    id: String,
    object: String,
    zone: String,
    surface: String,
    support: Option<String>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rect: [f64; 4],
    yaw: f64,
    facing: String,
    lift: i32,
    layer: Option<String>,
    solid: bool,
    label: Option<String>,
    variant: Option<String>,
    accent: Option<String>,
}

impl PropOut {
    fn to_value(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("id".into(), json!(self.id));
        obj.insert("object".into(), json!(self.object));
        obj.insert("zone".into(), json!(self.zone));
        obj.insert("surface".into(), json!(self.surface));
        if let Some(s) = &self.support {
            obj.insert("support".into(), json!(s));
        }
        obj.insert("x".into(), json!(self.x));
        obj.insert("y".into(), json!(self.y));
        obj.insert("w".into(), json!(self.w));
        obj.insert("h".into(), json!(self.h));
        obj.insert(
            "rect".into(),
            json!({"x": self.rect[0], "y": self.rect[1], "w": self.rect[2], "h": self.rect[3]}),
        );
        obj.insert("yaw".into(), json!(self.yaw));
        obj.insert("facing".into(), json!(self.facing));
        obj.insert("lift".into(), json!(self.lift));
        if let Some(layer) = &self.layer {
            obj.insert("layer".into(), json!(layer));
        }
        obj.insert("solid".into(), json!(self.solid));
        if let Some(v) = &self.label {
            obj.insert("label".into(), json!(v));
        }
        if let Some(v) = &self.variant {
            obj.insert("variant".into(), json!(v));
        }
        if let Some(v) = &self.accent {
            obj.insert("accent".into(), json!(v));
        }
        Value::Object(obj)
    }
}

fn facing_yaw(facing: &str) -> Option<f64> {
    match facing {
        "south" => Some(0.0),
        "north" => Some(PI),
        "east" => Some(-PI / 2.0),
        "west" => Some(PI / 2.0),
        _ => None,
    }
}

fn def_label(object: &str) -> String {
    match object {
        "chair" => "a chair".into(),
        "stool" => "a café stool".into(),
        "sofa" => "the sofa".into(),
        "armchair" => "the armchair".into(),
        _ => format!("the {object}"),
    }
}

fn rect_intersects(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1]
}

fn circle_blocked(rects: &[Wall], x: f64, y: f64, r: f64) -> bool {
    rects.iter().any(|w| {
        let cx = x.clamp(w.x, w.x + w.w);
        let cy = y.clamp(w.y, w.y + w.h);
        (x - cx).hypot(y - cy) < r
    })
}

fn room_north_height(room: &Room) -> f64 {
    let raw = room.north_face.unwrap_or({
        // Client layout rules: pod 30, booth 40, meeting 40, large/coffee 48.
        match room.kind.as_str() {
            "pod" => 30.0,
            "booth" | "meeting" => 40.0,
            "large" | "coffee" => 48.0,
            _ => 40.0,
        }
    });
    raw.min(room.h)
}

fn room_door_specs(rs: &RoomSpec) -> Vec<DoorSpec> {
    if !rs.doors.is_empty() {
        return rs.doors.clone();
    }
    if let Some(d) = &rs.door {
        return vec![DoorSpec {
            side: d.side.clone(),
            width: if d.width > 0.0 { d.width } else { rs.door_w },
            offset: 0.0,
            connecting: d.connecting || rs.kind == "coffee",
        }];
    }
    if rs.door_w > 0.0 && !rs.kind.is_empty() && rs.door.is_none() {
        // v2 rooms may omit `door` for zero-door architecture.
    }
    Vec::new()
}

fn valid_snake(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

#[derive(Debug, Clone)]
struct DoorFx {
    id: String,
    room_id: String,
    side: String,
    width: f64,
    connecting: bool,
    gap: [f64; 4],
    threshold: [f64; 2],
    inside: Wall,
    outside: Wall,
    nav_crossing: usize,
}

fn door_geometry(rt: &Room, wt: f64, dr: &RoomDoor, existing_ids: &HashSet<String>) -> DoorFx {
    let w = dr.width;
    let off = dr.offset;
    let x0 = rt.x;
    let y0 = rt.y;
    let x1 = rt.x + rt.w;
    let y1 = rt.y + rt.h;
    let (gap, threshold, inside, outside) = match dr.side.as_str() {
        "south" => {
            let cx = rt.x + rt.w / 2.0 + off;
            let gx0 = cx - w / 2.0;
            let gx1 = cx + w / 2.0;
            (
                [gx0, y1, gx1, y1 + wt],
                [cx, y1 + wt / 2.0],
                Wall {
                    x: gx0,
                    y: y1 - 44.0 - wt,
                    w,
                    h: 44.0 + wt,
                },
                Wall {
                    x: gx0,
                    y: y1 + wt,
                    w,
                    h: 60.0,
                },
            )
        }
        "north" => {
            let cx = rt.x + rt.w / 2.0 + off;
            let gx0 = cx - w / 2.0;
            let gx1 = cx + w / 2.0;
            (
                [gx0, y0 - wt, gx1, y0],
                [cx, y0 - wt / 2.0],
                Wall {
                    x: gx0,
                    y: y0 + wt,
                    w,
                    h: 44.0,
                },
                Wall {
                    x: gx0,
                    y: y0 - wt - 60.0,
                    w,
                    h: 60.0,
                },
            )
        }
        "west" => {
            let cy = rt.y + rt.h / 2.0 + off;
            let gy0 = cy - w / 2.0;
            let gy1 = cy + w / 2.0;
            (
                [x0 - wt, gy0, x0, gy1],
                [x0 - wt / 2.0, cy],
                Wall {
                    x: x0 + wt,
                    y: gy0,
                    w: 44.0,
                    h: w,
                },
                Wall {
                    x: x0 - wt - 60.0,
                    y: gy0,
                    w: 60.0,
                    h: w,
                },
            )
        }
        _ => {
            let cy = rt.y + rt.h / 2.0 + off;
            let gy0 = cy - w / 2.0;
            let gy1 = cy + w / 2.0;
            (
                [x1, gy0, x1 + wt, gy1],
                [x1 + wt / 2.0, cy],
                Wall {
                    x: x1 - 44.0 - wt,
                    y: gy0,
                    w: 44.0 + wt,
                    h: w,
                },
                Wall {
                    x: x1 + wt,
                    y: gy0,
                    w: 60.0,
                    h: w,
                },
            )
        }
    };
    let base_id = format!("{}.{}", rt.id, dr.side);
    let id = if !existing_ids.contains(&base_id) {
        base_id
    } else {
        let mut n = 2;
        loop {
            let cand = format!("{}.{}.{n}", rt.id, dr.side);
            if !existing_ids.contains(&cand) {
                break cand;
            }
            n += 1;
        }
    };
    DoorFx {
        id,
        room_id: rt.id.clone(),
        side: dr.side.clone(),
        width: w,
        connecting: dr.connecting,
        gap,
        threshold,
        inside,
        outside,
        nav_crossing: 0,
    }
}

fn door_crossing_cells(door: &DoorFx, nx: usize, ny: usize, cells: &[u8]) -> usize {
    let [x0, y0, x1, y1] = door.gap;
    let mut count = 0;
    if door.side == "north" || door.side == "south" {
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
    } else {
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
    count
}

fn nav_grid(rects: &[Wall], width: f64, height: f64) -> (usize, usize, Vec<u8>) {
    let nx = (width / CS).ceil() as usize;
    let ny = (height / CS).ceil() as usize;
    let mut cells = vec![0u8; nx * ny];
    for gy in 0..ny {
        for gx in 0..nx {
            let cx = gx as f64 * CS;
            let cy = gy as f64 * CS;
            for w in rects {
                if (w.x - R_CLEAR).max(cx) < (w.x + w.w + R_CLEAR).min(cx + CS)
                    && (w.y - R_CLEAR).max(cy) < (w.y + w.h + R_CLEAR).min(cy + CS)
                {
                    cells[gy * nx + gx] = 1;
                    break;
                }
            }
        }
    }
    (nx, ny, cells)
}

pub fn compile_spec_json(spec_json: &str) -> Result<CompiledMap, Vec<Diagnostic>> {
    let mut diags: Vec<Diagnostic> = Vec::new();
    if spec_json.len() > 2 * 1024 * 1024 {
        push_err(
            &mut diags,
            "spec_too_large",
            "layout spec exceeds 2 MiB",
            None,
            None,
        );
        return Err(diags);
    }
    let spec_val: Value = match serde_json::from_str(spec_json) {
        Ok(v) => v,
        Err(e) => {
            push_err(
                &mut diags,
                "spec_invalid_json",
                format!("layout spec JSON: {e}"),
                None,
                None,
            );
            return Err(diags);
        }
    };
    let spec: LayoutSpecV3 = match serde_json::from_value(spec_val.clone()) {
        Ok(s) => s,
        Err(e) => {
            push_err(
                &mut diags,
                "spec_invalid_shape",
                format!("layout spec shape: {e}"),
                None,
                None,
            );
            return Err(diags);
        }
    };
    compile_spec(&spec, spec_val, &mut diags)
}

fn compile_spec(
    spec: &LayoutSpecV3,
    spec_val: Value,
    diags: &mut Vec<Diagnostic>,
) -> Result<CompiledMap, Vec<Diagnostic>> {
    if spec.schema != "voffice-layout/3" {
        push_err(
            diags,
            "spec_schema",
            "layout spec must declare schema voffice-layout/3",
            None,
            None,
        );
        return Err(diags.clone());
    }
    if !NumberFinite::check(spec.size.w)
        || !NumberFinite::check(spec.size.h)
        || spec.size.w <= 0.0
        || spec.size.h <= 0.0
        || spec.size.w > MAP_MAX_DIM
        || spec.size.h > MAP_MAX_DIM
    {
        push_err(
            diags,
            "spec_size",
            "layout spec size must be finite within 1..8192 px",
            None,
            None,
        );
        return Err(diags.clone());
    }
    if !NumberFinite::check(spec.wall_thickness)
        || spec.wall_thickness <= 0.0
        || spec.wall_thickness > 64.0
    {
        push_err(
            diags,
            "spec_wall_thickness",
            "wallThickness must be finite in (0, 64]",
            None,
            None,
        );
        return Err(diags.clone());
    }
    if !spec.portals.is_empty() {
        push_err(
            diags,
            "portals_reserved",
            "portals are reserved until multi-map support ships",
            None,
            None,
        );
        return Err(diags.clone());
    }
    if spec.rooms.is_empty() || spec.rooms.len() > MAX_ROOMS {
        push_err(
            diags,
            "rooms_count",
            "layout must contain 1..512 rooms",
            None,
            None,
        );
        return Err(diags.clone());
    }
    let meta = spec.meta.clone().unwrap_or_default();
    let profile = if meta.profile.is_empty() {
        "custom".to_string()
    } else {
        meta.profile.clone()
    };
    let frame_margin = spec.frame.as_ref().map(|f| f.margin).unwrap_or(0.0);
    let frame_thickness = spec.frame.as_ref().map(|f| f.thickness).unwrap_or(0.0);
    if spec.frame.is_some()
        && (!NumberFinite::check(frame_margin)
            || !NumberFinite::check(frame_thickness)
            || frame_margin < 0.0
            || frame_thickness <= 0.0
            || frame_margin > MAP_MAX_DIM
            || frame_thickness > MAP_MAX_DIM)
    {
        push_err(
            diags,
            "spec_frame",
            "frame must have margin >= 0 and thickness > 0",
            None,
            None,
        );
        return Err(diags.clone());
    }
    let exterior = frame_margin + frame_thickness;
    let size = spec.size.clone();
    let bars: Vec<Wall> = if let Some(b) = &spec.bars {
        b.clone()
    } else if spec.frame.is_some() {
        vec![
            Wall {
                x: 0.0,
                y: 0.0,
                w: size.w,
                h: exterior,
            },
            Wall {
                x: 0.0,
                y: size.h - exterior,
                w: size.w,
                h: exterior,
            },
            Wall {
                x: 0.0,
                y: 0.0,
                w: exterior,
                h: size.h,
            },
            Wall {
                x: size.w - exterior,
                y: 0.0,
                w: exterior,
                h: size.h,
            },
        ]
    } else {
        Vec::new()
    };
    let inner_w = if spec.frame.is_some() { exterior } else { 0.0 };
    let inner_e = if spec.frame.is_some() {
        size.w - exterior
    } else {
        size.w
    };
    let inner_n = if spec.frame.is_some() { exterior } else { 0.0 };
    let inner_s = if spec.frame.is_some() {
        size.h - exterior
    } else {
        size.h
    };
    for b in &bars {
        if !NumberFinite::check(b.x)
            || !NumberFinite::check(b.y)
            || !NumberFinite::check(b.w)
            || !NumberFinite::check(b.h)
            || b.w <= 0.0
            || b.h <= 0.0
        {
            push_err(
                diags,
                "bar_invalid",
                "outer/interior bars must be finite positive rects",
                None,
                None,
            );
            return Err(diags.clone());
        }
    }

    // --- rooms + room regions ------------------------------------------------
    let mut rooms: Vec<Room> = Vec::new();
    let mut regions: Vec<Region> = Vec::new();
    let mut room_ids: HashSet<String> = HashSet::new();
    let mut room_index: HashMap<String, usize> = HashMap::new();
    for (ri, rs) in spec.rooms.iter().enumerate() {
        if rs.id.is_empty() || rs.id.len() > 64 || !valid_snake(&rs.id) {
            push_err(
                diags,
                "room_id",
                format!("room #{ri}: id must be snake_case <=64 bytes"),
                Some(rs.id.clone()),
                None,
            );
            continue;
        }
        if !room_ids.insert(rs.id.clone()) {
            push_err(
                diags,
                "room_id_duplicate",
                format!("duplicate room id {}", rs.id),
                Some(rs.id.clone()),
                None,
            );
            continue;
        }
        if !["pod", "booth", "meeting", "large", "coffee", "open_room"].contains(&rs.kind.as_str())
        {
            push_err(
                diags,
                "room_kind",
                format!("room {}: unknown kind {}", rs.id, rs.kind),
                Some(rs.id.clone()),
                None,
            );
            continue;
        }
        if ![rs.x, rs.y, rs.w, rs.h]
            .iter()
            .all(|v| NumberFinite::check(*v))
            || rs.w <= 0.0
            || rs.h <= 0.0
            || rs.x < inner_w
            || rs.y < inner_n
            || rs.x + rs.w > inner_e
            || rs.y + rs.h > inner_s
        {
            push_err(
                diags,
                "room_bounds",
                format!("room {} escapes inner bounds or has invalid size", rs.id),
                Some(rs.id.clone()),
                Some([rs.x, rs.y, rs.w, rs.h]),
            );
            continue;
        }
        let mut ds = room_door_specs(rs);
        let legacy_connecting = rs.kind == "coffee" && rs.doors.is_empty();
        let mut norm_doors: Vec<RoomDoor> = Vec::new();
        for (di, d) in ds.drain(..).enumerate() {
            if !["north", "south", "east", "west"].contains(&d.side.as_str()) {
                push_err(
                    diags,
                    "door_side",
                    format!("room {} door #{di}: bad side {}", rs.id, d.side),
                    Some(rs.id.clone()),
                    None,
                );
                continue;
            }
            if !NumberFinite::check(d.width) || d.width < 48.0 || !NumberFinite::check(d.offset) {
                push_err(
                    diags,
                    "door_width",
                    format!(
                        "room {} door #{di}: width must be finite >=48 and offset finite",
                        rs.id
                    ),
                    Some(rs.id.clone()),
                    None,
                );
                continue;
            }
            if d.connecting && d.width < 64.0 {
                push_err(
                    diags,
                    "door_width_connecting",
                    format!("room {} door #{di}: connecting door must be >=64px", rs.id),
                    Some(rs.id.clone()),
                    None,
                );
                continue;
            }
            norm_doors.push(RoomDoor {
                side: d.side,
                width: d.width,
                offset: d.offset,
                connecting: d.connecting || legacy_connecting,
            });
        }
        let first = norm_doors.first();
        let door_side = first.map(|d| d.side.clone()).unwrap_or_default();
        let door_w = first.map(|d| d.width).unwrap_or(0.0);
        let room = Room {
            id: rs.id.clone(),
            kind: rs.kind.clone(),
            x: rs.x,
            y: rs.y,
            w: rs.w,
            h: rs.h,
            cap: rs.cap,
            door: door_side,
            door_w,
            doors: norm_doors,
            north_face: rs.north_face,
            open_area: rs.open_area,
        };
        room_index.insert(room.id.clone(), rooms.len());
        rooms.push(room);
    }
    if !diags.is_empty() {
        return Err(diags.clone());
    }
    // Walled room regions mirror the walkable-room geometry (same formula as
    // the TS compiler).
    for rt in &rooms {
        if rt.open_area {
            continue;
        }
        let shared_below = rooms.iter().find(|b| {
            b.id != rt.id
                && (rt.x + rt.w).min(b.x + b.w) > rt.x.max(b.x)
                && (b.y - (rt.y + rt.h) - spec.wall_thickness).abs() <= 1.0
        });
        let ry = rt.y + room_north_height(rt);
        let touches_outer_south = rt.y + rt.h >= inner_s - 1.0;
        let r_bottom = if let Some(sb) = shared_below {
            sb.y + room_north_height(sb) - spec.wall_thickness
        } else if touches_outer_south {
            rt.y + rt.h
        } else {
            rt.y + rt.h + SOUTH_CUTAWAY
        };
        let rspec = spec
            .rooms
            .iter()
            .find(|r| r.id == rt.id)
            .and_then(|r| r.region.clone())
            .unwrap_or_default();
        let name = rspec.name.clone().unwrap_or_else(|| rt.id.clone());
        let plaque = rspec.plaque.clone().unwrap_or_else(|| rt.id.to_uppercase());
        regions.push(Region {
            id: rt.id.clone(),
            name,
            room_id: Some(rt.id.clone()),
            kind: rt.kind.clone(),
            cap: rt.cap,
            x: rt.x,
            y: ry,
            w: rt.w,
            h: r_bottom - ry,
            plaque,
        });
    }
    // open logical regions
    if spec.open_regions.len() > MAX_REGIONS {
        push_err(
            diags,
            "open_regions_count",
            "too many open regions",
            None,
            None,
        );
        return Err(diags.clone());
    }
    let mut region_ids: HashSet<String> = region_ids(&regions);
    for src in &spec.open_regions {
        if !valid_snake(&src.id) {
            push_err(
                diags,
                "region_id",
                format!("open region {}: id must be snake_case", src.id),
                Some(src.id.clone()),
                None,
            );
            continue;
        }
        if src.id.starts_with("pod") {
            push_err(
                diags,
                "region_id_pod",
                format!("open region {}: reserved pod prefix", src.id),
                Some(src.id.clone()),
                None,
            );
            continue;
        }
        if !region_ids.insert(src.id.clone()) {
            push_err(
                diags,
                "region_id_duplicate",
                format!("duplicate region id {}", src.id),
                Some(src.id.clone()),
                None,
            );
            continue;
        }
        let r = &src.rect;
        if ![r.x, r.y, r.w, r.h].iter().all(|v| NumberFinite::check(*v))
            || r.w <= 0.0
            || r.h <= 0.0
            || r.x < inner_w
            || r.y < inner_n
            || r.x + r.w > inner_e
            || r.y + r.h > inner_s
        {
            push_err(
                diags,
                "region_bounds",
                format!("open region {} has invalid bounds", src.id),
                Some(src.id.clone()),
                Some([r.x, r.y, r.w, r.h]),
            );
            continue;
        }
        let name = if src.name.trim().is_empty() {
            src.id.clone()
        } else {
            src.name.trim().to_string()
        };
        let plaque = if src.plaque.trim().is_empty() {
            name.to_uppercase()
        } else {
            src.plaque.trim().to_string()
        };
        regions.push(Region {
            id: src.id.clone(),
            name,
            room_id: None,
            kind: "open".into(),
            cap: 0,
            x: r.x,
            y: r.y,
            w: r.w,
            h: r.h,
            plaque,
        });
    }
    for i in 0..regions.len() {
        for j in (i + 1)..regions.len() {
            let a = &regions[i];
            let b = &regions[j];
            if a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y {
                push_err(
                    diags,
                    "regions_overlap",
                    format!("regions overlap: {} vs {}", a.id, b.id),
                    Some(b.id.clone()),
                    Some([b.x, b.y, b.w, b.h]),
                );
            }
        }
    }

    // --- prop catalog + props/seats/solids ---------------------------------
    let catalog: HashMap<String, CatalogEntry> =
        match serde_json::from_str(voffice_contract::PROP_CATALOG_JSON) {
            Ok(c) => c,
            Err(e) => {
                push_err(
                    diags,
                    "catalog_invalid",
                    format!("contract prop catalog invalid: {e}"),
                    None,
                    None,
                );
                return Err(diags.clone());
            }
        };
    let mut props: Vec<PropOut> = Vec::new();
    let mut prop_rects: HashMap<String, [f64; 4]> = HashMap::new();
    let mut prop_by_id: HashMap<String, PropOut> = HashMap::new();
    let mut solids_rects: Vec<Wall> = Vec::new();
    let mut solid_values: Vec<Value> = Vec::new();
    let mut seats: Vec<SeatOut> = Vec::new();
    let mut seat_ids: HashSet<String> = HashSet::new();
    let mut actors_values: Vec<Value> = Vec::new();
    let mut actor_ids: HashSet<String> = HashSet::new();
    let mut seat_points: Vec<SeatPoint> = Vec::new();
    let mut seat_json: Vec<Value> = Vec::new();

    for a in &spec.actors {
        if !valid_snake(&a.id) {
            push_err(
                diags,
                "actor_id",
                format!("actor {} has invalid id", a.id),
                Some(a.id.clone()),
                None,
            );
            continue;
        }
        if !actor_ids.insert(a.id.clone()) {
            push_err(
                diags,
                "actor_id_duplicate",
                format!("duplicate actor {}", a.id),
                Some(a.id.clone()),
                None,
            );
            continue;
        }
        if !NumberFinite::check(a.x) || !NumberFinite::check(a.y) {
            push_err(
                diags,
                "actor_position",
                format!("actor {} needs finite x,y", a.id),
                Some(a.id.clone()),
                None,
            );
            continue;
        }
        let facing = a.facing.clone().unwrap_or_else(|| "south".into());
        if facing_yaw(&facing).is_none() {
            push_err(
                diags,
                "actor_facing",
                format!("actor {}: invalid facing", a.id),
                Some(a.id.clone()),
                None,
            );
            continue;
        }
        actors_values.push(json!({
            "id": a.id, "object": a.object.clone().unwrap_or_else(|| a.kind.clone().unwrap_or_else(|| "actor".into())),
            "actorKind": a.kind.clone().or(a.object.clone()).unwrap_or_else(|| "actor".into()),
            "name": a.name.clone().or_else(|| a.kind.clone()).unwrap_or_else(|| "actor".into()),
            "zone": a.zone.clone().unwrap_or_else(|| "office".into()), "x": a.x, "y": a.y, "facing": facing,
        }));
    }
    for p in &spec.props {
        if p.id.is_empty() || p.id.len() > 64 {
            push_err(
                diags,
                "prop_id",
                format!("prop has invalid id {:?}", p.id),
                Some(p.id.clone()),
                None,
            );
            continue;
        }
        if prop_by_id.contains_key(&p.id) {
            push_err(
                diags,
                "prop_id_duplicate",
                format!("duplicate prop id {}", p.id),
                Some(p.id.clone()),
                None,
            );
            continue;
        }
        let Some(def) = catalog.get(&p.object) else {
            push_err(
                diags,
                "prop_object",
                format!("prop {}: unknown object {}", p.id, p.object),
                Some(p.id.clone()),
                None,
            );
            continue;
        };
        let surface = if def.surface.is_empty() {
            "ground"
        } else {
            def.surface.as_str()
        };
        let zone = if p.zone.is_empty() {
            "office".to_string()
        } else {
            p.zone.clone()
        };
        if surface == "actor" {
            let (Some(x), Some(y)) = (p.x, p.y) else {
                push_err(
                    diags,
                    "actor_position",
                    format!("actor {} needs x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if !NumberFinite::check(x) || !NumberFinite::check(y) {
                push_err(
                    diags,
                    "actor_position",
                    format!("actor {} needs finite x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            if !actor_ids.insert(p.id.clone()) {
                push_err(
                    diags,
                    "actor_id_duplicate",
                    format!("duplicate actor {}", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let facing = p.facing.clone().unwrap_or_else(|| "south".into());
            let kind = match p.object.as_str() {
                "barista_boy" => "barista",
                "barista_girl" => "barista",
                "spawn_corgi" => "corgi",
                "bench_husky" => "husky",
                _ => def.label.as_deref().unwrap_or("actor"),
            };
            actors_values.push(json!({
                "id": p.id, "object": p.object, "actorKind": kind,
                "name": p.label.clone().or_else(|| def.label.clone()).unwrap_or_else(|| p.object.clone()),
                "zone": zone, "x": x, "y": y, "facing": facing,
            }));
            continue;
        }
        let yaw_opt = matching_facing(p.facing.as_deref().unwrap_or("south"));
        let Some(yaw) = yaw_opt else {
            push_err(
                diags,
                "prop_facing",
                format!("prop {}: facing must be north/south/east/west", p.id),
                Some(p.id.clone()),
                None,
            );
            continue;
        };
        let facing = p.facing.clone().unwrap_or_else(|| "south".into());
        if let Some(accent) = &p.accent {
            if !["coral", "blue", "mint", "sage", "amber", "cream"].contains(&accent.as_str()) {
                push_err(
                    diags,
                    "prop_accent",
                    format!("prop {}: invalid accent {}", p.id, accent),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
        }
        if surface == "ground" {
            let Some(fp) = &def.footprint else {
                push_err(
                    diags,
                    "prop_footprint",
                    format!("prop {}: ground object has no footprint", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if !(fp.w > 0.0 && fp.h > 0.0) {
                push_err(
                    diags,
                    "prop_footprint",
                    format!("prop {}: ground footprint invalid", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let (Some(x), Some(y)) = (p.x, p.y) else {
                push_err(
                    diags,
                    "prop_position",
                    format!("prop {}: ground prop needs x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if !NumberFinite::check(x) || !NumberFinite::check(y) {
                push_err(
                    diags,
                    "prop_position",
                    format!("prop {}: ground prop needs finite x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let quarter = def.footprint_rotates && yaw.sin().abs() > 0.5;
            let (fw, fh) = if quarter { (fp.h, fp.w) } else { (fp.w, fp.h) };
            let rect = [x - fw / 2.0, y - fh / 2.0, fw, fh];
            let prop = PropOut {
                id: p.id.clone(),
                object: p.object.clone(),
                zone: zone.clone(),
                surface: "ground".into(),
                support: None,
                x,
                y,
                w: fw,
                h: fh,
                rect,
                yaw,
                facing: facing.clone(),
                lift: 0,
                layer: None,
                solid: def.solid != Some(false),
                label: p.label.clone(),
                variant: p.variant.clone().filter(|s| !s.is_empty()),
                accent: p.accent.clone(),
            };
            for (si, slot) in def.seats.iter().enumerate() {
                let suffix = if let Some(s) = &slot.suffix {
                    format!("-{s}")
                } else if si > 0 {
                    format!("-{}", si + 1)
                } else {
                    String::new()
                };
                let id = format!("{}{}", p.id, suffix);
                if !seat_ids.insert(id.clone()) {
                    push_err(
                        diags,
                        "seat_duplicate",
                        format!("duplicate seat id {id}"),
                        Some(id.clone()),
                        None,
                    );
                    continue;
                }
                let sx = x + slot.dx;
                let sy = y + slot.dy;
                let fv = match facing.as_str() {
                    "north" => (0.0, -1.0),
                    "east" => (1.0, 0.0),
                    "west" => (-1.0, 0.0),
                    _ => (0.0, 1.0),
                };
                let mut sit_x = x + slot.sit_dx.unwrap_or(slot.dx);
                let mut sit_y = y + slot.sit_dy.unwrap_or(-10.0);
                let surface_def = slot.seat_surface.as_ref();
                if let Some(sd) = surface_def {
                    if sd.backrest.is_some() && !NumberFinite::check(sd.z) {
                        push_err(
                            diags,
                            "seat_surface",
                            format!("prop {}: invalid seatSurface", p.id),
                            Some(p.id.clone()),
                            None,
                        );
                    }
                    sit_x += -yaw.sin() * sd.dy;
                    sit_y = y + slot.dy + yaw.cos() * sd.dy * SEAT_SQUASH - sd.z;
                }
                let sit_z = slot
                    .sit_z
                    .unwrap_or_else(|| surface_def.map(|s| (s.z - 12.0).max(0.0)).unwrap_or(0.0));
                let surface_z = surface_def.map(|s| s.z).unwrap_or(12.0 + sit_z);
                let has_backrest = surface_def.and_then(|s| s.backrest).unwrap_or(true);
                let stand_distance = slot.stand_distance.unwrap_or(24.0);
                let dir = if slot.stand_mode.as_deref() == Some("front") {
                    1.0
                } else {
                    -1.0
                };
                let stand_x = sx + fv.0 * dir * stand_distance;
                let stand_y = sy + fv.1 * dir * stand_distance;
                let label = p
                    .label
                    .clone()
                    .or_else(|| slot.label.clone())
                    .unwrap_or_else(|| def_label(&p.object));
                let category = slot.category.clone().unwrap_or_else(|| "chair".into());
                let val = json!({
                    "id": id, "objectId": p.id, "label": label, "category": category, "zone": zone,
                    "sx": sx, "sy": sy, "sitX": sit_x, "sitY": sit_y, "sitZ": sit_z, "surfaceZ": surface_z,
                    "hasBackrest": has_backrest, "standX": stand_x, "standY": stand_y, "yaw": yaw, "facing": facing,
                    "hitR": slot.hit_r.unwrap_or(18.0), "sitR": slot.sit_r.unwrap_or(15.0),
                });
                seat_json.push(val.clone());
                seat_points.push(SeatPoint {
                    id: id.clone(),
                    sx,
                    sy,
                    stand_x,
                    stand_y,
                    facing: facing.clone(),
                });
                seats.push(SeatOut {
                    value: val,
                    id,
                    stand_x,
                    stand_y,
                });
            }
            if prop.solid {
                solids_rects.push(Wall {
                    x: rect[0],
                    y: rect[1],
                    w: rect[2],
                    h: rect[3],
                });
                solid_values.push(
                    json!({"propId": p.id, "x": rect[0], "y": rect[1], "w": rect[2], "h": rect[3]}),
                );
            }
            prop_rects.insert(prop.id.clone(), rect);
            prop_by_id.insert(prop.id.clone(), prop.clone());
            props.push(prop);
        } else if surface == "tabletop" {
            let Some(support_id) = &p.on else {
                push_err(
                    diags,
                    "tabletop_support",
                    format!("prop {}: tabletop requires 'on'", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            let Some(support) = prop_by_id.get(support_id).cloned() else {
                push_err(
                    diags,
                    "tabletop_support",
                    format!("prop {}: tabletop support {} not found", p.id, support_id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if support.surface != "ground" {
                push_err(
                    diags,
                    "tabletop_support",
                    format!("prop {}: support {} is not ground", p.id, support_id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let Some(fp) = &def.footprint else {
                push_err(
                    diags,
                    "prop_footprint",
                    format!("prop {}: tabletop object has no footprint", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if !(fp.w > 0.0 && fp.h > 0.0) {
                push_err(
                    diags,
                    "prop_footprint",
                    format!("prop {}: tabletop footprint invalid", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let face_sign = if support.facing == "north" { -1.0 } else { 1.0 };
            let x = support.x + face_sign * p.dx;
            let y = support.y + face_sign * p.dy;
            let inside = x >= support.rect[0]
                && x <= support.rect[0] + support.rect[2]
                && y >= support.rect[1]
                && y <= support.rect[1] + support.rect[3];
            if !inside {
                push_err(
                    diags,
                    "tabletop_outside_support",
                    format!(
                        "prop {}: tabletop anchor is outside support {}",
                        p.id,
                        p.on.as_deref().unwrap_or("")
                    ),
                    Some(p.id.clone()),
                    None,
                );
            }
            let rect = [x - fp.w / 2.0, y - fp.h / 2.0, fp.w, fp.h];
            let prop = PropOut {
                id: p.id.clone(),
                object: p.object.clone(),
                zone: support.zone.clone(),
                surface: "tabletop".into(),
                support: p.on.clone(),
                x,
                y,
                w: fp.w,
                h: fp.h,
                rect,
                yaw: support.yaw,
                facing: support.facing.clone(),
                lift: 1,
                layer: Some("surface+1".into()),
                solid: false,
                label: p.label.clone(),
                variant: p.variant.clone().filter(|s| !s.is_empty()),
                accent: p.accent.clone(),
            };
            prop_rects.insert(prop.id.clone(), rect);
            prop_by_id.insert(prop.id.clone(), prop.clone());
            props.push(prop);
        } else if surface == "wall" {
            let Some(fp) = &def.footprint else {
                push_err(
                    diags,
                    "prop_footprint",
                    format!("prop {}: wall object has no footprint", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            let (Some(x), Some(y)) = (p.x, p.y) else {
                push_err(
                    diags,
                    "prop_position",
                    format!("prop {}: wall prop needs x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            };
            if !NumberFinite::check(x) || !NumberFinite::check(y) {
                push_err(
                    diags,
                    "prop_position",
                    format!("prop {}: wall prop needs finite x,y", p.id),
                    Some(p.id.clone()),
                    None,
                );
                continue;
            }
            let rect = [x - fp.w / 2.0, y - fp.h / 2.0, fp.w, fp.h];
            let prop = PropOut {
                id: p.id.clone(),
                object: p.object.clone(),
                zone: zone.clone(),
                surface: "wall".into(),
                support: None,
                x,
                y,
                w: fp.w,
                h: fp.h,
                rect,
                yaw: 0.0,
                facing: "south".into(),
                lift: 0,
                layer: None,
                solid: false,
                label: p.label.clone(),
                variant: p.variant.clone().filter(|s| !s.is_empty()),
                accent: p.accent.clone(),
            };
            prop_by_id.insert(prop.id.clone(), prop.clone());
            props.push(prop);
        } else {
            push_err(
                diags,
                "prop_surface",
                format!("prop {}: unknown surface {}", p.id, surface),
                Some(p.id.clone()),
                None,
            );
        }
    }
    for p in &spec.props {
        let Some(faces) = &p.faces else { continue };
        let Some(prop) = prop_by_id.get(&p.id) else {
            continue;
        };
        let Some(target) = prop_by_id.get(faces) else {
            push_err(
                diags,
                "prop_faces",
                format!("prop {}: faces target {} not found", p.id, faces),
                Some(p.id.clone()),
                None,
            );
            continue;
        };
        let fv = match prop.facing.as_str() {
            "north" => (0.0, -1.0),
            "east" => (1.0, 0.0),
            "west" => (-1.0, 0.0),
            _ => (0.0, 1.0),
        };
        let dx = target.x - prop.x;
        let dy = target.y - prop.y;
        let ahead = fv.0 * dx + fv.1 * dy;
        let ok = ahead > 0.0 || (fv.0 == 0.0 && dx == 0.0) || (fv.1 == 0.0 && dy == 0.0);
        if !ok {
            push_err(
                diags,
                "prop_faces_plane",
                format!(
                    "prop {} faces {}, but target is not in its facing half-plane",
                    p.id, faces
                ),
                Some(p.id.clone()),
                None,
            );
        }
    }
    // ground prop overlap
    let ground_props: Vec<(&String, [f64; 4])> = props
        .iter()
        .filter(|p| p.surface == "ground")
        .map(|p| (&p.id, p.rect))
        .collect();
    for i in 0..ground_props.len() {
        for j in (i + 1)..ground_props.len() {
            if rect_intersects(ground_props[i].1, ground_props[j].1) {
                push_err(
                    diags,
                    "ground_props_overlap",
                    format!(
                        "ground props overlap: {} vs {}",
                        ground_props[i].0, ground_props[j].0
                    ),
                    None,
                    None,
                );
            }
        }
    }

    let wall_segments: Vec<WallSegment> = spec
        .walls
        .iter()
        .enumerate()
        .map(|(i, w)| WallSegment {
            id: if w.id.is_empty() {
                format!("wall_{}", i + 1)
            } else {
                w.id.clone()
            },
            x: w.x,
            y: w.y,
            w: w.w,
            h: w.h,
            north_face: w.north_face,
            doors: w
                .doors
                .iter()
                .map(|d| json!({"offset": d.offset, "width": d.width}))
                .collect(),
        })
        .collect();
    for seg in &wall_segments {
        if !(seg.w > 0.0 && seg.h > 0.0) || ![seg.x, seg.y].iter().all(|v| NumberFinite::check(*v))
        {
            push_err(
                diags,
                "wall_segment",
                format!("wall {} has invalid geometry", seg.id),
                Some(seg.id.clone()),
                None,
            );
        }
    }

    // floors
    let mut floors: Vec<Value> = Vec::new();
    for f in &spec.floor_zones {
        if ![f.rect.x, f.rect.y, f.rect.w, f.rect.h]
            .iter()
            .all(|v| NumberFinite::check(*v))
            || f.rect.w <= 0.0
            || f.rect.h <= 0.0
            || f.rect.x < 0.0
            || f.rect.y < 0.0
            || f.rect.x + f.rect.w > size.w
            || f.rect.y + f.rect.h > size.h
        {
            push_err(
                diags,
                "floor_bounds",
                format!("floor zone {} escapes map bounds", f.id),
                Some(f.id.clone()),
                None,
            );
            continue;
        }
        let theme = if f.theme.is_empty() {
            "default".to_string()
        } else {
            f.theme.clone()
        };
        floors.push(json!({
            "id": f.id, "zone": f.zone,
            "roomId": f.room_id.clone(), "layer": f.layer,
            "kind": f.kind, "theme": theme,
            "rect": {"x": f.rect.x, "y": f.rect.y, "w": f.rect.w, "h": f.rect.h},
            "pattern": f.pattern.clone(),
        }));
    }
    for rt in &rooms {
        if !floors
            .iter()
            .any(|f| f.get("roomId").and_then(Value::as_str) == Some(rt.id.as_str()))
        {
            floors.push(json!({
                "id": format!("{}_floor", rt.id), "zone": rt.id, "roomId": rt.id, "layer": 0,
                "kind": "wood", "theme": "sand",
                "rect": {"x": rt.x, "y": rt.y, "w": rt.w, "h": rt.h},
            }));
        }
    }

    // --- map doc + walls/solids + starts/spawn ------------------------------
    let map_doc_pre = MapDoc {
        schema: "voffice-map/3".into(),
        layout_version: Some(3),
        profile: Some(profile.clone()),
        size: size.clone(),
        wall_thickness: spec.wall_thickness,
        bars,
        rooms: rooms.clone(),
        wall_segments,
        regions: regions.clone(),
        solids: solids_rects.clone(),
        seats: seat_points.clone(),
        spawn: spec.spawn.as_ref().map(|s| Point { x: s.x, y: s.y }),
        collision_cache: Default::default(),
        region_grid: Default::default(),
    };
    let walls: Vec<Wall> = {
        let mut w = map_doc_pre.derive_walls();
        w.extend(solids_rects.iter().cloned());
        w
    };
    let (nx, ny, cells) = nav_grid(&walls, size.w, size.h);
    let (total_free, reached) = nav_component_stats(nx, ny, &cells);
    if total_free == 0 {
        push_err(
            diags,
            "nav_empty",
            "nav grid has no walkable cells",
            None,
            None,
        );
    } else if total_free != reached {
        push_err(
            diags,
            "nav_disconnected",
            format!(
                "nav grid must be one connected component ({total_free} free, {reached} reachable)"
            ),
            None,
            None,
        );
    }

    // doors + nav crossing + door approaches / adjacent-room checks
    let mut doors: Vec<DoorFx> = Vec::new();
    let mut door_ids: HashSet<String> = HashSet::new();
    for rt in map_doc_pre.rooms.iter() {
        for dr in &rt.doors {
            let mut d = door_geometry(rt, spec.wall_thickness, dr, &door_ids);
            door_ids.insert(d.id.clone());
            let crossing = door_crossing_cells(&d, nx, ny, &cells);
            let want = if rt.kind == "coffee" || d.connecting {
                2
            } else {
                1
            };
            if crossing < want {
                push_err(
                    diags,
                    "door_blocked",
                    format!(
                        "door {} has no navigable gap ({} cells; need {})",
                        d.id, crossing, want
                    ),
                    Some(d.id.clone()),
                    Some([d.gap[0], d.gap[1], d.gap[2] - d.gap[0], d.gap[3] - d.gap[1]]),
                );
            }
            d.nav_crossing = crossing;
            for gp in props.iter().filter(|p| p.surface == "ground") {
                if rect_intersects(gp.rect, [d.inside.x, d.inside.y, d.inside.w, d.inside.h])
                    || rect_intersects(
                        gp.rect,
                        [d.outside.x, d.outside.y, d.outside.w, d.outside.h],
                    )
                {
                    push_err(
                        diags,
                        "prop_blocks_door",
                        format!("prop {} blocks door approach {}", gp.id, d.id),
                        Some(gp.id.clone()),
                        Some([d.gap[0], d.gap[1], d.gap[2] - d.gap[0], d.gap[3] - d.gap[1]]),
                    );
                }
            }
            for other in &map_doc_pre.rooms {
                if other.id != rt.id
                    && rect_intersects(
                        [d.outside.x, d.outside.y, d.outside.w, d.outside.h],
                        [other.x, other.y, other.w, other.h],
                    )
                {
                    push_err(
                        diags,
                        "door_outside_room",
                        format!("door {} outside clearance overlaps room {}", d.id, other.id),
                        Some(d.id.clone()),
                        None,
                    );
                }
            }
            doors.push(d);
        }
    }
    let mut doors_by_side = HashMap::from([("north", 0), ("south", 0), ("east", 0), ("west", 0)]);
    for d in &doors {
        *doors_by_side.get_mut(d.side.as_str()).unwrap() += 1;
    }
    let mut starts: Vec<Value> = Vec::new();
    if let Some(sp) = &spec.spawn {
        if !NumberFinite::check(sp.x) || !NumberFinite::check(sp.y) {
            push_err(
                diags,
                "spawn_invalid",
                "spawn coordinates must be finite",
                None,
                None,
            );
        }
    } else {
        push_err(
            diags,
            "spawn_missing",
            "layout spec requires spawn",
            None,
            None,
        );
    }
    let mut start_defs: Vec<&StartSpec> = Vec::new();
    if let Some(sp) = &spec.spawn {
        start_defs.push(sp);
    }
    for s in &spec.starts {
        start_defs.push(s);
    }
    for s in &start_defs {
        if !NumberFinite::check(s.x) || !NumberFinite::check(s.y) {
            push_err(
                diags,
                "start_invalid",
                format!("start {}: coordinates must be finite", s.id),
                Some(s.id.clone()),
                None,
            );
            continue;
        }
        if circle_blocked(&walls, s.x, s.y, COLLIDER_R) {
            push_err(
                diags,
                "spawn_blocked",
                format!("start {} is inside collision at ({}, {})", s.id, s.x, s.y),
                Some(s.id.clone()),
                None,
            );
        }
        let gx = (s.x / CS).floor() as isize;
        let gy = (s.y / CS).floor() as isize;
        if gx < 0
            || gy < 0
            || gx >= nx as isize
            || gy >= ny as isize
            || cells[gy as usize * nx + gx as usize] != 0
        {
            push_err(
                diags,
                "start_not_free",
                format!("start {} does not sit in a free nav cell", s.id),
                Some(s.id.clone()),
                None,
            );
        }
        starts.push(json!({
            "id": s.id, "label": s.label.clone().unwrap_or_else(|| s.id.clone()),
            "x": s.x, "y": s.y, "zone": s.zone.clone().unwrap_or_else(|| "office".into()),
        }));
    }
    if starts.is_empty() && spec.spawn.is_some() {
        push_err(
            diags,
            "starts_missing",
            "need at least one route start",
            None,
            None,
        );
    }

    // seat invariants: finite, concave seat stand clear + reachable from spawn
    let spawn_point = spec.spawn.as_ref().map(|s| (s.x, s.y));
    let mut reached_cells: Option<HashSet<usize>> = None;
    if let Some((sx, sy)) = spawn_point {
        let sgx = (sx / CS).floor() as isize;
        let sgy = (sy / CS).floor() as isize;
        if sgx >= 0
            && sgy >= 0
            && (sgx as usize) < nx
            && (sgy as usize) < ny
            && cells[sgy as usize * nx + sgx as usize] == 0
        {
            reached_cells = Some(flood_fill(nx, ny, &cells, sgy as usize * nx + sgx as usize));
        }
    }
    for seat in &seats {
        if !NumberFinite::check(seat.stand_x) || !NumberFinite::check(seat.stand_y) {
            push_err(
                diags,
                "seat_anchor",
                format!("seat {} has non-finite anchors", seat.id),
                Some(seat.id.clone()),
                None,
            );
            continue;
        }
        if circle_blocked(&walls, seat.stand_x, seat.stand_y, COLLIDER_R) {
            push_err(
                diags,
                "seat_blocked",
                format!(
                    "seat {} stand point ({},{}) is blocked",
                    seat.id, seat.stand_x, seat.stand_y
                ),
                Some(seat.id.clone()),
                None,
            );
        }
        let gx = (seat.stand_x / CS).floor() as isize;
        let gy = (seat.stand_y / CS).floor() as isize;
        if gx < 0 || gy < 0 || gx >= nx as isize || gy >= ny as isize {
            push_err(
                diags,
                "seat_outside_nav",
                format!("seat {} stand point is outside nav grid", seat.id),
                Some(seat.id.clone()),
                None,
            );
        } else if !seat_goal_cell_reachable(
            &cells,
            nx,
            ny,
            gx as usize,
            gy as usize,
            reached_cells.as_ref(),
        ) {
            push_err(
                diags,
                "seat_unreachable",
                format!("seat {} unreachable from spawn", seat.id),
                Some(seat.id.clone()),
                None,
            );
        }
    }

    if spec.props.len() > MAX_PROPS {
        push_err(
            diags,
            "props_count",
            format!("layout exceeds {MAX_PROPS} props"),
            None,
            None,
        );
    }

    // map_doc seeds + audit
    for seg in &map_doc_pre.wall_segments {
        if !rect_intersects([seg.x, seg.y, seg.w, seg.h], [0.0, 0.0, size.w, size.h]) {
            push_err(
                diags,
                "wall_outside",
                format!("wall {} escapes map bounds", seg.id),
                Some(seg.id.clone()),
                None,
            );
        }
    }

    if !diags.is_empty() {
        return Err(diags.clone());
    }

    let mut map_doc = map_doc_pre.clone();
    map_doc.solids = solids_rects;
    map_doc.seats = seat_points;
    // engine safety audit (profile-aware)
    if let Err(e) = map::audit_with(&map_doc, AuditProfile::Custom) {
        push_err(diags, "map_audit", e.to_string(), None, None);
        return Err(diags.clone());
    }

    let source_hash = {
        use sha2::{Digest, Sha256};
        let mut hasher = Sha256::new();
        hasher.update(
            serde_json::to_string(&spec_val)
                .unwrap_or_default()
                .as_bytes(),
        );
        format!("{:x}", hasher.finalize())
    };
    let door_values: Vec<Value> = doors.iter().map(|d| json!({
        "id": d.id, "roomId": d.room_id, "side": d.side, "width": d.width, "connecting": d.connecting,
        "gap": {"x0": d.gap[0], "y0": d.gap[1], "x1": d.gap[2], "y1": d.gap[3]},
        "threshold": {"x": d.threshold[0], "y": d.threshold[1]},
        "inside": {"x": d.inside.x, "y": d.inside.y, "w": d.inside.w, "h": d.inside.h},
        "outside": {"x": d.outside.x, "y": d.outside.y, "w": d.outside.w, "h": d.outside.h},
        "navCrossingCells": d.nav_crossing,
    })).collect();
    let wall_segments_values: Vec<Value> = map_doc
        .wall_segments
        .iter()
        .map(|s| {
            json!({
                "id": s.id, "x": s.x, "y": s.y, "w": s.w, "h": s.h,
                "northFace": s.north_face, "doors": s.doors,
            })
        })
        .collect();
    let seat_sit_y: serde_json::Map<String, Value> = seats
        .iter()
        .map(|s| {
            (
                s.id.clone(),
                s.value.get("sitY").cloned().unwrap_or(Value::Null),
            )
        })
        .collect();
    let fixtures = json!({
        "schema": "voffice-layout-fixtures/3",
        "layoutVersion": 3,
        "source": meta.name,
        "sourceHash": source_hash,
        "size": {"w": size.w, "h": size.h},
        "frame": {"margin": frame_margin, "thickness": frame_thickness, "inner": {"west": inner_w, "east": inner_e, "north": inner_n, "south": inner_s}},
        "spawn": starts.first().cloned().unwrap_or(Value::Null),
        "starts": starts,
        "sharedWalls": [],
        "doorsBySide": doors_by_side,
        "doors": door_values,
        "floors": floors,
        "props": props.iter().map(PropOut::to_value).collect::<Vec<_>>(),
        "solids": solid_values,
        "seats": seat_json,
        "seatSitY": seat_sit_y,
        "routesSummary": {"total": seat_json.len(), "reachableFromAllStarts": seat_json.len(), "failed": []},
        "actors": actors_values,
        "wallSegments": wall_segments_values,
    });
    let map_doc_json = serde_json::to_string_pretty(&map_doc).map_err(|e| {
        vec![Diagnostic::error(
            "serialize",
            format!("map doc serialize: {e}"),
            None,
            None,
        )]
    })?;
    let fixtures_json = serde_json::to_string_pretty(&fixtures).unwrap_or_else(|_| "{}".into());
    let spec_json =
        serde_json::to_string_pretty(&spec_val).unwrap_or_else(|_| spec_val.to_string());
    let summary = json!({
        "rooms": map_doc.rooms.len(),
        "regions": map_doc.regions.len(),
        "openRegions": map_doc.regions.iter().filter(|r| r.kind == "open").count(),
        "walls": map_doc.derive_walls().len(),
        "solids": map_doc.solids.len(),
        "seats": map_doc.seats.len(),
        "doors": doors.len(),
        "actors": actors_values.len(),
        "navFree": total_free,
        "navComponents": 1,
    });
    Ok(CompiledMap {
        map_doc,
        map_doc_json,
        fixtures_json,
        spec_json,
        name: if meta.name.is_empty() {
            spec.name.clone()
        } else {
            meta.name.clone()
        },
        profile,
        revision_hint: meta.revision,
        summary,
    })
}
