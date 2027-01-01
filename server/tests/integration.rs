//!  integration tests: the space actor driven at
//! a fixed logical clock through the deterministic seams (`join_at` /
//! `handle_at` / `step_at` / `leave_at` / `set_now` / `flush`). Every bullet
//! behavior described in the contract is exercised here — no wall-clock
//! timers anywhere: arrivals, ticks, rate windows, and idle time all come
//! from explicit `now` values, so the suite is deterministic under `cargo
//! test` parallelism.

use std::sync::Arc;
use std::time::SystemTime;

use serde::Serialize;
use voffice_server::config::Config;
use voffice_server::db::Db;
use voffice_server::map;
use voffice_server::persistence;
use voffice_server::protocol::{
    self, ChatKind, ChatPayload, ChatSearchResultsPayload, ClaimPayload, ErrorPayload, Frame,
    FrameKind, HistoryPagePayload, HistoryRequestPayload, KnockOutPayload, KnockPayload,
    KnockResultPayload, MediaStatePayload, ModActionPayload, ModPayload, ModerationAction,
    ModerationPayload, MovePayload, PodGuestPayload, PodLockPayload, PokePayload, PoseBatchPayload,
    PresencePayload, PresenceStatus, RelayPayload, RoleAction, RolePayload, RolesPayload,
    ScopePayload, SfuGrantPayload, ShareEventKind, ShareEventPayload, ShareRequestAction,
    ShareRequestPayload, StageAction, StageActionPayload, StagePayload, StatusPayload,
    WhisperPayload,
};
use voffice_server::session::{hue_of, Session};
use voffice_server::space::{
    JoinCapabilities, JoinClaimError, OutEvent, SpaceHandle, MAX_WS_PER_SESSION,
};

// --- harness ---------------------------------------------------------------

fn repo_root() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn cfg(tag: &str) -> Arc<Config> {
    let dir = tempfile::Builder::new()
        .prefix(&format!("voffice-it-{tag}-"))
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

fn handle(tag: &str) -> Arc<SpaceHandle> {
    let cfg = cfg(tag);
    let map = Arc::new(map::load_and_audit(&cfg.map_file).expect("map + golden load"));
    Arc::new(SpaceHandle::new(
        cfg,
        map,
        voffice_server::session::Store::new(),
        vec![],
        vec![],
    ))
}

/// A hand-built session with a deterministic opaque id (tie-break tests sort
/// by participant id) — same shape the lobby mints.
fn sess(id: &str, name: &str, admin: bool) -> Session {
    let now = SystemTime::now();
    Session {
        id: id.into(),
        username: name.to_lowercase(),
        name: name.into(),
        hue: hue_of(name),
        is_admin: admin,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    }
}

fn frame(kind: FrameKind, v: impl Serialize) -> Frame {
    Frame::new(kind, serde_json::to_value(v).unwrap())
}

/// Enabled SFU sidecar policy for stage/cohort tests (no network is called
/// unless a test installs a revoker or the policy only mints grants).
fn test_sfu_config() -> voffice_server::sfu::SfuConfig {
    voffice_server::sfu::SfuConfig {
        url: "wss://sfu.example.test".into(),
        api_url: "http://127.0.0.1:7880".into(),
        api_key: "lk-key".into(),
        api_secret: "test-secret".into(),
        ttl_seconds: 300,
        opt_in_scopes: vec![],
    }
}

fn mv(x: f64, y: f64) -> Frame {
    frame(
        FrameKind::Move,
        MovePayload {
            x,
            y,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: false,
        },
    )
}

fn mv_seat(x: f64, y: f64, seat: &str) -> Frame {
    frame(
        FrameKind::Move,
        MovePayload {
            x,
            y,
            dir: "right".into(),
            run: false,
            seat: seat.into(),
            warp: false,
        },
    )
}

/// Drain a session's outbox as parsed frames.
fn out(space: &SpaceHandle, id: &str) -> Vec<Frame> {
    space
        .drain(id)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|e| match e {
            OutEvent::Frame(t) => Frame::parse(t.as_bytes()).ok(),
            OutEvent::Binary(_) => None,
        })
        .collect()
}

fn error_codes(frames: &[Frame]) -> Vec<String> {
    frames
        .iter()
        .filter(|f| f.kind == FrameKind::Error)
        .map(|f| f.payload::<ErrorPayload>().unwrap().code)
        .collect()
}

/// The settled scope member set: `scope` frames carry diffs (joined/left),
/// so accumulate every frame in order to reconstruct the final member list.
fn settled_scope(frames: &[Frame]) -> Option<std::collections::HashSet<String>> {
    let mut members: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut saw = false;
    for f in frames.iter().filter(|f| f.kind == FrameKind::Scope) {
        let s: ScopePayload = f.payload().unwrap();
        for j in s.joined {
            members.insert(j);
        }
        for l in s.left {
            members.remove(&l);
        }
        saw = true;
    }
    saw.then_some(members)
}

// --- hall + pod coordinates (maps/office.json) -----------------------------
const HALL_A: (f64, f64) = (1250.0, 498.0); // open north hall between large rooms + meeting core
const HALL_B: (f64, f64) = (1330.0, 498.0); // 80px from A → linked
const HALL_C: (f64, f64) = (600.0, 498.0); // far from A → no link
const POD1: (f64, f64) = (230.0, 370.0); // pod1 interior (120..272, 240..408, layout v3 Option C)
const POD2: (f64, f64) = (250.0, 500.0); // pod2 interior (120..272, 415..583)
const MEET1: (f64, f64) = (640.0, 864.0); // meeting1 interior (380..680, 664..896)

// --- claims ----------------------------------------------------------------

#[tokio::test]
async fn claims_are_exclusive_both_ways_and_limits_refuse() {
    let h = handle("claims");
    // both A and B are inside pod1 (cap 5 — two occupants fit)
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, 160.0, 370.0).unwrap();
    h.set_now(100);

    // A claims pod1 from inside pod1 (server-verified membership)
    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(
        h.claims_table()
            .iter()
            .map(|c| c.region_id.clone())
            .collect::<Vec<_>>(),
        vec!["pod1".to_string()]
    );
    let a_frames = out(&h, "p_a");
    assert!(
        a_frames.iter().any(|f| f.kind == FrameKind::Claims),
        "claim echo"
    );

    // B (inside pod1 too) cannot take the claimed pod
    h.handle_at(
        500,
        "p_b",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["claim_owned"]);

    // A walks legally pod1 → east door → corridor → pod2 east door (swept
    // collision rejects shortcuts through walls) and tries to take pod2
    // while still owning pod1 → claim_limit (even standing inside pod2)
    h.handle_at(900, "p_a", mv(230.0, 324.0)); // inside pod1, aligned with door
    h.handle_at(1200, "p_a", mv(300.0, 324.0)); // through pod1 east door
    h.handle_at(1500, "p_a", mv(300.0, 415.0)); // corridor outside pod2 east wall
    h.handle_at(1800, "p_a", mv(300.0, 499.0)); // align with pod2 east door
    h.handle_at(2100, "p_a", mv(POD2.0, POD2.1)); // through east door into pod2
    h.handle_at(
        3500,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod2".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["claim_limit"]);

    // release-unowned refused (B does not own pod1)
    h.handle_at(
        3800,
        "p_b",
        frame(
            FrameKind::Release,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["claim_owned"]);

    // release-owned succeeds (A releases pod1, still standing in pod2)
    h.handle_at(
        5600,
        "p_a",
        frame(
            FrameKind::Release,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert!(
        h.claims_table().is_empty(),
        "release removes the row: {:?}",
        h.claims_table()
    );

    // after release A may take pod2 (inside it, one claim at a time)
    h.handle_at(
        7800,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod2".into(),
            },
        ),
    );
    assert_eq!(
        h.claims_table()
            .iter()
            .map(|c| c.region_id.clone())
            .collect::<Vec<_>>(),
        vec!["pod2".to_string()]
    );

    h.flush().await;
}

#[tokio::test]
async fn claim_requires_being_inside_the_pod() {
    let h = handle("claim_inside");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.set_now(200);
    // on the open floor, far from pod1 → claim_not_inside
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["claim_not_inside"]);
    // not a pod-kind region (meeting room) → claim_not_inside (rate window ok)
    h.handle_at(
        2600,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "meeting1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["claim_not_inside"]);
}

/// Claim-bound pod lock/knock flow — lock persistence, movement gate,
/// owner-only controls, knock request/admit/revoke with ejection, ephemeral
/// locked-pod Region history, admin force-unlock, and restart behavior.
#[tokio::test]
async fn pod_lock_knock_admit_revoke_and_history_privacy() {
    let h = handle("pod-lock");
    let owner = sess("p_o", "Olive", false);
    let guest = sess("p_v", "Victor", false);
    let admin = sess("p_root", "Root", true);
    let probe = sess("p_x", "Xena", false);
    h.join_at(&owner, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&guest, 100, 300.0, 324.0).unwrap(); // corridor outside pod1 east door
    h.step_at(150);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");

    // Region chat is ephemeral RAM-only session chat (never
    // persisted); locking the pod wipes the session buffer (privacy).
    h.handle_at(
        200,
        "p_o",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "before lock".into(),
                id: "r0".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");

    // Owner claims pod1, then locks it.
    h.handle_at(
        300,
        "p_o",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert!(!h.claims_table()[0].locked);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");
    h.handle_at(
        400,
        "p_o",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: true,
            },
        ),
    );
    let claims = h.claims_table();
    assert_eq!(claims.len(), 1);
    assert!(claims[0].locked, "lock persisted on the claim wire");
    assert!(claims[0].admitted.is_empty());
    assert_eq!(
        h.db().chat_history_count("region", "pod1").unwrap(),
        0,
        "locking purges any legacy persisted Region history (RAM session clears too)"
    );
    h.step_at(450);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");

    // Outsider cannot cross the locked doorway; self resync stays outside.
    h.handle_at(500, "p_v", mv(230.0, 324.0));
    let v_frames = out(&h, "p_v");
    assert_eq!(
        error_codes(&v_frames),
        vec!["pod_locked".to_string()],
        "locked pod blocks entry"
    );
    let resync = v_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<PresencePayload>().unwrap())
        .find(|p| p.id == "p_v")
        .expect("self presence resync");
    assert!((resync.x - 300.0).abs() < 0.01 && (resync.y - 324.0).abs() < 0.01);

    // Outsider cannot lock/manage the pod or move claim ownership.
    h.handle_at(
        550,
        "p_v",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: false,
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_v")),
        vec!["pod_not_owned".to_string()]
    );

    // Knock reaches the online owner with durable handle + requester id.
    h.handle_at(
        600,
        "p_v",
        frame(
            FrameKind::Knock,
            KnockPayload {
                region: "pod1".into(),
            },
        ),
    );
    let o_frames = out(&h, "p_o");
    let knock: Vec<KnockOutPayload> = o_frames
        .iter()
        .filter(|f| f.kind == FrameKind::KnockOut)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(knock.len(), 1);
    assert_eq!(knock[0].region, "pod1");
    assert_eq!(
        (knock[0].from.as_str(), knock[0].username.as_str()),
        ("p_v", "victor")
    );
    assert_eq!(knock[0].name, "Victor");

    // Owner admits the knocker by durable username → result + admitted list.
    h.handle_at(
        700,
        "p_o",
        frame(
            FrameKind::PodGuest,
            PodGuestPayload {
                region: "pod1".into(),
                target: "victor".into(),
                admitted: true,
            },
        ),
    );
    let v_frames = out(&h, "p_v");
    let results: Vec<KnockResultPayload> = v_frames
        .iter()
        .filter(|f| f.kind == FrameKind::KnockResult)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(results.len(), 1);
    assert!(results[0].accepted);
    assert_eq!(results[0].by, "Olive");
    assert_eq!(h.claims_table()[0].admitted, vec!["victor".to_string()]);

    // Admitted guest enters legally; Region chat inside the locked pod is
    // delivered live but never persisted.
    h.handle_at(800, "p_v", mv(230.0, 324.0));
    h.step_at(850);
    assert_eq!(h.occupancy("pod1"), 2, "admitted guest walked into pod1");
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");
    h.handle_at(
        900,
        "p_o",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "private while locked".into(),
                id: "r1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let v_frames = out(&h, "p_v");
    assert!(
        v_frames.iter().any(|f| f.kind == FrameKind::Chat
            && f.payload::<protocol::ChatOutPayload>().unwrap().text == "private while locked"),
        "admitted guest receives live Region chat"
    );
    assert_eq!(
        h.db().chat_history_count("region", "pod1").unwrap(),
        0,
        "locked-pod Region chat is not persisted"
    );
    let _ = out(&h, "p_o");

    // Revoking a guest while inside ejects them to a walkable point outside.
    h.handle_at(
        1000,
        "p_o",
        frame(
            FrameKind::PodGuest,
            PodGuestPayload {
                region: "pod1".into(),
                target: "victor".into(),
                admitted: false,
            },
        ),
    );
    let v_frames = out(&h, "p_v");
    assert_eq!(
        error_codes(&v_frames),
        vec!["pod_evicted".to_string()],
        "revoked guest is notified"
    );
    assert!(
        v_frames.iter().any(|f| f.kind == FrameKind::Presence
            && f.payload::<PresencePayload>().unwrap().id == "p_v"),
        "revoked guest receives authoritative relocated self presence"
    );
    h.step_at(1050);
    assert_eq!(h.occupancy("pod1"), 1, "revoked guest is outside the pod");
    assert_eq!(h.claims_table()[0].admitted, Vec::<String>::new());
    let _ = out(&h, "p_o");

    // Re-entry without a new admission is refused again.
    h.handle_at(1200, "p_v", mv(230.0, 324.0));
    assert_eq!(error_codes(&out(&h, "p_v")), vec!["pod_locked".to_string()]);

    // Admin (keeper) may force-unlock for moderation, cannot lock another's
    // pod, and a fresh owner lock persists across restart.
    h.join_at(&admin, 1300, HALL_A.0, HALL_A.1).unwrap();
    h.handle_at(
        1500,
        "p_root",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: true,
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_root")),
        vec!["pod_not_owned".to_string()]
    );
    h.handle_at(
        1600,
        "p_root",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: false,
            },
        ),
    );
    let root_frames = out(&h, "p_root");
    assert!(
        error_codes(&root_frames).is_empty(),
        "keeper unlock accepted"
    );
    assert!(!h.claims_table()[0].locked);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_v");

    // Re-lock, then verify a fresh join aimed at the locked interior is
    // relocated outside (no join-placement backdoor) and the lock survives.
    h.handle_at(
        1800,
        "p_o",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: true,
            },
        ),
    );
    assert!(h.claims_table()[0].locked);
    h.join_at(&probe, 1900, POD1.0, POD1.1).unwrap();
    assert_eq!(
        h.occupancy("pod1"),
        1,
        "unauthorized join inside locked area relocated outside"
    );
    h.flush().await;
    let stores = persistence::load(&h.cfg.data_dir).expect("stores load");
    assert_eq!(stores.claims.len(), 1);
    assert!(stores.claims[0].locked, "lock persisted with claim");

    let cfg2 = h.cfg.clone();
    let map = Arc::new(map::load_and_audit(&cfg2.map_file).unwrap());
    let h2 = Arc::new(SpaceHandle::new(
        cfg2,
        map,
        voffice_server::session::Store::new(),
        stores.claims.clone(),
        stores.bans.clone(),
    ));
    let claims2 = h2.claims_table();
    assert!(claims2[0].locked);
    assert!(claims2[0].admitted.is_empty(), "admission is RAM-only");
    let intruder = sess("p_i", "Intruder", false);
    h2.join_at(&intruder, 100, POD1.0, POD1.1).unwrap();
    assert_eq!(
        h2.occupancy("pod1"),
        0,
        "restored lock still relocates interior join"
    );
    assert_eq!(h2.occupancy("pod1"), 0);
    // Knocking when the owner is offline reports owner_offline (from the
    // corridor beside the door).
    let knocker = sess("p_k", "Knocker", false);
    h2.join_at(&knocker, 100, 300.0, 324.0).unwrap();
    h2.handle_at(
        200,
        "p_k",
        frame(
            FrameKind::Knock,
            KnockPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h2, "p_k")),
        vec!["owner_offline".to_string()]
    );
}

/// Edge cases: locking auto-admits current occupants (they are not
/// evicted), and a knock from outside the shared radius is refused.
#[tokio::test]
async fn pod_lock_auto_admits_present_occupants_and_refuses_far_knocks() {
    let h = handle("pod-lock-auto");
    let owner = sess("p_o", "Olive", false);
    let friend = sess("p_f", "Fran", false);
    let far = sess("p_x", "Xena", false);
    h.join_at(&owner, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&friend, 100, 160.0, 370.0).unwrap();
    h.join_at(&far, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_o");
    let _ = out(&h, "p_f");
    let _ = out(&h, "p_x");

    h.handle_at(
        200,
        "p_o",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    h.handle_at(
        300,
        "p_o",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: true,
            },
        ),
    );
    let claims = h.claims_table();
    assert!(claims[0].locked);
    assert_eq!(claims[0].admitted, vec!["fran".to_string()]);
    assert_eq!(
        h.occupancy("pod1"),
        2,
        "present occupant stays inside admitted"
    );
    let o_frames = out(&h, "p_o");
    assert!(error_codes(&o_frames).is_empty());

    h.handle_at(
        400,
        "p_x",
        frame(
            FrameKind::Knock,
            KnockPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_x")),
        vec!["not_near_pod".to_string()]
    );
}

// --- capacity + occupancy ---------------------------------------------------

#[tokio::test]
async fn capacity_admits_by_arrival_with_local_first_and_same_tick_tie_break() {
    let h = handle("cap");
    // 6 identities in a cap-5 pod, all arriving in the SAME tick, joined in a
    // deliberately scrambled order to prove the (tick, id) stable sort
    let six: Vec<&str> = vec!["fff", "eee", "ddd", "ccc", "bbb", "aaa"];
    for id in &six {
        let s = sess(id, id, false);
        h.join_at(&s, 1000, POD1.0, POD1.1).unwrap();
    }
    // force one more scope pass so every participant's final frame is settled
    h.step_at(1100);

    // snapshot every outbox ONCE, then assert against the snapshot (each
    // drain consumes a participant's queue, so collecting per-assert would
    // mind the ordering)
    let settled: std::collections::HashMap<String, std::collections::HashSet<String>> = six
        .iter()
        .map(|id| (id.to_string(), settled_scope(&out(&h, id)).unwrap()))
        .collect();
    // member lists never include self: the earliest arrival keeps the
    // earliest 4 OTHERS (eee, not fff — fff is the 6th arrival)
    let mut expect: std::collections::HashSet<String> = ["bbb", "ccc", "ddd", "eee"]
        .into_iter()
        .map(String::from)
        .collect();
    assert_eq!(settled["aaa"], expect);
    // local-first: the 6th arrival is still in their OWN voice group — self +
    // the earliest 4 others
    expect = ["aaa", "bbb", "ccc", "ddd"]
        .into_iter()
        .map(String::from)
        .collect();
    assert_eq!(settled["fff"], expect);
    // every voice group has exactly cap-1 partners (self + 4 = 5 ≤ cap 5)
    for id in &six {
        assert_eq!(settled[*id].len(), 4, "{id}: {:?}", settled[*id]);
    }
    // true population of the pod is 6 (plaque chip), not the 5-voice group
    assert_eq!(h.occupancy("pod1"), 6);
}

#[tokio::test]
async fn occupancy_tally_is_true_population_even_over_capacity() {
    let h = handle("occ");
    for (i, id) in ["p1", "p2", "p3", "p4", "p5", "p6"].iter().enumerate() {
        let s = sess(id, id, false);
        h.join_at(&s, 1000 + i as u64, POD1.0, POD1.1).unwrap();
    }
    assert_eq!(
        h.occupancy("pod1"),
        6,
        "cap-5 pod with 6 inside: true population"
    );
    // floor stays at 0
    assert_eq!(h.occupancy("pod99"), 0);
}

// --- chat / whisper --------------------------------------------------------

#[tokio::test]
async fn chat_routes_everyone_nearby_region_and_refuses_from_open_floor() {
    let h = handle("chat");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    let d = sess("p_d", "Dan", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap(); // 80px from A → linked
    h.join_at(&c, 100, HALL_C.0, HALL_C.1).unwrap(); // isolated
    h.join_at(&d, 100, MEET1.0, MEET1.1).unwrap(); // inside meeting1
    h.step_at(150);

    // World chat (Everyone) is disabled on the server.
    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Everyone,
                text: "hi all".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["world_chat_disabled"]);
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Chat));
    assert!(out(&h, "p_c").iter().all(|f| f.kind != FrameKind::Chat));
    assert!(out(&h, "p_d").iter().all(|f| f.kind != FrameKind::Chat));

    // Nearby → only the floor group (A↔B), never C or D
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "you two".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    assert!(
        b_frames.iter().any(|f| f.kind == FrameKind::Chat
            && f.payload::<protocol::ChatOutPayload>().unwrap().kind == ChatKind::Nearby),
        "linked peer got Nearby"
    );
    let c_frames = out(&h, "p_c");
    assert!(
        c_frames.iter().all(|f| f.kind != FrameKind::Chat),
        "isolated peer silent"
    );
    let d_frames = out(&h, "p_d");
    assert!(
        d_frames.iter().all(|f| f.kind != FrameKind::Chat),
        "region peer silent"
    );

    // Nearby is strictly open-floor. Inside any Region it is
    // refused with not_on_open_floor; a solo open-floor walker gets
    // no_one_nearby instead of sending into the void.
    h.handle_at(
        320,
        "p_d",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "room nearby".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_d")),
        vec!["not_on_open_floor"],
        "Nearby refused inside a Region"
    );
    h.handle_at(
        330,
        "p_c",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "solo nearby".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_c")),
        vec!["no_one_nearby"],
        "Nearby refused when alone on the open floor"
    );

    // Region from the open floor → refused with not_in_region
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "floor".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["not_in_region"]);

    // Region while inside meeting1 → reaches the other Region-mate only
    h.set_now(500);
    h.handle_at(
        700,
        "p_d",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "in meeting".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    let b_frames = out(&h, "p_b");
    let d_frames = out(&h, "p_d");
    // D is the only meeting1 occupant here; no one else hears the Region copy
    assert!(d_frames.iter().all(|f| f.kind != FrameKind::Chat));
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::Chat));
    assert!(b_frames.iter().all(|f| f.kind != FrameKind::Chat));

    // two occupants: a second Region-mate joins meeting1 directly (join
    // placement is exact — no speed check on arrival), then D's Region copy
    // reaches only the Region-mate
    let e = sess("p_e", "Evan", false);
    h.join_at(&e, 800, MEET1.0, MEET1.1).unwrap();
    h.step_at(850);
    h.handle_at(
        900,
        "p_d",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "in meeting".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let e_frames = out(&h, "p_e");
    assert!(
        e_frames.iter().any(|f| f.kind == FrameKind::Chat
            && f.payload::<protocol::ChatOutPayload>().unwrap().kind == ChatKind::Region),
        "Region-mate heard the Region copy"
    );
    // A and B (on the open floor) never hear a meeting1 Region broadcast
    let a_frames = out(&h, "p_a");
    let b_frames = out(&h, "p_b");
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::Chat));
    assert!(b_frames.iter().all(|f| f.kind != FrameKind::Chat));
}

#[tokio::test]
async fn chat_and_whisper_ack_ids_timestamps_dedupe_and_error_correlation() {
    let h = handle("chat-ack");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "hello".into(),
                id: "m1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    let acks: Vec<protocol::ChatAckPayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(acks.len(), 1, "successful chat gets exactly one ack");
    assert_eq!(acks[0].id, "m1");
    assert!(!acks[0].offline);
    assert!(acks[0].ts > 1_600_000_000_000, "wall-clock epoch-ms ts");
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::Chat));
    let b_frames = out(&h, "p_b");
    let outs: Vec<protocol::ChatOutPayload> = b_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Chat)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(outs.len(), 1);
    assert_eq!(outs[0].id, "m1");
    assert_eq!(outs[0].ts, acks[0].ts);
    assert_eq!(
        (outs[0].name.as_str(), outs[0].hue.as_str()),
        ("Alice", a.hue.as_str())
    );

    h.handle_at(
        210,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "hello".into(),
                id: "m1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let dup_acks: Vec<protocol::ChatAckPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(dup_acks.len(), 1);
    assert_eq!(dup_acks[0].ts, acks[0].ts);
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Chat));

    // Rejected sends carry the client id so the optimistic note can fail.
    h.handle_at(
        250,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "floor".into(),
                id: "m2".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let errs: Vec<protocol::ErrorPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::Error)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(errs.len(), 1);
    assert_eq!(errs[0].code, "not_in_region");
    assert_eq!(errs[0].id, "m2");

    // Online whisper: recipient gets id + server ts; sender gets ack.
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "psst".into(),
                id: "w1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let w_acks: Vec<protocol::ChatAckPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(w_acks.len(), 1);
    assert_eq!((w_acks[0].id.as_str(), w_acks[0].offline), ("w1", false));
    let b_whisper: Vec<protocol::WhisperOutPayload> = out(&h, "p_b")
        .iter()
        .filter(|f| f.kind == FrameKind::Whisper)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(b_whisper.len(), 1);
    assert_eq!(b_whisper[0].id, "w1");
    assert_eq!(b_whisper[0].ts, w_acks[0].ts);

    // Retry/dedupe holds for whispers too; recipient not double-notified.
    h.handle_at(
        310,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "psst".into(),
                id: "w1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let w_dup: Vec<protocol::ChatAckPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(w_dup.len(), 1);
    assert_eq!(w_dup[0].ts, w_acks[0].ts);
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));

    // Oversized client ids are refused (and correlated).
    let long_id = "x".repeat(65);
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Everyone,
                text: "long id".into(),
                id: long_id.clone(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let long_err: Vec<protocol::ErrorPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::Error)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(long_err.len(), 1);
    assert_eq!(long_err[0].code, "bad_frame");
    assert_eq!(long_err[0].id, long_id);
}

