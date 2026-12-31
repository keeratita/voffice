//! Sign-in: the lobby is now two flows —
//! `signup` (invitation code + username + password + display name) and
//! `login` (username + password). Both mint an opaque server session with a
//! 7-day HttpOnly+Secure+SameSite=Strict cookie, id rotated at sign-in,
//! sign-out revokes server-side. Identity = the account username: bans,
//! claims, and admin powers bind to it, so renaming no longer evades them
//! and typing an admin's name grants nothing (admin = the account flag).

use std::sync::Arc;

use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cookie::time as cookie_time;
use cookie::{Cookie, SameSite};
use serde::Deserialize;
use serde_json::json;

use crate::accounts::{normalize_username, validate_password, AccountStore};
use crate::config::{Config, SESSION_COOKIE, SESSION_TTL};
use crate::limits::{AuthWorkers, LoginLimiter};
use crate::messages::*;
use crate::session::{mask_name, Session, Store};
use crate::space::SpaceHandle;

/// The single axum app state (multi-state extraction is not a thing in axum).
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

pub fn session_cookie(
    id: &str,
    secure: bool,
    max_age: Option<cookie_time::Duration>,
) -> Cookie<'static> {
    let mut c = Cookie::new(SESSION_COOKIE.to_string(), id.to_string());
    c.set_path("/");
    c.set_http_only(true);
    c.set_same_site(SameSite::Strict);
    if secure {
        c.set_secure(true);
    }
    c.set_max_age(max_age.unwrap_or(cookie_time::Duration::seconds(SESSION_TTL.as_secs() as i64)));
    c
}

pub fn read_cookie(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(axum::http::header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|part| {
            let (k, v) = part.trim().split_once('=')?;
            (k == name).then(|| v.to_string())
        })
}

pub use crate::domain::identity::normalize_display_name;

pub fn session_from_headers(state: &AppState, headers: &axum::http::HeaderMap) -> Option<Session> {
    let id = read_cookie(headers, SESSION_COOKIE)?;
    if id.is_empty() {
        return None;
    }
    let session = state.sessions.get(&id)?;
    // Defense in depth: a banned account's previously issued cookie must not
    // keep authenticating HTTP routes (ban also revokes every stored session).
    if state.space.is_banned(&session.username) {
        state.sessions.revoke(&id);
        return None;
    }
    Some(session)
}

