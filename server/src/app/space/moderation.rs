//! `SpaceInner` moderation, roles, timeouts, and ban handling.

use super::*;

impl SpaceInner {
    pub(super) fn is_staff(&self, p: &Participant) -> bool {
        p.is_admin || p.is_moderator
    }

    pub(super) fn participant_rank(&self, p: &Participant) -> u8 {
        if p.is_admin {
            2
        } else if p.is_moderator || self.moderators.contains(&p.username) {
            1
        } else {
            0
        }
    }

    /// Account-level rank: keeper(2) > moderator(1) > member(0), resolved from
    /// live state + durable moderator/account rows so offline targets work.
    pub(super) fn account_rank(&self, username: &str) -> u8 {
        if self.moderators.contains(username) {
            return 1;
        }
        match self.db.get_account(username) {
            Ok(Some(row)) if row.is_admin => 2,
            _ => 0,
        }
    }

    /// Rank for a target username, preferring live participant flags but
    /// falling back to the durable account/moderator tables.
    pub(super) fn target_rank(&self, target_id: Option<&str>, username: &str) -> u8 {
        if let Some(id) = target_id {
            if let Some(p) = self.participants.get(id) {
                return self.participant_rank(p);
            }
        }
        self.account_rank(username)
    }

    pub(super) fn is_muted(&self, username: &str) -> bool {
        self.restrictions
            .get(username)
            .map(|row| row.muted)
            .unwrap_or(false)
    }

    pub(super) fn timeout_remaining(&self, username: &str, now: u64) -> u64 {
        self.restrictions
            .get(username)
            .map(|row| row.timeout_until.saturating_sub(now))
            .unwrap_or(0)
    }

    pub(super) fn room_timeout_remaining(&self, username: &str, region: &str, now: u64) -> u64 {
        self.restrictions
            .get(username)
            .and_then(|row| row.room_timeouts.get(region))
            .map(|until| until.saturating_sub(now))
            .unwrap_or(0)
    }

    pub(super) fn room_timeout_blocks(&self, username: &str, region: &str, now: u64) -> bool {
        self.room_timeout_remaining(username, region, now) > 0
    }

    pub(super) fn timeout_error(&self, id: &str, now: u64) -> Option<ErrorPayload> {
        let p = self.participants.get(id)?;
        let remaining = self.timeout_remaining(&p.username, now);
        if remaining > 0 {
            let secs = remaining.div_ceil(1000);
            Some(err(ERR_TIMED_OUT, timeout_message(secs)))
        } else {
            None
        }
    }

    /// Mic/share publication gate for server mute + timeout (error code keeps
    /// the cause distinct for the client copy).
    pub(super) fn media_sanction_error(&self, id: &str, now: u64) -> Option<ErrorPayload> {
        if let Some(e) = self.timeout_error(id, now) {
            return Some(e);
        }
        let p = self.participants.get(id)?;
        if self.is_muted(&p.username) {
            Some(err(ERR_MUTED, MSG_MUTED))
        } else {
            None
        }
    }