#[tokio::test]
async fn chat_history_persists_dm_threads_enforces_acl_and_keeps_region_ram_only() {
    let h = handle("chat-history");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", true);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&c, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    let mut at = 1_000u64;
    for i in 0..25 {
        at += 2_001;
        h.handle_at(
            at,
            "p_a",
            frame(
                FrameKind::Whisper,
                WhisperPayload {
                    target: "p_b".into(),
                    text: format!("dm {i}"),
                    id: format!("w-{i}"),
                    targets: vec![],
                    group_id: String::new(),
                    reply_to: if i == 1 { "w-0".into() } else { String::new() },
                    attachment: String::new(),
                },
            ),
        );
    }
    for (kind, text, id) in [
        (ChatKind::Everyone, "world", "e-0"),
        (ChatKind::Nearby, "nearby", "n-1"),
        (ChatKind::Region, "region zero", "r-0"),
        (ChatKind::Region, "region one", "r-1"),
    ] {
        at += 2_001;
        h.handle_at(
            at,
            "p_a",
            frame(
                FrameKind::Chat,
                ChatPayload {
                    kind,
                    text: text.into(),
                    id: id.into(),
                    attachment: String::new(),
                    reply_to: String::new(),
                },
            ),
        );
    }
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["world_chat_disabled", "not_on_open_floor"]
    );
    let _ = out(&h, "p_b");

    let thread = "dm:alice:bob";
    assert_eq!(h.db().chat_history_count("dm", thread).unwrap(), 25);
    assert_eq!(h.db().chat_history_count("everyone", "").unwrap(), 0);
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);
    assert_eq!(h.db().chat_history_count("nearby", "").unwrap(), 0);

    // Retry dedupe never duplicates persisted DM rows.
    h.handle_at(
        at + 4_002,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "dm 0".into(),
                id: "w-0".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_a");
    assert_eq!(h.db().chat_history_count("dm", thread).unwrap(), 25);

    // Non-member (even Keeper/admin) cannot read another pair's DM.
    h.handle_at(
        at + 4_500,
        "p_c",
        frame(
            FrameKind::DmHistory,
            protocol::DmHistoryRequestPayload {
                thread_key: thread.into(),
                before_ts: 0,
                before_seq: 0,
                limit: 20,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_c")), vec!["forbidden"]);

    // Rejoin receives dm-threads + RAM Region catch-up (no Everyone page).
    h.leave_at(at + 5_000, "p_b");
    let b2 = sess("p_b2", "Bob", false);
    h.join_at(&b2, at + 5_100, POD1.0, POD1.1).unwrap();
    let b2_frames = out(&h, "p_b2");
    let inbox: protocol::DmThreadsPayload = b2_frames
        .iter()
        .find_map(|f| (f.kind == FrameKind::DmThreads).then(|| f.payload().unwrap()))
        .expect("dm-threads pushed on join");
    assert_eq!(inbox.threads.len(), 1);
    assert_eq!(inbox.threads[0].thread_key, thread);
    assert_eq!(inbox.threads[0].last_text, "dm 24");

    let region_pages: Vec<HistoryPagePayload> = b2_frames
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(region_pages.len(), 1);
    assert_eq!(region_pages[0].channel, ChatKind::Region);
    assert_eq!(
        region_pages[0]
            .items
            .iter()
            .map(|i| i.id.as_str())
            .collect::<Vec<_>>(),
        vec!["r-0", "r-1"]
    );

    h.handle_at(
        at + 5_200,
        "p_b2",
        frame(
            FrameKind::DmHistory,
            protocol::DmHistoryRequestPayload {
                thread_key: thread.into(),
                before_ts: 0,
                before_seq: 0,
                limit: 20,
            },
        ),
    );
    let p1: protocol::DmHistoryPagePayload = out(&h, "p_b2")
        .into_iter()
        .find_map(|f| (f.kind == FrameKind::DmHistoryPage).then(|| f.payload().unwrap()))
        .unwrap();
    assert_eq!(p1.items.len(), 20);
    assert_eq!(p1.items[0].id, "w-5");
    assert_eq!(p1.items[19].id, "w-24");
    assert!(p1.has_more);

    h.handle_at(
        at + 5_300,
        "p_b2",
        frame(
            FrameKind::DmHistory,
            protocol::DmHistoryRequestPayload {
                thread_key: thread.into(),
                before_ts: p1.next_before_ts,
                before_seq: p1.next_before_seq,
                limit: 20,
            },
        ),
    );
    let p2: protocol::DmHistoryPagePayload = out(&h, "p_b2")
        .into_iter()
        .find_map(|f| (f.kind == FrameKind::DmHistoryPage).then(|| f.payload().unwrap()))
        .unwrap();
    assert_eq!(
        p2.items.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
        vec!["w-0", "w-1", "w-2", "w-3", "w-4"]
    );
    assert_eq!(p2.items[1].reply_to, "w-0");
    assert!(!p2.has_more);

    h.handle_at(
        at + 5_400,
        "p_b2",
        frame(
            FrameKind::History,
            HistoryRequestPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                before_ts: 0,
                before_seq: 0,
                limit: 0,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b2")), vec!["world_chat_disabled"]);

    let cfg2 = h.cfg.clone();
    let map2 = Arc::new(map::load_and_audit(&cfg2.map_file).unwrap());
    let h2 = Arc::new(SpaceHandle::new(
        cfg2,
        map2,
        voffice_server::session::Store::new(),
        vec![],
        vec![],
    ));
    let a2 = sess("p_a2", "Alice", false);
    h2.join_at(&a2, 100, POD1.0, POD1.1).unwrap();
    let a2_frames = out(&h2, "p_a2");
    let inbox2: protocol::DmThreadsPayload = a2_frames
        .iter()
        .find_map(|f| (f.kind == FrameKind::DmThreads).then(|| f.payload().unwrap()))
        .unwrap();
    assert_eq!(inbox2.threads.len(), 1);
    let region2 = a2_frames
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .filter_map(|f| f.payload::<HistoryPagePayload>().ok())
        .find(|p| p.channel == ChatKind::Region)
        .unwrap();
    assert!(region2.items.is_empty());
}

#[tokio::test]
async fn whisper_delivers_only_to_addressee_and_refuses_disconnected() {
    let h = handle("whisper");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.set_now(200);
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "psst".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    assert!(b_frames.iter().any(|f| f.kind == FrameKind::Whisper));
    let a_frames = out(&h, "p_a");
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::Whisper));

    // addressee never connected → undeliverable back to the sender, no queue
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_ghost".into(),
                text: "gone".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["undeliverable"]);
    assert!(
        out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper),
        "no ghost delivery"
    );
}

#[tokio::test]
async fn offline_whisper_waits_for_recipient_and_addresses_durable_username() {
    let h = handle("whisper-offline");
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let accounts = voffice_server::accounts::AccountStore::from_db(db);
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();
    accounts.create("bob", "pw-123456", "Bob", false).unwrap();
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");
    h.set_now(200);

    // Offline target addressed by durable username (case-insensitive) queues
    // instead of failing; sender gets no error and no echo frame.
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "BOB".into(),
                text: "see you when you're back".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).is_empty());

    // Unknown account still gets the undeliverable refusal.
    h.handle_at(
        350,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "nobody".into(),
                text: "ghost".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["undeliverable"]);

    // Sender signs out before the recipient returns: `from` falls back to the
    // durable username so a reply can still find them in the directory.
    h.leave_at(400, "p_a");
    let b = sess("p_b", "Bob", false);
    h.join_at(&b, 1_500, HALL_B.0, HALL_B.1).unwrap();
    let frames = out(&h, "p_b");
    let whispers: Vec<protocol::WhisperOutPayload> = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Whisper)
        .map(|f| f.payload::<protocol::WhisperOutPayload>().unwrap())
        .collect();
    assert_eq!(whispers.len(), 1);
    assert_eq!(whispers[0].from, "alice");
    assert_eq!(whispers[0].name, "Alice");
    assert_eq!(whispers[0].text, "see you when you're back");

    // Delivered once — a second join does not replay the mailbox.
    let _ = out(&h, "p_b");
    let b2 = sess("p_b2", "Bob", false);
    h.join_at(&b2, 1_600, HALL_B.0, HALL_B.1).unwrap();
    assert!(out(&h, "p_b2").iter().all(|f| f.kind != FrameKind::Whisper));

    // An unread offline whisper expires after 24h of server uptime.
    h.handle_at(
        2_000,
        "p_b2",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "alice".into(),
                text: "stale".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_b2")).is_empty());
    let a2 = sess("p_a2", "Alice", false);
    h.join_at(&a2, 2_000 + 24 * 60 * 60 * 1000 + 1, HALL_A.0, HALL_A.1)
        .unwrap();
    assert!(out(&h, "p_a2").iter().all(|f| f.kind != FrameKind::Whisper));
}

#[tokio::test]
async fn whisper_by_username_reaches_online_account_and_refuses_self() {
    let h = handle("whisper-username-online");
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let accounts = voffice_server::accounts::AccountStore::from_db(db);
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();
    accounts
        .create("bob", "pw-123456", "Bob R.", false)
        .unwrap();
    let mut a = sess("p_a", "Alice", false);
    a.username = "alice".into();
    let mut b = sess("p_b", "Bob R.", false);
    b.username = "bob".into();
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    h.set_now(200);
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "bob".into(),
                text: "hi over there".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    let b_frames = out(&h, "p_b");
    let whisper = b_frames
        .iter()
        .find(|f| f.kind == FrameKind::Whisper)
        .expect("username-addressed whisper delivered online");
    let delivered: protocol::WhisperOutPayload = whisper.payload().unwrap();
    assert_eq!(delivered.from, "p_a");
    assert_eq!(delivered.name, "Alice");
    assert_eq!(delivered.text, "hi over there");

    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "alice".into(),
                text: "self note".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["undeliverable"],
        "durable self-labeled target refuses before queueing"
    );
}

/// Group whispers fan out to explicit targets with shared thread
/// metadata, copy offline members into the bounded inbox, validate self/caps,
/// and reuse dedupe/correlation without retaining server-side groups.
#[tokio::test]
async fn group_whisper_fans_out_online_offline_and_enforces_caps() {
    let h = handle("whisper-group");
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let accounts = voffice_server::accounts::AccountStore::from_db(db);
    accounts.create("dave", "pw-123456", "Dave", false).unwrap();
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    let e = sess("p_e", "Eve", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.join_at(&c, 100, HALL_A.0 + 40.0, HALL_A.1).unwrap();
    h.join_at(&e, 100, HALL_B.0 + 40.0, HALL_B.1).unwrap();
    h.step_at(150);
    for id in ["p_a", "p_b", "p_c", "p_e"] {
        let _ = out(&h, id);
    }

    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "team sync at noon".into(),
                id: "gw-1".into(),
                targets: vec!["bob".into(), "CARA".into(), "dave".into()],
                group_id: "g-team".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    assert!(
        error_codes(&a_frames).is_empty(),
        "{:?}",
        error_codes(&a_frames)
    );
    let acks: Vec<protocol::ChatAckPayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(acks.len(), 1);
    assert_eq!(acks[0].id, "gw-1");
    assert!(
        acks[0].offline,
        "at least one group target was queued offline"
    );

    for id in ["p_b", "p_c"] {
        let frames = out(&h, id);
        let whispers: Vec<protocol::WhisperOutPayload> = frames
            .iter()
            .filter(|f| f.kind == FrameKind::Whisper)
            .map(|f| f.payload().unwrap())
            .collect();
        assert_eq!(whispers.len(), 1, "{id} receives exactly one copy");
        assert_eq!(whispers[0].id, "gw-1");
        assert_eq!(whispers[0].text, "team sync at noon");
        assert_eq!(whispers[0].from, "p_a");
        assert_eq!(whispers[0].group_id, "g-team");
        assert_eq!(
            whispers[0].members,
            vec![
                "alice".to_string(),
                "bob".to_string(),
                "cara".to_string(),
                "dave".to_string()
            ]
        );
    }
    assert!(out(&h, "p_e").iter().all(|f| f.kind != FrameKind::Whisper));
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::Whisper));

    // Retry with the same id re-acks with the original ts/offline flag and
    // never re-delivers.
    h.handle_at(
        310,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "team sync at noon".into(),
                id: "gw-1".into(),
                targets: vec!["bob".into(), "cara".into(), "dave".into()],
                group_id: "g-team".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let dup_acks: Vec<protocol::ChatAckPayload> = out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::ChatAck)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(dup_acks.len(), 1);
    assert_eq!(dup_acks[0].ts, acks[0].ts);
    assert!(dup_acks[0].offline);
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));

    // >8 targets → group_too_large (raised before account lookups).
    let many: Vec<String> = (0..9).map(|i| format!("user{i}")).collect();
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "too many".into(),
                id: "gw-many".into(),
                targets: many,
                group_id: "g-many".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["group_too_large".to_string()]
    );

    // Self-only group refused; self mixed into a valid group is skipped.
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "just me".into(),
                id: "gw-self".into(),
                targets: vec!["alice".into()],
                group_id: "g-self".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["undeliverable".to_string()]
    );
    h.handle_at(
        600,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "hello bob".into(),
                id: "gw-mixed".into(),
                targets: vec!["alice".into(), "bob".into()],
                group_id: "g-mixed".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    assert!(error_codes(&a_frames).is_empty());
    let b_frames = out(&h, "p_b");
    let delivered: Vec<protocol::WhisperOutPayload> = b_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Whisper)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(delivered.len(), 1);
    assert_eq!(delivered[0].members, vec!["alice", "bob"]);

    // The offline member receives the queued group copy on next join with the
    // same thread metadata; group id is preserved on the inbox entry.
    let _ = out(&h, "p_a");
    let d = sess("p_d", "Dave", false);
    h.join_at(&d, 3_000, HALL_A.0, HALL_A.1).unwrap();
    let d_frames = out(&h, "p_d");
    let d_whispers: Vec<protocol::WhisperOutPayload> = d_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Whisper)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(d_whispers.len(), 1);
    assert_eq!(d_whispers[0].id, "gw-1");
    assert_eq!(d_whispers[0].from, "p_a");
    assert_eq!(d_whispers[0].name, "Alice");
    assert_eq!(d_whispers[0].group_id, "g-team");
    assert_eq!(d_whispers[0].members, vec!["alice", "bob", "cara", "dave"]);
}

// --- position validation ---------------------------------------------------

#[tokio::test]
async fn position_rejection_wall_speed_teleport_and_resync() {
    let h = handle("move");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(5);
    // drain the join chatter
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // wall penetration: y = 100 is inside the north outer bar (90..126)
    h.handle_at(100, "p_a", mv(1250.0, 100.0));
    let frames = out(&h, "p_a");
    assert_eq!(error_codes(&frames), vec!["invalid_move"]);
    let last_presence: Vec<protocol::PresencePayload> = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .collect();
    let resync = last_presence.last().expect("presence resync");
    assert_eq!(
        (resync.x, resync.y),
        HALL_A,
        "resync pins the last-trusted position"
    );

    // an accepted in-tolerance move advances the clock for the speed check
    h.handle_at(200, "p_a", mv(1262.0, 498.0));
    assert!(error_codes(&out(&h, "p_a")).is_empty());

    // overspeed: 28px in 10ms ≫ walk 230 / run 400 (tolerance 1.2)
    h.handle_at(210, "p_a", mv(1290.0, 498.0));
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["invalid_move"]);

    // teleport: >120px in one move → refused
    h.handle_at(400, "p_a", mv(1550.0, 498.0));
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["invalid_move"]);

    // in-tolerance move is accepted: 12px over 100ms (120 u/s ≤ walk 230)
    h.handle_at(500, "p_a", mv(1274.0, 498.0));
    let frames = out(&h, "p_a");
    assert!(
        error_codes(&frames).is_empty(),
        "in-tolerance accepted: {frames:?}"
    );
    let accepted = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .rfind(|_| true);
    if let Some(p) = accepted {
        assert_eq!((p.x, p.y), (1274.0, 498.0));
    }

    // Explicit auto-travel fallback warp may jump directly to a free target
    // (e.g. blocked pod doorway) and refreshes the movement timestamp/budget.
    let warp = frame(
        FrameKind::Move,
        MovePayload {
            x: POD1.0,
            y: POD1.1,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: true,
        },
    );
    let _ = out(&h, "p_b");
    h.handle_at(600, "p_a", warp);
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    h.step_at(601);
    let warp_pos = out(&h, "p_b")
        .into_iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .filter_map(|f| f.payload::<PresencePayload>().ok())
        .rfind(|p| p.id == "p_a")
        .expect("observer sees warp position");
    assert_eq!((warp_pos.x, warp_pos.y), POD1);

    // Warp to an invalid/blocked target is still refused and resyncs.
    let bad_warp = frame(
        FrameKind::Move,
        MovePayload {
            x: 1250.0,
            y: 100.0,
            dir: "right".into(),
            run: false,
            seat: String::new(),
            warp: true,
        },
    );
    h.handle_at(700, "p_a", bad_warp);
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["invalid_move"]);
}

#[tokio::test]
async fn batched_legal_moves_are_accepted_and_sustained_overspeed_stays_bounded() {
    let h = handle("batched-move");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_C.0, HALL_C.1).unwrap();
    h.step_at(1);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // Network batching delivers three 33ms-paced walk frames within 3ms.
    // Each is a legal per-frame step and must all advance the authoritative
    // position (previously the compressed arrival spacing tripped overspeed).
    let mut x = HALL_A.0;
    let mut t = 100;
    for _ in 0..3 {
        t += 1;
        x += 7.6;
        h.handle_at(t, "p_a", mv(x, HALL_A.1));
        assert!(
            error_codes(&out(&h, "p_a")).is_empty(),
            "batched legal frame rejected at t={t}"
        );
    }
    h.step_at(200);
    let observed = out(&h, "p_b")
        .into_iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .filter_map(|f| f.payload::<protocol::PresencePayload>().ok())
        .rfind(|p| p.id == "p_a")
        .expect("observer sees batched position");
    assert!((observed.x - x).abs() < 1e-6);

    // Sustained 24px steps every 33ms exceed the tolerated run speed average
    // (~727 u/s > 480 u/s); the rechargeable budget must eventually reject.
    let mut rejected = false;
    let base_x = HALL_A.0 + 22.8;
    for i in 0..24 {
        t += 33;
        let bx = if i % 2 == 0 { base_x + 24.0 } else { base_x };
        h.handle_at(t, "p_a", mv(bx, HALL_A.1));
        if !error_codes(&out(&h, "p_a")).is_empty() {
            rejected = true;
            break;
        }
    }
    assert!(rejected, "sustained overspeed must exhaust the move budget");
}

#[tokio::test]
async fn ram_last_position_restores_after_relogin_and_resets_on_fresh_server() {
    let h = handle("pos-restore");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");
    // Accepted move becomes Alice's RAM-cached last position.
    h.handle_at(100, "p_a", mv(1262.0, 498.0));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    h.leave_at(200, "p_a");

    // Logging back in (fresh local spawn coordinates) resumes at the cached point.
    let a2 = sess("p_a2", "Alice", false);
    h.join_at(&a2, 300, HALL_B.0, HALL_B.1).unwrap();
    let frames = out(&h, "p_a2");
    let own = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .filter_map(|f| f.payload::<PresencePayload>().ok())
        .find(|p| p.id == "p_a2")
        .expect("join echoes own authoritative position");
    assert_eq!((own.x, own.y), (1262.0, 498.0));

    // A restarted server has no RAM cache and spawns at the requested point.
    let h2 = handle("pos-restore-fresh");
    h2.join_at(&a2, 300, HALL_B.0, HALL_B.1).unwrap();
    let frames = out(&h2, "p_a2");
    let own = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .filter_map(|f| f.payload::<PresencePayload>().ok())
        .find(|p| p.id == "p_a2")
        .expect("join echoes own authoritative position");
    assert_eq!((own.x, own.y), HALL_B);
}

#[tokio::test]
async fn excessive_moves_are_coalesced_silently() {
    let h = handle("moves");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false); // observer: presence goes to others
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_C.0, HALL_C.1).unwrap();
    h.step_at(1);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    // 31 accepted-speed moves inside 300ms → the 31st is dropped, no error
    for i in 0..31 {
        let t = 10 + i as u64 * 10;
        h.handle_at(t, "p_a", mv(1250.0 + i as f64, 498.0));
    }
    h.step_at(400); // broadcast the settled position
    let frames = out(&h, "p_b");
    assert!(error_codes(&frames).is_empty(), "excess moves are silent");
    // the last APPROVED move was i=29 (x=1250+29=1279); i=30 was the 31st → dropped
    let presence = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .rfind(|p| p.id == "p_a")
        .expect("A presence at observer");
    assert_eq!(presence.x, 1279.0, "30th move applied, 31st coalesced");
    // a later move still works (window has passed)
    h.handle_at(5000, "p_a", mv(1290.0, 498.0));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
}

/// An outbox overflow (a stalled pump) used to drop frames forever,
/// leaving the observer's view permanently stale. The overflow must flag a
/// resync so the next tick re-broadcasts the CURRENT world: everyone's
/// presence + the observer's scope as a full snapshot.
#[tokio::test]
async fn outbox_overflow_triggers_a_full_resync_snapshot() {
    let h = handle("resync");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap(); // within DROP_R → linked
    h.step_at(1);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    // move A 260 times (25/s — under the 30/s move rate) with a step
    // after each: B's outbox fills with one presence per tick and
    // overflows past the 256 cap
    for i in 0..260u64 {
        let t = 10 + i * 40;
        h.handle_at(t, "p_a", mv(1250.0 + i as f64, 498.0));
        h.step_at(t + 1);
    }
    // the overflow flagged the resync — the next step pushes the snapshot
    h.step_at(10_000 + 260 * 40);
    assert!(
        h.metrics
            .outbox_resyncs
            .load(std::sync::atomic::Ordering::Relaxed)
            >= 1,
        "full-world resyncs are counted"
    );
    let frames = out(&h, "p_b");
    let presence = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .rfind(|p| p.id == "p_a")
        .expect("A presence at observer");
    assert_eq!(
        presence.x,
        1250.0 + 259.0,
        "resync carries A's current position"
    );
    // the resync must not echo the observer's own presence (the mover's
    // own row is locally driven — a self-echo would fight the client)
    assert!(
        frames
            .iter()
            .filter(|f| f.kind == FrameKind::Presence)
            .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
            .all(|p| p.id != "p_b"),
        "resync never echoes the observer's own presence"
    );
    let scope = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Scope)
        .map(|f| f.payload::<protocol::ScopePayload>().unwrap())
        .next_back()
        .expect("full scope frame");
    assert!(scope.full, "resync scope is a full snapshot");
    assert_eq!(
        scope.joined,
        vec!["p_a"],
        "full scope lists the current members"
    );
}

/// Edge — a participant whose outbox overflowed and then LEFT must not
/// wedge the resync pass (push_resyncs skips departed participants).
#[tokio::test]
async fn resync_skips_a_participant_who_left() {
    let h = handle("resync_left");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(1);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    // fill B's outbox past the cap → needs_resync flagged
    for i in 0..260u64 {
        let t = 10 + i * 40;
        h.handle_at(t, "p_a", mv(1250.0 + i as f64, 498.0));
        h.step_at(t + 1);
    }
    // B leaves before the resync lands — the next step must not panic
    h.leave_at(10_000 + 260 * 40, "p_b");
    h.step_at(10_000 + 260 * 40 + 1);
    assert!(
        h.drain("p_b").is_none(),
        "departed participant has no outbox"
    );
    // A is unaffected
    assert!(h.drain("p_a").is_some());
}

