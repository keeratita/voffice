//! Bounded voice topology policy.
//!
//! Every two-way voice scope is capped at `MAX_VOICE_SCOPE = 10`. Pods (5),
//! booths (2) and meeting rooms (10) use deterministic arrival-order
//! admission (keeping the existing local-first partner-set convention for
//! bounded rooms). Café / large-room / open-floor link components are split
//! into spatial sub-zones/huddles of at most 10 with per-member zone
//! hysteresis so boundary jitter does not flap scopes. A large/all-hands room
//! with more than 10 occupants switches to listen-only stage mode (a small
//! deterministic speaker set + listeners with no bidirectional scope).

use std::collections::{BTreeMap, HashMap, HashSet};

pub const MAX_VOICE_SCOPE: usize = super::generated_layout_rules::VOICE_MAX_SCOPE;
pub const HUDDLE_CELL: f64 = super::generated_layout_rules::VOICE_HUDDLE_CELL;
pub const HUDDLE_HYSTERESIS: f64 = super::generated_layout_rules::VOICE_HUDDLE_HYSTERESIS;
pub const STAGE_SPEAKERS: usize = super::generated_layout_rules::VOICE_STAGE_SPEAKERS;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceArea {
    /// A capped room (pod 5 / booth 2 / meeting 10), capacity clamped to 10.
    Bounded(usize),
    /// Café or open-floor cohort: spatial huddles, each ≤10.
    Huddle,
    /// All-hands/large room: >10 occupants become a listen-only stage.
    AllHands,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoiceRole {
    /// Normal two-way voice member.
    Active,
    /// On the listen-only stage speaker set (mesh among ≤-3 speakers).
    Speaker,
    /// All-hands listener: receives stage/subscribes by text/Q&A only.
    Listener,
}

impl VoiceRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Active => "active",
            Self::Speaker => "speaker",
            Self::Listener => "listener",
        }
    }
}

