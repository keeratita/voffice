//! Extracted SpaceInner methods (pods) — see space.rs (module-size ratchet ARCH-01).

use super::*;

impl SpaceInner {
    pub(super) fn wire_claims(&self) -> Vec<ClaimWire> {
        let mut v: Vec<ClaimWire> = self
            .claims
            .values()
            .map(|row| {
                let mut admitted: Vec<String> = self
                    .admitted
                    .get(&row.region_id)
                    .map(|set| set.iter().cloned().collect())
                    .unwrap_or_default();
                admitted.sort();
                ClaimWire {
                    region_id: row.region_id.clone(),
                    owner: crate::protocol::OwnerWire {
                        name: row.name.clone(),
                        hue: if row.hue.is_empty() {
                            hue_of(&row.name)
                        } else {
                            row.hue.clone()
                        },
                    },
                    locked: row.locked,
                    admitted,
                }
            })
            .collect();
        v.sort_by(|a, b| a.region_id.cmp(&b.region_id));
        v
    }

    /// Whether `username` may occupy/enter a pod region. Unclaimed pods
    /// and unlocked pods are open; locked pods allow the owner + admitted
    /// guests only.
    pub(super) fn pod_allows(&self, region_id: &str, username: &str) -> bool {
        let Some(row) = self.claims.get(region_id) else {
            return true;
        };
        if !row.locked {
            return true;
        }
        row.username == username
            || self
                .admitted
                .get(region_id)
                .map(|set| set.contains(username))
                .unwrap_or(false)
    }

    pub(super) fn pod_locked(&self, region_id: &str) -> bool {
        self.claims
            .get(region_id)
            .map(|row| row.locked)
            .unwrap_or(false)
    }

    /// Find the closest walkable point outside `rg` (scanning just past
    /// the Region border; wall/furniture collision narrows to door corridors).
    /// `username` keeps the fallback from landing inside another locked pod.
    pub(super) fn ejection_point(
        &self,
        rg: &Region,
        from_x: f64,
        from_y: f64,
        username: &str,
    ) -> (f64, f64) {
        let valid = |x: f64, y: f64| -> bool {
            if !self.world.in_bounds(x, y) || self.world.blocked(x, y) {
                return false;
            }
            if self.world.region_of(x, y).map(|r| r.id.as_str()) == Some(rg.id.as_str()) {
                return false;
            }
            if let Some(other) = self.world.region_of(x, y) {
                if other.kind == "pod"
                    && self.pod_locked(&other.id)
                    && !self.pod_allows(&other.id, username)
                {
                    return false;
                }
            }
            true
        };
        let mut best: Option<(f64, f64)> = None;
        let mut best_d = f64::INFINITY;
        for pad in [18.0_f64, 26.0, 36.0, 48.0, 64.0] {
            let mut x = rg.x;
            while x <= rg.x + rg.w + 0.01 {
                for (cx, cy) in [(x, rg.y - pad), (x, rg.y + rg.h + pad)] {
                    if valid(cx, cy) {
                        let d = (cx - from_x).hypot(cy - from_y);
                        if d < best_d {
                            best_d = d;
                            best = Some((cx, cy));
                        }
                    }
                }
                x += 12.0;
            }
            let mut y = rg.y;
            while y <= rg.y + rg.h + 0.01 {
                for (cx, cy) in [(rg.x - pad, y), (rg.x + rg.w + pad, y)] {
                    if valid(cx, cy) {
                        let d = (cx - from_x).hypot(cy - from_y);
                        if d < best_d {
                            best_d = d;
                            best = Some((cx, cy));
                        }
                    }
                }
                y += 12.0;
            }
        }
        best.unwrap_or_else(|| self.world.join_position(from_x, from_y))
    }

    /// Relocate a join coordinate that would place an unauthorized
    /// account inside a locked pod (e.g. its RAM last-position predates a lock).
    pub(super) fn admit_position(&self, x: f64, y: f64, username: &str) -> (f64, f64) {
        if let Some(rg) = self.world.region_of(x, y) {
            if rg.kind == "pod"
                && ((self.pod_locked(&rg.id) && !self.pod_allows(&rg.id, username))
                    || self.room_timeout_blocks(username, &rg.id, self.now))
            {
                return self.ejection_point(rg, x, y, username);
            }
        }
        (x, y)
    }