// --- moderation ------------------------------------------------------------

#[tokio::test]
async fn moderation_frames_from_non_admin_are_forbidden_and_self_moderation_refused() {
    let h = handle("mod_forbid");
    let root = sess("p_root", "Root", true);
    let a = sess("p_a", "Alice", false);
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&a, 100, HALL_B.0, HALL_B.1).unwrap();
    h.set_now(200);

    // non-admin kick / ban / unban → forbidden
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Kick,
            ModPayload {
                target: "p_root".into(),
            },
        ),
    );
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Ban,
            ModPayload {
                target: "p_root".into(),
            },
        ),
    );
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Unban,
            ModPayload {
                target: "Alice".into(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["forbidden", "forbidden", "forbidden"]
    );

    // admin may not moderate themselves
    h.set_now(600);
    h.handle_at(
        700,
        "p_root",
        frame(
            FrameKind::Kick,
            ModPayload {
                target: "p_root".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_root")), vec!["forbidden"]);
    assert_eq!(h.participant_count(), 2);
}

#[tokio::test]
async fn kick_tears_down_the_live_session_without_banning() {
    let h = handle("kick");
    let root = sess("p_root", "Root", true);
    let a = sess("p_a", "Alice", false);
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&a, 100, HALL_B.0, HALL_B.1).unwrap();
    h.set_now(200);
    h.handle_at(
        300,
        "p_root",
        frame(
            FrameKind::Kick,
            ModPayload {
                target: "p_a".into(),
            },
        ),
    );

    // the victim's pump sees drain→None and closes the socket
    assert_eq!(h.participant_count(), 1, "kicked session removed");
    assert!(
        h.drain("p_a").is_none(),
        "kicked session disappears from the actor"
    );
    // rejoin allowed (kick ≠ ban): a fresh session with the same name joins
    h.set_now(500);
    let a2 = sess("p_a2", "Alice", false);
    h.join_at(&a2, 600, HALL_B.0, HALL_B.1).unwrap();
    assert_eq!(h.participant_count(), 2, "kick does not ban the identity");
}

#[tokio::test]
async fn ban_tears_down_blocks_reconnect_and_releases_claims() {
    let h = handle("ban");
    let root = sess("p_root", "Root", true);
    let a = sess("p_a", "Alice", false);
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.set_now(200);
    // Alice claims pod1, then Root bans her
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(h.claims_table().len(), 1);
    h.set_now(600);
    h.handle_at(
        800,
        "p_root",
        frame(
            FrameKind::Ban,
            ModPayload {
                target: "p_a".into(),
            },
        ),
    );

    // live session terminated; the pump sees drain→None and closes
    assert_eq!(h.participant_count(), 1, "banned session dropped");
    assert!(h.drain("p_a").is_none());
    assert!(h.claims_table().is_empty(), "ban releases the claim row");

    // the shared in-memory gate (what the lobby reads) is updated BEFORE the
    // async write — the reconnect race window closes atomically. Bans bind
    // to the account username (a rename can't evade one).
    assert!(h.is_banned("alice"));

    // reconnect with the same account → refused (actor + store barrier)
    let a2 = sess("p_a2", "Alice", false);
    assert!(
        matches!(h.join_at(&a2, 900, HALL_B.0, HALL_B.1), Err(e) if e == "banned"),
        "reconnect with the banned account refused"
    );
    // every inbound frame is re-checked — nothing slips
    h.handle_at(1000, "p_a2", mv(1350.0, 498.0));
    // unban restores entry (admin frame, target = banned username)
    h.set_now(1100);
    h.handle_at(
        1300,
        "p_root",
        frame(
            FrameKind::Unban,
            ModPayload {
                target: "alice".into(),
            },
        ),
    );
    let a3 = sess("p_a2", "Alice", false);
    h.join_at(&a3, 1400, HALL_B.0, HALL_B.1).unwrap();
    assert_eq!(h.participant_count(), 2, "unbanned identity may rejoin");

    h.flush().await;
}

// --- identity / moderation / rename ----------------------------------------

#[tokio::test]
async fn unban_targets_username_when_display_name_differs() {
    let h = handle("unban-display");
    let root = sess("p_root", "Root", true);
    h.join_at(&root, 0, HALL_A.0, HALL_A.1).unwrap();
    let mut maya = sess("p_m", "Maya R.", false);
    maya.username = "maya".into(); // username != display name
    h.join_at(&maya, 0, HALL_B.0, HALL_B.1).unwrap();
    let _ = out(&h, "p_root");
    let _ = out(&h, "p_m");

    h.set_now(100);
    h.handle_at(
        100,
        "p_root",
        frame(
            FrameKind::Ban,
            ModPayload {
                target: "p_m".into(),
            },
        ),
    );
    assert!(h.is_banned("maya"), "ban keyed by account username");
    let admin_frames = out(&h, "p_root");
    let bans_frame = admin_frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Bans)
        .expect("ban pushes a refreshed bans frame");
    let row = bans_frame.payload::<protocol::BansPayload>().unwrap().rows;
    assert_eq!(row.len(), 1);
    assert_eq!(row[0].username, "maya");
    assert_eq!(row[0].name, "Maya R.");

    // Sending the display label must not unban the account.
    h.handle_at(
        200,
        "p_root",
        frame(
            FrameKind::Unban,
            ModPayload {
                target: "Maya R.".into(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_root")),
        vec!["unknown_target"],
        "display label is not the durable identity"
    );
    assert!(h.is_banned("maya"));

    // Sending the durable username unbans and refreshes the list.
    h.handle_at(
        300,
        "p_root",
        frame(
            FrameKind::Unban,
            ModPayload {
                target: "maya".into(),
            },
        ),
    );
    let frames = out(&h, "p_root");
    let rows = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Bans)
        .expect("unban pushes refreshed bans")
        .payload::<protocol::BansPayload>()
        .unwrap()
        .rows;
    assert!(rows.is_empty());
    assert!(!h.is_banned("maya"));
}

/// Keeper grants/revokes co-moderator roles; moderators can server-mute
/// and timeout regular members (rank protections apply), timeout expires, and
/// roles persist across handle restart.
#[tokio::test]
async fn moderation_roles_mute_timeout_expiry_and_persistence() {
    let h = handle("p1-8-roles");
    let db = h.db().clone();
    let accounts = voffice_server::accounts::AccountStore::from_db(db.clone());
    accounts.create("root", "pw-123456", "Root", true).unwrap();
    accounts.create("bob", "pw-123456", "Bob", false).unwrap();
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();
    accounts
        .create("carol", "pw-123456", "Carol", false)
        .unwrap();

    let root = sess("p_root", "Root", true);
    let bob = sess("p_b", "Bob", false);
    let alice = sess("p_a", "Alice", false);
    let carol = sess("p_c", "Carol", false);
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&bob, 100, HALL_B.0, HALL_B.1).unwrap();
    h.join_at(&alice, 100, HALL_A.0 + 20.0, HALL_A.1).unwrap();
    h.join_at(&carol, 100, HALL_B.0 + 20.0, HALL_B.1).unwrap();
    // Drain the join-time worlds, then verify the empty roles snapshot shape.
    let join_roles = out(&h, "p_a");
    let roles = join_roles
        .iter()
        .find(|f| f.kind == FrameKind::Roles)
        .expect("join sends roles snapshot")
        .payload::<RolesPayload>()
        .unwrap();
    assert!(roles.rows.is_empty());
    for id in ["p_root", "p_b", "p_c"] {
        let _ = out(&h, id);
    }
    h.step_at(150);
    for id in ["p_root", "p_b", "p_a", "p_c"] {
        let _ = out(&h, id);
    }

    // Non-keeper cannot grant roles.
    h.handle_at(
        300,
        "p_b",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "carol".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);

    // Keeper grants bob a durable co-moderator role → everyone sees roles.
    h.handle_at(
        400,
        "p_root",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "bob".into(),
            },
        ),
    );
    let alice_frames = out(&h, "p_a");
    let roles = alice_frames
        .iter()
        .find(|f| f.kind == FrameKind::Roles)
        .expect("roles snapshot broadcast")
        .payload::<RolesPayload>()
        .unwrap();
    assert_eq!(roles.rows.len(), 1);
    assert_eq!(roles.rows[0].username, "bob");
    assert_eq!(roles.rows[0].name, "Bob");
    let root_frames = out(&h, "p_root");
    assert!(error_codes(&root_frames).is_empty());
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    // Alice arms mic; Bob (moderator) server-mutes her → state pushed, mic
    // cleared, further publish refused with `muted`.
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: false,
            },
        ),
    );
    let _ = out(&h, "p_a");
    h.handle_at(
        600,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Mute,
                target: "alice".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    let alice_frames = out(&h, "p_a");
    assert!(
        error_codes(&alice_frames).is_empty(),
        "{:?}",
        error_codes(&alice_frames)
    );
    let moderation = alice_frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .expect("mute pushes target moderation state")
        .payload::<ModerationPayload>()
        .unwrap();
    assert!(moderation.muted);
    assert_eq!(moderation.timeout_ms, 0);
    // Peers observe muted on presence after the tick.
    h.step_at(650);
    let bob_frames = out(&h, "p_b");
    let alice_presence = bob_frames
        .iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .expect("muted presence broadcast")
        .payload::<PresencePayload>()
        .unwrap();
    assert!(alice_presence.muted);
    assert!(!alice_presence.mic);
    h.handle_at(
        700,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: false,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["muted"]);

    // Moderator timeout blocks chat/whisper/poke while reads stay allowed.
    h.handle_at(
        800,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Timeout,
                target: "alice".into(),
                duration_s: 30,
                region: String::new(),
            },
        ),
    );
    let frames = out(&h, "p_a");
    assert!(error_codes(&frames).is_empty());
    let moderation = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .unwrap()
        .payload::<ModerationPayload>()
        .unwrap();
    assert!(moderation.muted, "mute persists independently");
    assert!(moderation.timeout_ms > 29_000 && moderation.timeout_ms <= 30_000);
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    h.handle_at(
        900,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "hi".into(),
                id: "m-t1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["timed_out"]);
    h.handle_at(
        1_009,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "psst".into(),
                id: "w-t1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["timed_out"]);
    h.handle_at(
        1_014,
        "p_a",
        frame(
            FrameKind::Poke,
            PokePayload {
                target: "p_b".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["timed_out"]);
    h.handle_at(
        1_020,
        "p_a",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Nearby,
                room: String::new(),
                query: "hi".into(),
                limit: 10,
                thread_key: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["bad_frame"]);

    // Expiration tick: timeout clears, mute remains; chat works again, mic is
    // still denied until an unmute.
    h.step_at(30_801);
    let frames = out(&h, "p_a");
    let moderation = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .expect("expiry pushes moderation")
        .payload::<ModerationPayload>()
        .unwrap();
    assert_eq!(moderation.timeout_ms, 0);
    assert!(moderation.muted);
    h.handle_at(
        30_900,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "back".into(),
                id: "m-ok".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let frames = out(&h, "p_a");
    assert!(error_codes(&frames).is_empty());
    assert!(frames.iter().any(|f| f.kind == FrameKind::ChatAck));
    let _ = out(&h, "p_b");

    // Rank protections: moderator Bob cannot mute keeper Root; keeper can mute
    // and unmute Bob; non-keeper cannot grant roles.
    h.handle_at(
        31_000,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Mute,
                target: "root".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);
    h.handle_at(
        31_079,
        "p_root",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Mute,
                target: "bob".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    let frames = out(&h, "p_b");
    assert!(error_codes(&frames).is_empty());
    assert!(frames.iter().any(
        |f| f.kind == FrameKind::Moderation && f.payload::<ModerationPayload>().unwrap().muted
    ));
    let _ = out(&h, "p_b");
    h.handle_at(
        31_082,
        "p_root",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Unmute,
                target: "bob".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_b");
    h.handle_at(
        31_093,
        "p_b",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "carol".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);

    // Keeper revokes Bob's moderator role → roles broadcast empty; his next
    // moderation action is forbidden.
    h.handle_at(
        31_104,
        "p_root",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Revoke,
                target: "bob".into(),
            },
        ),
    );
    let revoke_frames = out(&h, "p_b");
    assert!(error_codes(&revoke_frames).is_empty());
    let roles = revoke_frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Roles)
        .unwrap()
        .payload::<RolesPayload>()
        .unwrap();
    assert!(roles.rows.is_empty());
    h.handle_at(
        32_002,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Unmute,
                target: "alice".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);

    // Grant persists across a fresh handle opening the same SQLite store.
    h.handle_at(
        32_011,
        "p_root",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "carol".into(),
            },
        ),
    );
    let _ = out(&h, "p_root");
    let _ = out(&h, "p_c");
    h.flush().await;
    let moderator_rows = db.load_moderators().unwrap();
    assert_eq!(
        moderator_rows
            .iter()
            .map(|r| r.username.clone())
            .collect::<Vec<_>>(),
        vec!["carol".to_string()]
    );
    let h2 = Arc::new(SpaceHandle::new(
        h.cfg.clone(),
        Arc::new(map::load_and_audit(&h.cfg.map_file).unwrap()),
        voffice_server::session::Store::new(),
        vec![],
        vec![],
    ));
    let carol2 = sess("p_c2", "Carol", false);
    let welcome = h2.join_at(&carol2, 100, HALL_A.0, HALL_A.1).unwrap();
    assert!(welcome.is_moderator, "grant survives restart in SQLite");
    let roles = out(&h2, "p_c2")
        .into_iter()
        .find(|f| f.kind == FrameKind::Roles)
        .unwrap()
        .payload::<RolesPayload>()
        .unwrap();
    assert_eq!(roles.rows.len(), 1);
    assert_eq!(roles.rows[0].username, "carol");

    // Banning a moderator clears their durable role + RAM restrictions.
    h.handle_at(
        33_001,
        "p_root",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::Mute,
                target: "carol".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_c");
    h.handle_at(
        33_020,
        "p_root",
        frame(
            FrameKind::Ban,
            ModPayload {
                target: "p_c".into(),
            },
        ),
    );
    let _ = out(&h, "p_root");
    assert!(db.load_moderators().unwrap().is_empty(), "ban revokes role");
    assert!(h.is_banned("carol"));
    assert_eq!(h.restrictions_len_for_test("carol"), 0);
}

/// Room-level moderation: a pod owner can room-timeout an occupant
/// (ejected + walk/join entry blocked) until expiry; staff can too; everyone
/// else is refused; the pod owner is protected; restart clears RAM restrictions.
#[tokio::test]
async fn room_level_moderation_owner_timeout_eject_entry_gate_and_expiry() {
    let h = handle("p1-8-room");
    let db = h.db().clone();
    let accounts = voffice_server::accounts::AccountStore::from_db(db.clone());
    accounts
        .create("olive", "pw-123456", "Olive", false)
        .unwrap();
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();
    accounts
        .create("carol", "pw-123456", "Carol", false)
        .unwrap();
    accounts.create("dave", "pw-123456", "Dave", false).unwrap();
    accounts.create("root", "pw-123456", "Root", true).unwrap();
    accounts.create("mod", "pw-123456", "Mod", false).unwrap();

    let owner = sess("p_o", "Olive", false);
    let alice = sess("p_a", "Alice", false);
    let carol = sess("p_c", "Carol", false);
    let root = sess("p_root", "Root", true);
    let moderator = sess("p_m", "Mod", false);
    // Alice starts right inside pod1's east door so ejection lands in the
    // corridor just outside and a return move is a legal straight line.
    h.join_at(&owner, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&alice, 100, 260.0, 324.0).unwrap();
    h.join_at(&carol, 100, 190.0, 370.0).unwrap();
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&moderator, 100, HALL_B.0, HALL_A.1).unwrap();
    h.step_at(150);
    for id in ["p_o", "p_a", "p_c", "p_root", "p_m"] {
        let _ = out(&h, id);
    }

    // Owner claims pod1; grant Mod a co-moderator role.
    h.handle_at(
        200,
        "p_o",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    let _ = out(&h, "p_o");
    assert_eq!(h.occupancy("pod1"), 3);
    h.handle_at(
        300,
        "p_root",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "mod".into(),
            },
        ),
    );
    let _ = out(&h, "p_root");
    let _ = out(&h, "p_m");

    // Regular occupant Carol cannot room-moderate Alice.
    h.handle_at(
        400,
        "p_c",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "alice".into(),
                duration_s: 60,
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_c")), vec!["forbidden"]);
    // Owner cannot target herself or keeper Root (rank protection).
    h.handle_at(
        410,
        "p_o",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "olive".into(),
                duration_s: 60,
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_o")), vec!["forbidden"]);
    h.handle_at(
        415,
        "p_o",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "root".into(),
                duration_s: 60,
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_o")), vec!["forbidden"]);

    // Owner room-times out Alice for 60s → ejected, moderation frame + error,
    // presence updated; owner + Carol remain inside.
    h.handle_at(
        500,
        "p_o",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "alice".into(),
                duration_s: 60,
                region: "pod1".into(),
            },
        ),
    );
    let owner_frames = out(&h, "p_o");
    assert!(
        error_codes(&owner_frames).is_empty(),
        "{:?}",
        error_codes(&owner_frames)
    );
    let alice_frames = out(&h, "p_a");
    assert!(error_codes(&alice_frames).contains(&"room_timeout".to_string()));
    let moderation = alice_frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .expect("room timeout pushes target moderation state")
        .payload::<ModerationPayload>()
        .unwrap();
    assert_eq!(moderation.room_timeouts.len(), 1);
    assert_eq!(moderation.room_timeouts[0].region, "pod1");
    assert!(moderation.room_timeouts[0].timeout_ms > 59_000);
    assert_eq!(
        h.occupancy("pod1"),
        2,
        "Alice ejected; owner + Carol remain"
    );

    // Legal walk back through the east door is refused by the timeout gate.
    h.step_at(550);
    let _ = out(&h, "p_a");
    h.handle_at(1_500, "p_a", mv(260.0, 324.0));
    let frames = out(&h, "p_a");
    assert!(
        error_codes(&frames).contains(&"room_timeout".to_string()),
        "entry blocked: {:?}",
        error_codes(&frames)
    );
    assert_eq!(h.occupancy("pod1"), 2);

    // Moderator (not owner) may apply room timeout; owner is protected.
    h.handle_at(
        1_600,
        "p_m",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "alice".into(),
                duration_s: 5,
                region: "pod1".into(),
            },
        ),
    );
    let _ = out(&h, "p_m");
    let frames = out(&h, "p_a");
    let moderation = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .unwrap()
        .payload::<ModerationPayload>()
        .unwrap();
    assert!(moderation.room_timeouts[0].timeout_ms <= 5_000);
    h.handle_at(
        1_610,
        "p_m",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "olive".into(),
                duration_s: 60,
                region: "pod1".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_m")), vec!["forbidden"]);

    // Owner clears Alice's block; she can walk back in through the door.
    h.handle_at(
        1_700,
        "p_o",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomClear,
                target: "alice".into(),
                duration_s: 0,
                region: "pod1".into(),
            },
        ),
    );
    let _ = out(&h, "p_o");
    let frames = out(&h, "p_a");
    let moderation = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Moderation)
        .expect("clear pushes moderation")
        .payload::<ModerationPayload>()
        .unwrap();
    assert!(moderation.room_timeouts.is_empty());
    h.handle_at(1_800, "p_a", mv(260.0, 324.0));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    assert_eq!(h.occupancy("pod1"), 3);

    // Offline account room timeout: a fresh join aimed inside the pod is
    // relocated outside by admit_position, and expiry auto-clears the row.
    h.handle_at(
        2_000,
        "p_o",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::RoomTimeout,
                target: "dave".into(),
                duration_s: 10,
                region: "pod1".into(),
            },
        ),
    );
    let _ = out(&h, "p_o");
    let dave = sess("p_d", "Dave", false);
    h.join_at(&dave, 2_100, POD1.0, POD1.1).unwrap();
    assert_eq!(
        h.occupancy("pod1"),
        3,
        "join relocated outside timed-out pod"
    );
    h.step_at(12_101);
    let _ = out(&h, "p_d");
    assert_eq!(h.restrictions_len_for_test("dave"), 0);
}

/// Protocol seat field rides move→presence for remote seated Characters;
/// the server validates seat ids/proximity against the compiled map seats and
/// resyncs invalid/unknown/far seat claims without losing the valid seat; new
/// sessions stand fresh (seating is not persisted).
#[tokio::test]
async fn seated_state_rides_presence_and_validates_seat_claims() {
    let h = handle("p1-9-seat");
    // `pod1_chair-seat` fixture: anchor (184,327), stand point (184,352).
    const SEAT: &str = "pod1_chair-seat";
    const STAND: (f64, f64) = (184.0, 352.0);
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, STAND.0, STAND.1).unwrap();
    h.join_at(&b, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    assert!(out(&h, "p_a")
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .all(|f| f.payload::<PresencePayload>().unwrap().seat.is_empty()));
    let b_frames = out(&h, "p_b");
    let alice_initial = b_frames
        .iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .unwrap()
        .payload::<PresencePayload>()
        .unwrap();
    assert!(alice_initial.seat.is_empty());

    // Sitting: client sends the unchanged collision-free position + seat id.
    h.handle_at(200, "p_a", mv_seat(STAND.0, STAND.1, SEAT));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    h.step_at(250);
    let b_frames = out(&h, "p_b");
    let seated = b_frames
        .iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .expect("seat change broadcasts presence")
        .payload::<PresencePayload>()
        .unwrap();
    assert_eq!(seated.seat, SEAT);
    assert_eq!(
        (seated.x, seated.y),
        STAND,
        "network position stays at rest point"
    );
    // The occupant remains in Pod 1 / its voice cohort (seat is visual state).
    assert_eq!(h.occupancy("pod1"), 1);

    // Unknown or malformed seat ids are rejected with a typed error and the
    // prior valid seat is resent as an authoritative snap.
    h.handle_at(300, "p_a", mv_seat(STAND.0, STAND.1, "no-such-seat"));
    let frames = out(&h, "p_a");
    assert_eq!(error_codes(&frames), vec!["invalid_seat"]);
    let snap = frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Presence)
        .unwrap()
        .payload::<PresencePayload>()
        .unwrap();
    assert_eq!(
        snap.seat, SEAT,
        "invalid seat preserves the stored valid seat"
    );
    h.handle_at(350, "p_a", mv_seat(STAND.0, STAND.1, "BAD SEAT!"));
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["invalid_seat"]);

    // A real seat far away from the reconciled position cannot be claimed.
    h.handle_at(
        400,
        "p_a",
        mv_seat(STAND.0, STAND.1, "large1_chair_n1-seat"),
    );
    let frames = out(&h, "p_a");
    assert_eq!(error_codes(&frames), vec!["invalid_seat"]);
    assert_eq!(
        frames
            .iter()
            .rev()
            .find(|f| f.kind == FrameKind::Presence)
            .unwrap()
            .payload::<PresencePayload>()
            .unwrap()
            .seat,
        SEAT
    );
    let _ = out(&h, "p_b");

    // Seat-only transitions survive move-rate coalescing (the seat field is
    // applied even when excess movement frames are dropped).
    for i in 0..40 {
        h.handle_at(
            500 + i,
            "p_a",
            mv_seat(STAND.0, STAND.1, if i % 2 == 0 { "" } else { SEAT }),
        );
    }
    h.handle_at(560, "p_a", mv_seat(STAND.0, STAND.1, SEAT));
    h.step_at(600);
    let seat_presence = out(&h, "p_b")
        .into_iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .expect("flood still ends seated")
        .payload::<PresencePayload>()
        .unwrap();
    assert_eq!(seat_presence.seat, SEAT);

    // Standing clears the seat on presence.
    h.handle_at(20_000, "p_a", mv_seat(STAND.0, STAND.1, ""));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    h.step_at(20_050);
    let standing = out(&h, "p_b")
        .into_iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .expect("stand broadcasts presence")
        .payload::<PresencePayload>()
        .unwrap();
    assert!(standing.seat.is_empty());

    // Legacy move frames (no seat field) default to standing; seats are not
    // persisted across a fresh session join.
    h.handle_at(20_100, "p_a", mv_seat(STAND.0, STAND.1, SEAT));
    h.handle_at(20_120, "p_a", mv(STAND.0, STAND.1));
    let _ = out(&h, "p_a");
    h.step_at(20_150);
    let _ = out(&h, "p_b");
    h.leave_at(20_200, "p_a");
    let a2 = sess("p_a2", "Alice", false);
    h.join_at(&a2, 20_300, STAND.0, STAND.1).unwrap();
    let rejoin = out(&h, "p_a2");
    let self_snap = rejoin
        .iter()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("join self presence")
        .payload::<PresencePayload>()
        .unwrap();
    assert!(self_snap.seat.is_empty(), "new session starts standing");
}

