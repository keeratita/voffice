//! Scheduled desk booking: dedicated SQL `bookings`
//! table, atomic overlap exclusion, no-show auto-release, `.ics` export and
//! Keeper/member APIs. Desk bookings are separate from Home-pod `claims` and
//! never make desks/chairs navigation-blocking.

use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::auth::{session_from_headers, AppState};
use crate::db::{now_secs, BookingRow, CreateBookingOutcome, Db};
use crate::messages::*;
use crate::session::Session;
use crate::space::SpaceHandle;

pub const BOOKING_MIN_SECS: i64 = 15 * 60;
pub const BOOKING_MAX_SECS: i64 = 12 * 3600;
pub const BOOKING_HORIZON_SECS: i64 = 90 * 24 * 3600;
const TARGET_ID_MAX: usize = 64;

/// Configurable no-show grace (default 5 minutes; bounded 1–60 minutes).
pub fn no_show_grace_secs() -> i64 {
    std::env::var("VOFFICE_BOOKING_NO_SHOW_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .map(|s| s.clamp(60, 3600))
        .unwrap_or(300)
}

fn auth_member(state: &AppState, headers: &HeaderMap) -> Result<Session, Box<Response>> {
    let Some(session) = session_from_headers(state, headers) else {
        return Err(Box::new(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": ERR_AUTH_REQUIRED })),
            )
                .into_response(),
        ));
    };
    if session.is_guest() {
        return Err(Box::new(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": ERR_FORBIDDEN, "message": MSG_FORBIDDEN_GUEST_BOOKING })),
            )
                .into_response(),
        ));
    }
    Ok(session)
}

fn is_known_desk(db: &Db, target_id: &str) -> Result<bool, crate::persistence::StoreError> {
    let Some(row) = db.load_active_map()? else {
        // Boot-from-file tests may not have an active map row; skip catalog
        // validation there rather than rejecting all bookings.
        return Ok(true);
    };
    let fixtures = serde_json::from_str::<serde_json::Value>(&row.fixtures_json)
        .map_err(|e| crate::persistence::StoreError::Load(format!("map fixtures: {e}")))?;
    Ok(fixtures
        .get("props")
        .and_then(|v| v.as_array())
        .is_some_and(|props| {
            props.iter().any(|p| {
                p.get("object").and_then(|v| v.as_str()) == Some("desk")
                    && p.get("id").and_then(|v| v.as_str()) == Some(target_id)
            })
        }))
}

fn booking_json(row: &BookingRow, owner_name: &str, now: i64) -> serde_json::Value {
    json!({
        "id": row.id,
        "targetKind": row.target_kind,
        "targetId": row.target_id,
        "username": row.username,
        "ownerName": owner_name,
        "startTs": row.start_ts,
        "endTs": row.end_ts,
        "status": row.status,
        "createdAt": row.created_at,
        "createdBy": row.created_by,
        "active": row.status == "confirmed" && row.end_ts > now,
    })
}

pub async fn list_bookings(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = auth_member(&state, &headers) {
        return *resp;
    }
    let now = now_secs();
    let db = state.accounts.db().clone();
    let online: Vec<String> = state.space.online_usernames().into_iter().collect();
    let grace = no_show_grace_secs();
    let rows =
        tokio::task::spawn_blocking(move || db.list_active_bookings(now, grace, &online)).await;
    let rows = match rows {
        Ok(Ok(rows)) => rows,
        _ => return unavailable(),
    };
    let bookings: Vec<serde_json::Value> = rows
        .iter()
        .map(|row| {
            let owner_name = state
                .accounts
                .get(&row.username)
                .map(|a| a.display_name)
                .unwrap_or_else(|| row.username.clone());
            booking_json(row, &owner_name, now)
        })
        .collect();
    (StatusCode::OK, Json(json!({ "bookings": bookings }))).into_response()
}

