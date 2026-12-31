//! Chat image attachments backed by the pluggable async [`BlobStore`] port:
//! - `POST /attachments` accepts raw image bytes (no multipart) from a signed-in
//!   session, sniffs PNG/JPEG/WebP magic + dimensions server-side, rejects
//!   anything over 1 MiB or 4096px, and stores content-addressed bytes via the
//!   configured blob store (`DATA_DIR/attachments/<sha256>` by default, or
//!   S3-compatible object storage) with metadata and atomic quotas in SQL.
//! - `POST /attachments/presign` & `POST /attachments/{id}/commit` provide a
//!   two-step direct-to-cloud upload flow when an S3-compatible `BlobStore` is
//!   configured (verifying magic bytes and dimensions before marking `ready`).
//! - `GET /attachments/{id}` serves an uploaded image to authorized sessions
//!   (uploader pre-bind or DM-thread member, zero staff override) using async
//!   reads for local disk or short-lived presigned GET redirects for cloud.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;

use crate::auth::{session_from_headers, AppState};
use crate::db::{ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_EDGE, ATTACHMENT_MAX_PIXELS};
use crate::messages::*;

const PRESIGN_UPLOAD_TTL_SECS: u64 = 300;
const PRESIGN_DOWNLOAD_TTL_SECS: u64 = 120;

fn epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

/// Return `(mime, width, height)` for a supported image, deriving the type from
/// the bytes (never trusting request headers) and bounding dimensions.
pub fn sniff_image(bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
    let (mime, w, h) = if bytes.len() >= 24
        && bytes[..8] == [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]
        && &bytes[12..16] == b"IHDR"
    {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        ("image/png", w, h)
    } else if bytes.len() >= 4 && bytes[0] == 0xff && bytes[1] == 0xd8 {
        let (w, h) = jpeg_dimensions(bytes)?;
        ("image/jpeg", w, h)
    } else if bytes.len() >= 20 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let (w, h) = webp_dimensions(bytes)?;
        ("image/webp", w, h)
    } else {
        return None;
    };
    if w == 0
        || h == 0
        || w > ATTACHMENT_MAX_EDGE
        || h > ATTACHMENT_MAX_EDGE
        || (w as u64) * (h as u64) > ATTACHMENT_MAX_PIXELS
    {
        return None;
    }
    Some((mime, w, h))
}

fn jpeg_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2usize;
    let n = bytes.len();
    while i + 3 < n {
        if bytes[i] != 0xff {
            return None;
        }
        while i < n && bytes[i] == 0xff {
            i += 1;
        }
        let marker = *bytes.get(i)?;
        i += 1;
        match marker {
            0xd8 => continue,
            0xd9 => return None,
            0x01 | 0xd0..=0xd7 => continue,
            _ => {}
        }
        if i + 1 >= n {
            return None;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > n {
            return None;
        }
        let is_sof = matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc);
        if is_sof {
            if seg_len < 7 {
                return None;
            }
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return Some((w, h));
        }
        if marker == 0xda {
            return None;
        }
        i += seg_len;
    }
    None
}

fn webp_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    let chunk = &bytes[12..16];
    match chunk {
        b"VP8 " => {
            if bytes.len() < 30 || bytes[23..26] != [0x9d, 0x01, 0x2a] {
                return None;
            }
            let w = u16::from_le_bytes([bytes[26], bytes[27]]) as u32 & 0x3fff;
            let h = u16::from_le_bytes([bytes[28], bytes[29]]) as u32 & 0x3fff;
            Some((w, h))
        }
        b"VP8L" => {
            if bytes.len() < 25 || bytes[20] != 0x2f {
                return None;
            }
            let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (bits & 0x3fff) + 1;
            let h = ((bits >> 14) & 0x3fff) + 1;
            Some((w, h))
        }
        b"VP8X" => {
            if bytes.len() < 30 {
                return None;
            }
            let w = (u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]) + 1) & 0xffffff;
            let h = (u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]) + 1) & 0xffffff;
            Some((w, h))
        }
        _ => None,
    }
}

#[derive(Debug, Deserialize)]
pub struct PresignRequest {
    pub mime: String,
    pub size: usize,
}

