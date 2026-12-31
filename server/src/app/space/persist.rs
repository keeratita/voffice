//! Coalesced Space persistence coordinator: claim/ban table snapshots,
//! moderation audit rows, account look styles, and Home pod decoration writes
//! execute off the actor lock under one serialized writer, per-table in-flight
//! backoff gates, monotonic snapshot sequence gates, and a unified synchronous
//! flush path covering every table.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::*;

#[derive(Debug)]
struct WriteGate {
    in_flight: AtomicBool,
    /// Consecutive failures; the first failure retries on the next tick to
    /// preserve single-injected-failure recovery, then backs off exponentially.
    failures: AtomicU32,
    retry_after: Mutex<Instant>,
}

impl Default for WriteGate {
    fn default() -> Self {
        Self {
            in_flight: AtomicBool::new(false),
            failures: AtomicU32::new(0),
            retry_after: Mutex::new(Instant::now()),
        }
    }
}

impl WriteGate {
    fn try_begin(&self) -> bool {
        if self.in_flight.load(Ordering::Acquire) {
            return false;
        }
        if Instant::now() < *self.retry_after.lock().unwrap() {
            return false;
        }
        self.in_flight
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn record_success(&self) {
        self.failures.store(0, Ordering::Release);
    }

    fn record_failure(&self) {
        let failures = self
            .failures
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        if failures >= 2 {
            let exponent = failures.saturating_sub(2).min(4);
            let delay = Duration::from_millis(250_u64.saturating_mul(1_u64 << exponent))
                .min(Duration::from_secs(4));
            let mut retry_after = self.retry_after.lock().unwrap();
            *retry_after = Instant::now() + delay;
        }
    }

    fn guard(self: &Arc<Self>) -> InFlightGuard {
        InFlightGuard(self.clone())
    }
}

struct InFlightGuard(Arc<WriteGate>);

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.in_flight.store(false, Ordering::Release);
    }
}

/// Monotonic publication gate for snapshot-replace tables (claims/bans).
/// Allocating a sequence under the actor lock before spawning and rejecting
/// stale sequences prevents an out-of-order task from overwriting newer disk state.
#[derive(Clone, Default)]
struct SequenceGate {
    next: Arc<AtomicU64>,
    written: Arc<AtomicU64>,
}

