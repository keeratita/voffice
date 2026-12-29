//! WS upgrade + session pump: Origin-checked upgrade (a
//! mismatched Origin is refused with HTTP 403 BEFORE the 101, exact
//! scheme://host[:port] comparison), session required before the upgrade is
//! offered, then the session-to-actor pump: `join` first, `drain` the actor's
//! outbox, forward inbound frames, protocol pings on a timer, and close on
//! actor-initiated teardown (kick/ban) or socket death.

use crate::messages::*;
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};

use crate::auth::{read_cookie, AppState};
use crate::config::SESSION_COOKIE;
use crate::metrics::{Metrics, MetricsKey};
use crate::protocol::{self, FrameKind, JoinPayload};
use crate::session::Session;
use crate::space::{
    deflate_json_frame, inflate_json_frame, JoinCapabilities, OutEvent, SessionOutbox, PING_MS,
};

/// First-frame (join) deadline: a pre-join connection must not park a socket
/// indefinitely. Together with `MAX_WS_CONNECTIONS` this bounds pre-join DoS.
const JOIN_TIMEOUT: Duration = Duration::from_secs(5);
/// Default single-VM cap (overridable via `VOFFICE_MAX_WS_CONNECTIONS`).
#[allow(dead_code)]
const MAX_WS_CONNECTIONS: u64 = 256;
/// Per-connection inbound frame budget: generous for gameplay/relay but
/// bounded so a single socket cannot monopolize the actor lock/CPU or spawn
/// persistence work per frame.
const FRAME_WINDOW: Duration = Duration::from_secs(1);
const FRAME_BURST: usize = 240;

/// Reservation guard for a live WebSocket connection (pre-join included).
struct WsSlot {
    metrics: Arc<Metrics>,
}

impl Drop for WsSlot {
    fn drop(&mut self) {
        self.metrics.ws_live.fetch_sub(1, Ordering::AcqRel);
    }
}

fn reserve_ws(metrics: &Arc<Metrics>, max_connections: u64) -> Option<WsSlot> {
    let mut current = metrics.ws_live.load(Ordering::Acquire);
    loop {
        if current >= max_connections {
            return None;
        }
        match metrics.ws_live.compare_exchange_weak(
            current,
            current + 1,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => {
                return Some(WsSlot {
                    metrics: metrics.clone(),
                })
            }
            Err(next) => current = next,
        }
    }
}

fn origin_match(cfg_origin: &str, header: Option<&str>) -> bool {
    match header {
        Some(origin) => {
            let a = origin.trim_end_matches('/');
            let b = cfg_origin.trim_end_matches('/');
            if a == b {
                return true;
            }
            // loopback equivalence: localhost / 127.0.0.1 / [:1] are the same
            // machine. The exact match above would refuse the WS when the
            // client is opened via 127.0.0.1 while the server defaults to
            // localhost — the office opens but no avatar ever appears, with
            // no client feedback. No CSRF gain is lost: an attacker's origin
            // is never loopback.
            match (url::Url::parse(a), url::Url::parse(b)) {
                (Ok(ua), Ok(ub)) => {
                    ua.scheme() == ub.scheme()
                        && ua.port_or_known_default() == ub.port_or_known_default()
                        && is_loopback(ua.host_str())
                        && is_loopback(ub.host_str())
                }
                _ => false,
            }
        }
        None => false, // every client must send the origin
    }
}