/// Mint a direct-to-cloud presigned PUT URL when S3-compatible storage is
/// configured. Returns `501` on local-disk deployments so callers fall back to
/// `POST /attachments`.
pub async fn presign_attachment(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(req): Json<PresignRequest>,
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
            Json(json!({
                "error": ERR_FORBIDDEN,
                "message": MSG_FORBIDDEN_GUEST_ATTACHMENT
            })),
        )
            .into_response();
    }
    if !state.blobs.supports_presign() {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({ "error": ERR_UNAVAILABLE, "backend": state.blobs.backend_name() })),
        )
            .into_response();
    }
    if !state
        .login_limiter
        .allow(&format!("upload:{}", session.username))
    {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_RATE_LIMITED })),
        )
            .into_response();
    }
    if !matches!(req.mime.as_str(), "image/png" | "image/jpeg" | "image/webp")
        || req.size == 0
        || req.size > ATTACHMENT_MAX_BYTES
    {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": ERR_ATTACHMENT_INVALID,
                "message": MSG_ATTACHMENT_INVALID_UNSUPPORTED
            })),
        )
            .into_response();
    }
    let key = format!(
        "{}/pending/{}",
        state.space_id.as_str(),
        crate::session::new_id()
    );
    let presigned = match state
        .blobs
        .presign_put(&key, &req.mime, req.size, PRESIGN_UPLOAD_TTL_SECS)
        .await
    {
        Ok(p) => p,
        Err(e) => {
            tracing::error!(err = %e, "blob presign_put failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    match state.accounts.db().reserve_cloud_attachment(
        state.space_id.as_str(),
        &session.username,
        &req.mime,
        &key,
        req.size as i64,
        epoch_ms(),
    ) {
        Ok(Some(id)) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "id": id,
                "uploadUrl": presigned.url,
                "method": presigned.method,
                "expiresAt": presigned.expires_at,
                "contentType": presigned.content_type,
                "maxBytes": presigned.max_bytes,
            })),
        )
            .into_response(),
        Ok(None) => (
            StatusCode::INSUFFICIENT_STORAGE,
            Json(json!({
                "error": ERR_ATTACHMENT_STORAGE_FULL,
                "message": MSG_ATTACHMENT_STORAGE_FULL_PERSISTENT
            })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(err = %e, "reserve cloud attachment failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

/// Verify an uploaded cloud object's size, magic bytes, and dimensions before
/// transitioning the reservation from `pending` to `ready`.
pub async fn commit_attachment(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    let db = state.accounts.db();
    let loc = match db.get_attachment_location(&id) {
        Ok(Some(l)) => l,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "commit attachment lookup failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    if loc.owner_username != session.username || loc.upload_status != "pending" {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": ERR_FORBIDDEN })),
        )
            .into_response();
    }
    let meta = match state.blobs.head(&loc.storage_key).await {
        Ok(Some(m)) => m,
        Ok(None) => return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(
                json!({ "error": ERR_ATTACHMENT_INVALID, "message": MSG_ATTACHMENT_INVALID_EMPTY }),
            ),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(err = %e, "blob head failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    if meta.size == 0 || meta.size > ATTACHMENT_MAX_BYTES as u64 {
        let _ = state.blobs.delete(&loc.storage_key).await;
        let _ = db.delete_attachment_row(state.space_id.as_str(), &id, epoch_ms());
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "error": ERR_ATTACHMENT_TOO_LARGE,
                "message": MSG_ATTACHMENT_TOO_LARGE_LIMIT
            })),
        )
            .into_response();
    }
    // Inspect object header bytes (64 KiB covers PNG IHDR, WebP VP8/L/X, and standard JPEG SOF).
    let prefix = match state.blobs.get_prefix(&loc.storage_key, 65_536).await {
        Ok(Some(bytes)) => bytes,
        _ => {
            let _ = state.blobs.delete(&loc.storage_key).await;
            let _ = db.delete_attachment_row(state.space_id.as_str(), &id, epoch_ms());
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": ERR_ATTACHMENT_INVALID,
                    "message": MSG_ATTACHMENT_INVALID_UNSUPPORTED
                })),
            )
                .into_response();
        }
    };
    let Some((mime, width, height)) = sniff_image(&prefix) else {
        let _ = state.blobs.delete(&loc.storage_key).await;
        let _ = db.delete_attachment_row(state.space_id.as_str(), &id, epoch_ms());
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": ERR_ATTACHMENT_INVALID,
                "message": MSG_ATTACHMENT_INVALID_UNSUPPORTED
            })),
        )
            .into_response();
    };
    match db.mark_attachment_ready(
        state.space_id.as_str(),
        &id,
        crate::db::ReadyAttachment {
            mime,
            width,
            height,
            actual_size: meta.size as i64,
            now_ms: epoch_ms(),
        },
    ) {
        Ok(Some(ready)) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "id": ready.id,
                "mime": ready.mime,
                "width": ready.width,
                "height": ready.height,
                "size": ready.size,
            })),
        )
            .into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(err = %e, "mark attachment ready failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

/// Authenticated upload endpoint: raw body bytes, Content-Type ignored in favor
/// of magic sniffing.
pub async fn upload_attachment(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    body: Bytes,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    if !state
        .login_limiter
        .allow(&format!("upload:{}", session.username))
    {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": ERR_RATE_LIMITED })),
        )
            .into_response();
    }
    if body.is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(
                json!({ "error": ERR_ATTACHMENT_INVALID, "message": MSG_ATTACHMENT_INVALID_EMPTY }),
            ),
        )
            .into_response();
    }
    if body.len() > ATTACHMENT_MAX_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({
                "error": ERR_ATTACHMENT_TOO_LARGE,
                "message": MSG_ATTACHMENT_TOO_LARGE_LIMIT
            })),
        )
            .into_response();
    }
    let Some((mime, width, height)) = sniff_image(&body) else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "error": ERR_ATTACHMENT_INVALID,
                "message": MSG_ATTACHMENT_INVALID_UNSUPPORTED
            })),
        )
            .into_response();
    };
    let is_ephemeral = headers
        .get("x-attachment-scope")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("ephemeral"));
    if !is_ephemeral && session.is_guest() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": ERR_FORBIDDEN,
                "message": MSG_FORBIDDEN_GUEST_ATTACHMENT
            })),
        )
            .into_response();
    }
    if is_ephemeral {
        return match state.space.store_ephemeral_attachment(
            &session.username,
            mime,
            width,
            height,
            body.to_vec(),
        ) {
            Some(meta) => (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "id": meta.id,
                    "mime": meta.mime,
                    "width": meta.width,
                    "height": meta.height,
                    "size": meta.size,
                    "ephemeral": true,
                })),
            )
                .into_response(),
            None => (
                StatusCode::INSUFFICIENT_STORAGE,
                Json(json!({
                    "error": ERR_ATTACHMENT_STORAGE_FULL,
                    "message": MSG_ATTACHMENT_STORAGE_FULL_TEMPORARY
                })),
            )
                .into_response(),
        };
    }
    match state.accounts.db().store_attachment(
        &session.username,
        mime,
        width,
        height,
        &body,
        epoch_ms(),
    ) {
        Ok(Some(meta)) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "id": meta.id,
                "mime": meta.mime,
                "width": meta.width,
                "height": meta.height,
                "size": meta.size,
            })),
        )
            .into_response(),
        Ok(None) => (
            StatusCode::INSUFFICIENT_STORAGE,
            Json(json!({
                "error": ERR_ATTACHMENT_STORAGE_FULL,
                "message": MSG_ATTACHMENT_STORAGE_FULL_PERSISTENT
            })),
        )
            .into_response(),
        Err(e) => {
            tracing::error!(err = %e, "attachment store failed");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response()
        }
    }
}

