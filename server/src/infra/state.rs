//! Shared Axum HTTP/WS application state and readiness flag.

use std::sync::Arc;

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::accounts::AccountStore;
use crate::config::Config;
use crate::limits::{AuthWorkers, LoginLimiter};
use crate::session::Store;
use crate::space::SpaceHandle;

/// Shared application state injected into Axum handlers and middleware.
#[derive(Clone)]
pub struct AppState {
    pub cfg: Arc<Config>,
    pub space_id: crate::app::ports::SpaceId,
    pub sessions: Store,
    pub accounts: AccountStore,
    pub ready: ReadyFlag,
    pub space: Arc<SpaceHandle>,
    pub blobs: Arc<dyn crate::app::ports::BlobStore>,
    pub ephemeral: crate::app::ephemeral_store::EphemeralAttachmentStore,
    pub bus: Arc<dyn crate::app::ports::EventBus>,
    /// Broadcasts graceful shutdown drain so WS tasks emit `draining` + `1012`.
    pub drain: tokio::sync::watch::Sender<bool>,
    /// Infra-owned HTTP map response cache (kept out of the Space actor).
    pub map_cache: Arc<crate::maps::MapResponseCache>,
    pub uptime: std::time::Instant,
    pub auth_workers: AuthWorkers,
    pub login_limiter: LoginLimiter,
}

#[derive(Clone, Default)]
pub struct ReadyFlag(pub Arc<std::sync::atomic::AtomicBool>);

impl ReadyFlag {
    pub fn new(ok: bool) -> Self {
        ReadyFlag(Arc::new(std::sync::atomic::AtomicBool::new(ok)))
    }
    pub fn set(&self, ok: bool) {
        self.0.store(ok, std::sync::atomic::Ordering::Relaxed);
    }
    pub fn ok(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Relaxed)
    }
}

pub fn json_error(status: StatusCode, code: &str, message: Option<&str>) -> Response {
    let body = match message {
        Some(msg) => json!({ "error": code, "message": msg }),
        None => json!({ "error": code }),
    };
    (status, Json(body)).into_response()
}

pub fn no_referrer_json(payload: serde_json::Value) -> Response {
    (
        StatusCode::OK,
        [("referrer-policy", "no-referrer".to_string())],
        Json(payload),
    )
        .into_response()
}
