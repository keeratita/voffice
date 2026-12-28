//! Server-provided ICE configuration: public STUN always,
//! optional co-located coturn via ephemeral TURN REST credentials
//! (HMAC-SHA1 over `expiry:identity`, default TTL 1 hour, kill-switch off).
//! Authenticated sessions only; secret never leaves config/logs.

use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha1::Sha1;

use crate::auth::{session_from_headers, AppState};
use crate::config::TurnSettings;
use crate::db::now_secs;
use crate::messages::ERR_AUTH_REQUIRED;
use voffice_contract::STUN_URLS;

type HmacSha1 = Hmac<Sha1>;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct IceServer {
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct RtcConfig {
    #[serde(rename = "iceServers")]
    pub ice_servers: Vec<IceServer>,
    #[serde(rename = "ttlSeconds")]
    pub ttl_seconds: u64,
    #[serde(rename = "turnEnabled")]
    pub turn_enabled: bool,
}

/// TURN REST credential (coturn `use-auth-secret`): username
/// `<expiry-unix>:<identity>`, credential `base64(HMAC-SHA1(secret, username))`.
pub fn turn_rest_credential(secret: &str, identity: &str, expires_at: u64) -> (String, String) {
    let username = format!("{expires_at}:{identity}");
    let mut mac = HmacSha1::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(username.as_bytes());
    let digest = mac.finalize().into_bytes();
    (username, B64.encode(digest))
}

pub fn build_rtc_config(settings: &TurnSettings, identity: &str, now: u64) -> RtcConfig {
    let mut servers = vec![IceServer {
        urls: STUN_URLS.iter().map(|u| (*u).to_string()).collect(),
        username: None,
        credential: None,
    }];
    if settings.enabled && !settings.host.is_empty() && !settings.secret.is_empty() {
        let ttl = settings.ttl_seconds.clamp(60, 86_400);
        let expires_at = now.saturating_add(ttl);
        let (username, credential) = turn_rest_credential(&settings.secret, identity, expires_at);
        let mut urls = vec![format!(
            "turn:{}:{}?transport=udp",
            settings.host, settings.port
        )];
        if let Some(tls_port) = settings.tls_port {
            urls.push(format!(
                "turns:{}:{}?transport=tcp",
                settings.host, tls_port
            ));
        }
        servers.push(IceServer {
            urls,
            username: Some(username),
            credential: Some(credential),
        });
        return RtcConfig {
            ice_servers: servers,
            ttl_seconds: ttl,
            turn_enabled: true,
        };
    }
    RtcConfig {
        ice_servers: servers,
        ttl_seconds: 0,
        turn_enabled: false,
    }
}

pub async fn rtc_config(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let Some(session) = session_from_headers(&state, &headers) else {
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": ERR_AUTH_REQUIRED })),
        )
            .into_response();
    };
    let identity = crate::session::mask_name(&state.cfg.session_secret, &session.username);
    let config = build_rtc_config(&state.cfg.turn, &identity, now_secs() as u64);
    tracing::debug!(
        identity = %identity,
        turn_enabled = config.turn_enabled,
        ttl_seconds = config.ttl_seconds,
        "issued ICE config"
    );
    (axum::http::StatusCode::OK, Json(config)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn() -> TurnSettings {
        TurnSettings {
            enabled: true,
            host: "turn.example.com".into(),
            port: 3478,
            tls_port: Some(5349),
            secret: "turn-secret-value".into(),
            ttl_seconds: 3600,
        }
    }

    #[test]
    fn stun_is_always_present_and_turn_absent_by_default() {
        let cfg = build_rtc_config(&TurnSettings::default(), "masked", 1000);
        assert_eq!(cfg.ice_servers.len(), 1);
        assert!(cfg.ice_servers[0]
            .urls
            .iter()
            .all(|u| u.starts_with("stun:")));
        assert!(!cfg.turn_enabled);
        assert_eq!(cfg.ttl_seconds, 0);
    }

    #[test]
    fn turn_rest_credentials_are_ephemeral_and_hmac_bound() {
        let cfg = build_rtc_config(&turn(), "user-mask", 10_000);
        assert!(cfg.turn_enabled);
        assert_eq!(cfg.ttl_seconds, 3600);
        assert_eq!(cfg.ice_servers.len(), 2);
        let turn_srv = &cfg.ice_servers[1];
        assert_eq!(
            turn_srv.urls,
            vec![
                "turn:turn.example.com:3478?transport=udp".to_string(),
                "turns:turn.example.com:5349?transport=tcp".to_string()
            ]
        );
        let username = turn_srv.username.as_deref().unwrap();
        assert_eq!(username, "13600:user-mask");
        let (expected_user, expected_cred) =
            turn_rest_credential("turn-secret-value", "user-mask", 13_600);
        assert_eq!(username, expected_user);
        assert_eq!(turn_srv.credential.as_deref(), Some(expected_cred.as_str()));
        // distinct expiry/TTL yields distinct credential; secret not embedded
        let cfg2 = build_rtc_config(&turn(), "user-mask", 10_001);
        assert_ne!(
            cfg2.ice_servers[1].credential,
            cfg.ice_servers[1].credential
        );
        assert_ne!(cfg2.ice_servers[1].username, cfg.ice_servers[1].username);
        assert!(!expected_cred.contains("turn-secret-value"));
    }

    #[test]
    fn kill_switch_disables_turn_without_touching_client() {
        let mut s = turn();
        s.enabled = false;
        let cfg = build_rtc_config(&s, "user-mask", 10_000);
        assert!(!cfg.turn_enabled);
        assert_eq!(cfg.ice_servers.len(), 1);
    }

    #[test]
    fn ttl_is_clamped_to_sane_bounds() {
        let mut s = turn();
        s.ttl_seconds = 5;
        assert_eq!(build_rtc_config(&s, "u", 100).ttl_seconds, 60);
        s.ttl_seconds = 999_999;
        assert_eq!(build_rtc_config(&s, "u", 100).ttl_seconds, 86_400);
    }
}
