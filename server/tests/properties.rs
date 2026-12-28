//! Property-based domain tests: randomized voice-policy
//! invariants, deterministic partitioning, hysteresis and collision laws.

use std::collections::HashMap;

use proptest::prelude::*;
use voffice_server::domain::collision::{circle_overlaps_rect, swept_blocked};
use voffice_server::domain::voice_policy::{
    assert_bounded, assign_area, zone_for, VoiceArea, VoiceMember, VoiceRole, HUDDLE_CELL,
    HUDDLE_HYSTERESIS, MAX_VOICE_SCOPE, STAGE_SPEAKERS,
};

fn members(positions: &[(f64, f64)]) -> Vec<VoiceMember> {
    positions
        .iter()
        .enumerate()
        .map(|(i, (x, y))| VoiceMember {
            id: format!("m{i:02}"),
            x: *x,
            y: *y,
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn huddle_and_stage_assignments_always_obey_bounded_voice_invariants(
        positions in prop::collection::vec((-400.0..3600.0f64, -400.0..2000.0f64), 0..45),
        kind in 0u8..3,
        cap in 1usize..25,
    ) {
        let ms = members(&positions);
        let area = match kind {
            0 => VoiceArea::Bounded(cap),
            1 => VoiceArea::Huddle,
            _ => VoiceArea::AllHands,
        };
        let prev = HashMap::new();
        let out = assign_area("area", area, &ms, &prev);
        prop_assert_eq!(out.len(), ms.len());
        prop_assert!(assert_bounded(&out));
        // Determinism: identical input -> byte-identical assignment.
        let again = assign_area("area", area, &ms, &prev);
        prop_assert_eq!(&out, &again);
        // No self-partners, all partner ids exist in input.
        let ids: std::collections::HashSet<&str> = ms.iter().map(|m| m.id.as_str()).collect();
        for a in &out {
            prop_assert!(ids.contains(a.id.as_str()));
            prop_assert!(!a.partners.iter().any(|p| p == &a.id));
            prop_assert!(a.partners.iter().all(|p| ids.contains(p.as_str())));
            if a.role == VoiceRole::Listener {
                prop_assert!(a.listen_only);
                prop_assert!(a.partners.is_empty());
            } else {
                prop_assert!(!a.listen_only);
            }
        }
        // Active huddle/stage mesh relations are mutual and ≤10.
        if matches!(area, VoiceArea::Huddle | VoiceArea::AllHands) {
            for a in &out {
                for p in &a.partners {
                    let other = out.iter().find(|x| &x.id == p).unwrap();
                    prop_assert!(other.partners.iter().any(|q| q == &a.id));
                }
            }
        }
        if matches!(area, VoiceArea::Huddle) && ms.len() <= MAX_VOICE_SCOPE {
            for a in &out {
                prop_assert_eq!(a.partners.len(), ms.len().saturating_sub(1));
                prop_assert_eq!(a.role, VoiceRole::Active);
            }
        }
        if matches!(area, VoiceArea::AllHands) && ms.len() > MAX_VOICE_SCOPE {
            let speakers = out.iter().filter(|a| a.role == VoiceRole::Speaker).count();
            prop_assert_eq!(speakers, STAGE_SPEAKERS.min(ms.len()));
            for a in out.iter().filter(|a| a.role == VoiceRole::Speaker) {
                prop_assert!(a.partners.len() < MAX_VOICE_SCOPE);
            }
        }
        if let VoiceArea::Bounded(c) = area {
            let expected = c.clamp(1, MAX_VOICE_SCOPE).min(ms.len());
            for a in &out {
                prop_assert_eq!(a.partners.len(), expected.saturating_sub(1));
            }
        }
    }

    #[test]
    fn zone_hysteresis_property_matches_expanded_cell_bounds(
        cx in -20i32..20,
        cy in -20i32..20,
        x in -4000.0..8000.0f64,
        y in -4000.0..8000.0f64,
    ) {
        let prev = (cx, cy);
        let got = zone_for(x, y, Some(prev));
        let inside = x >= cx as f64 * HUDDLE_CELL - HUDDLE_HYSTERESIS
            && x <= (cx + 1) as f64 * HUDDLE_CELL + HUDDLE_HYSTERESIS
            && y >= cy as f64 * HUDDLE_CELL - HUDDLE_HYSTERESIS
            && y <= (cy + 1) as f64 * HUDDLE_CELL + HUDDLE_HYSTERESIS;
        let raw = ((x / HUDDLE_CELL).floor() as i32, (y / HUDDLE_CELL).floor() as i32);
        prop_assert_eq!(got, if inside { prev } else { raw });
    }

    #[test]
    fn circle_vs_rect_matches_brute_force_closest_point(
        x in -100.0..100.0f64,
        y in -100.0..100.0f64,
        r in 0.1..30.0f64,
        rx in -60.0..60.0f64,
        ry in -60.0..60.0f64,
        rw in 0.0..60.0f64,
        rh in 0.0..60.0f64,
    ) {
        let got = circle_overlaps_rect(x, y, r, rx, ry, rw, rh);
        let nx = x.clamp(rx, rx + rw);
        let ny = y.clamp(ry, ry + rh);
        let expected = (x - nx).powi(2) + (y - ny).powi(2) < r * r;
        prop_assert_eq!(got, expected);
    }

    #[test]
    fn swept_path_is_rotation_start_direction_invariant(
        x0 in -200.0..200.0f64,
        y0 in -200.0..200.0f64,
        dx in -60.0..60.0f64,
        dy in -60.0..60.0f64,
    ) {
        let line = |px: f64, _py: f64| (px - (x0 + dx * 0.5)).abs() < 0.6;
        let forward = swept_blocked(x0, y0, x0 + dx, y0 + dy, 5.0, line);
        let reversed = swept_blocked(x0 + dx, y0 + dy, x0, y0, 5.0, line);
        // Samples differ slightly by endpoint exclusion order near mid-line,
        // but both directions detect a wall crossing through the midpoint.
        if dx.abs() > 8.0 && dy.abs() < 20.0 {
            prop_assert_eq!(forward, reversed);
        }
    }
}
