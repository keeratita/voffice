//! Observability integration tests: the no-PII log contract and the
//! metrics counters.
//!
//! The no-PII test runs the real logger (tracing_subscriber → a captured
//! `fmt` writer) and drives a live join + failure frames through it — the
//! denylist is asserted on the serialized output: no chosen names, no
//! chat/whisper payloads (all four channels), no Space-link token, no raw
//! frame bodies, and no participant ids. The metric tests use the same
//! fixture to count the rate-limited / invalid-move / moderation bumps.

use std::sync::Arc;

use tracing::subscriber::set_default;
use tracing_subscriber::fmt::format::FmtSpan;

use voffice_server::config::Config;
use voffice_server::map;
use voffice_server::protocol::{
    self, ChatKind, ChatPayload, Frame, FrameKind, ModPayload, MovePayload, RelayPayload,
};
use voffice_server::session::Store;
use voffice_server::space::{SpaceHandle, TICK_MS};

// --- shared fixture --------------------------------------------------------

fn repo_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn cfg(tag: &str) -> Arc<Config> {
    let dir = tempfile::Builder::new()
        .prefix(&format!("voffice-obs-{tag}-"))
        .tempdir()
        .unwrap()
        .keep();
    Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: repo_root().join("maps/office.json"),
        session_secret: "test".into(),
        invite: "the-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: voffice_server::config::TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    })
}

fn session(id: &str, name: &str, admin: bool) -> voffice_server::session::Session {
    let now = std::time::SystemTime::now();
    voffice_server::session::Session {
        id: id.into(),
        username: name.to_lowercase(),
        name: name.into(),
        hue: voffice_server::session::hue_of(name),
        is_admin: admin,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    }
}

fn handle(tag: &str) -> Arc<SpaceHandle> {
    let cfg = cfg(tag);
    let map = Arc::new(map::load_and_audit(&cfg.map_file).expect("map + golden load"));
    Arc::new(SpaceHandle::new(cfg, map, Store::new(), vec![], vec![]))
}

fn join(space: &SpaceHandle, id: &str, name: &str, admin: bool, x: f64, y: f64) {
    space
        .join(&session(id, name, admin), x, y)
        .expect("join ok");
}

const HALL: (f64, f64) = (1200.0, 466.0);

// --- the no-PII log contract ------------------------
// Runs the production logger over a live scripted session: join, everyone +
// whisper + region + nearby chat, moves, a rate-limit trip, a wall move
// (invalid_move), a failed offer relay (no scope), a non-admin kick attempt,
// and an actual ban — every path that could leak identity. The captured
// serialized output must not contain any denylisted datum.