#[tokio::test]
async fn rename_preserves_hue_and_pushes_updated_claim_owner() {
    let h = handle("rename-claims");
    let mut maya = sess("p_m", "Maya R.", false);
    maya.username = "maya".into();
    let original_hue = maya.hue.clone();
    h.join_at(&maya, 0, POD1.0, POD1.1).unwrap();
    let _ = out(&h, "p_m");
    h.set_now(100);
    h.handle_at(
        100,
        "p_m",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    let claimed = h.claims_table();
    assert_eq!(claimed[0].owner.name, "Maya R.");
    assert_eq!(claimed[0].owner.hue, original_hue);
    let _ = out(&h, "p_m");

    h.rename("maya", "Maya Renamed");
    let updated = h.claims_table();
    assert_eq!(updated[0].owner.name, "Maya Renamed");
    assert_eq!(
        updated[0].owner.hue, original_hue,
        "rename keeps signup hue"
    );
    let frames = out(&h, "p_m");
    let pushed_claim = frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Claims).then(|| f.payload::<protocol::ClaimsPayload>().unwrap())
        })
        .expect("rename pushes the refreshed claims table");
    assert_eq!(pushed_claim.list[0].owner.name, "Maya Renamed");
    assert_eq!(pushed_claim.list[0].owner.hue, original_hue);
}

// --- rate limits -----------------------------------------------------------

#[tokio::test]
async fn chat_and_whisper_are_rate_limited() {
    let h = handle("rl_chat");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    let _ = out(&h, "p_a");
    for i in 0..5 {
        h.handle_at(
            i * 100,
            "p_a",
            frame(
                FrameKind::Chat,
                ChatPayload {
                    kind: ChatKind::Nearby,
                    text: format!("m{i}"),
                    id: String::new(),
                    attachment: String::new(),
                    reply_to: String::new(),
                },
            ),
        );
    }
    let frames = out(&h, "p_a");
    assert!(error_codes(&frames).is_empty(), "5 chats inside 10s pass");
    // 6th in the same window → rate_limited
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "m5".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["rate_limited"]);
    // a whisper is capped by the same chat bucket
    h.handle_at(
        600,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "still capped".into(),
                id: String::new(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["rate_limited"]);
}

#[tokio::test]
async fn poke_is_rate_limited_per_target() {
    let h = handle("rl_poke");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    let _ = out(&h, "p_a");
    for i in 0..3 {
        h.handle_at(
            i * 100,
            "p_a",
            frame(
                FrameKind::Poke,
                PokePayload {
                    target: "p_b".into(),
                },
            ),
        );
    }
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Poke,
            PokePayload {
                target: "p_b".into(),
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["rate_limited"],
        "4th poke to same target trips"
    );
    // a different target has its own bucket — allowed
    let c = sess("p_c", "Cara", false);
    h.join_at(&c, 400, HALL_C.0, HALL_C.1).unwrap();
    h.set_now(400);
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Poke,
            PokePayload {
                target: "p_c".into(),
            },
        ),
    );
    assert!(
        error_codes(&out(&h, "p_a")).is_empty(),
        "poke to a new target ok"
    );
}

#[tokio::test]
async fn claim_ops_are_rate_limited() {
    let h = handle("rl_claim");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 0, POD1.0, POD1.1).unwrap();
    let _ = out(&h, "p_a");
    h.handle_at(
        100,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    // an immediate second claim op trips the 1-per-2s bucket (claim_limit
    // would also refuse — rate limit fires first, per the pinned pipeline)
    h.handle_at(
        150,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod2".into(),
            },
        ),
    );
    let frames = out(&h, "p_a");
    let codes = error_codes(&frames);
    assert!(
        codes.contains(&"rate_limited".to_string()),
        "claim ≤1/2s: {codes:?}"
    );
}

#[tokio::test]
async fn media_state_rides_the_next_presence_for_peers() {
    let h = handle("media-state");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    // linked (HALL_A/B within DROP_R) so B's presence list covers A
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: true,
            },
        ),
    );
    h.step_at(250);
    let b_frames = out(&h, "p_b");
    let pres = b_frames
        .iter()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("B receives a presence");
    let pl: PresencePayload = pres.payload().unwrap();
    assert!(
        pl.id == "p_a" && pl.mic && pl.share,
        "A's state rides presence: {pl:?}"
    );
    let _ = out(&h, "p_a");
}

/// Presence carries the durable account handle so roster profiles can
/// show @handles and address offline colleagues, independently of the
/// mutable display name (and removal frames stay minimal).
#[tokio::test]
async fn presence_carries_durable_username_for_roster_profiles() {
    let h = handle("presence-username");
    let mut a = sess("p_a", "Alice", false);
    a.username = "alice.acct".into();
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: false,
            },
        ),
    );
    h.step_at(250);
    let b_frames = out(&h, "p_b");
    let pl = b_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<PresencePayload>().unwrap())
        .find(|p| p.id == "p_a")
        .expect("B receives A's presence");
    assert_eq!(pl.username, "alice.acct");
    assert_eq!(pl.name, "Alice");

    h.leave_at(300, "p_a");
    let gone = out(&h, "p_b")
        .into_iter()
        .filter_map(|f| {
            if f.kind != FrameKind::Presence {
                return None;
            }
            let p = f.payload::<PresencePayload>().ok()?;
            (p.gone && p.id == "p_a").then_some(p)
        })
        .next()
        .expect("B receives A's gone frame");
    assert!(gone.username.is_empty(), "removal frames need no handle");
}

/// Availability + short status text ride the next presence push;
/// malformed/oversized/control-character updates are refused without dirtying
/// the stored row.
#[tokio::test]
async fn presence_status_and_text_ride_presence_and_validate() {
    let h = handle("presence-status");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Away,
                text: "  Lunch break\t ".into(),
            },
        ),
    );
    h.step_at(250);
    let pl = out(&h, "p_b")
        .into_iter()
        .filter_map(|f| {
            (f.kind == FrameKind::Presence).then(|| f.payload::<PresencePayload>().ok())?
        })
        .find(|p| p.id == "p_a" && !p.gone)
        .expect("B sees A's status ride presence");
    assert_eq!(pl.status, PresenceStatus::Away);
    assert_eq!(pl.status_text, "Lunch break");

    // Oversized text (65 glyphs) and control characters are refused; the row
    // keeps its last valid Away/Lunch break state (no dirty push).
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Dnd,
                text: "x".repeat(65),
            },
        ),
    );
    let errors = out(&h, "p_a");
    assert!(
        errors.iter().any(|f| f.kind == FrameKind::Error
            && f.payload::<ErrorPayload>().unwrap().code == "bad_frame"),
        "oversized status text is refused"
    );
    h.handle_at(
        310,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Dnd,
                text: "line\nbreak".into(),
            },
        ),
    );
    let errors = out(&h, "p_a");
    assert!(
        errors.iter().any(|f| f.kind == FrameKind::Error),
        "control characters are refused"
    );
    h.handle_at(
        320,
        "p_a",
        Frame::new(
            FrameKind::Status,
            serde_json::json!({"status": "invisible", "text": "nope"}),
        ),
    );
    let errors = out(&h, "p_a");
    assert!(errors.iter().any(|f| f.kind == FrameKind::Error));

    h.step_at(350);
    let b_frames = out(&h, "p_b");
    assert!(
        b_frames.iter().all(|f| f.kind != FrameKind::Presence),
        "rejected status updates do not dirty presence: {b_frames:?}"
    );

    // Last valid transition (DND + trimmed empty text?) still reaches peers.
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Dnd,
                text: "Heads down".into(),
            },
        ),
    );
    h.step_at(450);
    let pl = out(&h, "p_b")
        .into_iter()
        .filter_map(|f| {
            (f.kind == FrameKind::Presence).then(|| f.payload::<PresencePayload>().ok())?
        })
        .find(|p| p.id == "p_a" && !p.gone)
        .expect("DND parity reached B");
    assert_eq!(pl.status, PresenceStatus::Dnd);
    assert_eq!(pl.status_text, "Heads down");

    // Clearing status text + returning online is representable too.
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Online,
                text: "   ".into(),
            },
        ),
    );
    h.step_at(550);
    let pl = out(&h, "p_b")
        .into_iter()
        .filter_map(|f| {
            (f.kind == FrameKind::Presence).then(|| f.payload::<PresencePayload>().ok())?
        })
        .find(|p| p.id == "p_a" && !p.gone)
        .expect("online parity reached B");
    assert_eq!(pl.status, PresenceStatus::Online);
    assert_eq!(pl.status_text, "");
}

/// The avatar customizer frame: the server stores style + hue on the row and
/// broadcasts them on the next presence push; invalid values are refused.
#[tokio::test]
async fn avatar_customization_rides_the_next_presence_for_peers() {
    let h = handle("avatar");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Avatar,
            protocol::AvatarPayload {
                style: "zero".into(),
                hue: "hsl(200,55%,45%)".into(),
            },
        ),
    );
    h.step_at(250);
    let b_frames = out(&h, "p_b");
    let pres = b_frames
        .iter()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("B receives a presence");
    let pl: PresencePayload = pres.payload().unwrap();
    assert!(
        pl.id == "p_a" && pl.style == "zero" && pl.hue == "hsl(200,55%,45%)",
        "A's avatar rides presence: {pl:?}"
    );

    // invalid style → error frame, no broadcast
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Avatar,
            protocol::AvatarPayload {
                style: "".into(),
                hue: "hsl(200,55%,45%)".into(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    assert!(
        a_frames.iter().any(|f| f.kind == FrameKind::Error),
        "empty style is refused with an error frame"
    );
    let _ = out(&h, "p_a");

    // invalid hue (out of range / malformed) → error frame, no broadcast
    for bad in ["hsl(999,55%,45%)", "not-a-hue", "hsl(200,55%,45"] {
        h.handle_at(
            400,
            "p_a",
            frame(
                FrameKind::Avatar,
                protocol::AvatarPayload {
                    style: "zero".into(),
                    hue: bad.into(),
                },
            ),
        );
        let a_frames = out(&h, "p_a");
        assert!(
            a_frames.iter().any(|f| f.kind == FrameKind::Error),
            "invalid hue {bad:?} is refused with an error frame"
        );
        let _ = out(&h, "p_a");
    }

    // a well-formed style the server doesn't know is accepted (the model
    // set is a client capability — the server validates shape only)
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::Avatar,
            protocol::AvatarPayload {
                style: "link".into(),
                hue: "hsl(200,55%,45%)".into(),
            },
        ),
    );
    h.step_at(550);
    let b_frames = out(&h, "p_b");
    let pres = b_frames
        .iter()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("B receives a presence");
    let pl: PresencePayload = pres.payload().unwrap();
    assert!(
        pl.style == "link",
        "unknown-but-well-formed style rides presence: {pl:?}"
    );
}

/// The media-state rate cap must never lose the LAST value: the row is
/// last-write-wins AND the dirty mark always rides the next tick's presence
/// push even when the burst exceeded the rate cap.
#[tokio::test]
async fn media_state_is_last_write_wins_under_a_burst() {
    let h = handle("media-rate");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap(); // linked to B
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // 6 frames in one second — the cap is 5/s; the 6th must still land on
    // the row AND broadcast on the next tick (no unrelated move needed).
    for i in 0..6u64 {
        h.handle_at(
            200 + i,
            "p_a",
            frame(
                FrameKind::MediaState,
                protocol::MediaStatePayload {
                    mic: i % 2 == 0,
                    share: false,
                },
            ),
        );
    }
    h.step_at(450);
    let b_frames = out(&h, "p_b");
    let pres = b_frames
        .iter()
        .rev()
        .find(|f| f.kind == FrameKind::Presence)
        .expect("B receives a presence on the next tick");
    let pl: PresencePayload = pres.payload().unwrap();
    assert!(
        !pl.mic,
        "row/broadcast hold the last media-state value, not the last accepted one: {pl:?}"
    );
}

// --- signaling relay --------------------------------------------------------

