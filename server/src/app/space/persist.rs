//! Coalesced Space persistence side effects: claim/ban table snapshots,
//! moderation audit rows and account look changes are written off the actor
//! lock. Each writer has one in-flight gate with bounded exponential backoff
//! after repeated failures, so a slow or failing database cannot accumulate
//! queued tasks or hammer retries at the 20 Hz tick rate.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::*;

#[derive(Debug)]
pub(super) struct WriteGate {
    in_flight: AtomicBool,
    /// Consecutive failures; the first failure retries on the next tick to
    /// preserve the single-injected-failure recovery path, then backs off.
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
    pub(super) fn try_begin(&self) -> bool {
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

impl SpaceHandle {
    pub(super) fn persist_if_dirty(&self, g: &mut SpaceInner, persist_styles: bool) {
        let claims = if g.dirty_claims && self.claims_write.try_begin() {
            g.dirty_claims = false;
            Some(snapshot_claims(g))
        } else {
            None
        };
        let bans = if g.dirty_bans && self.bans_write.try_begin() {
            g.dirty_bans = false;
            Some(snapshot_bans(g))
        } else {
            None
        };
        let audits = if !g.pending_audit.is_empty() && self.audit_write.try_begin() {
            std::mem::take(&mut g.pending_audit)
        } else {
            Vec::new()
        };
        let styles =
            if persist_styles && !g.pending_styles.is_empty() && self.style_write.try_begin() {
                std::mem::take(&mut g.pending_styles)
            } else {
                HashMap::new()
            };
        let pod_decor_ops = if !g.pending_pod_decor.is_empty() && self.pod_decor_write.try_begin() {
            std::mem::take(&mut g.pending_pod_decor)
        } else {
            Vec::new()
        };
        if let Some(rows) = claims {
            let seq = self.claim_gate.allocate();
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let seq_gate = self.claim_gate.clone();
            let inner = self.inner.clone();
            let write_gate = self.claims_write.clone();
            let guard = write_gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _g = lock.0.lock().await;
                if !seq_gate.accepts(seq) {
                    write_gate.record_success();
                    return; // a newer snapshot already landed
                }
                match db.replace_claims(rows) {
                    Ok(()) => {
                        seq_gate.mark_written(seq);
                        write_gate.record_success();
                    }
                    Err(e) => {
                        tracing::error!(err = %e, "claims write failed; dirty retained for retry");
                        write_gate.record_failure();
                        if let Ok(mut g) = inner.lock() {
                            g.dirty_claims = true;
                        }
                    }
                }
            });
            push_handle(&self.pending_writes, handle);
        }
        if let Some(bans) = bans {
            let seq = self.ban_gate.allocate();
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let seq_gate = self.ban_gate.clone();
            let inner = self.inner.clone();
            let write_gate = self.bans_write.clone();
            let guard = write_gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _g = lock.0.lock().await;
                if !seq_gate.accepts(seq) {
                    write_gate.record_success();
                    return; // a newer snapshot already landed
                }
                match db.replace_bans(bans) {
                    Ok(()) => {
                        seq_gate.mark_written(seq);
                        write_gate.record_success();
                    }
                    Err(e) => {
                        tracing::error!(err = %e, "bans write failed; dirty retained for retry");
                        write_gate.record_failure();
                        if let Ok(mut g) = inner.lock() {
                            g.dirty_bans = true;
                        }
                    }
                }
            });
            push_handle(&self.pending_writes, handle);
        }
        if !audits.is_empty() {
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let write_gate = self.audit_write.clone();
            let guard = write_gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _g = lock.0.lock().await;
                let mut failed = false;
                for (actor, action, target, detail) in audits {
                    if let Err(e) = db.audit(&actor, &action, &target, &detail) {
                        failed = true;
                        tracing::error!(err = %e, "audit write failed");
                    }
                }
                if failed {
                    write_gate.record_failure();
                } else {
                    write_gate.record_success();
                }
            });
            push_handle(&self.pending_writes, handle);
        }
        if !styles.is_empty() {
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let write_gate = self.style_write.clone();
            let guard = write_gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _g = lock.0.lock().await;
                let mut failed = false;
                for (username, style) in styles {
                    if let Err(e) = db.update_account_style(&username, &style) {
                        failed = true;
                        tracing::error!(err = %e, "look write failed");
                    }
                }
                if failed {
                    write_gate.record_failure();
                } else {
                    write_gate.record_success();
                }
            });
            push_handle(&self.pending_writes, handle);
        }
        if !pod_decor_ops.is_empty() {
            let lock = self.write_lock.clone();
            let db = self.db.clone();
            let inner = self.inner.clone();
            let write_gate = self.pod_decor_write.clone();
            let guard = write_gate.guard();
            let handle = tokio::spawn(async move {
                let _guard = guard;
                let _g = lock.0.lock().await;
                let mut retry = Vec::new();
                for op in pod_decor_ops {
                    let res = match &op {
                        pod_decor::PendingPodDecorWrite::Upsert(row) => db.upsert_pod_decor(row),
                        pod_decor::PendingPodDecorWrite::Delete(region) => {
                            db.delete_pod_decor(region)
                        }
                    };
                    if let Err(e) = res {
                        tracing::error!(err = %e, "pod_decor write failed; retained for retry");
                        retry.push(op);
                    }
                }
                if !retry.is_empty() {
                    write_gate.record_failure();
                    if let Ok(mut g) = inner.lock() {
                        retry.extend(std::mem::take(&mut g.pending_pod_decor));
                        g.pending_pod_decor = retry;
                    }
                } else {
                    write_gate.record_success();
                }
            });
            push_handle(&self.pending_writes, handle);
        }
    }
}

fn push_handle(
    pending: &Arc<Mutex<Vec<tokio::task::JoinHandle<()>>>>,
    handle: tokio::task::JoinHandle<()>,
) {
    let mut q = pending.lock().unwrap();
    q.retain(|h| !h.is_finished());
    q.push(handle);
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
        gate.record_failure(); // first failure retries on the next tick
        drop(guard);
        assert!(gate.try_begin());
        let guard = gate.guard();
        gate.record_failure(); // second failure arms bounded backoff
        drop(guard);
        assert!(!gate.try_begin(), "retry is deferred during backoff");

        *gate.retry_after.lock().unwrap() = Instant::now() - Duration::from_millis(1);
        assert!(gate.try_begin());
        let guard = gate.guard();
        gate.record_success();
        drop(guard);
        assert!(gate.try_begin(), "success clears the failure streak");
    }
}