#[tokio::test]
async fn logs_have_no_pii() {
    let space = handle("no-pii");
    let logs: Arc<std::sync::Mutex<String>> = Arc::default();

    // a real MakeWriter that appends into the shared buffer
    let writer = {
        let logs = logs.clone();
        struct L(Arc<std::sync::Mutex<String>>);
        impl std::io::Write for L {
            fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
                self.0
                    .lock()
                    .unwrap()
                    .push_str(&String::from_utf8_lossy(buf));
                Ok(buf.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl tracing_subscriber::fmt::MakeWriter<'_> for L {
            type Writer = L;
            fn make_writer(&self) -> L {
                L(self.0.clone())
            }
        }
        L(logs)
    };
    let sink = tracing_subscriber::fmt()
        .with_env_filter("voffice_server=info,tower_http=info")
        .with_writer(writer)
        .with_span_events(FmtSpan::NONE)
        .finish();
    // hold the guard for the WHOLE session — with_default with an empty
    // closure dropped the subscriber before any log line was emitted, making
    // the denylist assertion vacuous
    let _guard = set_default(sink);

    let admin = session("admin-sess", "Root", true);
    space.join(&admin, HALL.0, HALL.1).expect("admin join");
    join(
        &space,
        "victim-sess",
        "Mallory",
        false,
        HALL.0 + 40.0,
        HALL.1,
    );

    // everyone chat (a real payload that must never appear in the logs)
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Chat,
            serde_json::to_value(ChatPayload {
                kind: ChatKind::Everyone,
                text: "TOP-SECRET-CHAT".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            })
            .unwrap(),
        ),
    );
    // whisper (all four channels are on the denylist — chats *and* whispers)
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Whisper,
            serde_json::to_value(protocol::WhisperPayload {
                target: "victim-sess".into(),
                text: "TOP-SECRET-WHISPER".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            })
            .unwrap(),
        ),
    );
    // region chat: chat from the hall floor has no region — should refuse
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Chat,
            serde_json::to_value(ChatPayload {
                kind: ChatKind::Region,
                text: "TOP-SECRET-REGION".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            })
            .unwrap(),
        ),
    );

    // skin the wall → invalid_move (position validation runs + "move rejected")
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Move,
            serde_json::to_value(MovePayload {
                x: 10.0,
                y: 10.0,
                dir: "right".into(),
                run: false,
                seat: String::new(),
                warp: false,
            })
            .unwrap(),
        ),
    );

    // rate-limit trip: 6 chats in <10s (cap 5) → rate_limited error frame
    for _ in 0..6 {
        space.handle(
            "admin-sess",
            Frame::new(
                FrameKind::Chat,
                serde_json::to_value(ChatPayload {
                    kind: ChatKind::Nearby,
                    text: "spam".into(),
                    id: String::new(),
                    attachment: String::new(),
                    reply_to: String::new(),
                })
                .unwrap(),
            ),
        );
    }

    // offer relay across scopes (no scope) → not_in_scope error
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Offer,
            serde_json::to_value(RelayPayload {
                from: String::new(),
                target: "victim-sess".into(),
                sdp: "SDP-OFFER-BODY".into(),
                candidate: "".into(),
            })
            .unwrap(),
        ),
    );

    // non-admin kick attempt → forbidden; then an actual ban (audit line)
    space.handle(
        "victim-sess",
        Frame::new(
            FrameKind::Kick,
            serde_json::to_value(ModPayload {
                target: "admin-sess".into(),
            })
            .unwrap(),
        ),
    );
    space.handle(
        "admin-sess",
        Frame::new(
            FrameKind::Ban,
            serde_json::to_value(ModPayload {
                target: "victim-sess".into(),
            })
            .unwrap(),
        ),
    );

    // eight seconds of tick activity (presence recompute + scope pushes —
    // heartbeat keeps everyone alive; nothing identity-bearing should
    // surface in the logs). A re-join replaces the (banned) Mallory — use a
    // fresh identity so the tick keeps a live second participant.
    join(
        &space,
        "victim-sess",
        "Mallory2",
        false,
        HALL.0 + 40.0,
        HALL.1,
    );
    for i in 0..8 {
        space.step_at(i * TICK_MS + 1001);
    }

    let logs = logs.lock().unwrap().clone();
    let denied: Vec<&str> = [
        "TOP-SECRET-CHAT",
        "TOP-SECRET-WHISPER",
        "TOP-SECRET-REGION",
        "SDP-OFFER-BODY", // raw frame body → offer data
        "admin-sess",     // participant ids (opaque)
        "victim-sess",
        "Mallory", // chosen name (masked)
        "Root",
        "spam", // chat payload, repeated
    ]
    .into_iter()
    .filter(|p| logs.contains(p))
    .collect();

    assert!(
        denied.is_empty(),
        "denylist hit in logs: {denied:?}\n--- logs ---\n{logs}"
    );
}

// --- metrics counters -------------------------------------------------------

#[tokio::test]
async fn metrics_count_session_and_errors() {
    let space = handle("metrics");
    join(&space, "s1", "Root", true, HALL.0, HALL.1);
    join(&space, "s2", "Two", false, HALL.0 + 40.0, HALL.1);

    // skin the wall twice → 2 rejected moves
    for _ in 0..2 {
        space.handle(
            "s1",
            Frame::new(
                FrameKind::Move,
                serde_json::to_value(MovePayload {
                    x: 5.0,
                    y: 5.0,
                    dir: "right".into(),
                    run: false,
                    seat: String::new(),
                    warp: false,
                })
                .unwrap(),
            ),
        );
    }
    // 6 chats in a row → the 6th trips the rate limit → 1 rate_limited
    for _ in 0..6 {
        space.handle(
            "s1",
            Frame::new(
                FrameKind::Chat,
                serde_json::to_value(ChatPayload {
                    kind: ChatKind::Nearby,
                    text: "spam".into(),
                    id: String::new(),
                    attachment: String::new(),
                    reply_to: String::new(),
                })
                .unwrap(),
            ),
        );
    }
    // a valid move marks the participant dirty → the next tick pushes one
    // presence batch (the counter is a push counter, not a tick counter).
    // handle_at with a controlled clock: the realtime handle would reject
    // the move as overspeed (dt since join ≈ 0)
    space.handle_at(
        500,
        "s1",
        Frame::new(
            FrameKind::Move,
            serde_json::to_value(MovePayload {
                x: HALL.0 + 10.0,
                y: HALL.1,
                dir: "right".into(),
                run: false,
                seat: String::new(),
                warp: false,
            })
            .unwrap(),
        ),
    );
    space.step_at(600);
    // one actual mod action (audit) bumps the audit counter
    space.handle(
        "s1",
        Frame::new(
            FrameKind::Kick,
            serde_json::to_value(ModPayload {
                target: "s2".into(),
            })
            .unwrap(),
        ),
    );

    let m = &space.metrics;
    assert_eq!(m.joins_total.load(std::sync::atomic::Ordering::Relaxed), 2);
    assert_eq!(
        m.moves_rejected.load(std::sync::atomic::Ordering::Relaxed),
        2
    );
    assert_eq!(m.rate_limited.load(std::sync::atomic::Ordering::Relaxed), 1);
    assert_eq!(
        m.presence_pushes.load(std::sync::atomic::Ordering::Relaxed),
        1
    );
    assert_eq!(m.audit_mods.load(std::sync::atomic::Ordering::Relaxed), 1);
}
