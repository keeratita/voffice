//! Bounded TTL offline whisper inbox implementations.
//!
//! Default deployments use [`InMemoryWhisperInbox`] (pure RAM, cleared on
//! process restart). Multi-node Redis/Valkey deployments use
//! [`RedisWhisperInbox`], which keeps the same bounded caps (≤25 per account,
//! ≤500 global, 24 h TTL) inside a Redis list + ZSET expiry index managed by
//! atomic Lua scripts. Entries are never persisted to SQL.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use crate::app::ports::{OfflineWhisperItem, WhisperInboxStore};

pub const OFFLINE_WHISPER_PER_USER: usize = 25;
pub const OFFLINE_WHISPER_TOTAL: usize = 500;
pub const OFFLINE_WHISPER_TTL_MS: u64 = 24 * 60 * 60 * 1000;

/// Atomic bounded enqueue for Redis/Valkey: prunes expired global entries,
/// enforces the per-user cap (`LTRIM`) and global cap (`ZREMRANGEBYRANK` /
/// check), appends the serialized whisper, and refreshes the 24 h list TTL.
pub const REDIS_WHISPER_ENQUEUE_LUA: &str = r#"
local list_key = KEYS[1]
local index_key = KEYS[2]
local payload = ARGV[1]
local now_ms = tonumber(ARGV[2])
local ttl_ms = tonumber(ARGV[3])
local per_user = tonumber(ARGV[4])
local global_cap = tonumber(ARGV[5])
local member_id = ARGV[6]
local cutoff = now_ms - ttl_ms

redis.call('ZREMRANGEBYSCORE', index_key, '-inf', cutoff)
local total = redis.call('ZCARD', index_key)
if total >= global_cap then
  return 0
end
local count = redis.call('LLEN', list_key)
if count >= per_user then
  redis.call('LPOP', list_key)
end
redis.call('RPUSH', list_key, payload)
redis.call('PEXPIRE', list_key, ttl_ms)
redis.call('ZADD', index_key, now_ms, member_id)
redis.call('PEXPIRE', index_key, ttl_ms * 2)
return 1
"#;

/// Atomic drain: returns all entries for `recipient` and deletes the list.
pub const REDIS_WHISPER_DRAIN_LUA: &str = r#"
local list_key = KEYS[1]
local index_key = KEYS[2]
local recipient_prefix = ARGV[1]
local items = redis.call('LRANGE', list_key, 0, -1)
redis.call('DEL', list_key)
if #items > 0 then
  local members = redis.call('ZRANGE', index_key, 0, -1)
  for i = 1, #members do
    if string.sub(members[i], 1, #recipient_prefix) == recipient_prefix then
      redis.call('ZREM', index_key, members[i])
    end
  end
end
return items
"#;

type SpaceWhisperQueues = HashMap<String, HashMap<String, Vec<OfflineWhisperItem>>>;

/// Pure RAM bounded whisper inbox (single-node default).
#[derive(Clone, Default)]
pub struct InMemoryWhisperInbox {
    inner: Arc<Mutex<SpaceWhisperQueues>>,
}

impl InMemoryWhisperInbox {
    pub fn new() -> Self {
        Self::default()
    }

    fn prune_space(space: &mut HashMap<String, Vec<OfflineWhisperItem>>, now_ms: u64) {
        space.retain(|_, list| {
            list.retain(|w| now_ms.saturating_sub(w.sent_at) <= OFFLINE_WHISPER_TTL_MS);
            !list.is_empty()
        });
    }
}

impl WhisperInboxStore for InMemoryWhisperInbox {
    fn enqueue(
        &self,
        space_id: &str,
        recipient: &str,
        item: OfflineWhisperItem,
        now_ms: u64,
    ) -> bool {
        let mut all = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let space = all.entry(space_id.to_string()).or_default();
        Self::prune_space(space, now_ms);
        let total: usize = space.values().map(Vec::len).sum();
        if total >= OFFLINE_WHISPER_TOTAL {
            return false;
        }
        let q = space.entry(recipient.to_string()).or_default();
        if q.len() >= OFFLINE_WHISPER_PER_USER {
            q.remove(0);
        }
        q.push(item);
        true
    }

    fn drain(&self, space_id: &str, recipient: &str, now_ms: u64) -> Vec<OfflineWhisperItem> {
        let mut all = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(space) = all.get_mut(space_id) else {
            return Vec::new();
        };
        Self::prune_space(space, now_ms);
        space.remove(recipient).unwrap_or_default()
    }

    fn total_len(&self, space_id: &str, now_ms: u64) -> usize {
        let mut all = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(space) = all.get_mut(space_id) else {
            return 0;
        };
        Self::prune_space(space, now_ms);
        space.values().map(Vec::len).sum()
    }

    fn backend_name(&self) -> &'static str {
        "memory"
    }
}

const REDIS_WHISPER_MAX_IN_FLIGHT: usize = 64;

/// Bounded-TTL Redis/Valkey list adapter with in-memory fallback when Redis is
/// temporarily unreachable so transient outages do not silently drop notes.
#[derive(Clone)]
pub struct RedisWhisperInbox {
    client: crate::app::redis_async::AsyncRedisClient,
    fallback: InMemoryWhisperInbox,
    enqueue_permits: Arc<tokio::sync::Semaphore>,
}

