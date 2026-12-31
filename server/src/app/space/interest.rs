//! Spatial presence interest filtering and resync broadcasts.
//! Same-Region peers and peers within `INTEREST_RADIUS` receive 20 Hz movement
//! deltas immediately; distant/closed-room peers receive throttled summaries
//! every `DISTANT_PRESENCE_MS`, while non-movement state changes and Region
//! crossings always broadcast immediately to everyone. Capable recipients get
//! movement-only updates coalesced into one compact `pose-bin` binary batch
//! (or JSON `pose-batch` for `pose-batch`-only clients) per tick; legacy
//! recipients keep per-mover `presence` deltas.

use std::collections::HashMap;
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
    uid: u64,
    region: Option<&'a str>,
    x: f64,
    y: f64,
    outbox: &'a SessionOutbox,
    compact_json: bool,
    compact_bin: bool,
}

struct PreparedPose<'a> {
    uid: u64,
    region: Option<&'a str>,
    x: f64,
    y: f64,
    dirty: bool,
    due: bool,
    bin_offset: usize,
    bin_len: usize,
    bin_ok: bool,
    pose: PoseDeltaPayload,
    legacy_idx: usize,
    muted: bool,
    timed_out: bool,
    legacy_out: Option<OutFrame>,
}

const POSE_BIN_HEADER_PAD: usize = 3;

