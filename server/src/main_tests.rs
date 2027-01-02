use super::*;
use tower::ServiceExt;

fn test_cfg(tag: &str) -> Arc<Config> {
    // tag identifies the test; repeated calls inside one test share its
    // store (e.g. signup followed by login over the same tag).
    let dir = std::env::temp_dir().join(format!("voffice-main-test-{tag}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: "maps/office.json".into(),
        session_secret: "test".into(),
        invite: "the-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: voffice_server::config::TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    })
}

fn space(cfg: &Arc<Config>) -> Arc<SpaceHandle> {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let map = Arc::new(map::MapDoc::load(&root.join("maps/office.json")).expect("map loads"));
    Arc::new(SpaceHandle::new(
        cfg.clone(),
        map,
        Store::new(),
        vec![],
        vec![],
    ))
}

fn router(tag: &str) -> Router {
    let cfg = test_cfg(tag);
    let sp = space(&cfg);
    let (drain, _) = tokio::sync::watch::channel(false);
    app(AppState {
        cfg: cfg.clone(),
        space_id: sp.space_id.clone(),
        sessions: Store::new(),
        accounts: {
            let accounts = AccountStore::load(&cfg.data_dir).unwrap();
            accounts.ensure_env_invite("the-invite").unwrap();
            accounts
        },
        ready: ReadyFlag::new(true),
        blobs: Arc::new(voffice_server::blob::LocalFsBlobStore::new(&cfg.data_dir)),
        ephemeral: voffice_server::ephemeral_store::EphemeralAttachmentStore::new(),
        bus: sp.event_bus(),
        drain,
        space: sp,
        map_cache: Arc::new(voffice_server::maps::MapResponseCache::default()),
        uptime: std::time::Instant::now(),
        auth_workers: voffice_server::limits::AuthWorkers::with_permits(cfg.limits.auth_workers),
        login_limiter: voffice_server::limits::LoginLimiter::new(),
    })
}

async fn send(
    tag: &str,
    req: axum::http::Request<axum::body::Body>,
) -> (StatusCode, axum::http::HeaderMap, String) {
    let resp = router(tag).oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = axum::body::to_bytes(resp.into_body(), 8 << 20)
        .await
        .unwrap();
    (status, headers, String::from_utf8_lossy(&body).to_string())
}

fn persistent_state(tag: &str) -> AppState {
    let cfg = test_cfg(tag);
    let db = voffice_server::db::Db::open(&cfg.data_dir).unwrap();
    let accounts = {
        let accounts = AccountStore::from_db(db.clone());
        accounts.ensure_env_invite("the-invite").unwrap();
        accounts
            .seed_admin("root", "root-pass-123", "Root")
            .unwrap();
        accounts
    };
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let map = Arc::new(map::MapDoc::load(&root.join("maps/office.json")).expect("map loads"));
    let sessions = Store::from_db(db.clone());
    let space = Arc::new(SpaceHandle::with_db(
        cfg.clone(),
        map,
        sessions.clone(),
        vec![],
        vec![],
        db,
    ));
    let (drain, _) = tokio::sync::watch::channel(false);
    AppState {
        cfg: cfg.clone(),
        space_id: space.space_id.clone(),
        sessions,
        accounts,
        ready: ReadyFlag::new(true),
        blobs: Arc::new(voffice_server::blob::LocalFsBlobStore::new(&cfg.data_dir)),
        ephemeral: voffice_server::ephemeral_store::EphemeralAttachmentStore::new(),
        bus: space.event_bus(),
        drain,
        space,
        map_cache: Arc::new(voffice_server::maps::MapResponseCache::default()),
        uptime: std::time::Instant::now(),
        auth_workers: voffice_server::limits::AuthWorkers::with_permits(cfg.limits.auth_workers),
        login_limiter: voffice_server::limits::LoginLimiter::new(),
    }
}

fn persistent_app(tag: &str) -> Router {
    app(persistent_state(tag))
}

async fn send_to(
    router: &Router,
    req: axum::http::Request<axum::body::Body>,
) -> (StatusCode, axum::http::HeaderMap, String) {
    let resp = router.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let headers = resp.headers().clone();
    let body = axum::body::to_bytes(resp.into_body(), 8 << 20)
        .await
        .unwrap();
    (status, headers, String::from_utf8_lossy(&body).to_string())
}

fn set_cookie(headers: &axum::http::HeaderMap) -> String {
    headers
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

#[tokio::test]
async fn security_headers_allow_same_origin_microphone_and_screen_capture() {
    for uri in ["/", "/readyz", "/some/spa/fallback"] {
        let req = axum::http::Request::builder()
            .uri(uri)
            .body(axum::body::Body::empty())
            .unwrap();
        let (_status, headers, _body) = send("security-headers", req).await;
        assert_eq!(
            headers
                .get("permissions-policy")
                .and_then(|v| v.to_str().ok()),
            Some(PERMISSIONS_POLICY),
            "{uri} permissions-policy"
        );
        assert_eq!(
            headers.get("referrer-policy").and_then(|v| v.to_str().ok()),
            Some("no-referrer"),
            "{uri} referrer-policy"
        );
    }
}

#[tokio::test]
async fn healthz_and_readyz() {
    let (s, _, body) = send(
        "healthz",
        axum::http::Request::builder()
            .uri("/healthz")
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let (s, _, _) = send(
        "healthz",
        axum::http::Request::builder()
            .uri("/readyz")
            .body(axum::body::Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
}

async fn verify_and_login(
    router: &Router,
    st: &AppState,
    username: &str,
    email: &str,
    password: &str,
) -> String {
    let tok = st
        .accounts
        .db()
        .create_email_verification_token(username, email, 3600)
        .unwrap()
        .unwrap();
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/verify-email")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({ "token": tok.token }).to_string(),
        ))
        .unwrap();
    let (s, _, body) = send_to(router, req).await;
    assert_eq!(s, StatusCode::OK, "verify failed: {body}");
    admin_cookie(router, username, password).await
}

#[tokio::test]
async fn lobby_good_link_and_name_set_session_cookie() {
    let st = persistent_state("good");
    let router = app(st.clone());
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(
        headers.get("set-cookie").is_none(),
        "signup must not mint session cookie"
    );
    assert!(body.contains("\"verificationRequired\":true"));
    assert!(body.contains("\"name\":\"Maya\""));
    assert!(body.contains("\"username\":\"maya\""));
    let cookie = verify_and_login(&router, &st, "maya", "maya@example.co", "pw-123456").await;
    assert!(cookie.starts_with("vo_session="));
}

#[tokio::test]
async fn lobby_bad_link_is_403() {
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"wrong","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, _) = send("bad", req).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn login_flow_roundtrip() {
    let st = persistent_state("login-rt");
    let router = app(st.clone());
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    // unverified login → 403
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"maya","password":"pw-123456"}"#,
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "{body}");
    assert!(body.contains("email_not_verified"));
    // verify then login with the credentials
    let cookie = verify_and_login(&router, &st, "maya", "maya@example.co", "pw-123456").await;
    assert!(cookie.starts_with("vo_session="));
    // wrong password → 401
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"maya","password":"wrong"}"#,
        ))
        .unwrap();
    let (s, _, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn ws_bad_origin_is_403_before_upgrade() {
    let req = axum::http::Request::builder()
        .uri("/ws")
        .header("origin", "https://evil.example.com")
        .header("cookie", "vo_session=xyz")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, _) = send("ws", req).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // right origin, but no (or unknown) session → 401, never an upgrade
    let req2 = axum::http::Request::builder()
        .uri("/ws")
        .header("origin", "http://localhost:8080")
        .header("upgrade", "websocket")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, _) = send("ws", req2).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[test]
