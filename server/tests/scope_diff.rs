//! Scope differential + hysteresis suite: drives the real
//! SpaceHandle seam with deterministic moves/joins/leaves, replays scope
//! deltas, and compares against a fresh snapshot + brute-force expectations.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use voffice_server::config::{Config, TurnSettings};
use voffice_server::map;
use voffice_server::protocol::{self, Frame, FrameKind, MovePayload, ScopePayload};
use voffice_server::session::{hue_of, Session, Store};
use voffice_server::space::SpaceHandle;

fn repo_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn cfg(tag: &str) -> Arc<Config> {
    let dir = tempfile::Builder::new()
        .prefix(&format!("voffice-scope-{tag}-"))
        .tempdir()
        .unwrap()
        .keep();
    Arc::new(Config {
        port: 0,
        data_dir: dir,
        map_file: repo_root().join("maps/office.json"),
        session_secret: "scope-test".into(),
        invite: "scope-invite".into(),
        admin_user: None,
        admin_password: None,
        origin: "http://localhost:8080".parse().unwrap(),
        turn: TurnSettings::default(),
        limits: voffice_server::config::ScaleLimits::default(),
    })
}

fn handle(tag: &str) -> Arc<SpaceHandle> {
    let cfg = cfg(tag);
    let map = Arc::new(map::load_and_audit(&cfg.map_file).unwrap());
    Arc::new(SpaceHandle::new(cfg, map, Store::new(), vec![], vec![]))
}

fn sess(id: &str, name: &str) -> Session {
    let now = std::time::SystemTime::now();
    Session {
        id: id.into(),
        username: name.to_lowercase(),
        name: name.into(),
        hue: hue_of(name),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    }
}

fn mv(x: f64, y: f64) -> Frame {
    Frame::new(
        FrameKind::Move,
        serde_json::to_value(MovePayload {
            x,
            y,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: false,
        })
        .unwrap(),
    )
}

fn drain(h: &SpaceHandle, id: &str) -> Vec<Frame> {
    h.drain(id)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| match e {
            voffice_server::space::OutEvent::Frame(t) => Frame::parse(t.as_bytes()).ok(),
            voffice_server::space::OutEvent::Binary(_) => None,
        })
        .collect()
}

fn apply_scope(frames: &[Frame], scope: &mut HashSet<String>) -> Vec<ScopePayload> {
    let mut scopes = Vec::new();
    for f in frames {
        if f.kind != FrameKind::Scope {
            continue;
        }
        let s: ScopePayload = f.payload().unwrap();
        if s.full {
            scope.clear();
            scope.extend(s.joined.iter().cloned());
        } else {
            for j in &s.joined {
                scope.insert(j.clone());
            }
            for l in &s.left {
                scope.remove(l);
            }
        }
        scopes.push(s);
    }
    scopes
}

const HALL_Y: f64 = 520.0;

#[tokio::test]
async fn link_hysteresis_at_120_and_190_thresholds() {
    let h = handle("hyst");
    let a = sess("p_a", "Alice");
    let b = sess("p_b", "Bob");
    h.join_at(&a, 100, 1250.0, HALL_Y).unwrap();
    h.join_at(&b, 100, 1375.0, HALL_Y).unwrap(); // 125px: no connect link yet
    h.step_at(150);
    let a_frames = drain(&h, "p_a");
    let a_scope = apply_scope(&a_frames, &mut HashSet::new());
    assert!(a_scope.is_empty(), "125px > CONNECT_R(120) starts unlinked");
    let _ = drain(&h, "p_b");

    // A walks to 105px: crosses CONNECT_R(120) → link joins; 20px/200ms = 0.1 u/ms
    h.handle_at(300, "p_a", mv(1270.0, HALL_Y));
    h.step_at(350);
    let mut a_set = HashSet::new();
    let sc = apply_scope(&drain(&h, "p_a"), &mut a_set);
    assert_eq!(sc.last().unwrap().joined, vec!["p_b"]);
    assert_eq!(a_set, ["p_b"].into_iter().map(String::from).collect());
    let _ = drain(&h, "p_b");

    // A walks out to 185px: inside hysteresis band [120,190), link stays
    h.handle_at(600, "p_a", mv(1190.0, HALL_Y));
    h.step_at(650);
    assert!(
        apply_scope(&drain(&h, "p_a"), &mut a_set).is_empty(),
        "185px (between 120 and 190) keeps existing link"
    );
    assert!(a_set.contains("p_b"));
    let _ = drain(&h, "p_b");

    // A walks to 195px (> DROP_R 190): link splits deterministically
    h.handle_at(900, "p_a", mv(1180.0, HALL_Y));
    h.step_at(950);
    let sc = apply_scope(&drain(&h, "p_a"), &mut a_set);
    assert_eq!(sc.last().unwrap().left, vec!["p_b"]);
    assert!(a_set.is_empty());
    let b_set = apply_scope(&drain(&h, "p_b"), &mut HashSet::new());
    assert_eq!(b_set.last().unwrap().left, vec!["p_a"]);
}

