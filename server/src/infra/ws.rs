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
use crate::space::{JoinCapabilities, JoinClaimError, OutEvent, PING_MS};
use crate::wire_codec::{deflate_json_frame, inflate_json_bounded, InflateError, InflateOutcome};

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
/// Per-connection window for successful/failed inflate work so small
/// compressed frames cannot expand to the per-frame cap at frame-burst rate.
/// Tests use a wider window so real-time scheduling variance cannot invalidate
/// budget-exhaustion assertions; pure unit tests still cover expiry.
#[cfg(not(test))]
const INFLATE_BYTE_WINDOW: Duration = Duration::from_secs(1);
#[cfg(test)]
const INFLATE_BYTE_WINDOW: Duration = Duration::from_secs(30);
const INFLATE_BYTE_BURST: usize = 512 * 1024;
/// Bounded deadline for any single socket write/flush/close operation so a
/// stalled peer cannot pin the pump and its connection lease indefinitely.
const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// Cap actor-lock liveness touches from repetitive control frames.
const CONTROL_TOUCH_INTERVAL: Duration = Duration::from_secs(1);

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
/// Reject new upgrades while the server is draining for graceful restart.
pub async fn ws_guard(
    State(state): State<AppState>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    if *state.drain.borrow() {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(axum::http::header::RETRY_AFTER, "2")],
            MSG_HTTP_SERVER_BUSY,
        )
            .into_response();
    }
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
    // oversized frame is rejected before it can allocate/parse.
    ws.max_message_size(protocol::MAX_FRAME_BYTES)
        .max_frame_size(protocol::MAX_FRAME_BYTES)
        .on_upgrade(move |socket| async move {
            // The global slot guard lives inside this future; the per-session
            // lease moves into `handle_socket` so its cap stays active for the
            // full connection lifecycle.
            let _slot = slot;
            handle_socket(state, session, session_cookie.0, session_lease, socket).await;
        })
        .into_response()
}

fn err_frame(code: &str, message: &str) -> String {
    protocol::Frame::json(FrameKind::Error, &crate::messages::err(code, message))
}

/// Bounded single-message send; returns `Err(())` on transport error or
/// timeout so stalled peers cannot block the pump.
async fn send_with_timeout(ws: &mut WebSocket, msg: Message) -> Result<(), ()> {
    match tokio::time::timeout(WS_WRITE_TIMEOUT, ws.send(msg)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

/// Complete the WS close handshake within the write deadline. Returns `false`
/// when the peer never acknowledged or the close frame failed.
async fn close_socket(ws: &mut WebSocket, close_info: Option<(u16, &'static str)>) -> bool {
    match tokio::time::timeout(WS_WRITE_TIMEOUT, async {
        if let Some((code, reason)) = close_info {
            ws.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                code,
                reason: reason.into(),
            })))
            .await?;
        }
        ws.close().await?;
        Ok::<(), axum::Error>(())
    })
    .await
    {
        Ok(Ok(())) => true,
        Ok(Err(_)) | Err(_) => false,
    }
}

