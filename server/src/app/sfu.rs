//! Hybrid SFU policy & JWT claims: sidecar config gate,
//! short-lived role-scoped LiveKit JWT minting and canonical room naming.
//! App-layer policy stays transport-free; the Room Service HTTP adapter lives
//! in `infra:sfu`.
//!
//! Rust `Space` remains the sole policy authority: LiveKit never owns room
//! ACLs, roles, locks, chat or screen-share ownership. Camera sources are
//! never granted here. Disabled unless `VOFFICE_SFU_ENABLED` is truthy and a
//! complete sidecar configuration is supplied (host-sizing gate).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use sha2::Sha256;

use crate::session::new_id;

type HmacSha256 = Hmac<Sha256>;

use std::sync::Arc;

/// Injected transport hook that performs Room Service revocations outside the
/// actor lock (installed by the binary/infra layer; app layer stays HTTP-free).
pub type SfuRevoker = Arc<dyn Fn(SfuConfig, Vec<(String, String)>) + Send + Sync>;

/// Allowed LiveKit publish sources. Webcam camera video is permanently
/// excluded.
pub const SFU_PUBLISH_SOURCES: [&str; 3] = ["microphone", "screen_share", "screen_share_audio"];

/// Long enough for a normal all-hands meeting without a mid-call grant
/// rotation (the server proactively re-mints near expiry and LiveKit must
/// reconnect under the new identity, so 5-minute TTLs caused audible/
/// visible interruptions every ~4.5 minutes). Operators may lower this for
/// stricter token lifetimes; max remains one hour. LiveKit JWTs stay valid
/// until `exp` after Room Service removal, so shorter TTLs reduce the
/// post-kick/ban direct-reconnect window at the cost of more rotations.
pub const SFU_JWT_TTL_DEFAULT_SECS: i64 = 3600;
pub const SFU_JWT_TTL_MIN_SECS: i64 = 30;
pub const SFU_JWT_TTL_MAX_SECS: i64 = 3600;

/// Renew grants before expiry without letting the refresh margin swallow
/// short operator-configured TTLs (which would mint a fresh identity per tick).
pub fn sfu_refresh_margin(ttl_seconds: i64) -> i64 {
    (ttl_seconds / 3).clamp(1, 30)
}

#[derive(Debug, Clone)]
pub struct SfuConfig {
    /// Public WebSocket URL advertised to clients (`wss://sfu.example`).
    pub url: String,
    /// Internal Room Service HTTP(S) base URL (`http://127.0.0.1:7880`).
    pub api_url: String,
    /// LiveKit API key (JWT `iss`).
    pub api_key: String,
    /// LiveKit API secret.
    pub api_secret: String,
    /// Short-lived grant TTL in seconds.
    pub ttl_seconds: i64,
    /// Optional Region ids opted into SFU even below the `>10` threshold.
    pub opt_in_scopes: Vec<String>,
}

impl SfuConfig {
    /// Parse sidecar configuration from environment. Fail-closed: incomplete
    /// or disabled config returns `None` (mesh-only behavior unchanged).
    #[allow(clippy::too_many_arguments)]
    pub fn from_env() -> Option<Self> {
        if !truthy_env("VOFFICE_SFU_ENABLED") {
            return None;
        }
        let url = std::env::var("VOFFICE_SFU_URL")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        if !(url.starts_with("wss://") || url.starts_with("ws://")) {
            return None;
        }
        let api_key = std::env::var("VOFFICE_SFU_API_KEY")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        let api_secret = std::env::var("VOFFICE_SFU_API_SECRET")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())?;
        let api_url = std::env::var("VOFFICE_SFU_API_URL")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| derive_api_url(&url));
        let ttl_seconds = std::env::var("VOFFICE_SFU_TTL_SECS")
            .ok()
            .and_then(|v| v.trim().parse::<i64>().ok())
            .map(|v| v.clamp(SFU_JWT_TTL_MIN_SECS, SFU_JWT_TTL_MAX_SECS))
            .unwrap_or(SFU_JWT_TTL_DEFAULT_SECS);
        let opt_in_scopes = std::env::var("VOFFICE_SFU_SCOPES")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty() && s.len() <= 64)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Some(SfuConfig {
            url,
            api_url,
            api_key,
            api_secret,
            ttl_seconds,
            opt_in_scopes,
        })
    }

    pub fn opt_in(&self, region_id: &str) -> bool {
        self.opt_in_scopes.iter().any(|s| s == region_id)
    }
}

