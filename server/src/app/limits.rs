//! Authentication hardening helpers:
//! bounded blocking Argon2 worker pool (`AuthWorkers`);
//! sliding-window login throttle bounded in memory (`LoginLimiter`).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use tokio::sync::Semaphore;

use crate::redis::RedisClient;

pub const LOGIN_WINDOW_MS: u64 = 10_000;
pub const LOGIN_MAX_ATTEMPTS: usize = 10;
pub const RESEND_WINDOW_MS: u64 = 60_000;
pub const RESEND_MAX_ATTEMPTS: usize = 3;
/// Aggregate throttle per source IP across accounts (Caddy supplies the
/// first X-Forwarded-For hop; direct loopback uses one shared "direct" key).
pub const LOGIN_IP_MAX_ATTEMPTS: usize = 40;
pub const LOGIN_MAX_KEYS: usize = 4_096;
/// 1–2 permits on a 1-vCPU droplet: Argon2 runs off the Tokio worker threads
/// but stays bounded so a login storm cannot exhaust CPU/memory.
pub const AUTH_WORKER_PERMITS: usize = 2;

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone)]
struct RedisLimiter {
    client: RedisClient,
    /// Per-Limiter member prefix so two server instances never emit the same
    /// sorted-set member for the same millisecond.
    nonce: String,
    seq: Arc<AtomicU64>,
}

/// Bounded sliding-window login limiter keyed by normalized account username
/// (plus a shared bucket for invalid usernames). Time is injectable for tests.
/// With `VOFFICE_REDIS_URL`, windows are enforced atomically in Redis across
/// instances with the bounded in-process limiter as the failure fallback.
#[derive(Clone, Default)]
pub struct LoginLimiter {
    buckets: Arc<Mutex<HashMap<String, VecDeque<u64>>>>,
    redis: Option<RedisLimiter>,
}

impl LoginLimiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Shared Redis-backed limiter; the returned limiter keeps the
    /// local bounded fallback for transient Redis failures.
    pub fn with_redis(client: RedisClient) -> Self {
        Self {
            buckets: Arc::default(),
            redis: Some(RedisLimiter {
                client,
                nonce: crate::session::new_id(),
                seq: Arc::new(AtomicU64::new(0)),
            }),
        }
    }

    pub fn allow_at(&self, key: &str, now: u64) -> bool {
        self.allow_at_with_cap(key, now, LOGIN_MAX_ATTEMPTS)
    }

    pub fn allow_at_with_cap(&self, key: &str, now: u64, cap: usize) -> bool {
        self.allow_at_with_window_and_cap(key, now, LOGIN_WINDOW_MS, cap)
    }

    pub fn allow_at_with_window_and_cap(
        &self,
        key: &str,
        now: u64,
        window_ms: u64,
        cap: usize,
    ) -> bool {
        if let Some(redis) = &self.redis {
            let redis_key = redis.client.key(&format!("ratelimit:{key}"));
            let step = redis.seq.fetch_add(1, Ordering::Relaxed);
            let member = format!("{}:{now}:{step}", redis.nonce);
            match redis
                .client
                .sliding_window_allow(&redis_key, now, window_ms, cap, &member)
            {
                Ok(allowed) => return allowed,
                Err(err) => {
                    // The Redis client logs circuit transitions once; keep
                    // per-attempt fallback chatter at debug to avoid flooding
                    // logs during an outage.
                    tracing::debug!(
                        err = %err,
                        "redis login limiter unavailable; falling back to in-process limiter"
                    );
                }
            }
        }
        self.allow_memory_at_with_window_and_cap(key, now, window_ms, cap)
    }

    fn allow_memory_at_with_window_and_cap(
        &self,
        key: &str,
        now: u64,
        window_ms: u64,
        cap: usize,
    ) -> bool {
        let mut map = self.buckets.lock().unwrap();
        // Opportunistically expire stale keys before inserting a new one.
        if !map.contains_key(key) {
            if map.len() >= LOGIN_MAX_KEYS {
                map.retain(|_, bucket| {
                    prune_with_window(bucket, now, window_ms);
                    !bucket.is_empty()
                });
                if map.len() >= LOGIN_MAX_KEYS {
                    // Still full of active keys: reclaim the least-recently
                    // active bucket instead of failing closed for every new
                    // key (a flood of keys must not lock fresh clients out
                    // for a whole window; memory stays bounded).
                    let oldest = map
                        .iter()
                        .filter_map(|(k, b)| b.back().map(|t| (k.clone(), *t)))
                        .min_by_key(|(_, t)| *t)
                        .map(|(k, _)| k);
                    if let Some(oldest) = oldest {
                        map.remove(&oldest);
                    } else {
                        return false;
                    }
                }
            }
            map.insert(key.to_string(), VecDeque::new());
        }
        let bucket = map.get_mut(key).expect("bucket inserted");
        prune_with_window(bucket, now, window_ms);
        if bucket.len() >= cap {
            return false;
        }
        bucket.push_back(now);
        true
    }

    pub fn allow(&self, key: &str) -> bool {
        self.allow_at(key, now_ms())
    }

    pub fn allow_window(&self, key: &str, window_ms: u64, cap: usize) -> bool {
        self.allow_at_with_window_and_cap(key, now_ms(), window_ms, cap)
    }

    pub fn allow_ip_at(&self, ip: &str, now: u64) -> bool {
        self.allow_at_with_cap(&login_ip_key(ip), now, LOGIN_IP_MAX_ATTEMPTS)
    }

    pub fn allow_ip(&self, ip: &str) -> bool {
        self.allow_ip_at(ip, now_ms())
    }
}

