//! Sign-in: the lobby is now two flows —
//! `signup` (invitation code + username + password + display name) and
//! `login` (username + password). Both mint an opaque server session with a
//! 7-day HttpOnly+Secure+SameSite=Strict cookie, id rotated at sign-in,
//! sign-out revokes server-side. Identity = the account username: bans,
//! claims, and admin powers bind to it, so renaming no longer evades them
//! and typing an admin's name grants nothing (admin = the account flag).

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cookie::time as cookie_time;
use cookie::{Cookie, SameSite};
use serde::Deserialize;
use serde_json::json;

use crate::accounts::{
    normalize_email, normalize_username, validate_password, EMAIL_VERIFICATION_TTL_SECS,
};
use crate::config::{SESSION_COOKIE, SESSION_TTL};
use crate::db::EmailVerifyOutcome;
use crate::infra::reset_delivery;
use crate::infra::state::{json_error, no_referrer_json};
pub use crate::infra::state::{AppState, ReadyFlag};
use crate::limits::{RESEND_MAX_ATTEMPTS, RESEND_WINDOW_MS};
use crate::messages::*;
use crate::session::{mask_name, Session};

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
    let pending_email = state
        .accounts
        .db()
        .pending_email_for(&account.username)
        .ok()
        .flatten();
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
            "email": account.email,
            "emailVerified": account.is_email_verified(),
            "pendingEmail": pending_email,
        })),
    )
        .into_response()
}

fn spawn_verification_delivery(
    state: &AppState,
    username: String,
    email: String,
    token: String,
    expires_at: i64,
) {
    if !reset_delivery::delivery_enabled() {
        tracing::warn!(
            user = %mask_name(&state.cfg.session_secret, &username),
            "email delivery not configured; verification link not sent"
        );
        return;
    }
    let base = reset_delivery::public_base(&state.cfg.origin);
    let url = reset_delivery::verification_link(&base, &token);
    tokio::spawn(async move {
        if let Err(err) =
            reset_delivery::deliver_verification(&username, &email, &url, expires_at).await
        {
            tracing::warn!(%err, "email verification delivery failed");
        }
    });
}

// Lobby: signup (invite + credentials) and login (credentials).

