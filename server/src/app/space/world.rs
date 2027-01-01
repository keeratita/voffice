//! Active Map geometry and Home pod overlay module.
//!
//! Encapsulates the compiled `MapDoc`, derived collision walls and `SpatialGrid`,
//! parsed base-fixture metadata (pod base furniture + bookable desk IDs), and
//! active per-pod customization overlays so no Space caller can query base map
//! collision or seats while bypassing Home pod decoration.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use super::pod_decor::{self, PendingPodDecorWrite, PodBaseInfo, PodDecorState};
use crate::db::PodDecorRow;
use crate::domain::collision::COLLIDER;
use crate::map::{MapDoc, Region, Room, SeatPoint, SpatialGrid, Wall};
use crate::messages::*;
use crate::protocol::{PodDecorDoc, PodDecorEntryWire, PodDecorPayload, PodDecorSyncPayload};
use voffice_contract::ErrorPayload;

pub(super) struct PodDecorMutation {
    pub(super) write: PendingPodDecorWrite,
    pub(super) broadcast: PodDecorPayload,
}

pub(super) struct ReloadOutcome {
    pub(super) pending_writes: Vec<PendingPodDecorWrite>,
    pub(super) changed_broadcasts: Vec<PodDecorPayload>,
}

pub(super) struct ActiveWorld {
    map: Arc<MapDoc>,
    walls: Vec<Wall>,
    wall_grid: SpatialGrid,
    map_id: String,
    map_rev: u32,
    pod_base_info: HashMap<String, PodBaseInfo>,
    /// Bookable desk IDs extracted from active map fixtures; `None` only when
    /// booted without fixture data (e.g. bare file-boot tests).
    known_desks: Option<Arc<HashSet<String>>>,
    pod_decor: HashMap<String, PodDecorState>,
    pod_decor_solids: Vec<Wall>,
    pod_decor_removed_solids: Vec<Wall>,
    pod_decor_removed_seats: HashSet<String>,
    pod_decor_seats: HashMap<String, SeatPoint>,
}

impl ActiveWorld {
    pub(super) fn new(map: Arc<MapDoc>, fixtures_json: Option<&str>) -> Self {
        let walls = map.derive_collision();
        let wall_grid = SpatialGrid::from_walls(map.size.w, map.size.h, &walls);
        let (pod_base_info, known_desks) = match fixtures_json {
            Some(text) => {
                let (base, desks) = pod_decor::parse_fixtures_metadata(&map, text);
                (base, Some(Arc::new(desks)))
            }
            None => (HashMap::new(), None),
        };
        Self {
            map,
            walls,
            wall_grid,
            map_id: "default".into(),
            map_rev: 1,
            pod_base_info,
            known_desks,
            pod_decor: HashMap::new(),
            pod_decor_solids: Vec::new(),
            pod_decor_removed_solids: Vec::new(),
            pod_decor_removed_seats: HashSet::new(),
            pod_decor_seats: HashMap::new(),
        }
    }

    pub(super) fn map_doc(&self) -> Arc<MapDoc> {
        self.map.clone()
    }

    pub(super) fn map_id(&self) -> &str {
        &self.map_id
    }

    pub(super) fn map_rev(&self) -> u32 {
        self.map_rev
    }

    pub(super) fn set_revision(&mut self, map_id: &str, map_rev: u32) {
        self.map_id = map_id.to_string();
        self.map_rev = map_rev;
    }

    pub(super) fn known_desks(&self) -> Option<Arc<HashSet<String>>> {
        self.known_desks.clone()
    }

    pub(super) fn in_bounds(&self, x: f64, y: f64) -> bool {
        self.map.in_bounds(x, y)
    }

    /// Overlay-aware collision test (base Map walls/solids minus hidden Home
    /// pod base plants, plus custom placed Home pod solids).
    pub(super) fn blocked(&self, x: f64, y: f64) -> bool {
        if self.pod_decor_solids.is_empty() && self.pod_decor_removed_solids.is_empty() {
            return self.wall_grid.blocked(&self.walls, x, y, COLLIDER);
        }
        if self.wall_grid.blocked_except(
            &self.walls,
            &self.pod_decor_removed_solids,
            x,
            y,
            COLLIDER,
        ) {
            return true;
        }
        self.pod_decor_solids.iter().any(|w| {
            crate::domain::collision::circle_overlaps_rect(x, y, COLLIDER, w.x, w.y, w.w, w.h)
        })
    }

    /// Overlay-aware seat lookup (base Map seats + placed Home pod furniture seats).
    pub(super) fn seat(&self, id: &str) -> Option<&SeatPoint> {
        if self.pod_decor_removed_seats.contains(id) {
            return None;
        }
        self.pod_decor_seats.get(id).or_else(|| self.map.seat(id))
    }

