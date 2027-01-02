//! Server-side sessions: in-memory, absolute expiry ≤ the 7-day cookie
//! lifetime, opaque session ids, rotation at sign-in, and revocation on
//! sign-out. Cookie flags live in auth. Sessions persist in the selected SQL
//! backend; an optional Redis client backs a shared 30-second cache with
//! immediate invalidation.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::config::SESSION_TTL;
use crate::db::{hash_token, Db};
use crate::persistence::StoreError;
use crate::redis::RedisClient;

#[derive(Debug, Clone)]
pub struct Session {
    pub id: String,
    /// the account username — the durable identity key,
    /// account model): bans, claims, and admin powers bind to it
    pub username: String,
    /// the display name — mutable (rename no longer evades a ban)
    pub name: String,
    pub hue: String,
    pub is_admin: bool,
    pub created: SystemTime,
    pub expires: SystemTime,
}

impl Session {
    pub fn alive(&self) -> bool {
        SystemTime::now() < self.expires
    }

    /// Guest sessions are issued by a Keeper's `/guest/<token>` pass. Their
    /// colon-bearing synthetic handle is impossible for normal accounts
    /// (`normalize_username` forbids ':'), so no session-row schema flag is
    /// needed on the in-memory type.
    pub fn is_guest(&self) -> bool {
        self.username.starts_with(GUEST_USERNAME_PREFIX)
    }

    /// Pass id embedded in a guest session handle (`guest:<pass_id>:<nonce>`).
    pub fn guest_pass_id(&self) -> Option<&str> {
        self.username
            .strip_prefix(GUEST_USERNAME_PREFIX)?
            .split_once(':')
            .map(|(id, _)| id)
    }
}

pub const GUEST_USERNAME_PREFIX: &str = "guest:";
pub fn guest_username(pass_id: &str, nonce: &str) -> String {
    format!(
        "{GUEST_USERNAME_PREFIX}{pass_id}:{}",
        &nonce[..nonce.len().min(16)]
    )
}

/// Hard cap on live sessions: both in-memory tests and SQL persistence prune
/// beyond this bound.
const MAX_SESSIONS: usize = 10_000;
/// Bounded TTL cache for DB-backed sessions: eliminates SQL
/// round-trips on every authenticated HTTP request and WS ping while
/// `revoke`/`revoke_all`/`rename` invalidate entries immediately.
const SESSION_CACHE_TTL: Duration = Duration::from_secs(30);
const SESSION_CACHE_TTL_MS: u64 = SESSION_CACHE_TTL.as_secs() * 1000;
/// Revocation generations are kept far longer than any cache-entry TTL and
/// the maximum DB-request deadline so delayed writes cannot outlive them.
const SESSION_EPOCH_TTL_MS: u64 = 24 * 60 * 60 * 1000;
const MAX_SESSION_CACHE: usize = 4_096;

#[derive(Clone)]
struct CachedSession {
    username: String,
    name: String,
    hue: String,
    is_admin: bool,
    created: SystemTime,
    expires: SystemTime,
    cached_at: Instant,
}

#[derive(Serialize, Deserialize)]
struct CachedSessionWire {
    username: String,
    name: String,
    hue: String,
    is_admin: bool,
    created_secs: i64,
    expires_secs: i64,
}

