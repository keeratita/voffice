//! vOffice server entry: one binary serves the client, auth and WebSocket
//! traffic on one port. Configuration is fail-fast, the map is audited at boot
//! (refusing to start on a geometry violation), auth flows are session-aware,
//! WebSocket upgrades are Origin-checked, health endpoints are exposed, and
//! static client/fonts are embedded. The space actor runs on its 20 Hz tick.

use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use axum::extract::State;
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post, put};
use axum::{Json, Router};
#[cfg(feature = "embed-assets")]
use rust_embed::RustEmbed;
use serde_json::json;
use tower_http::trace::TraceLayer;

use voffice_server::accounts::{
    normalize_email, normalize_username, validate_password, AccountStore,
};
use voffice_server::attachments;
use voffice_server::auth;
use voffice_server::auth::{AppState, ReadyFlag};
use voffice_server::blob;
use voffice_server::config;
use voffice_server::config::Config;
use voffice_server::db::Db;
use voffice_server::ephemeral_store::EphemeralAttachmentStore;
use voffice_server::event_bus::{LocalEventBus, RedisEventBus};
use voffice_server::invites;
use voffice_server::map;
use voffice_server::members;
use voffice_server::messages::*;
use voffice_server::persistence;
use voffice_server::ports::{EventBus, SpaceId, WhisperInboxStore};
use voffice_server::redis_async::{AsyncRedisClient, AsyncRedisSettings};
use voffice_server::session::Store;
use voffice_server::space;
use voffice_server::space::SpaceHandle;
use voffice_server::whisper_store::{InMemoryWhisperInbox, RedisWhisperInbox};
use voffice_server::ws;

#[cfg(feature = "embed-assets")]
#[derive(RustEmbed)]
#[folder = "../client/dist/"]
struct Dist;

#[cfg(feature = "embed-assets")]
#[derive(RustEmbed)]
#[folder = "../assets/fonts/"]
struct Fonts;

#[cfg(feature = "embed-assets")]
const MIME: [(&str, &str); 9] = [
    ("html", "text/html; charset=utf-8"),
    ("css", "text/css"),
    ("js", "text/javascript"),
    ("svg", "image/svg+xml"),
    ("png", "image/png"),
    ("woff2", "font/woff2"),
    ("woff", "font/woff"),
    ("otf", "font/otf"),
    ("ttf", "font/ttf"),
];

#[cfg(feature = "embed-assets")]
fn content_type(path: &str) -> &'static str {
    let ext = path.rsplit('.').next().unwrap_or("");
    MIME.iter()
        .find(|(e, _)| *e == ext)
        .map(|(_, m)| *m)
        .unwrap_or("application/octet-stream")
}

#[cfg(feature = "embed-assets")]
fn embedded_bytes(data: std::borrow::Cow<'static, [u8]>) -> axum::body::Bytes {
    match data {
        std::borrow::Cow::Borrowed(slice) => axum::body::Bytes::from_static(slice),
        std::borrow::Cow::Owned(vec) => axum::body::Bytes::from(vec),
    }
}

#[cfg(feature = "embed-assets")]
fn static_cache_control(served_name: &str) -> &'static str {
    if served_name == "index.html" || served_name.ends_with("manifest.json") {
        return "no-cache";
    }
    // Root-level Angular build outputs carry content hashes (e.g. main-HASH.js).
    if !served_name.contains('/') {
        if let Some(stem) = served_name
            .strip_suffix(".js")
            .or_else(|| served_name.strip_suffix(".css"))
        {
            if let Some((_, hash)) = stem.rsplit_once('-') {
                if hash.len() >= 8 && hash.bytes().all(|b| b.is_ascii_alphanumeric()) {
                    return "public, max-age=31536000, immutable";
                }
            }
        }
    }
    "public, max-age=3600"
}

