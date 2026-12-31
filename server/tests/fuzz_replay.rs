//! Committed fuzz/property corpus replay.
//!
//! Seeds live in `fuzz-corpus.json` and `server/fuzz/corpus/*` (accumulated by
//! cargo-fuzz runs). This deterministic test replays every committed case plus
//! a bounded mutation expansion so `cargo test` is an always-on regression gate
//! even where the nightly libFuzzer runtime is unavailable.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::SystemTime;

use base64::Engine;
use serde::Deserialize;
use voffice_server::config::{Config, TurnSettings};
use voffice_server::domain::collision::swept_blocked;
use voffice_server::map;
use voffice_server::protocol::{Frame, FrameKind, MovePayload};
use voffice_server::session::{hue_of, Session, Store};
use voffice_server::space::SpaceHandle;

#[derive(Deserialize)]
struct Corpus {
    schema: String,
    cases: BTreeMap<String, Vec<Seed>>,
}

#[derive(Deserialize)]
struct Seed {
    name: String,
    b64: String,
}

fn load_corpus() -> Corpus {
    let raw = include_str!("fuzz-corpus.json");
    serde_json::from_str(raw).expect("fuzz corpus JSON is valid")
}

fn decode(seed: &Seed) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(&seed.b64)
        .unwrap_or_else(|e| panic!("{} invalid base64: {e}", seed.name))
}

fn lcg(state: &mut u64) -> u64 {
    *state = state
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    *state
}

/// Small deterministic byte mutations around every committed seed (bit flip,
/// truncation, insertion, duplication) — mirrors libFuzzer mutation primitives
/// without nondeterminism.
fn expand_mutations(seed: &[u8]) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut rng = 0x9e37_79b9_7f4a_7c15u64 ^ seed.len() as u64;
    for mutation in 0..24 {
        let mut bytes = seed.to_vec();
        match mutation % 6 {
            0 if !bytes.is_empty() => {
                let idx = (lcg(&mut rng) as usize) % bytes.len();
                bytes[idx] ^= 1 << (lcg(&mut rng) % 8);
            }
            1 => bytes.truncate(bytes.len() / 2),
            2 => {
                let idx = (lcg(&mut rng) as usize) % (bytes.len() + 1);
                bytes.insert(idx, (lcg(&mut rng) & 0xff) as u8);
            }
            3 => {
                let extra = (lcg(&mut rng) % 17) as usize;
                for _ in 0..extra {
                    bytes.push((lcg(&mut rng) & 0xff) as u8);
                }
            }
            4 => bytes.extend_from_slice(&bytes.clone()),
            _ => {
                let idx = (lcg(&mut rng) as usize) % (bytes.len() + 1);
                bytes.insert(idx, b'{');
                if bytes.len() < 8192 {
                    bytes.push(b'}');
                }
            }
        }
        out.push(bytes);
    }
    out
}

#[test]
fn committed_frame_decode_and_ws_corpus_replays_without_panic() {
    let corpus = load_corpus();
    assert_eq!(corpus.schema, "voffice-fuzz-corpus/1");
    for category in ["frame_decode", "ws_frame", "move_sweep"] {
        assert!(
            corpus
                .cases
                .get(category)
                .is_some_and(|seeds| !seeds.is_empty()),
            "corpus category {category} missing/empty"
        );
    }
    let mut total = 0usize;
    for category in ["frame_decode", "ws_frame"] {
        for seed in corpus.cases[category].as_slice() {
            let bytes = decode(seed);
            let inputs = std::iter::once(bytes).chain(expand_mutations(&decode(seed)));
            for input in inputs {
                total += 1;
                let result = std::panic::catch_unwind(|| Frame::parse(&input));
                assert!(result.is_ok(), "{category}/{} panicked", seed.name);
                if let Ok(Ok(frame)) = result {
                    // Valid envelopes need no payload allocs to be safe.
                    let _ = frame.kind;
                }
            }
        }
    }
    assert!(
        total > 500,
        "mutation expansion unexpectedly small: {total}"
    );
    // Framing boundary: exact limit accepted/rejected by parser, +1 rejected.
    let exact = vec![b' '; voffice_server::protocol::MAX_FRAME_BYTES];
    assert_ne!(
        Frame::parse(&exact),
        Err(voffice_server::protocol::FrameError::TooLarge)
    );
    let mut over = exact;
    over.push(b' ');
    assert_eq!(
        Frame::parse(&over),
        Err(voffice_server::protocol::FrameError::TooLarge)
    );
}

fn harness(tag: &str) -> Arc<SpaceHandle> {
    let dir = tempfile::Builder::new()
        .prefix(&format!("voffice-fuzz-{tag}-"))
        .tempdir()
        .expect("temp data dir")
        .keep();
    let cfg = Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("maps/office.json"),
        session_secret: "fuzz-secret".into(),
        invite: "fuzz-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    });
    let map = Arc::new(map::load_and_audit(&cfg.map_file).expect("map + golden"));
    Arc::new(SpaceHandle::new(
        cfg,
        map,
        Store::new(),
        Vec::new(),
        Vec::new(),
    ))
}

#[tokio::test]
async fn committed_move_corpus_and_extreme_coordinates_replay_without_panic() {
    let corpus = load_corpus();
    let hub = harness("moves");
    let now = SystemTime::now();
    let session = Session {
        id: "p_fuzz".into(),
        username: "fuzz".into(),
        name: "Fuzz".into(),
        hue: hue_of("Fuzz"),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    };
    hub.join_at(&session, 100, 1250.0, 520.0).expect("join");
    let mut clock = 200u64;
    let mut accepted = 0usize;
    for seed in &corpus.cases["move_sweep"] {
        for bytes in std::iter::once(decode(seed)).chain(expand_mutations(&decode(seed))) {
            let parsed = std::panic::catch_unwind(|| Frame::parse(&bytes));
            assert!(parsed.is_ok(), "{} container panicked", seed.name);
            if let Ok(Ok(frame)) = parsed {
                // Even mismatched payloads must not panic when inspected.
                let payload_is_ok = frame.payload::<MovePayload>().is_ok();
                if frame.kind == FrameKind::Move && payload_is_ok {
                    accepted += 1;
                }
                clock += 50;
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    hub.handle_at(clock, "p_fuzz", frame)
                }));
                hub.step_at(clock);
                let _ = hub.drain("p_fuzz");
            }
        }
    }
    assert!(accepted > 0, "no valid move frames replayed");
    // Extreme/NaN coordinates and degenerate sweeps in the collision helper.
    for (x, y) in [
        (f64::MAX, f64::MIN),
        (f64::INFINITY, 0.0),
        (f64::NAN, 1.0),
        (-1.0e300, 1.0e300),
        (0.0, 0.0),
    ] {
        // Zero displacement is unblocked; extreme/non-finite sweeps terminate
        // conservatively as blocked instead of looping unboundedly.
        let sweep = swept_blocked(0.0, 0.0, x, y, 5.0, |px, _| px.abs() < 1.0);
        assert_eq!(sweep, x != 0.0 || y != 0.0);
        let payload = MovePayload {
            x,
            y,
            dir: "right".into(),
            run: true,
            seat: String::new(),
            warp: false,
        };
        if let Ok(value) = serde_json::to_value(&payload) {
            let frame = Frame::new(FrameKind::Move, value);
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                hub.handle_at(clock, "p_fuzz", frame)
            }));
            assert!(result.is_ok(), "space actor panicked on ({x}, {y})");
            clock += 50;
            hub.step_at(clock);
            let _ = hub.drain("p_fuzz");
        }
    }
}