impl SpaceInner {
    pub(super) fn push_presence_deltas(&mut self) {
        let now = self.now;
        let any_pending = self.participants.values().any(|p| {
            p.dirty
                || (p.distant_dirty
                    && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS)
        });
        if !any_pending {
            return;
        }
        // Snapshot recipient views once while holding immutable participant
        // borrows so the fan-out pass avoids string clones and duplicate
        // region_of lookups.
        let mut any_legacy = false;
        let mut recipients: Vec<PresenceRecipient<'_>> =
            Vec::with_capacity(self.participants.len());
        let mut state_updates: HashMap<u64, u64> = HashMap::new();
        let mut bin_pool = std::mem::take(&mut self.presence_bin_pool);
        bin_pool.clear();
        let mut bin_scratch = std::mem::take(&mut self.presence_bin_scratch);
        let mut movers: Vec<PreparedPose<'_>> = Vec::new();
        let mut state_frames: Vec<(u64, OutFrame)> = Vec::new();

        for p in self.participants.values() {
            let region = self.world.region_of(p.x, p.y).map(|r| r.id.as_str());
            if !p.supports_pose_batch && !p.supports_pose_bin {
                any_legacy = true;
            }
            let r_idx = recipients.len();
            recipients.push(PresenceRecipient {
                uid: p.uid,
                region,
                x: p.x,
                y: p.y,
                outbox: &p.outbox,
                compact_json: p.supports_pose_batch,
                compact_bin: p.supports_pose_bin,
            });
            let due =
                p.distant_dirty && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS;
            if !(p.dirty || due) {
                continue;
            }
            let (muted, timed_out) = self.presence_flags(&p.username, now);
            let sig = state_signature(region, p, muted, timed_out);
            let state_changed = !p.has_broadcast_once || p.state_dirty || sig != p.last_state_hash;
            if state_changed {
                let payload = presence_payload(p, &p.id, muted, timed_out);
                let out = OutFrame::new(protocol::Frame::json(FrameKind::Presence, &payload));
                state_frames.push((p.uid, out));
                state_updates.insert(p.uid, sig);
            } else {
                let pose = PoseDeltaPayload {
                    u: p.uid,
                    x: pack_pose_coord(p.x),
                    y: pack_pose_coord(p.y),
                    d: if p.dir == "left" { -1 } else { 1 },
                    r: p.run,
                };
                let bin_offset = bin_pool.len();
                let bin_ok = encode_pose_entry_bin(&mut bin_pool, &pose);
                let bin_len = if bin_ok {
                    bin_pool.len() - bin_offset
                } else {
                    bin_pool.truncate(bin_offset);
                    0
                };
                movers.push(PreparedPose {
                    uid: p.uid,
                    region,
                    x: p.x,
                    y: p.y,
                    dirty: p.dirty,
                    due,
                    bin_offset,
                    bin_len,
                    bin_ok,
                    pose,
                    legacy_idx: r_idx,
                    muted,
                    timed_out,
                    legacy_out: None,
                });
            }
        }

        // Broadcast full presence frames for state-changed movers.
        for (mover_uid, out) in state_frames {
            for recipient in &recipients {
                if recipient.uid != mover_uid {
                    recipient
                        .outbox
                        .enqueue(OutEvent::Frame(out.clone()), OutPriority::Ephemeral);
                }
            }
        }

        // Fan movement-only poses out using one reused binary scratch buffer.
        if !movers.is_empty() {
            let mut json_poses: Vec<PoseDeltaPayload> = Vec::new();
            let participant_slice: Vec<&super::Participant> = if any_legacy {
                self.participants.values().collect()
            } else {
                Vec::new()
            };
            for recipient in &recipients {
                if recipient.compact_bin {
                    bin_scratch.clear();
                    bin_scratch.resize(POSE_BIN_HEADER_PAD, 0);
                    let mut bin_count = 0usize;
                    let mut bin_ok = true;
                    json_poses.clear();
                    for mover in &movers {
                        if mover.uid == recipient.uid {
                            continue;
                        }
                        let near = is_interested(
                            mover.region,
                            mover.x,
                            mover.y,
                            recipient.region,
                            recipient.x,
                            recipient.y,
                        );
                        if !((mover.dirty && near) || (mover.due && !near)) {
                            continue;
                        }
                        if bin_ok && mover.bin_ok && bin_count < MAX_POSE_BATCH_POSES {
                            let end = mover.bin_offset + mover.bin_len;
                            bin_scratch.extend_from_slice(&bin_pool[mover.bin_offset..end]);
                            bin_count += 1;
                        } else {
                            if bin_ok {
                                // Rare overflow past 20-bit centipixels or batch cap:
                                // recover buffered entries into JSON poses and continue.
                                if bin_count > 0 {
                                    if let Some(decoded) = decode_pose_batch_entries(
                                        &bin_scratch[POSE_BIN_HEADER_PAD..],
                                        bin_count,
                                    ) {
                                        json_poses.extend(decoded);
                                    }
                                    bin_count = 0;
                                }
                                bin_ok = false;
                            }
                            json_poses.push(mover.pose.clone());
                        }
                    }
                    if bin_ok && bin_count > 0 {
                        let start = if bin_count <= 0x7f {
                            bin_scratch[1] = protocol::BIN_OPCODE_POSE_BATCH;
                            bin_scratch[2] = bin_count as u8;
                            1
                        } else {
                            let mut hdr = Vec::with_capacity(POSE_BIN_HEADER_PAD);
                            write_pose_batch_bin_header(&mut hdr, bin_count);
                            let start = POSE_BIN_HEADER_PAD - hdr.len();
                            bin_scratch[start..POSE_BIN_HEADER_PAD].copy_from_slice(&hdr);
                            start
                        };
                        recipient.outbox.enqueue(
                            OutEvent::Binary(Arc::from(&bin_scratch[start..])),
                            OutPriority::Ephemeral,
                        );
                    } else if !json_poses.is_empty() {
                        let raw = encode_pose_batch_json(&json_poses);
                        let text = String::from_utf8(raw).expect("pose-batch JSON is valid UTF-8");
                        recipient
                            .outbox
                            .enqueue(OutEvent::frame(text), OutPriority::Ephemeral);
                    }
                } else if recipient.compact_json {
                    json_poses.clear();
                    for mover in &movers {
                        if mover.uid == recipient.uid {
                            continue;
                        }
                        let near = is_interested(
                            mover.region,
                            mover.x,
                            mover.y,
                            recipient.region,
                            recipient.x,
                            recipient.y,
                        );
                        if (mover.dirty && near) || (mover.due && !near) {
                            json_poses.push(mover.pose.clone());
                        }
                    }
                    if !json_poses.is_empty() {
                        let raw = encode_pose_batch_json(&json_poses);
                        let text = String::from_utf8(raw).expect("pose-batch JSON is valid UTF-8");
                        recipient
                            .outbox
                            .enqueue(OutEvent::frame(text), OutPriority::Ephemeral);
                    }
                } else {
                    for mover in &mut movers {
                        if mover.uid == recipient.uid {
                            continue;
                        }
                        let near = is_interested(
                            mover.region,
                            mover.x,
                            mover.y,
                            recipient.region,
                            recipient.x,
                            recipient.y,
                        );
                        if !((mover.dirty && near) || (mover.due && !near)) {
                            continue;
                        }
                        let out = mover.legacy_out.get_or_insert_with(|| {
                            let p = participant_slice[mover.legacy_idx];
                            let payload = presence_payload(p, &p.id, mover.muted, mover.timed_out);
                            OutFrame::new(protocol::Frame::json(FrameKind::Presence, &payload))
                        });
                        recipient
                            .outbox
                            .enqueue(OutEvent::Frame(out.clone()), OutPriority::Ephemeral);
                    }
                }
            }
        }

        drop(movers);
        drop(recipients);
        self.presence_bin_pool = bin_pool;
        self.presence_bin_scratch = bin_scratch;

        // Mutate dirty flags only after the immutable snapshot borrows drop so
        // every recipient evaluates against the same tick snapshot.
        for p in self.participants.values_mut() {
            if let Some(sig) = state_updates.get(&p.uid) {
                p.dirty = false;
                p.state_dirty = false;
                p.has_broadcast_once = true;
                p.last_state_hash = *sig;
                p.distant_dirty = false;
                p.last_distant_push = now;
            } else {
                let due = p.distant_dirty
                    && now.saturating_sub(p.last_distant_push) >= DISTANT_PRESENCE_MS;
                if p.dirty || due {
                    p.dirty = false;
                    if due {
                        p.distant_dirty = false;
                        p.last_distant_push = now;
                    } else {
                        p.distant_dirty = true;
                    }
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