fn font_assets_get_browser_friendly_content_types() {
    assert_eq!(content_type("Doto-latin.woff2"), "font/woff2");
    assert_eq!(content_type("ChakraPetch-400-thai.woff2"), "font/woff2");
    assert_eq!(content_type("TA 8 bit.otf"), "font/otf");
    assert_eq!(content_type("TA 8 bit.ttf"), "font/ttf");
}

#[test]
fn static_cache_control_marks_hashed_chunks_immutable_and_html_no_cache() {
    assert_eq!(static_cache_control("index.html"), "no-cache");
    assert_eq!(
        static_cache_control("assets/baked/manifest.json"),
        "no-cache"
    );
    assert_eq!(
        static_cache_control("main-762HUN4Q.js"),
        "public, max-age=31536000, immutable"
    );
    assert_eq!(
        static_cache_control("styles-UDTSX5DY.css"),
        "public, max-age=31536000, immutable"
    );
    assert_eq!(
        static_cache_control("assets/sprites/desk.png"),
        "public, max-age=3600"
    );
}

#[tokio::test]
async fn verify_email_get_serves_spa_index() {
    let req = axum::http::Request::builder()
        .method("GET")
        .uri("/verify-email?token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, body) = send("verify-spa", req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let ct = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(ct.starts_with("text/html"), "unexpected content-type: {ct}");
    assert!(body.contains("vOffice"));
}

#[tokio::test]
async fn static_index_is_served() {
    let req = axum::http::Request::builder()
        .uri("/")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send("static", req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(body.contains("vOffice"));
    // Angular builder emits hashed root-level chunks; the SPA fallback must
    // serve them (not index.html) with a JS content type. The generated
    // placeholder has no script tag; only assert chunks when built assets
    // are embedded (verify:full/fresh build).
    if let Some(script) = body
        .split("src=\"")
        .nth(1)
        .and_then(|s| s.split('"').next())
    {
        let req = axum::http::Request::builder()
            .uri(format!("/{script}"))
            .body(axum::body::Body::empty())
            .unwrap();
        let (s, headers, body) = send("static", req).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(
            headers.get("content-type").and_then(|v| v.to_str().ok()),
            Some("text/javascript")
        );
        assert!(!body.contains("<html"));
    }
}

#[tokio::test]
async fn map_file_is_served_outside_dist() {
    let req = axum::http::Request::builder()
        .uri("/maps/office.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send("map", req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(body.contains("\"wallThickness\""));
}

#[tokio::test]
async fn persistent_sessions_survive_restart_and_signout_revokes_in_sqlite() {
    let tag = "persist-session";
    let router1 = persistent_app(tag);
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"root","password":"root-pass-123"}"#,
        ))
        .unwrap();
    let (s, headers, body) = send_to(&router1, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let cookie = set_cookie(&headers);

    // a brand-new router over the same DATA_DIR restores the session
    let router2 = persistent_app(tag);
    let req = axum::http::Request::builder()
        .uri("/me")
        .header("cookie", &cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send_to(&router2, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(body.contains(r#""username":"root""#));
    assert!(body.contains("lookVersion"));

    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signout")
        .header("cookie", &cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, _) = send_to(&router2, req).await;
    assert_eq!(s, StatusCode::OK);

    let router3 = persistent_app(tag);
    let req = axum::http::Request::builder()
        .uri("/me")
        .header("cookie", &cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, _) = send_to(&router3, req).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED, "revocation persisted");
}

#[tokio::test]
async fn admin_invites_mint_list_revoke_and_signup_consumes() {
    let state = persistent_state("invites-api");
    let router = app(state.clone());
    // admin login
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"root","password":"root-pass-123"}"#,
        ))
        .unwrap();
    let (s, headers, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    let admin_cookie = set_cookie(&headers);

    // anonymous and non-admin denied
    let req = axum::http::Request::builder()
        .uri("/admin/invites")
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::UNAUTHORIZED);

    // mint single-use invite
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/admin/invites")
        .header("cookie", &admin_cookie)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"label":"tea team","maxUses":1}"#,
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let created: serde_json::Value = serde_json::from_str(&body).unwrap();
    let token = created["token"].as_str().unwrap().to_string();
    let id = created["id"].as_str().unwrap().to_string();
    assert!(token.len() >= 32);
    assert_eq!(created["label"], "tea team");

    // list shows metadata but never the plaintext token
    let req = axum::http::Request::builder()
        .uri("/admin/invites")
        .header("cookie", &admin_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, list_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(list_body.contains(&id));
    assert!(!list_body.contains(&token));

    // signup consumes the invite once
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({"invite": token, "username": "maya", "email": "maya@example.co", "password": "pw-123456", "displayName": "Maya"}).to_string(),
        ))
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(headers.get("set-cookie").is_none());
    let user_cookie =
        verify_and_login(&router, &state, "maya", "maya@example.co", "pw-123456").await;
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({"invite": token, "username": "lee", "email": "lee@example.co", "password": "pw-123456", "displayName": "Lee"}).to_string(),
        ))
        .unwrap();
    let (s, _, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "single-use invite exhausted");

    // non-admin cannot read invites
    let req = axum::http::Request::builder()
        .uri("/admin/invites")
        .header("cookie", &user_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);

    // usage history records the signup (admin only)
    let req = axum::http::Request::builder()
        .uri(format!("/admin/invites/{id}/usage"))
        .header("cookie", &admin_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, usage_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(usage_body.contains("maya"));
    assert!(usage_body.contains("maya") && usage_body.contains("masked"));

    // mint + revoke
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/admin/invites")
        .header("cookie", &admin_cookie)
        .header("content-type", "application/json")
        .body(axum::body::Body::from(r#"{"label":"temp","expiryDays":2}"#))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let created2: serde_json::Value = serde_json::from_str(&body).unwrap();
    let token2 = created2["token"].as_str().unwrap().to_string();
    let id2 = created2["id"].as_str().unwrap().to_string();
    let req = axum::http::Request::builder()
        .method("POST")
        .uri(format!("/admin/invites/{id2}/revoke"))
        .header("cookie", &admin_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::OK);
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({"invite": token2, "username": "lee", "email": "lee@example.co", "password": "pw-123456", "displayName": "Lee"}).to_string(),
        ))
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);

    // env invite remains unlimited for the legacy bootstrap flow
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"lee","email":"lee@example.co","password":"pw-123456","displayName":"Lee"}"#,
        ))
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::OK);
}

