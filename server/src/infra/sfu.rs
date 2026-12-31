//! Hybrid SFU transport adapter: calls self-hosted LiveKit Room Service
//! `RemoveParticipant` and `UpdateParticipant` via a bounded concurrent worker
//! queue with deduplication, retry backoff, and a short circuit breaker.
//!
//! Policy/config/JWT claims live in `app::sfu`; Rust `Space` stays the sole
//! authority. Camera publishing is always denied on permission updates.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tokio::sync::{Notify, Semaphore};

use crate::app::ports::{SfuControl, SfuControlOp, SfuPermissionUpdate};
use crate::app::sfu::{room_admin_token, SfuConfig};
use crate::db::now_secs;
use crate::messages::sfu as msg;

const REVOKE_TIMEOUT: Duration = Duration::from_secs(3);
const WORKER_CONCURRENCY: usize = 4;
const MAX_QUEUE_LEN: usize = 256;
const MAX_RETRIES: u32 = 3;
const CIRCUIT_OPEN_SECS: u64 = 5;

fn shared_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let built = reqwest::Client::builder()
        .timeout(REVOKE_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = CLIENT.set(built);
    CLIENT
        .get()
        .ok_or_else(|| msg::CLIENT_UNAVAILABLE.to_string())
}

async fn post_twirp(cfg: &SfuConfig, method: &str, body: String) -> Result<(), String> {
    let url = format!("{}/twirp/livekit.RoomService/{method}", cfg.api_url);
    let admin = room_admin_token(cfg, now_secs());
    let client = shared_client()?;
    let resp = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {admin}"))
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(msg::room_service_http_status(resp.status().as_u16()))
    }
}

/// Immediately revoke one participant via LiveKit Room Service
/// `RemoveParticipant`. Best-effort network call bounded to 3 s.
pub async fn revoke_participant(cfg: &SfuConfig, room: &str, identity: &str) -> Result<(), String> {
    let body = serde_json::json!({"room": room, "identity": identity}).to_string();
    post_twirp(cfg, "RemoveParticipant", body).await
}

/// Update one LiveKit participant's publish permissions in place without
/// rotating identity or dropping the active call. Camera is always disallowed.
pub async fn update_participant_permissions(
    cfg: &SfuConfig,
    update: &SfuPermissionUpdate,
) -> Result<(), String> {
    let sources: Vec<&str> = if update.can_publish {
        update
            .can_publish_sources
            .iter()
            .map(String::as_str)
            .filter(|s| matches!(*s, "microphone" | "screen_share" | "screen_share_audio"))
            .collect()
    } else {
        Vec::new()
    };
    let body = serde_json::json!({
        "room": update.room,
        "identity": update.identity,
        "permission": {
            "canSubscribe": update.can_subscribe,
            "canPublish": update.can_publish,
            "canPublishSources": sources,
        }
    })
    .to_string();
    post_twirp(cfg, "UpdateParticipant", body).await
}

/// Revoke several participants sequentially on one background task.
pub async fn revoke_participants(cfg: SfuConfig, targets: Vec<(String, String)>) {
    for (room, identity) in targets {
        if let Err(err) = revoke_participant(&cfg, &room, &identity).await {
            tracing::warn!(%room, %err, "sfu participant revocation failed");
        } else {
            tracing::info!(%room, "sfu participant revoked");
        }
    }
}

#[derive(Default)]
struct SfuQueueState {
    order: VecDeque<(String, String)>,
    pending: HashMap<(String, String), (SfuControlOp, u32)>,
    consecutive_failures: u32,
    open_until: Option<Instant>,
}

/// Bounded, deduplicating async Room Service worker implementing [`SfuControl`].
#[derive(Clone)]
pub struct SfuControlWorker {
    cfg: SfuConfig,
    state: Arc<Mutex<SfuQueueState>>,
    notify: Arc<Notify>,
    sem: Arc<Semaphore>,
}

impl SfuControlWorker {
    pub fn spawn(cfg: SfuConfig) -> Self {
        let worker = Self {
            cfg,
            state: Arc::new(Mutex::new(SfuQueueState::default())),
            notify: Arc::new(Notify::new()),
            sem: Arc::new(Semaphore::new(WORKER_CONCURRENCY)),
        };
        let runner = worker.clone();
        tokio::spawn(async move {
            runner.run_loop().await;
        });
        worker
    }