#[cfg(feature = "embed-assets")]
async fn static_file(path: Option<axum::extract::Path<String>>) -> impl IntoResponse {
    let name = match path {
        Some(p) => p.0.trim_start_matches('/').to_string(),
        None => "index.html".to_string(),
    };
    // /assets/{*path} strips the prefix but rust-embed keys include it — try
    // the raw name first, then the prefixed key, then the SPA fallback.
    let (served_name, file) = if let Some(f) = Dist::get(&name) {
        (name.as_str(), Some(f))
    } else if let Some(f) = Dist::get(&format!("assets/{name}")) {
        (name.as_str(), Some(f))
    } else {
        ("index.html", Dist::get("index.html"))
    };
    match file {
        Some(f) => (
            StatusCode::OK,
            [
                (
                    axum::http::header::CONTENT_TYPE,
                    // Content type comes from the actual embedded key (an SPA
                    // fallback is HTML, not the missing extension's MIME).
                    content_type(if served_name == "index.html" && name != "index.html" {
                        "index.html"
                    } else {
                        &name
                    }),
                ),
                (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (
                    axum::http::header::CACHE_CONTROL,
                    static_cache_control(if served_name == "index.html" && name != "index.html" {
                        "index.html"
                    } else {
                        &name
                    }),
                ),
            ],
            embedded_bytes(f.data),
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response(),
    }
}

#[cfg(not(feature = "embed-assets"))]
async fn static_file(_path: Option<axum::extract::Path<String>>) -> impl IntoResponse {
    (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response()
}

#[cfg(feature = "embed-assets")]
async fn static_index() -> impl IntoResponse {
    static_file(None).await
}

#[cfg(not(feature = "embed-assets"))]
async fn static_index() -> impl IntoResponse {
    (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response()
}

/// Any unmatched path (e.g. the Angular builder's root-level hashed
/// `main-*.js` / `styles-*.css` chunks) is served from the embedded dist.
async fn static_fallback(uri: axum::http::Uri) -> impl IntoResponse {
    static_file(Some(axum::extract::Path(
        uri.path().trim_start_matches('/').to_string(),
    )))
    .await
}

#[cfg(feature = "embed-assets")]
async fn font_file(axum::extract::Path(path): axum::extract::Path<String>) -> impl IntoResponse {
    match Fonts::get(&path) {
        Some(f) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, content_type(&path)),
                (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (axum::http::header::CACHE_CONTROL, "public, max-age=604800"),
            ],
            embedded_bytes(f.data),
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response(),
    }
}

#[cfg(not(feature = "embed-assets"))]
async fn font_file(axum::extract::Path(_path): axum::extract::Path<String>) -> impl IntoResponse {
    (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response()
}

async fn healthz() -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(json!({ "status": "ok", "version": env!("VOFFICE_VERSION") })),
    )
}

fn metrics_body(state: &AppState) -> String {
    // the cursor = presence pushes + one per elapsed second — the render
    // amplitude used by performance sanity checks
    let cursor = state
        .space
        .metrics
        .presence_pushes
        .load(std::sync::atomic::Ordering::Relaxed)
        + state.uptime.elapsed().as_secs();
    state.space.metrics.snapshot(cursor)
}

async fn metricsz(State(state): State<AppState>) -> impl IntoResponse {
    (StatusCode::OK, metrics_body(&state))
}

async fn readyz(State(state): State<AppState>) -> impl IntoResponse {
    if state.ready.ok() {
        (StatusCode::OK, Json(json!({ "status": "ok" })))
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "not_ready" })),
        )
    }
}