impl SequenceGate {
    fn allocate(&self) -> u64 {
        self.next.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn accepts(&self, seq: u64) -> bool {
        seq > self.written.load(Ordering::SeqCst)
    }

    fn mark_written(&self, seq: u64) {
        self.written.fetch_max(seq, Ordering::SeqCst);
    }

    fn written(&self) -> u64 {
        self.written.load(Ordering::SeqCst)
    }
}

/// Captures incremental claim/ban mutations so multi-node deployments never
/// clobber concurrent writes with full-table `DELETE` + re-`INSERT`.
struct DeltaBatch {
    claims_upsert: Vec<ClaimRow>,
    claims_delete: Vec<(String, String)>,
    bans_upsert: Vec<BanRow>,
    bans_delete: Vec<(String, String)>,
}

impl DeltaBatch {
    fn is_empty(&self) -> bool {
        self.claims_upsert.is_empty()
            && self.claims_delete.is_empty()
            && self.bans_upsert.is_empty()
            && self.bans_delete.is_empty()
    }
}

fn take_claim_deltas(
    g: &mut SpaceInner,
    last_written: &mut std::collections::HashMap<String, ClaimRow>,
) -> (Vec<ClaimRow>, Vec<(String, String)>) {
    let mut upserts = Vec::new();
    let mut deletes = Vec::new();
    for (region, row) in &g.claims {
        let changed = match last_written.get(region) {
            Some(prev) => {
                prev.username != row.username
                    || prev.name != row.name
                    || prev.hue != row.hue
                    || prev.locked != row.locked
                    || prev.claimed_at != row.claimed_at
                    || prev.space_id != row.space_id
            }
            None => true,
        };
        if changed {
            upserts.push(row.clone());
        }
    }
    for (region, prev) in last_written.iter() {
        if !g.claims.contains_key(region) {
            deletes.push((prev.space_id.clone(), region.clone()));
        }
    }
    *last_written = g.claims.clone();
    g.dirty_claims = false;
    (upserts, deletes)
}

fn take_ban_deltas(
    g: &mut SpaceInner,
    last_written: &mut std::collections::HashMap<String, BanRow>,
) -> (Vec<BanRow>, Vec<(String, String)>) {
    let mut upserts = Vec::new();
    let mut deletes = Vec::new();
    for (username, row) in &g.bans {
        let changed = match last_written.get(username) {
            Some(prev) => {
                prev.name != row.name
                    || prev.hue != row.hue
                    || prev.banned_at != row.banned_at
                    || prev.space_id != row.space_id
            }
            None => true,
        };
        if changed {
            upserts.push(row.clone());
        }
    }
    for (username, prev) in last_written.iter() {
        if !g.bans.contains_key(username) {
            deletes.push((prev.space_id.clone(), username.clone()));
        }
    }
    *last_written = g.bans.clone();
    g.dirty_bans = false;
    (upserts, deletes)
}

/// Owns all asynchronous and graceful-shutdown persistence coordination for `SpaceHandle`.
pub(super) struct SpacePersistence {
    db: Db,
    write_lock: Arc<tokio::sync::Mutex<()>>,
    pending_writes: Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    claim_gate: SequenceGate,
    ban_gate: SequenceGate,
    claims_write: Arc<WriteGate>,
    bans_write: Arc<WriteGate>,
    audit_write: Arc<WriteGate>,
    style_write: Arc<WriteGate>,
    pod_decor_write: Arc<WriteGate>,
    history_purge_write: Arc<WriteGate>,
    last_claims: Arc<Mutex<std::collections::HashMap<String, ClaimRow>>>,
    last_bans: Arc<Mutex<std::collections::HashMap<String, BanRow>>>,
}

impl SpacePersistence {
    #[allow(dead_code)]
    pub(super) fn new(db: Db) -> Self {
        Self::with_baseline(
            db,
            std::collections::HashMap::new(),
            std::collections::HashMap::new(),
        )
    }

    pub(super) fn with_baseline(
        db: Db,
        initial_claims: std::collections::HashMap<String, ClaimRow>,
        initial_bans: std::collections::HashMap<String, BanRow>,
    ) -> Self {
        Self {
            db,
            write_lock: Arc::new(tokio::sync::Mutex::new(())),
            pending_writes: Arc::new(Mutex::new(Vec::new())),
            claim_gate: SequenceGate::default(),
            ban_gate: SequenceGate::default(),
            claims_write: Arc::new(WriteGate::default()),
            bans_write: Arc::new(WriteGate::default()),
            audit_write: Arc::new(WriteGate::default()),
            style_write: Arc::new(WriteGate::default()),
            pod_decor_write: Arc::new(WriteGate::default()),
            history_purge_write: Arc::new(WriteGate::default()),
            last_claims: Arc::new(Mutex::new(initial_claims)),
            last_bans: Arc::new(Mutex::new(initial_bans)),
        }
    }

    pub(super) fn db(&self) -> &Db {
        &self.db
    }

    pub(super) fn persistence_seq(&self) -> (u64, u64) {
        (self.claim_gate.written(), self.ban_gate.written())
    }