#[tokio::test]
async fn members_directory_is_authenticated_and_reports_live_presence() {
    let state = persistent_state("members-api");
    let router = app(state.clone());
    let members_req = |cookie: Option<&str>| {
        let mut b = axum::http::Request::builder().uri("/members");
        if let Some(c) = cookie {
            b = b.header("cookie", c);
        }
        b.body(axum::body::Body::empty()).unwrap()
    };
    assert_eq!(
        send_to(&router, members_req(None)).await.0,
        StatusCode::UNAUTHORIZED
    );

    let signup = |username: &str, name: &str| {
        axum::http::Request::builder()
            .method("POST")
            .uri("/signup")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                serde_json::json!({
                    "invite": "the-invite",
                    "username": username,
                    "email": format!("{username}@example.co"),
                    "password": "pw-123456",
                    "displayName": name,
                })
                .to_string(),
            ))
            .unwrap()
    };
    let (s, _, body) = send_to(&router, signup("maya", "Maya")).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let maya_cookie =
        verify_and_login(&router, &state, "maya", "maya@example.co", "pw-123456").await;
    let (s, _, body) = send_to(&router, signup("lee", "Lee")).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let lee_cookie = verify_and_login(&router, &state, "lee", "lee@example.co", "pw-123456").await;

    let (s, _, body) = send_to(&router, members_req(Some(&maya_cookie))).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let dir: serde_json::Value = serde_json::from_str(&body).unwrap();
    let members = dir["members"].as_array().unwrap();
    let names: Vec<&str> = members
        .iter()
        .map(|m| m["username"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"lee"), "peer listed even while offline");
    assert!(names.contains(&"root"), "other accounts listed");
    assert!(!names.contains(&"maya"), "self omitted");
    assert!(!body.contains("password"), "no secret fields");
    let lee = members.iter().find(|m| m["username"] == "lee").unwrap();
    assert_eq!(lee["name"], "Lee");
    assert_eq!(lee["online"], false);
    assert!(lee["hue"].is_string());

    // Joining the office flips live presence in the directory.
    let lee_sid = lee_cookie.trim_start_matches("vo_session=").to_string();
    let lee_session = state.sessions.get(&lee_sid).expect("lee session");
    state
        .space
        .join_at(&lee_session, 100, 1200.0, 466.0)
        .unwrap();
    let (_, _, body) = send_to(&router, members_req(Some(&maya_cookie))).await;
    let dir: serde_json::Value = serde_json::from_str(&body).unwrap();
    let lee = dir["members"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["username"] == "lee")
        .unwrap();
    assert_eq!(lee["online"], true);

    // Banned accounts disappear from the directory.
    state.space.seed_ban("lee");
    let (s, _, body) = send_to(&router, members_req(Some(&maya_cookie))).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(!body.contains(r#""username":"lee""#));
    // A banned account's own cookie is also refused.
    assert_eq!(
        send_to(&router, members_req(Some(&lee_cookie))).await.0,
        StatusCode::UNAUTHORIZED
    );
}

#[test]
fn env_admin_seeding_normalizes_username_and_display_name() {
    let dir = std::env::temp_dir().join(format!("voffice-env-admin-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let mut cfg = (*test_cfg("unused-env-admin")).clone();
    cfg.data_dir = dir.clone();
    cfg.admin_user = Some("  ROOT  ".into());
    cfg.admin_password = Some("root-pass-123".into());
    let accounts = AccountStore::load(&dir).unwrap();
    assert!(seed_admin_from_env(&cfg, &accounts).unwrap());
    let seeded = accounts.verify("root", "root-pass-123").unwrap();
    assert!(seeded.is_admin);
    assert_eq!(seeded.display_name, "ROOT");
    // Idempotent: an existing admin is never overwritten.
    cfg.admin_password = Some("different-pass-123".into());
    assert!(!seed_admin_from_env(&cfg, &accounts).unwrap());
    assert!(accounts.verify("root", "root-pass-123").is_some());

    let bad_dir =
        std::env::temp_dir().join(format!("voffice-env-admin-bad-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&bad_dir);
    let mut bad_cfg = cfg.clone();
    bad_cfg.data_dir = bad_dir.clone();
    bad_cfg.admin_password = Some("short".into());
    let bad_accounts = AccountStore::load(&bad_dir).unwrap();
    assert!(seed_admin_from_env(&bad_cfg, &bad_accounts).is_err());
    let _ = std::fs::remove_dir_all(dir);
    let _ = std::fs::remove_dir_all(bad_dir);
}

#[tokio::test]
async fn ban_revokes_persisted_sessions_and_denies_prior_cookie_everywhere() {
    let st = persistent_state("ban-http");
    let router = app(st.clone());
    // Sign up the victim and log in the seeded admin.
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let maya_cookie = verify_and_login(&router, &st, "maya", "maya@example.co", "pw-123456").await;
    let maya_sid = maya_cookie.trim_start_matches("vo_session=").to_string();

    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"root","password":"root-pass-123"}"#,
        ))
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let admin_cookie = set_cookie(&headers);
    let admin_sid = admin_cookie.trim_start_matches("vo_session=").to_string();

    // Both sessions join the actor; the admin bans the victim.
    let maya_session = st.sessions.get(&maya_sid).expect("maya session");
    let admin_session = st.sessions.get(&admin_sid).expect("admin session");
    st.space.join_at(&maya_session, 100, 1250.0, 520.0).unwrap();
    st.space
        .join_at(&admin_session, 100, 1330.0, 520.0)
        .unwrap();
    st.space.handle_at(
        200,
        &admin_session.id,
        voffice_server::protocol::Frame::new(
            voffice_server::protocol::FrameKind::Ban,
            serde_json::json!({ "target": maya_session.id }),
        ),
    );
    assert!(
        st.sessions.get(&maya_sid).is_none(),
        "ban revoked stored session"
    );

    // Prior cookie fails everywhere, including the admin route.
    for uri in ["/me", "/admin/invites"] {
        let req = axum::http::Request::builder()
            .uri(uri)
            .header("cookie", &maya_cookie)
            .body(axum::body::Body::empty())
            .unwrap();
        let (s, _, _) = send_to(&router, req).await;
        assert_eq!(
            s,
            StatusCode::UNAUTHORIZED,
            "{uri} denies banned/revoked cookie"
        );
    }
    // The admin's own session still works.
    let req = axum::http::Request::builder()
        .uri("/admin/invites")
        .header("cookie", &admin_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::OK);
}

fn tiny_png() -> Vec<u8> {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    b.extend_from_slice(&[0, 0, 0, 13]);
    b.extend_from_slice(b"IHDR");
    b.extend_from_slice(&16u32.to_be_bytes());
    b.extend_from_slice(&12u32.to_be_bytes());
    b.extend_from_slice(&[8, 6, 0, 0, 0]);
    b
}

#[tokio::test]
async fn attachments_endpoint_uploads_serves_and_validates_auth_and_type() {
    let st = persistent_state("attachments-api");
    let router = app(st.clone());
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"username":"root","password":"root-pass-123"}"#,
        ))
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let cookie = set_cookie(&headers);

    let png = tiny_png();
    // Anonymous upload is refused.
    let anon = axum::http::Request::builder()
        .method("POST")
        .uri("/attachments")
        .header("content-type", "image/png")
        .body(axum::body::Body::from(png.clone()))
        .unwrap();
    assert_eq!(send_to(&router, anon).await.0, StatusCode::UNAUTHORIZED);

    // Authenticated upload sniffs PNG and stores bounded bytes.
    let upload = axum::http::Request::builder()
        .method("POST")
        .uri("/attachments")
        .header("cookie", &cookie)
        .header("content-type", "text/plain") // ignored in favor of magic
        .body(axum::body::Body::from(png.clone()))
        .unwrap();
    let (s, _, body) = send_to(&router, upload).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let json: serde_json::Value = serde_json::from_str(&body).unwrap();
    let id = json["id"].as_str().unwrap().to_string();
    assert_eq!(json["mime"], "image/png");
    assert_eq!(json["width"], 16);
    assert_eq!(json["height"], 12);

    // Anonymous fetch denied; authenticated fetch returns exact bytes with
    // locked-down image headers.
    let get_req = |headers: Vec<(&str, &str)>| {
        let mut builder = axum::http::Request::builder().uri(format!("/attachments/{id}"));
        for (k, v) in headers {
            builder = builder.header(k, v);
        }
        builder.body(axum::body::Body::empty()).unwrap()
    };
    assert_eq!(
        send_to(&router, get_req(vec![])).await.0,
        StatusCode::UNAUTHORIZED
    );
    let resp = router
        .clone()
        .oneshot(get_req(vec![("cookie", &cookie)]))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok()),
        Some("image/png")
    );
    assert_eq!(
        resp.headers()
            .get("x-content-type-options")
            .and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    let bytes = axum::body::to_bytes(resp.into_body(), 8 << 20)
        .await
        .unwrap();
    assert_eq!(&bytes[..], &png[..]);

    // SVG / non-raster payloads are rejected even with a lying header.
    let bad = axum::http::Request::builder()
        .method("POST")
        .uri("/attachments")
        .header("cookie", &cookie)
        .header("content-type", "image/png")
        .body(axum::body::Body::from(
            "<svg onload=alert(1)>".as_bytes().to_vec(),
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, bad).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(body.contains("attachment_invalid"));

    // Oversize body is refused before storing.
    let big = vec![0u8; voffice_server::db::ATTACHMENT_MAX_BYTES + 16];
    let too_big = axum::http::Request::builder()
        .method("POST")
        .uri("/attachments")
        .header("cookie", &cookie)
        .body(axum::body::Body::from(big))
        .unwrap();
    let (s, _, body) = send_to(&router, too_big).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert!(body.contains("attachment_too_large"));
}

#[tokio::test]
async fn attachments_enforce_unbound_and_dm_thread_acl() {
    let st = persistent_state("attachments-acl");
    let router = app(st.clone());
    let png = tiny_png();
    let alice = signup_cookie(&router, &st, "alice").await;
    let bob = signup_cookie(&router, &st, "bob").await;
    let eve = signup_cookie(&router, &st, "eve").await;

    let upload_as_alice = axum::http::Request::builder()
        .method("POST")
        .uri("/attachments")
        .header("cookie", &alice)
        .header("content-type", "image/png")
        .body(axum::body::Body::from(png.clone()))
        .unwrap();
    let (s, _, response_body) = send_to(&router, upload_as_alice).await;
    assert_eq!(s, StatusCode::OK, "{response_body}");
    let alice_upload: serde_json::Value = serde_json::from_str(&response_body).unwrap();
    let alice_att_id = alice_upload["id"].as_str().unwrap().to_string();
    let alice_meta = voffice_server::db::AttachmentMeta {
        id: alice_att_id.clone(),
        mime: "image/png".into(),
        width: 16,
        height: 12,
        size: png.len(),
    };
    let fetch = |cookie: &str, att_id: &str| {
        axum::http::Request::builder()
            .uri(format!("/attachments/{att_id}"))
            .header("cookie", cookie)
            .body(axum::body::Body::empty())
            .unwrap()
    };
    // Unbound: another signed-in member cannot fetch it.
    assert_eq!(
        send_to(&router, fetch(&bob, &alice_att_id)).await.0,
        StatusCode::FORBIDDEN
    );

    let db = st.accounts.db().clone();
    let now = voffice_server::db::now_secs();
    let thread = voffice_server::db::canonical_dm_thread_key("alice", "bob");
    assert!(db
        .ensure_dm_thread(&thread, &["alice".into(), "bob".into()], "alice", now)
        .unwrap());
    assert!(db
        .append_chat_history(
            voffice_server::db::ChatHistoryRow {
                seq: 0,
                channel: "dm".into(),
                room: thread.clone(),
                message_id: "acl-1".into(),
                ts: now * 1000 + 5,
                name: "Alice".into(),
                hue: "h".into(),
                text: String::new(),
                username: "alice".into(),
                edited_ts: 0,
                attachment: Some(alice_meta),
                reply_to: String::new(),
            },
            now * 1000 + 10,
        )
        .unwrap());
    assert_eq!(
        send_to(&router, fetch(&alice, &alice_att_id)).await.0,
        StatusCode::OK
    );
    assert_eq!(
        send_to(&router, fetch(&bob, &alice_att_id)).await.0,
        StatusCode::OK
    );
    assert_eq!(
        send_to(&router, fetch(&eve, &alice_att_id)).await.0,
        StatusCode::FORBIDDEN
    );
    // A non-member staff session gets no override over DM-bound attachments.
    let outsider = signup_cookie(&router, &st, "keeper").await;
    assert_eq!(
        send_to(&router, fetch(&outsider, &alice_att_id)).await.0,
        StatusCode::FORBIDDEN
    );
}

// Map Editor HTTP/Keeper publish gates.

async fn signup_cookie(router: &Router, st: &AppState, username: &str) -> String {
    let email = format!("{username}@example.co");
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({
                "invite": "the-invite",
                "username": username,
                "email": email,
                "password": "pw-123456",
                "displayName": username
            })
            .to_string(),
        ))
        .unwrap();
    let (s, headers, body) = send_to(router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(headers.get("set-cookie").is_none());
    verify_and_login(router, st, username, &email, "pw-123456").await
}