fn epoch_secs(time: SystemTime) -> i64 {
    time.duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn from_epoch_secs(secs: i64) -> SystemTime {
    if secs >= 0 {
        SystemTime::UNIX_EPOCH + Duration::from_secs(secs as u64)
    } else {
        SystemTime::UNIX_EPOCH
    }
}

impl CachedSessionWire {
    fn from_cached(entry: &CachedSession) -> Self {
        Self {
            username: entry.username.clone(),
            name: entry.name.clone(),
            hue: entry.hue.clone(),
            is_admin: entry.is_admin,
            created_secs: epoch_secs(entry.created),
            expires_secs: epoch_secs(entry.expires),
        }
    }

    fn into_cached(self) -> Option<CachedSession> {
        let max_ttl = 365 * 24 * 3600i64;
        if self.created_secs < 0
            || self.expires_secs <= self.created_secs
            || self.expires_secs.saturating_sub(self.created_secs) > max_ttl
            || self.username.is_empty()
            || self.username.len() > 64
            || self.name.len() > 64
            || self.hue.len() > 64
        {
            return None;
        }
        Some(CachedSession {
            username: self.username,
            name: self.name,
            hue: self.hue,
            is_admin: self.is_admin,
            created: from_epoch_secs(self.created_secs),
            expires: from_epoch_secs(self.expires_secs),
            cached_at: Instant::now(),
        })
    }
}

/// Stable public participant handle derived from the stored session hash.
/// Deserialised cache entries are included in HMAC verification; the raw
/// bearer cookie never leaves the server once hashed.
pub fn public_session_id(token_hash: &str) -> String {
    let mut h = Sha256::new();
    h.update(b"voffice-public-session-v1:");
    h.update(token_hash.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn session_cache_mac(
    cache_key: &str,
    key_epoch: &str,
    user_epoch: &str,
    payload: &str,
    secret: &[u8],
) -> Option<Hmac<Sha256>> {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret).ok()?;
    mac.update(b"voffice-session-cache-v2\0");
    mac.update(cache_key.as_bytes());
    mac.update(b"\0");
    mac.update(key_epoch.as_bytes());
    mac.update(b"\0");
    mac.update(user_epoch.as_bytes());
    mac.update(b"\0");
    mac.update(payload.as_bytes());
    Some(mac)
}

fn session_cache_signature(
    cache_key: &str,
    key_epoch: &str,
    user_epoch: &str,
    payload: &str,
    secret: &[u8],
) -> Option<String> {
    let mac = session_cache_mac(cache_key, key_epoch, user_epoch, payload, secret)?;
    Some(
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect(),
    )
}

fn session_cache_envelope_parts(raw: &str) -> Option<(&str, &str)> {
    let rest = raw.strip_prefix("v1:")?;
    let (sig_hex, payload) = rest.split_once(':')?;
    if sig_hex.len() != 64 || !sig_hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((sig_hex, payload))
}

fn verify_session_cache_envelope(
    cache_key: &str,
    key_epoch: &str,
    user_epoch: &str,
    secret: &[u8],
    raw: &str,
) -> Option<String> {
    let (sig_hex, payload) = session_cache_envelope_parts(raw)?;
    let sig_bytes = (0..sig_hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&sig_hex[i..i + 2], 16).ok())
        .collect::<Option<Vec<u8>>>()?;
    let mac = session_cache_mac(cache_key, key_epoch, user_epoch, payload, secret)?;
    // Constant-time comparison via HMAC verification of the received bytes.
    if mac.verify_slice(&sig_bytes).is_ok() {
        Some(payload.to_string())
    } else {
        None
    }
}

#[derive(Clone, Debug, Default)]
struct CacheEpochs {
    key: String,
    user: String,
}

fn epoch_key(client: &RedisClient, hash: &str) -> String {
    client.key(&format!("session-epoch:hash:{hash}"))
}

fn user_epoch_key(client: &RedisClient, username: &str) -> String {
    client.key(&format!("session-epoch:user:{username}"))
}

/// Shared cache layer behind persistent sessions: bounded process-local map
/// by default, optional Redis cache when `VOFFICE_REDIS_URL` is configured.
#[derive(Default)]
struct MemoryCache {
    entries: HashMap<String, CachedSession>,
    /// Bounded short-TTL tombstones for unknown/expired token hashes so
    /// repeated bad-cookie requests do not reach SQL.
    negative: HashMap<String, Instant>,
    generation: u64,
}

#[derive(Clone)]
enum SessionCache {
    Memory(Arc<Mutex<MemoryCache>>),
    Redis {
        client: RedisClient,
        signing_key: Arc<Vec<u8>>,
        /// Local fail-closed window after a Redis invalidation failure: cache
        /// hits are rejected so a revoked bearer cookie cannot be resurrected
        /// by a stale entry once Redis recovers, until the entry TTL expires.
        degraded_until: Arc<Mutex<Option<Instant>>>,
    },
}

fn evict_oldest_by<K, V, T>(map: &mut HashMap<K, V>, timestamp: impl Fn(&V) -> T)
where
    K: Eq + std::hash::Hash + Clone,
    T: Ord,
{
    if let Some(oldest) = map
        .iter()
        .min_by_key(|(_, v)| timestamp(v))
        .map(|(k, _)| k.clone())
    {
        map.remove(&oldest);
    }
}

impl SessionCache {
    fn memory() -> Self {
        Self::Memory(Arc::new(Mutex::new(MemoryCache::default())))
    }

    fn redis(client: RedisClient, signing_key: &[u8]) -> Self {
        Self::Redis {
            client,
            signing_key: Arc::new(signing_key.to_vec()),
            degraded_until: Arc::new(Mutex::new(None)),
        }
    }

    fn is_degraded(&self) -> bool {
        match self {
            Self::Redis { degraded_until, .. } => degraded_until
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .is_some_and(|until| Instant::now() < until),
            Self::Memory(_) => false,
        }
    }

    fn mark_degraded(&self, reason: &str) {
        if let Self::Redis { degraded_until, .. } = self {
            let mut until = degraded_until
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let already = until.is_some_and(|at| Instant::now() < at);
            *until = Some(Instant::now() + Duration::from_secs(60));
            if !already {
                tracing::warn!(
                    reason,
                    "redis session cache invalidation failed; rejecting cache hits for 60s"
                );
            }
        }
    }

    /// Capture the process-local generation barrier without a username lookup;
    /// returns `None` for Redis, which needs per-user epoch keys.
    fn memory_epochs(&self) -> Option<CacheEpochs> {
        match self {
            Self::Memory(cache) => {
                let generation = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .generation;
                Some(CacheEpochs {
                    key: generation.to_string(),
                    user: String::new(),
                })
            }
            Self::Redis { .. } => None,
        }
    }

    /// Read the per-session-hash and per-user revocation generations. Used
    /// before SQL reads/sign-inserts so concurrent revokes cannot cache stale
    /// rows. `None` means Redis is unavailable for this operation (skip cache).
    fn epochs_for(&self, hash: &str, username: &str) -> Option<CacheEpochs> {
        match self {
            Self::Memory(cache) => {
                let generation = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .generation;
                Some(CacheEpochs {
                    key: generation.to_string(),
                    user: String::new(),
                })
            }
            Self::Redis { client, .. } => {
                match client.session_cache_epochs(
                    &epoch_key(client, hash),
                    &user_epoch_key(client, username),
                ) {
                    Ok((key, user)) => Some(CacheEpochs { key, user }),
                    Err(err) => {
                        tracing::debug!(err = %err, "redis session cache epoch read failed");
                        None
                    }
                }
            }
        }
    }

    fn get(&self, hash: &str) -> Option<CachedSession> {
        match self {
            Self::Memory(cache) => {
                let mut c = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(hit) = c.entries.get(hash) {
                    if hit.cached_at.elapsed() < SESSION_CACHE_TTL {
                        return Some(hit.clone());
                    }
                    c.entries.remove(hash);
                }
                None
            }
            Self::Redis {
                client,
                signing_key,
                ..
            } => {
                if self.is_degraded() {
                    return None;
                }
                let key = client.key(&format!("session:{hash}"));
                let fetched = match client.session_cache_get(
                    &key,
                    &epoch_key(client, hash),
                    &client.key("session-epoch:user:"),
                ) {
                    Ok(Some(fetched)) => fetched,
                    Ok(None) => return None,
                    Err(err) => {
                        tracing::debug!(err = %err, "redis session cache read failed");
                        return None;
                    }
                };
                let (raw_bytes, key_epoch, user_epoch) = fetched;
                if raw_bytes.len() > 4096 {
                    tracing::debug!("redis session cache entry exceeds size bound; ignoring");
                    return None;
                }
                let raw = String::from_utf8(raw_bytes).ok()?;
                let payload = verify_session_cache_envelope(
                    &key,
                    &key_epoch,
                    &user_epoch,
                    signing_key,
                    &raw,
                )?;
                match serde_json::from_str::<CachedSessionWire>(&payload) {
                    Ok(wire) => wire.into_cached().or_else(|| {
                        tracing::debug!("redis session cache entry rejected (shape/epoch)");
                        None
                    }),
                    Err(err) => {
                        tracing::debug!(err = %err, "redis session cache entry invalid");
                        None
                    }
                }
            }
        }
    }

    fn is_negative(&self, hash: &str) -> bool {
        match self {
            Self::Memory(cache) => {
                let mut c = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(at) = c.negative.get(hash) {
                    if at.elapsed() < SESSION_CACHE_TTL {
                        return true;
                    }
                    c.negative.remove(hash);
                }
                false
            }
            Self::Redis { .. } => false,
        }
    }

    fn mark_negative(&self, hash: &str) {
        if let Self::Memory(cache) = self {
            let mut c = cache
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if c.negative.len() >= MAX_SESSION_CACHE && !c.negative.contains_key(hash) {
                c.negative.retain(|_, at| at.elapsed() < SESSION_CACHE_TTL);
                if c.negative.len() >= MAX_SESSION_CACHE {
                    evict_oldest_by(&mut c.negative, |at| *at);
                }
            }
            c.negative.insert(hash.to_string(), Instant::now());
        }
    }

    fn insert(&self, hash: &str, entry: &CachedSession, epochs: Option<&CacheEpochs>) {
        match self {
            Self::Memory(cache) => {
                let mut c = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                c.negative.remove(hash);
                // Reject an insert whose captured generation was invalidated
                // by a concurrent revoke/rename/revoke-all.
                if epochs.is_some_and(|epochs| epochs.key != c.generation.to_string()) {
                    return;
                }
                if c.entries.len() >= MAX_SESSION_CACHE && !c.entries.contains_key(hash) {
                    c.entries
                        .retain(|_, v| v.cached_at.elapsed() < SESSION_CACHE_TTL);
                    if c.entries.len() >= MAX_SESSION_CACHE {
                        evict_oldest_by(&mut c.entries, |v| v.cached_at);
                    }
                }
                c.entries.insert(hash.to_string(), entry.clone());
            }
            Self::Redis {
                client,
                signing_key,
                ..
            } => {
                if self.is_degraded() {
                    return;
                }
                let Some(epochs) = epochs else { return };
                let wire = CachedSessionWire::from_cached(entry);
                let Ok(payload) = serde_json::to_string(&wire) else {
                    return;
                };
                let key = client.key(&format!("session:{hash}"));
                let Some(sig) = session_cache_signature(
                    &key,
                    &epochs.key,
                    &epochs.user,
                    &payload,
                    signing_key.as_slice(),
                ) else {
                    return;
                };
                let signed = format!("v1:{sig}:{payload}");
                let user_key = client.key(&format!("session-user:{}", entry.username));
                if let Err(err) = client.session_cache_set(
                    &key,
                    &user_key,
                    &epoch_key(client, hash),
                    &user_epoch_key(client, &entry.username),
                    hash,
                    &signed,
                    SESSION_CACHE_TTL_MS,
                    &epochs.key,
                    &epochs.user,
                ) {
                    tracing::debug!(err = %err, "redis session cache write failed");
                }
            }
        }
    }

    fn remove(&self, hash: &str) {
        match self {
            Self::Memory(cache) => {
                let mut c = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                c.entries.remove(hash);
                c.generation = c.generation.wrapping_add(1);
            }
            Self::Redis { client, .. } => {
                let session_key = client.key(&format!("session:{hash}"));
                if let Err(err) = client.evict_session_cache(
                    &epoch_key(client, hash),
                    &session_key,
                    SESSION_EPOCH_TTL_MS,
                ) {
                    tracing::debug!(err = %err, "redis session cache eviction failed");
                    self.mark_degraded("session_evict");
                    // Best-effort delete if the atomic script was rejected.
                    if client.del(&session_key).is_err() {
                        self.mark_degraded("session_del");
                    }
                }
            }
        }
    }

    /// Drop every cached session belonging to `username` (rename/revoke-all).
    fn invalidate_user(&self, username: &str) {
        match self {
            Self::Memory(cache) => {
                let mut c = cache
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                c.generation = c.generation.wrapping_add(1);
                c.entries.retain(|_, v| v.username != username);
            }
            Self::Redis { client, .. } => {
                let index_key = client.key(&format!("session-user:{username}"));
                if let Err(err) = client.invalidate_user_cache(
                    &user_epoch_key(client, username),
                    &index_key,
                    &client.key("session:"),
                    SESSION_EPOCH_TTL_MS,
                ) {
                    tracing::debug!(err = %err, "redis session cache user invalidation failed");
                    self.mark_degraded("user_invalidate");
                    if client.del(&index_key).is_err() {
                        self.mark_degraded("user_index_del");
                    }
                }
            }
        }
    }
}

/// Local fail-closed revocation barrier. Every successful or failed revoke /
/// revoke-all / cascade marks the exact cookie hash or account cutoff here, so
/// a write that is cancelled, times out indeterminately, or fails in SQL/cache
/// can never fall back to authenticating a revoked bearer cookie in this
/// process. Entries are pruned beyond the 7-day session lifetime.
#[derive(Default)]
struct RevocationGuard {
    seq: u64,
    last_pruned: Option<SystemTime>,
    hashes: HashMap<String, SystemTime>,
    /// Username → (revocation cutoff, monotonic guard sequence at revoke time).
    users: HashMap<String, (SystemTime, u64)>,
    /// Sessions created in-process after a user revocation whose whole-second
    /// persisted `created` timestamp would otherwise be truncated to `<= cutoff`
    /// on cache eviction or Redis reload. Invalidated automatically whenever
    /// `users[username].1` advances or `hashes` records the cookie hash.
    allowed_after: HashMap<String, (SystemTime, u64)>,
}

impl RevocationGuard {
    const MAX_ENTRIES: usize = 20_000;
    const PRUNE_INTERVAL: Duration = Duration::from_secs(60);

    fn prune(&mut self, now: SystemTime) {
        let over_cap = self.hashes.len() >= Self::MAX_ENTRIES
            || self.users.len() >= Self::MAX_ENTRIES
            || self.allowed_after.len() >= Self::MAX_ENTRIES;
        if !over_cap {
            if let Some(last) = self.last_pruned {
                if now
                    .duration_since(last)
                    .map(|elapsed| elapsed < Self::PRUNE_INTERVAL)
                    .unwrap_or(false)
                {
                    return;
                }
            }
        }
        self.last_pruned = Some(now);
        let Some(horizon) = now.checked_sub(SESSION_TTL) else {
            return;
        };
        self.hashes.retain(|_, at| *at >= horizon);
        self.users.retain(|_, (at, _)| *at >= horizon);
        self.allowed_after.retain(|_, (at, _)| *at >= horizon);
        while self.hashes.len() > Self::MAX_ENTRIES {
            evict_oldest_by(&mut self.hashes, |at| *at);
        }
        while self.users.len() > Self::MAX_ENTRIES {
            evict_oldest_by(&mut self.users, |&(at, _)| at);
        }
        while self.allowed_after.len() > Self::MAX_ENTRIES {
            evict_oldest_by(&mut self.allowed_after, |&(at, _)| at);
        }
    }

    fn user_seq(&self, username: &str) -> Option<u64> {
        self.users.get(username).map(|&(_, seq)| seq)
    }

    fn record_created(
        &mut self,
        hash: &str,
        username: &str,
        now: SystemTime,
        pre_seq: Option<u64>,
    ) {
        let Some(&(cutoff, rev_seq)) = self.users.get(username) else {
            return;
        };
        if pre_seq != Some(rev_seq) || self.hashes.contains_key(hash) {
            return;
        }
        // Only track sessions whose persisted whole-second timestamp could collide
        // with the revocation cutoff (which also covers exact same-instant clocks).
        if from_epoch_secs(epoch_secs(now)) <= cutoff {
            self.prune(now);
            self.allowed_after.insert(hash.to_string(), (now, rev_seq));
        }
    }

    fn revoke_hash(&mut self, hash: &str) {
        let now = SystemTime::now();
        self.prune(now);
        self.hashes.insert(hash.to_string(), now);
        self.allowed_after.remove(hash);
    }

    fn revoke_user(&mut self, username: &str) {
        let now = SystemTime::now();
        self.prune(now);
        self.seq = self.seq.wrapping_add(1);
        self.users.insert(username.to_string(), (now, self.seq));
    }

    fn denies_hash(&self, hash: &str) -> bool {
        self.hashes.contains_key(hash)
    }

    fn denies_session(&self, hash: &str, username: &str, created: SystemTime) -> bool {
        if self.hashes.contains_key(hash) {
            return true;
        }
        let Some(&(cutoff, rev_seq)) = self.users.get(username) else {
            return false;
        };
        if self
            .allowed_after
            .get(hash)
            .is_some_and(|&(_, seq)| seq == rev_seq)
        {
            return false;
        }
        created <= cutoff
    }
}

#[derive(Clone)]
enum StoreInner {
    Memory(Arc<Mutex<HashMap<String, Session>>>),
    Db { db: Db, cache: Box<SessionCache> },
}

#[derive(Clone)]
pub struct Store(StoreInner, Arc<Mutex<RevocationGuard>>);

impl Default for Store {
    fn default() -> Self {
        Self::new()
    }
}

impl Store {
    /// In-memory store — test seam / no-disk fallback.
    pub fn new() -> Self {
        Self(
            StoreInner::Memory(Arc::new(Mutex::new(HashMap::new()))),
            Arc::new(Mutex::new(RevocationGuard::default())),
        )
    }

    /// Persistent sessions: only the SHA-256 hash of the raw
    /// bearer token is stored; the raw token is handed to the cookie once.
    pub fn from_db(db: Db) -> Self {
        Self(
            StoreInner::Db {
                db,
                cache: Box::new(SessionCache::memory()),
            },
            Arc::new(Mutex::new(RevocationGuard::default())),
        )
    }

    /// Persistent sessions with an optional shared Redis cache. Falls back to
    /// the relational store transparently if Redis is unavailable at runtime.
    pub fn from_db_with_redis(db: Db, redis: RedisClient, cache_secret: &[u8]) -> Self {
        Self(
            StoreInner::Db {
                db,
                cache: Box::new(SessionCache::redis(redis, cache_secret)),
            },
            Arc::new(Mutex::new(RevocationGuard::default())),
        )
    }

    pub fn is_persistent(&self) -> bool {
        matches!(self.0, StoreInner::Db { .. })
    }

    fn guard_denies_hash(&self, hash: &str) -> bool {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .denies_hash(hash)
    }

    fn guard_denies_session(&self, hash: &str, session: &Session) -> bool {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .denies_session(hash, &session.username, session.created)
    }

    fn guard_user_seq(&self, username: &str) -> Option<u64> {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .user_seq(username)
    }

    fn guard_record_created(
        &self,
        hash: &str,
        username: &str,
        now: SystemTime,
        pre_seq: Option<u64>,
    ) {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .record_created(hash, username, now, pre_seq);
    }

    fn guard_revoke_hash(&self, hash: &str) {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .revoke_hash(hash);
    }

    fn guard_revoke_user(&self, username: &str) {
        self.1
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .revoke_user(username);
    }

    /// Mint a session. Persistence failures return an error so the HTTP layer
    /// can refuse to hand out a cookie that would never authenticate.
    pub fn create(
        &self,
        username: &str,
        name: &str,
        hue: &str,
        is_admin: bool,
    ) -> Result<String, StoreError> {
        let id = new_id();
        let hash = hash_token(&id);
        let pre_revoke_seq = self.guard_user_seq(username);
        let now = SystemTime::now();
        let expires = now + SESSION_TTL;
        match &self.0 {
            StoreInner::Memory(map) => {
                let session = Session {
                    id: public_session_id(&hash),
                    username: username.to_string(),
                    name: name.to_string(),
                    hue: hue.to_string(),
                    is_admin,
                    created: now,
                    expires,
                };
                let mut map = map.lock().unwrap();
                if map.len() >= MAX_SESSIONS {
                    map.retain(|_, s| s.alive());
                }
                map.insert(id.clone(), session);
                while map.len() > MAX_SESSIONS {
                    evict_oldest_by(&mut map, |s| s.created);
                }
                self.guard_record_created(&hash, username, now, pre_revoke_seq);
            }
            StoreInner::Db { db, cache } => {
                // Read revocation epochs *before* inserting so a concurrent
                // revoke/rename that runs after this point invalidates any
                // cache entry we sign under the old epochs.
                let epochs = cache.epochs_for(&hash, username);
                if let Err(e) = db.insert_session(
                    &hash,
                    username,
                    name,
                    hue,
                    is_admin,
                    epoch_secs(now),
                    epoch_secs(expires),
                ) {
                    tracing::error!(err = %e, "session persist failed");
                    return Err(e);
                }
                self.guard_record_created(&hash, username, now, pre_revoke_seq);
                cache.insert(
                    &hash,
                    &CachedSession {
                        username: username.to_string(),
                        name: name.to_string(),
                        hue: hue.to_string(),
                        is_admin,
                        created: now,
                        expires,
                        cached_at: Instant::now(),
                    },
                    epochs.as_ref(),
                );
            }
        }
        Ok(id)
    }

    pub fn get(&self, id: &str) -> Option<Session> {
        let lookup_hash = hash_token(id);
        if self.guard_denies_hash(&lookup_hash) {
            return None;
        }
        match &self.0 {
            StoreInner::Memory(map) => {
                let mut map = map.lock().unwrap();
                match map.get(id) {
                    Some(s) if s.alive() && !self.guard_denies_session(&lookup_hash, s) => {
                        Some(s.clone())
                    }
                    Some(_) => {
                        map.remove(id);
                        None
                    }
                    None => None,
                }
            }
            StoreInner::Db { db, cache } => {
                let hash = lookup_hash;
                if cache.is_negative(&hash) {
                    return None;
                }
                if let Some(hit) = cache.get(&hash) {
                    let session = Session {
                        id: public_session_id(&hash),
                        username: hit.username,
                        name: hit.name,
                        hue: hit.hue,
                        is_admin: hit.is_admin,
                        created: hit.created,
                        expires: hit.expires,
                    };
                    if session.alive() && !self.guard_denies_session(&hash, &session) {
                        return Some(session);
                    }
                    if session.alive() {
                        // Local fail-closed cutoff denies this pre-revocation
                        // session; do not return it via cache.
                        return None;
                    }
                    cache.remove(&hash);
                    let _ = db.revoke_session(&hash);
                    cache.mark_negative(&hash);
                    return None;
                }
                // In-memory cache uses a global generation counter, so capturing
                // it before the single SQL read prevents stale inserts without
                // a redundant second query; Redis still needs `username` first.
                let pre_epochs = cache.memory_epochs();
                let first = match db.get_session(&hash) {
                    Ok(Some(row)) => row,
                    Ok(None) => {
                        cache.mark_negative(&hash);
                        return None;
                    }
                    Err(e) => {
                        tracing::error!(err = %e, "session read failed");
                        return None;
                    }
                };
                let (epochs, row) = if pre_epochs.is_some() {
                    (pre_epochs, first)
                } else {
                    // Read epoch barriers after learning the username, then
                    // re-read SQL once: a revoke/rename completing before the
                    // epoch read is observed by the second read, while one after
                    // it bumps the epoch so the signed insert is rejected.
                    let epochs = cache.epochs_for(&hash, &first.0);
                    let row = if epochs.is_some() {
                        match db.get_session(&hash) {
                            Ok(Some(row)) => row,
                            Ok(None) => {
                                cache.mark_negative(&hash);
                                return None;
                            }
                            Err(e) => {
                                tracing::error!(err = %e, "session revalidation read failed");
                                return None;
                            }
                        }
                    } else {
                        first
                    };
                    (epochs, row)
                };
                let (username, name, hue, is_admin, created, expires) = row;
                let created_t = from_epoch_secs(created);
                let expires_t = from_epoch_secs(expires);
                let session = Session {
                    id: public_session_id(&hash),
                    username: username.clone(),
                    name: name.clone(),
                    hue: hue.clone(),
                    is_admin,
                    created: created_t,
                    expires: expires_t,
                };
                if session.alive() && !self.guard_denies_session(&hash, &session) {
                    cache.insert(
                        &hash,
                        &CachedSession {
                            username,
                            name,
                            hue,
                            is_admin,
                            created: created_t,
                            expires: expires_t,
                            cached_at: Instant::now(),
                        },
                        epochs.as_ref(),
                    );
                    Some(session)
                } else if session.alive() {
                    None
                } else {
                    let _ = db.revoke_session(&hash);
                    cache.mark_negative(&hash);
                    None
                }
            }
        }
    }

    /// Revoke a session; `Err` means the SQL delete was refused, cancelled, or
    /// timed out, but the local fail-closed guard and cache eviction are still
    /// armed so the cookie cannot authenticate in this process.
    pub fn revoke_checked(&self, id: &str) -> Result<bool, StoreError> {
        let hash = hash_token(id);
        self.guard_revoke_hash(&hash);
        match &self.0 {
            StoreInner::Memory(map) => Ok(map.lock().unwrap().remove(id).is_some()),
            StoreInner::Db { db, cache } => {
                let result = db.revoke_session(&hash);
                cache.remove(&hash);
                if let Err(e) = &result {
                    tracing::error!(err = %e, "session revoke failed; local fail-closed guard active");
                }
                result
            }
        }
    }

    pub fn revoke(&self, id: &str) -> bool {
        self.revoke_checked(id).unwrap_or(false)
    }

    /// Propagate a display-name change to every live session of the account
    /// (the space actor's participant rows follow via `space.rename`).
    pub fn rename(&self, username: &str, new_name: &str) {
        match &self.0 {
            StoreInner::Memory(map) => {
                let mut map = map.lock().unwrap();
                for s in map.values_mut() {
                    if s.username == username {
                        s.name = new_name.to_string();
                    }
                }
            }
            StoreInner::Db { db, cache } => {
                if let Err(e) = db.rename_sessions(username, new_name) {
                    tracing::error!(err = %e, "session rename failed");
                }
                cache.invalidate_user(username);
            }
        }
    }

    /// Forget cached/live sessions for `username` when the caller already
    /// removed the SQL session rows (e.g. cascading guest-pass revocation), so
    /// no redundant per-user SQL delete is queued.
    pub fn forget_all(&self, username: &str) {
        self.guard_revoke_user(username);
        match &self.0 {
            StoreInner::Memory(map) => {
                map.lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .retain(|_, s| s.username != username);
            }
            StoreInner::Db { cache, .. } => cache.invalidate_user(username),
        }
    }

    /// Revoke every live session of an account (ban/password/reset).
    pub fn revoke_all(&self, username: &str) {
        self.guard_revoke_user(username);
        match &self.0 {
            StoreInner::Memory(map) => map.lock().unwrap().retain(|_, s| s.username != username),
            StoreInner::Db { db, cache } => {
                if let Err(e) = db.revoke_all_sessions(username) {
                    tracing::error!(err = %e, "session revoke_all failed; local fail-closed guard active");
                }
                cache.invalidate_user(username);
            }
        }
    }
}

pub fn new_id() -> String {
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// FNV-1a 32 over the UTF-8 chosen name → deterministic participant hue
/// Computed server-side and broadcast to clients.
pub fn hue_of(name: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for b in name.as_bytes() {
        hash ^= *b as u32;
        hash = hash.wrapping_mul(0x0100_0193);
    }
    let h = hash % 360;
    format!("hsl({h},55%,45%)")
}

/// Masked chosen name for logs/audit (peppered SHA-256 prefix) — the one
/// identity-shaped token logs may carry.
pub fn mask_name(secret: &str, name: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(secret.as_bytes());
    hasher.update(b":");
    hasher.update(name.as_bytes());
    let out = hasher.finalize();
    out[..12].iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn store_lifecycle_revoke() {
        let store = Store::new();
        let id = store
            .create("alice", "Alice", "hsl(0,50%,50%)", false)
            .unwrap();
        assert!(store.get(&id).unwrap().alive());
        assert!(store.revoke(&id));
        assert!(store.get(&id).is_none());
    }

    #[test]
    fn rename_updates_all_sessions_of_the_account() {
        let store = Store::new();
        let a = store.create("alice", "Alice", "h", false).unwrap();
        let b = store.create("alice", "Alice", "h", false).unwrap();
        store.create("bob", "Bob", "h", false).unwrap();
        store.rename("alice", "Alice R.");
        assert_eq!(store.get(&a).unwrap().name, "Alice R.");
        assert_eq!(store.get(&b).unwrap().name, "Alice R.");
        assert_eq!(
            store
                .get(&store.create("bob", "Bob", "h", false).unwrap())
                .unwrap()
                .name,
            "Bob"
        );
    }

    #[test]
    fn revoke_all_drops_every_session_of_the_account() {
        let store = Store::new();
        let a = store.create("alice", "Alice", "h", false).unwrap();
        let b = store.create("alice", "Alice", "h", false).unwrap();
        let c = store.create("bob", "Bob", "h", false).unwrap();
        store.revoke_all("alice");
        assert!(store.get(&a).is_none());
        assert!(store.get(&b).is_none());
        assert!(store.get(&c).is_some());
    }

    #[test]
    fn expired_session_is_dropped() {
        let store = Store::new();
        let id = new_id();
        let session = Session {
            id: id.clone(),
            username: "x".into(),
            name: "X".into(),
            hue: "hsl(0,0%,0%)".into(),
            is_admin: false,
            created: SystemTime::now(),
            expires: SystemTime::now() - Duration::from_secs(1),
        };
        if let StoreInner::Memory(map) = &store.0 {
            map.lock().unwrap().insert(id.clone(), session.clone());
        }
        assert!(store.get(&id).is_none());
    }

    #[test]
    fn store_is_bounded_at_the_cap() {
        let store = Store::new();
        for i in 0..(MAX_SESSIONS + 100) {
            store
                .create(&format!("u{i}"), &format!("u{i}"), "h", false)
                .unwrap();
        }
        let len = match &store.0 {
            StoreInner::Memory(map) => map.lock().unwrap().len(),
            StoreInner::Db { .. } => 0,
        };
        assert!(len <= MAX_SESSIONS, "store grew to {len}");
        assert_eq!(len, MAX_SESSIONS);
    }

    #[test]
    fn public_session_id_is_derived_and_decoupled_from_cookie() {
        let cookie = "raw-bearer-cookie-value";
        let hash = hash_token(cookie);
        let public = public_session_id(&hash);
        assert_eq!(public.len(), 64);
        assert_eq!(public, public_session_id(&hash));
        assert_ne!(public, cookie);
        assert_ne!(public, hash);
        assert!(!public.contains(cookie));
        // Memory store also separates the cookie key from the public id.
        let store = Store::new();
        let id = store.create("maya", "Maya", "h", false).unwrap();
        let session = store.get(&id).unwrap();
        assert_ne!(session.id, id);
        assert!(!session.id.contains(&id));
    }

    #[test]
    fn local_revocation_guard_denies_revoked_cookie_and_old_user_sessions() {
        let dir = tempfile::Builder::new()
            .prefix("voffice-session-guard-")
            .tempdir()
            .unwrap()
            .keep();
        let store = Store::from_db(Db::open(&dir).unwrap());
        let id = store.create("alice", "Alice", "h", false).unwrap();
        assert!(store.get(&id).is_some());
        let hash = hash_token(&id);
        // Simulate SQL/cache revocation failing by arming only the local guard.
        store.guard_revoke_hash(&hash);
        assert!(
            store.get(&id).is_none(),
            "local guard must deny revoked hash"
        );

        let old_id = store.create("bob", "Bob", "h", false).unwrap();
        assert!(store.get(&old_id).is_some());
        store.guard_revoke_user("bob");
        assert!(
            store.get(&old_id).is_none(),
            "user cutoff denies old session"
        );
        let new_id = store.create("bob", "Bob", "h", false).unwrap();
        assert!(
            store.get(&new_id).is_some(),
            "session minted after the cutoff remains valid"
        );
        // Simulate cache eviction (or Redis whole-second reload): the reloaded
        // DB row truncates `created` to whole seconds, which must still honor
        // the post-revocation session while continuing to deny `old_id`.
        if let StoreInner::Db { cache, .. } = &store.0 {
            if let SessionCache::Memory(mem) = cache.as_ref() {
                mem.lock().unwrap().entries.clear();
            }
        }
        assert!(
            store.get(&old_id).is_none(),
            "old session remains denied after DB reload"
        );
        assert!(
            store.get(&new_id).is_some(),
            "same-second post-revocation session survives DB reload"
        );
        // A subsequent user revocation invalidates the previously allowed hash.
        store.guard_revoke_user("bob");
        assert!(
            store.get(&new_id).is_none(),
            "subsequent user revocation denies previously allowed session"
        );
    }

    #[test]
    fn revocation_guard_prune_loops_down_to_cap() {
        let mut guard = RevocationGuard::default();
        let now = SystemTime::now();
        for i in 0..(RevocationGuard::MAX_ENTRIES + 5) {
            let at = now - Duration::from_secs(i as u64);
            guard.hashes.insert(format!("h{i}"), at);
            guard.users.insert(format!("u{i}"), (at, i as u64));
            guard.allowed_after.insert(format!("a{i}"), (at, i as u64));
        }
        guard.prune(now);
        assert_eq!(guard.hashes.len(), RevocationGuard::MAX_ENTRIES);
        assert_eq!(guard.users.len(), RevocationGuard::MAX_ENTRIES);
        assert_eq!(guard.allowed_after.len(), RevocationGuard::MAX_ENTRIES);
    }

    #[test]
    fn derived_public_id_is_not_a_store_lookup_key() {
        let dir = tempfile::Builder::new()
            .prefix("voffice-session-public-id-")
            .tempdir()
            .unwrap()
            .keep();
        let store = Store::from_db(Db::open(&dir).unwrap());
        let cookie = store.create("alice", "Alice", "h", false).unwrap();
        let session = store.get(&cookie).expect("raw cookie authenticates");
        assert_ne!(session.id, cookie);
        // The raw bearer cookie is the Store key; the public participant id
        // derived from its hash must never be accepted for session lookup.
        assert!(store.get(&session.id).is_none());
        assert_eq!(store.get(&cookie).unwrap().id, session.id);
    }

    #[test]
    fn session_cache_envelope_binds_key_epoch_and_secret() {
        let key = "deck:session:hash";
        let epoch = "7";
        let secret = b"cache-secret";
        let payload = r#"{"username":"maya"}"#;
        let sig = session_cache_signature(key, epoch, "3", payload, secret).unwrap();
        let envelope = format!("v1:{sig}:{payload}");
        assert_eq!(
            verify_session_cache_envelope(key, epoch, "3", secret, &envelope).as_deref(),
            Some(payload)
        );
        assert!(verify_session_cache_envelope(key, "8", "3", secret, &envelope).is_none());
        assert!(verify_session_cache_envelope(key, epoch, "4", secret, &envelope).is_none());
        assert!(
            verify_session_cache_envelope("other:key", epoch, "3", secret, &envelope).is_none()
        );
        assert!(
            verify_session_cache_envelope(key, epoch, "3", b"other-secret", &envelope).is_none()
        );
        let tampered = format!("v1:{sig}:{payload}x");
        assert!(verify_session_cache_envelope(key, epoch, "3", secret, &tampered).is_none());
        let bad_sig = format!("v1:{}:{payload}", "0".repeat(64));
        assert!(verify_session_cache_envelope(key, epoch, "3", secret, &bad_sig).is_none());
        assert!(verify_session_cache_envelope(key, epoch, "3", secret, payload).is_none());
    }

    #[test]
    fn memory_cache_rejects_inserts_from_an_older_generation() {
        let cache = SessionCache::memory();
        let now = SystemTime::now();
        let entry = CachedSession {
            username: "alice".into(),
            name: "Alice".into(),
            hue: "h".into(),
            is_admin: false,
            created: now,
            expires: now + SESSION_TTL,
            cached_at: Instant::now(),
        };
        let epochs = cache.epochs_for("hash", "alice").unwrap();
        cache.remove("hash");
        cache.insert("hash", &entry, Some(&epochs));
        assert!(
            cache.get("hash").is_none(),
            "stale generation insert must be rejected after invalidation"
        );
        let fresh = cache.epochs_for("hash", "alice").unwrap();
        cache.insert("hash", &entry, Some(&fresh));
        assert!(cache.get("hash").is_some());
        cache.invalidate_user("alice");
        assert!(cache.get("hash").is_none());
    }

    #[test]
    fn memory_cache_negative_entries_short_circuit_and_clear_on_insert() {
        let cache = SessionCache::memory();
        assert!(!cache.is_negative("missing"));
        cache.mark_negative("missing");
        assert!(cache.is_negative("missing"));
        let now = SystemTime::now();
        let entry = CachedSession {
            username: "alice".into(),
            name: "Alice".into(),
            hue: "h".into(),
            is_admin: false,
            created: now,
            expires: now + SESSION_TTL,
            cached_at: Instant::now(),
        };
        let epochs = cache.epochs_for("missing", "alice").unwrap();
        cache.insert("missing", &entry, Some(&epochs));
        assert!(!cache.is_negative("missing"));
        assert!(cache.get("missing").is_some());
    }

    #[test]
    fn hue_is_deterministic_and_bounded() {
        let a = hue_of("maya");
        assert_eq!(a, hue_of("maya"));
        assert_ne!(a, hue_of("Maya")); // normalized at the lobby, kept exact here
        assert!(a.starts_with("hsl(") && a.contains(",55%,45%)"));
    }

    #[test]
    fn sqlite_store_persists_hashed_session_across_restart_and_revokes() {
        let dir = tempfile::Builder::new()
            .prefix("voffice-session-db-")
            .tempdir()
            .unwrap()
            .keep();
        let id;
        {
            let store = Store::from_db(Db::open(&dir).unwrap());
            assert!(store.is_persistent());
            id = store
                .create("alice", "Alice", "hsl(1,55%,45%)", false)
                .unwrap();
            let got = store.get(&id).unwrap();
            assert_eq!(got.username, "alice");
            assert_eq!(got.name, "Alice");
        }
        {
            // fresh process-like open sees the session (hash-only storage)
            let store = Store::from_db(Db::open(&dir).unwrap());
            assert!(store.get(&id).is_some());
            store.rename("alice", "Alice R.");
            store.revoke(&id);
            assert!(store.get(&id).is_none());
        }
        let store = Store::from_db(Db::open(&dir).unwrap());
        assert!(store.get(&id).is_none(), "revocation survived restart");
    }

    #[test]
    fn sqlite_store_falls_back_when_redis_is_unreachable() {
        let dir = tempfile::Builder::new()
            .prefix("voffice-session-redis-fallback-")
            .tempdir()
            .unwrap()
            .keep();
        let db = Db::open(&dir).unwrap();
        let client = crate::redis::RedisClient::disconnected_for_test("fallback");
        let store = Store::from_db_with_redis(db.clone(), client, b"fallback-secret");
        let id = store.create("alice", "Alice", "h", false).unwrap();
        let got = store.get(&id).expect("SQL fallback serves session");
        assert_eq!(got.username, "alice");
        assert_eq!(got.id, public_session_id(&hash_token(&id)));
        assert!(store.revoke(&id));
        assert!(store.get(&id).is_none());
    }

    #[test]
    fn sqlite_store_cache_invalidates_on_revoke_and_rename() {
        let dir = tempfile::Builder::new()
            .prefix("voffice-session-cache-")
            .tempdir()
            .unwrap()
            .keep();
        let store = Store::from_db(Db::open(&dir).unwrap());
        let a = store.create("alice", "Alice", "h", false).unwrap();
        assert_eq!(store.get(&a).unwrap().name, "Alice");
        store.rename("alice", "Alice Two");
        assert_eq!(store.get(&a).unwrap().name, "Alice Two");
        store.revoke_all("alice");
        assert!(store.get(&a).is_none());
    }
}
