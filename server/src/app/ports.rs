//! Transport-free application ports and multi-Space / Region-topic primitives.
//!
//! All coordinates, Redis keys, object-store prefixes, event-bus subjects, and
//! SFU room names carry an explicit `SpaceId` so the deployment runs one very
//! large Space today and can host multiple Spaces/teams later without a
//! contract or domain rewrite.

use std::future::Future;
use std::pin::Pin;

use serde::{Deserialize, Serialize};

use crate::persistence::{BanRow, ClaimRow, SPACE_ID};
use crate::protocol::{AttachmentWire, PodDecorDoc};

/// Boxed `Send` future alias used in app ports without pulling in `async-trait`.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Explicit tenant/Space identifier (defaults to the single-Space sentinel).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct SpaceId(pub String);

impl SpaceId {
    pub fn new(id: impl Into<String>) -> Self {
        let s = id.into();
        if s.is_empty() {
            Self(SPACE_ID.to_string())
        } else {
            Self(s)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Default for SpaceId {
    fn default() -> Self {
        Self(SPACE_ID.to_string())
    }
}

impl std::fmt::Display for SpaceId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Canonical Pub/Sub / gateway subscription subjects for one Space.
/// Walled Regions have zero cross-Region proximity links, so Region subjects
/// form natural shard boundaries for a very large Space.
pub struct SpaceTopics;

impl SpaceTopics {
    pub fn control(space_id: &SpaceId) -> String {
        format!("space:{}:control", space_id.as_str())
    }

    pub fn region(space_id: &SpaceId, region_id: &str) -> String {
        format!("space:{}:region:{region_id}", space_id.as_str())
    }

    pub fn floor_cell(space_id: &SpaceId, cx: i32, cy: i32) -> String {
        format!("space:{}:cell:{cx}:{cy}", space_id.as_str())
    }

    pub fn user(space_id: &SpaceId, username: &str) -> String {
        format!("space:{}:user:{username}", space_id.as_str())
    }
}

/// Public blob metadata returned by [`BlobStore`] operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlobMeta {
    pub key: String,
    pub size: u64,
    pub content_type: String,
}

/// Short-lived direct-upload target minted by cloud [`BlobStore`] backends.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PresignedUpload {
    pub url: String,
    pub method: String,
    pub expires_at: u64,
    pub content_type: String,
    pub max_bytes: usize,
}

/// Short-lived direct-download URL minted after ACL verification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PresignedDownload {
    pub url: String,
    pub expires_at: u64,
}

/// Error returned by [`BlobStore`] adapters.
#[derive(Debug, Clone)]
pub enum BlobError {
    NotFound,
    TooLarge,
    Unsupported(String),
    Io(String),
}

impl std::fmt::Display for BlobError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => f.write_str("blob not found"),
            Self::TooLarge => f.write_str("blob exceeds size limit"),
            Self::Unsupported(m) => write!(f, "unsupported blob operation: {m}"),
            Self::Io(m) => write!(f, "blob storage error: {m}"),
        }
    }
}

impl std::error::Error for BlobError {}

/// Async object-storage port backing persisted chat attachments (local disk
/// content-addressed store by default; S3/R2/MinIO when configured).
pub trait BlobStore: Send + Sync {
    fn backend_name(&self) -> &'static str;

    fn supports_presign(&self) -> bool {
        false
    }

    fn put<'a>(
        &'a self,
        key: &'a str,
        bytes: Vec<u8>,
        content_type: &'a str,
    ) -> BoxFuture<'a, Result<(), BlobError>>;

    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>>;

    /// Fetch an inclusive byte prefix (`0..max_bytes`) for header/magic checks.
    fn get_prefix<'a>(
        &'a self,
        key: &'a str,
        max_bytes: usize,
    ) -> BoxFuture<'a, Result<Option<Vec<u8>>, BlobError>> {
        Box::pin(async move {
            let Some(mut data) = self.get(key).await? else {
                return Ok(None);
            };
            if data.len() > max_bytes {
                data.truncate(max_bytes);
            }
            Ok(Some(data))
        })
    }

    fn head<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<BlobMeta>, BlobError>>;

    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<(), BlobError>>;

    fn presign_put<'a>(
        &'a self,
        _key: &'a str,
        _content_type: &'a str,
        _max_bytes: usize,
        _ttl_secs: u64,
    ) -> BoxFuture<'a, Result<PresignedUpload, BlobError>> {
        Box::pin(async { Err(BlobError::Unsupported("presign_put".into())) })
    }

    fn presign_get<'a>(
        &'a self,
        _key: &'a str,
        _content_type: &'a str,
        _ttl_secs: u64,
    ) -> BoxFuture<'a, Result<PresignedDownload, BlobError>> {
        Box::pin(async { Err(BlobError::Unsupported("presign_get".into())) })
    }
}