async fn admin_cookie(router: &Router, username: &str, password: &str) -> String {
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/login")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({ "username": username, "password": password }).to_string(),
        ))
        .unwrap();
    let (s, headers, body) = send_to(router, req).await;
    assert_eq!(s, StatusCode::OK, "login failed: {body}");
    set_cookie(&headers)
}

fn json_post(
    uri: &str,
    cookie: &str,
    method: &str,
    body: String,
) -> axum::http::Request<axum::body::Body> {
    axum::http::Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .header("cookie", cookie)
        .body(axum::body::Body::from(body))
        .unwrap()
}

fn map_fixture() -> serde_json::Value {
    serde_json::from_str(include_str!("../tests/fixtures/map-editor-custom-v3.json")).unwrap()
}

#[tokio::test]
async fn password_reset_link_is_keeper_minted_single_use_and_revokes_access() {
    let st = persistent_state("password-reset");
    let router = app(st.clone());
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let maya_cookie = verify_and_login(&router, &st, "maya", "maya@example.co", "pw-123456").await;
    let maya_sid = maya_cookie.trim_start_matches("vo_session=").to_string();

    // Member cannot mint reset links; Keeper can.
    let mint_uri = "/admin/accounts/maya/reset-token";
    let req = json_post(mint_uri, &maya_cookie, "POST", String::new());
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);
    let admin = admin_cookie(&router, "root", "root-pass-123").await;
    let req = json_post(mint_uri, &admin, "POST", String::new());
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let minted: serde_json::Value = serde_json::from_str(&body).unwrap();
    let token = minted["token"]
        .as_str()
        .expect("plaintext token once")
        .to_string();
    assert!(minted["url"].as_str().unwrap().starts_with("/reset?token="));
    assert!(token.len() >= 32);
    assert_eq!(minted["expiresInSeconds"], 900);
    // Unknown accounts fail closed; admin auth is required.
    let req = json_post(
        "/admin/accounts/ghost/reset-token",
        &admin,
        "POST",
        String::new(),
    );
    assert_eq!(send_to(&router, req).await.0, StatusCode::NOT_FOUND);

    // A live participant for this account is present before redemption.
    let session = st.sessions.get(&maya_sid).expect("maya session");
    st.space.join_at(&session, 100, 1200.0, 520.0).unwrap();
    assert_eq!(
        st.space.session_ids_for_username("maya"),
        vec![session.id.clone()]
    );

    // Weak passwords and malformed/anonymous calls fail without consuming it.
    let weak = serde_json::json!({ "token": token, "newPassword": "short" }).to_string();
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/reset-password")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(weak))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");

    // Redeem: password rotates, token is consumed, sessions and WS vanish.
    let redeem_json =
        serde_json::json!({ "token": token, "newPassword": "new-pw-123456" }).to_string();
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/reset-password")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(redeem_json.clone()))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(st.sessions.get(&maya_sid).is_none());
    assert!(st.space.session_ids_for_username("maya").is_empty());
    let req = axum::http::Request::builder()
        .uri("/me")
        .header("cookie", &maya_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::UNAUTHORIZED);

    // Single-use: a replay is refused with the dedicated privacy-safe error.
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/reset-password")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(redeem_json))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    assert!(body.contains("reset_token_invalid"));

    // Old password fails, new password signs in.
    for (pw, want) in [
        ("pw-123456", StatusCode::UNAUTHORIZED),
        ("new-pw-123456", StatusCode::OK),
    ] {
        let req = axum::http::Request::builder()
            .method("POST")
            .uri("/login")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                serde_json::json!({ "username": "maya", "password": pw }).to_string(),
            ))
            .unwrap();
        let (s, _, body) = send_to(&router, req).await;
        assert_eq!(s, want, "{pw}: {body}");
    }

    // An operational short-TTL token expires closed.
    let db = st.accounts.db().clone();
    let minted = db
        .create_reset_token("maya", "test", -1)
        .unwrap()
        .expect("account exists");
    let expired = db.redeem_reset_token(&minted.token, "hash").unwrap();
    assert!(expired.is_none(), "expired/zero-TTL token must not redeem");
}