#[tokio::test]
async fn randomized_churn_replay_equals_fresh_snapshot_and_idle_ticks_are_empty() {
    let h = handle("diff");
    let ids: Vec<String> = (0..8).map(|i| format!("q{i:02}")).collect();
    let mut alive: HashSet<String> = ids.iter().cloned().collect();
    // All inside a single open-floor huddle (far under CONNECT_R and the
    // 192px huddle cell boundary so zones stay stable).
    let token = |i: usize| -> (f64, f64) {
        (
            1215.0 + (i % 4) as f64 * 15.0,
            505.0 + (i / 4) as f64 * 10.0,
        )
    };
    for (i, id) in ids.iter().enumerate() {
        let (x, y) = token(i);
        h.join_at(&sess(id, &format!("Q{i}")), 1000 + i as u64 * 10, x, y)
            .unwrap();
    }
    let mut positions: HashMap<String, (f64, f64)> = ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.clone(), token(i)))
        .collect();
    let mut replay: HashMap<String, HashSet<String>> = alive
        .iter()
        .map(|id| (id.clone(), HashSet::new()))
        .collect();
    let drain_all = |h: &SpaceHandle, replay: &mut HashMap<String, HashSet<String>>| {
        let ids: Vec<String> = replay.keys().cloned().collect();
        for id in &ids {
            if let Some(events) = h.drain(id) {
                let frames: Vec<Frame> = events
                    .into_iter()
                    .filter_map(|e| match e {
                        voffice_server::space::OutEvent::Frame(t) => {
                            Frame::parse(t.as_bytes()).ok()
                        }
                        voffice_server::space::OutEvent::Binary(_) => None,
                    })
                    .collect();
                apply_scope(&frames, replay.get_mut(id).unwrap());
            }
        }
    };
    // settle initial joins
    h.step_at(1100);
    drain_all(&h, &mut replay);
    // fresh actor snapshot baseline for the same initial state
    let h_fresh = handle("diff-fresh");
    for (i, id) in ids.iter().enumerate() {
        let (x, y) = positions.get(id).unwrap();
        h_fresh
            .join_at(&sess(id, &format!("Q{i}")), 1000 + i as u64 * 10, *x, *y)
            .unwrap();
    }
    h_fresh.step_at(1100);
    for id in &ids {
        let mut set = HashSet::new();
        apply_scope(&drain(&h_fresh, id), &mut set);
        assert_eq!(
            &set, &replay[id],
            "initial join diffs equal fresh snapshot for {id}"
        );
    }

    // deterministic LCG random walk + churn (leave / rejoin same session id /
    // new participant), all inside one open-floor huddle.
    let mut seed: u64 = 0x9e3779b97f4a7c15;
    let mut next = || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as usize
    };
    let mut now = 1200u64;
    for step in 0..55u64 {
        let active: Vec<String> = {
            let mut v: Vec<String> = alive.iter().cloned().collect();
            v.sort();
            v
        };
        if step == 15 {
            h.leave_at(now, "q07");
            alive.remove("q07");
            replay.remove("q07");
            positions.remove("q07");
        } else if step == 25 {
            let (x, y) = token(7);
            h.join_at(&sess("q07", "Q7"), now, x, y).unwrap();
            alive.insert("q07".into());
            replay.insert("q07".into(), HashSet::new());
            positions.insert("q07".into(), (x, y));
        } else if step == 35 {
            let (x, y) = token(7);
            h.join_at(&sess("q08", "Q8"), now, x, y).unwrap();
            alive.insert("q08".into());
            replay.insert("q08".into(), HashSet::new());
            positions.insert("q08".into(), (x, y));
        }
        let movers = (next() % 3).max(1);
        for _ in 0..movers {
            let v = &active;
            if v.is_empty() {
                continue;
            }
            let id = &v[next() % v.len()];
            let Some((x, y)) = positions.get(id).copied() else {
                continue;
            };
            let dx = (next() % 5) as f64 - 2.0;
            let dy = (next() % 3) as f64 - 1.0;
            let nx = (x + dx).clamp(1205.0, 1270.0);
            let ny = (y + dy).clamp(495.0, 525.0);
            positions.insert(id.clone(), (nx, ny));
            h.handle_at(now, id, mv(nx, ny));
        }
        now += 40;
        h.step_at(now);
        drain_all(&h, &mut replay);
    }
    // All survivors remain one mutually-connected huddle: replayed scopes must
    // equal the expected set of all other survivors.
    let mut survivors: Vec<String> = alive.iter().cloned().collect();
    survivors.sort();
    for id in &survivors {
        let expected: HashSet<String> = survivors.iter().filter(|x| *x != id).cloned().collect();
        assert_eq!(
            replay[id], expected,
            "replayed diffs match expected membership after churn ({id})"
        );
    }
    // A fresh actor at the final positions yields the identical snapshot.
    let h2 = handle("diff-final");
    for (i, id) in survivors.iter().enumerate() {
        let (x, y) = positions[id];
        h2.join_at(&sess(id, &format!("Q{i}")), 1000 + i as u64 * 10, x, y)
            .unwrap();
    }
    h2.step_at(5000);
    for id in &survivors {
        let mut fresh = HashSet::new();
        apply_scope(&drain(&h2, id), &mut fresh);
        assert_eq!(
            replay[id], fresh,
            "delta replay equals fresh full snapshot ({id})"
        );
    }

    // Idle ticks do zero scope/presence serialization: outboxes stay empty.
    h.step_at(now + 50); // settle any pending mover dirtiness
    let idle_now = now + 100;
    drain_all(&h, &mut replay);
    h.step_at(idle_now);
    h.step_at(idle_now + 50);
    for id in &survivors {
        assert!(
            drain(&h, id).is_empty(),
            "idle ticks emit no serialization to {id}"
        );
    }
}

