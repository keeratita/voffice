//! Live map reload methods: revision tracking, map snapshot, and
//! relocation/pruning + MapUpdate.

use super::*;

impl SpaceHandle {
    /// Update the active map revision at boot without broadcasting
    /// (main calls this after loading the SQLite map row).
    pub fn set_map_revision(&self, map_id: &str, map_rev: u32) {
        let mut g = self.inner.lock().unwrap();
        g.map_id = map_id.to_string();
        g.map_rev = map_rev;
    }

    /// Current authoritative map doc snapshot.
    pub fn map_snapshot(&self) -> Arc<MapDoc> {
        self.snapshot.read().unwrap().map.clone()
    }

    /// Live Map Editor publish: atomically swap the authoritative
    /// map, relocate trapped avatars, clear invalid seats, prune dead RAM
    /// caches, auto-release removed pod claims (audited) and broadcast
    /// `map-update` + refreshed presence/scopes without dropping connections.
    pub fn reload_map(&self, new_map: Arc<MapDoc>, map_id: &str, map_rev: u32) {
        self.reload_map_with_fixtures(new_map, None, map_id, map_rev);
    }

    pub fn reload_map_with_fixtures(
        &self,
        new_map: Arc<MapDoc>,
        fixtures_json: Option<&str>,
        map_id: &str,
        map_rev: u32,
    ) {
        let now = now_ms(&self.base);
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        let collision = new_map.derive_collision();
        let wall_grid =
            crate::map::SpatialGrid::from_walls(new_map.size.w, new_map.size.h, &collision);
        if let Some(fixtures) = fixtures_json {
            g.pod_base_info = pod_decor::parse_pod_base_info(&new_map, fixtures);
        } else if let Some(fixtures) = pod_decor::load_initial_fixtures_json(&g.db) {
            g.pod_base_info = pod_decor::parse_pod_base_info(&new_map, &fixtures);
        }
        g.map = new_map;
        g.walls = collision;
        g.wall_grid = wall_grid;
        g.map_id = map_id.to_string();
        g.map_rev = map_rev;
        g.reconcile_pod_decor_for_map();
        let map = g.map.clone();

        // Relocate trapped participants / validate seats before mutating rows.
        let ids: Vec<String> = g.participants.keys().cloned().collect();
        let mut updates: Vec<(String, f64, f64, bool)> = Vec::with_capacity(ids.len());
        for id in &ids {
            let Some(p) = g.participants.get(id) else {
                continue;
            };
            let old_x = p.x;
            let old_y = p.y;
            let username = p.username.clone();
            let seat_id = p.seat.clone();
            let candidate =
                if map.in_bounds(old_x, old_y) && !map.blocked(&g.walls, old_x, old_y, COLLIDER) {
                    (old_x, old_y)
                } else {
                    map.join_position(old_x, old_y)
                };
            let (nx, ny) = g.admit_position(candidate.0, candidate.1, &username);
            let seat_valid = if seat_id.is_empty() {
                true
            } else {
                map.seat(&seat_id)
                    .map(|s| {
                        (nx - s.sx).hypot(ny - s.sy) <= SEAT_PROXIMITY_R
                            || (nx - s.stand_x).hypot(ny - s.stand_y) <= SEAT_PROXIMITY_R
                    })
                    .unwrap_or(false)
            };
            updates.push((id.clone(), nx, ny, seat_valid));
        }
        for (id, nx, ny, seat_valid) in updates {
            if let Some(p) = g.participants.get_mut(&id) {
                p.x = nx;
                p.y = ny;
                p.last_move_at = now;
                p.move_budget = MOVE_BUDGET_MAX_PX;
                p.last_seen = now;
                if !seat_valid {
                    p.seat.clear();
                }
                p.dirty = true;
                p.outbox.set_needs_resync(true);
            }
            g.moved_ids.insert(id);
        }

        // Prune RAM caches invalid under the new geometry/regions.
        let walls = g.walls.clone();
        g.last_positions
            .retain(|_, (x, y)| map.in_bounds(*x, *y) && !map.blocked(&walls, *x, *y, COLLIDER));
        let live_regions: HashSet<String> = g
            .participants
            .values()
            .filter_map(|p| map.region_of(p.x, p.y).map(|r| r.id.clone()))
            .collect();
        let stale_sessions: Vec<String> = g
            .region_sessions
            .keys()
            .filter(|room| !live_regions.contains(*room))
            .cloned()
            .collect();
        for room in stale_sessions {
            g.clear_region_session(&room);
        }
        g.stage_speakers
            .retain(|region, _| map.region(region).is_some());
        g.stage_queue
            .retain(|region, _| map.region(region).is_some());
        g.stage_yielded
            .retain(|region, _| map.region(region).is_some());
        let live_requests: HashSet<String> = g.share_requests.keys().cloned().collect();
        // Scope-region grants/requests tied to removed Regions are dropped.
        let allowed_regions: HashSet<String> = map.regions.iter().map(|r| r.id.clone()).collect();
        g.share_requests.retain(|_, req| {
            req.scope_region
                .as_ref()
                .map(|r| allowed_regions.contains(r))
                .unwrap_or(true)
        });
        g.share_grants.retain(|_, grant| {
            grant
                .scope_region
                .as_ref()
                .map(|r| allowed_regions.contains(r))
                .unwrap_or(true)
        });
        let _ = live_requests;
        let removed_claims: Vec<(String, String)> = g
            .claims
            .iter()
            .filter(|(rid, _)| map.kind_of(rid) != Some("pod"))
            .map(|(rid, row)| (rid.clone(), row.username.clone()))
            .collect();
        for (rid, username) in removed_claims {
            g.claims.remove(&rid);
            g.admitted.remove(&rid);
            g.dirty_claims = true;
            g.pending_audit.push((
                "system".into(),
                "claim_released_map_edit".into(),
                username,
                rid,
            ));
        }
        let pod_ids: HashSet<String> = map
            .regions
            .iter()
            .filter(|r| r.kind == "pod")
            .map(|r| r.id.clone())
            .collect();
        g.admitted.retain(|rid, _| pod_ids.contains(rid));

        // Rebuild region arrival order from participants' new positions.
        g.region_arrival.clear();
        let mut arrivals: Vec<(String, String, u64)> = g
            .participants
            .values()
            .filter_map(|p| {
                map.region_of(p.x, p.y)
                    .map(|r| (r.id.clone(), p.id.clone(), p.uid))
            })
            .collect();
        arrivals.sort_by(|a, b| a.0.cmp(&b.0).then(a.2.cmp(&b.2)));
        for (rid, pid, uid) in arrivals {
            g.region_arrival.entry(rid).or_default().push((uid, pid));
        }
        g.links.clear();
        g.scopes_dirty = true;
        let update = crate::protocol::MapUpdatePayload {
            map_id: map_id.to_string(),
            map_rev,
            map_ref: format!("/maps/{map_id}/{map_rev}/office.json"),
            fixtures_ref: format!("/maps/{map_id}/{map_rev}/fixtures.json"),
        };
        for p in g.participants.values_mut() {
            p.frame(FrameKind::MapUpdate, &update);
            p.dirty = true;
            p.outbox.set_needs_resync(true);
        }
        g.recompute_links();
        g.push_scope_diffs(now);
        g.push_resyncs();
        g.push_presence_deltas();
        self.publish_snapshot(&mut g);
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
    }
}
