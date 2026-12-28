//! Map Editor HTTP surface: active map/fixtures aliases, immutable
//! versioned URLs, and Keeper-only validation/publish endpoints.

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde_json::json;

use crate::auth::{session_from_headers, AppState};
use crate::db::{now_secs, MapRow};
use crate::infra::map_compiler::{compile_spec_json, Diagnostic};
use crate::messages::*;

pub const MAX_SPEC_BYTES: usize = 2 * 1024 * 1024;

type ApiResult<T> = Result<T, Box<Response>>;

fn admin_session(state: &AppState, headers: &HeaderMap) -> ApiResult<crate::session::Session> {
    let Some(session) = session_from_headers(state, headers) else {
        return Err(Box::new(
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": ERR_AUTH_REQUIRED })),
            )
                .into_response(),
        ));
    };
    if !session.is_admin {
        return Err(Box::new(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": ERR_FORBIDDEN })),
            )
                .into_response(),
        ));
    }
    Ok(session)
}

fn json_bytes(
    body: String,
    cache: Option<&'static str>,
    extra: Option<(&'static str, String)>,
) -> Response {
    let mut resp = (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, cache.unwrap_or("no-cache")),
        ],
        body,
    )
        .into_response();
    if let Some((name, value)) = extra {
        if let Ok(v) = HeaderValue::from_str(&value) {
            resp.headers_mut().insert(name, v);
        } else if let Ok(v) = header::HeaderName::from_bytes(name.as_bytes()) {
            resp.headers_mut().insert(v, HeaderValue::from_static(""));
        }
    }
    resp
}

fn inject_revision(doc_json: &str, map_id: &str, rev: i64) -> String {
    match serde_json::from_str::<serde_json::Value>(doc_json) {
        Ok(mut v) => {
            if let Some(obj) = v.as_object_mut() {
                obj.insert("mapId".into(), json!(map_id));
                obj.insert("mapRev".into(), json!(rev));
            }
            v.to_string()
        }
        Err(_) => doc_json.to_string(),
    }
}

fn disk_map(clean: &str) -> Option<String> {
    if clean.is_empty() || clean.split('/').any(|s| s == "..") {
        return None;
    }
    let bases = [
        std::path::PathBuf::from("maps"),
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|p| p.join("maps"))
            .unwrap_or_default(),
    ];
    for base in bases {
        if let Ok(bytes) = std::fs::read_to_string(base.join(clean)) {
            return Some(bytes);
        }
    }
    None
}

/// `/maps/{*path}`: active aliases (`office.json`, `layout-fixtures.json`),
/// immutable `/maps/{id}/{rev}/{office,fixtures}.json`, or static dev files.
pub async fn map_file_route(State(state): State<AppState>, Path(path): Path<String>) -> Response {
    let clean: String = path
        .split('/')
        .filter(|s| !s.is_empty() && *s != "..")
        .collect::<Vec<_>>()
        .join("/");
    if clean.is_empty() {
        return (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response();
    }
    let db = state.accounts.db();
    let parts: Vec<&str> = clean.split('/').collect();
    if parts.len() == 1 {
        if let Some(row) = db.load_active_map().ok().flatten() {
            match parts[0] {
                "office.json" => {
                    let body = inject_revision(&row.map_doc_json, &row.map_id, row.revision);
                    return json_bytes(
                        body,
                        Some("no-cache"),
                        Some(("x-map-rev", row.revision.to_string())),
                    );
                }
                "layout-fixtures.json" => {
                    return json_bytes(
                        row.fixtures_json,
                        Some("no-cache"),
                        Some(("x-map-rev", row.revision.to_string())),
                    );
                }
                _ => {}
            }
        }
    } else if parts.len() == 3 {
        let map_id = parts[0];
        if let Ok(rev) = parts[1].parse::<i64>() {
            if let Some(row) = db.load_map_revision(map_id, rev).ok().flatten() {
                let immutable = "private, max-age=31536000, immutable";
                match parts[2] {
                    "office.json" => return json_bytes(row.map_doc_json, Some(immutable), None),
                    "fixtures.json" => return json_bytes(row.fixtures_json, Some(immutable), None),
                    _ => {}
                }
            } else if parts[2] == "office.json" || parts[2] == "fixtures.json" {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": ERR_MAP_REVISION_NOT_FOUND })),
                )
                    .into_response();
            }
        }
    }
    // Dev/static fallback (e.g. layout-v2.json source for local workflows).
    if let Some(body) = disk_map(&clean) {
        return json_bytes(body, None, None);
    }
    (StatusCode::NOT_FOUND, MSG_HTTP_NOT_FOUND).into_response()
}

fn extract_spec(body: &Bytes) -> ApiResult<serde_json::Value> {
    if body.len() > MAX_SPEC_BYTES + 4096 {
        return Err(Box::new((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "ok": false,
                "error": ERR_SPEC_TOO_LARGE,
                "diagnostics": [Diagnostic { severity: "error".into(), code: ERR_SPEC_TOO_LARGE.into(), message: layout_spec_too_large_message(MAX_SPEC_BYTES), focus_rect: None, entity_id: None }],
            })),
        )
            .into_response()));
    }
    let value: serde_json::Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(e) => {
            return Err(Box::new(
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "ok": false, "error": ERR_BAD_JSON, "message": e.to_string() })),
                )
                    .into_response(),
            ));
        }
    };
    // Accept either { spec: <LayoutSpec> } or a bare LayoutSpec JSON object.
    let spec = if value.get("spec").is_some() {
        value
            .get("spec")
            .cloned()
            .unwrap_or(serde_json::Value::Null)
    } else {
        value
    };
    if !spec.is_object() {
        return Err(Box::new((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "ok": false,
                "error": ERR_BAD_SPEC,
                "diagnostics": [Diagnostic { severity: "error".into(), code: "spec_invalid_shape".into(), message: MSG_LAYOUT_SPEC_INVALID_SHAPE.into(), focus_rect: None, entity_id: None }],
            })),
        )
            .into_response()));
    }
    Ok(spec)
}