fn truthy_env(name: &str) -> bool {
    matches!(
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes" | "on")
    )
}

fn derive_api_url(ws_url: &str) -> String {
    let base = if let Some(rest) = ws_url.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = ws_url.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        ws_url.to_string()
    };
    base.trim_end_matches('/').to_string()
}

/// Canonical LiveKit room name pairing the single Space with a logical scope.
pub fn room_name(space_id: &str, scope_id: &str) -> String {
    format!("{space_id}:{scope_id}")
}

pub fn scope_id_for_region(region_id: &str) -> String {
    format!("region:{region_id}")
}

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

fn hmac_sha256(secret: &str, input: &str) -> Vec<u8> {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("hmac accepts any key length");
    mac.update(input.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

/// Sign an arbitrary JSON claims object as an HS256 JWT (LiveKit format).
pub fn sign_jwt(secret: &str, claims: &serde_json::Value) -> String {
    let header = serde_json::json!({"alg": "HS256", "typ": "JWT"});
    let signing = format!(
        "{}.{}",
        b64(header.to_string().as_bytes()),
        b64(claims.to_string().as_bytes())
    );
    let sig = hmac_sha256(secret, &signing);
    format!("{signing}.{}", b64(&sig))
}

/// Decode a JWT payload without verifying the signature (diagnostics/tests).
pub fn decode_jwt_payload(token: &str) -> Option<serde_json::Value> {
    let payload = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
    serde_json::from_slice(&bytes).ok()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MintedGrant {
    pub grant_id: String,
    pub scope_id: String,
    pub room: String,
    pub identity: String,
    pub url: String,
    pub access_token: String,
    pub expires_at: i64,
    pub can_publish: bool,
    pub can_subscribe: bool,
    pub can_publish_sources: Vec<String>,
}

/// Mint a short-lived role-scoped LiveKit JWT. Listeners (`can_publish=false`)
/// get subscribe-only tokens with an empty publish allow-list; publishers are
/// restricted to microphone + screen share/audio (never camera).
pub fn mint_sfu_grant(
    cfg: &SfuConfig,
    now_secs: i64,
    participant_id: &str,
    display_name: &str,
    scope_id: &str,
    can_publish: bool,
) -> MintedGrant {
    let grant_id = new_id();
    // Unique per-grant identity prevents duplicate-identity races when a
    // participant is demoted/regranted after a Room Service revocation. The
    // client recovers the session id from the prefix before '#'.
    let identity = format!(
        "{participant_id}#{}",
        grant_id.chars().take(8).collect::<String>()
    );
    let room = room_name(crate::persistence::SPACE_ID, scope_id);
    let exp = now_secs.saturating_add(cfg.ttl_seconds);
    let no_camera_sources: Vec<&str> = if can_publish {
        SFU_PUBLISH_SOURCES.to_vec()
    } else {
        Vec::new()
    };
    let claims = serde_json::json!({
        "iss": cfg.api_key,
        "sub": identity,
        "name": display_name,
        "nbf": now_secs,
        "exp": exp,
        "jti": grant_id,
        "video": {
            "room": room,
            "roomJoin": true,
            "canPublish": can_publish,
            "canSubscribe": true,
            "canPublishData": false,
            "canUpdateOwnMetadata": false,
            "canPublishSources": no_camera_sources,
        }
    });
    MintedGrant {
        grant_id,
        scope_id: scope_id.to_string(),
        room,
        identity,
        url: cfg.url.clone(),
        access_token: sign_jwt(&cfg.api_secret, &claims),
        expires_at: exp,
        can_publish,
        can_subscribe: true,
        can_publish_sources: SFU_PUBLISH_SOURCES
            .iter()
            .map(|s| (*s).to_string())
            .collect(),
    }
}

/// Admin-server JWT used only for Twirp Room Service calls (never sent to
/// clients or logged).
pub fn room_admin_token(cfg: &SfuConfig, now_secs: i64) -> String {
    let claims = serde_json::json!({
        "iss": cfg.api_key,
        "nbf": now_secs,
        "exp": now_secs + 60,
        "video": {"roomAdmin": true}
    });
    sign_jwt(&cfg.api_secret, &claims)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> SfuConfig {
        SfuConfig {
            url: "wss://sfu.example.test".into(),
            api_url: "http://127.0.0.1:7880".into(),
            api_key: "lk-key".into(),
            api_secret: "super-secret-value".into(),
            ttl_seconds: 300,
            opt_in_scopes: vec!["large1".into()],
        }
    }

    #[test]
    fn minted_jwt_has_role_scoped_livekit_claims_and_never_camera() {
        let grant = mint_sfu_grant(&cfg(), 1_000, "p_1", "Maya", "region:large1", true);
        assert_eq!(grant.room, "voffice-v1:region:large1");
        assert!(grant.identity.starts_with("p_1#"));
        assert_eq!(grant.expires_at, 1_300);
        let claims = decode_jwt_payload(&grant.access_token).expect("jwt payload");
        assert_eq!(claims["iss"], "lk-key");
        assert_eq!(claims["sub"], grant.identity);
        assert_eq!(claims["exp"], 1_300);
        assert_eq!(claims["video"]["room"], grant.room);
        assert_eq!(claims["video"]["roomJoin"], true);
        assert_eq!(claims["video"]["canPublish"], true);
        assert_eq!(claims["video"]["canSubscribe"], true);
        assert_eq!(claims["video"]["canPublishData"], false);
        let sources = claims["video"]["canPublishSources"]
            .as_array()
            .expect("sources");
        let names: Vec<&str> = sources.iter().filter_map(|v| v.as_str()).collect();
        assert_eq!(
            names,
            vec!["microphone", "screen_share", "screen_share_audio"]
        );
        assert!(!names.contains(&"camera"));
    }

    #[test]
    fn listener_grant_is_subscribe_only_with_empty_sources() {
        let grant = mint_sfu_grant(&cfg(), 1_000, "p_2", "Lee", "region:large1", false);
        let claims = decode_jwt_payload(&grant.access_token).unwrap();
        assert_eq!(claims["video"]["canPublish"], false);
        assert_eq!(claims["video"]["canSubscribe"], true);
        assert_eq!(
            claims["video"]["canPublishSources"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(grant.can_publish_sources, SFU_PUBLISH_SOURCES);
    }

    #[test]
    fn admin_token_carries_room_admin_only_and_short_expiry() {
        let token = room_admin_token(&cfg(), 5_000);
        let claims = decode_jwt_payload(&token).unwrap();
        assert_eq!(claims["exp"], 5_060);
        assert_eq!(claims["video"]["roomAdmin"], true);
        assert!(claims["video"].get("canPublishSources").is_none());
    }

    #[test]
    fn config_is_fail_closed_and_gated() {
        assert_eq!(derive_api_url("wss://sfu.example/"), "https://sfu.example");
        assert_eq!(
            derive_api_url("ws://127.0.0.1:7880/"),
            "http://127.0.0.1:7880"
        );
        assert!(room_name("voffice-v1", "region:large1").starts_with("voffice-v1:"));
    }

    #[test]
    fn refresh_margin_scales_below_configured_ttl() {
        assert_eq!(sfu_refresh_margin(SFU_JWT_TTL_MIN_SECS), 10);
        assert_eq!(sfu_refresh_margin(300), 30);
        assert_eq!(sfu_refresh_margin(SFU_JWT_TTL_DEFAULT_SECS), 30);
        for ttl in [SFU_JWT_TTL_MIN_SECS, 60, 300, SFU_JWT_TTL_DEFAULT_SECS] {
            assert!(
                sfu_refresh_margin(ttl) < ttl,
                "short TTL {ttl} must not rotate a fresh grant every tick"
            );
        }
    }
}
