//! Authenticated member directory (GET /members): the minimal colleague list
//! used by the chat whisper picker so private notes can be addressed to people
//! who are currently offline. Uses a slim SQL projection (no password hashes or
//! look blobs) and a single Space lock for live online/ban flags.

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::auth::{session_from_headers, AppState};
use crate::messages::*;

const DEFAULT_LIMIT: usize = 500;
const MAX_LIMIT: usize = 1000;

#[derive(Debug, Default, Deserialize)]
pub struct MembersQuery {
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: Option<usize>,
}

pub async fn list_members(
    State(state): State<AppState>,
    Query(params): Query<MembersQuery>,
    headers: axum::http::HeaderMap,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    if session.is_guest() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": ERR_FORBIDDEN })),
        )
            .into_response();
    }
    let limit = params.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
    let offset = params.offset.unwrap_or(0);
    let rows = match state.accounts.db().list_member_summaries(
        &session.username,
        params.q.as_deref(),
        limit,
        offset,
    ) {
        Ok(rows) => rows,
        Err(e) => {
            tracing::error!(err = %e, "member directory load failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    let (online, banned) = state.space.directory_presence_flags();
    let members: Vec<serde_json::Value> = rows
        .into_iter()
        .filter(|row| !banned.contains(&row.username))
        .map(|row| {
            json!({
                "username": row.username,
                "name": row.display_name,
                "hue": row.hue,
                "online": online.contains(&row.username),
            })
        })
        .collect();
    (StatusCode::OK, Json(json!({ "members": members }))).into_response()
}
