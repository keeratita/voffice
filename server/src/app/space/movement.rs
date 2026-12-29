//! Extracted SpaceInner movement handling — see space.rs (module-size ratchet).

use super::*;

impl SpaceInner {
    pub(super) fn handle_move(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let m: MovePayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_MOVE))?;
        // Validate an optional seat reference before rate/position work so
        // a seat-only change survives move-rate coalescing and invalid seat ids
        // never strand a local seated pose (typed resync + authoritative
        // presence seat back to the client).
        let seat_req = m.seat.trim().to_string();
        if seat_req.len() > SEAT_ID_MAX
            || seat_req
                .chars()
                .any(|c| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        {
            self.invalid_seat_resync(&id);
            return Ok(());
        }
        if !seat_req.is_empty() {
            let Some(seat) = self.map.seat(&seat_req) else {
                self.invalid_seat_resync(&id);
                return Ok(());
            };
            if !m.x.is_finite() || !m.y.is_finite() {
                self.resync(&id);
                return Ok(());
            }
            let near = (m.x - seat.sx)
                .hypot(m.y - seat.sy)
                .min((m.x - seat.stand_x).hypot(m.y - seat.stand_y));
            if near > SEAT_PROXIMITY_R {
                self.invalid_seat_resync(&id);
                return Ok(());
            }
        }
        let (prev_seat, over_rate) = {
            let p = self.participants.get_mut(&id).unwrap();
            let prev = p.seat.clone();
            let over = !Self::rate_ok(now, MOVE_WINDOW_MS, MOVE_RATE, &mut p.moves);
            (prev, over)
        };
        let seat_changed = prev_seat != seat_req;
        if over_rate {
            // Excess moves are coalesced (state, safe to drop), but a pending
            // seat transition is applied so remote seated state cannot desync.
            if seat_changed {
                if let Some(p) = self.participants.get_mut(&id) {
                    p.seat = seat_req;
                    p.dirty = true;
                    p.state_dirty = true;
                }
            }
            return Ok(());
        }
        if !m.x.is_finite()
            || !m.y.is_finite()
            || !self.map.in_bounds(m.x, m.y)
            || self.blocked(m.x, m.y)
        {
            self.resync(&id);
            return Ok(());
        }
        let geofence_reject = {
            let p = self.participants.get(&id).unwrap();
            match p.allowed_regions.as_ref().filter(|set| !set.is_empty()) {
                Some(allowed) => match self.map.region_of(m.x, m.y) {
                    Some(r) => !allowed.contains(&r.id),
                    None => true,
                },
                None => false,
            }
        };
        if geofence_reject {
            self.resync(&id);
            return Ok(());
        }
        let (px, py, last_at, move_budget, username, is_guest) = {
            let p = self.participants.get(&id).unwrap();
            (
                p.x,
                p.y,
                p.last_move_at,
                p.move_budget,
                p.username.clone(),
                p.is_guest,
            )
        };
        let dist = (m.x - px).hypot(m.y - py);
        let mut next_budget = move_budget;
        if dist > 0.0 {
            let dt = now.saturating_sub(last_at).max(1) as f64;
            let elapsed_allowance = RUN_U_PER_MS * SPEED_TOLERANCE * dt;
            // Per-frame ceiling: an isolated fast frame is refused even when
            // accumulated budget is available, so elapsed idle time cannot be
            // spent as a single teleport-sized step.
            if dist > TELEPORT_PX || dist > elapsed_allowance.max(MOVE_FRAME_STEP_MAX_PX) {
                tracing::debug!(
                    sid = %mask_name(&self.pepper, &id),
                    from_x = px, from_y = py, to_x = m.x, to_y = m.y,
                    dist, dt, speed = dist / dt,
                    "move rejected (teleport or speed)"
                );
                self.resync(&id);
                return Ok(());
            }
            // Compressed/batched delivery makes consecutive frames arrive a
            // few milliseconds apart even though the client paced them at the
            // supported rate. Refill by elapsed time and charge distance from
            // a capped bucket so a short burst is accepted while sustained
            // average speed stays bounded by the tolerated run ceiling.
            let available = (move_budget + elapsed_allowance).min(MOVE_BUDGET_MAX_PX);
            if dist > available {
                tracing::debug!(
                    sid = %mask_name(&self.pepper, &id),
                    from_x = px, from_y = py, to_x = m.x, to_y = m.y,
                    dist, dt, available,
                    "move rejected (speed budget)"
                );
                self.resync(&id);
                return Ok(());
            }
            next_budget = available - dist;
            // Swept collision: endpoint-only checks let a crafted client hop
            // across a thin wall. Domain helper samples every <=5px (< collider
            // radius/2) along the segment so no wall slab/corner can be tunneled.
            if swept_blocked(px, py, m.x, m.y, SWEEP_STEP, |sx, sy| self.blocked(sx, sy)) {
                tracing::debug!(
                    sid = %mask_name(&self.pepper, &id),
                    from_x = px, from_y = py, to_x = m.x, to_y = m.y,
                    "move rejected (swept wall)"
                );
                self.resync(&id);
                return Ok(());
            }
        }
        // Locked pod boundary gate. Entering a locked pod requires the
        // owner or an admitted guest; the move is rejected + self-resynced.
        let locked_reject = {
            let p = self.participants.get(&id).unwrap();
            match self.map.region_of(m.x, m.y) {
                Some(new_r)
                    if new_r.kind == "pod"
                        && !self
                            .map
                            .region_of(p.x, p.y)
                            .map(|r| r.id == new_r.id)
                            .unwrap_or(false)
                        && self.pod_locked(&new_r.id)
                        && !self.pod_allows(&new_r.id, &p.username) =>
                {
                    Some(new_r.id.clone())
                }
                _ => None,
            }
        };
        if let Some(region) = locked_reject {
            self.pod_locked_resync(&id, &region);
            return Ok(());
        }
        // Pod room-timeout entry gate (same self-resync idiom).
        let timeout_reject = {
            let p = self.participants.get(&id).unwrap();
            match self.map.region_of(m.x, m.y) {
                Some(new_r)
                    if new_r.kind == "pod"
                        && self.room_timeout_blocks(&p.username, &new_r.id, now) =>
                {
                    Some(new_r.id.clone())
                }
                _ => None,
            }
        };
        if let Some(region) = timeout_reject {
            self.room_timeout_resync(&id, &region);
            return Ok(());
        }
        let mut region_changed = false;
        {
            let p = self.participants.get_mut(&id).unwrap();
            let old = self.map.region_of(p.x, p.y).map(|r| r.id.clone());
            p.x = m.x;
            p.y = m.y;
            if m.dir == "left" || m.dir == "right" {
                p.dir = m.dir;
            }
            p.run = m.run;
            p.seat = seat_req;
            if seat_changed {
                p.state_dirty = true;
            }
            // Seat-only/stationary frames keep the prior movement timestamp so
            // an immediate stand-up is not speed-rejected against the seat
            // frame clock.
            if dist > 0.0 {
                p.last_move_at = now;
                p.move_budget = next_budget;
            }
            p.dirty = true;
            let new = self.map.region_of(p.x, p.y).map(|r| r.id.clone());
            if old != new {
                region_changed = true;
                self.snapshot_dirty = true;
                if let Some(r) = old {
                    if let Some(list) = self.region_arrival.get_mut(&r) {
                        list.retain(|(_, x)| x != &id);
                    }
                }
                if let Some(r) = new {
                    self.region_arrival
                        .entry(r)
                        .or_default()
                        .push((now, id.clone()));
                }
            }
        }
        if !is_guest {
            self.last_positions.insert(username, (m.x, m.y));
        }
        self.moved_ids.insert(id);
        if region_changed {
            self.scopes_dirty = true;
        }
        Ok(())
    }

    /// Reject an invalid/unknown/too-far seat reference with a typed
    /// error and authoritative self presence (empty/stored seat resyncs the
    /// client's local pose).
    pub(super) fn invalid_seat_resync(&mut self, id: &str) {
        let snap = {
            let Some(p) = self.participants.get(id) else {
                return;
            };
            self.presence_for(p, id)
        };
        if let Some(p) = self.participants.get_mut(id) {
            p.frame(FrameKind::Error, &err(ERR_INVALID_SEAT, MSG_INVALID_SEAT));
            p.frame_with_priority(FrameKind::Presence, &snap, OutPriority::Protected);
        }
    }

    pub(super) fn resync(&mut self, id: &str) {
        // snapshot the authoritative state (the rejected move was ignored)
        Metrics::bump(&self.metrics, &MetricsKey::MovesRejected);
        let snap = {
            let p = self.participants.get(id).unwrap();
            self.presence_for(p, id)
        };
        if let Some(p) = self.participants.get_mut(id) {
            p.frame(FrameKind::Error, &err(ERR_INVALID_MOVE, MSG_INVALID_MOVE));
            p.frame_with_priority(FrameKind::Presence, &snap, OutPriority::Protected);
        }
    }

    /// Reject entry into a pod where the account has an active room
    /// timeout (same self-resync idiom as locked pods).
    pub(super) fn room_timeout_resync(&mut self, id: &str, _region_id: &str) {
        let snap = {
            let Some(p) = self.participants.get(id) else {
                return;
            };
            self.presence_for(p, id)
        };
        if let Some(p) = self.participants.get_mut(id) {
            p.frame(
                FrameKind::Error,
                &err(ERR_ROOM_TIMEOUT, MSG_ROOM_TIMEOUT_BLOCKED),
            );
            p.frame_with_priority(FrameKind::Presence, &snap, OutPriority::Protected);
        }
    }

    /// Locked-pod entry refusal — keep the previous position and send a
    /// typed error plus the authoritative self snapshot (same resync idiom as
    /// rejected moves, without counting as an invalid move).
    pub(super) fn pod_locked_resync(&mut self, id: &str, _region_id: &str) {
        let snap = {
            let Some(p) = self.participants.get(id) else {
                return;
            };
            self.presence_for(p, id)
        };
        if let Some(p) = self.participants.get_mut(id) {
            p.frame(FrameKind::Error, &err(ERR_POD_LOCKED, MSG_POD_LOCKED));
            p.frame_with_priority(FrameKind::Presence, &snap, OutPriority::Protected);
        }
    }
}