#[tokio::test]
async fn relay_is_scope_gated_and_requires_an_offer() {
    let h = handle("relay");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap(); // linked to B
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.join_at(&c, 100, HALL_C.0, HALL_C.1).unwrap(); // isolated
    h.step_at(150);

    // answer without any pending offer → no_offer
    h.set_now(200);
    h.handle_at(
        300,
        "p_b",
        frame(
            FrameKind::Answer,
            RelayPayload {
                from: String::new(),
                target: "p_a".into(),
                sdp: "b-answer".into(),
                candidate: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["no_offer"]);

    // offer to an in-scope peer is relayed; the peer's answer comes back
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::Offer,
            RelayPayload {
                from: String::new(),
                target: "p_b".into(),
                sdp: "a-offer".into(),
                candidate: String::new(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    assert!(
        b_frames.iter().any(|f| f.kind == FrameKind::Offer),
        "B sees the offer"
    );
    let b_offer = b_frames
        .iter()
        .find(|f| f.kind == FrameKind::Offer)
        .unwrap();
    let b_pl: RelayPayload = b_offer.payload().unwrap();
    assert_eq!(b_pl.from, "p_a", "relay stamps the sender id on offer");
    assert_eq!(b_pl.target, "p_b", "target stays the destination");
    let _ = out(&h, "p_a");

    h.handle_at(
        500,
        "p_b",
        frame(
            FrameKind::Answer,
            RelayPayload {
                from: String::new(),
                target: "p_a".into(),
                sdp: "b-answer".into(),
                candidate: String::new(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    assert!(
        a_frames.iter().any(|f| f.kind == FrameKind::Answer),
        "A sees the answer"
    );
    let _ = out(&h, "p_b");

    h.handle_at(
        600,
        "p_a",
        frame(
            FrameKind::Ice,
            RelayPayload {
                from: String::new(),
                target: "p_b".into(),
                sdp: String::new(),
                candidate: "cand-1".into(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    assert!(
        b_frames.iter().any(|f| f.kind == FrameKind::Ice),
        "ICE relayed in-scope"
    );

    // offer to someone OUTSIDE the scope → refused, nothing forwarded
    h.handle_at(
        700,
        "p_a",
        frame(
            FrameKind::Offer,
            RelayPayload {
                from: String::new(),
                target: "p_c".into(),
                sdp: "a-c".into(),
                candidate: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["not_in_scope"]);
    let c_frames = out(&h, "p_c");
    assert!(c_frames.iter().all(|f| f.kind != FrameKind::Offer));
}

#[tokio::test]
async fn ten_peer_mesh_offer_answer_and_ice_burst_stays_inside_relay_budget() {
    let h = handle("relay-mesh-10");
    let doc = map::load_and_audit(&h.cfg.map_file).unwrap();
    // Scan the physical room but keep only points inside the logical meeting
    // Region (the room geometry extends above its Region by the north face).
    let spots: Vec<(f64, f64)> = free_spots_in_room(&doc, "meeting1", 24)
        .into_iter()
        .filter(|(x, y)| {
            doc.region_of(*x, *y)
                .map(|r| r.id == "meeting1")
                .unwrap_or(false)
        })
        .take(10)
        .collect();
    assert_eq!(spots.len(), 10, "ten free spots inside meeting1 Region");
    let ids: Vec<String> = (0..10).map(|i| format!("p{i:02}")).collect();
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&ids[i], &format!("User{i:02}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);
    for id in &ids {
        let _ = out(&h, id);
    }
    // Each mesh peer negotiates with nine others: offer/answer + four ICE
    // candidates per side (what a host+reflexive+relay gather produces).
    let relay = |from: &str, kind: FrameKind, target: &str, body: &str, now: u64| {
        h.handle_at(
            now,
            from,
            frame(
                kind,
                RelayPayload {
                    from: String::new(),
                    target: target.into(),
                    sdp: if kind == FrameKind::Ice {
                        String::new()
                    } else {
                        body.into()
                    },
                    candidate: if kind == FrameKind::Ice {
                        body.into()
                    } else {
                        String::new()
                    },
                },
            ),
        );
    };
    // Two full waves: initial bundle-up plus the screen-share video m-line
    // renegotiation, which repeats the full mesh's offer/answer/ICE volume.
    for wave in 0..2 {
        for a in 0..10 {
            for b in (a + 1)..10 {
                relay(
                    &ids[a],
                    FrameKind::Offer,
                    &ids[b],
                    &format!("offer-{wave}"),
                    2000 + wave,
                );
                relay(
                    &ids[b],
                    FrameKind::Answer,
                    &ids[a],
                    &format!("answer-{wave}"),
                    2000 + wave,
                );
                for k in 0..4 {
                    relay(
                        &ids[a],
                        FrameKind::Ice,
                        &ids[b],
                        &format!("a-{wave}-{k}"),
                        2000 + wave,
                    );
                    relay(
                        &ids[b],
                        FrameKind::Ice,
                        &ids[a],
                        &format!("b-{wave}-{k}"),
                        2000 + wave,
                    );
                }
            }
        }
    }
    let mut p00_frames = Vec::new();
    for id in &ids {
        let frames = out(&h, id);
        assert!(
            error_codes(&frames).is_empty(),
            "{id} must not be rate-limited during a 10-peer mesh negotiation: {:?}",
            error_codes(&frames)
        );
        if id == "p00" {
            p00_frames = frames;
        }
    }
    let answers = p00_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Answer)
        .count();
    let ice = p00_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Ice)
        .count();
    assert_eq!(
        answers, 18,
        "p00 collects an answer from every peer per wave"
    );
    assert_eq!(ice, 72, "p00 collects four candidates per peer per wave");
}

#[tokio::test]
async fn scope_split_emits_the_exact_teardown_list_and_kills_pending_offers() {
    let h = handle("teardown");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // linked pair negotiates (pending offer exists)
    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Offer,
            RelayPayload {
                from: String::new(),
                target: "p_b".into(),
                sdp: "offer".into(),
                candidate: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // B walks away (2 hops × ≤120px, in-tolerance: 80px / 200ms = 400 u/s):
    // from 1280 to 1440 — 240px from A(1200) ≫ DROP_R 190 → link breaks
    h.handle_at(500, "p_b", mv(1410.0, 498.0));
    h.handle_at(700, "p_b", mv(1490.0, 498.0));
    h.step_at(800); // recompute links → A's component loses B

    let a_frames = out(&h, "p_a");
    let teardowns: Vec<protocol::TeardownPayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::ConvoTeardown)
        .map(|f| f.payload::<protocol::TeardownPayload>().unwrap())
        .collect();
    assert_eq!(
        teardowns.iter().map(|t| t.drop.clone()).collect::<Vec<_>>(),
        vec![vec!["p_b".to_string()]],
        "teardown lists exactly the dropped peer"
    );

    // pending negotiation died with the scope split → no_offer on the answer
    h.handle_at(
        900,
        "p_b",
        frame(
            FrameKind::Answer,
            RelayPayload {
                from: String::new(),
                target: "p_a".into(),
                sdp: "late".into(),
                candidate: String::new(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    assert_eq!(
        error_codes(&b_frames),
        vec!["no_offer"],
        "offer snapshot pinned at split"
    );
}

// --- heartbeat / idle ------------------------------------------------------

#[tokio::test]
async fn idle_phantoms_are_cleaned_up_under_dropped_tcp() {
    let h = handle("idle");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    // a heartbeat frame (any inbound) keeps the session alive
    h.handle_at(30_000, "p_a", mv(1260.0, 498.0));
    h.step_at(30_050);
    assert_eq!(h.participant_count(), 2, "both alive mid-window");

    // A keeps heartbeating; B stops entirely (dropped TCP)
    h.handle_at(60_000, "p_a", mv(1270.0, 498.0));
    h.step_at(90_051); // past IDLE_MS for B (90_051 ≥ 0+60_000), fresh for A
    assert_eq!(h.participant_count(), 1, "silent session cleaned up");
    assert!(
        h.drain("p_b").is_none(),
        "dropped participant's pump sees None"
    );
    // the survivor is untouched
    assert_eq!(h.participant_count(), 1);
}

fn free_spots_in_room(doc: &map::MapDoc, room_id: &str, count: usize) -> Vec<(f64, f64)> {
    let room = doc
        .rooms
        .iter()
        .find(|r| r.id == room_id)
        .expect("room exists");
    let walls = doc.derive_collision();
    let mut spots = Vec::with_capacity(count);
    let mut y = room.y + 32.0;
    while y < room.y + room.h - 32.0 && spots.len() < count {
        let mut x = room.x + 32.0;
        while x < room.x + room.w - 32.0 && spots.len() < count {
            if !doc.blocked(&walls, x, y, 10.0) {
                spots.push((x, y));
                x += 40.0;
            } else {
                x += 8.0;
            }
        }
        y += 28.0;
    }
    assert_eq!(spots.len(), count, "enough free spots in {room_id}");
    spots
}

fn latest_scope(frames: &[Frame]) -> protocol::ScopePayload {
    frames
        .iter()
        .filter(|f| f.kind == FrameKind::Scope)
        .map(|f| f.payload::<protocol::ScopePayload>().unwrap())
        .next_back()
        .expect("scope frame")
}

// --- persistence -----------------------------------------------------------

#[tokio::test]
async fn claims_and_bans_survive_a_simulated_restart() {
    let tag = "restart";
    let h = handle(tag);
    let root = sess("p_root", "Root", true);
    let a = sess("p_a", "Alice", false);
    h.join_at(&root, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&a, 0, POD1.0, POD1.1).unwrap();
    h.set_now(100);
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    h.set_now(500);
    h.handle_at(
        700,
        "p_root",
        frame(
            FrameKind::Ban,
            ModPayload {
                target: "p_a".into(),
            },
        ),
    );
    h.flush().await; // the write barrier: force the async writes to land

    // load from disk exactly as the next boot would
    let stores = persistence::load(&h.cfg.data_dir).expect("stores load");
    assert_eq!(stores.bans.len(), 1, "ban row persisted");
    assert_eq!(stores.bans[0].name, "Alice");
    assert!(
        stores.claims.is_empty(),
        "ban released + persisted the claim row"
    );

    // simulated restart: a fresh actor over the same stores
    let cfg2 = h.cfg.clone();
    let map = Arc::new(map::load_and_audit(&cfg2.map_file).unwrap());
    let h2 = Arc::new(SpaceHandle::new(
        cfg2,
        map,
        voffice_server::session::Store::new(),
        stores.claims.clone(),
        stores.bans.clone(),
    ));
    // the banned identity is refused at the actor gate on the new boot
    let a2 = sess("p_a2", "Alice", false);
    assert!(
        matches!(h2.join_at(&a2, 100, HALL_A.0, HALL_A.1), Err(e) if e == "banned"),
        "ban survives restart"
    );
    // the restored claim table is readable by the new actor
    assert!(h2.claims_table().is_empty());
}

#[tokio::test]
async fn corrupt_store_refuses_to_boot() {
    let dir = tempfile::Builder::new()
        .prefix("voffice-it-corrupt-")
        .tempdir()
        .unwrap()
        .keep();
    std::fs::write(dir.join("bans.json"), b"{not json").unwrap();
    assert!(matches!(
        persistence::load(&dir),
        Err(persistence::StoreError::Load(_))
    ));
}

#[tokio::test]
async fn swept_move_rejects_wall_tunneling_with_free_endpoints() {
    let doc = map::load_and_audit(&repo_root().join("maps/office.json")).expect("map loads");
    let walls = doc.derive_collision();
    let blocked = |x: f64, y: f64| doc.blocked(&walls, x, y, 10.0);
    // Find any free→free short hop whose interior crosses a collision slab
    // (old endpoint-only validation accepted this crafted move).
    let mut pair: Option<(f64, f64, f64, f64)> = None;
    'outer: for y in (40..1780).step_by(16) {
        for x in (40..3140).step_by(16) {
            let fx = x as f64;
            let fy = y as f64;
            if blocked(fx, fy) {
                continue;
            }
            for dist in [32.0, 48.0, 64.0] {
                let tx = fx + dist;
                if tx > 3150.0 || blocked(tx, fy) {
                    continue;
                }
                let mut hit = false;
                for i in 1..8 {
                    let t = i as f64 / 8.0;
                    if blocked(fx + dist * t, fy) {
                        hit = true;
                        break;
                    }
                }
                if hit {
                    pair = Some((fx, fy, tx, fy));
                    break 'outer;
                }
            }
        }
    }
    let (x, y, tx, ty) = pair.expect("office map exposes a thin-wall free→free crossing");
    let h = handle("swept");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 0, x, y).expect("join at a free point");
    assert_eq!(h.participant_count(), 1);
    let _ = out(&h, "p_a");
    // Enough time for speed validation to pass; only the swept interior wall
    // rejection can explain invalid_move.
    h.handle_at(1000, "p_a", mv(tx, ty));
    assert_eq!(
        error_codes(&out(&h, "p_a")),
        vec!["invalid_move"],
        "crafted straight-line wall hop must be rejected"
    );
}

// --- protocol hardening ----------------------------------------------------

#[tokio::test]
async fn garbage_and_unknown_frames_never_wedge_the_actor() {
    let h = handle("garbage");
    let a = sess("p_a", "Alice", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");

    // a move frame with a garbage payload → bad_frame error, actor keeps going
    h.handle_at(
        100,
        "p_a",
        Frame::new(FrameKind::Move, serde_json::json!({"x": "nope"})),
    );
    assert!(error_codes(&out(&h, "p_a")).contains(&"bad_frame".to_string()));

    // server-only kinds the client could try → error, not a crash
    h.handle_at(200, "p_a", frame(FrameKind::Welcome, serde_json::json!({})));
    assert!(error_codes(&out(&h, "p_a")).contains(&"bad_frame".to_string()));

    // a valid frame still processes afterwards (the actor was never wedged)
    h.handle_at(300, "p_a", mv(1260.0, 498.0));
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    assert_eq!(h.participant_count(), 1);
}

#[tokio::test]
async fn version_mismatch_and_garbage_parse_errors() {
    // the pump-level gate: v != 1 and non-JSON are parse errors — the fixture
    // suite doubles as the "every wire fixture parses" check
    let bad_v = serde_json::json!({ "v": 2, "t": "join", "x": 0.0, "y": 0.0 });
    assert!(Frame::parse(serde_json::to_vec(&bad_v).unwrap().as_slice()).is_err());
    assert!(Frame::parse(b"not json").is_err());
    // and the checked-in fixtures all parse
    let fixtures: protocol::WireFixture =
        serde_json::from_str(include_str!("wire-fixtures.json")).unwrap();
    for sample in fixtures.samples {
        let f = Frame::parse(serde_json::to_vec(&sample).unwrap().as_slice()).unwrap();
        // payload-level: every fixture must deserialize into its typed
        // payload — a renamed/removed field is a parse error, not a silent
        // undefined (the fixtures pin the field shapes, not just v/t)
        match f.kind {
            FrameKind::Join => {
                let _: protocol::JoinPayload = f.payload().unwrap();
            }
            FrameKind::Welcome => {
                let _: protocol::WelcomePayload = f.payload().unwrap();
            }
            FrameKind::Move => {
                let _: protocol::MovePayload = f.payload().unwrap();
            }
            FrameKind::Presence => {
                let _: protocol::PresencePayload = f.payload().unwrap();
            }
            FrameKind::Scope => {
                let _: protocol::ScopePayload = f.payload().unwrap();
            }
            FrameKind::ConvoTeardown => {
                let _: protocol::TeardownPayload = f.payload().unwrap();
            }
            // chat/whisper/poke have distinct C→S and S→C shapes — a
            // fixture may be either direction, so at least one must parse
            FrameKind::Chat => {
                let ok = f.payload::<protocol::ChatPayload>().is_ok()
                    || f.payload::<protocol::ChatOutPayload>().is_ok();
                assert!(ok, "chat fixture matches neither direction");
            }
            FrameKind::Whisper => {
                let ok = f.payload::<protocol::WhisperPayload>().is_ok()
                    || f.payload::<protocol::WhisperOutPayload>().is_ok();
                assert!(ok, "whisper fixture matches neither direction");
            }
            FrameKind::ChatAck => {
                let _: protocol::ChatAckPayload = f.payload().unwrap();
            }
            FrameKind::ChatEdit => {
                let ok = f.payload::<protocol::ChatEditPayload>().is_ok()
                    || f.payload::<protocol::ChatEditOutPayload>().is_ok();
                assert!(ok, "chat-edit fixture matches neither direction");
            }
            FrameKind::ChatDelete => {
                let ok = f.payload::<protocol::ChatDeletePayload>().is_ok()
                    || f.payload::<protocol::ChatDeleteOutPayload>().is_ok();
                assert!(ok, "chat-delete fixture matches neither direction");
            }
            FrameKind::Reaction => {
                let ok = f.payload::<protocol::ReactionPayload>().is_ok()
                    || f.payload::<protocol::ReactionOutPayload>().is_ok();
                assert!(ok, "reaction fixture matches neither direction");
            }
            FrameKind::ChatSearch => {
                let _: protocol::ChatSearchPayload = f.payload().unwrap();
            }
            FrameKind::ChatSearchResults => {
                let _: protocol::ChatSearchResultsPayload = f.payload().unwrap();
            }
            FrameKind::History => {
                let _: protocol::HistoryRequestPayload = f.payload().unwrap();
            }
            FrameKind::HistoryPage => {
                let _: protocol::HistoryPagePayload = f.payload().unwrap();
            }
            FrameKind::DmThreads => {
                let ok = f.payload::<protocol::DmThreadsPayload>().is_ok()
                    || f.payload::<protocol::DmThreadsRequestPayload>().is_ok();
                assert!(ok, "dm-threads fixture matches neither direction");
            }
            FrameKind::DmHistory => {
                let _: protocol::DmHistoryRequestPayload = f.payload().unwrap();
            }
            FrameKind::DmHistoryPage => {
                let _: protocol::DmHistoryPagePayload = f.payload().unwrap();
            }
            FrameKind::Typing => {
                let ok = f.payload::<protocol::TypingPayload>().is_ok()
                    || f.payload::<protocol::TypingOutPayload>().is_ok();
                assert!(ok, "typing fixture matches neither direction");
            }
            FrameKind::Poke => {
                let ok = f.payload::<protocol::PokePayload>().is_ok()
                    || f.payload::<protocol::PokeOutPayload>().is_ok();
                assert!(ok, "poke fixture matches neither direction");
            }
            FrameKind::Claim | FrameKind::Release => {
                let _: protocol::ClaimPayload = f.payload().unwrap();
            }
            FrameKind::Claims => {
                let _: protocol::ClaimsPayload = f.payload().unwrap();
            }
            FrameKind::PodLock => {
                let _: protocol::PodLockPayload = f.payload().unwrap();
            }
            FrameKind::Knock => {
                let _: protocol::KnockPayload = f.payload().unwrap();
            }
            FrameKind::KnockOut => {
                let _: protocol::KnockOutPayload = f.payload().unwrap();
            }
            FrameKind::KnockResult => {
                let _: protocol::KnockResultPayload = f.payload().unwrap();
            }
            FrameKind::PodGuest => {
                let _: protocol::PodGuestPayload = f.payload().unwrap();
            }
            FrameKind::Offer | FrameKind::Answer | FrameKind::Ice => {
                let _: protocol::RelayPayload = f.payload().unwrap();
            }
            FrameKind::MediaState => {
                let _: protocol::MediaStatePayload = f.payload().unwrap();
            }
            FrameKind::Status => {
                let _: protocol::StatusPayload = f.payload().unwrap();
            }
            FrameKind::Stage => {
                let ok = f.payload::<protocol::StageActionPayload>().is_ok()
                    || f.payload::<protocol::StagePayload>().is_ok();
                assert!(ok, "stage fixture matches neither direction");
            }
            FrameKind::ShareRequest => {
                let _: protocol::ShareRequestPayload = f.payload().unwrap();
            }
            FrameKind::ShareEvent => {
                let _: protocol::ShareEventPayload = f.payload().unwrap();
            }
            FrameKind::Avatar => {
                let _: protocol::AvatarPayload = f.payload().unwrap();
            }
            FrameKind::Kick | FrameKind::Ban | FrameKind::Unban => {
                let _: protocol::ModPayload = f.payload().unwrap();
            }
            FrameKind::Bans => {
                let _: protocol::BansPayload = f.payload().unwrap();
            }
            FrameKind::Role => {
                let _: protocol::RolePayload = f.payload().unwrap();
            }
            FrameKind::Roles => {
                let _: protocol::RolesPayload = f.payload().unwrap();
            }
            FrameKind::ModAction => {
                let _: protocol::ModActionPayload = f.payload().unwrap();
            }
            FrameKind::Moderation => {
                let _: protocol::ModerationPayload = f.payload().unwrap();
            }
            FrameKind::SfuGrant => {
                let _: protocol::SfuGrantPayload = f.payload().unwrap();
            }
            FrameKind::PoseBatch => {
                let _: protocol::PoseBatchPayload = f.payload().unwrap();
            }
            FrameKind::Error => {
                let _: protocol::ErrorPayload = f.payload().unwrap();
            }
            FrameKind::MapUpdate => {
                let _: protocol::MapUpdatePayload = f.payload().unwrap();
            }
            FrameKind::PodDecorSet => {
                let _: protocol::PodDecorSetPayload = f.payload().unwrap();
            }
            FrameKind::PodDecorReset => {
                let _: protocol::PodDecorResetPayload = f.payload().unwrap();
            }
            FrameKind::PodDecor => {
                let _: protocol::PodDecorPayload = f.payload().unwrap();
            }
            FrameKind::PodDecorSync => {
                let _: protocol::PodDecorSyncPayload = f.payload().unwrap();
            }
            FrameKind::RosterSnapshot => {
                let _: protocol::RosterSnapshotPayload = f.payload().unwrap();
            }
            FrameKind::Draining => {
                let _: protocol::DrainingPayload = f.payload().unwrap();
            }
            FrameKind::Hb => {
                let _: protocol::HbPayload = f.payload().unwrap();
            }
        }
    }
}

/// A leaver/bannee emits a `presence` frame with `gone: true` to every other
/// participant — the client's only removal signal (the wire is delta-only).
#[tokio::test]
async fn leave_broadcasts_gone_presence_to_others() {
    let h = handle("gone");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 0, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(5);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // B leaves → A receives a gone presence for B
    h.leave_at(10, "p_b");
    let a_frames = out(&h, "p_a");
    let gone: Vec<protocol::PresencePayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .filter(|p| p.id == "p_b")
        .collect();
    assert_eq!(gone.len(), 1, "A gets exactly one removal frame for B");
    assert!(gone[0].gone, "the removal frame carries gone=true");

    // B is no longer a participant
    assert!(h.drain("p_b").is_none(), "B is gone from the world");
}

/// Banning an identity drops every live session AND emits the gone frame to
/// the remaining clients (ban teardown + presence removal in one pass).
#[tokio::test]
async fn ban_broadcasts_gone_presence() {
    let h = handle("gone-ban");
    let admin = sess("p_a", "Root", true);
    let victim = sess("p_b", "Bob", false);
    h.join_at(&admin, 0, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&victim, 0, HALL_B.0, HALL_B.1).unwrap();
    h.step_at(5);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        20,
        "p_a",
        frame(
            FrameKind::Ban,
            protocol::ModPayload {
                target: "p_b".into(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    let gone: Vec<protocol::PresencePayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| f.payload::<protocol::PresencePayload>().unwrap())
        .filter(|p| p.gone && p.id == "p_b")
        .collect();
    assert_eq!(gone.len(), 1, "A receives the gone frame for the bannee");
    assert!(h.drain("p_b").is_none(), "bannee session terminated");
}

#[tokio::test]
async fn avatar_style_persists_on_account_and_restores_on_rejoin() {
    let h = handle("stylepersist");
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let accounts = voffice_server::accounts::AccountStore::from_db(db.clone());
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();
    let a = sess("p_a", "Alice", false);
    let welcome = h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    assert_eq!(welcome.style, "megaman-x", "new account gets default look");
    h.set_now(150);
    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Avatar,
            protocol::AvatarPayload {
                style: "c1abc".into(),
                hue: hue_of("Alice"),
            },
        ),
    );
    h.flush().await;
    let row = db.get_account("alice").unwrap().unwrap();
    assert_eq!(row.look_version, 1);
    let look: serde_json::Value = serde_json::from_str(&row.look_json).unwrap();
    assert_eq!(look["style"], "c1abc");

    // simulated restart/new connection restores the saved look from SQLite
    let cfg2 = h.cfg.clone();
    let map = Arc::new(map::load_and_audit(&cfg2.map_file).unwrap());
    let h2 = Arc::new(SpaceHandle::new(
        cfg2.clone(),
        map,
        voffice_server::session::Store::new(),
        vec![],
        vec![],
    ));
    let a2 = sess("p_a2", "Alice", false);
    let welcome2 = h2.join_at(&a2, 100, HALL_A.0, HALL_A.1).unwrap();
    assert_eq!(welcome2.style, "c1abc", "account look survives rejoin");
}

// --- 100-CCU capacity ------------------------------------------------------

#[tokio::test]
async fn capacity_admits_100_ccu_with_headroom_and_refuses_overflow() {
    let h = handle("ccu100");
    for i in 0..100 {
        let s = sess(&format!("p{i:03}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, HALL_A.0, HALL_A.1)
            .unwrap_or_else(|e| panic!("participant {i} refused at 100 CCU: {e}"));
    }
    assert_eq!(h.participant_count(), 100, "100-CCU target admitted");
    for i in 100..128 {
        let s = sess(&format!("p{i:03}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, HALL_A.0, HALL_A.1)
            .unwrap_or_else(|e| panic!("headroom participant {i} refused: {e}"));
    }
    assert_eq!(h.participant_count(), 128, "capacity raised to 128");
    let overflow = sess("p_overflow", "Overflow", false);
    assert_eq!(
        h.join_at(&overflow, 1000, HALL_A.0, HALL_A.1).unwrap_err(),
        "space_full"
    );
    // A returning account at capacity replaces its own seat through the
    // claimed-generation path instead of being refused as overflow.
    let rejoin = sess("p000", "User0", false);
    let lease = h.reserve_ws_socket("p000").unwrap();
    let (_att, _) = lease
        .claim_join()
        .join_with_caps(&rejoin, HALL_B.0, HALL_B.1, JoinCapabilities::default())
        .expect("existing account can reclaim its own seat at capacity");
    assert_eq!(
        h.participant_count(),
        128,
        "rejoin does not exceed or drop below the cap"
    );
    let continuation = sess("p_new_full", "Newcomer", false);
    assert_eq!(
        h.join_at(&continuation, 1000, HALL_A.0, HALL_A.1)
            .unwrap_err(),
        "space_full"
    );
    assert_eq!(
        h.metrics
            .joins_total
            .load(std::sync::atomic::Ordering::Relaxed),
        129
    );
}

#[tokio::test]
async fn large_room_over_10_enters_listen_only_stage_then_rejoins_as_active() {
    let h = handle("stage");
    h.set_sfu_for_test(Some(test_sfu_config()));
    let root = h.cfg.map_file.clone();
    let doc = map::load_and_audit(&root).unwrap();
    let spots = free_spots_in_room(&doc, "large1", 11);
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&format!("p{i:02}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);
    let all: Vec<&str> = (0..11)
        .map(|i| Box::leak(format!("p{i:02}").into_boxed_str()) as &str)
        .collect();
    let frames_by_id: std::collections::HashMap<String, Vec<Frame>> =
        all.iter().map(|id| (id.to_string(), out(&h, id))).collect();
    let settled: std::collections::HashMap<String, std::collections::HashSet<String>> =
        frames_by_id
            .iter()
            .map(|(id, frames)| (id.clone(), settled_scope(frames).unwrap_or_default()))
            .collect();
    // deterministic earliest speakers, everyone else listen-only; the
    // SFU-backed cohort routes stage media through LiveKit so the mesh scope
    // stays empty for both speakers and listeners.
    let speaker_scope = latest_scope(&frames_by_id["p00"]);
    assert_eq!(speaker_scope.role, "speaker");
    assert!(!speaker_scope.listen_only);
    assert!(settled["p00"].is_empty());
    let listener_scope = latest_scope(&frames_by_id["p10"]);
    assert_eq!(listener_scope.role, "listener");
    assert!(listener_scope.listen_only);
    assert!(settled["p10"].is_empty(), "listeners have no two-way scope");
    assert!(settled.iter().all(|(_, s)| s.len() <= 9), "all scopes ≤10");

    // dropping from 11 to 10 exits stage mode; remaining listeners rejoin active voice
    h.set_now(1200);
    h.leave_at(1300, "p10");
    h.step_at(1400);
    let after = out(&h, "p03");
    let active = latest_scope(&after);
    assert_eq!(active.role, "active");
    assert!(!active.listen_only);
    let scope = settled_scope(&after).unwrap();
    assert_eq!(scope.len(), 9, "10-member all-hands active scope");
}

#[tokio::test]
async fn floor_huddle_partition_never_exceeds_10_and_is_mutual() {
    let h = handle("huddle10");
    let ids: Vec<String> = (0..12).map(|i| format!("h{i:02}")).collect();
    for (i, id) in ids.iter().enumerate() {
        let s = sess(id, &format!("Huddle{i}"), false);
        h.join_at(&s, 1000, HALL_A.0 + (i as f64 % 2.0) * 3.0, HALL_A.1)
            .unwrap();
    }
    h.step_at(1100);
    let mut by_id: std::collections::HashMap<String, std::collections::HashSet<String>> =
        std::collections::HashMap::new();
    for id in &ids {
        let frames = out(&h, id);
        if let Some(scope) = settled_scope(&frames) {
            by_id.insert(id.clone(), scope);
        }
    }
    assert_eq!(
        by_id.len(),
        ids.len(),
        "every floor member assigned a scope"
    );
    for (id, partners) in &by_id {
        assert!(partners.len() <= 9, "scope partners ≤9 for {id}");
        assert!(!partners.contains(id));
        for p in partners {
            assert!(by_id[p].contains(id), "partner relation mutual {id}<->{p}");
        }
    }
}

#[tokio::test]
async fn mesh_only_large_room_over_ten_partitions_into_bounded_huddles() {
    let h = handle("large-mesh-huddle");
    let doc = map::load_and_audit(&h.cfg.map_file).unwrap();
    let spots = free_spots_in_room(&doc, "large1", 40);
    let ids: Vec<String> = (0..40).map(|i| format!("p{i:02}")).collect();
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&ids[i], &format!("User{i:02}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);
    let mut by_id: std::collections::HashMap<String, std::collections::HashSet<String>> =
        std::collections::HashMap::new();
    for id in &ids {
        let frames = out(&h, id);
        assert!(
            frames.iter().all(|f| f.kind != FrameKind::Stage),
            "mesh-only large room must not form a silent listen-only stage"
        );
        let scope = latest_scope(&frames);
        assert_eq!(scope.role, "active");
        assert!(!scope.listen_only);
        assert!(settled_scope(&frames).is_some());
        by_id.insert(id.clone(), settled_scope(&frames).unwrap_or_default());
    }
    for (id, partners) in &by_id {
        assert!(partners.len() <= 9, "scope partners ≤9 for {id}");
        assert!(!partners.contains(id));
        for p in partners {
            assert!(by_id[p].contains(id), "partner relation mutual {id}<->{p}");
        }
    }
}

#[tokio::test]
async fn pose_batch_compacts_walking_for_capable_clients_and_legacy_keeps_presence() {
    let h = handle("pose-batch");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    let d = sess("p_d", "Dan", false);
    let caps = JoinCapabilities {
        pose_batch: true,
        ..Default::default()
    };
    h.join_at_with_caps(&a, 100, HALL_A.0, HALL_A.1, caps)
        .unwrap();
    h.join_at_with_caps(&b, 100, HALL_A.0, HALL_A.1, caps)
        .unwrap();
    h.join_at_with_caps(&c, 100, HALL_A.0, HALL_A.1, caps)
        .unwrap();
    h.join_at(&d, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let c_initial = out(&h, "p_c");
    let uid_of = |id: &str| -> u64 {
        c_initial
            .iter()
            .filter(|f| f.kind == FrameKind::Presence)
            .filter_map(|f| f.payload::<PresencePayload>().ok())
            .find(|p| p.id == id)
            .map(|p| p.uid)
            .expect("initial presence snapshot carries the peer alias")
    };
    let (uid_a, uid_b) = (uid_of("p_a"), uid_of("p_b"));
    assert!(uid_a > 0 && uid_b > 0 && uid_a != uid_b);
    for id in ["p_a", "p_b", "p_d"] {
        let _ = out(&h, id);
    }

    // Two movers in the same tick: the capable recipient gets ONE pose-batch
    // with both compact quantised poses; the legacy recipient gets the full
    // presence frames it knows how to parse.
    h.set_now(200);
    h.handle_at(200, "p_a", mv(HALL_A.0 + 0.567, HALL_A.1));
    h.handle_at(200, "p_b", mv(HALL_A.0 + 0.234, HALL_A.1));
    h.step_at(250);
    let c_frames = out(&h, "p_c");
    let batches: Vec<PoseBatchPayload> = c_frames
        .iter()
        .filter(|f| f.kind == FrameKind::PoseBatch)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(batches.len(), 1, "one batch per capable recipient per tick");
    assert_eq!(batches[0].poses.len(), 2);
    assert!(
        c_frames.iter().all(|f| f.kind != FrameKind::Presence),
        "movement-only updates must not rebuild full presence for capable clients"
    );
    let pose_a = batches[0].poses.iter().find(|p| p.u == uid_a).unwrap();
    assert!((pose_a.x - (HALL_A.0 + 0.57)).abs() < 1e-9);
    assert_eq!(pose_a.d, 1);
    assert!(!pose_a.r);
    let pose_b = batches[0].poses.iter().find(|p| p.u == uid_b).unwrap();
    assert!((pose_b.x - (HALL_A.0 + 0.23)).abs() < 1e-9);

    // Movers receive each other's poses but never their own.
    let a_frames = out(&h, "p_a");
    let a_poses: Vec<PoseBatchPayload> = a_frames
        .iter()
        .filter(|f| f.kind == FrameKind::PoseBatch)
        .map(|f| f.payload().unwrap())
        .collect();
    assert_eq!(a_poses.len(), 1);
    assert_eq!(a_poses[0].poses.len(), 1);
    assert_eq!(a_poses[0].poses[0].u, uid_b);

    let d_frames = out(&h, "p_d");
    assert!(
        d_frames.iter().all(|f| f.kind != FrameKind::PoseBatch),
        "a legacy join does not advertise pose-batch and keeps legacy frames"
    );
    let mut d_presence_ids: Vec<String> = d_frames
        .iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .filter_map(|f| f.payload::<PresencePayload>().ok())
        .filter(|p| !p.gone)
        .map(|p| p.id)
        .collect();
    d_presence_ids.sort();
    assert_eq!(d_presence_ids, vec!["p_a".to_string(), "p_b".to_string()]);

    // Non-movement state still travels as full presence to capable clients in
    // the same tick when the state signature changes.
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::Status,
            StatusPayload {
                status: PresenceStatus::Busy,
                text: "focus".into(),
            },
        ),
    );
    h.step_at(350);
    let c_state = out(&h, "p_c");
    let status_frame = c_state
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Presence)
                .then(|| f.payload::<PresencePayload>().ok())
                .flatten()
                .filter(|p| p.id == "p_a")
        })
        .expect("metadata update still broadcasts full presence");
    assert_eq!(status_frame.uid, uid_a);
    assert_eq!(status_frame.status, PresenceStatus::Busy);
    assert_eq!(status_frame.status_text, "focus");
    assert!(c_state.iter().all(|f| f.kind != FrameKind::PoseBatch));
}

#[tokio::test]
async fn one_presenter_per_voice_scope_and_scope_leave_releases_it() {
    let h = handle("presenter");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    h.join_at(&c, 100, HALL_C.0, HALL_C.1).unwrap();
    h.step_at(200);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    // A starts sharing; B (same scope) is refused
    h.set_now(300);
    h.handle_at(
        350,
        "p_a",
        frame(
            FrameKind::MediaState,
            protocol::MediaStatePayload {
                mic: false,
                share: true,
            },
        ),
    );
    h.set_now(400);
    h.handle_at(
        450,
        "p_b",
        frame(
            FrameKind::MediaState,
            protocol::MediaStatePayload {
                mic: false,
                share: true,
            },
        ),
    );
    let b_errors = error_codes(&out(&h, "p_b"));
    assert!(
        b_errors.contains(&"presenter_taken".to_string()),
        "second presenter refused: {b_errors:?}"
    );
    let b_scope = out(&h, "p_b");
    assert!(
        !b_scope
            .iter()
            .any(|f| f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>().unwrap().share),
        "refused B does not broadcast share state"
    );

    // C is out of scope (isolated open floor): server refuses the share and
    // keeps the row inactive rather than accepting a presenter-less scope.
    h.handle_at(
        450,
        "p_c",
        frame(
            FrameKind::MediaState,
            protocol::MediaStatePayload {
                mic: false,
                share: true,
            },
        ),
    );
    let c_errors = error_codes(&out(&h, "p_c"));
    assert!(
        c_errors.contains(&"not_in_scope".to_string()),
        "out-of-scope share refused: {c_errors:?}"
    );
    assert!(!c_errors.contains(&"presenter_taken".to_string()));

    // A stops sharing → B may now present
    h.handle_at(
        500,
        "p_a",
        frame(
            FrameKind::MediaState,
            protocol::MediaStatePayload {
                mic: false,
                share: false,
            },
        ),
    );
    h.handle_at(
        550,
        "p_b",
        frame(
            FrameKind::MediaState,
            protocol::MediaStatePayload {
                mic: false,
                share: true,
            },
        ),
    );
    assert!(!error_codes(&out(&h, "p_b")).contains(&"presenter_taken".to_string()));
}

// --- logical Regions: open café floor + wall-less red-box areas -------------

#[tokio::test]
async fn coffee_is_open_floor_while_wall_less_open_regions_form_scope_cohorts() {
    let h = handle("open_regions");
    let floor_a = sess("p_floor_a", "Floor A", false);
    let floor_b = sess("p_floor_b", "Floor B", false);
    let bar_a = sess("p_bar_a", "Bar A", false);
    let bar_b = sess("p_bar_b", "Bar B", false);
    // 60px apart on café circulation outside every red-box open Region.
    h.join_at(&floor_a, 100, 2760.0, 900.0).unwrap();
    h.join_at(&floor_b, 100, 2820.0, 900.0).unwrap();
    // 22px apart inside the Espresso Bar open Region (no walls, no door).
    h.join_at(&bar_a, 100, 2500.0, 300.0).unwrap();
    h.join_at(&bar_b, 100, 2520.0, 310.0).unwrap();
    h.step_at(160);
    let frames_floor_a = out(&h, "p_floor_a");
    let frames_floor_b = out(&h, "p_floor_b");
    let frames_bar_a = out(&h, "p_bar_a");
    let frames_bar_b = out(&h, "p_bar_b");

    let last_scope = |frames: &[Frame]| -> Option<ScopePayload> {
        frames
            .iter()
            .rev()
            .find(|f| f.kind == FrameKind::Scope)
            .and_then(|f| f.payload::<ScopePayload>().ok())
    };
    let fa = last_scope(&frames_floor_a).expect("floor A scope");
    let fb = last_scope(&frames_floor_b).expect("floor B scope");
    let ba = last_scope(&frames_bar_a).expect("bar A scope");
    let bb = last_scope(&frames_bar_b).expect("bar B scope");

    // Café circulation behaves as open floor: linked floor cohort, no region.
    assert_eq!(fa.region, None, "café circulation is open floor");
    assert_eq!(fb.region, None);
    assert!(
        fa.joined.contains(&"p_floor_b".to_string())
            || fb.joined.contains(&"p_floor_a".to_string()),
        "café floor neighbours are joined in the same floor scope"
    );
    // The Espresso Bar is a logical wall-less Region cohort with its own scope region.
    assert_eq!(ba.region.as_deref(), Some("coffee_bar"));
    assert_eq!(bb.region.as_deref(), Some("coffee_bar"));

    // Accumulate every scope delta to reconstruct memberships.
    let all_for = |frames: &[Frame]| -> std::collections::HashSet<String> {
        frames
            .iter()
            .filter(|f| f.kind == FrameKind::Scope)
            .filter_map(|f| f.payload::<ScopePayload>().ok())
            .flat_map(|s| s.joined)
            .collect()
    };
    let floor_a_mates = all_for(&frames_floor_a);
    let floor_b_mates = all_for(&frames_floor_b);
    let bar_a_mates = all_for(&frames_bar_a);
    let bar_b_mates = all_for(&frames_bar_b);
    assert!(
        floor_a_mates.contains("p_floor_b") || floor_b_mates.contains("p_floor_a"),
        "café floor neighbours link as a floor cohort"
    );
    assert!(
        bar_a_mates.contains("p_bar_b") || bar_b_mates.contains("p_bar_a"),
        "open-region peers share a region cohort"
    );
    // Cohort boundaries are hard: floor peers are not in the bar scope and vice versa.
    assert!(!floor_a_mates.contains("p_bar_a") && !floor_a_mates.contains("p_bar_b"));
    assert!(!floor_b_mates.contains("p_bar_a") && !floor_b_mates.contains("p_bar_b"));
    assert!(!bar_a_mates.contains("p_floor_a") && !bar_a_mates.contains("p_floor_b"));
    assert!(!bar_b_mates.contains("p_floor_a") && !bar_b_mates.contains("p_floor_b"));
}

#[tokio::test]
async fn claims_identity_is_personalized_by_username_for_duplicate_display_names() {
    let h = handle("claim-mine");
    let mut a = sess("p_a", "Maya", false);
    a.username = "alice".into();
    let mut b = sess("p_b", "Maya", false);
    b.username = "bob".into();
    let welcome_a = h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    let welcome_b = h.join_at(&b, 100, 160.0, 370.0).unwrap();
    assert_eq!(welcome_a.mine, None, "no claim yet");
    assert_eq!(welcome_b.mine, None);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    let mine_of = |frames: &[Frame]| -> Option<Option<String>> {
        frames
            .iter()
            .rev()
            .find(|f| f.kind == FrameKind::Claims)
            .map(|f| f.payload::<protocol::ClaimsPayload>().unwrap().mine)
    };
    assert_eq!(
        mine_of(&out(&h, "p_a")),
        Some(Some("pod1".into())),
        "owner receives their own claim id"
    );
    assert_eq!(
        mine_of(&out(&h, "p_b")),
        Some(None),
        "duplicate display-name peer must not inherit the claim"
    );
    // Reconnect welcome is username-personalized too.
    let welcome_a2 = h.join_at(&a, 300, POD1.0, POD1.1).unwrap();
    let welcome_b2 = h.join_at(&b, 300, 160.0, 370.0).unwrap();
    assert_eq!(welcome_a2.mine, Some("pod1".into()));
    assert_eq!(welcome_b2.mine, None);
}

// --- websocket registry + post-merge presenter arbitration ----------------

#[tokio::test]
async fn ws_registry_caps_per_session_and_supersedes_older_duplicate_join() {
    let h = handle("ws-registry");
    let mut leases = Vec::new();
    for _ in 0..MAX_WS_PER_SESSION {
        leases.push(h.reserve_ws_socket("sess-1").expect("within cap"));
    }
    assert!(
        h.reserve_ws_socket("sess-1").is_none(),
        "fifth socket for one session refused"
    );
    // Another session is independent.
    let other = h.reserve_ws_socket("sess-2").expect("other session");
    drop(other);
    // Dropping a lease reopens the slot.
    leases.pop();
    assert!(h.reserve_ws_socket("sess-1").is_some());

    // Duplicate tabs: confirming a newer join supersedes the active owner and
    // signals its pump; claiming a candidate alone must not.
    let mut dup = sess("sess-1", "Dup User", false);
    dup.username = "dup".into();
    let lease_dup = leases[0].claim_join();
    let (att1, _) = lease_dup
        .join_with_caps(&dup, HALL_A.0, HALL_A.1, JoinCapabilities::default())
        .unwrap();
    assert!(!att1.is_replaced());
    let claim2 = leases[1].claim_join();
    assert!(
        !att1.is_replaced(),
        "pending candidate must not stop the healthy active owner before it joins"
    );
    let (att2, _) = claim2
        .join_with_caps(&dup, HALL_A.0, HALL_A.1, JoinCapabilities::default())
        .unwrap();
    assert!(
        att1.is_replaced(),
        "confirmed replacement signals old owner"
    );
    assert!(!att1.detach(), "superseded duplicate must not own teardown");
    assert_eq!(h.participant_count(), 1, "one active Avatar per account");

    // Two overlapping claims: the newer wins; the older stale join must not
    // replace the newer participant or take over teardown.
    let claim3 = leases[0].claim_join();
    let claim4 = leases[1].claim_join();
    let (att4, _) = claim4
        .join_with_caps(&dup, HALL_A.0, HALL_A.1, JoinCapabilities::default())
        .unwrap();
    assert!(!att4.is_replaced());
    assert!(att2.is_replaced());
    assert!(!att2.detach());
    assert_eq!(
        claim3
            .join_with_caps(&dup, HALL_B.0, HALL_B.1, JoinCapabilities::default())
            .err()
            .unwrap(),
        JoinClaimError::Superseded,
        "stale generation is rejected before reaching the actor"
    );
    assert_eq!(
        h.participant_count(),
        1,
        "newer participant survives stale join"
    );
    assert!(att4.detach(), "current owner generation owns teardown");

    // A refused pre-actor candidate must leave the active owner untouched and
    // its stop channel unsignaled.
    let mut active_session = dup.clone();
    active_session.id = "sess-2".into();
    active_session.username = "dup".into();
    let lease_s2_a = h.reserve_ws_socket("sess-2").unwrap();
    let lease_s2_b = h.reserve_ws_socket("sess-2").unwrap();
    let (att_active, _) = lease_s2_a
        .claim_join()
        .join_with_caps(
            &active_session,
            HALL_A.0,
            HALL_A.1,
            JoinCapabilities::default(),
        )
        .unwrap();
    let mut refused = active_session.clone();
    refused.username = "guest:missing-pass:nonce".into();
    assert!(lease_s2_b
        .claim_join()
        .join_with_caps(&refused, HALL_A.0, HALL_A.1, JoinCapabilities::default())
        .is_err());
    assert!(
        !att_active.is_replaced(),
        "failed replacement must not signal the active owner"
    );
    assert_eq!(
        h.participant_count(),
        1,
        "active participant remains joined"
    );
    assert!(att_active.detach());

    // Same cookie rejoining replaces its own participant row.
    let mut s = sess("p_dup", "Dup User", false);
    s.username = "dup".into();
    h.join_at(&s, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&s, 200, HALL_B.0, HALL_B.1).unwrap();
    assert_eq!(h.participant_count(), 1, "one active Avatar per account");
}

#[tokio::test]
async fn ws_owners_teardown_is_generation_fenced_against_replacement() {
    let h = handle("ws-finish-fenced");
    let mut s = sess("sess-fenced", "Frank", false);
    s.username = "frank".into();
    let lease1 = h.reserve_ws_socket("sess-fenced").unwrap();
    let lease2 = h.reserve_ws_socket("sess-fenced").unwrap();
    let (att1, _) = lease1
        .claim_join()
        .join_with_caps(&s, HALL_A.0, HALL_A.1, JoinCapabilities::default())
        .unwrap();
    let _ = out(&h, "sess-fenced");

    let (att2, _) = lease2
        .claim_join()
        .join_with_caps(&s, HALL_B.0, HALL_B.1, JoinCapabilities::default())
        .unwrap();
    assert!(
        att1.is_replaced(),
        "replacement signals the old active owner"
    );
    assert_eq!(h.participant_count(), 1);

    // The old owner's teardown must not remove the replacement row.
    assert!(!att1.detach_at(200));
    assert_eq!(h.participant_count(), 1);
    assert!(
        att2.drain_outbox().is_some(),
        "replacement outbox stays open"
    );

    // The current owner tears down its own generation atomically.
    assert!(att2.detach_at(300));
    assert_eq!(h.participant_count(), 0);
    assert!(h.drain("sess-fenced").is_none());
}

#[tokio::test]
async fn refused_same_account_replacement_preserves_active_participant() {
    let h = handle("same-account-refused");
    let active_session = sess("active", "Dana", false);
    let lease1 = h.reserve_ws_socket("active").unwrap();
    let lease2 = h.reserve_ws_socket("active").unwrap();
    let (att_active, _) = lease1
        .claim_join()
        .join_with_caps(
            &active_session,
            HALL_A.0,
            HALL_A.1,
            JoinCapabilities::default(),
        )
        .unwrap();
    let _ = out(&h, "active");

    // Ban the account while its avatar is still live, then attempt a
    // same-account claimed replacement that fails inside the actor join.
    h.seed_ban("dana");
    assert_eq!(
        lease2
            .claim_join()
            .join_with_caps(
                &active_session,
                HALL_B.0,
                HALL_B.1,
                JoinCapabilities::default(),
            )
            .err()
            .unwrap(),
        JoinClaimError::Refused("banned".into())
    );
    assert!(
        !att_active.is_replaced(),
        "failed same-account replacement must not signal the active owner"
    );
    assert_eq!(
        h.participant_count(),
        1,
        "active participant remains joined"
    );
    assert!(
        h.directory_presence_flags().0.contains("dana"),
        "active username remains online"
    );
    assert!(
        att_active.drain_outbox().is_some(),
        "active outbox stays open after refused replacement"
    );
    assert!(att_active.detach());
}

#[tokio::test]
async fn scope_merge_allows_and_caps_multi_presenter_stage() {
    let h = handle("presenter-merge");
    let a1 = sess("p_a1", "Alice", false);
    let a2 = sess("p_a2", "Aiden", false);
    let b1 = sess("p_b1", "Bob", false);
    let b2 = sess("p_b2", "Bea", false);
    // Group 1: a1/a2 linked 10px apart in the open north hall; Group 2: b1/b2
    // linked 20px apart 145px away (independent before the merge).
    h.join_at(&a1, 100, 1230.0, 498.0).unwrap();
    h.join_at(&a2, 100, 1240.0, 498.0).unwrap();
    h.join_at(&b1, 100, 1395.0, 498.0).unwrap();
    h.join_at(&b2, 100, 1415.0, 498.0).unwrap();
    h.step_at(150);
    for id in ["p_a1", "p_a2", "p_b1", "p_b2"] {
        let _ = out(&h, id);
    }
    let share = |id: &str, on: bool| {
        h.handle_at(
            250,
            id,
            frame(
                FrameKind::MediaState,
                MediaStatePayload {
                    mic: false,
                    share: on,
                },
            ),
        );
    };
    // Independent voice scopes each allow one presenter.
    share("p_a1", true);
    share("p_b1", true);
    for id in ["p_a1", "p_a2", "p_b1"] {
        let _ = out(&h, id);
    }
    assert_eq!(h.sharing_ids(), vec!["p_a1", "p_b1"]);

    // a1 walks within 95px of b1 → floor cohorts merge into one voice scope.
    h.handle_at(1000, "p_a1", mv(1300.0, 498.0));
    h.step_at(1050);
    // Single-presenter rule: retain the lexicographically smallest
    // id (p_a1) and clear p_b1 with presenter_taken.
    assert_eq!(
        h.sharing_ids(),
        vec!["p_a1"],
        "scope merge keeps exactly one deterministic presenter"
    );
    let b1_frames = out(&h, "p_b1");
    assert!(
        error_codes(&b1_frames).contains(&"presenter_taken".to_string()),
        "cleared presenter notified: {:?}",
        error_codes(&b1_frames)
    );
    let a1_frames = out(&h, "p_a1");
    assert!(
        a1_frames.iter().any(|f| f.kind == FrameKind::Presence
            && f.payload::<PresencePayload>().unwrap().id == "p_b1"
            && !f.payload::<PresencePayload>().unwrap().share),
        "peers observe the merged scope's over-cap share cleared"
    );
}

#[tokio::test]
async fn out_of_scope_media_state_is_rejected_server_side() {
    let h = handle("media-out-of-scope");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    // A isolated on the open floor at HALL_C (no Region, no floor link);
    // B far away at HALL_A is only an observer.
    h.join_at(&a, 100, HALL_C.0, HALL_C.1).unwrap();
    h.join_at(&b, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // mic-only, share-only and both are all refused with a typed error.
    for (mic, share) in [(true, false), (false, true), (true, true)] {
        h.set_now(300);
        h.handle_at(
            350,
            "p_a",
            frame(FrameKind::MediaState, MediaStatePayload { mic, share }),
        );
        let errors = error_codes(&out(&h, "p_a"));
        assert!(
            errors.contains(&"not_in_scope".to_string()),
            "out-of-scope mic={mic} share={share} refused: {errors:?}"
        );
    }
    h.step_at(500);
    let observed = out(&h, "p_b");
    assert!(
        !observed.iter().any(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a" && (p.mic || p.share))
                    .unwrap_or(false)
        }),
        "rejected media state never reaches peers' presence"
    );

    // Clearing (false,false) is accepted and is not treated as a violation.
    h.handle_at(
        700,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: false,
                share: false,
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).is_empty());
}

#[tokio::test]
async fn leaving_voice_scope_auto_clears_live_media_presence() {
    let h = handle("media-scope-leave");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    // A starts inside pod1 (a solo named Region is a voice scope); B waits far
    // away on the open floor as an observer of A's presence.
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, HALL_C.0, HALL_C.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    h.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: true,
            },
        ),
    );
    assert!(
        error_codes(&out(&h, "p_a")).is_empty(),
        "solo Region may arm"
    );
    h.step_at(250);
    let b_frames = out(&h, "p_b");
    assert!(
        b_frames.iter().any(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a" && p.mic && p.share)
                    .unwrap_or(false)
        }),
        "linked presence shows the in-Region mic/share"
    );

    // Walk out of pod1's east door onto the open floor (no link with B).
    h.handle_at(600, "p_a", mv(230.0, 324.0)); // inside pod1, aligned with door
    h.handle_at(900, "p_a", mv(300.0, 324.0)); // through the door, open corridor
    h.step_at(950);
    let a_frames = out(&h, "p_a");
    let a_errors = error_codes(&a_frames);
    assert!(
        a_errors.contains(&"not_in_scope".to_string()),
        "scope leave clears + notifies: {a_errors:?}"
    );
    let b_after = out(&h, "p_b");
    assert!(
        b_after.iter().any(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a" && !p.mic && !p.share)
                    .unwrap_or(false)
        }),
        "peers receive the auto-cleared presence"
    );

    // A later out-of-scope publish attempt is refused too.
    h.handle_at(
        1200,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: true,
                share: false,
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).contains(&"not_in_scope".to_string()));
}

// -- chat polish: edit/delete, reactions, search, attachments --------

fn epoch_ms_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn png_bytes(w: u32, h: u32) -> Vec<u8> {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    b.extend_from_slice(&[0, 0, 0, 13]);
    b.extend_from_slice(b"IHDR");
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&h.to_be_bytes());
    b.extend_from_slice(&[8, 6, 0, 0, 0]);
    b
}

#[tokio::test]
async fn chat_edit_delete_and_reactions_enforce_authorship_scope_and_persistence() {
    let h = handle("chat-polish");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&c, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    // Region note inside pod1 reaches B with author handle + empty metadata.
    h.handle_at(
        1000,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "hello team".into(),
                id: "r1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    let out_note = b_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Chat).then(|| f.payload::<protocol::ChatOutPayload>().unwrap())
        })
        .expect("B receives region note");
    assert_eq!(out_note.username, "alice");
    assert_eq!(out_note.edited_ts, 0);
    assert!(out_note.reactions.is_empty());
    assert!(out_note.attachment.is_none());
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_c");

    // Non-author cannot edit or delete.
    h.handle_at(
        2000,
        "p_b",
        frame(
            FrameKind::ChatEdit,
            protocol::ChatEditPayload {
                id: "r1".into(),
                text: "hijacked".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);
    h.handle_at(
        2100,
        "p_b",
        frame(
            FrameKind::ChatDelete,
            protocol::ChatDeletePayload { id: "r1".into() },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["forbidden"]);

    // Author edit broadcasts to the room audience including the author.
    h.handle_at(
        3000,
        "p_a",
        frame(
            FrameKind::ChatEdit,
            protocol::ChatEditPayload {
                id: "r1".into(),
                text: "hello edited".into(),
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    let b_frames = out(&h, "p_b");
    let edit_a = a_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatEdit)
                .then(|| f.payload::<protocol::ChatEditOutPayload>().unwrap())
        })
        .expect("author receives edit echo");
    let edit_b = b_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatEdit)
                .then(|| f.payload::<protocol::ChatEditOutPayload>().unwrap())
        })
        .expect("peer receives edit");
    assert_eq!(edit_a.text, "hello edited");
    assert_eq!(edit_b.room, "pod1");
    assert!(edit_b.edited_ts > 0);
    let _ = out(&h, "p_c");

    // Author can clear text only on an attachment note; plain note refuses.
    h.handle_at(
        4000,
        "p_a",
        frame(
            FrameKind::ChatEdit,
            protocol::ChatEditPayload {
                id: "r1".into(),
                text: "   ".into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["bad_frame"]);
    h.handle_at(
        5000,
        "p_a",
        frame(
            FrameKind::ChatEdit,
            protocol::ChatEditPayload {
                id: "r1".into(),
                text: "not allowed".into(),
            },
        ),
    );
    // (still accepted; keep rate clean) — next restore proper edit for clarity.
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    // Reactions: B toggles 👍 on, idempotent re-add, then off.
    h.handle_at(
        6000,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
    );
    let a_frames = out(&h, "p_a");
    let b_frames = out(&h, "p_b");
    let react_a = a_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Reaction)
                .then(|| f.payload::<protocol::ReactionOutPayload>().unwrap())
        })
        .expect("A sees B reaction");
    assert_eq!(
        (react_a.count, react_a.from.as_str(), react_a.add),
        (1, "p_b", true)
    );
    let react_b = b_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Reaction)
                .then(|| f.payload::<protocol::ReactionOutPayload>().unwrap())
        })
        .expect("reactor gets echo to flip mine");
    assert_eq!(react_b.count, 1);
    h.handle_at(
        6100,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
    );
    let b_frames = out(&h, "p_b");
    let react_dup = b_frames
        .iter()
        .find_map(|f| {
            (f.kind == FrameKind::Reaction)
                .then(|| f.payload::<protocol::ReactionOutPayload>().unwrap())
        })
        .unwrap();
    assert_eq!(react_dup.count, 1, "duplicate add is idempotent");
    let _ = out(&h, "p_a");

    // Invalid emoji and out-of-scope reactors are refused.
    h.handle_at(
        6200,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "💀".into(),
                add: true,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["bad_frame"]);
    h.handle_at(
        6300,
        "p_c",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_c")), vec!["unknown_target"]);

    // Region history requests are refused; inspect the RAM
    // session through the latecomer catch-up HistoryPage instead. A new room
    // entrant sees the edited text + viewer-personalized reaction.
    let peek = sess("p_peek", "Peek", false);
    h.join_at(&peek, 7000, POD1.0, POD1.1).unwrap();
    let peek_frames = out(&h, "p_peek");
    let page = peek_frames
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .find_map(|f| {
            let p = f.payload::<HistoryPagePayload>().unwrap();
            (p.channel == ChatKind::Region).then_some(p)
        })
        .expect("new entrant gets RAM Region catch-up page");
    assert_eq!(page.room, "pod1");
    let item = &page.items[0];
    assert_eq!(item.text, "not allowed");
    assert!(item.edited_ts > 0);
    assert_eq!(item.username, "alice");
    assert_eq!(item.reactions.len(), 1);
    assert_eq!(
        (
            item.reactions[0].emoji.as_str(),
            item.reactions[0].count,
            item.reactions[0].mine
        ),
        ("👍", 1, false),
        "viewer-personalized mine for Peek"
    );
    h.leave_at(7010, "p_peek");
    let _ = out(&h, "p_a");

    // Remove reaction (idempotent) persists count 0.
    h.handle_at(
        7100,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "👍".into(),
                add: false,
            },
        ),
    );
    let react_off = out(&h, "p_b")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::Reaction)
                .then(|| f.payload::<protocol::ReactionOutPayload>().unwrap())
        })
        .unwrap();
    assert_eq!((react_off.add, react_off.count), (false, 0));
    let _ = out(&h, "p_a");
    let peek2 = sess("p_peek2", "Peek2", false);
    h.join_at(&peek2, 7200, POD1.0, POD1.1).unwrap();
    let page = out(&h, "p_peek2")
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .filter_map(|f| f.payload::<HistoryPagePayload>().ok())
        .find(|p| p.channel == ChatKind::Region)
        .expect("second catch-up page");
    assert!(page.items[0].reactions.is_empty());
    h.leave_at(7210, "p_peek2");

    // Delete removes the live note + persisted row for the whole audience.
    h.handle_at(
        8000,
        "p_a",
        frame(
            FrameKind::ChatDelete,
            protocol::ChatDeletePayload { id: "r1".into() },
        ),
    );
    let a_frames = out(&h, "p_a");
    let b_frames = out(&h, "p_b");
    assert!(a_frames.iter().any(|f| f.kind == FrameKind::ChatDelete
        && f.payload::<protocol::ChatDeleteOutPayload>().unwrap().id == "r1"));
    assert!(b_frames.iter().any(|f| f.kind == FrameKind::ChatDelete
        && f.payload::<protocol::ChatDeleteOutPayload>().unwrap().id == "r1"));
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);
    assert_eq!(h.db().chat_history_count("everyone", "").unwrap(), 0);
    // Reacting to a deleted message is rejected.
    h.handle_at(
        8200,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r1".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["unknown_target"]);

    // DM reactions work across thread members and refuse outsiders.
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");
    h.handle_at(
        9000,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "private dm".into(),
                id: "dm1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");
    let _ = out(&h, "p_a");
    h.handle_at(
        9050,
        "p_c",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "dm1".into(),
                emoji: "🎉".into(),
                add: true,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_c")), vec!["unknown_target"]);
    h.handle_at(
        9100,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "dm1".into(),
                emoji: "🎉".into(),
                add: true,
            },
        ),
    );
    let react = out(&h, "p_a")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::Reaction)
                .then(|| f.payload::<protocol::ReactionOutPayload>().unwrap())
        })
        .expect("DM member receives reaction broadcast");
    assert_eq!(
        (
            react.target.as_str(),
            react.emoji.as_str(),
            react.count,
            react.thread_key.as_str()
        ),
        ("dm1", "🎉", 1, "dm:alice:bob")
    );
}