fn compile_body(body: &Bytes) -> ApiResult<crate::infra::map_compiler::CompiledMap> {
    let spec = extract_spec(body)?;
    let text = serde_json::to_string(&spec).unwrap_or_default();
    if text.len() > MAX_SPEC_BYTES {
        return Err(Box::new((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "ok": false,
                "error": ERR_SPEC_TOO_LARGE,
                "diagnostics": [Diagnostic { severity: "error".into(), code: ERR_SPEC_TOO_LARGE.into(), message: layout_spec_too_large_message(MAX_SPEC_BYTES), focus_rect: None, entity_id: None }],
            })),
        )
            .into_response()));
    }
    match compile_spec_json(&text) {
        Ok(c) => Ok(c),
        Err(diags) => Err(Box::new(
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "ok": false, "diagnostics": diags })),
            )
                .into_response(),
        )),
    }
}

pub async fn validate_map(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = admin_session(&state, &headers) {
        return *resp;
    }
    match compile_body(&body) {
        Ok(c) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "diagnostics": [],
                "summary": c.summary,
            })),
        )
            .into_response(),
        Err(resp) => *resp,
    }
}

pub async fn publish_map(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(map_id): Path<String>,
    body: Bytes,
) -> Response {
    let admin = match admin_session(&state, &headers) {
        Ok(s) => s,
        Err(resp) => return *resp,
    };
    if map_id != "default" {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "ok": false, "error": ERR_MAP_NOT_FOUND })),
        )
            .into_response();
    }
    let compiled = match compile_body(&body) {
        Ok(c) => c,
        Err(resp) => return *resp,
    };
    let db = state.accounts.db();
    let current = match db.load_active_map() {
        Ok(row) => row,
        Err(e) => {
            tracing::error!(err = %e, "active map load failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "ok": false, "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    let next_rev = current
        .as_ref()
        .filter(|r| r.map_id == map_id)
        .map(|r| r.revision + 1)
        .unwrap_or(1);
    if next_rev > u32::MAX as i64 {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "ok": false, "error": ERR_REVISION_OVERFLOW })),
        )
            .into_response();
    }
    let row = MapRow {
        map_id: map_id.clone(),
        revision: next_rev,
        name: compiled.name.clone(),
        profile: compiled.profile.clone(),
        spec_json: compiled.spec_json.clone(),
        map_doc_json: compiled.map_doc_json.clone(),
        fixtures_json: compiled.fixtures_json.clone(),
        is_active: true,
        updated_at: now_secs(),
        updated_by: admin.username.clone(),
    };
    if let Err(e) = db.save_active_map(&row) {
        tracing::error!(err = %e, "map publish save failed");
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "ok": false, "error": ERR_UNAVAILABLE })),
        )
            .into_response();
    }
    tracing::info!(
        actor = %crate::session::mask_name(&state.cfg.session_secret, &admin.username),
        map_id = %map_id,
        revision = next_rev,
        "map published"
    );
    state.space.reload_map(
        std::sync::Arc::new(compiled.map_doc),
        &map_id,
        next_rev as u32,
    );
    let map_ref = format!("/maps/{map_id}/{next_rev}/office.json");
    let fixtures_ref = format!("/maps/{map_id}/{next_rev}/fixtures.json");
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "mapId": map_id,
            "mapRev": next_rev,
            "name": compiled.name,
            "profile": compiled.profile,
            "mapRef": map_ref,
            "fixturesRef": fixtures_ref,
            "summary": compiled.summary,
        })),
    )
        .into_response()
}

pub async fn list_maps(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(resp) = admin_session(&state, &headers) {
        return *resp;
    }
    match state.accounts.db().list_maps() {
        Ok(rows) => {
            let list: Vec<serde_json::Value> = rows
                .iter()
                .map(|r| {
                    json!({
                        "mapId": r.map_id,
                        "revision": r.revision,
                        "name": r.name,
                        "profile": r.profile,
                        "active": r.is_active,
                        "updatedAt": r.updated_at,
                        "updatedBy": r.updated_by,
                    })
                })
                .collect();
            (StatusCode::OK, Json(json!({ "maps": list }))).into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "map list failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

pub async fn get_map(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(map_id): Path<String>,
) -> Response {
    if let Err(resp) = admin_session(&state, &headers) {
        return *resp;
    }
    let row = match state.accounts.db().load_active_map() {
        Ok(Some(r)) if r.map_id == map_id => r,
        Ok(_) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": ERR_MAP_NOT_FOUND })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "map load failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    let spec: serde_json::Value =
        serde_json::from_str(&row.spec_json).unwrap_or(serde_json::Value::Null);
    let map_doc: serde_json::Value =
        serde_json::from_str(&row.map_doc_json).unwrap_or(serde_json::Value::Null);
    let fixtures: serde_json::Value =
        serde_json::from_str(&row.fixtures_json).unwrap_or(serde_json::Value::Null);
    (
        StatusCode::OK,
        Json(json!({
            "mapId": row.map_id,
            "revision": row.revision,
            "name": row.name,
            "profile": row.profile,
            "spec": spec,
            "mapDoc": map_doc,
            "fixtures": fixtures,
            "updatedAt": row.updated_at,
            "updatedBy": row.updated_by,
        })),
    )
        .into_response()
}