    /// Capture dirty Space state under the held actor lock and spawn bounded
    /// off-lock writers for any table whose gate permits work.
    pub(super) fn schedule(
        &self,
        inner: &Arc<Mutex<SpaceInner>>,
        g: &mut SpaceInner,
        persist_styles: bool,
    ) {
        if g.dirty_claims && self.claims_write.try_begin() {
            let prev = self.last_claims.clone();
            let mut last = prev.lock().unwrap().clone();
            let (upserts, deletes) = take_claim_deltas(g, &mut last);
            if !upserts.is_empty() || !deletes.is_empty() {
                let seq = self.claim_gate.allocate();
                let db_prev = self.last_claims.clone();
                let next_baseline = last.clone();
                self.spawn_snapshot(
                    inner,
                    &self.claim_gate,
                    &self.claims_write,
                    seq,
                    "claims",
                    move |db| {
                        for (space_id, region_id) in deletes {
                            db.delete_claim(&space_id, &region_id)?;
                        }
                        for row in upserts {
                            db.upsert_claim(row)?;
                        }
                        *db_prev.lock().unwrap() = next_baseline;
                        Ok(())
                    },
                    |g| g.dirty_claims = true,
                );
            } else {
                // Nothing changed relative to the committed baseline; release the gate.
                drop(self.claims_write.guard());
            }
        }

        if g.dirty_bans && self.bans_write.try_begin() {
            let prev = self.last_bans.clone();
            let mut last = prev.lock().unwrap().clone();
            let (upserts, deletes) = take_ban_deltas(g, &mut last);
            if !upserts.is_empty() || !deletes.is_empty() {
                let seq = self.ban_gate.allocate();
                let db_prev = self.last_bans.clone();
                let next_baseline = last.clone();
                self.spawn_snapshot(
                    inner,
                    &self.ban_gate,
                    &self.bans_write,
                    seq,
                    "bans",
                    move |db| {
                        for (space_id, username) in deletes {
                            db.delete_ban(&space_id, &username)?;
                        }
                        for row in upserts {
                            db.upsert_ban(row)?;
                        }
                        *db_prev.lock().unwrap() = next_baseline;
                        Ok(())
                    },
                    |g| g.dirty_bans = true,
                );
            } else {
                drop(self.bans_write.guard());
            }
        }

        if !g.pending_audit.is_empty() && self.audit_write.try_begin() {
            let audits = std::mem::take(&mut g.pending_audit);
            self.spawn_batch(&self.audit_write, move |db| {
                let mut failed = false;
                for (actor, action, target, detail) in audits {
                    if let Err(e) = db.audit(&actor, &action, &target, &detail) {
                        failed = true;
                        tracing::error!(err = %e, "audit write failed");
                    }
                }
                !failed
            });
        }

        if persist_styles && !g.pending_styles.is_empty() && self.style_write.try_begin() {
            let styles = std::mem::take(&mut g.pending_styles);
            self.spawn_batch(&self.style_write, move |db| {
                let mut failed = false;
                for (username, style) in styles {
                    if let Err(e) = db.update_account_style(&username, &style) {
                        failed = true;
                        tracing::error!(err = %e, "look write failed");
                    }
                }
                !failed
            });
        }

        if !g.pending_history_purges.is_empty() && self.history_purge_write.try_begin() {
            let rooms = std::mem::take(&mut g.pending_history_purges);
            self.spawn_batch(&self.history_purge_write, move |db| {
                let mut ok = true;
                for room in rooms {
                    if let Err(e) = db.purge_chat_history_room(&room) {
                        ok = false;
                        tracing::warn!(err = %e, %room, "locked pod history purge failed");
                    }
                }
                ok
            });
        }

        if !g.pending_pod_decor.is_empty() && self.pod_decor_write.try_begin() {
            let ops = std::mem::take(&mut g.pending_pod_decor);
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let inner = inner.clone();
            let gate = self.pod_decor_write.clone();
            let guard = gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _w = lock.lock().await;
                let retry = apply_pod_decor_writes(&db, ops);
                if !retry.is_empty() {
                    gate.record_failure();
                    if let Ok(mut g) = inner.lock() {
                        let mut merged = retry;
                        merged.extend(std::mem::take(&mut g.pending_pod_decor));
                        g.pending_pod_decor = merged;
                    }
                } else {
                    gate.record_success();
                }
            });
            self.track(handle);
        }
    }

    /// Await all in-flight background writes, then synchronously flush every
    /// persisted Space table (claims, bans, audit, styles, and Home pod decor).
    pub(super) async fn flush(&self, inner: &Arc<Mutex<SpaceInner>>) {
        let pending: Vec<tokio::task::JoinHandle<()>> = {
            let mut q = self.pending_writes.lock().unwrap();
            q.drain(..).collect()
        };
        for handle in pending {
            let _ = handle.await;
        }
        // Snapshot and allocate publication sequences under the same actor
        // lock so a concurrent mutation cannot allocate a newer sequence for
        // an older snapshot (or vice versa).
        let (
            delta,
            claim_next,
            ban_next,
            audits,
            styles,
            history_purges,
            pod_decor_ops,
            claim_seq,
            ban_seq,
        ) = {
            let mut g = inner.lock().unwrap();
            let mut c_last = self.last_claims.lock().unwrap().clone();
            let mut b_last = self.last_bans.lock().unwrap().clone();
            let (claims_upsert, claims_delete) = take_claim_deltas(&mut g, &mut c_last);
            let (bans_upsert, bans_delete) = take_ban_deltas(&mut g, &mut b_last);
            (
                DeltaBatch {
                    claims_upsert,
                    claims_delete,
                    bans_upsert,
                    bans_delete,
                },
                c_last,
                b_last,
                std::mem::take(&mut g.pending_audit),
                std::mem::take(&mut g.pending_styles),
                std::mem::take(&mut g.pending_history_purges),
                std::mem::take(&mut g.pending_pod_decor),
                self.claim_gate.allocate(),
                self.ban_gate.allocate(),
            )
        };
        let _w = self.write_lock.lock().await;
        if self.claim_gate.accepts(claim_seq) {
            let mut ok = true;
            for (space_id, region_id) in &delta.claims_delete {
                if let Err(e) = self.db.delete_claim(space_id, region_id) {
                    tracing::error!(err = %e, "flush claims delete failed");
                    ok = false;
                }
            }
            for row in &delta.claims_upsert {
                if let Err(e) = self.db.upsert_claim(row.clone()) {
                    tracing::error!(err = %e, "flush claims upsert failed");
                    ok = false;
                }
            }
            if ok {
                *self.last_claims.lock().unwrap() = claim_next;
                self.claim_gate.mark_written(claim_seq);
            } else {
                inner.lock().unwrap().dirty_claims = true;
            }
        }
        if self.ban_gate.accepts(ban_seq) {
            let mut ok = true;
            for (space_id, username) in &delta.bans_delete {
                if let Err(e) = self.db.delete_ban(space_id, username) {
                    tracing::error!(err = %e, "flush bans delete failed");
                    ok = false;
                }
            }
            for row in &delta.bans_upsert {
                if let Err(e) = self.db.upsert_ban(row.clone()) {
                    tracing::error!(err = %e, "flush bans upsert failed");
                    ok = false;
                }
            }
            if ok {
                *self.last_bans.lock().unwrap() = ban_next;
                self.ban_gate.mark_written(ban_seq);
            } else {
                inner.lock().unwrap().dirty_bans = true;
            }
        }
        let _ = delta.is_empty();
        for (actor, action, target, detail) in audits {
            if let Err(e) = self.db.audit(&actor, &action, &target, &detail) {
                tracing::error!(err = %e, "flush audit write failed");
            }
        }
        for (username, style) in styles {
            if let Err(e) = self.db.update_account_style(&username, &style) {
                tracing::error!(err = %e, "flush look write failed");
            }
        }
        for room in history_purges {
            if let Err(e) = self.db.purge_chat_history_room(&room) {
                tracing::warn!(err = %e, %room, "flush locked pod history purge failed");
            }
        }
        if !pod_decor_ops.is_empty() {
            let retry = apply_pod_decor_writes(&self.db, pod_decor_ops);
            if !retry.is_empty() {
                if let Ok(mut g) = inner.lock() {
                    let mut merged = retry;
                    merged.extend(std::mem::take(&mut g.pending_pod_decor));
                    g.pending_pod_decor = merged;
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn_snapshot<W, M>(
        &self,
        inner: &Arc<Mutex<SpaceInner>>,
        seq_gate: &SequenceGate,
        write_gate: &Arc<WriteGate>,
        seq: u64,
        label: &'static str,
        write_fn: W,
        mark_dirty: M,
    ) where
        W: FnOnce(&Db) -> Result<(), crate::persistence::StoreError> + Send + 'static,
        M: FnOnce(&mut SpaceInner) + Send + 'static,
    {
        let lock = self.write_lock.clone();
        let db = self.db.clone();
        let seq_gate = seq_gate.clone();
        let inner = inner.clone();
        let gate = write_gate.clone();
        let guard = gate.guard();
        let handle = tokio::spawn(async move {
            let _guard = guard;
            let _w = lock.lock().await;
            if !seq_gate.accepts(seq) {
                gate.record_success();
                return;
            }
            match write_fn(&db) {
                Ok(()) => {
                    seq_gate.mark_written(seq);
                    gate.record_success();
                }
                Err(e) => {
                    tracing::error!(err = %e, table = label, "snapshot write failed; dirty retained for retry");
                    gate.record_failure();
                    if let Ok(mut g) = inner.lock() {
                        mark_dirty(&mut g);
                    }
                }
            }
        });
        self.track(handle);
    }

    fn spawn_batch<F>(&self, write_gate: &Arc<WriteGate>, work: F)
    where
        F: FnOnce(&Db) -> bool + Send + 'static,
    {
        let lock = self.write_lock.clone();
        let db = self.db.clone();
        let gate = write_gate.clone();
        let guard = gate.guard();
        let handle = tokio::spawn(async move {
            let _guard = guard;
            let _w = lock.lock().await;
            if work(&db) {
                gate.record_success();
            } else {
                gate.record_failure();
            }
        });
        self.track(handle);
    }

    fn track(&self, handle: tokio::task::JoinHandle<()>) {
        let mut q = self.pending_writes.lock().unwrap();
        q.retain(|h| !h.is_finished());
        q.push(handle);
    }
}

fn apply_pod_decor_writes(
    db: &Db,
    ops: Vec<pod_decor::PendingPodDecorWrite>,
) -> Vec<pod_decor::PendingPodDecorWrite> {
    let mut retry = Vec::new();
    for op in ops {
        let res = match &op {
            pod_decor::PendingPodDecorWrite::Upsert(row) => db.upsert_pod_decor(row),
            pod_decor::PendingPodDecorWrite::Delete(region) => db.delete_pod_decor(region),
        };
        if let Err(e) = res {
            tracing::error!(err = %e, "pod_decor write failed; retained for retry");
            retry.push(op);
        }
    }
    retry
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_gate_limits_concurrency_and_backs_off_after_repeated_failures() {
        let gate = Arc::new(WriteGate::default());
        assert!(gate.try_begin());
        assert!(!gate.try_begin(), "one in-flight writer per table");
        drop(gate.guard());
        assert!(gate.try_begin());

        let guard = gate.guard();
        gate.record_failure();
        drop(guard);
        assert!(gate.try_begin());
        let guard = gate.guard();
        gate.record_failure();
        drop(guard);
        assert!(!gate.try_begin(), "retry is deferred during backoff");

        *gate.retry_after.lock().unwrap() = Instant::now() - Duration::from_millis(1);
        assert!(gate.try_begin());
        let guard = gate.guard();
        gate.record_success();
        drop(guard);
        assert!(gate.try_begin(), "success clears the failure streak");
    }

    #[test]
    fn sequence_gate_newer_snapshot_always_wins() {
        let gate = SequenceGate::default();
        let s1 = gate.allocate();
        let s2 = gate.allocate();
        assert!(s1 < s2);
        assert!(gate.accepts(s1));
        gate.mark_written(s1);
        assert!(gate.accepts(s2));
        gate.mark_written(s2);
        assert!(
            !gate.accepts(s1),
            "stale snapshot refused after newer landed"
        );
        let gate = SequenceGate::default();
        let s1 = gate.allocate();
        let s2 = gate.allocate();
        assert!(gate.accepts(s2));
        gate.mark_written(s2);
        assert!(!gate.accepts(s1));
        assert_eq!(gate.written(), s2);
    }
}
