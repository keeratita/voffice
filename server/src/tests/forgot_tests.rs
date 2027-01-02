//! Forgot-password HTTP integration test covering non-enumeration, rate limits,
//! and operator webhook delivery.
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
    // Ensure a legacy NULL-email account and an unverified account exist alongside a verified account.
    st.accounts
        .create("legacy", "pw-123456", "Legacy", false)
        .unwrap();
    let _ = st
        .accounts
        .create_with_invite_and_email(
            "the-invite",
            "unverified",
            "unverified@example.co",
            "pw-123456",
            "Unverified",
            false,
        )
        .unwrap();
    let router = app(st.clone());
    let post_forgot = |body: serde_json::Value| {
        axum::http::Request::builder()
            .method("POST")
            .uri("/forgot-password")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap()
    };
    // Without an operator-configured delivery channel the endpoint stays
    // disabled with non-enumerating copy.
    let (s, _, body) = send_to(
        &router,
        post_forgot(serde_json::json!({ "username": "root" })),
    )
    .await;
    assert_eq!(s, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert!(body.contains("forgot_password_disabled"));

    // Local webhook capture (delivery is operator-targeted).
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

    // Missing, legacy NULL-email, and unverified accounts all return the exact
    // same 200 body and trigger NO password_reset delivery.
    let reset_events = || {
        captured
            .lock()
            .unwrap()
            .iter()
            .filter_map(|req| {
                let body = req.split("\r\n\r\n").nth(1)?;
                let json: serde_json::Value = serde_json::from_str(body).ok()?;
                (json["event"] == "password_reset").then_some((req.clone(), json))
            })
            .collect::<Vec<_>>()
    };
    let (s_ghost, _, body_ghost) = send_to(
        &router,
        post_forgot(serde_json::json!({ "username": "ghost" })),
    )
    .await;
    let (s_legacy, _, body_legacy) = send_to(
        &router,
        post_forgot(serde_json::json!({ "username": "legacy" })),
    )
    .await;
    let (s_unverified, _, body_unverified) = send_to(
        &router,
        post_forgot(serde_json::json!({ "email": "unverified@example.co" })),
    )
    .await;
    assert_eq!(s_ghost, StatusCode::OK);
    assert_eq!(s_legacy, StatusCode::OK);
    assert_eq!(s_unverified, StatusCode::OK);
    let ghost_json: serde_json::Value = serde_json::from_str(&body_ghost).unwrap();
    let legacy_json: serde_json::Value = serde_json::from_str(&body_legacy).unwrap();
    let unverified_json: serde_json::Value = serde_json::from_str(&body_unverified).unwrap();
    assert_eq!(ghost_json, legacy_json);
    assert_eq!(ghost_json, unverified_json);
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    assert!(
        reset_events().is_empty(),
        "must not deliver reset links to missing, null-email, or unverified accounts"
    );

    // Give root a verified email and test both username and email lookup.
    st.accounts
        .seed_admin_with_email("root", "root-pass-123", "Root", Some("root@example.co"))
        .unwrap();
    let (s_root, _, body_root) = send_to(
        &router,
        post_forgot(serde_json::json!({ "identifier": "ROOT@EXAMPLE.CO" })),
    )
    .await;
    assert_eq!(s_root, StatusCode::OK);
    let root_json: serde_json::Value = serde_json::from_str(&body_root).unwrap();
    assert_eq!(ghost_json, root_json);
    assert_eq!(ghost_json["ok"], true);
    let mut found = false;
    for _ in 0..40 {
        if let Some((req, payload)) = reset_events().first().cloned() {
            assert!(req.starts_with("POST /reset HTTP/1.1"));
            assert_eq!(payload["event"], "password_reset");
            assert_eq!(payload["username"], "root");
            assert_eq!(payload["email"], "root@example.co");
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
        let (s, _, _) = send_to(
            &router,
            post_forgot(serde_json::json!({ "username": "another" })),
        )
        .await;
        if s == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
    }
    assert!(limited, "forgot-password must rate-limit repeated attempts");
    assert_eq!(
        send_to(
            &router,
            post_forgot(serde_json::json!({ "username": "root" }))
        )
        .await
        .0,
        StatusCode::TOO_MANY_REQUESTS
    );
}