/// Authenticated image fetch: enforces strict uploader/DM-member ACLs (zero
/// staff override). Uses async `BlobStore` reads for local disk and short-TTL
/// presigned GET redirects for cloud storage backends.
pub async fn get_attachment(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Path(id): Path<String>,
) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    let db = state.accounts.db();
    match db.attachment_access(&id) {
        Ok(Some(access)) => {
            let allowed = if access.message_id.is_empty() {
                access.owner_username == session.username
            } else if access.channel == "dm" {
                db.is_dm_thread_member(&access.room_id, &session.username)
                    .unwrap_or(false)
            } else {
                false
            };
            if !allowed {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": ERR_FORBIDDEN })),
                )
                    .into_response();
            }
        }
        Ok(None) => {
            return match state.space.get_ephemeral_attachment(&id, &session.username) {
                Ok(Some(stored)) => attachment_response(stored),
                Err(_) => (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": ERR_FORBIDDEN })),
                )
                    .into_response(),
                Ok(None) => (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
                )
                    .into_response(),
            };
        }
        Err(e) => {
            tracing::error!(err = %e, "attachment acl lookup failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    }
    let loc = match db.get_attachment_location(&id) {
        Ok(Some(loc)) => loc,
        Ok(None) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
            )
                .into_response()
        }
        Err(e) => {
            tracing::error!(err = %e, "attachment location lookup failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": ERR_UNAVAILABLE })),
            )
                .into_response();
        }
    };
    if loc.upload_status != "ready" {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
        )
            .into_response();
    }
    if loc.storage_backend == "s3" && state.blobs.supports_presign() {
        return match state
            .blobs
            .presign_get(&loc.storage_key, &loc.meta.mime, PRESIGN_DOWNLOAD_TTL_SECS)
            .await
        {
            Ok(signed) => (
                StatusCode::FOUND,
                [
                    (
                        axum::http::header::LOCATION,
                        HeaderValue::from_str(&signed.url).unwrap_or(HeaderValue::from_static("/")),
                    ),
                    (
                        axum::http::header::CACHE_CONTROL,
                        HeaderValue::from_static("private, no-store"),
                    ),
                ],
                Bytes::new(),
            )
                .into_response(),
            Err(e) => {
                tracing::error!(err = %e, "blob presign_get failed");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": ERR_UNAVAILABLE })),
                )
                    .into_response()
            }
        };
    }
    let key = if !loc.sha256.is_empty() {
        loc.sha256
    } else {
        loc.storage_key
    };
    if !key.is_empty() {
        match state.blobs.get(&key).await {
            Ok(Some(bytes)) => {
                return attachment_response(crate::db::StoredAttachment {
                    meta: loc.meta,
                    bytes,
                })
            }
            Ok(None) if loc.legacy_bytes.is_empty() => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": ERR_ATTACHMENT_NOT_FOUND })),
                )
                    .into_response()
            }
            Ok(None) => {}
            Err(e) => {
                tracing::error!(err = %e, "async blob load failed");
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": ERR_UNAVAILABLE })),
                )
                    .into_response();
            }
        }
    }
    attachment_response(crate::db::StoredAttachment {
        meta: loc.meta,
        bytes: loc.legacy_bytes,
    })
}