fn mint_session(state: &AppState, account: &crate::accounts::AccountRow) -> Response {
    let is_admin = account.is_admin;
    let id = match state.sessions.create(
        &account.username,
        &account.display_name,
        &account.hue,
        is_admin,
    ) {
        Ok(id) => id,
        Err(e) => {
            tracing::error!(err = %e, "session create failed");
            return (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    let cookie = session_cookie(&id, state.cfg.https(), None);
    tracing::info!(
        name = %mask_name(&state.cfg.session_secret, &account.display_name),
        is_admin,
        "sign-in"
    );
    (
        axum::http::StatusCode::OK,
        [
            ("set-cookie", cookie.to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({
            "ok": true,
            "username": account.username,
            "name": account.display_name,
            "hue": account.hue,
            "isAdmin": is_admin,
        })),
    )
        .into_response()
}

// Lobby: signup (invite + credentials) and login (credentials).

#[derive(Debug, Deserialize)]
pub struct SignupBody {
    pub invite: String,
    pub username: String,
    pub password: String,
    #[serde(rename = "displayName")]
    pub display_name: String,
}

/// Direct test/legacy entry (no request headers → no per-IP signup throttle).
pub async fn signup(State(state): State<AppState>, Json(body): Json<SignupBody>) -> Response {
    signup_core(state, body, None).await
}

/// HTTP route entry: per-IP throttle before invite hashing/lookup and Argon2.
pub async fn signup_http(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<SignupBody>,
) -> Response {
    signup_core(state, body, Some(client_ip(&headers))).await
}

async fn signup_core(state: AppState, body: SignupBody, ip: Option<String>) -> Response {
    if let Some(ip) = &ip {
        if !state.login_limiter.allow(&format!("signup:{ip}")) {
            tracing::warn!(
                ip = %mask_name(&state.cfg.session_secret, ip),
                "signup: IP throttled"
            );
            return (
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
            )
                .into_response();
        }
    }
    // 1. the invitation code — stored hashed, validated/consumed atomically
    // with account creation below; pre-check gives the
    // same early 403 shape without burning a single-use code.
    if !state.accounts.invite_valid(&body.invite) {
        tracing::warn!("signup: invite rejected");
        return (
            axum::http::StatusCode::FORBIDDEN,
            Json(json!({ "error": ERR_INVITE_INVALID })),
        )
            .into_response();
    }

    // 2. the credentials — validated before any store write
    let username = match normalize_username(&body.username) {
        Ok(u) => u,
        Err(e) => {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_USERNAME, "message": e })),
            )
                .into_response()
        }
    };
    if let Err(e) = validate_password(&body.password) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_PASSWORD, "message": e })),
        )
            .into_response();
    }
    let name = match normalize_display_name(&body.display_name) {
        Ok(n) => n,
        Err(e) => {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_NAME, "message": e })),
            )
                .into_response()
        }
    };

    // 3. create the account off the Tokio worker threads (bounded pool);
    // username_taken → 409
    let accounts = state.accounts.clone();
    let create_user = username.clone();
    let create_pass = body.password.clone();
    let create_name = name.clone();
    let create_invite = body.invite.clone();
    let created = state
        .auth_workers
        .run(move || {
            accounts.create_with_invite(
                &create_invite,
                &create_user,
                &create_pass,
                &create_name,
                false,
            )
        })
        .await;
    let account = match created {
        Some(Ok(a)) => a,
        Some(Err(crate::accounts::AccountError::InviteInvalid)) => {
            tracing::warn!("signup: invite rejected at consume");
            return (
                axum::http::StatusCode::FORBIDDEN,
                Json(json!({ "error": ERR_INVITE_INVALID })),
            )
                .into_response();
        }
        Some(Err(crate::accounts::AccountError::Taken)) => {
            return (
                axum::http::StatusCode::CONFLICT,
                Json(json!({ "error": ERR_USERNAME_TAKEN })),
            )
                .into_response()
        }
        Some(Err(_)) | None => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_SIGNUP_FAILED })),
            )
                .into_response()
        }
    };
    tracing::info!(
        name = %mask_name(&state.cfg.session_secret, &name),
        "signup: account created"
    );
    mint_session(&state, &account)
}

#[derive(Debug, Deserialize)]
pub struct LoginBody {
    pub username: String,
    pub password: String,
}

/// Extract the client IP for aggregate login throttling. Caddy overwrites
/// X-Forwarded-For at the trusted edge; direct loopback/tests share one key.
pub fn client_ip(headers: &axum::http::HeaderMap) -> String {
    // Canonicalize the first XFF hop as an actual IP address. The server binds
    // loopback-only behind Caddy, which overwrites XFF at the trusted edge; an
    // invalid/hostile header collapses into the shared "direct" bucket instead
    // of creating arbitrary limiter keys.
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .and_then(|s| s.parse::<std::net::IpAddr>().ok())
        .map(|ip| ip.to_string())
        .unwrap_or_else(|| "direct".to_string())
}

/// Direct test/legacy entry (account throttle only; no request headers).
pub async fn login(State(state): State<AppState>, Json(body): Json<LoginBody>) -> Response {
    login_core(state, body, None, None).await
}

/// HTTP route entry: per-IP + per-account sliding-window throttle.
pub async fn login_http(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<LoginBody>,
) -> Response {
    login_core(state, body, Some(client_ip(&headers)), None).await
}

