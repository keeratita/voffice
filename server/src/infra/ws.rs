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
use crate::space::{JoinCapabilities, JoinClaimError, OutEvent, SessionOutbox, PING_MS};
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
        .on_upgrade(move |socket| async move {
            // Both guards must live inside this future: dropping them before
            // the socket handler is polled would defeat the global/per-session
            // connection caps and remove the session slot.
            let _slot = slot;
            let _session_lease = session_lease;
            handle_socket(state, session, session_cookie.0, socket).await;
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
            if !close_socket(&mut ws, None).await {
                record_ws_write_error(&space, &sid, "close-join-timeout");
            }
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
                            };
                            supports_ws_deflate = j
                                .capabilities
                                .iter()
                                .any(|cap| cap == protocol::WS_DEFLATE_CAPABILITY);
                            // Register a candidate generation; the previous
                            // owner is signalled only when this join succeeds.
                            let (generation, stop_rx) = space.begin_ws_join(&sid);
                            match space.join_claimed_with_caps(&session, j.x, j.y, caps, generation)
                            {
                                Ok(_) => {
                                    join_owner = Some((generation, stop_rx));
                                    true
                                }
                                Err(JoinClaimError::Superseded) => {
                                    // A newer same-cookie join claimed ownership
                                    // while this one was pending.
                                    space.end_ws_join(&sid, generation);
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
                                    space.end_ws_join(&sid, generation);
                                    // JoinRefused is bumped inside join_at — the single
                                    // source of truth for refusals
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
                                    false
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
                            false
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
                    false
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
                    false
                }
            }
        }
        Some(Ok(Message::Text(_))) => {
            // oversized before parsing — the transport bound (protocol.rs)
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
            false
        }
        _ => false,
    };
    let Some((join_generation, mut stop_rx)) = join_owner else {
        if !close_socket(&mut ws, None).await {
            record_ws_write_error(&space, &sid, "close");
        }
        return;
    };
    if !joined {
        space.end_ws_join(&sid, join_generation);
        if !close_socket(&mut ws, None).await {
            record_ws_write_error(&space, &sid, "close");
        }
        return;
    }
    Metrics::bump(&space.metrics, &MetricsKey::WsOpens);
    // Session ids are opaque identity tokens: debug logs carry only the
    // peppered mask.
    tracing::debug!(
        sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
        deflate = supports_ws_deflate,
        "joined the space"
    );

    // --- the pump ---------------------------------------------------------
    // Sleep on the session outbox's `Notify` instead of polling at 20 Hz:
    // idle sockets consume zero wakeups, and actor/relay frames flush
    // immediately instead of waiting for a 50 ms drain timer.
    let Some(outbox) = space.outbox(&sid) else {
        space.finish_ws_join(&sid, join_generation);
        Metrics::bump(&space.metrics, &MetricsKey::WsCloses);
        let close_ok = close_socket(&mut ws, None).await;
        if !close_ok {
            record_ws_write_error(&space, &sid, "close");
        }
        tracing::info!(
            sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
            reason = "outbox-missing",
            peer_close_code = 0_u16,
            close_ok,
            "ws closed"
        );
        return;
    };
    let mut ping = tokio::time::interval(Duration::from_millis(PING_MS));
    ping.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut frame_times: VecDeque<Instant> = VecDeque::new();
    let mut inflate_window: VecDeque<(Instant, usize)> = VecDeque::new();
    let mut last_control_touch = Instant::now();
    let mut close_info: Option<(u16, &'static str)> = None;
    let exit_reason: &'static str;
    let mut peer_close_code = 0_u16;
    loop {
        // A newer socket for the same session took ownership: notify it with
        // the replacement close code and stop without tearing down the new row.
        if *stop_rx.borrow() {
            close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
            exit_reason = "replaced";
            break;
        }
        // 1. flush whatever the actor queued (batched feed + single flush;
        // ws-deflate runs outside the Space actor lock and is shared across
        // recipient copies of each fan-out frame)
        match tokio::time::timeout(
            WS_WRITE_TIMEOUT,
            flush(&mut ws, &space, &outbox, &sid, supports_ws_deflate),
        )
        .await
        {
            Ok(Ok(())) => {}
            Ok(Err(FlushError::Closed)) => {
                close_info = outbox.close_info();
                exit_reason = if close_info.is_some() {
                    "replaced"
                } else {
                    "outbox-closed"
                };
                break;
            }
            Ok(Err(FlushError::Write(stage))) => {
                record_ws_write_error(&space, &sid, stage);
                exit_reason = "write-error";
                break;
            }
            Err(_) => {
                record_ws_write_error(&space, &sid, "flush-timeout");
                exit_reason = "flush-timeout";
                break;
            }
        }
        tokio::select! {
            changed = stop_rx.changed() => {
                if changed.is_ok() && *stop_rx.borrow() {
                    close_info = Some((protocol::WS_CLOSE_REPLACED, "replaced"));
                    exit_reason = "replaced";
                } else {
                    exit_reason = "stop-channel-closed";
                }
                break;
            }
            _ = outbox.notified() => {
                // Next loop iteration drains and flushes immediately.
            }
            msg = ws.next() => {
                let Some(msg) = msg else {
                    exit_reason = "peer-closed";
                    break;
                };
                match msg {
                    Ok(Message::Text(text)) => {
                        if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                            continue;
                        }
                        if !handle_inbound_json(
                            &mut ws,
                            &space,
                            &sid,
                            text.as_bytes(),
                            &mut last_control_touch,
                        )
                        .await
                        {
                            record_ws_write_error(&space, &sid, "error-frame");
                            exit_reason = "error-frame-write-error";
                            break;
                        }
                    }
                    Ok(Message::Binary(data)) => {
                        // Both binary paths share the same inbound frame
                        // budget so unknown opcodes cannot bypass it with a
                        // stream of actor-locking touch calls.
                        if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                            continue;
                        }
                        if data.first().copied() == Some(protocol::BIN_OPCODE_DEFLATE_JSON) {
                            let remaining = inflate_budget_remaining(&mut inflate_window);
                            if remaining == 0 {
                                Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                                continue;
                            }
                            let outcome: InflateOutcome = inflate_json_bounded(
                                &data[1..],
                                remaining.min(protocol::MAX_FRAME_BYTES),
                            );
                            record_inflated_work(&mut inflate_window, outcome.produced);
                            match outcome.data {
                                Some(raw) => {
                                    Metrics::bump(&space.metrics, &MetricsKey::WsInflateFramesIn);
                                    if !handle_inbound_json(
                                        &mut ws,
                                        &space,
                                        &sid,
                                        &raw,
                                        &mut last_control_touch,
                                    )
                                    .await
                                    {
                                        record_ws_write_error(&space, &sid, "error-frame");
                                        exit_reason = "error-frame-write-error";
                                        break;
                                    }
                                }
                                None => {
                                    touch_throttled(&space, &sid, &mut last_control_touch);
                                    let malformed = outcome.error != Some(InflateError::LimitExceeded);
                                    if malformed {
                                        if !send_error_frame(
                                            &mut ws,
                                            &space,
                                            ERR_BAD_FRAME,
                                            MSG_BAD_FRAME_GARBAGE_FRAME,
                                            true,
                                        )
                                        .await
                                        {
                                            record_ws_write_error(&space, &sid, "error-frame");
                                            exit_reason = "error-frame-write-error";
                                            break;
                                        }
                                    } else {
                                        Metrics::bump(&space.metrics, &MetricsKey::RateLimited);
                                        if send_with_timeout(
                                            &mut ws,
                                            Message::Text(
                                                err_frame(
                                                    ERR_RATE_LIMITED,
                                                    MSG_RATE_LIMITED_TRANSPORT,
                                                )
                                                .into(),
                                            ),
                                        )
                                        .await
                                        .is_err()
                                        {
                                            record_ws_write_error(&space, &sid, "error-frame");
                                            exit_reason = "error-frame-write-error";
                                            break;
                                        }
                                    }
                                }
                            }
                        } else {
                            // unknown binary opcode → ignored
                            touch_throttled(&space, &sid, &mut last_control_touch);
                        }
                    }
                    Ok(Message::Ping(p)) => {
                        if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                            continue;
                        }
                        touch_throttled(&space, &sid, &mut last_control_touch);
                        if send_with_timeout(&mut ws, Message::Pong(p)).await.is_err() {
                            record_ws_write_error(&space, &sid, "pong");
                            exit_reason = "pong-write-error";
                            break;
                        }
                    }
                    Ok(Message::Pong(_)) => {
                        if !allow_inbound_frame(&mut frame_times, &space.metrics) {
                            continue;
                        }
                        touch_throttled(&space, &sid, &mut last_control_touch);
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
                // Live sockets must not outlive session expiry/revocation: a
                // long-lived keepalive is re-checked against the session store
                // on the same cadence as the ping.
                if state.sessions.get(&session_cookie).is_none() {
                    exit_reason = "session-expired-or-revoked";
                    break;
                }
                // protocol ping — the client's pong keeps `space.touch` alive
                if send_with_timeout(&mut ws, Message::Ping(Vec::new().into()))
                    .await
                    .is_err()
                {
                    record_ws_write_error(&space, &sid, "ping");
                    exit_reason = "ping-write-error";
                    break;
                }
            }
        }
    }
    // Ownership check and participant teardown are atomic: a replacement that
    // took ownership while this socket was closing must be left untouched.
    space.finish_ws_join(&sid, join_generation);
    Metrics::bump(&space.metrics, &MetricsKey::WsCloses);
    let close_ok = close_socket(&mut ws, close_info).await;
    if !close_ok {
        record_ws_write_error(&space, &sid, "close");
    }
    tracing::info!(
        sid = %crate::session::mask_name(&state.cfg.session_secret, &sid),
        reason = exit_reason,
        peer_close_code,
        close_ok,
        "ws closed"
    );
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

