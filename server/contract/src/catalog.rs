//! Typed, cached prop and Home pod decoration catalogs plus canonical
//! seat-anchor derivation shared by Map compilation and Home pod validation.

use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;
use std::sync::OnceLock;

use serde::Deserialize;

use crate::{POD_DECOR_CATALOG_JSON, PROP_CATALOG_JSON};

/// Isometric squash factor applied to seated cushion depth offsets.
pub const SEAT_SQUASH: f64 = 0.68;

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub struct SizeDef {
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(default)]
pub struct SeatSurfaceDef {
    pub dy: f64,
    pub z: f64,
    pub backrest: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct PropSeatDef {
    pub suffix: Option<String>,
    pub label: Option<String>,
    pub category: Option<String>,
    pub dx: f64,
    pub dy: f64,
    #[serde(rename = "sitDX")]
    pub sit_dx: Option<f64>,
    #[serde(rename = "sitDY")]
    pub sit_dy: Option<f64>,
    #[serde(rename = "sitZ")]
    pub sit_z: Option<f64>,
    #[serde(rename = "standDistance")]
    pub stand_distance: Option<f64>,
    #[serde(rename = "standMode")]
    pub stand_mode: Option<String>,
    #[serde(rename = "hitR")]
    pub hit_r: Option<f64>,
    #[serde(rename = "sitR")]
    pub sit_r: Option<f64>,
    #[serde(rename = "seatSurface")]
    pub seat_surface: Option<SeatSurfaceDef>,
}

fn default_solid() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct PropCatalogEntry {
    pub surface: String,
    /// Ground/furniture props default solid unless explicitly marked `solid: false`.
    #[serde(default = "default_solid")]
    pub solid: bool,
    #[serde(default)]
    pub footprint: Option<SizeDef>,
    #[serde(default, rename = "footprintRotates")]
    pub footprint_rotates: bool,
    #[serde(default)]
    pub seats: Vec<PropSeatDef>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default, rename = "actorKind")]
    pub actor_kind: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecorObjectDef {
    pub surface: String,
    #[serde(default)]
    pub variants: Vec<String>,
    #[serde(default)]
    pub accents: Vec<String>,
    #[serde(default)]
    pub supports_tabletop: bool,
    #[serde(default)]
    pub allows_facing: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawDecorCatalog {
    floor_themes: Vec<String>,
    rug_patterns: Vec<String>,
    rug_min_size: SizeDef,
    accent_keys: Vec<String>,
    plant_variants: Vec<String>,
    objects: HashMap<String, DecorObjectDef>,
}

#[derive(Debug, Clone)]
pub struct DecorObjectSpec {
    pub surface: String,
    pub solid: bool,
    pub w: f64,
    pub h: f64,
    pub footprint_rotates: bool,
    pub variants: HashSet<String>,
    pub accents: HashSet<String>,
    pub supports_tabletop: bool,
    pub allows_facing: bool,
    pub seats: Vec<PropSeatDef>,
}

#[derive(Debug, Clone)]
pub struct PodDecorCatalogDef {
    pub floor_themes: HashSet<String>,
    pub rug_patterns: HashSet<String>,
    pub rug_min_w: f64,
    pub rug_min_h: f64,
    pub accent_keys: HashSet<String>,
    pub plant_variants: HashSet<String>,
    pub objects: HashMap<String, DecorObjectSpec>,
}

static PROP_CATALOG: OnceLock<HashMap<String, PropCatalogEntry>> = OnceLock::new();
static POD_DECOR_CATALOG: OnceLock<PodDecorCatalogDef> = OnceLock::new();

/// Cached parsed `prop_catalog.json` shared by Map compilation and Home pod validation.
pub fn prop_catalog() -> &'static HashMap<String, PropCatalogEntry> {
    PROP_CATALOG.get_or_init(|| {
        serde_json::from_str(PROP_CATALOG_JSON).expect("contract prop_catalog.json valid")
    })
}

