//! Extracted SpaceInner methods (share) — see space.rs (module-size ratchet ARCH-01).

use super::*;

impl SpaceInner {
    pub(super) fn notify_share_prompted(&mut self, ids: &[String], ev: &ShareEventPayload) {
        let mut seen: HashSet<String> = HashSet::new();
        for pid in ids {
            if !seen.insert(pid.clone()) {
                continue;
            }
            if let Some(p) = self.participants.get_mut(pid) {
                p.frame(FrameKind::ShareEvent, ev);
            }
        }
    }

    pub(super) fn send_share_event(&mut self, recipient: &str, ev: &ShareEventPayload) {
        if let Some(p) = self.participants.get_mut(recipient) {
            p.frame(FrameKind::ShareEvent, ev);
        }
    }

    pub(super) fn has_valid_share_grant(&self, id: &str, now: u64) -> bool {
        let Some(grant) = self.share_grants.get(id) else {
            return false;
        };
        if now > grant.expires_at {
            return false;
        }
        let Some(p) = self.participants.get(id) else {
            return false;
        };
        match grant.scope_region.as_deref() {
            Some(region) => p.scope_region.as_deref() == Some(region),
            None => {
                p.scope.contains(&grant.approver) || self.shares_scope_with(id, &grant.approver)
            }
        }
    }

    /// Drop pending requests whose requester left the voice scope / is no
    /// longer a listener-free presenter, or whose prompted presenters all
    /// stopped sharing; notify requester (denied) and presenters (closed).
    pub(super) fn prune_share_requests(&mut self) {
        let mut stale: Vec<String> = Vec::new();
        for (rid, req) in self.share_requests.iter() {
            let Some(p) = self.participants.get(rid) else {
                stale.push(rid.clone());
                continue;
            };
            if !Self::media_scope_allowed(p) {
                stale.push(rid.clone());
                continue;
            }
            if let Some(region) = req.scope_region.as_deref() {
                if p.scope_region.as_deref() != Some(region) {
                    stale.push(rid.clone());
                    continue;
                }
            }
            let still_prompted = req.prompted.iter().any(|pid| {
                self.participants
                    .get(pid)
                    .map(|who| {
                        who.share
                            && match req.scope_region.as_deref() {
                                Some(region) => who.scope_region.as_deref() == Some(region),
                                None => self.shares_scope_with(rid, pid),
                            }
                    })
                    .unwrap_or(false)
            });
            if !still_prompted {
                stale.push(rid.clone());
            }
        }
        for rid in stale {
            if let Some(req) = self.share_requests.remove(&rid) {
                let denied = ShareEventPayload {
                    kind: ShareEventKind::Denied,
                    requester: rid.clone(),
                    name: req.name.clone(),
                    hue: req.hue.clone(),
                };
                self.send_share_event(&rid, &denied);
                let closed = ShareEventPayload {
                    kind: ShareEventKind::Closed,
                    requester: rid,
                    name: req.name,
                    hue: req.hue,
                };
                self.notify_share_prompted(&req.prompted, &closed);
            }
        }
    }