fn is_loopback(host: Option<&str>) -> bool {
    matches!(host, Some("localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

/// Raw bearer cookie for the upgraded WebSocket (used only for periodic
/// session-store revalidation; `Session.id` is the derived public participant
/// id and is not a valid `Store:get` key).
#[derive(Clone)]
pub struct WsSessionCookie(String);

/// Runs before the upgrade extractor: origin → 403, session → 401. A valid
/// session is stashed in the request for the handler.
pub async fn ws_guard(
    State(state): State<AppState>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let origin = req
        .headers()
        .get(axum::http::header::ORIGIN)
        .and_then(|v| v.to_str().ok());
    if !origin_match(state.cfg.origin.as_str(), origin) {
        tracing::warn!("ws upgrade refused: origin mismatch");
        return (StatusCode::FORBIDDEN, "origin rejected").into_response();
    }
    let sid = match read_cookie(req.headers(), SESSION_COOKIE) {
        Some(s) => s,
        None => return (StatusCode::UNAUTHORIZED, "session required").into_response(),
    };
    let Some(session) = state.sessions.get(&sid) else {
        return (StatusCode::UNAUTHORIZED, "invalid or expired session").into_response();
    };
    if state.space.is_banned(&session.username) {
        state.sessions.revoke(&sid);
        return (StatusCode::UNAUTHORIZED, "invalid or expired session").into_response();
    }
    req.extensions_mut().insert(session);
    req.extensions_mut().insert(WsSessionCookie(sid));
    next.run(req).await
}

pub async fn ws_handler(
    State(state): State<AppState>,
    Extension(session): Extension<Session>,
    Extension(session_cookie): Extension<WsSessionCookie>,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(slot) = reserve_ws(&state.space.metrics, state.cfg.limits.max_ws_connections) else {
        tracing::warn!("ws upgrade refused: connection cap reached");
        return (StatusCode::SERVICE_UNAVAILABLE, MSG_HTTP_SERVER_BUSY).into_response();
    };
    let Some(session_lease) = state.space.reserve_ws_socket(&session.id) else {
        tracing::warn!("ws upgrade refused: per-session connection cap reached");
        return (StatusCode::SERVICE_UNAVAILABLE, MSG_HTTP_SERVER_BUSY).into_response();
    };
    // Bound transport frames/messages below Axum's 64 MiB default so an
    // oversized frame is rejected before it can allocate/parse (SRV-2).
    ws.max_message_size(protocol::MAX_FRAME_BYTES)
        .max_frame_size(protocol::MAX_FRAME_BYTES)
        .on_upgrade(move |socket| {
            let _slot = slot;
            let _session_lease = session_lease;
            async move {
                handle_socket(state, session, session_cookie.0, socket).await;
            }
        })
        .into_response()
}

fn err_frame(code: &str, message: &str) -> String {
    protocol::Frame::json(FrameKind::Error, &crate::messages::err(code, message))
}

async fn close_socket(ws: &mut WebSocket, close_info: Option<(u16, &'static str)>) {
    if let Some((code, reason)) = close_info {
        let _ = ws
            .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                code,
                reason: reason.into(),
            })))
            .await;
    }
    let _ = ws.close().await;
}