    pub(super) fn moderation_payload(&self, username: &str, now: u64) -> ModerationPayload {
        let row = self.restrictions.get(username);
        let mut rooms: Vec<RoomTimeoutWire> = row
            .map(|r| {
                r.room_timeouts
                    .iter()
                    .filter_map(|(region, until)| {
                        let remaining = until.saturating_sub(now);
                        if remaining > 0 {
                            Some(RoomTimeoutWire {
                                region: region.clone(),
                                timeout_ms: remaining,
                            })
                        } else {
                            None
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        rooms.sort_by(|a, b| a.region.cmp(&b.region));
        ModerationPayload {
            muted: row.map(|r| r.muted).unwrap_or(false),
            timeout_ms: self.timeout_remaining(username, now),
            room_timeouts: rooms,
        }
    }

    pub(super) fn presence_flags(&self, username: &str, now: u64) -> (bool, bool) {
        let row = self.restrictions.get(username);
        (
            row.map(|r| r.muted).unwrap_or(false),
            row.map(|r| r.timeout_until > now).unwrap_or(false),
        )
    }

    pub(super) fn presence_for(&self, p: &Participant, id: &str) -> PresencePayload {
        let (muted, timed_out) = self.presence_flags(&p.username, self.now);
        presence_payload(p, id, muted, timed_out)
    }

    pub(super) fn send_moderation_state(&mut self, username: &str, now: u64) {
        let payload = self.moderation_payload(username, now);
        let Some(pid) = self.by_username.get(username).cloned() else {
            return;
        };
        if let Some(p) = self.participants.get_mut(&pid) {
            p.frame(FrameKind::Moderation, &payload);
        }
    }

    /// Mark the online account's presence dirty and push its moderation state.
    pub(super) fn refresh_moderation(&mut self, username: &str, now: u64) {
        if let Some(pid) = self.by_username.get(username).cloned() {
            if let Some(p) = self.participants.get_mut(&pid) {
                p.dirty = true;
            }
        }
        self.send_moderation_state(username, now);
    }

    /// Clear live mic/share, pending requests/grants and notify the target
    /// when a global mute/timeout takes effect.
    pub(super) fn suspend_online_media(&mut self, username: &str, now: u64) {
        let Some(pid) = self.by_username.get(username).cloned() else {
            self.send_moderation_state(username, now);
            return;
        };
        if let Some(p) = self.participants.get_mut(&pid) {
            p.mic = false;
            p.share = false;
            p.dirty = true;
        }
        self.share_grants.remove(&pid);
        if let Some(req) = self.share_requests.remove(&pid) {
            let closed = ShareEventPayload {
                kind: ShareEventKind::Closed,
                requester: pid,
                name: req.name,
                hue: req.hue,
            };
            self.notify_share_prompted(&req.prompted, &closed);
        }
        self.send_moderation_state(username, now);
    }

    pub(super) fn roles_payload(&self) -> RolesPayload {
        self.roles_payload_with(&HashMap::new())
    }

    pub(super) fn roles_payload_with(
        &self,
        preloaded: &HashMap<String, (String, String)>,
    ) -> RolesPayload {
        let mut rows: Vec<RoleWire> = self
            .moderators
            .iter()
            .map(|username| {
                if let Some(pid) = self.by_username.get(username) {
                    if let Some(p) = self.participants.get(pid) {
                        return RoleWire {
                            username: username.clone(),
                            name: p.name.clone(),
                            hue: p.hue.clone(),
                        };
                    }
                }
                if let Some((name, hue)) = preloaded.get(username) {
                    return RoleWire {
                        username: username.clone(),
                        name: name.clone(),
                        hue: hue.clone(),
                    };
                }
                match self.db.get_account(username) {
                    Ok(Some(acct)) => RoleWire {
                        username: username.clone(),
                        name: acct.display_name,
                        hue: acct.hue,
                    },
                    _ => RoleWire {
                        username: username.clone(),
                        name: username.clone(),
                        hue: hue_of(username),
                    },
                }
            })
            .collect();
        rows.sort_by(|a, b| a.username.cmp(&b.username));
        RolesPayload { rows }
    }

    pub(super) fn push_roles(&mut self) {
        let payload = self.roles_payload();
        let out = OutFrame::new(protocol::Frame::json(FrameKind::Roles, &payload));
        for p in self.participants.values_mut() {
            p.enqueue_event(OutEvent::Frame(out.clone()), OutPriority::Protected);
        }
    }

    /// Expire global timeouts and room timeouts; clears empty rows and pushes
    /// refreshed moderation + presence so clients unlock automatically.
    pub(super) fn prune_moderations(&mut self, now: u64) {
        let mut changed: Vec<String> = Vec::new();
        for (username, row) in self.restrictions.iter_mut() {
            let mut dirty = false;
            if row.timeout_until != 0 && row.timeout_until <= now {
                row.timeout_until = 0;
                dirty = true;
            }
            let before = row.room_timeouts.len();
            row.room_timeouts.retain(|_, until| *until > now);
            if row.room_timeouts.len() != before {
                dirty = true;
            }
            if dirty {
                changed.push(username.clone());
            }
        }
        self.restrictions.retain(|_, row| !row.is_empty());
        if !changed.is_empty() {
            self.sfu_dirty = true;
        }
        for username in changed {
            self.refresh_moderation(&username, now);
        }
    }

    /// Keeper-only durable co-moderator role grant/revoke (C→S `role`).
    pub(super) fn handle_role(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: RolePayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_ROLE))?;
        let (actor_name, actor_username) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            if !me.is_admin {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_KEEPER_ONLY));
            }
            (me.name.clone(), me.username.clone())
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, ROLE_OPS_WINDOW_MS, ROLE_OPS_RATE, &mut me.role_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_ROLE));
            }
        }
        let target = r.target.trim().to_ascii_lowercase();
        if target.is_empty() || target.len() > 64 {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_ROLE_TARGET));
        }
        if target == actor_username {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_KEEPER_ROLE));
        }
        let Some(account) = self.db.get_account(&target).ok().flatten() else {
            return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_ACCOUNT));
        };
        if account.is_admin {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_KEEPER_POWER));
        }
        let actor_ref = mask_name(&self.pepper, &actor_username);
        let target_ref = mask_name(&self.pepper, &target);
        match r.action {
            RoleAction::Grant => {
                if !self.moderators.contains(&target) {
                    if let Err(e) =
                        self.db
                            .grant_moderator(&target, &actor_username, (now / 1000) as i64)
                    {
                        tracing::error!(err = %e, "grant moderator persist failed");
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_SAVE_ROLE));
                    }
                    self.moderators.insert(target.clone());
                    self.snapshot_dirty = true;
                    for p in self.participants.values_mut() {
                        if p.username == target {
                            p.is_moderator = true;
                        }
                    }
                    self.pending_audit.push((
                        actor_ref,
                        "grant_moderator".into(),
                        target_ref,
                        String::new(),
                    ));
                    Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                    tracing::info!(
                        actor = %mask_name(&self.pepper, &actor_name),
                        target = %mask_name(&self.pepper, &target),
                        "grant moderator"
                    );
                    self.push_roles();
                } else {
                    self.push_roles();
                }
                Ok(())
            }
            RoleAction::Revoke => {
                if !self.moderators.contains(&target) {
                    return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_NOT_MOD));
                }
                if let Err(e) = self.db.revoke_moderator(&target) {
                    tracing::error!(err = %e, "revoke moderator persist failed");
                    return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_REVOKE_ROLE));
                }
                self.moderators.remove(&target);
                self.snapshot_dirty = true;
                for p in self.participants.values_mut() {
                    if p.username == target {
                        p.is_moderator = false;
                    }
                }
                self.pending_audit.push((
                    actor_ref,
                    "revoke_moderator".into(),
                    target_ref,
                    String::new(),
                ));
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                tracing::info!(
                    actor = %mask_name(&self.pepper, &actor_name),
                    target = %mask_name(&self.pepper, &target),
                    "revoke moderator"
                );
                self.push_roles();
                Ok(())
            }
        }
    }

    /// Compute target id, durable account existence and rank for moderation.
    pub(super) fn resolve_mod_target(
        &self,
        raw: &str,
    ) -> Result<(String, Option<String>, u8), ErrorPayload> {
        let username = raw.trim().to_ascii_lowercase();
        if username.is_empty() || username.len() > 64 {
            return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_MOD_TARGET));
        }
        let target_id = self.by_username.get(&username).cloned();
        let exists = target_id.is_some() || self.db.get_account(&username).ok().flatten().is_some();
        if !exists {
            return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_ACCOUNT));
        }
        let rank = self.target_rank(target_id.as_deref(), &username);
        Ok((username, target_id, rank))
    }

    /// Moderation actions: staff mute/timeout, or host/staff room timeout.
    pub(super) fn handle_mod_action(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let m: ModActionPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_MOD_ACTION))?;
        let (actor_name, actor_hue, actor_username, actor_admin, actor_mod) = {
            let Some(me) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            (
                me.name.clone(),
                me.hue.clone(),
                me.username.clone(),
                me.is_admin,
                me.is_moderator,
            )
        };
        let actor_rank = if actor_admin {
            2
        } else if actor_mod || self.moderators.contains(&actor_username) {
            1
        } else {
            0
        };
        {
            let me = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, MOD_OPS_WINDOW_MS, MOD_OPS_RATE, &mut me.mod_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_MODERATION));
            }
        }
        if let Some(e) = self.timeout_error(&id, now) {
            return Err(e);
        }
        match m.action {
            ModerationAction::Mute
            | ModerationAction::Unmute
            | ModerationAction::Timeout
            | ModerationAction::Untimeout => {
                if actor_rank == 0 {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MOD));
                }
                let target_label = m.target.clone();
                if target_label.trim().to_ascii_lowercase() == actor_username {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_SELF));
                }
                if matches!(m.action, ModerationAction::Timeout)
                    && !(MOD_TIMEOUT_MIN_S..=MOD_TIMEOUT_MAX_S).contains(&m.duration_s)
                {
                    return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_TIMEOUT_DURATION));
                }
                let (username, target_id, target_rank) = self.resolve_mod_target(&m.target)?;
                if target_rank >= actor_rank {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_RANK));
                }
                let is_new = !self.restrictions.contains_key(&username);
                if is_new {
                    self.restrictions.retain(|_, row| !row.is_empty());
                    if self.restrictions.len() >= MODERATION_ROW_MAX {
                        return Err(err(ERR_UNAVAILABLE, MSG_UNAVAILABLE_RESTRICTIONS));
                    }
                }
                let target_ref = mask_name(&self.pepper, &username);
                let actor_ref = mask_name(&self.pepper, &actor_username);
                let audit_action = match m.action {
                    ModerationAction::Mute => "mute",
                    ModerationAction::Unmute => "unmute",
                    ModerationAction::Timeout => "timeout",
                    ModerationAction::Untimeout => "untimeout",
                    _ => unreachable!(),
                };
                match m.action {
                    ModerationAction::Mute => {
                        let row = self.restrictions.entry(username.clone()).or_default();
                        if !row.muted {
                            row.muted = true;
                            self.suspend_online_media(&username, now);
                        } else if let Some(tid) = target_id {
                            if let Some(p) = self.participants.get_mut(&tid) {
                                p.dirty = true;
                            }
                        }
                    }
                    ModerationAction::Unmute => {
                        if let Some(row) = self.restrictions.get_mut(&username) {
                            if row.muted {
                                row.muted = false;
                                if row.is_empty() {
                                    self.restrictions.remove(&username);
                                }
                                self.refresh_moderation(&username, now);
                            }
                        } else if let Some(p) = target_id
                            .as_ref()
                            .and_then(|tid| self.participants.get_mut(tid))
                        {
                            p.dirty = true;
                        }
                    }
                    ModerationAction::Timeout => {
                        let until = now.saturating_add(m.duration_s.saturating_mul(1000));
                        let row = self.restrictions.entry(username.clone()).or_default();
                        row.timeout_until = until;
                        self.suspend_online_media(&username, now);
                    }
                    ModerationAction::Untimeout => {
                        if let Some(row) = self.restrictions.get_mut(&username) {
                            if row.timeout_until != 0 {
                                row.timeout_until = 0;
                                if row.is_empty() {
                                    self.restrictions.remove(&username);
                                }
                                self.refresh_moderation(&username, now);
                            }
                        } else if let Some(p) = target_id
                            .as_ref()
                            .and_then(|tid| self.participants.get_mut(tid))
                        {
                            p.dirty = true;
                        }
                    }
                    _ => unreachable!(),
                }
                self.pending_audit.push((
                    actor_ref,
                    audit_action.into(),
                    target_ref,
                    if m.duration_s > 0 {
                        format!("{}s", m.duration_s)
                    } else {
                        String::new()
                    },
                ));
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                tracing::info!(
                    actor = %mask_name(&self.pepper, &actor_name),
                    target = %mask_name(&self.pepper, &username),
                    action = audit_action,
                    "moderation action"
                );
                Ok(())
            }
            ModerationAction::EndShare => {
                if actor_rank == 0 {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MOD));
                }
                if m.target.trim().to_ascii_lowercase() == actor_username {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_SELF));
                }
                let (username, _target_id, target_rank) = self.resolve_mod_target(&m.target)?;
                if target_rank >= actor_rank {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_RANK));
                }
                let stopped: Vec<String> = self
                    .participants
                    .iter()
                    .filter(|(_, p)| p.username == username && p.share)
                    .map(|(pid, _)| pid.clone())
                    .collect();
                if stopped.is_empty() {
                    return Err(err(ERR_NO_PRESENTER, MSG_NO_PRESENTER));
                }
                let target_ref = mask_name(&self.pepper, &username);
                let actor_ref = mask_name(&self.pepper, &actor_username);
                for pid in &stopped {
                    if let Some(p) = self.participants.get_mut(pid) {
                        p.share = false;
                        p.dirty = true;
                    }
                    self.share_grants.remove(pid);
                }
                // Any pending approval grant issued by the stopped presenter is
                // stale; pending requests are pruned with denials/closed notices.
                self.share_grants
                    .retain(|_, grant| !stopped.contains(&grant.approver));
                self.prune_share_requests();
                for pid in &stopped {
                    let ev = ShareEventPayload {
                        kind: ShareEventKind::Ended,
                        requester: pid.clone(),
                        name: actor_name.clone(),
                        hue: actor_hue.clone(),
                    };
                    self.send_share_event(pid, &ev);
                }
                self.pending_audit
                    .push((actor_ref, "end_share".into(), target_ref, String::new()));
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                tracing::info!(
                    actor = %mask_name(&self.pepper, &actor_name),
                    target = %mask_name(&self.pepper, &username),
                    action = "end_share",
                    "moderation action"
                );
                Ok(())
            }
            ModerationAction::RoomTimeout | ModerationAction::RoomClear => {
                let region = m.region.trim().to_string();
                if self.world.kind_of(&region) != Some("pod") {
                    return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
                }
                if self.world.region(&region).is_none() {
                    return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_NOT_A_POD));
                }
                let Some(claim) = self.claims.get(&region).cloned() else {
                    return Err(err(ERR_CLAIM_OWNED, MSG_CLAIM_OWNED_NOT_CLAIMED));
                };
                let host = claim.username == actor_username;
                if !host && actor_rank == 0 {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_ROOM_MOD));
                }
                if matches!(m.action, ModerationAction::RoomTimeout)
                    && !(MOD_TIMEOUT_MIN_S..=MOD_TIMEOUT_MAX_S).contains(&m.duration_s)
                {
                    return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_TIMEOUT_DURATION));
                }
                let (username, target_id, target_rank) = self.resolve_mod_target(&m.target)?;
                if username == actor_username || username == claim.username {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_ROOM_MOD_SELF));
                }
                let host_can_act = host && target_rank == 0;
                if target_rank >= actor_rank && !host_can_act {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_RANK));
                }
                let target_ref = mask_name(&self.pepper, &username);
                let actor_ref = mask_name(&self.pepper, &actor_username);
                let audit_action = match m.action {
                    ModerationAction::RoomTimeout => "room_timeout",
                    ModerationAction::RoomClear => "room_clear",
                    _ => unreachable!(),
                };
                match m.action {
                    ModerationAction::RoomTimeout => {
                        let until = now.saturating_add(m.duration_s.saturating_mul(1000));
                        let row = self.restrictions.entry(username.clone()).or_default();
                        row.room_timeouts.insert(region.clone(), until);
                        if let Some(tid) = target_id.as_ref() {
                            let inside = self
                                .participants
                                .get(tid)
                                .map(|p| {
                                    self.world.region_of(p.x, p.y).map(|r| r.id.as_str())
                                        == Some(region.as_str())
                                })
                                .unwrap_or(false);
                            if inside {
                                if let Some(p) = self.participants.get_mut(tid) {
                                    p.frame(
                                        FrameKind::Error,
                                        &err(ERR_ROOM_TIMEOUT, MSG_ROOM_TIMEOUT_REMOVED),
                                    );
                                }
                                self.eject_from_region(tid, &region, now);
                            }
                            if let Some(p) = self.participants.get_mut(tid) {
                                p.dirty = true;
                            }
                            self.send_moderation_state(&username, now);
                        } else {
                            self.send_moderation_state(&username, now);
                        }
                    }
                    ModerationAction::RoomClear => {
                        if let Some(row) = self.restrictions.get_mut(&username) {
                            if row.room_timeouts.remove(&region).is_some() {
                                let empty = row.is_empty();
                                if empty {
                                    self.restrictions.remove(&username);
                                }
                                self.refresh_moderation(&username, now);
                            }
                        }
                    }
                    _ => unreachable!(),
                }
                self.pending_audit.push((
                    actor_ref,
                    audit_action.into(),
                    target_ref,
                    format!(
                        "{}{}",
                        region,
                        if m.duration_s > 0 {
                            format!(" {}s", m.duration_s)
                        } else {
                            String::new()
                        }
                    ),
                ));
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                tracing::info!(
                    region = %region,
                    actor = %mask_name(&self.pepper, &actor_name),
                    target = %mask_name(&self.pepper, &username),
                    action = audit_action,
                    "room moderation action"
                );
                Ok(())
            }
        }
    }

    /// kick/ban target a live participant id; unban targets the banned
    /// username (a banned identity is by definition not connected — bans
    /// bind to accounts).
    pub(super) fn handle_mod(&mut self, id: String, frame: Frame) -> Result<(), ErrorPayload> {
        let m: crate::protocol::ModPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_MOD))?;
        let (actor, actor_username, actor_rank) = {
            let p = self
                .participants
                .get(&id)
                .ok_or_else(|| err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST))?;
            if !self.is_staff(p) {
                return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MOD));
            }
            (p.name.clone(), p.username.clone(), self.participant_rank(p))
        };
        let actor_ref = mask_name(&self.pepper, &actor_username);
        if frame.kind == FrameKind::Unban {
            // The unban target is the durable account username (never the
            // mutable display label) so display name != username works.
            let username = m.target;
            if !self.bans.contains_key(&username) {
                return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_NOT_BANNED));
            }
            self.bans.remove(&username);
            self.dirty_bans = true;
            self.snapshot_dirty = true;
            self.pending_audit.push((
                actor_ref,
                "unban".into(),
                mask_name(&self.pepper, &username),
                String::new(),
            ));
            Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
            tracing::info!(
                actor = %mask_name(&self.pepper, &actor),
                target = %mask_name(&self.pepper, &username),
                "unban"
            );
            self.push_bans(&id);
            return Ok(());
        }
        let Some(target) = self.participants.get(&m.target).cloned() else {
            return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_OFFLINE));
        };
        if target.id == id {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_SELF));
        }
        let target_rank = self.participant_rank(&target);
        if target_rank >= actor_rank {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_MOD_RANK));
        }
        match frame.kind {
            FrameKind::Kick => {
                Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
                self.pending_audit.push((
                    actor_ref,
                    "kick".into(),
                    mask_name(&self.pepper, &target.username),
                    String::new(),
                ));
                tracing::info!(
                    actor = %mask_name(&self.pepper, &actor),
                    target = %mask_name(&self.pepper, &target.name),
                    "kick"
                );
                // the victim's pump sees drain→None and closes the socket
                self.drop_participant(target.id, self.now, "kick");
                self.push_scope_diffs(self.now);
            }
            FrameKind::Ban => {
                let target_ref = mask_name(&self.pepper, &target.username);
                self.ban_username(
                    target.username.clone(),
                    target.name.clone(),
                    target.hue.clone(),
                    &actor,
                );
                self.pending_audit
                    .push((actor_ref, "ban".into(), target_ref, String::new()));
                self.push_bans(&id);
            }
            _ => unreachable!(),
        }
        Ok(())
    }

    pub(super) fn ban_username(
        &mut self,
        username: String,
        display_name: String,
        hue: String,
        actor: &str,
    ) {
        Metrics::bump(&self.metrics, &MetricsKey::AuditMods);
        tracing::info!(
            actor = %mask_name(&self.pepper, actor),
            target = %mask_name(&self.pepper, &username),
            "ban"
        );
        let at = self.now / 1000; // logical clock → uptime seconds (display-only)
        self.bans.insert(
            username.clone(),
            BanRow {
                space_id: persistence::SPACE_ID.into(),
                username: username.clone(),
                name: display_name,
                hue,
                banned_at: at,
            },
        );
        // A banned co-moderator loses the durable role (audited as ban).
        let mut role_changed = false;
        if self.moderators.remove(&username) {
            role_changed = true;
            if let Err(e) = self.db.revoke_moderator(&username) {
                tracing::error!(err = %e, "ban moderator role revoke failed");
            }
        }
        self.restrictions.remove(&username);
        // ban releases the owner's claim + persists;
        // Lock/guest admission clears with the claim.
        let removed_pods: Vec<String> = self
            .claims
            .iter()
            .filter(|(_, row)| row.username == username)
            .map(|(region, _)| region.clone())
            .collect();
        self.claims.retain(|_, row| row.username != username);
        for region in removed_pods {
            self.admitted.remove(&region);
        }
        self.dirty_claims = true;
        self.dirty_bans = true;
        self.snapshot_dirty = true;
        self.pending_session_revokes.push(username.clone());
        self.push_claims();
        if role_changed {
            self.push_roles();
        }
        // terminate every live session for the identity (the pump sees
        // drain→None and closes each socket)
        while let Some(id) = self.by_username.get(&username).cloned() {
            self.drop_participant(id, self.now, "ban");
        }
        self.push_scope_diffs(self.now);
    }

    pub(super) fn push_bans(&mut self, id: &str) {
        let staff = self
            .participants
            .get(id)
            .map(|p| self.is_staff(p))
            .unwrap_or(false);
        if !staff {
            return;
        }
        let rows: Vec<BanWire> = self
            .bans
            .values()
            .map(|row| BanWire {
                username: row.username.clone(),
                name: row.name.clone(),
                hue: row.hue.clone(),
                banned_at: row.banned_at,
            })
            .collect();
        let out = BansPayload { rows };
        if let Some(p) = self.participants.get_mut(id) {
            p.frame(FrameKind::Bans, &out);
        }
    }

    pub(super) fn handle_bans(&mut self, id: String) -> Result<(), ErrorPayload> {
        let staff = self
            .participants
            .get(&id)
            .map(|p| self.is_staff(p))
            .unwrap_or(false);
        if !staff {
            return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_NOT_MOD));
        }
        self.push_bans(&id);
        Ok(())
    }
}

impl SpaceHandle {
    /// Preload offline moderator display names and hues outside `Mutex<SpaceInner>`.
    pub(super) fn preload_offline_mod_profiles(&self) -> HashMap<String, (String, String)> {
        let snap = self.snapshot.read().unwrap();
        let mut out = HashMap::new();
        for username in &snap.moderators {
            if snap.online_usernames.contains(username) {
                continue;
            }
            if let Ok(Some(acct)) = self.persistence.db().get_account(username) {
                out.insert(username.clone(), (acct.display_name, acct.hue));
            }
        }
        out
    }
}