    pub(super) fn region_of(&self, x: f64, y: f64) -> Option<&Region> {
        self.map.region_of(x, y)
    }

    pub(super) fn region(&self, id: &str) -> Option<&Region> {
        self.map.region(id)
    }

    pub(super) fn regions(&self) -> &[Region] {
        &self.map.regions
    }

    pub(super) fn kind_of(&self, id: &str) -> Option<&str> {
        self.map.kind_of(id)
    }

    pub(super) fn cap_of(&self, id: &str) -> Option<u64> {
        self.map.cap_of(id)
    }

    pub(super) fn join_position(&self, x: f64, y: f64) -> (f64, f64) {
        self.map.join_position(x, y)
    }

    pub(super) fn pod_room(&self, id: &str) -> Option<&Room> {
        self.map
            .rooms
            .iter()
            .find(|r| r.id == id && r.kind == "pod")
    }

    pub(super) fn valid_pod_seat_ids(&self, region: &str) -> HashSet<String> {
        self.pod_decor
            .get(region)
            .map(|s| s.seats.keys().cloned().collect())
            .unwrap_or_default()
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

    pub(super) fn pod_decor_snapshot(&self, region: &str) -> PodDecorPayload {
        match self.pod_decor.get(region) {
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
        }
    }

    pub(super) fn load_pod_decor_rows(&mut self, rows: Vec<PodDecorRow>) {
        self.pod_decor.clear();
        for row in rows {
            let Some(room) = self.pod_room(&row.region_id).cloned() else {
                continue;
            };
            let Ok(decor) = serde_json::from_str::<PodDecorDoc>(&row.decor_json) else {
                tracing::warn!(region = %row.region_id, "skipping corrupt pod_decor row");
                continue;
            };
            let base = self
                .pod_base_info
                .get(&row.region_id)
                .cloned()
                .unwrap_or_default();
            match pod_decor::validate_pod_decor(&self.map, &room, &base, &decor, &[], &[]) {
                Ok(validated) => {
                    self.pod_decor.insert(
                        row.region_id.clone(),
                        PodDecorState {
                            rev: row.revision,
                            decor,
                            solids_global: validated.solids_global,
                            removed_base_solids: validated.removed_base_solids,
                            removed_seat_ids: validated.removed_seat_ids,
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

    /// Validate and apply a Home pod decoration update, returning the DB write
    /// and broadcast payload on success.
    pub(super) fn apply_pod_decor(
        &mut self,
        region: &str,
        updated_by: &str,
        expected_rev: u64,
        decor: PodDecorDoc,
        participants_in_pod: &[(f64, f64)],
    ) -> Result<PodDecorMutation, ErrorPayload> {
        let Some(room) = self.pod_room(region).cloned() else {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        };
        let current_rev = self.pod_decor.get(region).map(|s| s.rev).unwrap_or(0);
        if expected_rev != current_rev {
            return Err(err(ERR_POD_DECOR_CONFLICT, MSG_POD_DECOR_CONFLICT));
        }
        let base = self.pod_base_info.get(region).cloned().unwrap_or_default();
        let prior_solids = self
            .pod_decor
            .get(region)
            .map(|s| s.solids_global.clone())
            .unwrap_or_default();
        let validated = pod_decor::validate_pod_decor(
            &self.map,
            &room,
            &base,
            &decor,
            &prior_solids,
            participants_in_pod,
        )?;
        let next_rev = current_rev.saturating_add(1);
        let decor_json = serde_json::to_string(&decor)
            .map_err(|_| err(ERR_POD_DECOR_INVALID, MSG_POD_DECOR_INVALID))?;
        let row = PodDecorRow {
            region_id: region.to_string(),
            updated_by: updated_by.to_string(),
            revision: next_rev,
            decor_json,
            updated_at: crate::db::now_secs(),
        };
        self.pod_decor.insert(
            region.to_string(),
            PodDecorState {
                rev: next_rev,
                decor: decor.clone(),
                solids_global: validated.solids_global,
                removed_base_solids: validated.removed_base_solids,
                removed_seat_ids: validated.removed_seat_ids,
                seats: validated.seats,
            },
        );
        self.rebuild_pod_decor_indexes();
        Ok(PodDecorMutation {
            write: PendingPodDecorWrite::Upsert(row),
            broadcast: PodDecorPayload {
                region: region.to_string(),
                rev: next_rev,
                decor: Some(decor),
            },
        })
    }

    /// Reset a Home pod's customization overlay if present.
    pub(super) fn reset_pod_decor(
        &mut self,
        region: &str,
        expected_rev: Option<u64>,
    ) -> Result<Option<PodDecorMutation>, ErrorPayload> {
        let current_rev = self.pod_decor.get(region).map(|s| s.rev).unwrap_or(0);
        if let Some(expected) = expected_rev {
            if expected != current_rev {
                return Err(err(ERR_POD_DECOR_CONFLICT, MSG_POD_DECOR_CONFLICT));
            }
        }
        if self.pod_decor.remove(region).is_none() {
            return Ok(None);
        }
        let next_rev = current_rev.saturating_add(1);
        self.rebuild_pod_decor_indexes();
        Ok(Some(PodDecorMutation {
            write: PendingPodDecorWrite::Delete(region.to_string()),
            broadcast: PodDecorPayload {
                region: region.to_string(),
                rev: next_rev,
                decor: None,
            },
        }))
    }

    /// Atomically swap the active Map and fixtures, reconcile every Home pod
    /// decor overlay against the new geometry, and rebuild overlay indexes.
    pub(super) fn reload(
        &mut self,
        new_map: Arc<MapDoc>,
        fixtures_json: Option<&str>,
        map_id: &str,
        map_rev: u32,
    ) -> ReloadOutcome {
        let walls = new_map.derive_collision();
        let wall_grid = SpatialGrid::from_walls(new_map.size.w, new_map.size.h, &walls);
        if let Some(fixtures) = fixtures_json {
            let (base, desks) = pod_decor::parse_fixtures_metadata(&new_map, fixtures);
            self.pod_base_info = base;
            self.known_desks = Some(Arc::new(desks));
        }
        self.map = new_map;
        self.walls = walls;
        self.wall_grid = wall_grid;
        self.map_id = map_id.to_string();
        self.map_rev = map_rev;

        let regions: Vec<String> = self.pod_decor.keys().cloned().collect();
        let mut pending_writes = Vec::new();
        let mut changed_broadcasts = Vec::new();
        for region in regions {
            let Some(room) = self.pod_room(&region).cloned() else {
                self.pod_decor.remove(&region);
                pending_writes.push(PendingPodDecorWrite::Delete(region.clone()));
                changed_broadcasts.push(PodDecorPayload {
                    region,
                    rev: 0,
                    decor: None,
                });
                continue;
            };
            let base = self.pod_base_info.get(&region).cloned().unwrap_or_default();
            let current = self.pod_decor.get(&region).cloned().unwrap();
            if let Ok(validated) =
                pod_decor::validate_pod_decor(&self.map, &room, &base, &current.decor, &[], &[])
            {
                if let Some(entry) = self.pod_decor.get_mut(&region) {
                    entry.solids_global = validated.solids_global;
                    entry.removed_base_solids = validated.removed_base_solids;
                    entry.removed_seat_ids = validated.removed_seat_ids;
                    entry.seats = validated.seats;
                }
                continue;
            }
            let next_rev = current.rev.saturating_add(1);
            self.pod_decor.remove(&region);
            pending_writes.push(PendingPodDecorWrite::Delete(region.clone()));
            changed_broadcasts.push(PodDecorPayload {
                region,
                rev: next_rev,
                decor: None,
            });
        }
        self.rebuild_pod_decor_indexes();
        ReloadOutcome {
            pending_writes,
            changed_broadcasts,
        }
    }

    fn rebuild_pod_decor_indexes(&mut self) {
        self.pod_decor_solids.clear();
        self.pod_decor_removed_solids.clear();
        self.pod_decor_removed_seats.clear();
        self.pod_decor_seats.clear();
        for state in self.pod_decor.values() {
            self.pod_decor_solids
                .extend_from_slice(&state.solids_global);
            self.pod_decor_removed_solids
                .extend_from_slice(&state.removed_base_solids);
            self.pod_decor_removed_seats
                .extend(state.removed_seat_ids.iter().cloned());
            for (k, v) in &state.seats {
                self.pod_decor_seats.insert(k.clone(), v.clone());
            }
        }
    }

    #[cfg(test)]
    pub(super) fn validate_pod_decor(
        &self,
        region: &str,
        decor: &PodDecorDoc,
    ) -> Result<(), ErrorPayload> {
        let Some(room) = self.pod_room(region) else {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        };
        let base = self.pod_base_info.get(region).cloned().unwrap_or_default();
        pod_decor::validate_pod_decor(&self.map, room, &base, decor, &[], &[]).map(|_| ())
    }

    #[cfg(test)]
    pub(super) fn pod_base_plant_rect(&self, region: &str) -> Option<Wall> {
        self.pod_base_info
            .get(region)
            .and_then(|info| info.plant_rect_global)
    }

    #[cfg(test)]
    pub(super) fn pod_decor_rev(&self, region: &str) -> Option<u64> {
        self.pod_decor.get(region).map(|s| s.rev)
    }
}