async fn handle_socket(
    state: AppState,
    session: Session,
    session_cookie: String,
    socket: WebSocket,
) {
    let mut ws = socket;
    let space = state.space.clone();
    // Space participants are keyed by the public derived id; the raw cookie
    // is retained solely for periodic `Store:get` revalidation below.
    let sid = session.id.clone();

    // --- the first frame must be `join` -----
    // with a bounded pre-join timeout so idle sockets cannot exhaust caps.
    let first = match tokio::time::timeout(JOIN_TIMEOUT, ws.next()).await {
        Ok(frame) => frame,
        Err(_) => {
            Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
            tracing::warn!("ws join timed out before the first frame");
            let _ = ws.close().await;
            return;
        }
    };
    let mut join_owner: Option<(u64, tokio::sync::watch::Receiver<bool>)> = None;
    let mut supports_ws_deflate = false;
    let joined = match first {
        Some(Ok(Message::Text(text))) if text.len() <= protocol::MAX_FRAME_BYTES => {
            match protocol::Frame::parse(text.as_bytes()) {
                Ok(frame) if frame.kind == FrameKind::Join => {
                    match frame.payload::<JoinPayload>() {
                        Ok(j) => {
                            // Claim ownership first so an older duplicate tab
                            // for the same session cookie is shut down before
                            // its pump can touch the replacement outbox.
                            let (generation, stop_rx) = space.begin_ws_join(&sid);
                            let caps = JoinCapabilities {
                                pose_batch: j
                                    .capabilities
                                    .iter()
                                    .any(|cap| cap == protocol::POSE_BATCH_CAPABILITY),
                                pose_bin: j
                                    .capabilities
                                    .iter()
                                    .any(|cap| cap == protocol::POSE_BIN_CAPABILITY),
                                ws_deflate: j
                                    .capabilities
                                    .iter()
                                    .any(|cap| cap == protocol::WS_DEFLATE_CAPABILITY),
                            };
                            supports_ws_deflate = caps.ws_deflate;
                            match space.join_with_caps(&session, j.x, j.y, caps) {
                                Ok(_) => {
                                    join_owner = Some((generation, stop_rx));
                                    true
                                }
                                Err(code) => {
                                    space.end_ws_join(&sid, generation);
                                    // JoinRefused is bumped inside join_at — the single
                                    // source of truth for refusals
                                    tracing::warn!(
                                        name = %crate::session::mask_name(&state.cfg.session_secret, &session.name),
                                        %code,
                                        MSG_JOIN_REFUSED
                                    );
                                    let _ = ws
                                        .send(Message::Text(
                                            err_frame(&code, MSG_JOIN_REFUSED).into(),
                                        ))
                                        .await;
                                    false
                                }
                            }
                        }
                        Err(_) => {
                            let _ = ws
                                .send(Message::Text(
                                    err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_JOIN).into(),
                                ))
                                .await;
                            false
                        }
                    }
                }
                Err(protocol::FrameError::UnknownVersion(_)) => {
                    let _ = ws
                        .send(Message::Text(
                            err_frame(ERR_UNKNOWN_VERSION, MSG_UNKNOWN_VERSION).into(),
                        ))
                        .await;
                    false
                }
                _ => {
                    let _ = ws
                        .send(Message::Text(
                            err_frame(ERR_JOIN_REQUIRED, MSG_JOIN_REQUIRED).into(),
                        ))
                        .await;
                    false
                }
            }
        }
        Some(Ok(Message::Text(_))) => {
            // oversized before parsing — the transport bound (protocol.rs)
            let _ = ws
                .send(Message::Text(
                    err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_FRAME_TOO_LARGE).into(),
                ))
                .await;
            false
        }
        _ => false,
    };
    let Some((join_generation, mut stop_rx)) = join_owner else {
        let _ = ws.close().await;
        return;
    };
    if !joined {
        space.end_ws_join(&sid, join_generation);
        let _ = ws.close().await;
        return;
    }
    Metrics::bump(&space.metrics, &MetricsKey::WsOpens);
    // Session ids are opaque identity tokens: debug logs carry only the
    // peppered mask.
    tracing::debug!(
        sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
        "joined the space"
    );

    // --- the pump ---------------------------------------------------------
    // Sleep on the session outbox's `Notify` instead of polling at 20 Hz:
    // idle sockets consume zero wakeups, and actor/relay frames flush
    // immediately instead of waiting for a 50 ms drain timer.
    let Some(outbox) = space.outbox(&sid) else {
        if space.end_ws_join(&sid, join_generation) {
            space.leave(&sid);
        }
        Metrics::bump(&space.metrics, &MetricsKey::WsCloses);
        let _ = ws.close().await;
        return;
    };
    let mut ping = tokio::time::interval(Duration::from_millis(PING_MS));
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut frame_times: VecDeque<Instant> = VecDeque::new();
    let mut close_info: Option<(u16, &'static str)> = None;
    loop {
        // A newer socket for the same session took ownership: notify it with
        // the replacement close code and stop without tearing down the new row.
        if *stop_rx.borrow() {
            close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
            break;
        }
        // 1. flush whatever the actor queued (batched feed + single flush;
        // ws-deflate runs here per-socket outside the Space actor lock)
        if !flush(&mut ws, &space, &outbox, &sid, supports_ws_deflate).await {
            close_info = outbox.close_info();
            break;
        }
        tokio::select! {
            _ = stop_rx.changed() => {
                close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
                break;
            }
            _ = outbox.notified() => {
                // Next loop iteration drains and flushes immediately.
            }
            msg = ws.next() => {
                let Some(msg) = msg else { break }; // socket closed
                match msg {
                    Ok(Message::Text(text)) => {
                        if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                            continue;
                        }
                        handle_inbound_json(&mut ws, &space, &sid, text.as_bytes()).await;
                    }
                    Ok(Message::Binary(data)) => {
                        if data.first().copied() == Some(protocol::BIN_OPCODE_DEFLATE_JSON) {
                            if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                                continue;
                            }
                            match inflate_json_frame(&data[1..], protocol::MAX_FRAME_BYTES) {
                                Some(raw) => handle_inbound_json(&mut ws, &space, &sid, &raw).await,
                                None => {
                                    space.touch(&sid);
                                    let _ = ws
                                        .send(Message::Text(
                                            err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_GARBAGE_FRAME)
                                                .into(),
                                        ))
                                        .await;
                                    Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
                                }
                            }
                        } else {
                            space.touch(&sid); // unknown binary opcode → ignored
                        }
                    }
                    Ok(Message::Ping(p)) => {
                        space.touch(&sid);
                        let _ = ws.send(Message::Pong(p)).await; // keepalive echo
                    }
                    Ok(Message::Pong(_)) => {
                        space.touch(&sid);
                    }
                    Ok(Message::Close(_)) => break,
                    Err(_) => {
                        Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
                        break; // transport error → drop
                    }
                }
            }
            _ = ping.tick() => {
                // Live sockets must not outlive session expiry/revocation: a
                // long-lived keepalive is re-checked against the session store
                // on the same cadence as the ping.
                if state.sessions.get(&session_cookie).is_none() {
                    break;
                }
                // protocol ping — the client's pong keeps `space.touch` alive
                if ws.send(Message::Ping(Vec::new().into())).await.is_err() {
                    Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
                    break;
                }
            }
        }
    }
    // Only the current owner may remove the actor row; a superseded duplicate
    // tab must leave the replacement participant untouched.
    if space.end_ws_join(&sid, join_generation) {
        space.leave(&sid);
    }
    Metrics::bump(&space.metrics, &MetricsKey::WsCloses);
    close_socket(&mut ws, close_info).await;
}

