//! Admin invitation management: cryptographically random
//! codes are stored hashed with labels, optional expiry, single-use /
//! max-uses, revocation and usage history. Plaintext tokens are returned
//! once at mint time and never stored or logged.

use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::auth::{session_from_headers, AppState};
use crate::config::SESSION_COOKIE;
use crate::db::{now_secs, InviteRow};
use crate::messages::*;

const INVITE_LABEL_MAX: usize = 64;
const INVITE_DAYS_MIN: i64 = 1;
const INVITE_DAYS_MAX: i64 = 30;
const INVITE_USES_MIN: i64 = 1;
const INVITE_USES_MAX: i64 = 10_000;

pub(crate) fn admin_session(
    state: &AppState,
    headers: &axum::http::HeaderMap,
) -> Result<crate::session::Session, Box<Response>> {
    let _ = SESSION_COOKIE;
    let Some(session) = session_from_headers(state, headers) else {
        return Err(Box::new(
            (
                axum::http::StatusCode::UNAUTHORIZED,
                Json(json!({ "error": ERR_AUTH_REQUIRED })),
            )
                .into_response(),
        ));
    };
    if !session.is_admin {
        return Err(Box::new(
            (
                axum::http::StatusCode::FORBIDDEN,
                Json(json!({ "error": ERR_FORBIDDEN })),
            )
                .into_response(),
        ));
    }
    Ok(session)
}

fn invite_json(row: &InviteRow, now: i64) -> serde_json::Value {
    let active = row.revoked_at.is_none()
        && !row.expires_at.map(|e| now >= e).unwrap_or(false)
        && !row.max_uses.map(|m| row.uses >= m).unwrap_or(false);
    let allowed: Vec<String> = serde_json::from_str(&row.allowed_region_ids).unwrap_or_default();
    json!({
        "id": row.id,
        "label": row.label,
        "createdAt": row.created_at,
        "expiresAt": row.expires_at,
        "maxUses": row.max_uses,
        "uses": row.uses,
        "revokedAt": row.revoked_at,
        "createdBy": row.created_by,
        "kind": row.kind,
        "allowedRegionIds": allowed,
        "active": active,
    })
}