fn attachment_response(stored: crate::db::StoredAttachment) -> Response {
    (
        StatusCode::OK,
        [
            (
                axum::http::header::CONTENT_TYPE,
                HeaderValue::from_str(&stored.meta.mime)
                    .unwrap_or(HeaderValue::from_static("application/octet-stream")),
            ),
            (
                axum::http::header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
            (
                axum::http::header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=86400, immutable"),
            ),
            (
                axum::http::header::CONTENT_DISPOSITION,
                HeaderValue::from_static("inline"),
            ),
            (
                axum::http::header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static("default-src 'none'; sandbox"),
            ),
        ],
        stored.bytes,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        b.extend_from_slice(&[0, 0, 0, 13]);
        b.extend_from_slice(b"IHDR");
        b.extend_from_slice(&w.to_be_bytes());
        b.extend_from_slice(&h.to_be_bytes());
        b.extend_from_slice(&[8, 6, 0, 0, 0]);
        b
    }

    #[test]
    fn sniffs_png_dimensions_and_rejects_bombs() {
        assert_eq!(sniff_image(&png(640, 480)), Some(("image/png", 640, 480)));
        assert_eq!(sniff_image(&png(0, 480)), None);
        assert_eq!(sniff_image(&png(5000, 10)), None);
        assert_eq!(sniff_image(&png(5000, 5000)), None);
        assert_eq!(sniff_image(b"<svg onload=alert(1)>"), None);
        assert_eq!(sniff_image(b"not an image"), None);
    }

    #[test]
    fn sniffs_jpeg_sof_dimensions() {
        let mut b = vec![0xff, 0xd8];
        b.extend_from_slice(&[0xff, 0xe0]);
        b.extend_from_slice(&[0, 4, 0, 0]);
        b.extend_from_slice(&[0xff, 0xc0, 0, 11, 8]);
        b.extend_from_slice(&480u16.to_be_bytes());
        b.extend_from_slice(&640u16.to_be_bytes());
        b.extend_from_slice(&[3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
        assert_eq!(sniff_image(&b), Some(("image/jpeg", 640, 480)));
        assert_eq!(sniff_image(&b[..8]), None);
    }

    #[test]
    fn sniffs_webp_variants() {
        let mut vp8x = vec![0u8; 30];
        vp8x[..4].copy_from_slice(b"RIFF");
        vp8x[8..12].copy_from_slice(b"WEBP");
        vp8x[12..16].copy_from_slice(b"VP8X");
        vp8x[24..27].copy_from_slice(&[0x7f, 0x02, 0x00]);
        vp8x[27..30].copy_from_slice(&[0xdf, 0x01, 0x00]);
        assert_eq!(sniff_image(&vp8x), Some(("image/webp", 640, 480)));

        let mut vp8l = vec![0u8; 25];
        vp8l[..4].copy_from_slice(b"RIFF");
        vp8l[8..12].copy_from_slice(b"WEBP");
        vp8l[12..16].copy_from_slice(b"VP8L");
        vp8l[20] = 0x2f;
        let bits: u32 = (639) | (479 << 14);
        vp8l[21..25].copy_from_slice(&bits.to_le_bytes());
        assert_eq!(sniff_image(&vp8l), Some(("image/webp", 640, 480)));
    }
}