fn record_inflated_work(window: &mut VecDeque<(Instant, usize)>, produced: usize) {
    if produced > 0 {
        window.push_back((Instant::now(), produced));
    }
}

fn touch_throttled(space: &crate::space::SpaceHandle, sid: &str, last_touch: &mut Instant) {
    if last_touch.elapsed() >= CONTROL_TOUCH_INTERVAL {
        space.touch(sid);
        *last_touch = Instant::now();
    }
}

fn default_wire_version() -> u8 {
    protocol::VERSION
}

#[derive(serde::Deserialize)]
struct WireMoveFrame<'a> {
    #[serde(default = "default_wire_version")]
    v: u8,
    #[serde(borrow)]
    t: std::borrow::Cow<'a, str>,
    x: f64,
    y: f64,
    #[serde(default, borrow)]
    dir: std::borrow::Cow<'a, str>,
    #[serde(default)]
    run: bool,
    #[serde(default, borrow)]
    seat: std::borrow::Cow<'a, str>,
}

fn try_decode_move_fast(raw: &[u8]) -> Option<WireMoveFrame<'_>> {
    if raw.len() > 256 || !raw.windows(6).any(|w| w == b"\"move\"") {
        return None;
    }
    let wm: WireMoveFrame<'_> = serde_json::from_slice(raw).ok()?;
    (wm.t == "move" && wm.v == protocol::VERSION).then_some(wm)
}