#[tokio::test]
async fn simultaneous_moves_and_scope_split_do_not_leak_or_wedge() {
    let h = handle("simul");
    let a = sess("p_a", "Alice");
    let b = sess("p_b", "Bob");
    let c = sess("p_c", "Cara");
    h.join_at(&a, 100, 1245.0, HALL_Y).unwrap();
    h.join_at(&b, 100, 1285.0, HALL_Y).unwrap();
    h.join_at(&c, 100, 600.0, HALL_Y).unwrap(); // isolated floor observer
    h.step_at(200);
    for id in ["p_a", "p_b", "p_c"] {
        let _ = drain(&h, id);
    }
    // A and B move apart in the same tick crossing DROP_R on both sides while
    // C stays unrelated; neither gets scope members from C.
    h.handle_at(300, "p_a", mv(1180.0, HALL_Y));
    h.handle_at(300, "p_b", mv(1350.0, HALL_Y));
    h.step_at(400);
    let mut a_set = HashSet::new();
    apply_scope(&drain(&h, "p_a"), &mut a_set);
    let mut b_set = HashSet::new();
    apply_scope(&drain(&h, "p_b"), &mut b_set);
    let mut c_set = HashSet::new();
    let c_frames = drain(&h, "p_c");
    apply_scope(&c_frames, &mut c_set);
    assert!(a_set.is_empty() && b_set.is_empty() && c_set.is_empty());
    // C never received any scope frame mentioning A/B.
    for f in &c_frames {
        if f.kind == FrameKind::Scope {
            let s: ScopePayload = f.payload().unwrap();
            assert!(s.joined.is_empty() && s.left.is_empty());
        }
    }
    // Scope version remains monotonic for A.
    let mut version = 0;
    for f in drain(&h, "p_a") {
        if f.kind == FrameKind::Scope {
            let s: ScopePayload = f.payload().unwrap();
            assert!(s.version >= version);
            version = s.version;
        }
    }
    let _ = protocol::MAP_REF;
}
