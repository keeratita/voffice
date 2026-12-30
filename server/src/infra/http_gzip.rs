//! HTTP response gzip negotiation and JSON/text response-compression
//! middleware shared by the API routes.

use std::io::Write;

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use flate2::write::GzEncoder;
use flate2::Compression;
use http_body::Body as _;

use crate::messages::{ERR_UNAVAILABLE, MSG_HTTP_SERVER_BUSY};

/// Minimum body size before compression is attempted.
pub const HTTP_GZIP_MIN_BYTES: usize = 512;
/// Upper bound for buffering a compressible response. Bodies whose known size
/// exceeds this are passed through unchanged rather than failing the request.
const MAX_BUFFERED_BODY_BYTES: usize = 8 * 1024 * 1024;

/// True when `Accept-Encoding` permits `gzip` (respecting `q=0` rejections).
pub fn accepts_gzip(headers: &HeaderMap) -> bool {
    let Some(raw) = headers
        .get(header::ACCEPT_ENCODING)
        .and_then(|v| v.to_str().ok())
    else {
        return false;
    };
    let mut wildcard: Option<f32> = None;
    for part in raw.split(',') {
        let mut pieces = part.split(';').map(str::trim);
        let Some(token) = pieces.next() else {
            continue;
        };
        let mut q = 1.0f32;
        for param in pieces {
            if let Some(val) = param.strip_prefix("q=") {
                q = val.trim().parse::<f32>().unwrap_or(0.0);
            }
        }
        if token.eq_ignore_ascii_case("gzip") {
            return q > 0.0;
        }
        if token == "*" {
            wildcard = Some(q);
        }
    }
    wildcard.is_some_and(|q| q > 0.0)
}

/// Compress bytes with gzip (fast level) if they meet the minimum size and
/// strictly shrink.
pub fn gzip_bytes(raw: &[u8]) -> Option<Vec<u8>> {
    if raw.len() < HTTP_GZIP_MIN_BYTES {
        return None;
    }
    let mut encoder = GzEncoder::new(Vec::with_capacity(raw.len() / 4), Compression::fast());
    if encoder.write_all(raw).is_err() {
        return None;
    }
    let compressed = encoder.finish().ok()?;
    if compressed.len() < raw.len() {
        Some(compressed)
    } else {
        None
    }
}

pub async fn api_gzip(req: axum::extract::Request, next: axum::middleware::Next) -> Response {
    // Route-agnostic compression: compress JSON and plain-text bodies only,
    // skipping WebSocket upgrades, already-encoded payloads, and static
    // HTML/JS/CSS/image/font assets served directly by the release host.
    if req.headers().contains_key(header::UPGRADE) {
        return next.run(req).await;
    }
    let wants_gzip = accepts_gzip(req.headers());
    let resp = next.run(req).await;
    if resp.status() != StatusCode::OK || resp.headers().contains_key(header::CONTENT_ENCODING) {
        return resp;
    }
    let compressible = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| {
            ct.starts_with("application/json")
                || ct.starts_with("text/plain")
                || ct.starts_with("text/calendar")
        });
    if !compressible {
        return resp;
    }
    // Known oversized bodies pass through untouched; checking size_hint does
    // not consume the body.
    if resp.body().size_hint().lower() > MAX_BUFFERED_BODY_BYTES as u64 {
        return resp;
    }
    let (mut parts, body) = resp.into_parts();
    if !parts.headers.contains_key(header::VARY) {
        parts
            .headers
            .append(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    }
    if !wants_gzip
        || body
            .size_hint()
            .upper()
            .is_some_and(|n| n < HTTP_GZIP_MIN_BYTES as u64)
    {
        return Response::from_parts(parts, body);
    }
    let Ok(bytes) = axum::body::to_bytes(body, MAX_BUFFERED_BODY_BYTES).await else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({
                "error": ERR_UNAVAILABLE,
                "message": MSG_HTTP_SERVER_BUSY,
            })),
        )
            .into_response();
    };
    if bytes.len() < HTTP_GZIP_MIN_BYTES {
        return Response::from_parts(parts, axum::body::Body::from(bytes));
    }
    let Ok((bytes, compressed)) = tokio::task::spawn_blocking(move || {
        let compressed = gzip_bytes(&bytes);
        (bytes, compressed)
    })
    .await
    else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            axum::Json(serde_json::json!({
                "error": ERR_UNAVAILABLE,
                "message": MSG_HTTP_SERVER_BUSY,
            })),
        )
            .into_response();
    };
    if let Some(compressed) = compressed {
        parts.headers.remove(header::CONTENT_LENGTH);
        parts
            .headers
            .insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
        Response::from_parts(parts, axum::body::Body::from(compressed))
    } else {
        Response::from_parts(parts, axum::body::Body::from(bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_gzip_negotiation_and_compression() {
        let mut headers = HeaderMap::new();
        assert!(!accepts_gzip(&headers));
        headers.insert(header::ACCEPT_ENCODING, "br, gzip;q=0.5".parse().unwrap());
        assert!(accepts_gzip(&headers));
        headers.insert(header::ACCEPT_ENCODING, "gzip;q=0, br".parse().unwrap());
        assert!(!accepts_gzip(&headers));
        headers.insert(header::ACCEPT_ENCODING, "*;q=0".parse().unwrap());
        assert!(!accepts_gzip(&headers));

        let raw = r#"{"ok":true,"data":""#.to_string() + &"hello world ".repeat(100) + r#""}"#;
        let gz = gzip_bytes(raw.as_bytes()).expect("compresses");
        assert!(gz.len() * 4 < raw.len());
        assert!(gzip_bytes(b"tiny").is_none());
    }
}