/// Distinct key namespace so an IP string can never collide with a username.
pub fn login_ip_key(ip: &str) -> String {
    format!("ip:{ip}")
}

fn prune_with_window(bucket: &mut VecDeque<u64>, now: u64, window_ms: u64) {
    crate::domain::rate::prune_window(bucket, now, window_ms);
}

/// Bounded Argon2 executor: acquires one of the permits and runs the sync
/// hashing/verification closure on Tokio's blocking pool.
#[derive(Clone)]
pub struct AuthWorkers {
    permits: Arc<Semaphore>,
}

impl Default for AuthWorkers {
    fn default() -> Self {
        Self::new()
    }
}

impl AuthWorkers {
    pub fn new() -> Self {
        Self::with_permits(AUTH_WORKER_PERMITS)
    }

    pub fn with_permits(permits: usize) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(permits.clamp(1, 16))),
        }
    }

    pub async fn run<F, T>(&self, job: F) -> Option<T>
    where
        F: FnOnce() -> T + Send + 'static,
        T: Send + 'static,
    {
        // Bound the waiter queue too: callers that cannot get an Argon2 permit
        // within the deadline fail fast instead of parking unbounded tasks.
        let permit = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            self.permits.clone().acquire_owned(),
        )
        .await
        .ok()?
        .ok()?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            job()
        })
        .await
        .ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_limiter_enforces_window_and_reopens_after_it() {
        let limiter = LoginLimiter::new();
        for i in 0..LOGIN_MAX_ATTEMPTS as u64 {
            assert!(limiter.allow_at("maya", i));
        }
        let cap = LOGIN_MAX_ATTEMPTS as u64;
        assert!(!limiter.allow_at("maya", cap));
        // Never affects another account.
        assert!(limiter.allow_at("lee", cap));
        // Window slides: once all old attempts are expired, a fresh budget opens.
        let reopen = LOGIN_WINDOW_MS + cap;
        for _ in 0..cap {
            assert!(limiter.allow_at("maya", reopen));
        }
        assert!(!limiter.allow_at("maya", reopen)); // capped again
    }

    #[test]
    fn login_limiter_map_is_bounded_and_recycles_expired_keys() {
        let limiter = LoginLimiter::new();
        for i in 0..LOGIN_MAX_KEYS {
            assert!(limiter.allow_at(&format!("u{i}"), 100 + i as u64));
        }
        assert_eq!(limiter.buckets.lock().unwrap().len(), LOGIN_MAX_KEYS);
        // A new key at a full map evicts the oldest bucket instead of failing
        // closed for every new client; memory stays bounded.
        assert!(limiter.allow_at("overflow", 10_000));
        assert_eq!(limiter.buckets.lock().unwrap().len(), LOGIN_MAX_KEYS);
        assert!(!limiter.buckets.lock().unwrap().contains_key("u0"));
        // Expired buckets are still reclaimed wholesale.
        let later = 10_000 + LOGIN_WINDOW_MS + 1;
        assert!(limiter.allow_at("fresh", later));
        assert!(limiter.buckets.lock().unwrap().len() <= LOGIN_MAX_KEYS);
    }

    #[tokio::test]
    async fn auth_workers_run_jobs_and_return_results() {
        let workers = AuthWorkers::new();
        let out = workers.run(|| 41_u32 + 1).await;
        assert_eq!(out, Some(42));
    }
}