/// Cached parsed `pod_decor_catalog.json` merged with footprint/seat metadata
/// from [`prop_catalog`].
pub fn pod_decor_catalog() -> &'static PodDecorCatalogDef {
    POD_DECOR_CATALOG.get_or_init(|| {
        let raw_decor: RawDecorCatalog = serde_json::from_str(POD_DECOR_CATALOG_JSON)
            .expect("contract pod_decor_catalog.json valid");
        let props = prop_catalog();
        let mut objects = HashMap::new();
        for (id, d) in raw_decor.objects {
            let p = props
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
        PodDecorCatalogDef {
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

/// Canonical yaw radians for cardinal prop facings.
pub fn facing_yaw(facing: &str) -> Option<f64> {
    match facing {
        "south" => Some(0.0),
        "north" => Some(PI),
        "east" => Some(-PI / 2.0),
        "west" => Some(PI / 2.0),
        _ => None,
    }
}

/// Rotate a local seat `(dx, dy)` offset for rotatable Home pod furniture.
pub fn rotate_seat_offset(dx: f64, dy: f64, facing: &str) -> (f64, f64) {
    match facing {
        "north" => (dx, dy),
        "south" => (-dx, -dy),
        "east" => (-dy, dx),
        "west" => (dy, -dx),
        _ => (dx, dy),
    }
}

/// Canonical derived seat anchor geometry shared by Map compilation and Home pod decor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DerivedSeat {
    pub sx: f64,
    pub sy: f64,
    pub sit_x: f64,
    pub sit_y: f64,
    pub sit_z: f64,
    pub surface_z: f64,
    pub has_backrest: bool,
    pub stand_x: f64,
    pub stand_y: f64,
    pub yaw: f64,
    pub hit_r: f64,
    pub sit_r: f64,
}

/// Derive world seat coordinates, visual seated anchor (`sit_x`/`sit_y`/`sit_z`),
/// and stand point from a prop center, facing, and catalog seat slot.
pub fn derive_seat_anchor(
    prop_x: f64,
    prop_y: f64,
    facing: &str,
    slot: &PropSeatDef,
    rotate_slot_offset: bool,
) -> DerivedSeat {
    let yaw = facing_yaw(facing).unwrap_or(0.0);
    let (ox, oy) = if rotate_slot_offset {
        rotate_seat_offset(slot.dx, slot.dy, facing)
    } else {
        (slot.dx, slot.dy)
    };
    let sx = prop_x + ox;
    let sy = prop_y + oy;
    let mut sit_x = if rotate_slot_offset {
        sx
    } else {
        prop_x + slot.sit_dx.unwrap_or(slot.dx)
    };
    let mut sit_y = if rotate_slot_offset {
        sy + slot.sit_dy.unwrap_or(-10.0)
    } else {
        prop_y + slot.sit_dy.unwrap_or(-10.0)
    };
    if let Some(sd) = slot.seat_surface {
        sit_x += -yaw.sin() * sd.dy;
        sit_y = sy + yaw.cos() * sd.dy * SEAT_SQUASH - sd.z;
    }
    let sit_z = slot.sit_z.unwrap_or_else(|| {
        slot.seat_surface
            .map(|s| (s.z - 12.0).max(0.0))
            .unwrap_or(0.0)
    });
    let surface_z = slot.seat_surface.map(|s| s.z).unwrap_or(12.0 + sit_z);
    let has_backrest = slot.seat_surface.and_then(|s| s.backrest).unwrap_or(true);
    let stand_distance = slot.stand_distance.filter(|d| *d > 0.0).unwrap_or(24.0);
    let fv = match facing {
        "north" => (0.0, -1.0),
        "east" => (1.0, 0.0),
        "west" => (-1.0, 0.0),
        _ => (0.0, 1.0),
    };
    let dir = if slot.stand_mode.as_deref() == Some("front") {
        1.0
    } else {
        -1.0
    };
    DerivedSeat {
        sx,
        sy,
        sit_x,
        sit_y,
        sit_z,
        surface_z,
        has_backrest,
        stand_x: sx + fv.0 * dir * stand_distance,
        stand_y: sy + fv.1 * dir * stand_distance,
        yaw,
        hit_r: slot.hit_r.unwrap_or(18.0),
        sit_r: slot.sit_r.unwrap_or(15.0),
    }
}
