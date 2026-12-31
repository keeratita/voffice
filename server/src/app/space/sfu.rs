//! SFU grant lifecycle. Rust `SpaceInner` remains the sole policy authority: it decides
//! which voice cohorts are SFU-backed, mints short-lived role-scoped LiveKit
//! grants (`SfuGrant` WS frames) and queues immediate Room Service revocations
//! on demotion, mute/timeout, kick/ban, lock or scope departure.

use super::*;

use crate::db::now_secs;
use crate::sfu::{self, MintedGrant, SfuConfig};

#[derive(Debug, Clone)]
pub(super) struct SfuGrantState {
    pub identity: String,
    pub room: String,
    pub scope_id: String,
    pub can_publish: bool,
    pub expires_at: i64,
}

impl SpaceInner {
    /// SFU cohort policy: large/all-hands Regions above the mesh ceiling
    /// (`>MAX_VOICE_SCOPE`) plus operator opt-in Regions (`VOFFICE_SFU_SCOPES`).
    pub(super) fn sfu_region_eligible(&self, region: &str, members: usize) -> bool {
        let Some(cfg) = self.sfu.as_ref() else {
            return false;
        };
        if members == 0 {
            return false;
        }
        // Locked rooms never keep an SFU grant (defense in depth for opt-in
        // locked pods; large rooms cannot be locked).
        if self.world.kind_of(region) == Some("pod") && self.pod_locked(region) {
            return false;
        }
        cfg.opt_in(region)
            || (self.world.kind_of(region) == Some("large") && members > MAX_VOICE_SCOPE)
    }

    /// Logical conversation peers for media/share arbitration. On the SFU
    /// path the server scope no longer contains mesh partners, so peers are
    /// every other participant sharing the same SFU-backed Region cohort.
    pub(super) fn cohort_peer_ids(&self, id: &str) -> Vec<String> {
        let Some(me) = self.participants.get(id) else {
            return Vec::new();
        };
        if let Some(region) = me.scope_region.as_deref() {
            let count = self
                .participants
                .values()
                .filter(|p| p.scope_region.as_deref() == Some(region))
                .count();
            if self.sfu_region_eligible(region, count) {
                return self
                    .participants
                    .iter()
                    .filter(|(oid, p)| {
                        oid.as_str() != id && p.scope_region.as_deref() == Some(region)
                    })
                    .map(|(oid, _)| oid.clone())
                    .collect();
            }
        }
        me.scope.iter().cloned().collect()
    }

    /// Queue a Room Service revocation (drained by SpaceHandle after the lock).
    fn queue_sfu_revoke(&mut self, state: &SfuGrantState) {
        self.pending_sfu_revokes
            .push((state.room.clone(), state.identity.clone()));
    }

    /// Reconcile active grants against the current authority state. Called
    /// after scope diffs, inbound frames (moderation/locks/media), joins and
    /// leaves, and on the 20Hz tick (short-TTL renewal).
    pub(super) fn sync_sfu_grants(&mut self, now: u64) {
        self.sfu_dirty = false;
        let Some(cfg) = self.sfu.clone() else {
            // SFU disabled: make sure no stale grants hint files linger.
            for (_, state) in self.sfu_grants.drain() {
                let _ = state;
            }
            self.next_sfu_refresh_at = i64::MAX;
            return;
        };
        let wall_now = now_secs();
        let mut region_counts: HashMap<String, usize> = HashMap::new();
        for p in self.participants.values() {
            if let Some(region) = p.scope_region.as_ref() {
                *region_counts.entry(region.clone()).or_insert(0) += 1;
            }
        }
        // Desired: participant session id -> (scope id, room, can_publish).
        let mut desired: HashMap<String, (String, String, bool)> = HashMap::new();
        for (id, p) in &self.participants {
            let Some(region) = p.scope_region.as_deref() else {
                continue;
            };
            let members = *region_counts.get(region).unwrap_or(&0);
            if !self.sfu_region_eligible(region, members) {
                continue;
            }
            let scope_id = sfu::scope_id_for_region(region);
            let room = sfu::room_name(crate::persistence::SPACE_ID, &scope_id);
            let can_publish = !p.listen_only
                && self.timeout_remaining(&p.username, now) == 0
                && !self.is_muted(&p.username);
            desired.insert(id.clone(), (scope_id, room, can_publish));
        }

        // 1) Revoke grants no longer desired (scope departure, demotion to no
        //    cohort, kick/ban/lock) — collected in one Vec for one spawn.
        let stale_ids: Vec<String> = self
            .sfu_grants
            .keys()
            .filter(|id| !desired.contains_key(*id))
            .cloned()
            .collect();
        for id in stale_ids {
            if let Some(state) = self.sfu_grants.remove(&id) {
                self.queue_sfu_revoke(&state);
            }
        }

        // 2) Mint/refresh desired grants. Permission-only changes update
        //    LiveKit in place via `UpdateParticipant` when `SfuControl` is
        //    installed so mutes/stage changes do not rotate identity or drop
        //    active calls; scope changes and expiry still rotate cleanly.
        let refresh_margin = sfu::sfu_refresh_margin(cfg.ttl_seconds);
        for (id, (scope_id, room, can_publish)) in desired {
            let mut update_in_place: Option<crate::app::ports::SfuPermissionUpdate> = None;
            let needs_new = match self.sfu_grants.get(&id) {
                Some(state) => {
                    if state.scope_id != scope_id
                        || state.expires_at.saturating_sub(wall_now) <= refresh_margin
                    {
                        true
                    } else if state.can_publish != can_publish {
                        if self.has_sfu_control {
                            update_in_place = Some(crate::app::ports::SfuPermissionUpdate {
                                room: state.room.clone(),
                                identity: state.identity.clone(),
                                can_publish,
                                can_subscribe: true,
                                can_publish_sources: if can_publish {
                                    sfu::SFU_PUBLISH_SOURCES
                                        .iter()
                                        .map(|s| (*s).to_string())
                                        .collect()
                                } else {
                                    Vec::new()
                                },
                            });
                            false
                        } else {
                            true
                        }
                    } else {
                        false
                    }
                }
                None => true,
            };
            if let Some(update) = update_in_place {
                if let Some(state) = self.sfu_grants.get_mut(&id) {
                    state.can_publish = can_publish;
                }
                self.pending_sfu_updates.push(update);
                continue;
            }
            if !needs_new {
                continue;
            }
            if let Some(old) = self.sfu_grants.remove(&id) {
                self.queue_sfu_revoke(&old);
            }
            let Some(p) = self.participants.get(&id) else {
                continue;
            };
            let name = p.name.clone();
            let minted = sfu::mint_sfu_grant(&cfg, wall_now, &id, &name, &scope_id, can_publish);
            let payload = sfu_grant_payload(&minted, &room);
            let state = SfuGrantState {
                identity: minted.identity.clone(),
                room: room.clone(),
                scope_id: scope_id.clone(),
                can_publish,
                expires_at: minted.expires_at,
            };
            self.sfu_grants.insert(id.clone(), state);
            if let Some(p) = self.participants.get_mut(&id) {
                p.frame(FrameKind::SfuGrant, &payload);
            }
        }
        self.next_sfu_refresh_at = self
            .sfu_grants
            .values()
            .map(|state| state.expires_at.saturating_sub(refresh_margin))
            .min()
            .unwrap_or(i64::MAX);
    }
}

