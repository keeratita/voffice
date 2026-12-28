//! Self-service password reset:
//! Tier 1 (zero-infra): a Keeper mints a 15-minute single-use hashed link
//!   via `POST /admin/accounts/{username}/reset-token`. Redeeming it updates
//!   the Argon2id hash and atomically revokes every session + live WebSocket.
//! Tier 2 (optional unattended delivery) lives in `forgot_password` once an
//!   operator provides a delivery channel; without one it is disabled.
//!
//! Plaintext tokens are returned once at mint time and never stored or logged;
//! only their peppered SHA-256 hash lives in SQLite.

use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::accounts::{hash_password, normalize_username, validate_password};
use crate::auth::{client_ip, AppState};
use crate::invites::admin_session;
use crate::messages::*;
use crate::session::mask_name;

use super::reset_delivery;

pub const RESET_TOKEN_TTL_SECS: i64 = 15 * 60;
const RESET_TOKEN_MIN: usize = 16;
const RESET_TOKEN_MAX: usize = 256;

/// Keeper-only: mint a fresh 15-minute single-use reset link for an account.
pub async fn create_reset_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(username): Path<String>,
) -> Response {
    let admin = match admin_session(&state, &headers) {
        Ok(session) => session,
        Err(resp) => return *resp,
    };
    let Some(username) = normalize_username(&username).ok() else {
        return no_account();
    };
    if state.accounts.get(&username).is_none() {
        return no_account();
    }
    let db = state.accounts.db().clone();
    let mint_user = username.clone();
    let actor = admin.username.clone();
    let created = tokio::task::spawn_blocking(move || {
        db.create_reset_token(&mint_user, &actor, RESET_TOKEN_TTL_SECS)
    })
    .await;
    match created {
        Ok(Ok(Some(minted))) => {
            tracing::info!(
                actor = %mask_name(&state.cfg.session_secret, &admin.username),
                user = %mask_name(&state.cfg.session_secret, &username),
                "password reset token minted"
            );
            let cookie = "private, no-store";
            (
                axum::http::StatusCode::OK,
                [
                    ("cache-control", cookie.to_string()),
                    ("referrer-policy", "no-referrer".to_string()),
                ],
                Json(json!({
                    "ok": true,
                    "username": username,
                    "token": minted.token,
                    "url": format!("/reset?token={}", minted.token),
                    "expiresAt": minted.expires_at,
                    "expiresInSeconds": RESET_TOKEN_TTL_SECS,
                })),
            )
                .into_response()
        }
        Ok(Ok(None)) => no_account(),
        _ => unavailable(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ResetRedeemBody {
    pub token: String,
    #[serde(rename = "newPassword")]
    pub new_password: String,
}

/// Redeem a reset token: validate password first, hash off the async workers,
/// then atomically consume token + rotate the stored hash. Every existing
/// session and live socket for the account is revoked immediately.
pub async fn redeem_reset(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ResetRedeemBody>,
) -> Response {
    let ip = client_ip(&headers);
    if !state.login_limiter.allow(&format!("reset:{ip}")) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    let token = body.token.trim().to_string();
    if token.len() < RESET_TOKEN_MIN || token.len() > RESET_TOKEN_MAX {
        return invalid_reset();
    }
    if let Err(message) = validate_password(&body.new_password) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_PASSWORD, "message": message })),
        )
            .into_response();
    }
    let new_password = body.new_password.clone();
    let hashed = state
        .auth_workers
        .run(move || hash_password(&new_password))
        .await;
    let new_hash = match hashed {
        Some(Ok(hash)) => hash,
        _ => return unavailable(),
    };
    let db = state.accounts.db().clone();
    let db_for_redeem = db.clone();
    let token_for_redeem = token.clone();
    let redeemed = tokio::task::spawn_blocking(move || {
        db_for_redeem.redeem_reset_token(&token_for_redeem, &new_hash)
    })
    .await;
    let account = match redeemed {
        Ok(Ok(Some(account))) => account,
        Ok(Ok(None)) => return invalid_reset(),
        _ => {
            // A write timeout may still commit the password/token update; look
            // up the token's account and revoke all access fail-closed.
            if let Ok(Some(username)) = db.reset_token_username(&token) {
                revoke_account_access(&state, &username);
            }
            return unavailable();
        }
    };
    revoke_account_access(&state, &account.username);
    tracing::info!(
        user = %mask_name(&state.cfg.session_secret, &account.username),
        "password reset redeemed"
    );
    (
        axum::http::StatusCode::OK,
        [("referrer-policy", "no-referrer".to_string())],
        Json(json!({ "ok": true })),
    )
        .into_response()
}

