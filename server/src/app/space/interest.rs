//! Spatial presence interest filtering and resync broadcasts.
//! Same-Region peers and peers within `INTEREST_RADIUS` receive 20 Hz movement
//! deltas immediately; distant/closed-room peers receive throttled summaries
//! every `DISTANT_PRESENCE_MS`, while non-movement state changes and Region
//! crossings always broadcast immediately to everyone. Capable recipients get
//! movement-only updates coalesced into one compact `pose-batch` per tick;
//! legacy recipients keep per-mover `presence` deltas.

use std::hash::{Hash, Hasher};

use super::outbox::SessionOutbox;
use super::{pack_pose_coord, OutEvent, SpaceInner};
use crate::protocol::{
    self, FrameKind, PoseBatchPayload, PoseDeltaPayload, PresencePayload, ScopePayload,
};

/// Covers a generous 1× desktop viewport (~1280×720 half-diagonal ≈ 735 px).
pub(super) const INTEREST_RADIUS: f64 = 720.0;
/// Throttled movement summary cadence for distant / different-room peers (~1.3 Hz).
pub(super) const DISTANT_PRESENCE_MS: u64 = 750;

pub(super) fn is_interested(
    a_region: Option<&str>,
    a_x: f64,
    a_y: f64,
    b_region: Option<&str>,
    b_x: f64,
    b_y: f64,
) -> bool {
    if a_region.is_some() && a_region == b_region {
        return true;
    }
    let dx = a_x - b_x;
    let dy = a_y - b_y;
    dx * dx + dy * dy <= INTEREST_RADIUS * INTEREST_RADIUS
}

/// Hash of all non-movement fields whose change must always broadcast
/// immediately to every participant (keeping rosters, pins, badges, and
/// occupancy counts exact).
pub(super) fn state_signature(region_id: Option<&str>, p: &PresencePayload) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    region_id.hash(&mut h);
    p.name.hash(&mut h);
    p.hue.hash(&mut h);
    p.style.hash(&mut h);
    p.mic.hash(&mut h);
    p.share.hash(&mut h);
    p.seat.hash(&mut h);
    std::mem::discriminant(&p.status).hash(&mut h);
    p.status_text.hash(&mut h);
    p.muted.hash(&mut h);
    p.timed_out.hash(&mut h);
    p.guest.hash(&mut h);
    p.gone.hash(&mut h);
    h.finish()
}

struct PresenceRecipient {
    id: String,
    region: Option<String>,
    x: f64,
    y: f64,
    outbox: SessionOutbox,
    compact: bool,
    poses: Vec<PoseDeltaPayload>,
}

