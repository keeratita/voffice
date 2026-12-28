//! Minimal counters: the smallest set the plan names — concurrent
//! sessions, WS connect/close/error totals, rate-limit trips, rejected
//! moves, presence pushes/s — plus the moderation audit channel. All
//! counters are integer atomics; the /metrics handler renders plain text.
//! No client data is ever stored here (names, text, links: denylist).
//! Typed methods (not stringly-typed): a typo is a compile error.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

#[derive(Default)]
pub struct Metrics {
    pub joins_total: AtomicU64,
    pub join_refused: AtomicU64,
    /// Join refusals caused by a backend/read error rather than credential or
    /// capacity reasons, so infrastructure incidents are alertable separately.
    pub join_backend_errors: AtomicU64,
    /// Currently reserved WebSocket upgrades/connections (bounded by
    /// MAX_WS_CONNECTIONS in ws.rs; internal gauge not exposed in /metrics).
    pub ws_live: AtomicU64,
    pub ws_opens: AtomicU64,
    pub ws_closes: AtomicU64,
    pub ws_errors: AtomicU64,
    pub rate_limited: AtomicU64,
    pub frames_errored: AtomicU64,
    pub moves_rejected: AtomicU64,
    pub presence_pushes: AtomicU64,
    pub presence_gone: AtomicU64,
    pub audit_mods: AtomicU64,
    pub claims_changed: AtomicU64,
    pub relay_frames: AtomicU64,
    /// Tick duration histogram buckets (microseconds): ≤500,≤1000,≤2000,
    /// ≤5000,≤10000,>10000; cumulative counters + sum/count.
    pub tick_buckets: [AtomicU64; 6],
    pub tick_us_sum: AtomicU64,
    pub tick_us_count: AtomicU64,
    /// WS outbound bytes actually handed to sockets (steady egress gauge).
    pub ws_bytes_out: AtomicU64,
}

impl Metrics {
    pub fn bump(m: &Arc<Metrics>, which: &MetricsKey) {
        let c = match which {
            MetricsKey::Joins => &m.joins_total,
            MetricsKey::JoinRefused => &m.join_refused,
            MetricsKey::JoinBackendErrors => &m.join_backend_errors,
            MetricsKey::WsOpens => &m.ws_opens,
            MetricsKey::WsCloses => &m.ws_closes,
            MetricsKey::WsErrors => &m.ws_errors,
            MetricsKey::RateLimited => &m.rate_limited,
            MetricsKey::FramesErrored => &m.frames_errored,
            MetricsKey::MovesRejected => &m.moves_rejected,
            MetricsKey::PresencePushes => &m.presence_pushes,
            MetricsKey::PresenceGone => &m.presence_gone,
            MetricsKey::AuditMods => &m.audit_mods,
            MetricsKey::ClaimsChanged => &m.claims_changed,
            MetricsKey::RelayFrames => &m.relay_frames,
        };
        c.fetch_add(1, Ordering::Relaxed);
    }

    /// Snapshot as the /metrics body. Cursor: an integer counter ticks each
    /// presence push + every second of wall time — the render amplitude.
    pub fn record_tick(&self, micros: u64) {
        let idx = if micros <= 500 {
            0
        } else if micros <= 1_000 {
            1
        } else if micros <= 2_000 {
            2
        } else if micros <= 5_000 {
            3
        } else if micros <= 10_000 {
            4
        } else {
            5
        };
        for bucket in &self.tick_buckets[idx..] {
            bucket.fetch_add(1, Ordering::Relaxed);
        }
        self.tick_us_sum.fetch_add(micros, Ordering::Relaxed);
        self.tick_us_count.fetch_add(1, Ordering::Relaxed);
    }

    pub fn snapshot(&self, cursor: u64) -> String {
        format!(
            "joins_total {}\njoin_refused {}\njoin_backend_errors {}\nws_opens {}\nws_closes {}\nws_errors {}\nrate_limited {}\nframes_errored {}\nmoves_rejected {}\npresence_pushes {}\npresence_gone {}\naudit_mods {}\nclaims_changed {}\nrelay_frames {}\ntick_us_le_500 {}\ntick_us_le_1000 {}\ntick_us_le_2000 {}\ntick_us_le_5000 {}\ntick_us_le_10000 {}\ntick_us_le_inf {}\ntick_us_sum {}\ntick_us_count {}\nws_bytes_out {}\ncursor {}\n",
            self.joins_total.load(Ordering::Relaxed),
            self.join_refused.load(Ordering::Relaxed),
            self.join_backend_errors.load(Ordering::Relaxed),
            self.ws_opens.load(Ordering::Relaxed),
            self.ws_closes.load(Ordering::Relaxed),
            self.ws_errors.load(Ordering::Relaxed),
            self.rate_limited.load(Ordering::Relaxed),
            self.frames_errored.load(Ordering::Relaxed),
            self.moves_rejected.load(Ordering::Relaxed),
            self.presence_pushes.load(Ordering::Relaxed),
            self.presence_gone.load(Ordering::Relaxed),
            self.audit_mods.load(Ordering::Relaxed),
            self.claims_changed.load(Ordering::Relaxed),
            self.relay_frames.load(Ordering::Relaxed),
            self.tick_buckets[0].load(Ordering::Relaxed),
            self.tick_buckets[1].load(Ordering::Relaxed),
            self.tick_buckets[2].load(Ordering::Relaxed),
            self.tick_buckets[3].load(Ordering::Relaxed),
            self.tick_buckets[4].load(Ordering::Relaxed),
            self.tick_buckets[5].load(Ordering::Relaxed),
            self.tick_us_sum.load(Ordering::Relaxed),
            self.tick_us_count.load(Ordering::Relaxed),
            self.ws_bytes_out.load(Ordering::Relaxed),
            cursor,
        )
    }
}

#[derive(Clone, Copy)]
pub enum MetricsKey {
    Joins,
    JoinRefused,
    JoinBackendErrors,
    WsOpens,
    WsCloses,
    WsErrors,
    RateLimited,
    FramesErrored,
    MovesRejected,
    PresencePushes,
    PresenceGone,
    AuditMods,
    ClaimsChanged,
    RelayFrames,
}