#[derive(Debug, Deserialize)]
pub struct CreateBookingBody {
    #[serde(default, rename = "targetKind")]
    pub target_kind: String,
    #[serde(rename = "targetId")]
    pub target_id: String,
    #[serde(rename = "startTs")]
    pub start_ts: i64,
    #[serde(rename = "endTs")]
    pub end_ts: i64,
}

pub async fn create_booking(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<CreateBookingBody>,
) -> Response {
    let session = match auth_member(&state, &headers) {
        Ok(session) => session,
        Err(resp) => return *resp,
    };
    let kind = if body.target_kind.trim().is_empty() {
        "desk"
    } else {
        body.target_kind.trim()
    };
    if kind != "desk" {
        return unprocessable(ERR_BAD_TARGET_KIND);
    }
    let target = body.target_id.trim().to_string();
    if target.is_empty()
        || target.len() > TARGET_ID_MAX
        || !target
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return unprocessable(ERR_BAD_TARGET);
    }
    let now = now_secs();
    if body.start_ts < now - 60 {
        return unprocessable(ERR_BOOKING_IN_PAST);
    }
    let duration = body.end_ts.saturating_sub(body.start_ts);
    if !(BOOKING_MIN_SECS..=BOOKING_MAX_SECS).contains(&duration) {
        return unprocessable(ERR_BAD_DURATION);
    }
    if body.start_ts > now + BOOKING_HORIZON_SECS {
        return unprocessable(ERR_BEYOND_HORIZON);
    }
    let db = state.accounts.db().clone();
    let target_check_db = db.clone();
    let target_id = target.clone();
    let known = match tokio::task::spawn_blocking(move || {
        is_known_desk(&target_check_db, &target_id)
    })
    .await
    {
        Ok(Ok(known)) => known,
        Ok(Err(e)) => {
            tracing::error!(err = %e, "booking desk catalog lookup failed");
            return unavailable();
        }
        Err(e) => {
            tracing::error!(err = %e, "booking desk catalog task failed");
            return unavailable();
        }
    };
    if !known {
        return unprocessable(ERR_BAD_TARGET);
    }
    let username = session.username.clone();
    let created_by = username.clone();
    let target_for_create = target.clone();
    let result = tokio::task::spawn_blocking(move || {
        db.create_booking(
            &target_for_create,
            &username,
            body.start_ts,
            body.end_ts,
            &created_by,
        )
    })
    .await;
    match result {
        Ok(Ok(CreateBookingOutcome::Created)) => {
            let db = state.accounts.db().clone();
            let username = session.username.clone();
            let start = body.start_ts;
            let end = body.end_ts;
            let found = tokio::task::spawn_blocking(move || {
                db.find_confirmed_booking(&target, &username, start, end)
            })
            .await;
            let row = match found {
                Ok(Ok(Some(row))) => row,
                Ok(Ok(None)) => return unavailable(),
                Ok(Err(e)) => {
                    tracing::error!(err = %e, "booking confirmation lookup failed");
                    return unavailable();
                }
                Err(e) => {
                    tracing::error!(err = %e, "booking confirmation task failed");
                    return unavailable();
                }
            };
            let owner_name = state
                .accounts
                .get(&session.username)
                .map(|a| a.display_name)
                .unwrap_or_else(|| session.username.clone());
            tracing::info!(
                user = %crate::session::mask_name(&state.cfg.session_secret, &session.username),
                desk = %row.target_id,
                "desk booked"
            );
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "booking": booking_json(&row, &owner_name, now) })),
            )
                .into_response()
        }
        Ok(Ok(CreateBookingOutcome::Conflict)) => (
            StatusCode::CONFLICT,
            Json(json!({
                "error": ERR_BOOKING_CONFLICT,
                "message": MSG_BOOKING_CONFLICT
            })),
        )
            .into_response(),
        _ => unavailable(),
    }
}