fn app(state: AppState) -> Router {
    let probes = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz))
        .route("/metrics", get(metricsz));
    let traced = Router::new()
        .route("/", get(static_file))
        .route("/assets/{*path}", get(static_file))
        .route("/fonts/{*path}", get(font_file))
        .route("/maps/{*path}", get(voffice_server::maps::map_file_route))
        .route("/admin/maps", get(voffice_server::maps::list_maps))
        .route("/admin/maps/{id}", get(voffice_server::maps::get_map))
        .route(
            "/admin/maps/{id}/validate",
            post(voffice_server::maps::validate_map),
        )
        .route(
            "/admin/maps/{id}/publish",
            put(voffice_server::maps::publish_map),
        )
        .route_layer(axum::extract::DefaultBodyLimit::max(
            voffice_server::maps::MAX_SPEC_BYTES + 8192,
        ))
        .route("/signout", post(auth::signout))
        .route("/signup", post(auth::signup_http))
        .route("/login", post(auth::login_http))
        .route(
            "/verify-email",
            get(static_index).post(auth::verify_email_http),
        )
        .route("/resend-verification", post(auth::resend_verification_http))
        .route(
            "/guest/{token}",
            get(voffice_server::guest::redeem_guest_pass),
        )
        .route("/me", get(auth::me))
        .route("/me/name", post(auth::me_name))
        .route("/me/password", post(auth::me_password))
        .route("/me/email", post(auth::me_email))
        .route(
            "/admin/accounts/{username}/reset-token",
            post(voffice_server::reset::create_reset_token),
        )
        .route("/reset-password", post(voffice_server::reset::redeem_reset))
        .route(
            "/forgot-password",
            post(voffice_server::reset::forgot_password),
        )
        .route("/members", get(members::list_members))
        .route(
            "/bookings",
            get(voffice_server::bookings::list_bookings)
                .post(voffice_server::bookings::create_booking),
        )
        .route(
            "/bookings/{tail}",
            get(voffice_server::bookings::booking_ics)
                .delete(voffice_server::bookings::cancel_booking),
        )
        .route(
            "/attachments",
            post(attachments::upload_attachment).layer(axum::extract::DefaultBodyLimit::max(
                voffice_server::db::ATTACHMENT_MAX_BYTES + 4096,
            )),
        )
        .route(
            "/attachments/presign",
            post(attachments::presign_attachment),
        )
        .route(
            "/attachments/{id}/commit",
            post(attachments::commit_attachment),
        )
        .route("/attachments/{id}", get(attachments::get_attachment))
        .route("/rtc/config", get(voffice_server::rtc::rtc_config))
        .route(
            "/admin/invites",
            get(invites::list_invites).post(invites::create_invite),
        )
        .route("/admin/invites/{id}/revoke", post(invites::revoke_invite))
        .route("/admin/invites/{id}/usage", get(invites::invite_usage))
        .route(
            "/ws",
            get(ws::ws_handler).layer(axum::middleware::from_fn_with_state(
                state.clone(),
                ws::ws_guard,
            )),
        )
        .layer(TraceLayer::new_for_http())
        .fallback(static_fallback);
    traced
        .merge(probes)
        .route_layer(axum::middleware::from_fn(
            voffice_server::http_gzip::api_gzip,
        ))
        .layer(axum::middleware::from_fn(security_headers))
        .with_state(state)
}

/// Same-origin microphone and screen-capture permissions are required on
/// every document (including the SPA fallback) so mobile browsers can prompt
/// for voice and presentation; camera capture stays denied everywhere.
const PERMISSIONS_POLICY: &str = "camera=(), microphone=(self), display-capture=(self)";

