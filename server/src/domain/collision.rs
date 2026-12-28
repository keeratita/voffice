//! Pure circle-vs-AABB collision and swept-segment sampling shared by the
//! server map and SpaceActor movement validation.

pub const COLLIDER: f64 = super::generated_layout_rules::COLLIDER_RADIUS; // avatar 20px-diameter collider radius
/// Swept moves sample at most 5px (< collider radius/2) apart so no wall slab
/// or corner can be tunneled between checked endpoints.
pub const SWEEP_STEP: f64 = 5.0;
/// Defensive upper bound for the pure helper (4,096 samples = 20,480 units at
/// the normal 5px step, far beyond the 3,200×1,800 map diagonal). Longer or
/// non-finite sweeps conservatively report `true` (blocked) instead of
/// spending unbounded CPU on attacker-controlled endpoints.
pub const MAX_SWEEP_SAMPLES: usize = 4_096;

#[inline]
pub fn circle_overlaps_rect(x: f64, y: f64, r: f64, rx: f64, ry: f64, rw: f64, rh: f64) -> bool {
    let cx = rx.max(x.min(rx + rw));
    let cy = ry.max(y.min(ry + rh));
    let dx = x - cx;
    let dy = y - cy;
    dx * dx + dy * dy < r * r
}

/// True if any interior sample along the segment (excluding both endpoints)
/// hits a blocked point. Endpoints are validated separately by the caller.
pub fn swept_blocked<F>(x0: f64, y0: f64, x1: f64, y1: f64, step: f64, mut blocked: F) -> bool
where
    F: FnMut(f64, f64) -> bool,
{
    if !x0.is_finite() || !y0.is_finite() || !x1.is_finite() || !y1.is_finite() {
        return true;
    }
    let dist = (x1 - x0).hypot(y1 - y0);
    if dist <= 0.0 {
        return false;
    }
    let raw_steps = (dist / step.max(0.01)).ceil().max(1.0);
    if !raw_steps.is_finite() || raw_steps > MAX_SWEEP_SAMPLES as f64 {
        return true;
    }
    let steps = raw_steps as usize;
    for i in 1..steps {
        let t = i as f64 / steps as f64;
        if blocked(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t) {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn circle_overlap_boundary_is_strict_radius() {
        assert!(circle_overlaps_rect(1.0, 5.0, 10.0, 10.0, 0.0, 20.0, 20.0));
        assert!(!circle_overlaps_rect(0.0, 5.0, 10.0, 10.0, 0.0, 20.0, 20.0));
    }

    #[test]
    fn swept_sampling_catches_thin_wall_inside_segment() {
        let hit = swept_blocked(0.0, 0.0, 20.0, 0.0, 5.0, |x, _| (9.0..=11.0).contains(&x));
        assert!(hit);
        assert!(!swept_blocked(0.0, 0.0, 8.0, 0.0, 5.0, |x, _| (9.0..=11.0).contains(&x)));
    }

    #[test]
    fn extreme_or_non_finite_sweeps_terminate_as_blocked() {
        assert!(swept_blocked(0.0, 0.0, f64::MAX, 0.0, 5.0, |_, _| false));
        assert!(swept_blocked(0.0, 0.0, f64::INFINITY, 0.0, 5.0, |_, _| {
            false
        }));
        assert!(swept_blocked(0.0, 0.0, f64::NAN, 1.0, 5.0, |_, _| false));
        assert!(swept_blocked(
            0.0,
            0.0,
            MAX_SWEEP_SAMPLES as f64 * SWEEP_STEP + SWEEP_STEP,
            0.0,
            SWEEP_STEP,
            |_, _| false
        ));
    }
}