/// Credential rotation helper shared by reset flows: drop persisted sessions
/// (also satisfying the WS ping check) and immediately evict live participants.
pub fn revoke_account_access(state: &AppState, username: &str) {
    state.sessions.revoke_all(username);
    state.space.drop_user_participants(username);
}

#[derive(Debug, Deserialize)]
pub struct ForgotPasswordBody {
    #[serde(default)]
    pub username: String,
}

/// Optional Tier 2 self-service reset: returns one enumeration-safe
/// response for existing, missing, invalid and never-existing usernames. Only
/// configured deployments (webhook or operator SMTP mailbox) accept the
/// request; per-IP and per-username buckets cap abuse independently.
pub async fn forgot_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ForgotPasswordBody>,
) -> Response {
    if !reset_delivery::delivery_enabled() {
        return (
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": ERR_FORGOT_PASSWORD_DISABLED,
                "message": MSG_FORGOT_PASSWORD_DISABLED
            })),
        )
            .into_response();
    }
    let ip = client_ip(&headers);
    if !state.login_limiter.allow(&format!("forgot-ip:{ip}")) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    let normalized = normalize_username(body.username.trim()).ok();
    let bucket = normalized.clone().unwrap_or_else(|| "invalid".to_string());
    if !state.login_limiter.allow(&format!("forgot-user:{bucket}")) {
        return (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    // Always perform the same hashed-token DB transaction, whether or not the
    // account exists, so missing accounts do not return conspicuously faster.
    let lookup = normalized.clone().unwrap_or_else(|| "invalid".to_string());
    let lookup_for_db = lookup.clone();
    let db = state.accounts.db().clone();
    let minted = tokio::task::spawn_blocking(move || {
        db.create_reset_token(&lookup_for_db, "self-service", RESET_TOKEN_TTL_SECS)
    })
    .await;
    let minted = match minted {
        Ok(Ok(token)) => {
            if normalized.is_some() && state.accounts.get(&lookup).is_some() {
                token
            } else {
                None
            }
        }
        _ => None,
    };
    if let (Some(username), Some(minted)) = (normalized, minted) {
        let base = reset_delivery::public_base(&state.cfg.origin);
        let url = reset_delivery::reset_link(&base, &minted.token);
        tracing::info!(
            user = %mask_name(&state.cfg.session_secret, &username),
            "self-service password reset link requested"
        );
        // Deliver off the request path so response latency is identical for
        // existing and nonexistent usernames (no timing enumeration oracle).
        tokio::spawn(async move {
            if let Err(err) = reset_delivery::deliver(&username, &url, minted.expires_at).await {
                tracing::warn!(%err, "self-service reset delivery failed");
            }
        });
    }
    (
        axum::http::StatusCode::OK,
        [
            ("cache-control", "no-store".to_string()),
            ("referrer-policy", "no-referrer".to_string()),
        ],
        Json(json!({ "ok": true, "message": MSG_FORGOT_CONFIRMATION })),
    )
        .into_response()
}

fn invalid_reset() -> Response {
    (
        axum::http::StatusCode::BAD_REQUEST,
        Json(json!({
            "error": ERR_RESET_TOKEN_INVALID,
            "message": MSG_RESET_TOKEN_INVALID,
        })),
    )
        .into_response()
}

fn no_account() -> Response {
    (
        axum::http::StatusCode::NOT_FOUND,
        Json(json!({ "error": ERR_NO_ACCOUNT })),
    )
        .into_response()
}

fn unavailable() -> Response {
    (
        axum::http::StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": ERR_UNAVAILABLE })),
    )
        .into_response()
}