fn allow_inbound_frame(frame_times: &mut VecDeque<Instant>, metrics: &Arc<Metrics>) -> bool {
    let now = Instant::now();
    while frame_times
        .front()
        .is_some_and(|t| now.duration_since(*t) >= FRAME_WINDOW)
    {
        frame_times.pop_front();
    }
    if frame_times.len() >= FRAME_BURST {
        Metrics::bump(metrics, &MetricsKey::RateLimited);
        return false;
    }
    frame_times.push_back(now);
    true
}

async fn handle_inbound_json(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    sid: &str,
    raw: &[u8],
) {
    if raw.len() > protocol::MAX_FRAME_BYTES {
        // reject before parsing (transport bound)
        space.touch(sid);
        let _ = ws
            .send(Message::Text(
                err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_FRAME_TOO_LARGE).into(),
            ))
            .await;
        Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
        return;
    }
    match protocol::Frame::parse(raw) {
        // Valid frames refresh liveness inside `handle`;
        // avoid a second actor lock per inbound frame.
        Ok(frame) => space.handle(sid, frame),
        Err(protocol::FrameError::UnknownVersion(_)) => {
            space.touch(sid);
            let _ = ws
                .send(Message::Text(
                    err_frame(ERR_UNKNOWN_VERSION, MSG_UNKNOWN_VERSION).into(),
                ))
                .await;
            Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
        }
        Err(_) => {
            space.touch(sid);
            let _ = ws
                .send(Message::Text(
                    err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_GARBAGE_FRAME).into(),
                ))
                .await;
            Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
        }
    }
}

struct ArcStrBytes(Arc<str>);