fn sfu_grant_payload(minted: &MintedGrant, room: &str) -> SfuGrantPayload {
    SfuGrantPayload {
        grant_id: minted.grant_id.clone(),
        scope_id: minted.scope_id.clone(),
        room: room.to_string(),
        identity: minted.identity.clone(),
        url: minted.url.clone(),
        access_token: minted.access_token.clone(),
        expires_at: minted.expires_at,
        can_publish: minted.can_publish,
        can_subscribe: minted.can_subscribe,
        can_publish_sources: if minted.can_publish {
            minted.can_publish_sources.clone()
        } else {
            Vec::new()
        },
    }
}

impl SpaceHandle {
    /// Test seam: configure SFU without mutating process env (parallel tests).
    #[doc(hidden)]
    pub fn set_sfu_for_test(&self, cfg: Option<SfuConfig>) {
        let mut g = self.inner.lock().unwrap();
        g.sfu = cfg;
        g.scopes_dirty = true;
        g.sfu_dirty = true;
        let now = g.now;
        g.sync_sfu_grants(now);
    }
}

impl SpaceHandle {
    /// Install the infra-layer Room Service revocation adapter.
    pub fn set_sfu_revoker(&self, revoker: crate::sfu::SfuRevoker) {
        *self.sfu_revoker.lock().unwrap() = Some(revoker);
    }

    /// Install the bounded async Room Service control worker (enables in-place
    /// `UpdateParticipant` without identity rotation).
    pub fn set_sfu_control(&self, control: Arc<dyn crate::app::ports::SfuControl>) {
        *self.sfu_control.lock().unwrap() = Some(control);
        self.inner.lock().unwrap().has_sfu_control = true;
    }

    /// Hand queued Room Service operations to the installed adapter outside the
    /// actor lock; no-op when SFU is unconfigured/disabled.
    pub(super) fn spawn_sfu_ops(
        &self,
        cfg: Option<SfuConfig>,
        revokes: Vec<(String, String)>,
        updates: Vec<crate::app::ports::SfuPermissionUpdate>,
    ) {
        if revokes.is_empty() && updates.is_empty() {
            return;
        }
        if cfg.is_none() {
            return;
        }
        let control = self.sfu_control.lock().unwrap().clone();
        if let Some(control) = control {
            for (room, identity) in revokes {
                Metrics::bump(&self.metrics, &MetricsKey::SfuControlOps);
                control.enqueue(crate::app::ports::SfuControlOp::Remove { room, identity });
            }
            for update in updates {
                Metrics::bump(&self.metrics, &MetricsKey::SfuControlOps);
                control.enqueue(crate::app::ports::SfuControlOp::Update(update));
            }
            return;
        }
        if let Some(cfg) = cfg {
            let revoker = self.sfu_revoker.lock().unwrap().clone();
            if let Some(revoker) = revoker {
                revoker(cfg, revokes);
            }
        }
    }
}
