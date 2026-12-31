//! Extracted SpaceInner movement handling — see space.rs (module-size ratchet).

use super::*;

impl SpaceInner {
    pub(super) fn handle_move(
        &mut self,
        id: &str,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let m: MovePayload = frame
            .into_payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_MOVE))?;
        self.handle_move_fields(id, m.x, m.y, &m.dir, m.run, &m.seat, now)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn handle_move_fields(
        &mut self,
        id: &str,
        x: f64,
        y: f64,
        dir: &str,
        run: bool,
        seat_raw: &str,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        // Validate an optional seat reference before rate/position work so
        // a seat-only change survives move-rate coalescing and invalid seat ids
        // never strand a local seated pose (typed resync + authoritative
        // presence seat back to the client).
        let seat_req = seat_raw.trim();
        if seat_req.len() > SEAT_ID_MAX
            || seat_req
                .bytes()
                .any(|b| !(b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
        {
            self.invalid_seat_resync(id);
            return Ok(());
        }
        if !seat_req.is_empty() {
            let Some(seat) = self.effective_seat(seat_req) else {
                self.invalid_seat_resync(id);
                return Ok(());
            };
            if !x.is_finite() || !y.is_finite() {
                self.resync(id);
                return Ok(());
            }
            let near = (x - seat.sx)
                .hypot(y - seat.sy)
                .min((x - seat.stand_x).hypot(y - seat.stand_y));
            if near > SEAT_PROXIMITY_R {
                self.invalid_seat_resync(id);
                return Ok(());
            }
        }
        let (seat_changed, over_rate) = {
            let p = self.participants.get_mut(id).unwrap();
            let changed = p.seat != seat_req;
            let over = !Self::rate_ok(now, MOVE_WINDOW_MS, MOVE_RATE, &mut p.moves);
            (changed, over)
        };
        if over_rate {
            // Excess moves are coalesced (state, safe to drop), but a pending
            // seat transition is applied so remote seated state cannot desync.
            if seat_changed {
                if let Some(p) = self.participants.get_mut(id) {
                    p.seat.clear();
                    p.seat.push_str(seat_req);
                    p.dirty = true;
                    p.state_dirty = true;
                }
            }
            return Ok(());
        }
        if !x.is_finite() || !y.is_finite() || !self.map.in_bounds(x, y) || self.blocked(x, y) {
            self.resync(id);
            return Ok(());
        }
        let new_region = self.map.region_of(x, y);
        let new_region_id = new_region.map(|r| r.id.as_str());
        let (px, py, last_at, move_budget, is_guest) = {
            let p = self.participants.get(id).unwrap();
            let geofence_reject = match p.allowed_regions.as_ref().filter(|set| !set.is_empty()) {
                Some(allowed) => match new_region_id {
                    Some(rid) => !allowed.contains(rid),
                    None => true,
                },
                None => false,
            };
            if geofence_reject {
                self.resync(id);
                return Ok(());
            }
            (p.x, p.y, p.last_move_at, p.move_budget, p.is_guest)
        };
        let dist = (x - px).hypot(y - py);
        let mut next_budget = move_budget;
        if dist > 0.0 {
            let dt = now.saturating_sub(last_at).max(1) as f64;
            let elapsed_allowance = RUN_U_PER_MS * SPEED_TOLERANCE * dt;
            // Per-frame ceiling: an isolated fast frame is refused even when
            // accumulated budget is available, so elapsed idle time cannot be
            // spent as a single teleport-sized step.
            if dist > TELEPORT_PX || dist > elapsed_allowance.max(MOVE_FRAME_STEP_MAX_PX) {
                tracing::debug!(
                    sid = %mask_name(&self.pepper, id),
                    from_x = px, from_y = py, to_x = x, to_y = y,
                    dist, dt, speed = dist / dt,
                    "move rejected (teleport or speed)"
                );
                self.resync(id);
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
                    sid = %mask_name(&self.pepper, id),
                    from_x = px, from_y = py, to_x = x, to_y = y,
                    dist, dt, available,
                    "move rejected (speed budget)"
                );
                self.resync(id);
                return Ok(());
            }
            next_budget = available - dist;
            // Swept collision: endpoint-only checks let a crafted client hop
            // across a thin wall. Domain helper samples every <=5px (< collider
            // radius/2) along the segment so no wall slab/corner can be tunneled.
            if swept_blocked(px, py, x, y, SWEEP_STEP, |sx, sy| self.blocked(sx, sy)) {
                tracing::debug!(
                    sid = %mask_name(&self.pepper, id),
                    from_x = px, from_y = py, to_x = x, to_y = y,
                    "move rejected (swept wall)"
                );
                self.resync(id);
                return Ok(());
            }
        }
        let old_region_id = self.map.region_of(px, py).map(|r| r.id.as_str());
        // Locked pod boundary and pod room-timeout entry gates.
        if let Some(new_r) = new_region {
            if new_r.kind == "pod" {
                let p = self.participants.get(id).unwrap();
                if old_region_id != Some(new_r.id.as_str())
                    && self.pod_locked(&new_r.id)
                    && !self.pod_allows(&new_r.id, &p.username)
                {
                    let region = new_r.id.clone();
                    self.pod_locked_resync(id, &region);
                    return Ok(());
                }
                if self.room_timeout_blocks(&p.username, &new_r.id, now) {
                    let region = new_r.id.clone();
                    self.room_timeout_resync(id, &region);
                    return Ok(());
                }
            }
        }
        let region_changed = old_region_id != new_region_id;
        if region_changed {
            if let Some(r) = old_region_id {
                if let Some(list) = self.region_arrival.get_mut(r) {
                    list.retain(|(_, x)| x != id);
                }
            }
            if let Some(r) = new_region_id {
                self.region_arrival
                    .entry(r.to_string())
                    .or_default()
                    .push((now, id.to_string()));
            }
            self.snapshot_dirty = true;
            self.scopes_dirty = true;
        }
        {
            let p = self.participants.get_mut(id).unwrap();
            p.x = x;
            p.y = y;
            if (dir == "left" || dir == "right") && p.dir != dir {
                p.dir.clear();
                p.dir.push_str(dir);
            }
            p.run = run;
            if seat_changed {
                p.seat.clear();
                p.seat.push_str(seat_req);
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
            if !is_guest {
                if let Some(pos) = self.last_positions.get_mut(&p.username) {
                    *pos = (x, y);
                } else {
                    self.last_positions.insert(p.username.clone(), (x, y));
                }
            }
        }
        if !self.moved_ids.contains(id) {
            self.moved_ids.insert(id.to_string());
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

impl SpaceHandle {
    /// Zero-DOM fast path for validated inbound `move` frames from the WS pump.
    /// Applies the exact same ban/liveness/movement pipeline as [`Self::handle`].
    pub fn handle_move_direct(
        &self,
        session_id: &str,
        x: f64,
        y: f64,
        dir: &str,
        run: bool,
        seat: &str,
    ) {
        let now = now_ms(&self.base);
        let mut g = self.inner.lock().unwrap();
        g.now = now;
        let banned = match g.participants.get(session_id) {
            Some(me) => g.bans.contains_key(&me.username),
            None => {
                Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
                return;
            }
        };
        if banned {
            Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
            if let Some(p) = g.participants.get(session_id) {
                p.frame(FrameKind::Error, &err(ERR_BANNED, MSG_BANNED));
            }
            let to_notify = g.take_pending_notifies();
            drop(g);
            notify_outboxes(to_notify);
            return;
        }
        if let Some(p) = g.participants.get_mut(session_id) {
            p.last_seen = now;
        }
        if let Err(payload) = g.handle_move_fields(session_id, x, y, dir, run, seat, now) {
            Metrics::bump(&self.metrics, &MetricsKey::FramesErrored);
            if let Some(p) = g.participants.get(session_id) {
                p.frame(FrameKind::Error, &payload);
            }
        }
        if g.snapshot_dirty {
            self.publish_snapshot(&mut g);
        }
        self.persist_if_dirty(&mut g, false);
        let to_notify = g.take_pending_notifies();
        drop(g);
        notify_outboxes(to_notify);
    }
}
