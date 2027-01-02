//! Event bus adapters implementing [`crate::app::ports::EventBus`].
//!
//! `LocalEventBus` broadcasts inside one process via `tokio::sync::broadcast`
//! (zero serialization overhead). `RedisEventBus` fans events across replicas
//! over async TLS-capable Redis/Valkey Pub/Sub and triggers a reconciliation
//! hook whenever the subscriber reconnects after a disconnect.

use std::sync::Arc;

use tokio::sync::broadcast;

use crate::app::ports::{EventBus, SpaceEvent};

const LOCAL_BUS_CAPACITY: usize = 1024;

/// Single-process event bus (default zero-infra adapter).
#[derive(Clone)]
pub struct LocalEventBus {
    tx: broadcast::Sender<SpaceEvent>,
}

impl Default for LocalEventBus {
    fn default() -> Self {
        Self::new(LOCAL_BUS_CAPACITY)
    }
}

impl LocalEventBus {
    pub fn new(capacity: usize) -> Self {
        let (tx, _) = broadcast::channel(capacity.max(16));
        Self { tx }
    }
}

impl EventBus for LocalEventBus {
    fn publish(&self, event: SpaceEvent) {
        let _ = self.tx.send(event);
    }

    fn subscribe(&self) -> broadcast::Receiver<SpaceEvent> {
        self.tx.subscribe()
    }
}

/// Cross-node event bus backed by async TLS-capable Redis/Valkey Pub/Sub.
/// Events are echoed into the local broadcast channel immediately AND
/// published to Redis; remote messages arriving on the Pub/Sub task are
/// forwarded to local subscribers without looping back (filtered by node id).
#[derive(Clone)]
pub struct RedisEventBus {
    local: broadcast::Sender<SpaceEvent>,
    client: crate::app::redis_async::AsyncRedisClient,
    channel: String,
    node_id: String,
    publish_permits: Arc<tokio::sync::Semaphore>,
}

const REDIS_PUBLISH_MAX_IN_FLIGHT: usize = 64;

#[derive(serde::Serialize, serde::Deserialize)]
struct BusEnvelope {
    origin: String,
    event: SpaceEvent,
}

impl RedisEventBus {
    pub fn new(
        client: crate::app::redis_async::AsyncRedisClient,
        channel_suffix: &str,
        capacity: usize,
    ) -> Self {
        let (local, _) = broadcast::channel(capacity.max(16));
        Self {
            local,
            channel: client.key(channel_suffix),
            client,
            node_id: crate::session::new_id(),
            publish_permits: Arc::new(tokio::sync::Semaphore::new(REDIS_PUBLISH_MAX_IN_FLIGHT)),
        }
    }

    /// Spawn the background Pub/Sub subscriber task. Calls `on_reconnect`
    /// whenever the connection is re-established after a drop so consumers can
    /// reconcile authoritative SQL state for any events missed while offline.
    pub fn spawn_subscriber<F>(&self, on_reconnect: F) -> tokio::task::JoinHandle<()>
    where
        F: Fn() + Send + Sync + 'static,
    {
        let client = self.client.clone();
        let channel = self.channel.clone();
        let local = self.local.clone();
        let node_id = self.node_id.clone();
        let on_reconnect = Arc::new(on_reconnect);
        tokio::spawn(async move {
            let mut connected_once = false;
            loop {
                let res = client
                    .subscribe_loop(
                        std::slice::from_ref(&channel),
                        {
                            let on_reconnect = on_reconnect.clone();
                            move || {
                                if connected_once {
                                    on_reconnect();
                                }
                                connected_once = true;
                            }
                        },
                        |_, payload| {
                            if let Ok(env) = serde_json::from_slice::<BusEnvelope>(payload) {
                                if env.origin != node_id {
                                    let _ = local.send(env.event);
                                }
                            }
                        },
                    )
                    .await;
                if let Err(err) = res {
                    tracing::warn!(%err, "redis event bus disconnected; retrying in 1s");
                }
                tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            }
        })
    }
}

impl EventBus for RedisEventBus {
    fn publish(&self, event: SpaceEvent) {
        let _ = self.local.send(event.clone());
        let env = BusEnvelope {
            origin: self.node_id.clone(),
            event,
        };
        let Ok(payload) = serde_json::to_string(&env) else {
            return;
        };
        let client = self.client.clone();
        let channel = self.channel.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let Ok(permit) = self.publish_permits.clone().try_acquire_owned() else {
                tracing::debug!("redis event bus publish queue saturated; dropping remote echo");
                return;
            };
            handle.spawn(async move {
                let _permit = permit;
                if let Err(err) = client.publish(&channel, &payload).await {
                    tracing::warn!(%err, "redis event bus publish failed");
                }
            });
        }
    }

    fn subscribe(&self) -> broadcast::Receiver<SpaceEvent> {
        self.local.subscribe()
    }
}
