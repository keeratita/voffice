//! Live map reload methods: revision tracking, map snapshot, and
//! overlay-aware relocation/pruning + MapUpdate.

use super::*;

impl SpaceHandle {
    /// Update the active map revision at boot without broadcasting
    /// (main calls this after loading the SQLite map row).
    pub fn set_map_revision(&self, map_id: &str, map_rev: u32) {
        let mut g = self.inner.lock().unwrap();
        g.world.set_revision(map_id, map_rev);
    }

    /// Current authoritative map doc snapshot.
    pub fn map_snapshot(&self) -> Arc<MapDoc> {
        self.snapshot.read().unwrap().map.clone()
    }

    /// O(1) lock-free desk catalog check against the active map fixtures.
    /// Returns `true` when booted without fixture metadata (e.g. bare map tests).
    pub fn is_known_desk(&self, target_id: &str) -> bool {
        match self.snapshot.read().unwrap().known_desks.as_ref() {
            Some(desks) => desks.contains(target_id),
            None => true,
        }
    }

    /// Live Map Editor publish: atomically swap the authoritative
    /// map, reconcile Home pod overlays, relocate trapped avatars, clear
    /// invalid seats, prune dead RAM caches, auto-release removed pod claims
    /// (audited), and broadcast `map-update` + refreshed presence/scopes.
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
        let db_fixtures = if fixtures_json.is_none() {
            g.db.load_active_map()
                .ok()
                .flatten()
                .map(|r| r.fixtures_json)
        } else {
            None
        };
        let reload = g.world.reload(
            new_map,
            fixtures_json.or(db_fixtures.as_deref()),
            map_id,
            map_rev,
        );
        g.pending_pod_decor.extend(reload.pending_writes);
        for payload in &reload.changed_broadcasts {
            g.unseat_invalid_pod_occupants(&payload.region);
            g.broadcast_pod_decor(payload);
        }

        // Relocate trapped participants / validate seats against the active
        // world (base map + reconciled Home pod overlays) before mutating rows.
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
            let candidate = if g.world.in_bounds(old_x, old_y) && !g.world.blocked(old_x, old_y) {
                (old_x, old_y)
            } else {
                g.world.join_position(old_x, old_y)
            };
            let (nx, ny) = g.admit_position(candidate.0, candidate.1, &username);
            let seat_valid = if seat_id.is_empty() {
                true
            } else {
                g.world
                    .seat(&seat_id)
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

        // Prune RAM caches invalid under the new effective geometry/regions.
        {
            let SpaceInner {
                world,
                last_positions,
                ..
            } = &mut *g;
            last_positions.retain(|_, (x, y)| world.in_bounds(*x, *y) && !world.blocked(*x, *y));
        }
        let live_regions: HashSet<String> = g
            .participants
            .values()
            .filter_map(|p| g.world.region_of(p.x, p.y).map(|r| r.id.clone()))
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
        let allowed_regions: HashSet<String> =
            g.world.regions().iter().map(|r| r.id.clone()).collect();
        g.stage_speakers
            .retain(|region, _| allowed_regions.contains(region));
        g.stage_queue
            .retain(|region, _| allowed_regions.contains(region));
        g.stage_yielded
            .retain(|region, _| allowed_regions.contains(region));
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
        let removed_claims: Vec<(String, String)> = g
            .claims
            .iter()
            .filter(|(rid, _)| g.world.kind_of(rid) != Some("pod"))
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
        let pod_ids: HashSet<String> = g
            .world
            .regions()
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
                g.world
                    .region_of(p.x, p.y)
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
        self.commit(g, true, false);
    }
}