impl SpaceInner {
    pub(super) fn push_presence_deltas(&mut self) {
        let now = self.now;
        let ids: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| {
                p.dirty
                    || (p.distant_dirty
                        && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS)
            })
            .map(|(id, _)| id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        let mut recipients: Vec<PresenceRecipient> = self
            .participants
            .values()
            .map(|p| PresenceRecipient {
                id: p.id.clone(),
                region: self.map.region_of(p.x, p.y).map(|r| r.id.clone()),
                x: p.x,
                y: p.y,
                outbox: p.outbox.clone(),
                compact: p.supports_pose_batch,
                poses: Vec::new(),
            })
            .collect();
        for id in ids {
            let (
                payload,
                region_id,
                sx,
                sy,
                was_dirty,
                distant_due,
                has_once,
                state_dirty,
                prev_hash,
            ) = {
                let Some(p) = self.participants.get(&id) else {
                    continue;
                };
                let due = p.distant_dirty
                    && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS;
                (
                    self.presence_for(p, &p.id),
                    self.map.region_of(p.x, p.y).map(|r| r.id.clone()),
                    p.x,
                    p.y,
                    p.dirty,
                    due,
                    p.has_broadcast_once,
                    p.state_dirty,
                    p.last_state_hash,
                )
            };
            let sig = state_signature(region_id.as_deref(), &payload);
            let state_changed = !has_once || state_dirty || sig != prev_hash;
            if state_changed {
                // Full presence fan-out keeps joins, metadata, seats, media
                // flags, moderation and resyncs exact for every client.
                let out: std::sync::Arc<str> =
                    std::sync::Arc::from(protocol::Frame::json(FrameKind::Presence, &payload));
                for recipient in &recipients {
                    if recipient.id != id {
                        recipient.outbox.enqueue(OutEvent::Frame(out.clone()), true);
                    }
                }
                if let Some(p) = self.participants.get_mut(&id) {
                    p.dirty = false;
                    p.state_dirty = false;
                    p.has_broadcast_once = true;
                    p.last_state_hash = sig;
                    p.distant_dirty = false;
                    p.last_distant_push = now;
                }
            } else {
                // Movement-only delta: capable recipients collect compact poses
                // into one batch per tick; legacy recipients keep the full
                // presence frame so mixed-version clients stay in lockstep.
                let mut legacy_out: Option<std::sync::Arc<str>> = None;
                let pose_dir = if payload.dir == "left" { -1 } else { 1 };
                for recipient in &mut recipients {
                    if recipient.id == id {
                        continue;
                    }
                    let near = is_interested(
                        region_id.as_deref(),
                        sx,
                        sy,
                        recipient.region.as_deref(),
                        recipient.x,
                        recipient.y,
                    );
                    if !((was_dirty && near) || (distant_due && !near)) {
                        continue;
                    }
                    if recipient.compact {
                        recipient.poses.push(PoseDeltaPayload {
                            u: payload.uid,
                            x: pack_pose_coord(sx),
                            y: pack_pose_coord(sy),
                            d: pose_dir,
                            r: payload.run,
                        });
                    } else {
                        let out = legacy_out.get_or_insert_with(|| {
                            std::sync::Arc::from(protocol::Frame::json(
                                FrameKind::Presence,
                                &payload,
                            ))
                        });
                        recipient.outbox.enqueue(OutEvent::Frame(out.clone()), true);
                    }
                }
                if let Some(p) = self.participants.get_mut(&id) {
                    p.dirty = false;
                    if distant_due {
                        p.distant_dirty = false;
                        p.last_distant_push = now;
                    } else {
                        p.distant_dirty = true;
                    }
                }
            }
        }
        for mut recipient in recipients {
            if recipient.poses.is_empty() {
                continue;
            }
            let poses = std::mem::take(&mut recipient.poses);
            let out: std::sync::Arc<str> = std::sync::Arc::from(protocol::Frame::json(
                FrameKind::PoseBatch,
                &PoseBatchPayload { poses },
            ));
            recipient.outbox.enqueue(OutEvent::Frame(out), true);
        }
    }

    /// Full-world snapshot for participants whose outbox overflowed:
    /// everyone's current presence + their scope as a full frame.
    pub(super) fn push_resyncs(&mut self) {
        let need: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| p.outbox.needs_resync())
            .map(|(id, _)| id.clone())
            .collect();
        for id in need {
            let others: Vec<PresencePayload> = self
                .participants
                .iter()
                .filter(|(oid, _)| *oid != &id)
                .map(|(oid, op)| self.presence_for(op, oid))
                .collect();
            let Some(p) = self.participants.get_mut(&id) else {
                continue;
            };
            p.outbox.set_needs_resync(false);
            for o in others {
                p.frame(FrameKind::Presence, &o);
            }
            p.frame(
                FrameKind::Scope,
                &ScopePayload {
                    region: p.scope_region.clone(),
                    joined: p.scope.iter().cloned().collect(),
                    left: vec![],
                    version: p.scope_version,
                    full: true,
                    listen_only: p.listen_only,
                    role: p.voice_role.as_str().to_string(),
                },
            );
        }
    }
}