async fn security_headers(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let mut resp = next.run(req).await;
    resp.headers_mut().insert(
        axum::http::header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    resp.headers_mut().insert(
        HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static(PERMISSIONS_POLICY),
    );
    resp
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "voffice_server=info,tower_http=info".into()),
        )
        .init();

    let cfg = Arc::new(Config::from_env()?);
    config::ensure_data_dir(&cfg)?;

    // `seed-admin` — the manual admin seeding command (documented in the
    // README): upserts the admin account and exits, no server started.
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("seed-admin") {
        return seed_admin_cli(&cfg, &args[1..]);
    }

    let db_settings = voffice_server::config::database_settings_from_env()?;
    let redis_settings = voffice_server::config::redis_settings_from_env()?;
    if redis_settings.is_some() {
        voffice_server::config::validate_redis_session_secret()?;
    }
    let db = Db::open_from_settings(&cfg.data_dir, cfg.limits.db_config(), &db_settings)?;
    let redis = match redis_settings {
        Some(settings) => {
            let client = voffice_server::redis::RedisClient::connect(&settings)?;
            let cleared = client.clear_session_cache()?;
            if cleared > 0 {
                tracing::info!(cleared, "cleared stale redis session-cache entries at boot");
            }
            Some(client)
        }
        None => None,
    };
    tracing::info!(
        backend = %db.backend(),
        redis_cache = redis.is_some(),
        "database ready"
    );
    let stored = persistence::Stores {
        bans: db.load_bans()?,
        claims: db.load_claims()?,
    };
    let accounts = AccountStore::from_db(db.clone());
    accounts
        .ensure_env_invite(&cfg.invite)
        .map_err(|e| anyhow::anyhow!(e))?;
    // first-boot seeding: when no admin account exists yet and the operator
    // provided VOFFICE_ADMIN_USER / VOFFICE_ADMIN_PASSWORD, validate + normalize
    // exactly like signup/seed-admin so the seeded login always matches.
    if !accounts.has_admin() {
        if seed_admin_from_env(&cfg, &accounts)? {
            tracing::info!("seeded the first admin account from env");
        } else {
            tracing::warn!(
                "no admin account yet — set VOFFICE_ADMIN_USER + VOFFICE_ADMIN_PASSWORD \
                 (or run `seed-admin`) to create one"
            );
        }
    }
    tracing::info!(
        bans = stored.bans.len(),
        claims = stored.claims.len(),
        accounts = accounts.count(),
        "stores loaded"
    );

    let (map, map_id, map_rev, fixtures_json) = load_boot_map(&cfg, &db)?;

    let sessions = match redis.as_ref() {
        Some(client) => {
            Store::from_db_with_redis(db.clone(), client.clone(), cfg.session_secret.as_bytes())
        }
        None => Store::from_db(db.clone()),
    };
    let ready = ReadyFlag::new(false);
    let space_id = SpaceId::new(
        std::env::var("VOFFICE_SPACE_ID").unwrap_or_else(|_| persistence::SPACE_ID.to_string()),
    );
    let blobs = blob::blob_store_from_env(&cfg.data_dir).map_err(|e| anyhow::anyhow!(e))?;
    tracing::info!(blob_backend = blobs.backend_name(), space_id = %space_id, "blob store ready");
    let ephemeral_store = EphemeralAttachmentStore::new();
    let async_redis = match std::env::var("VOFFICE_REDIS_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        Some(url) => {
            let prefix = std::env::var("VOFFICE_REDIS_PREFIX").unwrap_or_default();
            match AsyncRedisSettings::parse(&url, &prefix) {
                Ok(settings) => Some(AsyncRedisClient::new(settings)),
                Err(e) => {
                    tracing::warn!(err = %e, "async redis disabled; using local adapters");
                    None
                }
            }
        }
        None => None,
    };
    let bus: Arc<dyn EventBus> = match async_redis.clone() {
        Some(client) => {
            let rbus = RedisEventBus::new(client, "events", 1024);
            let _sub = rbus.spawn_subscriber(|| {
                tracing::info!(
                    "redis event bus reconnected; authoritative reconciliation scheduled"
                );
            });
            Arc::new(rbus)
        }
        None => Arc::new(LocalEventBus::default()),
    };
    let whisper_inbox: Arc<dyn WhisperInboxStore> = match async_redis {
        Some(client) => Arc::new(RedisWhisperInbox::new(client)),
        None => Arc::new(InMemoryWhisperInbox::new()),
    };
    let sfu_cfg = voffice_server::sfu::SfuConfig::from_env();
    // The Space actor owns the live tables from the loaded stores.
    let space = Arc::new(SpaceHandle::with_services(
        space_id.clone(),
        cfg.clone(),
        map,
        Some(&fixtures_json),
        sessions.clone(),
        stored.claims.clone(),
        stored.bans.clone(),
        db.clone(),
        ephemeral_store.clone(),
        whisper_inbox,
        bus.clone(),
        sfu_cfg.clone(),
    ));
    space.set_map_revision(&map_id, map_rev);
    if let Some(cfg) = sfu_cfg {
        let worker = voffice_server::infra::sfu::SfuControlWorker::spawn(cfg);
        space.set_sfu_control(Arc::new(worker));
    }
    space.set_sfu_revoker(std::sync::Arc::new(|cfg, targets| {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                voffice_server::infra::sfu::revoke_participants(cfg, targets).await;
            });
        }
    }));
    spawn_tick(space.clone());
    tokio::spawn(voffice_server::bookings::sweep_loop(
        db.clone(),
        space.clone(),
    ));
    let map_cache = Arc::new(voffice_server::maps::MapResponseCache::default());
    voffice_server::maps::prime_active_cache(&map_cache, &db);
    let (drain_tx, _) = tokio::sync::watch::channel(false);
    let router = app(AppState {
        cfg: cfg.clone(),
        space_id,
        sessions,
        accounts,
        ready: ready.clone(),
        space: space.clone(),
        blobs,
        ephemeral: ephemeral_store,
        bus,
        drain: drain_tx.clone(),
        map_cache,
        uptime: std::time::Instant::now(),
        auth_workers: voffice_server::limits::AuthWorkers::with_permits(cfg.limits.auth_workers),
        login_limiter: match redis {
            Some(client) => voffice_server::limits::LoginLimiter::with_redis(client),
            None => voffice_server::limits::LoginLimiter::new(),
        },
    });

    let bind_ip = config::bind_addr_from_env()?;
    let addr = std::net::SocketAddr::from((bind_ip, cfg.port));
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("bind {addr}"))?;
    ready.set(true); // stores loaded, map audited, listening
    tracing::info!(%addr, "listening — one binary, one Space");
    let drain_ready = ready.clone();
    let drain_signal_tx = drain_tx.clone();
    let graceful = async move {
        shutdown_signal().await;
        // Stop readiness and notify live WS clients with jittered reconnect bounds before exit.
        drain_ready.set(false);
        let _ = drain_signal_tx.send(true);
    };
    let serve = axum::serve(listener, router).with_graceful_shutdown(graceful);
    let drain = async {
        shutdown_signal().await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    };
    let result = tokio::select! {
        r = serve => r,
        _ = drain => Ok(()),
    };
    result?;
    // graceful shutdown: drain pending persistence writes before exit
    // (a ban/claim made right before a restart must survive)
    space.flush().await;
    Ok(())
}