#[tokio::test]
async fn guest_passes_issue_lowest_rank_sessions_geofence_and_revoke_live() {
    let st = persistent_state("guest-passes");
    let router = app(st.clone());
    let admin = admin_cookie(&router, "root", "root-pass-123").await;
    // Member signup/cookie cannot mint guest passes.
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    let member = verify_and_login(&router, &st, "maya", "maya@example.co", "pw-123456").await;
    let req = json_post(
        "/admin/invites",
        &member,
        "POST",
        serde_json::json!({ "kind": "guest_pass" }).to_string(),
    );
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);

    // Bad expiry/unrecognized Region fail validation.
    for body in [
        serde_json::json!({ "kind": "guest_pass", "expiryHours": 25 }),
        serde_json::json!({ "kind": "guest_pass", "expiryHours": 2, "allowedRegionIds": ["not_a_region"] }),
    ] {
        let req = json_post("/admin/invites", &admin, "POST", body.to_string());
        assert_eq!(
            send_to(&router, req).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    // Keeper mints a 2-hour geofenced guest pass (pod1, two uses).
    let body = serde_json::json!({
        "label": "visitor pass",
        "kind": "guest_pass",
        "expiryHours": 2,
        "maxUses": 2,
        "allowedRegionIds": ["pod1"]
    })
    .to_string();
    let req = json_post("/admin/invites", &admin, "POST", body);
    let (s, _, mint) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{mint}");
    let minted: serde_json::Value = serde_json::from_str(&mint).unwrap();
    let token = minted["token"].as_str().unwrap().to_string();
    let invite_id = minted["id"].as_str().unwrap().to_string();
    assert_eq!(minted["kind"], "guest_pass");
    assert_eq!(minted["allowedRegionIds"], serde_json::json!(["pod1"]));
    assert!(minted["url"].as_str().unwrap().starts_with("/guest/"));

    // Normal signup must not consume a guest-pass token.
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            serde_json::json!({ "invite": token, "username": "intruder", "email": "intruder@example.co", "password": "pw-123456", "displayName": "Intruder" }).to_string(),
        ))
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);

    // Redemption issues a cookie and redirects into the office boot path.
    let req = axum::http::Request::builder()
        .uri(format!("/guest/{token}"))
        .header("x-forwarded-for", "203.0.113.10")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::SEE_OTHER);
    assert_eq!(headers.get("location").unwrap(), "/");
    let guest_cookie_header = headers.get("set-cookie").unwrap().to_str().unwrap();
    let guest_cookie = guest_cookie_header.split(';').next().unwrap().to_string();
    let guest_sid = guest_cookie.trim_start_matches("vo_session=").to_string();
    assert!(guest_cookie_header.contains("HttpOnly"));

    // /me reports the guest badge; /members refuses guests.
    let req = axum::http::Request::builder()
        .uri("/me")
        .header("cookie", &guest_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, me_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{me_body}");
    let me: serde_json::Value = serde_json::from_str(&me_body).unwrap();
    assert_eq!(me["isGuest"], true);
    assert_eq!(me["isAdmin"], false);
    let req = axum::http::Request::builder()
        .uri("/members")
        .header("cookie", &guest_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);

    // The guest joins inside its geofenced Region (spawn requested elsewhere).
    let guest_session = st.sessions.get(&guest_sid).expect("guest session");
    assert!(guest_session.is_guest());
    let welcome = st
        .space
        .join_at(&guest_session, 100, 1200.0, 520.0)
        .expect("guest joins allowed region");
    assert!(welcome.is_guest);
    assert_eq!(
        st.space.session_ids_for_username(&guest_session.username),
        vec![guest_session.id.clone()]
    );

    // Keeper revocation drops the persisted session AND live WS participant.
    let req = json_post(
        &format!("/admin/invites/{invite_id}/revoke"),
        &admin,
        "POST",
        String::new(),
    );
    assert_eq!(send_to(&router, req).await.0, StatusCode::OK);
    assert!(st.sessions.get(&guest_sid).is_none());
    assert!(st
        .space
        .session_ids_for_username(&guest_session.username)
        .is_empty());
    let req = axum::http::Request::builder()
        .uri("/me")
        .header("cookie", &guest_cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::UNAUTHORIZED);
    // A revoked link cannot be redeemed again.
    let req = axum::http::Request::builder()
        .uri(format!("/guest/{token}"))
        .header("x-forwarded-for", "203.0.113.11")
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn desk_bookings_enforce_atomic_overlap_ics_and_no_show_release() {
    let st = persistent_state("desk-bookings");
    let (map, map_id, map_rev, fixtures_json) = load_boot_map(&st.cfg, st.accounts.db()).unwrap();
    st.space
        .reload_map_with_fixtures(map, Some(&fixtures_json), &map_id, map_rev);
    let router = app(st.clone());
    let now = voffice_server::db::now_secs();
    let start = now + 3600;
    let end = start + 3600;

    let maya = signup_cookie(&router, &st, "maya").await;
    let lee = signup_cookie(&router, &st, "lee").await;
    let dee = signup_cookie(&router, &st, "dee").await;

    // Anonymous list/create are refused.
    let req = axum::http::Request::builder()
        .uri("/bookings")
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::UNAUTHORIZED);

    let book = |cookie: String, desk: &'static str, from: i64, to: i64| {
        let body = serde_json::json!({
            "targetKind": "desk",
            "targetId": desk,
            "startTs": from,
            "endTs": to
        })
        .to_string();
        json_post("/bookings", &cookie, "POST", body)
    };
    // Validation failures: bad desk, bad duration, past start.
    for bad in [
        serde_json::json!({"targetId":"no_such_desk","startTs":start,"endTs":end}),
        serde_json::json!({"targetId":"pod1_desk","startTs":start,"endTs":start + 60}),
        serde_json::json!({"targetId":"pod1_desk","startTs":now - 1000,"endTs":start}),
    ] {
        let req = json_post("/bookings", &maya, "POST", bad.to_string());
        assert_eq!(
            send_to(&router, req).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    // First booking wins atomically.
    let (s, _, body) = send_to(&router, book(maya.clone(), "pod1_desk", start, end)).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let created: serde_json::Value = serde_json::from_str(&body).unwrap();
    let first_id = created["booking"]["id"].as_str().unwrap().to_string();
    assert_eq!(created["booking"]["status"], "confirmed");

    // Same desk overlap and same-member overlapping desk both conflict.
    let req = book(lee.clone(), "pod1_desk", start + 900, end + 900);
    assert_eq!(send_to(&router, req).await.0, StatusCode::CONFLICT);
    let req = book(maya.clone(), "pod2_desk", start, end);
    assert_eq!(send_to(&router, req).await.0, StatusCode::CONFLICT);
    // Adjacent slot is allowed.
    let (s, _, body) = send_to(&router, book(lee.clone(), "pod1_desk", end, end + 1800)).await;
    assert_eq!(s, StatusCode::OK, "{body}");

    // .ics export works by opaque id and carries the UTC event.
    let req = axum::http::Request::builder()
        .uri(format!("/bookings/{first_id}.ics"))
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, ics) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(headers["content-type"]
        .to_str()
        .unwrap()
        .contains("text/calendar"));
    assert!(ics.contains("BEGIN:VEVENT") && ics.contains("DTSTART:") && ics.contains("DTEND:"));
    assert!(ics.contains("SUMMARY:Desk booking"));

    // List shows active bookings with owner labels.
    let req = axum::http::Request::builder()
        .uri("/bookings")
        .header("cookie", &lee)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, list_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{list_body}");
    let list: serde_json::Value = serde_json::from_str(&list_body).unwrap();
    assert_eq!(list["bookings"].as_array().unwrap().len(), 2);

    // Non-owner cancel refused; owner cancel frees the slot for rebooking.
    let req = axum::http::Request::builder()
        .method("DELETE")
        .uri(format!("/bookings/{first_id}"))
        .header("cookie", &lee)
        .body(axum::body::Body::empty())
        .unwrap();
    assert_eq!(send_to(&router, req).await.0, StatusCode::FORBIDDEN);
    let req = axum::http::Request::builder()
        .method("DELETE")
        .uri(format!("/bookings/{first_id}"))
        .header("cookie", &maya)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, cancel_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{cancel_body}");
    let req = book(dee.clone(), "pod1_desk", start, end);
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");

    // No-show sweep releases a slot whose owner was not online at start+grace.
    let id = st
        .accounts
        .db()
        .create_booking("pod2_desk", "lee", now + 1, now + 3600, "lee")
        .unwrap();
    assert!(matches!(
        id,
        voffice_server::db::CreateBookingOutcome::Created
    ));
    let grace = 300;
    st.accounts
        .db()
        .sweep_bookings(now + 1 + grace + 1, grace, &[])
        .unwrap();
    let rows = st
        .accounts
        .db()
        .list_active_bookings(now + 1 + grace + 1, grace, &[])
        .unwrap();
    assert!(rows
        .iter()
        .all(|r| r.target_id != "pod2_desk" || r.username != "lee"));
    let req = axum::http::Request::builder()
        .uri("/bookings")
        .header("cookie", &lee)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, list_body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert!(!list_body.contains("pod2_desk"), "{list_body}");

    // Creating a new booking must not sweep unrelated confirmed bookings
    // (the post-create confirmation lookup is side-effect free).
    assert_eq!(
        st.accounts
            .db()
            .create_booking("pod1_desk", "lee", now - 1200, now - 600, "lee")
            .unwrap(),
        voffice_server::db::CreateBookingOutcome::Created
    );
    let stale_id = st
        .accounts
        .db()
        .find_confirmed_booking("pod1_desk", "lee", now - 1200, now - 600)
        .unwrap()
        .expect("stale confirmed row")
        .id;
    let fio = signup_cookie(&router, &st, "fio").await;
    let (s, _, body) = send_to(&router, book(fio, "pod2_desk", start + 7200, start + 9000)).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let stale_after = st.accounts.db().get_booking(&stale_id).unwrap().unwrap();
    assert_eq!(
        stale_after.status, "confirmed",
        "creating one booking must not no-show another member's booking"
    );
}