#[derive(Debug, Clone)]
pub struct VoiceMember {
    pub id: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceAssignment {
    pub id: String,
    /// Partners in the same two-way voice scope (never includes self).
    pub partners: Vec<String>,
    pub role: VoiceRole,
    pub listen_only: bool,
    /// New huddle zone when this member participates in a spatial cohort.
    pub zone: Option<(i32, i32)>,
}

pub fn zone_for(x: f64, y: f64, previous: Option<(i32, i32)>) -> (i32, i32) {
    if let Some((cx, cy)) = previous {
        let lo_x = cx as f64 * HUDDLE_CELL - HUDDLE_HYSTERESIS;
        let hi_x = (cx + 1) as f64 * HUDDLE_CELL + HUDDLE_HYSTERESIS;
        let lo_y = cy as f64 * HUDDLE_CELL - HUDDLE_HYSTERESIS;
        let hi_y = (cy + 1) as f64 * HUDDLE_CELL + HUDDLE_HYSTERESIS;
        if x >= lo_x && x <= hi_x && y >= lo_y && y <= hi_y {
            return (cx, cy);
        }
    }
    (
        (x / HUDDLE_CELL).floor() as i32,
        (y / HUDDLE_CELL).floor() as i32,
    )
}

/// Compute one area's voice partner sets. Input order is authoritative: for
/// bounded rooms it is arrival order; for spatial cohorts it is a stable
/// deterministic order (e.g. join order / id) supplied by the caller.
pub fn assign_area(
    _area_id: &str,
    area: VoiceArea,
    members: &[VoiceMember],
    previous_zones: &HashMap<String, (i32, i32)>,
) -> Vec<VoiceAssignment> {
    if members.is_empty() {
        return Vec::new();
    }
    match area {
        VoiceArea::Bounded(requested_cap) => {
            let cap = requested_cap.clamp(1, MAX_VOICE_SCOPE);
            if members.len() <= cap {
                let all: Vec<String> = members.iter().map(|m| m.id.clone()).collect();
                return members
                    .iter()
                    .map(|m| VoiceAssignment {
                        id: m.id.clone(),
                        partners: all.iter().filter(|id| **id != m.id).cloned().collect(),
                        role: VoiceRole::Active,
                        listen_only: false,
                        zone: None,
                    })
                    .collect();
            }
            // Preserve the server's local-first convention: each participant's
            // partner list is their earliest (cap-1) other arrivals.
            members
                .iter()
                .map(|m| VoiceAssignment {
                    id: m.id.clone(),
                    partners: members
                        .iter()
                        .filter(|other| other.id != m.id)
                        .take(cap - 1)
                        .map(|other| other.id.clone())
                        .collect(),
                    role: VoiceRole::Active,
                    listen_only: false,
                    zone: None,
                })
                .collect()
        }
        VoiceArea::AllHands if members.len() > MAX_VOICE_SCOPE => {
            // Listen-only stage: deterministic earliest speakers (responders
            // get a small mutually bounded stage mesh), everyone else listens.
            let speaker_count = STAGE_SPEAKERS.min(members.len());
            let speakers: Vec<String> = members
                .iter()
                .take(speaker_count)
                .map(|m| m.id.clone())
                .collect();
            members
                .iter()
                .enumerate()
                .map(|(i, m)| {
                    if i < speaker_count {
                        VoiceAssignment {
                            id: m.id.clone(),
                            partners: speakers.iter().filter(|id| **id != m.id).cloned().collect(),
                            role: VoiceRole::Speaker,
                            listen_only: false,
                            zone: None,
                        }
                    } else {
                        VoiceAssignment {
                            id: m.id.clone(),
                            partners: Vec::new(),
                            role: VoiceRole::Listener,
                            listen_only: true,
                            zone: None,
                        }
                    }
                })
                .collect()
        }
        VoiceArea::AllHands | VoiceArea::Huddle => {
            let zones: Vec<(i32, i32)> = members
                .iter()
                .map(|m| zone_for(m.x, m.y, previous_zones.get(&m.id).copied()))
                .collect();
            // Small cohorts stay one connected huddle regardless of cell lines.
            if members.len() <= MAX_VOICE_SCOPE {
                let all: Vec<String> = members.iter().map(|m| m.id.clone()).collect();
                return members
                    .iter()
                    .enumerate()
                    .map(|(i, m)| VoiceAssignment {
                        id: m.id.clone(),
                        partners: all.iter().filter(|id| **id != m.id).cloned().collect(),
                        role: VoiceRole::Active,
                        listen_only: false,
                        zone: Some(zones[i]),
                    })
                    .collect();
            }
            // Deterministic spatial partition: group by hysteresis cell in
            // BTreeMap order; split any >10 cell into bounded chunks while
            // preserving input order.
            let mut cells: BTreeMap<(i32, i32), Vec<usize>> = BTreeMap::new();
            for (i, zone) in zones.iter().enumerate() {
                cells.entry(*zone).or_default().push(i);
            }
            let mut groups: Vec<Vec<usize>> = Vec::new();
            for indices in cells.values() {
                for chunk in indices.chunks(MAX_VOICE_SCOPE) {
                    groups.push(chunk.to_vec());
                }
            }
            let mut out: Vec<Option<VoiceAssignment>> = vec![None; members.len()];
            for group in &groups {
                debug_assert!(group.len() <= MAX_VOICE_SCOPE);
                let ids: Vec<String> = group.iter().map(|&i| members[i].id.clone()).collect();
                for &i in group {
                    let m = &members[i];
                    out[i] = Some(VoiceAssignment {
                        id: m.id.clone(),
                        partners: ids.iter().filter(|id| **id != m.id).cloned().collect(),
                        role: VoiceRole::Active,
                        listen_only: false,
                        zone: Some(zones[i]),
                    });
                }
            }
            out.into_iter()
                .map(|a| a.expect("every member assigned"))
                .collect()
        }
    }
}

/// Assert the ADR invariant on any produced policy state.
pub fn assert_bounded(assignments: &[VoiceAssignment]) -> bool {
    let scopes: Vec<HashSet<&str>> = assignments
        .iter()
        .filter(|a| a.listen_only || a.role == VoiceRole::Active || a.role == VoiceRole::Speaker)
        .map(|a| {
            let mut s: HashSet<&str> = HashSet::new();
            s.insert(a.id.as_str());
            for p in &a.partners {
                s.insert(p.as_str());
            }
            s
        })
        .collect();
    scopes.iter().all(|s| s.len() <= MAX_VOICE_SCOPE)
        && assignments
            .iter()
            .all(|a| a.role != VoiceRole::Listener || a.partners.is_empty())
        && assignments
            .iter()
            .all(|a| a.partners.iter().all(|p| p != &a.id))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn members(n: usize) -> Vec<VoiceMember> {
        (0..n)
            .map(|i| VoiceMember {
                id: format!("p{i:02}"),
                x: 1200.0 + (i as f64) * 2.0,
                y: 466.0,
            })
            .collect()
    }

    #[test]
    fn bounded_caps_match_pods_booths_meetings_and_clamp_at_10() {
        let ms = members(12);
        let prev = HashMap::new();
        for (area, cap) in [
            (VoiceArea::Bounded(5), 5usize),
            (VoiceArea::Bounded(2), 2),
            (VoiceArea::Bounded(10), 10),
            (VoiceArea::Bounded(50), 10),
        ] {
            let out = assign_area("room", area, &ms, &prev);
            assert!(assert_bounded(&out));
            for a in &out {
                assert_eq!(a.partners.len(), cap - 1);
                assert!(a.partners.iter().all(|p| p != &a.id));
            }
        }
        // earliest-arrival partners are deterministic independent of self
        let out = assign_area("pod", VoiceArea::Bounded(5), &ms, &prev);
        assert_eq!(
            out[9].partners,
            vec!["p00", "p01", "p02", "p03"],
            "late arrival sees earliest 4 others"
        );
    }

    #[test]
    fn dense_huddle_over_10_partitions_deterministically_into_bounded_groups() {
        let ms = members(25);
        let prev = HashMap::new();
        let out = assign_area("floor", VoiceArea::Huddle, &ms, &prev);
        assert!(assert_bounded(&out));
        assert!(out.iter().any(|a| a.partners.len() == 9));
        let again = assign_area("floor", VoiceArea::Huddle, &ms, &prev);
        assert_eq!(out, again);
        // every partner relation is mutual within a group
        for a in &out {
            for p in &a.partners {
                let other = out.iter().find(|x| &x.id == p).unwrap();
                assert!(other.partners.contains(&a.id));
            }
        }
    }

    #[test]
    fn huddle_hysteresis_holds_zone_near_cell_boundary() {
        let boundary = HUDDLE_CELL - 5.0;
        let m = vec![VoiceMember {
            id: "a".into(),
            x: boundary,
            y: 10.0,
        }];
        let prev: HashMap<String, (i32, i32)> = [("a".to_string(), (0, 0))].into_iter().collect();
        let out = assign_area("floor", VoiceArea::Huddle, &m, &prev);
        assert_eq!(out[0].zone, Some((0, 0)), "held inside hysteresis margin");
        let moved = vec![VoiceMember {
            id: "a".into(),
            x: HUDDLE_CELL + HUDDLE_HYSTERESIS + 1.0,
            y: 10.0,
        }];
        let out = assign_area("floor", VoiceArea::Huddle, &moved, &prev);
        assert_eq!(out[0].zone, Some((1, 0)), "switches after margin");
    }

    #[test]
    fn large_room_over_10_switches_to_listen_only_stage_and_rejoins_cleanly() {
        let ms = members(11);
        let prev = HashMap::new();
        let out = assign_area("large1", VoiceArea::AllHands, &ms, &prev);
        assert!(assert_bounded(&out));
        let speakers: Vec<&VoiceAssignment> = out
            .iter()
            .filter(|a| a.role == VoiceRole::Speaker)
            .collect();
        let listeners: Vec<&VoiceAssignment> = out
            .iter()
            .filter(|a| a.role == VoiceRole::Listener)
            .collect();
        assert_eq!(speakers.len(), STAGE_SPEAKERS);
        assert!(speakers[0].partners.len() < MAX_VOICE_SCOPE);
        assert_eq!(listeners.len(), 11 - STAGE_SPEAKERS);
        assert!(listeners
            .iter()
            .all(|l| l.listen_only && l.partners.is_empty()));
        assert_eq!(speakers[0].id, "p00", "deterministic earliest speaker");

        // dropping back to 10 returns to normal all-hands voice
        let ten = assign_area("large1", VoiceArea::AllHands, &ms[..10], &prev);
        assert!(ten
            .iter()
            .all(|a| a.role == VoiceRole::Active && !a.listen_only));
        assert!(ten.iter().any(|a| a.partners.len() == 9));
    }
}