#[derive(Debug, Deserialize)]
pub struct SignupBody {
    pub invite: String,
    pub username: String,
    pub email: String,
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
        if !state.login_limiter.allow_ip(&format!("signup:{ip}")) {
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
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_EMAIL, "message": msg })),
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

    // 3. create the unverified account + 24h verification token atomically off
    // the Tokio worker threads (bounded pool); never mints a session cookie.
    let accounts = state.accounts.clone();
    let create_user = username.clone();
    let create_email = email.clone();
    let create_pass = body.password.clone();
    let create_name = name.clone();
    let create_invite = body.invite.clone();
    let created = state
        .auth_workers
        .run(move || {
            accounts.create_with_invite_and_email(
                &create_invite,
                &create_user,
                &create_email,
                &create_pass,
                &create_name,
                false,
            )
        })
        .await;
    let (account, verification) = match created {
        Some(Ok(pair)) => pair,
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
        Some(Err(crate::accounts::AccountError::EmailTaken)) => {
            return (
                axum::http::StatusCode::CONFLICT,
                Json(json!({ "error": ERR_EMAIL_TAKEN, "message": MSG_EMAIL_TAKEN })),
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
    spawn_verification_delivery(
        &state,
        account.username.clone(),
        email.clone(),
        verification.token,
        verification.expires_at,
    );
    tracing::info!(
        name = %mask_name(&state.cfg.session_secret, &name),
        "signup: account created pending email verification"
    );
    (
        axum::http::StatusCode::OK,
        [
            ("cache-control", "private, no-store".to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({
            "ok": true,
            "verificationRequired": true,
            "username": account.username,
            "name": account.display_name,
            "hue": account.hue,
            "email": email,
            "message": MSG_VERIFICATION_SENT,
        })),
    )
        .into_response()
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

    // 3. unverified email accounts are rejected only after password verification
    // (legacy `email IS NULL` accounts stay permitted).
    if account.requires_email_verification() {
        tracing::info!(
            user = %mask_name(&state.cfg.session_secret, &account.username),
            "login: unverified email refused"
        );
        return (
            axum::http::StatusCode::FORBIDDEN,
            Json(json!({
                "error": ERR_EMAIL_NOT_VERIFIED,
                "message": MSG_EMAIL_NOT_VERIFIED,
            })),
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
    let (look_version, look, email, email_verified) = match state.accounts.get(&session.username) {
        Some(account) => {
            let verified = account.is_email_verified();
            (
                account.look_version,
                serde_json::from_str::<serde_json::Value>(&account.look_json)
                    .unwrap_or_else(|_| json!({})),
                account.email,
                verified,
            )
        }
        None => (1, json!({}), None, false),
    };
    let pending_email = if session.is_guest() {
        None
    } else {
        state
            .accounts
            .db()
            .pending_email_for(&session.username)
            .ok()
            .flatten()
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
            "email": email,
            "emailVerified": email_verified,
            "pendingEmail": pending_email,
            "lookVersion": look_version,
            "look": look,
            "style": style,
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct VerifyEmailBody {
    pub token: String,
}

/// POST /verify-email — consumes a single-use 24h verification token sent out-of-band.
/// Verification runs on POST (never GET) so link prefetchers cannot burn the token.
pub async fn verify_email_http(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<VerifyEmailBody>,
) -> Response {
    let ip = client_ip(&headers);
    if !state.login_limiter.allow_ip(&format!("verify:{ip}")) {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            ERR_TOO_MANY_ATTEMPTS,
            Some(MSG_TOO_MANY_ATTEMPTS),
        );
    }
    let token = body.token.trim().to_string();
    if !(16..=256).contains(&token.len()) {
        return json_error(
            StatusCode::BAD_REQUEST,
            ERR_VERIFICATION_TOKEN_INVALID,
            Some(MSG_VERIFICATION_TOKEN_INVALID),
        );
    }
    let db = state.accounts.db().clone();
    let outcome =
        tokio::task::spawn_blocking(move || db.redeem_email_verification_token(&token)).await;
    match outcome {
        Ok(Ok(EmailVerifyOutcome::Verified { account, changed })) => {
            tracing::info!(
                user = %mask_name(&state.cfg.session_secret, &account.username),
                changed,
                "email verified"
            );
            (
                StatusCode::OK,
                [
                    ("cache-control", "private, no-store".to_string()),
                    ("referrer-policy", "no-referrer".to_string()),
                ],
                Json(json!({
                    "ok": true,
                    "email": account.email,
                    "emailVerified": true,
                    "message": MSG_EMAIL_VERIFIED,
                })),
            )
                .into_response()
        }
        Ok(Ok(EmailVerifyOutcome::EmailTaken)) => {
            json_error(StatusCode::CONFLICT, ERR_EMAIL_TAKEN, Some(MSG_EMAIL_TAKEN))
        }
        Ok(Ok(EmailVerifyOutcome::Invalid)) => json_error(
            StatusCode::BAD_REQUEST,
            ERR_VERIFICATION_TOKEN_INVALID,
            Some(MSG_VERIFICATION_TOKEN_INVALID),
        ),
        _ => json_error(StatusCode::INTERNAL_SERVER_ERROR, ERR_UNAVAILABLE, None),
    }
}

#[derive(Debug, Deserialize)]
pub struct ResendVerificationBody {
    #[serde(default)]
    pub identifier: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub email: String,
}

fn pick_identifier(identifier: &str, email: &str, username: &str) -> String {
    for raw in [identifier, email, username] {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    String::new()
}

/// POST /resend-verification — constant-shape, non-enumerating resend for an
/// unverified account or pending email change. Accepts username or email.
pub async fn resend_verification_http(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<ResendVerificationBody>,
) -> Response {
    if !reset_delivery::delivery_enabled() {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            ERR_EMAIL_DELIVERY_DISABLED,
            Some(MSG_EMAIL_DELIVERY_DISABLED),
        );
    }
    let ip = client_ip(&headers);
    if !state.login_limiter.allow(&format!("resend-ip:{ip}")) {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            ERR_TOO_MANY_ATTEMPTS,
            Some(MSG_TOO_MANY_ATTEMPTS),
        );
    }
    let raw = pick_identifier(&body.identifier, &body.email, &body.username);
    let lookup_account = if raw.contains('@') {
        normalize_email(&raw).ok().map(|e| (e.clone(), true))
    } else {
        normalize_username(&raw).ok().map(|u| (u.clone(), false))
    };
    let bucket = lookup_account
        .as_ref()
        .map(|(v, _)| v.as_str())
        .unwrap_or("invalid");
    if !state.login_limiter.allow_window(
        &format!("resend-id:{bucket}"),
        RESEND_WINDOW_MS,
        RESEND_MAX_ATTEMPTS,
    ) {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            ERR_TOO_MANY_ATTEMPTS,
            Some(MSG_TOO_MANY_ATTEMPTS),
        );
    }
    let target = lookup_account.and_then(|(value, is_email)| {
        let account = if is_email {
            state.accounts.get_by_email(&value)
        } else {
            state.accounts.get(&value)
        }?;
        if account.requires_email_verification() {
            return account.email.map(|email| (account.username, email));
        }
        let pending = state
            .accounts
            .db()
            .pending_email_for(&account.username)
            .ok()
            .flatten()?;
        Some((account.username, pending))
    });
    let (mint_user, mint_email) = match &target {
        Some((u, e)) => (u.clone(), e.clone()),
        None => ("invalid".to_string(), "invalid@invalid.invalid".to_string()),
    };
    let db = state.accounts.db().clone();
    let minted = tokio::task::spawn_blocking(move || {
        db.create_email_verification_token(&mint_user, &mint_email, EMAIL_VERIFICATION_TTL_SECS)
    })
    .await;
    if let (Some((username, email)), Ok(Ok(Some(tok)))) = (target, minted) {
        spawn_verification_delivery(&state, username, email, tok.token, tok.expires_at);
    }
    (
        StatusCode::OK,
        [
            ("cache-control", "no-store".to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({ "ok": true, "message": MSG_VERIFICATION_RESENT })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub struct EmailChangeBody {
    pub password: String,
    pub email: String,
}

/// POST /me/email — authenticated email add/change with password re-auth and
/// mandatory email verification. Keeps the current verified (or null) email
/// intact until the new verification link is confirmed so a typo never locks
/// the user out.
pub async fn me_email(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<EmailChangeBody>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, ERR_AUTH_REQUIRED, None);
    };
    if session.is_guest() {
        return json_error(StatusCode::FORBIDDEN, ERR_FORBIDDEN, None);
    }
    if !state
        .login_limiter
        .allow(&format!("email:{}", session.username))
    {
        return json_error(
            StatusCode::TOO_MANY_REQUESTS,
            ERR_TOO_MANY_ATTEMPTS,
            Some(MSG_TOO_MANY_ATTEMPTS),
        );
    }
    let accounts = state.accounts.clone();
    let check_user = session.username.clone();
    let check_pass = body.password.clone();
    let verified = state
        .auth_workers
        .run(move || accounts.verify(&check_user, &check_pass))
        .await;
    let account = match verified {
        Some(Some(account)) => account,
        Some(None) => return json_error(StatusCode::FORBIDDEN, ERR_BAD_PASSWORD, None),
        None => return json_error(StatusCode::SERVICE_UNAVAILABLE, ERR_UNAVAILABLE, None),
    };
    let email = match normalize_email(&body.email) {
        Ok(e) => e,
        Err(msg) => return json_error(StatusCode::UNPROCESSABLE_ENTITY, ERR_BAD_EMAIL, Some(msg)),
    };
    if account.email.as_deref() == Some(email.as_str()) && account.is_email_verified() {
        return no_referrer_json(json!({
            "ok": true,
            "email": email,
            "emailVerified": true,
            "alreadyVerified": true,
            "message": MSG_EMAIL_ALREADY_VERIFIED,
        }));
    }
    if let Some(other) = state.accounts.get_by_email(&email) {
        if other.username != session.username {
            return json_error(StatusCode::CONFLICT, ERR_EMAIL_TAKEN, Some(MSG_EMAIL_TAKEN));
        }
    }
    if !reset_delivery::delivery_enabled() {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            ERR_EMAIL_DELIVERY_DISABLED,
            Some(MSG_EMAIL_DELIVERY_DISABLED),
        );
    }
    let db = state.accounts.db().clone();
    let username = session.username.clone();
    let target_email = email.clone();
    let minted = tokio::task::spawn_blocking(move || {
        db.create_email_verification_token(&username, &target_email, EMAIL_VERIFICATION_TTL_SECS)
    })
    .await;
    let Ok(Ok(Some(tok))) = minted else {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, ERR_UNAVAILABLE, None);
    };
    let base = reset_delivery::public_base(&state.cfg.origin);
    let url = reset_delivery::verification_link(&base, &tok.token);
    if let Err(err) =
        reset_delivery::deliver_verification(&session.username, &email, &url, tok.expires_at).await
    {
        tracing::warn!(%err, "email change verification delivery failed");
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            ERR_UNAVAILABLE,
            Some(MSG_EMAIL_DELIVERY_DISABLED),
        );
    }
    tracing::info!(
        user = %mask_name(&state.cfg.session_secret, &session.username),
        "email change verification sent"
    );
    (
        StatusCode::OK,
        [
            ("cache-control", "private, no-store".to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({
            "ok": true,
            "pendingEmail": email,
            "message": MSG_VERIFICATION_CHANGE_SENT,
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

fn revoke_user_everywhere(state: &AppState, username: &str) {
    state.sessions.revoke_all(username);
    state.space.drop_user_participants(username);
}

pub async fn me_name(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<RenameBody>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return json_error(StatusCode::UNAUTHORIZED, ERR_AUTH_REQUIRED, None);
    };
    let name = match normalize_display_name(&body.name) {
        Ok(n) => n,
        Err(e) => return json_error(StatusCode::UNPROCESSABLE_ENTITY, ERR_BAD_NAME, Some(e)),
    };
    let Some(account) = state.accounts.rename(&session.username, &name) else {
        return json_error(StatusCode::NOT_FOUND, ERR_NO_ACCOUNT, None);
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
    no_referrer_json(json!({
        "ok": true,
        "name": account.display_name,
        "hue": account.hue,
        "isAdmin": account.is_admin,
    }))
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
            revoke_user_everywhere(&state, &session.username);
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, ERR_UNAVAILABLE, None);
        }
        None => {
            revoke_user_everywhere(&state, &session.username);
            return json_error(StatusCode::SERVICE_UNAVAILABLE, ERR_UNAVAILABLE, None);
        }
    }
    // Credential rotation revokes every existing session (including stolen
    // cookies on other devices) and drops *all* live participants for the
    // account before minting a fresh rotated session for the current caller.
    revoke_user_everywhere(&state, &session.username);
    if state.space.is_banned(&account.username) {
        return json_error(StatusCode::FORBIDDEN, ERR_BANNED, None);
    }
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

    fn harness() -> crate::infra::test_support::TestHarness {
        let h = crate::infra::test_support::memory_harness(
            "voffice-auth-test-",
            "test-pepper",
            "test-invite",
        );
        h.state.space.seed_ban("gone");
        h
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

    async fn verified_signup(
        st: &AppState,
        username: &str,
        email: &str,
        password: &str,
        name: &str,
    ) -> String {
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: username.into(),
                email: email.into(),
                password: password.into(),
                display_name: name.into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        assert!(
            resp.headers().get("set-cookie").is_none(),
            "signup must not mint a session cookie"
        );
        let tok = st
            .accounts
            .db()
            .create_email_verification_token(username, email, 3600)
            .unwrap()
            .unwrap();
        let verify_resp = verify_email_http(
            State(st.clone()),
            axum::http::HeaderMap::new(),
            Json(VerifyEmailBody { token: tok.token }),
        )
        .await;
        assert_eq!(verify_resp.status(), axum::http::StatusCode::OK);
        let login_resp = login(
            State(st.clone()),
            Json(LoginBody {
                username: username.into(),
                password: password.into(),
            }),
        )
        .await;
        assert_eq!(login_resp.status(), axum::http::StatusCode::OK);
        login_resp
            .headers()
            .get("set-cookie")
            .unwrap()
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .trim_start_matches("vo_session=")
            .to_string()
    }

    #[tokio::test]
    async fn signout_revokes_session_and_drops_live_participant() {
        let _h = harness();
        let st = _h.state;
        let sid = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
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
        let _h = harness();
        let st = _h.state;
        let anonymous = me(State(st.clone()), axum::http::HeaderMap::new()).await;
        assert_eq!(anonymous.status(), axum::http::StatusCode::UNAUTHORIZED);
        let sid = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya R.").await;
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
        assert_eq!(json["email"], "maya@example.co");
        assert_eq!(json["emailVerified"], true);
        // revoke → /me rejects the same cookie
        let _ = signout(State(st.clone()), headers.clone()).await;
        let gone = me(State(st), headers).await;
        assert_eq!(gone.status(), axum::http::StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn signup_requires_verification_without_cookie_and_gates_login() {
        let _h = harness();
        let st = _h.state;
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                email: "Maya@Example.CO".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::OK);
        assert!(resp.headers().get("set-cookie").is_none());
        let body: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(resp.into_body(), 64 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(body["verificationRequired"], true);
        assert_eq!(body["email"], "maya@example.co");
        // Wrong password still returns 401 (never reveals unverified status without auth).
        let wrong = login(
            State(st.clone()),
            Json(LoginBody {
                username: "maya".into(),
                password: "wrong-password".into(),
            }),
        )
        .await;
        assert_eq!(wrong.status(), axum::http::StatusCode::UNAUTHORIZED);
        // Correct password returns 403 email_not_verified.
        let unverified = login(
            State(st.clone()),
            Json(LoginBody {
                username: "maya".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(unverified.status(), axum::http::StatusCode::FORBIDDEN);
        let err_body: serde_json::Value = serde_json::from_slice(
            &axum::body::to_bytes(unverified.into_body(), 64 * 1024)
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(err_body["error"], ERR_EMAIL_NOT_VERIFIED);
        // Legacy NULL-email account can still log in.
        st.accounts
            .create("legacy", "pw-123456", "Legacy", false)
            .unwrap();
        let legacy_ok = login(
            State(st.clone()),
            Json(LoginBody {
                username: "legacy".into(),
                password: "pw-123456".into(),
            }),
        )
        .await;
        assert_eq!(legacy_ok.status(), axum::http::StatusCode::OK);
        assert!(legacy_ok.headers().get("set-cookie").is_some());
    }

    #[tokio::test]
    async fn signup_rejects_wrong_invite() {
        let resp = signup(
            State(harness().state),
            Json(SignupBody {
                invite: "wrong".into(),
                username: "maya".into(),
                email: "maya@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn signup_rejects_duplicate_username_and_email_without_burning_invite() {
        let _h = harness();
        let st = _h.state;
        let single_invite = st
            .accounts
            .db()
            .create_invite("one-shot", "root", crate::db::now_secs() + 3600, 1)
            .unwrap();
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "maya".into(),
                email: "maya@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        let dup_user = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: single_invite.token.clone(),
                username: "maya".into(),
                email: "other@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(dup_user.status(), axum::http::StatusCode::CONFLICT);
        let dup_email = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: single_invite.token.clone(),
                username: "maya2".into(),
                email: "MAYA@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya 2".into(),
            }),
        )
        .await;
        assert_eq!(dup_email.status(), axum::http::StatusCode::CONFLICT);
        assert!(st.accounts.invite_valid(&single_invite.token));
    }

    #[tokio::test]
    async fn me_email_requires_reauth_and_commits_only_after_verify() {
        struct EnvGuard;
        impl Drop for EnvGuard {
            fn drop(&mut self) {
                std::env::remove_var("VOFFICE_RESET_WEBHOOK_URL");
                std::env::remove_var("VOFFICE_PUBLIC_URL");
            }
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let cap_srv = captured.clone();
        let srv = tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut req = Vec::new();
                let mut buf = [0u8; 8192];
                while let Ok(n) = sock.read(&mut buf).await {
                    if n == 0 {
                        break;
                    }
                    req.extend_from_slice(&buf[..n]);
                    if req.windows(4).any(|w| w == b"\r\n\r\n") {
                        let text = String::from_utf8_lossy(&req);
                        if let Some(pos) = text.find("\r\n\r\n") {
                            let cl = text[..pos]
                                .lines()
                                .find_map(|l| {
                                    let (k, v) = l.split_once(':')?;
                                    k.eq_ignore_ascii_case("content-length")
                                        .then(|| v.trim().parse::<usize>().ok())
                                        .flatten()
                                })
                                .unwrap_or(0);
                            if req.len() >= pos + 4 + cl {
                                break;
                            }
                        }
                    }
                }
                cap_srv
                    .lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&req).to_string());
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                    .await;
            }
        });
        std::env::set_var(
            "VOFFICE_RESET_WEBHOOK_URL",
            format!("http://127.0.0.1:{port}/hook"),
        );
        std::env::set_var("VOFFICE_PUBLIC_URL", "https://office.example");
        let _guard = EnvGuard;

        let _h = harness();
        let st = _h.state;
        let sid = verified_signup(&st, "maya", "old@example.co", "pw-123456", "Maya").await;
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("cookie", format!("vo_session={sid}").parse().unwrap());
        // Wrong password → 403
        let bad_pw = me_email(
            State(st.clone()),
            headers.clone(),
            Json(EmailChangeBody {
                password: "wrong".into(),
                email: "new@example.co".into(),
            }),
        )
        .await;
        assert_eq!(bad_pw.status(), axum::http::StatusCode::FORBIDDEN);
        // Valid password → 200, old email stays active until verify token is consumed.
        let ok = me_email(
            State(st.clone()),
            headers.clone(),
            Json(EmailChangeBody {
                password: "pw-123456".into(),
                email: "NEW@example.co".into(),
            }),
        )
        .await;
        assert_eq!(ok.status(), axum::http::StatusCode::OK);
        assert_eq!(
            st.accounts.get("maya").unwrap().email.as_deref(),
            Some("old@example.co")
        );
        assert_eq!(
            st.accounts
                .db()
                .pending_email_for("maya")
                .unwrap()
                .as_deref(),
            Some("new@example.co")
        );
        let raw_req = captured
            .lock()
            .unwrap()
            .last()
            .cloned()
            .expect("webhook sent");
        let body_part = raw_req.split("\r\n\r\n").nth(1).unwrap();
        let payload: serde_json::Value = serde_json::from_str(body_part).unwrap();
        assert_eq!(payload["event"], "email_verification");
        assert_eq!(payload["email"], "new@example.co");
        let token = payload["verifyUrl"]
            .as_str()
            .unwrap()
            .rsplit("token=")
            .next()
            .unwrap()
            .to_string();
        let verified = verify_email_http(
            State(st.clone()),
            axum::http::HeaderMap::new(),
            Json(VerifyEmailBody {
                token: token.clone(),
            }),
        )
        .await;
        assert_eq!(verified.status(), axum::http::StatusCode::OK);
        assert_eq!(
            st.accounts.get("maya").unwrap().email.as_deref(),
            Some("new@example.co")
        );
        // Replay is rejected.
        let replay = verify_email_http(
            State(st),
            axum::http::HeaderMap::new(),
            Json(VerifyEmailBody { token }),
        )
        .await;
        assert_eq!(replay.status(), axum::http::StatusCode::BAD_REQUEST);
        srv.abort();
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
        let _h = harness();
        let st = _h.state;
        let _ = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
        // Pin the limiter clock strictly past the login performed by
        // `verified_signup` so slow Argon2 workers under parallel CI load
        // cannot age the 10-attempt window out mid-test.
        let now = crate::limits::now_ms() + crate::limits::LOGIN_WINDOW_MS + 1;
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
        let _h = harness();
        let st = _h.state;
        let resp = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "ab".into(),
                email: "ab@example.co".into(),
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
                email: "not-an-email".into(),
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
                email: "maya@example.co".into(),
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
                email: "maya@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya<3".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn login_accepts_credentials() {
        let _h = harness();
        let st = _h.state;
        let _ = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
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
        let _h = harness();
        let st = _h.state;
        let _ = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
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
            State(harness().state),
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
        let _h = harness();
        let st = _h.state;
        let _ = signup(
            State(st.clone()),
            Json(SignupBody {
                invite: "test-invite".into(),
                username: "gone".into(),
                email: "gone@example.co".into(),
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
            State(harness().state),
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
        let _h = harness();
        let st = _h.state;
        let sid = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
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
        let session = st.sessions.get(&sid).unwrap();
        assert_eq!(session.name, "Maya R.");
        assert_eq!(st.accounts.get("maya").unwrap().display_name, "Maya R.");
    }

    #[tokio::test]
    async fn me_password_requires_old_password() {
        let _h = harness();
        let st = _h.state;
        let sid = verified_signup(&st, "maya", "maya@example.co", "pw-123456", "Maya").await;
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
        let _h = harness();
        let st = _h.state;
        let ip = "198.51.100.88";
        for _ in 0..crate::limits::LOGIN_IP_MAX_ATTEMPTS {
            let resp = signup_http(
                State(st.clone()),
                headers_with_ip(ip),
                Json(SignupBody {
                    invite: "wrong-invite".into(),
                    username: "maya".into(),
                    email: "maya@example.co".into(),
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
                email: "maya@example.co".into(),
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
                email: "maya@example.co".into(),
                password: "pw-123456".into(),
                display_name: "Maya".into(),
            }),
        )
        .await;
        assert_eq!(other.status(), axum::http::StatusCode::OK);
    }

    #[tokio::test]
    async fn session_create_failure_returns_503_without_setting_a_cookie() {
        let h = crate::infra::test_support::persistent_harness(
            "voffice-auth-test-",
            "test-pepper",
            "test-invite",
        );
        let st = h.state;
        st.accounts
            .create("maya", "pw-123456", "Maya", false)
            .unwrap();
        // Break the sessions table so Store::create fails at persistence.
        h.db.as_ref()
            .unwrap()
            .test_execute_sql("DROP TABLE sessions")
            .unwrap();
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
        let _h = harness();
        let st = _h.state;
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

    #[tokio::test]
    async fn signup_uses_ip_cap_and_password_change_refuses_banned_rotation() {
        let _h = harness();
        let st = _h.state;
        let ip = "198.51.100.88";
        let now = crate::limits::now_ms();
        // Exceed per-account cap (10) while staying under per-IP cap (40): signup still runs.
        for _ in 0..crate::limits::LOGIN_MAX_ATTEMPTS {
            assert!(st.login_limiter.allow_ip_at(&format!("signup:{ip}"), now));
        }
        let resp = signup_http(
            State(st.clone()),
            headers_with_ip(ip),
            Json(SignupBody {
                invite: "wrong".into(),
                username: "newuser".into(),
                email: "newuser@example.co".into(),
                password: "pw-123456".into(),
                display_name: "New User".into(),
            }),
        )
        .await;
        assert_eq!(resp.status(), axum::http::StatusCode::FORBIDDEN);

        // Once the per-IP signup bucket hits 40, signup is throttled with 429.
        for _ in (crate::limits::LOGIN_MAX_ATTEMPTS + 1)..crate::limits::LOGIN_IP_MAX_ATTEMPTS {
            assert!(st.login_limiter.allow_ip_at(&format!("signup:{ip}"), now));
        }
        let throttled = signup_http(
            State(st.clone()),
            headers_with_ip(ip),
            Json(SignupBody {
                invite: "wrong".into(),
                username: "newuser2".into(),
                email: "newuser2@example.co".into(),
                password: "pw-123456".into(),
                display_name: "New User 2".into(),
            }),
        )
        .await;
        assert_eq!(
            throttled.status(),
            axum::http::StatusCode::TOO_MANY_REQUESTS
        );

        // Banned user attempting password rotation gets revoked + 401 without a new cookie.
        let sid = verified_signup(
            &st,
            "banneduser",
            "banned@example.co",
            "pw-123456",
            "Banned",
        )
        .await;
        let mut h = axum::http::HeaderMap::new();
        h.insert("cookie", format!("vo_session={sid}").parse().unwrap());
        st.space.seed_ban("banneduser");
        let rotated = me_password(
            State(st.clone()),
            h,
            Json(PasswordBody {
                old_password: "pw-123456".into(),
                new_password: "pw-new-123456".into(),
            }),
        )
        .await;
        // `session_from_headers` revokes an already-banned cookie with 401 before
        // password verification runs; the post-`revoke_user_everywhere` check guards
        // bans that land mid-request during Argon2/DB work.
        assert_eq!(rotated.status(), axum::http::StatusCode::UNAUTHORIZED);
        assert!(rotated.headers().get("set-cookie").is_none());
        assert!(st.sessions.get(&sid).is_none());
    }
}