    async fn run_loop(self) {
        loop {
            let next = {
                let mut q = self
                    .state
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if let Some(until) = q.open_until {
                    if Instant::now() < until {
                        None
                    } else {
                        q.open_until = None;
                        q.order
                            .pop_front()
                            .and_then(|key| q.pending.remove(&key).map(|v| (key, v)))
                    }
                } else {
                    q.order
                        .pop_front()
                        .and_then(|key| q.pending.remove(&key).map(|v| (key, v)))
                }
            };
            let Some((key, (op, attempt))) = next else {
                let wait_open = {
                    let q = self
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    q.open_until
                        .filter(|u| *u > Instant::now())
                        .map(|u| u.duration_since(Instant::now()))
                };
                if let Some(delay) = wait_open {
                    tokio::time::sleep(delay).await;
                } else {
                    self.notify.notified().await;
                }
                continue;
            };
            let Ok(permit) = self.sem.clone().acquire_owned().await else {
                break;
            };
            let this = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let res = match &op {
                    SfuControlOp::Remove { room, identity } => {
                        revoke_participant(&this.cfg, room, identity).await
                    }
                    SfuControlOp::Update(update) => {
                        update_participant_permissions(&this.cfg, update).await
                    }
                };
                match res {
                    Ok(()) => {
                        let mut q = this
                            .state
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        q.consecutive_failures = 0;
                    }
                    Err(err) => {
                        tracing::warn!(room = %key.0, attempt, %err, "sfu control op failed");
                        let should_retry = attempt < MAX_RETRIES;
                        if should_retry {
                            let backoff_ms = 200_u64.saturating_mul(1_u64 << attempt.min(4));
                            let this_retry = this.clone();
                            tokio::spawn(async move {
                                tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                                this_retry.enqueue_with_attempt(key, op, attempt + 1);
                            });
                        }
                        let mut q = this
                            .state
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        q.consecutive_failures = q.consecutive_failures.saturating_add(1);
                        if q.consecutive_failures >= 5 {
                            q.open_until =
                                Some(Instant::now() + Duration::from_secs(CIRCUIT_OPEN_SECS));
                            q.consecutive_failures = 0;
                        }
                    }
                }
            });
        }
    }

    fn enqueue_with_attempt(&self, key: (String, String), op: SfuControlOp, attempt: u32) {
        let mut q = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let is_new = !q.pending.contains_key(&key);
        if is_new && q.pending.len() >= MAX_QUEUE_LEN {
            if let Some(evicted) = q.order.pop_front() {
                q.pending.remove(&evicted);
            }
        }
        // `Remove` dominates any earlier `Update` for the same participant.
        let merged = match (q.pending.get(&key), &op) {
            (Some((SfuControlOp::Remove { .. }, _)), SfuControlOp::Update(_)) => return,
            _ => op,
        };
        q.pending.insert(key.clone(), (merged, attempt));
        if is_new {
            q.order.push_back(key);
        }
        self.notify.notify_one();
    }
}

impl SfuControl for SfuControlWorker {
    fn enqueue(&self, op: SfuControlOp) {
        let key = match &op {
            SfuControlOp::Remove { room, identity } => (room.clone(), identity.clone()),
            SfuControlOp::Update(u) => (u.room.clone(), u.identity.clone()),
        };
        self.enqueue_with_attempt(key, op, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn cfg(api_url: String) -> SfuConfig {
        SfuConfig {
            url: "wss://sfu.example.test".into(),
            api_url,
            api_key: "lk-key".into(),
            api_secret: "super-secret-value".into(),
            ttl_seconds: 300,
            opt_in_scopes: vec![],
        }
    }

    #[tokio::test]
    async fn revocation_calls_livekit_room_service_remove_participant() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                .await
                .unwrap();
            req
        });
        let cfg = cfg(format!("http://127.0.0.1:{port}"));
        revoke_participant(&cfg, "voffice-v1:region:large1", "p_1#abcd")
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /twirp/livekit.RoomService/RemoveParticipant HTTP/1.1"));
        assert!(req.to_lowercase().contains("authorization: bearer ey"));
        assert!(req.contains("\"room\":\"voffice-v1:region:large1\""));
        assert!(req.contains("\"identity\":\"p_1#abcd\""));
    }

    #[tokio::test]
    async fn update_participant_filters_out_camera_sources() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                .await
                .unwrap();
            req
        });
        let cfg = cfg(format!("http://127.0.0.1:{port}"));
        update_participant_permissions(
            &cfg,
            &SfuPermissionUpdate {
                room: "voffice-v1:region:large1".into(),
                identity: "p_1#abcd".into(),
                can_publish: true,
                can_subscribe: true,
                can_publish_sources: vec!["microphone".into(), "camera".into()],
            },
        )
        .await
        .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /twirp/livekit.RoomService/UpdateParticipant HTTP/1.1"));
        assert!(req.contains("\"microphone\""));
        assert!(!req.contains("\"camera\""));
    }
}
