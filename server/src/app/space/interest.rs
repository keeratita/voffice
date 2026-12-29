//! Spatial presence interest filtering and resync broadcasts.
//! Same-Region peers and peers within `INTEREST_RADIUS` receive 20 Hz movement
//! deltas immediately; distant/closed-room peers receive throttled summaries
//! every `DISTANT_PRESENCE_MS`, while non-movement state changes and Region
//! crossings always broadcast immediately to everyone. Capable recipients get
//! movement-only updates coalesced into one compact `pose-bin` binary batch
//! (or JSON `pose-batch` for `pose-batch`-only clients) per tick; legacy
//! recipients keep per-mover `presence` deltas.

use std::hash::{Hash, Hasher};
use std::sync::Arc;

use super::outbox::OutPriority;
use super::outbox::SessionOutbox;
use super::{encode_frame, pack_pose_coord, presence_payload, OutEvent, OutFrame, SpaceInner};
use crate::metrics::{Metrics, MetricsKey};
use crate::protocol::{
    self, decode_pose_batch_entries, encode_pose_batch_json, encode_pose_entry_bin,
    write_pose_batch_bin_header, FrameKind, PoseDeltaPayload, ScopePayload, MAX_POSE_BATCH_POSES,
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
pub(super) fn state_signature(
    region_id: Option<&str>,
    p: &super::Participant,
    muted: bool,
    timed_out: bool,
) -> u64 {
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
    muted.hash(&mut h);
    timed_out.hash(&mut h);
    p.is_guest.hash(&mut h);
    false.hash(&mut h); // removal frames never ride the live presence stream
    h.finish()
}

struct PresenceRecipient<'a> {
    id: &'a str,
    region: Option<&'a str>,
    x: f64,
    y: f64,
    outbox: &'a SessionOutbox,
    compact_json: bool,
    compact_bin: bool,
    poses: Vec<PoseDeltaPayload>,
    bin_body: Vec<u8>,
    bin_count: usize,
    bin_ok: bool,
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
        // Phase 1: borrow participants and map regions immutably (no per-tick
        // String clones for every recipient).
        let mut dirty_updates: Vec<(String, Option<u64>, bool)> = Vec::with_capacity(ids.len());
        let mut recipients: Vec<PresenceRecipient<'_>> = self
            .participants
            .values()
            .map(|p| PresenceRecipient {
                id: p.id.as_str(),
                region: self.map.region_of(p.x, p.y).map(|r| r.id.as_str()),
                x: p.x,
                y: p.y,
                outbox: &p.outbox,
                compact_json: p.supports_pose_batch,
                compact_bin: p.supports_pose_bin,
                poses: Vec::new(),
                bin_body: Vec::new(),
                bin_count: 0,
                bin_ok: p.supports_pose_bin,
            })
            .collect();
        let mut bin_scratch = Vec::with_capacity(16);
        for id in &ids {
            let Some(p) = self.participants.get(id) else {
                continue;
            };
            let due =
                p.distant_dirty && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS;
            let region_id = self.map.region_of(p.x, p.y).map(|r| r.id.as_str());
            let (muted, timed_out) = self.presence_flags(&p.username, now);
            let sig = state_signature(region_id, p, muted, timed_out);
            let state_changed = !p.has_broadcast_once || p.state_dirty || sig != p.last_state_hash;
            if state_changed {
                // Full presence fan-out keeps joins, metadata, seats, media
                // flags, moderation and resyncs exact for every client.
                let payload = presence_payload(p, &p.id, muted, timed_out);
                let out = OutFrame::new(protocol::Frame::json(FrameKind::Presence, &payload));
                for recipient in &recipients {
                    if recipient.id != id.as_str() {
                        recipient
                            .outbox
                            .enqueue(OutEvent::Frame(out.clone()), OutPriority::Ephemeral);
                    }
                }
                dirty_updates.push((id.clone(), Some(sig), false));
            } else {
                // Movement-only delta: encode each mover's pose once and fan
                // slices into interested recipients' batches. Avoid building a
                // full PresencePayload (many String clones) per mover per tick.
                let pose = PoseDeltaPayload {
                    u: p.uid,
                    x: pack_pose_coord(p.x),
                    y: pack_pose_coord(p.y),
                    d: if p.dir == "left" { -1 } else { 1 },
                    r: p.run,
                };
                bin_scratch.clear();
                let entry_bin_ok = encode_pose_entry_bin(&mut bin_scratch, &pose);
                let mut legacy_out: Option<OutFrame> = None;
                for recipient in &mut recipients {
                    if recipient.id == id.as_str() {
                        continue;
                    }
                    let near = is_interested(
                        region_id,
                        p.x,
                        p.y,
                        recipient.region,
                        recipient.x,
                        recipient.y,
                    );
                    if !((p.dirty && near) || (due && !near)) {
                        continue;
                    }
                    if recipient.compact_bin && recipient.bin_ok {
                        if entry_bin_ok && recipient.bin_count < MAX_POSE_BATCH_POSES {
                            recipient.bin_body.extend_from_slice(&bin_scratch);
                            recipient.bin_count += 1;
                        } else {
                            // Rare overflow past 20-bit centipixels or batch cap:
                            // recover buffered entries into JSON poses and continue.
                            if recipient.bin_count > 0 {
                                if let Some(decoded) = decode_pose_batch_entries(
                                    &recipient.bin_body,
                                    recipient.bin_count,
                                ) {
                                    recipient.poses.extend(decoded);
                                }
                                recipient.bin_body.clear();
                                recipient.bin_count = 0;
                            }
                            recipient.bin_ok = false;
                            recipient.poses.push(pose.clone());
                        }
                    } else if recipient.compact_json || recipient.compact_bin {
                        recipient.poses.push(pose.clone());
                    } else {
                        let out = legacy_out.get_or_insert_with(|| {
                            let payload = presence_payload(p, &p.id, muted, timed_out);
                            OutFrame::new(protocol::Frame::json(FrameKind::Presence, &payload))
                        });
                        recipient
                            .outbox
                            .enqueue(OutEvent::Frame(out.clone()), OutPriority::Ephemeral);
                    }
                }
                dirty_updates.push((id.clone(), None, due));
            }
        }
        for recipient in recipients {
            if recipient.compact_bin && recipient.bin_ok && recipient.bin_count > 0 {
                let mut frame = Vec::with_capacity(2 + recipient.bin_body.len());
                write_pose_batch_bin_header(&mut frame, recipient.bin_count);
                frame.extend_from_slice(&recipient.bin_body);
                recipient
                    .outbox
                    .enqueue(OutEvent::Binary(Arc::from(frame)), OutPriority::Ephemeral);
                continue;
            }
            if recipient.poses.is_empty() {
                continue;
            }
            let raw = encode_pose_batch_json(&recipient.poses);
            let text = String::from_utf8(raw).expect("pose-batch JSON is valid UTF-8");
            recipient
                .outbox
                .enqueue(OutEvent::frame(text), OutPriority::Ephemeral);
        }
        // Phase 2: apply dirty flags now that immutable borrows are released.
        for (id, state_sig, distant_due) in dirty_updates {
            if let Some(p) = self.participants.get_mut(&id) {
                p.dirty = false;
                if let Some(sig) = state_sig {
                    p.state_dirty = false;
                    p.has_broadcast_once = true;
                    p.last_state_hash = sig;
                    p.distant_dirty = false;
                    p.last_distant_push = now;
                } else if distant_due {
                    p.distant_dirty = false;
                    p.last_distant_push = now;
                } else {
                    p.distant_dirty = true;
                }
            }
        }
    }

    /// Full-world snapshot for participants whose outbox overflowed:
    /// everyone's current presence + their scope as a full frame. The snapshot
    /// atomically replaces stale ephemerals and is deferred while reliable
    /// backlog cannot accommodate it, avoiding a per-tick resync storm.
    pub(super) fn push_resyncs(&mut self) {
        let need: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| p.outbox.needs_resync() && !p.outbox.resync_deferred())
            .map(|(id, _)| id.clone())
            .collect();
        if need.is_empty() {
            return;
        }
        // Serialize each participant's presence once and share the immutable
        // frame across every resyncing recipient instead of rebuilding O(N)
        // JSON payloads per recipient on the 20 Hz path.
        let peer_frames: Vec<(String, OutEvent)> = self
            .participants
            .iter()
            .map(|(oid, op)| {
                let payload = self.presence_for(op, oid);
                (
                    oid.clone(),
                    OutEvent::Frame(encode_frame(FrameKind::Presence, &payload)),
                )
            })
            .collect();
        for id in need {
            let Some(p) = self.participants.get(&id) else {
                continue;
            };
            let scope = ScopePayload {
                region: p.scope_region.clone(),
                joined: p.scope.iter().cloned().collect(),
                left: vec![],
                version: p.scope_version,
                full: true,
                listen_only: p.listen_only,
                role: p.voice_role.as_str().to_string(),
            };
            let mut frames = Vec::with_capacity(peer_frames.len());
            for (oid, frame) in &peer_frames {
                if oid != &id {
                    frames.push(frame.clone());
                }
            }
            frames.push(OutEvent::Frame(encode_frame(FrameKind::Scope, &scope)));
            let Some(p) = self.participants.get_mut(&id) else {
                continue;
            };
            if p.outbox.try_enqueue_resync(frames) {
                p.outbox.set_needs_resync(false);
                Metrics::bump(&self.metrics, &MetricsKey::OutboxResyncs);
            }
        }
    }
}
