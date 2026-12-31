//! Hybrid SFU transport adapter: thin HTTP call to LiveKit
//! Room Service `RemoveParticipant`. Policy/config/JWT claims live in
//! `app:sfu`; Rust `Space` stays the sole authority.

use std::sync::OnceLock;
use std::time::Duration;

use crate::app::sfu::{room_admin_token, SfuConfig};
use crate::db::now_secs;
use crate::messages::sfu as msg;

const REVOKE_TIMEOUT: Duration = Duration::from_secs(3);

fn shared_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let built = reqwest::Client::builder()
        .timeout(REVOKE_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())?;
    let _ = CLIENT.set(built);
    CLIENT
        .get()
        .ok_or_else(|| msg::CLIENT_UNAVAILABLE.to_string())
}

/// Immediately revoke one participant via LiveKit Room Service
/// `RemoveParticipant`. Best-effort network call bounded to 3 s.
pub async fn revoke_participant(cfg: &SfuConfig, room: &str, identity: &str) -> Result<(), String> {
    let url = format!(
        "{}/twirp/livekit.RoomService/RemoveParticipant",
        cfg.api_url
    );
    let body = serde_json::json!({"room": room, "identity": identity}).to_string();
    let admin = room_admin_token(cfg, now_secs());
    let client = shared_client()?;
    let resp = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header(reqwest::header::AUTHORIZATION, format!("Bearer {admin}"))
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(msg::room_service_http_status(resp.status().as_u16()))
    }
}

/// Revoke several participants sequentially on one background task.
pub async fn revoke_participants(cfg: SfuConfig, targets: Vec<(String, String)>) {
    for (room, identity) in targets {
        if let Err(err) = revoke_participant(&cfg, &room, &identity).await {
            tracing::warn!(%room, %err, "sfu participant revocation failed");
        } else {
            tracing::info!(%room, "sfu participant revoked");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn cfg(api_url: String) -> SfuConfig {
        SfuConfig {
            url: "wss://sfu.example.test".into(),
            api_url,
            api_key: "lk-key".into(),
            api_secret: "super-secret-value".into(),
            ttl_seconds: 300,
            opt_in_scopes: vec![],
        }
    }

    #[tokio::test]
    async fn revocation_calls_livekit_room_service_remove_participant() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            sock.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                .await
                .unwrap();
            req
        });
        let cfg = cfg(format!("http://127.0.0.1:{port}"));
        revoke_participant(&cfg, "voffice-v1:region:large1", "p_1#abcd")
            .await
            .unwrap();
        let req = server.await.unwrap();
        assert!(req.starts_with("POST /twirp/livekit.RoomService/RemoveParticipant HTTP/1.1"));
        assert!(req.to_lowercase().contains("authorization: bearer ey"));
        assert!(req.contains("\"room\":\"voffice-v1:region:large1\""));
        assert!(req.contains("\"identity\":\"p_1#abcd\""));
    }
}
