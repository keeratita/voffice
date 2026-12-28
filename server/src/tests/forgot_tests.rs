//! Extracted Tier 2 forgot-password HTTP test (keeps main.rs inside the
//! 2,200-line module-size ratchet).
use super::*;

#[tokio::test]
async fn forgot_password_is_non_enumerating_rate_limited_and_posts_webhook() {
    struct EnvGuard;
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            std::env::remove_var("VOFFICE_RESET_WEBHOOK_URL");
            std::env::remove_var("VOFFICE_PUBLIC_URL");
        }
    }
    let st = persistent_state("forgot-password");
    let router = app(st.clone());
    let post_forgot = |username: &str| {
        axum::http::Request::builder()
            .method("POST")
            .uri("/forgot-password")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                serde_json::json!({ "username": username }).to_string(),
            ))
            .unwrap()
    };
    // Without an operator-configured delivery channel the optional Tier 2
    // endpoint stays disabled with a clear non-enumerating copy.
    let (s, _, body) = send_to(&router, post_forgot("root")).await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert!(body.contains("forgot_password_disabled"));

    // Local webhook capture (Tier 2 delivery is operator-targeted).
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let captured_srv = captured.clone();
    let webhook = tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let mut req = Vec::new();
            let mut buf = [0u8; 8192];
            while let Ok(n) = sock.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&req);
                if let Some(pos) = text.find("\r\n\r\n") {
                    let cl = text[..pos]
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    if req.len() >= pos + 4 + cl {
                        break;
                    }
                }
            }
            captured_srv
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&req).to_string());
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                .await;
        }
    });
    std::env::set_var(
        "VOFFICE_RESET_WEBHOOK_URL",
        format!("http://127.0.0.1:{port}/reset"),
    );
    std::env::set_var("VOFFICE_PUBLIC_URL", "https://office.example");
    let _guard = EnvGuard;

    // Existing and missing accounts return the exact same body/status.
    let (s_ghost, _, body_ghost) = send_to(&router, post_forgot("ghost")).await;
    let (s_root, _, body_root) = send_to(&router, post_forgot("root")).await;
    assert_eq!(s_ghost, StatusCode::OK);
    assert_eq!(s_root, StatusCode::OK);
    let ghost_json: serde_json::Value = serde_json::from_str(&body_ghost).unwrap();
    let root_json: serde_json::Value = serde_json::from_str(&body_root).unwrap();
    assert_eq!(ghost_json, root_json);
    assert_eq!(ghost_json["ok"], true);
    // Only the existing account triggers delivery; the link is bounded and
    // never logged, with a fresh 15-minute single-use token.
    let mut found = false;
    for _ in 0..40 {
        if let Some(req) = captured.lock().unwrap().first().cloned() {
            assert!(req.starts_with("POST /reset HTTP/1.1"));
            let body_part = req.split("\r\n\r\n").nth(1).unwrap_or("");
            let payload: serde_json::Value = serde_json::from_str(body_part).unwrap();
            assert_eq!(payload["event"], "password_reset");
            assert_eq!(payload["username"], "root");
            let url = payload["resetUrl"].as_str().unwrap();
            assert!(url.starts_with("https://office.example/reset?token="));
            let token = url.rsplit("token=").next().unwrap();
            assert!(token.len() >= 16);
            assert!(payload["expiresAt"].as_i64().unwrap() > voffice_server::db::now_secs());
            let db = st.accounts.db();
            let redeemed = db.redeem_reset_token(token, "rotated-hash").unwrap();
            assert_eq!(redeemed.unwrap().username, "root");
            found = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    webhook.abort();
    assert!(found, "webhook did not receive reset delivery");

    // Per-username/IP limiter caps abuse with a 429 rather than enumeration.
    let mut limited = false;
    for _ in 0..12 {
        let (s, _, _) = send_to(&router, post_forgot("another")).await;
        if s == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited, "forgot-password must rate-limit repeated attempts");
    assert_eq!(
        send_to(&router, post_forgot("root")).await.0,
        StatusCode::TOO_MANY_REQUESTS
    );
}