async fn handle_socket(
    state: AppState,
    session: Session,
    session_cookie: String,
    session_lease: crate::space::WsSocketLease,
    socket: WebSocket,
) {
    let mut ws = socket;
    let space = state.space.clone();
    // Space participants are keyed by the public derived id; the raw cookie
    // is retained solely for periodic `Store::get` revalidation below.
    let sid = session.id.clone();

    // The first frame must be `join`, bounded by a pre-join timeout so idle
    // sockets cannot exhaust connection caps.
    let first = match tokio::time::timeout(JOIN_TIMEOUT, ws.next()).await {
        Ok(frame) => frame,
        Err(_) => {
            Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
            tracing::warn!("ws join timed out before the first frame");
            if !close_socket(&mut ws, None).await {
                record_ws_write_error(&space, &sid, "close-join-timeout");
            }
            return;
        }
    };
    let mut supports_ws_deflate = false;
    let attachment = match first {
        Some(Ok(Message::Text(text))) if text.len() <= protocol::MAX_FRAME_BYTES => {
            match protocol::Frame::parse(text.as_bytes()) {
                Ok(frame) if frame.kind == FrameKind::Join => {
                    match frame.payload::<JoinPayload>() {
                        Ok(j) => {
                            let pose_batch = j
                                .capabilities
                                .iter()
                                .any(|cap| cap == protocol::POSE_BATCH_CAPABILITY);
                            let caps = JoinCapabilities {
                                pose_batch,
                                pose_bin: pose_batch
                                    && j.capabilities
                                        .iter()
                                        .any(|cap| cap == protocol::POSE_BIN_CAPABILITY),
                                roster_snapshot: j
                                    .capabilities
                                    .iter()
                                    .any(|cap| cap == protocol::ROSTER_SNAPSHOT_CAPABILITY),
                            };
                            supports_ws_deflate = j
                                .capabilities
                                .iter()
                                .any(|cap| cap == protocol::WS_DEFLATE_CAPABILITY);
                            // RAII candidate claim: previous owner is signalled
                            // only on success, and any error path clears the
                            // candidate automatically on drop.
                            let claim = session_lease.claim_join();
                            match claim.join_with_caps(&session, j.x, j.y, caps) {
                                Ok((attachment, _)) => Some(attachment),
                                Err(JoinClaimError::Superseded) => {
                                    if !close_socket(
                                        &mut ws,
                                        Some((protocol::WS_CLOSE_REPLACED, "replaced")),
                                    )
                                    .await
                                    {
                                        record_ws_write_error(&space, &sid, "close-replaced");
                                    }
                                    return;
                                }
                                Err(JoinClaimError::Refused(code)) => {
                                    tracing::warn!(
                                        name = %crate::session::mask_name(&state.cfg.session_secret, &session.name),
                                        %code,
                                        MSG_JOIN_REFUSED
                                    );
                                    if send_with_timeout(
                                        &mut ws,
                                        Message::Text(err_frame(&code, MSG_JOIN_REFUSED).into()),
                                    )
                                    .await
                                    .is_err()
                                    {
                                        record_ws_write_error(&space, &sid, "join-refused");
                                    }
                                    None
                                }
                            }
                        }
                        Err(_) => {
                            if !send_error_frame(
                                &mut ws,
                                &space,
                                ERR_BAD_FRAME,
                                MSG_BAD_FRAME_JOIN,
                                false,
                            )
                            .await
                            {
                                record_ws_write_error(&space, &sid, "error-frame");
                            }
                            None
                        }
                    }
                }
                Err(protocol::FrameError::UnknownVersion(_)) => {
                    if !send_error_frame(
                        &mut ws,
                        &space,
                        ERR_UNKNOWN_VERSION,
                        MSG_UNKNOWN_VERSION,
                        false,
                    )
                    .await
                    {
                        record_ws_write_error(&space, &sid, "error-frame");
                    }
                    None
                }
                _ => {
                    if !send_error_frame(
                        &mut ws,
                        &space,
                        ERR_JOIN_REQUIRED,
                        MSG_JOIN_REQUIRED,
                        false,
                    )
                    .await
                    {
                        record_ws_write_error(&space, &sid, "error-frame");
                    }
                    None
                }
            }
        }
        Some(Ok(Message::Text(_))) => {
            if !send_error_frame(
                &mut ws,
                &space,
                ERR_BAD_FRAME,
                MSG_BAD_FRAME_FRAME_TOO_LARGE,
                false,
            )
            .await
            {
                record_ws_write_error(&space, &sid, "error-frame");
            }
            None
        }
        _ => None,
    };
    let Some(mut attachment) = attachment else {
        if !close_socket(&mut ws, None).await {
            record_ws_write_error(&space, &sid, "close");
        }
        return;
    };
    Metrics::bump(&space.metrics, &MetricsKey::WsOpens);
    tracing::debug!(
        sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
        deflate = supports_ws_deflate,
        "joined the space"
    );

    // Split read and write halves onto independent tasks so slow TCP flushes
    // never stall inbound frames, protocol pongs, app heartbeats, or teardown.
    let (mut sink, mut stream) = ws.split();
    let outbox = attachment.outbox().clone();
    let (ctrl_tx, mut ctrl_rx) = tokio::sync::mpsc::channel::<WriterControl>(64);
    let (writer_done_tx, mut writer_done_rx) =
        tokio::sync::watch::channel::<Option<&'static str>>(None);
    let (writer_stop_tx, mut writer_stop_rx) =
        tokio::sync::watch::channel::<Option<(Option<(u16, &'static str)>, bool)>>(None);
    let writer_space = space.clone();
    let writer_sid = sid.clone();
    let writer_outbox = outbox.clone();
    let writer_task = tokio::spawn(async move {
        let mut exit: &'static str = "writer-stopped";
        let mut close_info: Option<(u16, &'static str)> = None;
        loop {
            while let Ok(cmd) = ctrl_rx.try_recv() {
                match cmd {
                    WriterControl::Message(msg) => {
                        if send_sink_with_timeout(&mut sink, msg).await.is_err() {
                            record_ws_write_error(&writer_space, &writer_sid, "ctrl");
                            exit = "write-error";
                            let _ = writer_done_tx.send(Some(exit));
                            return (exit, false);
                        }
                    }
                    WriterControl::Close(info) => {
                        close_info = info;
                        let ok = close_sink(&mut sink, close_info).await;
                        if !ok {
                            record_ws_write_error(&writer_space, &writer_sid, "close");
                        }
                        exit = if close_info.is_some() {
                            "closed-by-control"
                        } else {
                            "peer-close"
                        };
                        let _ = writer_done_tx.send(Some(exit));
                        return (exit, ok);
                    }
                }
            }
            match tokio::time::timeout(
                WS_WRITE_TIMEOUT,
                flush_sink(
                    &mut sink,
                    &writer_space,
                    &writer_outbox,
                    &writer_sid,
                    supports_ws_deflate,
                ),
            )
            .await
            {
                Ok(Ok(())) => {}
                Ok(Err(FlushError::Closed)) => {
                    close_info = writer_outbox.close_info();
                    exit = if close_info.is_some() {
                        "replaced"
                    } else {
                        "outbox-closed"
                    };
                    break;
                }
                Ok(Err(FlushError::Write(stage))) => {
                    record_ws_write_error(&writer_space, &writer_sid, stage);
                    exit = "write-error";
                    let _ = writer_done_tx.send(Some(exit));
                    return (exit, false);
                }
                Err(_) => {
                    record_ws_write_error(&writer_space, &writer_sid, "flush-timeout");
                    exit = "flush-timeout";
                    let _ = writer_done_tx.send(Some(exit));
                    return (exit, false);
                }
            }
            tokio::select! {
                biased;
                changed = writer_stop_rx.changed() => {
                    if changed.is_ok() {
                        let stop_payload = *writer_stop_rx.borrow();
                        if let Some((info, emit_draining)) = stop_payload {
                            if emit_draining {
                                let draining = protocol::Frame::json(
                                    FrameKind::Draining,
                                    &protocol::DrainingPayload {
                                        reconnect_min_ms: 500,
                                        reconnect_max_ms: 5_000,
                                        reason: "restart".into(),
                                    },
                                );
                                let _ = send_sink_with_timeout(&mut sink, Message::Text(draining.into())).await;
                            }
                            close_info = info;
                        }
                    }
                    break;
                }
                maybe_cmd = ctrl_rx.recv() => {
                    let Some(cmd) = maybe_cmd else { break; };
                    match cmd {
                        WriterControl::Message(msg) => {
                            if send_sink_with_timeout(&mut sink, msg).await.is_err() {
                                record_ws_write_error(&writer_space, &writer_sid, "ctrl");
                                exit = "write-error";
                                let _ = writer_done_tx.send(Some(exit));
                                return (exit, false);
                            }
                        }
                        WriterControl::Close(info) => {
                            close_info = info;
                            break;
                        }
                    }
                }
                _ = writer_outbox.notified() => {}
            }
        }
        let ok = close_sink(&mut sink, close_info).await;
        if !ok {
            record_ws_write_error(&writer_space, &writer_sid, "close");
        }
        let _ = writer_done_tx.send(Some(exit));
        (exit, ok)
    });

    // Reader task: O(1) token buckets, direct `hb` pong, instant EventBus revocation,
    // non-blocking fallback session revalidation, and graceful drain notice.
    let mut frame_bucket = TokenBucket::new(FRAME_BURST as f64, FRAME_WINDOW);
    let mut inflate_bucket = InflateBudget::new(INFLATE_BYTE_BURST, INFLATE_BYTE_WINDOW);
    let mut ping = tokio::time::interval(Duration::from_millis(PING_MS));
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_control_touch = Instant::now();
    let mut drain_rx = state.drain.subscribe();
    let mut bus_rx = state.bus.subscribe();
    let username = session.username.clone();
    let mut close_info: Option<(u16, &'static str)> = None;
    let mut emit_draining = false;
    let exit_reason: &'static str;
    let mut peer_close_code = 0_u16;
    loop {
        if attachment.is_replaced() {
            close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
            exit_reason = "replaced";
            break;
        }
        if *drain_rx.borrow() {
            Metrics::bump(&space.metrics, &MetricsKey::WsDraining);
            emit_draining = true;
            close_info = Some((protocol::WS_CLOSE_RESTART, "restart"));
            exit_reason = "server-restart";
            break;
        }
        tokio::select! {
            changed = attachment.replaced_changed() => {
                if changed.is_ok() && attachment.is_replaced() {
                    close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
                    exit_reason = "replaced";
                } else {
                    exit_reason = "stop-channel-closed";
                }
                break;
            }
            _ = drain_rx.changed() => {
                if *drain_rx.borrow() {
                    Metrics::bump(&space.metrics, &MetricsKey::WsDraining);
                    emit_draining = true;
                    close_info = Some((protocol::WS_CLOSE_RESTART, "restart"));
                    exit_reason = "server-restart";
                    break;
                }
            }
            bus_ev = bus_rx.recv() => {
                match bus_ev {
                    Ok(crate::app::ports::SpaceEvent::UserSessionsRevoked { username: target })
                        if target == username =>
                    {
                        exit_reason = "session-revoked-event";
                        break;
                    }
                    Ok(crate::app::ports::SpaceEvent::BanChanged {
                        username: target,
                        banned: true,
                        ..
                    }) if target == username => {
                        exit_reason = "banned-event";
                        break;
                    }
                    _ => {}
                }
            }
            done = writer_done_rx.changed() => {
                if done.is_ok() {
                    exit_reason = writer_done_rx.borrow().unwrap_or("writer-exited");
                } else {
                    exit_reason = "writer-exited";
                }
                break;
            }
            msg = stream.next() => {
                let Some(msg) = msg else {
                    exit_reason = "peer-closed";
                    break;
                };
                match msg {
                    Ok(Message::Text(text)) => {
                        if !frame_bucket.try_take(1.0) {
                            Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                            continue;
                        }
                        if handle_hb_fast(&ctrl_tx, &space, &attachment, text.as_bytes(), &mut last_control_touch) {
                            continue;
                        }
                        if !handle_inbound_json_split(
                            &ctrl_tx,
                            &space,
                            &attachment,
                            text.as_bytes(),
                            &mut last_control_touch,
                        ) {
                            exit_reason = "writer-full-or-closed";
                            break;
                        }
                    }
                    Ok(Message::Binary(data)) => {
                        if !frame_bucket.try_take(1.0) {
                            Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                            continue;
                        }
                        if data.first().copied() == Some(protocol::BIN_OPCODE_DEFLATE_JSON) {
                            let remaining = inflate_bucket.available();
                            if remaining == 0 {
                                Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                                continue;
                            }
                            let limit = remaining.min(protocol::MAX_FRAME_BYTES);
                            let outcome: InflateOutcome = inflate_json_bounded(&data[1..], limit);
                            let bucket_exhausted =
                                outcome.error == Some(InflateError::LimitExceeded)
                                    && remaining <= protocol::MAX_FRAME_BYTES;
                            inflate_bucket.consume(outcome.produced, bucket_exhausted);
                            match outcome.data {
                                Some(raw) => {
                                    Metrics::bump(&space.metrics, &MetricsKey::WsInflateFramesIn);
                                    if handle_hb_fast(&ctrl_tx, &space, &attachment, &raw, &mut last_control_touch) {
                                        continue;
                                    }
                                    if !handle_inbound_json_split(
                                        &ctrl_tx,
                                        &space,
                                        &attachment,
                                        &raw,
                                        &mut last_control_touch,
                                    ) {
                                        exit_reason = "writer-full-or-closed";
                                        break;
                                    }
                                }
                                None => {
                                    touch_throttled(&attachment, &mut last_control_touch);
                                    let malformed = outcome.error != Some(InflateError::LimitExceeded);
                                    if malformed {
                                        record_inbound_error(&space, true);
                                        if ctrl_tx.try_send(WriterControl::Message(Message::Text(
                                            err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_GARBAGE_FRAME).into(),
                                        ))).is_err() {
                                            exit_reason = "writer-full-or-closed";
                                            break;
                                        }
                                    } else {
                                        Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                                        if ctrl_tx.try_send(WriterControl::Message(Message::Text(
                                            err_frame(ERR_RATE_LIMITED, MSG_RATE_LIMITED_TRANSPORT).into(),
                                        ))).is_err() {
                                            exit_reason = "writer-full-or-closed";
                                            break;
                                        }
                                    }
                                }
                            }
                        } else {
                            touch_throttled(&attachment, &mut last_control_touch);
                        }
                    }
                    Ok(Message::Ping(p)) => {
                        if !frame_bucket.try_take(1.0) {
                            Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                            continue;
                        }
                        touch_throttled(&attachment, &mut last_control_touch);
                        let _ = ctrl_tx.try_send(WriterControl::Message(Message::Pong(p)));
                    }
                    Ok(Message::Pong(_)) => {
                        if !frame_bucket.try_take(1.0) {
                            Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                            continue;
                        }
                        touch_throttled(&attachment, &mut last_control_touch);
                    }
                    Ok(Message::Close(frame)) => {
                        peer_close_code = frame.map(|f| f.code).unwrap_or(0);
                        exit_reason = "peer-close";
                        break;
                    }
                    Err(_) => {
                        Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
                        exit_reason = "transport-error";
                        break;
                    }
                }
            }
            _ = ping.tick() => {
                // Revalidate off the async worker thread (fallback if an EventBus notice dropped).
                let sessions = state.sessions.clone();
                let cookie = session_cookie.clone();
                let valid = tokio::task::spawn_blocking(move || sessions.get(&cookie).is_some())
                    .await
                    .unwrap_or(false);
                if !valid {
                    exit_reason = "session-expired-or-revoked";
                    break;
                }
                if ctrl_tx.try_send(WriterControl::Message(Message::Ping(Vec::new().into()))).is_err() {
                    exit_reason = "ping-write-error";
                    break;
                }
            }
        }
    }
    attachment.detach();
    let _ = writer_stop_tx.send(Some((close_info, emit_draining)));
    let close_ok = writer_task.await.map(|(_, ok)| ok).unwrap_or(false);
    Metrics::bump(&space.metrics, &MetricsKey::WsCloses);
    tracing::info!(
        sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
        reason = exit_reason,
        peer_close_code,
        close_ok,
        "ws closed"
    );
}

enum WriterControl {
    Message(Message),
    #[allow(dead_code)]
    Close(Option<(u16, &'static str)>),
}

/// O(1) allocation-free token bucket replacing per-frame `VecDeque<Instant>` scans.
struct TokenBucket {
    capacity: f64,
    tokens: f64,
    refill_per_sec: f64,
    last: Instant,
}

impl TokenBucket {
    fn new(capacity: f64, window: Duration) -> Self {
        let secs = window.as_secs_f64().max(0.001);
        Self {
            capacity,
            tokens: capacity,
            refill_per_sec: capacity / secs,
            last: Instant::now(),
        }
    }

    fn refill(&mut self) {
        let now = Instant::now();
        let dt = now.duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.tokens + dt * self.refill_per_sec).min(self.capacity);
    }

    fn try_take(&mut self, cost: f64) -> bool {
        self.refill();
        if self.tokens >= cost {
            self.tokens -= cost;
            true
        } else {
            false
        }
    }
}

/// O(1) allocation-free byte budget for inbound deflate work. Uses smooth token
/// refill during normal traffic and holds the budget at zero for one full
/// window once exhausted so tiny frames cannot slip through milliseconds later.
struct InflateBudget {
    bucket: TokenBucket,
    window: Duration,
    exhausted_until: Option<Instant>,
}

impl InflateBudget {
    fn new(capacity: usize, window: Duration) -> Self {
        Self {
            bucket: TokenBucket::new(capacity as f64, window),
            window,
            exhausted_until: None,
        }
    }

    fn available(&mut self) -> usize {
        if let Some(until) = self.exhausted_until {
            if Instant::now() < until {
                return 0;
            }
            self.exhausted_until = None;
        }
        self.bucket.refill();
        self.bucket.tokens.max(0.0).floor() as usize
    }

    fn consume(&mut self, amount: usize, exhausted: bool) {
        self.bucket.refill();
        self.bucket.tokens = if exhausted {
            0.0
        } else {
            (self.bucket.tokens - amount as f64).max(0.0)
        };
        if self.bucket.tokens < 1.0 {
            self.bucket.tokens = 0.0;
            self.exhausted_until = Some(Instant::now() + self.window);
        }
    }
}

/// Fast-path handler for application-level `hb` keepalive frames (bypasses actor lock).
fn handle_hb_fast(
    ctrl_tx: &tokio::sync::mpsc::Sender<WriterControl>,
    space: &crate::space::SpaceHandle,
    attachment: &crate::space::WsAttachment,
    raw: &[u8],
    last_control_touch: &mut Instant,
) -> bool {
    if raw.len() > 128 || !raw.windows(4).any(|w| w == b"\"hb\"") {
        return false;
    }
    let Ok(frame) = protocol::Frame::parse(raw) else {
        return false;
    };
    if frame.kind != FrameKind::Hb {
        return false;
    }
    touch_throttled(attachment, last_control_touch);
    if let Ok(hb) = frame.into_payload::<protocol::HbPayload>() {
        if !hb.pong {
            let reply = protocol::Frame::json(
                FrameKind::Hb,
                &protocol::HbPayload {
                    ts: hb.ts,
                    pong: true,
                },
            );
            Metrics::bump(&space.metrics, &MetricsKey::WsHbPongs);
            let _ = ctrl_tx.try_send(WriterControl::Message(Message::Text(reply.into())));
        }
    }
    true
}

fn handle_inbound_json_split(
    ctrl_tx: &tokio::sync::mpsc::Sender<WriterControl>,
    space: &crate::space::SpaceHandle,
    attachment: &crate::space::WsAttachment,
    raw: &[u8],
    last_control_touch: &mut Instant,
) -> bool {
    match protocol::Frame::parse_inbound_fast(raw) {
        Ok(inbound) => {
            attachment.handle_inbound(inbound);
            true
        }
        Err(protocol::FrameError::TooLarge) => {
            touch_throttled(attachment, last_control_touch);
            record_inbound_error(space, false);
            ctrl_tx
                .try_send(WriterControl::Message(Message::Text(
                    err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_FRAME_TOO_LARGE).into(),
                )))
                .is_ok()
        }
        Err(protocol::FrameError::UnknownVersion(_)) => {
            touch_throttled(attachment, last_control_touch);
            record_inbound_error(space, false);
            ctrl_tx
                .try_send(WriterControl::Message(Message::Text(
                    err_frame(ERR_UNKNOWN_VERSION, MSG_UNKNOWN_VERSION).into(),
                )))
                .is_ok()
        }
        Err(protocol::FrameError::BadFrame) => {
            touch_throttled(attachment, last_control_touch);
            record_inbound_error(space, false);
            ctrl_tx
                .try_send(WriterControl::Message(Message::Text(
                    err_frame(ERR_BAD_FRAME, MSG_BAD_FRAME_GARBAGE_FRAME).into(),
                )))
                .is_ok()
        }
    }
}

async fn send_sink_with_timeout(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    msg: Message,
) -> Result<(), ()> {
    match tokio::time::timeout(WS_WRITE_TIMEOUT, sink.send(msg)).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

async fn close_sink(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    close_info: Option<(u16, &'static str)>,
) -> bool {
    match tokio::time::timeout(WS_WRITE_TIMEOUT, async {
        if let Some((code, reason)) = close_info {
            sink.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                code,
                reason: reason.into(),
            })))
            .await?;
        }
        sink.close().await?;
        Ok::<(), axum::Error>(())
    })
    .await
    {
        Ok(Ok(())) => true,
        Ok(Err(_)) | Err(_) => false,
    }
}

async fn flush_sink(
    sink: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    space: &crate::space::SpaceHandle,
    outbox: &crate::space::SessionOutbox,
    session_id: &str,
    supports_ws_deflate: bool,
) -> Result<(), FlushError> {
    let Some(events) = space.drain_outbox(outbox, session_id) else {
        return Err(FlushError::Closed);
    };
    if events.is_empty() {
        return Ok(());
    }
    let mut bytes_out = 0u64;
    for ev in events {
        match ev {
            OutEvent::Frame(text) => {
                if supports_ws_deflate && text.len() >= protocol::WS_DEFLATE_MIN_BYTES {
                    if let Some(compressed) = text.deflated_with(deflate_json_frame) {
                        Metrics::bump(&space.metrics, &MetricsKey::WsDeflateFramesOut);
                        bytes_out += compressed.len() as u64;
                        let bytes = axum::body::Bytes::from_owner(compressed);
                        if sink.feed(Message::Binary(bytes)).await.is_err() {
                            return Err(FlushError::Write("feed-deflated"));
                        }
                        continue;
                    }
                }
                bytes_out += text.len() as u64;
                let utf8 =
                    axum::extract::ws::Utf8Bytes::try_from(axum::body::Bytes::from_owner(text))
                        .expect("serialized frame JSON is valid UTF-8");
                if sink.feed(Message::Text(utf8)).await.is_err() {
                    return Err(FlushError::Write("feed-text"));
                }
            }
            OutEvent::Binary(data) => {
                bytes_out += data.len() as u64;
                let bytes = axum::body::Bytes::from_owner(data);
                if sink.feed(Message::Binary(bytes)).await.is_err() {
                    return Err(FlushError::Write("feed-binary"));
                }
            }
        }
    }
    if sink.flush().await.is_err() {
        return Err(FlushError::Write("flush"));
    }
    space
        .metrics
        .ws_bytes_out
        .fetch_add(bytes_out, Ordering::Relaxed);
    Ok(())
}

#[cfg_attr(not(test), allow(dead_code))]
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

#[cfg_attr(not(test), allow(dead_code))]
fn inflate_budget_remaining(window: &mut VecDeque<(Instant, usize)>) -> usize {
    let now = Instant::now();
    while window
        .front()
        .is_some_and(|(t, _)| now.duration_since(*t) >= INFLATE_BYTE_WINDOW)
    {
        window.pop_front();
    }
    let used: usize = window.iter().map(|(_, bytes)| *bytes).sum();
    INFLATE_BYTE_BURST.saturating_sub(used)
}

#[cfg_attr(not(test), allow(dead_code))]
fn record_inflated_work(window: &mut VecDeque<(Instant, usize)>, produced: usize) {
    if produced > 0 {
        window.push_back((Instant::now(), produced));
    }
}

fn touch_throttled(attachment: &crate::space::WsAttachment, last_touch: &mut Instant) {
    if last_touch.elapsed() >= CONTROL_TOUCH_INTERVAL {
        attachment.touch();
        *last_touch = Instant::now();
    }
}

/// Handle one JSON frame through the contract crate's zero-DOM fast decoder.
/// Returns `false` when a response write failed or timed out so the pump can
/// tear the socket down promptly.
#[allow(dead_code)]
async fn handle_inbound_json(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    attachment: &crate::space::WsAttachment,
    raw: &[u8],
    last_control_touch: &mut Instant,
) -> bool {
    match protocol::Frame::parse_inbound_fast(raw) {
        Ok(inbound) => {
            attachment.handle_inbound(inbound);
            true
        }
        Err(protocol::FrameError::TooLarge) => {
            touch_throttled(attachment, last_control_touch);
            send_error_frame(
                ws,
                space,
                ERR_BAD_FRAME,
                MSG_BAD_FRAME_FRAME_TOO_LARGE,
                false,
            )
            .await
        }
        Err(protocol::FrameError::UnknownVersion(_)) => {
            touch_throttled(attachment, last_control_touch);
            send_error_frame(ws, space, ERR_UNKNOWN_VERSION, MSG_UNKNOWN_VERSION, false).await
        }
        Err(protocol::FrameError::BadFrame) => {
            touch_throttled(attachment, last_control_touch);
            send_error_frame(ws, space, ERR_BAD_FRAME, MSG_BAD_FRAME_GARBAGE_FRAME, false).await
        }
    }
}

fn record_ws_write_error(space: &crate::space::SpaceHandle, sid: &str, stage: &'static str) {
    Metrics::bump(&space.metrics, &MetricsKey::WsWriteErrors);
    tracing::warn!(
        sid = %crate::session::mask_name(&space.cfg.session_secret, sid),
        %stage,
        "ws write failed"
    );
}

fn record_inbound_error(space: &crate::space::SpaceHandle, inflate_error: bool) {
    Metrics::bump(&space.metrics, &MetricsKey::WsErrors);
    if inflate_error {
        Metrics::bump(&space.metrics, &MetricsKey::WsInflateErrorsIn);
    }
}

/// Count a detected inbound protocol error before attempting the explanatory
/// response write. Returns `false` when the response write failed/timed out.
async fn send_error_frame(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    code: &str,
    message: &str,
    inflate_error: bool,
) -> bool {
    record_inbound_error(space, inflate_error);
    send_with_timeout(ws, Message::Text(err_frame(code, message).into()))
        .await
        .is_ok()
}

enum FlushError {
    Closed,
    Write(&'static str),
}

/// Drain the actor's outbox for this session with batched `feed` + single
/// `flush` and zero-copy `Bytes::from_owner` handoff; compresses eligible
/// UTF-8 frames outside the Space actor lock when the client negotiated
/// `ws-deflate`. Fan-out frames share one lazy compressed payload across all
/// capable recipients.
#[allow(dead_code)]
async fn flush(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    attachment: &crate::space::WsAttachment,
    supports_ws_deflate: bool,
) -> Result<(), FlushError> {
    let Some(events) = attachment.drain_outbox() else {
        return Err(FlushError::Closed);
    };
    if events.is_empty() {
        return Ok(());
    }
    let mut bytes_out = 0u64;
    for ev in events {
        match ev {
            OutEvent::Frame(text) => {
                if supports_ws_deflate && text.len() >= protocol::WS_DEFLATE_MIN_BYTES {
                    if let Some(compressed) = text.deflated_with(deflate_json_frame) {
                        Metrics::bump(&space.metrics, &MetricsKey::WsDeflateFramesOut);
                        bytes_out += compressed.len() as u64;
                        let bytes = axum::body::Bytes::from_owner(compressed);
                        if ws.feed(Message::Binary(bytes)).await.is_err() {
                            return Err(FlushError::Write("feed-deflated"));
                        }
                        continue;
                    }
                }
                bytes_out += text.len() as u64;
                let utf8 =
                    axum::extract::ws::Utf8Bytes::try_from(axum::body::Bytes::from_owner(text))
                        .expect("serialized frame JSON is valid UTF-8");
                if ws.feed(Message::Text(utf8)).await.is_err() {
                    return Err(FlushError::Write("feed-text"));
                }
            }
            OutEvent::Binary(data) => {
                bytes_out += data.len() as u64;
                let bytes = axum::body::Bytes::from_owner(data);
                if ws.feed(Message::Binary(bytes)).await.is_err() {
                    return Err(FlushError::Write("feed-binary"));
                }
            }
        }
    }
    if ws.flush().await.is_err() {
        return Err(FlushError::Write("flush"));
    }
    space
        .metrics
        .ws_bytes_out
        .fetch_add(bytes_out, Ordering::Relaxed);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire_codec::{deflate_json_frame, inflate_json_frame};
    use flate2::write::DeflateEncoder;
    use flate2::Compression;
    use std::io::Write as _;

    fn raw_deflate_envelope(raw: &[u8]) -> Vec<u8> {
        let mut out = vec![protocol::BIN_OPCODE_DEFLATE_JSON];
        let mut encoder = DeflateEncoder::new(out, Compression::fast());
        encoder.write_all(raw).unwrap();
        out = encoder.finish().unwrap();
        out
    }

    async fn wait_for_ws_text_containing(
        socket: &mut tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        needle: &str,
    ) -> bool {
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                match socket.next().await {
                    Some(Ok(WireMessage::Text(text))) if text.contains(needle) => break true,
                    Some(Ok(WireMessage::Binary(bytes)))
                        if bytes.first() == Some(&protocol::BIN_OPCODE_DEFLATE_JSON) =>
                    {
                        if let Some(raw) =
                            inflate_json_frame(&bytes[1..], protocol::MAX_FRAME_BYTES)
                        {
                            if String::from_utf8_lossy(&raw).contains(needle) {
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
        .unwrap_or(false)
    }

    #[test]
    fn inbound_frame_budget_blocks_burst_and_counts_rate_limit() {
        let metrics = Arc::new(Metrics::default());
        let mut window = VecDeque::new();
        for _ in 0..FRAME_BURST {
            assert!(allow_inbound_frame(&mut window, &metrics));
        }
        assert!(!allow_inbound_frame(&mut window, &metrics));
        assert_eq!(metrics.rate_limited.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn inflate_byte_budget_tracks_output_and_expires_old_work() {
        let mut window = VecDeque::new();
        assert_eq!(inflate_budget_remaining(&mut window), INFLATE_BYTE_BURST);
        record_inflated_work(&mut window, 300_000);
        assert_eq!(
            inflate_budget_remaining(&mut window),
            INFLATE_BYTE_BURST - 300_000
        );
        record_inflated_work(&mut window, INFLATE_BYTE_BURST);
        assert_eq!(inflate_budget_remaining(&mut window), 0);

        let mut expired = VecDeque::from([(
            Instant::now() - INFLATE_BYTE_WINDOW - Duration::from_millis(1),
            INFLATE_BYTE_BURST,
        )]);
        assert_eq!(inflate_budget_remaining(&mut expired), INFLATE_BYTE_BURST);
    }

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
        let (drain, _) = tokio::sync::watch::channel(false);
        crate::auth::AppState {
            cfg: cfg.clone(),
            space_id: space.space_id.clone(),
            sessions,
            accounts: crate::accounts::AccountStore::from_db(db),
            ready: crate::auth::ReadyFlag::new(true),
            blobs: Arc::new(crate::blob::LocalFsBlobStore::new(&cfg.data_dir)),
            ephemeral: crate::app::ephemeral_store::EphemeralAttachmentStore::new(),
            bus: space.event_bus(),
            drain,
            space,
            map_cache: Arc::new(crate::maps::MapResponseCache::default()),
            uptime: std::time::Instant::now(),
            auth_workers: crate::limits::AuthWorkers::default(),
            login_limiter: crate::limits::LoginLimiter::new(),
        }
    }

    #[test]
    fn ws_write_error_records_transport_and_write_counters() {
        let state = ws_test_state("write-error");
        record_ws_write_error(&state.space, "opaque-session-id", "flush");
        let metrics = &state.space.metrics;
        assert_eq!(metrics.ws_errors.load(Ordering::Relaxed), 0);
        assert_eq!(metrics.ws_write_errors.load(Ordering::Relaxed), 1);
        record_inbound_error(&state.space, true);
        assert_eq!(metrics.ws_errors.load(Ordering::Relaxed), 1);
        assert_eq!(metrics.ws_inflate_errors_in.load(Ordering::Relaxed), 1);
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
        let (addr, server) = spawn_ws_server(state.clone()).await;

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
                        resume: None,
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
        // Admin so a processed `bans` request returns an observable `bans`
        // response, proving valid compressed frames are applied.
        let cookie = state.sessions.create("alice", "Alice", "h", true).unwrap();
        let (addr, server) = spawn_ws_server(state.clone()).await;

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
                        resume: None,
                    },
                )
                .into(),
            ))
            .await
            .unwrap();

        // A valid compressed frame must be applied: `bans` yields a `bans`
        // response. Padding pushes it over the compression threshold so the
        // production deflate envelope helper is exercised too.
        let bans_json = protocol::Frame::json(
            FrameKind::Bans,
            &serde_json::json!({ "padding": "x".repeat(260) }),
        );
        let compressed = deflate_json_frame(bans_json.as_bytes()).unwrap();
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                compressed,
            )))
            .await
            .unwrap();
        assert!(
            wait_for_ws_text_containing(&mut socket, "\"t\":\"bans\"").await,
            "valid compressed frame is processed"
        );

        // Send a compressed frame that inflates past MAX_FRAME_BYTES; the
        // expansion budget rejects it as rate-limited, not protocol corruption.
        let bomb = "x".repeat(protocol::MAX_FRAME_BYTES + 1024);
        let bomb_gz = deflate_json_frame(bomb.as_bytes()).unwrap();
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(bomb_gz)))
            .await
            .unwrap();
        assert!(
            wait_for_ws_text_containing(&mut socket, ERR_RATE_LIMITED).await,
            "oversized deflated frame is rejected by the expansion budget"
        );
        assert_eq!(
            state
                .space
                .metrics
                .ws_inflate_errors_in
                .load(Ordering::Relaxed),
            0,
            "budget exhaustion is not counted as malformed input"
        );

        // Corrupt deflate bytes are a protocol error and count separately.
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from(vec![
                protocol::BIN_OPCODE_DEFLATE_JSON,
                0xff,
                0xff,
            ])))
            .await
            .unwrap();
        assert!(
            wait_for_ws_text_containing(&mut socket, ERR_BAD_FRAME).await,
            "malformed compressed frame rejected cleanly"
        );

        // Recovery: a valid compressed frame after either rejection still works.
        let bans_again = protocol::Frame::json(FrameKind::Bans, &serde_json::json!({}));
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                raw_deflate_envelope(bans_again.as_bytes()),
            )))
            .await
            .unwrap();
        assert!(
            wait_for_ws_text_containing(&mut socket, "\"t\":\"bans\"").await,
            "pump recovers after malformed or oversized compressed frames"
        );
        let metrics = &state.space.metrics;
        assert!(
            metrics.ws_inflate_errors_in.load(Ordering::Relaxed) >= 1,
            "inbound deflate corruption is counted separately"
        );
        assert!(
            metrics.ws_inflate_frames_in.load(Ordering::Relaxed) >= 2,
            "successful inbound deflate frames are counted"
        );
        assert!(
            metrics.rate_limited.load(Ordering::Relaxed) >= 1,
            "expansion-budget rejection is counted as rate limiting"
        );
        server.abort();
    }

    #[tokio::test]
    async fn ws_inflate_budget_exhaustion_rate_limits_new_work() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        let state = ws_test_state("ws-deflate-budget");
        let cookie = state.sessions.create("alice", "Alice", "h", true).unwrap();
        let (addr, server) = spawn_ws_server(state.clone()).await;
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
                            protocol::WS_DEFLATE_CAPABILITY.into(),
                        ],
                        resume: None,
                    },
                )
                .into(),
            ))
            .await
            .unwrap();

        // Four valid frames nearly fill the 512 KiB/s expansion budget.
        let large_bans = protocol::Frame::json(
            FrameKind::Bans,
            &serde_json::json!({ "padding": "x".repeat(130_050) }),
        );
        assert!(
            large_bans.len() <= protocol::MAX_FRAME_BYTES,
            "test frame must fit the transport bound"
        );
        let large_compressed = deflate_json_frame(large_bans.as_bytes()).unwrap();
        for _ in 0..4 {
            socket
                .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                    large_compressed.clone(),
                )))
                .await
                .unwrap();
        }
        let metrics = &state.space.metrics;
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if metrics.ws_inflate_frames_in.load(Ordering::Relaxed) >= 4 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("four large frames decoded");

        // The fifth expansion exceeds the remaining allowance: it is rate
        // limited, charges the remainder, and does not count as malformed.
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                large_compressed,
            )))
            .await
            .unwrap();
        assert!(
            wait_for_ws_text_containing(&mut socket, ERR_RATE_LIMITED).await,
            "expansion over the remaining byte budget is rate limited"
        );
        assert_eq!(
            metrics.ws_inflate_errors_in.load(Ordering::Relaxed),
            0,
            "budget exhaustion is not a malformed inflate error"
        );
        assert_eq!(
            metrics.ws_inflate_frames_in.load(Ordering::Relaxed),
            4,
            "over-budget frame is not counted as a completed frame"
        );

        // While the window is exhausted a valid small frame is dropped without
        // desynchronizing the pump.
        let small_bans = protocol::Frame::json(FrameKind::Bans, &serde_json::json!({}));
        let small_compressed = raw_deflate_envelope(small_bans.as_bytes());
        socket
            .send(WireMessage::Binary(axum::body::Bytes::from_owner(
                small_compressed.clone(),
            )))
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if metrics.rate_limited.load(Ordering::Relaxed) >= 2 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("zero-budget branch counts a rate limit");
        assert_eq!(
            metrics.ws_inflate_frames_in.load(Ordering::Relaxed),
            4,
            "exhausted-window frame is dropped"
        );
        server.abort();
    }

    #[tokio::test]
    async fn ws_handler_enforces_per_session_cap_and_releases_leases() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;

        let state = ws_test_state("ws-caps");
        let cookie = state.sessions.create("alice", "Alice", "h", true).unwrap();
        let (addr, server) = spawn_ws_server(state.clone()).await;
        let make_request = || {
            let mut request = format!("ws://{addr}/ws").into_client_request().unwrap();
            request.headers_mut().insert(
                "origin",
                axum::http::HeaderValue::from_static("http://localhost:8080"),
            );
            request.headers_mut().insert(
                "cookie",
                axum::http::HeaderValue::from_str(&format!("vo_session={cookie}")).unwrap(),
            );
            request
        };
        let mut sockets = Vec::new();
        for _ in 0..crate::space::MAX_WS_PER_SESSION {
            let (socket, _) = tokio_tungstenite::connect_async(make_request())
                .await
                .unwrap();
            sockets.push(socket);
        }
        assert_eq!(
            state.space.metrics.ws_live.load(Ordering::Relaxed),
            crate::space::MAX_WS_PER_SESSION as u64,
            "upgrade guards live for the full handler future"
        );
        let blocked = tokio_tungstenite::connect_async(make_request()).await;
        match blocked {
            Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
                assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            }
            other => panic!("expected HTTP 503 from per-session cap, got {other:?}"),
        }
        drop(sockets);
        let released = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if state.space.metrics.ws_live.load(Ordering::Relaxed) == 0 {
                    break true;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or(false);
        assert!(released, "dropped sockets release connection leases");
        let _ws = connect_and_join(addr, &cookie).await; // leases freed → join succeeds
        server.abort();
    }

    async fn connect_and_join_caps(
        addr: std::net::SocketAddr,
        cookie: &str,
        capabilities: Vec<&str>,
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
                        capabilities: capabilities.into_iter().map(str::to_string).collect(),
                        resume: None,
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
                    Some(Ok(WireMessage::Binary(bytes)))
                        if bytes.first() == Some(&protocol::BIN_OPCODE_DEFLATE_JSON) =>
                    {
                        if let Some(raw) =
                            inflate_json_frame(&bytes[1..], protocol::MAX_FRAME_BYTES)
                        {
                            if String::from_utf8_lossy(&raw).contains("\"t\":\"welcome\"") {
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
        assert!(got_welcome, "socket received welcome");
        socket
    }

    async fn connect_and_join(
        addr: std::net::SocketAddr,
        cookie: &str,
    ) -> tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>
    {
        connect_and_join_caps(addr, cookie, vec![]).await
    }

    async fn spawn_ws_server(
        state: crate::auth::AppState,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let app = axum::Router::new()
            .route(
                "/ws",
                axum::routing::get(ws_handler).layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    ws_guard,
                )),
            )
            .with_state(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, server)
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
    async fn ws_outbound_deflate_compresses_large_chat_and_counts_it() {
        use tokio_tungstenite::tungstenite::Message as WireMessage;

        let state = ws_test_state("outbound-deflate");
        let cookie_a = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let cookie_b = state.sessions.create("bob", "Bob", "h", false).unwrap();
        let sender_id = state.sessions.get(&cookie_a).expect("session").id;
        let (addr, server) = spawn_ws_server(state.clone()).await;

        let _ws_a = connect_and_join(addr, &cookie_a).await;
        let mut ws_b =
            connect_and_join_caps(addr, &cookie_b, vec![protocol::WS_DEFLATE_CAPABILITY]).await;

        state.space.handle(
            &sender_id,
            protocol::Frame::new(
                FrameKind::Chat,
                serde_json::json!({
                    "kind": "nearby",
                    "text": "a".repeat(400),
                    "id": "m-large",
                }),
            ),
        );

        let chat = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                match ws_b.next().await {
                    Some(Ok(WireMessage::Binary(bytes)))
                        if bytes.first() == Some(&protocol::BIN_OPCODE_DEFLATE_JSON) =>
                    {
                        let raw = inflate_json_frame(&bytes[1..], protocol::MAX_FRAME_BYTES)?;
                        let frame = protocol::Frame::parse(&raw).ok()?;
                        if frame.kind == FrameKind::Chat {
                            break Some(frame);
                        }
                    }
                    Some(Ok(_)) => continue,
                    _ => break None,
                }
            }
        })
        .await
        .ok()
        .flatten()
        .expect("recipient receives a deflated large chat frame");
        let payload: protocol::ChatOutPayload = chat.payload().unwrap();
        assert_eq!(payload.text.len(), 400);
        assert!(
            state
                .space
                .metrics
                .ws_deflate_frames_out
                .load(std::sync::atomic::Ordering::Relaxed)
                >= 1,
            "outbound ws-deflate frames are counted"
        );
        let _ = ws_b.close(None).await;
        server.abort();
    }

    #[tokio::test]
    async fn ws_replaced_across_sessions_sends_replaced_close_code() {
        let state = ws_test_state("replace-cross-session");
        let cookie1 = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let cookie2 = state.sessions.create("alice", "Alice", "h", false).unwrap();
        assert_ne!(cookie1, cookie2);
        let (addr, server) = spawn_ws_server(state.clone()).await;

        let mut ws1 = connect_and_join(addr, &cookie1).await;
        let mut ws2 = connect_and_join(addr, &cookie2).await;

        assert_eq!(
            wait_for_close_code(&mut ws1).await,
            Some((protocol::WS_CLOSE_REPLACED, "replaced".into()))
        );
        // Second device stays live as the sole participant.
        assert_eq!(state.space.participant_count(), 1);
        assert!(
            state
                .space
                .metrics
                .ws_replaced
                .load(std::sync::atomic::Ordering::Relaxed)
                >= 1,
            "takeover replacements are counted"
        );
        let _ = ws2.close(None).await;
        server.abort();
    }

    #[tokio::test]
    async fn ws_replaced_same_cookie_sends_close_code_and_preserves_outbox() {
        let state = ws_test_state("replace-same-cookie");
        let cookie = state.sessions.create("alice", "Alice", "h", false).unwrap();
        let session = state.sessions.get(&cookie).expect("session created");
        let (addr, server) = spawn_ws_server(state.clone()).await;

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