/// Boot map loader: active SQL-store map row (audited per profile) or
/// first-boot seed revision 1 from the static `--map`/`maps` files.
fn load_boot_map(cfg: &Config, db: &Db) -> anyhow::Result<(Arc<map::MapDoc>, String, u32, String)> {
    let loaded = {
        if let Some(row) = db.load_active_map()? {
            let doc: map::MapDoc = serde_json::from_str(&row.map_doc_json).map_err(|e| {
                anyhow::anyhow!(voffice_server::messages::cli::stored_map_invalid(
                    &row.map_id,
                    row.revision,
                    &e
                ))
            })?;
            let profile = if row.profile == "voffice-layout-v4" {
                map::AuditProfile::Preset
            } else {
                map::AuditProfile::Custom
            };
            map::audit_with(&doc, profile)?;
            tracing::info!(
                map_id = %row.map_id,
                revision = row.revision,
                "active map loaded from database"
            );
            (
                Arc::new(doc),
                row.map_id,
                row.revision as u32,
                row.fixtures_json,
            )
        } else {
            let doc = map::load_and_audit(&cfg.map_file)?;
            let map_dir = cfg
                .map_file
                .parent()
                .unwrap_or_else(|| std::path::Path::new("maps"));
            let map_dir_abs = if map_dir.exists() {
                map_dir.to_path_buf()
            } else {
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .map(|root| root.join(map_dir))
                    .unwrap_or_else(|| map_dir.to_path_buf())
            };
            let spec_json = ["layout-v3.json", "layout-v2.json"]
                .iter()
                .find_map(|f| std::fs::read_to_string(map_dir_abs.join(f)).ok())
                .unwrap_or_else(|| {
                    r#"{"schema":"voffice-layout/3","version":3,"meta":{"mapId":"default","revision":1,"name":"vOffice","profile":"voffice-layout-v4"},"rooms":[],"props":[]}"#.to_string()
                });
            let fixtures_json = std::fs::read_to_string(map_dir_abs.join("layout-fixtures.json"))
                .unwrap_or_else(|_| "{}".to_string());
            let map_doc_json = serde_json::to_string_pretty(&doc)?;
            let row = voffice_server::db::MapRow {
                map_id: "default".into(),
                revision: 1,
                name: "vOffice Office".into(),
                profile: "voffice-layout-v4".into(),
                spec_json,
                map_doc_json,
                fixtures_json: fixtures_json.clone(),
                is_active: true,
                updated_at: voffice_server::db::now_secs(),
                updated_by: "seed".into(),
            };
            db.save_active_map(&row)?;
            tracing::info!(r#map = %cfg.map_file.display(), "map geometry audit green (seeded database revision 1)");
            (Arc::new(doc), "default".into(), 1, fixtures_json)
        }
    };
    Ok(loaded)
}

/// Seed the first admin from `VOFFICE_ADMIN_USER` / `VOFFICE_ADMIN_PASSWORD`,
/// normalizing/validating exactly like signup so the seeded login matches.
/// Returns `Ok(true)` when a new admin was created, `Ok(false)` when one
/// already exists or the env pair is not configured.
fn seed_admin_from_env(cfg: &Config, accounts: &AccountStore) -> anyhow::Result<bool> {
    if accounts.has_admin() {
        return Ok(false);
    }
    let (Some(user), Some(pass)) = (&cfg.admin_user, &cfg.admin_password) else {
        return Ok(false);
    };
    let username = normalize_username(user).map_err(|e| anyhow::anyhow!(e))?;
    validate_password(pass).map_err(|e| anyhow::anyhow!(e))?;
    let display_name =
        voffice_server::auth::normalize_display_name(user).unwrap_or_else(|_| username.clone());
    accounts.seed_admin(&username, pass, &display_name)?;
    Ok(true)
}

/// `voffice-server seed-admin --username <u> --password <p> [--display-name <n>] [--email <e>]`
/// — upserts the admin account and exits. Documented in the README as the
/// manual seeding path (the first-boot env seeding is the automatic one).
fn seed_admin_cli(cfg: &Config, args: &[String]) -> anyhow::Result<()> {
    let mut username: Option<String> = None;
    let mut password: Option<String> = None;
    let mut display_name: Option<String> = None;
    let mut email: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--username" => {
                username = args.get(i + 1).cloned();
                i += 2;
            }
            "--password" => {
                password = args.get(i + 1).cloned();
                i += 2;
            }
            "--display-name" => {
                display_name = args.get(i + 1).cloned();
                i += 2;
            }
            "--email" => {
                email = args.get(i + 1).cloned();
                i += 2;
            }
            other => anyhow::bail!(
                "{}",
                voffice_server::messages::cli::seed_admin_unknown_arg(other)
            ),
        }
    }
    let username = username.ok_or_else(|| {
        anyhow::anyhow!(voffice_server::messages::cli::SEED_ADMIN_USERNAME_REQUIRED)
    })?;
    let password = password.ok_or_else(|| {
        anyhow::anyhow!(voffice_server::messages::cli::SEED_ADMIN_PASSWORD_REQUIRED)
    })?;
    let username = normalize_username(&username).map_err(|e| anyhow::anyhow!(e))?;
    validate_password(&password).map_err(|e| anyhow::anyhow!(e))?;
    let email = email
        .map(|e| normalize_email(&e))
        .transpose()
        .map_err(|e| anyhow::anyhow!(e))?;
    let display_name = display_name
        .map(|n| voffice_server::auth::normalize_display_name(&n))
        .transpose()
        .map_err(|e| anyhow::anyhow!(e))?
        .unwrap_or_else(|| username.clone());
    let settings = voffice_server::config::database_settings_from_env()?;
    let db = Db::open_from_settings(&cfg.data_dir, cfg.limits.db_config(), &settings)?;
    let accounts = AccountStore::from_db(db);
    accounts.seed_admin_with_email(&username, &password, &display_name, email.as_deref())?;
    tracing::info!(
        user = %voffice_server::session::mask_name(&cfg.session_secret, &username),
        "admin account seeded"
    );
    Ok(())
}

/// The 20Hz actor tick.
fn spawn_tick(space: Arc<SpaceHandle>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_millis(space::TICK_MS));
        // Skip (not Burst): a slow tick must not fire back-to-back catch-up
        // steps — the WS pump already uses Skip
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // the first tick fires immediately; commence after the first delay
        interval.tick().await;
        loop {
            interval.tick().await;
            space.tick();
        }
    });
}

async fn shutdown_signal() {
    let ctrl_c = tokio::signal::ctrl_c();
    #[cfg(unix)]
    let term = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut s) => {
                s.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = term => {},
    }
    tracing::info!("shutting down");
}

#[cfg(test)]
#[path = "main_tests.rs"]
mod tests;