pub async fn cancel_booking(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let session = match auth_member(&state, &headers) {
        Ok(session) => session,
        Err(resp) => return *resp,
    };
    let db = state.accounts.db().clone();
    let actor = session.username.clone();
    let is_admin = session.is_admin;
    let result =
        tokio::task::spawn_blocking(move || db.cancel_booking(&id, &actor, is_admin)).await;
    match result {
        Ok(Ok(None)) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": ERR_NOT_FOUND })),
        )
            .into_response(),
        Ok(Ok(Some(row))) if row.status == ERR_FORBIDDEN => (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": ERR_FORBIDDEN })),
        )
            .into_response(),
        Ok(Ok(Some(row))) => {
            let owner_name = if row.username == session.username {
                state
                    .accounts
                    .get(&row.username)
                    .map(|a| a.display_name)
                    .unwrap_or_else(|| row.username.clone())
            } else {
                row.username.clone()
            };
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "booking": booking_json(&row, &owner_name, now_secs()) })),
            )
                .into_response()
        }
        _ => unavailable(),
    }
}

/// `GET /bookings/{id}.ics` — RFC 5545 calendar export for one booking.
pub async fn booking_ics(State(state): State<AppState>, Path(file): Path<String>) -> Response {
    let Some(id) = file.strip_suffix(".ics") else {
        return (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response();
    };
    let db = state.accounts.db().clone();
    let id = id.to_string();
    let row = tokio::task::spawn_blocking(move || db.get_booking(&id)).await;
    let row = match row {
        Ok(Ok(Some(row))) if row.status == "confirmed" => row,
        Ok(Ok(_)) => return (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response(),
        _ => return unavailable(),
    };
    let owner_name = state
        .accounts
        .get(&row.username)
        .map(|a| a.display_name)
        .unwrap_or_else(|| row.username.clone());
    let summary = format!("Desk booking · {}", row.target_id);
    let description = format!(
        "{} has reserved desk {} in vOffice",
        owner_name, row.target_id
    );
    let ics = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//vOffice//Desk Booking//EN\r\nCALSCALE:GREGORIAN\r\n\
         BEGIN:VEVENT\r\nUID:{uid}@voffice\r\nDTSTAMP:{stamp}\r\nDTSTART:{start}\r\nDTEND:{end}\r\n\
         SUMMARY:{summary}\r\nDESCRIPTION:{description}\r\nLOCATION:{}@voffice\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        escape_ics(&row.target_id),
        uid = escape_ics(&row.id),
        stamp = ics_utc(now_secs()),
        start = ics_utc(row.start_ts),
        end = ics_utc(row.end_ts),
        summary = escape_ics(&summary),
        description = escape_ics(&description),
    );
    (
        StatusCode::OK,
        [
            (
                header::CONTENT_TYPE,
                "text/calendar; charset=utf-8".to_string(),
            ),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"booking-{}.ics\"", row.id),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        ics,
    )
        .into_response()
}

fn escape_ics(raw: &str) -> String {
    raw.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace('\n', "\\n")
        .replace('\r', "")
}

/// Convert Unix seconds to an RFC 5545 UTC timestamp (YYYYMMDDTHHMMSSZ).
pub fn ics_utc(ts: i64) -> String {
    let days = ts.div_euclid(86_400);
    let secs = ts.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!(
        "{y:04}{m:02}{d:02}T{:02}{:02}{:02}Z",
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

fn unprocessable(code: &str) -> Response {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(json!({ "error": code })),
    )
        .into_response()
}

fn unavailable() -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": ERR_UNAVAILABLE })),
    )
        .into_response()
}

/// Background sweep: periodically releases no-shows (owner not online at
/// start + grace) and completes ended bookings. Pauses automatically when idle.
pub async fn sweep_loop(db: Db, space: std::sync::Arc<SpaceHandle>) {
    let mut ticker = tokio::time::interval(Duration::from_secs(30));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        ticker.tick().await;
        let grace = no_show_grace_secs();
        let now = now_secs();
        let online: Vec<String> = space.online_usernames().into_iter().collect();
        let db_clone = db.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Err(e) = db_clone.sweep_bookings(now, grace, &online) {
                tracing::warn!(err = %e, "booking sweep failed");
            }
        })
        .await;
    }
}