async fn login_core(
    state: AppState,
    body: LoginBody,
    ip: Option<String>,
    at: Option<u64>,
) -> Response {
    let now = at.unwrap_or_else(crate::limits::now_ms);
    // 0. bounded login throttle: per source IP first (protects Argon2 workers
    // from credential-stuffing storms), then per account.
    if let Some(ip) = &ip {
        if !state.login_limiter.allow_ip_at(ip, now) {
            tracing::warn!(
                ip = %mask_name(&state.cfg.session_secret, ip),
                "login: IP throttled"
            );
            return (
                axum::http::StatusCode::TOO_MANY_REQUESTS,
                Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
            )
                .into_response();
        }
    }
    let username = normalize_username(&body.username).unwrap_or_default();
    let throttle_key = if username.is_empty() {
        "\u{0}invalid".to_string()
    } else {
        username.clone()
    };
    if !state.login_limiter.allow_at(&throttle_key, now) {
        tracing::warn!(
            user = %mask_name(&state.cfg.session_secret, &throttle_key),
            "login: throttled"
        );
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    // 1. credentials — one error for unknown user and wrong password;
    // Argon2 runs in the bounded blocking pool with dummy-hash timing parity.
    let accounts = state.accounts.clone();
    let check_user = username.clone();
    let check_pass = body.password.clone();
    let verified = state
        .auth_workers
        .run(move || accounts.verify(&check_user, &check_pass))
        .await;
    let account = match verified {
        Some(Some(account)) => account,
        Some(None) => {
            tracing::warn!(
                user = %mask_name(&state.cfg.session_secret, &username),
                "login: credentials rejected"
            );
            return (
                axum::http::StatusCode::UNAUTHORIZED,
                Json(json!({ "error": ERR_BAD_CREDENTIALS })),
            )
                .into_response();
        }
        None => {
            return (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };

    // 2. banned accounts are refused at the door
    if state.space.is_banned(&account.username) {
        tracing::info!(
            user = %mask_name(&state.cfg.session_secret, &account.username),
            "login: banned account refused"
        );
        return (
            axum::http::StatusCode::FORBIDDEN,
            Json(json!({ "error": ERR_BANNED })),
        )
            .into_response();
    }

    mint_session(&state, &account)
}

/// Session restore: a valid cookie returns the current
/// profile so a reload can enter the office without re-submitting the lobby.
pub async fn me(State(state): State<AppState>, headers: axum::http::HeaderMap) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    let (look_version, look) = match state.accounts.get(&session.username) {
        Some(account) => (
            account.look_version,
            serde_json::from_str::<serde_json::Value>(&account.look_json)
                .unwrap_or_else(|_| json!({})),
        ),
        None => (1, json!({})),
    };
    let style = look
        .get("style")
        .and_then(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(voffice_contract::DEFAULT_STYLE);
    (
        axum::http::StatusCode::OK,
        [("referrer-policy", "no-referrer".to_string())],
        Json(json!({
            "ok": true,
            "username": session.username,
            "name": session.name,
            "hue": session.hue,
            "isAdmin": session.is_admin,
            "isGuest": session.is_guest(),
            "lookVersion": look_version,
            "look": look,
            "style": style,
        })),
    )
        .into_response()
}

pub async fn signout(State(state): State<AppState>, headers: axum::http::HeaderMap) -> Response {
    if let Some(id) = read_cookie(&headers, SESSION_COOKIE) {
        if !id.is_empty() {
            // Derive the participant key from the cookie hash so teardown
            // still happens even if the store lookup/cache path is degraded.
            let participant_id = crate::session::public_session_id(&crate::db::hash_token(&id));
            state.sessions.revoke(&id);
            // Drop the participant row immediately: the WS pump drains its
            // outbox (None) within one tick and closes the live socket, so a
            // revoked cookie cannot keep presence/claims/chat alive.
            state.space.leave(&participant_id);
        }
    }
    let mut clear = session_cookie("", state.cfg.https(), Some(cookie_time::Duration::ZERO));
    clear.set_value("");
    (
        axum::http::StatusCode::OK,
        [
            ("set-cookie", clear.to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({ "ok": true })),
    )
        .into_response()
}

// Account settings: display name and password (session required).

#[derive(Debug, Deserialize)]
pub struct RenameBody {
    pub name: String,
}

pub async fn me_name(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<RenameBody>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    let name = match normalize_display_name(&body.name) {
        Ok(n) => n,
        Err(e) => {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_NAME, "message": e })),
            )
                .into_response()
        }
    };
    let Some(account) = state.accounts.rename(&session.username, &name) else {
        return (
            axum::http::StatusCode::NOT_FOUND,
            Json(json!({ "error": ERR_NO_ACCOUNT })),
        )
            .into_response();
    };
    // propagate: live sessions + any live participant/claim rows by account
    // username (works even when this tab is not the connected participant)
    state.sessions.rename(&session.username, &name);
    state.space.rename(&session.username, &name);
    tracing::info!(
        user = %mask_name(&state.cfg.session_secret, &session.username),
        name = %mask_name(&state.cfg.session_secret, &name),
        "display name changed"
    );
    (
        axum::http::StatusCode::OK,
        [("referrer-policy", "no-referrer".to_string())],
        Json(json!({
            "ok": true,
            "name": account.display_name,
            "hue": account.hue,
            "isAdmin": account.is_admin,
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct PasswordBody {
    #[serde(rename = "oldPassword")]
    pub old_password: String,
    #[serde(rename = "newPassword")]
    pub new_password: String,
}

pub async fn me_password(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<PasswordBody>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    // Re-auth guesses are throttled per account (same 10/10s window family as
    // login) so a stolen cookie cannot brute-force the old password or flood
    // the Argon2 worker pool.
    if !state
        .login_limiter
        .allow(&format!("pw:{}", session.username))
    {
        tracing::warn!(
            user = %mask_name(&state.cfg.session_secret, &session.username),
            "password re-auth throttled"
        );
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    // the old password must verify against the account (re-auth before
    // changing credentials — a stolen cookie alone can't take the account);
    // Argon2 work runs in the bounded blocking pool.
    let accounts = state.accounts.clone();
    let check_user = session.username.clone();
    let old_password = body.old_password.clone();
    let verified = state
        .auth_workers
        .run(move || accounts.verify(&check_user, &old_password))
        .await;
    let account = match verified {
        Some(Some(account)) => account,
        Some(None) => {
            return (
                axum::http::StatusCode::FORBIDDEN,
                Json(json!({ "error": ERR_BAD_PASSWORD })),
            )
                .into_response();
        }
        None => {
            return (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    if let Err(e) = validate_password(&body.new_password) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_PASSWORD, "message": e })),
        )
            .into_response();
    }
    let accounts = state.accounts.clone();
    let change_user = session.username.clone();
    let new_password = body.new_password.clone();
    let changed = state
        .auth_workers
        .run(move || accounts.change_password(&change_user, &new_password))
        .await;
    match changed {
        Some(true) => {}
        Some(false) => {
            // The DB outcome may be indeterminate after a timeout (the update
            // can still commit); fail closed by revoking cached/SQL sessions
            // and dropping all live participants for the account.
            state.sessions.revoke_all(&session.username);
            state.space.drop_user_participants(&session.username);
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
        None => {
            state.sessions.revoke_all(&session.username);
            state.space.drop_user_participants(&session.username);
            return (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    }
    // Credential rotation revokes every existing session (including stolen
    // cookies on other devices) and drops *all* live participants for the
    // account before minting a fresh rotated session for the current caller.
    state.sessions.revoke_all(&session.username);
    state.space.drop_user_participants(&session.username);
    let new_id = match state.sessions.create(
        &account.username,
        &account.display_name,
        &account.hue,
        account.is_admin,
    ) {
        Ok(id) => id,
        Err(e) => {
            tracing::error!(err = %e, "session rotation failed after password change");
            return (
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    let cookie = session_cookie(&new_id, state.cfg.https(), None);
    tracing::info!(
        user = %mask_name(&state.cfg.session_secret, &session.username),
        "password changed"
    );
    (
        axum::http::StatusCode::OK,
        [
            ("set-cookie", cookie.to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({ "ok": true })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::AccountStore;
    use crate::session::Store;
    use std::sync::Arc;

    fn cfg() -> Arc<Config> {
        Arc::new(Config {
            port: 8080,
            data_dir: tempfile::Builder::new()
                .prefix("voffice-auth-test-")
                .tempdir()
                .unwrap()
                .keep(),
            map_file: "maps/office.json".into(),
            session_secret: "test-pepper".into(),
            invite: "test-invite".into(),
            admin_user: None,
            admin_password: None,
            origin: "http://localhost:8080".parse().unwrap(),
            turn: crate::config::TurnSettings::default(),
            limits: crate::config::ScaleLimits::default(),
        })
    }

    fn space(cfg: &Arc<Config>) -> Arc<SpaceHandle> {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let map =
            Arc::new(crate::map::MapDoc::load(&root.join("maps/office.json")).expect("map loads"));
        Arc::new(SpaceHandle::new(
            cfg.clone(),
            map,
            Store::new(),
            vec![],
            vec![],
        ))
    }

    fn state() -> AppState {
        let cfg = cfg();
        let space = space(&cfg);
        space.seed_ban("gone");
        let (drain, _) = tokio::sync::watch::channel(false);
        AppState {
            cfg: cfg.clone(),
            space_id: space.space_id.clone(),
            sessions: Store::new(),
            accounts: {
                let accounts = AccountStore::load(&cfg.data_dir).unwrap();
                accounts.ensure_env_invite("test-invite").unwrap();
                accounts
            },
            ready: ReadyFlag::new(true),
            blobs: Arc::new(crate::blob::LocalFsBlobStore::new(&cfg.data_dir)),
            ephemeral: crate::app::ephemeral_store::EphemeralAttachmentStore::new(),
            bus: space.event_bus(),
            drain,
            space,
            map_cache: Arc::new(crate::maps::MapResponseCache::default()),
            uptime: std::time::Instant::now(),
            auth_workers: AuthWorkers::new(),
            login_limiter: LoginLimiter::new(),
        }
    }

    #[test]
    fn session_cookie_flags() {
        let c = session_cookie("abc", true, None);
        let s = c.to_string();
        assert!(s.contains("HttpOnly"));
        assert!(s.contains("SameSite=Strict"));
        assert!(s.contains("Secure"));
        assert!(s.contains("Max-Age=604800"));
        let dev = session_cookie("abc", false, None).to_string();
        assert!(!dev.contains("Secure"));
    }

    #[tokio::test]
    async fn signout_revokes_session_and_drops_live_participant() {
        let st = state();
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let sc = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        let sid = sc
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches("vo_session=")
            .to_string();
        let session = st.sessions.get(&sid).expect("session minted");
        st.space
            .join_at(&session, 0, 1200.0, 466.0)
            .expect("join for signout test");
        assert_eq!(st.space.participant_count(), 1);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("vo_session={sid}").parse().unwrap(),
        );
        let out = signout(State(st.clone()), headers).await;
        assert_eq!(out.status(), axum::http::StatusCode::OK);
        assert_eq!(st.space.participant_count(), 0, "live participant dropped");
        assert!(st.sessions.get(&sid).is_none(), "session revoked");
    }

    #[test]
    fn display_name_normalization() {
        assert_eq!(normalize_display_name("  Maya  ").unwrap(), "Maya");
        assert_eq!(normalize_display_name("Maya R.").unwrap(), "Maya R.");
        assert_eq!(normalize_display_name("Maya-Rose").unwrap(), "Maya-Rose");
        assert!(normalize_display_name("").is_err());
        assert!(normalize_display_name("   ").is_err());
        let long = "n".repeat(16);
        assert!(normalize_display_name(&long).is_err());
        assert!(normalize_display_name("Maya\u{7f}").is_err()); // control char
        assert!(normalize_display_name("Maya\u{200b}").is_err()); // zero-width space
        assert!(normalize_display_name("Maya\u{202e}").is_err()); // bidi override
        assert!(normalize_display_name("Maya\u{feff}").is_err()); // BOM
        assert!(normalize_display_name("Maya<3").is_err()); // markup char
        assert!(normalize_display_name("Maya|Root").is_err()); // admin separator
        assert!(normalize_display_name("Maya\"quote").is_err()); // quote
        assert!(normalize_display_name("Maya😀").is_err()); // emoji
        assert!(normalize_display_name("Mäya").is_ok()); // unicode letters ok
    }

    #[tokio::test]
    async fn me_restores_a_valid_session_and_rejects_missing_or_revoked() {
        let st = state();
        let anonymous = me(State(st.clone()), axum::http::HeaderMap::new()).await;
        assert_eq!(anonymous.status(), axum::http::StatusCode::UNAUTHORIZED);
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya R.".into(),
            }),
        )
        .await;
        let sc = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        let sid = sc
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches("vo_session=")
            .to_string();
        let signup_body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
            .await
            .unwrap();
        let signup_json: serde_json::Value = serde_json::from_slice(&signup_body).unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("vo_session={sid}").parse().unwrap(),
        );
        let ok = me(State(st.clone()), headers.clone()).await;
        assert_eq!(ok.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(ok.into_body(), 64 * 1024)
            .await
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["username"], "maya");
        assert_eq!(json["name"], "Maya R.");
        assert_eq!(json["hue"], signup_json["hue"]);
        // revoke → /me rejects the same cookie
        let _ = signout(State(st.clone()), headers.clone()).await;
        let gone = me(State(st), headers).await;
        assert_eq!(gone.status(), axum::http::StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn signup_creates_account_and_session() {
        let resp = signup(
            State(state()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let sc = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        assert!(sc.starts_with("vo_session=") && sc.contains("SameSite=Strict"));
        assert!(resp.headers().get("referrer-policy").is_some());
    }

    #[tokio::test]
    async fn signup_rejects_wrong_invite() {
        let resp = signup(
            State(state()),
            Json(SignupBody {
                invite: "wrong".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn signup_rejects_duplicate_username() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let resp = signup(
            State(st),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::CONFLICT);
    }

    #[test]
    fn password_bounds_allow_eight_to_one_hundred_twenty_eight_chars() {
        assert!(validate_password("1234567").is_err());
        assert!(validate_password("12345678").is_ok());
        assert!(validate_password(&"a".repeat(128)).is_ok());
        assert!(validate_password(&"a".repeat(129)).is_err());
        assert!(validate_password("spaces & unicode allowed 👍").is_ok());
    }

    #[tokio::test]
    async fn login_is_throttled_after_ten_attempts_per_account() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        // Pin the limiter clock so slow Argon2 workers under parallel CI load
        // cannot age the 10-attempt window out mid-test.
        let now = 1_000;
        for _ in 0..10 {
            let resp = login_core(
                st.clone(),
                LoginBody {
                    username: "maya".into(),
                    password: "wrong-password".into(),
                },
                None,
                Some(now),
            )
            .await;
            assert_eq!(resp.status(), axum::http::StatusCode::UNAUTHORIZED);
        }
        let resp = login_core(
            st,
            LoginBody {
                username: "maya".into(),
                password: "pw-123456".into(),
            },
            None,
            Some(now),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn signup_rejects_bad_inputs() {
        let st = state();
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "ab".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "short".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        let resp = signup(
            State(st),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya<3".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn login_accepts_credentials() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let resp = login(
            State(st),
            Json(LoginBody {
                username: "MAYA".into(), // case-insensitive
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
    }

    #[tokio::test]
    async fn login_rejects_wrong_password() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let resp = login(
            State(st),
            Json(LoginBody {
                username: "maya".into(),
                password: "wrong".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn login_rejects_unknown_user() {
        let resp = login(
            State(state()),
            Json(LoginBody {
                username: "nobody".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn login_rejects_banned_account() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "gone".into(),
                password: "pw-123456".into(),
                display_name: "Gone".into(),
            }),
        )
        .await;
        let resp = login(
            State(st),
            Json(LoginBody {
                username: "gone".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn me_name_requires_session() {
        let resp = me_name(
            State(state()),
            axum::http::HeaderMap::new(),
            Json(RenameBody {
                name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn me_name_renames_and_propagates() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let resp = login(
            State(st.clone()),
            Json(LoginBody {
                username: "maya".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        let cookie = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        let sid = cookie.split(';').next().unwrap().split('=').nth(1).unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("cookie", format!("vo_session={sid}").parse().unwrap());
        let resp = me_name(
            State(st.clone()),
            headers,
            Json(RenameBody {
                name: "Maya R.".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let session = st.sessions.get(sid).unwrap();
        assert_eq!(session.name, "Maya R.");
        assert_eq!(st.accounts.get("maya").unwrap().display_name, "Maya R.");
    }

    #[tokio::test]
    async fn me_password_requires_old_password() {
        let st = state();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let resp = login(
            State(st.clone()),
            Json(LoginBody {
                username: "maya".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        let cookie = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        let sid = cookie.split(';').next().unwrap().split('=').nth(1).unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("cookie", format!("vo_session={sid}").parse().unwrap());
        // wrong old password → 403
        let resp = me_password(
            State(st.clone()),
            headers.clone(),
            Json(PasswordBody {
                old_password: "wrong".into(),
                new_password: "new-pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
        // correct old password → 200, new password works, old cookie revoked,
        // rotated cookie returned and valid.
        let old_headers = headers.clone();
        let resp = me_password(
            State(st.clone()),
            headers,
            Json(PasswordBody {
                old_password: "pw-123456".into(),
                new_password: "new-pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        let sc = resp.headers().get("set-cookie").unwrap().to_str().unwrap();
        let new_sid = sc
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches("vo_session=")
            .to_string();
        assert_ne!(new_sid, sid, "password change rotates the session id");
        assert!(st.accounts.verify("maya", "new-pw-123456").is_some());
        assert!(st.accounts.verify("maya", "pw-123456").is_none());
        let old_me = me(State(st.clone()), old_headers).await;
        assert_eq!(
            old_me.status(),
            axum::http::StatusCode::UNAUTHORIZED,
            "old cookie invalid after password rotation"
        );
        let mut fresh_headers = axum::http::HeaderMap::new();
        fresh_headers.insert("cookie", format!("vo_session={new_sid}").parse().unwrap());
        let fresh_me = me(State(st.clone()), fresh_headers).await;
        assert_eq!(
            fresh_me.status(),
            axum::http::StatusCode::OK,
            "fresh rotated cookie authenticates"
        );
    }

    #[tokio::test]
    async fn signup_http_is_throttled_per_source_ip_before_invite_hashing() {
        let st = state();
        let ip = "198.51.100.88";
        for _ in 0..crate::limits::LOGIN_MAX_ATTEMPTS {
            let resp = signup_http(
                State(st.clone()),
                headers_with_ip(ip),
                Json(SignupBody {
                    invite: "wrong-invite".into(),
                    username: "maya".into(),
                    password: "pw-123456".into(),
                    display_name: "Maya".into(),
                }),
            )
            .await;
            assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
        }
        let throttled = signup_http(
            State(st.clone()),
            headers_with_ip(ip),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(
            throttled.status(),
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );
        // A different source address is unaffected.
        let other = signup_http(
            State(st),
            headers_with_ip("198.51.100.89"),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(other.status(), axum::http::StatusCode::OK);
    }

    #[tokio::test]
    async fn session_create_failure_returns_503_without_setting_a_cookie() {
        let cfg = cfg();
        let db = crate::db::Db::open(&cfg.data_dir).unwrap();
        let accounts = AccountStore::from_db(db.clone());
        accounts.ensure_env_invite("test-invite").unwrap();
        accounts.create("maya", "pw-123456", "Maya", false).unwrap();
        // Break the sessions table so Store:create fails at persistence.
        db.test_execute_sql("DROP TABLE sessions").unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let map = Arc::new(crate::map::MapDoc::load(&root.join("maps/office.json")).unwrap());
        let sessions = Store::from_db(db.clone());
        let space = Arc::new(SpaceHandle::with_db(
            cfg.clone(),
            map,
            sessions.clone(),
            vec![],
            vec![],
            db,
        ));
        let (drain, _) = tokio::sync::watch::channel(false);
        let st = AppState {
            cfg: cfg.clone(),
            space_id: space.space_id.clone(),
            sessions,
            accounts,
            ready: ReadyFlag::new(true),
            blobs: Arc::new(crate::blob::LocalFsBlobStore::new(&cfg.data_dir)),
            ephemeral: crate::app::ephemeral_store::EphemeralAttachmentStore::new(),
            bus: space.event_bus(),
            drain,
            space,
            map_cache: Arc::new(crate::maps::MapResponseCache::default()),
            uptime: std::time::Instant::now(),
            auth_workers: AuthWorkers::new(),
            login_limiter: LoginLimiter::new(),
        };
        let resp = login(
            State(st),
            Json(LoginBody {
                username: "maya".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            resp.headers().get("set-cookie").is_none(),
            "must not issue a cookie for an unpersisted session"
        );
    }

    fn headers_with_ip(ip: &str) -> axum::http::HeaderMap {
        let mut h = axum::http::HeaderMap::new();
        h.insert("x-forwarded-for", ip.parse().unwrap());
        h
    }

    #[test]
    fn client_ip_parses_first_xff_hop_and_falls_back_to_direct() {
        let h = headers_with_ip("203.0.113.9, 10.0.0.2");
        assert_eq!(client_ip(&h), "203.0.113.9");
        assert_eq!(client_ip(&axum::http::HeaderMap::new()), "direct");
        let mut bad = axum::http::HeaderMap::new();
        bad.insert("x-forwarded-for", "x".repeat(100).parse().unwrap());
        assert_eq!(client_ip(&bad), "direct");
        assert_ne!(crate::limits::login_ip_key("maya"), "maya");
    }

    #[tokio::test]
    async fn login_is_throttled_per_ip_across_many_accounts_independently() {
        let st = state();
        let ip = "198.51.100.77";
        let now = crate::limits::now_ms();
        for _ in 0..crate::limits::LOGIN_IP_MAX_ATTEMPTS {
            assert!(st.login_limiter.allow_ip_at(ip, now));
        }
        // throttled before any Argon2 work even with a fresh valid username
        let resp = login_http(
            State(st.clone()),
            headers_with_ip(ip),
            Json(LoginBody {
                username: "freshname".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::TOO_MANY_REQUESTS);
        // another source IP is still evaluated normally (401, not 429)
        let resp = login_http(
            State(st),
            headers_with_ip("198.51.100.78"),
            Json(LoginBody {
                username: "freshname".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNAUTHORIZED);
    }
}