impl RedisWhisperInbox {
    pub fn new(client: crate::app::redis_async::AsyncRedisClient) -> Self {
        Self {
            client,
            fallback: InMemoryWhisperInbox::new(),
            enqueue_permits: Arc::new(tokio::sync::Semaphore::new(REDIS_WHISPER_MAX_IN_FLIGHT)),
        }
    }

    fn list_key(&self, space_id: &str, recipient: &str) -> String {
        self.client.key(&format!("whispers:{space_id}:{recipient}"))
    }

    fn index_key(&self, space_id: &str) -> String {
        self.client.key(&format!("whispers_idx:{space_id}"))
    }

    pub async fn enqueue_async(
        &self,
        space_id: &str,
        recipient: &str,
        item: &OfflineWhisperItem,
        now_ms: u64,
    ) -> Result<bool, String> {
        let payload = serde_json::to_string(item).map_err(|e| e.to_string())?;
        let list_key = self.list_key(space_id, recipient);
        let index_key = self.index_key(space_id);
        let member = format!("{recipient}:{}", item.id);
        let ttl = OFFLINE_WHISPER_TTL_MS.to_string();
        let now = now_ms.to_string();
        let per_user = OFFLINE_WHISPER_PER_USER.to_string();
        let global_cap = OFFLINE_WHISPER_TOTAL.to_string();
        let res = self
            .client
            .eval_i64(
                REDIS_WHISPER_ENQUEUE_LUA,
                &[&list_key, &index_key],
                &[&payload, &now, &ttl, &per_user, &global_cap, &member],
            )
            .await?;
        Ok(res == 1)
    }

    pub async fn drain_async(
        &self,
        space_id: &str,
        recipient: &str,
        now_ms: u64,
    ) -> Result<Vec<OfflineWhisperItem>, String> {
        let list_key = self.list_key(space_id, recipient);
        let index_key = self.index_key(space_id);
        let prefix = format!("{recipient}:");
        let raw_items = self
            .client
            .eval_bulk_list(
                REDIS_WHISPER_DRAIN_LUA,
                &[&list_key, &index_key],
                &[&prefix],
            )
            .await?;
        let mut out = Vec::with_capacity(raw_items.len());
        for raw in raw_items {
            if let Ok(item) = serde_json::from_slice::<OfflineWhisperItem>(&raw) {
                if now_ms.saturating_sub(item.sent_at) <= OFFLINE_WHISPER_TTL_MS {
                    out.push(item);
                }
            }
        }
        Ok(out)
    }
}

impl WhisperInboxStore for RedisWhisperInbox {
    fn enqueue(
        &self,
        space_id: &str,
        recipient: &str,
        item: OfflineWhisperItem,
        now_ms: u64,
    ) -> bool {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let Ok(permit) = self.enqueue_permits.clone().try_acquire_owned() else {
                tracing::debug!("redis whisper enqueue queue saturated; falling back to memory");
                return self.fallback.enqueue(space_id, recipient, item, now_ms);
            };
            let this = self.clone();
            let space_id = space_id.to_string();
            let recipient = recipient.to_string();
            // Dispatch asynchronously without blocking the actor mutex; on
            // failure retain inside the bounded fallback queue.
            handle.spawn(async move {
                let _permit = permit;
                if let Err(err) = this
                    .enqueue_async(&space_id, &recipient, &item, now_ms)
                    .await
                {
                    tracing::warn!(%err, "redis whisper enqueue failed; falling back to memory");
                    this.fallback.enqueue(&space_id, &recipient, item, now_ms);
                }
            });
            return true;
        }
        self.fallback.enqueue(space_id, recipient, item, now_ms)
    }

    fn drain(&self, space_id: &str, recipient: &str, now_ms: u64) -> Vec<OfflineWhisperItem> {
        let mut out = self.fallback.drain(space_id, recipient, now_ms);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread {
                let res = tokio::task::block_in_place(|| {
                    handle.block_on(self.drain_async(space_id, recipient, now_ms))
                });
                match res {
                    Ok(mut redis_items) => {
                        redis_items.append(&mut out);
                        return redis_items;
                    }
                    Err(err) => {
                        tracing::warn!(%err, "redis whisper drain failed; returning memory fallback");
                    }
                }
            }
        }
        out
    }

    fn total_len(&self, space_id: &str, now_ms: u64) -> usize {
        self.fallback.total_len(space_id, now_ms)
    }

    fn backend_name(&self) -> &'static str {
        "redis"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(id: &str, sent_at: u64) -> OfflineWhisperItem {
        OfflineWhisperItem {
            id: id.into(),
            from_username: "alice".into(),
            from_name: "Alice".into(),
            from_hue: "hsl(30,55%,45%)".into(),
            text: "hi".into(),
            sent_at,
            ts: sent_at,
            group_id: String::new(),
            members: Vec::new(),
            reply_to: String::new(),
            attachment: None,
        }
    }

    #[test]
    fn memory_inbox_bounds_per_user_and_ttl() {
        let inbox = InMemoryWhisperInbox::new();
        for i in 0..(OFFLINE_WHISPER_PER_USER + 3) {
            assert!(inbox.enqueue("s1", "bob", sample(&format!("m{i}"), 1_000), 1_000));
        }
        assert_eq!(inbox.total_len("s1", 1_000), OFFLINE_WHISPER_PER_USER);
        assert_eq!(inbox.total_len("s2", 1_000), 0);
        assert_eq!(
            inbox
                .drain("s1", "bob", 1_000 + OFFLINE_WHISPER_TTL_MS + 1)
                .len(),
            0
        );
    }
}
