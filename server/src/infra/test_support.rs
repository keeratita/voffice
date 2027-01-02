//! Shared RAII test fixtures for infrastructure unit tests.

use std::path::PathBuf;
use std::sync::Arc;

use tempfile::TempDir;

use crate::accounts::AccountStore;
use crate::auth::{AppState, ReadyFlag};
use crate::config::Config;
use crate::db::Db;
use crate::limits::{AuthWorkers, LoginLimiter};
use crate::maps::MapResponseCache;
use crate::session::Store;
use crate::space::SpaceHandle;

/// Owns the temporary data directory alongside `AppState` so test files are
/// cleaned up automatically when the harness drops.
pub struct TestHarness {
    pub dir: TempDir,
    pub state: AppState,
    pub db: Option<Db>,
}

pub fn repo_root() -> PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("server crate lives under repository root")
        .to_path_buf()
}

pub fn test_cfg(data_dir: PathBuf, session_secret: &str, invite: &str) -> Arc<Config> {
    Arc::new(Config {
        port: 0,
        data_dir,
        map_file: repo_root().join("maps/office.json"),
        session_secret: session_secret.into(),
        invite: invite.into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: crate::config::TurnSettings::default(),
        limits: crate::config::ScaleLimits::default(),
    })
}

pub fn build_app_state(
    cfg: Arc<Config>,
    sessions: Store,
    accounts: AccountStore,
    space: Arc<SpaceHandle>,
) -> AppState {
    let (drain, _) = tokio::sync::watch::channel(false);
    AppState {
        space_id: space.space_id.clone(),
        sessions,
        accounts,
        ready: ReadyFlag::new(true),
        blobs: Arc::new(crate::blob::LocalFsBlobStore::new(&cfg.data_dir)),
        ephemeral: crate::app::ephemeral_store::EphemeralAttachmentStore::new(),
        bus: space.event_bus(),
        drain,
        space,
        map_cache: Arc::new(MapResponseCache::default()),
        uptime: std::time::Instant::now(),
        auth_workers: AuthWorkers::new(),
        login_limiter: LoginLimiter::new(),
        cfg,
    }
}

pub fn memory_harness(prefix: &str, session_secret: &str, invite: &str) -> TestHarness {
    let dir = tempfile::Builder::new()
        .prefix(prefix)
        .tempdir()
        .expect("tempdir");
    let cfg = test_cfg(dir.path().to_path_buf(), session_secret, invite);
    let map = Arc::new(crate::map::MapDoc::load(&cfg.map_file).expect("map loads"));
    let sessions = Store::new();
    let space = Arc::new(SpaceHandle::new(
        cfg.clone(),
        map,
        Store::new(),
        vec![],
        vec![],
    ));
    let accounts = AccountStore::load(&cfg.data_dir).expect("accounts load");
    accounts.ensure_env_invite(invite).expect("env invite");
    let state = build_app_state(cfg, sessions, accounts, space);
    TestHarness {
        dir,
        state,
        db: None,
    }
}

pub fn persistent_harness(prefix: &str, session_secret: &str, invite: &str) -> TestHarness {
    let dir = tempfile::Builder::new()
        .prefix(prefix)
        .tempdir()
        .expect("tempdir");
    let cfg = test_cfg(dir.path().to_path_buf(), session_secret, invite);
    let db = Db::open(&cfg.data_dir).expect("db opens");
    let sessions = Store::from_db(db.clone());
    let accounts = AccountStore::from_db(db.clone());
    accounts.ensure_env_invite(invite).expect("env invite");
    let map = Arc::new(crate::map::load_and_audit(&cfg.map_file).expect("map audits"));
    let space = Arc::new(SpaceHandle::with_db(
        cfg.clone(),
        map,
        sessions.clone(),
        vec![],
        vec![],
        db.clone(),
    ));
    let state = build_app_state(cfg, sessions, accounts, space);
    TestHarness {
        dir,
        state,
        db: Some(db),
    }
}
