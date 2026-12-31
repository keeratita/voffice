//! Extracted SpaceInner methods (scopes) — see space.rs (module-size ratchet ARCH-01).

use super::*;

impl SpaceInner {
    pub(super) fn recompute_links(&mut self) {
        // Incremental spatial-grid update: only pairs involving moved/joined
        // participants are reevaluated; unchanged pairs keep their link and
        // hysteresis state. Dense u64 pairs avoid per-pair string allocation.
        if self.moved_ids.is_empty() {
            return;
        }
        let mut zone_drift = false;
        let mut moved_floor_uids: HashSet<u64> = HashSet::new();
        let mut removed_uids: HashSet<u64> = HashSet::new();
        let has_links = !self.links.is_empty();
        for id in self.moved_ids.drain() {
            let Some(p) = self.participants.get(&id) else {
                continue;
            };
            if !zone_drift {
                if let Some(prev) = self.voice_zones.get(&id).copied() {
                    if zone_for(p.x, p.y, Some(prev)) != prev {
                        zone_drift = true;
                    }
                }
            }
            if self.world.region_of(p.x, p.y).is_none() {
                moved_floor_uids.insert(p.uid);
            } else if has_links {
                removed_uids.insert(p.uid);
            }
        }
        let mut changed = false;
        if !removed_uids.is_empty() {
            self.links.retain(|(a, b)| {
                let drop = removed_uids.contains(a) || removed_uids.contains(b);
                if drop {
                    changed = true;
                    false
                } else {
                    true
                }
            });
        }
        // When every mover is inside a Region, no floor link grid needs to be built.
        if moved_floor_uids.is_empty() {
            if changed || zone_drift {
                self.scopes_dirty = true;
            }
            return;
        }

        const CONNECT_R_SQ: f64 = CONNECT_R * CONNECT_R;
        const DROP_R_SQ: f64 = DROP_R * DROP_R;
        let mut positions: Vec<(u64, f64, f64)> = Vec::with_capacity(self.participants.len());
        let mut moved_indices: Vec<usize> = Vec::with_capacity(moved_floor_uids.len());
        let mut grid: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        for p in self.participants.values() {
            if self.world.region_of(p.x, p.y).is_some() {
                continue;
            }
            let idx = positions.len();
            positions.push((p.uid, p.x, p.y));
            if moved_floor_uids.contains(&p.uid) {
                moved_indices.push(idx);
            }
            let cell = (
                (p.x / LINK_GRID_CELL).floor() as i32,
                (p.y / LINK_GRID_CELL).floor() as i32,
            );
            grid.entry(cell).or_default().push(idx);
        }
        for i in moved_indices {
            let (auid, ax, ay) = positions[i];
            let cx = (ax / LINK_GRID_CELL).floor() as i32;
            let cy = (ay / LINK_GRID_CELL).floor() as i32;
            for dy in -2..=2 {
                for dx in -2..=2 {
                    if let Some(bucket) = grid.get(&(cx + dx, cy + dy)) {
                        for &j in bucket {
                            if j == i {
                                continue;
                            }
                            let (buid, bx, by) = positions[j];
                            if moved_floor_uids.contains(&buid) && j < i {
                                continue; // pair of two movers handled once
                            }
                            let pdx = ax - bx;
                            let pdy = ay - by;
                            let d_sq = pdx * pdx + pdy * pdy;
                            let pair = if auid < buid {
                                (auid, buid)
                            } else {
                                (buid, auid)
                            };
                            let existed = self.links.contains(&pair);
                            let active = if existed {
                                d_sq < DROP_R_SQ
                            } else {
                                d_sq < CONNECT_R_SQ
                            };
                            if active && !existed {
                                self.links.insert(pair);
                                changed = true;
                            } else if !active && existed {
                                self.links.remove(&pair);
                                changed = true;
                            }
                        }
                    }
                }
            }
        }
        if changed || zone_drift {
            self.scopes_dirty = true;
        }
    }

    // -- listen-only stage queue / speaker selection ----