/// Cross-node invalidation and live fan-out events.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SpaceEvent {
    SessionRevoked {
        sid_hash: String,
    },
    UserSessionsRevoked {
        username: String,
    },
    BanChanged {
        space_id: String,
        username: String,
        banned: bool,
        #[serde(default)]
        row: Option<BanRow>,
    },
    RoleChanged {
        space_id: String,
        username: String,
        is_moderator: bool,
    },
    ClaimChanged {
        space_id: String,
        region_id: String,
        #[serde(default)]
        row: Option<ClaimRow>,
    },
    PodDecorChanged {
        space_id: String,
        region_id: String,
        rev: u64,
        #[serde(default)]
        decor: Option<PodDecorDoc>,
    },
    MapPublished {
        space_id: String,
        map_id: String,
        rev: u32,
    },
    EphemeralCleared {
        space_id: String,
        room: String,
    },
    OfflineWhisperQueued {
        space_id: String,
        username: String,
    },
    RestrictionChanged {
        space_id: String,
        username: String,
        muted: bool,
        timeout_until_epoch_ms: u64,
    },
}

/// Transport-neutral event bus connecting HTTP replicas, WS gateways, and Space
/// coordinators (`LocalEventBus` single-node, `RedisEventBus` multi-node).
pub trait EventBus: Send + Sync {
    fn publish(&self, event: SpaceEvent);
    fn subscribe(&self) -> tokio::sync::broadcast::Receiver<SpaceEvent>;
}

/// One queued offline whisper entry stored in [`WhisperInboxStore`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OfflineWhisperItem {
    pub id: String,
    pub from_username: String,
    pub from_name: String,
    pub from_hue: String,
    pub text: String,
    pub sent_at: u64,
    pub ts: u64,
    #[serde(default)]
    pub group_id: String,
    #[serde(default)]
    pub members: Vec<String>,
    #[serde(default)]
    pub reply_to: String,
    #[serde(default)]
    pub attachment: Option<AttachmentWire>,
}

/// Bounded TTL inbox for whispers sent while a recipient is offline.
pub trait WhisperInboxStore: Send + Sync {
    fn enqueue(
        &self,
        space_id: &str,
        recipient: &str,
        item: OfflineWhisperItem,
        now_ms: u64,
    ) -> bool;

    fn drain(&self, space_id: &str, recipient: &str, now_ms: u64) -> Vec<OfflineWhisperItem>;

    fn total_len(&self, space_id: &str, now_ms: u64) -> usize;

    fn backend_name(&self) -> &'static str;
}

/// In-place LiveKit participant permission update (no identity rotation).
#[derive(Debug, Clone)]
pub struct SfuPermissionUpdate {
    pub room: String,
    pub identity: String,
    pub can_publish: bool,
    pub can_subscribe: bool,
    pub can_publish_sources: Vec<String>,
}

/// Control-plane operations issued by a Space coordinator against the SFU.
#[derive(Debug, Clone)]
pub enum SfuControlOp {
    Remove { room: String, identity: String },
    Update(SfuPermissionUpdate),
}

/// Transport-neutral SFU control adapter installed by `infra::sfu`.
pub trait SfuControl: Send + Sync {
    fn enqueue(&self, op: SfuControlOp);
}

/// Shared seam envelope between a thin WS Gateway session and a Space/Region
/// coordinator. Keeping commands and delivery scopes explicit allows splitting
/// WS gateways onto separate processes without touching Space domain logic.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GatewayEnvelope {
    pub space_id: String,
    pub topic: String,
    pub payload_json: String,
}