pub async fn list_invites(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> Response {
    if let Err(resp) = admin_session(&state, &headers) {
        return *resp;
    }
    match state.accounts.db().list_invites() {
        Ok(rows) => {
            let now = now_secs();
            let invites: Vec<serde_json::Value> =
                rows.iter().map(|r| invite_json(r, now)).collect();
            (
                axum::http::StatusCode::OK,
                Json(json!({ "invites": invites })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "invite list failed");
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct CreateInviteBody {
    #[serde(default)]
    pub label: String,
    #[serde(default, rename = "expiryDays")]
    pub expiry_days: Option<i64>,
    #[serde(default, rename = "maxUses")]
    pub max_uses: Option<i64>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default, rename = "expiryHours")]
    pub expiry_hours: Option<i64>,
    #[serde(default, rename = "allowedRegionIds")]
    pub allowed_region_ids: Option<Vec<String>>,
}

pub async fn create_invite(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(body): Json<CreateInviteBody>,
) -> Response {
    let admin = match admin_session(&state, &headers) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    let label = body.label.trim().to_string();
    if label.chars().count() > INVITE_LABEL_MAX || label.chars().any(|c| c.is_control()) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_LABEL })),
        )
            .into_response();
    }
    let kind = body.kind.as_deref().unwrap_or("invite");
    if kind != "invite" && kind != "guest_pass" {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_KIND })),
        )
            .into_response();
    }
    let max_uses = body.max_uses.unwrap_or(1);
    if !(INVITE_USES_MIN..=INVITE_USES_MAX).contains(&max_uses) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_MAX_USES })),
        )
            .into_response();
    }
    if kind == "guest_pass" {
        let hours = body.expiry_hours.unwrap_or(12);
        if !(1..=24).contains(&hours) {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_EXPIRY })),
            )
                .into_response();
        }
        let mut regions: Vec<String> = Vec::new();
        for raw in body.allowed_region_ids.unwrap_or_default() {
            let id = raw.trim().to_string();
            if id.is_empty()
                || id.len() > 64
                || !id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                return (
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "error": ERR_BAD_ALLOWED_REGIONS })),
                )
                    .into_response();
            }
            if regions.len() >= 64 {
                return (
                    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({ "error": ERR_BAD_ALLOWED_REGIONS })),
                )
                    .into_response();
            }
            if !regions.contains(&id) {
                regions.push(id);
            }
        }
        let known = state.space.region_ids();
        if regions.iter().any(|id| !known.contains(id)) {
            return (
                axum::http::StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": ERR_BAD_ALLOWED_REGIONS })),
            )
                .into_response();
        }
        let expires_at = now_secs() + hours * 3600;
        match state.accounts.db().create_guest_pass(
            &label,
            &admin.username,
            expires_at,
            max_uses,
            &regions,
        ) {
            Ok(created) => {
                tracing::info!(
                    actor = %crate::session::mask_name(&state.cfg.session_secret, &admin.username),
                    invite_id = %created.id,
                    "guest pass created"
                );
                return (
                    axum::http::StatusCode::OK,
                    Json(json!({
                        "ok": true,
                        "kind": "guest_pass",
                        "id": created.id,
                        "token": created.token,
                        "url": format!("/guest/{}", created.token),
                        "label": created.label,
                        "expiresAt": created.expires_at,
                        "maxUses": created.max_uses,
                        "allowedRegionIds": regions,
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                tracing::error!(err = %e, "guest pass create failed");
                return (
                    axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": ERR_UNAVAILABLE })),
                )
                    .into_response();
            }
        }
    }
    let days = body.expiry_days.unwrap_or(7);
    if !(INVITE_DAYS_MIN..=INVITE_DAYS_MAX).contains(&days) {
        return (
            axum::http::StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({ "error": ERR_BAD_EXPIRY })),
        )
            .into_response();
    }
    let expires_at = now_secs() + days * 24 * 3600;
    match state
        .accounts
        .db()
        .create_invite(&label, &admin.username, expires_at, max_uses)
    {
        Ok(created) => {
            tracing::info!(
                actor = %crate::session::mask_name(&state.cfg.session_secret, &admin.username),
                invite_id = %created.id,
                "invite created"
            );
            (
                axum::http::StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "kind": "invite",
                    "id": created.id,
                    "token": created.token,
                    "label": created.label,
                    "expiresAt": created.expires_at,
                    "maxUses": created.max_uses,
                })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "invite create failed");
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

pub async fn revoke_invite(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let admin = match admin_session(&state, &headers) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    match state.accounts.db().revoke_invite_cascade(&id) {
        Ok((true, guests)) => {
            // Revoking a guest pass also deleted its guest sessions in the
            // same transaction; drop cached sessions and live WS participants
            // immediately (real-time revoke).
            for username in guests {
                state.sessions.forget_all(&username);
                state.space.drop_user_participants(&username);
            }
            tracing::info!(
                actor = %crate::session::mask_name(&state.cfg.session_secret, &admin.username),
                invite_id = %id,
                "invite revoked"
            );
            (axum::http::StatusCode::OK, Json(json!({ "ok": true }))).into_response()
        }
        Ok((false, _)) => (
            axum::http::StatusCode::NOT_FOUND,
            Json(json!({ "error": ERR_NOT_FOUND })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(
                err = %e,
                "invite revoke failed; evicting known guest sessions fail-closed"
            );
            // The timed-out cascade may still commit; evict every guest
            // handle tied to the pass now so cached/live sessions cannot
            // linger until the next ping.
            if let Ok(guests) = state.accounts.db().guest_session_usernames(&id) {
                for username in guests {
                    state.sessions.forget_all(&username);
                    state.space.drop_user_participants(&username);
                }
            }
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

pub async fn invite_usage(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Response {
    if let Err(resp) = admin_session(&state, &headers) {
        return *resp;
    }
    match state.accounts.db().invite_usage(&id) {
        Ok(rows) => {
            let usage: Vec<serde_json::Value> = rows
                .into_iter()
                .map(|(username, used_at)| {
                    json!({
                        "username": username,
                        "usedAt": used_at,
                        "masked": crate::session::mask_name(&state.cfg.session_secret, &username),
                    })
                })
                .collect();
            (axum::http::StatusCode::OK, Json(json!({ "usage": usage }))).into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "invite usage failed");
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}