#[tokio::test]
async fn map_admin_endpoints_require_keeper_and_reject_bad_specs() {
    let tag = "maps-auth-failclosed";
    let cfg = test_cfg(tag);
    // Seed revision 1 so failed publishes can be proven not to mutate DB.
    {
        let db = Db::open(&cfg.data_dir).unwrap();
        let (_, id, rev, _) = load_boot_map(&cfg, &db).unwrap();
        assert_eq!((id.as_str(), rev), ("default", 1));
    }
    let state = persistent_state(tag);
    let router = app(state.clone());

    // Anonymous gets 401 on every keeper endpoint.
    for (method, uri, path) in [
        ("GET", "/admin/maps", "/admin/maps"),
        ("GET", "/admin/maps/default", "/admin/maps/default"),
        (
            "POST",
            "/admin/maps/default/validate",
            "/admin/maps/default/validate",
        ),
        (
            "PUT",
            "/admin/maps/default/publish",
            "/admin/maps/default/publish",
        ),
    ] {
        let req = axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .body(axum::body::Body::empty())
            .unwrap();
        assert_eq!(
            send_to(&router, req).await.0,
            StatusCode::UNAUTHORIZED,
            "anonymous {path}"
        );
    }

    // Signed-up non-admin (member) gets 403.
    let req = axum::http::Request::builder()
        .method("POST")
        .uri("/signup")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"invite":"the-invite","username":"maya","email":"maya@example.co","password":"pw-123456","displayName":"Maya"}"#,
        ))
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let member_cookie =
        verify_and_login(&router, &state, "maya", "maya@example.co", "pw-123456").await;
    for (method, uri) in [
        ("GET", "/admin/maps"),
        ("GET", "/admin/maps/default"),
        ("POST", "/admin/maps/default/validate"),
        ("PUT", "/admin/maps/default/publish"),
    ] {
        let req = json_post(uri, &member_cookie, method, map_fixture().to_string());
        assert_eq!(
            send_to(&router, req).await.0,
            StatusCode::FORBIDDEN,
            "member {uri}"
        );
    }

    let cookie = admin_cookie(&router, "root", "root-pass-123").await;

    // Oversized spec (valid JSON body, over MAX_SPEC_BYTES) → 413 fail-closed.
    let big = format!(
        "{{\"spec\":{{\"pad\":\"{}\"}}}}",
        "x".repeat(voffice_server::maps::MAX_SPEC_BYTES + 5000)
    );
    let req = json_post("/admin/maps/default/validate", &cookie, "POST", big);
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{body}");
    assert!(body.contains("spec_too_large"));

    // Malformed JSON → 400.
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        "{not json".into(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{body}");
    assert!(body.contains("bad_json"));

    // Shape-invalid and malicious (unknown catalog object) specs fail 422
    // with structured diagnostics and never touch SQLite.
    let bad_shape = serde_json::json!({ "spec": { "schema": "voffice-layout/3" } });
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        bad_shape.to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(parsed["ok"], false);
    assert_eq!(parsed["diagnostics"][0]["code"], "spec_size");

    let mut malicious = map_fixture();
    malicious["props"][0]["object"] = "cheat_wall_opener".into();
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        serde_json::json!({ "spec": malicious }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(body.contains("prop_object"), "{body}");

    let req = json_post(
        "/admin/maps/default/publish",
        &cookie,
        "PUT",
        serde_json::json!({ "spec": malicious }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let db = Db::open(&cfg.data_dir).unwrap();
    let row = db.load_active_map().unwrap().expect("seed row intact");
    assert_eq!(row.revision, 1, "rejected publish left DB untouched");
    assert_eq!(row.profile, "voffice-layout-v4");

    // Solid-overlap edit (extra desk on top of studio_desk) is rejected.
    let mut overlapping = map_fixture();
    overlapping["props"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "id": "overlap_desk", "object": "desk", "zone": "studio", "x": 88, "y": 80
        }));
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        serde_json::json!({ "spec": overlapping }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(body.contains("ground_props_overlap"), "{body}");

    // Wall/seat blockers (door approach blocked, unreachable seats) fail.
    let mut blocked = map_fixture();
    blocked["props"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::json!({
            "id": "door_blocker", "object": "desk", "zone": "pod_alpha", "x": 412, "y": 170
        }));
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        serde_json::json!({ "spec": blocked }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(
        body.contains("prop_blocks_door") || body.contains("door_blocked"),
        "{body}"
    );

    // Invalid actor ids are fail-closed too.
    let mut bad_actor = map_fixture();
    bad_actor["actors"] = serde_json::json!([{"id": "BAD ID", "x": 10, "y": 89}]);
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        serde_json::json!({ "spec": bad_actor }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert!(body.contains("actor_id"), "{body}");
}

#[tokio::test]
async fn map_publish_persists_serves_versioned_and_restarts() {
    let tag = "maps-publish-persist";
    let cfg = test_cfg(tag);
    {
        let db = Db::open(&cfg.data_dir).unwrap();
        let (_, id, rev, _) = load_boot_map(&cfg, &db).unwrap();
        assert_eq!((id.as_str(), rev), ("default", 1));
    }
    let state = persistent_state(tag);
    let space = state.space.clone();
    let router = app(state);
    let cookie = admin_cookie(&router, "root", "root-pass-123").await;

    let spec = map_fixture();
    let req = json_post(
        "/admin/maps/default/validate",
        &cookie,
        "POST",
        serde_json::json!({ "spec": spec }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert!(body.contains("\"ok\":true"));
    assert!(body.contains("\"actors\":2"));

    // Warm both active-alias cache entries before publishing.
    let warm_office = axum::http::Request::builder()
        .uri("/maps/office.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, old_office_headers, old_office_body) = send_to(&router, warm_office).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(old_office_headers["x-map-rev"], "1");
    let old_office_etag = old_office_headers["etag"].to_str().unwrap().to_string();
    assert!(old_office_body.contains("\"mapRev\":1"));
    let warm_fixtures = axum::http::Request::builder()
        .uri("/maps/layout-fixtures.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, old_fixtures_headers, _) = send_to(&router, warm_fixtures).await;
    assert_eq!(s, StatusCode::OK);
    let old_fixtures_etag = old_fixtures_headers["etag"].to_str().unwrap().to_string();

    let req = json_post(
        "/admin/maps/default/publish",
        &cookie,
        "PUT",
        serde_json::json!({ "spec": spec }).to_string(),
    );
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let published: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(published["ok"], true);
    assert_eq!(published["mapId"], "default");
    assert_eq!(published["mapRev"], 2);
    assert_eq!(published["mapRef"], "/maps/default/2/office.json");
    assert_eq!(published["fixturesRef"], "/maps/default/2/fixtures.json");
    assert_eq!(published["profile"], "custom");
    assert_eq!(published["summary"]["rooms"], 2);
    // Live Space actor switched atomically to the server-derived MapDoc.
    assert_eq!(space.map_snapshot().size.w, 560.0);
    assert_eq!(space.map_snapshot().rooms.len(), 2);

    // List + admin GET assertions.
    let req = axum::http::Request::builder()
        .uri("/admin/maps")
        .header("cookie", &cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let list: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(list["maps"][0]["mapId"], "default");
    assert_eq!(list["maps"][0]["revision"], 2);
    assert_eq!(list["maps"][0]["profile"], "custom");

    let req = axum::http::Request::builder()
        .uri("/admin/maps/default")
        .header("cookie", &cookie)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK, "{body}");
    let detail: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(detail["mapDoc"]["size"]["w"], 560.0);
    assert_eq!(detail["fixtures"]["schema"], "voffice-layout-fixtures/3");
    assert_eq!(detail["fixtures"]["actors"][0]["id"], "lounge_barista");
    assert_eq!(detail["spec"]["rooms"][0]["id"], "studio");

    // Active aliases: no-cache + injected revision metadata.
    let req = axum::http::Request::builder()
        .uri("/maps/office.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(headers["cache-control"], "no-cache");
    assert_eq!(headers["x-map-rev"], "2");
    let new_office_etag = headers["etag"].to_str().unwrap().to_string();
    assert_ne!(
        new_office_etag, old_office_etag,
        "publish must invalidate the warmed active map cache"
    );
    let active_doc: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(active_doc["mapId"], "default");
    assert_eq!(active_doc["mapRev"], 2);
    assert_eq!(active_doc["size"]["w"], 560.0);
    assert_eq!(active_doc["rooms"].as_array().unwrap().len(), 2);

    // Revalidating with the pre-publish ETag must return the new 200 body.
    let req = axum::http::Request::builder()
        .uri("/maps/office.json")
        .header(axum::http::header::IF_NONE_MATCH, &old_office_etag)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(headers["etag"], new_office_etag);
    assert!(body.contains("\"mapRev\":2"));

    let req = axum::http::Request::builder()
        .uri("/maps/office.json")
        .header(axum::http::header::ACCEPT_ENCODING, "gzip")
        .body(axum::body::Body::empty())
        .unwrap();
    let gz_resp = tower::ServiceExt::oneshot(router.clone(), req)
        .await
        .unwrap();
    assert_eq!(gz_resp.status(), StatusCode::OK);
    assert_eq!(gz_resp.headers()["content-encoding"], "gzip");
    assert_eq!(gz_resp.headers()["vary"], "Accept-Encoding");
    let etag = gz_resp.headers()["etag"].to_str().unwrap().to_string();
    let gz_bytes = axum::body::to_bytes(gz_resp.into_body(), 1024 * 1024)
        .await
        .unwrap();
    assert!(gz_bytes.len() < body.len());

    let req = axum::http::Request::builder()
        .uri("/maps/office.json")
        .header(axum::http::header::IF_NONE_MATCH, &etag)
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, empty) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::NOT_MODIFIED);
    assert_eq!(headers["etag"], etag);
    assert!(empty.is_empty());

    let req = axum::http::Request::builder()
        .uri("/maps/layout-fixtures.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(headers["cache-control"], "no-cache");
    assert_eq!(headers["x-map-rev"], "2");
    assert_ne!(
        headers["etag"].to_str().unwrap(),
        old_fixtures_etag,
        "publish must invalidate the warmed active fixtures cache"
    );
    let active_fixtures: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(active_fixtures["schema"], "voffice-layout-fixtures/3");
    assert_eq!(active_fixtures["actors"][0]["id"], "lounge_barista");

    // Immutable versioned URLs keep the same bytes and long cache.
    let req = axum::http::Request::builder()
        .uri("/maps/default/2/office.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        headers["cache-control"],
        "private, max-age=31536000, immutable"
    );
    let immutable_doc: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(immutable_doc["size"]["w"], 560.0);
    assert_eq!(immutable_doc["rooms"][1]["id"], "pod_alpha");

    let req = axum::http::Request::builder()
        .uri("/maps/default/2/fixtures.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, headers, _) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(
        headers["cache-control"],
        "private, max-age=31536000, immutable"
    );

    let req = axum::http::Request::builder()
        .uri("/maps/default/1/office.json")
        .body(axum::body::Body::empty())
        .unwrap();
    let (s, _, body) = send_to(&router, req).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert!(body.contains("map_revision_not_found"));

    // Server restart reads the persisted custom revision from SQLite.
    let db = Db::open(&cfg.data_dir).unwrap();
    let (doc, id, rev, _) = load_boot_map(&cfg, &db).unwrap();
    assert_eq!((id.as_str(), rev), ("default", 2));
    assert_eq!(doc.size.w, 560.0);
    assert_eq!(doc.rooms.len(), 2);
    assert!(doc.rooms.iter().any(|r| r.id == "studio"));
    assert!(doc.regions.iter().any(|r| r.id == "annex_lounge"));
    assert_eq!(doc.seats.len(), 4);
}

#[path = "tests/forgot_tests.rs"]
mod forgot_tests;