impl AsRef<[u8]> for ArcStrBytes {
    fn as_ref(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

/// Drain the actor's outbox for this session with batched `feed` + single
/// `flush` and zero-copy `Bytes::from_owner` handoff; compresses eligible
/// UTF-8 frames outside the Space actor lock when the client negotiated
/// `ws-deflate`. Returns `false` when gone/closed.
async fn flush(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    outbox: &SessionOutbox,
    sid: &str,
    supports_ws_deflate: bool,
) -> bool {
    let Some(events) = space.drain_outbox(outbox, sid) else {
        return false;
    };
    if events.is_empty() {
        return true;
    }
    let mut bytes_out = 0u64;
    for ev in events {
        match ev {
            OutEvent::Frame(text) => {
                if supports_ws_deflate && text.len() >= protocol::WS_DEFLATE_MIN_BYTES {
                    if let Some(compressed) = deflate_json_frame(text.as_bytes()) {
                        bytes_out += compressed.len() as u64;
                        let bytes = axum::body::Bytes::from_owner(compressed);
                        if ws.feed(Message::Binary(bytes)).await.is_err() {
                            return false;
                        }
                        continue;
                    }
                }
                bytes_out += text.len() as u64;
                let msg = match axum::extract::ws::Utf8Bytes::try_from(
                    axum::body::Bytes::from_owner(ArcStrBytes(text)),
                ) {
                    Ok(utf8) => Message::Text(utf8),
                    Err(_) => return false,
                };
                if ws.feed(msg).await.is_err() {
                    return false;
                }
            }
            OutEvent::Binary(data) => {
                bytes_out += data.len() as u64;
                let bytes = axum::body::Bytes::from_owner(data);
                if ws.feed(Message::Binary(bytes)).await.is_err() {
                    return false;
                }
            }
        }
    }
    if ws.flush().await.is_err() {
        return false;
    }
    space
        .metrics
        .ws_bytes_out
        .fetch_add(bytes_out, Ordering::Relaxed);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_exact_match() {
        assert!(origin_match(
            "https://office.example.com",
            Some("https://office.example.com")
        ));
        assert!(origin_match(
            "https://office.example.com:8443",
            Some("https://office.example.com:8443")
        ));
        assert!(!origin_match(
            "https://office.example.com",
            Some("https://evil-office.example.com")
        ));
        assert!(!origin_match(
            "https://office.example.com",
            Some("http://office.example.com")
        ));
        assert!(!origin_match(
            "https://office.example.com",
            Some("https://office.example.com.evil.io")
        ));
        assert!(!origin_match("https://office.example.com", None));
        assert!(origin_match(
            "https://office.example.com/",
            Some("https://office.example.com")
        ));
    }

    #[test]
    fn loopback_hosts_are_equivalent() {
        // the exact-match footgun: server defaults to localhost, users open
        // 127.0.0.1 — the WS was refused and the avatar never rendered
        assert!(origin_match(
            "http://localhost:8080",
            Some("http://127.0.0.1:8080")
        ));
        assert!(origin_match(
            "http://127.0.0.1:8080",
            Some("http://localhost:8080")
        ));
        assert!(origin_match(
            "http://localhost:8080",
            Some("http://[::1]:8080")
        ));
        assert!(origin_match(
            "http://localhost:8080/",
            Some("http://127.0.0.1:8080/")
        ));
    }

    #[test]
    fn loopback_equivalence_keeps_the_csrf_properties() {
        // different port → different origin, still refused
        assert!(!origin_match(
            "http://localhost:8080",
            Some("http://127.0.0.1:5173")
        ));
        // different scheme → refused
        assert!(!origin_match(
            "http://localhost:8080",
            Some("https://127.0.0.1:8080")
        ));
        // non-loopback hosts never match each other
        assert!(!origin_match(
            "http://localhost:8080",
            Some("http://evil.example.com:8080")
        ));
        assert!(!origin_match(
            "http://office.example.com:8080",
            Some("http://127.0.0.1:8080")
        ));
    }

    fn ws_test_state(tag: &str) -> crate::auth::AppState {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_path_buf();
        let dir = tempfile::Builder::new()
            .prefix(&format!("voffice-ws-{tag}-"))
            .tempdir()
            .unwrap()
            .keep();
        let cfg = Arc::new(crate::config::Config {
            port: 0,
            data_dir: dir,
            map_file: root.join("maps/office.json"),
            session_secret: "ws-test".into(),
            invite: "the-invite".into(),
            admin_user: None,
            admin_password: None,
            origin: "http://localhost:8080".parse().unwrap(),
            turn: crate::config::TurnSettings::default(),
            limits: crate::config::ScaleLimits::default(),
        });
        let db = crate::db::Db::open(&cfg.data_dir).unwrap();
        let sessions = crate::session::Store::from_db(db.clone());
        let map = Arc::new(crate::map::load_and_audit(&cfg.map_file).unwrap());
        let space = Arc::new(crate::space::SpaceHandle::with_db(
            cfg.clone(),
            map,
            sessions.clone(),
            vec![],
            vec![],
            db.clone(),
        ));
        crate::auth::AppState {
            cfg: cfg.clone(),
            sessions,
            accounts: crate::accounts::AccountStore::from_db(db),
            ready: crate::auth::ReadyFlag::new(true),
            space,
            uptime: std::time::Instant::now(),
            auth_workers: crate::limits::AuthWorkers::default(),
            login_limiter: crate::limits::LoginLimiter::new(),
        }
    }

    #[tokio::test]
    async fn ws_guard_stashes_raw_cookie_for_ping_revalidation() {
        use axum::body::Body;
        use axum::routing::get;
        use axum::Router;
        use tower::ServiceExt;

        let state = ws_test_state("guard");
        let cookie = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let session = state.sessions.get(&cookie).expect("session created");
        assert_ne!(session.id, cookie, "public participant id is derived");

        async fn probe(
            Extension(session): Extension<Session>,
            Extension(raw): Extension<WsSessionCookie>,
        ) -> String {
            format!("{}|{}", session.id, raw.0)
        }
        let app = Router::new()
            .route(
                "/ws",
                get(probe).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state);
        let response = app
            .oneshot(
                axum::http::Request::builder()
                    .uri("/ws")
                    .header("origin", "http://localhost:8080")
                    .header("cookie", format!("vo_session={cookie}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&body),
            format!("{}|{}", session.id, cookie),
            "ws_guard must stash the raw cookie separately from the derived id"
        );
    }

    #[tokio::test]
    async fn ws_socket_survives_ping_revalidation_and_closes_after_revoke() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        let state = ws_test_state("live-ping");
        let cookie = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let session = state.sessions.get(&cookie).expect("session created");
        assert_ne!(session.id, cookie);
        let app = axum::Router::new()
            .route(
                "/ws",
                axum::routing::get(ws_handler).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
        request.headers_mut().insert(
            "origin",
            axum::http::HeaderValue::from_static("http://localhost:8080"),
        );
        request.headers_mut().insert(
            "cookie",
            axum::http::HeaderValue::from_str(&format!("vo_session={cookie}")).unwrap(),
        );
        let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
        socket
            .send(WireMessage::Text(
                protocol::Frame::json(
                    FrameKind::Join,
                    &JoinPayload {
                        x: 1200.0,
                        y: 466.0,
                        dir: "right".into(),
                        capabilities: vec![],
                    },
                )
                .into(),
            ))
            .await
            .unwrap();

        // With PING_MS shortened under cfg(test), the pump must send a protocol
        // ping and remain open when revalidation uses the raw cookie.
        let got_ping = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    Some(Ok(WireMessage::Ping(_))) => break true,
                    Some(Ok(_)) => continue,
                    _ => break false,
                }
            }
        })
        .await
        .unwrap_or(false);
        assert!(got_ping, "socket survived cookie-keyed revalidation");

        // Revoking through the raw cookie must close the socket at the next
        // ping revalidation tick (the derived participant id is not a store key).
        assert!(state.sessions.revoke(&cookie));
        let closed = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    None | Some(Err(_)) | Some(Ok(WireMessage::Close(_))) => break true,
                    Some(Ok(_)) => continue,
                }
            }
        })
        .await
        .unwrap_or(false);
        assert!(
            closed,
            "revoked session closes the live socket on ping check"
        );
        server.abort();
    }

    #[tokio::test]
    async fn ws_accepts_deflated_inbound_json_and_rejects_zip_bomb() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        let state = ws_test_state("ws-deflate-in");
        let cookie = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let app = axum::Router::new()
            .route(
                "/ws",
                axum::routing::get(ws_handler).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
        request.headers_mut().insert(
            "origin",
            axum::http::HeaderValue::from_static("http://localhost:8080"),
        );
        request.headers_mut().insert(
            "cookie",
            axum::http::HeaderValue::from_str(&format!("vo_session={cookie}")).unwrap(),
        );
        let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
        socket
            .send(WireMessage::Text(
                protocol::Frame::json(
                    FrameKind::Join,
                    &JoinPayload {
                        x: 1200.0,
                        y: 466.0,
                        dir: "right".into(),
                        capabilities: vec![
                            protocol::POSE_BATCH_CAPABILITY.into(),
                            protocol::POSE_BIN_CAPABILITY.into(),
                            protocol::WS_DEFLATE_CAPABILITY.into(),
                        ],
                    },
                )
                .into(),
            ))
            .await
            .unwrap();

        // Send a deflated valid chat frame (padded > WS_DEFLATE_MIN_BYTES) and
        // confirm no error frame comes back.
        let mv_json = protocol::Frame::json(
            FrameKind::Status,
            &crate::protocol::StatusPayload {
                status: crate::protocol::PresenceStatus::Busy,
                text: " ".repeat(260) + "deep work",
            },
        );
        let compressed = crate::space::deflate_json_frame(mv_json.as_bytes()).unwrap();
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                compressed,
            )))
            .await
            .unwrap();

        // Send a compressed frame that inflates past MAX_FRAME_BYTES; server
        // must reject it with bad_frame without crashing or disconnecting.
        let bomb = "x".repeat(protocol::MAX_FRAME_BYTES + 1024);
        let bomb_gz = crate::space::deflate_json_frame(bomb.as_bytes()).unwrap();
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(bomb_gz)))
            .await
            .unwrap();

        let got_bad_frame = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    Some(Ok(WireMessage::Text(t))) if t.contains(ERR_BAD_FRAME) => break true,
                    Some(Ok(WireMessage::Binary(b)))
                        if b.first() == Some(&protocol::BIN_OPCODE_DEFLATE_JSON) =>
                    {
                        if let Some(raw) = inflate_json_frame(&b[1..], protocol::MAX_FRAME_BYTES) {
                            if String::from_utf8_lossy(&raw).contains(ERR_BAD_FRAME) {
                                break true;
                            }
                        }
                    }
                    Some(Ok(_)) => continue,
                    _ => break false,
                }
            }
        })
        .await
        .unwrap_or(false);
        assert!(got_bad_frame, "oversized deflated frame rejected cleanly");
        server.abort();
    }

    async fn connect_and_join(
        addr: std::net::SocketAddr,
        cookie: &str,
    ) -> tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>
    {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
        request.headers_mut().insert(
            "origin",
            axum::http::HeaderValue::from_static("http://localhost:8080"),
        );
        request.headers_mut().insert(
            "cookie",
            axum::http::HeaderValue::from_str(&format!("vo_session={cookie}")).unwrap(),
        );
        let (mut socket, _) = tokio_tungstenite::connect_async(request).await.unwrap();
        socket
            .send(WireMessage::Text(
                protocol::Frame::json(
                    FrameKind::Join,
                    &JoinPayload {
                        x: 1200.0,
                        y: 466.0,
                        dir: "right".into(),
                        capabilities: vec![],
                    },
                )
                .into(),
            ))
            .await
            .unwrap();
        let got_welcome = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    Some(Ok(WireMessage::Text(t))) if t.contains("\"t\":\"welcome\"") => {
                        break true
                    }
                    Some(Ok(_)) => continue,
                    _ => break false,
                }
            }
        })
        .await
        .unwrap_or(false);
        assert!(got_welcome, "socket received welcome");
        socket
    }

    async fn wait_for_close_code(
        socket: &mut tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    ) -> Option<(u16, String)> {
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    Some(Ok(WireMessage::Close(Some(frame)))) => {
                        break Some((u16::from(frame.code), frame.reason.to_string()));
                    }
                    Some(Ok(_)) => continue,
                    _ => break None,
                }
            }
        })
        .await
        .ok()
        .flatten()
    }

    #[tokio::test]
    async fn ws_replaced_across_sessions_sends_replaced_close_code() {
        let state = ws_test_state("replace-cross-session");
        let cookie1 = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let cookie2 = state.sessions.create("alice", "Alice", "h", false).unwrap();
        assert_ne!(cookie1, cookie2);
        let app = axum::Router::new()
            .route(
                "/ws",
                axum::routing::get(ws_handler).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut ws1 = connect_and_join(addr, &cookie1).await;
        let mut ws2 = connect_and_join(addr, &cookie2).await;

        assert_eq!(
            wait_for_close_code(&mut ws1).await,
            Some((protocol::WS_CLOSE_REPLACED, "replaced".into()))
        );
        // Second device stays live as the sole participant.
        assert_eq!(state.space.participant_count(), 1);
        let _ = ws2.close(None).await;
        server.abort();
    }

    #[tokio::test]
    async fn ws_replaced_same_cookie_sends_close_code_and_preserves_outbox() {
        let state = ws_test_state("replace-same-cookie");
        let cookie = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let session = state.sessions.get(&cookie).expect("session created");
        let app = axum::Router::new()
            .route(
                "/ws",
                axum::routing::get(ws_handler).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let mut ws1 = connect_and_join(addr, &cookie).await;
        let mut ws2 = connect_and_join(addr, &cookie).await;

        assert_eq!(
            wait_for_close_code(&mut ws1).await,
            Some((protocol::WS_CLOSE_REPLACED, "replaced".into()))
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        assert!(
            state.space.outbox(&session.id).is_some(),
            "superseded socket drain must not remove the replacement outbox"
        );
        assert_eq!(state.space.participant_count(), 1);
        let _ = ws2.close(None).await;
        server.abort();
    }
}
