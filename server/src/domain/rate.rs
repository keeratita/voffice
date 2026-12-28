//! Pure sliding-window rate policy shared by Chat/Poke/Relay/Claim moves and
//! auth throttles (no IO/clock; callers inject `now` in milliseconds).

use std::collections::VecDeque;

pub fn prune_window(bucket: &mut VecDeque<u64>, now: u64, window_ms: u64) {
    while let Some(&t) = bucket.front() {
        if now.saturating_sub(t) < window_ms {
            break;
        }
        bucket.pop_front();
    }
}

/// Allow one event if fewer than `cap` occurred within `window_ms`; records it.
pub fn allow_event(bucket: &mut VecDeque<u64>, now: u64, window_ms: u64, cap: usize) -> bool {
    prune_window(bucket, now, window_ms);
    if bucket.len() < cap {
        bucket.push_back(now);
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sliding_window_prunes_and_caps() {
        let mut b = VecDeque::new();
        assert!(allow_event(&mut b, 0, 1000, 3));
        assert!(allow_event(&mut b, 500, 1000, 3));
        assert!(allow_event(&mut b, 900, 1000, 3));
        assert!(!allow_event(&mut b, 999, 1000, 3));
        assert!(allow_event(&mut b, 1000, 1000, 3)); // 0 ages out
        assert_eq!(b.len(), 3);
    }
}