    /// Viewer asks active presenter(s) in their voice scope for
    /// permission to join a bounded multi-presenter stage, or withdraws.
    pub(super) fn handle_share_request(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let r: ShareRequestPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_SHARE_REQUEST))?;
        if let Some(e) = self.media_sanction_error(&id, now) {
            return Err(e);
        }
        {
            let Some(p) = self.participants.get_mut(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            if !Self::rate_ok(
                now,
                SHARE_REQUEST_WINDOW_MS,
                SHARE_REQUEST_RATE,
                &mut p.share_ops,
            ) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_SHARE));
            }
        }
        match r.action {
            ShareRequestAction::Request => {
                let (name, hue, scope_region, sharing, allowed, listen_only) = {
                    let Some(p) = self.participants.get(&id) else {
                        return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
                    };
                    (
                        p.name.clone(),
                        p.hue.clone(),
                        p.scope_region.clone(),
                        p.share,
                        Self::media_scope_allowed(p),
                        p.listen_only,
                    )
                };
                let peers = self.cohort_peer_ids(&id);
                if sharing {
                    return Err(err(ERR_ALREADY_PRESENTING, MSG_ALREADY_PRESENTING));
                }
                if !allowed {
                    return Err(err(
                        ERR_NOT_IN_SCOPE,
                        if listen_only {
                            MSG_NOT_IN_SCOPE_LISTEN_ONLY
                        } else {
                            MSG_NOT_IN_SCOPE_OUTSIDE_VOICE
                        },
                    ));
                }
                if self.share_requests.contains_key(&id) {
                    return Ok(()); // idempotent while pending
                }
                let presenters: Vec<String> = peers
                    .into_iter()
                    .filter(|pid| self.participants.get(pid).map(|p| p.share).unwrap_or(false))
                    .collect();
                if presenters.is_empty() {
                    return Err(err(ERR_NO_PRESENTER, MSG_NO_PRESENTER));
                }
                if self.share_requests.len() >= limits::SHARE_REQUEST_MAX {
                    return Err(err(ERR_SHARE_REQUEST_FULL, MSG_SHARE_REQUEST_FULL));
                }
                self.share_requests.insert(
                    id.clone(),
                    ShareRequestRow {
                        scope_region: scope_region.clone(),
                        prompted: presenters.clone(),
                        name: name.clone(),
                        hue: hue.clone(),
                    },
                );
                let prompt = ShareEventPayload {
                    kind: ShareEventKind::Prompt,
                    requester: id,
                    name,
                    hue,
                };
                self.notify_share_prompted(&presenters, &prompt);
                Ok(())
            }
            ShareRequestAction::Cancel => {
                if let Some(req) = self.share_requests.remove(&id) {
                    let closed = ShareEventPayload {
                        kind: ShareEventKind::Closed,
                        requester: id,
                        name: req.name,
                        hue: req.hue,
                    };
                    self.notify_share_prompted(&req.prompted, &closed);
                }
                Ok(())
            }
            ShareRequestAction::Approve | ShareRequestAction::Deny => {
                if r.target.is_empty() || r.target.len() > 64 {
                    return Err(err(ERR_BAD_FRAME, MSG_BAD_FRAME_SHARE_TARGET));
                }
                let Some(req) = self.share_requests.get(&r.target).cloned() else {
                    return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_SHARE_REQUEST));
                };
                let Some(responder) = self.participants.get(&id) else {
                    return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
                };
                if !responder.share {
                    return Err(err(ERR_FORBIDDEN, MSG_FORBIDDEN_PRESENTER_ONLY));
                }
                let prompted = req.prompted.iter().any(|pid| pid == &id);
                let same_scope = match req.scope_region.as_deref() {
                    Some(region) => responder.scope_region.as_deref() == Some(region),
                    None => responder.scope.contains(&r.target),
                };
                if !prompted && !same_scope {
                    return Err(err(ERR_NOT_IN_SCOPE, MSG_NOT_IN_SCOPE_REQUESTER));
                }
                let requester_ok = self
                    .participants
                    .get(&r.target)
                    .map(|p| {
                        if !Self::media_scope_allowed(p) {
                            return false;
                        }
                        match req.scope_region.as_deref() {
                            Some(region) => {
                                p.scope_region.as_deref() == Some(region)
                                    && responder.scope_region.as_deref() == Some(region)
                            }
                            None => responder.scope.contains(&r.target) || p.scope.contains(&id),
                        }
                    })
                    .unwrap_or(false);
                if !requester_ok {
                    self.share_requests.remove(&r.target);
                    let denied = ShareEventPayload {
                        kind: ShareEventKind::Denied,
                        requester: r.target.clone(),
                        name: req.name.clone(),
                        hue: req.hue.clone(),
                    };
                    self.send_share_event(&r.target, &denied);
                    let closed = ShareEventPayload {
                        kind: ShareEventKind::Closed,
                        requester: r.target.clone(),
                        name: req.name.clone(),
                        hue: req.hue.clone(),
                    };
                    self.notify_share_prompted(&req.prompted, &closed);
                    return Err(err(ERR_UNKNOWN_TARGET, MSG_UNKNOWN_TARGET_REQUESTER));
                }
                if r.action == ShareRequestAction::Deny {
                    self.share_requests.remove(&r.target);
                    let denied = ShareEventPayload {
                        kind: ShareEventKind::Denied,
                        requester: r.target.clone(),
                        name: req.name.clone(),
                        hue: req.hue.clone(),
                    };
                    self.send_share_event(&r.target, &denied);
                    let closed = ShareEventPayload {
                        kind: ShareEventKind::Closed,
                        requester: r.target.clone(),
                        name: req.name.clone(),
                        hue: req.hue.clone(),
                    };
                    self.notify_share_prompted(&req.prompted, &closed);
                    return Ok(());
                }
                // Option B hand-over: approval mints a single-use grant while
                // the approving presenter stays live. The swap happens when
                // the requester actually starts sharing (handle_media_state),
                // so cancelling the OS picker never blacks out the stage and
                // no third party can hijack the unfilled slot in between.
                self.share_requests.remove(&r.target);
                let competing: Vec<(String, ShareRequestRow)> = self
                    .share_requests
                    .iter()
                    .filter(|(oid, oreq)| {
                        oid.as_str() != r.target.as_str()
                            && oreq.prompted.iter().any(|pid| pid == &id)
                    })
                    .map(|(oid, oreq)| (oid.clone(), oreq.clone()))
                    .collect();
                for (oid, oreq) in competing {
                    self.share_requests.remove(&oid);
                    let denied = ShareEventPayload {
                        kind: ShareEventKind::Denied,
                        requester: oid.clone(),
                        name: oreq.name.clone(),
                        hue: oreq.hue.clone(),
                    };
                    self.send_share_event(&oid, &denied);
                    let closed = ShareEventPayload {
                        kind: ShareEventKind::Closed,
                        requester: oid,
                        name: oreq.name.clone(),
                        hue: oreq.hue.clone(),
                    };
                    self.notify_share_prompted(&oreq.prompted, &closed);
                }
                self.share_grants.insert(
                    r.target.clone(),
                    ShareGrant {
                        approver: id.clone(),
                        scope_region: req.scope_region.clone(),
                        expires_at: now.saturating_add(limits::SHARE_GRANT_TTL_MS),
                    },
                );
                let approved = ShareEventPayload {
                    kind: ShareEventKind::Approved,
                    requester: r.target.clone(),
                    name: String::new(),
                    hue: String::new(),
                };
                self.send_share_event(&r.target, &approved);
                let closed = ShareEventPayload {
                    kind: ShareEventKind::Closed,
                    requester: r.target.clone(),
                    name: req.name.clone(),
                    hue: req.hue.clone(),
                };
                self.notify_share_prompted(&req.prompted, &closed);
                Ok(())
            }
        }
    }

    pub(super) fn handle_media_state(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let m: MediaStatePayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_MEDIA_STATE))?;
        if m.mic || m.share {
            if let Some(e) = self.media_sanction_error(&id, now) {
                if let Some(p) = self.participants.get_mut(&id) {
                    if p.mic || p.share {
                        p.mic = false;
                        p.share = false;
                        p.dirty = true;
                    }
                }
                return Err(e);
            }
        }
        // Voice-scope gate: mic/share may only be live inside a voice
        // scope — a named Region (including a solo room occupant) or a linked
        // open-floor group — and not for listen-only stage listeners. An
        // out-of-scope claim is refused AND any stale live flags are
        // auto-cleared so presence cannot strand peers on a dead mic/share.
        let allowed = {
            let Some(p) = self.participants.get(&id) else {
                return Ok(()); // row dropped (idle cleanup) — nothing to update
            };
            Self::media_scope_allowed(p)
        };
        if (m.mic || m.share) && !allowed {
            let Some(p) = self.participants.get_mut(&id) else {
                return Ok(());
            };
            let was_live = p.mic || p.share;
            p.mic = false;
            p.share = false;
            if was_live {
                p.dirty = true; // presence push clears peers' stale badges
            }
            let message = if p.listen_only {
                MSG_NOT_IN_SCOPE_LISTEN_ONLY
            } else {
                MSG_NOT_IN_SCOPE_OUTSIDE_VOICE
            };
            return Err(err(ERR_NOT_IN_SCOPE, message));
        }
        // Bounded multi-presenter stage: up to PRESENTER_MAX concurrent
        // sharers per voice scope. Joining a scope with active presenters
        // requires an approval grant (request-to-present). Existing direct
        // share behavior (1st presenter) is unchanged.
        let starts_share = {
            let Some(p) = self.participants.get(&id) else {
                return Ok(()); // row dropped (idle cleanup) — nothing to update
            };
            m.share && !p.share
        };
        let mut handed_over_from: Vec<String> = Vec::new();
        if starts_share {
            let peers_for_share = self.cohort_peer_ids(&id);
            let (other_presenters, granted, peers) = {
                if !self.participants.contains_key(&id) {
                    return Ok(());
                }
                let peers: Vec<String> = peers_for_share;
                let count = peers
                    .iter()
                    .filter(|other| {
                        self.participants
                            .get(*other)
                            .map(|o| o.share)
                            .unwrap_or(false)
                    })
                    .count();
                (count, self.has_valid_share_grant(&id, now), peers)
            };
            // Single presenter per voice scope: check the no-grant conflict
            // FIRST so a direct second share always gets the actionable
            // hand-over error. A pending approved grant permits an atomic
            // swap-on-start (the previous presenter stops below).
            if !granted && other_presenters > 0 {
                return Err(err(ERR_PRESENTER_TAKEN, MSG_PRESENTER_TAKEN_TAKEOVER));
            }
            if !granted && other_presenters >= limits::PRESENTER_MAX {
                return Err(err(ERR_PRESENTER_TAKEN, MSG_PRESENTER_TAKEN_TAKEOVER));
            }
            if granted {
                handed_over_from = peers
                    .into_iter()
                    .filter(|other| {
                        self.participants
                            .get(other)
                            .map(|o| o.share)
                            .unwrap_or(false)
                    })
                    .collect();
            }
        }
        let Some(p) = self.participants.get_mut(&id) else {
            return Ok(()); // row dropped (idle cleanup) — nothing to update
        };
        if p.mic != m.mic || p.share != m.share {
            // last-write-wins: the row always holds the newest value and the
            // final toggle always rides the next presence push — a rate-limited
            // burst must never strand peers on a stale mic/share state.
            p.mic = m.mic;
            p.share = m.share;
            p.dirty = true; // rides the next presence push
            if !Self::rate_ok(now, MEDIA_WINDOW_MS, MEDIA_RATE, &mut p.media_ops) {
                Metrics::bump(&self.metrics, &MetricsKey::RateLimited);
            }
        }
        if starts_share {
            self.share_grants.remove(&id);
            if !handed_over_from.is_empty() {
                let (name, hue) = self
                    .participants
                    .get(&id)
                    .map(|p| (p.name.clone(), p.hue.clone()))
                    .unwrap_or_default();
                let ev = ShareEventPayload {
                    kind: ShareEventKind::HandedOver,
                    requester: id.clone(),
                    name,
                    hue,
                };
                for prev in handed_over_from {
                    if let Some(prev_p) = self.participants.get_mut(&prev) {
                        prev_p.share = false;
                        prev_p.dirty = true;
                        prev_p.frame(FrameKind::ShareEvent, &ev);
                    }
                }
            }
        }
        Ok(())
    }

    /// Re-establish the single-presenter invariant after scopes merge:
    /// retain the lexicographically smallest sharer per voice scope and clear
    /// the rest with `presenter_taken`, dropping stale grants/requests.
    pub(super) fn enforce_single_presenter(&mut self) {
        let losers: Vec<String> = self
            .participants
            .iter()
            .filter(|(id, p)| {
                p.share
                    && self.cohort_peer_ids(id).iter().any(|other| {
                        self.participants
                            .get(other)
                            .map(|o| o.share && other.as_str() < id.as_str())
                            .unwrap_or(false)
                    })
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in losers {
            self.share_grants
                .retain(|rid, grant| rid != &id && grant.approver != id);
            if let Some(req) = self.share_requests.remove(&id) {
                let denied = ShareEventPayload {
                    kind: ShareEventKind::Denied,
                    requester: id.clone(),
                    name: req.name.clone(),
                    hue: req.hue.clone(),
                };
                self.send_share_event(&id, &denied);
                let closed = ShareEventPayload {
                    kind: ShareEventKind::Closed,
                    requester: id.clone(),
                    name: req.name,
                    hue: req.hue,
                };
                self.notify_share_prompted(&req.prompted, &closed);
            }
            if let Some(p) = self.participants.get_mut(&id) {
                p.share = false;
                p.dirty = true;
                p.frame(
                    FrameKind::Error,
                    &err(ERR_PRESENTER_TAKEN, MSG_PRESENTER_TAKEN_SCOPE),
                );
            }
        }
    }
}
