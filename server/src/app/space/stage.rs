//! `SpaceInner` listen-only stage speaker queue and raise-hand actions.

use super::*;

impl SpaceInner {
    pub(super) fn fill_stage_speakers(&mut self, region: &str, members: &[VoiceMember]) {
        let ids: HashSet<String> = members.iter().map(|m| m.id.clone()).collect();
        let mut speakers = self.stage_speakers.remove(region).unwrap_or_default();
        let mut queue = self.stage_queue.remove(region).unwrap_or_default();
        let mut yielded = self.stage_yielded.remove(region).unwrap_or_default();
        let mut seen: HashSet<String> = HashSet::new();
        speakers.retain(|id| ids.contains(id) && seen.insert(id.clone()));
        speakers.truncate(STAGE_SPEAKERS);
        let mut seen_queue: HashSet<String> = HashSet::new();
        queue.retain(|id| ids.contains(id) && !seen.contains(id) && seen_queue.insert(id.clone()));
        // Skip speakers who explicitly yielded unless no other member is waiting
        // to fill the open slot.
        while speakers.len() < STAGE_SPEAKERS {
            let next = queue
                .first()
                .cloned()
                .or_else(|| {
                    members
                        .iter()
                        .find(|m| !seen.contains(&m.id) && !yielded.contains(&m.id))
                        .map(|m| m.id.clone())
                })
                .or_else(|| {
                    members
                        .iter()
                        .find(|m| !seen.contains(&m.id))
                        .map(|m| m.id.clone())
                });
            let Some(next) = next else { break };
            if let Some(pos) = queue.iter().position(|id| id == &next) {
                queue.remove(pos);
            }
            seen.insert(next.clone());
            speakers.push(next);
        }
        yielded.retain(|id| ids.contains(id) && !seen.contains(id));
        self.stage_speakers.insert(region.to_string(), speakers);
        self.stage_queue.insert(region.to_string(), queue);
        self.stage_yielded.insert(region.to_string(), yielded);
    }

    pub(super) fn stage_state(&self, region: &str, active: bool) -> StagePayload {
        let speakers = if active {
            self.stage_speakers.get(region).cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        let queue = if active {
            self.stage_queue.get(region).cloned().unwrap_or_default()
        } else {
            Vec::new()
        };
        StagePayload {
            region: region.to_string(),
            active,
            speakers,
            queue,
            max_speakers: STAGE_SPEAKERS as u32,
        }
    }

    pub(super) fn broadcast_stage(&mut self, region: &str, active: bool) {
        let payload = self.stage_state(region, active);
        let recips: Vec<String> = self
            .participants
            .iter()
            .filter(|(_, p)| p.scope_region.as_deref() == Some(region))
            .map(|(id, _)| id.clone())
            .collect();
        for id in recips {
            if let Some(p) = self.participants.get_mut(&id) {
                p.frame(FrameKind::Stage, &payload);
            }
        }
    }

    /// Listener raise-hand / cancel / speaker yield on an active
    /// listen-only stage (large-room Regions over the ≤10 voice bound).
    pub(super) fn handle_stage(
        &mut self,
        id: String,
        frame: Frame,
        now: u64,
    ) -> Result<(), ErrorPayload> {
        let action: StageActionPayload = frame
            .payload()
            .map_err(|_| err(ERR_BAD_FRAME, MSG_BAD_FRAME_STAGE))?;
        let (region, role, listen_only) = {
            let Some(p) = self.participants.get(&id) else {
                return Err(err(ERR_UNKNOWN_SESSION, MSG_JOIN_FIRST));
            };
            let Some(region) = p.scope_region.clone() else {
                return Err(err(ERR_NOT_IN_STAGE, MSG_NOT_IN_STAGE_NOT_LISTEN_ONLY));
            };
            (region, p.voice_role, p.listen_only)
        };
        {
            let p = self.participants.get_mut(&id).unwrap();
            if !Self::rate_ok(now, STAGE_OPS_WINDOW_MS, STAGE_OPS_RATE, &mut p.stage_ops) {
                return Err(err(ERR_RATE_LIMITED, MSG_RATE_LIMITED_STAGE));
            }
        }
        if !self.stage_speakers.contains_key(&region) {
            return Err(err(ERR_NOT_IN_STAGE, MSG_NOT_IN_STAGE_NOT_LISTEN_ONLY));
        }
        match action.action {
            StageAction::Raise => {
                if let Some(e) = self.media_sanction_error(&id, now) {
                    return Err(e);
                }
                if !listen_only && role != VoiceRole::Listener {
                    return Err(err(ERR_NOT_IN_STAGE, MSG_NOT_IN_STAGE_NOT_LISTENER));
                }
                if let Some(yielded) = self.stage_yielded.get_mut(&region) {
                    yielded.remove(&id);
                }
                let queue = self.stage_queue.entry(region.clone()).or_default();
                if !queue.contains(&id) {
                    if queue.len() >= STAGE_QUEUE_MAX {
                        return Err(err(ERR_STAGE_QUEUE_FULL, MSG_STAGE_QUEUE_FULL));
                    }
                    queue.push(id);
                }
                self.broadcast_stage(&region, true);
                Ok(())
            }
            StageAction::Cancel => {
                if let Some(queue) = self.stage_queue.get_mut(&region) {
                    queue.retain(|sid| sid != &id);
                }
                self.broadcast_stage(&region, true);
                Ok(())
            }
            StageAction::Yield => {
                if role != VoiceRole::Speaker {
                    return Err(err(ERR_NOT_IN_STAGE, MSG_NOT_IN_STAGE_NOT_SPEAKER));
                }
                let removed = self
                    .stage_speakers
                    .get_mut(&region)
                    .map(|list| {
                        if let Some(pos) = list.iter().position(|sid| sid == &id) {
                            list.remove(pos);
                            true
                        } else {
                            false
                        }
                    })
                    .unwrap_or(false);
                if !removed {
                    return Err(err(ERR_NOT_IN_STAGE, MSG_NOT_IN_STAGE_NOT_SPEAKER));
                }
                self.stage_yielded
                    .entry(region.clone())
                    .or_default()
                    .insert(id.clone());
                if let Some(queue) = self.stage_queue.get_mut(&region) {
                    queue.retain(|sid| sid != &id);
                }
                self.scopes_dirty = true;
                self.push_scope_diffs(now);
                Ok(())
            }
        }
    }
}
