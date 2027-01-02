//! Shared Redis/Valkey URL parsing, percent-decoding, key-prefix normalization,
//! and credential redaction used by both the sync and async RESP2 clients.

use crate::messages::redis as msg;

/// Validated Redis connection endpoint extracted from `redis://` or `rediss://`.
#[derive(Clone, Debug)]
pub(crate) struct ParsedRedisUrl {
    pub url: String,
    pub prefix: String,
    pub tls: bool,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub db: i64,
}

pub(crate) fn parse_redis_url(
    url: &str,
    prefix: &str,
    allow_tls: bool,
) -> Result<ParsedRedisUrl, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(msg::URL_EMPTY.into());
    }
    let parsed = url::Url::parse(trimmed).map_err(|_| msg::URL_INVALID.to_string())?;
    let tls = match parsed.scheme() {
        "redis" => false,
        "rediss" if allow_tls => true,
        other => return Err(msg::url_scheme_unsupported(other)),
    };
    let host = parsed
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| msg::URL_NEEDS_HOST.to_string())?
        .to_string();
    let port = parsed.port().unwrap_or(if tls { 6380 } else { 6379 });
    if port == 0 {
        return Err(msg::PORT_ZERO.into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(msg::URL_QUERY_OR_FRAGMENT.into());
    }
    let path = parsed.path().trim_matches('/');
    let db = if path.is_empty() {
        0
    } else {
        path.parse::<i64>()
            .map_err(|_| msg::URL_DB_PATH_INVALID.to_string())?
    };
    if db < 0 {
        return Err(msg::DB_PATH_NEGATIVE.into());
    }
    let username = if parsed.username().is_empty() {
        None
    } else {
        Some(percent_decode(parsed.username())?)
    };
    let password = parsed.password().map(percent_decode).transpose()?;
    let prefix = normalize_key_prefix(prefix)?;
    Ok(ParsedRedisUrl {
        url: trimmed.to_string(),
        prefix,
        tls,
        host,
        port,
        username,
        password,
        db,
    })
}

pub(crate) fn normalize_key_prefix(prefix: &str) -> Result<String, String> {
    let raw_prefix = prefix.trim();
    let normalized = if raw_prefix.is_empty() {
        "voffice:".to_string()
    } else if raw_prefix.ends_with(':') {
        raw_prefix.to_string()
    } else {
        format!("{raw_prefix}:")
    };
    if normalized.len() > 128 {
        return Err(msg::KEY_PREFIX_TOO_LONG.into());
    }
    Ok(normalized)
}

pub(crate) fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(msg::URL_PERCENT_ESCAPE.into());
            }
            let hi = hex_nibble(bytes[i + 1]).ok_or(msg::URL_PERCENT_ESCAPE)?;
            let lo = hex_nibble(bytes[i + 2]).ok_or(msg::URL_PERCENT_ESCAPE)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| msg::CREDENTIALS_UTF8.into())
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

pub fn redact_redis_url(raw: &str) -> String {
    match url::Url::parse(raw) {
        Ok(mut parsed) => {
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
            if parsed.query().is_some() {
                parsed.set_query(Some("***"));
            }
            if parsed.fragment().is_some() {
                parsed.set_fragment(Some("***"));
            }
            parsed.to_string()
        }
        Err(_) => "<invalid redis url>".into(),
    }
}
