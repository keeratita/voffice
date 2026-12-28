//! Scoped revocable guest links:
//! `GET /guest/{token}` atomically consumes one use of a Keeper-minted
//! `guest_pass` invitation and issues a lowest-rank guest session cookie.
//! Guest sessions are bounded by the pass expiry and geofenced to optional
//! logical Region ids; revocation deletes their sessions and drops live WS.

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use cookie::time as cookie_time;
use serde_json::json;

use crate::auth::{client_ip, session_cookie, AppState};
use crate::db::now_secs;
use crate::messages::*;
use crate::session::hue_of;

const GUEST_TOKEN_MIN: usize = 24;
const GUEST_TOKEN_MAX: usize = 128;

pub async fn redeem_guest_pass(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
) -> Response {
    let ip = client_ip(&headers);
    if !state.login_limiter.allow(&format!("guest:{ip}")) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_TOO_MANY_ATTEMPTS, "message": MSG_TOO_MANY_ATTEMPTS })),
        )
            .into_response();
    }
    if token.len() < GUEST_TOKEN_MIN
        || token.len() > GUEST_TOKEN_MAX
        || !token.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return invalid_guest_pass();
    }
    let db = state.accounts.db().clone();
    let issued = tokio::task::spawn_blocking(move || {
        db.redeem_guest_pass(&token, "Guest", &hue_of("Guest"))
    })
    .await;
    match issued {
        Ok(Ok(Some(session))) => {
            let remaining = (session.expires_at - now_secs()).max(1);
            let cookie = session_cookie(
                &session.session_id,
                state.cfg.https(),
                Some(cookie_time::Duration::seconds(remaining)),
            );
            tracing::info!(
                pass = %crate::session::mask_name(&state.cfg.session_secret, &session.username),
                "guest pass redeemed"
            );
            (
                StatusCode::SEE_OTHER,
                [
                    (header::LOCATION, "/".to_string()),
                    (header::SET_COOKIE, cookie.to_string()),
                    (header::CACHE_CONTROL, "no-store".to_string()),
                    (header::REFERRER_POLICY, "no-referrer".to_string()),
                ],
                "",
            )
                .into_response()
        }
        Ok(Ok(None)) => invalid_guest_pass(),
        _ => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": ERR_UNAVAILABLE })),
        )
            .into_response(),
    }
}

fn invalid_guest_pass() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": ERR_GUEST_PASS_INVALID,
            "message": MSG_GUEST_PASS_INVALID
        })),
    )
        .into_response()
}