/// Handle one parsed/parsing JSON frame. Returns `false` when a response write
/// failed or timed out so the pump can tear the socket down promptly.
async fn handle_inbound_json(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    sid: &str,
    raw: &[u8],
    last_control_touch: &mut Instant,
) -> bool {
    if raw.len() > protocol::MAX_FRAME_BYTES {
        // reject before parsing (transport bound)
        touch_throttled(space, sid, last_control_touch);
        return send_error_frame(
            ws,
            space,
            ERR_BAD_FRAME,
            MSG_BAD_FRAME_FRAME_TOO_LARGE,
            false,
        )
        .await;
    }
    if let Some(m) = try_decode_move_fast(raw) {
        space.handle_move_direct(sid, m.x, m.y, &m.dir, m.run, &m.seat);
        return true;
    }
    match protocol::Frame::parse(raw) {
        // Valid frames refresh liveness inside `handle`;
        // avoid a second actor lock per inbound frame.
        Ok(frame) => {
            space.handle(sid, frame);
            true
        }
        Err(protocol::FrameError::UnknownVersion(_)) => {
            touch_throttled(space, sid, last_control_touch);
            send_error_frame(ws, space, ERR_UNKNOWN_VERSION, MSG_UNKNOWN_VERSION, false).await
        }
        Err(_) => {
            touch_throttled(space, sid, last_control_touch);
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
async fn flush(
    ws: &mut WebSocket,
    space: &crate::space::SpaceHandle,
    outbox: &SessionOutbox,
    sid: &str,
    supports_ws_deflate: bool,
) -> Result<(), FlushError> {
    let Some(events) = space.drain_outbox(outbox, sid) else {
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
        crate::auth::AppState {
            cfg: cfg.clone(),
            sessions,
            accounts: crate::accounts::AccountStore::from_db(db),
            ready: crate::auth::ReadyFlag::new(true),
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

    #[test]
    fn move_fast_decoder_borrows_plain_frames_and_defers_edge_cases() {
        let plain =
            br#"{"v":1,"t":"move","x":123.5,"y":456.25,"dir":"right","run":true,"seat":""}"#;
        let m = try_decode_move_fast(plain).expect("plain move decodes");
        assert_eq!(m.x, 123.5);
        assert_eq!(m.y, 456.25);
        assert_eq!(m.dir, "right");
        assert!(matches!(m.dir, std::borrow::Cow::Borrowed(_)));
        assert!(m.run);
        assert!(m.seat.is_empty());

        let defaults = br#"{"t":"move","x":1,"y":2,"extra":true}"#;
        let m = try_decode_move_fast(defaults).expect("defaults + extra fields accepted");
        assert_eq!(m.v, protocol::VERSION);
        assert_eq!(m.dir, "");

        let escaped = br#"{"v":1,"t":"move","x":1,"y":2,"dir":"ri\u0067ht"}"#;
        let m = try_decode_move_fast(escaped).expect("escaped dir accepted");
        assert_eq!(m.dir, "right");

        let wrong_v = br#"{"v":2,"t":"move","x":1,"y":2}"#;
        assert!(try_decode_move_fast(wrong_v).is_none());

        let chat = br#"{"v":1,"t":"chat","kind":"nearby","text":"move"}"#;
        assert!(try_decode_move_fast(chat).is_none());
    }
}