    pub(super) fn handle_claim(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let c: ClaimPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_CLAIM))?;
        if self
            .participants
            .get(&id)
            .map(|p| p.is_guest)
            .unwrap_or(false)
        {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_GUEST_CLAIM));
        }
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, CLAIM_WINDOW_MS, 1, &mut me.claim_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_CLAIM));
            }
        }
        let release = frame.kind == FrameKind::Release;
        if self.world.cap_of(&c.region).is_none() || !c.region.starts_with("pod") {
            return Err(err(ERR_CLAIM_NOT_INSIDE, MSG_CLAIM_NOT_INSIDE_NOT_POD));
        }
        let (username, name, hue, x, y) = {
            let me = self.participants.get(&id).unwrap();
            (
                me.username.clone(),
                me.name.clone(),
                me.hue.clone(),
                me.x,
                me.y,
            )
        };
        if release {
            match self.claims.get(&c.region) {
                Some(row) if row.username == username => {
                    self.claims.remove(&c.region);
                    self.admitted.remove(&c.region);
                    self.dirty_claims = true;
                    Metrics::bump(&self.metrics, &MetricsKey::ClaimsChanged);
                    self.push_claims();
                    return Ok(());
                }
                _ => return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_NOT_OWNER)),
            }
        }
        // claim: server-verified in-pod membership
        if self.world.region_of(x, y).map(|r| r.id.clone()).as_deref() != Some(c.region.as_str()) {
            return Err(err(ERR_CLAIM_NOT_INSIDE, MSG_CLAIM_NOT_INSIDE_OUTSIDE));
        }
        if self.claims.values().any(|row| row.username == username) {
            return Err(err(ERR_CLAIM_LIMIT, MSG_CLAIM_LIMIT));
        }
        if self.claims.contains_key(&c.region) {
            return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_ALREADY));
        }
        self.admitted.remove(&c.region);
        self.claims.insert(
            c.region.clone(),
            ClaimRow {
                space_id: persistence::SPACE_ID.into(),
                username,
                name,
                hue,
                region_id: c.region,
                claimed_at: now / 1000, // logical clock → uptime seconds (display-only)
                locked: false,
            },
        );
        self.dirty_claims = true;
        Metrics::bump(&self.metrics, &MetricsKey::ClaimsChanged);
        self.push_claims();
        Ok(())
    }

    /// Owner locks/unlocks their claimed pod (an admin "keeper" may
    /// force-unlock only, audited, to recover an abandoned/abusive lock).
    /// Locking auto-admits current non-owner occupants, clears retained Region
    /// chat history for the room, and persists `locked` on the claim row.
    pub(super) fn handle_pod_lock(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: PodLockPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_POD_LOCK))?;
        if self.world.kind_of(&r.region) != Some("pod") {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        }
        let (username, is_admin) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (me.username.clone(), me.is_admin)
        };
        let Some(claim) = self.claims.get(&r.region).cloned() else {
            return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_NOT_CLAIMED));
        };
        let is_owner = claim.username == username;
        if !is_owner && !(is_admin && !r.locked) {
            return Err(err(ERR_POD_NOT_OWNED, MSG_POD_NOT_OWNED_LOCK));
        }
        if claim.locked == r.locked {
            return Ok(());
        }
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, POD_OPS_WINDOW_MS, POD_OPS_RATE, &mut p.pod_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_POD));
            }
        }
        if r.locked {
            let mut guests = HashSet::new();
            for p in self.participants.values() {
                if p.username != claim.username
                    && self.world.region_of(p.x, p.y).map(|rg| rg.id.as_str())
                        == Some(r.region.as_str())
                    && guests.len() < POD_GUESTS_MAX
                {
                    guests.insert(p.username.clone());
                }
            }
            if guests.is_empty() {
                self.admitted.remove(&r.region);
            } else {
                self.admitted.insert(r.region.clone(), guests);
            }
            self.clear_region_session(&r.region);
            if let Err(e) = self.db.purge_chat_history_room(&r.region) {
                tracing::warn!(err = %e, "locked pod history purge failed");
            }
            if let Some(row) = self.claims.get_mut(&r.region) {
                row.locked = true;
            }
        } else {
            self.admitted.remove(&r.region);
            if let Some(row) = self.claims.get_mut(&r.region) {
                row.locked = false;
            }
            if !is_owner {
                let actor_ref = mask_name(&self.pepper, &username);
                let owner_ref = mask_name(&self.pepper, &claim.username);
                self.pending_audit.push((
                    actor_ref,
                    "unlock_pod".into(),
                    owner_ref,
                    r.region.clone(),
                ));
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                tracing::info!(
                    actor = %mask_name(&self.pepper, &username),
                    pod = %r.region,
                    "keeper force-unlocked pod"
                );
            }
        }
        self.dirty_claims = true;
        Metrics::bump(&self.metrics, &MetricsKey::ClaimsChanged);
        self.push_claims();
        Ok(())
    }

    /// Outsider knocks on a nearby locked pod; the online owner gets a
    /// `knock-out` request (offline owner → `owner_offline`). Knock pacing is
    /// per-session, all-or-nothing validated before consuming the bucket.
    pub(super) fn handle_knock(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: KnockPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_KNOCK))?;
        let (sender_username, sender_name, sender_hue, sender_x, sender_y) = {
            let Some(p) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (p.username.clone(), p.name.clone(), p.hue.clone(), p.x, p.y)
        };
        let Some(claim) = self.claims.get(&r.region).cloned() else {
            return Err(err(ERR_POD_UNLOCKED, MSG_POD_UNLOCKED));
        };
        if !claim.locked {
            return Err(err(ERR_POD_UNLOCKED, MSG_POD_UNLOCKED));
        }
        if claim.username == sender_username
            || self
                .admitted
                .get(&r.region)
                .map(|set| set.contains(&sender_username))
                .unwrap_or(false)
        {
            return Err(err(ERR_ALREADY_ALLOWED, MSG_ALREADY_ALLOWED));
        }
        let Some(rg) = self.world.region(&r.region) else {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
        };
        let dx = (rg.x - sender_x).max(0.0).max(sender_x - (rg.x + rg.w));
        let dy = (rg.y - sender_y).max(0.0).max(sender_y - (rg.y + rg.h));
        if dx.hypot(dy) > POD_KNOCK_RADIUS {
            return Err(err(ERR_NOT_NEAR_POD, MSG_NOT_NEAR_POD));
        }
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, KNOCK_WINDOW_MS, KNOCK_RATE, &mut p.knock_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_KNOCK));
            }
        }
        let Some(owner_id) = self.by_username.get(&claim.username).cloned() else {
            return Err(err(ERR_OWNER_OFFLINE, MSG_OWNER_OFFLINE));
        };
        let out = KnockOutPayload {
            region: r.region,
            from: id,
            username: sender_username,
            name: sender_name,
            hue: sender_hue,
        };
        if let Some(owner) = self.participants.get_mut(&owner_id) {
            owner.frame(FrameKind::KnockOut, &out);
            Ok(())
        } else {
            Err(err(ERR_OWNER_OFFLINE, MSG_OWNER_OFFLINE))
        }
    }

    /// Owner decides on a knocker / removes a guest by durable username.
    /// `admitted: true` admits and sends `knock-result {accepted:true}`;
    /// `false` denies a knocker or revokes a guest (ejecting them if inside).
    pub(super) fn handle_pod_guest(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: PodGuestPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_POD_GUEST))?;
        let username = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            me.username.clone()
        };
        let Some(claim) = self.claims.get(&r.region).cloned() else {
            return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_NOT_CLAIMED));
        };
        if claim.username != username {
            return Err(err(ERR_POD_NOT_OWNED, MSG_POD_NOT_OWNED_GUESTS));
        }
        if !claim.locked {
            return Err(err(ERR_POD_UNLOCKED, MSG_POD_UNLOCKED));
        }
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, POD_OPS_WINDOW_MS, POD_OPS_RATE, &mut p.pod_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_POD));
            }
        }
        let target = r.target.trim().to_ascii_lowercase();
        if target.is_empty() || target == claim.username {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_GUEST_TARGET));
        }
        let target_id = self.by_username.get(&target).cloned();
        let owner_name = claim.name.clone();
        if r.admitted {
            if target_id.is_none() {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_OFFLINE));
            }
            let set = self.admitted.entry(r.region.clone()).or_default();
            if !set.contains(&target) {
                if set.len() >= POD_GUESTS_MAX {
                    return Err(err(ERR_POD_GUEST_LIMIT, MSG_POD_GUEST_LIMIT));
                }
                set.insert(target.clone());
                self.dirty_claims = true;
                Metrics::bump(&self.metrics, &MetricsKey::ClaimsChanged);
                self.push_claims();
            }
            if let Some(tid) = target_id {
                if let Some(p) = self.participants.get_mut(&tid) {
                    p.frame(
                        FrameKind::KnockResult,
                        &KnockResultPayload {
                            region: r.region,
                            accepted: true,
                            by: owner_name,
                        },
                    );
                }
            }
            return Ok(());
        }
        // Deny a knocker or revoke an admitted guest.
        let was_admitted = self
            .admitted
            .get_mut(&r.region)
            .map(|set| set.remove(&target))
            .unwrap_or(false);
        let inside = target_id
            .as_ref()
            .and_then(|tid| self.participants.get(tid))
            .map(|p| {
                self.world.region_of(p.x, p.y).map(|rg| rg.id.as_str()) == Some(r.region.as_str())
            })
            .unwrap_or(false);
        if let Some(tid) = target_id {
            if inside {
                if let Some(p) = self.participants.get_mut(&tid) {
                    p.frame(FrameKind::Error, &err(ERR_POD_EVICTED, MSG_POD_EVICTED));
                }
                self.eject_from_region(&tid, &r.region, now);
            } else if let Some(p) = self.participants.get_mut(&tid) {
                p.frame(
                    FrameKind::KnockResult,
                    &KnockResultPayload {
                        region: r.region.clone(),
                        accepted: false,
                        by: owner_name,
                    },
                );
            }
        }
        if was_admitted || inside {
            self.dirty_claims = true;
            Metrics::bump(&self.metrics, &MetricsKey::ClaimsChanged);
            self.push_claims();
        }
        Ok(())
    }

    /// Move a guest out of a locked pod to a walkable point outside its
    /// border; updates authoritative position/scopes and sends a self resync.
    pub(super) fn eject_from_region(&mut self, id: &str, region_id: &str, now: u64) {
        let Some(rg) = self.world.region(region_id).cloned() else {
            return;
        };
        let Some((x0, y0, username)) = self
            .participants
            .get(id)
            .map(|p| (p.x, p.y, p.username.clone()))
        else {
            return;
        };
        if self.world.region_of(x0, y0).map(|r| r.id.as_str()) != Some(region_id) {
            return;
        }
        let (ex, ey) = self.ejection_point(&rg, x0, y0, &username);
        let snap = {
            let (muted, timed_out) = self.presence_flags(&username, self.now);
            let Some(p) = self.participants.get_mut(id) else {
                return;
            };
            p.x = ex;
            p.y = ey;
            p.dir = "right".into();
            p.run = false;
            p.last_move_at = now;
            p.move_budget = MOVE_BUDGET_MAX_PX;
            p.last_seen = now;
            p.mic = false;
            p.share = false;
            p.seat.clear();
            p.dirty = true;
            presence_payload(p, id, muted, timed_out)
        };
        self.last_positions.insert(username, (ex, ey));
        for list in self.region_arrival.values_mut() {
            list.retain(|(_, pid)| pid != id);
        }
        if let Some(new_r) = self.world.region_of(ex, ey) {
            self.region_arrival
                .entry(new_r.id.clone())
                .or_default()
                .push((now, id.to_string()));
        }
        self.moved_ids.insert(id.to_string());
        self.scopes_dirty = true;
        self.snapshot_dirty = true;
        if let Some(p) = self.participants.get_mut(id) {
            p.frame_with_priority(FrameKind::Presence, &snap, OutPriority::Protected);
        }
    }

    pub(super) fn push_claims(&mut self) {
        let list = self.wire_claims();
        // Personalized own-claim id: username is the durable owner identity,
        // never the display name (duplicates are allowed).
        let mine_by_user: HashMap<String, String> = self
            .claims
            .values()
            .map(|row| (row.username.clone(), row.region_id.clone()))
            .collect();
        for p in self.participants.values_mut() {
            let mine = mine_by_user.get(&p.username).cloned();
            p.frame(
                FrameKind::Claims,
                &ClaimsPayload {
                    list: list.clone(),
                    mine,
                },
            );
        }
    }
}