    /// Scope = the *other* participants one is in conversation with (the
    /// member list never contains oneself — the client connects outward).
    /// Regions: capacity by arrival order — the local participant is always
    /// admitted, then the earliest
    /// (cap-1) others by (tick, id). Floor: connected components over links.
    pub(super) fn push_scope_diffs(&mut self, now: u64) {
        self.scopes_dirty = false;
        let ids: Vec<String> = self.participants.keys().cloned().collect();
        let mut region_order: HashMap<String, Vec<(u64, String)>> = HashMap::new();
        for (r, list) in &self.region_arrival {
            let mut live: Vec<(u64, String)> = list
                .iter()
                .filter(|(_, x)| self.participants.contains_key(x))
                .cloned()
                .collect();
            live.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            region_order.insert(r.clone(), live);
        }
        // Dense index maps: links are keyed by uid; scopes hold session ids.
        let mut uid_index: HashMap<u64, usize> = HashMap::new();
        for (i, id) in ids.iter().enumerate() {
            if let Some(p) = self.participants.get(id) {
                uid_index.insert(p.uid, i);
            }
        }
        let mut parent: Vec<usize> = (0..ids.len()).collect();
        fn find(parent: &mut [usize], mut x: usize) -> usize {
            while parent[x] != x {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            x
        }
        for (ua, ub) in &self.links {
            if let (Some(&ia), Some(&ib)) = (uid_index.get(ua), uid_index.get(ub)) {
                let ra = find(&mut parent, ia);
                let rb = find(&mut parent, ib);
                if ra != rb {
                    parent[rb] = ra;
                }
            }
        }
        // Desired membership/role per participant. Values are deliberately not
        // allocated for unchanged floor cohorts.
        let mut desired: HashMap<String, (Option<String>, HashSet<String>, VoiceRole, bool)> =
            HashMap::new();
        let mut new_zones: Vec<(String, (i32, i32))> = Vec::new();

        // Region cohorts: bounded arrival caps, large-room stage, café huddles.
        let mut stage_changed: HashSet<String> = HashSet::new();
        let mut stage_dissolved: HashSet<String> = HashSet::new();
        for (region, arrivals) in &region_order {
            let kind = self.world.kind_of(region).unwrap_or("");
            let cap = self.world.cap_of(region).unwrap_or(0) as usize;
            // Listen-only stage needs a media distributor: with SFU enabled
            // listeners subscribe to speakers in the LiveKit room. Without
            // SFU a >10 large-room cohort falls back to bounded spatial
            // huddles so participants can still talk and share in groups
            // instead of becoming silent receive-only listeners.
            let area = if cap > 0 {
                VoiceArea::Bounded(cap)
            } else if kind == "large" && self.sfu.is_some() {
                VoiceArea::AllHands
            } else {
                VoiceArea::Huddle
            };
            let members: Vec<VoiceMember> = arrivals
                .iter()
                .filter_map(|(_, id)| {
                    let p = self.participants.get(id)?;
                    if self.world.region_of(p.x, p.y).map(|r| r.id.as_str())
                        != Some(region.as_str())
                    {
                        return None;
                    }
                    Some(VoiceMember {
                        id: id.clone(),
                        x: p.x,
                        y: p.y,
                    })
                })
                .collect();
            if members.is_empty() {
                continue;
            }
            let is_stage = area == VoiceArea::AllHands && members.len() > MAX_VOICE_SCOPE;
            let sfu_cohort = self.sfu_region_eligible(region, members.len());
            if is_stage {
                let prev_speakers = self.stage_speakers.get(region).cloned();
                let prev_queue = self.stage_queue.get(region).cloned();
                self.fill_stage_speakers(region, &members);
                let next_speakers = self.stage_speakers.get(region).cloned();
                let next_queue = self.stage_queue.get(region).cloned();
                if prev_speakers != next_speakers || prev_queue != next_queue {
                    stage_changed.insert(region.clone());
                }
                // Feed policy with speakers first so it assigns exactly the
                // current stage roster (≤3 speakers, mutually meshed) and the
                // remaining members as listeners.
                let speakers = next_speakers.unwrap_or_default();
                let mut ordered: Vec<VoiceMember> = Vec::with_capacity(members.len());
                for sid in &speakers {
                    if let Some(m) = members.iter().find(|m| &m.id == sid) {
                        ordered.push(m.clone());
                    }
                }
                for m in &members {
                    if !speakers.contains(&m.id) {
                        ordered.push(m.clone());
                    }
                }
                for mut assignment in assign_area(region, area, &ordered, &self.voice_zones) {
                    if let Some(zone) = assignment.zone {
                        new_zones.push((assignment.id.clone(), zone));
                    }
                    // An SFU-backed stage routes media through LiveKit,
                    // so no server-scope mesh partners are formed.
                    if sfu_cohort {
                        assignment.partners.clear();
                    }
                    desired.insert(
                        assignment.id,
                        (
                            Some(region.clone()),
                            assignment.partners.into_iter().collect(),
                            assignment.role,
                            assignment.listen_only,
                        ),
                    );
                }
            } else {
                let had_stage = self.stage_speakers.remove(region).is_some()
                    || self.stage_queue.remove(region).is_some()
                    || self.stage_yielded.remove(region).is_some();
                if had_stage {
                    stage_dissolved.insert(region.clone());
                }
                for mut assignment in assign_area(region, area, &members, &self.voice_zones) {
                    if let Some(zone) = assignment.zone {
                        new_zones.push((assignment.id.clone(), zone));
                    }
                    if sfu_cohort {
                        assignment.partners.clear();
                    }
                    desired.insert(
                        assignment.id,
                        (
                            Some(region.clone()),
                            assignment.partners.into_iter().collect(),
                            assignment.role,
                            assignment.listen_only,
                        ),
                    );
                }
            }
        }
        // Floor cohorts: link-component members, then bounded spatial huddles.
        let mut floor_components: HashMap<usize, Vec<usize>> = HashMap::new();
        for (i, id) in ids.iter().enumerate() {
            let Some(p) = self.participants.get(id) else {
                continue;
            };
            if self.world.region_of(p.x, p.y).is_some() {
                continue;
            }
            let root = find(&mut parent, i);
            floor_components.entry(root).or_default().push(i);
        }
        let mut floor_groups: Vec<Vec<usize>> = floor_components.into_values().collect();
        for group in &mut floor_groups {
            group.sort_by_key(|&i| self.participants.get(&ids[i]).map(|p| p.uid).unwrap_or(0));
        }
        floor_groups.sort_by_key(|g| g.first().copied().unwrap_or(usize::MAX));
        for group in floor_groups {
            let members: Vec<VoiceMember> = group
                .iter()
                .map(|&i| {
                    let p = self.participants.get(&ids[i]).unwrap();
                    VoiceMember {
                        id: p.id.clone(),
                        x: p.x,
                        y: p.y,
                    }
                })
                .collect();
            for assignment in assign_area("floor", VoiceArea::Huddle, &members, &self.voice_zones) {
                if let Some(zone) = assignment.zone {
                    new_zones.push((assignment.id.clone(), zone));
                }
                desired.insert(
                    assignment.id,
                    (
                        None,
                        assignment.partners.into_iter().collect(),
                        assignment.role,
                        assignment.listen_only,
                    ),
                );
            }
        }
        for (id, zone) in new_zones {
            self.voice_zones.insert(id, zone);
        }

        let active_stage_payloads: HashMap<String, StagePayload> = region_order
            .keys()
            .filter(|region| self.stage_speakers.contains_key(*region))
            .map(|region| (region.clone(), self.stage_state(region, true)))
            .collect();
        let mut split: HashSet<String> = HashSet::new();
        let mut region_entered: Vec<(String, String)> = Vec::new();
        for id in &ids {
            let Some((want_region, want, want_role, want_listen)) = desired.get(id) else {
                continue;
            };
            let me = self.participants.get_mut(id).unwrap();
            let changed_region = me.scope_region != *want_region;
            let entered_region = if changed_region {
                want_region.clone()
            } else {
                None
            };
            let changed_role = me.voice_role != *want_role || me.listen_only != *want_listen;
            if !changed_region && !changed_role && me.scope == *want {
                continue;
            }
            let mut joined: Vec<String> = want.difference(&me.scope).cloned().collect();
            let mut left: Vec<String> = me.scope.difference(want).cloned().collect();
            joined.sort();
            left.sort();
            me.scope = want.clone();
            me.scope_region = want_region.clone();
            me.scope_version += 1;
            me.voice_role = *want_role;
            me.listen_only = *want_listen;
            me.frame(
                FrameKind::Scope,
                &ScopePayload {
                    region: me.scope_region.clone(),
                    joined,
                    left: left.clone(),
                    version: me.scope_version,
                    full: false,
                    listen_only: me.listen_only,
                    role: me.voice_role.as_str().to_string(),
                },
            );
            if let Some(region) = &want_region {
                if let Some(payload) = active_stage_payloads.get(region) {
                    me.frame(FrameKind::Stage, payload);
                }
            }
            if !left.is_empty() {
                me.frame(
                    FrameKind::ConvoTeardown,
                    &TeardownPayload { drop: left.clone() },
                );
                split.extend(left);
            }
            if let Some(room) = entered_region {
                region_entered.push((id.clone(), room));
            }
        }
        if !split.is_empty() {
            self.pending_offers
                .retain(|(a, b)| !split.contains(a) && !split.contains(b));
        }
        for region in &stage_changed {
            if self.stage_speakers.contains_key(region) {
                self.broadcast_stage(region, true);
            }
        }
        for region in &stage_dissolved {
            self.broadcast_stage(region, false);
        }
        // Wipe any Region session whose last occupant just left
        // (or moved), then deliver RAM catch-up pages to new entrants.
        let live_regions: HashSet<String> = self
            .participants
            .values()
            .filter_map(|p| p.scope_region.clone())
            .collect();
        self.prune_empty_region_sessions(&live_regions);
        for (sid, room) in region_entered {
            self.push_region_history_page(&sid, &room);
        }
        self.enforce_media_scope();
        self.enforce_single_presenter();
        self.prune_share_requests();
        self.sync_sfu_grants(now);
    }

    /// A voice scope for media-publication purposes: inside a named Region
    /// (even solo) or linked to at least one open-floor peer. Listen-only
    /// stage subscribers are reachable for signalling but cannot publish.
    pub(super) fn media_scope_allowed(p: &Participant) -> bool {
        !p.listen_only && (p.scope_region.is_some() || !p.scope.is_empty())
    }

    /// Auto-clear mic/share (and notify + broadcast presence) when a scope
    /// update leaves a participant outside every voice scope or on a
    /// listen-only stage — the server-side complement to the client lock.
    pub(super) fn enforce_media_scope(&mut self) {
        let ids: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| !Self::media_scope_allowed(p) && (p.mic || p.share))
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(p) = self.participants.get_mut(&id) {
                p.mic = false;
                p.share = false;
                p.dirty = true;
                let message = if p.listen_only {
                    MSG_NOT_IN_SCOPE_LISTEN_ONLY
                } else {
                    MSG_NOT_IN_SCOPE_LEFT
                };
                p.frame(FrameKind::Error, &err(ERR_NOT_IN_SCOPE, message));
            }
        }
    }
}