#[tokio::test]
async fn chat_search_matches_retained_history_with_escaping_and_access_rules() {
    let h = handle("chat-search");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", true);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&c, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    let mut at = 1000u64;
    for (sender, target, text, id) in [
        ("p_a", "p_b", "hello 100%", "e1"),
        ("p_b", "p_a", "hello_world", "e2"),
        ("p_a", "p_b", "other topic", "e3"),
    ] {
        at += 2001;
        h.handle_at(
            at,
            sender,
            frame(
                FrameKind::Whisper,
                WhisperPayload {
                    target: target.into(),
                    text: text.into(),
                    id: id.into(),
                    targets: vec![],
                    group_id: String::new(),
                    reply_to: String::new(),
                    attachment: String::new(),
                },
            ),
        );
        let _ = out(&h, "p_a");
        let _ = out(&h, "p_b");
        let _ = out(&h, "p_c");
    }
    let thread = "dm:alice:bob";
    at += 2001;
    h.handle_at(
        at,
        "p_a",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "e1".into(),
                emoji: "👀".into(),
                add: true,
            },
        ),
    );
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    at += 2001;
    h.handle_at(
        at,
        "p_c",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "hello".into(),
                limit: 10,
                thread_key: thread.into(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_c")), vec!["forbidden"]);

    h.handle_at(
        at + 50,
        "p_b",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "hello".into(),
                limit: 10,
                thread_key: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["world_chat_disabled"]);

    h.handle_at(
        at + 100,
        "p_b",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "hello".into(),
                limit: 10,
                thread_key: thread.into(),
            },
        ),
    );
    let results = out(&h, "p_b")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatSearchResults)
                .then(|| f.payload::<ChatSearchResultsPayload>().unwrap())
        })
        .unwrap();
    assert_eq!(results.thread_key, thread);
    assert_eq!(results.items.len(), 2);
    assert_eq!(results.items[0].id, "e2");
    assert!(!results.items[1].reactions[0].mine);

    h.handle_at(
        at + 200,
        "p_a",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "100%".into(),
                limit: 10,
                thread_key: thread.into(),
            },
        ),
    );
    let results = out(&h, "p_a")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatSearchResults)
                .then(|| f.payload::<ChatSearchResultsPayload>().unwrap())
        })
        .unwrap();
    assert_eq!(results.items.len(), 1);
    assert!(results.items[0].reactions[0].mine);

    h.handle_at(
        at + 300,
        "p_a",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "hell_".into(),
                limit: 10,
                thread_key: thread.into(),
            },
        ),
    );
    let results = out(&h, "p_a")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatSearchResults)
                .then(|| f.payload::<ChatSearchResultsPayload>().unwrap())
        })
        .unwrap();
    assert!(results.items.is_empty());

    h.handle_at(
        at + 400,
        "p_a",
        frame(
            FrameKind::ChatSearch,
            protocol::ChatSearchPayload {
                channel: ChatKind::Everyone,
                room: String::new(),
                query: "hello".into(),
                limit: 1,
                thread_key: thread.into(),
            },
        ),
    );
    let results = out(&h, "p_a")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatSearchResults)
                .then(|| f.payload::<ChatSearchResultsPayload>().unwrap())
        })
        .unwrap();
    assert_eq!(results.items.len(), 1);
    assert!(results.truncated);
}

#[tokio::test]
async fn chat_attachments_bind_owner_validate_channels_and_purge_with_messages() {
    let h = handle("chat-attachments");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", true);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&c, 100, HALL_A.0, HALL_A.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    let _ = out(&h, "p_c");

    let now = epoch_ms_now();
    let meta = h
        .db()
        .store_attachment("alice", "image/png", 640, 480, &png_bytes(640, 480), now)
        .unwrap()
        .expect("stored");
    let id = meta.id.clone();

    h.handle_at(
        1000,
        "p_b",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_a".into(),
                text: "steal".into(),
                id: "bad-1".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: id.clone(),
            },
        ),
    );
    let err = out(&h, "p_b")
        .into_iter()
        .find_map(|f| (f.kind == FrameKind::Error).then(|| f.payload::<ErrorPayload>().unwrap()))
        .unwrap();
    assert_eq!(
        (err.code.as_str(), err.id.as_str()),
        ("attachment_invalid", "bad-1")
    );

    h.handle_at(
        2000,
        "p_a",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "dm photo".into(),
                id: "dm-img".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: id.clone(),
            },
        ),
    );
    let note = out(&h, "p_b")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::Whisper)
                .then(|| f.payload::<protocol::WhisperOutPayload>().unwrap())
        })
        .unwrap();
    assert_eq!(note.attachment.as_ref().unwrap().id, id);
    let access = h.db().attachment_access(&id).unwrap().unwrap();
    assert_eq!(
        (access.channel.as_str(), access.room_id.as_str()),
        ("dm", "dm:alice:bob")
    );
    assert!(h.db().is_dm_thread_member(&access.room_id, "bob").unwrap());
    assert!(!h.db().is_dm_thread_member(&access.room_id, "cara").unwrap());

    // Ephemeral RAM image works inside an occupied Region and sweeps when empty.
    let eph = h
        .store_ephemeral_attachment("alice", "image/png", 16, 16, png_bytes(16, 16))
        .expect("ephemeral");
    h.handle_at(
        3000,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "temp pic".into(),
                id: "r-img".into(),
                attachment: eph.id.clone(),
                reply_to: String::new(),
            },
        ),
    );
    assert!(h
        .get_ephemeral_attachment(&eph.id, "bob")
        .unwrap()
        .is_some());
    assert_eq!(
        h.get_ephemeral_attachment(&eph.id, "cara").unwrap_err(),
        "forbidden"
    );
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);
    h.leave_at(3500, "p_a");
    h.leave_at(3500, "p_b");
    h.step_at(3550);
    assert!(h
        .get_ephemeral_attachment(&eph.id, "alice")
        .unwrap()
        .is_none());

    h.join_at(&a, 4000, POD1.0, POD1.1).unwrap();
    h.handle_at(
        4100,
        "p_a",
        frame(
            FrameKind::ChatDelete,
            protocol::ChatDeletePayload {
                id: "dm-img".into(),
            },
        ),
    );
    let _ = out(&h, "p_a");
    assert!(h.db().get_attachment(&id).unwrap().is_none());
}

#[tokio::test]
async fn listen_only_stage_speaker_queue_raise_cancel_yield_and_promotion() {
    let h = handle("stage-queue");
    h.set_sfu_for_test(Some(test_sfu_config()));
    let root = h.cfg.map_file.clone();
    let doc = map::load_and_audit(&root).unwrap();
    // 12 occupants keep the stage alive (>10) through one speaker leaving.
    let spots = free_spots_in_room(&doc, "large1", 12);
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&format!("p{i:02}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);

    let frame_of = |id: &str| out(&h, id);
    // Every occupant learns the stage snapshot at formation (3 speakers, no queue).
    let p05_initial = frame_of("p05");
    let stage = p05_initial
        .iter()
        .rev()
        .find_map(|f| (f.kind == FrameKind::Stage).then(|| f.payload::<StagePayload>().unwrap()))
        .expect("listener gets stage snapshot");
    assert!(stage.active);
    assert_eq!(stage.region, "large1");
    assert_eq!(stage.speakers, vec!["p00", "p01", "p02"]);
    assert!(stage.queue.is_empty());
    assert_eq!(stage.max_speakers, 3);

    // Listener p10 raises their hand; the queue broadcasts to the region.
    h.handle_at(
        1200,
        "p10",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    let p05 = frame_of("p05");
    let last_stage = |frames: &[Frame]| {
        frames
            .iter()
            .rev()
            .find_map(|f| {
                (f.kind == FrameKind::Stage).then(|| f.payload::<StagePayload>().unwrap())
            })
            .expect("stage frame")
    };
    let raised = last_stage(&p05);
    assert_eq!(raised.queue, vec!["p10"]);
    assert_eq!(raised.speakers, vec!["p00", "p01", "p02"]);
    // Raising twice is idempotent (queue is a set/order, never duplicated).
    h.handle_at(
        1300,
        "p10",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    let repeated = last_stage(&frame_of("p05"));
    assert_eq!(repeated.queue, vec!["p10"]);

    // Queue order and cancellation.
    h.handle_at(
        1400,
        "p09",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    h.handle_at(
        1500,
        "p08",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    assert_eq!(
        last_stage(&frame_of("p05")).queue,
        vec!["p10", "p09", "p08"]
    );
    h.handle_at(
        1600,
        "p09",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Cancel,
            },
        ),
    );
    assert_eq!(last_stage(&frame_of("p05")).queue, vec!["p10", "p08"]);

    // Speaker p00 yields → next queued listener p10 is promoted immediately;
    // p00 becomes a listen-only listener with no mesh scope.
    h.set_now(1700);
    h.handle_at(
        1750,
        "p00",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Yield,
            },
        ),
    );
    let p10_frames = frame_of("p10");
    let promoted = latest_scope(&p10_frames);
    assert_eq!(promoted.role, "speaker");
    assert!(!promoted.listen_only);
    let p10_scope = settled_scope(&p10_frames).unwrap_or_default();
    assert!(
        p10_scope.is_empty(),
        "SFU speaker's media is routed in the LiveKit room, not a mesh scope"
    );
    let yielded = latest_scope(&frame_of("p00"));
    assert_eq!(yielded.role, "listener");
    assert!(yielded.listen_only);
    // Everyone in the room sees the new stage roster + queue.
    let stage_after = last_stage(&frame_of("p05"));
    assert_eq!(stage_after.speakers, vec!["p01", "p02", "p10"]);
    assert_eq!(stage_after.queue, vec!["p08"]);

    // Non-speakers cannot yield; non-listeners/outsiders cannot raise.
    h.handle_at(
        1800,
        "p00",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Yield,
            },
        ),
    );
    assert_eq!(error_codes(&frame_of("p00")), vec!["not_in_stage"]);
    h.handle_at(
        1900,
        "p10",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    assert_eq!(error_codes(&frame_of("p10")), vec!["not_in_stage"]);

    // A speaker leaving promotes the next queued listener (p08) and the queue empties.
    h.set_now(2000);
    h.leave_at(2050, "p01");
    let p08_frames = frame_of("p08");
    let promoted2 = latest_scope(&p08_frames);
    assert_eq!(promoted2.role, "speaker");
    assert!(!promoted2.listen_only);
    let stage_leaving = last_stage(&frame_of("p05"));
    assert_eq!(stage_leaving.speakers, vec!["p02", "p10", "p08"]);
    assert!(stage_leaving.queue.is_empty());

    // Dropping below 11 dissolves the stage: everyone returns to active voice
    // and receives the inactive stage snapshot.
    h.set_now(2100);
    h.leave_at(2150, "p04");
    let p05_frames = frame_of("p05");
    let active = latest_scope(&p05_frames);
    assert_eq!(active.role, "active");
    assert!(!active.listen_only);
    let inactive = last_stage(&p05_frames);
    assert!(!inactive.active);
    assert!(inactive.speakers.is_empty());

    // Outside a stage the action is refused.
    let small_handle = handle("stage-none");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    small_handle.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    small_handle.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    small_handle.step_at(150);
    let _ = out(&small_handle, "p_a");
    small_handle.handle_at(
        200,
        "p_a",
        frame(
            FrameKind::Stage,
            StageActionPayload {
                action: StageAction::Raise,
            },
        ),
    );
    assert_eq!(
        error_codes(&out(&small_handle, "p_a")),
        vec!["not_in_stage"]
    );
}

#[tokio::test]
async fn share_request_permission_flow_cancel_deny_approve_and_stage_cap() {
    let h = handle("share-requests");
    // Five occupants in pod1 (cap 5): all in one bounded voice scope.
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    let c = sess("p_c", "Cara", false);
    let d = sess("p_d", "Dan", false);
    let e = sess("p_e", "Eve", false);
    for s in [&a, &b, &c, &d, &e] {
        h.join_at(s, 100, 200.0, 300.0).unwrap();
    }
    h.step_at(150);
    for id in ["p_a", "p_b", "p_c", "p_d", "p_e"] {
        let _ = out(&h, id);
    }
    let media = |id: &str, share: bool, now: u64| {
        h.handle_at(
            now,
            id,
            frame(
                FrameKind::MediaState,
                MediaStatePayload { mic: false, share },
            ),
        );
    };
    let request = |id: &str, action: ShareRequestAction, target: &str, now: u64| {
        h.handle_at(
            now,
            id,
            frame(
                FrameKind::ShareRequest,
                ShareRequestPayload {
                    action,
                    target: target.into(),
                },
            ),
        );
    };
    let events = |id: &str| -> Vec<ShareEventPayload> {
        out(&h, id)
            .into_iter()
            .filter_map(|f| {
                (f.kind == FrameKind::ShareEvent).then(|| f.payload::<ShareEventPayload>().unwrap())
            })
            .collect()
    };

    // A shares directly (first presenter needs no permission).
    media("p_a", true, 200);
    assert_eq!(h.sharing_ids(), vec!["p_a"]);

    // B asks → A receives a prompt; unapproved share is refused.
    request("p_b", ShareRequestAction::Request, "", 300);
    let prompts = events("p_a");
    assert_eq!(prompts.len(), 1);
    assert_eq!(prompts[0].kind, ShareEventKind::Prompt);
    assert_eq!(
        (prompts[0].requester.as_str(), prompts[0].name.as_str()),
        ("p_b", "Bob")
    );
    // idempotent second request does not re-prompt
    request("p_b", ShareRequestAction::Request, "", 310);
    assert_eq!(events("p_a").len(), 0);
    media("p_b", true, 320);
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["presenter_taken"]);
    assert_eq!(h.sharing_ids(), vec!["p_a"]);

    // B cancels → A's prompt closes; no approval possible.
    request("p_b", ShareRequestAction::Cancel, "", 330);
    let closed = events("p_a");
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].kind, ShareEventKind::Closed);
    assert_eq!(closed[0].requester, "p_b");
    request("p_a", ShareRequestAction::Approve, "p_b", 340);
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["unknown_target"]);

    // Non-presenter E cannot answer a request (forbidden).
    request("p_b", ShareRequestAction::Request, "", 400);
    request("p_e", ShareRequestAction::Approve, "p_b", 410);
    assert_eq!(error_codes(&out(&h, "p_e")), vec!["forbidden"]);
    assert_eq!(h.sharing_ids(), vec!["p_a"]);
    let _ = out(&h, "p_a");

    // Deny resolves: requester gets denied, prompts close, share still refused.
    request("p_a", ShareRequestAction::Deny, "p_b", 420);
    let denied = events("p_b");
    assert_eq!(denied.len(), 1);
    assert_eq!(denied[0].kind, ShareEventKind::Denied);
    let closed = events("p_a");
    assert_eq!(closed.last().unwrap().kind, ShareEventKind::Closed);
    media("p_b", true, 430);
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["presenter_taken"]);

    // Option B: approval mints a single-use grant while A stays live. B
    // cancelling/never starting (or letting the grant expire) leaves A sharing.
    request("p_b", ShareRequestAction::Request, "", 500);
    let _ = out(&h, "p_a");
    request("p_a", ShareRequestAction::Approve, "p_b", 510);
    let approved = events("p_b");
    assert_eq!(approved.len(), 1);
    assert_eq!(approved[0].kind, ShareEventKind::Approved);
    assert_eq!(events("p_a").last().unwrap().kind, ShareEventKind::Closed);
    assert_eq!(
        h.sharing_ids(),
        vec!["p_a"],
        "approve keeps the approving presenter live while grant pending"
    );
    request("p_b", ShareRequestAction::Cancel, "", 520);
    assert_eq!(
        h.sharing_ids(),
        vec!["p_a"],
        "requester cancel leaves presenter live"
    );
    let expired_at = 510 + protocol::limits::SHARE_GRANT_TTL_MS + 1;
    media("p_b", true, expired_at);
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["presenter_taken"]);
    assert_eq!(
        h.sharing_ids(),
        vec!["p_a"],
        "expired grant leaves presenter live"
    );

    // Fresh approval, then B starts: atomic swap stops A and emits HandedOver.
    let t = expired_at + 20_000;
    request("p_b", ShareRequestAction::Request, "", t);
    let _ = out(&h, "p_a");
    request("p_a", ShareRequestAction::Approve, "p_b", t + 10);
    assert!(events("p_b")
        .iter()
        .any(|e| e.kind == ShareEventKind::Approved));
    let _ = events("p_a");
    media("p_b", true, t + 20);
    assert!(error_codes(&out(&h, "p_b")).is_empty());
    assert_eq!(h.sharing_ids(), vec!["p_b"]);
    let handover = events("p_a");
    assert_eq!(handover.len(), 1);
    assert_eq!(handover[0].kind, ShareEventKind::HandedOver);
    assert_eq!(
        (handover[0].requester.as_str(), handover[0].name.as_str()),
        ("p_b", "Bob")
    );

    // 1-to-1 hand-over chains: C asks B, B approves, C starts → B handed over.
    request("p_c", ShareRequestAction::Request, "", t + 30);
    let prompts = events("p_b");
    assert!(prompts
        .iter()
        .any(|e| e.kind == ShareEventKind::Prompt && e.requester == "p_c" && e.name == "Cara"));
    request("p_b", ShareRequestAction::Approve, "p_c", t + 40);
    assert!(events("p_c")
        .iter()
        .any(|e| e.kind == ShareEventKind::Approved));
    let _ = events("p_b");
    media("p_c", true, t + 50);
    assert!(error_codes(&out(&h, "p_c")).is_empty());
    assert_eq!(h.sharing_ids(), vec!["p_c"]);
    let handed = events("p_b");
    assert_eq!(handed.len(), 1);
    assert_eq!(handed[0].kind, ShareEventKind::HandedOver);
    assert_eq!(
        (handed[0].requester.as_str(), handed[0].name.as_str()),
        ("p_c", "Cara")
    );

    // A third request while C presents still works through the same hand-over
    // path (no multi-presenter seat cap or presenter_limit errors).
    request("p_d", ShareRequestAction::Request, "", t + 60);
    let _ = events("p_c");
    request("p_c", ShareRequestAction::Approve, "p_d", t + 70);
    assert!(events("p_d")
        .iter()
        .any(|e| e.kind == ShareEventKind::Approved));
    let _ = events("p_c");
    media("p_d", true, t + 80);
    assert!(error_codes(&out(&h, "p_d")).is_empty());
    assert!(error_codes(&out(&h, "p_d")).is_empty());
    assert_eq!(h.sharing_ids(), vec!["p_d"]);
    let handed_c = events("p_c");
    assert_eq!(handed_c.len(), 1);
    assert_eq!(handed_c[0].kind, ShareEventKind::HandedOver);
}

#[tokio::test]
async fn region_session_catch_up_survives_everyone_flood_and_wipes_at_zero_and_pod_lock() {
    let h = handle("region-sessions");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, POD1.0, POD1.1).unwrap();
    h.join_at(&b, 100, POD1.0, POD1.1).unwrap();
    h.step_at(150);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");

    let mut at = 1_000u64;
    h.handle_at(
        at,
        "p_a",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "hello room".into(),
                id: "r0".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert!(out(&h, "p_b").iter().any(|f| f.kind == FrameKind::Chat));
    let _ = out(&h, "p_a");
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);

    // 620 DM messages (well past LIVE_CHAT_NOTES_MAX = 512) must not
    // evict the active Region session.
    for i in 0..620 {
        at += 2_001;
        h.handle_at(
            at,
            "p_a",
            frame(
                FrameKind::Whisper,
                WhisperPayload {
                    target: "p_b".into(),
                    text: format!("flood {i}"),
                    id: format!("e-{i}"),
                    targets: vec![],
                    group_id: String::new(),
                    reply_to: String::new(),
                    attachment: String::new(),
                },
            ),
        );
    }
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    assert_eq!(
        h.db().chat_history_count("dm", "dm:alice:bob").unwrap(),
        300
    );
    assert_eq!(h.db().chat_history_count("region", "pod1").unwrap(), 0);

    // Latecomer Catch-up: Cara enters the still-active session.
    let c = sess("p_c", "Cara", false);
    h.join_at(&c, at + 100, POD1.0, POD1.1).unwrap();
    let pages: Vec<HistoryPagePayload> = out(&h, "p_c")
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .map(|f| f.payload().unwrap())
        .collect();
    let region_page = pages
        .iter()
        .find(|p| p.channel == ChatKind::Region)
        .expect("Region catch-up page");
    assert_eq!(region_page.room, "pod1");
    assert_eq!(region_page.items.len(), 1);
    assert_eq!(
        (
            region_page.items[0].id.as_str(),
            region_page.items[0].text.as_str()
        ),
        ("r0", "hello room")
    );
    assert!(!region_page.has_more);
    let _ = out(&h, "p_a");
    let _ = out(&h, "p_b");
    h.leave_at(at + 200, "p_c");

    // Edit + reaction resolve the authoritative RAM session despite the
    // live-note registry having evicted everything from the Everyone flood.
    at += 1_000;
    h.handle_at(
        at,
        "p_a",
        frame(
            FrameKind::ChatEdit,
            protocol::ChatEditPayload {
                id: "r0".into(),
                text: "edited after flood".into(),
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    let edit = out(&h, "p_b")
        .into_iter()
        .find_map(|f| {
            (f.kind == FrameKind::ChatEdit)
                .then(|| f.payload::<protocol::ChatEditOutPayload>().unwrap())
        })
        .expect("edit broadcast survives flood");
    assert_eq!(
        (edit.id.as_str(), edit.text.as_str()),
        ("r0", "edited after flood")
    );
    let _ = out(&h, "p_a");
    at += 100;
    h.handle_at(
        at,
        "p_b",
        frame(
            FrameKind::Reaction,
            protocol::ReactionPayload {
                target: "r0".into(),
                emoji: "👍".into(),
                add: true,
            },
        ),
    );
    assert!(out(&h, "p_b").iter().any(|f| f.kind == FrameKind::Reaction));
    let _ = out(&h, "p_a");

    // Another entrant sees the edited text and RAM reaction count.
    let d = sess("p_d", "Dana", false);
    h.join_at(&d, at + 100, POD1.0, POD1.1).unwrap();
    let page = out(&h, "p_d")
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .map(|f| f.payload::<HistoryPagePayload>().unwrap())
        .find(|p| p.channel == ChatKind::Region)
        .expect("catch-up after edit/reaction");
    let item = &page.items[0];
    assert_eq!(item.text, "edited after flood");
    assert!(item.edited_ts > 0);
    assert_eq!(
        (
            item.reactions[0].emoji.as_str(),
            item.reactions[0].count,
            item.reactions[0].mine
        ),
        ("👍", 1, false)
    );
    h.leave_at(at + 200, "p_d");

    // Last occupant leaves → RAM session wipes immediately at zero occupants.
    h.leave_at(at + 300, "p_a");
    h.leave_at(at + 310, "p_b");
    let e = sess("p_e", "Eve", false);
    h.join_at(&e, at + 400, POD1.0, POD1.1).unwrap();
    let empty_page = out(&h, "p_e")
        .iter()
        .filter(|f| f.kind == FrameKind::HistoryPage)
        .map(|f| f.payload::<HistoryPagePayload>().unwrap())
        .find(|p| p.channel == ChatKind::Region)
        .expect("empty Region catch-up page clears client state");
    assert!(empty_page.items.is_empty(), "session wiped at 0 occupants");

    // Pod lock also wipes the RAM session (fresh note disappears on lock).
    h.handle_at(
        at + 500,
        "p_e",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    let _ = out(&h, "p_e");
    h.handle_at(
        at + 600,
        "p_e",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "wipe me on lock".into(),
                id: "r-lock".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let _ = out(&h, "p_e");
    h.handle_at(
        at + 700,
        "p_e",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: true,
            },
        ),
    );
    let _ = out(&h, "p_e");
    h.handle_at(
        at + 800,
        "p_e",
        frame(
            FrameKind::PodLock,
            PodLockPayload {
                region: "pod1".into(),
                locked: false,
            },
        ),
    );
    let _ = out(&h, "p_e");
    let f = sess("p_f", "Fran", false);
    h.join_at(&f, at + 900, POD1.0, POD1.1).unwrap();
    let after_lock = out(&h, "p_f")
        .iter()
        .filter(|fe| fe.kind == FrameKind::HistoryPage)
        .map(|fe| fe.payload::<HistoryPagePayload>().unwrap())
        .find(|p| p.channel == ChatKind::Region)
        .expect("catch-up after lock wipe");
    assert!(
        after_lock.items.is_empty(),
        "pod lock wipes the RAM Region session"
    );
}

#[tokio::test]
async fn stage_region_chat_routes_to_listeners_and_rejects_nearby_inside() {
    let h = handle("stage-region-chat");
    h.set_sfu_for_test(Some(test_sfu_config()));
    let root = h.cfg.map_file.clone();
    let doc = map::load_and_audit(&root).unwrap();
    let spots = free_spots_in_room(&doc, "large1", 12);
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&format!("p{i:02}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);
    for i in 0..12 {
        let _ = out(&h, &format!("p{i:02}"));
    }
    // Speaker p00 sends in Region chat → listeners (p05) receive Region chat.
    h.handle_at(
        1200,
        "p00",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "stage announcement".into(),
                id: "sr1".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let listener_frames = out(&h, "p05");
    assert!(
        listener_frames.iter().any(|f| f.kind == FrameKind::Chat
            && f.payload::<protocol::ChatOutPayload>().unwrap().kind == ChatKind::Region
            && f.payload::<protocol::ChatOutPayload>().unwrap().text == "stage announcement"),
        "stage listener (zero WebRTC peers) still receives Region chat"
    );
    assert_eq!(h.db().chat_history_count("region", "large1").unwrap(), 0);

    // A listener inside the large-room Region gets Nearby refused and the
    // Region history request refused.
    h.handle_at(
        1300,
        "p05",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Nearby,
                text: "not allowed".into(),
                id: String::new(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p05")), vec!["not_on_open_floor"]);
    h.handle_at(
        1400,
        "p05",
        frame(
            FrameKind::History,
            HistoryRequestPayload {
                channel: ChatKind::Region,
                room: String::new(),
                before_ts: 0,
                before_seq: 0,
                limit: 20,
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p05")), vec!["bad_frame"]);
}

#[test]
fn join_at_broadcasts_linearly_without_rebroadcasting_existing_peers() {
    let h = handle("join-linear");
    for i in 0..20 {
        let id = format!("p{i:02}");
        let name = format!("User{i:02}");
        let s = sess(&id, &name, false);
        h.join_at(&s, 1000 + i as u64, 440.0 + (i % 5) as f64 * 12.0, 1605.0)
            .expect("join ok");
    }
    // Drain every existing participant's outbox before the 21st joins.
    for i in 0..20 {
        let _ = out(&h, &format!("p{i:02}"));
    }
    let joiner = sess("p20", "User20", false);
    h.join_at(&joiner, 2000, 440.0, 1605.0)
        .expect("21st join ok");

    // Existing peer receives only the new joiner's presence frame (O(1) per peer).
    let peer_presence: Vec<PresencePayload> = out(&h, "p00")
        .into_iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| serde_json::from_value(f.payload).unwrap())
        .collect();
    assert_eq!(peer_presence.len(), 1);
    assert_eq!(peer_presence[0].id, "p20");

    // New joiner receives the full snapshot of all 21 participants (self + 20 peers).
    let joiner_presence: Vec<PresencePayload> = out(&h, "p20")
        .into_iter()
        .filter(|f| f.kind == FrameKind::Presence)
        .map(|f| serde_json::from_value(f.payload).unwrap())
        .collect();
    assert_eq!(joiner_presence.len(), 21);
}

#[tokio::test]
async fn forty_occupant_large_room_sfu_cohort_has_three_publishers_and_subscribe_only_listeners() {
    use voffice_server::sfu::SfuConfig;
    let h = handle("sfu-40");
    h.set_sfu_for_test(Some(SfuConfig {
        url: "wss://sfu.example.test".into(),
        api_url: "http://127.0.0.1:7880".into(),
        api_key: "lk-key".into(),
        api_secret: "test-secret".into(),
        ttl_seconds: 300,
        opt_in_scopes: vec![],
    }));
    let root = h.cfg.map_file.clone();
    let doc = map::load_and_audit(&root).unwrap();
    let spots = free_spots_in_room(&doc, "large1", 40);
    for (i, (x, y)) in spots.iter().enumerate() {
        let s = sess(&format!("p{i:02}"), &format!("User{i:02}"), false);
        h.join_at(&s, 1000 + i as u64, *x, *y).unwrap();
    }
    h.step_at(2000);
    let mut publishers = 0;
    let mut listeners = 0;
    for i in 0..40 {
        let frames = out(&h, &format!("p{i:02}"));
        let grants: Vec<SfuGrantPayload> = frames
            .into_iter()
            .filter(|f| f.kind == FrameKind::SfuGrant)
            .map(|f| f.payload::<SfuGrantPayload>().unwrap())
            .collect();
        assert_eq!(grants.len(), 1, "one current grant per occupant");
        let g = &grants[0];
        assert_eq!(g.scope_id, "region:large1");
        assert_eq!(g.room, "voffice-v1:region:large1");
        assert!(g.can_subscribe);
        assert!(g.identity.starts_with(&format!("p{i:02}#")));
        assert!(!g.can_publish_sources.iter().any(|s| s == "camera"));
        if g.can_publish {
            publishers += 1;
            assert_eq!(
                g.can_publish_sources,
                vec!["microphone", "screen_share", "screen_share_audio"]
            );
        } else {
            listeners += 1;
            assert!(g.can_publish_sources.is_empty());
        }
        let claims = voffice_server::sfu::decode_jwt_payload(&g.access_token).unwrap();
        assert_eq!(claims["video"]["canPublish"], g.can_publish);
        assert_eq!(claims["video"]["canSubscribe"], true);
        assert_eq!(claims["video"]["canPublishData"], false);
    }
    assert_eq!(publishers, 3, "stage speakers may publish");
    assert_eq!(listeners, 37, "the rest subscribe without publishing");
}

#[tokio::test]
async fn hybrid_sfu_grants_route_large_room_and_revoke_on_leave() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use voffice_server::sfu::SfuConfig;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let received = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let received_srv = received.clone();
    let mock = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let mut buf = vec![0u8; 16384];
            let mut req = Vec::new();
            while let Ok(n) = sock.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                req.extend_from_slice(&buf[..n]);
                let text = String::from_utf8_lossy(&req);
                if let Some(head_end) = text.find("\r\n\r\n") {
                    let headers = &text[..head_end];
                    let content_length = headers
                        .lines()
                        .find_map(|line| {
                            let (k, v) = line.split_once(':')?;
                            k.eq_ignore_ascii_case("content-length")
                                .then(|| v.trim().parse::<usize>().ok())
                                .flatten()
                        })
                        .unwrap_or(0);
                    if req.len() >= head_end + 4 + content_length {
                        break;
                    }
                }
            }
            received_srv
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(&req).to_string());
            let _ = sock
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}")
                .await;
        }
    });

    let h = handle("sfu-hybrid");
    h.set_sfu_revoker(Arc::new(|cfg, targets| {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                voffice_server::infra::sfu::revoke_participants(cfg, targets).await;
            });
        }
    }));
    h.set_sfu_for_test(Some(SfuConfig {
        url: "wss://sfu.example.test".into(),
        api_url: format!("http://127.0.0.1:{port}"),
        api_key: "lk-key".into(),
        api_secret: "super-secret-value".into(),
        ttl_seconds: 300,
        opt_in_scopes: vec![],
    }));
    let root = h.cfg.map_file.clone();
    let doc = map::load_and_audit(&root).unwrap();
    let spots = free_spots_in_room(&doc, "large1", 12);
    // Ten occupants stay on the full mesh (no SFU grants).
    for (i, (x, y)) in spots.iter().take(10).enumerate() {
        let s = sess(&format!("p{i:02}"), &format!("User{i}"), false);
        h.join_at(&s, 1000, *x, *y).unwrap();
    }
    h.step_at(1100);
    let grants: Vec<SfuGrantPayload> = out(&h, "p00")
        .into_iter()
        .filter(|f| f.kind == FrameKind::SfuGrant)
        .map(|f| f.payload::<SfuGrantPayload>().unwrap())
        .collect();
    assert!(
        grants.is_empty(),
        "<=10 mesh cohort must not receive SFU grants"
    );

    // The 11th/12th occupants exceed the mesh ceiling (large room stage) and
    // receive role-scoped LiveKit grants through the SFU path.
    for (i, (x, y)) in spots.iter().enumerate().skip(10) {
        let s = sess(&format!("p{i:02}"), &format!("User{i}"), false);
        h.join_at(&s, 1100, *x, *y).unwrap();
    }
    h.step_at(1200);
    let mut can_publish_by_id = std::collections::HashMap::new();
    for id in ["p00", "p05", "p10", "p11"] {
        let grants: Vec<SfuGrantPayload> = out(&h, id)
            .into_iter()
            .filter(|f| f.kind == FrameKind::SfuGrant)
            .map(|f| f.payload::<SfuGrantPayload>().unwrap())
            .collect();
        assert_eq!(grants.len(), 1, "{id} gets exactly one grant");
        let g = &grants[0];
        can_publish_by_id.insert(id, g.can_publish);
        assert_eq!(g.scope_id, "region:large1");
        assert_eq!(g.room, "voffice-v1:region:large1");
        assert!(g.url.starts_with("wss://"));
        assert!(g.can_subscribe);
        assert!(g.identity.starts_with(&format!("{id}#")));
        assert!(!g.can_publish_sources.iter().any(|s| s == "camera"));
        if g.can_publish {
            assert_eq!(
                g.can_publish_sources,
                vec!["microphone", "screen_share", "screen_share_audio"]
            );
        } else {
            assert!(g.can_publish_sources.is_empty());
        }
        let claims = voffice_server::sfu::decode_jwt_payload(&g.access_token).unwrap();
        assert_eq!(claims["iss"], "lk-key");
        assert_eq!(claims["video"]["room"], "voffice-v1:region:large1");
        assert_eq!(claims["exp"].as_i64().unwrap(), g.expires_at);
        assert_eq!(claims["video"]["canPublish"], g.can_publish);
        let sources: Vec<&str> = claims["video"]["canPublishSources"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(!sources.contains(&"camera"));
    }
    assert_eq!(
        can_publish_by_id.get("p00"),
        Some(&true),
        "first stage speaker publishes"
    );
    assert_eq!(
        can_publish_by_id.get("p05"),
        Some(&false),
        "stage listener subscribes only"
    );

    // Departing the Region immediately queues a Room Service RemoveParticipant
    // with the exact room/identity bound into that grant.
    h.leave_at(2000, "p00");
    let mut found = false;
    for _ in 0..60 {
        if let Some(req) = received
            .lock()
            .unwrap()
            .iter()
            .find(|r| {
                r.starts_with("POST /twirp/livekit.RoomService/RemoveParticipant")
                    && r.contains("p00#")
            })
            .cloned()
        {
            assert!(req.contains("\"room\":\"voffice-v1:region:large1\""));
            assert!(req.to_lowercase().contains("authorization: bearer ey"));
            found = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    mock.abort();
    assert!(
        found,
        "leave must immediately revoke the departed SFU participant"
    );
}

#[test]
fn guest_sessions_cannot_use_persistent_messages_or_claim_pods() {
    let h = handle("guest-restrictions");
    let now = SystemTime::now();
    // A live guest must correspond to a real, unexpired, unrevoked pass now
    // that join-time scope resolution fails closed.
    let db = Db::open(&h.cfg.data_dir).unwrap();
    let pass = db
        .create_guest_pass(
            "Guest",
            "root",
            voffice_server::db::now_secs() + 3600,
            1,
            &[],
        )
        .unwrap();
    let guest = Session {
        id: "g1".into(),
        username: format!("guest:{}:abcd1234", pass.id),
        name: "Guest".into(),
        hue: hue_of("guest"),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    };
    let member = sess("p1", "Maya", false);
    // Same named Region so Here/Region chat is valid; whisper targeting by
    // session id isolates the persistent-Messages ACL check.
    let doc = map::load_and_audit(&h.cfg.map_file).unwrap();
    let spots = free_spots_in_room(&doc, "pod1", 2);
    h.join_at(&guest, 1000, spots[0].0, spots[0].1).unwrap();
    h.join_at(&member, 1000, spots[1].0, spots[1].1).unwrap();
    let _ = out(&h, "g1");

    h.handle_at(
        1100,
        "g1",
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p1".into(),
                targets: vec![],
                group_id: String::new(),
                text: "hi via DM".into(),
                id: "dm-guest".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        ),
    );
    let errors = error_codes(&out(&h, "g1"));
    assert!(
        errors.iter().any(|c| c == "forbidden"),
        "guest DM must be rejected: {errors:?}"
    );
    // Targeted room chat (Here/Region) remains allowed for guests.
    h.handle_at(
        1200,
        "g1",
        frame(
            FrameKind::Chat,
            ChatPayload {
                kind: ChatKind::Region,
                text: "hello here".into(),
                id: "here-guest".into(),
                attachment: String::new(),
                reply_to: String::new(),
            },
        ),
    );
    let guest_frames = out(&h, "g1");
    assert!(
        guest_frames.iter().all(|f| f.kind != FrameKind::Error),
        "guest Here/Region chat stays available: {:?}",
        error_codes(&guest_frames)
    );
    let p1_frames = out(&h, "p1");
    assert!(
        !guest_frames.is_empty(),
        "guest Region chat is routed normally"
    );
    assert!(
        p1_frames.iter().all(|f| f.kind != FrameKind::Whisper),
        "guest DM never delivered"
    );

    // Lowest-rank guest cannot claim a Home pod either.
    h.handle_at(
        1300,
        "g1",
        frame(
            FrameKind::Claim,
            ClaimPayload {
                region: "pod1".into(),
            },
        ),
    );
    let frames = out(&h, "g1");
    assert!(frames.iter().any(|f| {
        f.kind == FrameKind::Error && f.payload::<ErrorPayload>().unwrap().code == "forbidden"
    }));
}

#[test]
fn guest_join_fails_closed_without_a_valid_pass() {
    let h = handle("guest-invalid-pass");
    let now = SystemTime::now();
    let ghost = Session {
        id: "ghost".into(),
        username: "guest:missingpass:abcdef0123456789".into(),
        name: "Ghost".into(),
        hue: hue_of("Ghost"),
        is_admin: false,
        created: now,
        expires: now + std::time::Duration::from_secs(3600),
    };
    assert_eq!(
        h.join_at(&ghost, 1000, 160.0, 370.0).unwrap_err(),
        voffice_server::messages::ERR_GUEST_PASS_INVALID
    );
    assert_eq!(h.participant_count(), 0);
}

#[test]
fn dm_retry_after_rejoin_recovers_durable_duplicates_without_redelivery() {
    let h = handle("dm-durable-dup");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    let _ = (out(&h, "p_a"), out(&h, "p_b"));

    let direct = || {
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: "psst".into(),
                id: "w-dup".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        )
    };
    h.handle_at(1000, "p_a", direct());
    let ack: protocol::ChatAckPayload = out(&h, "p_a")
        .into_iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("initial ack");
    assert_eq!(ack.id, "w-dup");
    let delivered = out(&h, "p_b");
    assert_eq!(
        delivered
            .iter()
            .filter(|f| f.kind == FrameKind::Whisper)
            .count(),
        1
    );

    // Drop/rejoin clears the participant recent-message dedupe window, so the
    // resend reaches the durable append path (Ok(false) duplicate recovery).
    h.leave_at(1100, "p_a");
    h.join_at(&a, 1200, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");
    h.handle_at(1300, "p_a", direct());
    let ack2: protocol::ChatAckPayload = out(&h, "p_a")
        .into_iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("durable duplicate ack");
    assert_eq!(ack2.id, "w-dup");
    assert_eq!(
        ack2.ts, ack.ts,
        "duplicate ack preserves original timestamp"
    );
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));
    assert_eq!(h.db().chat_history_count("dm", "dm:alice:bob").unwrap(), 1);

    // Attachment retry is also idempotent: validation rejects already-bound
    // attachments, so durable duplicate recovery must run before validation.
    let now_ms = voffice_server::db::now_secs() * 1000;
    let img = h
        .db()
        .store_attachment("alice", "image/png", 8, 8, b"tiny-image-bytes", now_ms)
        .unwrap()
        .unwrap();
    let image_send = || {
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: "p_b".into(),
                text: String::new(),
                id: "w-img".into(),
                targets: vec![],
                group_id: String::new(),
                reply_to: String::new(),
                attachment: img.id.clone(),
            },
        )
    };
    h.handle_at(1350, "p_a", image_send());
    let ia = out(&h, "p_a");
    let iack: protocol::ChatAckPayload = ia
        .iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("image dm ack");
    assert_eq!(iack.id, "w-img");
    assert!(error_codes(&ia).is_empty(), "{:?}", error_codes(&ia));
    assert_eq!(
        out(&h, "p_b")
            .iter()
            .filter(|f| f.kind == FrameKind::Whisper)
            .count(),
        1
    );
    h.leave_at(1360, "p_a");
    h.join_at(&a, 1370, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");
    h.handle_at(1380, "p_a", image_send());
    let ia2 = out(&h, "p_a");
    let iack2: protocol::ChatAckPayload = ia2
        .iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("image dm duplicate ack");
    assert_eq!(iack2.id, "w-img");
    assert_eq!(iack2.ts, iack.ts);
    assert!(error_codes(&ia2).is_empty(), "{:?}", error_codes(&ia2));
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));
    assert_eq!(
        h.db().chat_history_count("dm", "dm:alice:bob").unwrap(),
        2,
        "text + image messages persist once each"
    );

    let group = || {
        frame(
            FrameKind::Whisper,
            WhisperPayload {
                target: String::new(),
                text: "group hi".into(),
                id: "gw-dup".into(),
                targets: vec!["p_b".into()],
                group_id: "grp-dup".into(),
                reply_to: String::new(),
                attachment: String::new(),
            },
        )
    };
    h.handle_at(1400, "p_a", group());
    let gack: protocol::ChatAckPayload = out(&h, "p_a")
        .into_iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("group ack");
    assert_eq!(
        out(&h, "p_b")
            .iter()
            .filter(|f| f.kind == FrameKind::Whisper)
            .count(),
        1
    );
    h.leave_at(1500, "p_a");
    h.join_at(&a, 1600, HALL_A.0, HALL_A.1).unwrap();
    let _ = out(&h, "p_a");
    h.handle_at(1700, "p_a", group());
    let gack2: protocol::ChatAckPayload = out(&h, "p_a")
        .into_iter()
        .find(|f| f.kind == FrameKind::ChatAck)
        .and_then(|f| f.payload().ok())
        .expect("group durable duplicate ack");
    assert_eq!(gack2.id, "gw-dup");
    assert_eq!(gack2.ts, gack.ts);
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));
    assert_eq!(
        h.db()
            .chat_history_count(
                "dm",
                &voffice_server::db::canonical_group_thread_key("grp-dup")
            )
            .unwrap(),
        1
    );
}

#[test]
fn dm_persist_failure_returns_unavailable_without_ack_or_delivery() {
    let h = handle("dm-persist-failure");
    let a = sess("p_a", "Alice", false);
    let b = sess("p_b", "Bob", false);
    h.join_at(&a, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&b, 100, HALL_B.0, HALL_B.1).unwrap();
    let _ = (out(&h, "p_a"), out(&h, "p_b"));

    // Break chat persistence directly on the isolated test SQLite file.
    let db_path = h.cfg.data_dir.join("voffice.sqlite3");
    let db_url = format!("sqlite://{}", db_path.display());
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        sqlx::any::install_default_drivers();
        let pool = sqlx::any::AnyPoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .expect("connect test sqlite");
        sqlx::raw_sql("DROP TABLE chat_history")
            .execute(&pool)
            .await
            .expect("drop chat_history to force persist failure");
        pool.close().await;
    });
    drop(rt);

    let direct = frame(
        FrameKind::Whisper,
        WhisperPayload {
            target: "p_b".into(),
            text: "must not ack".into(),
            id: "w-fail".into(),
            targets: vec![],
            group_id: String::new(),
            reply_to: String::new(),
            attachment: String::new(),
        },
    );
    h.handle_at(1000, "p_a", direct);
    let a_frames = out(&h, "p_a");
    assert!(error_codes(&a_frames).contains(&"unavailable".to_string()));
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::ChatAck));
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));

    let group = frame(
        FrameKind::Whisper,
        WhisperPayload {
            target: String::new(),
            text: "group must not ack".into(),
            id: "gw-fail".into(),
            targets: vec!["p_b".into()],
            group_id: "grp-fail".into(),
            reply_to: String::new(),
            attachment: String::new(),
        },
    );
    h.handle_at(1100, "p_a", group);
    let a_frames = out(&h, "p_a");
    assert!(error_codes(&a_frames).contains(&"unavailable".to_string()));
    assert!(a_frames.iter().all(|f| f.kind != FrameKind::ChatAck));
    assert!(out(&h, "p_b").iter().all(|f| f.kind != FrameKind::Whisper));
}

/// Staff moderation can end an active screen share (distinct from muting and
/// timeout): server clears only the share flag, notifies the presenter with an
/// `ended` share event, broadcasts presence, and records an audit row.
#[tokio::test]
async fn staff_end_share_stops_presenter_notifies_and_audits() {
    let h = handle("p1-8-end-share");
    let db = h.db().clone();
    let accounts = voffice_server::accounts::AccountStore::from_db(db.clone());
    accounts.create("root", "pw-123456", "Root", true).unwrap();
    accounts.create("bob", "pw-123456", "Bob", false).unwrap();
    accounts
        .create("alice", "pw-123456", "Alice", false)
        .unwrap();

    let root = sess("p_root", "Root", true);
    let bob = sess("p_b", "Bob", false);
    let alice = sess("p_a", "Alice", false);
    h.join_at(&root, 100, HALL_A.0, HALL_A.1).unwrap();
    h.join_at(&bob, 100, HALL_A.0 + 20.0, HALL_A.1).unwrap();
    h.join_at(&alice, 100, HALL_A.0 + 40.0, HALL_A.1).unwrap();
    h.step_at(150);
    for id in ["p_root", "p_b", "p_a"] {
        let _ = out(&h, id);
    }

    // Grant Bob the durable co-moderator role.
    h.handle_at(
        200,
        "p_root",
        frame(
            FrameKind::Role,
            RolePayload {
                action: RoleAction::Grant,
                target: "bob".into(),
            },
        ),
    );
    for id in ["p_root", "p_b", "p_a"] {
        let _ = out(&h, id);
    }

    // Alice starts sharing.
    h.handle_at(
        300,
        "p_a",
        frame(
            FrameKind::MediaState,
            MediaStatePayload {
                mic: false,
                share: true,
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_a")).is_empty());
    h.step_at(350);
    for id in ["p_root", "p_b", "p_a"] {
        let _ = out(&h, id);
    }

    // Non-staff cannot end a share.
    h.handle_at(
        400,
        "p_a",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::EndShare,
                target: "bob".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_a")), vec!["forbidden"]);

    // Bob ends Alice's active share: parity frame to Bob, ended event to Alice.
    h.handle_at(
        500,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::EndShare,
                target: "alice".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    assert!(error_codes(&out(&h, "p_b")).is_empty());
    let ended = out(&h, "p_a")
        .into_iter()
        .find(|f| f.kind == FrameKind::ShareEvent)
        .expect("presenter receives ended share event")
        .payload::<ShareEventPayload>()
        .unwrap();
    assert_eq!(ended.kind, ShareEventKind::Ended);
    assert_eq!(ended.name, "Bob");

    // Peers see the presenter stop sharing after the next tick; Alice's mic is untouched.
    h.step_at(550);
    let alice_presence = out(&h, "p_b")
        .into_iter()
        .rev()
        .find(|f| {
            f.kind == FrameKind::Presence
                && f.payload::<PresencePayload>()
                    .map(|p| p.id == "p_a")
                    .unwrap_or(false)
        })
        .expect("share-cleared presence broadcast")
        .payload::<PresencePayload>()
        .unwrap();
    assert!(!alice_presence.share);
    assert!(!alice_presence.mic);

    // Ending again has no target presenter to stop.
    h.handle_at(
        600,
        "p_b",
        frame(
            FrameKind::ModAction,
            ModActionPayload {
                action: ModerationAction::EndShare,
                target: "alice".into(),
                duration_s: 0,
                region: String::new(),
            },
        ),
    );
    assert_eq!(error_codes(&out(&h, "p_b")), vec!["no_presenter"]);

    h.flush().await;
    let audit = db.recent_audit(10).unwrap();
    assert!(
        audit.iter().any(|row| row.action == "end_share"),
        "staff end-share action is written to the audit ledger"
    );
}
